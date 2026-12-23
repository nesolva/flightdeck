// Pull requests of the repos a configured project places, with a stub `gh` and a scratch data dir.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { peek, put } from '../src/collect/cache.mjs';
import { fetchPulls, reposByIdentity } from '../src/collect/gh.mjs';
import { daemonBeat } from '../src/collect/keeper.mjs';
import { fetchProjectPulls, isAbandoned } from '../src/collect/project-pulls.mjs';
import { repoRows } from '../src/collect/signals.mjs';
import { createDaemon } from '../src/daemon/daemon.mjs';
import { loadConfig } from '../src/index/config.mjs';
import { openIndex } from '../src/index/db.mjs';

const DAY = 24 * 60 * 60 * 1000;
const GIT = execFileSync('/usr/bin/env', ['which', 'git']).toString().trim();
const ORIGINS = {
  'acme-api': 'https://github.com/acme/acme-api',
  'acme-web': 'https://github.com/acme/acme-web',
  'acme-cli': 'https://github.com/acme/acme-cli',
  'globex-api': 'https://github.com/globex/globex-api',
};
const PROJECTS = { acme: ['acme-*'], globex: ['globex-*'] };
const temps = [];
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

function tempDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-pulls-')));
  temps.push(dir);
  return dir;
}

const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

const pr = (number, more = {}) => ({
  number, title: `PR ${number}`, url: `https://github.com/acme/acme-api/pull/${number}`,
  author: { login: 'octo-dev', is_bot: false }, isDraft: false, updatedAt: ago(1), ...more,
});
const asked = (number, nameWithOwner, more = {}) => pr(number, { repository: { nameWithOwner }, ...more });

// `gh` that writes down its arguments and the folder it ran in, and answers by its first two arguments.
function stubGh() {
  const dir = tempDir();
  const file = (name) => path.join(dir, name);
  fs.writeFileSync(file('gh'), `#!/bin/sh
echo "$@ in \${PWD##*/}" >> '${dir}/calls'
[ -f '${dir}/down' ] && { echo 'gh is down' >&2; exit 1; }
case "$1 $2" in
  'search prs')
    [ -f '${dir}/no-search' ] && { echo 'search is down' >&2; exit 1; }
    /bin/cat '${dir}/search.json' 2>/dev/null || echo '[]' ;;
  'pr list')
    [ -f "${dir}/bad-\${PWD##*/}" ] && { echo 'not a github repo' >&2; exit 1; }
    /bin/cat "${dir}/open-\${PWD##*/}.json" 2>/dev/null || echo '[]' ;;
esac
`);
  fs.chmodSync(file('gh'), 0o755);
  fs.symlinkSync(GIT, file('git'));
  return {
    env: { PATH: dir },
    search: (list) => fs.writeFileSync(file('search.json'), JSON.stringify(list)),
    open: (name, list) => fs.writeFileSync(file(`open-${name}.json`), JSON.stringify(list)),
    breakAll: () => fs.writeFileSync(file('down'), ''),
    breakSearch: () => fs.writeFileSync(file('no-search'), ''),
    breakOpen: (name) => fs.writeFileSync(file(`bad-${name}`), ''),
    called: () => fs.existsSync(file('calls')),
    calls: (start = '') =>
      (fs.existsSync(file('calls')) ? fs.readFileSync(file('calls'), 'utf8').trim().split('\n') : [])
        .filter((line) => line.startsWith(start)),
  };
}

// A data dir with its config and index, and the repos as `reposByIdentity` gives them.
async function scratch({ names = ['acme-api'], config = { projects: PROJECTS } } = {}) {
  const home = tempDir();
  const root = tempDir();
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ roots: [root], ...config }));
  const rows = names.map((name) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    const origin = ORIGINS[name].replace('https://', '');
    return { identity: origin, name, path: dir, origin, main: 1 };
  });
  const repos = reposByIdentity(rows);
  const db = await openIndex(home);
  const settings = loadConfig(home);
  const fetch = async (gh, more = {}, { of = repos, config: used = settings } = {}) => {
    const { byRepo, warnings } = await fetchProjectPulls(db, used, of, { env: gh.env, ...more });
    return { byRepo, warnings, get: (name) => byRepo.get(ORIGINS[name].replace('https://', '')) };
  };
  return { home, root, repos, db, config: settings, fetch };
}

const numbers = (list) => list.map((each) => each.number);

test('project pulls: one search per project answers its repos and is not repeated within the window', async () => {
  const ws = await scratch({ names: ['acme-api', 'acme-web', 'globex-api'] });
  const gh = stubGh();
  gh.search([asked(1, 'acme/acme-api'), asked(2, 'globex/globex-api')]);
  // First one project alone, as for its screen: what it caches must still answer for the whole run.
  await ws.fetch(gh, {}, { of: new Map([...ws.repos].filter(([, repo]) => repo.name.startsWith('globex'))) });
  await ws.fetch(gh);
  const last = await ws.fetch(gh);

  assert.deepEqual(numbers(last.get('globex-api').reviewRequested), [2]);
  assert.equal(gh.calls('search prs').length, 2);
  assert.match(gh.calls('search prs')[0], /^search prs --review-requested=@me --state=open --limit 100 /);
  assert.deepEqual(
    gh.calls('pr list --state open --limit 100 ').map((line) => line.split(' in ')[1]).sort(),
    ['acme-api', 'acme-web', 'globex-api'],
  );
});

test('project pulls: review requests only for configured repos not ignored', async () => {
  const names = ['acme-api', 'acme-web', 'acme-cli'];
  const projects = { shop: ['acme-api', 'acme-web'] };
  const ws = await scratch({ names, config: { projects, reviewsIgnored: ['acme-web'] } });
  const gh = stubGh();
  const older = ago(5);
  const newer = ago(2);
  gh.search([
    asked(1, 'Acme/Acme-API', { updatedAt: older }),
    asked(2, 'acme/acme-web'),
    asked(3, 'acme/acme-cli'),
    asked(4, 'globex/globex-ops'),
    asked(5, 'acme/acme-api', { updatedAt: newer, isDraft: true, author: null }),
  ]);
  const run = await ws.fetch(gh);

  const item = (number, more) => ({
    repo: 'acme-api', number, title: `PR ${number}`, url: `https://github.com/acme/acme-api/pull/${number}`, ...more,
  });
  assert.deepEqual(run.get('acme-api').reviewRequested, [
    item(5, { author: null, isDraft: true, updatedAt: newer }),
    item(1, { author: 'octo-dev', isDraft: false, updatedAt: older }),
  ]);
  assert.equal(run.get('acme-api').reviewsIgnored, false);
  assert.equal(run.get('acme-web').reviewRequested, null);
  assert.equal(run.get('acme-web').reviewsIgnored, true);
  assert.deepEqual(run.get('acme-web').open, []);
  assert.equal(run.byRepo.size, 2);
  assert.doesNotMatch(JSON.stringify([...run.byRepo.values()]), /PR [34]"/);

  // Every repo left out: nothing to search for.
  const none = await scratch({ names, config: { projects, reviewsIgnored: ['acme-*'] } });
  const quiet = stubGh();
  await none.fetch(quiet);
  assert.equal(quiet.calls('pr list').length, 2);
  assert.deepEqual(quiet.calls('search prs'), []);
});

test('project pulls: review requests are unknown for a repo whose own list gh could not read', async () => {
  const ws = await scratch({ names: ['acme-api', 'acme-web'], config: { projects: { shop: ['acme-api', 'acme-web'] } } });
  const gh = stubGh();
  gh.search([asked(1, 'acme/acme-api'), asked(2, 'acme/acme-web')]);
  gh.breakOpen('acme-web');
  const run = await ws.fetch(gh);

  assert.equal(numbers(run.get('acme-api').reviewRequested).length, 1);
  assert.equal(run.get('acme-web').open, null);
  assert.equal(run.get('acme-web').reviewRequested, null);
});

test('project pulls: abandoned is open and older than abandonedDays, any author', async () => {
  const ws = await scratch();
  const gh = stubGh();
  // One moment for both: a millisecond between them would put the second first.
  const old = ago(20);
  gh.open('acme-api', [
    pr(1, { updatedAt: old }),
    pr(2, { updatedAt: old, isDraft: true, author: { login: 'globex-bot', is_bot: true } }),
    pr(3, { updatedAt: ago(2) }),
  ]);
  const byDefault = (await ws.fetch(gh)).get('acme-api');
  assert.deepEqual(byDefault.abandoned.map((each) => [each.number, each.author]), [[1, 'octo-dev'], [2, 'globex-bot']]);
  assert.deepEqual(numbers(byDefault.open), [3, 1, 2]);

  const patient = (await ws.fetch(gh, {}, { config: { ...ws.config, abandonedDays: 30 } })).get('acme-api');
  assert.deepEqual(patient.abandoned, []);

  const now = Date.now();
  const at = (updatedAt) => isAbandoned({ updatedAt }, { now, abandonedDays: 14 });
  assert.equal(at(new Date(now - 14 * DAY).toISOString()), true);
  assert.equal(at(new Date(now - 14 * DAY + 1000).toISOString()), false);
  assert.equal(at(undefined), false);
  assert.equal(at('soon'), false);
});

test('project pulls: a list at its limit is unknown, not complete', async () => {
  const ws = await scratch({ names: ['acme-api', 'acme-web'] });
  const gh = stubGh();
  const many = (count, make) => Array.from({ length: count }, (_, at) => make(at + 1));
  gh.open('acme-api', many(100, (number) => pr(number, { updatedAt: ago(30) })));
  gh.open('acme-web', many(99, (number) => pr(number)));
  gh.search(many(100, (number) => asked(number, 'acme/acme-api')));
  const run = await ws.fetch(gh);

  assert.equal(run.get('acme-api').open, null);
  assert.equal(run.get('acme-api').abandoned, null);
  assert.equal(run.get('acme-web').open.length, 99);
  assert.equal(run.get('acme-api').reviewRequested, null);
  assert.equal(run.get('acme-web').reviewRequested, null);
  assert.deepEqual(run.warnings, []);
});

test('project pulls: pr list keeps the author login', async () => {
  const ws = await scratch();
  const gh = stubGh();
  gh.open('acme-api', [pr(1), pr(2, { author: null })]);
  const [repo] = ws.repos.values();
  const board = await fetchPulls(ws.db, ws.config, [repo], { env: gh.env });
  assert.deepEqual(board.get(repo.identity).pulls.map((each) => each.author), ['octo-dev', null]);

  const { author, ...before } = pr(7);
  put(ws.db, `gh-open:${repo.identity}`, { value: [before] });
  const run = await ws.fetch(gh, { cacheOnly: true });
  assert.equal(run.get('acme-api').open[0].author, null);
});

test('project pulls: no configured project makes no gh call', async () => {
  const ws = await scratch({ names: ['acme-api', 'acme-web'], config: {} });
  const gh = stubGh();
  const run = await ws.fetch(gh);
  assert.equal(run.byRepo.size, 0);
  assert.deepEqual(run.warnings, []);
  assert.equal(gh.called(), false);
});

// A real checkout under the root, a daemon on the data dir, one scan and one tick.
async function ticked(gh) {
  const home = tempDir();
  const root = tempDir();
  const dir = path.join(root, 'acme-api');
  execFileSync(GIT, ['init', '-q', dir]);
  execFileSync(GIT, ['-C', dir, 'remote', 'add', 'origin', ORIGINS['acme-api']]);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ roots: [root], projects: PROJECTS }));
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: tempDir(), HOME: home, PATH: gh.env.PATH };
  const daemon = createDaemon({ env, notify: async () => {} });
  assert.equal((await daemon.open()).ok, true);
  await daemon.scan();
  await daemon.tick();
  const db = await openIndex(home);
  // Read before stopping, which clears the heartbeat.
  const { refreshedAt } = daemonBeat(db);
  await daemon.stop();
  return { env, db, config: loadConfig(home), refreshedAt, repos: reposByIdentity(repoRows(db)) };
}

test('project pulls: a daemon tick fills the cache', async () => {
  const gh = stubGh();
  gh.open('acme-api', [pr(1, { updatedAt: ago(20) })]);
  gh.search([asked(2, 'acme/acme-api')]);
  const { env, db, config, repos } = await ticked(gh);
  const before = gh.calls().length;
  const { byRepo } = await fetchProjectPulls(db, config, repos, { env, cacheOnly: true });
  const [found] = byRepo.values();
  assert.deepEqual([numbers(found.open), numbers(found.abandoned), numbers(found.reviewRequested)], [[1], [1], [2]]);
  assert.equal(gh.calls().length, before);
});

test('project pulls: gh missing, failing or not read gives null', async () => {
  const unknown = { open: null, reviewRequested: null, abandoned: null, reviewsIgnored: false };
  const ws = await scratch({ names: ['acme-api', 'acme-web'] });

  // Never read: no call and nothing to warn about.
  const gh = stubGh();
  const unread = await ws.fetch(gh, { cacheOnly: true });
  assert.deepEqual([...unread.byRepo.values()], [unknown, unknown]);
  assert.deepEqual(unread.warnings, []);
  assert.equal(gh.called(), false);

  const bare = tempDir();
  fs.symlinkSync(GIT, path.join(bare, 'git'));
  const missing = await ws.fetch({ env: { PATH: bare } });
  assert.deepEqual([...missing.byRepo.values()], [unknown, unknown]);
  assert.equal(missing.warnings.length, 1);
  assert.match(missing.warnings[0], /^gh: project pull requests unknown \(gh is not installed\)/);

  const half = await scratch();
  const noSearch = stubGh();
  noSearch.open('acme-api', [pr(1, { updatedAt: ago(20) })]);
  noSearch.breakSearch();
  const run = await half.fetch(noSearch);
  assert.deepEqual(numbers(run.get('acme-api').open), [1]);
  assert.deepEqual(numbers(run.get('acme-api').abandoned), [1]);
  assert.equal(run.get('acme-api').reviewRequested, null);
  assert.deepEqual(run.warnings, ['gh: project pull requests unknown (search is down)']);

  // A list read before stays out of the answer once gh fails; the warning says when it was read.
  noSearch.breakAll();
  half.db.prepare('UPDATE cache SET fetched_at = fetched_at - ?').run(DAY);
  const later = await half.fetch(noSearch);
  assert.deepEqual(later.get('acme-api'), unknown);
  assert.match(later.warnings.join('\n'), /^gh: project pull requests unknown \(gh is down\), last read \S.*$/);

  const broken = stubGh();
  broken.breakAll();
  const { db, refreshedAt } = await ticked(broken);
  assert.ok(refreshedAt);
  assert.equal(peek(db, 'gh-open:github.com/acme/acme-api').error, 'gh is down');
});

test('project pulls: the review search runs in a folder that exists when the first repo folder is gone', async () => {
  const ws = await scratch({ names: ['acme-api', 'acme-web'] });
  const gh = stubGh();
  gh.search([asked(2, 'acme/acme-web')]);
  const first = [...ws.repos.values()][0];
  fs.rmSync(first.path, { recursive: true });
  const run = await ws.fetch(gh);

  assert.equal(gh.calls('search prs').length, 1);
  assert.doesNotMatch(gh.calls('search prs')[0], new RegExp(` in ${first.name}$`));
  assert.deepEqual(numbers(run.get('acme-web').reviewRequested), [2]);
});

test('project pulls: the review search asks only for the configured repos, in batches under the query length', async () => {
  const names = ['acme-api', 'acme-web', 'acme-cli', ...Array.from({ length: 8 }, (_, at) => `globex-service-${'x'.repeat(40)}${at}`)];
  for (const name of names) ORIGINS[name] ??= `https://github.com/globex/${name}`;
  const ws = await scratch({ names, config: { projects: { shop: ['acme-api', 'acme-web'], big: ['globex-*'] } } });
  const gh = stubGh();
  await ws.fetch(gh);

  const searches = gh.calls('search prs').map((line) => line.split(' in ')[0]);
  const asked = searches.map((line) => [...line.matchAll(/--repo (\S+)/g)].map((found) => found[1]));
  assert.ok(asked.every((slugs) => slugs.join(' ').length <= 200), 'a batch fits the query length');
  assert.deepEqual(asked.flat().sort(), [
    'acme/acme-api', 'acme/acme-web', ...names.filter((name) => name.startsWith('globex')).map((name) => `globex/${name}`),
  ].sort());
  assert.ok(asked.length >= 3, 'the long names do not fit one batch');
});
