// The task's pull requests with their checks, and the last localci run of its branch.
import { firstFailure } from '../../collect/localci.mjs';
import { runScope, runSeconds, taskRuns } from '../../collect/task-runs.mjs';
import { truncate } from '../_output.mjs';
import { localTime } from '../_time.mjs';

const REVIEW = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes requested', REVIEW_REQUIRED: 'review required' };

// The checks of a pull request that is no longer open are history: none is listed.
function checksText({ passed, failing, pending, notStarted = [] }) {
  const parts = [
    failing.length && `${failing.length} failing: ${truncate(failing.join(', '), 60)}`,
    notStarted.length && `${notStarted.length} never started: ${truncate(notStarted.join(', '), 60)}`,
    pending && `${pending} pending`,
    passed && `${passed} passed`,
  ].filter(Boolean);
  return `checks: ${parts.join(', ') || 'none'}`;
}

// `asOf` marks what gh said before it started to fail.
function pullLine(pull) {
  if (pull.state === 'UNKNOWN') return `PR #${pull.number} unknown`;
  return [
    `PR #${pull.number} ${pull.state.toLowerCase()}${pull.isDraft ? ' (draft)' : ''}`,
    pull.state === 'OPEN' && checksText(pull.checks),
    REVIEW[pull.reviewDecision] && `review: ${REVIEW[pull.reviewDecision]}`,
    pull.asOf && `as of ${localTime(pull.asOf)}`,
  ].filter(Boolean).join(' · ');
}

const published = ({ identity, body, viaSession, ...pull }) => pull;

function duration(each) {
  const seconds = runSeconds(each);
  if (seconds === null) return null;
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`;
}

export default {
  async task(ctx) {
    const { db, config, env, roadmap, task, localci } = ctx;
    // A task made in Flightdeck may be about anything: that it has no pull request or test run says nothing.
    const quiet = roadmap.own;
    const lines = task.pulls.map(pullLine);
    if (!lines.length && !quiet) lines.push(task.prKnown ? 'PR none found' : 'PR unknown');
    lines.push(...task.stalePulls.map(pullLine));
    const data = { pulls: task.pulls.map(published), stalePulls: task.stalePulls.map(published) };
    if (!localci.runs) return { lines: quiet ? lines : [...lines, 'localci unknown'], data: { ...data, localci: 'unknown' } };

    const [found] = await taskRuns(ctx);
    if (!found) return { lines: quiet ? lines : [...lines, 'localci: no run for its branch'], data: { ...data, localci: null } };
    const scope = runScope(found);
    const failed = found.state === 'failed';
    const failure = failed ? await firstFailure(db, config, found.id, { env }) : null;
    const counts = found.tests ? `${found.passed} passed, ${found.failed} failed` : null;
    lines.push(
      [`localci ${found.suite} ${found.state}${found.infra ? ' (infrastructure)' : ''}`, scope, found.kind, duration(found), counts]
        .filter(Boolean).join(' · '),
    );
    if (failure) {
      const at = failure.file ? ` (${failure.file}${failure.line ? `:${failure.line}` : ''})` : '';
      lines.push(`  first failure: ${truncate(failure.title, 70)}${at}: ${truncate(failure.message, 100)}`);
    } else if (failed && found.reason) {
      lines.push(`  reason: ${truncate(found.reason, 120)}`);
    }
    const seconds = runSeconds(found);
    return {
      lines,
      data: {
        ...data,
        localci: {
          id: found.id, suite: found.suite, kind: found.kind, state: found.state, scope, seconds,
          tests: found.tests ?? null, passed: found.passed ?? null, failed: found.failed ?? null,
          reason: found.reason ?? null, failure,
        },
      },
    };
  },
};
