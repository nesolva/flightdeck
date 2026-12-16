// The app: a hash router over three zoom levels (board, roadmap, task) plus the project and repo screens, kept
// fresh by the event stream. Deep links: #/r/<id>, #/r/<id>/plan, #/t/<id> (or #/t/T-02), #/p/<project>, #/repo/<repo>.
import { el, getJson, loadingWave, postJson, theme } from './dom.js';
import { activeCount, closeFilters, filtersOpen, loadFilters, openFilters, parseSearch, saveFilters, STATES } from './filters.js';
import { repaintAll } from './glass.js';
import { answerOpen, focusQuietly, openAnswer, settlePeek, syncAnswer } from './answer.js';
import { closeOpen, openClose, openDrop } from './close.js';
import { closeMenu, menuOpen, openMenu } from './menu.js';
import {
  boardScreen, cardFacets, hrefs, needsFacets, projectScreen, repoScreen, roadmapScreen, sessionFacets, taskScreen,
} from './screens.js';
import { initSettings, isSettings, settingsScreen, settingsStamp } from './settings.js';

const boot = document.querySelector('meta[name="flightdeck-boot"]').content;
const root = document.getElementById('app');
const FOCUS_KEY = 'fdeck.focus';
const SNOOZE = [['1h', '1 hora'], ['tomorrow', 'Mañana a las 9:00'], ['monday', 'El lunes a las 9:00'], ['change', 'Hasta que cambie']];
const TOOL_NAMES = { claude: 'Claude Code', cursor: 'Cursor' };

const state = {
  board: null,
  boardError: null,
  detail: null, // { key, data, error }
  filters: loadFilters(),
  focus: localStorage.getItem(FOCUS_KEY) === '1',
  // Ids snoozed from here, hidden until the next board says so.
  hidden: new Set(),
  search: '',
  shown: null,
  allNeeds: false,
  // Ids whose session is being asked for: their button takes no more clicks until the answer.
  opening: new Set(),
  shipping: new Set(),
};

// ---- the parts that live across renders: the title bar and its controls ----

const announce = el('div.sr', { role: 'status', 'aria-live': 'polite' });
// What came of asking to open a session: seen and announced. Empty, it takes no room.
const notice = el('div.notice', { role: 'status', 'aria-live': 'polite' });
const searchInput = el('input.search', { type: 'search', placeholder: 'Buscar', 'aria-label': 'Buscar', spellcheck: 'false', autocomplete: 'off' });
const searchBox = el('label.searchbox', searchInput, el('kbd', { 'aria-hidden': 'true' }, '⌘K'));
const filterButton = el('button.fbtn', { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' });
const snoozedButton = el('button.textbtn', { type: 'button', 'aria-haspopup': 'dialog' });
const titleLeft = el('div.tb-left');
const titleCenter = el('div.tb-center');
const titleRight = el('div.tb-right');
const titlebar = el('header.titlebar', titleLeft, titleCenter, titleRight);
const content = el('main', { id: 'main', tabindex: '-1' });
const gearLink = el('a.textbtn.gear', { href: '#/ajustes/general', 'aria-label': 'Ajustes', title: 'Ajustes (⌘,)' });
gearLink.innerHTML = '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M8.6 1.5h2.8l.4 2.3c.5.2 1 .5 1.4.8l2.2-.8 1.4 2.4-1.8 1.5a6 6 0 0 1 0 1.6l1.8 1.5-1.4 2.4-2.2-.8c-.4.3-.9.6-1.4.8l-.4 2.3H8.6l-.4-2.3c-.5-.2-1-.5-1.4-.8l-2.2.8-1.4-2.4 1.8-1.5a6 6 0 0 1 0-1.6L3.2 6.2l1.4-2.4 2.2.8c.4-.3.9-.6 1.4-.8zM10 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"/></svg>';
root.replaceChildren(titlebar, content, announce, notice);

const say = (words) => {
  announce.textContent = '';
  requestAnimationFrame(() => (announce.textContent = words));
};

let noticeTimer = null;
// `undo`: a way back, offered while the notice stays.
function tell(words, { failed = false, undo = null } = {}) {
  clearTimeout(noticeTimer);
  notice.textContent = '';
  notice.classList.toggle('fail', failed);
  requestAnimationFrame(() => notice.replaceChildren(words, ...(undo
    ? [' ', el('button.textbtn.link', { type: 'button', onclick: undo }, 'Deshacer')] : [])));
  noticeTimer = setTimeout(() => (notice.textContent = ''), failed || undo ? 10_000 : 6000);
}

// ---- routes ----

function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  });
  const [kind, id, extra] = parts;
  if (kind === 'r' && id) return { kind: 'roadmap', id, plan: extra === 'plan', key: `r:${id}`, api: `/api/roadmaps/${encodeURIComponent(id)}` };
  if (kind === 't' && id) return { kind: 'task', id, key: `t:${id}`, api: `/api/tasks/${encodeURIComponent(id)}` };
  if (kind === 'p' && id) return { kind: 'project', id, key: `p:${id}`, api: `/api/project/${encodeURIComponent(id)}` };
  if (kind === 'repo' && id) return { kind: 'repo', id, key: `repo:${id}`, api: `/api/repos/${encodeURIComponent(id)}` };
  if (kind === 'ajustes') return { kind: 'settings', id: id || 'general', key: `settings:${id || 'general'}` };
  return { kind: 'board', key: 'board' };
}

const boardLike = (r) => ['board', 'project', 'repo'].includes(r.kind);

// ---- data ----

async function loadBoard() {
  try {
    state.board = await getJson('/api/board');
    state.boardError = null;
    state.hidden.clear();
    syncAnswer(answerableIn);
  } catch (error) {
    state.boardError = error;
  }
}

// Whether the board says a session still has a question to answer: null when it does not list the session at all.
function answerableIn(id) {
  const seen = [
    ...state.board.needsYou.filter((i) => i.session === id),
    ...[...state.board.cards.flatMap((c) => c.sessions), ...state.board.loose].filter((s) => s.id === id),
  ];
  return seen.length ? seen.some((s) => s.answerable === true) : null;
}

async function loadDetail(r) {
  if (!r.api) return;
  try {
    const data = await getJson(r.api);
    if (route().key !== r.key) return;
    // A task named the way people write it (T-02) gets its full id, so reloading keeps the same task.
    if (r.kind === 'task' && data.id !== r.id) history.replaceState(null, '', hrefs.task(data.id));
    state.detail = { key: route().key, data };
  } catch (error) {
    if (route().key === r.key) state.detail = { key: r.key, error };
  }
}

let refreshing = null;
let again = false;
// One refresh at a time; a change during it asks once more.
async function refresh() {
  if (refreshing) {
    again = true;
    return refreshing;
  }
  refreshing = (async () => {
    const r = route();
    await Promise.all([loadBoard(), state.detail?.key === r.key || !r.api ? loadDetail(r) : null]);
    render();
  })().finally(() => {
    refreshing = null;
    if (again) {
      again = false;
      refresh();
    }
  });
  return refreshing;
}

// ---- writes ----

async function snooze(target, mode, label) {
  if (!target.id) return;
  state.hidden.add(target.id);
  render();
  try {
    await postJson('/api/snooze', { id: target.id, mode });
    say(`Pospuesto: ${label.toLowerCase()}`);
  } catch {
    state.hidden.delete(target.id);
    render();
    say('No se pudo posponer');
  }
}

async function wake(id) {
  try {
    await postJson('/api/snooze', { id, mode: null });
    say('Despertado');
  } catch {
    say('No se pudo despertar');
  }
}

async function pin(target) {
  try {
    await postJson('/api/pin', { id: target.id, pinned: !target.pinned });
    say(target.pinned ? 'Quitado de foco' : 'Fijado en foco');
  } catch {
    say('No se pudo cambiar el foco');
  }
}

// The server only asks the Claude app: nothing says the session did open, so neither do the words.
const OPEN_FAILED = {
  404: 'No se pudo abrir: esa sesión ya no está. La pantalla se actualiza sola.',
  409: 'No se pudo abrir: ya no hay una sesión que la app de Claude pueda abrir.',
  502: 'No se pudo pedirle a la app de Claude que la abra. Probá de nuevo o buscala en Claude.',
};

async function openSession(id) {
  if (state.opening.has(id)) return;
  state.opening.add(id);
  render();
  try {
    await postJson('/api/open', { id });
    tell('Pediste abrir la sesión en la app de Claude.');
  } catch (error) {
    tell(OPEN_FAILED[error.status] ?? 'No se pudo pedir que se abra. Revisá que Flightdeck siga corriendo y probá de nuevo.', { failed: true });
  } finally {
    state.opening.delete(id);
    render();
  }
}

// The next step of a plan kept locally. The server only asks the Claude app for a new session with the command typed: the
// user sends it, so the words say it was written and not that it ran. A 409 is a step that moved on, or a repo whose main checkout is not known: the board is read again to tell.
async function shipStep(id, step) {
  if (state.shipping.has(id)) return;
  state.shipping.add(id);
  render();
  try {
    await postJson('/api/ship', { roadmap: id, step });
    tell('Quedó escrito en Claude: revisalo y envialo');
  } catch (error) {
    if (error.status === 409) {
      // Two causes share the 409: the step moved on, or the repo's main checkout is not known. The board says which: the
      // same step still offered after reading it again is the second.
      await refresh();
      const same = state.board?.cards.find((c) => c.id === id)?.next?.step === step;
      if (same) tell('No se pudo abrir: no se conoce el checkout principal de este repo', { failed: true });
      else tell('El paso cambió');
    } else {
      tell('No se pudo escribir el paso en Claude. Probá de nuevo.', { failed: true });
    }
  } finally {
    state.shipping.delete(id);
    render();
  }
}

// `info`: { session, where, group, seed, keys } (screens.js `answerInfo`).
function answerSession(info) {
  closeMenu({ restore: false });
  openAnswer({ session: info.session, where: info.where, group: info.group, seed: info.seed, returnKeys: info.keys, say });
}

// `task`: { id, tid, where, group, seed } (screens.js `closeInfo`), or a repo to sweep (screens.js `sweepInfo`).
function closeTask(task) {
  closeMenu({ restore: false });
  openClose(task, { say, onClosed: () => refresh() });
}

// `roadmap`: { id, title, where, group, seed, returnKey } (screens.js `dropInfo`). The way back is offered right after.
function dropRoadmap(roadmap) {
  closeMenu({ restore: false });
  openDrop(roadmap, { say, onDropped: () => {
    refresh();
    tell(`${roadmap.title} dada de baja.`, { undo: () => undropRoadmap(roadmap) });
  } });
}

async function undropRoadmap(roadmap) {
  try {
    await postJson('/api/drop', { id: roadmap.id, dropped: false });
    refresh();
    tell(`${roadmap.title} volvió.`);
  } catch {
    tell('No se pudo deshacer. Probá con fdeck undrop.', { failed: true });
  }
}

function copy(text) {
  navigator.clipboard.writeText(text).then(() => say(`Copiado: ${text}`), () => say('No se pudo copiar'));
}

// ---- menus ----

const snoozeItems = (target) => SNOOZE.map(([mode, label]) => ({ label, action: () => snooze(target, mode, label) }));

function menuItems(target) {
  const r = route();
  const items = [
    target.open ? { label: 'Abrir sesión', action: () => openSession(target.open) } : null,
    target.answer ? { label: 'Responder', action: () => answerSession(target.answer) } : null,
    target.task && !(r.kind === 'task' && r.id === target.task) ? { label: 'Ver tarea', action: () => go(hrefs.task(target.task)) } : null,
    target.roadmap && !(r.kind === 'roadmap' && r.id === target.roadmap) ? { label: 'Ver roadmap', action: () => go(hrefs.roadmap(target.roadmap)) } : null,
    'sep',
    target.id ? { label: 'Posponer', submenu: snoozeItems(target) } : null,
    target.id ? { label: target.pinned ? 'Quitar de foco' : 'Fijar en foco', action: () => pin(target) } : null,
    'sep',
    target.prUrl ? { label: 'Abrir PR', action: () => window.open(target.prUrl, '_blank', 'noopener') } : null,
    target.copy ? { label: 'Copiar', mono: target.copy, action: () => copy(target.copy) } : null,
    'sep',
    target.close ? { label: 'Cerrar tarea…', danger: true, action: () => closeTask(target.close) } : null,
    target.drop ? { label: 'Ya no va…', danger: true, action: () => dropRoadmap(target.drop) } : null,
  ].filter(Boolean);
  // No separator at either end, nor two in a row.
  const out = [];
  for (const item of items) if (item !== 'sep' || (out.length && out.at(-1) !== 'sep')) out.push(item);
  while (out.at(-1) === 'sep') out.pop();
  return out;
}

function menuFor(node, at) {
  let target = null;
  for (let n = node; n && n !== document.body; n = n.parentElement) {
    if (n.menuTarget) {
      target = n;
      break;
    }
  }
  if (!target) return false;
  const items = menuItems(target.menuTarget);
  if (!items.length) return false;
  const box = at ?? target.getBoundingClientRect();
  openMenu({ x: at ? at.x : box.left + 24, y: at ? at.y : box.top + Math.min(box.height, 40), items, returnTo: document.activeElement, byKeyboard: !at });
  return true;
}

document.addEventListener('contextmenu', (event) => {
  if (!content.contains(event.target) || event.target.closest('input')) return;
  if (menuFor(event.target, { x: event.clientX, y: event.clientY })) event.preventDefault();
});

function snoozedList() {
  const list = state.board?.snoozed ?? [];
  const when = (s) => (s.mode === 'change' ? 'hasta que cambie'
    : new Date(s.until).toLocaleString('es', { weekday: 'short', hour: '2-digit', minute: '2-digit' }));
  const node = el('div.plist', { role: 'dialog', 'aria-label': 'Pospuestos' },
    el('div.phead', el('span', 'Pospuestos'), el('span.muted.light', 'vuelven solos')),
    list.map((s) => el('div.prow', el('div.what', el('div.t', s.title ?? s.label), el('div.m', { 'data-kind': s.kind },
      [{ task: 'tarea', roadmap: 'roadmap', session: 'sesión' }[s.kind] ?? s.kind, s.title ? s.label : null].filter(Boolean).join(' · '))),
      el('span.muted', when(s)),
      el('button.btn.wake', { type: 'button', onclick: () => { wake(s.id); toggleSnoozed(); } }, 'Despertar'))));
  return node;
}

let snoozedPop = null;
function toggleSnoozed() {
  if (snoozedPop) {
    snoozedPop.remove();
    snoozedPop = null;
    snoozedButton.removeAttribute('data-open');
    return;
  }
  snoozedPop = snoozedList();
  document.body.append(snoozedPop);
  const box = snoozedButton.getBoundingClientRect();
  snoozedPop.style.top = `${box.bottom + 8}px`;
  snoozedPop.style.left = `${Math.max(8, Math.min(box.left, innerWidth - snoozedPop.offsetWidth - 8))}px`;
  snoozedButton.setAttribute('data-open', '');
  snoozedPop.querySelector('button')?.focus();
  const outside = (event) => {
    if (snoozedPop && !snoozedPop.contains(event.target) && event.target !== snoozedButton) toggleSnoozed();
    if (!snoozedPop) document.removeEventListener('pointerdown', outside, true);
  };
  document.addEventListener('pointerdown', outside, true);
}
snoozedButton.addEventListener('click', toggleSnoozed);

// ---- rendering ----

function facetsOfBoard() {
  const b = state.board;
  return [...b.needsYou.map((i) => needsFacets(i, b)), ...b.cards.map(cardFacets), ...b.loose.map(sessionFacets)];
}

filterButton.addEventListener('click', () => {
  if (!state.board) return;
  openFilters(filterButton, facetsOfBoard(), state.filters, () => {
    saveFilters(state.filters);
    render();
  });
});

searchInput.addEventListener('input', () => {
  state.search = searchInput.value;
  render();
});

const view = () => ({
  filters: state.filters,
  search: parseSearch(state.search),
  focus: state.focus,
  hidden: state.hidden,
  now: Date.now(),
  showAll: () => setFocus(false),
  allNeeds: state.allNeeds,
  showAllNeeds: () => {
    state.allNeeds = true;
    render();
  },
  clearFilters: () => {
    Object.values(state.filters).forEach((s) => s.clear());
    saveFilters(state.filters);
    searchInput.value = state.search = '';
    render();
  },
  loading: loadingWave,
  closeTask,
  dropRoadmap,
  answerSession,
  opening: state.opening,
  openSession,
  shipping: state.shipping,
  shipStep,
  snoozeMenu: (button, target) => {
    const box = button.getBoundingClientRect();
    openMenu({ x: box.left, y: box.bottom + 4, items: snoozeItems(target), returnTo: button, byKeyboard: true, label: 'Posponer' });
  },
});

function setFocus(on) {
  state.focus = on;
  localStorage.setItem(FOCUS_KEY, on ? '1' : '0');
  render();
}

function chips() {
  const groups = [
    ['tools', (v) => TOOL_NAMES[v] ?? v, 'agente'],
    ['projects', (v) => v, 'proyectos'],
    ['repos', (v) => v, 'repos'],
    ['states', (v) => STATES[v] ?? v, 'estados'],
  ];
  return el('div.chips', groups.filter(([key]) => state.filters[key].size).map(([key, name, what]) =>
    el('span.chip', [...state.filters[key]].map(name).join(', '),
      el('button', {
        type: 'button', 'aria-label': `Quitar filtro de ${what}`,
        onclick: () => { state.filters[key].clear(); saveFilters(state.filters); render(); },
      }, '×'))));
}

function titleBar(r, screen) {
  const back = screen.back ? el('a.back', { href: screen.back.href }, el('b', { 'aria-hidden': 'true' }, '‹'), ` ${screen.back.label}`) : null;
  titleLeft.replaceChildren(...[back ?? el('span.tb-title', 'Flightdeck'), boardLike(r) && activeCount(state.filters) ? chips() : null].filter(Boolean));
  titleCenter.replaceChildren(screen.center ?? (boardLike(r) ? el('div.seg', { role: 'group', 'aria-label': 'Mostrar' },
    el('button', { type: 'button', 'aria-pressed': String(!state.focus), onclick: () => setFocus(false) }, 'Todo'),
    el('button', { type: 'button', 'aria-pressed': String(state.focus), onclick: () => setFocus(true) }, 'Foco')) : ''));
  const snoozed = state.board?.snoozed.length ?? 0;
  snoozedButton.textContent = `${snoozed} ${snoozed === 1 ? 'pospuesto' : 'pospuestos'}`;
  const count = activeCount(state.filters);
  filterButton.replaceChildren(...['Filtrar', count ? el('span.c', { 'aria-label': `${count} activos` }, String(count)) : null].filter(Boolean));
  placeChildren(titleRight, r.kind === 'settings' ? []
    : [r.kind === 'board' && snoozed ? snoozedButton : null, boardLike(r) ? filterButton : null, searchBox, gearLink].filter(Boolean));
}

// Puts these controls in this order, moving only the ones out of place. replaceChildren would
// take the search box out and back on every render, and a node taken out loses the focus: one letter per click.
function placeChildren(parent, nodes) {
  for (const child of [...parent.children]) if (!nodes.includes(child)) child.remove();
  nodes.forEach((node, i) => {
    if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] ?? null);
  });
}

function screenFor(r) {
  const v = view();
  const board = state.board;
  const detail = state.detail?.key === r.key ? state.detail : null;
  if (r.kind === 'board') return boardScreen(board, v);
  if (r.kind === 'settings') return settingsScreen(r.id);
  if (r.kind === 'project') return projectScreen(board, v, r.id, detail);
  if (r.kind === 'repo') return repoScreen(board, v, r.id, detail?.error ? { branches: [] } : detail?.data ?? null);
  const what = r.kind === 'task' ? 'la tarea' : 'el roadmap';
  if (detail?.error) {
    return {
      back: { label: 'Tablero', href: hrefs.board },
      title: 'No encontrado',
      body: [el('div.empty', el('h1', detail.error.status === 404 ? `No encontré ${what}` : `No se pudo leer ${what}`),
        el('p.muted', detail.error.status === 404 ? 'Puede que se haya movido o que el índice no lo tenga todavía.' : 'Se vuelve a intentar con el próximo cambio.'))],
    };
  }
  if (!detail) return { back: { label: 'Tablero', href: hrefs.board }, title: 'Flightdeck', body: [loadingWave(r.kind === 'task' ? 'Leyendo la tarea' : 'Leyendo el roadmap')] };
  return r.kind === 'task' ? taskScreen(board, v, detail.data) : roadmapScreen(board, v, detail.data, r.plan);
}

let lastSignature = null;

function render() {
  if (!state.board) {
    if (state.boardError) {
      content.replaceChildren(el('div.empty', el('h1', 'No se pudo leer el tablero'),
        el('p.muted', 'Abrí Flightdeck de nuevo con fdeck app. Se vuelve a intentar con el próximo cambio.')));
    }
    return;
  }
  const r = route();
  // Nothing shown changed: the page is left as it is, focus, hover and scroll included.
  // Ajustes changes with its own data, not with every board version: a re-render must not catch a field mid-word.
  const signature = JSON.stringify([location.hash, r.kind === 'settings' ? settingsStamp() : state.board.version, state.detail?.key === r.key ? state.detail : null,
    [...state.hidden], [...state.opening], [...state.shipping], state.focus, state.allNeeds, state.search, Object.values(state.filters).map((s) => [...s]), Math.floor(Date.now() / 60_000), theme()]);
  if (signature === lastSignature) return;
  lastSignature = signature;
  const started = performance.now();
  const focused = document.activeElement?.dataset?.key;
  const screen = screenFor(r);
  titleBar(r, screen);
  document.title = screen.title && screen.title !== 'Flightdeck' ? `${screen.title} · Flightdeck` : 'Flightdeck';
  content.replaceChildren(...[screen.band ?? null, el('div.wrap', { 'aria-busy': state.detail?.key !== r.key && r.api ? 'true' : null }, screen.body.flat().filter(Boolean))].filter(Boolean));
  content.menuTarget = screen.menu ?? null;
  settlePeek(content);
  // "Responder" goes away once the question is answered: the focus stays on its row.
  if (focused) {
    const row = focused.startsWith('answer:') ? `[data-key^="need:${CSS.escape(focused.slice(7))}"]` : null;
    focusQuietly(content.querySelector(`[data-key="${CSS.escape(focused)}"]`) ?? (row && content.querySelector(row)));
  }
  // How long a screen takes to build and lay out, for the render budget (50 ms with 40 roadmaps).
  content.offsetHeight;
  const ms = performance.now() - started;
  performance.measure(`fdeck:render:${r.kind}`, { start: started, duration: ms });
  window.fdeckLastRender = { screen: r.kind, ms };
  if (state.shown !== r.key) {
    state.shown = r.key;
    if (!focused) content.focus({ preventScroll: true });
  }
}

// ---- navigation ----

function go(href) {
  if (href.startsWith('#')) location.hash = href;
  else window.open(href, '_blank', 'noopener');
}

function zoomOut() {
  const back = titleLeft.querySelector('a.back');
  if (back) go(back.getAttribute('href'));
}

window.addEventListener('hashchange', () => {
  closeMenu({ restore: false });
  closeFilters();
  const r = route();
  window.scrollTo(0, 0);
  if (r.api && state.detail?.key !== r.key) {
    state.detail = null;
    render();
    loadDetail(r).then(render);
  } else render();
});

// A click anywhere on a row follows its link, unless it was on a control of its own.
content.addEventListener('click', (event) => {
  if (closeOpen() || answerOpen()) return;
  if (event.defaultPrevented || event.button !== 0 || event.target.closest('a, button, input, [role="menu"]')) return;
  const row = event.target.closest('[data-href]');
  if (row) go(row.dataset.href);
});

const navigable = () => [...content.querySelectorAll('[data-nav]')].filter((n) => n.offsetParent !== null);

document.addEventListener('keydown', (event) => {
  // The close and answer dialogs handle their own keys.
  if (closeOpen() || answerOpen()) return;
  const typing = event.target.closest?.('input, textarea');
  if ((event.metaKey || event.ctrlKey) && event.key === ',') {
    event.preventDefault();
    if (!isSettings(location.hash)) go('#/ajustes/general');
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    searchInput.focus();
    searchInput.select();
    return;
  }
  if (event.key === 'Escape') {
    if (menuOpen()) return closeMenu();
    if (filtersOpen()) return closeFilters();
    if (snoozedPop) return toggleSnoozed();
    if (typing && searchInput.value) {
      searchInput.value = state.search = '';
      render();
      return;
    }
    if (typing) return searchInput.blur();
    return zoomOut();
  }
  if (typing || menuOpen() || filtersOpen() || snoozedPop || event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault();
    menuFor(document.activeElement === content ? content : document.activeElement);
    return;
  }
  if (event.key === '/') {
    event.preventDefault();
    searchInput.focus();
    return;
  }
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
  if (!step || event.target.closest('.seg, .chips, .tb-right')) return;
  const items = navigable();
  if (!items.length) return;
  event.preventDefault();
  const at = items.indexOf(document.activeElement);
  const next = at === -1 ? (step > 0 ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, at + step));
  items[next].focus();
  items[next].scrollIntoView({ block: 'nearest' });
});

// ---- launch, live updates ----

const launch = el('div.launch', { 'aria-hidden': 'true' },
  el('fd-flap', { mode: 'intro', size: 168, theme: theme() === 'dark' ? 'oscuro' : 'claro', label: '' }),
  el('p', 'Flightdeck está abriendo'));
document.body.append(launch);

function landed() {
  const flap = launch.querySelector('fd-flap');
  flap.land?.();
  launch.classList.add('gone');
  setTimeout(() => launch.remove(), 250);
}

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  lastSignature = null;
  render();
  repaintAll();
});

const events = new EventSource('/api/events');
// A new start has a new token: only a new page has it.
events.addEventListener('hello', (event) => (JSON.parse(event.data).boot === boot ? refresh() : location.reload()));
events.addEventListener('board', () => refresh());
initSettings({ events, render: () => render(), repaint: repaintAll, say });
// Ages move on by themselves.
setInterval(render, 60_000);

navigator.serviceWorker?.register('/sw.js').catch(() => {});

const first = route();
Promise.all([loadBoard(), loadDetail(first)]).then(() => {
  render();
  landed();
});
