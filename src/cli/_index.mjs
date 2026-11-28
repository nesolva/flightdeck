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

// For commands that only read: they never scan, so a missing index is an error that says what to run.
export async function readIndex({ env, cwd, values }) {
  const home = homeDir(env);
  const config = loadConfig(home);
  const roots = explicitRoots(values, cwd);
  const db = await openIndex(home, { create: false });
  if (!db) throw new CliError('no index yet: run fdeck reindex');
  const now = Date.now();
  return { db, config, now, roadmaps: loadRoadmaps(db, config, { roots, now }) };
}
