import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = new URL('./migrations/', import.meta.url);

// One file per `PRAGMA user_version`, named `NNN-<what>.mjs`, so a new version adds a file and edits none.
async function loadMigrations() {
  const files = fs.readdirSync(MIGRATIONS).filter((name) => /^\d+-.*\.mjs$/.test(name)).sort();
  return Promise.all(
    files.map(async (name) => ({ version: parseInt(name, 10), sql: (await import(new URL(name, MIGRATIONS))).default })),
  );
}

export function transaction(db, work) {
  // Inside another one it is part of it: a failure undoes both.
  if (db.isTransaction) return work();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const userVersion = (db) => db.prepare('PRAGMA user_version').get().user_version;

export const indexPath = (home) => path.join(home, 'index.sqlite');

// Opens the index and migrates it in place. With `create: false` a missing index returns null.
export async function openIndex(home, { create = true } = {}) {
  const file = indexPath(home);
  if (!create && !fs.existsSync(file)) return null;
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const migrations = await loadMigrations();
  const latest = migrations.at(-1).version;
  const current = userVersion(db);
  if (current > latest) {
    db.close();
    throw new Error(`${file} was written by a newer fdeck (version ${current}); upgrade fdeck. Your own roadmaps are in that file: do not delete it`);
  }
  if (current < latest) {
    transaction(db, () => {
      // Read again under the write lock: another process may have migrated first.
      const from = userVersion(db);
      for (const migration of migrations.filter((m) => m.version > from)) db.exec(migration.sql);
      db.exec(`PRAGMA user_version = ${Math.max(from, latest)}`);
    });
  }
  return db;
}
