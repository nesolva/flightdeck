// The daemon's heartbeat, in the cache. While it beats, it refreshes gh and localci as their windows end, so a
// command takes the entry that is there instead of waiting on the fetch. That keeps one call per window.
import { peek, put } from './cache.mjs';

const KEY = 'daemon:beat';
export const BEAT_STALE_MS = 90_000;
// How far past its window an entry still serves while the daemon is on its way to it.
export const WARM_GRACE_MS = 120_000;

export const writeBeat = (db, beat, now = Date.now()) => put(db, KEY, { value: beat }, now);
export const clearBeat = (db) => db.prepare('DELETE FROM cache WHERE key = ?').run(KEY);

// { pid, startedAt, refreshedAt, at } or null.
export function daemonBeat(db) {
  const found = peek(db, KEY);
  return found?.value ? { ...found.value, at: found.fetchedAt } : null;
}

function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export const isAlive = (beat, now, exists = processExists) =>
  Boolean(beat) && now - beat.at < BEAT_STALE_MS && exists(beat.pid);
