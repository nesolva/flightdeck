// The JSON the app reads: the board, one roadmap, one task. Ids are opaque and made from the roadmap's path, since
// two roadmaps can share a ref and a path does not belong in a URL.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { needsList, questionList } from '../cli/_needs.mjs';
import { roadmapObject } from '../cli/_format.mjs';
import { sessionObject, shortId } from '../cli/_sessions.mjs';
import indexSection from '../cli/show/10-index.mjs';
import fileSection from '../cli/show/20-task-file.mjs';
import sessionSection from '../cli/show/30-session.mjs';
import { firstFailure } from '../collect/localci.mjs';
import { runScope, runSeconds, taskRuns } from '../collect/task-runs.mjs';
import { conflictOf } from '../index/conflict.mjs';
import { nextStep } from '../index/next-step.mjs';
import { findTarget, isPinned, targetKey } from '../index/snoozes.mjs';
import { CLOSED } from '../index/parse.mjs';
import { hiddenAsOld } from '../index/state.mjs';
import { canOpen, taskSession } from './open-session.mjs';

const MARKDOWN_BYTES = 2 * 1024 * 1024;
const RUNS = 10;
const FAILURES = 3;
const RESULTS = 300;

export const roadmapId = (path) => createHash('sha256').update(path).digest('hex').slice(0, 16);

// `<roadmap>.<tid>`, or the row's place when its id is missing or repeated.
const uniqueTid = (roadmap, task) => Boolean(task.tid) && roadmap.tasks.filter((t) => t.tid === task.tid).length === 1;
export const taskKey = (roadmap, task) =>
  `${roadmapId(roadmap.path)}.${uniqueTid(roadmap, task) ? task.tid : `row-${task.ord}`}`;

export const sessionId = (session) => `${session.tool}:${session.sessionId}`;

export function targetId(target) {
  if (target.kind === 'session') return sessionId(target);
  return target.kind === 'task' ? `${roadmapId(target.path)}.${target.tid}` : roadmapId(target.path);
}

// `roadmapId`, `taskId`: what a session is on, as the app routes to it.
export const publicSession = (session) => ({
  ...sessionObject(session), id: sessionId(session), title: session.title ?? null,
  roadmapId: session.roadmap ? roadmapId(session.roadmap.path) : null, roadmapTitle: session.roadmap?.title ?? null,
  taskId: session.roadmap && session.task ? taskKey(session.roadmap, session.task) : null, taskTitle: session.task?.title ?? null,
  note: session.task?.note ?? null, openable: canOpen(session),
});

const srcOf = (result) => ({
  ...result, src: result.url ? null : `/files/${result.id}`, previewSrc: result.preview ? `/files/${result.id}.preview` : null,
});
// A result as the app shows it, with what it belongs to.
export function publicResults(roadmap, results = roadmap.results ?? []) {
  return results.map(({ older, ...result }) => {
    const task = result.tid ? roadmap.tasks.find((each) => each.tid === result.tid) : null;
    return {
      ...srcOf(result), ...(older ? { older: older.map(srcOf) } : {}), project: roadmap.project,
      roadmap: roadmapId(roadmap.path), roadmapTitle: roadmap.title, task: task ? taskKey(roadmap, task) : null, taskTitle: task?.title ?? null,
    };
  });
}

// Every open task, and the closed ones of roadmaps still on the board, as short as a card needs.
const taskCard = (roadmap, task, pins, sessions) => ({
  id: taskKey(roadmap, task), tid: task.tid, title: task.title, status: task.status, phase: task.phase, depends: task.depends, note: task.note ?? null,
  question: task.question ?? null, roadmap: roadmapId(roadmap.path), roadmapTitle: roadmap.title, ref: roadmap.ref, project: roadmap.project,
  repo: task.repo ?? roadmap.repo, own: Boolean(roadmap.own), state: roadmap.state, updatedAt: new Date(task.touched ?? roadmap.updated).toISOString(),
  sessions: sessions.filter((each) => each.roadmap === roadmap && each.task?.ord === task.ord && each.state !== 'ended').map(publicSession),
  ...rowFlags(roadmap, task, pins),
});

const publicPull = ({ identity, body, viaSession, ...pull }) => pull;

// What an API id names in what was just read: { target, label, roadmap?, task?, session? }, or null.
export function resolveId(id, { roadmaps, sessions }) {
  if (typeof id !== 'string') return null;
  const session = sessions.find((s) => sessionId(s) === id);
  if (session) {
    const { tool } = session;
    return {
      session,
      target: { kind: 'session', tool, sessionId: session.sessionId },
      label: `${tool}:${shortId(session.sessionId)}`,
    };
  }
  for (const roadmap of roadmaps) {
    const rid = roadmapId(roadmap.path);
    if (id === rid) return { roadmap, target: { kind: 'roadmap', path: roadmap.path }, label: roadmap.ref };
    if (!id.startsWith(`${rid}.`)) continue;
    const task = roadmap.tasks.find((t) => taskKey(roadmap, t) === id);
    if (!task) return null;
    // A snooze or pin names its row by tid, so a row without a unique one has no target.
    const target = uniqueTid(roadmap, task) ? { kind: 'task', path: roadmap.path, tid: task.tid } : null;
    return { roadmap, task, target, label: `${roadmap.ref}:${task.tid}` };
  }
  return null;
}

function needsItems(roadmaps, sessions, pins) {
  return needsList(roadmaps, sessions, [], null, (item, roadmap) => {
    const rows = roadmap && item.id ? roadmap.tasks.filter((t) => t.tid === item.id) : [];
    const { sessionId: raw, ...rest } = item;
    const own = item.kind === 'session' ? sessions.find((s) => s.sessionId === raw && s.tool === item.tool) : null;
    return {
      ...rest,
      project: roadmap?.project ?? own?.project ?? null,
      roadmap: roadmap ? roadmapId(roadmap.path) : null,
      task: rows.length ? taskKey(roadmap, rows[0]) : null,
      session: item.kind === 'session' ? `${item.tool}:${raw}` : null,
      // Only a session's own row: a question is read and answered by session.
      answerable: Boolean(own?.answerable),
      // A session's item opens that session; a task's, the session of the task `task` names.
      openable: item.kind === 'session' ? canOpen(own) : Boolean(rows.length && taskSession(roadmap, rows[0])),
      prUrl: item.pr ? [...rows.flatMap((t) => t.pulls ?? []), ...(roadmap?.releasePulls ?? [])]
        .find((p) => p.number === item.pr)?.url ?? null : null,
      pinned: isPinned(pins, { ...item, sessionId: raw }, roadmap?.path ?? null),
    };
  });
}

// What comes next in a roadmap: the open rows that can start now, then those that only wait for one already under way,
// with its id in `after`.
function upNext(roadmap) {
  const status = new Map(roadmap.tasks.map((task) => [task.tid, task.status]));
  const waits = (task) => (task.depends ?? '').split(/[,\s]+/).filter((tid) => status.has(tid) && !CLOSED.has(status.get(tid)));
  const open = roadmap.tasks.filter((task) => task.status === 'todo' || task.status === 'ready').map((task) => ({ task, held: waits(task) }));
  return [...open.filter(({ held }) => !held.length), ...open.filter(({ held }) => held.length && held.every((tid) => status.get(tid) === 'in progress'))]
    .slice(0, 3).map(({ task, held }) => ({ id: taskKey(roadmap, task), tid: task.tid, title: task.title, after: held[0] ?? null }));
}

const UNFINISHED = new Set(['todo', 'in progress', 'needs you', 'changes asked', 'blocked', 'ready']);

// The repos a roadmap touches: its own and those its task rows name, when they are indexed repos. The Repo column
// is free text ("acme-web (reads acme-api)"), and only real names belong in a filter or a link.
function card(roadmap, needs, pins, known = null, sessions = []) {
  const id = roadmapId(roadmap.path);
  const { type, path, ...summary } = roadmapObject(roadmap);
  return {
    id,
    ...summary,
    quiet: roadmap.quiet ?? null,
    slug: roadmap.slug,
    // One status per task, for the card's progress segments, and the phase of the first unfinished one.
    segments: roadmap.tasks.map((t) => t.status),
    phase: roadmap.tasks.find((t) => UNFINISHED.has(t.status))?.phase ?? null,
    repos: [...new Set([roadmap.repo, ...roadmap.tasks.map((t) => t.repo).filter((r) => r && (!known || known.has(r)))])],
    needsYou: needs.filter((item) => item.roadmap === id).length,
    pinned: pins.some((pin) => pin.target.path === roadmap.path),
    snoozed: Boolean(roadmap.snoozed?.all),
    dropped: roadmap.dropped ?? null,
    own: Boolean(roadmap.own),
    autopilot: roadmap.own ? roadmap.autopilot : null,
    // The first tasks that can start, or that follow what is under way, in words.
    upNext: upNext(roadmap),
    sessions: (roadmap.sessions ?? []).filter((s) => s.state !== 'ended').map(publicSession),
    // The step, without its command or the path: the board never says where a file is.
    next: nextStep(roadmap, { sessions }),
  };
}

const repoNames = (signals) => (signals.repos ? new Set([...signals.repos.values()].map((r) => r.name)) : null);

// What a snoozed item is called now, or null when it is gone or has no name. Its label is only an id.
function titleNow(target, signals) {
  const found = findTarget(target, signals);
  if (target.kind === 'session') return found?.session.title || found?.session.branch || null;
  return (target.kind === 'task' ? found?.task : found?.roadmap)?.title || null;
}

// Needs-you first: the list, then the cards in board order (`settle` puts `needs you` roadmaps first).
export function boardView({ signals, pins, snoozes }, { config, now, extra = {} }) {
  const { roadmaps, sessions, warnings } = signals;
  const shown = roadmaps.filter((r) => !hiddenAsOld(r, { now, doneHiddenDays: config.doneHiddenDays }));
  const needsYou = needsItems(roadmaps, sessions, pins);
  return {
    needsYou,
    staleDays: config.staleDays,
    // Apart from what needs you: they are counted nowhere.
    questions: questionList(roadmaps, null, ({ ref, count, title }, roadmap) => ({
      roadmap: roadmapId(roadmap.path), ref, project: roadmap.project, count, title,
      pinned: isPinned(pins, {}, roadmap.path),
    })),
    tasks: shown.filter((r) => !r.replaced && !r.error).flatMap((r) => r.tasks.map((task) => taskCard(r, task, pins, sessions))),
    results: roadmaps.flatMap((r) => publicResults(r)).sort((a, b) => b.at.localeCompare(a.at)).slice(0, RESULTS),
    ...extra,
    cards: shown
      .map((r) => card(r, needsYou, pins, repoNames(signals), sessions)),
    loose: sessions.filter((s) => !s.roadmap && s.state !== 'ended').map(publicSession),
    snoozed: snoozes.map((s) => ({
      id: targetId(s.target), label: s.label, title: titleNow(s.target, signals), kind: s.target.kind, mode: s.mode, until: s.until,
    })),
    pins: pins.map((pin) => ({ id: targetId(pin.target), label: pin.label, kind: pin.target.kind })),
    warnings,
  };
}

// The path comes from the index, never from a request. A symlink put there since the scan is not followed.
function markdownOf(file) {
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() && stat.size <= MARKDOWN_BYTES ? fs.readFileSync(file, 'utf8') : null;
  } catch {
    return null;
  }
}

// A level-2 section of a markdown file, as written, outside code fences. The parser keeps no scope, so the task
// screen reads it here.
function sectionOf(markdown, pattern) {
  if (!markdown) return null;
  const out = [];
  let fence = false;
  let inside = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const head = !fence && /^##\s+(.*)$/.exec(line);
    if (head) {
      if (inside) break;
      inside = pattern.test(head[1].trim());
      continue;
    }
    if (inside) out.push(line);
  }
  const text = out.join('\n').trim();
  return text || null;
}

const rowFlags = (roadmap, task, pins) => ({
  pinned: pins.some(({ target }) => targetKey(target) === targetKey({ kind: 'task', path: roadmap.path, tid: task.tid })),
  snoozed: Boolean(roadmap.snoozed?.tasks.has(task.tid)),
});

export function roadmapView(roadmap, { signals, pins }, extra = {}) {
  const needs = needsItems(signals.roadmaps, signals.sessions, pins).filter((i) => i.roadmap === roadmapId(roadmap.path));
  return {
    ...card(roadmap, needs, pins, repoNames(signals), signals.sessions),
    needsYou: needs,
    goal: roadmap.goal,
    plan: roadmap.plan,
    phases: roadmap.phases,
    releases: roadmap.releases,
    openQuestions: roadmap.questions,
    releasePulls: (roadmap.releasePulls ?? []).map(publicPull),
    staleReleasePulls: (roadmap.staleReleasePulls ?? []).map(publicPull),
    markdown: roadmap.own ? null : markdownOf(roadmap.path),
    ...extra,
    tasks: roadmap.tasks.map((task) => ({
      id: taskKey(roadmap, task),
      tid: task.tid,
      title: task.title,
      status: task.status,
      rawStatus: task.raw_status,
      phase: task.phase,
      repo: task.repo,
      depends: task.depends,
      note: task.note,
      question: task.question ?? null,
      pulls: (task.pulls ?? []).map(publicPull),
      stalePulls: (task.stalePulls ?? []).map(publicPull),
      prKnown: Boolean(task.prKnown),
      conflict: conflictOf(task),
      sessions: (roadmap.sessions ?? []).filter((s) => s.task?.ord === task.ord && s.state !== 'ended').map(publicSession),
      openable: Boolean(taskSession(roadmap, task)),
      ...rowFlags(roadmap, task, pins),
    })),
  };
}

async function runsView(context) {
  const { localci, db, config, env } = context;
  if (!localci.runs) return 'unknown';
  let failures = 0;
  const runs = [];
  for (const each of (await taskRuns(context)).slice(0, RUNS)) {
    const wanted = each.state === 'failed' && failures < FAILURES;
    if (wanted) failures += 1;
    runs.push({
      id: each.id, suite: each.suite, kind: each.kind, state: each.state, infra: Boolean(each.infra), started: each.started ?? null,
      scope: runScope(each), seconds: runSeconds(each), tests: each.tests ?? null, passed: each.passed ?? null,
      failed: each.failed ?? null, reason: each.reason ?? null,
      failure: wanted ? await firstFailure(db, config, each.id, { env }) : null,
    });
  }
  return runs;
}

// The `fdeck show --json` object of a task, from the same sections, plus ids, its pull requests and every localci run.
export async function taskView(roadmap, task, { signals, pins }, { db, config, env, now, extra = {} }) {
  const context = { ...signals, roadmap, task, db, config, env, now, all: true, more: '' };
  const shown = Object.assign({}, ...[indexSection, fileSection, sessionSection].map((s) => s.task(context).data));
  return {
    ...shown,
    id: taskKey(roadmap, task),
    tid: task.tid,
    roadmap: roadmapId(roadmap.path),
    roadmapTitle: roadmap.title,
    project: roadmap.project,
    scope: task.file ? sectionOf(markdownOf(task.file), /^scope\b/i) : null,
    sessions: shown.sessions.map((s) => ({ ...s, id: sessionId(s) })),
    pulls: (task.pulls ?? []).map(publicPull),
    stalePulls: (task.stalePulls ?? []).map(publicPull),
    prKnown: Boolean(task.prKnown),
    openable: Boolean(taskSession(roadmap, task)),
    localci: await runsView(context),
    needsYou: needsItems(signals.roadmaps, signals.sessions, pins).filter((i) => i.task === taskKey(roadmap, task)),
    ...rowFlags(roadmap, task, pins),
    own: Boolean(roadmap.own),
    ...extra,
  };
}
