// `fdeck branches --forgotten` lists the repos of a roadmap or a configured project by default, and every repo with
// `--every-repo`. Real repositories, no `gh`, synthetic data only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { main } from '../src/cli/_main.mjs';

const GIT = execFileSync('/usr/bin/env', ['which', 'git']).toString().trim();
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const MORE = (count) => `… ${count} more in repos with no roadmap or project: fdeck branches --forgotten --every-repo`;

const temps = [];
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text));
};

// A repository with one branch, `old-<name>`, that was merged and is still here: forgotten whatever the date.
function repository(dir) {
  const git = (...args) => execFileSync(GIT, ['-C', dir, ...args], { env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.mkdirSync(dir, { recursive: true });
  git('init', '-q', '-b', 'main');
  const commit = (file) => {
    write(path.join(dir, file), `${file}\n`);
    git('add', '.');
    git('commit', '-q', '-m', file);
  };
  commit('first');
  git('checkout', '-q', '-b', `old-${path.basename(dir)}`);
  commit('second');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'merge', `old-${path.basename(dir)}`);
}

const ROADMAP = (repo) =>
  `# ${repo}: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n| [T-01](tasks/T-01.md) Work | ${repo} | blocked | |\n`;

// `repos` are folder paths under the root; `roadmaps` are the names with a roadmap. Indexed before it returns.
async function workspace({ repos, roadmaps = [], projects = {} }) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-branches-')));
  temps.push(base);
  const root = path.join(base, 'projects');
  for (const repo of repos) repository(path.join(root, repo));
  for (const repo of roadmaps) write(path.join(root, repo, 'docs', 'plan', 'ROADMAP.md'), ROADMAP(repo));
  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), { roots: [root], projects });
  const bin = path.join(base, 'bin');
  fs.mkdirSync(bin);
  fs.symlinkSync(GIT, path.join(bin, 'git'));
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'desktop'), PATH: bin };
  const fdeck = async (...argv) => {
    const out = [];
    const code = await main(argv, { env, cwd: root, stdout: { write: (t) => out.push(t) }, stderr: { write: () => {} } });
    return { code, lines: out.join('').split('\n').filter(Boolean) };
  };
  assert.equal((await fdeck('reindex')).code, 0);
  return fdeck;
}

const repoOf = (line) => line.trim().split(/\s{2,}/)[1];

test('forgotten scope: the default lists a repo with a roadmap and one in a configured project, --every-repo all three', async () => {
  const fdeck = await workspace({
    repos: ['acme-api', 'globex-web', 'acme-lone'], roadmaps: ['acme-api'], projects: { Globex: ['globex-*'] },
  });

  const some = await fdeck('branches', '--forgotten');
  const every = await fdeck('branches', '--forgotten', '--every-repo');

  assert.equal(some.code, 0);
  assert.deepEqual(some.lines.slice(0, -1).map(repoOf).sort(), ['acme-api', 'globex-web']);
  assert.equal(some.lines.at(-1), MORE(1));
  assert.deepEqual(every.lines.map(repoOf).sort(), ['acme-api', 'acme-lone', 'globex-web']);
});

test('forgotten scope: --json has only branch objects, and a left-out repo adds no line', async () => {
  const fdeck = await workspace({ repos: ['acme-api', 'acme-lone'], roadmaps: ['acme-api'] });

  const got = await fdeck('branches', '--forgotten', '--json');

  assert.equal(got.code, 0);
  const rows = got.lines.map((line) => JSON.parse(line));
  assert.deepEqual(rows.map((row) => [row.type, row.repo, row.branch]), [['branch', 'acme-api', 'old-acme-api']]);
});

test('forgotten scope: with every repo left out it exits 3 and says how many --every-repo shows', async () => {
  const fdeck = await workspace({ repos: ['acme-lone', 'acme-solo'] });

  const text = await fdeck('branches', '--forgotten');
  const json = await fdeck('branches', '--forgotten', '--json');

  assert.deepEqual([text.code, text.lines], [3, ['no forgotten branch', MORE(2)]]);
  assert.deepEqual([json.code, json.lines], [3, []]);
});

test('forgotten scope: a project that was only detected does not bring its repos in', async () => {
  // Two repos under one folder make a detected project; no config.json names it.
  const fdeck = await workspace({ repos: ['group/acme-one', 'group/acme-two'] });

  const got = await fdeck('branches', '--forgotten');
  const configured = await workspace({
    repos: ['group/acme-one', 'group/acme-two'], projects: { Group: ['acme-one'] },
  }).then((run) => run('branches', '--forgotten'));

  assert.deepEqual([got.code, got.lines], [3, ['no forgotten branch', MORE(2)]]);
  assert.deepEqual(configured.lines.slice(0, -1).map(repoOf), ['acme-one']);
});
