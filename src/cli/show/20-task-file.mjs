// What the task's own file says: header, goal, acceptance criteria and Result.
import { capped, truncate } from '../_output.mjs';

export default {
  task({ roadmap, task, all, more }) {
    const detail = task.detail;
    const data = {
      file: task.file,
      branch: detail?.branch ?? null,
      baseBranch: detail?.baseBranch ?? null,
      gate: detail?.gate ?? null,
      reviewTier: detail?.reviewTier ?? null,
      goal: detail?.goal ?? null,
      criteria: detail?.criteria ?? [],
      result: detail?.result ?? null,
    };
    if (!detail) return { lines: ['no task file'], data };
    const text = (value, max) => (all ? value : truncate(value, max));
    const header = [
      data.branch && `branch ${data.branch}${data.baseBranch ? ` → ${data.baseBranch}` : ''}`,
      data.gate && `gate: ${text(data.gate, 60)}`,
      data.reviewTier && `review tier: ${text(data.reviewTier, 60)}`,
    ].filter(Boolean);
    const lines = header.length ? [header.join(' · ')] : [];
    if (data.goal) lines.push(`goal: ${text(data.goal, 240)}`);
    if (data.criteria.length) {
      const checked = data.criteria.filter((c) => c.checked).length;
      lines.push(`criteria: ${checked}/${data.criteria.length} checked`);
      const items = data.criteria.map((c) => `  [${c.checked ? 'x' : ' '}] ${text(c.text, 100)}`);
      lines.push(...capped(items, { all, more }));
    }
    if (data.result) {
      const result = data.result.split('\n').filter((line) => line.trim());
      lines.push('result:', ...capped(result.map((line) => `  ${text(line, 120)}`), { all, more, limit: 5 }));
    } else if (!roadmap.own || task.status === 'done') {
      lines.push('result: not filled');
    }
    // With `--all` the goal keeps its own lines.
    return { lines: lines.flatMap((line) => line.split('\n')), data };
  },
};
