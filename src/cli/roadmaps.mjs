import { hiddenAsOld } from '../index/state.mjs';
import { nextObject, roadmapLine, roadmapObject } from './_format.mjs';
import { readIndex } from './_index.mjs';
import { capped } from './_output.mjs';

export default {
  summary: 'every roadmap with its state',
  usage: 'fdeck roadmaps [--all] [--json] [--root <dir>]',
  details: [
    'States, in the order listed:',
    '  needs you  something waits on you (fdeck waiting), a gate included',
    '  in flight  a row in progress or a session working, changed within staleDays',
    '  stuck      no movement: work started or was delivered, then nothing in its files, pull requests or sessions',
    '             changed for staleDays days (fdeck show <ref> says which rows are still open)',
    '  unparsed   its task table cannot be read; the line says why',
    '  unknown    rows integrated or ready, or with their pull request merged; none in progress',
    '  idle       never started (whatever its age), or only todo or waiting rows left and changed within staleDays',
    '  replaced   the roadmap says it is deprecated or superseded, or it was dropped (fdeck drop)',
    '  done       every row is closed or deferred, or its pull request reached the default branch',
    '--all  every line, including roadmaps done for longer than doneHiddenDays',
    '--json fields: type, ref, state, repo, project, title, total, merged, inProgress, questions, path, error, updatedAt, next',
    '  next is the step gutix:ship takes now on a roadmap with a local plan, or null: { step, tasks, why, command }.',
    '  step is integrate, dispatch or release, tasks the rows it is about (none for release) and command the line to paste;',
    '  without a step, why says so: plan-not-local, pulls-unknown, ship-running or path. Nothing here changes the state.',
    'Exit 3 when there is no roadmap to list.',
  ],
  async run(ctx) {
    const { config, roadmaps, sessions, now } = await readIndex(ctx);
    const { all } = ctx.values;
    const visible = all
      ? roadmaps
      : roadmaps.filter((r) => !hiddenAsOld(r, { now, doneHiddenDays: config.doneHiddenDays }));
    const hidden = roadmaps.length - visible.length;
    if (ctx.values.json) {
      visible.forEach((roadmap) => ctx.json({ ...roadmapObject(roadmap), next: nextObject(roadmap, sessions) }));
      return visible.length ? 0 : 3;
    }
    if (!roadmaps.length) {
      ctx.print('no roadmaps in the index');
      return 3;
    }
    capped(visible.map(roadmapLine), { all, hidden, more: `${ctx.typed} --all` }).forEach(ctx.print);
    return 0;
  },
};
