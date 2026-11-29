// The task's pull requests with their checks, and the last localci run of its branch.
import { branchCommits } from '../../collect/git.mjs';
import { taskRepos } from '../../collect/gh.mjs';
import { firstFailure, matchRuns } from '../../collect/localci.mjs';
import { truncate } from '../_output.mjs';

const REVIEW = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes requested', REVIEW_REQUIRED: 'review required' };

function pullLine(pull) {
  if (pull.state === 'UNKNOWN') return `PR #${pull.number} unknown`;
  const { passed, failing, pending } = pull.checks;
  const checks = [
    failing.length && `${failing.length} failing: ${truncate(failing.join(', '), 60)}`,
    pending && `${pending} pending`,
    passed && `${passed} passed`,
  ].filter(Boolean);
  return [
    `PR #${pull.number} ${pull.state.toLowerCase()}${pull.isDraft ? ' (draft)' : ''}`,
    `checks: ${checks.join(', ') || 'none'}`,
    REVIEW[pull.reviewDecision] && `review: ${REVIEW[pull.reviewDecision]}`,
  ].filter(Boolean).join(' · ');
}

// The newest run on any of the task's branches, in any of its repos.
async function lastRun({ task, roadmap, repos, localci, env }) {
  const matches = [];
  for (const repo of taskRepos(task, roadmap, repos)) {
    const heads = task.pulls.filter((p) => p.identity === repo.identity).map((p) => p.headRefName);
    for (const branch of new Set([task.detail?.branch, ...heads].filter(Boolean))) {
      const { shas } = await branchCommits(repo.path, branch, { env });
      matches.push(...matchRuns(localci.runs, { slug: repo.slug, branch, shas }));
    }
  }
  return matches.sort((a, b) => b.run.created - a.run.created)[0]?.run ?? null;
}

function duration(each) {
  if (!each.started || !each.finished) return null;
  const seconds = Math.round((each.finished - each.started) / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`;
}

export default {
  async task(ctx) {
    const { db, config, env, task, localci } = ctx;
    const lines = task.pulls.map(pullLine);
    if (!lines.length) lines.push(task.prKnown ? 'PR none found' : 'PR unknown');
    const pulls = task.pulls.map(({ identity, body, ...pull }) => pull);
    if (!localci.runs) return { lines: [...lines, 'localci unknown'], data: { pulls, localci: 'unknown' } };

    const found = await lastRun(ctx);
    if (!found) return { lines: [...lines, 'localci: no run for its branch'], data: { pulls, localci: null } };
    // Only `--affected` is stored: a run of hand-picked specs reads as full.
    const scope = found.affected ? 'affected' : 'full';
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
    const seconds = found.started && found.finished ? Math.round((found.finished - found.started) / 1000) : null;
    return {
      lines,
      data: {
        pulls,
        localci: {
          id: found.id, suite: found.suite, kind: found.kind, state: found.state, scope, seconds,
          tests: found.tests ?? null, passed: found.passed ?? null, failed: found.failed ?? null,
          reason: found.reason ?? null, failure,
        },
      },
    };
  },
};
