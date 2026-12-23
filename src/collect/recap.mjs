// What was done in the last days, in numbers: for `fdeck recap` and the card to share. Roadmaps, tasks and results come
// from the index, lines of code from git and tokens from what the tools keep. What cannot be known is null, never zero.
import { repoRows } from './signals.mjs';
import { defaultRefs, git } from './git.mjs';
import { pool } from './run.mjs';
import { createUsage } from './usage.mjs';

export const PERIODS = { week: 7, month: 30 };
const PARALLEL = 8;
const FINISHED = new Set(['done', 'merged', 'integrated']);
// Written by a tool, not by whoever did the work.
const NOT_WRITTEN = ['package-lock.json', 'pnpm-lock.yaml', 'npm-shrinkwrap.json', 'go.sum', '*.lock', '*.lockb', '*.min.js', '*.min.css', '*.map', 'node_modules/**', 'vendor/**', 'dist/**']
  .map((each) => `:(exclude,glob)**/${each}`);

// The first moment of the day `days - 1` days ago, so that today counts as one of them.
function startOf(now, days) {
  const day = new Date(now);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - (days - 1)).getTime();
}
const dayOf = (at) => new Date(at).toDateString();

// When a task was finished, or null when nothing says it: an own one keeps it, one read from a file has its pull requests.
function finishedAt(task) {
  if (!FINISHED.has(task.status)) return null;
  if (task.finishedAt) return task.finishedAt;
  const merged = (task.pulls ?? []).map((pull) => Date.parse(pull.mergedAt)).filter(Boolean);
  return merged.length ? Math.max(...merged) : null;
}

// The lines this user's commits added to a repo's default branch: what is on a branch counts once, when it arrives. Null
// when git cannot say. `[{ sha, at, added, removed }]`.
async function commitsOf(dir, { from, to, env }) {
  const asked = (key) => git(dir, ['config', '--get', key], { env }).then(({ out }) => out.trim());
  const [email, person, refs] = await Promise.all([asked('user.email'), asked('user.name'), defaultRefs(dir, { env })]);
  const authors = [email && `<${email}>`, person && `${person} <`].filter(Boolean).map((each) => `--author=${each}`);
  if (!authors.length || !refs.length) return null;
  const { ok, out } = await git(dir, ['log', ...refs, '--no-merges', '--fixed-strings', ...authors, `--since=${new Date(from).toISOString()}`, `--until=${new Date(to).toISOString()}`,
    '--format=%x00%H %ct', '--numstat', '--no-renames', '--', '.', ...NOT_WRITTEN], { env, timeout: 30_000 });
  if (!ok) return null;
  return out.split('\0').slice(1).map((block) => {
    const [head, ...files] = block.split('\n');
    const [sha, at] = head.split(' ');
    const commit = { sha, at: Number(at) * 1000, added: 0, removed: 0 };
    for (const line of files) {
      // A binary file says `-`.
      const [, added, removed] = /^(\d+)\t(\d+)\t/.exec(line) ?? [];
      commit.added += Number(added ?? 0);
      commit.removed += Number(removed ?? 0);
    }
    return commit;
  });
}

const sum = (list, key) => list.reduce((total, each) => total + each[key], 0);

export function createRecap() {
  const usage = createUsage();
  // `roadmaps`: as the collectors left them, with their pull requests.
  return async function recap({ db, roadmaps, period, env, now }) {
    const from = startOf(now, PERIODS[period]);
    const within = (at) => at !== null && at >= from && at <= now;
    const live = roadmaps.filter((roadmap) => !roadmap.replaced);
    const tasks = live.flatMap((roadmap) => roadmap.tasks.map((task) => ({ roadmap, at: finishedAt(task) })).filter(({ at }) => within(at)));
    const finished = live.filter((roadmap) => roadmap.state === 'done' && within(Math.max(0, ...roadmap.tasks.map((task) => finishedAt(task) ?? 0))));

    // One checkout for each repo, and the folders of own roadmaps that are in no root.
    const checkouts = new Map(repoRows(db).sort((a, b) => a.main - b.main).map((row) => [row.identity, { dir: row.path, project: row.project ?? row.name }]));
    for (const roadmap of live) if (roadmap.own && !checkouts.has(roadmap.identity)) checkouts.set(roadmap.identity ?? roadmap.dir, { dir: roadmap.dir, project: roadmap.project });
    const [read, used] = await Promise.all([
      pool([...checkouts.values()], PARALLEL, async ({ dir, project }) => (await commitsOf(dir, { from, to: now, env }))?.map((commit) => ({ ...commit, project })) ?? null),
      usage({ env, from, to: now }),
    ]);
    const known = read.filter(Boolean);
    const commits = [...new Map(known.flat().map((commit) => [commit.sha, commit])).values()];

    const tools = Object.entries(used).filter(([, list]) => list);
    const spent = tools.flatMap(([, list]) => list);
    const models = [...Map.groupBy(spent.filter((each) => each.model), (each) => each.model)].map(([name, list]) => ({ name, tokens: sum(list, 'tokens') }));
    const byTool = tools.map(([tool, list]) => [tool, sum(list, 'tokens')]).filter(([, tokens]) => tokens);
    const worked = Map.groupBy([...tasks.map(({ roadmap }) => roadmap.project), ...commits.map((commit) => commit.project)].filter(Boolean), (name) => name);
    return {
      period, from: new Date(from).toISOString(), to: new Date(now).toISOString(),
      roadmaps: finished.length, tasks: tasks.length,
      results: db.prepare('SELECT count(DISTINCT roadmap || char(0) || coalesce(tid, \'\') || char(0) || name) AS n FROM results WHERE at BETWEEN ? AND ?').get(from, now).n,
      lines: known.length ? { added: sum(commits, 'added'), removed: sum(commits, 'removed'), commits: commits.length } : null,
      tokens: tools.length ? { total: sum(spent, 'tokens'), ...Object.fromEntries(byTool), models: models.filter((each) => each.tokens).sort((a, b) => b.tokens - a.tokens) } : null,
      days: { active: new Set([...tasks, ...commits, ...spent].map(({ at }) => dayOf(at))).size, total: PERIODS[period] },
      agents: byTool.sort((a, b) => b[1] - a[1]).map(([tool]) => tool),
      projects: [...worked].sort((a, b) => b[1].length - a[1].length).map(([name]) => name),
      finished: finished.map((roadmap) => ({ title: roadmap.title, project: roadmap.project })),
    };
  };
}
