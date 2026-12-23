// Flightdeck's own roadmaps, made and changed from the app: the forms, the autopilot of one, and the log of what happened.
import { DONE, ago, el, icon, joinDot } from './dom.js';
import { inline } from './markdown.js';
import { fieldOf, openForm } from './sheet.js';

const ACTORS = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor', autopilot: 'Autopilot', user: 'Vos' };
const DID = {
  created: 'armó el roadmap', added: 'agregó la tarea', started: 'empezó', note: 'avanzó', asked: 'preguntó', answered: 'respondió', blocked: 'quedó en pausa', done: 'terminó',
  dropped: 'descartó', reopened: 'reabrió', edited: 'hizo un cambio', checked: 'cumplió', unchecked: 'desmarcó', moved: 'cambió el orden',
  'autopilot-on': 'encendió el autopilot', 'autopilot-off': 'apagó el autopilot',
};
const YOURS = { created: 'armaste el roadmap', added: 'agregaste la tarea', started: 'empezaste', note: 'anotaste', asked: 'preguntaste', answered: 'respondiste', blocked: 'la pausaste', done: 'terminaste', dropped: 'descartaste', reopened: 'reabriste', edited: 'hiciste un cambio', checked: 'marcaste', unchecked: 'desmarcaste', moved: 'cambiaste el orden', 'autopilot-on': 'encendiste el autopilot', 'autopilot-off': 'apagaste el autopilot' };

export function eventLine(event, now, { where = false } = {}) {
  const did = (event.actor === 'user' ? YOURS : DID)[event.kind] ?? event.kind;
  const subject = where ? event.taskTitle ?? (event.tid ? event.tid : event.roadmapTitle) : event.tid;
  return el('div.event', { 'data-kind': event.kind, 'data-href': where ? (event.task ? `#/t/${encodeURIComponent(event.task)}` : `#/r/${encodeURIComponent(event.roadmap)}`) : null },
    el('i', { 'aria-hidden': 'true' }),
    el('div', el('p', el('b', ACTORS[event.actor] ?? event.actor), ` ${did}`, subject ? [' ', el('span.on', subject)] : null),
      event.text ? el('p.said', inline(event.text)) : null),
    el('span.muted', ago(event.at, now)));
}

// ---- forms ----

const lines = (text) => text.split('\n').map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean);
// What an empty plan starts with: whoever takes it, writes the rest.
const PLAN_FIRST = { title: 'Armar el plan', detail: 'Leé el objetivo del roadmap y dividilo en tareas chicas y concretas con `fdeck task add`, en el orden en que conviene hacerlas. Si algo no está claro, preguntá con `fdeck task ask` antes de seguir.' };

export function newRoadmap({ board, view, repo = null }) {
  const title = el('input.input', { type: 'text', name: 'title', maxlength: 160, required: true, autofocus: true, autocomplete: 'off', placeholder: 'Ej.: Página nueva para la panadería' });
  const goal = el('textarea.input', { name: 'goal', rows: 3, placeholder: 'Contalo con tus palabras: para qué es y cómo te imaginás que queda.' });
  const tasks = el('textarea.input', { name: 'tasks', rows: 4, placeholder: 'Una por línea. Si lo dejás vacío, tu agente arma las tareas.' });
  const folder = el('select.input', { name: 'repo' }, el('option', { value: '' }, 'Ninguno en particular'), (board.folders ?? []).map(({ name }) => el('option', { value: name, selected: name === repo }, name)));
  const auto = el('input', { type: 'checkbox', name: 'autopilot' });
  openForm({
    title: 'Nuevo roadmap', about: 'Un roadmap es una lista de tareas que tus agentes van haciendo y vos seguís desde acá.', action: 'Crear roadmap',
    fields: () => [
      fieldOf('¿Qué querés lograr?', title), fieldOf('Detalles', goal, 'Opcional'), fieldOf('Tareas', tasks, 'Opcional'),
      board.folders?.length ? fieldOf('Proyecto', folder, 'La carpeta donde se va a trabajar') : null,
      el('label.checkline', auto, el('span', el('b', 'Que avance solo'), el('span.fhint', 'Claude hace las tareas una por una, y te pregunta cuando necesita algo de vos. Usa tu cuenta de Claude.'))),
    ],
    send: () => view.post('/api/plan', {
      action: 'create', title: title.value.trim(), goal: goal.value.trim() || undefined, autopilot: auto.checked, ...(folder.value ? { repo: folder.value } : {}),
      tasks: lines(tasks.value).length ? lines(tasks.value) : [PLAN_FIRST],
    }),
    after: ({ id }) => {
      view.tell('Roadmap creado.');
      view.refresh().then(() => view.go(`#/r/${encodeURIComponent(id)}`));
    },
  });
}

const done = (view, words) => () => {
  view.tell(words);
  view.refresh();
};

function addTask(roadmap, view) {
  const titles = el('textarea.input', { rows: 4, required: true, autofocus: true, placeholder: 'Una tarea por línea' });
  const detail = el('textarea.input', { rows: 3, placeholder: 'Qué hay que hacer y cómo se sabe que quedó bien' });
  openForm({
    title: 'Agregar tareas', about: roadmap.title, action: 'Agregar',
    fields: () => [fieldOf('Tareas', titles), fieldOf('Detalles', detail, 'Opcional; valen para la primera')],
    send: () => view.post('/api/plan', { action: 'add', id: roadmap.id, tasks: lines(titles.value).map((title, i) => (i ? { title } : { title, detail: detail.value.trim() || undefined })) }),
    after: done(view, 'Listo, quedó agregado.'),
  });
}

function editRoadmap(roadmap, view) {
  const title = el('input.input', { type: 'text', required: true, maxlength: 160, value: roadmap.title });
  const goal = el('textarea.input', { rows: 5 });
  goal.value = roadmap.goal ?? '';
  openForm({
    title: 'Editar roadmap', action: 'Guardar', fields: () => [fieldOf('Nombre', title), fieldOf('Objetivo', goal)],
    send: () => view.post('/api/plan', { action: 'edit', id: roadmap.id, title: title.value.trim(), goal: goal.value.trim() }), after: done(view, 'Guardado.'),
  });
}

function editTask(task, view) {
  const title = el('input.input', { type: 'text', required: true, maxlength: 200, value: task.title });
  const detail = el('textarea.input', { rows: 6 });
  detail.value = task.goal ?? '';
  const criteria = el('textarea.input', { rows: 4, placeholder: 'Una condición por línea' });
  criteria.value = task.criteria.map((each) => each.text).join('\n');
  const was = new Map(task.criteria.map((each) => [each.text, each.checked]));
  openForm({
    title: `Editar ${task.tid}`, action: 'Guardar', fields: () => [fieldOf('Tarea', title), fieldOf('Detalles', detail), fieldOf('Cómo se sabe que está lista', criteria, 'Opcional')],
    send: () => view.post('/api/task', { action: 'edit', id: task.id, title: title.value.trim(), detail: detail.value.trim(), criteria: lines(criteria.value).map((text) => ({ text, checked: was.get(text) === true })) }),
    after: done(view, 'Guardado.'),
  });
}

// One text and a button, for what needs a word from the user.
function say(task, view, { action, title, label, hint, button, words, required = false }) {
  const text = el('textarea.input', { rows: 4, autofocus: true, required });
  openForm({ title, about: joinDot(task.tid, task.title), action: button, fields: () => fieldOf(label, text, hint), send: () => view.post('/api/task', { action, id: task.id, text: text.value.trim() || undefined }), after: done(view, words) });
}

// ---- a roadmap of one's own ----

const WHY = { you: 'Está esperando algo de vos: respondé la tarea marcada y sigue.', session: 'Hay una sesión abierta trabajando acá. Cuando termine, sigue.', done: 'Terminó todas las tareas.', nothing: 'No hay ninguna tarea que pueda empezar ahora.' };
function autopilotWords({ on, enabled, available, why, run }, now) {
  if (!on) return 'Claude hace las tareas una por una, sin que tengas que pedírselo.';
  if (!enabled) return 'Está apagado para todos los roadmaps, en Ajustes.';
  if (run) return `Haciendo ${run.tid}, ${ago(run.startedAt, now)}.`;
  if (available === false) return 'No encuentro Claude Code en esta computadora: instalalo y arranca solo.';
  return WHY[why] ?? 'Empieza en un momento.';
}

export function autopilotPanel(roadmap, view) {
  const { autopilot } = roadmap;
  const busy = view.sending.has(`autopilot:${roadmap.id}`);
  const change = () => view.write(`autopilot:${roadmap.id}`, '/api/plan', { action: 'autopilot', id: roadmap.id, on: !autopilot.on }, autopilot.on ? 'Autopilot apagado.' : 'Autopilot encendido.');
  return el('div.panel.autopilot', { class: autopilot.on ? 'on' : null },
    el('div', el('div.t', 'Autopilot', autopilot.run ? el('i.live', { 'aria-hidden': 'true' }) : null), el('p', autopilotWords(autopilot, view.now))),
    autopilot.run ? el('button.btn', { type: 'button', 'data-key': 'stoprun', onclick: () => view.write(`stop:${roadmap.id}`, '/api/plan', { action: 'stop', id: roadmap.id }, 'Deteniendo la tarea.') }, 'Detener') : null,
    el('button.sw', { type: 'button', role: 'switch', 'aria-checked': String(autopilot.on), 'aria-label': 'Autopilot', 'aria-disabled': busy ? 'true' : null, 'data-key': `autopilot:${roadmap.id}`, onclick: () => !busy && change() }));
}

export const roadmapTools = (roadmap, view) => el('div.toolrow',
  el('button.btn', { type: 'button', 'data-key': 'addtask', onclick: () => addTask(roadmap, view) }, icon('plus', 14), 'Agregar tareas'),
  el('button.btn', { type: 'button', 'data-key': 'editplan', onclick: () => editRoadmap(roadmap, view) }, 'Editar'));

export const logPanel = (events, now, { one = false } = {}) => (events?.length ? el('div.panel.logside', el('h3', 'Qué fue pasando'), el('div.log', events.slice(0, 20).map((event) => eventLine(one ? { ...event, tid: null } : event, now)))) : null);

const RUN = { running: 'en marcha', stopping: 'deteniéndose', done: 'terminó', failed: 'falló', stopped: 'detenida', timeout: 'se pasó de tiempo', lost: 'se cortó' };
export const runsPanel = (runs, now) => (runs?.length ? el('div.panel.runs', el('h3', 'Corridas del autopilot'), runs.slice(0, 6).map((run) =>
  el('div.run', el('div.r1', el('b', RUN[run.state] ?? run.state), el('span.muted', ago(run.startedAt, now))),
    el('div.r2', joinDot(run.turns ? `${run.turns} pasos` : null, run.cost ? `US$ ${run.cost.toLocaleString('es', { maximumFractionDigits: 2 })}` : null, run.error))))) : null);

// ---- a task of one's own ----

// The field of an answer lives across renders: the page changes while it is being written.
const drafts = new Map();

export function questionPanel(task, view) {
  if (!task.question || !['needs you', 'blocked'].includes(task.status)) return null;
  if (!drafts.has(task.id)) drafts.set(task.id, el('textarea.input', { rows: 3, 'aria-label': 'Tu respuesta', placeholder: 'Escribí tu respuesta', 'data-key': `draft:${task.id}` }));
  const field = drafts.get(task.id);
  const busy = view.sending.has(`answer:${task.id}`);
  const send = async () => {
    if (busy || !field.value.trim()) return field.focus();
    if (await view.write(`answer:${task.id}`, '/api/task', { action: 'answer', id: task.id, text: field.value.trim() }, 'Respuesta guardada: la tarea puede seguir.')) drafts.delete(task.id);
  };
  // A handler that returns false would swallow the letter.
  field.onkeydown = (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) send();
  };
  return el('div.panel.asking', el('h2', task.status === 'blocked' ? 'Está en pausa' : 'Te pregunta'), el('div.asked', inline(task.question)), field,
    el('div.toolrow', el('button.btn.big.primary', { type: 'button', 'data-key': `answer:${task.id}`, 'aria-disabled': busy ? 'true' : null, onclick: send }, 'Responder')));
}

export function taskTools(task, view) {
  const closed = DONE.has(task.status);
  const button = (words, onclick, key, more) => el('button.btn', { type: 'button', 'data-key': key, onclick, ...more }, words);
  return el('div.toolrow',
    closed ? button('Reabrir', () => say(task, view, { action: 'reopen', title: 'Reabrir la tarea', label: '¿Qué falta o qué hay que cambiar?', hint: 'Lo lee quien la retome', button: 'Reabrir', words: 'La tarea volvió a la lista.' }), 'reopen')
      : button('Marcar lista', () => say(task, view, { action: 'done', title: 'Marcar como lista', label: '¿Qué se hizo?', hint: 'Opcional', button: 'Marcar lista', words: 'Tarea terminada.' }), 'finish'),
    button('Editar', () => editTask(task, view), 'edittask'),
    closed ? null : button('Descartar', () => say(task, view, { action: 'drop', title: 'Descartar la tarea', label: '¿Por qué ya no va?', hint: 'Opcional', button: 'Descartar', words: 'Tarea descartada.' }), 'droptask'));
}

export const toggleCriterion = (task, at, view) => view.write(`check:${task.id}:${at}`, '/api/task', { action: 'check', id: task.id, number: at + 1, checked: !task.criteria[at].checked }, null);
