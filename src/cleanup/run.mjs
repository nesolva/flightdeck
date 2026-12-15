// Closing: the plan is worked out again and done as listed, step by step, stopping at the first step that fails.
// Each step checks once more, right before it acts, that its target is still what the plan saw.
import fs from 'node:fs/promises';
import path from 'node:path';
import { git } from '../collect/git.mjs';
import { run } from '../collect/run.mjs';
import { isWithin } from '../index/paths.mjs';
import { closeSession } from './closed.mjs';
import { SLOW_MS, realPath, refSha } from './guards.mjs';
import { planClose } from './plan.mjs';

const PUSH_MS = 60_000;

async function removeBuild(item, env) {
  const stat = await fs.lstat(item.path);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('it is no longer a folder');
  const [real, worktree] = [realPath(item.path), realPath(item.worktree)];
  if (!real || !worktree || real === worktree || !isWithin(worktree, real)) throw new Error('it is no longer inside its worktree');
  const rel = path.relative(worktree, real);
  if (!(await git(worktree, ['check-ignore', '-q', `${rel}/`], { env })).ok) throw new Error('git no longer ignores it');
  // A worktree of the repo inside it is not build output, whatever the plan said.
  const trees = await git(worktree, ['worktree', 'list', '--porcelain'], { env });
  if (!trees.ok) throw new Error('git could not list the worktrees');
  const held = trees.out.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => realPath(l.slice(9)) ?? l.slice(9));
  if (held.some((other) => other !== worktree && isWithin(real, other))) throw new Error('another worktree is inside it');
  await fs.rm(real, { recursive: true });
}

async function removeWorktree(item, env) {
  // Never --force: git refuses a worktree that has changes, and that refusal stands.
  const removed = await git(item.mainPath, ['worktree', 'remove', item.path], { env, timeout: SLOW_MS });
  if (!removed.ok) throw new Error('git worktree remove refused');
}

async function deleteBranch(item, env) {
  const ref = `refs/heads/${item.name}`;
  if ((await refSha(item.path, ref, env)) !== item.sha) throw new Error('the branch moved after the plan');
  // `update-ref -d` does not look at worktrees, as `branch -D` does: a branch some worktree has checked out stays.
  const trees = await git(item.path, ['worktree', 'list', '--porcelain'], { env });
  if (!trees.ok || trees.out.split('\n').includes(`branch ${ref}`)) throw new Error('the branch is checked out');
  // Only while it still points where the plan saw it: a commit made since is not dropped.
  const deleted = await git(item.path, ['update-ref', '-d', ref, item.sha], { env });
  if (!deleted.ok) throw new Error('the branch moved after the plan');
}

async function deleteRemote(item, env) {
  const ref = `refs/heads/${item.branch}`;
  const quiet = { ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' };
  // Already deleted there (GitHub can do it on merge): only the local copy is left to drop.
  const there = await run('git', ['ls-remote', '--exit-code', 'origin', ref], { cwd: item.path, timeout: PUSH_MS, env: quiet });
  if (there.code === 2) {
    if ((await git(item.path, ['update-ref', '-d', `refs/remotes/${item.name}`, item.sha], { env })).ok) return;
    throw new Error('could not drop the local copy of the remote branch');
  }
  if (there.code !== 0) throw new Error('origin did not answer');
  if (there.stdout.split('\t')[0] !== item.sha) throw new Error('the branch moved on origin after the plan');
  // No hooks: the repo's own pre-push would run its code from here. The lease: origin deletes it only while it still points where the merged pull request left it.
  const pushed = await run('git', ['push', '--no-verify', '--porcelain', `--force-with-lease=${ref}:${item.sha}`, 'origin', `:${ref}`], {
    cwd: item.path, timeout: PUSH_MS, env: quiet,
  });
  if (pushed.code !== 0) throw new Error('git push --delete failed');
}

async function step(item, { db, env, now, label }) {
  if (item.kind === 'build') return removeBuild(item, env);
  if (item.kind === 'worktree') return removeWorktree(item, env);
  if (item.kind === 'branch') return deleteBranch(item, env);
  if (item.kind === 'remote') return deleteRemote(item, env);
  if (item.kind === 'session') return closeSession(db, item, label, now);
  throw new Error(`unknown step ${item.kind}`);
}

// One close at a time in a process: the server could get two.
let queue = Promise.resolve();
const exclusive = (work) => {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
};

// Does `plan`. Returns each item with `status` (done, failed, not run) and the bytes the done ones freed.
export async function runPlan(plan, { db, env = process.env, now = Date.now(), log = () => {} }) {
  const results = [];
  let failed = false;
  for (const item of plan.items) {
    if (failed) {
      results.push({ ...item, status: 'not run' });
      continue;
    }
    try {
      await step(item, { db, env, now, label: plan.label });
      results.push({ ...item, status: 'done' });
    } catch (error) {
      failed = true;
      // A message from fs can carry a path: only its code goes further.
      results.push({ ...item, status: 'failed', error: error.code ? `${item.kind} failed (${error.code})` : error.message });
    }
  }
  // What `fdeck disk` measured of a worktree is wrong once the worktree, or the build output in it, is gone.
  const changed = new Set(results.filter((r) => r.status === 'done' && (r.kind === 'worktree' || r.kind === 'build'))
    .map((r) => `disk:${r.kind === 'build' ? r.worktree : r.path}`));
  changed.forEach((key) => db.prepare('DELETE FROM cache WHERE key = ?').run(key));
  const freed = results.filter((r) => r.status === 'done').reduce((sum, r) => sum + r.bytes, 0);
  const count = (status) => results.filter((r) => r.status === status).length;
  log(`close ${plan.label}: ${count('done')} done, ${count('failed')} failed, ${count('not run')} not run, ${freed} bytes freed`);
  return { items: results, freed, ok: !failed };
}

// Works the plan out again and does it. With `expect` (the fingerprint a dry run showed), a plan that changed since
// is not run: `{ changed: true, plan }` comes back instead.
export function closeTarget(target, context, { expect } = {}) {
  return exclusive(async () => {
    const plan = await planClose(target, context);
    if (expect !== undefined && expect !== plan.fingerprint) return { changed: true, plan };
    return { changed: false, plan, result: await runPlan(plan, context) };
  });
}
