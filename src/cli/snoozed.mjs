import { stateLabel } from '../index/sessions.mjs';
import { needsYou } from '../index/needs-you.mjs';
import { roadmapState } from '../index/state.mjs';
import { findTarget, listSnoozes, unsnoozed } from '../index/snoozes.mjs';
import { readIndex } from './_index.mjs';
import { capped } from './_output.mjs';
import { localTime } from './_time.mjs';

// What the item reads as now, as if it were not snoozed.
function stateNow(found, config, now) {
  if (!found) return 'gone';
  if (found.session) return stateLabel(found.session);
  const roadmap = unsnoozed(found.roadmap);
  if (!found.task) return roadmapState(roadmap, { now, staleDays: config.staleDays });
  const also = needsYou(roadmap)
    .filter((item) => item.id === found.task.tid && item.kind !== 'task')
    .map((item) => (item.kind === 'check' ? 'failing check' : item.status));
  return [found.task.raw_status || found.task.status, ...also].join(', ');
}

export default {
  summary: 'what is snoozed, its state now and when it wakes',
  usage: 'fdeck snoozed [--all] [--json] [--root <dir>]',
  details: [
    'Woken snoozes are not listed. "gone": the item is no longer there (or is outside --root).',
    '--json fields: type "snoozed", id, key, kind, mode, until (ISO time, or null for change), state',
    'Exit 3 when nothing is snoozed.',
  ],
  async run(ctx) {
    // Reading the index wakes what is due.
    const index = await readIndex(ctx);
    const rows = listSnoozes(index.db).map((snooze) => ({
      id: snooze.label,
      key: snooze.key,
      kind: snooze.target.kind,
      mode: snooze.mode,
      until: snooze.until,
      state: stateNow(findTarget(snooze.target, index), index.config, index.now),
    }));
    if (ctx.values.json) {
      rows.forEach((row) => ctx.json({ type: 'snoozed', ...row, until: row.until && new Date(row.until).toISOString() }));
    } else if (!rows.length) ctx.print('nothing is snoozed');
    else {
      const lines = rows.map((r) => `${r.id}  now: ${r.state}  wakes ${r.until ? localTime(r.until) : 'when it changes'}`);
      capped(lines, { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    }
    return rows.length ? 0 : 3;
  },
};
