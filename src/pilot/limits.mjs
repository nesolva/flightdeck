// What the autopilot checks before it starts anything: how much of the plan is used and how busy the Mac is.
// Neither costs a token. What cannot be read never holds a step back: an unknown is not a reason to wait.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { readJson } from '../hooks/session-files.mjs';
import { usageFile } from '../hooks/usage.mjs';

const MINUTE = 60 * 1000;
const GB = 1024 ** 3;
export const USAGE_STOP = { fiveHour: 85, sevenDay: 90 };
export const USAGE_FRESH_MS = 30 * MINUTE;
export const LOAD_PER_CORE = 1.5;
export const LOAD_LAPS = 3;
export const MEMORY_MIN_LEVEL = 15;
export const DISK_MIN_BYTES = 15 * GB;

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const timeOf = (value) => (typeof value === 'string' ? Date.parse(value) : NaN);

function windowOf(raw) {
  if (!raw || typeof raw !== 'object' || !isNumber(raw.used)) return null;
  return { used: raw.used, resetsAt: Number.isNaN(timeOf(raw.resetsAt)) ? null : raw.resetsAt };
}

// The last reading of the status line, or null when there is none or it is not ours.
export function readUsage(home) {
  const raw = readJson(usageFile(home));
  if (!raw || Number.isNaN(timeOf(raw.at))) return null;
  return { fiveHour: windowOf(raw.fiveHour), sevenDay: windowOf(raw.sevenDay), at: raw.at };
}

// `{ stop, status, until }`. A window over its threshold holds until it resets, however old the reading is: the plan
// does not get emptier by itself before then. Below the threshold a reading is only good for 30 minutes, and a
// window that already reset says nothing about now. `unknown` does not hold.
export function usageLimit({ usage, usageStop = USAGE_STOP, now = new Date() }) {
  const unknown = { stop: false, status: 'unknown', until: null };
  const readAt = timeOf(usage?.at);
  if (!usage || Number.isNaN(readAt)) return unknown;
  const fresh = readAt <= now.getTime() && now.getTime() - readAt <= USAGE_FRESH_MS;
  let until = null;
  let known = false;
  for (const [name, limit] of [['fiveHour', usageStop.fiveHour], ['sevenDay', usageStop.sevenDay]]) {
    const window = windowOf(usage[name]);
    if (!window || window.resetsAt === null || Date.parse(window.resetsAt) <= now.getTime()) continue;
    if (window.used >= limit) {
      if (until === null || Date.parse(window.resetsAt) > Date.parse(until)) until = window.resetsAt;
    } else if (fresh) {
      known = true;
    }
  }
  if (until !== null) return { stop: true, status: 'over', until };
  return known ? { stop: false, status: 'ok', until: null } : unknown;
}

const sysctl = (file, args) => execFileSync(file, args, { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });

// One sample of the machine. Each number is null when it cannot be read (no `sysctl`, a disk that does not answer).
export function readMachine({
  run = sysctl,
  loadavg = os.loadavg,
  cores = () => os.cpus().length,
  statfs = fs.statfsSync,
  dir = os.homedir(),
} = {}) {
  const attempt = (read) => {
    try {
      const value = read();
      return isNumber(value) ? value : null;
    } catch {
      return null;
    }
  };
  return {
    load1: attempt(() => loadavg()[0]),
    cores: attempt(() => cores()),
    memoryLevel: attempt(() => {
      const level = Number.parseInt(run('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level']), 10);
      return level >= 0 && level <= 100 ? level : null;
    }),
    freeBytes: attempt(() => {
      const stats = statfs(dir);
      return stats.bavail * stats.bsize;
    }),
  };
}

// Memory and disk hold at once. Load holds on the third lap in a row: a build that spikes the load for a minute
// is not a busy Mac. `streak` is the laps in a row so far; a lap that cannot read the load starts it again.
export function judgeMachine(sample, streak = 0) {
  const busy = isNumber(sample.load1) && isNumber(sample.cores) && sample.cores > 0 && sample.load1 / sample.cores > LOAD_PER_CORE;
  const next = busy ? streak + 1 : 0;
  const reasons = [];
  if (next >= LOAD_LAPS) reasons.push('load');
  if (isNumber(sample.memoryLevel) && sample.memoryLevel < MEMORY_MIN_LEVEL) reasons.push('memory');
  if (isNumber(sample.freeBytes) && sample.freeBytes < DISK_MIN_BYTES) reasons.push('disk');
  return reasons.length ? { stop: true, why: 'machine', reasons, streak: next } : { stop: false, why: null, reasons, streak: next };
}

// The streak lives in the daemon's memory: a restart starts counting again, which only delays a hold.
export function createMachineWatch() {
  let streak = 0;
  return {
    judge(sample) {
      const verdict = judgeMachine(sample, streak);
      streak = verdict.streak;
      const { streak: _streak, ...rest } = verdict;
      return rest;
    },
  };
}
