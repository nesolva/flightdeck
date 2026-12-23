// New versions of Flightdeck: once a day the daemon asks the npm registry which is the last one, and the app offers it.
// The question carries nothing about the user or the machine. Updating runs only when asked to: npm (or git, in a
// checkout) puts the new version in place, `fdeck install` brings the hooks and the skill up to date, and the daemon
// starts again on it. What is installed is always the version that was found here, never one a request names.
import fs from 'node:fs';
import path from 'node:path';
import { firstLine, run } from '../collect/run.mjs';
import { nodePath, scriptPath } from '../hooks/install.mjs';
import { readJson, writeJson } from '../hooks/session-files.mjs';

const PACKAGE = '@nesolva/flightdeck';
const LATEST = `https://registry.npmjs.org/${PACKAGE.replace('/', '%2f')}/latest`;
const DAY_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 60 * 60 * 1000;
const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;

export const currentVersion = (script = scriptPath()) => JSON.parse(fs.readFileSync(path.join(path.dirname(script), '..', 'package.json'), 'utf8')).version;

export function isNewer(candidate, current) {
  if (!VERSION.test(candidate ?? '')) return false;
  const parts = (value) => value.split('-')[0].split('.').map(Number);
  const [a, b] = [parts(candidate), parts(current)];
  const at = a.findIndex((value, i) => value !== b[i]);
  return at < 0 ? current.includes('-') : a[at] > b[at];
}

// How this copy was installed: with `npm i -g` (and under which prefix), as a git checkout, or another way.
export function installation(script = scriptPath(), platform = process.platform) {
  const root = path.dirname(path.dirname(script));
  const tail = path.join(...(platform === 'win32' ? [] : ['lib']), 'node_modules', '@nesolva', 'flightdeck');
  if (root.endsWith(`${path.sep}${tail}`)) return { kind: 'npm', root, prefix: root.slice(0, -tail.length - 1) || path.sep };
  return { kind: fs.existsSync(path.join(root, '.git')) ? 'git' : 'other', root };
}

const stateFile = (home) => path.join(home, 'update.json');
const readState = (home) => {
  try {
    return readJson(stateFile(home)) ?? {};
  } catch {
    return {};
  }
};

const COMMANDS = { npm: `npm i -g ${PACKAGE} && fdeck install && fdeck daemon install`, git: 'git pull && fdeck install && fdeck daemon install' };

// What the app and `fdeck update` say: { current, latest, available, checkedAt, how, command, error, last }.
export function updateStatus(home, { script = scriptPath(), platform } = {}) {
  const current = currentVersion(script);
  const { latest = null, checkedAt = null, error = null, last = null } = readState(home);
  const { kind } = installation(script, platform);
  return { current, latest, available: isNewer(latest, current), checkedAt, how: kind, command: COMMANDS[kind] ?? COMMANDS.npm, error, last };
}

// Asks when the last answer is a day old, or now with `force`.
export async function checkUpdate(home, { force = false, now = Date.now(), get = fetch, script } = {}) {
  const state = readState(home);
  const age = now - (Date.parse(state.checkedAt) || 0);
  if (!force && age >= 0 && age < (state.error ? RETRY_MS : DAY_MS)) return updateStatus(home, { script });
  let next;
  try {
    const answer = await get(LATEST, { signal: AbortSignal.timeout(10_000), headers: { accept: 'application/json' } });
    if (!answer.ok) throw new Error(`the registry answered ${answer.status}`);
    const { version } = await answer.json();
    if (!VERSION.test(version ?? '')) throw new Error('the registry gave no version');
    next = { latest: version, error: null };
  } catch (error) {
    next = { error: String(error.cause?.code ?? error.message).slice(0, 120) };
  }
  writeJson(stateFile(home), { ...readState(home), ...next, checkedAt: new Date(now).toISOString() });
  return updateStatus(home, { script });
}

// npm as a script for this node: it has no .exe on Windows, and nothing here runs a shell.
export function npmScript(node = process.execPath, platform = process.platform) {
  const dir = path.dirname(fs.realpathSync(node));
  const places = platform === 'win32' ? [path.join(dir, 'node_modules')] : [path.join(dir, '..', 'lib', 'node_modules'), '/opt/homebrew/lib/node_modules', '/usr/local/lib/node_modules', '/usr/lib/node_modules', '/usr/share/nodejs'];
  return places.map((place) => path.join(place, 'npm', 'bin', 'npm-cli.js')).find((file) => fs.existsSync(file)) ?? null;
}

// Puts the version found in place. Returns { ok, version } or { ok: false, error }: nothing half-done is hidden.
export async function applyUpdate(home, { env = process.env, script = scriptPath(), runner = run, npm = npmScript(), now = Date.now(), platform } = {}) {
  const { available, latest, current, how, command } = updateStatus(home, { script, platform });
  const finish = (result) => {
    writeJson(stateFile(home), { ...readState(home), last: { from: current, to: latest, at: new Date(now).toISOString(), error: result.error ?? null } });
    return result;
  };
  if (!available) return { ok: false, error: 'this is already the last version' };
  const { root, prefix } = installation(script, platform);
  const said = (result) => firstLine(result.stderr.split('\n').find((each) => /\S/.test(each)) ?? '') || 'it failed';
  if (how === 'npm') {
    if (!npm) return finish({ ok: false, error: `npm was not found: run ${command}` });
    const result = await runner(process.execPath, [npm, 'install', '--global', '--prefix', prefix, '--no-fund', '--no-audit', `${PACKAGE}@${latest}`], { env, cwd: home, timeout: 300_000 });
    if (result.code !== 0) {
      const denied = /EACCES|EPERM/.test(result.stderr);
      return finish({ ok: false, error: denied ? `no permission to write in ${prefix}: run ${command}` : `npm: ${said(result)}` });
    }
  } else if (how === 'git') {
    // Only a checkout with nothing of the user's in it moves, and only forward.
    const git = (...args) => runner('git', ['-C', root, ...args], { env, timeout: 120_000 });
    const status = await git('status', '--porcelain', '--untracked-files=no');
    if (status.code !== 0 || status.stdout.trim()) return finish({ ok: false, error: `${root} has changes of yours: update it by hand` });
    const pull = await git('pull', '--ff-only', '--quiet');
    if (pull.code !== 0) return finish({ ok: false, error: `git: ${said(pull)}` });
    if (isNewer(latest, currentVersion(script))) return finish({ ok: false, error: `${root} follows a branch that is not at ${latest} yet` });
  } else return finish({ ok: false, error: `Flightdeck was not installed with npm: run ${command}` });
  // With the new version's own code. What it could not do is told; the new version is in place either way.
  const install = await runner(nodePath(), [script, 'install'], { env, timeout: 120_000 });
  return finish({ ok: true, version: latest, ...(install.code === 0 ? {} : { error: `installed, but fdeck install said: ${said(install)}` }) });
}
