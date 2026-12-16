import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, test } from 'node:test';
import { runHook } from '../src/hooks/run.mjs';
import { recordUsage } from '../src/hooks/usage.mjs';
import { createMachineWatch, judgeMachine, readMachine, readUsage, usageLimit } from '../src/pilot/limits.mjs';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const NOW = new Date('2026-12-15T10:00:00.000Z');
const temps = [];
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

function tempHome() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-limits-')));
  temps.push(dir);
  return path.join(dir, 'home');
}

const epoch = (date) => Math.floor(date.getTime() / 1000);
const statusLine = (over = {}) => ({
  session_id: 'acme-session-1',
  cwd: '/work/acme-api',
  model: { display_name: 'SYNTHETIC-USER-TEXT' },
  rate_limits: {
    five_hour: { used_percentage: 41.5, resets_at: epoch(new Date(NOW.getTime() + 2 * HOUR)) },
    seven_day: { used_percentage: 12, resets_at: epoch(new Date(NOW.getTime() + 3 * 24 * HOUR)) },
  },
  ...over,
});

test('pilot usage: the status line payload leaves only two percentages, two times and the read time, mode 0600', async () => {
  const home = tempHome();
  await runHook(['claude', 'usage'], { env: { FLIGHTDECK_HOME: home }, stdin: Readable.from([JSON.stringify(statusLine())]) });
  const file = path.join(home, 'usage.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(saved).sort(), ['at', 'fiveHour', 'sevenDay']);
  assert.deepEqual(saved.fiveHour, { used: 41.5, resetsAt: new Date(NOW.getTime() + 2 * HOUR).toISOString() });
  assert.deepEqual(saved.sevenDay, { used: 12, resetsAt: new Date(NOW.getTime() + 3 * 24 * HOUR).toISOString() });
  assert.ok(Math.abs(Date.parse(saved.at) - Date.now()) < MINUTE);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /SYNTHETIC|acme|session/);
  assert.deepEqual(fs.readdirSync(home), ['usage.json']);
});

test('pilot usage: a window that is missing or malformed is null, and a payload with neither window saves nothing', () => {
  const home = tempHome();
  recordUsage(home, statusLine({ rate_limits: { five_hour: { used_percentage: 'lots', resets_at: 1 }, seven_day: { used_percentage: 30, resets_at: 'tomorrow-ish' } } }), NOW);
  assert.deepEqual(readUsage(home), { fiveHour: null, sevenDay: { used: 30, resetsAt: null }, at: NOW.toISOString() });
  for (const rate_limits of [undefined, null, [], {}, { five_hour: 5 }, { five_hour: { used_percentage: 130, resets_at: 1 } }]) {
    const other = tempHome();
    recordUsage(other, statusLine({ rate_limits }), NOW);
    assert.equal(fs.existsSync(path.join(other, 'usage.json')), false, JSON.stringify(rate_limits));
  }
});

test('pilot usage: a newer reading replaces the old one whole', () => {
  const home = tempHome();
  recordUsage(home, statusLine(), NOW);
  recordUsage(home, statusLine({ rate_limits: { seven_day: { used_percentage: 77, resets_at: epoch(NOW) + 60 } } }), new Date(NOW.getTime() + MINUTE));
  assert.deepEqual(readUsage(home), { fiveHour: null, sevenDay: { used: 77, resetsAt: new Date(NOW.getTime() + 60000).toISOString() }, at: new Date(NOW.getTime() + MINUTE).toISOString() });
});

const reading = (fiveHour, sevenDay, at = NOW) => ({ fiveHour, sevenDay, at: at.toISOString() });
const window = (used, minutesLeft) => ({ used, resetsAt: new Date(NOW.getTime() + minutesLeft * MINUTE).toISOString() });
const STOP = { fiveHour: 85, sevenDay: 90 };

test('pilot usage limit: over the threshold it holds until resetsAt, however old the reading is', () => {
  const old = new Date(NOW.getTime() - 6 * HOUR);
  const verdict = usageLimit({ usage: reading(window(90, 120), window(10, 4000), old), usageStop: STOP, now: NOW });
  assert.deepEqual(verdict, { stop: true, status: 'over', until: new Date(NOW.getTime() + 120 * MINUTE).toISOString() });
  const both = usageLimit({ usage: reading(window(85, 120), window(95, 600)), usageStop: STOP, now: NOW });
  assert.deepEqual([both.stop, both.until], [true, new Date(NOW.getTime() + 600 * MINUTE).toISOString()]);
  assert.equal(usageLimit({ usage: reading(window(84.9, 120), window(89.9, 600)), usageStop: STOP, now: NOW }).stop, false);
});

test('pilot usage limit: below the threshold, old, expired or unreadable is unknown, and unknown does not hold', () => {
  const unknown = { stop: false, status: 'unknown', until: null };
  assert.deepEqual(usageLimit({ usage: null, usageStop: STOP, now: NOW }), unknown);
  // Over the threshold, but the window already reset: the number says nothing about now.
  assert.deepEqual(usageLimit({ usage: reading(window(99, -1), null), usageStop: STOP, now: NOW }), unknown);
  // Over the threshold with no reset time: nothing to hold until.
  assert.deepEqual(usageLimit({ usage: reading({ used: 99, resetsAt: null }, null), usageStop: STOP, now: NOW }), unknown);
  // Below the threshold and stale (more than 30 min).
  const stale = new Date(NOW.getTime() - 31 * MINUTE);
  assert.deepEqual(usageLimit({ usage: reading(window(10, 120), window(10, 4000), stale), usageStop: STOP, now: NOW }), unknown);
  // Below the threshold and fresh is known, not unknown.
  assert.deepEqual(usageLimit({ usage: reading(window(10, 120), window(10, 4000), new Date(NOW.getTime() - 29 * MINUTE)), usageStop: STOP, now: NOW }), { stop: false, status: 'ok', until: null });
  // A reading from the future or a mangled one is unknown too.
  assert.equal(usageLimit({ usage: { fiveHour: 'x', sevenDay: null, at: 'never' }, usageStop: STOP, now: NOW }).status, 'unknown');
});

test('pilot usage limit: readUsage gives null for a missing or broken file', () => {
  const home = tempHome();
  assert.equal(readUsage(home), null);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'usage.json'), '{not json');
  assert.equal(readUsage(home), null);
});

const GB = 1024 ** 3;
const sample = (over = {}) => ({ load1: 2, cores: 10, memoryLevel: 60, freeBytes: 100 * GB, ...over });

test('pilot machine: a high load holds only on the third lap in a row', () => {
  const watch = createMachineWatch();
  const busy = sample({ load1: 16 });
  assert.equal(watch.judge(busy).stop, false);
  assert.equal(watch.judge(busy).stop, false);
  assert.deepEqual(watch.judge(busy), { stop: true, why: 'machine', reasons: ['load'] });
  assert.equal(watch.judge(busy).stop, true);
  assert.equal(watch.judge(sample()).stop, false);
  // The streak starts again after a calm lap.
  assert.equal(watch.judge(busy).stop, false);
  assert.equal(watch.judge(busy).stop, false);
  // Exactly 1.5 per core is not over it.
  const edge = createMachineWatch();
  for (let i = 0; i < 4; i += 1) assert.equal(edge.judge(sample({ load1: 15 })).stop, false);
  // A lap that cannot read the load does not count toward the streak.
  const blind = createMachineWatch();
  blind.judge(busy);
  blind.judge(busy);
  assert.equal(blind.judge(sample({ load1: null })).stop, false);
  assert.equal(blind.judge(busy).stop, false);
});

test('pilot machine: low memory or less than 15 GB of disk holds at once', () => {
  assert.deepEqual(judgeMachine(sample({ memoryLevel: 14 }), 0), { stop: true, why: 'machine', reasons: ['memory'], streak: 0 });
  assert.equal(judgeMachine(sample({ memoryLevel: 15 }), 0).stop, false);
  assert.deepEqual(judgeMachine(sample({ freeBytes: 14.9 * GB }), 0).reasons, ['disk']);
  assert.equal(judgeMachine(sample({ freeBytes: 15 * GB }), 0).stop, false);
  assert.deepEqual(judgeMachine(sample({ memoryLevel: 5, freeBytes: GB }), 0).reasons, ['memory', 'disk']);
});

test('pilot machine: what cannot be read does not hold', () => {
  const calls = [];
  const failing = readMachine({
    run: (file, args) => {
      calls.push([file, args]);
      throw new Error('sysctl: not found');
    },
    loadavg: () => [0.5, 0, 0],
    cores: () => 8,
    statfs: () => {
      throw new Error('no disk');
    },
    dir: '/nowhere',
  });
  assert.deepEqual(failing, { load1: 0.5, cores: 8, memoryLevel: null, freeBytes: null });
  assert.deepEqual(calls, [['/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level']]]);
  assert.deepEqual(judgeMachine(failing, 0), { stop: false, why: null, reasons: [], streak: 0 });
  // Output that is not a number is a failure too.
  assert.equal(readMachine({ run: () => 'oops\n', loadavg: () => [1, 0, 0], cores: () => 4, statfs: () => ({ bavail: 1, bsize: 1 }), dir: '/x' }).memoryLevel, null);
  const ok = readMachine({ run: () => '42\n', loadavg: () => [1, 0, 0], cores: () => 4, statfs: () => ({ bavail: 1000, bsize: 4096 }), dir: '/x' });
  assert.deepEqual(ok, { load1: 1, cores: 4, memoryLevel: 42, freeBytes: 4096000 });
});
