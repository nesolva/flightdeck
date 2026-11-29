// `server.json`: { port, token, pid } of the running server, mode 0600. The port is also remembered after it stops.
import fs from 'node:fs';
import path from 'node:path';
import { peek, put } from '../collect/cache.mjs';
import { readJson } from '../hooks/session-files.mjs';

export const serverFile = (home) => path.join(home, 'server.json');

// The data dir holds the token and everything the app shows, so it is its owner's alone. A mode given to `mkdir`
// only counts when it creates the dir, so one that was there already is tightened. Another user's dir fails here.
export function privateDir(home) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.chmodSync(home, 0o700);
}

// The token goes into a file that was 0600 from its first byte: a leftover temp file would keep its own mode, so it
// is removed and the new one must not exist.
export function writeServerFile(home, { port, token, pid }) {
  privateDir(home);
  const file = serverFile(home);
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.rmSync(temp, { force: true });
    fs.writeFileSync(temp, `${JSON.stringify({ port, token, pid })}\n`, { flag: 'wx', mode: 0o600 });
    // The umask may have taken bits away from the owner too.
    fs.chmodSync(temp, 0o600);
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

export const readServerFile = (home) => readJson(serverFile(home));

// Only our own: a newer daemon's file stays.
export function removeServerFile(home, pid) {
  if (readServerFile(home)?.pid === pid) fs.rmSync(serverFile(home), { force: true });
}

export const lastPort = (db) => peek(db, 'server:port')?.value ?? null;
export const rememberPort = (db, port) => put(db, 'server:port', { value: port });
