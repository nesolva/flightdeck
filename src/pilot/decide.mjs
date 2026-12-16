// What the autopilot does next with one roadmap, or why it does nothing. Pure: it reads what the caller hands it (the
// board's roadmap and sessions, the lock table's rows, what `claude agents` listed, the limits, the config and the
// time) and never the disk, git, gh, a clock of its own or `claude`. It starts from `nextStep()`, which is the rule
// of the board's button and does not change, and adds what the button does not look at: finished checks (A12),
// attempts (A13), the release pull request (A15) and the merge nobody expected (A18).
//
//   { do: 'start', step, tasks, attempt, merge }   a `gutix:ship` step; `merge` is the word the prompt carries
//   { do: 'resume', run, text, attempt? }          a session to bring back, `text` a fixed template
//   { do: 'wait', why, until, task }               nothing to do; `why` is one of the closed lists below
//   { do: 'stop', why, run }                       `merge-unexpected`: everything off
import { mergePolicy } from './policy.mjs';
import { dependsRows, failingNames, hasLiveSession, overtaken, waitsOnRow } from '../index/needs-you.mjs';
import { nextStep } from '../index/next-step.mjs';
import { shipStepOf } from '../index/link.mjs';
import { CLOSED, PARKED } from '../index/parse.mjs';

// A11. Order is the order a reason wins when several hold.
export const USER_REASONS = [
  'question', 'asleep', 'permission', 'gate', 'row', 'ci-red', 'failed-twice', 'not-trusted', 'no-claude', 'merge-yours',
  'merge-unexpected', 'handed', 'plan-not-local',
];
export const AUTO_REASONS = ['usage', 'machine', 'slots', 'release-busy', 'api-down', 'pulls-unknown', 'ship-running'];
// Not reasons for the user and not holds: the switch is off, or there is nothing to do.
export const QUIET_REASONS = ['off', 'idle'];

// Fixed templates: never text of the roadmap, a pull request or a session (0002).
export const NO_PR_TEXT = 'Your turn ended with no open pull request. Open it against the base branch of your task file, or say what blocks you.';
export const CI_RED_TEXT = 'The checks of your pull request fail. Fix them and push.';
export const API_BACK_TEXT = 'The connection is back. Carry on where you stopped.';

export const MAX_ATTEMPTS = 2;
const MINUTE = 60 * 1000;
const OUTAGE_MINUTES = [1, 5, 15, 30];
const ROW_STATUSES = new Set(['needs you', 'changes asked', 'blocked']);
const NO_GATE = /^(?:none\.?|—|–|-)?$/i;
const DEFAULTS = { maxSessions: 4, maxPerRepo: 3 };

const ms = (value) => (value instanceof Date ? value.getTime() : typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN);
const iso = (value) => (Number.isFinite(value) ? new Date(value).toISOString() : null);
const idOf = (session) => session?.sessionId ?? session?.session_id ?? null;
const settled = (task) => CLOSED.has(task.status) || PARKED.has(task.status) || task.status === 'integrated';
const latest = (runs, time) => runs.reduce((best, run) => (!best || (ms(run[time]) || 0) >= (ms(best[time]) || 0) ? run : best), null);

// How many minutes after an outage began the next try is due: 1, 5, 15, 30, then every 30.
export const outageOffset = (tries) => (tries < OUTAGE_MINUTES.length ? OUTAGE_MINUTES[tries] : 30 * (tries - 2)) * MINUTE;

// What a pull request is for the autopilot. Checks that are not all finished are `pending`; none at all is green.
function pullKind(pull) {
  if (pull.state === 'MERGED') return 'merged';
  if (pull.state !== 'OPEN') return 'other';
  if (failingNames(pull).length) return 'red';
  if (pull.isDraft === true || (pull.checks?.pending ?? 0) > 0) return 'pending';
  return 'green';
}
const openPulls = (task) => (task.pulls ?? []).filter((pull) => pull.state === 'OPEN');

// `nextStep` reads `roadmap.sessions` and the pull requests: show it the roadmap without the autopilot's own sessions and
// without the pull requests whose checks have not finished, which are not ready to integrate.
function viewOf(roadmap, own) {
  return {
    ...roadmap,
    sessions: (roadmap.sessions ?? []).filter((session) => !own.has(idOf(session))),
    tasks: roadmap.tasks.map((task) => ({ ...task, pulls: (task.pulls ?? []).filter((pull) => pullKind(pull) !== 'pending') })),
  };
}

// The tasks a reason holds: the task and everything that depends on it.
function withDependents(roadmap, held) {
  const out = new Set(held);
  for (let grew = true; grew;) {
    grew = false;
    for (const task of roadmap.tasks) {
      if (out.has(task.tid) || !task.tid) continue;
      if (dependsRows(roadmap, task)?.some((row) => out.has(row.tid))) {
        out.add(task.tid);
        grew = true;
      }
    }
  }
  return out;
}

export function decide({ roadmap, next, runs = [], sessions = [], agents = [], outages = {}, limits = {}, config = {}, now } = {}) {
  const nowMs = ms(now);
  const wait = (why, extra = {}) => ({ do: 'wait', why, until: null, task: null, ...extra });
  const pilot = config?.pilot ?? {};
  if (pilot.enabled !== true || roadmap?.pilot?.on !== true) return wait('off');

  const mine = runs.filter((run) => run.path === roadmap.path);
  const active = (run) => ['claimed', 'running', 'resuming', 'asking', 'asleep', 'handed'].includes(run.state);
  const releaseRuns = mine.filter((run) => run.kind === 'step' && run.step === 'release');
  const policy = mergePolicy(config, roadmap.repoSlug ?? null);
  const trunk = roadmap.defaultBranch ?? null;

  // A18. A release pull request reached the default branch while a release run of the autopilot was running, in a repo
  // that never merges: it was not the user's merge after `merge-yours`. Without the branch name it cannot be told.
  const releaseMerged = trunk ? (roadmap.releasePulls ?? []).filter((pull) => pull.state === 'MERGED' && pull.baseRefName === trunk) : [];
  if (policy === 'never') {
    const unexpected = releaseMerged.find((pull) => releaseRuns.some((run) => {
      const merged = ms(pull.mergedAt);
      return Number.isFinite(merged) && ms(run.started_at) <= merged && (active(run) || !(ms(run.ended_at) <= merged));
    }));
    if (unexpected) return { do: 'stop', why: 'merge-unexpected', run: releaseRuns.find(active)?.id ?? null };
  }

  // Which autopilot session is which: by the id `claude` gave the run. The board's list carries the app's own.
  const own = new Set(runs.map((run) => run.session_id).filter(Boolean));
  const agentOf = (run) => (agents ? agents.find((agent) => agent.id === run.bg_id) ?? null : null);
  const listUnknown = agents === null;
  const pullsUnknown = !roadmap.ghKnown;

  // Reasons that hold something, as { why, task }. The best one is told when nothing can be done.
  const holds = [];
  const hold = (why, task = null, extra = {}) => holds.push({ why, task, ...extra });
  // What a lap may not start: the first reason that holds, in the order of A11.
  const startHold = [];
  if (limits.usage?.stop) startHold.push(wait('usage', { until: limits.usage.until ?? null }));
  if (limits.machine?.stop) startHold.push(wait('machine'));

  // Rows and sessions that need the user, task by task.
  const heldTasks = new Set();
  const holdTask = (task, why, extra) => {
    heldTasks.add(task.tid);
    hold(why, task.tid, extra);
  };
  for (const task of roadmap.tasks.filter((each) => each.tid && !settled(each))) {
    if (ROW_STATUSES.has(task.status) && !waitsOnRow(roadmap, task) && !overtaken(roadmap, task)) holdTask(task, 'row');
    else if (task.status === 'in progress' && !NO_GATE.test(task.detail?.gate ?? '') && !hasLiveSession(roadmap, task)) holdTask(task, 'gate');
  }

  // The runs of this roadmap that ask, sleep or were handed over; and the ones that need a decision about a resume.
  const resumes = [];
  const down = [];
  const taskOf = (run) => roadmap.tasks.find((task) => task.tid === run.task) ?? null;
  const asks = (run, task) => {
    const turn = agentOf(run)?.turn;
    const why = run.state === 'handed' ? 'handed' : run.state === 'asleep' ? 'asleep'
      : turn === 'permission' ? 'permission' : turn === 'question' || run.state === 'asking' ? 'question' : null;
    if (!why) return false;
    if (task) holdTask(task, why, { run: run.id });
    else hold(why, null, { run: run.id });
    return true;
  };

  for (const run of mine.filter(active)) {
    const task = run.kind === 'worker' ? taskOf(run) : null;
    if (asks(run, task)) continue;
    if (agentOf(run)?.apiDown === true) down.push(run);
  }
  // Every run that is down anywhere, oldest first: one is tried and, when it works, the next.
  const allDown = runs.filter((run) => active(run) && agentOf(run)?.apiDown === true).sort((a, b) => ms(a.started_at) - ms(b.started_at));

  // A worker whose turn ended (A13): no pull request, or one with red checks, gets one resume, then a reason.
  const workers = new Map();
  for (const run of mine.filter((each) => each.kind === 'worker' && each.task)) {
    if (!workers.has(run.task) || latest([workers.get(run.task), run], 'started_at') === run) workers.set(run.task, run);
  }
  for (const [tid, run] of workers) {
    const task = taskOf(run);
    const finished = run.state === 'ended' || (active(run) && agentOf(run)?.turn === 'ended');
    if (!task || !finished || settled(task) || heldTasks.has(tid) || down.includes(run)) continue;
    const pulls = openPulls(task);
    const kinds = pulls.map(pullKind);
    if (kinds.includes('red')) {
      if (run.attempt >= MAX_ATTEMPTS) holdTask(task, 'ci-red');
      else resumes.push({ do: 'resume', run, text: CI_RED_TEXT, attempt: run.attempt + 1, task: tid, needsPulls: true });
    } else if (!pulls.length && (task.pulls ?? []).every((pull) => pull.state !== 'MERGED')) {
      if (pullsUnknown || task.prKnown === false) continue;
      if (run.attempt >= MAX_ATTEMPTS) holdTask(task, 'failed-twice');
      else resumes.push({ do: 'resume', run, text: NO_PR_TEXT, attempt: run.attempt + 1, task: tid, needsPulls: true });
    }
  }

  // A step that ended in a failed start that only the user can mend.
  const lastRun = latest(mine, 'started_at');
  const reenabled = ms(roadmap.pilot?.changedAt);
  if (lastRun?.state === 'failed' && (lastRun.reason === 'not-trusted' || lastRun.reason === 'no-claude')
    && !(reenabled > ms(lastRun.ended_at))) {
    hold(lastRun.reason, null, { all: true, run: lastRun.id });
  }

  const roadmapHeld = holds.some((each) => each.all);
  // What `nextStep` says: from the board's rule, without the autopilot's sessions (A10).
  const foreign = sessions.filter((session) => !own.has(idOf(session)));
  const found = typeof next === 'function' ? next(viewOf(roadmap, own), { sessions: foreign })
    : next !== undefined ? next : nextStep(viewOf(roadmap, own), { sessions: foreign });
  const autoWaits = [];
  const auto = (why, extra) => autoWaits.push(wait(why, extra));

  if (found?.why === 'plan-not-local' || found?.why === 'path') hold('plan-not-local', null, { all: true });
  if (found?.why === 'pulls-unknown') auto('pulls-unknown');
  if (found?.why === 'ship-running') auto('ship-running');
  if (listUnknown) auto('api-down');

  // Bring sessions back: the API outage first (A14), then a worker that ended badly.
  let action = null;
  const anyResuming = runs.some((run) => run.state === 'resuming');
  const slotsFull = () => {
    const live = runs.filter(active);
    const sameRepo = (run) => (run.identity ? run.identity === roadmap.identity : run.path === roadmap.path);
    return live.length >= (pilot.maxSessions ?? DEFAULTS.maxSessions) || live.filter(sameRepo).length >= (pilot.maxPerRepo ?? DEFAULTS.maxPerRepo);
  };
  const candidate = allDown[0];
  if (candidate && mine.includes(candidate) && !listUnknown) {
    const outage = outages[candidate.id] ?? { since: nowMs, tries: 0 };
    const due = ms(outage.since) + outageOffset(outage.tries ?? 0);
    if (anyResuming || nowMs < due) auto('api-down', { until: iso(due) });
    else if (!startHold.length) action = { do: 'resume', run: candidate, text: API_BACK_TEXT };
    else autoWaits.push(...startHold);
  } else if (candidate) {
    auto('api-down');
  }
  if (!action && !listUnknown && !startHold.length) {
    const ready = resumes.find((item) => !pullsUnknown && (item.run.state === 'ended' ? !slotsFull() : true));
    if (ready) {
      const { needsPulls, ...resume } = ready;
      action = resume;
    } else if (resumes.length) auto(slotsFull() ? 'slots' : 'pulls-unknown');
  } else if (!action && resumes.length) autoWaits.push(...startHold);

  if (action) return action;

  // Start a step (A12, A15).
  if (found?.step && !roadmapHeld) {
    const held = withDependents(roadmap, heldTasks);
    const tasks = found.tasks.filter((tid) => !held.has(tid));
    const tasksNeeded = found.step !== 'release';
    const trouble = [];
    const stepRuns = mine.filter((run) => run.kind === 'step');
    const releasePull = (roadmap.releasePulls ?? []).find((pull) => pull.state === 'OPEN' && (!trunk || pull.baseRefName === trunk));
    const lastEnded = latest(stepRuns.filter((run) => run.state === 'ended'), 'ended_at');
    const lastRelease = latest(releaseRuns.filter((run) => run.state === 'ended'), 'ended_at');

    if (tasksNeeded && !tasks.length) {
      // Everything it would carry is held: the holds say why.
    } else if (stepRuns.some(active) || foreign.some((session) => {
      const ship = session.state === 'ended' ? null : shipStepOf(session.title);
      return ship && roadmap.identity && session.identity === roadmap.identity && ship.slug === roadmap.slug;
    })) {
      auto('ship-running');
    } else if (listUnknown) {
      auto('api-down');
    } else if (pullsUnknown) {
      auto('pulls-unknown');
    } else if (found.step === 'release' && policy === 'never' && lastRelease && releasePull) {
      hold('merge-yours', null, { pr: releasePull.number ?? null });
    } else {
      trouble.push(...startHold);
      if (found.step === 'release' && runs.some((run) => run.path !== roadmap.path && run.kind === 'step' && run.step === 'release' && active(run))) {
        trouble.push(wait('release-busy'));
      }
      if (slotsFull()) trouble.push(wait('slots'));
      // The same step on the same rows that ended once without changing anything is an attempt; the second stops it. A merge
      // of the release pull request after the last release run is new work, not a retry.
      const key = tasks.join(',');
      const same = lastEnded && lastEnded.step === found.step && (lastEnded.task ?? '') === (tasksNeeded ? key : (lastEnded.task ?? ''));
      const mergedSince = found.step === 'release' && releaseMerged.some((pull) => ms(pull.mergedAt) > ms(lastEnded?.ended_at));
      const attempt = same && !mergedSince ? lastEnded.attempt + 1 : 1;
      if (attempt > MAX_ATTEMPTS) hold('failed-twice', null, { run: lastEnded.id });
      else if (!trouble.length) {
        return { do: 'start', step: found.step, tasks: tasksNeeded ? tasks : [], attempt, merge: policy };
      } else autoWaits.push(...trouble);
    }
  }

  // Nothing to do: the user's reasons first, then the ones that lift by themselves (A10).
  const rank = (why) => USER_REASONS.indexOf(why);
  const user = holds.filter((each) => rank(each.why) >= 0).sort((a, b) => rank(a.why) - rank(b.why))[0];
  if (user) {
    const { all, ...rest } = user;
    return wait(user.why, rest);
  }
  const order = (reply) => AUTO_REASONS.indexOf(reply.why);
  const lifted = autoWaits.sort((a, b) => order(a) - order(b))[0];
  return lifted ?? wait('idle');
}
