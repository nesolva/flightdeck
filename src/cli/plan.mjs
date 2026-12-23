import fs from 'node:fs';
import path from 'node:path';
import {
  claimNext, createPlan, editPlan, pickNext, placeOf, planEvents, planMarkdown, readPlan, setAutopilot, stopRuns,
} from '../index/plans.mjs';
import { briefing, openPlans, planLine, planNamed, planObject, said, taskLine, taskObject } from './_plans.mjs';
import { CliError, capped, truncate } from './_output.mjs';
import { localTime } from './_time.mjs';

const MAX_INPUT = 1024 * 1024;

async function readInput(ctx, from) {
  let source;
  try {
    if (from === '-') {
      const chunks = [];
      let size = 0;
      for await (const chunk of ctx.stdin ?? process.stdin) {
        chunks.push(Buffer.from(chunk));
        if ((size += chunk.length) > MAX_INPUT) throw new CliError('--from: more than 1 MB', 2);
      }
      source = Buffer.concat(chunks).toString('utf8');
    } else source = fs.readFileSync(path.resolve(ctx.cwd, from), 'utf8');
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(`--from ${from}: cannot be read (${error.code ?? error.name})`, 2);
  }
  let value;
  try {
    value = JSON.parse(source);
  } catch {
    throw new CliError(`--from ${from}: not valid JSON`, 2);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CliError(`--from ${from}: expected an object with title and tasks`, 2);
  return value;
}

const show = (ctx, plan, head) => {
  if (ctx.values.json) {
    ctx.json(planObject(plan));
    plan.tasks.forEach((task) => ctx.json(taskObject(plan, task)));
    return;
  }
  ctx.print(`${head}${planLine(plan)}`);
  capped(plan.tasks.map(taskLine), { all: ctx.values.all, more: `fdeck show ${plan.repo}/${plan.slug} --all` }).forEach(ctx.print);
};

const actions = {
  async new(ctx, [title], context) {
    const { values } = ctx;
    const given = values.from ? await readInput(ctx, values.from) : {};
    const plan = said(() => createPlan(context.db, {
      title: title ?? given.title, goal: values.goal ?? given.goal, autopilot: values.autopilot ?? given.autopilot === true,
      tasks: [...(given.tasks ?? []), ...(values.task ?? [])], place: placeOf(context.db, ctx.cwd), session: context.session,
    }, context.now));
    show(ctx, plan, 'created ');
    if (!values.json) {
      ctx.print(plan.tasks.length ? `next: fdeck plan next ${plan.repo}/${plan.slug} --claim` : `next: fdeck task add ${plan.repo}/${plan.slug} "<title>"`);
    }
    return 0;
  },

  list(ctx, _, { plans, db }) {
    const listed = plans.filter((plan) => ctx.values.all || (!plan.replaced && !plan.tasks.every((task) => ['done', 'dropped'].includes(task.status))) || !plan.tasks.length);
    const full = listed.sort((a, b) => b.mtime - a.mtime).map((plan) => readPlan(db, plan.id));
    if (ctx.values.json) full.forEach((plan) => ctx.json(planObject(plan)));
    else if (!full.length) ctx.print(plans.length ? 'no unfinished Flightdeck roadmap (--all lists the rest)' : 'no Flightdeck roadmap yet: fdeck plan new "<title>"');
    else capped(full.map(planLine), { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    return full.length ? 0 : 3;
  },

  edit(ctx, [name], context) {
    const { title, goal } = ctx.values;
    if (title === undefined && goal === undefined) throw new CliError('edit needs --title or --goal', 2);
    const plan = planNamed(context, ctx, name);
    const next = said(() => editPlan(context.db, plan.id, { title, goal, session: context.session }, context.now));
    if (ctx.values.json) ctx.json(planObject(next));
    else ctx.print(`edited ${planLine(next)}`);
    return 0;
  },

  autopilot(ctx, given, context) {
    const state = given.at(-1);
    if (state !== 'on' && state !== 'off') throw new CliError('say on or off: fdeck plan autopilot [<roadmap>] on|off', 2);
    if (ctx.env.FLIGHTDECK_AUTOPILOT) throw new CliError('an autopilot run cannot turn autopilot on or off');
    const plan = planNamed(context, ctx, given.length > 1 ? given[0] : null);
    if (state === 'off' && ctx.values.now) stopRuns(context.db, plan.id);
    const next = said(() => setAutopilot(context.db, plan.id, state === 'on', { session: context.session }, context.now));
    if (ctx.values.json) ctx.json(planObject(next));
    else ctx.print(`autopilot ${state} for ${next.repo}/${next.slug}`);
    if (state === 'on' && !context.config.autopilot.enabled) {
      ctx.warn('autopilot is paused for every roadmap: fdeck config set autopilot.enabled true');
    }
    return 0;
  },

  next(ctx, [name], context) {
    const plan = planNamed(context, ctx, name);
    const { db, session, held, now } = context;
    const { plan: after, task } = ctx.values.claim
      ? said(() => claimNext(db, plan.id, { session, held }, now))
      : { plan: readPlan(db, plan.id), task: pickNext(readPlan(db, plan.id).tasks, { session, held }) };
    if (task) {
      if (ctx.values.json) ctx.json(taskObject(after, task));
      else briefing(after, task).forEach(ctx.print);
      return 0;
    }
    const left = after.tasks.filter((each) => !['done', 'dropped'].includes(each.status));
    if (ctx.values.json) left.forEach((each) => ctx.json(taskObject(after, each)));
    else {
      ctx.print(left.length ? `nothing can start now in ${after.repo}/${after.slug}: ${left.length} open` : `every task of ${after.repo}/${after.slug} is done`);
      capped(left.map((each) => `${taskLine(each)}${each.question && each.status !== 'todo' ? `: ${truncate(each.question, 80)}` : ''}`), { more: `fdeck show ${after.repo}/${after.slug}` }).forEach(ctx.print);
    }
    return 3;
  },

  log(ctx, [name], context) {
    const plan = planNamed(context, ctx, name);
    const events = planEvents(context.db, plan.id, { limit: ctx.values.all ? 1000 : 200 });
    if (ctx.values.json) events.forEach((each) => ctx.json({ type: 'plan-event', ref: plan.ref, task: each.tid, at: new Date(each.at).toISOString(), kind: each.kind, actor: each.actor, text: each.text }));
    else {
      capped(events.map((each) => `${localTime(each.at)}  ${each.tid ?? '-'}  ${each.kind}  ${each.actor.split(':')[0]}${each.text ? `: ${truncate(each.text, 100)}` : ''}`),
        { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    }
    return 0;
  },

  export(ctx, [name], context) {
    planMarkdown(readPlan(context.db, planNamed(context, ctx, name).id)).trimEnd().split('\n').forEach(ctx.print);
    return 0;
  },
};

export default {
  summary: 'make a roadmap in Flightdeck and work through it: new, list, next, edit, autopilot, log, export',
  usage: 'fdeck plan <new|list|next|edit|autopilot|log|export> [...] [--json]',
  options: {
    goal: { type: 'string' }, title: { type: 'string' }, task: { type: 'string', multiple: true }, from: { type: 'string' },
    autopilot: { type: 'boolean' }, now: { type: 'boolean' }, claim: { type: 'boolean' },
  },
  details: [
    'new "<title>" [--goal <text>] [--task <title>]… [--from <file.json|->] [--autopilot]',
    '     A roadmap of the repo you stand in, or of the folder when it is no repo. It lives in Flightdeck: no file is',
    '     written. --from reads { title, goal, tasks: [{ title, detail, phase, depends: ["T-01"], criteria: ["…"], id }] };',
    '     only title is needed, and ids are given in order (T-01, T-02, …) to tasks without one.',
    'next [<roadmap>] [--claim]   the task to go on with: yours, one a dead session left, or the first that can start.',
    '     --claim puts it in progress in this session. Exit 3 when nothing can start: what is open is listed.',
    'list [--all]                 the unfinished ones. fdeck show <roadmap> shows one in full.',
    'edit [<roadmap>] --title <text> --goal <text>',
    'autopilot [<roadmap>] on|off [--now]   the daemon runs its tasks one by one, each in a new Claude Code session, on a',
    '     branch and worktree of the roadmap\'s own. Only the user decides this. off lets the current task end; --now stops it.',
    '     What a run may do: fdeck config get autopilot.permissionMode, autopilot.allowedTools, autopilot.maxMinutes, …',
    'log [<roadmap>]              what happened, newest first.      export [<roadmap>]   as Markdown, on stdout.',
    'Without <roadmap> (its ref, slug or id): the one this session is on, else the only unfinished one of this folder.',
    'fdeck drop <roadmap> retires one. Tasks are changed with fdeck task.',
    '--json: objects of type "plan" (ref, title, goal, folder, autopilot, done, total), "plan-task" (ref, id, title, status,',
    'phase, depends, detail, criteria, note, question, answer, result, prs, session, startedAt, finishedAt), "plan-event".',
  ],
  positionals: 4,
  async run(ctx) {
    const [action, ...rest] = ctx.positionals;
    if (!action) throw new CliError('plan needs an action: see fdeck help plan', 2);
    if (!Object.hasOwn(actions, action)) throw new CliError(`unknown plan action "${action}": see fdeck help plan`, 2);
    if (rest.length > (action === 'autopilot' ? 2 : 1)) throw new CliError(`too many arguments: quote a text with spaces (fdeck help plan)`, 2);
    return actions[action](ctx, rest, await openPlans(ctx));
  },
};
