// Flightdeck's own roadmaps: what `fdeck plan` and `fdeck task` write and the board reads. They live in the index and
// in no file. `loadPlans` gives them the shape of a roadmap read from a file, so everything that reads roadmaps (states,
// waits, sessions, pull requests, snoozes) works on both.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { transaction } from './db.mjs';
import { droppedOf, listDrops } from './drops.mjs';
import { readCheckout } from './git.mjs';
import { CLOSED, ID_PATTERN } from './parse.mjs';
import { isWithin } from './paths.mjs';
import { configProject } from './projects.mjs';

const PREFIX = 'fdeck-plan:';
export const planPath = (id) => `${PREFIX}${id}`;
export const planIdOf = (value) => (typeof value === 'string' && value.startsWith(PREFIX) ? value.slice(PREFIX.length) : null);

export const PLAN_STATUSES = ['todo', 'in progress', 'needs you', 'blocked', 'done', 'dropped'];
const TASK_ID = new RegExp(`^${ID_PATTERN}$`);
const MAX_TASKS = 200;
const LIMITS = { title: 200, goal: 4000, detail: 8000, phase: 100, criterion: 400, note: 500, question: 4000, answer: 4000, result: 8000, reason: 2000 };

// `kind`: 'usage' (what was asked makes no sense), 'missing' (no such thing) or 'conflict' (not now).
export class PlanError extends Error {
  constructor(message, kind = 'usage') {
    super(message);
    this.kind = kind;
  }
}

function text(value, what, { required = false, label = what } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new PlanError(`${label} is required`);
    return null;
  }
  if (typeof value !== 'string') throw new PlanError(`${label} is a text`);
  const clean = value.replace(/\r\n?/g, '\n').replace(/[\0-\x08\x0b-\x1f\x7f]/g, '').trim();
  if (!clean && required) throw new PlanError(`${label} is required`);
  if (clean.length > LIMITS[what]) throw new PlanError(`${label} is too long: ${clean.length} of ${LIMITS[what]} characters`);
  return clean || null;
}

const line = (value, what, options) => text(value, what, options)?.replace(/\s+/g, ' ') ?? null;

const slugOf = (title) => title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '') || 'roadmap';

// ---- where a plan belongs ----

function real(dir) {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

// The folder a plan made in `cwd` is about: the main checkout of its repo when that is known, else its checkout, else
// the folder itself, which need not be a repo at all.
export function placeOf(db, cwd) {
  const from = real(cwd);
  for (let dir = from; ; dir = path.dirname(dir)) {
    const checkout = readCheckout(dir);
    if (checkout) {
      const main = checkout.main ? null
        : db.prepare('SELECT path FROM repos WHERE identity = ? AND main = 1 ORDER BY length(path) LIMIT 1').get(checkout.identity);
      return { folder: main?.path ?? dir, repo: checkout.name, identity: checkout.identity };
    }
    if (path.dirname(dir) === dir) return { folder: from, repo: path.basename(from) || 'home', identity: null };
  }
}

// ---- reads ----

const parseTask = (row) => ({
  ...row, depends: JSON.parse(row.depends), criteria: JSON.parse(row.criteria), prs: JSON.parse(row.prs),
});

const tasksOf = (db, plan) => db.prepare('SELECT * FROM plan_tasks WHERE plan = ? ORDER BY ord').all(plan).map(parseTask);

export function readPlan(db, id) {
  const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(id);
  if (!plan) throw new PlanError('that roadmap is not there any more', 'missing');
  return { ...plan, autopilot: plan.autopilot === 1, tasks: tasksOf(db, id) };
}

function taskIn(plan, tid) {
  const task = plan.tasks.find((each) => each.tid === tid);
  if (!task) throw new PlanError(`${plan.repo}/${plan.slug} has no task ${tid}`, 'missing');
  return task;
}

const settled = (task) => CLOSED.has(task.status);

// The tasks that can start now, in order: not begun, with everything they wait on closed.
export const startable = (tasks) => tasks.filter((task) => task.status === 'todo' &&
  task.depends.every((tid) => settled(tasks.find((each) => each.tid === tid) ?? { status: 'done' })));

export const planEvents = (db, id, { tid = null, limit = 50 } = {}) =>
  db.prepare(`SELECT tid, at, kind, actor, text FROM plan_events WHERE plan = ? ${tid ? 'AND tid = ?' : ''} ORDER BY id DESC LIMIT ?`)
    .all(...[id, tid, limit].filter((value) => value !== null));

export const planRuns = (db, id, { tid = null, limit = 20 } = {}) =>
  db.prepare(`SELECT id, tid, session_id, state, started, ended, cost, turns, error FROM plan_runs WHERE plan = ? ${tid ? 'AND tid = ?' : ''}
    ORDER BY started DESC LIMIT ?`).all(...[id, tid, limit].filter((value) => value !== null));

// As roadmaps, for `loadRoadmaps`. `own` marks them; `path` is a name, never a file.
export function loadPlans(db, config, { roots = [], drops = listDrops(db) } = {}) {
  const plans = db.prepare('SELECT * FROM plans ORDER BY created').all()
    .filter((plan) => !roots.length || roots.some((root) => isWithin(root, plan.folder)));
  if (!plans.length) return [];
  const byPlan = Map.groupBy(db.prepare('SELECT * FROM plan_tasks ORDER BY plan, ord').all().map(parseTask), (task) => task.plan);
  const projectOf = db.prepare('SELECT project FROM repos WHERE identity = ? ORDER BY main DESC LIMIT 1');
  return plans.map((plan) => {
    const id = planPath(plan.id);
    const tasks = byPlan.get(plan.id) ?? [];
    return {
      own: true, id: plan.id, path: id, dir: plan.folder, slug: plan.slug, repo: plan.repo, repo_path: plan.folder, identity: plan.identity,
      project: (plan.identity && projectOf.get(plan.identity)?.project) || configProject(plan.repo, config) || plan.repo,
      title: plan.title, goal: plan.goal, plan: null, plan_path: null, error: null, mtime: plan.updated, duplicate_of: null,
      autopilot: plan.autopilot === 1, branch: plan.branch, worktree: plan.worktree, created: plan.created,
      ref: `${plan.repo}/${plan.slug}`,
      dropped: droppedOf(drops, id), replaced: drops.some((drop) => drop.path === id),
      questions: [], releases: [], releasePhases: [], phases: [...new Set(tasks.map((task) => task.phase).filter(Boolean))],
      tasks: tasks.map((task) => ({
        roadmap: id, ord: task.ord, tid: task.tid, title: task.title, link: null, repo: null, depends: task.depends.join(', ') || null,
        status: task.status, raw_status: task.status, prs: task.prs, note: task.note, phase: task.phase, file: null, file_mtime: null,
        detail: { branch: null, baseBranch: null, gate: null, reviewTier: null, goal: task.detail, criteria: task.criteria, result: task.result },
        question: task.question, answer: task.answer,
        claim: task.session_id ? { tool: task.tool, sessionId: task.session_id } : null,
        startedAt: task.started, finishedAt: task.finished, touched: task.updated,
      })),
    };
  });
}

// ---- writes ----

// Who did it, as the log keeps it: `claude:<id>`, `codex:<id>`, `autopilot` or `user`.
export const actorOf = (session) => (session ? `${session.tool}:${session.sessionId}` : 'user');

function log(db, plan, tid, kind, actor, words, now) {
  db.prepare('INSERT INTO plan_events (plan, tid, at, kind, actor, text) VALUES (?, ?, ?, ?, ?, ?)').run(plan, tid, now, kind, actor, words ?? null);
  db.prepare('UPDATE plans SET updated = ? WHERE id = ?').run(now, plan);
}

const JSON_COLUMNS = new Set(['depends', 'criteria', 'prs']);
function set(db, plan, tid, values, now) {
  const names = Object.keys(values);
  db.prepare(`UPDATE plan_tasks SET ${names.map((name) => `${name} = ?`).join(', ')}, updated = ? WHERE plan = ? AND tid = ?`)
    .run(...names.map((name) => (JSON_COLUMNS.has(name) ? JSON.stringify(values[name]) : values[name])), now, plan, tid);
}

const list = (value, label) => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new PlanError(`${label} is a list`);
  return value;
};

const criteriaOf = (value) => list(value, 'criteria').map((each) => ({
  checked: each?.checked === true, text: line(typeof each === 'string' ? each : each?.text, 'criterion', { required: true, label: 'a criterion' }),
}));

// Every dependency names another task, and none waits on itself however far around.
function checkDepends(tasks) {
  const byId = new Map(tasks.map((task) => [task.tid, task]));
  const state = new Map();
  const visit = (task) => {
    if (state.get(task.tid) === 'done') return;
    if (state.get(task.tid) === 'open') throw new PlanError(`${task.tid} ends up depending on itself`);
    state.set(task.tid, 'open');
    for (const tid of task.depends) {
      if (!byId.has(tid)) throw new PlanError(`${task.tid} depends on ${tid}, which is not a task of this roadmap`);
      visit(byId.get(tid));
    }
    state.set(task.tid, 'done');
  };
  tasks.forEach(visit);
}

function insertTasks(db, plan, given, now) {
  const existing = tasksOf(db, plan);
  if (existing.length + given.length > MAX_TASKS) throw new PlanError(`a roadmap holds at most ${MAX_TASKS} tasks`);
  let next = Math.max(0, ...existing.map((task) => Number(/^T-(\d+)$/.exec(task.tid)?.[1] ?? 0)));
  let ord = Math.max(0, ...existing.map((task) => task.ord));
  const taken = new Set([...existing.map((task) => task.tid), ...given.map((each) => each?.id).filter(Boolean)]);
  const ids = new Set(existing.map((task) => task.tid));
  const fresh = given.map((each) => {
    const input = typeof each === 'string' ? { title: each } : each;
    if (!input || typeof input !== 'object') throw new PlanError('a task is a text or an object with a title');
    let tid = input.id ?? null;
    if (tid !== null && !TASK_ID.test(tid)) throw new PlanError(`"${String(tid).slice(0, 20)}" is not a task id: use one like T-01`);
    if (tid !== null && ids.has(tid)) throw new PlanError(`${tid} is there twice`);
    while (tid === null) {
      next += 1;
      const candidate = `T-${String(next).padStart(2, '0')}`;
      if (!taken.has(candidate)) tid = candidate;
    }
    ids.add(tid);
    return {
      tid, ord: (ord += 1), title: line(input.title, 'title', { required: true, label: 'a task title' }),
      detail: text(input.detail ?? input.description, 'detail'), phase: line(input.phase, 'phase'),
      depends: [...new Set(list(input.depends, 'depends').map(String))], criteria: criteriaOf(input.criteria),
    };
  });
  checkDepends([...existing, ...fresh]);
  const insert = db.prepare(`INSERT INTO plan_tasks (plan, ord, tid, title, detail, phase, depends, criteria, updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const task of fresh) {
    insert.run(plan, task.ord, task.tid, task.title, task.detail, task.phase, JSON.stringify(task.depends), JSON.stringify(task.criteria), now);
  }
  return fresh.map((task) => task.tid);
}

// `place`: { folder, repo, identity } from `placeOf`.
export function createPlan(db, { title, goal, autopilot = false, tasks = [], place, session = null }, now) {
  const name = line(title, 'title', { required: true });
  return transaction(db, () => {
    const taken = db.prepare(`SELECT 1 FROM plans WHERE repo = ? AND slug = ?
      UNION SELECT 1 FROM roadmaps WHERE repo = ? AND slug = ?`);
    const base = slugOf(name);
    let slug = base;
    for (let n = 2; taken.get(place.repo, slug, place.repo, slug); n += 1) slug = `${base}-${n}`;
    const id = randomBytes(6).toString('hex');
    db.prepare(`INSERT INTO plans (id, slug, title, goal, folder, repo, identity, autopilot, created, updated)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, slug, name, text(goal, 'goal'), place.folder, place.repo, place.identity, autopilot ? 1 : 0, now, now);
    insertTasks(db, id, list(tasks, 'tasks'), now);
    log(db, id, null, 'created', actorOf(session), null, now);
    if (autopilot) log(db, id, null, 'autopilot-on', actorOf(session), null, now);
    return readPlan(db, id);
  });
}

export function editPlan(db, id, { title, goal, session = null }, now) {
  return transaction(db, () => {
    const plan = readPlan(db, id);
    const next = {
      title: title === undefined ? plan.title : line(title, 'title', { required: true }),
      goal: goal === undefined ? plan.goal : text(goal, 'goal'),
    };
    db.prepare('UPDATE plans SET title = ?, goal = ? WHERE id = ?').run(next.title, next.goal, id);
    log(db, id, null, 'edited', actorOf(session), null, now);
    return readPlan(db, id);
  });
}

export function setAutopilot(db, id, on, { session = null } = {}, now) {
  return transaction(db, () => {
    const plan = readPlan(db, id);
    if (plan.autopilot === on) return plan;
    db.prepare('UPDATE plans SET autopilot = ? WHERE id = ?').run(on ? 1 : 0, id);
    log(db, id, null, on ? 'autopilot-on' : 'autopilot-off', actorOf(session), null, now);
    return readPlan(db, id);
  });
}

// Asks the daemon to stop the run of this roadmap, if there is one. Returns whether there was.
export const stopRuns = (db, id) =>
  db.prepare("UPDATE plan_runs SET state = 'stopping', error = 'stopped' WHERE plan = ? AND state = 'running'").run(id).changes > 0;

// One change of one task: `change(task, plan)` returns { values, kind, words } or null for nothing to do.
function changeTask(db, id, tid, { session = null, actor = actorOf(session) }, now, change) {
  return transaction(db, () => {
    const plan = readPlan(db, id);
    const done = change(taskIn(plan, tid), plan);
    if (done) {
      set(db, id, tid, done.values, now);
      log(db, id, tid, done.kind, actor, done.words, now);
    }
    const after = readPlan(db, id);
    return { plan: after, task: taskIn(after, tid), changed: Boolean(done) };
  });
}

export function addTasks(db, id, tasks, { session = null }, now) {
  return transaction(db, () => {
    readPlan(db, id);
    const added = insertTasks(db, id, tasks, now);
    for (const tid of added) log(db, id, tid, 'added', actorOf(session), null, now);
    const plan = readPlan(db, id);
    return { plan, tasks: added.map((tid) => taskIn(plan, tid)) };
  });
}

const sameSession = (task, session) => Boolean(session && task.session_id === session.sessionId && task.tool === session.tool);
const openOnly = (task, verb) => {
  if (settled(task)) throw new PlanError(`${task.tid} is ${task.status}: reopen it before you ${verb} it`, 'conflict');
};

// The claim: this session is on this task. `held(task)`: whether the session that has it may still be working on it.
function claim(task, plan, { session, note, held = () => true, force = false }, now) {
  openOnly(task, 'start');
  if (!force && task.status === 'in progress' && !sameSession(task, session) && task.session_id && held(task)) {
    throw new PlanError(`${task.tid} is in progress in another session (${task.tool} ${task.session_id.slice(0, 8)}): pass --force to take it`, 'conflict');
  }
  const waiting = task.depends.filter((tid) => !settled(taskIn(plan, tid)));
  if (!force && waiting.length) throw new PlanError(`${task.tid} waits for ${waiting.join(', ')}: pass --force to start it anyway`, 'conflict');
  return {
    values: {
      status: 'in progress', tool: session?.tool ?? null, session_id: session?.sessionId ?? null, started: task.started ?? now,
      finished: null, note: line(note, 'note') ?? (sameSession(task, session) ? task.note : null),
    },
    kind: 'started', words: line(note, 'note'),
  };
}

export const startTask = (db, id, tid, options, now) =>
  changeTask(db, id, tid, options, now, (task, plan) => claim(task, plan, options, now));

// What this session goes on with: the task it already has, one a dead session left, or the first that can start.
export function pickNext(tasks, { session = null, held = () => true } = {}) {
  const running = tasks.filter((task) => task.status === 'in progress');
  return running.find((task) => sameSession(task, session)) ?? running.find((task) => !task.session_id || !held(task)) ??
    startable(tasks)[0] ?? null;
}

export function claimNext(db, id, options, now) {
  return transaction(db, () => {
    const plan = readPlan(db, id);
    const task = pickNext(plan.tasks, options);
    if (!task) return { plan, task: null };
    if (task.status !== 'in progress' || !sameSession(task, options.session)) {
      const { values, kind, words } = claim(task, plan, { ...options, force: true }, now);
      set(db, id, task.tid, values, now);
      log(db, id, task.tid, kind, options.actor ?? actorOf(options.session), words, now);
    }
    const after = readPlan(db, id);
    return { plan: after, task: taskIn(after, task.tid) };
  });
}

// A line on what is being done now. It also claims a task nobody had.
export const noteTask = (db, id, tid, words, options, now) =>
  changeTask(db, id, tid, options, now, (task) => {
    openOnly(task, 'note progress on');
    const note = line(words, 'note', { required: true });
    const mine = options.session && (!task.session_id || task.status !== 'in progress') && task.status !== 'needs you'
      ? { status: 'in progress', tool: options.session.tool, session_id: options.session.sessionId, started: task.started ?? now } : {};
    return { values: { note, ...mine }, kind: 'note', words: note };
  });

// A question only the user can answer: the task waits for it, and so does autopilot.
export const askTask = (db, id, tid, question, options, now) =>
  changeTask(db, id, tid, options, now, (task) => {
    openOnly(task, 'ask about');
    const words = text(question, 'question', { required: true });
    const mine = options.session ? { tool: options.session.tool, session_id: options.session.sessionId } : {};
    return { values: { status: 'needs you', question: words, answer: null, started: task.started ?? now, ...mine }, kind: 'asked', words };
  });

// The task can go on: it is free for whoever comes next, with the question and the answer on it.
export const answerTask = (db, id, tid, answer, options, now) =>
  changeTask(db, id, tid, options, now, (task) => {
    if (task.status !== 'needs you' && task.status !== 'blocked') throw new PlanError(`${tid} is not waiting for an answer`, 'conflict');
    const words = text(answer, 'answer', { required: true });
    return { values: { status: 'todo', answer: words }, kind: 'answered', words };
  });

export const blockTask = (db, id, tid, reason, options, now) =>
  changeTask(db, id, tid, options, now, (task) => {
    openOnly(task, 'block');
    const words = text(reason, 'reason', { required: true });
    return { values: { status: 'blocked', question: words, answer: null }, kind: 'blocked', words };
  });

const PULL = /^(?:#?(\d{1,9})|(https:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+\/pull\/(\d{1,9}))(?:[/?#]\S*)?)$/;
function pullOf(value) {
  const found = PULL.exec(String(value).trim());
  if (!found) throw new PlanError('a pull request is a number or its address');
  return { label: `#${found[1] ?? found[3]}`, url: found[2] ?? null };
}

export const finishTask = (db, id, tid, { result, pr, ...options }, now) =>
  changeTask(db, id, tid, options, now, (task) => {
    if (task.status === 'dropped') throw new PlanError(`${tid} is dropped: reopen it first`, 'conflict');
    const words = text(result, 'result');
    const pulls = pr === undefined ? [] : [pullOf(pr)];
    const mine = options.session && !task.session_id ? { tool: options.session.tool, session_id: options.session.sessionId } : {};
    return {
      values: {
        status: 'done', result: words ?? task.result, finished: now, started: task.started ?? now, note: null, ...mine,
        prs: [...task.prs.filter((each) => !pulls.some((one) => one.label === each.label)), ...pulls],
      },
      kind: 'done', words,
    };
  });

export const dropTask = (db, id, tid, reason, options, now) =>
  changeTask(db, id, tid, options, now, (task) => {
    if (task.status === 'dropped') return null;
    const words = text(reason, 'reason');
    return { values: { status: 'dropped', finished: now, note: null, result: words ?? task.result }, kind: 'dropped', words };
  });

// Back to the start of the line, with what is known about it. `reason` stays on the task for whoever takes it.
export const reopenTask = (db, id, tid, reason, options, now) =>
  changeTask(db, id, tid, options, now, (task) => {
    if (task.status === 'todo') return null;
    const words = text(reason, 'reason');
    return {
      values: { status: 'todo', finished: null, note: words && line(words.slice(0, LIMITS.note), 'note'), tool: null, session_id: null },
      kind: 'reopened', words,
    };
  });

export const editTask = (db, id, tid, { title, detail, phase, depends, criteria, pr, ...options }, now) =>
  changeTask(db, id, tid, options, now, (task, plan) => {
    const values = {};
    if (title !== undefined) values.title = line(title, 'title', { required: true });
    if (detail !== undefined) values.detail = text(detail, 'detail');
    if (phase !== undefined) values.phase = line(phase, 'phase');
    if (criteria !== undefined) values.criteria = criteriaOf(criteria);
    if (depends !== undefined) {
      values.depends = [...new Set(list(depends, 'depends').map(String))];
      checkDepends(plan.tasks.map((each) => (each.tid === tid ? { ...each, depends: values.depends } : each)));
    }
    if (pr !== undefined) {
      const pull = pullOf(pr);
      values.prs = [...task.prs.filter((each) => each.label !== pull.label), pull];
    }
    return Object.keys(values).length ? { values, kind: 'edited', words: null } : null;
  });

// `number` counts from 1, as `show` lists them.
export const checkCriterion = (db, id, tid, number, checked, options, now) =>
  changeTask(db, id, tid, options, now, (task) => {
    if (!Number.isInteger(number) || !task.criteria[number - 1]) throw new PlanError(`${tid} has no criterion ${number}`, 'missing');
    if (task.criteria[number - 1].checked === checked) return null;
    const criteria = task.criteria.map((each, i) => (i === number - 1 ? { ...each, checked } : each));
    return { values: { criteria }, kind: checked ? 'checked' : 'unchecked', words: criteria[number - 1].text };
  });

// Moves a task to another place of the list, 1 first.
export function moveTask(db, id, tid, place, { session = null }, now) {
  return transaction(db, () => {
    const plan = readPlan(db, id);
    const task = taskIn(plan, tid);
    if (!Number.isInteger(place) || place < 1 || place > plan.tasks.length) throw new PlanError(`the place is a number from 1 to ${plan.tasks.length}`);
    const order = plan.tasks.filter((each) => each !== task);
    order.splice(place - 1, 0, task);
    const put = db.prepare('UPDATE plan_tasks SET ord = ? WHERE plan = ? AND tid = ?');
    order.forEach((each, i) => put.run(i + 1, id, each.tid));
    log(db, id, tid, 'moved', actorOf(session), null, now);
    return readPlan(db, id);
  });
}

// ---- out, as a roadmap file ----

const cell = (value) => String(value ?? '').replace(/\s+/g, ' ').replaceAll('|', '\\|');

export function planMarkdown(plan) {
  const out = [`# ${plan.title}: roadmap`, ''];
  if (plan.goal) out.push('## Goal', plan.goal, '');
  out.push('## Phases and tasks', '| Task | Repo | Depends on | Status | PR |', '|---|---|---|---|---|');
  let phase = null;
  for (const task of plan.tasks) {
    if (task.phase !== phase) out.push(`| **${cell(task.phase ?? 'Other')}** | | | | |`);
    phase = task.phase;
    const pulls = task.prs.map((pr) => (pr.url ? `[${pr.label}](${pr.url})` : pr.label)).join(', ');
    out.push(`| ${task.tid} ${cell(task.title)} | ${cell(plan.repo)} | ${task.depends.join(', ')} | ${task.status} | ${pulls} |`);
  }
  for (const task of plan.tasks) {
    if (!task.detail && !task.criteria.length && !task.result) continue;
    out.push('', `## ${task.tid} ${task.title}`);
    if (task.detail) out.push('', task.detail);
    if (task.criteria.length) out.push('', ...task.criteria.map((each) => `- [${each.checked ? 'x' : ' '}] ${each.text}`));
    if (task.result) out.push('', '### Result', task.result);
  }
  return `${out.join('\n')}\n`;
}
