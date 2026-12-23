// Ajustes: the app's appearance from GET /api/settings (theme and animated glass, applied on load and on every
// `settings` event), and the screen #/ajustes/<panel> with its panes. Every
// control saves on change through one queue of writes, each carrying the version the last one returned.
import { ago, el, getJson, plural } from './dom.js';
import { setDrift } from './drift.js';
import { glass } from './glass.js';
import { applyUpdate } from './sidebar.js';

export const PANES = [
  ['general', 'General'], ['proyectos', 'Proyectos'], ['notificaciones', 'Notificaciones'], ['apariencia', 'Apariencia'],
  ['autopilot', 'Autopilot'], ['integraciones', 'Integraciones'], ['limpieza', 'Limpieza'], ['actualizacion', 'Actualización'],
];
const NOTIFY = [
  ['asked', 'Un agente te pregunta algo'], ['permission', 'Un agente pide permiso'],
  ['done', 'Una tarea queda lista para integrar'], ['changes asked', 'Te piden cambios en un PR'], ['stuck', 'Un roadmap queda sin movimiento'],
];
// Stepper stops: − and + move to the neighbour, so a value written by hand still steps.
const STOPS = {
  'notify.afterMinutes': [0, 1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 90, 120],
  staleDays: [1, 2, 3, 5, 7, 10, 14, 21, 30, 45, 60],
  'autopilot.parallel': [1, 2, 3, 4, 5, 6],
  'autopilot.maxMinutes': [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 360, 480],
  'autopilot.maxBudgetUsd': [0, 1, 2, 5, 10, 20, 50, 100, 200, 500],
  silentMinutes: [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240],
};
const LOCALCI_README = 'https://github.com/nesolva/localci#readme';
const QUIET_MS = 10 * 60 * 1000;

const s = {
  data: null,
  loadError: false,
  errors: {}, // field -> what the server said, in its own words
  open: null, // the inline editor that is open: 'exclude', 'buildDirs', 'project:<name>', 'new'
  picked: new Set(), // repos ticked for a new project
  returnTo: '#/',
  stamp: 0,
};
let hooks = { render() {}, repaint() {}, say() {}, view: () => null };
const inputs = new Map(); // text fields live across renders, so a re-render never eats what is being typed

// A field's `change` fires on blur, during the mousedown of the button that ends the edit: re-rendering then would
// replace that button under the pointer and swallow its click. So a render waits until the click is through.
let pressing = false;
let held = false;
const changed = () => {
  s.stamp += 1;
  if (pressing) held = true;
  else hooks.render();
};
document.addEventListener('pointerdown', () => (pressing = true), true);
document.addEventListener('pointerup', () => {
  pressing = false;
  if (!held) return;
  held = false;
  setTimeout(() => hooks.render(), 0);
}, true);
const getPath = (object, key) => key.split('.').reduce((at, part) => at?.[part], object);
function setPath(object, key, value) {
  const [head, tail] = key.split('.');
  if (tail) object[head] = { ...object[head], [tail]: value };
  else object[head] = value;
}
export const isSettings = (hash) => /^#\/ajustes(\/|$)/.test(hash);
export const settingsStamp = () => s.stamp;

// ---- appearance ----

function apply() {
  const { appearance } = s.data.config;
  const root = document.documentElement;
  const wanted = appearance.theme === 'light' || appearance.theme === 'dark' ? appearance.theme : null;
  if ((root.dataset.theme ?? null) !== wanted) {
    if (wanted) root.dataset.theme = wanted;
    else delete root.dataset.theme;
    hooks.repaint();
  }
  setDrift({ headers: appearance.animateHeaders, cards: appearance.animateCards });
}

async function load() {
  try {
    s.data = await getJson('/api/settings');
    s.loadError = false;
    apply();
  } catch {
    s.loadError = true;
  }
  changed();
}

// ---- writes ----

const token = () => document.querySelector('meta[name="flightdeck-token"]').content;

async function post(path, body) {
  const answer = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Flightdeck-Token': token() },
    body: JSON.stringify(body),
  });
  // A token from an earlier start: only a new page has the right one.
  if (answer.status === 403) location.reload();
  const value = await answer.json().catch(() => ({}));
  if (!answer.ok) throw Object.assign(new Error(value.error ?? String(answer.status)), { status: answer.status, field: value.field, say: value.message });
  return value;
}

let queue = Promise.resolve();
// Shows the change at once, then saves it. A stale version (another page wrote) is read again and tried once more.
function save(patch, field = Object.keys(patch)[0]) {
  const local = structuredClone(s.data.config);
  for (const [key, value] of Object.entries(patch)) setPath(local, key, value);
  s.data = { ...s.data, config: local };
  delete s.errors[field];
  apply();
  changed();
  queue = queue.then(async () => {
    let ok = false;
    for (let attempt = 0; attempt < 2 && !ok; attempt += 1) {
      try {
        s.data = await post('/api/settings', { version: s.data.version, patch });
        ok = true;
      } catch (error) {
        if (error.status === 409 && attempt === 0 && !error.message.includes('invalid on disk')) {
          s.data = await getJson('/api/settings').catch(() => s.data);
          continue;
        }
        s.errors[field] = errorText(error);
        await load();
        break;
      }
    }
    if (ok) apply();
    changed();
    return ok;
  });
  return queue;
}

// The server says what is wrong in Spanish under `message`; its `error` is the API's English.
const errorText = (error) => error.say ?? 'No se pudo guardar.';

// ---- controls ----

const field = (key, make) => {
  if (!inputs.has(key)) inputs.set(key, make());
  return inputs.get(key);
};

function toggle(key, label) {
  const on = Boolean(getPath(s.data.config, key));
  return el('button.sw', {
    type: 'button', role: 'switch', 'aria-checked': String(on), 'aria-label': label, 'data-key': `sw:${key}`,
    onclick: () => save({ [key]: !on }),
  });
}

const timers = new Map();
function stepper(key, unit) {
  const value = getPath(s.data.config, key);
  const stops = STOPS[key];
  const move = (dir) => {
    const now = getPath(s.data.config, key);
    const next = dir > 0 ? stops.find((v) => v > now) : stops.findLast((v) => v < now);
    if (next === undefined) return;
    // Shown at once, saved when the clicks stop.
    setPath(s.data.config, key, next);
    changed();
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => save({ [key]: next }), 400));
  };
  return el('span.step-in', { role: 'group', 'aria-label': unit.label },
    el('button', { type: 'button', 'aria-label': `Menos ${unit.label.toLowerCase()}`, disabled: value <= stops[0], 'data-key': `dn:${key}`, onclick: () => move(-1) }, '−'),
    el('output', { 'aria-live': 'polite' }, unit.say(value)),
    el('button', { type: 'button', 'aria-label': `Más ${unit.label.toLowerCase()}`, disabled: value >= stops.at(-1), 'data-key': `up:${key}`, onclick: () => move(1) }, '+'));
}

const row = (main, control, extra = {}) => el('div.srow', extra, el('div.sl', main), control ?? null);
const lines = (title, meta) => [el('div', title), meta ? el('div.m', meta) : null];
const group = (...rows) => el('div.sgroup', rows);
const label = (text) => el('h2.sgl', text);
const fieldError = (key) => (s.errors[key] ? el('p.ferr', { role: 'alert', id: `err-${key}` }, s.errors[key]) : null);
const pills = (list) => list.map((item) => el('span.pill', item));
const swatch = (name) => glass(el('span.swatch.glass', { 'data-group': name, 'aria-hidden': 'true' }));

// A list edited in place: one entry per line, saved when the field loses focus.
function listEditor(key, title) {
  const area = field(`list:${key}`, () => el('textarea.list', {
    rows: 5, spellcheck: 'false', 'aria-label': title, 'data-key': `list:${key}`,
    onchange: () => save({ [key]: area.value.split('\n').map((l) => l.trim()).filter(Boolean) }),
  }));
  if (document.activeElement !== area) area.value = getPath(s.data.config, key).join('\n');
  return area;
}

function editButton(key, what) {
  const open = s.open === key;
  return el('button.btn.w', {
    type: 'button', 'aria-expanded': String(open), 'data-key': `edit:${key}`, 'aria-label': `${open ? 'Listo' : 'Editar'}: ${what}`,
    onclick: () => {
      s.open = open ? null : key;
      changed();
    },
  }, open ? 'Listo' : 'Editar');
}

// ---- panes ----

function general() {
  const { roots } = s.data;
  const input = field('root', () => el('input.text', {
    type: 'text', placeholder: '~/carpeta o /ruta/absoluta', 'aria-label': 'Agregar carpeta', spellcheck: 'false',
    autocomplete: 'off', 'data-key': 'root',
    onkeydown: (event) => {
      if (event.key === 'Enter') addRoot();
    },
  }));
  const addRoot = async () => {
    const value = input.value.trim();
    if (!value) return;
    if (await save({ roots: [...s.data.config.roots, value] })) input.value = '';
  };
  input.setAttribute('aria-invalid', s.errors.roots ? 'true' : 'false');
  if (s.errors.roots) input.setAttribute('aria-describedby', 'err-roots');
  else input.removeAttribute('aria-describedby');
  return [
    label('Carpetas a revisar'),
    group(
      roots.map((r) => row(lines(el('span.mono', r.value),
        r.exists ? `${plural(r.repos, 'repo', 'repos')} · ${plural(r.roadmaps, 'roadmap', 'roadmaps')}` : 'No se encuentra: sus roadmaps quedan como estaban'),
      el('button.btn.w', {
        type: 'button', disabled: roots.length < 2, 'data-key': `rm:${r.value}`, 'aria-label': `Quitar ${r.value}`,
        title: roots.length < 2 ? 'Tiene que quedar al menos una carpeta' : null,
        onclick: () => save({ roots: s.data.config.roots.filter((v) => v !== r.value) }),
      }, 'Quitar'))),
      row([el('div', input)], el('button.btn.w', { type: 'button', 'data-key': 'root-add', onclick: addRoot }, 'Agregar'), { class: 'add' }),
    ),
    fieldError('roots'),
    label('Excluir'),
    group(row(s.open === 'exclude' ? [listEditor('exclude', 'Patrones a excluir, uno por línea')]
      : [el('div.pills', pills(s.data.config.exclude))], editButton('exclude', 'Excluir'))),
    fieldError('exclude'),
  ];
}

function projectEditor(name, { globs, detected }) {
  const nameInput = field(`pname:${name}`, () => el('input.text', { type: 'text', 'aria-label': 'Nombre del proyecto', 'data-key': `pname:${name}` }));
  const globInput = field(`pglobs:${name}`, () => el('input.text', { type: 'text', 'aria-label': 'Repos (patrones, separados por coma)', spellcheck: 'false', 'data-key': `pglobs:${name}` }));
  if (document.activeElement !== nameInput) nameInput.value = name;
  if (document.activeElement !== globInput) globInput.value = globs.join(', ');
  // Editing a detected project writes it to config.json, where it then always wins.
  const write = () => {
    const newName = nameInput.value.trim();
    const newGlobs = globInput.value.split(',').map((g) => g.trim()).filter(Boolean);
    if (!newName || !newGlobs.length) {
      s.errors.projects = 'Un proyecto tiene nombre y al menos un repo.';
      return changed();
    }
    const next = {};
    for (const [key, value] of Object.entries(s.data.config.projects ?? {})) {
      if (key === name) next[newName] = newGlobs;
      else if (key !== newName) next[key] = value;
    }
    if (!(newName in next)) next[newName] = newGlobs;
    if (newName !== name) {
      inputs.delete(`pname:${name}`);
      inputs.delete(`pglobs:${name}`);
      s.open = `project:${newName}`;
    }
    save({ projects: next });
  };
  nameInput.onchange = write;
  globInput.onchange = write;
  const remove = () => {
    const next = { ...s.data.config.projects };
    delete next[name];
    s.open = null;
    save({ projects: next });
  };
  return el('div.srow.editor',
    el('div.sl', el('label', el('span.m', 'Nombre'), nameInput), el('label', el('span.m', 'Repos (patrones sobre el nombre de la carpeta)'), globInput)),
    el('div.acts', detected ? null : el('button.btn', { type: 'button', 'data-key': `pdel:${name}`, onclick: remove }, 'Eliminar')));
}

function proyectos() {
  const { confirmed, detected, suggestions, repos } = s.data.projects;
  const projectRow = (p, detectedOne) => {
    const key = `project:${p.name}`;
    const meta = detectedOne
      ? `${plural(p.repos.length, 'repo', 'repos')} ${p.folder ? `dentro de ${p.folder}` : 'unidos en Claude'} · detectado`
      : `${plural(p.repos.length, 'repo', 'repos')} · ${p.globs.join(', ')} · confirmado`;
    return [
      row(lines(el('span.pname', swatch(p.name), p.name), meta), editButton(key, p.name)),
      s.open === key ? projectEditor(p.name, detectedOne ? { globs: p.repos, detected: true } : { globs: p.globs }) : null,
    ];
  };
  const ignored = s.data.config.projectsIgnored ?? [];
  const suggestionRow = (g) => {
    const name = g.source === 'prefix' ? g.prefix : g.repos[0];
    const glob = g.source === 'prefix' ? `${g.prefix}${g.repos[0].charAt(g.prefix.length) || '-'}*` : null;
    return row(lines(el('span.pname', swatch(name), name), g.source === 'prefix'
      ? `${plural(g.repos.length, 'repo', 'repos')} con el prefijo ${g.prefix}${glob.at(-2)}`
      : `${g.repos.join(' y ')}: una sesión los usó juntos`),
    el('div.acts',
      el('button.btn', { type: 'button', 'aria-label': `Ignorar ${name}`, 'data-key': `ign:${name}`, onclick: () => save({ projectsIgnored: [...ignored, g.source === 'prefix' ? g.prefix : g.added] }) }, 'Ignorar'),
      el('button.btn.primary', { type: 'button', 'aria-label': `Agrupar ${name}`, 'data-key': `grp:${name}`, onclick: () => save({ projects: { ...s.data.config.projects, [name]: glob ? [glob] : g.repos } }) }, 'Agrupar')));
  };
  const all = [...confirmed.map((p) => projectRow(p, false)), ...detected.map((p) => projectRow(p, true))];
  return [
    label('Proyectos'),
    all.length ? group(all) : group(row(lines('Todavía no hay proyectos', 'Cada repo es su propio proyecto hasta que agrupes varios.'))),
    fieldError('projects'),
    suggestions.length ? [label(suggestions.length === 1 ? 'Sugerencia' : 'Sugerencias'), group(suggestions.map(suggestionRow))] : null,
    fieldError('projectsIgnored'),
    s.open === 'new' ? newProject(repos) : group(row(lines(el('span', 'Nuevo proyecto…'), 'Elegí los repos a mano'),
      el('button.btn.w', { type: 'button', 'data-key': 'new', onclick: () => { s.open = 'new'; changed(); } }, 'Crear'))),
  ];
}

function newProject(repos) {
  const nameInput = field('new-name', () => el('input.text', { type: 'text', placeholder: 'Nombre del proyecto', 'aria-label': 'Nombre del proyecto nuevo', 'data-key': 'new-name' }));
  const create = () => {
    const name = nameInput.value.trim();
    const taken = Object.hasOwn(s.data.config.projects ?? {}, name);
    if (!name || taken || !s.picked.size) {
      s.errors.new = !name ? 'Escribí un nombre.' : taken ? 'Ya hay un proyecto con ese nombre.' : 'Elegí al menos un repo.';
      return changed();
    }
    delete s.errors.new;
    const chosen = [...s.picked];
    s.picked.clear();
    nameInput.value = '';
    s.open = null;
    save({ projects: { ...s.data.config.projects, [name]: chosen } }, 'projects');
  };
  return [
    group(
      el('div.srow.editor', el('div.sl', nameInput),
        el('div.acts',
          el('button.btn', { type: 'button', 'data-key': 'new-cancel', onclick: () => { s.open = null; changed(); } }, 'Cancelar'),
          el('button.btn.primary', { type: 'button', 'data-key': 'new-create', onclick: create }, 'Crear'))),
      el('fieldset.picks', el('legend.sr', 'Repos del proyecto'), repos.map((name) => el('label.pick',
        el('input', {
          type: 'checkbox', checked: s.picked.has(name), 'data-key': `pick:${name}`,
          onchange: (event) => { if (event.target.checked) s.picked.add(name); else s.picked.delete(name); },
        }), el('span.mono', name)))),
    ),
    fieldError('new'),
  ];
}

function notificaciones() {
  const states = s.data.config.notify.states;
  return [
    label('Avisarme cuando'),
    group(NOTIFY.map(([state, text]) => row(lines(text), el('button.sw', {
      type: 'button', role: 'switch', 'aria-checked': String(states.includes(state)), 'aria-label': text, 'data-key': `ns:${state}`,
      onclick: () => {
        const on = s.data.config.notify.states.includes(state);
        save({ 'notify.states': on ? s.data.config.notify.states.filter((x) => x !== state) : [...s.data.config.notify.states, state] });
      },
    })))),
    fieldError('notify.states'),
    group(
      row(lines('Esperar antes de avisar', 'Si lo atendés antes, no llega'), stepper('notify.afterMinutes', { label: 'Minutos de espera', say: (v) => `${v} min` })),
      row(lines('Sonido'), toggle('notify.sound', 'Sonido')),
    ),
    fieldError('notify.afterMinutes'),
  ];
}

function apariencia() {
  const { theme } = s.data.config.appearance;
  const { confirmed, detected, repos } = s.data.projects;
  const sample = confirmed[0]?.name ?? detected[0]?.name ?? repos[0] ?? 'Flightdeck';
  return [
    group(row(lines('Tema'), el('div.seg', { role: 'group', 'aria-label': 'Tema' },
      [['system', 'Sistema'], ['light', 'Claro'], ['dark', 'Oscuro']].map(([value, text]) => el('button', {
        type: 'button', 'aria-pressed': String(theme === value), 'data-key': `theme:${value}`,
        onclick: () => save({ 'appearance.theme': value }),
      }, text))))),
    label('Color animado'),
    group(
      glass(el('div.preview.glass', { 'data-group': sample, 'aria-hidden': 'true' }, el('span', sample))),
      row(lines('Encabezados', 'Proyecto, repo y roadmap'), toggle('appearance.animateHeaders', 'Encabezados')),
      row(lines('Tarjetas', 'En el tablero y en cada proyecto'), toggle('appearance.animateCards', 'Tarjetas')),
    ),
    el('p.muted.note', 'Si tu computadora tiene activado “Reducir movimiento”, no se anima nada.'),
  ];
}

function integraciones() {
  const i = s.data.integrations;
  const now = Date.now();
  const hookRow = (tool, name) => {
    const t = i[tool] ?? {};
    if (!t.installed) {
      return row(lines(name, 'No está instalado: corré fdeck install en una terminal'),
        el('button.btn.w', { type: 'button', 'aria-label': `Copiar fdeck install (${name})`, 'data-key': `copy:${tool}`, onclick: () => copy('fdeck install') }, 'Copiar'));
    }
    const heard = t.lastEvent && (!t.installedAt || t.lastEvent >= t.installedAt);
    if (heard) return row(lines(name, `Hooks instalados · último evento ${ago(t.lastEvent, now)}`), el('span.ok-t', 'Conectado'));
    const quiet = now - Date.parse(t.installedAt) >= QUIET_MS;
    return row(lines(name, quiet ? 'Abrí una sesión nueva; si sigue igual, mirá flightdeck.log y corré fdeck install' : 'Esperando el primer evento'),
      el(quiet ? 'span.warn-t' : 'span.muted', quiet ? 'Instalado sin eventos' : 'Instalado'));
  };
  const cliRow = (c, name, { missing, found, link }) => {
    if (!c || c.found === null) return row(lines(name, 'Se lee en la próxima actualización'), el('span.muted', 'Sin datos'));
    if (c.found === false) return row(lines(name, missing), link ?? el('span.warn-t', 'No encontrado'));
    if (c.lastOutcome !== 'ok') return row(lines(name, c.lastOutcome), el('span.warn-t', 'Con errores'));
    return row(lines(name, found), el('span.ok-t', 'Encontrado'));
  };
  const d = s.data.daemon;
  const cpu = d.cpuShare === null ? null : `${(d.cpuShare * 100).toLocaleString('es', { maximumFractionDigits: 1 })} % de CPU en los últimos segundos`;
  const mb = `${Math.round(d.rss / 1048576)} MB`;
  return [
    group(hookRow('claude', 'Claude Code'), hookRow('codex', 'Codex'), hookRow('cursor', 'Cursor')),
    group(
      cliRow(i.gh, 'GitHub CLI', { missing: 'No está instalado: los PRs no se muestran', found: `PRs cada ${Math.round(s.data.config.cache.ghSeconds / 60)} min` }),
      cliRow(i.localci, 'localci', {
        missing: 'No está instalado: las corridas no se muestran', found: 'Corridas leídas',
        link: el('a.btn.w', { href: LOCALCI_README, target: '_blank', rel: 'noopener', 'data-key': 'localci' }, 'Cómo instalar'),
      }),
    ),
    group(row(lines('Proceso de fondo', [d.startedAt ? `Corriendo desde ${ago(d.startedAt, now)}` : 'Corriendo', cpu, mb].filter(Boolean).join(' · ')),
      el('button.btn.w', { type: 'button', 'data-key': 'restart', onclick: restart }, 'Reiniciar'))),
    fieldError('restart'),
  ];
}

function limpieza() {
  return [
    label('Al cerrar una tarea'),
    group(
      row(lines('Borrar la rama remota', 'Solo si su PR se mergeó'), toggle('cleanup.deleteRemoteBranch', 'Borrar la rama remota')),
      row(lines('Archivar la sesión del agente'), toggle('cleanup.hideSession', 'Archivar la sesión del agente')),
      row(s.open === 'buildDirs' ? [el('div', 'Carpetas de compilación'), listEditor('buildDirs', 'Carpetas de compilación, una por línea')]
        : lines('Carpetas de compilación', el('span.pills', pills(s.data.config.buildDirs))), editButton('buildDirs', 'Carpetas de compilación')),
    ),
    fieldError('buildDirs'),
    label('Avisar como sin movimiento u olvidado'),
    group(
      row(lines('Roadmap sin cambios'), stepper('staleDays', { label: 'Días sin cambios', say: (v) => plural(v, 'día', 'días') })),
      row(lines('Sesión sin señales', 'Puede haber muerto'), stepper('silentMinutes', { label: 'Minutos sin señales', say: (v) => `${v} min` })),
    ),
    fieldError('staleDays'),
    fieldError('silentMinutes'),
  ];
}

// What each mode lets a run do, for someone who never read about permission modes.
const MODES = {
  acceptEdits: ['Editar archivos', 'Escribe y cambia archivos del proyecto. Otros comandos, sólo los que estén en la lista.'],
  auto: ['Decidir solo', 'Claude decide qué es seguro correr y evita lo riesgoso.'],
  dontAsk: ['Sólo lo permitido', 'Nada fuera de la lista y de lo que ya permitiste en Claude Code.'],
};

function autopilot() {
  const { autopilot: now } = s.data.config;
  const model = field('autopilot.model', () => el('input.text', {
    type: 'text', 'aria-label': 'Modelo', spellcheck: 'false', autocomplete: 'off', placeholder: 'El de tu Claude Code', 'data-key': 'autopilot.model',
    onchange: (event) => save({ 'autopilot.model': event.target.value.trim() }),
  }));
  if (document.activeElement !== model) model.value = now.model;
  return [
    group(row(lines('Autopilot', 'Los roadmaps que lo tengan encendido avanzan solos, con Claude Code. Cada uno se enciende desde su página.'), toggle('autopilot.enabled', 'Autopilot'))),
    label('Qué puede hacer sin preguntarte'),
    group(
      Object.entries(MODES).map(([mode, [name, words]]) => el('label.srow.radio', el('div.sl', lines(name, words)),
        el('input', { type: 'radio', name: 'permission-mode', checked: now.permissionMode === mode, 'data-key': `mode:${mode}`, onchange: () => save({ 'autopilot.permissionMode': mode }) }))),
      row(s.open === 'autopilot.allowedTools' ? [el('div', 'Comandos permitidos'), listEditor('autopilot.allowedTools', 'Comandos permitidos, uno por línea')]
        : lines('Comandos permitidos', now.allowedTools.length ? el('span.pills', pills(now.allowedTools)) : 'Ninguno de más. Uno por línea, como Bash(npm test *)'), editButton('autopilot.allowedTools', 'Comandos permitidos')),
    ),
    fieldError('autopilot.permissionMode'), fieldError('autopilot.allowedTools'),
    label('Límites'),
    group(
      row(lines('Tareas a la vez', 'Una por roadmap'), stepper('autopilot.parallel', { label: 'Tareas a la vez', say: (v) => String(v) })),
      row(lines('Tiempo por tarea', 'Después se detiene y te avisa'), stepper('autopilot.maxMinutes', { label: 'Minutos por tarea', say: (v) => `${v} min` })),
      row(lines('Gasto por tarea', 'Para cuentas que pagan por uso'), stepper('autopilot.maxBudgetUsd', { label: 'Gasto por tarea', say: (v) => (v ? `US$ ${v}` : 'Sin límite') })),
      row(lines('Modelo', el('div.under', model))),
    ),
    fieldError('autopilot.parallel'), fieldError('autopilot.maxMinutes'), fieldError('autopilot.maxBudgetUsd'), fieldError('autopilot.model'),
  ];
}

let looking = false;
async function lookForUpdate() {
  if (looking) return;
  looking = true;
  delete s.errors.update;
  changed();
  try {
    const found = await post('/api/update', { action: 'check' });
    if (!found.available && !found.error) hooks.say('Tenés la última versión.');
  } catch (error) {
    s.errors.update = errorText(error);
  }
  looking = false;
  await hooks.view()?.refresh();
  changed();
}

function actualizacion() {
  const view = hooks.view();
  const update = view?.board?.update;
  if (!update) return [el('p.muted', 'Todavía no se sabe qué versión hay.')];
  const failed = update.last?.to === update.latest ? update.last?.error : null;
  const said = update.updating ? 'Actualizando. Se vuelve a abrir solo.' : update.available ? `Hay una versión nueva: ${update.latest}`
    : update.checkedAt ? `Es la última. Lo miré ${ago(update.checkedAt)}.` : 'Todavía no busqué versiones nuevas.';
  return [
    group(row(lines(`Flightdeck ${update.current}`, said), update.available
      ? el('button.btn.w.primary', { type: 'button', disabled: update.updating, 'data-key': 'apply-update', onclick: () => applyUpdate(view) }, 'Actualizar')
      : el('button.btn.w', { type: 'button', disabled: looking, 'data-key': 'check-update', onclick: lookForUpdate }, looking ? 'Buscando…' : 'Buscar'))),
    failed || update.error ? el('p.ferr', { role: 'alert' }, failed ? `No se pudo actualizar: ${failed}` : 'No se pudo preguntar si hay una versión nueva. ¿Hay internet?') : null,
    fieldError('update'),
    group(
      row(lines('Avisarme cuando haya una versión nueva', 'Pregunta una vez por día a npm. No manda nada tuyo.'), toggle('updates.check', 'Avisarme cuando haya una versión nueva')),
      update.byHand ? row(lines('Actualizar a mano', el('span.mono', update.byHand)), el('button.btn.w', { type: 'button', 'data-key': 'copy-update', onclick: () => copy(update.byHand) }, 'Copiar')) : null,
    ),
    fieldError('updates.check'),
  ];
}

const BUILD = { general, proyectos, notificaciones, apariencia, autopilot, integraciones, limpieza, actualizacion };

function copy(text) {
  navigator.clipboard.writeText(text).then(() => hooks.say(`Copiado: ${text}`), () => hooks.say('No se pudo copiar'));
}

async function restart() {
  try {
    await post('/api/daemon/restart', {});
    hooks.say('Reiniciando el proceso de fondo');
  } catch (error) {
    s.errors.restart = errorText(error);
    changed();
  }
}

// ---- the screen ----

export function settingsScreen(panel) {
  const pane = PANES.find(([id]) => id === panel) ?? PANES[0];
  const nav = el('nav.side-nav', { 'aria-label': 'Ajustes' }, PANES.map(([id, name]) =>
    el('a', { href: `#/ajustes/${id}`, 'data-nav': '', 'data-key': `nav:${id}`, 'aria-current': id === pane[0] ? 'page' : null }, name)));
  let body;
  if (!s.data) {
    body = s.loadError ? [el('p.muted', 'No se pudieron leer los ajustes. Se vuelve a intentar con el próximo cambio.')] : [];
  } else body = BUILD[pane[0]]();
  return {
    title: `Ajustes · ${pane[1]}`,
    back: { label: s.returnTo === '#/' || !s.returnTo ? 'Inicio' : 'Volver', href: s.returnTo || '#/' },
        body: [el('div.settings', nav, el('section.pane', { 'aria-label': pane[1] }, body))],
  };
}

// `events`: the page's event stream. `render`: re-renders the page; `repaint`: repaints the glass after a theme change.
export function initSettings({ events, render, repaint, say = () => {}, view = () => null }) {
  hooks = { render, repaint, say, view };
  if (isSettings(location.hash)) s.returnTo = '#/';
  window.addEventListener('hashchange', (event) => {
    const from = new URL(event.oldURL).hash;
    if (isSettings(location.hash) && !isSettings(from)) {
      s.returnTo = from || '#/';
      s.open = null;
      load();
    }
  });
  events.addEventListener('settings', () => load());
  // Counts under each folder change with a rescan, which the board event tells.
  events.addEventListener('board', () => {
    if (isSettings(location.hash)) load();
  });
  return load();
}
