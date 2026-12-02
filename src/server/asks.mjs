// The questions that wait for an answer, in memory only. Nothing here reads or writes the disk, the index or the log:
// a question and its answer live as long as the hook's connection, and are gone with it.
import { randomBytes } from 'node:crypto';

export const MAX_ASKS = 16;
// How long a question waits for its session to be on the board. One that is not there cannot be answered from it.
export const MISSING_MS = 10_000;
export const MAX_QUESTIONS = 4;
export const MAX_OPTIONS = 8;
export const QUESTION_BYTES = 8 * 1024;
export const OTHER_BYTES = 2 * 1024;

const bytes = (value) => Buffer.byteLength(value);
const text = (value, max) => typeof value === 'string' && bytes(value) <= max;
const plain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// What is kept of one question of the tool's input: its text, its options and whether more than one may be picked.
// Anything else the input carries is left out. Null when the shape is not one a person can answer.
function question(value) {
  if (!plain(value) || !text(value.question, QUESTION_BYTES) || !value.question.trim()) return null;
  if (!Array.isArray(value.options) || !value.options.length || value.options.length > MAX_OPTIONS) return null;
  const options = [];
  for (const option of value.options) {
    if (!plain(option) || !text(option.label, QUESTION_BYTES) || !option.label.trim()) return null;
    const rest = {};
    for (const key of ['description', 'preview']) {
      if (option[key] === undefined || option[key] === null) continue;
      if (!text(option[key], QUESTION_BYTES)) return null;
      rest[key] = option[key];
    }
    options.push({ label: option.label, ...rest });
  }
  const header = value.header;
  if (header !== undefined && header !== null && !text(header, 256)) return null;
  const picked = { question: value.question, header: header ?? null, multiSelect: value.multiSelect === true, options };
  return bytes(JSON.stringify(picked)) <= QUESTION_BYTES ? picked : null;
}

// The questions as stored, or null when any of them is not answerable.
export function questionsOf(value) {
  if (!Array.isArray(value) || !value.length || value.length > MAX_QUESTIONS) return null;
  const list = value.map(question);
  return list.every(Boolean) ? list : null;
}

// One answer per question, as the user gave it: `{ options: [index], other?: text }`. Returns the answers as they go
// to the hook, or null when they do not fit the questions.
export function answersOf(given, questions) {
  if (!Array.isArray(given) || given.length !== questions.length) return null;
  const out = [];
  for (const [at, one] of given.entries()) {
    if (!plain(one)) return null;
    const { options = [], other } = one;
    if (!Array.isArray(options) || options.some((i) => !Number.isInteger(i) || i < 0 || i >= questions[at].options.length)) return null;
    if (new Set(options).size !== options.length) return null;
    const hasOther = other !== undefined && other !== null;
    if (hasOther && (!text(other, OTHER_BYTES) || !other.trim())) return null;
    const count = options.length + (hasOther ? 1 : 0);
    // Simple: one option or one text. Multiple: at least one of either.
    if (questions[at].multiSelect ? count < 1 : count !== 1) return null;
    out.push(hasOther ? { options, other } : { options });
  }
  return out;
}

// `settle(status, body)` is how an ask is answered or let go: 200 with `{ answers }`, or 204. It is called at most once.
// `newId`: the id of a question, at random. `now`: the clock, in ms.
export function createAsks({ now = Date.now, newId = () => randomBytes(16).toString('base64url'), onChange = () => {} } = {}) {
  // id of the question -> { session, questions, at, settle }
  const open = new Map();

  function finish(ask, status, body) {
    open.delete(ask.id);
    try {
      ask.settle(status, body);
    } finally {
      onChange();
    }
  }

  const ofSession = (session) => [...open.values()].find((ask) => ask.session === session) ?? null;

  return {
    // `{ id }`, `{ full: true }` when there is no room. One question per session: a new one replaces the old.
    add(session, questions, settle) {
      const before = ofSession(session);
      if (!before && open.size >= MAX_ASKS) return { full: true };
      if (before) finish(before, 204);
      const id = newId();
      open.set(id, { id, session, questions, at: now(), settle });
      onChange();
      return { id };
    },
    // `{ ask, questions }` of a session, or null.
    forSession(session) {
      const ask = ofSession(session);
      return ask ? { ask: ask.id, questions: ask.questions } : null;
    },
    has: (session) => ofSession(session) !== null,
    // `{ ok: true }`, `{ gone: true }` for an id that is not open, `{ invalid: true }` for answers that do not fit.
    // The question stays open when the answers are refused.
    answer(id, given) {
      const ask = typeof id === 'string' ? open.get(id) : undefined;
      if (!ask) return { gone: true };
      const answers = answersOf(given, ask.questions);
      if (!answers) return { invalid: true };
      finish(ask, 200, { answers });
      return { ok: true };
    },
    // The hook's connection ended: nobody is waiting, so there is nothing to answer.
    drop(id) {
      if (!open.delete(id)) return;
      onChange();
    },
    // Lets one go with 204: a session's, or every one.
    release(session) {
      const ask = session === undefined ? null : ofSession(session);
      if (ask) finish(ask, 204);
    },
    releaseAll() {
      [...open.values()].forEach((ask) => finish(ask, 204));
    },
    // Lets a question go when the session's record moved on since it was asked and is not waiting on a question now,
    // or when the session has not been on the board for MISSING_MS. `sessions` are
    // `{ id, state, reason, pending, lastEvent }`.
    reconcile(sessions) {
      const at = now();
      for (const ask of [...open.values()]) {
        const session = sessions.find((s) => s.id === ask.session);
        if (!session) {
          ask.missing ??= at;
          if (at - ask.missing >= MISSING_MS) finish(ask, 204);
          continue;
        }
        ask.missing = null;
        const moved = Date.parse(session.lastEvent) > ask.at;
        const asking = session.state === 'waiting' && session.reason === 'asked' && session.pending === true;
        if (moved && !asking) finish(ask, 204);
      }
    },
    size: () => open.size,
  };
}
