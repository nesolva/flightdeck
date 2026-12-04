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

export const TOOLS = { claude: 'Claude Code', cursor: 'Cursor' };

// What a needs-you item is, as a word in its colour.
export const NEED_WORDS = {
  permission: ['Pide permiso', 's-perm'],
  asked: ['Te preguntó algo', 's-ask'],
  ready: ['Listo para integrar', 's-ready'],
  'changes asked': ['Cambios pedidos', 's-changes'],
  blocked: ['Bloqueada', 's-changes'],
  'needs you': ['Te espera', 's-q'],
  check: ['Falla un check', 's-fail'],
  question: ['Pregunta abierta', 's-q'],
  gate: ['Paso tuyo', 's-q'],
};

export const TASK_WORDS = {
  merged: 'Mergeada', integrated: 'Integrada', 'in progress': 'En progreso', todo: 'Por hacer', ready: 'Por hacer',
  'needs you': 'Te espera', 'changes asked': 'Cambios pedidos', blocked: 'Bloqueada', cancelled: 'Descartada',
  canceled: 'Descartada', dropped: 'Descartada', deferred: 'Diferida',
};
export const TASK_TONES = {
  'in progress': 'st-prog', 'needs you': 'st-need', 'changes asked': 's-changes', blocked: 's-changes',
};
export const DONE = new Set(['merged', 'done', 'integrated', 'cancelled', 'canceled', 'dropped', 'deferred']);

// A session's state, as said on a row: [word, tone].
export function sessionWords(session) {
  if (!session) return null;
  if (session.state === 'permission') return ['Pide permiso', 's-perm'];
  if (session.state === 'working') return ['Trabajando', 'k-work'];
  if (session.state === 'silent') return ['Sin señales', 'k-stuck'];
  if (session.state === 'ended') return ['Terminó', 'k-idle'];
  if (session.reason === 'asked') return ['Te preguntó algo', 's-ask'];
  if (session.reason === 'done') return ['Espera integrar', 'k-idle'];
  return ['Esperando', 'k-idle'];
}

const MINUTE = 60_000;
// "14 min", "3 h", "2 d": a column of ages.
export function age(iso, now = Date.now()) {
  const ms = now - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '';
  if (ms < MINUTE) return 'ahora';
  if (ms < 60 * MINUTE) return `${Math.floor(ms / MINUTE)} min`;
  if (ms < 48 * 60 * MINUTE) return `${Math.floor(ms / (60 * MINUTE))} h`;
  return `${Math.floor(ms / (24 * 60 * MINUTE))} d`;
}

// "hace 2 días", "ayer": a moment in a sentence.
export function ago(iso, now = Date.now()) {
  const ms = now - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '';
  const days = Math.floor(ms / (24 * 60 * MINUTE));
  if (ms < MINUTE) return 'recién';
  if (ms < 60 * MINUTE) return `hace ${Math.floor(ms / MINUTE)} min`;
  if (days < 1) return `hace ${Math.floor(ms / (60 * MINUTE))} h`;
  if (days === 1) return 'ayer';
  return `hace ${days} días`;
}

// When something was last read: a fixed time, with the day once it is not today's.
export function readAt(iso, now = Date.now()) {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return '';
  const time = at.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
  return at.toDateString() === new Date(now).toDateString() ? time : `${at.toLocaleDateString('es', { day: 'numeric', month: 'short' })} ${time}`;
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
  if (!answer.ok) throw Object.assign(new Error(`${path}: ${answer.status}`), { status: answer.status });
  return answer.json();
}

// The theme as the glass and the flap need it: forced by data-theme, else the OS.
export const theme = () =>
  document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

// A three-flap wave over one line of what is loading (IDENTITY.md, Loading).
export const loadingWave = (words) =>
  el('div.loading', { role: 'status', 'aria-label': 'Cargando' },
    el('div.wave', [0, 160, 320].map((delay) =>
      el('fd-flap', { mode: 'loop', size: 28, period: 1400, delay, label: '', theme: theme() === 'dark' ? 'oscuro' : 'claro' }))),
    el('p.muted', words));
