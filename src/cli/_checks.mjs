// What has to be true for Flightdeck to work, each with the command that puts it right. `fdeck doctor` prints them and
// the app shows them the first time.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../collect/run.mjs';
import { findClaude } from '../daemon/autopilot.mjs';
import { planInstall } from '../hooks/install.mjs';
import { readSessionFiles } from '../hooks/session-files.mjs';
import { planSkills } from '../hooks/skill.mjs';
import { expandHome, homeDir, loadConfig } from '../index/config.mjs';
import { listPlugins } from '../index/plugins.mjs';
import { updateStatus } from '../platform/update.mjs';

const NAMES = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor' };

// [{ id, state: 'ok' | 'warn' | 'fail', text, fix }]. `server`: the port the app answers on, or null.
export async function checks(env, { server, gh = true } = {}) {
  const home = homeDir(env);
  const out = [];
  const say = (id, state, text, fix = null) => out.push({ id, state, text, fix });
  let config = null;
  try {
    config = loadConfig(home);
    say('config', 'ok', `settings in ${home}`);
  } catch (error) {
    say('config', 'fail', `config.json cannot be used: ${error.reason ?? error.message}`, `edit ${path.join(home, 'config.json')}`);
  }
  try {
    for (const plan of planInstall(env)) say(`hooks-${plan.tool}`, plan.changed ? (plan.tool === 'cursor' ? 'warn' : 'fail') : 'ok', `${NAMES[plan.tool]} ${plan.changed ? 'does not report its sessions yet' : 'reports its sessions'}`, plan.changed ? 'fdeck install' : null);
    for (const skill of planSkills(env, home)) say(`skill-${skill.tool}`, skill.changed ? 'warn' : 'ok', `${NAMES[skill.tool]} ${skill.changed ? 'has no up-to-date flightdeck skill' : 'knows how to use Flightdeck'}`, skill.changed ? 'fdeck install' : null);
  } catch (error) {
    say('hooks', 'fail', error.message, 'fix that file, then fdeck install');
  }
  if (server) say('daemon', 'ok', `the app answers at http://127.0.0.1:${server}/`);
  else say('daemon', 'fail', 'nothing is watching: the app is not running', 'fdeck daemon install');
  let seen = false;
  try {
    seen = readSessionFiles(home).length > 0;
  } catch {
    // Said as none seen.
  }
  say('sessions', seen ? 'ok' : 'warn', seen ? 'sessions are being seen' : 'no agent session seen yet', seen ? null : 'open a new Claude Code or Codex session');
  const roots = (config?.roots ?? []).filter((root) => fs.existsSync(expandHome(root)));
  if (config) say('roots', roots.length ? 'ok' : 'warn', roots.length ? `looks for projects in ${roots.join(', ')}` : 'none of the folders to look for projects in is there', roots.length ? null : 'fdeck config set roots \'["~/<your projects folder>"]\'');
  const claude = findClaude(env);
  say('claude', claude ? 'ok' : 'warn', claude ? 'autopilot can run Claude Code' : 'autopilot cannot find Claude Code', claude ? null : 'install Claude Code, or add it to the PATH and run fdeck daemon install');
  if (gh) {
    const auth = await run('gh', ['auth', 'token'], { env });
    say('gh', auth.code === 0 ? 'ok' : 'warn', auth.code === 0 ? 'gh can read pull requests' : auth.missing ? 'gh is not installed: pull requests show as unknown (optional)' : 'gh is not signed in: pull requests show as unknown (optional)', auth.code === 0 ? null : auth.missing ? 'https://cli.github.com' : 'gh auth login');
  }
  for (const plugin of listPlugins(home).filter((each) => each.error)) say(`plugin-${plugin.name}`, 'warn', `plugin ${plugin.name}: ${plugin.error}`, `edit it in ${path.join(home, 'plugins', plugin.name)}`);
  const update = updateStatus(home);
  if (update.available) say('update', 'warn', `Flightdeck ${update.latest} is available (this is ${update.current})`, 'fdeck update');
  return out;
}

// Folders people keep their projects in, that are there and hold a git repo.
export function likelyRoots(home = os.homedir()) {
  const names = ['projects', 'Projects', 'code', 'Code', 'dev', 'Developer', 'src', 'repos', 'git', 'workspace', 'work', 'Documents/GitHub', 'Documents/projects', 'source/repos'];
  const seen = new Set();
  return names.filter((name) => {
    const dir = path.join(home, name);
    try {
      const real = fs.realpathSync.native(dir);
      if (seen.has(real)) return false;
      seen.add(real);
      return fs.readdirSync(dir, { withFileTypes: true }).slice(0, 300).some((entry) => entry.isDirectory() && fs.existsSync(path.join(dir, entry.name, '.git')));
    } catch {
      return false;
    }
  }).map((name) => `~/${name}`);
}
