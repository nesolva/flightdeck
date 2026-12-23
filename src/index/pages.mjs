// The pages of the app: each is a list of blocks, and everything on a page is a block, Flightdeck's or the user's
// (plugins.mjs). The pages it comes with are the defaults here; a change to one is saved over it and can be undone.
import { randomBytes } from 'node:crypto';
import { transaction } from './db.mjs';
import { PlanError } from './plans.mjs';

const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const MAX_BLOCKS = 30;
const MAX_PAGES = 40;
const MAX_SPEC = 40_000;
export const SIZES = ['third', 'half', 'two-thirds', 'full'];
export const ICONS = ['now', 'flight', 'map', 'agents', 'gallery', 'star', 'grid', 'chart', 'note', 'code', 'brush', 'cube'];

// The options of the board of cards, which every other list is a case of.
const DECK = {
  show: { label: 'Qué mostrar', choices: { sessions: 'Sesiones', tasks: 'Tareas', roadmaps: 'Roadmaps' }, default: 'sessions' },
  group: { label: 'Agrupar por', choices: { none: 'Sin agrupar', project: 'Proyecto', roadmap: 'Roadmap', agent: 'Agente', state: 'Estado', repo: 'Repo' }, default: 'project' },
  layout: { label: 'Disposición', choices: { cards: 'Tarjetas', list: 'Lista', columns: 'Columnas' }, default: 'cards' },
  sort: { label: 'Orden', choices: { attention: 'Lo que te necesita primero', recent: 'Lo último primero', name: 'Por nombre' }, default: 'attention' },
  include: { label: 'Incluir', choices: { active: 'Sólo lo que se mueve', open: 'Todo lo abierto', all: 'También lo terminado' }, default: 'active' },
  agent: { label: 'Agente', choices: { any: 'Todos', claude: 'Claude', codex: 'Codex', cursor: 'Cursor' }, default: 'any' },
  project: { label: 'Sólo del proyecto', type: 'text', default: '' },
  results: { label: 'Ver resultados en las tarjetas', type: 'boolean', default: true },
  activity: { label: 'Ver qué hace ahora y qué sigue', type: 'boolean', default: true },
};

// What each block is, for the app's picker, the CLI and the check. `render` is the app's (ui/blocks.js), by the same name.
export const BLOCKS = {
  summary: { title: 'Resumen', about: 'Cuántos agentes trabajan, qué te espera y qué está parado.', size: 'full', options: {} },
  needs: { title: 'Te esperan', about: 'Lo que necesita tu atención: preguntas, permisos y revisiones.', size: 'two-thirds', options: {
    limit: { label: 'Cuántas mostrar', type: 'number', default: 8, min: 1, max: 100 },
  } },
  agents: { title: 'Trabajando ahora', about: 'Qué hace cada agente en este momento y qué va a hacer después.', size: 'full', options: {
    idle: { label: 'Mostrar también los que esperan', type: 'boolean', default: false },
    results: { label: 'Ver el último resultado', type: 'boolean', default: true },
  } },
  next: { title: 'Qué sigue', about: 'Las próximas tareas que pueden empezar en cada roadmap.', size: 'third', options: {
    limit: { label: 'Cuántas mostrar', type: 'number', default: 6, min: 1, max: 50 },
  } },
  stuck: { title: 'Parado', about: 'Lo que está bloqueado y lo que hace días que no se mueve.', size: 'half', options: {} },
  deck: { title: 'Tablero', about: 'Sesiones, tareas o roadmaps en tarjetas, lista o columnas, agrupados como quieras.', size: 'full', options: DECK },
  results: { title: 'Resultados', about: 'Las últimas imágenes, videos, modelos y documentos que hicieron tus agentes.', size: 'full', options: {
    kind: { label: 'Tipo', choices: { any: 'Todos', image: 'Imágenes', video: 'Videos', model: 'Modelos 3D', audio: 'Audio', document: 'Documentos y páginas' }, default: 'any' },
    project: { label: 'Sólo del proyecto', type: 'text', default: '' },
    limit: { label: 'Cuántos mostrar', type: 'number', default: 12, min: 1, max: 200 },
  } },
  activity: { title: 'Actividad', about: 'Lo último que pasó en tus roadmaps de Flightdeck.', size: 'half', options: {
    limit: { label: 'Cuántas líneas', type: 'number', default: 12, min: 1, max: 100 },
  } },
  note: { title: 'Nota', about: 'Un texto tuyo, en Markdown.', size: 'third', options: { text: { label: 'Texto', type: 'long', default: '' } } },
};

const block = (name, more = {}) => ({ id: name, block: name, ...more });
export const DEFAULT_PAGES = [
  { id: 'ahora', name: 'Ahora', icon: 'now', blocks: [
    block('summary'), block('agents'), block('needs'), block('next'), block('results', { options: { limit: 6 } }), block('stuck'), block('activity'),
  ] },
  { id: 'en-vuelo', name: 'En vuelo', icon: 'flight', blocks: [block('deck', { options: { show: 'sessions', group: 'project' } })] },
  { id: 'roadmaps', name: 'Roadmaps', icon: 'map', blocks: [block('deck', { options: { show: 'roadmaps', group: 'state', include: 'all' } })] },
  { id: 'tareas', name: 'Tareas', icon: 'grid', blocks: [block('deck', { options: { show: 'tasks', group: 'state', layout: 'columns', include: 'open' } })] },
  { id: 'resultados', name: 'Resultados', icon: 'gallery', blocks: [block('results', { options: { limit: 60 } })] },
];

const text = (value, max, what) => {
  if (typeof value !== 'string') throw new PlanError(`${what} is a text`);
  if (value.length > max) throw new PlanError(`${what} is too long: at most ${max} characters`);
  return value;
};

// An option's value as its definition allows it, or an error that says what it takes.
function optionValue(where, key, definition, value) {
  const what = `${where}: ${key}`;
  if (definition.choices) {
    if (!Object.hasOwn(definition.choices, value)) throw new PlanError(`${what} is one of ${Object.keys(definition.choices).join(', ')}`);
    return value;
  }
  if (definition.type === 'boolean') {
    if (typeof value !== 'boolean') throw new PlanError(`${what} is true or false`);
    return value;
  }
  if (definition.type === 'number') {
    const { min = -1e9, max = 1e9 } = definition;
    if (!Number.isFinite(value) || value < min || value > max) throw new PlanError(`${what} is a number from ${min} to ${max}`);
    return value;
  }
  return text(value, definition.type === 'long' ? 20_000 : 500, what);
}

// `plugins`: Map of name to { size, options }. A block of a plugin that is not there now is kept as it was: the plugin may
// be back in a moment.
function blockOf(given, taken, plugins) {
  if (!given || typeof given !== 'object' || typeof given.block !== 'string') throw new PlanError('a block is { block, size, title, options }');
  const name = given.block;
  const plugin = name.startsWith('plugin:');
  const definition = plugin ? plugins.get(name.slice(7)) : Object.hasOwn(BLOCKS, name) ? BLOCKS[name] : null;
  if (!definition && !plugin) throw new PlanError(`there is no block "${name.slice(0, 40)}": one of ${Object.keys(BLOCKS).join(', ')}, or plugin:<name>`);
  const size = given.size ?? definition?.size ?? 'half';
  if (!SIZES.includes(size)) throw new PlanError(`size is one of ${SIZES.join(', ')}`);
  let id = ID.test(given.id ?? '') && !taken.has(given.id) ? given.id : null;
  while (!id || taken.has(id)) id = `b${randomBytes(4).toString('hex')}`;
  taken.add(id);
  const options = {};
  for (const [key, value] of Object.entries(given.options ?? {})) {
    if (!definition) options[key] = value;
    else if (!Object.hasOwn(definition.options, key)) throw new PlanError(`${name} has no option "${key.slice(0, 40)}": ${Object.keys(definition.options).join(', ') || 'none'}`);
    else options[key] = optionValue(name, key, definition.options[key], value);
  }
  return { id, block: name, size, ...(given.title ? { title: text(given.title, 80, 'title') } : {}), options };
}

export function checkPage(given, { plugins = new Map() } = {}) {
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw new PlanError('a page is { name, icon, blocks }');
  const name = text(given.name ?? '', 60, 'name').trim();
  if (!name) throw new PlanError('a page needs a name');
  const icon = given.icon ?? 'star';
  if (!ICONS.includes(icon)) throw new PlanError(`icon is one of ${ICONS.join(', ')}`);
  if (!Array.isArray(given.blocks)) throw new PlanError('blocks is a list');
  if (given.blocks.length > MAX_BLOCKS) throw new PlanError(`a page holds at most ${MAX_BLOCKS} blocks`);
  const taken = new Set();
  const page = { name, icon, hidden: given.hidden === true, blocks: given.blocks.map((each) => blockOf(each, taken, plugins)) };
  if (JSON.stringify(page).length > MAX_SPEC) throw new PlanError('that page is too large');
  return page;
}

const isDefault = (id) => DEFAULT_PAGES.some((page) => page.id === id);

// Every page in order: { id, name, icon, hidden, blocks, builtIn, changed }.
export function listPages(db) {
  const saved = new Map(db.prepare('SELECT * FROM views').all().map((row) => [row.id, row]));
  const pages = DEFAULT_PAGES.map((page, i) => ({ ord: i, ...page, hidden: false, builtIn: true, changed: false }));
  for (const [id, row] of saved) {
    const page = { id, ord: row.ord, ...JSON.parse(row.spec), builtIn: isDefault(id), changed: true };
    const at = pages.findIndex((each) => each.id === id);
    if (at < 0) pages.push(page);
    else pages[at] = page;
  }
  const filled = (each) => ({ ...each, size: each.size ?? BLOCKS[each.block]?.size ?? 'half', options: each.options ?? {} });
  return pages.sort((a, b) => a.ord - b.ord).map(({ ord, ...page }) => ({ ...page, blocks: page.blocks.map(filled) }));
}

const slug = (name) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'pagina';

// Saves a page whole. With no `id` it is a new one.
export function savePage(db, { id = null, ...given }, { plugins } = {}, now = Date.now()) {
  const page = checkPage(given, { plugins });
  return transaction(db, () => {
    const pages = listPages(db);
    let place = pages.findIndex((each) => each.id === id);
    if (id !== null && place < 0) throw new PlanError(`no page "${String(id).slice(0, 40)}": fdeck page list`, 'missing');
    let key = id;
    if (key === null) {
      if (pages.length >= MAX_PAGES) throw new PlanError(`at most ${MAX_PAGES} pages`, 'conflict');
      const base = slug(page.name);
      key = base;
      for (let n = 2; pages.some((each) => each.id === key); n += 1) key = `${base}-${n}`;
      place = pages.length;
    }
    const ord = db.prepare('SELECT ord FROM views WHERE id = ?').get(key)?.ord ?? place;
    db.prepare(`INSERT INTO views (id, name, spec, ord, updated) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, spec = excluded.spec, updated = excluded.updated`)
      .run(key, page.name, JSON.stringify(page), ord, now);
    return listPages(db).find((each) => each.id === key);
  });
}

// Takes out a page of the user's; one Flightdeck comes with goes back to how it came.
export function resetPage(db, id) {
  const page = listPages(db).find((each) => each.id === id);
  if (!page) throw new PlanError(`no page "${String(id).slice(0, 40)}": fdeck page list`, 'missing');
  db.prepare('DELETE FROM views WHERE id = ?').run(id);
  return { id, builtIn: page.builtIn };
}

// The order of the sidebar. Ids left out keep their place after the ones named.
export function orderPages(db, ids, now = Date.now()) {
  if (!Array.isArray(ids)) throw new PlanError('order is a list of page ids');
  return transaction(db, () => {
    const pages = listPages(db);
    const at = (page) => (ids.includes(page.id) ? ids.indexOf(page.id) : ids.length + pages.indexOf(page));
    [...pages].sort((a, b) => at(a) - at(b)).forEach(({ id, builtIn, changed, ...page }, ord) => {
      db.prepare(`INSERT INTO views (id, name, spec, ord, updated) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET ord = excluded.ord`).run(id, page.name, JSON.stringify(page), ord, now);
    });
    return listPages(db);
  });
}
