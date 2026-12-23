import { language, tr } from './words.js';
// DOM helpers and the app's words. Text only ever goes in as text: titles and questions come from files and agents.

// el('a.btn.primary', { href, onclick, 'data-x': 1 }, ...children). A plain object as the second argument is attributes.
export function el(spec, attrs, ...children) {
  const [tag, ...classes] = spec.split('.');
  const node = document.createElement(tag || 'div');
  if (classes.length) node.className = classes.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [name, value] of Object.entries(attrs ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name === 'class') node.className = [node.className, value].filter(Boolean).join(' ');
    else node.setAttribute(name, value === true ? '' : String(value));
  }
  node.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false && child !== ''));
  return node;
}

export const TOOLS = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor' };

// What a needs-you item is, as a word in its colour.
export const NEED_WORDS = {
  permission: [tr('Pide permiso'), 's-perm'],
  asked: [tr('Te preguntó algo'), 's-ask'],
  ready: [tr('Listo para integrar'), 's-ready'],
  'changes asked': [tr('Cambios pedidos'), 's-changes'],
  blocked: [tr('Bloqueada'), 's-changes'],
  'needs you': [tr('Te espera'), 's-q'],
  check: [tr('Falla un check'), 's-fail'],
  question: [tr('Pregunta abierta'), 's-q'],
  gate: [tr('Paso tuyo'), 's-q'],
};

export const TASK_WORDS = {
  done: tr('Lista'), merged: tr('Mergeada'), integrated: tr('Integrada'), 'in progress': tr('En progreso'), todo: tr('Por hacer'), ready: tr('Por hacer'),
  'needs you': tr('Te espera'), 'changes asked': tr('Cambios pedidos'), blocked: tr('Bloqueada'), cancelled: tr('Descartada'),
  canceled: tr('Descartada'), dropped: tr('Descartada'), deferred: tr('Diferida'),
};
export const TASK_TONES = {
  'in progress': 'st-prog', 'needs you': 'st-need', 'changes asked': 's-changes', blocked: 's-changes',
};
export const DONE = new Set(['merged', 'done', 'integrated', 'cancelled', 'canceled', 'dropped', 'deferred']);

// A session's state, as said on a row: [word, tone].
export function sessionWords(session) {
  if (!session) return null;
  if (session.state === 'permission') return [tr('Pide permiso'), 's-perm'];
  if (session.state === 'working') return [tr('Trabajando'), 'k-work'];
  if (session.state === 'silent') return [tr('Sin señales'), 'k-stuck'];
  if (session.state === 'ended') return [tr('Terminó'), 'k-idle'];
  if (session.reason === 'asked') return [tr('Te preguntó algo'), 's-ask'];
  if (session.reason === 'done') return [tr('Espera integrar'), 'k-idle'];
  return [tr('Esperando'), 'k-idle'];
}

const MINUTE = 60_000;
// "14 min", "3 h", "2 d": a column of ages.
export function age(iso, now = Date.now()) {
  const ms = now - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '';
  if (ms < MINUTE) return tr('ahora');
  if (ms < 60 * MINUTE) return `${Math.floor(ms / MINUTE)} min`;
  if (ms < 48 * 60 * MINUTE) return `${Math.floor(ms / (60 * MINUTE))} h`;
  return `${Math.floor(ms / (24 * 60 * MINUTE))} d`;
}

// "hace 2 días", "ayer": a moment in a sentence.
export function ago(iso, now = Date.now()) {
  const ms = now - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '';
  const days = Math.floor(ms / (24 * 60 * MINUTE));
  if (ms < MINUTE) return tr('recién');
  if (ms < 60 * MINUTE) return tr`hace ${Math.floor(ms / MINUTE)} min`;
  if (days < 1) return tr`hace ${Math.floor(ms / (60 * MINUTE))} h`;
  if (days === 1) return tr('ayer');
  return tr`hace ${days} días`;
}

// When something was last read: a fixed time, with the day once it is not today's.
export function readAt(iso, now = Date.now()) {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return '';
  const time = at.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });
  return at.toDateString() === new Date(now).toDateString() ? time : `${at.toLocaleDateString(language, { day: 'numeric', month: 'short' })} ${time}`;
}

export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
export const joinDot = (...parts) => parts.flat().filter(Boolean).join(' · ');

// The token is in the page the server sent; it is never in a URL.
const token = () => document.querySelector('meta[name="flightdeck-token"]').content;

export async function getJson(path) {
  const answer = await fetch(path);
  if (!answer.ok) throw Object.assign(new Error(`${path}: ${answer.status}`), { status: answer.status });
  return answer.json();
}

export async function postJson(path, body) {
  const answer = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Flightdeck-Token': token() },
    body: JSON.stringify(body),
  });
  // A token from an earlier start: only a new page has the right one.
  if (answer.status === 403) location.reload();
  if (!answer.ok) {
    const { error, code } = await answer.json().catch(() => ({}));
    throw Object.assign(new Error(`${path}: ${answer.status}`), { status: answer.status, say: error, code });
  }
  return answer.json();
}

// Line icons on a 20 px grid, drawn with the text's own colour.
const ICONS = {
  now: 'M10 3v3M10 14v3M3 10h3M14 10h3M10 7.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  flight: 'M3 11.5 17 4l-4 12.5-3.2-4.8L3 11.5zM9.8 11.7 17 4',
  map: 'M3 5.5 7.5 4l5 2L17 4.5v10L12.5 16l-5-2L3 15.5zM7.5 4v10M12.5 6v10',
  agents: 'M7 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM2.5 16c0-2.5 2-4.5 4.5-4.5s4.5 2 4.5 4.5M13 9a2 2 0 1 0 0-4M14 11.7c2 .3 3.5 2 3.5 4.3',
  gallery: 'M3.5 4h13v12h-13zM3.5 13l3.5-3.5 3 3 2.5-2.5 4 4M12.8 7.4h.01',
  star: 'M10 3.2l2.1 4.3 4.7.7-3.4 3.3.8 4.7-4.2-2.2-4.2 2.2.8-4.7L3.2 8.2l4.7-.7z',
  grid: 'M3.5 3.5h5.2v5.2H3.5zM11.3 3.5h5.2v5.2h-5.2zM3.5 11.3h5.2v5.2H3.5zM11.3 11.3h5.2v5.2h-5.2z',
  person: 'M10 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4 16.5c0-3 2.7-4.8 6-4.8s6 1.8 6 4.8',
  share: 'M10 12.5V3.5M6.5 6.5 10 3l3.5 3.5M5.5 9.5H4v7h12v-7h-1.5',
  chart: 'M4 16V10M8 16V5M12 16v-4M16 16V7', note: 'M5 3.5h7l3.5 3.5v9.5H5zM12 3.5V7h3.5M7.5 10.5h5M7.5 13.5h3',
  code: 'M7 6.5 3.5 10 7 13.5M13 6.5l3.5 3.5-3.5 3.5M11.3 4.5 8.7 15.5',
  brush: 'M16.5 3.5 9 11M6.5 11.2a2.6 2.6 0 0 1 2.4 2.6c0 2-2.2 2.9-5.4 2.7 1.2-.7 1-1.6 1.1-2.7a2.3 2.3 0 0 1 1.9-2.6z',
  cube: 'M10 3l6.2 3.5v7L10 17l-6.2-3.5v-7zM3.8 6.5 10 10l6.2-3.5M10 10v7',
  plus: 'M10 4.5v11M4.5 10h11', check: 'M4.5 10.5l3.5 3.5 7.5-8', close: 'M5.5 5.5l9 9M14.5 5.5l-9 9', more: 'M5 10h.01M10 10h.01M15 10h.01',
  edit: 'M4 16l.7-3.2L13.5 4l2.5 2.5-8.8 8.8z', up: 'M10 15.5v-11M5.5 9 10 4.5 14.5 9', down: 'M10 4.5v11M5.5 11l4.5 4.5 4.5-4.5',
  left: 'M12.5 4.5 7 10l5.5 5.5', right: 'M7.5 4.5 13 10l-5.5 5.5', trash: 'M4 6h12M8 6V4h4v2M5.5 6l.7 10.5h7.6L14.5 6',
  play: 'M7 4.5v11l8.5-5.5z', pause: 'M7 5v10M13 5v10', update: 'M10 3.5v8.5M6.5 8.8 10 12.3l3.5-3.5M4 16h12',
  gear: 'M4 6.5h7M15 6.5h1M4 13.5h1M9 13.5h7M13 4.5v4M7 11.5v4', menu: 'M3.5 6h13M3.5 10h13M3.5 14h13', copy: 'M7 7h9v9H7zM13 7V4H4v9h3',
  sound: 'M4 8v4M7 5.5v9M10 3.5v13M13 6.5v7M16 8.5v3', link: 'M8.5 11.5a3 3 0 0 0 4.2 0l2.5-2.5a3 3 0 0 0-4.2-4.2L10 5.8M11.5 8.5a3 3 0 0 0-4.2 0L4.8 11a3 3 0 0 0 4.2 4.2l1-1',
  download: 'M10 3.5v9M6.5 9.3 10 12.8l3.5-3.5M4 16.5h12', reset: 'M4.5 10a5.5 5.5 0 1 0 1.8-4.1L4.5 7.5M4.5 4v3.5H8', grip: 'M8 6h.01M12 6h.01M8 10h.01M12 10h.01M8 14h.01M12 14h.01',
};
const SVG = 'http://www.w3.org/2000/svg';
export function icon(name, size = 18) {
  const node = document.createElementNS(SVG, 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 20 20', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': name === 'more' || name === 'grip' ? 2.4 : 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: `icon i-${name}` })) node.setAttribute(key, value);
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', ICONS[name] ?? ICONS.star);
  node.append(path);
  return node;
}
// A button that is only an icon: `label` is its name and its tooltip.
export const iconButton = (name, label, onclick, more = {}) => el('button.ibtn', { type: 'button', 'aria-label': label, title: label, onclick, ...more }, icon(name));

// The theme as the glass and the flap need it: forced by data-theme, else the OS.
export const theme = () =>
  document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

// A three-flap wave over one line of what is loading (IDENTITY.md, Loading).
export const loadingWave = (words) =>
  el('div.loading', { role: 'status', 'aria-label': tr('Cargando') },
    el('div.wave', [0, 160, 320].map((delay) =>
      el('fd-flap', { mode: 'loop', size: 28, period: 1400, delay, label: '', theme: theme() === 'dark' ? 'oscuro' : 'claro' }))),
    el('p.muted', words));
