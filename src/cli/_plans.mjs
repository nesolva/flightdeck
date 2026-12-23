// What `fdeck plan` and `fdeck task` share: who is asking, which roadmap they mean, and how it is told.
import { readSessionFiles } from '../hooks/session-files.mjs';
import { homeDir, loadConfig } from '../index/config.mjs';
import { openIndex } from '../index/db.mjs';
import { PlanError, loadPlans, placeOf, readPlan } from '../index/plans.mjs';
import { CliError, truncate } from './_output.mjs';

const DAY = 24 * 60 * 60 * 1000;
// With no hooks nothing says a session is alive: one that wrote this recently is taken as such.
const RECENT_MS = 30 * 60 * 1000;
const EXIT = { usage: 2, missing: 1, conflict: 1 };

// The agent session this command runs in, from the variable each tool sets for the commands it runs, or null.
export function sessionOf(env) {
  const found = [['claude', env.CLAUDE_CODE_SESSION_ID], ['codex', env.CODEX_THREAD_ID]]
    .find(([, id]) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id ?? ''));
  return found ? { tool: found[0], sessionId: found[1] } : null;
}

// Whether the session that has a task may still be on it.
export function holder(home, config, now) {
  const sessions = readSessionFiles(home);
  return (task) => {
    const found = sessions.find((each) => each.tool === task.tool && each.sessionId === task.session_id);
    if (!found) return now - task.updated < RECENT_MS;
    return found.state !== 'ended' && now - (Date.parse(found.lastEvent) || 0) < config.staleDays * DAY;
  };
}

// These two commands make the index when it is not there: a roadmap needs no scan to exist.
export async function openPlans(ctx) {
  const home = homeDir(ctx.env);
  const config = loadConfig(home);
  const db = await openIndex(home);
  const now = Date.now();
  // Autopilot tells its own runs apart from the user's.
  const session = sessionOf(ctx.env);
  return { db, config, home, now, session, held: holder(home, config, now), plans: loadPlans(db, config, { now }) };
}

// A PlanError as the CLI says it.
export function said(work) {
  try {
    return work();
  } catch (error) {
    if (error instanceof PlanError) throw new CliError(error.message, EXIT[error.kind]);
    throw error;
  }
}

const open = (plan) => !plan.replaced && plan.state !== 'done' && plan.tasks.some((task) => !['done', 'dropped'].includes(task.status));
const several = (matches, what) => new CliError(`${what} matches ${matches.length} roadmaps, name one: ${matches.slice(0, 6).map((plan) => plan.ref).join(', ')}`, 2);

// The own roadmap named: its ref, its slug or its id. With no name: the one this session works on, else the only
// unfinished one of the repo (or folder) we stand in.
export function planNamed(context, ctx, name) {
  const { plans, session, db } = context;
  if (name) {
    for (const match of [(plan) => plan.ref === name, (plan) => plan.slug === name || plan.id === name]) {
      const found = plans.filter(match);
      if (found.length > 1) throw several(found, `"${name}"`);
      if (found.length) return found[0];
    }
    throw new CliError(`no Flightdeck roadmap "${name}": fdeck plan list says which there are`);
  }
  const mine = session && plans.filter(open).filter((plan) => plan.tasks.some((task) => task.claim?.sessionId === session.sessionId))
    .sort((a, b) => b.mtime - a.mtime)[0];
  if (mine) return mine;
  const place = placeOf(db, ctx.cwd);
  const here = plans.filter((plan) => open(plan) && (place.identity ? plan.identity === place.identity : plan.dir === place.folder));
  if (here.length === 1) return here[0];
  if (here.length > 1) throw several(here, 'this folder');
  throw new CliError('no unfinished Flightdeck roadmap here: name one, or make it with fdeck plan new');
}

// `T-02`, or `<roadmap>:T-02`. An id alone is one of the roadmap this session or this folder is on.
export function taskNamed(context, ctx, query) {
  if (!query) throw new CliError('which task? Give its id, like T-02, or <roadmap>:T-02', 2);
  const colon = query.lastIndexOf(':');
  const tid = query.slice(colon + 1);
  const named = colon > 0 ? planNamed(context, ctx, query.slice(0, colon)) : null;
  let plan = named;
  if (!plan) {
    const holding = context.plans.filter((each) => each.tasks.some((task) => task.tid === tid));
    try {
      plan = planNamed(context, ctx, null);
    } catch (error) {
      if (holding.length !== 1) throw error;
      [plan] = holding;
    }
  }
  return { plan, tid };
}

// ---- how it is told ----

const pulls = (task) => task.prs.map((pr) => pr.url ?? pr.label);

export function taskObject(plan, task) {
  return {
    type: 'plan-task', ref: `${plan.repo}/${plan.slug}`, id: task.tid, title: task.title, status: task.status, phase: task.phase, depends: task.depends,
    detail: task.detail, criteria: task.criteria, note: task.note, question: task.question, answer: task.answer, result: task.result,
    prs: pulls(task), session: task.session_id ? { tool: task.tool, id: task.session_id } : null,
    startedAt: task.started && new Date(task.started).toISOString(), finishedAt: task.finished && new Date(task.finished).toISOString(),
  };
}

export function planObject(plan) {
  const done = plan.tasks.filter((task) => task.status === 'done').length;
  return {
    type: 'plan', ref: `${plan.repo}/${plan.slug}`, title: plan.title, goal: plan.goal, folder: plan.folder, autopilot: plan.autopilot,
    done, total: plan.tasks.filter((task) => task.status !== 'dropped').length,
  };
}

export const planLine = (plan) => {
  const { ref, title, done, total, autopilot } = planObject(plan);
  return `${ref}  ${done}/${total} done${autopilot ? ', autopilot on' : ''}  ${truncate(title, 60)}`;
};

export const taskLine = (task) =>
  `  ${task.tid.padEnd(5)}  ${task.status}  ${truncate(task.title, 70)}${task.depends.length && task.status === 'todo' ? ` · after ${task.depends.join(', ')}` : ''}`;

// Everything whoever takes a task has to know, so that no second command is needed.
export function briefing(plan, task) {
  const lines = [`${plan.repo}/${plan.slug}:${task.tid}  ${task.status}  ${task.title}`];
  if (plan.goal) lines.push(`roadmap: ${truncate(plan.title, 80)}. ${truncate(plan.goal, 300)}`);
  if (task.detail) lines.push(...task.detail.split('\n').map((each) => `  ${each}`));
  task.criteria.forEach((each, i) => lines.push(`  ${i + 1}. [${each.checked ? 'x' : ' '}] ${each.text}`));
  if (task.question) lines.push(`${task.status === 'blocked' ? 'blocked' : 'asked'}: ${task.question}`);
  if (task.answer) lines.push(`the user answered: ${task.answer}`);
  if (task.note) lines.push(`last note: ${task.note}`);
  if (task.result) lines.push(`earlier result: ${truncate(task.result, 400)}`);
  return lines;
}

export const refreshed = (db, plan) => readPlan(db, plan.id);
