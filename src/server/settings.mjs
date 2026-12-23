// The Settings API. Reads come from config.json, the index and the caches, never from
// a new gh or localci call. The one write patches an allowlist of keys onto config.json as the file has them, so
// unknown and untouched keys stay as the user wrote them, and writes nothing outside the data dir.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJson, readSessionFiles } from '../hooks/session-files.mjs';
import { SETTING_KEYS, configFrom, settingError } from '../index/config.mjs';
import { globMatcher } from '../index/glob.mjs';
import { configProject, unplacedSuggestions } from '../index/projects.mjs';
import { HttpError } from './server.mjs';
import { replaceFile } from '../platform/files.mjs';

const TOOLS = ['claude', 'cursor'];
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// A refused write: `status` 400 or 409, and what the app shows under the field.
export class SettingsError extends HttpError {
  constructor(status, error, { field = null, message = null } = {}) {
    super(status, error);
    this.detail = { field, message };
  }
}

// Recent CPU use, as a share of one core: the CPU time between a kept sample and now, over the wall time between
// them. `sample()` runs every CPU_SAMPLE_MS and keeps the last two, so one is always a few seconds old; until one is
// at least CPU_MIN_WINDOW_MS old there is no figure (a share over a few milliseconds says nothing).
export const CPU_SAMPLE_MS = 5000;
const CPU_MIN_WINDOW_MS = 1000;

export function cpuMeter({ usage = process.cpuUsage, clock = () => performance.now() } = {}) {
  let older = null;
  let newer = null;
  const take = () => {
    const { user, system } = usage();
    return { at: clock(), micros: user + system };
  };
  return {
    sample() {
      older = newer;
      newer = take();
    },
    share() {
      const current = take();
      const base = [newer, older].find((s) => s && current.at - s.at >= CPU_MIN_WINDOW_MS);
      return base ? (current.micros - base.micros) / 1000 / (current.at - base.at) : null;
    },
  };
}

export const versionOf =(text) => (text === null ? 'none' : createHash('sha256').update(text).digest('hex'));

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new SettingsError(409, `config.json cannot be read (${error.code ?? error.name})`, { message: 'No se pudo leer config.json.' });
  }
}

const getPath = (object, key) => key.split('.').reduce((at, part) => (isObject(at) ? at[part] : undefined), object);

function setPath(object, key, value) {
  const [head, tail] = key.split('.');
  if (!tail) object[head] = value;
  else object[head] = { ...(isObject(object[head]) ? object[head] : {}), [tail]: value };
}

const real = (value) => {
  try {
    return fs.realpathSync(value);
  } catch {
    return null;
  }
};

const inside = (child, parent) => child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

// `~/…` or absolute; an existing folder whose real path is inside the home folder and is not the home folder itself.
// These bound what cleanup may delete.
function rootError(value, homeFolder) {
  const bad = (error, message) => new SettingsError(400, error, { field: 'roots', message });
  const expanded = value === '~' ? homeFolder : value.startsWith('~/') ? path.join(homeFolder, value.slice(2)) : value;
  if (!path.isAbsolute(expanded)) return bad('a root is an absolute path or starts with ~/', 'Escribí una ruta absoluta o que empiece con ~/.');
  let stat;
  try {
    stat = fs.statSync(expanded);
  } catch {
    return bad('that folder does not exist', 'Esa carpeta no existe.');
  }
  if (!stat.isDirectory()) return bad('that path is a file, not a folder', 'Esa ruta es un archivo, no una carpeta.');
  const full = real(expanded);
  const home = real(homeFolder);
  if (!full || !home || full === path.parse(full).root) return bad('a root cannot be /', 'No puede ser la raíz del disco.');
  if (full === home) return bad('a root cannot be the home folder itself', 'No puede ser tu carpeta personal entera: elegí una carpeta dentro.');
  if (!inside(full, home)) return bad('a root must be inside the home folder', 'Tiene que estar dentro de tu carpeta personal.');
  return null;
}

// config.json as the file has it: its version, and its own object ({} when there is none). A write patches this, so
// what it was read from is what the write checks it against.
export function readConfigFile(home) {
  const text = readText(path.join(home, 'config.json'));
  return { version: versionOf(text), user: parseUser(text) };
}

function parseUser(text) {
  try {
    const user = text === null ? {} : JSON.parse(text);
    configFrom(user);
    return user;
  } catch (error) {
    // A file broken on disk is the user's to fix: overwriting it would lose what they wrote.
    throw new SettingsError(409, `config.json is invalid on disk: ${error.reason ?? 'not valid JSON'}`, { message: 'config.json tiene un error: arreglalo a mano.' });
  }
}

// The one write of config.json, for the app and the CLI. `patch` maps allowlisted keys (dotted, as in config.json) to
// their new values. Read, check, validate and rename happen in one synchronous run, so two writes in one process
// cannot interleave, and a `version` that is no longer the file's is refused. `home`: the data dir. `homeFolder`:
// the user's home, which new roots must be inside. Returns the version written; throws SettingsError.
export function writeConfig({ home, homeFolder, version, patch }) {
  const file = path.join(home, 'config.json');
  if (typeof version !== 'string' || !isObject(patch) || !Object.keys(patch).length) {
    throw new SettingsError(400, 'send { version, patch } with at least one key');
  }
  for (const key of Object.keys(patch)) {
    if (!SETTING_KEYS.includes(key)) throw new SettingsError(400, `${key} cannot be changed from the app`, { field: key, message: 'Ese ajuste no se cambia desde la app.' });
  }
  const text = readText(file);
  if (versionOf(text) !== version) {
    throw new SettingsError(409, 'config.json changed since it was read: read it again', { message: 'Otra ventana cambió los ajustes. Probá de nuevo.' });
  }
  const user = parseUser(text);
  for (const [key, value] of Object.entries(patch)) {
    const wrong = settingError(key, value);
    if (wrong) throw new SettingsError(400, wrong.error, { field: key, message: wrong.message });
  }
  if (patch.roots) {
    // Only new entries meet the disk rules: a root the user wrote by hand stays theirs.
    const before = new Set(Array.isArray(user.roots) ? user.roots : []);
    for (const value of patch.roots.filter((root) => !before.has(root))) {
      const wrong = rootError(value, homeFolder);
      if (wrong) throw wrong;
    }
  }
  const next = structuredClone(user);
  for (const [key, value] of Object.entries(patch)) setPath(next, key, value);
  try {
    configFrom(next);
  } catch (error) {
    throw new SettingsError(400, error.reason ?? 'the result is not a valid config', { message: 'Ese cambio deja config.json inválido.' });
  }
  const out = `${JSON.stringify(next, null, 2)}\n`;
  let mode = 0o600;
  try {
    mode = fs.statSync(file).mode & 0o777;
  } catch {
    // A new file is private.
  }
  const temp = path.join(home, `.config.json.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(temp, out, { mode, flag: 'wx' });
    fs.chmodSync(temp, mode);
    replaceFile(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
  return { version: versionOf(out) };
}

// `home`: the data dir. `homeFolder`: the user's home, which roots must be inside. `onWrite(version)`: told after
// every write, so the daemon can re-read the config, re-arm its watchers and tell the open pages. `restart()`: the
// daemon's own; it runs after the answer is sent. `daemon()`: { pid, startedAt }. `cpu`: the cpuMeter it samples
// until `close()`.
export function createSettings({
  db, home, config, homeFolder = os.homedir(), onWrite = () => {}, restart = null, daemon = () => ({}),
  cpu = cpuMeter(),
}) {
  const file = path.join(home, 'config.json');
  cpu.sample();
  const sampler = setInterval(() => cpu.sample(), CPU_SAMPLE_MS);
  sampler.unref();

  function integrations() {
    const installed = (() => {
      try {
        return readJson(path.join(home, 'install.json')) ?? {};
      } catch {
        return {};
      }
    })();
    let sessions = [];
    try {
      sessions = readSessionFiles(home);
    } catch {
      // No session files read as no events.
    }
    const tools = Object.fromEntries(TOOLS.map((tool) => {
      const last = sessions.filter((s) => s.tool === tool && s.lastEvent).map((s) => s.lastEvent).sort().at(-1) ?? null;
      return [tool, { installed: Boolean(installed[tool]), installedAt: installed[tool]?.at ?? null, lastEvent: last }];
    }));
    // The collectors' cache only: a missing tool is a cached error, never a new call.
    const cachedTool = (where, missing) => {
      try {
        const row = db.prepare(`SELECT error, fetched_at FROM cache WHERE ${where} AND fetched_at IS NOT NULL ORDER BY fetched_at DESC LIMIT 1`).get();
        if (!row) return { found: null, lastOutcome: null, at: null };
        return { found: row.error !== missing, lastOutcome: row.error ?? 'ok', at: new Date(row.fetched_at).toISOString() };
      } catch {
        return { found: null, lastOutcome: null, at: null };
      }
    };
    return {
      ...tools,
      gh: cachedTool("key LIKE 'gh:%'", 'gh is not installed'),
      localci: cachedTool("key = 'localci'", 'localci is not installed'),
    };
  }

  function projects(current) {
    const rows = db.prepare('SELECT name, identity, project, source, path, root, main FROM repos WHERE main = 1').all();
    const names = [...new Set(rows.map((r) => r.name))].sort();
    const confirmed = Object.entries(current.projects ?? {}).map(([name, globs]) => {
      const match = globMatcher(globs);
      return { name, globs, repos: names.filter((repo) => match(repo)) };
    });
    const detected = new Map();
    for (const row of rows) {
      // Placed by config.json now, whatever the index last said.
      if (configProject(row.name, current) || !['nested', 'claude'].includes(row.source)) continue;
      if (!detected.has(row.project)) {
        const [first] = path.relative(row.root, row.path).split(path.sep);
        const folder = row.source === 'nested' ? path.join(row.root, first) : null;
        detected.set(row.project, { name: row.project, source: row.source, folder: folder && tilde(folder), repos: new Set() });
      }
      detected.get(row.project).repos.add(row.name);
    }
    const suggestions = unplacedSuggestions(db, current);
    return {
      confirmed,
      detected: [...detected.values()].map((d) => ({ ...d, repos: [...d.repos].sort() })).sort((a, b) => a.name.localeCompare(b.name)),
      suggestions,
      repos: names,
    };
  }

  const tilde = (full) => {
    const homeReal = real(homeFolder) ?? homeFolder;
    return full === homeReal ? '~' : inside(full, homeReal) ? `~/${path.relative(homeReal, full)}` : full;
  };

  // One row per roots entry, with what the index holds under it.
  function roots(current) {
    const repos = db.prepare('SELECT count(DISTINCT identity) AS n FROM repos WHERE root = ? AND main = 1');
    const roadmaps = db.prepare('SELECT count(*) AS n FROM roadmaps WHERE duplicate_of IS NULL AND substr(path, 1, ?) = ?');
    return current.roots.map((value) => {
      const expanded = value === '~' ? homeFolder : value.startsWith('~/') ? path.join(homeFolder, value.slice(2)) : value;
      const full = real(expanded);
      const prefix = full && full + path.sep;
      return {
        value,
        exists: Boolean(full),
        repos: full ? repos.get(full).n : 0,
        roadmaps: full ? roadmaps.get(prefix.length, prefix).n : 0,
      };
    });
  }

  function read() {
    const text = readText(file);
    let user = {};
    try {
      user = text === null ? {} : JSON.parse(text);
    } catch {
      // The daemon keeps the last good config; the page says the file is broken.
    }
    const current = config();
    const sources = SETTING_KEYS.filter((key) => getPath(user, key) !== undefined);
    const { pid = process.pid, startedAt = null } = daemon();
    const part = (what) => {
      try {
        return what();
      } catch {
        return null;
      }
    };
    return {
      version: versionOf(text),
      config: current,
      sources,
      roots: part(() => roots(current)) ?? [],
      integrations: part(integrations) ?? {},
      daemon: { pid, startedAt, cpuShare: cpu.share(), rss: process.memoryUsage.rss() },
      projects: part(() => projects(current)) ?? { confirmed: [], detected: [], suggestions: [], repos: [] },
    };
  }

  function write(body) {
    const { version: written } = writeConfig({ home, homeFolder, version: body.version, patch: body.patch });
    onWrite(written, Object.keys(body.patch));
    return read();
  }

  return {
    read,
    write,
    // Answers first; the daemon restarts once the answer is out.
    restart() {
      if (!restart) throw new SettingsError(409, 'this process cannot restart itself');
      setTimeout(() => restart(), 100).unref?.();
      return { ok: true };
    },
    close() {
      clearInterval(sampler);
    },
  };
}
