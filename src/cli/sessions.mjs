import { quietTools, quietWarning } from '../hooks/install.mjs';
import { homeDir } from '../index/config.mjs';
import { isWithin } from '../index/paths.mjs';
import { loadSessions } from '../index/sessions.mjs';
import { explicitRoots, readIndex } from './_index.mjs';
import { capped, truncate } from './_output.mjs';
import { sessionObject, stateAndAge } from './_sessions.mjs';

function sessionLine(session, now) {
  const link = session.task
    ? `${session.probably ? 'probably ' : ''}${session.roadmap.ref}:${session.task.tid}`
    : `loose, project ${session.project ?? 'unknown'}`;
  const where = [session.repo ?? '(no folder)', session.branch && truncate(session.branch, 30)].filter(Boolean).join('@');
  return `${stateAndAge(session, now).padEnd(26)}  ${where}  ${link}  ${truncate(session.title, 50)}`.trimEnd();
}

export default {
  summary: 'every agent session with its state, age and task',
  usage: 'fdeck sessions [--all] [--json] [--root <dir>]',
  details: [
    'States: permission, waiting:asked, waiting:done (ready to integrate), working, silent (working, but its',
    'transcript stopped moving: maybe dead), waiting:idle, ended. The age counts from the last state change.',
    'Sessions archived in the Claude desktop app are left out.',
    '--all  every line, ended sessions included',
    '--json fields: type, tool, sessionId, state, reason, since, lastEvent, cwd, branch, repo, project, title,',
    '       link (title, branch, pr or checkout), probably, roadmap, task',
    'Exit 3 when there is no session to list.',
  ],
  async run(ctx) {
    const { db, config, now } = await readIndex(ctx);
    const home = homeDir(ctx.env);
    const roots = explicitRoots(ctx.values, ctx.cwd);
    const { all } = ctx.values;
    const every = loadSessions(db, config, { home, env: ctx.env, now })
      .filter((s) => !roots.length || (s.cwd && roots.some((root) => isWithin(root, s.cwd))));
    const visible = all ? every : every.filter((s) => s.state !== 'ended');
    quietTools(home, now).forEach((quiet) => ctx.warn(quietWarning(quiet)));
    if (ctx.values.json) {
      visible.forEach((session) => ctx.json(sessionObject(session)));
    } else if (!visible.length) {
      ctx.print('no sessions to show');
    } else {
      capped(visible.map((s) => sessionLine(s, now)), { all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    }
    return visible.length ? 0 : 3;
  },
};
