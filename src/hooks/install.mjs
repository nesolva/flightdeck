// Adds Flightdeck's hooks to the tools' user settings, and takes them out. Everything else in those files is the
// user's: it is never dropped or reordered, and a file that needs no change is not rewritten.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { expandHome } from '../index/config.mjs';
import { CLAUDE_MATCHER } from './events.mjs';
import { readJson, readSessionFiles, writeJson } from './session-files.mjs';

const HOOKS = {
  claude: ['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'PostToolUse', 'Stop', 'StopFailure', 'SessionEnd'],
  cursor: ['beforeSubmitPrompt', 'stop', 'sessionEnd'],
};
// The only tool hook, limited to tools that run about once a turn (conventions.md).
const MATCHERS = { PostToolUse: CLAUDE_MATCHER };
const TIMEOUT_SECONDS = 5;
const QUIET_MS = 10 * 60 * 1000;

// How an entry of ours is recognised, whatever node or install path it was written with.
const OURS = /^'.*\/bin\/deck\.mjs' hook (claude|cursor) [A-Za-z]+ >\/dev\/null 2>&1 \|\| true$/;
const isOurs = (entry) => typeof entry?.command === 'string' && OURS.test(entry.command);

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

// The shell part keeps the promise when Flightdeck cannot even start: silent, and exit 0.
export const hookCommand = (tool, event, { node, script }) =>
  `${quote(node)} ${quote(script)} hook ${tool} ${event} >/dev/null 2>&1 || true`;

export const targets = (env) => [
  { tool: 'claude', file: path.resolve(expandHome(env.FLIGHTDECK_CLAUDE_SETTINGS || path.join(os.homedir(), '.claude', 'settings.json'))) },
  { tool: 'cursor', file: path.resolve(expandHome(env.FLIGHTDECK_CURSOR_HOOKS || path.join(os.homedir(), '.cursor', 'hooks.json'))) },
];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function wanted(tool, event, paths) {
  const hook = { command: hookCommand(tool, event, paths), timeout: TIMEOUT_SECONDS };
  if (tool === 'cursor') return hook;
  const group = { hooks: [{ type: 'command', ...hook }] };
  return MATCHERS[event] ? { matcher: MATCHERS[event], ...group } : group;
}

// Claude Code nests hooks in matcher groups; Cursor lists them. An "item" is one element of an event's list.
const entriesIn = (tool, item) => (tool === 'cursor' ? [item] : Array.isArray(item?.hooks) ? item.hooks : []);

function withoutOurs(tool, items) {
  return items.flatMap((item) => {
    const entries = entriesIn(tool, item);
    const kept = entries.filter((entry) => !isOurs(entry));
    if (kept.length === entries.length) return [item];
    return tool === 'cursor' || !kept.length ? [] : [{ ...item, hooks: kept }];
  });
}

// True when the event already holds exactly one entry of ours, the wanted one.
function upToDate(tool, items, want) {
  const holding = items.filter((item) => entriesIn(tool, item).some(isOurs));
  if (holding.length !== 1) return false;
  const [item] = holding;
  const ours = entriesIn(tool, item).filter(isOurs);
  if (ours.length !== 1) return false;
  if (tool === 'cursor') return isDeepStrictEqual(item, want);
  return (item.matcher ?? '') === (want.matcher ?? '') && isDeepStrictEqual(ours[0], want.hooks[0]);
}

export function mergeHooks(config, tool, paths, { remove = false } = {}) {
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
    const want = events.includes(event) ? wanted(tool, event, paths) : null;
    if (want && upToDate(tool, items, want)) continue;
    const kept = withoutOurs(tool, items);
    const removed = !isDeepStrictEqual(kept, items);
    removedAny ||= removed;
    if (want) hooks[event] = [...kept, want];
    else if (removed && !kept.length) delete hooks[event];
    else if (removed) hooks[event] = kept;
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
    fs.renameSync(temp, target);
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
  `no ${tool} hook event since fdeck install (${since}): open a new ${tool} session; if it stays missing, see flightdeck.log and run fdeck install again`;
