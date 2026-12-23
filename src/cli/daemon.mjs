import { daemonBeat, isAlive } from '../collect/keeper.mjs';
import { runDaemon } from '../daemon/daemon.mjs';
import { SERVICE_NAMES, serviceOf } from '../daemon/service.mjs';
import { inWorktree } from '../hooks/install.mjs';
import { homeDir } from '../index/config.mjs';
import { openIndex } from '../index/db.mjs';
import { startDaemon } from './app.mjs';
import { CliError } from './_output.mjs';
import { age } from './_time.mjs';

async function beatNow(env) {
  const db = await openIndex(homeDir(env), { create: false });
  if (!db) return null;
  const beat = daemonBeat(db);
  db.close();
  return isAlive(beat, Date.now()) ? beat : null;
}

const NO_SERVICE = { file: null, installed: false, loaded: false, running: false, pid: null };

async function status(ctx) {
  const agent = (await serviceOf()?.status(ctx.env)) ?? NO_SERVICE;
  const beat = await beatNow(ctx.env);
  const running = agent.running || Boolean(beat);
  const pid = agent.pid ?? beat?.pid ?? null;
  const refreshedAt = beat?.refreshedAt ?? null;
  if (ctx.values.json) {
    ctx.json({ type: 'daemon', installed: agent.installed, running, pid, plist: agent.file, refreshedAt });
  } else {
    const how = !running
      ? agent.installed ? 'installed, not running (see flightdeck.log and daemon.err.log in the data dir)' : 'not installed, not running'
      : `running, pid ${pid}${agent.running ? '' : ` (not started by its ${SERVICE_NAMES[process.platform] ?? 'service'})`}`;
    const fresh = refreshedAt ? ` · refreshed ${age(Date.parse(refreshedAt), Date.now())} ago` : '';
    ctx.print(`daemon: ${how}${fresh}${agent.installed ? ` · ${agent.file}` : ''}`);
  }
  return running ? 0 : 3;
}

const ACTIONS = {
  status,
  async install(ctx) {
    const service = serviceOf();
    if (!service) throw new CliError('daemon install does not know this system: run fdeck daemon yourself');
    if (inWorktree()) {
      ctx.warn('the daemon points into a git worktree and stops working when it is removed: install from a lasting checkout');
    }
    try {
      await service.install(ctx.env, { launch: startDaemon });
    } catch (error) {
      throw new CliError(error.message);
    }
    return status(ctx);
  },
  async uninstall(ctx) {
    const name = SERVICE_NAMES[process.platform] ?? 'service';
    const removed = await serviceOf()?.uninstall(ctx.env);
    ctx.print(removed ? `daemon stopped and its ${name} removed` : `no ${name} to remove`);
    return 0;
  },
};

export default {
  summary: 'watch, refresh and notify, in the foreground or as a service of your session',
  usage: 'fdeck daemon [install|uninstall|status] [--json]',
  details: [
    'Alone, runs in the foreground until Ctrl-C. install keeps it running from logon, with the PATH and',
    'FLIGHTDECK_HOME of this shell: a LaunchAgent on macOS, a systemd user service on Linux, an entry in your Run key',
    'on Windows. Run it again after moving gh, localci, node or this checkout.',
    'It reindexes when roadmaps and task files change, refreshes gh and localci as their cache windows end, and',
    'notifies once per state change after notify.afterMinutes for notify.states, never for a snoozed item.',
    'notify.states: permission, asked (the defaults), done, idle, silent, ready, needs you, changes asked, blocked,',
    'failing, stuck.',
    '--json (status, install) fields: type "daemon", installed, running, pid, plist (the service\'s file), refreshedAt',
    'Exit 3 when status finds no daemon running.',
  ],
  options: { home: { type: 'string' } },
  positionals: 1,
  async run(ctx) {
    const [action] = ctx.positionals;
    if (!action) {
      // The logon entry of Windows holds no variables, so it names the data dir here.
      const env = ctx.values.home ? { ...ctx.env, FLIGHTDECK_HOME: ctx.values.home } : ctx.env;
      await runDaemon({ env, print: ctx.print });
      return 0;
    }
    if (!Object.hasOwn(ACTIONS, action)) throw new CliError(`unknown daemon action "${action}": see fdeck help daemon`, 2);
    return ACTIONS[action](ctx);
  },
};
