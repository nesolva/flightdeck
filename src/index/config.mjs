import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULTS = {
  roots: ['~/projects'],
  exclude: ['**/.claude/worktrees/**', '**/node_modules/**', '**/.planning/**', '**/test/fixtures/**'],
  notify: { states: ['permission', 'asked'], afterMinutes: 5 },
  staleDays: 3,
  silentMinutes: 20,
  appearance: { theme: 'system', animateHeaders: true, animateCards: false },
  doneHiddenDays: 7,
  buildDirs: ['target', 'node_modules', 'dist', '.next', 'build'],
  cache: { ghSeconds: 180, localciSeconds: 120 },
  cleanup: { deleteRemoteBranch: true, hideSession: true },
};

export function expandHome(value) {
  if (value === '~') return os.homedir();
  return value.startsWith('~/') ? path.join(os.homedir(), value.slice(2)) : value;
}

export function homeDir(env = process.env) {
  return path.resolve(expandHome(env.FLIGHTDECK_HOME || '~/.flightdeck'));
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isStringList = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');

// What is wrong with the file, said without quoting it. `reason` is safe for a log.
function invalid(message, reason) {
  return Object.assign(new Error(message), { reason });
}

// A missing file means defaults. Unknown keys are kept. A bad `notify` value falls back to its default, and `warn`
// hears about each one.
export function loadConfig(home = homeDir(), { warn = () => {} } = {}) {
  const file = path.join(home, 'config.json');
  let user = {};
  try {
    user = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw invalid(`cannot read ${file}: ${error.message}`, error instanceof SyntaxError ? 'not valid JSON' : `cannot be read (${error.code ?? error.name})`);
    }
  }
  if (!isObject(user)) throw invalid(`${file}: expected a JSON object`, 'expected a JSON object');
  const config = { ...DEFAULTS, ...user };
  for (const [key, value] of Object.entries(DEFAULTS)) {
    if (isObject(value)) config[key] = { ...value, ...user[key] };
  }
  for (const key of ['roots', 'exclude']) {
    if (!isStringList(config[key])) throw invalid(`${file}: "${key}" must be a list of strings`, `"${key}" must be a list of strings`);
  }
  const projects = config.projects ?? {};
  if (!isObject(projects) || !Object.values(projects).every(isStringList)) {
    throw invalid(`${file}: "projects" must map a name to a list of globs`, '"projects" must map a name to a list of globs');
  }
  const { afterMinutes, states } = config.notify;
  if (typeof afterMinutes !== 'number' || !Number.isFinite(afterMinutes) || afterMinutes < 0) {
    warn(`notify.afterMinutes must be a number of minutes, 0 or more: using ${DEFAULTS.notify.afterMinutes}`);
    config.notify.afterMinutes = DEFAULTS.notify.afterMinutes;
  }
  if (!isStringList(states)) {
    warn('notify.states must be a list of states: using the default');
    config.notify.states = [...DEFAULTS.notify.states];
  }
  for (const key of ['deleteRemoteBranch', 'hideSession']) {
    if (typeof config.cleanup[key] !== 'boolean') {
      warn(`cleanup.${key} must be true or false: using ${DEFAULTS.cleanup[key]}`);
      config.cleanup[key] = DEFAULTS.cleanup[key];
    }
  }
  return config;
}
