// The entry that starts the daemon at logon on Windows: a value under the user's own Run key, which needs no
// administrator. `reg` runs with an argument array, through a runner the tests replace. Nothing restarts a daemon that
// dies: `fdeck app` and the next logon do.
import { run } from '../collect/run.mjs';
import { nodePath, scriptPath } from '../hooks/install.mjs';
import { homeDir } from '../index/config.mjs';
import { system32 } from '../platform/open.mjs';
import { NODE_FLAGS } from './launchd.mjs';

const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const NAME = 'Flightdeck';

// A path on Windows never holds a quote, and one at the end of a quoted argument must not follow a backslash.
const quoted = (value) => `"${value.replace(/\\+$/, '')}"`;

// `conhost --headless` keeps a console window from showing. The data dir goes as an option: the key holds no variables.
export const runLine = ({ env, node = nodePath(), script = scriptPath() }) =>
  [quoted(system32('conhost.exe', env)), '--headless', quoted(node), ...NODE_FLAGS, quoted(script), 'daemon', '--home', quoted(homeDir(env))].join(' ');

export const reg = (args) => run(system32('reg.exe'), args);

const current = async (runner) => {
  const { code, stdout } = await runner(['query', KEY, '/v', NAME]);
  return code === 0 ? /\sREG_SZ\s+(.*?)\s*$/m.exec(stdout)?.[1] ?? null : null;
};

const processRuns = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export async function status(env, { runner = reg, pidOf = () => null } = {}) {
  const line = await current(runner);
  const pid = await pidOf(env);
  const running = pid !== null && processRuns(pid);
  return { file: `${KEY}\\${NAME}`, installed: line !== null, loaded: line !== null, running, pid: running ? pid : null };
}

// `launch(env)` starts the daemon now: the key only counts at the next logon.
export async function install(env, { runner = reg, paths = {}, stop = async () => {}, launch = async () => {} } = {}) {
  const { code, stderr } = await runner(['add', KEY, '/v', NAME, '/t', 'REG_SZ', '/d', runLine({ env, ...paths }), '/f']);
  if (code !== 0) throw new Error(`the logon entry was not written: ${String(stderr).trim().slice(0, 200)}`);
  await stop(env);
  await launch(env);
  return status(env, { runner });
}

export async function uninstall(env, { runner = reg, stop = async () => {} } = {}) {
  const line = await current(runner);
  if (line === null) return false;
  const { code, stderr } = await runner(['delete', KEY, '/v', NAME, '/f']);
  if (code !== 0) throw new Error(`the logon entry was not removed: ${String(stderr).trim().slice(0, 200)}`);
  if (line === runLine({ env })) await stop(env);
  return true;
}
