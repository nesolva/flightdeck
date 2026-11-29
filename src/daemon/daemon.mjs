// The background process: keeps the index and the caches fresh and sends the notifications. The log gets ids, states
// and error codes, never titles or file contents.
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { clearBeat, daemonBeat, isAlive, writeBeat } from '../collect/keeper.mjs';
import { collectSignals } from '../collect/signals.mjs';
import { logLine, sessionsDir } from '../hooks/session-files.mjs';
import { homeDir, loadConfig } from '../index/config.mjs';
import { openIndex, transaction } from '../index/db.mjs';
import { globMatcher } from '../index/glob.mjs';
import { loadRoadmaps } from '../index/query.mjs';
import { reindex, resolveRoot } from '../index/reindex.mjs';
import { createApi } from '../server/api.mjs';
import { lastPort, privateDir, rememberPort, removeServerFile, writeServerFile } from '../server/server-file.mjs';
import { startServer } from '../server/server.mjs';
import { dueNotifications } from './notify.mjs';
import { sendNotification } from './osascript.mjs';
import { batcher, changesIndex, indexedFiles, watch } from './watch.mjs';

export const TICK_MS = 30_000;
const FULL_SCAN_MS = 30 * 60 * 1000;
// A scan of the roots takes about a second, so changes are gathered and scans are spaced out.
const SCAN_DELAY_MS = 2000;
const SCAN_GAP_MS = 10_000;
const SESSION_DELAY_MS = 500;

export function createDaemon({ env = process.env, now = Date.now, notify = sendNotification, pid = process.pid } = {}) {
  const home = homeDir(env);
  const startedAt = new Date(now()).toISOString();
  const lastLogged = new Map();
  const closers = [];
  let db = null;
  let refreshedAt = null;
  let indexed = { files: new Set(), dirs: new Set() };
  let queue = Promise.resolve();
  let stopped = false;
  // The app's server and what it answers from, once `serve` ran.
  let server = null;
  let api = null;
  // Marks what the app shows as out of date. Without a listener it is rebuilt on the next request.
  const changed = () => api?.invalidate();

  const log = (message) => logLine(home, `daemon: ${message}`);
  // The same trouble every 30 seconds is logged once, until it changes or goes away.
  const logChange = (topic, message) => {
    if (lastLogged.get(topic) === message) return;
    lastLogged.set(topic, message);
    if (message) log(`${topic} ${message}`);
  };

  // One piece of work at a time: scans, ticks and their writes never overlap.
  function enqueue(topic, work) {
    queue = queue.then(async () => {
      if (stopped) return;
      try {
        await work();
        logChange(topic, '');
      } catch (error) {
        logChange(topic, `failed (${error.code ?? error.name})`);
      }
      // A scan or a tick may have moved something, one that failed halfway too.
      changed();
      // Only there with `--expose-gc`, as the LaunchAgent starts it.
      globalThis.gc?.();
    });
    return queue;
  }

  // The config as of the last good read: one that breaks while the daemon runs is logged once and not obeyed.
  let goodConfig = null;
  function config() {
    try {
      const warnings = [];
      goodConfig = loadConfig(home, { warn: (message) => warnings.push(message) });
      logChange('config.json', warnings.join('; '));
    } catch (error) {
      if (!goodConfig) throw error;
      logChange('config.json', `invalid: ${error.reason ?? error.code ?? error.name}; keeping the last good one`);
    }
    return goodConfig;
  }

  const beat = () => writeBeat(db, { pid, startedAt, refreshedAt });
  // Outside the queue: a slow fetch must not read as a dead daemon.
  const pulse = () => {
    try {
      beat();
      logChange('beat', '');
    } catch (error) {
      logChange('beat', `failed (${error.code ?? error.name})`);
    }
  };
  let waitingTick = null;
  // One tick waits at most: a slow one is not followed by a pile of them.
  const queueTick = () => (waitingTick ??= enqueue('tick', () => {
    waitingTick = null;
    return tick();
  }));

  // Scans the roots given, else every configured one. Roots are always scanned whole: a repo's place under its root
  // decides its project.
  function scan(only) {
    const current = config();
    const found = current.roots.map((value) => resolveRoot(value, home));
    const roots = only ?? found.filter(Boolean);
    // With a root missing (an unplugged disk, say) its rows are left alone.
    if (roots.length) {
      const result = reindex(db, current, roots, { prune: !only && found.every(Boolean) });
      logChange('roots', result.unreadableRoots.length ? `${result.unreadableRoots.length} root(s) could not be read, rows kept` : '');
    }
    indexed = indexedFiles(db);
  }

  async function tick() {
    const current = config();
    const at = now();
    const signals = await collectSignals(db, current, loadRoadmaps(db, current, { now: at }), { env, home, now: at });
    logChange('collect', signals.warnings.join('; '));
    for (const due of dueNotifications(db, signals, { config: current, now: at })) {
      try {
        await notify(due.note);
        log(`notified ${due.state} ${due.key.startsWith('session:') ? due.key : 'roadmap item'}`);
      } catch (error) {
        log(`notification failed (${error.code ?? error.name})`);
      }
    }
    refreshedAt = new Date(now()).toISOString();
    beat();
  }

  return {
    // Claims the heartbeat, so a second daemon on the same data dir stays out. Returns { ok, pid }.
    async open() {
      // A config that cannot be read means no daemon: it would only sit there, beating and telling nothing.
      try {
        config();
      } catch (error) {
        log(`config.json invalid: ${error.reason ?? error.code ?? error.name}`);
        return { ok: false, invalid: true, reason: error.reason ?? error.code ?? error.name };
      }
      db = await openIndex(home);
      return transaction(db, () => {
        const other = daemonBeat(db);
        if (other && other.pid !== pid && isAlive(other, Date.now())) return { ok: false, pid: other.pid };
        beat();
        return { ok: true, pid };
      });
    },
    scan: () => enqueue('scan', () => scan()),
    tick: queueTick,

    // The timers and watchers.
    run() {
      // Everything that can fail comes before the timers.
      const current = config();
      fs.mkdirSync(sessionsDir(home), { recursive: true, mode: 0o700 });
      this.scan();
      this.tick();
      const timers = [
        setInterval(() => {
          pulse();
          this.tick();
        }, TICK_MS),
        setInterval(() => this.scan(), FULL_SCAN_MS),
      ];
      closers.push(() => timers.forEach(clearInterval));

      const scans = batcher((roots) => enqueue('scan', () => scan(roots)).then(() => this.tick()),
        { delayMs: SCAN_DELAY_MS, gapMs: SCAN_GAP_MS });
      const excluded = globMatcher(current.exclude);
      // Roots are read once: a changed `roots` setting takes a restart.
      for (const root of current.roots.map((value) => resolveRoot(value, home)).filter(Boolean)) {
        closers.push(watch(root, { recursive: true }, (name) => {
          if (changesIndex(root, name, { excluded, index: indexed })) scans.add(root);
        }, (error) => logChange('watch', `failed (${error.code ?? error.name})`)));
      }

      const sessions = batcher(() => this.tick(), { delayMs: SESSION_DELAY_MS, gapMs: 2000 });
      closers.push(watch(sessionsDir(home), {}, (name) => {
        if (!name?.endsWith('.json')) return;
        // The app is told at once: not through the queue, where a slow gh call would hold the event back.
        changed();
        sessions.add('sessions');
      }, (error) => logChange('watch', `failed (${error.code ?? error.name})`)));
      closers.push(() => [scans, sessions].forEach((each) => each.stop()));
      log(`started, pid ${pid}`);
    },

    // The app's server, in this process, and server.json once it listens. `options` are for tests.
    async serve(options = {}) {
      // Who is asking is told apart with lsof as macOS prints it. Elsewhere there is no app rather than an open one.
      if (process.platform !== 'darwin' && !options.isOwnPeer) {
        log('server: not started, the app needs macOS');
        return null;
      }
      privateDir(home);
      api = createApi({
        db, config, env, home, now, log,
        publish: (name, data) => server?.broadcast(name, data),
        watching: () => server?.watching() ?? false,
      });
      server = await startServer({ api, preferredPort: lastPort(db), pid, log, ...options });
      rememberPort(db, server.port);
      writeServerFile(home, { port: server.port, token: server.token, pid });
      // The port only: the token is never logged.
      log(`server: listening on 127.0.0.1:${server.port}`);
      return server;
    },

    async stop() {
      closers.splice(0).forEach((close) => close());
      // The app goes first: nothing may write through it once the index starts to close.
      if (server) {
        await server.close();
        removeServerFile(home, pid);
        server = null;
      }
      await api?.stop();
      await Promise.race([queue, sleep(3000, null, { ref: false })]);
      stopped = true;
      if (!db) return;
      if (daemonBeat(db)?.pid === pid) clearBeat(db);
      db.close();
      db = null;
    },
  };
}

// Runs until a signal asks it to stop. Any failure leaves a non-zero exit, so that launchd starts it again.
export async function runDaemon({ env, print, exit = (code) => process.exit(code) }) {
  const daemon = createDaemon({ env });
  const home = homeDir(env);
  const claim = await daemon.open();
  if (claim.invalid) {
    print(`config.json invalid: ${claim.reason}`);
    return exit(1);
  }
  if (!claim.ok) {
    print(`a daemon is already running (pid ${claim.pid})`);
    return;
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  let ask;
  const asked = new Promise((resolve) => (ask = resolve));
  signals.forEach((signal) => process.once(signal, ask));
  try {
    daemon.run();
    await daemon.serve();
  } catch (error) {
    signals.forEach((signal) => process.off(signal, ask));
    logLine(home, `daemon: failed to start (${error.code ?? error.name})`);
    await daemon.stop();
    return exit(1);
  }
  print(`fdeck daemon running, pid ${claim.pid}. Ctrl-C stops it.`);
  await asked;
  await daemon.stop();
  logLine(home, 'daemon: stopped');
  // A fetch still running must not keep launchd waiting: `uninstall` expects the process to leave.
  exit(0);
}
