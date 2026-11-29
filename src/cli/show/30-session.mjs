// The sessions working on a task now.
import { sessionObject, stateAndAge } from '../_sessions.mjs';
import { capped, truncate } from '../_output.mjs';

export default {
  task({ sessions, now, roadmap, task, all, more }) {
    const linked = sessions.filter(
      (s) => s.state !== 'ended' && s.roadmap?.path === roadmap.path && s.task?.ord === task.ord,
    );
    const lines = linked.map(
      (s) => `session: ${stateAndAge(s, now)}${s.probably ? '  (probably)' : ''}  ${truncate(s.title ?? s.branch, 60)}`,
    );
    return { lines: capped(lines, { all, more, limit: 4 }), data: { sessions: linked.map(sessionObject) } };
  },
};
