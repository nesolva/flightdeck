import { daemonBeat, isAlive } from '../collect/keeper.mjs';
import { collectSignals } from '../collect/signals.mjs';
import { homeDir, loadConfig } from '../index/config.mjs';
import { openIndex } from '../index/db.mjs';
import { loadRoadmaps } from '../index/query.mjs';
import { resolveRoot } from '../index/reindex.mjs';
import { CliError } from './_output.mjs';

export function explicitRoots(values, cwd) {
  return (values.root ?? []).map((value) => {
    const root = resolveRoot(value, cwd);
    if (!root) throw new CliError(`--root ${value}: no such directory`, 2);
    return root;
  });
}

// One stderr line per real gh call under `FLIGHTDECK_DEBUG=gh`, to check the cache.
export const ghDebug = (ctx) =>
  String(ctx.env.FLIGHTDECK_DEBUG ?? '').split(',').includes('gh') ? (line) => ctx.warn(`debug ${line}`) : undefined;

// For commands that only read: they never scan, so a missing index is an error that says what to run.
export async function openReading({ env, cwd, values, closeAfter }) {
  const home = homeDir(env);
  const config = loadConfig(home);
  const roots = explicitRoots(values, cwd);
  const db = await openIndex(home, { create: false });
  if (!db) throw new CliError('no index yet: run fdeck reindex');
  closeAfter(db);
  const now = Date.now();
  return { db, config, home, roots, now };
}

// The indexed roadmaps with what the collectors know about them. The warnings go to stderr, for every repo; a command
// that prints some repos only passes `quiet` and warns with `warningsFor(identities)` itself.
export async function readIndex(ctx, { quiet = false } = {}) {
  const opened = await openReading(ctx);
  const { db, config, home, roots, now } = opened;
  const loaded = loadRoadmaps(db, config, { roots, now });
  const keptWarm = isAlive(daemonBeat(db), now);
  const signals = await collectSignals(db, config, loaded, { env: ctx.env, home, now, debug: ghDebug(ctx), keptWarm });
  if (!quiet) signals.warnings.forEach(ctx.warn);
  return { ...opened, ...signals };
}
