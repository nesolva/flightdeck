// What an agent is doing, said for a person: the board's sessions and tasks in the words and the order the screens share.
import { DONE, TOOLS, el, sessionWords } from './dom.js';
import { glass } from './glass.js';
import { tr } from './words.js';

export const allSessions = (board) => [...board.cards.flatMap((c) => c.sessions), ...board.loose];
export const waitsOnYou = (session) => session.state === 'permission' || (session.state === 'waiting' && session.reason === 'asked');

// The last tool an agent used, when it says nothing better of itself.
const VERBS = {
  edit: [tr('Editando'), tr('un archivo')], read: [tr('Leyendo'), tr('un archivo')], search: [tr('Buscando en el código'), ''], run: [tr('Corriendo un comando'), ''],
  agent: [tr('Un subagente'), tr('trabaja')], web: [tr('Buscando en la web'), ''], ask: [tr('Preguntándote algo'), ''], plan: [tr('Mostrándote su plan'), ''], tool: [tr('Usando'), tr('una herramienta')],
};
function actWords(act) {
  const [verb, thing] = VERBS[act?.verb] ?? [];
  if (!verb) return null;
  if (act.verb === 'run' || act.verb === 'agent') return act.what ?? `${verb} ${thing}`.trim();
  return `${verb} ${act.what ?? thing}`.trim();
}
const isName = (title) => title && !/^sesi[oó]n /i.test(title);

// { now, also, next, done, total }: `now` is one sentence, `also` a smaller one with the tool in use, when both are known.
export function doing(session) {
  const { activity } = session;
  const act = actWords(activity?.act);
  const said = activity?.now ?? session.note ?? null;
  const titled = session.taskTitle ?? (isName(session.title) ? session.title : null);
  const now = session.state === 'working' ? said ?? titled ?? act ?? tr('Trabajando') : titled ?? said ?? (session.branch ? tr`En la rama ${session.branch}` : tr`En ${session.repo ?? tr('una carpeta')}`);
  return { now, also: session.state === 'working' && act && act !== now ? act : null, next: activity?.next ?? null, done: activity?.done ?? 0, total: activity?.total ?? 0 };
}

// What a session is on: its roadmap and task, else the title it goes by.
export const about = (session) => [session.roadmapTitle, session.task && session.taskTitle ? `${session.task} ${session.taskTitle}` : null].filter(Boolean);

const RANK = { permission: 0, asked: 1, working: 3, waiting: 4, silent: 5, ended: 6 };
export const sessionRank = (session) => RANK[waitsOnYou(session) && session.state === 'waiting' ? 'asked' : session.state] ?? 6;

// The one word a state is shown as, with a mark that moves only while there is work.
export function stateMark(session) {
  const [word, tone] = sessionWords(session);
  return el('span.mark', { class: tone }, el('i', { class: session.state === 'working' ? 'live' : null, 'aria-hidden': 'true' }), word);
}
export const toolMark = (tool) => el('span.tool', { 'data-tool': tool }, TOOLS[tool] ?? tool);
export const projectDot = (project) => glass(el('span.dot.glass', { 'data-group': project ?? '', 'aria-hidden': 'true' }));

export function steps(done, total) {
  if (!total) return null;
  return el('span.steps-line', { title: tr`${done} de ${total} pasos` },
    total <= 12 ? el('span.pips', { 'aria-hidden': 'true' }, Array.from({ length: total }, (_, i) => el('i', { class: i < done ? 'd' : i === done ? 'p' : null }))) : null,
    tr`${done} de ${total}`);
}

// A task's column: what a row's status comes down to for someone who only wants to know where it is.
export function taskState(task) {
  if (DONE.has(task.status)) return 'done';
  if (['needs you', 'changes asked', 'blocked'].includes(task.status)) return 'waits';
  if (task.status === 'in progress' || task.sessions.some((s) => s.state === 'working')) return 'going';
  return 'todo';
}
export const TASK_STATES = { waits: tr('Te esperan'), going: tr('En progreso'), todo: tr('Por hacer'), done: tr('Terminadas') };
