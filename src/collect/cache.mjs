import { setTimeout as sleep } from 'node:timers/promises';
import { transaction } from '../index/db.mjs';

const POLL_MS = 100;

const parse = (text) => (text === null ? null : JSON.parse(text));

// `value` is null whenever there is an error. The last good one comes apart, as `last`, with the time it was read:
// only for showing. Nothing that decides may use it.
const entry = (row) => ({
  value: row.error === null ? parse(row.value) : null,
  error: row.error,
  fetchedAt: row.fetched_at,
  last:
    row.error !== null && row.last_value !== null && row.value_at !== null
      ? { value: parse(row.last_value), at: row.value_at }
      : null,
});

export function peek(db, key) {
  const row = db.prepare('SELECT * FROM cache WHERE key = ?').get(key);
  return row?.fetched_at == null ? null : entry(row);
}

// A failure keeps the good value there was: it moves to `last_value`, with the time its row was fetched.
export function put(db, key, { value = null, error = null }, fetchedAt = Date.now()) {
  const good = error === null && value !== null;
  db.prepare(
    `INSERT INTO cache (key, fetched_at, value, value_at, error, lease_until) VALUES (?, ?, ?, ?, ?, NULL)
     ON CONFLICT(key) DO UPDATE SET fetched_at = excluded.fetched_at, value = excluded.value, error = excluded.error,
       last_value = CASE WHEN excluded.error IS NOT NULL THEN COALESCE(cache.value, cache.last_value) END,
       value_at = CASE WHEN excluded.error IS NULL THEN excluded.value_at
                       WHEN cache.value IS NOT NULL THEN cache.fetched_at ELSE cache.value_at END,
       lease_until = NULL`,
  ).run(key, fetchedAt, good ? JSON.stringify(value) : null, good ? fetchedAt : null, error);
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
    return found ?? { value: null, error: 'not read yet', fetchedAt: null, last: null };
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
    // The window starts when the call did. Read back in the same transaction, so `last` is the one just kept.
    return transaction(db, () => {
      put(db, key, result, claim.startedAt);
      return peek(db, key);
    });
  }
}
