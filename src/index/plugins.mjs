// The user's own blocks: a folder each in `<data dir>/plugins`, with a `plugin.json`, an `index.js` and maybe a
// `style.css`. Each runs in the app inside a frame of its own that is given data and can reach nothing else: no network,
// no token, no page around it (server/files.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { wordsIn } from '../ui/words.js';
import { SIZES } from './pages.mjs';
import { PlanError } from './plans.mjs';

export const PLUGIN_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
const MAX_FILE = 2 * 1024 * 1024;
const OPTION_TYPES = ['text', 'long', 'number', 'boolean'];
export const pluginsDir = (home) => path.join(home, 'plugins');

const read = (file) => {
  if (fs.statSync(file).size > MAX_FILE) throw new Error('larger than 2 MB');
  return fs.readFileSync(file, 'utf8');
};
const word = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

// The options as the app's form and the check of a page need them. A wrong one is an error the author can read.
function optionsOf(given) {
  if (given === undefined) return {};
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw new Error('options is an object: { key: { label, type, default } }');
  return Object.fromEntries(Object.entries(given).map(([key, option]) => {
    if (!/^[a-zA-Z][\w-]{0,40}$/.test(key)) throw new Error(`"${key.slice(0, 40)}" is not an option name`);
    const { choices, type = 'text' } = option ?? {};
    if (choices && typeof choices !== 'object') throw new Error(`options.${key}.choices is { value: label }`);
    if (!choices && !OPTION_TYPES.includes(type)) throw new Error(`options.${key}.type is one of ${OPTION_TYPES.join(', ')}`);
    return [key, { label: word(option.label, 80) || key, ...(choices ? { choices } : { type }), default: option.default ?? (choices ? Object.keys(choices)[0] : { boolean: false, number: 0 }[type] ?? '') }];
  }));
}

// { name, title, about, size, options, error }: `error` says what stops it from loading.
export function readPlugin(home, name) {
  const dir = path.join(pluginsDir(home), name);
  const broken = (error) => ({ name, title: name, about: '', size: 'half', options: {}, error });
  let manifest;
  try {
    manifest = JSON.parse(read(path.join(dir, 'plugin.json')));
  } catch (error) {
    return broken(`plugin.json: ${error.code === 'ENOENT' ? 'not there' : error.message}`);
  }
  try {
    if (!manifest || typeof manifest !== 'object') throw new Error('not an object');
    const size = manifest.size ?? 'half';
    if (!SIZES.includes(size)) throw new Error(`size is one of ${SIZES.join(', ')}`);
    const plugin = { name, title: word(manifest.title, 80) || name, about: word(manifest.about ?? manifest.description, 200), size, options: optionsOf(manifest.options), error: null };
    if (!fs.existsSync(path.join(dir, 'index.js'))) plugin.error = 'index.js: not there';
    // Changes with its files, so that the app loads it again.
    plugin.version = Math.max(...['plugin.json', 'index.js', 'style.css'].map((file) => fs.statSync(path.join(dir, file), { throwIfNoEntry: false })?.mtimeMs ?? 0));
    return plugin;
  } catch (error) {
    return broken(`plugin.json: ${error.message}`);
  }
}

export function listPlugins(home) {
  let names = [];
  try {
    names = fs.readdirSync(pluginsDir(home), { withFileTypes: true })
      .filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && PLUGIN_NAME.test(entry.name)).map((entry) => entry.name).sort();
  } catch {
    // No folder, no plugins.
  }
  return names.map((name) => readPlugin(home, name));
}

export const pluginMap = (home) => new Map(listPlugins(home).filter((plugin) => !plugin.error).map((plugin) => [plugin.name, plugin]));

export function pluginSource(home, name) {
  const dir = path.join(pluginsDir(home), name);
  const maybe = (file) => {
    try {
      return read(path.join(dir, file));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  };
  return { script: maybe('index.js'), style: maybe('style.css') };
}

const STARTER = {
  'plugin.json': (name, title, tr) => `${JSON.stringify({
    title, about: tr('Contá en una línea qué muestra este bloque.'), size: 'half',
    options: { limit: { label: tr('Cuántos mostrar'), type: 'number', default: 5 } },
  }, null, 2)}\n`,
  'index.js': () => `// A Flightdeck block. It runs alone in its own frame: no network, no imports, only what \`flightdeck\` gives it.
//   flightdeck.onUpdate(({ data, options }) => …)   runs now and at every change
//     data.agents   [{ id, tool, state, project, title, now, next, taskTitle, roadmapTitle, taskId, roadmapId, since }]
//     data.needs    [{ status, title, question, project, taskId, sessionId }]
//     data.roadmaps [{ id, title, state, project, done, total, autopilot }]
//     data.tasks    [{ id, tid, title, status, project, roadmapId, roadmapTitle, note }]
//     data.results  [{ id, name, kind, src, project, taskId, at }]
//   flightdeck.open({ task: id }) or { roadmap: id }   shows it in the app
// Colours follow the app's theme: var(--ink), var(--ink-3), var(--surface), var(--rule), var(--accent).
// The frame grows with what is in <body>.

const list = document.createElement('ul');
document.body.append(list);

flightdeck.onUpdate(({ data, options }) => {
  list.replaceChildren(...data.agents.slice(0, options.limit).map((agent) => {
    const item = document.createElement('li');
    item.textContent = \`\${agent.tool} · \${agent.title ?? agent.project}: \${agent.now ?? agent.state}\`;
    if (agent.taskId) item.onclick = () => flightdeck.open({ task: agent.taskId });
    return item;
  }));
});
`,
  'style.css': () => 'ul { list-style: none; margin: 0; padding: 0; }\nli { padding: 8px 0; border-bottom: 1px solid var(--rule); cursor: pointer; }\n',
};

// A block that already works, to start from. Returns its folder.
export function createPlugin(home, name, title = name, tr = wordsIn('es')) {
  if (!PLUGIN_NAME.test(name)) throw new PlanError('a plugin name has lower-case letters, digits and hyphens');
  const dir = path.join(pluginsDir(home), name);
  if (fs.existsSync(dir)) throw new PlanError(`there is a plugin "${name}" already: ${dir}`, 'conflict');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [file, make] of Object.entries(STARTER)) fs.writeFileSync(path.join(dir, file), make(name, title, tr));
  return dir;
}
