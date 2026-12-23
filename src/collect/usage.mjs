// How many tokens Claude Code and Codex used, from the transcripts they keep on this machine. Neither is a documented
// format: they are only read, and a line in another shape counts as nothing. Of a line only its numbers, the model's name,
// its time and its id are taken: never what anyone wrote. It stays in memory.
//
// A token is counted once: what was sent, what was stored to be reused, and what was answered. Reading again what was
// stored is not counted: it is the same text on every step, and would be nearly all of the number.
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { claudeDir, codexDir } from '../index/activity.mjs';
import { pool } from './run.mjs';

const PARALLEL = 4;
const number = (value) => (Number.isFinite(value) && value > 0 ? value : 0);
const name = (value) => (typeof value === 'string' && /^[\w.:/@[\]-]{1,80}$/.test(value) ? value : null);

function parsed(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

// One answer is written as several lines, each with what it had used so far: the last one says it all. A session that is
// resumed starts with a copy of the earlier one, so an answer is known by its id in every file.
function claudeReader() {
  const found = new Map();
  return {
    mark: '"usage"',
    take(line) {
      const message = line?.type === 'assistant' ? line.message : null;
      const at = Date.parse(line?.timestamp);
      if (!message?.usage || typeof message.id !== 'string' || !at || message.model === '<synthetic>') return;
      const { input_tokens: sent, cache_creation_input_tokens: stored, output_tokens: answered } = message.usage;
      found.set(message.id, { id: message.id, at, model: name(message.model), tokens: number(sent) + number(stored) + number(answered) });
    },
    end: () => [...found.values()],
  };
}

// Codex says the total of the session so far, more than once for the same one: what counts is how much it grew.
function codexReader() {
  const found = [];
  let model = null;
  let before = 0;
  return {
    mark: /"token_count"|"turn_context"/,
    take(line) {
      if (line?.type === 'turn_context') model = name(line.payload?.model) ?? model;
      const total = line?.type === 'event_msg' && line.payload?.type === 'token_count' ? line.payload.info?.total_token_usage : null;
      const at = Date.parse(line?.timestamp);
      if (!total || !at) return;
      const now = Math.max(0, number(total.input_tokens) - number(total.cached_input_tokens)) + number(total.output_tokens);
      if (now !== before) found.push({ id: null, at, model, tokens: now > before ? now - before : now });
      before = now;
    },
    end: () => found,
  };
}

const READERS = { claude: claudeReader, codex: codexReader };

async function readFile(file, tool) {
  const reader = READERS[tool]();
  const has = typeof reader.mark === 'string' ? (line) => line.includes(reader.mark) : (line) => reader.mark.test(line);
  const input = fs.createReadStream(file, 'utf8');
  try {
    // Most lines are large and hold no count: they are not even parsed.
    for await (const line of createInterface({ input, crlfDelay: Infinity })) if (has(line)) reader.take(parsed(line));
  } finally {
    input.destroy();
  }
  return reader.end();
}

// The transcripts changed since `from`. Null when the tool keeps none here.
function filesOf(dir, from) {
  let names;
  try {
    names = fs.readdirSync(dir, { recursive: true });
  } catch {
    return null;
  }
  return names.filter((each) => each.endsWith('.jsonl')).flatMap((each) => {
    const file = path.join(dir, each);
    try {
      const stat = fs.statSync(file);
      return stat.isFile() && stat.mtimeMs >= from ? [{ file, stamp: `${stat.size}:${stat.mtimeMs}` }] : [];
    } catch {
      return [];
    }
  });
}

// `read({ env, from, to })` returns { claude, codex }: each a list of { at, model, tokens }, or null when that tool keeps
// nothing on this machine. A file that did not change is not read again.
export function createUsage() {
  const held = new Map();
  return async function read({ env, from, to }) {
    const dirs = { claude: path.join(claudeDir(env), 'projects'), codex: path.join(codexDir(env), 'sessions') };
    const out = {};
    for (const [tool, dir] of Object.entries(dirs)) {
      const files = filesOf(dir, from);
      if (!files) {
        out[tool] = null;
        continue;
      }
      const lists = await pool(files, PARALLEL, async ({ file, stamp }) => {
        const kept = held.get(file);
        if (kept?.stamp === stamp) return kept.list;
        // A file that goes while it is read counts as nothing.
        const list = await readFile(file, tool).catch(() => []);
        held.set(file, { stamp, list });
        return list;
      });
      const seen = new Set();
      out[tool] = lists.flat().filter(({ id, at }) => {
        if (at < from || at > to || (id && seen.has(id))) return false;
        if (id) seen.add(id);
        return true;
      });
    }
    return out;
  };
}
