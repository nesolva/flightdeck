// The repo screen's branches and worktrees: each with its task, live session, pull request and disk. Git is asked
// through `readRepos` (argument arrays, the indexed path only); disk sizes come from `fdeck disk`'s cache and are
// never measured here, since a measure can take seconds.
import path from 'node:path';
import { peek } from '../collect/cache.mjs';
import { forgottenBranches, readRepos } from '../collect/git.mjs';
import { repoRows } from '../collect/signals.mjs';
import { isWithin } from '../index/paths.mjs';
import { publicSession, taskKey } from './views.mjs';
import { HttpError } from './server.mjs';

const ROWS = 40;
const publicPull = ({ identity, body, ...pull }) => pull;
const newestOpenFirst = (a, b) =>
  (b.state === 'OPEN') - (a.state === 'OPEN') || String(b.updatedAt).localeCompare(String(a.updatedAt));

// `name`: a repo folder name as the board shows it. Several checkouts of one repo are one repository.
export async function repoView(name, { db, config, env, now, signals }) {
  const rows = repoRows(db).filter((row) => row.name === name);
  if (!rows.length) throw new HttpError(404, 'not found');
  // Checkouts of one repo share a project; the main checkout's row is the one the index placed.
  const project = (rows.find((row) => row.main) ?? rows[0]).project ?? null;
  const [repo] = await readRepos(rows, { env });
  if (!repo) return { name, project, head: null, branches: [], more: 0, buildBytes: 0 };
  const pulls = (signals.pulls.get(repo.identity)?.pulls ?? []).slice().sort(newestOpenFirst);
  const sessions = signals.sessions.filter((s) => s.state !== 'ended');
  const forgotten = await forgottenBranches(repo, { data: signals.pulls.get(repo.identity), sessions, now, staleDays: config.staleDays });
  const tasks = signals.roadmaps.flatMap((roadmap) => roadmap.tasks
    .filter((task) => task.detail?.branch)
    .map((task) => ({ branch: task.detail.branch, id: taskKey(roadmap, task), tid: task.tid, title: task.title })));
  const names = [...new Set([...repo.worktrees.filter((w) => !w.prunable && w.branch).map((w) => w.branch), ...repo.branches.map((b) => b.name)])];
  const items = names.map((branch) => {
    const worktree = repo.worktrees.find((w) => w.branch === branch && !w.prunable) ?? null;
    const session = sessions.find((s) => (s.repo === repo.name && s.branch === branch)
      || (worktree && !worktree.main && s.cwd && isWithin(worktree.path, s.cwd))) ?? null;
    const linked = session?.roadmap && session.task
      ? signals.roadmaps.find((r) => r.path === session.roadmap.path)?.tasks.find((t) => t.ord === session.task.ord) : null;
    const task = tasks.find((t) => t.branch === branch)
      ?? (linked ? { id: taskKey(signals.roadmaps.find((r) => r.path === session.roadmap.path), linked), tid: linked.tid, title: linked.title } : null);
    const disk = worktree ? peek(db, `disk:${worktree.path}`)?.value ?? null : null;
    const lost = forgotten.find((f) => f.branch === branch);
    return {
      branch,
      main: Boolean(worktree?.main),
      worktree: worktree && !worktree.main ? path.basename(worktree.path) : null,
      task: task ? { id: task.id, tid: task.tid, title: task.title } : null,
      session: session ? publicSession(session) : null,
      pr: (({ number, state, url } = {}) => (number ? { number, state, url } : null))(pulls.find((p) => p.headRefName === branch)),
      forgotten: lost?.why ?? null,
      lastCommit: repo.branches.find((b) => b.name === branch)?.committed ?? null,
      bytes: disk?.bytes ?? null,
      buildBytes: disk?.buildBytes ?? null,
    };
  });
  // What needs a look first: the main checkout, live work, then what was left behind, then the rest.
  const rank = (b) => (b.main ? 0 : b.session || b.task || b.pr?.state === 'OPEN' ? 1 : b.forgotten ? 2 : 3);
  items.sort((a, b) => rank(a) - rank(b) || (b.lastCommit ?? 0) - (a.lastCommit ?? 0));
  const main = repo.worktrees.find((w) => w.main);
  return {
    name,
    project,
    head: main?.branch ? { branch: main.branch, sha: (main.head ?? '').slice(0, 7) } : null,
    branches: items.slice(0, ROWS),
    more: Math.max(0, items.length - ROWS),
    buildBytes: items.reduce((sum, b) => sum + (b.buildBytes ?? 0), 0),
    pulls: pulls.filter((p) => p.state === 'OPEN').map(publicPull).length,
  };
}
