import { PERIODS, createRecap } from '../collect/recap.mjs';
import { readIndex } from './_index.mjs';
import { CliError } from './_output.mjs';

const count = (n) => n.toLocaleString('en-US');

export default {
  summary: 'the last 7 or 30 days in numbers: roadmaps, tasks, results, lines of code and tokens',
  usage: 'fdeck recap [week|month] [--json]',
  options: {},
  details: [
    'Counted on this computer when you ask, and sent nowhere. The app draws it as a card to share: Share my week.',
    'lines: what your commits (git user.email or user.name) added to the default branch of each repo Flightdeck knows,',
    'without lock files, minified files, dist or vendor. tokens: what Claude Code and Codex sent, stored and answered, from',
    'the transcripts they keep here; reading again what was already stored is not counted.',
    '--json fields: type "recap", period, from, to, roadmaps, tasks, results, lines { added, removed, commits }, tokens { total,',
    'claude, codex, models }, days { active, total }, agents, projects, finished. lines or tokens is null when it cannot be known.',
  ],
  positionals: 1,
  async run(ctx) {
    const period = ctx.positionals[0] ?? 'week';
    if (!Object.hasOwn(PERIODS, period)) throw new CliError(`recap is of a ${Object.keys(PERIODS).join(' or a ')}`, 2);
    const { db, roadmaps, now } = await readIndex(ctx);
    const found = await createRecap()({ db, roadmaps, period, env: ctx.env, now });
    if (ctx.values.json) {
      ctx.json({ type: 'recap', ...found });
      return 0;
    }
    const { lines, tokens, days } = found;
    ctx.print(`last ${days.total} days, ${days.active} with work`);
    ctx.print(`roadmaps finished  ${found.roadmaps}`);
    ctx.print(`tasks finished     ${found.tasks}`);
    ctx.print(`results made       ${found.results}`);
    ctx.print(`lines of code      ${lines ? `+${count(lines.added)} -${count(lines.removed)} in ${count(lines.commits)} commits` : 'unknown'}`);
    ctx.print(`tokens             ${tokens ? count(tokens.total) : 'unknown'}${tokens?.models.length ? `  ${tokens.models.slice(0, 3).map((each) => `${each.name} ${count(each.tokens)}`).join(', ')}` : ''}`);
    return 0;
  },
};
