import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { main } from '../src/cli/_main.mjs';
import { changesIndex, indexedFiles } from '../src/daemon/watch.mjs';
import { loadConfig } from '../src/index/config.mjs';
import { openIndex } from '../src/index/db.mjs';
import { globMatcher } from '../src/index/glob.mjs';
import { linkSession } from '../src/index/link.mjs';
import { needsYou, openQuestions } from '../src/index/needs-you.mjs';
import { parseRoadmap } from '../src/index/parse.mjs';
import { loadRoadmaps } from '../src/index/query.mjs';
import { reindex } from '../src/index/reindex.mjs';

const temps = [];
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const HEADING = ['##', 'Phases and tasks'].join(' ');

function tempDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-')));
  temps.push(dir);
  return dir;
}

let clock = Date.now() / 1000;
// Each write gets its own mtime, so a rewrite within one tick of the file system still shows.
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  clock += 1;
  fs.utimesSync(file, clock, clock);
}

const doc = (rows, { title = 'Plan', preamble = '', extra = '' } = {}) => [
  `# ${title}`,
  preamble,
  HEADING,
  '| Task | Status |',
  '| --- | --- |',
  ...rows.map(([id, status]) => `| ${id} Work | ${status} |`),
  extra,
  '',
].join('\n');

async function workspace() {
  const base = tempDir();
  const root = path.join(base, 'roots');
  const home = path.join(base, 'home');
  const repo = path.join(root, 'acme-api');
  write(path.join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/acme-api.git\n');
  write(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  write(path.join(home, 'config.json'), JSON.stringify({ roots: [root] }));
  const config = loadConfig(home);
  const db = await openIndex(home);
  const run = () => reindex(db, config, [root], { prune: true });
  const load = () => loadRoadmaps(db, config);
  const get = (ref) => load().find((r) => r.ref === ref);
  const plan = (...parts) => path.join(repo, 'docs', 'plan', ...parts);
  return { base, root, home, repo, db, run, load, get, plan };
}

const THREE = ['ROADMAP.md', 'phase-2-search.md', 'phase-3-sync.md'];
const refs = (roadmaps) => roadmaps.map((r) => r.ref).sort();

test('roadmap files: several in one folder', async () => {
  const ws = await workspace();
  THREE.forEach((name, i) => write(ws.plan(name), doc([[`T-${i}01`, 'todo']])));
  assert.equal(ws.run().duplicates, 0);
  assert.deepEqual(ws.load().map((r) => [r.ref, r.slug]).sort(), [
    ['acme-api/phase-2-search', 'phase-2-search'],
    ['acme-api/phase-3-sync', 'phase-3-sync'],
    ['acme-api/plan', 'plan'],
  ]);
  // A second run changes nothing.
  assert.partialDeepStrictEqual(ws.run(), { roadmaps: 3, parsed: 0, unchanged: 3 });
});

test('roadmap files: copies by file name', async () => {
  const ws = await workspace();
  const tree = path.join(ws.root, 'acme-api-search');
  const gitDir = path.join(ws.repo, '.git', 'worktrees', 'search');
  write(path.join(gitDir, 'commondir'), '../..\n');
  write(path.join(tree, '.git'), `gitdir: ${gitDir}\n`);
  for (const name of THREE) {
    write(ws.plan(name), doc([['T-01', 'todo']]));
    write(path.join(tree, 'docs', 'plan', name), doc([['T-01', 'todo']]));
  }
  assert.partialDeepStrictEqual(ws.run(), { roadmaps: 3, duplicates: 3 });
  const copies = ws.db.prepare('SELECT path, duplicate_of FROM roadmaps WHERE duplicate_of IS NOT NULL ORDER BY path').all();
  assert.deepEqual(
    copies.map((row) => [row.path, row.duplicate_of]),
    THREE.map((name) => [path.join(tree, 'docs', 'plan', name), ws.plan(name)]),
  );
});

test('roadmap files: fenced and unparsed', async () => {
  const ws = await workspace();
  write(path.join(ws.repo, 'README.md'), `# Acme\n\n\`\`\`md\n${doc([['T-01', 'todo']])}\`\`\`\n`);
  write(ws.plan('example.md'), `# Example\n<!--\n${HEADING}\n-->\n`);
  write(ws.plan('notes.md'), `# Notes\n\n${HEADING}\n| Task | Owner |\n| --- | --- |\n| T-01 Work | Sam |\n`);
  ws.run();
  assert.deepEqual(ws.load().map((r) => [r.ref, r.state]), [['acme-api/notes', 'unparsed']]);
  assert.match(ws.load()[0].error, /no table with Task and Status columns/);
});

test('roadmap files: replaced', async () => {
  const ws = await workspace();
  const rows = [['T-100', 'todo'], ['T-101', 'in progress'], ['T-102', 'todo']];
  write(ws.plan('phase-3-sync.md'), doc(rows, { title: 'Sync' }));
  write(ws.plan('old.md'), doc([...rows.slice(0, 2), ['T-102', 'needs you']], {
    title: 'Old sync',
    preamble: '\n**Status: DEPRECATED 2026-01-05, superseded by phase-3-sync.md**\n',
    extra: '\n## Open questions\n- Which queue?',
  }));
  ws.run();
  const old = ws.get('acme-api/old');
  assert.equal(old.state, 'replaced');
  assert.deepEqual([needsYou(old), openQuestions(old)], [[], null]);
  assert.equal(ws.get('acme-api/phase-3-sync').state, 'in flight');

  const session = { identity: old.identity, title: 'T-101 Work', branch: null, mainCheckout: false };
  assert.equal(linkSession(session, ws.load()).roadmap.ref, 'acme-api/phase-3-sync');

  const show = async (what) => {
    let out = '';
    const stdout = { write: (text) => (out += text) };
    const code = await main(['show', what], { env: { FLIGHTDECK_HOME: ws.home }, cwd: ws.repo, stdout, stderr: stdout });
    assert.equal(code, 0, out);
    return out;
  };
  const named = await show('T-101');
  assert.match(named, /acme-api\/phase-3-sync/);
  assert.doesNotMatch(named, /matches|acme-api\/old/);
  assert.match(await show('acme-api/old'), /Old sync/);

  const replaced = (preamble, table) => parseRoadmap(doc([['T-01', 'todo']], { preamble }) + (table ?? '')).replaced;
  assert.deepEqual(['Status: superseded', '**Status:** Superseded', '__Status__: deprecated'].map((s) => replaced(s)),
    [true, true, true]);
  assert.deepEqual(
    ['Status: approved', '```\nStatus: superseded\n```', '<!-- Status: superseded -->', 'This one superseded v1.']
      .map((s) => replaced(s)),
    [false, false, false, false]);
  assert.equal(replaced('', '\n## History\nStatus: superseded\n'), false);

  // A retired plan whose table no longer reads is retired, not a problem to fix.
  write(ws.plan('broken.md'), `# Broken\nStatus: superseded\n\n${HEADING}\nGone.\n`);
  ws.run();
  assert.equal(ws.get('acme-api/broken').state, 'replaced');
});

test('roadmap files: done closes', async () => {
  const ws = await workspace();
  write(ws.plan('ROADMAP.md'), doc([['T-01', 'merged'], ['T-02', 'done'], ['T-03', '**done**, inconclusive']]));
  write(ws.plan('next.md'), doc([['T-11', 'done soon'], ['T-12', 'done']]));
  ws.run();
  const roadmap = ws.get('acme-api/plan');
  assert.equal(roadmap.state, 'done');
  assert.deepEqual(roadmap.tasks.map((t) => [t.status, t.note]),
    [['merged', ''], ['done', ''], ['done', 'inconclusive']]);
  const open = ws.get('acme-api/next');
  assert.notEqual(open.state, 'done');
  assert.deepEqual(open.tasks.map((t) => t.status), ['other', 'done']);
});

test('roadmap files: heading removed', async () => {
  const ws = await workspace();
  THREE.forEach((name) => write(ws.plan(name), doc([['T-01', 'todo']])));
  ws.run();
  write(ws.plan('phase-2-search.md'), '# Search\n\nNotes only.\n');
  ws.run();
  assert.deepEqual(refs(ws.load()), ['acme-api/phase-3-sync', 'acme-api/plan']);
  fs.rmSync(ws.plan('phase-3-sync.md'));
  ws.run();
  assert.deepEqual(refs(ws.load()), ['acme-api/plan']);
  // The same open index sees the heading come back, though it remembers the file as not a roadmap.
  write(ws.plan('phase-2-search.md'), doc([['T-01', 'todo']]));
  ws.run();
  assert.deepEqual(refs(ws.load()), ['acme-api/phase-2-search', 'acme-api/plan']);
});

test('roadmap files: watcher', async () => {
  const ws = await workspace();
  write(ws.plan('phase-2-search.md'), doc([['T-01', 'todo']]));
  ws.run();
  const index = indexedFiles(ws.db);
  write(ws.plan('phase-4.md'), doc([['T-01', 'todo']]));
  write(ws.plan('notes.md'), '# Notes\n\nPhases and tasks come later.\n');
  const excluded = globMatcher(['**/node_modules/**']);
  const changes = (name) => changesIndex(ws.root, path.relative(ws.root, ws.plan(name)), { excluded, index });
  assert.deepEqual(['phase-4.md', 'notes.md', 'gone.md', 'phase-2-search.md'].map(changes), [true, false, false, true]);
  // Its heading gone, or the whole file: still an event the index has to see.
  write(ws.plan('phase-2-search.md'), '# Search\n');
  assert.equal(changes('phase-2-search.md'), true);
  fs.rmSync(ws.plan('phase-2-search.md'));
  assert.equal(changes('phase-2-search.md'), true);
});

test('roadmap files: migration 007', async () => {
  const home = tempDir();
  const old = new DatabaseSync(path.join(home, 'index.sqlite'));
  for (const name of ['001-roadmaps', '002-sessions', '003-cache', '004-snoozes', '005-closed-sessions', '006-last-good']) {
    old.exec((await import(`../src/index/migrations/${name}.mjs`)).default);
  }
  old.exec('PRAGMA user_version = 6');
  old.exec(`INSERT INTO roadmaps (path, dir, slug, repo, title, goal, questions, releases, phases, mtime, parser)
    VALUES ('/srv/acme/ROADMAP.md', '/srv/acme', 'acme', 'acme-api', 'Plan', '', '[]', '[]', '[]', 1, 3)`);
  old.close();
  const db = await openIndex(home);
  assert.deepEqual(db.prepare('SELECT replaced FROM roadmaps').all().map((row) => row.replaced), [0]);
  db.close();
});

test('roadmap files: unreadable file', { skip: process.getuid?.() === 0 && 'root reads everything' }, async () => {
  const ws = await workspace();
  write(ws.plan('ROADMAP.md'), doc([['T-01', 'todo']]));
  write(ws.plan('locked.md'), doc([['T-02', 'todo']]));
  fs.chmodSync(ws.plan('locked.md'), 0o000);
  assert.partialDeepStrictEqual(ws.run(), { unreadable: 1, roadmaps: 1 });
  assert.deepEqual(refs(ws.load()), ['acme-api/plan']);
  // Readable again with the same mtime: it was never taken for a plain file.
  fs.chmodSync(ws.plan('locked.md'), 0o644);
  assert.partialDeepStrictEqual(ws.run(), { unreadable: 0, roadmaps: 2 });

  // A file already read as not a roadmap is not read again while it is unchanged: locking it shows nothing.
  write(ws.plan('notes.md'), '# Notes\n');
  ws.run();
  fs.chmodSync(ws.plan('notes.md'), 0o000);
  assert.equal(ws.run().unreadable, 0);
});
