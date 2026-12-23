// The pages of the app. A page is a list of blocks on a six-column grid; each block is Flightdeck's (blocks.js) or a
// plugin of the user's, in a frame of its own. A page can be rearranged where it is shown, and every change is saved.
import { DONE, el, getJson, icon, iconButton, postJson, theme } from './dom.js';
import { RENDER, WHEN_EMPTY } from './blocks.js';
import { openMenu } from './menu.js';
import { fieldOf, openForm, openSheet } from './sheet.js';
import { allSessions, doing } from './work.js';
import { tr } from './words.js';

const SPAN = { third: 2, half: 3, 'two-thirds': 4, full: 6 };
const SIZE_NAMES = { third: tr('Un tercio'), half: tr('Media página'), 'two-thirds': tr('Dos tercios'), full: tr('Todo el ancho') };
const ICON_NAMES = { now: tr('Ahora'), flight: tr('Vuelo'), map: tr('Mapa'), agents: tr('Agentes'), gallery: tr('Galería'), star: tr('Estrella'), grid: tr('Grilla'), chart: tr('Gráfico'), note: tr('Nota'), code: tr('Código'), brush: tr('Pincel'), cube: tr('Cubo') };

// The words of the blocks that came with the app. Those of a plugin are its author's and stay as they are.
const inWords = (blocks) => Object.fromEntries(Object.entries(blocks).map(([name, block]) => [name, {
  ...block, title: tr(block.title), about: tr(block.about),
  options: Object.fromEntries(Object.entries(block.options).map(([key, each]) => [key, {
    ...each, label: tr(each.label), ...(each.choices ? { choices: Object.fromEntries(Object.entries(each.choices).map(([value, label]) => [value, tr(label)])) } : {}),
  }])),
}]));
// A page that came with the app goes by its name in the app's language, unless it was given another.
export const pageName = (page) => (page.builtIn ? tr(page.name) : page.name);
// The definitions of the blocks. No page is drawn before they are here: without them a block has no options.
let known = null;
export const blocksKnown = () => known !== null;
let asking = null;
export const loadBlocks = () => (asking ??= getJson('/api/blocks').then((value) => (known = { ...value, blocks: inWords(value.blocks) })).finally(() => (asking = null)));

export const pageHref = (page, pages) => (page.id === pages.find((each) => !each.hidden)?.id ? '#/' : `#/v/${encodeURIComponent(page.id)}`);
export const pageOf = (board, id) => board.pages.find((page) => (id ? page.id === id : !page.hidden)) ?? null;

const pluginOf = (board, name) => (name.startsWith('plugin:') ? (board.plugins ?? []).find((each) => each.name === name.slice(7)) ?? null : null);
const definitionOf = (board, block) => (block.block.startsWith('plugin:') ? pluginOf(board, block.block) : known.blocks[block.block]) ?? null;
const optionsOf = (definition, block) => ({ ...Object.fromEntries(Object.entries(definition?.options ?? {}).map(([key, each]) => [key, each.default])), ...block.options });

// ---- saving ----

const bare = ({ builtIn, changed, ...page }) => page;
// The pages changed here that no board read since has shown: a board asked for before a save would bring the page back as
// it was, and the next change would be made on that.
const unseen = new Map();
let sending = Promise.resolve();
// Called as a board is asked for; what it returns puts the changes made meanwhile on the board that came.
export function keepChanges() {
  const seen = [...unseen.values()].filter((each) => each.saved);
  return (board) => {
    seen.forEach((each) => unseen.get(each.page.id) === each && unseen.delete(each.page.id));
    unseen.forEach(({ page }) => Object.assign(board.pages.find((each) => each.id === page.id) ?? {}, page));
  };
}

// What is on screen changes at once. One save at a time, in the order they were made.
async function save(page, view) {
  Object.assign(view.board.pages.find((each) => each.id === page.id) ?? {}, page);
  const change = { page, saved: false };
  unseen.set(page.id, change);
  view.redraw();
  const mine = (sending = sending.catch(() => {}).then(() => postJson('/api/page', { action: 'save', page: bare(page) })));
  try {
    await mine;
    change.saved = true;
  } catch (error) {
    if (unseen.get(page.id) === change) unseen.delete(page.id);
    view.tell(tr`No se pudo guardar la página. ${error.say ?? ''}`.trim(), { failed: true });
    view.refresh();
  }
}
const withBlock = (page, id, change) => ({ ...page, blocks: page.blocks.map((each) => (each.id === id ? { ...each, ...change } : each)) });

export async function createPage(view, name, more = {}) {
  const { page } = await view.post('/api/page', { action: 'save', page: { name, icon: 'star', blocks: [], ...more } });
  await view.refresh();
  return page;
}

export function newPage(view) {
  const name = el('input.input', { type: 'text', required: true, maxlength: 60, autofocus: true, placeholder: tr('Ej.: Diseño') });
  const start = el('select.input', el('option', { value: '' }, tr('Vacía')), view.board.pages.map((page) => el('option', { value: page.id }, tr`Como «${pageName(page)}»`)));
  openForm({
    title: tr('Nueva página'), about: tr('Armala con los bloques que quieras. También se lo podés pedir a tu agente.'), action: tr('Crear página'),
    fields: () => [fieldOf(tr('Nombre'), name), fieldOf(tr('Empezar'), start)],
    send: () => {
      const from = view.board.pages.find((page) => page.id === start.value);
      return createPage(view, name.value.trim(), from ? { icon: from.icon, blocks: from.blocks } : {});
    },
    after: (page) => {
      view.edit(page.id);
      view.go(`#/v/${encodeURIComponent(page.id)}`);
    },
  });
}

export function pageMenu(page, view, at) {
  const { pages } = view.board;
  const place = pages.findIndex((each) => each.id === page.id);
  const order = (to) => {
    const ids = pages.map((each) => each.id);
    ids.splice(to, 0, ...ids.splice(place, 1));
    return view.write('order', '/api/page', { action: 'order', order: ids }, null);
  };
  const reset = async () => {
    await view.write('reset', '/api/page', { action: 'reset', id: page.id }, page.builtIn ? tr('La página volvió a como venía.') : tr`Página «${page.name}» eliminada.`);
    if (!page.builtIn) view.go('#/');
  };
  openMenu({
    x: at.x, y: at.y, returnTo: document.activeElement, byKeyboard: at.byKeyboard, label: pageName(page), items: [
      { label: tr('Editar'), action: () => { view.edit(page.id); view.go(pageHref(page, pages)); } },
      place > 0 ? { label: tr('Subir'), action: () => order(place - 1) } : null,
      place < pages.length - 1 ? { label: tr('Bajar'), action: () => order(place + 1) } : null,
      pages.filter((each) => !each.hidden).length > 1 || page.hidden ? { label: page.hidden ? tr('Mostrar en la barra') : tr('Ocultar de la barra'), action: () => save({ ...page, hidden: !page.hidden }, view) } : null,
      page.builtIn && !page.changed ? null : 'sep',
      page.builtIn ? (page.changed ? { label: tr('Volver a como venía'), action: reset } : null) : { label: tr('Eliminar página'), danger: true, action: reset },
    ].filter(Boolean),
  });
}

// ---- the options of a block ----

function control(definition, value, change) {
  if (definition.choices) return el('select.input', { onchange: (event) => change(event.target.value) }, Object.entries(definition.choices).map(([key, label]) => el('option', { value: key, selected: key === value }, label)));
  if (definition.type === 'number') return el('input.input', { type: 'number', min: definition.min, max: definition.max, value, onchange: (event) => event.target.value !== '' && event.target.checkValidity() && change(Number(event.target.value)) });
  const field = definition.type === 'long' ? el('textarea.input', { rows: 7, onchange: (event) => change(event.target.value) }) : el('input.input', { type: 'text', value, onchange: (event) => change(event.target.value) });
  if (definition.type === 'long') field.value = value;
  return field;
}

function openOptions(page, block, view) {
  const definition = definitionOf(view.board, block);
  const now = () => pageOf(view.board, page.id);
  const mine = () => now().blocks.find((each) => each.id === block.id);
  const change = (key, value) => save(withBlock(now(), block.id, { options: { ...mine().options, [key]: value } }), view);
  const values = optionsOf(definition, block);
  openSheet({
    title: definition?.title ?? block.block, about: definition?.about,
    body: (close) => el('div.form',
      fieldOf(tr('Título'), el('input.input', { type: 'text', maxlength: 80, value: block.title ?? '', placeholder: definition?.title, onchange: (event) => save(withBlock(now(), block.id, { title: event.target.value.trim() || undefined }), view) })),
      Object.entries(definition?.options ?? {}).map(([key, each]) => (each.type === 'boolean'
        ? el('label.checkline', el('input', { type: 'checkbox', checked: values[key], onchange: (event) => change(key, event.target.checked) }), el('span', each.label))
        : fieldOf(each.label, control(each, values[key], (value) => change(key, value))))),
      el('footer.sheet-foot', el('button.btn.big.primary', { type: 'button', onclick: close }, tr('Listo')))),
  });
}

// The way for anyone to have a block of their own: ask the agent that is already there.
const PLUGIN_PROMPT = tr('Quiero un bloque nuevo en Flightdeck que muestre [contá qué querés ver]. Leé `fdeck help plugin`, crealo con `fdeck plugin new`, probalo y agregalo a mi página con `fdeck page`.');

function openPicker(page, view) {
  const plugins = (view.board.plugins ?? []).map((each) => [`plugin:${each.name}`, each]);
  const pick = (name, definition, close) => {
    const now = pageOf(view.board, page.id);
    save({ ...now, blocks: [...now.blocks, { id: `b${crypto.getRandomValues(new Uint32Array(1))[0].toString(16)}`, block: name, size: definition.size, options: {} }] }, view);
    close();
    requestAnimationFrame(() => document.querySelector('.block:last-of-type')?.scrollIntoView({ block: 'center' }));
  };
  const card = ([name, definition], close) => el('button.pickcard', { type: 'button', disabled: Boolean(definition.error), onclick: () => pick(name, definition, close) },
    el('span.t', definition.title), el('span.m', definition.error ? tr`No se puede usar: ${definition.error}` : definition.about));
  openSheet({
    title: tr('Agregar un bloque'), wide: true,
    body: (close) => [
      el('div.picker', Object.entries(known.blocks).map((each) => card(each, close))),
      el('h3', tr('Tuyos')), plugins.length ? el('div.picker', plugins.map((each) => card(each, close))) : null,
      el('div.askbox', el('p', tr('¿Falta algo? Pedíselo a Claude o a Codex: cada bloque es un plugin y pueden hacerte uno.')), el('code', PLUGIN_PROMPT),
        el('button.btn', { type: 'button', onclick: () => view.copy(PLUGIN_PROMPT) }, icon('copy', 14), tr('Copiar el pedido'))),
    ],
  });
}

// ---- plugins, each in a frame that is given data and can ask for two things: its height and to open something ----

const frames = new Map();
const COLORS = { '--ink': '--ink', '--ink-2': '--ink2', '--ink-3': '--ink3', '--surface': '--surface', '--rule': '--line', '--accent': '--accent', '--accent-ink': '--accent-ink', '--green': '--green', '--amber': '--amber', '--red': '--red' };

function themeOf() {
  const probe = el('i', { hidden: true });
  document.body.append(probe);
  const colors = Object.fromEntries(Object.entries(COLORS).map(([name, token]) => {
    probe.style.color = `var(${token})`;
    return [name, getComputedStyle(probe).color];
  }));
  probe.remove();
  return { name: theme(), colors };
}

// What a plugin is given: the same things the pages show, in names that stay (docs/plugins.md).
export function pluginData(board) {
  const src = (each) => each.src ?? each.url;
  return {
    agents: allSessions(board).map((s) => {
      const { now, next, done, total } = doing(s);
      return { id: s.id, tool: s.tool, state: s.state, reason: s.reason ?? null, project: s.project, repo: s.repo, title: s.title, now, next, done, total, taskId: s.taskId, taskTitle: s.taskTitle, roadmapId: s.roadmapId, roadmapTitle: s.roadmapTitle, since: s.since };
    }),
    needs: board.needsYou.map((n) => ({ status: n.status, title: n.title, question: n.question ?? null, project: n.project, taskId: n.task, roadmapId: n.roadmap, sessionId: n.session })),
    roadmaps: board.cards.map((c) => ({ id: c.id, title: c.title, state: c.state, project: c.project, done: c.segments.filter((s) => DONE.has(s)).length, total: c.total, autopilot: c.autopilot === true, updatedAt: c.updatedAt })),
    tasks: (board.tasks ?? []).map((t) => ({ id: t.id, tid: t.tid, title: t.title, status: t.status, project: t.project, roadmapId: t.roadmap, roadmapTitle: t.roadmapTitle, note: t.note, question: t.question })),
    results: (board.results ?? []).map((r) => ({ id: r.id, name: r.name, kind: r.kind, src: src(r), project: r.project, taskId: r.task, roadmapId: r.roadmap, at: r.at })),
  };
}

function frameOf(key, plugin) {
  const stamp = `${plugin.name}:${plugin.version}`;
  const kept = frames.get(key);
  if (kept?.stamp === stamp) return kept;
  const node = el('div.plugin', el('iframe', { src: `/frame/${plugin.name}`, sandbox: 'allow-scripts', title: plugin.title }), el('p.plugin-error', { role: 'status', hidden: true }));
  const made = { stamp, node, frame: node.firstChild, ready: false, sent: null, update: null };
  frames.set(key, made);
  return made;
}
function feed(entry, update) {
  entry.update = update;
  if (!entry.ready) return;
  const text = JSON.stringify(update);
  if (text === entry.sent) return;
  entry.sent = text;
  // Its origin has no name to send to. Only this frame gets it, and it holds no token and no path.
  entry.frame.contentWindow?.postMessage({ flightdeck: 'update', update }, '*');
}

export function listenToPlugins(view) {
  window.addEventListener('message', (event) => {
    const entry = [...frames.values()].find((each) => each.frame.contentWindow === event.source);
    const { data } = event;
    if (!entry || !data || typeof data !== 'object') return;
    if (data.flightdeck === 'ready') {
      entry.ready = true;
      entry.sent = null;
      if (entry.update) feed(entry, entry.update);
    } else if (data.flightdeck === 'height' && Number.isFinite(data.height)) entry.frame.style.height = `${Math.max(24, Math.min(4000, data.height))}px`;
    else if (data.flightdeck === 'open') {
      const { board } = view();
      if (board.cards.some((card) => card.id === data.roadmap)) view().go(`#/r/${encodeURIComponent(data.roadmap)}`);
      else if (board.tasks.some((task) => task.id === data.task)) view().go(`#/t/${encodeURIComponent(data.task)}`);
    } else if (data.flightdeck === 'error') {
      const line = entry.node.lastChild;
      line.hidden = false;
      line.textContent = tr`Este bloque falló: ${String(data.text).slice(0, 300)}`;
    }
  });
}

// ---- the page ----

// The shells of the page on screen, by block: a plugin's frame loads again if it leaves the document, so what is still
// in place is not touched.
let shown = { page: null, grid: null, shells: new Map() };

function shellOf(id) {
  if (!shown.shells.has(id)) shown.shells.set(id, el('section.block', { 'data-block': id }));
  return shown.shells.get(id);
}

function editBar(page, block, view, definition) {
  const at = page.blocks.findIndex((each) => each.id === block.id);
  const move = (to) => {
    const blocks = [...page.blocks];
    blocks.splice(to, 0, ...blocks.splice(at, 1));
    save({ ...page, blocks }, view);
  };
  const name = block.title ?? definition?.title ?? block.block;
  return el('div.editbar', el('span.grip', { draggable: 'true', title: tr('Arrastrar'), 'aria-hidden': 'true', ondragstart: (event) => {
    event.dataTransfer.setData('text/x-flightdeck-block', block.id);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setDragImage(event.target.closest('.block'), 20, 20);
  } }, icon('grip', 16)), el('span.t', name),
  iconButton('up', tr`Subir ${name}`, () => move(at - 1), { disabled: at === 0, 'data-key': `up:${block.id}` }), iconButton('down', tr`Bajar ${name}`, () => move(at + 1), { disabled: at === page.blocks.length - 1, 'data-key': `down:${block.id}` }),
  el('select', { 'aria-label': tr`Ancho de ${name}`, 'data-key': `size:${block.id}`, onchange: (event) => save(withBlock(page, block.id, { size: event.target.value }), view) }, Object.entries(SIZE_NAMES).map(([value, label]) => el('option', { value, selected: value === block.size }, label))),
  iconButton('gear', tr`Opciones de ${name}`, () => openOptions(page, block, view), { 'data-key': `options:${block.id}` }),
  iconButton('trash', tr`Quitar ${name}`, () => save({ ...page, blocks: page.blocks.filter((each) => each.id !== block.id) }, view), { 'data-key': `remove:${block.id}` }));
}

function drop(event, page, view) {
  const id = event.dataTransfer.getData('text/x-flightdeck-block');
  const target = event.target.closest('.block')?.dataset.block;
  if (!id || !target || id === target) return;
  event.preventDefault();
  const moved = page.blocks.find((each) => each.id === id);
  const blocks = page.blocks.filter((each) => each.id !== id);
  const box = event.target.closest('.block').getBoundingClientRect();
  const wide = box.width > innerWidth / 2;
  const after = wide ? event.clientY > box.top + box.height / 2 : event.clientX > box.left + box.width / 2;
  blocks.splice(blocks.findIndex((each) => each.id === target) + (after ? 1 : 0), 0, moved);
  save({ ...page, blocks }, view);
}

const TITLED = new Set(['summary', 'note']);
// The nodes of one block: null when it has nothing to say.
function contentOf(block, view, editing) {
  const { board } = view;
  const plugin = pluginOf(board, block.block);
  if (block.block.startsWith('plugin:')) {
    if (!plugin || plugin.error) return editing || plugin ? [el('div.panel.broken', el('p', plugin ? tr`«${plugin.title}» no se puede mostrar` : tr`Falta el plugin «${block.block.slice(7)}»`), el('p.muted', plugin?.error ?? tr('Su carpeta ya no está.')))] : null;
    const entry = frameOf(`${shown.page}:${block.id}`, plugin);
    feed(entry, { data: view.pluginData(), options: optionsOf(plugin, block), theme: view.theme() });
    return [el('div.bhead', el('h2', block.title ?? plugin.title)), entry.node];
  }
  const definition = known.blocks[block.block];
  const options = optionsOf(definition, block);
  const change = (patch) => save(withBlock(pageOf(view.board, shown.page), block.id, { options: { ...block.options, ...patch } }), view);
  const nodes = [RENDER[block.block]?.({ board, view, options, definition, change }) ?? null].flat(Infinity).filter(Boolean);
  if (!nodes.length) return editing ? [el('div.bhead', el('h2', block.title ?? definition?.title ?? block.block)), el('div.nothing-here', el('p.muted', WHEN_EMPTY[block.block] ?? tr('Nada para mostrar ahora.')))] : null;
  if (block.title) {
    const heading = nodes[0].classList?.contains('bhead') ? nodes[0].querySelector('h2') : null;
    if (heading) heading.firstChild.textContent = block.title;
    else nodes.unshift(el('div.bhead', el('h2', block.title)));
  } else if (editing && TITLED.has(block.block) && !nodes.length) nodes.unshift(el('h2', definition.title));
  return nodes;
}

// Puts `nodes` in `parent` leaving alone the ones that are already in their place.
export function settle(parent, nodes) {
  for (const child of [...parent.childNodes]) if (!nodes.includes(child)) child.remove();
  nodes.forEach((node, i) => parent.childNodes[i] !== node && parent.insertBefore(node, parent.childNodes[i] ?? null));
}

export function pageScreen(view, page, editing) {
  const { board } = view;
  if (shown.page !== page.id) {
    shown = { page: page.id, grid: el('div.blocks'), shells: new Map() };
    for (const key of frames.keys()) if (!key.startsWith(`${page.id}:`)) frames.delete(key);
  }
  let data = null;
  let look = null;
  // On the view, not a copy: its board is always the last one.
  const mine = Object.assign(Object.create(view), { pluginData: () => (data ??= pluginData(board)), theme: () => (look ??= themeOf()) });
  const drawn = page.blocks.map((block) => ({ block, nodes: contentOf(block, mine, editing), span: SPAN[block.size] ?? 6 }));
  // A block with nothing to say leaves its room to the ones beside it.
  const lines = [];
  for (const each of drawn) {
    const line = lines.at(-1);
    if (line && line.reduce((sum, one) => sum + one.span, 0) + each.span <= 6) line.push(each);
    else lines.push([each]);
  }
  const shells = lines.flatMap((line) => {
    const there = line.filter((each) => each.nodes);
    const spare = line.length === there.length ? 0 : line.reduce((sum, each) => sum + each.span, 0) - there.reduce((sum, each) => sum + each.span, 0);
    return there.map(({ block, nodes, span }, i) => {
      const shell = shellOf(block.id);
      shell.style.gridColumn = `span ${span + (i === there.length - 1 ? spare : 0)}`;
      shell.dataset.kind = block.block;
      settle(shell, [editing ? editBar(page, block, view, definitionOf(board, block)) : null, ...nodes].filter(Boolean));
      return shell;
    });
  });
  for (const id of shown.shells.keys()) if (!page.blocks.some((block) => block.id === id)) shown.shells.delete(id);
  const add = editing ? el('button.addblock', { type: 'button', 'data-key': 'addblock', onclick: () => openPicker(page, view) }, icon('plus', 18), tr('Agregar un bloque')) : null;
  settle(shown.grid, [...shells, add].filter(Boolean));
  shown.grid.classList.toggle('editing', editing);
  shown.grid.ondragover = editing ? (event) => {
    if (event.dataTransfer.types.includes('text/x-flightdeck-block')) event.preventDefault();
  } : null;
  shown.grid.ondrop = editing ? (event) => drop(event, page, view) : null;
  const empty = !page.blocks.length && !editing ? el('div.nothing-here', el('p.t', tr('Esta página está vacía')), el('button.btn.primary', { type: 'button', onclick: () => view.edit(page.id) }, tr('Agregar bloques'))) : null;
  // Not under the hands of whoever is writing the name.
  const writing = document.activeElement?.dataset?.key === 'pagename' ? document.activeElement.parentNode : null;
  const naming = editing ? writing ?? el('div.naming',
    el('input.input', { type: 'text', value: pageName(page), maxlength: 60, 'aria-label': tr('Nombre de la página'), 'data-key': 'pagename', onchange: (event) => event.target.value.trim() && save({ ...page, name: event.target.value.trim() }, view) }),
    el('div.icons', { role: 'group', 'aria-label': tr('Ícono') }, known.icons.map((name) => iconButton(name, ICON_NAMES[name] ?? name, () => save({ ...page, icon: name }, view), { 'aria-pressed': String(page.icon === name), 'data-key': `icon:${name}` }))),
    el('span.muted', tr('Los cambios se guardan solos.'))) : null;
  return { title: pageName(page), body: [naming, empty, shown.grid].filter(Boolean), keep: true, page };
}

// ---- the first time ----

const START = tr('Usemos Flightdeck para mantenerme al tanto: armá un roadmap con lo que vamos a hacer, mantenelo al día mientras trabajás, y mostrame ahí lo que vayas creando.');
const SAYS = {
  'hooks-claude': [tr('Claude Code avisa en qué está'), tr('Falta conectar Claude Code')], 'hooks-codex': [tr('Codex avisa en qué está'), tr('Falta conectar Codex')], 'hooks-cursor': [tr('Cursor avisa en qué está'), tr('Falta conectar Cursor (si lo usás)')],
  'skill-claude': [tr('Claude sabe usar Flightdeck'), tr('Falta enseñarle Flightdeck a Claude')], 'skill-codex': [tr('Codex sabe usar Flightdeck'), tr('Falta enseñarle Flightdeck a Codex')],
  sessions: [tr('Ya veo sesiones'), tr('Todavía no vi ninguna sesión: abrí una nueva')], claude: [tr('Puede avanzar solo con Claude Code'), tr('No encuentro Claude Code para el autopilot')],
};
let checks = null;
function loadChecks(view) {
  if (checks) return;
  checks = [];
  getJson('/api/welcome').then((value) => {
    checks = value;
    view.redraw();
  }, () => {});
}

export function welcome(view) {
  loadChecks(view);
  const seen = checks.filter((each) => SAYS[each.id]);
  const missing = seen.some((each) => each.fix === 'fdeck install');
  return {
    title: tr('Bienvenida'),
    body: [el('div.welcome',
      el('h1', tr('Acá vas a ver qué hacen tus agentes')),
      el('p.lead', tr('En qué trabajan ahora, qué sigue, qué necesita de vos y lo que van creando. No tenés que cargar nada: se lo pedís a tu agente.')),
      el('ol.path',
        el('li', el('b', tr('Abrí Claude Code o Codex')), el('span', tr('En la carpeta de tu proyecto, como siempre.'))),
        el('li', el('b', tr('Pegale esto')), el('blockquote', START), el('button.btn.big.primary', { type: 'button', onclick: () => view.copy(START) }, icon('copy', 15), tr('Copiar'))),
        el('li', el('b', tr('Mirá esta pantalla')), el('span', tr('Apenas empiece, aparece acá solo.')))),
      el('p.muted', tr('¿Preferís armarlo vos? '), el('button.textbtn.link', { type: 'button', onclick: () => view.newRoadmap() }, tr('Crear un roadmap'))),
      seen.length ? el('div.panel.checks', seen.map((each) => el('div.check', { 'data-state': each.state }, icon(each.state === 'ok' ? 'check' : 'more', 16), el('span', SAYS[each.id][each.state === 'ok' ? 0 : 1]))),
        missing ? el('div.check.fix', el('span', tr('Para conectar lo que falta, pedile a tu agente que corra '), el('code', 'fdeck install'), '.'), el('button.btn', { type: 'button', onclick: () => view.copy('fdeck install') }, tr('Copiar'))) : null) : null)],
  };
}
export const nothingYet = (board) => !board.cards.length && !board.loose.length && !board.needsYou.length;
