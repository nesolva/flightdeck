import fs from 'node:fs';
import path from 'node:path';
import { claudeLinks } from './claude-projects.mjs';
import { expandHome } from './config.mjs';
import { transaction } from './db.mjs';
import { MAX_BYTES, PARSER_VERSION, parseRoadmap, parseTaskFile } from './parse.mjs';
import { isWithin } from './paths.mjs';
import { assignProjects, configProject, suggestPrefixGroups } from './projects.mjs';
import { scanRoot } from './scan.mjs';

// Per open index, the `.md` files read and found not to be roadmaps, so a daemon reads one again only once it
// changes. A one-shot command starts with none.
const notRoadmaps = new WeakMap();

const statFile = (file) => {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() ? stat : null;
  } catch {
    return null;
  }
};

export function resolveRoot(value, cwd = process.cwd()) {
  const full = path.resolve(cwd, expandHome(value));
  try {
    return fs.statSync(full).isDirectory() ? fs.realpathSync(full) : null;
  } catch {
    return null;
  }
}

// A row's task file: its link, else `tasks/<id>.md`. It must be a `.md` inside the repo or the roadmap folder,
// so a roadmap cannot make `fdeck show` print any file on the machine.
function taskFile(row, dir, bounds) {
  const target = row.link?.split('#')[0] || (row.tid ? `tasks/${row.tid}.md` : null);
  if (!target || /^[a-z][\w+.-]*:/i.test(target)) return null;
  const full = path.resolve(dir, expandHome(target));
  if (!full.endsWith('.md')) return null;
  const stat = statFile(full);
  if (!stat || stat.size > MAX_BYTES) return null;
  let actual;
  try {
    actual = fs.realpathSync(full);
  } catch {
    // Gone between the stat and here.
    return null;
  }
  return bounds.some((bound) => isWithin(bound, actual)) ? { path: actual, mtime: stat.mtimeMs } : null;
}

// One task file that cannot be read must not stop the whole reindex.
function readDetail(file) {
  try {
    return JSON.stringify(parseTaskFile(fs.readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
}

// Brings a roadmap's task rows up to date with their files. Returns true when any of them changed.
function refreshTasks(db, roadmap, dir, bounds, force) {
  const rows = db.prepare('SELECT ord, tid, link, file, file_mtime FROM tasks WHERE roadmap = ?').all(roadmap);
  const update = db.prepare('UPDATE tasks SET file = ?, file_mtime = ?, detail = ? WHERE roadmap = ? AND ord = ?');
  let changed = false;
  for (const row of rows) {
    const found = taskFile(row, dir, bounds);
    const same = (found?.path ?? null) === row.file && (found?.mtime ?? null) === row.file_mtime;
    if (same && !force) continue;
    const detail = found ? readDetail(found.path) : null;
    update.run(found?.path ?? null, found?.mtime ?? null, detail, roadmap, row.ord);
    changed ||= !same;
  }
  return changed;
}

function writeRoadmap(db, file, parsed, mtime) {
  db.prepare('DELETE FROM roadmaps WHERE path = ?').run(file);
  db.prepare(
    `INSERT INTO roadmaps (path, dir, slug, repo, title, goal, plan, plan_path, error, questions, releases, phases, mtime,
       parser, replaced)
     VALUES (?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    file,
    path.dirname(file),
    parsed.title,
    parsed.goal,
    parsed.plan,
    parsed.planPath,
    parsed.error,
    JSON.stringify(parsed.questions),
    JSON.stringify(parsed.releases.map((text, i) => ({ text, phase: parsed.releasePhases[i] }))),
    JSON.stringify(parsed.phases),
    mtime,
    PARSER_VERSION,
    parsed.replaced ? 1 : 0,
  );
  const insert = db.prepare(
    `INSERT INTO tasks (roadmap, ord, tid, title, link, repo, depends, status, raw_status, prs, note, phase)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  parsed.tasks.forEach((task, ord) => {
    insert.run(file, ord, task.id, task.title, task.link, task.repo, task.depends, task.status, task.rawStatus,
      JSON.stringify(task.prs), task.note, task.phase);
  });
}

// Where a roadmap lives: its repo, or the first folder under the root when no checkout holds it.
function placement(found, config) {
  const dir = path.dirname(found.path);
  if (found.repo) return { repo: found.repo.name, repoPath: found.repo.path, identity: found.repo.identity };
  const [first] = path.relative(found.root, dir).split(path.sep).filter(Boolean);
  const repo = first ?? path.basename(found.root);
  return { repo, repoPath: null, identity: null, project: configProject(repo, config) ?? repo };
}

function assignAllProjects(db, config) {
  const repos = db.prepare('SELECT * FROM repos').all().map((r) => ({ ...r, main: r.main === 1 }));
  const assigned = assignProjects(repos, config, claudeLinks(repos));
  const update = db.prepare('UPDATE repos SET project = ?, source = ? WHERE path = ?');
  const apply = db.prepare('UPDATE roadmaps SET project = ? WHERE repo_path = ?');
  for (const [repoPath, { project, source }] of assigned) {
    update.run(project, source, repoPath);
    apply.run(project, repoPath);
  }
}

const realOrSame = (value) => {
  try {
    return fs.realpathSync(value);
  } catch {
    return path.resolve(value);
  }
};

// Keeps one copy per (repo identity, roadmap folder name, file name) across checkouts. Losers stay, marked, so their
// mtimes are still known. Two roadmaps of the same checkout are never copies of each other.
function markDuplicates(db) {
  db.exec('UPDATE roadmaps SET duplicate_of = NULL');
  const rows = db
    .prepare(
      `SELECT r.path, r.dir, r.repo_path, r.identity, r.plan_path, p.main, p.name, p.origin
       FROM roadmaps r JOIN repos p ON p.path = r.repo_path`,
    )
    .all();
  const groups = new Map();
  for (const row of rows) {
    const folder = row.dir === row.repo_path ? '.' : path.basename(row.dir);
    const key = `${row.identity}\0${folder}\0${path.basename(row.path)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const mark = db.prepare('UPDATE roadmaps SET duplicate_of = ? WHERE path = ?');
  for (const group of groups.values()) {
    const planned = new Set(group.filter((r) => r.plan_path).map((r) => realOrSame(expandHome(r.plan_path))));
    const rank = (r) => [
      planned.has(r.dir) || planned.has(r.path) ? 0 : 1,
      r.main ? 0 : 1,
      r.origin && path.basename(r.origin) === path.basename(r.repo_path).toLowerCase() ? 0 : 1,
      r.repo_path.length,
    ];
    const compare = (a, b) => {
      const [x, y] = [rank(a), rank(b)];
      const at = x.findIndex((value, i) => value !== y[i]);
      return at === -1 ? (a.path < b.path ? -1 : 1) : x[at] - y[at];
    };
    const winner = [...group].sort(compare)[0];
    for (const row of group) {
      if (row.repo_path !== winner.repo_path) mark.run(winner.path, row.path);
    }
  }
}

// Scans `roots` and brings the index up to date. Only what lies under those roots is replaced, unless
// `prune` is true (a full reindex of the configured roots), which also drops anything outside them.
export function reindex(db, config, roots, { prune = false } = {}) {
  const scans = roots.map((root) => scanRoot(root, config.exclude));
  const repos = new Map(scans.flatMap((s) => s.repos).map((repo) => [repo.path, repo]));
  const candidates = new Map(scans.flatMap((s) => s.candidates).map((found) => [found.path, found]));
  // What lies under a folder that could not be read is unknown, not gone: its rows stay.
  const unreadableDirs = scans.flatMap((s) => s.unreadableDirs);
  const unreadableRoots = roots.filter((root) => unreadableDirs.includes(root));
  const inScope = (value) =>
    (prune || roots.some((root) => isWithin(root, value))) && !unreadableDirs.some((dir) => isWithin(dir, value));

  return transaction(db, () => {
    const stats = { parsed: 0, unchanged: 0, unreadable: scans.reduce((n, s) => n + s.unreadable, 0), unreadableRoots };
    const known = new Map(db.prepare('SELECT path, mtime, parser FROM roadmaps').all().map((r) => [r.path, r]));
    const kept = new Set();
    const plain = notRoadmaps.get(db) ?? new Map();
    notRoadmaps.set(db, plain);
    for (const [file, found] of candidates) {
      const stat = statFile(file);
      if (!stat) continue;
      const before = known.get(file);
      const seen = plain.get(file);
      if (!before && seen?.mtime === stat.mtimeMs && seen.size === stat.size) continue;
      // A roadmap already indexed that cannot be used now stays, marked, and is read again on the next run.
      const keep = (reason) => {
        stats.unreadable += 1;
        if (!before) return false;
        db.prepare('UPDATE roadmaps SET error = ?, mtime = 0 WHERE path = ?').run(reason, file);
        return true;
      };
      let fresh = !before || before.mtime !== stat.mtimeMs || before.parser !== PARSER_VERSION;
      if (stat.size > MAX_BYTES) {
        // A large file never indexed and not named ROADMAP.md is not taken for a roadmap, nor reported.
        if (!before && path.basename(file) !== 'ROADMAP.md') continue;
        if (!keep('too large to read (over 2 MB)')) continue;
        fresh = false;
      } else if (fresh) {
        let text;
        try {
          text = fs.readFileSync(file, 'utf8');
        } catch {
          if (!keep('cannot be read (permission denied or gone)')) continue;
          text = null;
        }
        if (text === null) fresh = false;
        else {
          const parsed = parseRoadmap(text);
          if (!parsed) {
            plain.set(file, { mtime: stat.mtimeMs, size: stat.size });
            continue;
          }
          writeRoadmap(db, file, parsed, stat.mtimeMs);
        }
      }
      kept.add(file);
      const place = placement(found, config);
      const dir = path.dirname(file);
      const name = path.basename(file);
      const slug = name === 'ROADMAP.md' ? path.basename(dir) : path.basename(name, '.md').toLowerCase();
      db.prepare('UPDATE roadmaps SET slug = ?, repo = ?, repo_path = ?, identity = ?, project = ? WHERE path = ?')
        .run(slug, place.repo, place.repoPath, place.identity, place.project ?? null, file);
      const bounds = [dir, place.repoPath].filter(Boolean);
      const tasksChanged = refreshTasks(db, file, dir, bounds, fresh);
      stats[fresh || tasksChanged ? 'parsed' : 'unchanged'] += 1;
    }

    for (const file of plain.keys()) {
      if (inScope(file) && !candidates.has(file)) plain.delete(file);
    }

    const removeRoadmap = db.prepare('DELETE FROM roadmaps WHERE path = ?');
    for (const file of known.keys()) {
      if (inScope(file) && !kept.has(file)) removeRoadmap.run(file);
    }
    const removeRepo = db.prepare('DELETE FROM repos WHERE path = ?');
    for (const { path: repoPath } of db.prepare('SELECT path FROM repos').all()) {
      if (inScope(repoPath)) removeRepo.run(repoPath);
    }
    const insertRepo = db.prepare(
      'INSERT OR REPLACE INTO repos (path, name, identity, origin, main, root) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (const repo of repos.values()) {
      insertRepo.run(repo.path, repo.name, repo.identity, repo.origin, repo.main ? 1 : 0, repo.root);
    }
    assignAllProjects(db, config);
    markDuplicates(db);

    const count = (where) => db.prepare(`SELECT count(*) AS n FROM roadmaps WHERE ${where}`).get().n;
    const allRepos = db.prepare('SELECT * FROM repos').all().map((r) => ({ ...r, main: r.main === 1 }));
    return {
      ...stats,
      roadmaps: count('duplicate_of IS NULL'),
      unparsed: count('duplicate_of IS NULL AND error IS NOT NULL'),
      duplicates: count('duplicate_of IS NOT NULL'),
      repos: allRepos.length,
      suggestions: suggestPrefixGroups(allRepos, config.projectsIgnored),
    };
  });
}
