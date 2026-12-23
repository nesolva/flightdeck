// Which mode of `gutix:ship` a roadmap with a local plan is waiting for, and on which rows. Pure: it reads what the
// collectors added to the roadmap (`task.pulls`, `ghKnown`, `sessions`) and never git, gh or the disk. Nothing here
// joins «Te esperan» or changes the state of a roadmap.
import { wordsIn } from '../ui/words.js';
import { dependsRows, failingNames, hasLiveSession } from './needs-you.mjs';
import { shipStepOf } from './link.mjs';
import { CLOSED, PARKED } from './parse.mjs';
import { startable as readyTasks } from './plans.mjs';

// A path with a control character (C0, DEL, C1, U+2028, U+2029) is never written into a command.
const CONTROL = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]');
const LOCAL_PLAN = /^local\b/i;
const OPENABLE = new Set(['todo', 'ready', 'blocked']);

const none = (why) => ({ step: null, tasks: [], why });
const settled = (task) => CLOSED.has(task.status) || PARKED.has(task.status);

// The one command that opens the step: a fixed template, never text of the roadmap. Null when the path cannot go in it.
export const shipCommand = (step, path) =>
  typeof path !== 'string' || !path || CONTROL.test(path) ? null : `/gutix:ship ${step} ${path}`;

// An open pull request that counts for "integrate": against the row's `Base branch` when the task file says one.
const integrable = (task) => (task.pulls ?? []).some((pull) => {
  if (pull.state !== 'OPEN' || failingNames(pull).length) return false;
  const base = task.detail?.baseBranch;
  return !(base && pull.baseRefName && pull.baseRefName !== base);
});

// A dependency delivers when it is integrated or merged. A dropped, cancelled or done row does not (gutix 0.24.2).
const delivered = (row) => row.status === 'integrated' || row.status === 'merged';

function startable(roadmap, task) {
  if (!task.tid || !OPENABLE.has(task.status) || hasLiveSession(roadmap, task)) return false;
  const deps = dependsRows(roadmap, task);
  // A term that names no row of this roadmap cannot be told delivered. A blocked row waits on something: it names one.
  if (!deps || (task.status === 'blocked' && !deps.length)) return false;
  return deps.every(delivered);
}

// The step, from the rows alone: `{ step, tasks }` or `{ why }` or null.
function pick(roadmap) {
  const { tasks } = roadmap;
  const integrate = tasks.filter((task) => task.tid && !settled(task) && task.status !== 'integrated' && !hasLiveSession(roadmap, task) && integrable(task));
  if (integrate.length) return { step: 'integrate', tasks: integrate };
  const unknown = tasks.some((task) => !settled(task) && task.status !== 'integrated' && (task.status === 'in progress' || task.prs?.length));
  if (!roadmap.ghKnown && unknown) return { why: 'pulls-unknown' };
  const dispatch = tasks.filter((task) => startable(roadmap, task));
  if (dispatch.length) return { step: 'dispatch', tasks: dispatch };
  if (tasks.every((task) => task.status === 'integrated' || settled(task)) && tasks.some((task) => task.status === 'integrated')) {
    return { step: 'release', tasks: [] };
  }
  return null;
}

// The step of an own roadmap: `start` the first tasks that can, or `resume` one nobody is on any more.
function ownStep(roadmap) {
  const running = roadmap.tasks.filter((task) => task.status === 'in progress');
  if (roadmap.autopilot) return none('autopilot');
  // A session between turns still has its task: it goes on when the user writes to it.
  const held = (task) => (roadmap.sessions ?? []).some((session) => session.task?.ord === task.ord && session.state !== 'ended' && !session.probably);
  if (running.some(held)) return none('running');
  if (running.length) return { step: 'resume', tasks: running.map((task) => task.tid), why: null };
  const tasks = readyTasks(roadmap.tasks.map((task) => ({ ...task, depends: task.depends?.split(', ') ?? [] })));
  return tasks.length ? { step: 'start', tasks: tasks.map((task) => task.tid), why: null } : null;
}

// What is typed for the user in a new session: fixed words around the roadmap's ref, which holds only its repo's folder
// name and a slug Flightdeck made. Null when the name of the folder cannot go in it.
export const startPrompt = (roadmap, tr = wordsIn('es')) => (CONTROL.test(roadmap.ref) ? null
  : tr`Seguí el roadmap ${roadmap.ref} de Flightdeck: tomá la próxima tarea con \`fdeck plan next ${/^[\w./-]+$/.test(roadmap.ref) ? roadmap.ref : JSON.stringify(roadmap.ref)} --claim\` y mantenelo al día con \`fdeck task\`. Si no sabés cómo, leé \`fdeck help plan\` y \`fdeck help task\`.`);

// `null`: nothing to say (finished, replaced, unreadable or nothing to do). `{ step, tasks, why: null }` the step;
// `{ step: null, tasks: [], why }` why there is none. `sessions` are all those of the board.
export function nextStep(roadmap, { sessions = [] } = {}) {
  if (roadmap.error || roadmap.replaced || roadmap.state === 'done') return null;
  if (roadmap.own) return ownStep(roadmap);
  if (!LOCAL_PLAN.test(roadmap.plan ?? '')) return none('plan-not-local');
  const found = pick(roadmap);
  if (!found) return null;
  if (found.why) return none(found.why);
  const running = sessions.some((session) => {
    const ship = session.state === 'ended' ? null : shipStepOf(session.title);
    return ship && roadmap.identity && session.identity === roadmap.identity && ship.mode === found.step && ship.slug === roadmap.slug;
  });
  if (running) return none('ship-running');
  if (!shipCommand(found.step, roadmap.path)) return none('path');
  return { step: found.step, tasks: found.tasks.map((task) => task.tid), why: null };
}
