import { listPins } from '../index/snoozes.mjs';
import { readIndex } from './_index.mjs';
import { needsLine, needsList } from './_needs.mjs';
import { capped } from './_output.mjs';

export default {
  summary: 'what is waiting on you, most urgent first',
  usage: 'fdeck waiting [--focus] [--all] [--json] [--root <dir>]',
  options: { focus: { type: 'boolean' } },
  details: [
    'In order: sessions asking for permission or a reply; task rows that need you, asked changes or are blocked;',
    'tasks ready to integrate; failing checks on open task or release pull requests; open questions.',
    '--json fields: type "needs-you", priority (1-5), kind (session, task, ready, check, question), ref, id, status,',
    '       title; plus tool and sessionId (session), pr (ready, check), checks (check), count (question).',
    'Snoozed items are left out until they wake (fdeck snoozed). --focus  only what you pinned (fdeck pin).',
    'A tool that cannot be read (gh, localci) is one line on stderr. Exit 3 when nothing is waiting.',
  ],
  async run(ctx) {
    const { db, roadmaps, sessions, roots } = await readIndex(ctx);
    const items = needsList(roadmaps, sessions, roots, ctx.values.focus ? listPins(db) : null);
    if (ctx.values.json) items.forEach((item) => ctx.json({ type: 'needs-you', ...item }));
    else if (!items.length) ctx.print('nothing is waiting on you');
    else capped(items.map(needsLine), { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    return items.length ? 0 : 3;
  },
};
