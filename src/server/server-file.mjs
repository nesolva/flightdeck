// `server.json`: { port, token, pid } of the running server, mode 0600. The port is also remembered after it stops.
// `app.json`: { node, script }, what Flightdeck.app runs to start a server that does not answer, and `path`, the PATH of
// the daemon that wrote it, for a daemon started with a shorter one. It stays after a stop.
import fs from 'node:fs';
import path from 'node:path';
import { peek, put } from '../collect/cache.mjs';
import { readJson } from '../hooks/session-files.mjs';
import { replaceFile } from '../platform/files.mjs';

export const serverFile = (home) => path.join(home, 'server.json');

// The data dir holds the token and everything the app shows, so it is its owner's alone. A mode given to `mkdir`
// only counts when it creates the dir, so one that was there already is tightened. Another user's dir fails here.
export function privateDir(home) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.chmodSync(home, 0o700);
}

// The text goes into a file that was 0600 from its first byte: a leftover temp file would keep its own mode, so it
// is removed and the new one must not exist.
function writePrivate(home, file, value) {
  privateDir(home);
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.rmSync(temp, { force: true });
    fs.writeFileSync(temp, `${JSON.stringify(value)}\n`, { flag: 'wx', mode: 0o600 });
    // The umask may have taken bits away from the owner too.
    fs.chmodSync(temp, 0o600);
    replaceFile(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

export const writeServerFile = (home, { port, token, pid }) =>
  writePrivate(home, serverFile(home), { port, token, pid });

const appFile = (home) => path.join(home, 'app.json');

// Without a PATH, or with an empty one, there is no `path` key: JSON leaves out what is undefined.
export const writeAppFile = (home, { node, script, searchPath }) =>
  writePrivate(home, appFile(home), { node, script, path: searchPath || undefined });

// The folders of the stored PATH. Only absolute ones: a relative one would depend on where the daemon runs.
export function storedPathFolders(home) {
  const stored = readJson(appFile(home))?.path;
  return typeof stored === 'string' ? stored.split(path.delimiter).filter((folder) => path.isAbsolute(folder)) : [];
}

export const readServerFile = (home) => readJson(serverFile(home));

// Only our own: a newer daemon's file stays.
export function removeServerFile(home, pid) {
  if (readServerFile(home)?.pid === pid) fs.rmSync(serverFile(home), { force: true });
}

export const lastPort = (db) => peek(db, 'server:port')?.value ?? null;
export const rememberPort = (db, port) => put(db, 'server:port', { value: port });
