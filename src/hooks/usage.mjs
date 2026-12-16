// `fdeck hook claude usage`: run as a session's status line, which already receives how much of the plan is used.
// It keeps two percentages, the two times they reset and the time of the reading, in `usage.json`, and nothing
// else: no text of the payload is copied. It prints nothing and opens no database (decision 0002).
import path from 'node:path';
import { parsePayload, readStdin } from './run.mjs';
import { writeJson } from './session-files.mjs';

export const usageFile = (home) => path.join(home, 'usage.json');

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// The status line gives the reset as Unix seconds. Anything else is not a time we can hold a step until.
function resetOf(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const date = new Date(value * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// `{ used, resetsAt }` or null. A percentage outside 0..100 is not a percentage.
function windowOf(raw) {
  if (!isObject(raw)) return null;
  const used = raw.used_percentage;
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) return null;
  return { used, resetsAt: resetOf(raw.resets_at) };
}

// Returns whether it saved anything. A payload with no readable window leaves the last reading where it was.
export function recordUsage(home, payload, now = new Date()) {
  const limits = isObject(payload) ? payload.rate_limits : null;
  const fiveHour = windowOf(limits?.five_hour);
  const sevenDay = windowOf(limits?.seven_day);
  if (!fiveHour && !sevenDay) return false;
  writeJson(usageFile(home), { fiveHour, sevenDay, at: now.toISOString() });
  return true;
}

export async function runUsage(home, stdin) {
  recordUsage(home, parsePayload(await readStdin(stdin)));
}
