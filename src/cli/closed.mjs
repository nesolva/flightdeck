import { closedUnarchived, finishedUnarchived } from '../cleanup/closed.mjs';
import { daemonBeat, isAlive } from '../collect/keeper.mjs';
import { collectSignals } from '../collect/signals.mjs';
import { desktopDir, syncDesktopRecords } from '../index/desktop.mjs';
import { loadRoadmaps } from '../index/query.mjs';
import { ghDebug, openReading } from './_index.mjs';
import { capped, truncate } from './_output.mjs';

function line(session) {
  const id = session.desktopId ?? session.sessionId;
  const why = session.closedAt ? '' : `  (${session.certainty === 'likely' ? 'likely: ' : ''}${session.reason})`;
  return `${id}  ${session.task ?? '-'}  ${truncate(session.title ?? '', 60)}${why}`;
}

export default {
  summary: 'finished Claude sessions that the app has not archived yet',
  usage: 'fdeck closed [--likely] [--all] [--json]',
  details: [
    'Flightdeck cannot archive a session in the Claude app. This lists the sessions the app still shows that an',
    'agent can archive with its own tool: those of a closed task (hidden from the board) and those that are',
    'finished though nobody closed them (still on the board). Nothing is archived or hidden by this command.',
    'Finished, proven: its row is closed or integrated, or its pull request reached the default branch; a later',
    'session took the same task; it is a gutix:ship step whose rows have moved on; or all its pull requests are',
    'merged or closed. Likely (only with --likely): a gutix:ship step whose roadmap is no longer indexed, quiet',
    'for 2 days.',
    'Never listed as finished: a session that is working, silent or waiting on you, snoozed or pinned, or whose',
    'worktree has changes or cannot be read.',
    '--likely  adds the likely ones',
    '--json fields: type "session", tool, sessionId, desktopId (the app\'s local_… id, or null when its record was',
    '       not seen), title, cwd, task (or null), closedAt (null unless closed with fdeck close), reason,',
    '       certainty ("proven" or "likely")',
    'Exit 3 when there is none.',
  ],
  options: { likely: { type: 'boolean' } },
  async run(ctx) {
    const { db, config, home, now } = await openReading(ctx);
    // Every record, however old: a finished session may not have been touched in weeks.
    const listed = syncDesktopRecords(db, desktopDir(ctx.env));
    const { roadmaps, sessions, warnings } = await collectSignals(db, config, loadRoadmaps(db, config, { now }),
      { env: ctx.env, home, now, debug: ghDebug(ctx), keptWarm: isAlive(daemonBeat(db), now) });
    warnings.forEach(ctx.warn);
    const closed = closedUnarchived(db).map((s) => ({ ...s, reason: 'closed with fdeck close', certainty: 'proven' }));
    const taken = new Set(closed.map((s) => s.sessionId));
    // With the records folder unreadable the index holds old states: nothing new is called finished from them.
    if (!listed) ctx.warn('desktop records unreadable: only sessions closed with fdeck close are listed');
    const finished = listed ? await finishedUnarchived(db, { sessions, roadmaps, env: ctx.env, now }) : [];
    const found = [...closed, ...finished.filter((s) => !taken.has(s.sessionId))]
      .filter((s) => ctx.values.likely || s.certainty === 'proven');
    if (ctx.values.json) found.forEach((s) => ctx.json({ type: 'session', ...s }));
    else if (!found.length) ctx.print('no finished session left to archive');
    else capped(found.map(line), { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    return found.length ? 0 : 3;
  },
};
