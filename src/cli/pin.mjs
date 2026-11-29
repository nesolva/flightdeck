import { addPin, listPins, removePin } from '../index/snoozes.mjs';
import { readIndex } from './_index.mjs';
import { CliError, capped } from './_output.mjs';
import { resolveTarget, storedEntry } from './_targets.mjs';

export default {
  summary: 'pin what you are focusing on, or list the pins',
  usage: 'fdeck pin [<id> [--remove]] [--all] [--json] [--root <dir>]',
  options: { remove: { type: 'boolean' } },
  details: [
    'Pins drive the focus filter: fdeck waiting --focus and fdeck --focus list only what a pin covers.',
    '<id> is what fdeck snooze takes. Without one, lists the pins.',
    '--json (the list) fields: type "pin", id, key, kind',
    'Exit 3 when there is no pin to list.',
  ],
  positionals: 1,
  async run(ctx) {
    const [query] = ctx.positionals;
    if (!query && ctx.values.remove) throw new CliError('pin --remove needs an id: see fdeck help pin', 2);
    const index = await readIndex(ctx);
    if (query && ctx.values.remove) {
      const found = storedEntry(ctx, listPins(index.db), index, query, 'pin');
      if (found === null) return 2;
      if (!found) throw new CliError(`"${query}" is not pinned: see fdeck pin`);
      removePin(index.db, found.key);
      ctx.print(`unpinned ${found.label}`);
      return 0;
    }
    if (query) {
      const resolved = resolveTarget(ctx, index, query, 'pin');
      if (!resolved) return 2;
      addPin(index.db, resolved, index.now);
      ctx.print(`pinned ${resolved.label}`);
      return 0;
    }
    const pins = listPins(index.db);
    if (ctx.values.json) {
      pins.forEach((pin) => ctx.json({ type: 'pin', id: pin.label, key: pin.key, kind: pin.target.kind }));
    } else if (!pins.length) ctx.print('nothing is pinned');
    else capped(pins.map((pin) => `${pin.label}  ${pin.target.kind}`), { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    return pins.length ? 0 : 3;
  },
};
