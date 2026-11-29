import fs from 'node:fs';
import { candidates, find } from './_find.mjs';
import { readIndex } from './_index.mjs';
import { CliError } from './_output.mjs';

const SECTIONS = new URL('./show/', import.meta.url);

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
    '--all  nothing shortened',
    '--json never shortened. A task is one object: type, ref, state, id, title, status, rawStatus, phase, repo,',
    '       depends, prs, note, file, branch, baseBranch, gate, reviewTier, goal, criteria, result, sessions (the',
    '       objects of `fdeck sessions --json`), pulls (number, state, checks { passed, pending, failing }, ...),',
    '       localci (id, suite, kind, state, scope, seconds, tests, passed, failed, reason, failure; "unknown" without',
    '       localci).',
    '       A roadmap is one object (type, ref, state, repo, project, title, goal, plan, path, error, total, merged,',
    '       inProgress, releases, questions, updatedAt) followed by one object of type "task-row" per task.',
    '       Several matches are objects of type "candidate": ref, path, state, id, title, status.',
    'Exit 1 when nothing matches, 2 when several do.',
  ],
  positionals: 1,
  async run(ctx) {
    const [query] = ctx.positionals;
    if (!query) throw new CliError('show needs a roadmap or a task id: see fdeck help show', 2);
    const index = await readIndex(ctx);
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
    if (ctx.values.json) {
      ctx.json(Object.assign({}, ...parts.map((part) => part.data)));
      parts.flatMap((part) => part.rows ?? []).forEach((row) => ctx.json(row));
    } else {
      parts.flatMap((part) => part.lines).forEach(ctx.print);
    }
    return 0;
  },
};
