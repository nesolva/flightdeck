import fs from 'node:fs';
import { candidates, find } from './_find.mjs';
import { readIndex } from './_index.mjs';
import { taskRepos } from '../collect/gh.mjs';
import { CliError } from './_output.mjs';

const SECTIONS = new URL('./show/', import.meta.url);

const moved = (file, mtime) => {
  try {
    return fs.statSync(file).mtimeMs !== mtime;
  } catch (error) {
    // Gone. Any other failure to `stat` says nothing about the file.
    return error.code === 'ENOENT' || error.code === 'ENOTDIR';
  }
};

// Whether the roadmap, or a task file of these rows, is no longer what was indexed. `show` only says so: it reads and
// scans nothing. Compared as `reindex` compares them. An mtime of 0 marks a roadmap `reindex` could not read: running
// it again may well change nothing, and the roadmap already shows as unparsed.
const isIndexOld = (roadmap, tasks) =>
  !roadmap.own && roadmap.mtime !== 0 &&
  (moved(roadmap.path, roadmap.mtime) || tasks.some((task) => task.file && moved(task.file, task.file_mtime)));

// One file per source in `show/`, run in file-name order. Each may export `roadmap(ctx)` and `task(ctx)`,
// returning `{ lines, data, rows }`: `data` joins the first JSON object, `rows` are further objects.
async function loadSections() {
  const names = fs.readdirSync(SECTIONS).filter((name) => name.endsWith('.mjs')).sort();
  return Promise.all(names.map(async (name) => (await import(new URL(name, SECTIONS))).default));
}

export default {
  summary: 'one roadmap or one task in full',
  usage: 'fdeck show <roadmap|task-id|roadmap:task-id> [--all] [--json] [--root <dir>]',
  details: [
    '<roadmap> is its repo/folder ref, its folder name, its repo, or a path.',
    'A task id found in several roadmaps narrows to the current repo, then to unfinished roadmaps.',
    '--all  every item of every list, with no text shortened. A roadmap lists its rows under their phases, each phase',
    '       with its release lines (what has no phase goes first). A row that is not merged adds its depends, PRs and',
    '       note on the same line; a merged one is only id, status and title.',
    'Without --all a roadmap lists open rows first (not merged, dropped or cancelled), in at most 10 lines. When rows',
    'are left out, the last line says how many, and how many of them are open if any is.',
    'When the roadmap, or the task file of a row shown, changed or is gone since it was indexed, one line on stderr says',
    'to run fdeck reindex. The output is still what the index holds, and the exit code does not change.',
    '--json never shortened. A task is one object: type, ref, state, id, title, status, rawStatus, phase, repo,',
    '       depends, prs, note, conflict ("merged" or "open" when the row contradicts its pull request, else null),',
    '       file, branch, baseBranch, gate, reviewTier, goal, criteria, result, sessions (the',
    '       objects of `fdeck sessions --json`), pulls (number, state, checks { passed, pending, failing }, ...),',
    '       localci (id, suite, kind, state, scope, seconds, tests, passed, failed, reason, failure; "unknown" without',
    '       localci).',
    '       A roadmap is one object (type, ref, state, repo, project, title, goal, plan, path, error, total, merged,',
    '       inProgress, releases, questions, next, updatedAt) followed by one object of type "task-row" per task: type, ref,',
    '       id, title, status, rawStatus, phase, repo, depends, prs, note, conflict.',
    '       next is { step, tasks, why, command } or null: see fdeck help roadmaps. In text it is a line before the rows,',
    '       outside their ten lines: `next: dispatch T-02, T-03 · <command>` or `next: none (<reason>)`.',
    '       Several matches are objects of type "candidate": ref, path, state, id, title, status.',
    'Exit 1 when nothing matches, 2 when several do.',
  ],
  positionals: 1,
  async run(ctx) {
    const [query] = ctx.positionals;
    if (!query) throw new CliError('show needs a roadmap or a task id: see fdeck help show', 2);
    const index = await readIndex(ctx, { quiet: true });
    const found = find(index.roadmaps, query, ctx.cwd);
    if (!found.matches.length) throw new CliError(`no roadmap or task "${query}" in the index`);
    if (found.matches.length > 1) {
      candidates(ctx, query, found, 'show');
      return 2;
    }
    const context = { ...index, ...found.matches[0], env: ctx.env, all: Boolean(ctx.values.all), more: `${ctx.typed} --all` };
    const parts = [];
    for (const section of await loadSections()) {
      if (section[found.kind]) parts.push(await section[found.kind](context));
    }
    const { roadmap, task } = found.matches[0];
    // Only the repos this roadmap or task prints: the other repos' gh warnings are not its business.
    const printed = (task ? [task] : roadmap.tasks).flatMap((each) => taskRepos(each, roadmap, index.repos));
    index.warningsFor([roadmap.identity, ...printed.map((repo) => repo.identity)]).forEach(ctx.warn);
    const rows = task ? [task] : ctx.values.json ? roadmap.tasks : parts.flatMap((part) => part.shown ?? []);
    if (isIndexOld(roadmap, rows)) ctx.warn(`the index of ${roadmap.ref} is out of date: run fdeck reindex`);
    if (ctx.values.json) {
      ctx.json(Object.assign({}, ...parts.map((part) => part.data)));
      parts.flatMap((part) => part.rows ?? []).forEach((row) => ctx.json(row));
    } else {
      parts.flatMap((part) => part.lines).forEach(ctx.print);
    }
    return 0;
  },
};
