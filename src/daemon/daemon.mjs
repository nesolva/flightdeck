// The background process: keeps the index and the caches fresh and sends the notifications through Flightdeck.app. The
// log gets ids, states and error codes, never titles or file contents.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createAccount } from '../account/account.mjs';
import { clearBeat, daemonBeat, isAlive, writeBeat } from '../collect/keeper.mjs';
import { fetchProjectPulls } from '../collect/project-pulls.mjs';
import { collectSignals } from '../collect/signals.mjs';
import { nodePath, scriptPath } from '../hooks/install.mjs';
import { logLine, sessionsDir } from '../hooks/session-files.mjs';
import { homeDir, loadConfig } from '../index/config.mjs';
import { openIndex, transaction } from '../index/db.mjs';
import { globMatcher } from '../index/glob.mjs';
import { desktopDir, RECORD } from '../index/desktop.mjs';
import { pluginsDir } from '../index/plugins.mjs';
import { languageOf, wordsFor } from '../index/language.mjs';
import { loadRoadmaps } from '../index/query.mjs';
import { reindex, resolveRoot } from '../index/reindex.mjs';
import { createApi } from '../server/api.mjs';
import {
  lastPort, privateDir, rememberPort, removeServerFile, writeAppFile, writeServerFile,
} from '../server/server-file.mjs';
import { createNotifier } from '../platform/notify.mjs';
import { checkUpdate, updateStatus } from '../platform/update.mjs';
import { startServer } from '../server/server.mjs';
import { createSettings, versionOf } from '../server/settings.mjs';
import { ownAgentLoaded, startDaemon } from '../cli/app.mjs';
import { createAutopilot } from './autopilot.mjs';
import { createAppChannel, launchApp as launchInstalledApp } from './app.mjs';
import { createProbe, recordChanged } from './freshness.mjs';
import { dueNotifications } from './notify.mjs';
import { serviceOf } from './service.mjs';
import { batcher, changesIndex, indexedFiles, watch, watchTree } from './watch.mjs';

export const TICK_MS = 30_000;
const FULL_SCAN_MS = 30 * 60 * 1000;
// A scan of the roots takes about a second, so changes are gathered and scans are spaced out. The delay, the gap and
// the scan together stay under 5 s: that is how long the app may take to show a roadmap edit.
const SCAN_DELAY_MS = 1000;
const SCAN_GAP_MS = 3000;
const SESSION_DELAY_MS = 500;
// How often the daemon looks for changes that raise no file event (freshness.mjs).
const PROBE_MS = 1000;
const RECORD_DELAY_MS = 300;
const RECORD_GAP_MS = 1000;

// `restart`: how this process starts again when the app asks (runDaemon's); without it, the app cannot restart it.
// `notify(note)`: how a notification is told, in place of the app's event stream.
// `launchApp({ home })`: starts Flightdeck.app (app.mjs's) on this data dir, once the server listens and again when an
// event finds it not listening. Only runDaemon passes one, so that a daemon made by a test never opens anything.
// `desktop`: notifications go to the system's own notifier, where there is no Flightdeck.app.
// `autopilotWith`: runs the own roadmaps' autopilot, with these options (createAutopilot's). Null, as in a test, runs none.
// `openUrl(url)`: opens the browser to sign in (createAccount's default). Tests pass their own.
// `leave()`: called once when another daemon has taken this one's place.
// `openSession`: runs the command that opens a session in the Claude app (createApi's default). Tests pass their own.
export function createDaemon({
  env = process.env, now = Date.now, notify = null, pid = process.pid, restart = null, launchApp = null, openSession,
  desktop = false, autopilotWith = null, leave = () => {}, openUrl,
} = {}) {
  const home = homeDir(env);
  const startedAt = new Date(now()).toISOString();
  const lastLogged = new Map();
  const closers = [];
  let db = null;
  let refreshedAt = null;
  let indexed = { files: new Set(), dirs: new Set() };
  let queue = Promise.resolve();
  let stopped = false;
  // The app's server and what it answers from, once `serve` ran. `serving` once server.json says where it is.
  let server = null;
  let autopilot = null;
  let account = null;
  let api = null;
  let serving = false;
  // Marks what the app shows as out of date. Without a listener it is rebuilt on the next request.
  const changed = () => api?.invalidate();

  const log = (message) => logLine(home, `daemon: ${message}`);
  const app = createAppChannel({
    deliver: (name, data) => (serving ? server[name](data) : 0),
    launch: launchApp && (() => launchApp({ home })), ready: () => serving, now, log,
  });
  // A click opens the board there: the note's own target is ids only.
  const noteUrl = ({ target }) => server && `${server.url}${target.task ? `#/t/${encodeURIComponent(target.task)}`
    : target.roadmap ? `#/r/${encodeURIComponent(target.roadmap)}` : ''}`;
  const tell = notify ?? (desktop ? createNotifier({ log, env, url: noteUrl }) : (note) => app.send('notify', note));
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

  // Returns whether the heartbeat is still this daemon's. After the computer slept it was old, and another daemon may have
  // come in: that one stays and this one leaves, for two would work on the same roadmaps (docs/models/autopilot).
  let replaced = false;
  const beat = () => transaction(db, () => {
    const other = daemonBeat(db);
    if (other && other.pid !== pid && isAlive(other, Date.now())) {
      if (!replaced) {
        replaced = true;
        log(`another daemon took over, pid ${other.pid}`);
        leave();
      }
      return false;
    }
    writeBeat(db, { pid, startedAt, refreshedAt });
    return true;
  });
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
    app.expire();
    const current = config();
    const at = now();
    const load = () => loadRoadmaps(db, current, { now: at });
    const signals = await collectSignals(db, current, load(), { env, home, now: at, reload: load });
    logChange('collect', signals.warnings.join('; '));
    // For the project screens. Started now, so slow gh calls do not hold the notifications back; the tick still ends
    // after them. A failure here leaves the board and its notifications as they are.
    const projects = fetchProjectPulls(db, current, signals.repos, { env, now: at }).then(
      ({ warnings }) => logChange('projects', warnings.join('; ')),
      (error) => logChange('projects', `failed (${error.code ?? error.name})`),
    );
    for (const due of dueNotifications(db, signals, { config: current, now: at })) {
      try {
        // The same item keeps its id, so the app replaces its older notification. The key holds a path: it stays here.
        const id = createHash('sha256').update(due.key).digest('hex').slice(0, 16);
        const told = await tell({ id, ...due.note, sound: current.notify.sound === true });
        if (told !== false) log(`notified ${due.state} ${due.key.startsWith('session:') ? due.key : 'roadmap item'}`);
      } catch (error) {
        log(`notification failed (${error.code ?? error.name})`);
      }
    }
    await projects;
    refreshedAt = new Date(now()).toISOString();
    beat();
  }

  // ---- config changes, from the app or a hand edit of config.json ----

  const configFile = path.join(home, 'config.json');
  const fileVersion = () => {
    try {
      return versionOf(fs.readFileSync(configFile, 'utf8'));
    } catch {
      return 'none';
    }
  };
  let configVersion = null;
  let applied = null; // the config the watchers and the index were last set up for
  let rearm = null; // set by run(): re-watches the roots
  const SCANNED = ['roots', 'exclude', 'projects', 'projectsIgnored'];
  // Re-reads the config once per new version: re-arms the roots watchers and rescans when what is scanned changed,
  // and tells every open page. The rescan goes straight to the queue, so a new root shows within seconds.
  function reconfigure(version = fileVersion()) {
    if (version === configVersion) return;
    configVersion = version;
    const before = applied;
    let current;
    try {
      current = config();
    } catch {
      return;
    }
    applied = current;
    if (before && SCANNED.some((key) => JSON.stringify(before[key]) !== JSON.stringify(current[key]))) {
      rearm?.(current);
      enqueue('scan', () => scan()).then(() => queueTick());
    }
    changed();
    autopilot?.poke();
    server?.broadcast('settings', { version });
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
        writeBeat(db, { pid, startedAt, refreshedAt });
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
          if (replaced) return;
          this.tick();
          autopilot?.poke();
        }, TICK_MS),
        setInterval(() => this.scan(), FULL_SCAN_MS),
      ];
      closers.push(() => timers.forEach(clearInterval));

      // A changed roadmap is scanned at once, not queued behind a tick that may be waiting on gh. `scan` is
      // synchronous, so it cannot land in the middle of another write.
      const scans = batcher((roots) => {
        try {
          scan(roots);
          logChange('scan', '');
        } catch (error) {
          logChange('scan', `failed (${error.code ?? error.name})`);
        }
        changed();
        this.tick();
      }, { delayMs: SCAN_DELAY_MS, gapMs: SCAN_GAP_MS });
      // Re-armed whenever `roots` or `exclude` change (reconfigure), with no restart.
      const rootWatchers = [];
      rearm = (settings) => {
        rootWatchers.splice(0).forEach((close) => close());
        const excluded = globMatcher(settings.exclude);
        for (const root of settings.roots.map((value) => resolveRoot(value, home)).filter(Boolean)) {
          rootWatchers.push(watchTree(root, { excluded: (name) => excluded(name.split(path.sep).join('/')) }, (name) => {
            if (changesIndex(root, name, { excluded, index: indexed })) scans.add(root);
          }, (error) => logChange('watch', `failed (${error.code ?? error.name})`)));
        }
      };
      rearm(current);
      applied ??= current;
      closers.push(() => rootWatchers.splice(0).forEach((close) => close()));
      configVersion ??= fileVersion();
      // The folder, not the file: a save by rename gives the file a new inode.
      const edits = batcher(() => reconfigure(), { delayMs: 200 });
      closers.push(watch(home, {}, (name) => {
        if (name === 'config.json') edits.add('config');
        // A command signed in or out.
        if (name === 'account.json') changed();
      }, (error) => logChange('watch', `failed (${error.code ?? error.name})`)));
      closers.push(() => edits.stop());

      const sessions = batcher(() => this.tick(), { delayMs: SESSION_DELAY_MS, gapMs: 2000 });
      closers.push(watch(sessionsDir(home), {}, (name) => {
        if (!name?.endsWith('.json')) return;
        // The app is told at once: not through the queue, where a slow gh call would hold the event back.
        changed();
        sessions.add('sessions');
      }, (error) => logChange('watch', `failed (${error.code ?? error.name})`)));
      closers.push(() => [scans, sessions].forEach((each) => each.stop()));

      const records = desktopDir(env);
      let watchingRecords = false;
      // Without the desktop app there is no folder yet: the probe looks again, so one that appears later is watched too.
      const watchRecords = () => {
        if (watchingRecords || !fs.existsSync(records)) return;
        watchingRecords = true;
        const touched = batcher((files) => {
          try {
            if (files.some((file) => recordChanged(db, file))) changed();
          } catch (error) {
            logChange('records', `failed (${error.code ?? error.name})`);
          }
        }, { delayMs: RECORD_DELAY_MS, gapMs: RECORD_GAP_MS });
        closers.push(watchTree(records, {}, (name) => {
          if (name && RECORD.test(path.basename(name))) touched.add(path.join(records, name));
        }, (error) => logChange('watch', `failed (${error.code ?? error.name})`)));
        closers.push(() => touched.stop());
      };

      if (autopilotWith) {
        autopilot = createAutopilot({
          db, config, home, env, now, log, ...autopilotWith,
          changed: () => {
            changed();
            this.tick();
          },
        });
        autopilot.prune();
        autopilot.poke();
      }

      // A plugin being written shows as it is saved.
      const plugins = pluginsDir(home);
      fs.mkdirSync(plugins, { recursive: true, mode: 0o700 });
      const edited = batcher(() => changed(), { delayMs: 200 });
      closers.push(watchTree(plugins, {}, () => edited.add('plugins'), (error) => logChange('watch', `failed (${error.code ?? error.name})`)));
      closers.push(() => edited.stop());

      if (autopilotWith) {
        // Only the real daemon asks: a test never reaches the network.
        const ask = async () => {
          if (!config().updates.check) return;
          const before = updateStatus(home).latest;
          if ((await checkUpdate(home)).latest !== before) changed();
        };
        // Once a day too, and only for who signed in: what their account says now.
        const look = () => [ask(), account?.refresh({ force: false })].forEach((each) => each?.catch(() => {}));
        const asking = setInterval(look, 60 * 60 * 1000);
        look();
        closers.push(() => clearInterval(asking));
      }

      const probe = createProbe({ db, now });
      const look = () => {
        try {
          if (probe()) {
            changed();
            autopilot?.poke();
          }
          logChange('probe', '');
        } catch (error) {
          logChange('probe', `failed (${error.code ?? error.name})`);
        }
        watchRecords();
      };
      look();
      const probing = setInterval(look, PROBE_MS);
      closers.push(() => clearInterval(probing));
      log(`started, pid ${pid}`);
    },

    // The app's server, in this process, and server.json once it listens. `options` are for tests.
    async serve(options = {}) {
      privateDir(home);
      // Before the server: the app needs this when there is none.
      try {
        writeAppFile(home, { node: nodePath(), script: scriptPath(), searchPath: env.PATH });
      } catch (error) {
        log(`app.json not written (${error.code ?? error.name})`);
      }
      account = createAccount({ db, home, env, now, openUrl, log, changed, words: () => wordsFor(db, config()), language: () => languageOf(db, config()) });
      api = createApi({
        db, config, env, home, now, log, openSession, autopilot, account, restart,
        showInApp: (route) => app.send('show', route),
        publish: (name, data) => server?.broadcast(name, data),
        watching: () => server?.watching() ?? false,
      });
      configVersion ??= fileVersion();
      applied ??= config();
      const { homeFolder = env.HOME || os.homedir(), restart: restartHere = restart, ...serverOptions } = options;
      const settings = createSettings({
        db, home, config, homeFolder, restart: restartHere,
        daemon: () => ({ pid, startedAt }),
        onWrite: (version) => reconfigure(version),
      });
      closers.push(() => settings.close());
      server = await startServer({
        api, settings, db, home, config, preferredPort: lastPort(db), pid, log, onAppStream: () => app.connected(), ...serverOptions,
      });
      rememberPort(db, server.port);
      writeServerFile(home, { port: server.port, token: server.token, pid });
      // The port only: the token is never logged.
      log(`server: listening on 127.0.0.1:${server.port}`);
      // After server.json: the first thing the app does is read it. Launched now so the menu bar is back after a login.
      serving = true;
      await app.start();
      return server;
    },

    async stop() {
      closers.splice(0).forEach((close) => close());
      serving = false;
      account?.stop();
      await autopilot?.stop();
      // The server goes first: nothing may write through it once the index starts to close.
      if (server) {
        await server.close();
        removeServerFile(home, pid);
        server = null;
      }
      await api?.stop();
      await Promise.race([queue, sleep(3000, null, { ref: false })]);
      stopped = true;
      app.drop();
      if (!db) return;
      if (daemonBeat(db)?.pid === pid) clearBeat(db);
      db.close();
      db = null;
    },
  };
}

// Runs until a signal asks it to stop. Any failure leaves a non-zero exit, so that launchd starts it again.
// Flightdeck.app shows the notifications on macOS; elsewhere the system does.
export async function runDaemon({
  env, print, exit = (code) => process.exit(code), platform = process.platform,
  launchApp = platform === 'darwin' ? launchInstalledApp : null, desktop = platform !== 'darwin',
}) {
  const home = homeDir(env);
  let again = false;
  // The app's Reiniciar: the service manager restarts its own; otherwise this process stops, then starts a new one.
  const restart = async () => {
    logLine(home, 'daemon: restart asked by the app');
    if (await ownAgentLoaded(env) && await serviceOf().restart(env)) return;
    again = true;
    ask();
  };
  const daemon = createDaemon({ env, restart, launchApp, desktop, autopilotWith: {}, leave: () => ask() });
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
  } catch (error) {
    signals.forEach((signal) => process.off(signal, ask));
    logLine(home, `daemon: failed to start (${error.code ?? error.name})`);
    await daemon.stop();
    return exit(1);
  }
  // The notifications do not depend on the app: a server that cannot start must not take the daemon down with it,
  // or launchd would restart it in a loop. `fdeck app` says what to do about a daemon with no server.
  try {
    await daemon.serve();
  } catch (error) {
    logLine(home, `daemon: app server failed to start (${error.code ?? error.name})`);
  }
  print(`fdeck daemon running, pid ${claim.pid}. Ctrl-C stops it.`);
  await asked;
  await daemon.stop();
  logLine(home, 'daemon: stopped');
  // After stop, which clears the heartbeat: the new daemon would otherwise see this one and leave.
  if (again) await startDaemon(env).catch((error) => logLine(home, `daemon: restart failed (${error.code ?? error.name})`));
  // A fetch still running must not keep launchd waiting: `uninstall` expects the process to leave.
  exit(0);
}
