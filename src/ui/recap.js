// «Compartir mi semana»: the last days as a picture, a split-flap board with the numbers the user chose. It is drawn here,
// on a canvas, and goes nowhere until the user copies or saves it.
import { TOOLS, el, getJson, icon } from './dom.js';
import { language, tr } from './words.js';

const KEY = 'fdeck.recap';
const WIDTH = 1200;
const HEIGHT = 675;
const SCALE = 2;
const TITLE_MAX = 60;
const FRESH_MS = 60_000;
const DIGITS = 6;
const LETTERS = 10;

// Each number: its words on the board, for one and for many, its name in the choices, and where it is.
const NUMBERS = {
  roadmaps: { words: [tr('ROADMAP'), tr('ROADMAPS')], name: tr('Roadmaps terminados'), of: (r) => r.roadmaps },
  tasks: { words: [tr('TAREA'), tr('TAREAS')], name: tr('Tareas terminadas'), of: (r) => r.tasks },
  lines: { words: [tr('LÍNEA'), tr('LÍNEAS')], name: tr('Líneas de código'), of: (r) => r.lines?.added ?? null },
  tokens: { words: [tr('TOKEN'), tr('TOKENS')], name: tr('Tokens usados'), of: (r) => r.tokens?.total ?? null },
  results: { words: [tr('RESULTADO'), tr('RESULTADOS')], name: tr('Resultados creados'), of: (r) => r.results },
  days: { words: [tr('DÍA'), tr('DÍAS')], name: tr('Días con trabajo'), of: (r) => r.days.active },
};
const PERIODS = { week: [tr('7 días'), tr('Mi semana')], month: [tr('30 días'), tr('Mi mes')] };

// What was chosen last time. `shown` is null until the user chooses: then the card shows what there is.
function saved() {
  const kept = { period: 'week', shown: null, names: false, title: null };
  try {
    const { period, shown, names, title } = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    if (Object.hasOwn(PERIODS, period)) kept.period = period;
    if (Array.isArray(shown)) kept.shown = shown.filter((each) => Object.hasOwn(NUMBERS, each));
    if (typeof title === 'string') kept.title = title.slice(0, TITLE_MAX);
    kept.names = names === true;
  } catch { /* what was kept is not readable: as new */ }
  return kept;
}
const choice = saved();
const keep = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(choice));
  } catch { /* it is only for next time */ }
};

const held = new Map();
let version = 0;
export const recapStamp = () => [version, choice.period];

function load(view) {
  const { period } = choice;
  const kept = held.get(period);
  if (kept && (kept.loading || Date.now() - kept.at < FRESH_MS)) return kept;
  const entry = { at: Date.now(), loading: true, data: kept?.data ?? null, failed: false };
  held.set(period, entry);
  getJson(`/api/recap/${period}`).then((data) => (entry.data = data), () => (entry.failed = true)).then(() => {
    Object.assign(entry, { loading: false, at: Date.now() });
    version += 1;
    view.redraw();
  });
  return entry;
}

const shownOf = (data) => {
  const known = Object.keys(NUMBERS).filter((key) => NUMBERS[key].of(data) !== null);
  if (choice.shown) return known.filter((key) => choice.shown.includes(key));
  const some = known.filter((key) => NUMBERS[key].of(data) > 0).slice(0, 4);
  return some.length ? some : ['tasks'];
};

// Six flaps: whole while it fits, then in thousands or millions.
export function short(n) {
  const whole = n.toLocaleString(language, { useGrouping: 'always' });
  if (whole.length <= DIGITS) return whole;
  const [unit, by] = n < 999_500 ? ['K', 1e3] : n < 999_500_000 ? ['M', 1e6] : ['B', 1e9];
  const value = n / by;
  return `${value.toLocaleString(language, { maximumFractionDigits: value < 99.95 ? 1 : 0, useGrouping: false })}${unit}`;
}

function titleOf(data) {
  const agents = data.agents.map((tool) => (tool === 'claude' ? 'Claude' : TOOLS[tool]));
  const mine = PERIODS[data.period][1];
  return agents.length > 1 ? tr`${mine} con ${agents[0]} y ${agents[1]}` : agents.length ? tr`${mine} con ${agents[0]}` : mine;
}

function datesOf(data) {
  const format = new Intl.DateTimeFormat(language, { day: 'numeric', month: 'long' });
  return format.formatRange(new Date(data.from), new Date(data.to));
}

// ---- drawing ----

const text400 = (size) => `400 ${size}px "Flightdeck B612", system-ui, sans-serif`;
const text700 = (size) => `700 ${size}px "Flightdeck B612", system-ui, sans-serif`;
const mono700 = (size) => `700 ${size}px "Flightdeck B612 Mono", ui-monospace, monospace`;

function wrapped(ctx, text, width) {
  const lines = [''];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
    if (ctx.measureText(next).width <= width || !lines.at(-1)) lines[lines.length - 1] = next;
    else lines.push(word);
  }
  return lines;
}

function cut(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text;
  let end = text.length;
  while (end && ctx.measureText(`${text.slice(0, end)}…`).width > width) end -= 1;
  return `${text.slice(0, end).trimEnd()}…`;
}

// One flap: two halves with the gap between them, and its letter behind the gap.
function flap(ctx, letter, { x, y, w, h, size, lit }) {
  const middle = y + h / 2;
  const halves = lit ? [['#ffffff', '#eeece4'], ['#faf8f1', '#e6e3da']] : [['#33343a', '#27282c'], ['#2b2c31', '#222327']];
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.max(3, w * 0.12));
  ctx.clip();
  for (const [i, [from, to]] of halves.entries()) {
    const top = i ? middle : y;
    const fill = ctx.createLinearGradient(0, top, 0, top + h / 2);
    fill.addColorStop(0, from);
    fill.addColorStop(1, to);
    ctx.fillStyle = fill;
    ctx.fillRect(x, top, w, h / 2);
  }
  if (letter !== ' ') {
    ctx.fillStyle = lit ? '#0a4fa6' : '#f3f1ea';
    ctx.font = mono700(size);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(letter, x + w / 2, middle + size * 0.355);
  }
  ctx.fillStyle = '#0b0c0e';
  ctx.fillRect(x, middle - h * 0.014, w, h * 0.028);
  ctx.restore();
}

function board(ctx, data, shown) {
  const [x, y, w, h] = [500, 52, 640, HEIGHT - 104];
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, .45)';
  ctx.shadowBlur = 60;
  ctx.shadowOffsetY = 34;
  ctx.fillStyle = '#17181b';
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 20);
  ctx.fill();
  ctx.restore();
  const pad = 30;
  const rows = shown.length;
  const tall = Math.min(92, (h - pad * 2 - (rows - 1) * 16) / rows);
  const big = { w: 46, h: tall, size: Math.min(56, tall * 0.62) };
  const small = { w: 24, h: Math.min(48, tall * 0.62), size: 24 };
  const space = rows > 1 ? Math.min(56, (h - pad * 2 - tall * rows) / (rows - 1)) : 0;
  const first = y + (h - tall * rows - space * (rows - 1)) / 2;
  shown.forEach((key, i) => {
    const top = first + i * (tall + space);
    const value = NUMBERS[key].of(data);
    [...short(value).padStart(DIGITS)].forEach((letter, n) => flap(ctx, letter, { x: x + pad + n * 50, y: top, ...big, lit: i === 0 && letter !== ' ' }));
    const left = x + w - pad - LETTERS * small.w - (LETTERS - 1) * 2;
    [...NUMBERS[key].words[value === 1 ? 0 : 1].padEnd(LETTERS)].slice(0, LETTERS).forEach((letter, n) => flap(ctx, letter, { x: left + n * (small.w + 2), y: top + (tall - small.h) / 2, ...small }));
  });
}

function logo(ctx, x, y, size) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 1024, size / 1024);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.roundRect(0, 0, 1024, 1024, 230);
  ctx.fill();
  ctx.fillStyle = '#0062d1';
  ctx.fillRect(0, 500, 1024, 24);
  ctx.fill(new Path2D('M270 437 H600 V292 L790 512 L600 732 V587 H270 Z'));
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(270, 500, 520, 24);
  ctx.restore();
}

export function drawCard(canvas, data, { title, names, shown }) {
  canvas.width = WIDTH * SCALE;
  canvas.height = HEIGHT * SCALE;
  const ctx = canvas.getContext('2d');
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = '#0062d1';
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  board(ctx, data, shown);
  const [left, width] = [60, 400];
  logo(ctx, left, 52, 40);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = text700(30);
  ctx.fillText('Flightdeck', left + 54, 83);
  // The largest title that fits in four lines.
  let size = 62;
  let lines;
  for (; ; size -= 4) {
    ctx.font = text700(size);
    lines = wrapped(ctx, title, width);
    if (size <= 34 || (lines.length <= 4 && lines.every((line) => ctx.measureText(line).width <= width))) break;
  }
  lines = lines.slice(0, 5).map((line) => cut(ctx, line, width));
  const high = size * 1.08;
  const under = names && data.projects.length ? 2 : 1;
  let at = HEIGHT / 2 - (lines.length * high + under * 38) / 2 + size * 0.8;
  for (const line of lines) {
    ctx.fillText(line, left, at);
    at += high;
  }
  ctx.font = text400(26);
  at += 8;
  ctx.fillText(cut(ctx, datesOf(data), width), left, at);
  if (under > 1) {
    ctx.font = text400(22);
    ctx.fillText(cut(ctx, data.projects.slice(0, 3).join(' · '), width), left, at + 38);
  }
  ctx.font = text400(22);
  ctx.fillText(tr('Sabé en qué anda cada agente'), left, HEIGHT - 56);
}

// The same, in words: for who cannot see it, and to know what will be shared.
const inWords = (data, { title, names, shown }) => [title, datesOf(data), ...(names ? data.projects.slice(0, 3) : []),
  ...shown.map((key) => `${short(NUMBERS[key].of(data))} ${NUMBERS[key].words[NUMBERS[key].of(data) === 1 ? 0 : 1].toLowerCase()}`)].join('. ');

const fonts = () => Promise.all([text400(26), text700(60), mono700(56)].map((font) => document.fonts.load(font, 'A9'))).catch(() => {});

// ---- the screen ----

// The Mac app's window has no downloads: there the card is copied.
const canSave = !/AppleWebKit/.test(navigator.userAgent) || /Safari\//.test(navigator.userAgent);
const picture = (canvas) => new Promise((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error('no picture'))), 'image/png'));

export function recapScreen(view) {
  const { data, loading, failed } = load(view);
  const head = { title: tr('Compartir'), back: null };
  if (!data) {
    return { ...head, body: [failed && !loading
      ? el('div.empty', el('h1', tr('No se pudo contar')), el('p.muted', tr('Probá de nuevo en un momento.')), el('button.btn', { type: 'button', onclick: () => {
        held.delete(choice.period);
        version += 1;
        view.redraw();
      } }, tr('Probar de nuevo')))
      : el('div.empty', { role: 'status' }, el('i.live', { 'aria-hidden': 'true' }), el('h1', tr('Contando lo que hiciste')), el('p.muted', tr('La primera vez puede tardar unos segundos.')))] };
  }
  const canvas = el('canvas.recapcard', { role: 'img' });
  const now = () => ({ title: choice.title?.trim() || titleOf(data), names: choice.names, shown: shownOf(data) });
  const ready = fonts();
  const draw = () => {
    canvas.setAttribute('aria-label', inWords(data, now()));
    drawCard(canvas, data, now());
  };
  draw();
  ready.then(draw);
  const changed = () => {
    keep();
    draw();
  };

  const copy = async () => {
    try {
      // The promise goes in as it is: Safari only takes a copy that starts inside the click.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': ready.then(() => picture(canvas)) })]);
      view.tell(tr('Imagen copiada. Pegala donde quieras compartirla.'));
    } catch {
      view.tell(tr('No se pudo copiar la imagen.'), { failed: true });
    }
  };
  const save = async () => {
    await ready;
    const href = URL.createObjectURL(await picture(canvas));
    el('a', { href, download: `flightdeck-${data.to.slice(0, 10)}.png` }).click();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
  };
  const numbers = Object.entries(NUMBERS).map(([key, { name, of }]) => {
    const value = of(data);
    const box = el('input', { type: 'checkbox', 'data-key': `recap:${key}`, checked: value !== null && now().shown.includes(key), disabled: value === null, onchange: () => {
      const next = new Set(now().shown);
      if (box.checked) next.add(key);
      else next.delete(key);
      // A board with nothing on it is no card.
      if (!next.size) return (box.checked = true);
      choice.shown = [...next];
      return changed();
    } });
    return el('label.recapopt', box, el('span', name), el('span.n', value === null ? tr('sin datos') : value.toLocaleString(language)));
  });
  const title = el('input.input', { type: 'text', maxlength: TITLE_MAX, 'data-key': 'recaptitle', placeholder: titleOf(data), value: choice.title ?? '', oninput: () => {
    choice.title = title.value || null;
    changed();
  } });
  const names = el('input', { type: 'checkbox', 'data-key': 'recapnames', checked: choice.names, onchange: () => {
    choice.names = names.checked;
    changed();
  } });
  return { ...head, body: [el('div.recap',
    el('div.recapshow', canvas, el('div.toolrow',
      el('button.btn.big.primary', { type: 'button', 'data-key': 'recapcopy', onclick: copy }, tr('Copiar la imagen')),
      canSave ? el('button.btn.big', { type: 'button', 'data-key': 'recapsave', onclick: save }, icon('download', 16), tr('Guardar')) : null),
    el('p.muted', tr('Se arma en tu computadora y no se sube a ningún lado. La compartís vos.'))),
    el('div.recapside',
      el('div.seg', { role: 'group', 'aria-label': tr('Período') }, Object.entries(PERIODS).map(([key, [name]]) => el('button', { type: 'button', 'data-key': `period:${key}`, 'aria-pressed': String(choice.period === key), onclick: () => {
        choice.period = key;
        keep();
        view.redraw();
      } }, name))),
      el('label.field', el('span.flabel', tr('Título')), title),
      el('fieldset.recapset', el('legend.flabel', tr('Qué mostrar')), numbers),
      el('label.recapopt', names, el('span', tr('Mostrar los nombres de mis proyectos'))),
      el('p.muted.recaphow', tr('Las líneas son las que tus commits sumaron a la rama principal. En los tokens no se cuenta volver a leer lo que ya estaba guardado.'))))] };
}
