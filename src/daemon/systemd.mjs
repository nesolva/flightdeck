// The user service that keeps the daemon running on Linux. `systemctl --user` runs with an argument array, through a
// runner the tests replace.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../collect/run.mjs';
import { nodePath, scriptPath } from '../hooks/install.mjs';
import { expandHome, homeDir } from '../index/config.mjs';
import { NODE_FLAGS } from './launchd.mjs';

export const UNIT = 'flightdeck.service';
// The service manager has none of the shell's variables.
const CARRIED = ['PATH', 'FLIGHTDECK_DESKTOP_SESSIONS', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME'];

export const unitPath = (env) =>
  path.join(
    path.resolve(expandHome(env.FLIGHTDECK_SYSTEMD_UNITS || path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'systemd', 'user'))),
    UNIT,
  );

// A value inside a unit file: `%` starts a specifier, `$` a variable, and quotes keep spaces.
const quoted = (value) => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%')}"`;
const argument = (value) => quoted(value).replaceAll('$', '$$$$');

export function unitText({ env, node = nodePath(), script = scriptPath() }) {
  const variables = [...CARRIED.filter((name) => env[name]).map((name) => [name, env[name]]), ['FLIGHTDECK_HOME', homeDir(env)]];
  return `[Unit]
Description=Flightdeck, the board for your coding agents
StartLimitIntervalSec=300
StartLimitBurst=10

[Service]
ExecStart=${[node, ...NODE_FLAGS, script, 'daemon'].map(argument).join(' ')}
${variables.map(([name, value]) => `Environment=${quoted(`${name}=${value}`)}`).join('\n')}
Restart=on-failure
RestartSec=5
# Autopilot runs are the user's work: a restart of the board leaves them alone.
KillMode=process

[Install]
WantedBy=default.target
`;
}

export const systemctl = (args) => run('systemctl', ['--user', ...args]);

export async function status(env, { runner = systemctl } = {}) {
  const file = unitPath(env);
  const result = await runner(['show', UNIT, '--property=LoadState,ActiveState,MainPID']);
  const value = (name) => new RegExp(`^${name}=(.*)$`, 'm').exec(result.stdout ?? '')?.[1];
  const pid = Number(value('MainPID')) || null;
  const running = result.code === 0 && value('ActiveState') === 'active' && pid !== null;
  return {
    file, installed: fs.existsSync(file), loaded: result.code === 0 && value('LoadState') === 'loaded', running,
    pid: running ? pid : null,
  };
}

const failed = (what, { stderr, missing }) =>
  new Error(missing ? 'this system has no systemd: run fdeck daemon yourself, or start it from your session\'s autostart'
    : `systemctl ${what} failed: ${String(stderr).trim().split('\n')[0].slice(0, 200)}`);

export async function install(env, { runner = systemctl, paths = {} } = {}) {
  const file = unitPath(env);
  // Asked first, so that nothing is written where there is no user service manager.
  const asked = await runner(['show', '--property=Version']);
  if (asked.code !== 0) throw failed('--user', asked);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(homeDir(env), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, unitText({ env, ...paths }), { mode: 0o644 });
  for (const args of [['daemon-reload'], ['enable', UNIT], ['restart', UNIT]]) {
    const result = await runner(args);
    if (result.code !== 0) throw failed(args[0], result);
  }
  return status(env, { runner });
}

export async function uninstall(env, { runner = systemctl } = {}) {
  const file = unitPath(env);
  const before = await status(env, { runner });
  if (before.loaded) {
    const result = await runner(['disable', '--now', UNIT]);
    if (result.code !== 0) throw failed('disable', result);
  }
  fs.rmSync(file, { force: true });
  if (before.loaded) await runner(['daemon-reload']);
  return before.installed || before.loaded;
}

export const start = async (runner = systemctl) => (await runner(['start', UNIT])).code === 0;
export const restart = async (runner = systemctl) => (await runner(['restart', '--no-block', UNIT])).code === 0;

// Whether the installed unit is this data dir's.
export function serves(env) {
  try {
    return fs.readFileSync(unitPath(env), 'utf8').includes(`Environment=${quoted(`FLIGHTDECK_HOME=${homeDir(env)}`)}\n`);
  } catch {
    return false;
  }
}
