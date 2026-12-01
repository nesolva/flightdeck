import { listPins } from '../index/snoozes.mjs';
import { readIndex } from './_index.mjs';
import { needsLine, needsList, questionLine, questionList } from './_needs.mjs';
import { capped } from './_output.mjs';

export default {
  summary: 'what is waiting on you, most urgent first',
  usage: 'fdeck waiting [--questions] [--focus] [--all] [--json] [--root <dir>]',
  options: { focus: { type: 'boolean' }, questions: { type: 'boolean' } },
  details: [
    'In order: sessions asking for permission or a reply; task rows that need you, asked changes or are blocked;',
    'tasks ready to integrate; failing checks on open task or release pull requests. A ready one has no failing',
    'check; a row blocked only on other open rows of its roadmap, with no gate, is not listed.',
    '--json fields: type "needs-you", priority (1-4), kind (session, task, ready, check), ref, id, status, title;',
    '       plus tool and sessionId (session), pr (ready, check), checks (check), conflict (task, ready, check).',
    'conflict: "merged" or "open" when the row contradicts its pull request, else null; "(PR merged)" in text.',
    '--questions  the open questions instead, one line per unfinished roadmap: they are not waits and are in no',
    '       other list. --json fields: type "question", ref, count, title (the first one). Exit 3 when there are none.',
    'Snoozed items are left out until they wake (fdeck snoozed). --focus  only what you pinned (fdeck pin).',
    'A tool that cannot be read (gh, localci) is one line on stderr. Exit 3 when nothing is waiting.',
  ],
  async run(ctx) {
    const { db, roadmaps, sessions, roots } = await readIndex(ctx);
    const pins = ctx.values.focus ? listPins(db) : null;
    const { questions } = ctx.values;
    const items = questions ? questionList(roadmaps, pins) : needsList(roadmaps, sessions, roots, pins);
    const type = questions ? 'question' : 'needs-you';
    if (ctx.values.json) items.forEach((item) => ctx.json({ type, ...item }));
    else if (!items.length) ctx.print(questions ? 'no open questions' : 'nothing is waiting on you');
    else {
      const lines = items.map(questions ? questionLine : needsLine);
      capped(lines, { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    }
    return items.length ? 0 : 3;
  },
};
