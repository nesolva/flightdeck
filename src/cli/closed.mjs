import { closedUnarchived } from '../cleanup/closed.mjs';
import { currentSessions } from '../collect/sessions.mjs';
import { openReading } from './_index.mjs';
import { capped, truncate } from './_output.mjs';

export default {
  summary: 'Claude sessions of closed tasks that the app has not archived yet',
  usage: 'fdeck closed [--all] [--json]',
  details: [
    'Flightdeck cannot archive a session in the Claude app; closing a task hides its sessions instead. This lists',
    'the hidden Claude sessions the app still shows, so an agent can archive them with its own tool. A session that',
    'gets an event after it was closed is back on the board and leaves this list.',
    '--json fields: type "session", tool, sessionId, desktopId (the app\'s local_… id, or null when its record was',
    '       not seen), title, cwd, task, closedAt',
    'Exit 3 when there is none.',
  ],
  async run(ctx) {
    const { db, config, home } = await openReading(ctx);
    // Brings the app's records (archived or not) up to date.
    currentSessions(db, config, { env: ctx.env, home });
    const found = closedUnarchived(db);
    if (ctx.values.json) found.forEach((s) => ctx.json({ type: 'session', ...s }));
    else if (!found.length) ctx.print('no closed session left to archive');
    else {
      const lines = found.map((s) => `${s.desktopId ?? s.sessionId}  ${s.task}  ${truncate(s.title ?? '', 60)}`);
      capped(lines, { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    }
    return found.length ? 0 : 3;
  },
};
