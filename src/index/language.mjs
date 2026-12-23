// The language of what the daemon writes for the user: what was chosen in the settings, else the language of the browser
// that last opened the app, else the system's. A service has no language of its own to go by on every system.
import { languageFrom, wordsIn } from '../ui/words.js';

const KEY = 'app:language';

export function noteLanguage(db, header) {
  if (!db || !header) return;
  const found = languageFrom(header);
  if (db.prepare('SELECT value FROM cache WHERE key = ?').get(KEY)?.value === found) return;
  db.prepare('INSERT INTO cache (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY, found);
}

export function languageOf(db, config) {
  const { language = 'auto' } = config?.appearance ?? {};
  if (language !== 'auto') return language;
  return db?.prepare('SELECT value FROM cache WHERE key = ?').get(KEY)?.value ?? languageFrom(Intl.DateTimeFormat().resolvedOptions().locale);
}

export const wordsFor = (db, config) => wordsIn(languageOf(db, config));
