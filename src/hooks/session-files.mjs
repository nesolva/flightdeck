// `sessions/<tool>-<id>.json` and `flightdeck.log`. This is all a hook touches: it never opens SQLite.
import fs from 'node:fs';
import path from 'node:path';
import { replaceFile } from '../platform/files.mjs';

const LOG_BYTES = 5 * 1024 * 1024;

// The agents whose sessions the hooks report.
export const TOOLS = ['claude', 'codex', 'cursor'];
const SESSION_FILE = new RegExp(`^(${TOOLS.join('|')})-.+\\.json$`);

export const sessionsDir = (home) => path.join(home, 'sessions');
export const sessionFile = (home, tool, id) => path.join(sessionsDir(home), `${tool}-${id}.json`);

export function readJson(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// A temp file per process, then a rename: a reader sees the old record or the new one, never half of one.
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    replaceFile(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

export function readSessionFiles(home) {
  let names;
  try {
    names = fs.readdirSync(sessionsDir(home));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return names
    .filter((name) => SESSION_FILE.test(name))
    .map((name) => readJson(path.join(sessionsDir(home), name)))
    .filter((s) => s && typeof s.sessionId === 'string' && typeof s.state === 'string' && TOOLS.includes(s.tool));
}

// Callers pass fixed text and error codes only: an error message can quote what it failed to read.
export function logLine(home, message) {
  try {
    const file = path.join(home, 'flightdeck.log');
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    try {
      if (fs.statSync(file).size >= LOG_BYTES) fs.renameSync(file, `${file}.1`);
    } catch {
      // No log yet.
    }
    fs.appendFileSync(file, `${new Date().toISOString()} ${message}\n`, { mode: 0o600 });
  } catch {
    // A hook that cannot even log stays silent.
  }
}
