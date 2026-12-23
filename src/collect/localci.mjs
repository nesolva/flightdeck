// localci runs: one `localci runs --all --json`, cached, matched to a branch by what its heads say.
import { cached } from './cache.mjs';
import { WARM_GRACE_MS } from './keeper.mjs';
import { firstLine, run } from './run.mjs';

const DAY = 24 * 60 * 60 * 1000;
const FINISHED = new Set(['passed', 'failed', 'reused']);
const RUN_FIELDS = ['id', 'suite', 'kind', 'state', 'reason', 'infra', 'heads', 'created', 'started', 'finished',
  'tests', 'passed', 'failed', 'affected'];

const jsonLines = (text) =>
  text.split('\n').flatMap((line) => {
    try {
      return line.trim() ? [JSON.parse(line)] : [];
    } catch {
      return [];
    }
  });

export const NOT_INSTALLED = 'localci is not installed';

function failureOf(result) {
  if (result.missing) return NOT_INSTALLED;
  if (result.code === 3) return 'localci is not reachable';
  return firstLine(result.stderr) || 'localci failed';
}

// Returns { runs, error }. `runs: null` means unknown.
export async function fetchRuns(db, config, { env, keptWarm = false, cacheOnly = false }) {
  const { value, error } = await cached(db, 'localci', {
    ttlMs: config.cache.localciSeconds * 1000,
    graceMs: keptWarm ? WARM_GRACE_MS : 0,
    cacheOnly,
    fetch: async () => {
      const result = await run('localci', ['runs', '--all', '--json'], { env });
      if (result.code !== 0) return { error: failureOf(result) };
      return {
        value: jsonLines(result.stdout)
          .filter((line) => line.type === 'run')
          .map((line) => Object.fromEntries(RUN_FIELDS.map((key) => [key, line[key]]))),
      };
    },
  });
  return { runs: value, error };
}

const sameSha = (a, b) => a.length >= 7 && b.length >= 7 && (a.startsWith(b) || b.startsWith(a));

// A run matches a branch when a head names it (in this repo), else when a head's commit is one of `shas`, the
// commits that are on the branch and not on the default one. Newest first, with the head that matched.
export function matchRuns(runs, { slug, branch, shas = [] }) {
  return (runs ?? [])
    .flatMap((each) => {
      const heads = each.heads ?? [];
      const head =
        heads.find((h) => h.branch === branch && slug && h.repo?.toLowerCase() === slug) ??
        heads.find((h) => !h.branch && h.sha && shas.some((sha) => sameSha(sha, h.sha)));
      return head ? [{ run: each, head }] : [];
    })
    .sort((a, b) => b.run.created - a.run.created);
}

// The suites whose latest finished run on this branch failed on its tests, at its present tip.
export function failingSuites(matches, tips) {
  const latest = new Map();
  for (const match of matches) {
    if (FINISHED.has(match.run.state) && !latest.has(match.run.suite)) latest.set(match.run.suite, match);
  }
  return [...latest.values()]
    .filter(({ run: each, head }) => each.state === 'failed' && !each.infra && (!head.sha || tips.some((tip) => sameSha(tip, head.sha))))
    .map(({ run: each }) => each.suite);
}

// The first failure of a finished run (title, file, line and message only), or null when it names none.
export async function firstFailure(db, config, id, { env }) {
  const { value } = await cached(db, `localci-show:${id}`, {
    ttlMs: 30 * DAY,
    errorTtlMs: config.cache.localciSeconds * 1000,
    fetch: async () => {
      const result = await run('localci', ['show', String(id), '--json'], { env });
      // The exit code can speak for the run, not for `show`: what was printed is what counts.
      const lines = jsonLines(result.stdout);
      if (!lines.length) return { error: failureOf(result) };
      const found = lines.find((line) => line.type === 'failure');
      return {
        value: { failure: found ? { title: found.title ?? found.test, file: found.file, line: found.line, message: found.message } : null },
      };
    },
  });
  return value?.failure ?? null;
}
