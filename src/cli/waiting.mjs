import { readIndex } from './_index.mjs';
import { needsLine, needsList } from './_needs.mjs';
import { capped } from './_output.mjs';

export default {
  summary: 'what is waiting on you, most urgent first',
  usage: 'fdeck waiting [--all] [--json] [--root <dir>]',
  details: [
    'In order: sessions asking for permission or a reply; task rows that need you, asked changes or are blocked;',
    'tasks ready to integrate; failing checks on open task or release pull requests; open questions.',
    '--json fields: type "needs-you", priority (1-5), kind (session, task, ready, check, question), ref, id, status,',
    '       title; plus tool (session), pr (ready, check), checks (check), count (question).',
    'A tool that cannot be read (gh, localci) is one line on stderr. Exit 3 when nothing is waiting.',
  ],
  async run(ctx) {
    const { roadmaps, sessions } = await readIndex(ctx);
    const items = needsList(roadmaps, sessions);
    if (ctx.values.json) items.forEach((item) => ctx.json({ type: 'needs-you', ...item }));
    else if (!items.length) ctx.print('nothing is waiting on you');
    else capped(items.map(needsLine), { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    return items.length ? 0 : 3;
  },
};
