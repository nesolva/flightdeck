import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli/_main.mjs';
import { DEFAULTS, loadConfig } from '../src/index/config.mjs';
import { openIndex } from '../src/index/db.mjs';
import { normalizeOrigin } from '../src/index/git.mjs';
import { parseRoadmap, parseTaskFile } from '../src/index/parse.mjs';
import { loadRoadmaps } from '../src/index/query.mjs';
import { reindex } from '../src/index/reindex.mjs';
import { hiddenAsOld } from '../src/index/state.mjs';

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const DAY = 24 * 60 * 60 * 1000;
const temps = [];
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const fixture = (file) => fs.readFileSync(path.join(FIXTURES, 'roots', file), 'utf8');

function tempDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-')));
  temps.push(dir);
  return dir;
}

// Git cannot track a `.git` folder, so fixtures keep `dot-git` and each test gets a renamed copy. The copy sits
// under `.claude/worktrees/` on purpose: excludes must apply below a root, not to the folders above it.
function workspace() {
  const base = tempDir();
  const root = path.join(base, '.claude', 'worktrees', 'ws', 'roots');
  fs.cpSync(path.join(FIXTURES, 'roots'), root, { recursive: true });
  for (const entry of fs.readdirSync(root, { recursive: true })) {
    if (path.basename(entry) === 'dot-git') {
      fs.renameSync(path.join(root, entry), path.join(root, path.dirname(entry), '.git'));
    }
  }
  const home = path.join(base, 'home');
  fs.mkdirSync(home);
  fs.copyFileSync(path.join(FIXTURES, 'config.json'), path.join(home, 'config.json'));
  return { root, home, file: (...parts) => path.join(root, ...parts) };
}

async function indexed(ws = workspace()) {
  const config = loadConfig(ws.home);
  const db = await openIndex(ws.home);
  const run = (roots = [ws.root], options = { prune: true }) => reindex(db, config, roots, options);
  const load = (options) => loadRoadmaps(db, config, options);
  const get = (ref) => load().find((r) => r.ref === ref);
  return { ...ws, db, config, run, load, get, first: run() };
}

const CHECKOUT = 'acme-api/docs/features/checkout-v2';
const refs = (roadmaps) => roadmaps.map((r) => r.ref).sort();

test('reads a roadmap and a task file as written', () => {
  const roadmap = parseRoadmap(fixture(`${CHECKOUT}/ROADMAP.md`));
  assert.equal(roadmap.title, 'Checkout v2');
  assert.equal(roadmap.goal, 'Shoppers pay in one step, without leaving the cart.');
  assert.equal(roadmap.planPath, '/srv/work/acme-api/docs/features/checkout-v2');
  assert.match(roadmap.releases[0], /release\/checkout-v2-p1 .*last reviewed commit: abc1234$/);
  assert.deepEqual(roadmap.questions, []);
  assert.deepEqual(roadmap.tasks[0].prs, [{ label: '#12', url: 'https://git.example.com/acme/acme-api/pull/12' }]);
  assert.partialDeepStrictEqual(roadmap.tasks[1], {
    id: 'T-02', link: 'tasks/T-02.md', title: 'Pay endpoint', repo: 'acme-api', depends: 'T-01',
    status: 'in progress', note: 'retries `a|b` keys', phase: 'Phase 1: one-step payment',
  });

  const task = parseTaskFile(fixture(`${CHECKOUT}/tasks/T-02.md`));
  assert.partialDeepStrictEqual(task, {
    branch: 'feat/pay-endpoint', baseBranch: 'release/checkout-v2-p1', gate: 'none',
    reviewTier: 'read (moves money)', goal: 'One call pays a cart.',
  });
  assert.deepEqual(task.criteria, [
    { checked: true, text: 'A repeated key charges once — `npm test -- pay`' },
    { checked: false, text: 'A declined card returns its reason, and nothing is charged' },
  ]);
  assert.match(task.result, /## this heading is inside a code block\n1 passing/);
});

test('reads several phases and an extra track, and ignores comments and code blocks', () => {
  const roadmap = parseRoadmap(fixture('acme-web/docs/features/redesign/ROADMAP.md'));
  assert.equal(roadmap.error, null);
  assert.deepEqual(
    roadmap.tasks.map((t) => [t.id, t.status, t.phase]),
    [
      ['W-01', 'merged', 'Phase 1: layout'],
      // A `<!--` inside backticks in the row above must not swallow this one.
      ['W-02', 'merged', 'Phase 1: layout'],
      ['W-03', 'other', 'Phase 2: speed'],
      // A row without an id is kept: dropping it could make an unfinished roadmap look done.
      [null, 'todo', 'Phase 2: speed'],
      ['A-01', 'dropped', 'Parallel track: assets'],
    ],
  );
  assert.equal(roadmap.tasks[1].title, 'Header | footer');
  assert.deepEqual(roadmap.tasks[0].prs, [{ label: 'acme/acme-web#4', url: null }]);
  assert.deepEqual(roadmap.questions, ['Which breakpoint wins on tablets? Owner: design, by the end of the phase.']);
});

test('marks a task table it cannot read as unparsed instead of guessing', () => {
  const broken = parseRoadmap(fixture('legacy-app/docs/features/broken/ROADMAP.md'));
  assert.match(broken.error, /^line 7: row has 4 cells, header has 6$/);
  assert.deepEqual(broken.tasks, []);

  // A readable table elsewhere does not stand in for an unreadable one under the heading.
  const renamed = '## Phases and tasks\n| Task | State |\n|---|---|\n| T-1 a | todo |\n\n## Notes\n| Task | Status |\n|---|---|\n| T-9 b | merged |\n';
  assert.match(parseRoadmap(renamed).error, /no table with Task and Status/);

  assert.equal(parseRoadmap(fixture('acme-api/.planning/ROADMAP.md')), null);
});

test('a struck question is closed, whatever follows it, and an open one stays', () => {
  const text = [
    '## Open questions',
    '- ~~Which carrier ships first?~~ Cerrada: the local one.',
    '- ~~a~~',
    '- Who signs the refund? ~~Not finance.~~',
    '- ~~ is how this unfinished strike starts',
    '## Phases and tasks',
    '| Task | Status |',
    '|---|---|',
    '| T-01 Work | todo |',
  ].join('\n');
  assert.deepEqual(parseRoadmap(text).questions, [
    'Who signs the refund? ~~Not finance.~~', '~~ is how this unfinished strike starts',
  ]);
});

test('a release line written as text counts only inside the phases section, outside code and comments', () => {
  const text = [
    '## Decisions',
    'Release PR: release/other-p0 → main',
    '## Phases and tasks',
    '### Phase 1: pay',
    'Release PR: release/x-p1 → main',
    'The Release PR: release/mentioned-p1 is opened last.',
    '```',
    'Release PR: release/fenced-p1 → main',
    '```',
    '<!--',
    'Release PR: release/commented-p1 → main',
    '-->',
    '    Release PR: release/indented-p1 → main',
    '| Task | Status |',
    '|---|---|',
    '| T-01 Work | todo |',
    '## Log',
    'Release PR: release/logged-p1 → main',
  ].join('\n');
  // The comment is still read as a comment, which already counted before.
  assert.deepEqual(parseRoadmap(text).releases, ['Release PR: release/commented-p1 → main', 'Release PR: release/x-p1 → main']);
});

test('indexes one copy per repo, and none from excluded folders', async () => {
  const ws = workspace();
  const template = ws.file('acme-docs/skills/plan/templates/ROADMAP.md');
  fs.mkdirSync(path.dirname(template), { recursive: true });
  fs.writeFileSync(template, '# <Feature>: roadmap\n\n## Phases and tasks\n| Task | Status |\n|---|---|\n| T-01 Work | todo |\n');
  const index = await indexed(ws);
  assert.deepEqual(refs(index.load()), [
    'acme-api/checkout-v2', 'acme-cli/shipped', 'acme-docs/plan', 'acme-web/redesign', 'legacy-app/broken',
  ]);
  assert.equal(index.first.duplicates, 1);
  // The clone whose folder is named like the remote wins over `acme-api-copy`.
  assert.equal(index.get('acme-api/checkout-v2').tasks[1].status, 'in progress');
  assert.deepEqual(
    Object.fromEntries(index.load().map((r) => [r.ref, r.state])),
    {
      'acme-api/checkout-v2': 'in flight', 'acme-cli/shipped': 'done', 'acme-docs/plan': 'idle',
      'acme-web/redesign': 'unknown', 'legacy-app/broken': 'unparsed',
    },
  );
});

test('prefers the checkout the roadmap names in Plan:, over the main-looking one', async () => {
  const ws = workspace();
  const copy = ws.file('acme-api-copy/docs/features/checkout-v2');
  for (const checkout of ['acme-api', 'acme-api-copy']) {
    const file = ws.file(checkout, 'docs/features/checkout-v2/ROADMAP.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^Plan: .*$/m, `Plan: local · ${copy}`));
  }
  const index = await indexed(ws);
  assert.deepEqual(index.load().filter((r) => r.slug === 'checkout-v2').map((r) => r.dir), [copy]);
});

test('a linked worktree is a copy of its repo, even without a remote', async () => {
  const root = tempDir();
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  const plan = fixture('acme-docs/docs/plan/ROADMAP.md');
  write('solo/.git/config', '[core]\n');
  write('solo/.git/worktrees/wt/commondir', '../..\n');
  write('a-worktree/.git', `gitdir: ${root}/solo/.git/worktrees/wt\n`);
  write('solo/docs/plan/ROADMAP.md', plan);
  write('a-worktree/docs/plan/ROADMAP.md', plan);
  // Two plans with one folder name inside one checkout are different roadmaps.
  write('solo/packages/web/docs/plan/ROADMAP.md', plan);

  const index = await indexed({ root, home: tempDir() });
  assert.deepEqual(refs(index.load()), ['solo/plan', 'solo/plan']);
  assert.equal(index.first.duplicates, 1);
  assert.ok(index.load().every((r) => r.dir.startsWith(path.join(root, 'solo'))));
});

test('groups projects by config first, then nested folders, and only suggests prefixes', async () => {
  const index = await indexed();
  const projects = Object.fromEntries(
    index.db.prepare('SELECT path, project FROM repos').all()
      .map((r) => [path.relative(index.root, r.path), r.project]),
  );
  assert.deepEqual(projects, {
    'acme-api': 'Acme', 'acme-api-copy': 'Acme', 'shop/payments': 'shop', 'shop/storefront': 'shop',
    'globex-android': 'globex-android', 'globex-ios': 'globex-ios',
  });
  assert.deepEqual(index.first.suggestions, [{ prefix: 'globex', repos: ['globex-android', 'globex-ios'] }]);
  // No checkout holds this one, and config still applies to its folder.
  assert.equal(index.get('acme-web/redesign').project, 'Acme');
});

test('a repo\'s Claude settings tie other repos into one project', async () => {
  const ws = workspace();
  const settings = (repo, file, directories) => {
    fs.mkdirSync(ws.file(repo, '.claude'), { recursive: true });
    fs.writeFileSync(ws.file(repo, '.claude', file), JSON.stringify({ permissions: { additionalDirectories: directories } }));
  };
  const projects = (index) =>
    Object.fromEntries(
      index.db.prepare('SELECT path, project FROM repos').all().map((r) => [path.relative(ws.root, r.path), r.project]),
    );

  // A folder inside a repo counts for that repo. A second clone of the same repo and a `.claude` folder do not.
  fs.mkdirSync(ws.file('globex-android/app'));
  fs.mkdirSync(ws.file('shop/payments/.claude'));
  settings('globex-ios', 'settings.json', ['../globex-android/app', '../shop/payments/.claude']);
  settings('acme-api', 'settings.json', ['../acme-api-copy']);
  const index = await indexed(ws);
  assert.partialDeepStrictEqual(projects(index), {
    'globex-ios': 'globex-ios', 'globex-android': 'globex-ios', 'shop/payments': 'shop', 'acme-api': 'Acme',
  });
  assert.deepEqual(index.first.suggestions, []);

  // A tie into a nested project joins it, through the repos already tied together. Config still wins.
  settings('globex-android', 'settings.local.json', ['../shop/storefront', '../acme-api']);
  index.run();
  assert.partialDeepStrictEqual(projects(index), {
    'globex-ios': 'shop', 'globex-android': 'shop', 'shop/storefront': 'shop', 'acme-api': 'Acme',
  });
});

test('reindex re-reads only what changed, including task files alone', async () => {
  const index = await indexed();
  assert.equal(index.run().parsed, 0);

  const touch = (file, text) => {
    fs.writeFileSync(file, text);
    // A distinct mtime even on a coarse filesystem clock.
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
  };
  const criteria = () => index.get('acme-api/checkout-v2').tasks.map((t) => t.detail?.criteria[0]?.checked ?? null);
  assert.deepEqual(criteria(), [true, true, false]);
  const third = index.file(CHECKOUT, 'tasks/T-03.md');
  touch(third, fs.readFileSync(third, 'utf8').replace('- [ ]', '- [x]'));
  assert.equal(index.run().parsed, 1);
  assert.deepEqual(criteria(), [true, true, true]);

  fs.rmSync(third);
  index.run();
  assert.deepEqual(criteria(), [true, true, null]);

  fs.rmSync(index.file('acme-docs/docs/plan/ROADMAP.md'));
  index.run();
  assert.equal(index.get('acme-docs/plan'), undefined);

  // Rows an older parser wrote are read again, once. The number is literal, so a forgotten bump fails here.
  index.db.prepare('UPDATE roadmaps SET parser = 1').run();
  assert.equal(index.run().parsed, index.db.prepare('SELECT count(*) AS n FROM roadmaps').get().n);
  assert.equal(index.run().parsed, 0);
});

test('reindex --root replaces only what lies under it', async () => {
  const index = await indexed();
  fs.rmSync(index.file('acme-cli/docs/features/shipped/ROADMAP.md'));
  fs.rmSync(index.file('acme-docs/docs/plan/ROADMAP.md'));
  index.run([index.file('acme-cli')], { prune: false });
  assert.deepEqual(
    refs(index.load()),
    ['acme-api/checkout-v2', 'acme-docs/plan', 'acme-web/redesign', 'legacy-app/broken'],
  );
});

test('a task link cannot reach files outside its repo', async () => {
  const ws = workspace();
  fs.writeFileSync(path.join(ws.root, 'outside.md'), '## Goal\nprivate notes\n');
  const file = ws.file(CHECKOUT, 'ROADMAP.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('(tasks/T-01.md)', '(../../../../outside.md)'));
  const index = await indexed(ws);
  assert.equal(index.get('acme-api/checkout-v2').tasks[0].detail, null);
});

test('an untouched unfinished roadmap is stuck, and an old done one is hidden', async () => {
  const index = await indexed();
  const states = (now) => Object.fromEntries(index.load({ now }).map((r) => [r.slug, r.state]));
  const later = Date.now() + (DEFAULTS.staleDays + 1) * DAY;
  // The redesign's open question is not a wait: it ages like the rest.
  assert.partialDeepStrictEqual(states(later), { 'checkout-v2': 'stuck', plan: 'stuck', shipped: 'done', redesign: 'stuck' });

  const old = Date.now() + (DEFAULTS.doneHiddenDays + 1) * DAY;
  const hidden = index.load({ now: old }).filter((r) => hiddenAsOld(r, { now: old, doneHiddenDays: DEFAULTS.doneHiddenDays }));
  assert.deepEqual(refs(hidden), ['acme-cli/shipped']);
});

test('the same remote matches across URL forms, without credentials', () => {
  for (const url of [
    'git@git.example.com:Acme/acme-api.git',
    'https://user:token@git.example.com/acme/acme-api',
    'ssh://git@git.example.com/acme/acme-api.git/',
  ]) {
    assert.equal(normalizeOrigin(url), 'git.example.com/acme/acme-api', url);
  }
});

async function fdeck(home, cwd, ...argv) {
  let out = '';
  let err = '';
  const code = await main(argv, {
    env: { FLIGHTDECK_HOME: home },
    cwd,
    stdout: { write: (text) => (out += text) },
    stderr: { write: (text) => (err += text) },
  });
  return { code, lines: out.split('\n').filter(Boolean), err };
}

test('reading without an index fails with a hint and creates nothing', async () => {
  const home = path.join(tempDir(), 'home');
  const run = await fdeck(home, tempDir(), 'roadmaps');
  assert.equal(run.code, 1);
  assert.match(run.err, /run fdeck reindex/);
  assert.equal(fs.existsSync(home), false);
});

test('show resolves a repeated task id from the current repo, else lists the candidates', async () => {
  const index = await indexed();
  const elsewhere = tempDir();
  const ambiguous = await fdeck(index.home, elsewhere, 'show', 'T-02', '--json');
  assert.equal(ambiguous.code, 2);
  assert.deepEqual(
    ambiguous.lines.map((line) => JSON.parse(line)).map((c) => `${c.type} ${c.ref}`).sort(),
    ['candidate acme-api/checkout-v2', 'candidate acme-docs/plan'],
  );

  const here = await fdeck(index.home, index.file('acme-api'), 'show', 'T-02', '--json');
  assert.equal(here.code, 0);
  assert.partialDeepStrictEqual(JSON.parse(here.lines[0]), {
    type: 'task', ref: 'acme-api/checkout-v2', id: 'T-02', status: 'in progress', branch: 'feat/pay-endpoint',
  });
});

test('a long list stops at ten lines and counts what it left out', async () => {
  const root = tempDir();
  for (let i = 0; i < 12; i++) {
    const dir = path.join(root, `acme-${i}`, 'docs', 'plan');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ROADMAP.md'), fixture('acme-docs/docs/plan/ROADMAP.md'));
  }
  const index = await indexed({ root, home: tempDir() });
  const run = await fdeck(index.home, root, 'roadmaps');
  assert.equal(run.lines.length, 10);
  assert.equal(run.lines.at(-1), '… 3 more: fdeck roadmaps --all');
});

const canLockFiles = process.getuid?.() !== 0;

test('a root or folder that cannot be read keeps its rows, and says so', { skip: !canLockFiles && 'root ignores permissions' }, async () => {
  const index = await indexed();
  const before = refs(index.load());
  const lock = (dir) => fs.chmodSync(dir, 0o000);
  const unlock = (dir) => fs.chmodSync(dir, 0o755);
  try {
    lock(index.file('acme-web'));
    const partial = index.run();
    assert.equal(partial.unreadable, 1);
    assert.deepEqual(refs(index.load()), before);
    unlock(index.file('acme-web'));

    lock(index.root);
    const whole = index.run();
    assert.deepEqual(whole.unreadableRoots, [index.root]);
    assert.deepEqual(refs(index.load()), before);
  } finally {
    unlock(index.root);
    unlock(index.file('acme-web'));
  }
  assert.deepEqual(index.run().unreadableRoots, []);
});

test('a roadmap that cannot be read or is too big keeps its row, marked unparsed, until it can be', { skip: !canLockFiles && 'root ignores permissions' }, async () => {
  const index = await indexed();
  const file = index.file('acme-docs/docs/plan/ROADMAP.md');
  const text = fs.readFileSync(file, 'utf8');
  const touch = () => fs.utimesSync(file, new Date(), new Date(Date.now() + 5000 + Math.random() * 1000));
  const row = () => index.get('acme-docs/plan');
  assert.equal(row().error, null);

  fs.chmodSync(file, 0o000);
  touch();
  try {
    index.run();
    assert.match(row().error, /cannot be read/);
  } finally {
    fs.chmodSync(file, 0o644);
  }
  index.run();
  assert.equal(row().error, null, 'read again once it can be, though its mtime did not change');

  fs.writeFileSync(file, `${text}\n${'<!-- pad -->\n'.repeat(200_000)}`);
  touch();
  index.run();
  assert.match(row().error, /too large/);
  fs.writeFileSync(file, text);
  touch();
  index.run();
  assert.equal(row().error, null);
});
