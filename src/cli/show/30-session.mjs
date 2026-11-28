// The sessions working on a task now.
import { loadSessions } from '../../index/sessions.mjs';
import { sessionObject, stateAndAge } from '../_sessions.mjs';
import { capped, truncate } from '../_output.mjs';

export default {
  task({ db, config, now, home, env, roadmap, task, all, more }) {
    const linked = loadSessions(db, config, { home, env, now }).filter(
      (s) => s.state !== 'ended' && s.roadmap?.path === roadmap.path && s.task?.ord === task.ord,
    );
    const lines = linked.map(
      (s) => `session: ${stateAndAge(s, now)}${s.probably ? '  (probably)' : ''}  ${truncate(s.title ?? s.branch, 60)}`,
    );
    return { lines: capped(lines, { all, more, limit: 4 }), data: { sessions: linked.map(sessionObject) } };
  },
};
