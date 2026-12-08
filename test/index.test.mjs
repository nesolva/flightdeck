import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli/_main.mjs';
import { DEFAULTS, loadConfig } from '../src/index/config.mjs';
import { openIndex } from '../src/index/db.mjs';
import { defaultBranchOf, normalizeOrigin } from '../src/index/git.mjs';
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
  index.db.prepare('UPDATE roadmaps SET parser = 2').run();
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
  // The redesign's open question is not a wait: it ages like the rest. A plan never started does not age.
  assert.partialDeepStrictEqual(states(later), { 'checkout-v2': 'stuck', plan: 'idle', shipped: 'done', redesign: 'stuck' });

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

// Two phases with their release lines, one line with no phase, one under its own `##`, and a row in every status.
const LONG_TITLE = 'Take a saved card through the whole payment flow without asking for the number again';
const LONG_NOTE = `Waits for the sandbox account of the card network. ${'The vendor answers on Fridays. '.repeat(4)}Last line of the note.`;
const LONG_STATUS = 'superseded by the new payment flow';
const PHASED = [
  '# Acme payments: roadmap',
  '<!-- release: release/acme-p0 · PR #1 · merged -->',
  '## Phases and tasks',
  '### Phase 1: charge',
  '<!--',
  'release: release/acme-p1 · PR #2',
  '  last reviewed commit: abc1234',
  '-->',
  '| Task | Depends on | Status | PR | Note |',
  '|---|---|---|---|---|',
  '| [T-01](tasks/T-01.md) Charge a card | — | merged | [#11](https://git.example.com/acme/acme-pay/pull/11) | shipped early |',
  `| [T-02](tasks/T-02.md) ${LONG_TITLE} | T-01 (integrated) | in progress | [#12](https://git.example.com/acme/acme-pay/pull/12) | ${LONG_NOTE} |`,
  '| T-03 Refund | T-01, T-02 | blocked | acme/acme-pay#13 | waits |',
  '| T-04 Void | | dropped | | not needed |',
  '| T-05 Retry | | cancelled | | |',
  `| T-06 Old form | T-02 | ${LONG_STATUS} | | |`,
  '### Phase 2: report',
  'Release PR: release/acme-p2 → main',
  '| Task | Depends on | Status | PR | Note |',
  '|---|---|---|---|---|',
  '| T-07 Daily report | | todo | | |',
  '| T-08 Export | T-07 | ready | | |',
  '| T-09 Charts | | deferred | | after launch |',
  '| T-10 Totals | | integrated | [#14](https://git.example.com/acme/acme-pay/pull/14) | |',
  '| T-11 Filters | | merged | | |',
  '| API-3a Public totals | T-10 | todo | | |',
  '| Tidy the logs | T-07 | todo | acme/acme-pay#15 | no id yet |',
  '## Later',
  '<!-- release: release/acme-p3 -->',
].join('\n');

// The one roadmap `text` indexed, and `show` of it.
async function shown(text, tasks = {}) {
  const root = tempDir();
  const dir = path.join(root, 'acme-pay', 'docs', 'payments');
  fs.mkdirSync(path.join(dir, 'tasks'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'ROADMAP.md'), text);
  for (const [name, body] of Object.entries(tasks)) fs.writeFileSync(path.join(dir, 'tasks', name), body);
  const index = await indexed({ root, home: tempDir() });
  const [{ ref }] = index.load();
  const show = (...argv) => fdeck(index.home, root, 'show', ...(argv[0]?.startsWith('-') || !argv.length ? [ref] : []), ...argv);
  return { ...index, ref, show, roadmapFile: path.join(dir, 'ROADMAP.md'), taskPath: (name) => path.join(dir, 'tasks', name) };
}

test('show --all groups rows by phase, each phase after its release lines', async () => {
  const { show } = await shown(PHASED);
  const run = await show('--all');
  assert.equal(run.code, 0);
  // Without gh or localci the pull requests written in the roadmap still show.
  assert.doesNotMatch(run.err, /reindex/);
  const pull = (n) => `https://git.example.com/acme/acme-pay/pull/${n}`;
  // The line of the next step comes first, before the release lines and the rows: this roadmap names no plan.
  const [next, ...body] = run.lines.slice(2);
  assert.equal(next, 'next: none (the plan is not local)');
  assert.deepEqual(body, [
    '  release: release/acme-p0 · PR #1 · merged',
    'Phase 1: charge',
    '  release: release/acme-p1 · PR #2 last reviewed commit: abc1234',
    '  T-01   merged  Charge a card',
    `  T-02   in progress  ${LONG_TITLE} · depends T-01 (integrated) · PR ${pull(12)} · note: ${LONG_NOTE}`,
    '  T-03   blocked  Refund · depends T-01, T-02 · PR acme/acme-pay#13 · note: waits',
    '  T-04   dropped  Void · note: not needed',
    '  T-05   cancelled  Retry',
    `  T-06   ${LONG_STATUS}  Old form · depends T-02`,
    'Phase 2: report',
    '  Release PR: release/acme-p2 → main',
    '  T-07   todo  Daily report',
    '  T-08   ready  Export · depends T-07',
    '  T-09   deferred  Charts · note: after launch',
    `  T-10   integrated  Totals · PR ${pull(14)}`,
    '  T-11   merged  Filters',
    '  API-3a  todo  Public totals · depends T-10',
    '  —      todo  Tidy the logs · depends T-07 · PR acme/acme-pay#15 · note: no id yet',
    // A phase with a release line and no row.
    'Later',
    '  release: release/acme-p3',
  ]);
  // Never longer than what it saves reading: the tables and the release lines as written.
  const written = PHASED.split('\n').filter((line) => /^\||^release|^Release|^<!-- release/.test(line));
  assert.ok(body.join('\n').length <= written.join('\n').length);
});

test('show --all groups: a row keeps its pull request mark last', async () => {
  const index = await shown(PHASED);
  const [roadmap] = index.load();
  roadmap.tasks[2].pulls = [{ state: 'MERGED' }];
  const section = (await import('../src/cli/show/10-index.mjs')).default;
  const { lines } = section.roadmap({ roadmap, all: true, more: '' });
  assert.ok(lines.includes('  T-03   blocked  Refund · depends T-01, T-02 · PR acme/acme-pay#13 · note: waits (PR merged)'));
});

test('a release line takes the phase it is written under, else the title of its own ## section', () => {
  const roadmap = parseRoadmap([
    '<!-- release: before any section -->',
    '## Phases and tasks',
    '<!-- release: no phase -->',
    '### Phase 1: pay <!-- release: on the heading -->',
    '<!--',
    'release: spans lines',
    '-->',
    '| Task | Status |',
    '|---|---|',
    '| T-01 Work | todo | <!-- release: after a row -->',
    '### Phase 2: report',
    'Release PR: release/x-p2 → main',
    '## Phase 3',
    '<!-- release: own section -->',
    '### Phase 3b',
    '<!-- release: deeper -->',
  ].join('\n'));
  assert.deepEqual(roadmap.releases.map((text, i) => [text, roadmap.releasePhases[i]]), [
    ['release: before any section', null],
    ['release: no phase', null],
    ['release: on the heading', 'Phase 1: pay'],
    ['release: spans lines', 'Phase 1: pay'],
    ['release: after a row', 'Phase 1: pay'],
    ['release: own section', 'Phase 3'],
    ['release: deeper', 'Phase 3b'],
    ['Release PR: release/x-p2 → main', 'Phase 2: report'],
  ]);
});

test('an older index, with release lines as plain strings, shows them first and with no phase', async () => {
  const index = await shown(PHASED);
  const stored = index.load()[0].releases;
  index.db.prepare('UPDATE roadmaps SET releases = ?').run(JSON.stringify(stored));
  assert.deepEqual(index.load()[0].releases, stored);
  const run = await index.show('--all');
  assert.equal(run.code, 0);
  // Line 2 is the next step.
  assert.deepEqual(run.lines.slice(3, 8), [...stored.map((text) => `  ${text}`), 'Phase 1: charge']);
});

test('show keeps open rows ahead of closed ones in its ten lines', async () => {
  const roadmap = (statuses) => [
    '## Phases and tasks',
    '| Task | Status |',
    '|---|---|',
    ...statuses.map((status, i) => `| T-${i + 10} Work | ${status} |`),
  ].join('\n');
  const rows = async (statuses) => {
    const run = await (await shown(roadmap(statuses))).show();
    // The next step is one line of its own, outside the ten of the rows.
    const [next, ...rest] = run.lines.slice(2);
    assert.match(next, /^next: none \(the plan is not local\)$/);
    return rest;
  };
  const listed = (lines) => lines.filter((line) => line.startsWith('  T-')).map((line) => line.trim().split(/ {2,}/)[1]);

  // The open ones are last in the roadmap: every one gets in, in roadmap order, then closed ones fill what is left.
  const mixed = await rows([...Array(9).fill('merged'), 'dropped', 'cancelled', 'superseded', 'deferred', 'integrated']);
  assert.equal(mixed.length, 10);
  assert.deepEqual(listed(mixed), ['superseded', 'deferred', 'integrated', ...Array(6).fill('merged')]);
  assert.match(mixed.at(-1), /^… 5 more: fdeck show \S+ --all$/);

  const crowded = await rows([...Array(3).fill('merged'), ...Array(12).fill('todo')]);
  assert.equal(crowded.length, 10);
  assert.deepEqual(listed(crowded), Array(9).fill('todo'));
  assert.match(crowded.at(-1), /^… 6 more, 3 of them open: fdeck show \S+ --all$/);

  // Ten rows fit: nothing is left out, and open ones still go first.
  assert.deepEqual(listed(await rows(['merged', ...Array(9).fill('todo')])), [...Array(9).fill('todo'), 'merged']);
});

const SHIP_PLAN = (rows, plan = 'Plan: local · docs/features/payments') => [
  '# Acme payments: roadmap',
  plan,
  '## Phases and tasks',
  '| Task | Depends on | Status | PR |',
  '|---|---|---|---|',
  ...rows,
].join('\n');

test('next step: show prints its line before the rows and keeps ten of them; --json and roadmaps --json carry it with the command', async () => {
  const many = Array.from({ length: 12 }, (_, i) => `| T-${i + 20} Work | | todo | |`);
  const { show, ref, roadmapFile, home, root } = await shown(SHIP_PLAN(['| T-01 Seed | | integrated | |', ...many.slice(0, 2).map((row) => row.replace('| | todo', '| T-01 | todo')), ...many.slice(2)]));
  const run = await show();
  assert.equal(run.code, 0);
  assert.equal(run.lines[2], `next: dispatch ${['T-20', 'T-21', ...many.slice(2).map((_, i) => `T-${i + 22}`)].join(', ')} · /gutix:ship dispatch ${roadmapFile}`);
  // Ten rows and the "more" line, as without the next line.
  assert.equal(run.lines.slice(3).length, 10);
  assert.match(run.lines.at(-1), /^… 4 more, 4 of them open: /);

  const json = (await show('--json')).lines.map((line) => JSON.parse(line));
  assert.equal(json[0].next.step, 'dispatch');
  assert.equal(json[0].next.command, `/gutix:ship dispatch ${roadmapFile}`);
  assert.ok(json.slice(1).every((row) => !('next' in row)));
  const listed = (await fdeck(home, root, 'roadmaps', '--json')).lines.map((line) => JSON.parse(line)).find((r) => r.ref === ref);
  assert.deepEqual(listed.next, json[0].next);
  // The text listing is as it was.
  assert.ok(!(await fdeck(home, root, 'roadmaps')).lines.join('\n').includes('next'));
});

test('next step: a roadmap with no step says why in its line, and one with nothing to do has none', async () => {
  const notLocal = await (await shown(SHIP_PLAN(['| T-01 Work | | todo | |'], 'Plan: in git'))).show();
  assert.equal(notLocal.lines[2], 'next: none (the plan is not local)');
  // A row in progress with no pull request, and gh known to have none: nothing to integrate or dispatch.
  const waiting = await (await shown(SHIP_PLAN(['| T-01 Work | | in progress | |']))).show();
  assert.ok(!waiting.lines.some((line) => line.startsWith('next:')));
  const finished = await (await shown(SHIP_PLAN(['| T-01 Work | | merged | |']))).show();
  assert.ok(!finished.lines.some((line) => line.startsWith('next:')));
  const json = JSON.parse((await (await shown(SHIP_PLAN(['| T-01 Work | | merged | |']))).show('--json')).lines[0]);
  assert.equal(json.next, null);
});

test('next step: only roadmaps --json and show --json carry it (stale, the board and the roadmap object do not)', async () => {
  // In progress: untouched for a month it is stale, touched today it is in flight on the board. Each output then has a
  // roadmap to show, which an empty answer would not.
  const { home, root, roadmapFile, run } = await shown(SHIP_PLAN(['| T-01 Work | | in progress | |']));
  const parsed = async (...argv) => (await fdeck(home, root, ...argv)).lines.map((line) => JSON.parse(line));
  assert.ok((await parsed('roadmaps', '--json')).every((r) => 'next' in r));
  const checked = [];
  for (const [argv, days] of [[['stale', '--json'], 30], [['--json'], 0]]) {
    const touched = new Date(Date.now() - days * DAY);
    fs.utimesSync(roadmapFile, touched, touched);
    await run();
    const objects = (await parsed(...argv)).filter((object) => object.type === 'roadmap');
    assert.ok(objects.length, argv.join(' '));
    assert.ok(objects.every((object) => !('next' in object)), argv.join(' '));
    checked.push(argv[0]);
  }
  assert.deepEqual(checked, ['stale', '--json']);
});

test('show --all shortens nothing that the short list cuts', async () => {
  const { show } = await shown(PHASED);
  const short = (await show()).lines.find((line) => line.includes('Take a saved card'));
  assert.ok(short.includes(`  ${LONG_TITLE.slice(0, 69)}…`));
  assert.ok((await show()).lines.some((line) => line.includes(`  ${LONG_STATUS.slice(0, 19)}…  Old form`)));
  const all = (await show('--all')).lines.join('\n');
  assert.ok(all.includes(LONG_TITLE) && all.includes(LONG_STATUS) && all.includes(LONG_NOTE));
});

// The stderr lines about an old index. Collectors warn there too.
const said = (run) => run.err.split('\n').filter((line) => line.includes('fdeck reindex'));

// A distinct mtime even on a coarse filesystem clock.
const edit = (file) => {
  fs.appendFileSync(file, '\nedited\n');
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
};

test('show says the index is old, once, and prints what the index holds', async () => {
  const task = '# T-02\n\n## Goal\nCharge once.\n';
  const index = await shown(PHASED, { 'T-01.md': task, 'T-02.md': task });
  const forms = [[], ['--all'], ['--json'], ['T-02'], ['T-02', '--json']];
  const runAll = () => Promise.all(forms.map((argv) => index.show(...argv)));
  let fresh;
  const reindexed = async () => {
    index.run();
    fresh = await runAll();
    assert.deepEqual(fresh.map((run) => [run.code, said(run)]), forms.map(() => [0, []]));
  };
  await reindexed();
  const assertOld = async () => (await runAll()).forEach((run, i) => {
    const form = forms[i].join(' ');
    assert.equal(said(run).length, 1, form);
    // Besides that one line, the run is the one it was.
    assert.deepEqual(
      [run.code, run.lines, run.err.replace(`${said(run)[0]}\n`, '')], [0, fresh[i].lines, fresh[i].err], form,
    );
  });

  // A row's task file: every form lists T-02.
  edit(index.taskPath('T-02.md'));
  await assertOld();
  await reindexed();

  // The roadmap and a task file together are still one line, and a row whose status moved prints as it was.
  fs.writeFileSync(index.roadmapFile, PHASED.replace('| in progress |', '| merged |'));
  fs.utimesSync(index.roadmapFile, new Date(), new Date(Date.now() + 9000));
  edit(index.taskPath('T-02.md'));
  await assertOld();
  await reindexed();

  // A file that is gone counts too.
  fs.rmSync(index.taskPath('T-02.md'));
  assert.equal(said(await index.show('T-02')).length, 1);
  index.run();
  fs.rmSync(index.roadmapFile);
  assert.equal(said(await index.show()).length, 1);
});

test('show says the index is old only for the task files of the rows it lists', async () => {
  const rows = Array.from({ length: 12 }, (_, i) => `| T-${i + 10} Work | ${i ? 'todo' : 'merged'} |`);
  const index = await shown(['## Phases and tasks', '| Task | Status |', '|---|---|', ...rows].join('\n'), {
    'T-10.md': '# T-10\n',
  });
  edit(index.taskPath('T-10.md'));
  const warned = async (...argv) => said(await index.show(...argv)).length;
  // The merged row is past the tenth line: only the forms that list it speak of its file.
  assert.deepEqual([await warned(), await warned('--all'), await warned('--json')], [0, 1, 1]);
});

test('show says the index is old after a fixed roadmap, never for one reindex could not read', async () => {
  const index = await shown('## Phases and tasks\n| Task | State |\n|---|---|\n| T-01 Work | todo |\n');
  const read = async () => {
    const run = await index.show();
    return [said(run).length, run.lines.find((line) => line.startsWith('unparsed:'))];
  };
  assert.match((await read()).join(' '), /^0 unparsed: /);
  edit(index.roadmapFile);
  assert.match((await read()).join(' '), /^1 unparsed: /);

  // Too large to read: reindex keeps the row with mtime 0, and running it again would say the same.
  fs.writeFileSync(index.roadmapFile, `## Phases and tasks\n${'<!-- pad -->\n'.repeat(200_000)}`);
  index.run();
  assert.match((await read()).join(' '), /^0 unparsed: too large/);
});

test('show opens any id as <roadmap>:<id>, and --all carries the row that has none', async () => {
  const index = await indexed();
  const fixtureRow = await fdeck(index.home, tempDir(), 'show', 'acme-web/redesign:W-01');
  assert.deepEqual([fixtureRow.code, fixtureRow.lines[0].startsWith('W-01  ')], [0, true]);

  const own = await shown(PHASED);
  const lettered = await own.show(`${own.ref}:API-3a`);
  assert.deepEqual([lettered.code, lettered.lines[0]], [0, 'API-3a  Public totals']);

  const lines = (await own.show('--all')).lines;
  const bare = lines.findIndex((line) => line.includes('Tidy the logs'));
  assert.equal(lines.slice(0, bare).findLast((line) => !line.startsWith(' ')), 'Phase 2: report');
  assert.equal(lines[bare], '  —      todo  Tidy the logs · depends T-07 · PR acme/acme-pay#15 · note: no id yet');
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

test('the default branch is what origin/HEAD points at, in a checkout and in its linked worktree, else unknown', (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-trunk-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  write('repo/.git/HEAD', 'ref: refs/heads/feat/x\n');
  assert.equal(defaultBranchOf(path.join(dir, 'repo')), null);
  write('repo/.git/refs/remotes/origin/HEAD', 'ref: refs/remotes/origin/develop\n');
  write('repo/.git/worktrees/wt/commondir', '../..\n');
  write('wt/.git', `gitdir: ${path.join(dir, 'repo/.git/worktrees/wt')}\n`);
  assert.equal(defaultBranchOf(path.join(dir, 'repo')), 'develop');
  assert.equal(defaultBranchOf(path.join(dir, 'wt')), 'develop');
  assert.equal(defaultBranchOf(path.join(dir, 'nowhere')), null);
});
