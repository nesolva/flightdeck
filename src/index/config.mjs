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

// A missing file means defaults. Unknown keys are kept.
export function loadConfig(home = homeDir()) {
  const file = path.join(home, 'config.json');
  let user = {};
  try {
    user = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`cannot read ${file}: ${error.message}`);
  }
  if (!isObject(user)) throw new Error(`${file}: expected a JSON object`);
  const config = { ...DEFAULTS, ...user };
  for (const [key, value] of Object.entries(DEFAULTS)) {
    if (isObject(value)) config[key] = { ...value, ...user[key] };
  }
  for (const key of ['roots', 'exclude']) {
    if (!isStringList(config[key])) throw new Error(`${file}: "${key}" must be a list of strings`);
  }
  const projects = config.projects ?? {};
  if (!isObject(projects) || !Object.values(projects).every(isStringList)) {
    throw new Error(`${file}: "projects" must map a name to a list of globs`);
  }
  return config;
}
