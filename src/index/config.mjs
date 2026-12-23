import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULTS = {
  roots: ['~/projects'],
  exclude: ['**/.claude/worktrees/**', '**/node_modules/**', '**/.planning/**', '**/test/fixtures/**', '**/templates/ROADMAP.md'],
  notify: { states: ['permission', 'asked'], afterMinutes: 5, sound: false },
  projectsIgnored: [],
  reviewsIgnored: [],
  staleDays: 3,
  abandonedDays: 14,
  silentMinutes: 20,
  appearance: { theme: 'system', language: 'auto', animateHeaders: true, animateCards: false },
  doneHiddenDays: 7,
  buildDirs: ['target', 'node_modules', 'dist', '.next', 'build'],
  cache: { ghSeconds: 180, localciSeconds: 120 },
  cleanup: { deleteRemoteBranch: true, hideSession: true },
  // What the daemon may do with the roadmaps whose autopilot is on. `enabled` false holds them all.
  autopilot: { enabled: true, permissionMode: 'acceptEdits', parallel: 2, maxMinutes: 60, maxBudgetUsd: 0, model: '', allowedTools: [] },
  // Asking the npm registry, once a day, whether there is a newer Flightdeck.
  updates: { check: true },
};

export function expandHome(value) {
  if (value === '~') return os.homedir();
  return /^~[\\/]/.test(value) ? path.join(os.homedir(), value.slice(2)) : value;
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
  return configFrom(user, { file, warn });
}

// The effective config for the file's own object: what `loadConfig` returns, and what a settings write checks its
// result with before writing it.
export function configFrom(user, { file = 'config.json', warn = () => {} } = {}) {
  if (!isObject(user)) throw invalid(`${file}: expected a JSON object`, 'expected a JSON object');
  const config = { ...DEFAULTS, ...user };
  for (const [key, value] of Object.entries(DEFAULTS)) {
    if (isObject(value)) config[key] = { ...value, ...user[key] };
  }
  for (const key of ['roots', 'exclude', 'projectsIgnored', 'reviewsIgnored', 'buildDirs']) {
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
  if (!LANGUAGES.includes(config.appearance.language)) {
    warn(`appearance.language is one of ${LANGUAGES.join(', ')}: using ${DEFAULTS.appearance.language}`);
    config.appearance.language = DEFAULTS.appearance.language;
  }
  const [fewest, most] = RANGES.abandonedDays;
  if (!Number.isInteger(config.abandonedDays) || config.abandonedDays < fewest || config.abandonedDays > most) {
    warn(`abandonedDays must be a whole number of days from ${fewest} to ${most}: using ${DEFAULTS.abandonedDays}`);
    config.abandonedDays = DEFAULTS.abandonedDays;
  }
  for (const key of ['deleteRemoteBranch', 'hideSession']) {
    if (typeof config.cleanup[key] !== 'boolean') {
      warn(`cleanup.${key} must be true or false: using ${DEFAULTS.cleanup[key]}`);
      config.cleanup[key] = DEFAULTS.cleanup[key];
    }
  }
  for (const [key, valid] of Object.entries(AUTOPILOT)) {
    if (!valid(config.autopilot[key])) {
      warn(`autopilot.${key} is not a value it can have: using the default`);
      config.autopilot[key] = DEFAULTS.autopilot[key];
    }
  }
  return config;
}

// Never a mode that skips every permission: what autopilot runs, nobody is watching.
export const PERMISSION_MODES = ['acceptEdits', 'auto', 'dontAsk'];
const inRange = (value, [min, max]) => Number.isInteger(value) && value >= min && value <= max;
const TOOL_RULE = /^[A-Za-z][\w-]*(?:\([^()\0-\x1f]{1,200}\))?$/;
const AUTOPILOT = {
  enabled: (value) => typeof value === 'boolean',
  permissionMode: (value) => PERMISSION_MODES.includes(value),
  parallel: (value) => inRange(value, RANGES['autopilot.parallel']),
  maxMinutes: (value) => inRange(value, RANGES['autopilot.maxMinutes']),
  maxBudgetUsd: (value) => inRange(value, RANGES['autopilot.maxBudgetUsd']),
  model: (value) => typeof value === 'string' && /^[\w.[\]-]{0,80}$/.test(value),
  allowedTools: (value) => isStringList(value) && value.length <= 40 && value.every((rule) => TOOL_RULE.test(rule)),
};

// ---- the keys the app may change ----

export const NOTIFY_STATES = ['asked', 'permission', 'done', 'changes asked', 'stuck'];
export const THEMES = ['system', 'light', 'dark'];
export const LANGUAGES = ['auto', 'es', 'en'];
export const RANGES = { 'notify.afterMinutes': [0, 120], staleDays: [1, 60], silentMinutes: [5, 240], abandonedDays: [1, 365],
  'autopilot.parallel': [1, 6], 'autopilot.maxMinutes': [5, 480], 'autopilot.maxBudgetUsd': [0, 500] };
const BOOLEANS = ['notify.sound', 'appearance.animateHeaders', 'appearance.animateCards', 'cleanup.deleteRemoteBranch', 'cleanup.hideSession',
  'autopilot.enabled', 'updates.check'];
export const SETTING_KEYS = [
  'roots', 'exclude', 'projects', 'projectsIgnored', 'reviewsIgnored', 'notify.states', ...Object.keys(RANGES), 'appearance.theme', 'appearance.language',
  'buildDirs', 'autopilot.permissionMode', 'autopilot.model', 'autopilot.allowedTools', ...BOOLEANS,
];

// A build folder is a plain folder name: cleanup deletes it inside a worktree, so it can never reach outside one.
export const plainFolderName = (name) =>
  typeof name === 'string' && name.length > 0 && name.length <= 100 && !/[/\\*?[\]{}!\0]/.test(name) &&
  name !== '.' && name !== '..' && name !== '.git';

// Each ** can make a match search many ways: a few are plenty for a folder pattern.
const MAX_STARS = 4;
const fewStars = (globs) => globs.every((glob) => (glob.match(/\*\*/g) ?? []).length <= MAX_STARS);

const textList = (value, max = 200) =>
  Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim() && item.length <= max);

// What is wrong with one setting's new value, as { error, message } (English for the API, Spanish for the app), or
// null. `roots` are checked against the disk by the settings write; here only their shape.
export function settingError(key, value) {
  const bad = (error, message) => ({ error, message });
  if (BOOLEANS.includes(key)) return typeof value === 'boolean' ? null : bad(`${key} is true or false`, 'Tiene que ser sí o no.');
  if (RANGES[key]) {
    const [min, max] = RANGES[key];
    return Number.isInteger(value) && value >= min && value <= max ? null
      : bad(`${key} is a whole number from ${min} to ${max}`, `Tiene que ser un número entero entre ${min} y ${max}.`);
  }
  switch (key) {
    case 'appearance.theme':
      return THEMES.includes(value) ? null : bad(`appearance.theme is one of ${THEMES.join(', ')}`, 'Elegí Sistema, Claro u Oscuro.');
    case 'appearance.language':
      return LANGUAGES.includes(value) ? null : bad(`appearance.language is one of ${LANGUAGES.join(', ')}`, 'Elegí Automático, Español o English.');
    case 'autopilot.permissionMode':
      return AUTOPILOT.permissionMode(value) ? null : bad(`autopilot.permissionMode is one of ${PERMISSION_MODES.join(', ')}`, 'Ese modo de permisos no se puede usar sin nadie mirando.');
    case 'autopilot.model':
      return AUTOPILOT.model(value) ? null : bad('autopilot.model is a model name, or empty', 'Escribí el nombre de un modelo, o dejalo vacío.');
    case 'autopilot.allowedTools':
      return AUTOPILOT.allowedTools(value) ? null
        : bad('autopilot.allowedTools is a list of tool rules, like Bash(npm test *)', 'Cada línea es una regla de Claude Code, como Bash(npm test *).');
    case 'notify.states':
      return Array.isArray(value) && value.every((state) => NOTIFY_STATES.includes(state)) && new Set(value).size === value.length ? null
        : bad(`notify.states holds only ${NOTIFY_STATES.join(', ')}`, 'Ese aviso no existe.');
    case 'roots':
      if (!textList(value, 1000)) return bad('roots is a list of folder paths', 'Escribí la ruta de una carpeta.');
      return value.length ? null : bad('at least one root stays', 'Tiene que quedar al menos una carpeta.');
    case 'exclude':
      if (!textList(value)) return bad('exclude is a list of globs', 'Cada línea es un patrón, sin líneas vacías.');
      return fewStars(value) ? null : bad(`an exclude glob has at most ${MAX_STARS} **`, `Un patrón puede tener como mucho ${MAX_STARS} **.`);
    case 'projectsIgnored':
      return textList(value, 100) ? null : bad('projectsIgnored is a list of names', 'Cada entrada es un nombre.');
    case 'reviewsIgnored':
      if (!textList(value, 100)) return bad('reviewsIgnored is a list of repo-name globs', 'Cada línea es un patrón de nombre de repo.');
      return fewStars(value) ? null
        : bad(`a reviewsIgnored glob has at most ${MAX_STARS} **`, `Un patrón puede tener como mucho ${MAX_STARS} **.`);
    case 'buildDirs':
      return Array.isArray(value) && value.every(plainFolderName) ? null
        : bad('buildDirs holds plain folder names (no /, .., glob characters or .git)',
          'Cada línea es el nombre de una carpeta: sin /, sin .., sin comodines y nunca .git.');
    case 'projects':
      if (!isObject(value) || !Object.entries(value).every(([name, globs]) => name.trim() && name.length <= 80 && textList(globs, 100) && globs.length)) {
        return bad('projects maps a name to a list of repo globs', 'Un proyecto tiene nombre y al menos un repo.');
      }
      return Object.values(value).every(fewStars) ? null
        : bad(`a project glob has at most ${MAX_STARS} **`, `Un patrón puede tener como mucho ${MAX_STARS} **.`);
    default:
      return bad(`${key} cannot be changed from the app`, 'Ese ajuste no se cambia desde la app.');
  }
}
