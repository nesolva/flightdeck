import { setTimeout as sleep } from 'node:timers/promises';
import {
  addTasks, answerTask, askTask, blockTask, checkCriterion, dropTask, editTask, finishTask, moveTask, noteTask, readPlan,
  reopenTask, startTask,
} from '../index/plans.mjs';
import { briefing, openPlans, planNamed, said, taskLine, taskNamed, taskObject } from './_plans.mjs';
import { CliError } from './_output.mjs';

const MAX_WAIT_S = 3600;
const POLL_MS = 1000;

const splitIds = (value) => (value === undefined ? undefined : value.split(/[\s,]+/).filter(Boolean));

function tell(ctx, { plan, task }, text) {
  if (ctx.values.json) ctx.json(taskObject(plan, task));
  else ctx.print(`${plan.repo}/${plan.slug}:${task.tid}  ${text}`);
  return 0;
}

// An action on one task: `run(context, plan, tid, words)`.
const onTask = (run) => (ctx, [query, ...words], context) => {
  const { plan, tid } = taskNamed(context, ctx, query);
  return run(ctx, context, plan.id, tid, words[0]);
};
const words = (value, what) => {
  if (!value?.trim()) throw new CliError(`${what} (fdeck help task)`, 2);
  return value;
};

const actions = {
  add(ctx, given, context) {
    const title = given.at(-1);
    if (!title) throw new CliError('add needs a title: fdeck task add [<roadmap>] "<title>"', 2);
    const plan = planNamed(context, ctx, given.length > 1 ? given[0] : null);
    const { detail, phase, criterion, depends } = ctx.values;
    const { plan: after, tasks } = said(() => addTasks(context.db, plan.id, [{ title, detail, phase, criteria: criterion, depends: splitIds(depends) }], context, context.now));
    return tell(ctx, { plan: after, task: tasks[0] }, `added: ${tasks[0].title}`);
  },

  start: onTask((ctx, { db, session, held, now }, id, tid, note) => {
    const done = said(() => startTask(db, id, tid, { session, held, note, force: ctx.values.force }, now));
    if (ctx.values.json) return tell(ctx, done);
    briefing(done.plan, done.task).forEach(ctx.print);
    return 0;
  }),

  note: onTask((ctx, { db, session, now }, id, tid, note) =>
    tell(ctx, said(() => noteTask(db, id, tid, words(note, 'note needs a text'), { session }, now)), 'noted')),

  // With --wait the command stays until the user answers, so an agent can go on in the same turn.
  ask: onTask(async (ctx, { db, session, now }, id, tid, question) => {
    const seconds = ctx.values.wait === undefined ? 0 : Number(ctx.values.wait);
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > MAX_WAIT_S) throw new CliError(`--wait is a number of seconds up to ${MAX_WAIT_S}`, 2);
    const done = said(() => askTask(db, id, tid, words(question, 'ask needs a question'), { session }, now));
    if (!seconds) return tell(ctx, done, 'waits for the user\'s answer. Go on with something else, or stop here');
    for (const until = Date.now() + seconds * 1000; Date.now() < until;) {
      await sleep(Math.min(POLL_MS, Math.max(1, until - Date.now())));
      const plan = said(() => readPlan(db, id));
      const task = plan.tasks.find((each) => each.tid === tid);
      if (!task || task.status === 'needs you') continue;
      if (task.answer && session && task.status === 'todo') startTask(db, id, tid, { session, force: true }, Date.now());
      const after = readPlan(db, id);
      return tell(ctx, { plan: after, task: after.tasks.find((each) => each.tid === tid) }, task.answer ? `the user answered: ${task.answer}` : `is ${task.status} now`);
    }
    tell(ctx, done, `no answer in ${seconds}s: it still waits for the user`);
    return 3;
  }),

  answer: onTask((ctx, { db, session, now }, id, tid, answer) =>
    tell(ctx, said(() => answerTask(db, id, tid, words(answer, 'answer needs a text'), { session }, now)), 'answered: it can go on')),

  block: onTask((ctx, { db, session, now }, id, tid, reason) =>
    tell(ctx, said(() => blockTask(db, id, tid, words(reason ?? ctx.values.reason, 'block needs a reason'), { session }, now)), 'blocked')),

  done: onTask((ctx, { db, session, now }, id, tid, result) => {
    const done = said(() => finishTask(db, id, tid, { session, result: result ?? ctx.values.result, pr: ctx.values.pr }, now));
    const unchecked = done.task.criteria.filter((each) => !each.checked).length;
    if (unchecked) ctx.warn(`${unchecked} of its ${done.task.criteria.length} criteria are not checked: fdeck task check ${tid} <n>`);
    const left = done.plan.tasks.filter((each) => !['done', 'dropped'].includes(each.status)).length;
    return tell(ctx, done, `done · ${left ? `${left} left: fdeck plan next --claim` : 'that was the last one of the roadmap'}`);
  }),

  check: onTask((ctx, { db, session, now }, id, tid, number) => {
    if (!/^\d+$/.test(number ?? '')) throw new CliError('check needs the number of the criterion: fdeck task check T-02 1', 2);
    const done = said(() => checkCriterion(db, id, tid, Number(number), !ctx.values.no, { session }, now));
    return tell(ctx, done, `${done.task.criteria.filter((each) => each.checked).length}/${done.task.criteria.length} criteria checked`);
  }),

  edit: onTask((ctx, { db, session, now }, id, tid) => {
    const { title, detail, phase, criterion, depends, pr, place } = ctx.values;
    if ([title, detail, phase, criterion, depends, pr, place].every((value) => value === undefined)) {
      throw new CliError('edit needs what to change: --title, --detail, --phase, --depends, --criterion, --pr or --place', 2);
    }
    const done = said(() => {
      const edited = editTask(db, id, tid, { title, detail, phase, criteria: criterion, depends: splitIds(depends), pr, session }, now);
      if (place === undefined) return edited;
      const plan = moveTask(db, id, tid, Number(place), { session }, now);
      return { plan, task: plan.tasks.find((each) => each.tid === tid) };
    });
    return tell(ctx, done, `edited: ${taskLine(done.task).trim()}`);
  }),

  reopen: onTask((ctx, { db, session, now }, id, tid, reason) =>
    tell(ctx, said(() => reopenTask(db, id, tid, reason ?? ctx.values.reason, { session }, now)), 'back to todo')),

  drop: onTask((ctx, { db, session, now }, id, tid, reason) =>
    tell(ctx, said(() => dropTask(db, id, tid, reason ?? ctx.values.reason, { session }, now)), 'dropped')),
};

export default {
  summary: 'keep a task of a Flightdeck roadmap up to date: start, note, ask, block, done and the rest',
  usage: 'fdeck task <add|start|note|ask|answer|block|done|check|edit|reopen|drop> [...] [--json]',
  options: {
    detail: { type: 'string' }, phase: { type: 'string' }, depends: { type: 'string' }, criterion: { type: 'string', multiple: true },
    title: { type: 'string' }, result: { type: 'string' }, reason: { type: 'string' }, pr: { type: 'string' }, place: { type: 'string' },
    wait: { type: 'string' }, force: { type: 'boolean' }, no: { type: 'boolean' },
  },
  details: [
    'start <task> ["<note>"] [--force]     it is in progress, in this session. Prints everything known about it.',
    'note <task> "<what you do now>"       the line the user sees while you work. One short line, at each real step.',
    'ask <task> "<question>" [--wait <s>]  only the user can answer it: the task waits under «Waiting for you». --wait stays',
    '                                      up to that many seconds for the answer and prints it; exit 3 without one.',
    'block <task> "<reason>"               something else holds it.',
    'done <task> ["<result>"] [--pr <n|url>]   what was done, in one to three lines.',
    'check <task> <n> [--no]               ticks its criterion n, or unticks it.',
    'add [<roadmap>] "<title>" [--detail <text>] [--phase <name>] [--depends T-01,T-02] [--criterion <text>]…',
    'edit <task> --title | --detail | --phase | --depends | --criterion | --pr | --place <n>',
    'answer <task> "<text>" · reopen <task> ["<why>"] · drop <task> ["<why>"]',
    '<task> is its id (T-02), of the roadmap this session or folder is on, or <roadmap>:T-02.',
    'The session is read from the variable Claude Code and Codex set for their commands, so the board links it surely.',
    '--json: the task as an object of type "plan-task" (fdeck help plan).',
    'Exit 1 when it is not possible now or not there, 2 when the call is wrong.',
  ],
  positionals: 3,
  async run(ctx) {
    const [action, ...rest] = ctx.positionals;
    if (!action) throw new CliError('task needs an action: see fdeck help task', 2);
    if (!Object.hasOwn(actions, action)) throw new CliError(`unknown task action "${action}": see fdeck help task`, 2);
    return actions[action](ctx, rest, await openPlans(ctx));
  },
};
