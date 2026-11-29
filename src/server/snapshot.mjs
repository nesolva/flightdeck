// What the server answers from: one read of the index and the caches, rebuilt when the daemon says something changed.
// It never waits on the daemon's queue, where a slow gh call would hold a hook event back.
import { createHash } from 'node:crypto';

const DELAY_MS = 100;
const GAP_MS = 500;

const sessionState = (s) => `${s.state}|${s.reason ?? ''}|${s.since}`;

// `build()` resolves to { data, stamp, sessions }: `stamp` is text that changes when anything shown does, and
// `sessions` is a Map of id to the public session object. `watching()`: someone is listening, so rebuild unasked.
export function createSnapshot({ build, publish = () => {}, watching = () => false, log = () => {} }) {
  let current = null;
  let version = 0;
  let digest = null;
  let dirty = true;
  let pending = null;
  let timer = null;
  let last = 0;
  let stopped = false;

  async function rebuild() {
    // Cleared first: a change during the build marks it dirty again.
    dirty = false;
    try {
      const next = await build();
      const nextDigest = createHash('sha256').update(next.stamp).digest('hex');
      const changed = nextDigest !== digest;
      if (changed) version += 1;
      const before = current?.sessions;
      current = { ...next, version };
      digest = nextDigest;
      last = Date.now();
      if (before) {
        for (const [id, session] of next.sessions) {
          if (!before.has(id) || sessionState(before.get(id)) !== sessionState(session)) publish('session', session);
        }
        for (const [id] of before) if (!next.sessions.has(id)) publish('session', { id, state: 'gone' });
        if (changed) publish('board', { version });
      }
      return current;
    } catch (error) {
      dirty = true;
      throw error;
    } finally {
      globalThis.gc?.();
    }
  }

  // A read that never predates the last change. `fresh` rebuilds even when nothing said to.
  async function read({ fresh = false } = {}) {
    if (fresh) dirty = true;
    while (pending) await pending.catch(() => {});
    if (!dirty && current) return current;
    pending = rebuild().finally(() => (pending = null));
    return pending;
  }

  function schedule() {
    if (stopped || timer || !watching()) return;
    timer = setTimeout(() => {
      timer = null;
      read().catch((error) => log(`server: refresh failed (${error.code ?? error.name})`));
    }, Math.max(DELAY_MS, last + GAP_MS - Date.now()));
  }

  return {
    read,
    invalidate() {
      dirty = true;
      schedule();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await pending?.catch(() => {});
    },
  };
}
