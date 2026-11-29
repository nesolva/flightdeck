import { setTimeout as sleep } from 'node:timers/promises';
import { transaction } from '../index/db.mjs';

const POLL_MS = 100;

const entry = (row) => ({
  value: row.value === null ? null : JSON.parse(row.value),
  error: row.error,
  fetchedAt: row.fetched_at,
});

export function peek(db, key) {
  const row = db.prepare('SELECT * FROM cache WHERE key = ?').get(key);
  return row?.fetched_at == null ? null : entry(row);
}

export function put(db, key, { value = null, error = null }, fetchedAt = Date.now()) {
  db.prepare(
    `INSERT INTO cache (key, fetched_at, value, error, lease_until) VALUES (?, ?, ?, ?, NULL)
     ON CONFLICT(key) DO UPDATE SET fetched_at = excluded.fetched_at, value = excluded.value, error = excluded.error,
       lease_until = NULL`,
  ).run(key, fetchedAt, value === null ? null : JSON.stringify(value), error);
}

// Calls `fetch` at most once per window for a key, across processes. `fetch` resolves to { value } or { error };
// a failure is kept as long as a value, so a broken tool is not retried by every command. While another process
// fetches, callers take the previous result, or wait when there is none. The write lock is never held during a fetch.
// `graceMs` is for callers that need not fetch because the daemon will: an entry that old past its window will do.
export async function cached(db, key, { ttlMs, errorTtlMs = ttlMs, leaseMs = 30_000, graceMs = 0, cacheOnly = false, fetch }) {
  // For a reader that must never wait on a tool: whatever is there, however old. Nothing there is an error, so that
  // it reads as unknown, never as "no pull requests".
  if (cacheOnly) {
    const found = peek(db, key);
    return found ?? { value: null, error: 'not read yet', fetchedAt: null };
  }
  for (;;) {
    const claim = transaction(db, () => {
      const row = db.prepare('SELECT * FROM cache WHERE key = ?').get(key);
      const now = Date.now();
      const known = row?.fetched_at != null;
      const age = known ? now - row.fetched_at : null;
      if (known && age >= 0 && age < (row.error === null ? ttlMs : errorTtlMs) + graceMs) return { done: entry(row) };
      if (row?.lease_until > now) return known ? { done: entry(row) } : { busy: true };
      db.prepare(
        'INSERT INTO cache (key, lease_until) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET lease_until = excluded.lease_until',
      ).run(key, now + leaseMs);
      return { startedAt: now };
    });
    if (claim.done) return claim.done;
    if (claim.busy) {
      await sleep(POLL_MS);
      continue;
    }
    let result;
    try {
      result = await fetch();
    } catch (error) {
      result = { error: error.message };
    }
    // The window starts when the call did.
    put(db, key, result, claim.startedAt);
    return { value: result.value ?? null, error: result.error ?? null, fetchedAt: claim.startedAt };
  }
}
