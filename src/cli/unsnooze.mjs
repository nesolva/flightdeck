import { listSnoozes, removeSnooze } from '../index/snoozes.mjs';
import { readIndex } from './_index.mjs';
import { CliError } from './_output.mjs';
import { storedEntry } from './_targets.mjs';

export default {
  summary: 'wake a snoozed item now',
  usage: 'fdeck unsnooze <id> [--root <dir>]',
  details: ['<id> is what fdeck snoozed prints, or anything fdeck snooze takes.', 'Exit 1 when it is not snoozed.'],
  positionals: 1,
  async run(ctx) {
    const [query] = ctx.positionals;
    if (!query) throw new CliError('unsnooze needs an id: see fdeck help unsnooze', 2);
    const index = await readIndex(ctx);
    const found = storedEntry(ctx, listSnoozes(index.db), index, query, 'unsnooze');
    if (found === null) return 2;
    if (!found) throw new CliError(`"${query}" is not snoozed: see fdeck snoozed`);
    removeSnooze(index.db, found.key);
    ctx.print(`woke ${found.label}`);
    return 0;
  },
};
