// Adds Flightdeck's hooks to the tools' user settings, and takes them out. Everything else in those files is the
// user's: it is never dropped or reordered, and a file that needs no change is not rewritten.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { claudeDir, codexDir } from '../index/activity.mjs';
import { expandHome } from '../index/config.mjs';
import { CLAUDE_MATCHER } from './events.mjs';
import { readJson, readSessionFiles, writeJson } from './session-files.mjs';
import { replaceFile } from '../platform/files.mjs';

const HOOKS = {
  claude: ['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'PostToolUse', 'Stop', 'StopFailure', 'SessionEnd'],
  codex: ['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'Stop', 'Interrupt', 'SessionEnd'],
  cursor: ['beforeSubmitPrompt', 'stop', 'sessionEnd'],
};
// The only tool hook, limited to tools that run about once a turn.
const MATCHERS = { PostToolUse: CLAUDE_MATCHER };
const TIMEOUT_SECONDS = 5;
// The ask hook waits for the user, who may take a long while; Claude's own prompt has no limit either.
const ASK_TIMEOUT_SECONDS = 86400;
const ASK_MATCHER = 'AskUserQuestion';
const QUIET_MS = 10 * 60 * 1000;

// How an entry of ours is recognised, whatever node or install path it was written with: the state hooks, which are
// silent, and the ask hook, whose output must reach Claude.
const OURS = /^'.*\/bin\/deck\.mjs' hook (claude|codex|cursor) [A-Za-z]+ (>\/dev\/null 2>&1|2>\/dev\/null) \|\| true$/;
// On Windows: a script and its arguments with no shell (Claude Code), or words any shell there reads alike.
const OURS_WINDOWS = /^node "[^"]*[\\/]bin[\\/]deck\.mjs" hook (claude|codex|cursor) [A-Za-z]+$/;
const isOurs = (entry) => {
  if (typeof entry?.command !== 'string') return false;
  if (Array.isArray(entry.args)) return /[\\/]bin[\\/]deck\.mjs$/.test(entry.args[0]) && entry.args[1] === 'hook';
  return OURS.test(entry.command) || OURS_WINDOWS.test(entry.command);
};

const quote = (value) => `'${value.replaceAll("'", `'\\''`)}'`;

// A version manager or `brew upgrade` can delete the resolved path. These links outlive an upgrade.
export function nodePath(execPath = process.execPath, stable = ['/opt/homebrew/bin/node', '/usr/local/bin/node']) {
  const real = (file) => {
    try {
      return fs.realpathSync(file);
    } catch {
      return null;
    }
  };
  const target = real(execPath);
  return stable.find((link) => target && real(link) === target) ?? execPath;
}

export const scriptPath = () => fileURLToPath(new URL('../../bin/deck.mjs', import.meta.url));

// What is installed from a git worktree stops working when that is removed.
export const inWorktree = () => /[\\/]\.claude[\\/]worktrees[\\/]/.test(scriptPath());

// The shell part keeps the promise when Flightdeck cannot even start: silent, and exit 0.
export const hookCommand = (tool, event, { node, script }) =>
  `${quote(node)} ${quote(script)} hook ${tool} ${event} >/dev/null 2>&1 || true`;

// Stdout stays open: this is the one hook whose output Claude reads.
export const askCommand = ({ node, script }) => `${quote(node)} ${quote(script)} hook claude ask 2>/dev/null || true`;

// With no POSIX shell to count on, whatever runs the line: `node` from the PATH and one quoted path.
const windowsCommand = (tool, event, { script }) => `node "${script}" hook ${tool} ${event}`;

// The entry's own fields that say what to run. Claude Code runs a command with `args` directly, with no shell, which is
// the one form that works on a Windows without Git Bash.
function runs(tool, event, paths, platform) {
  const posix = event === 'ask' ? askCommand(paths) : hookCommand(tool, event, paths);
  if (platform !== 'win32') return { command: posix };
  if (tool === 'claude') return { command: paths.node, args: [paths.script, 'hook', tool, event] };
  return { command: windowsCommand(tool, event, paths) };
}

// Codex only where it is used: its folder is there.
const codexHooks = (env) => {
  if (env.FLIGHTDECK_CODEX_HOOKS) return path.resolve(expandHome(env.FLIGHTDECK_CODEX_HOOKS));
  const dir = codexDir(env);
  return fs.existsSync(dir) ? path.join(dir, 'hooks.json') : null;
};

export const targets = (env) => [
  { tool: 'claude', file: path.resolve(expandHome(env.FLIGHTDECK_CLAUDE_SETTINGS || path.join(claudeDir(env), 'settings.json'))) },
  { tool: 'codex', file: codexHooks(env) },
  { tool: 'cursor', file: path.resolve(expandHome(env.FLIGHTDECK_CURSOR_HOOKS || path.join(os.homedir(), '.cursor', 'hooks.json'))) },
].filter(({ file }) => file);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// What the event should hold of ours: one item per hook.
function wanted(tool, event, paths, platform) {
  const hook = { ...runs(tool, event, paths, platform), timeout: TIMEOUT_SECONDS };
  if (tool === 'cursor') return [hook];
  const group = { hooks: [{ type: 'command', ...hook }] };
  const items = [MATCHERS[event] ? { matcher: MATCHERS[event], ...group } : group];
  if (tool === 'claude' && event === 'PermissionRequest') {
    items.push({ matcher: ASK_MATCHER, hooks: [{ type: 'command', ...runs(tool, 'ask', paths, platform), timeout: ASK_TIMEOUT_SECONDS }] });
  }
  return items;
}

// Claude Code nests hooks in matcher groups; Cursor lists them. An "item" is one element of an event's list.
const entriesIn = (tool, item) => (tool === 'cursor' ? [item] : Array.isArray(item?.hooks) ? item.hooks : []);

// The event's list with exactly `wants` of ours in it. An item that already is one of them stays where it is; any
// other item of ours goes (what the user put beside our entry in the same group stays); what is missing is added at
// the end. The user's own items are never touched.
function mergeEvent(tool, items, wants) {
  const missing = [...wants];
  const next = [];
  for (const item of items) {
    const entries = entriesIn(tool, item);
    if (!entries.some(isOurs)) {
      next.push(item);
      continue;
    }
    const at = missing.findIndex((want) => isDeepStrictEqual(want, item));
    if (at >= 0) {
      missing.splice(at, 1);
      next.push(item);
      continue;
    }
    const kept = entries.filter((entry) => !isOurs(entry));
    if (tool !== 'cursor' && kept.length) next.push({ ...item, hooks: kept });
  }
  return [...next, ...missing];
}

export function mergeHooks(config, tool, paths, { remove = false, platform = process.platform } = {}) {
  if (config.hooks !== undefined && !isObject(config.hooks)) throw new Error('"hooks" is not an object');
  const next = structuredClone(config);
  const hooks = (next.hooks ??= {});
  const events = remove ? [] : HOOKS[tool];
  let removedAny = false;
  for (const event of new Set([...Object.keys(hooks), ...events])) {
    const items = hooks[event] ?? [];
    if (!Array.isArray(items)) {
      if (events.includes(event)) throw new Error(`"hooks.${event}" is not a list`);
      continue;
    }
    const wants = events.includes(event) ? wanted(tool, event, paths, platform) : [];
    const merged = mergeEvent(tool, items, wants);
    removedAny ||= items.some((item) => entriesIn(tool, item).some(isOurs));
    if (isDeepStrictEqual(merged, items)) continue;
    if (merged.length) hooks[event] = merged;
    else delete hooks[event];
  }
  if (!Object.keys(hooks).length && (removedAny || config.hooks === undefined)) delete next.hooks;
  if (!remove && tool === 'cursor' && next.version === undefined) return { version: 1, ...next };
  return next;
}

function readSettings(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`cannot read ${file}: ${error.code}`);
    // A link to nowhere is not a missing file: writing would replace the link.
    if (fs.lstatSync(file, { throwIfNoEntry: false })) throw new Error(`${file} is a broken link, left untouched`);
    return { text: null, config: {} };
  }
  if (!text.trim()) return { text, config: {} };
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON, left untouched`);
  }
  if (!isObject(config)) throw new Error(`${file} does not hold a JSON object, left untouched`);
  return { text, config };
}

function format(config, previous) {
  const indent = /^([ \t]+)"/m.exec(previous ?? '')?.[1] ?? '  ';
  const newline = previous && !previous.endsWith('\n') ? '' : '\n';
  return `${JSON.stringify(config, null, indent)}${newline}`;
}

// What would change in each file. Both are read and checked before either is written.
export function planInstall(env, { remove = false, paths = { node: nodePath(), script: scriptPath() } } = {}) {
  return targets(env).map(({ tool, file }) => {
    const { text, config } = readSettings(file);
    let merged;
    try {
      merged = mergeHooks(config, tool, paths, { remove });
    } catch (error) {
      throw new Error(`${file}: ${error.message}, left untouched`);
    }
    const changed = !isDeepStrictEqual(merged, config) && !(remove && text === null);
    return { tool, file, changed, before: text, after: changed ? format(merged, text) : text, config: merged };
  });
}

// Returns the backup's path when this call made one: only the first change of a file does.
export function writeSettings({ file, before, after }) {
  const target = before === null ? file : fs.realpathSync(file);
  let backup = null;
  let mode = 0o600;
  if (before !== null) {
    mode = fs.statSync(target).mode & 0o777;
    try {
      fs.copyFileSync(target, `${file}.flightdeck-bak`, fs.constants.COPYFILE_EXCL);
      backup = `${file}.flightdeck-bak`;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, after, { mode });
    fs.chmodSync(temp, mode);
    replaceFile(temp, target);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
  return backup;
}

const installFile = (home) => path.join(home, 'install.json');

// `at` is when the hooks as they are now were installed: reinstalling without a change keeps it. `created`
// remembers that there was no settings file before, so that `--remove` can leave none behind.
export function recordInstall(home, plans, { remove, now }) {
  const state = readJson(installFile(home)) ?? {};
  for (const { tool, changed, before } of plans) {
    if (remove) delete state[tool];
    else if (changed || !state[tool]) {
      state[tool] = { at: new Date(now).toISOString(), created: state[tool]?.created ?? before === null };
    }
  }
  writeJson(installFile(home), state);
}

// True when this removal leaves only what Flightdeck itself put into a file it created.
export function leavesNothing(home, { tool, config }) {
  const empty = tool === 'cursor' ? { version: 1 } : {};
  return Boolean(readJson(installFile(home))?.[tool]?.created) && isDeepStrictEqual(config, empty);
}

// Tools whose hooks went in over 10 minutes ago and have not reported since: the hooks may be dying silently.
export function quietTools(home, now) {
  const state = readJson(installFile(home)) ?? {};
  const sessions = readSessionFiles(home);
  return Object.entries(state)
    .filter(([, install]) => now - Date.parse(install?.at) >= QUIET_MS)
    .filter(([tool, install]) => !sessions.some((s) => s.tool === tool && s.lastEvent >= install.at))
    .map(([tool, install]) => ({ tool, since: install.at }));
}

export const quietWarning = ({ tool, since }) =>
  `no ${tool} hook event since fdeck install (${since}): open a new ${tool} session; if it stays missing, see flightdeck.log and run fdeck install again` +
  `${tool === 'codex' ? '. Codex runs a new hook only after you trust it: open it and accept them with /hooks' : ''}`;
