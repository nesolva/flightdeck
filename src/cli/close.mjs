import { createHash } from 'node:crypto';
import { hasMergedBranch, planClose } from '../cleanup/plan.mjs';
import { closeTarget } from '../cleanup/run.mjs';
import { repoRows } from '../collect/signals.mjs';
import { candidates, cwdIdentity, find } from './_find.mjs';
import { readIndex } from './_index.mjs';
import { CliError, capped, truncate } from './_output.mjs';

const STALE = 'the plan is not the one you were shown: run --dry-run again, and nothing was removed';

// One value for the whole `--merged` list, so a run can be tied to the list a person approved.
const listFingerprint = (targets) => createHash('sha256')
  .update(JSON.stringify(targets.map(({ plan }) => [plan.label, plan.fingerprint]))).digest('hex').slice(0, 32);

const TASK_ID = /^(?:[^:\s]+:)?[A-Z][A-Z0-9]{0,5}-\d+[a-z]?$/;

export const size = (bytes) =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : bytes >= 1024 ** 2 ? `${Math.round(bytes / 1024 ** 2)} MB` : `${Math.round(bytes / 1024)} KB`;

function what(item) {
  if (item.kind === 'session') return `${item.tool} ${item.sessionId.slice(0, 8)}${item.title ? `  ${truncate(item.title, 50)}` : ''}`;
  if (item.kind === 'branch' || item.kind === 'remote') {
    const pr = item.pr ? `  PR #${item.pr.number} ${item.pr.state.toLowerCase()}` : item.reason ? '' : '  merged';
    return `${item.repo} ${item.name}${pr}`;
  }
  const also = item.ignored?.length ? `  (also ignored: ${item.ignored.slice(0, 4).join(', ')}${item.ignored.length > 4 ? ', …' : ''})` : '';
  return `${item.path}${also}`;
}

const sized = (item) => (item.bytes ? `  ${size(item.bytes)}` : '');

function header(plan, result) {
  const total = size(result ? result.freed : plan.bytes);
  if (!plan.items.length) return `nothing to remove for ${plan.label}${plan.kept.length ? `: ${plan.kept.length} kept` : ''}`;
  if (!result) return `close ${plan.label} (dry run): ${plan.items.length} to remove, ${plan.kept.length} kept, ${total}`;
  const done = result.items.filter((i) => i.status === 'done').length;
  return result.ok ? `closed ${plan.label}: ${done} removed, ${total} freed`
    : `close ${plan.label} stopped: ${done} of ${plan.items.length} removed, ${total} freed`;
}

function report(ctx, plan, result) {
  const items = result ? result.items : plan.items;
  if (ctx.values.json) {
    items.forEach((item) => ctx.json({ type: 'item', task: plan.label, action: 'remove', ...item }));
    plan.kept.forEach((item) => ctx.json({ type: 'item', task: plan.label, action: 'keep', ...item }));
    ctx.json({ type: 'close', task: plan.label, dryRun: !result, removing: plan.items.length, kept: plan.kept.length,
      bytes: plan.bytes, freed: result?.freed ?? null, ok: result?.ok ?? null, fingerprint: plan.fingerprint });
    return;
  }
  const lines = [
    ...items.map((i) => `  ${(i.status && i.status !== 'done' ? `${i.status} ` : '') + i.kind.padEnd(9)} ${what(i)}${sized(i)}` +
      (i.error ? `: ${i.error}` : '')),
    ...plan.kept.map((i) => `  keep      ${i.kind} ${what(i)}: ${i.why}`),
  ];
  ctx.print(header(plan, result));
  capped(lines, { all: ctx.values.all, limit: 9, more: `${ctx.typed} --all` }).forEach(ctx.print);
}

function skipped(ctx, plan) {
  if (ctx.values.json) {
    ctx.json({ type: 'close', task: plan.label, dryRun: false, removing: plan.items.length, kept: plan.kept.length,
      bytes: plan.bytes, freed: 0, ok: false, skipped: true, fingerprint: plan.fingerprint });
  } else ctx.print(`not closed ${plan.label}: its plan changed during the run; run --dry-run again`);
}

// The tasks `--merged` closes: a merged pull request and a worktree still there for it, or, with or without one, a
// branch its task file names that is merged into the default branch and still here.
async function mergedTargets(index, context) {
  const found = [];
  for (const roadmap of index.roadmaps) {
    for (const task of roadmap.tasks.filter((t) => t.tid)) {
      const target = { label: `${roadmap.ref}:${task.tid}`, roadmap, task };
      const branchMerged = await hasMergedBranch(target, context);
      if (!branchMerged && !(task.pulls ?? []).some((p) => p.state === 'MERGED')) continue;
      const plan = await planClose(target, context);
      if (branchMerged || [...plan.items, ...plan.kept].some((i) => i.kind === 'worktree')) found.push({ target, plan });
    }
  }
  return found;
}

export default {
  summary: 'remove a finished task\'s worktree, branches and build output, and hide its sessions',
  usage: 'fdeck close <task-id|roadmap:task-id|branch> [--repo <name>] [--dry-run] [--fingerprint <fp>] [--all] [--json]  ·  fdeck close --merged [--yes] [--fingerprint <fp>]',
  options: {
    'dry-run': { type: 'boolean' }, merged: { type: 'boolean' }, yes: { type: 'boolean' }, repo: { type: 'string' },
    fingerprint: { type: 'string' },
  },
  details: [
    'Removes what belongs to the task: its worktrees, its local and origin branches (from its task file\'s Branch:',
    'line and its Result\'s "Branch to integrate" line, its pull requests and its linked sessions), the build output',
    'in those worktrees, and hides its sessions from the board.',
    'It follows the cleanup guards: only repos and worktrees under the roots in config.json (--root never widens',
    'them); never the main checkout, a worktree with changes, one whose commits are on no remote and not in the',
    'default branch, one with no commits of its own yet, one that holds an ignored git repo, a locked one, one with',
    'another worktree inside it, the branch a release merges into, or one an agent is working in; a local branch only when merged into the default branch (a squash',
    'merge counts) or when a merged or closed pull request holds its tip; a remote branch only when its merged pull',
    'request holds exactly its tip, and only with cleanup.deleteRemoteBranch; build output only for buildDirs that',
    'git ignores. Everything else is listed as kept, with the reason. Other ignored files in a worktree (a local .env)',
    'go with it and are named on its line, unless one of them is a git repo: then the worktree stays.',
    'A branch closes in one repo: the one you stand in, or --repo <name>.',
    '--dry-run  list what would go, with sizes, and what stays; changes nothing',
    'A run works the plan out again, does exactly that, stops at the first failing step and reports bytes freed.',
    '--fingerprint <value>  the fingerprint a --dry-run ended with (for --merged, the one for the whole list): when the',
    '       plan worked out now differs, nothing is removed and it exits 1; for --merged, a task whose plan changed during',
    '       the run is skipped with a line saying so, the others go on, and it exits 1',
    '--merged  every task whose pull request merged and whose worktree is still there, and every task with a branch',
    '       from Branch: or "Branch to integrate" that is merged into the default branch and still here (as a local',
    '       branch or a worktree), pull request or not: a dry run unless --yes',
    '--json fields: type "item": task, action (remove, keep), kind (build, worktree, branch, remote, session), repo,',
    '       path, name, branch, sha, bytes, reason and why (keep), status and error (after a run: done, failed,',
    '       not run); then type "close": task, dryRun, removing, kept, bytes, freed, ok, fingerprint; --merged adds',
    '       type "merged": tasks, fingerprint.',
    'Exit 0 done, 1 a step failed, 2 usage or several matches, 3 nothing to remove.',
  ],
  positionals: 1,
  async run(ctx) {
    const [query] = ctx.positionals;
    const { merged, yes } = ctx.values;
    const dryRun = Boolean(ctx.values['dry-run']);
    if (merged ? query : !query) throw new CliError('close needs a task id or a branch, or --merged: see fdeck help close', 2);
    if (yes && !merged) throw new CliError('--yes goes with --merged: fdeck close <task> runs without it', 2);
    const index = await readIndex(ctx);
    const context = { db: index.db, config: index.config, signals: index, env: ctx.env, cwd: ctx.cwd, now: Date.now(),
      log: () => {} };

    const expected = ctx.values.fingerprint;
    if (expected !== undefined && !expected.trim()) throw new CliError('--fingerprint needs the fingerprint a --dry-run ended with', 2);
    let targets;
    let listed = null;
    if (merged) {
      targets = await mergedTargets(index, context);
      if (!targets.length) {
        if (!ctx.values.json) ctx.print('no merged task with a worktree or a branch left');
        return 3;
      }
      listed = listFingerprint(targets);
      if (expected && yes && !dryRun && expected !== listed) throw new CliError(STALE);
    } else if (TASK_ID.test(query)) {
      const found = find(index.roadmaps, query, ctx.cwd);
      if (found.kind !== 'task' || !found.matches.length) throw new CliError(`no task "${query}" in the index`);
      if (found.matches.length > 1) {
        candidates(ctx, query, found, 'close');
        return 2;
      }
      const { roadmap, task } = found.matches[0];
      targets = [{ target: { label: `${roadmap.ref}:${task.tid}`, roadmap, task } }];
    } else {
      const rows = repoRows(index.db);
      const identity = ctx.values.repo ? rows.find((r) => r.name === ctx.values.repo)?.identity : cwdIdentity(ctx.cwd);
      if (!identity) {
        throw new CliError(ctx.values.repo ? `no repo "${ctx.values.repo}" in the index`
          : `a branch closes in one repo: run it inside the repo, or pass --repo <name>`, 2);
      }
      targets = [{ target: { label: query, branch: query, identity } }];
    }

    let code = 3;
    let shown = null;
    for (const { target, plan: planned } of targets) {
      if (dryRun || (merged && !yes)) {
        const plan = planned ?? (await planClose(target, context));
        report(ctx, plan);
        shown = plan.fingerprint;
        if (plan.items.length) code = 0;
        continue;
      }
      const { changed, plan, result } = await closeTarget(target, context, expected ? { expect: planned?.fingerprint ?? expected } : {});
      if (changed && !planned) throw new CliError(STALE);
      if (changed) {
        // The list was approved as a whole and still holds; this one task no longer is what it showed.
        skipped(ctx, plan);
        code = 1;
        continue;
      }
      report(ctx, plan, plan.items.length ? result : undefined);
      if (!result.ok) code = 1;
      else if (plan.items.length && code !== 1) code = 0;
    }
    // What a run is given to remove only this: the one for a task is in its plan, the one for the list is here.
    if (dryRun || (merged && !yes)) {
      const fingerprint = listed ?? shown;
      if (listed && ctx.values.json) ctx.json({ type: 'merged', tasks: targets.length, fingerprint });
      else if (!ctx.values.json) ctx.print(`fingerprint ${fingerprint}`);
    }
    return code;
  },
};
