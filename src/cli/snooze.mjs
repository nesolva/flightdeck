import { MODES, addSnooze, fingerprint } from '../index/snoozes.mjs';
import { readIndex } from './_index.mjs';
import { CliError } from './_output.mjs';
import { resolveTarget } from './_targets.mjs';
import { localTime } from './_time.mjs';

export default {
  summary: 'set a roadmap, task or session aside for a while',
  usage: 'fdeck snooze <id> <1h|tomorrow|monday|change> [--json] [--root <dir>]',
  details: [
    '<id> is a roadmap or task as fdeck show takes it, or a session id (the first characters the lists show).',
    'It leaves fdeck waiting and the notifications until: 1h; tomorrow 9:00; monday 9:00, the next one; or change,',
    'when its state or its file changes. For a task that covers its sessions; for a roadmap, everything in it.',
    'Snoozing again replaces the snooze. Kept in Flightdeck only: no roadmap file is touched.',
    '--json fields: type "snooze", id, kind, mode, until (ISO time, or null for change)',
    'Exit 1 when nothing matches, 2 when several do or the mode is unknown.',
  ],
  positionals: 2,
  async run(ctx) {
    const [query, mode] = ctx.positionals;
    if (!query || !MODES.includes(mode)) {
      throw new CliError(`snooze needs an id and one of ${MODES.join(', ')}: see fdeck help snooze`, 2);
    }
    const index = await readIndex(ctx);
    const resolved = resolveTarget(ctx, index, query, 'snooze');
    if (!resolved) return 2;
    const { target, label } = resolved;
    const mark = mode === 'change' ? fingerprint(target, index) : null;
    const until = addSnooze(index.db, { target, label, mode, fingerprint: mark }, index.now);
    if (ctx.values.json) {
      ctx.json({ type: 'snooze', id: label, kind: target.kind, mode, until: until && new Date(until).toISOString() });
    } else ctx.print(`snoozed ${label} until ${until ? localTime(until) : 'it changes'}`);
    return 0;
  },
};
