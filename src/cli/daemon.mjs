import { daemonBeat, isAlive } from '../collect/keeper.mjs';
import { runDaemon } from '../daemon/daemon.mjs';
import { agentStatus, installAgent, uninstallAgent } from '../daemon/launchd.mjs';
import { scriptPath } from '../hooks/install.mjs';
import { homeDir } from '../index/config.mjs';
import { openIndex } from '../index/db.mjs';
import { CliError } from './_output.mjs';
import { age } from './_time.mjs';

async function beatNow(env) {
  const db = await openIndex(homeDir(env), { create: false });
  if (!db) return null;
  const beat = daemonBeat(db);
  db.close();
  return isAlive(beat, Date.now()) ? beat : null;
}

async function status(ctx) {
  const agent = await agentStatus(ctx.env);
  const beat = await beatNow(ctx.env);
  const running = agent.running || Boolean(beat);
  const pid = agent.pid ?? beat?.pid ?? null;
  const refreshedAt = beat?.refreshedAt ?? null;
  if (ctx.values.json) {
    ctx.json({ type: 'daemon', installed: agent.installed, running, pid, plist: agent.plist, refreshedAt });
  } else {
    const how = !running
      ? agent.installed ? 'installed, not running (see flightdeck.log and daemon.err.log in the data dir)' : 'not installed, not running'
      : `running, pid ${pid}${agent.running ? '' : ' (not started by launchd)'}`;
    const fresh = refreshedAt ? ` · refreshed ${age(Date.parse(refreshedAt), Date.now())} ago` : '';
    ctx.print(`daemon: ${how}${fresh}${agent.installed ? ` · ${agent.plist}` : ''}`);
  }
  return running ? 0 : 3;
}

const ACTIONS = {
  status,
  async install(ctx) {
    if (process.platform !== 'darwin') throw new CliError('daemon install needs macOS; run fdeck daemon yourself');
    if (scriptPath().includes('/.claude/worktrees/')) {
      ctx.warn('the daemon points into a git worktree and stops working when it is removed: install from a lasting checkout');
    }
    await installAgent(ctx.env);
    return status(ctx);
  },
  async uninstall(ctx) {
    const removed = await uninstallAgent(ctx.env);
    ctx.print(removed ? 'daemon stopped and its LaunchAgent removed' : 'no LaunchAgent to remove');
    return 0;
  },
};

export default {
  summary: 'watch, refresh and notify, in the foreground or as a LaunchAgent',
  usage: 'fdeck daemon [install|uninstall|status] [--json]',
  details: [
    'Alone, runs in the foreground until Ctrl-C. install adds a LaunchAgent that keeps it running (macOS) with the',
    'PATH and FLIGHTDECK_HOME of this shell: run it again after moving gh, localci, node or this checkout.',
    'It reindexes when roadmaps and task files change, refreshes gh and localci as their cache windows end, and',
    'notifies once per state change after notify.afterMinutes for notify.states, never for a snoozed item.',
    'notify.states: permission, asked (the defaults), done, idle, silent, ready, needs you, changes asked, blocked,',
    'failing, stuck. A changed roots or exclude setting needs a restart (fdeck daemon install).',
    '--json (status, install) fields: type "daemon", installed, running, pid, plist, refreshedAt',
    'Exit 3 when status finds no daemon running.',
  ],
  positionals: 1,
  async run(ctx) {
    const [action] = ctx.positionals;
    if (!action) {
      await runDaemon({ env: ctx.env, print: ctx.print });
      return 0;
    }
    if (!Object.hasOwn(ACTIONS, action)) throw new CliError(`unknown daemon action "${action}": see fdeck help daemon`, 2);
    return ACTIONS[action](ctx);
  },
};
