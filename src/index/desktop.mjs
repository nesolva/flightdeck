// Claude desktop session records. They are the app's own undocumented files: only ever read,
// and anything missing or in another shape reads as unknown. Of the app's text, only the title is kept, and of
// `spawnedFrom` only the id of the record it names.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoResolver } from './claude-projects.mjs';
import { expandHome } from './config.mjs';
import { transaction } from './db.mjs';

export const RECORD = /^local_[\w-]+\.json$/;
// What the app knows a session by: its record's name. Stricter than RECORD, since it goes into a link.
export const DESKTOP_ID = /^local_[A-Za-z0-9-]{1,64}$/;

export const desktopId = (record) => {
  const name = record ? path.basename(record.path, '.json') : '';
  return DESKTOP_ID.test(name) ? name : null;
};

// Where the desktop app keeps its data on each system.
const appData = (env, platform) => {
  if (platform === 'darwin') return path.join(os.homedir(), 'Library/Application Support');
  if (platform === 'win32') return env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
};

export const desktopDir = (env, platform = process.platform) =>
  path.resolve(expandHome(env.FLIGHTDECK_DESKTOP_SESSIONS || path.join(appData(env, platform), 'Claude', 'claude-code-sessions')));

const text = (value) => (typeof value === 'string' && value ? value : null);
const list = (value) => (Array.isArray(value) ? value : []);

export function parseRecord(source) {
  let record = null;
  try {
    record = JSON.parse(source);
  } catch {
    // Half written, or not the format we know.
  }
  const added = list(record?.sessionPermissionUpdates)
    .filter((update) => update?.type === 'addDirectories')
    .flatMap((update) => list(update.directories))
    .filter(text);
  const needsUser = record?.turnWrapUp?.needsUser;
  // The record of the session that started this one.
  const parent = text(record?.spawnedFrom?.sessionId);
  return {
    cliId: text(record?.cliSessionId),
    title: text(record?.title),
    needsUser: needsUser === true || Boolean(text(needsUser)),
    archived: record?.isArchived === true,
    cwd: text(record?.originCwd) ?? text(record?.cwd),
    added: [...new Set(added)],
    parentId: parent && DESKTOP_ID.test(parent) ? parent : null,
  };
}

function listRecords(dir) {
  try {
    return fs
      .readdirSync(dir, { recursive: true })
      .filter((name) => RECORD.test(path.basename(name)))
      .map((name) => path.join(dir, name));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    return null;
  }
}

// There are hundreds of records and they add up to far more than a read can parse, so each is kept in the index
// and parsed again only when its file changed. `modifiedAfter` leaves older, never-seen records for a reindex.
// False when the folder could not be listed: what the index holds was then left as it was.
export function syncDesktopRecords(db, dir, { modifiedAfter = 0 } = {}) {
  const files = listRecords(dir);
  if (!files) return false;
  const known = new Map(db.prepare('SELECT path, mtime FROM desktop_records').all().map((r) => [r.path, r.mtime]));
  const fresh = [];
  for (const file of files) {
    let mtime;
    try {
      mtime = fs.statSync(file).mtimeMs;
    } catch {
      continue;
    }
    if (known.get(file) === mtime || mtime < modifiedAfter) continue;
    try {
      fresh.push({ file, mtime, ...parseRecord(fs.readFileSync(file, 'utf8')) });
    } catch {
      // Gone or unreadable since the listing.
    }
  }
  const present = new Set(files);
  const gone = [...known.keys()].filter((file) => !present.has(file));
  if (!fresh.length && !gone.length) return true;
  transaction(db, () => {
    const save = db.prepare(
      `INSERT OR REPLACE INTO desktop_records (path, mtime, cli_id, title, needs_user, archived, cwd, added, record_id, parent_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of fresh) {
      save.run(r.file, r.mtime, r.cliId, r.title, r.needsUser ? 1 : 0, r.archived ? 1 : 0, r.cwd, JSON.stringify(r.added),
        path.basename(r.file, '.json'), r.parentId);
    }
    const drop = db.prepare('DELETE FROM desktop_records WHERE path = ?');
    gone.forEach((file) => drop.run(file));
  });
  return true;
}

const real = (dir) => {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
};

// Folders a session added show what it needed once, so they only suggest a project.
// `added` is the folder the session added; one in `ignored` (config `projectsIgnored`) is not suggested again.
export function desktopSuggestions(db, ignored = []) {
  const repos = db.prepare('SELECT * FROM repos').all();
  const resolve = repoResolver(repos);
  const pairs = new Map();
  for (const record of db.prepare("SELECT cwd, added FROM desktop_records WHERE cwd IS NOT NULL AND added <> '[]'").all()) {
    const own = resolve.holding(real(record.cwd));
    if (!own) continue;
    for (const added of JSON.parse(record.added)) {
      const other = resolve.added(own, path.resolve(record.cwd, expandHome(added)));
      if (!other || other.project === own.project || ignored.includes(other.name)) continue;
      const names = [own.name, other.name].sort();
      pairs.set(names.join('\0'), { source: 'desktop', repos: names, added: other.name });
    }
  }
  return [...pairs.values()].sort((a, b) => a.repos.join().localeCompare(b.repos.join()));
}
