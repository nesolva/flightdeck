import os from 'node:os';
import path from 'node:path';
import { daemonBeat, isAlive } from '../collect/keeper.mjs';
import { SETTING_KEYS, homeDir, loadConfig } from '../index/config.mjs';
import { openIndex } from '../index/db.mjs';
import { readConfigFile, writeConfig } from '../server/settings.mjs';
import { CliError } from './_output.mjs';

// A running daemon sees config.json change by itself. Without one, nothing applies it until the next reindex.
async function noteWithoutDaemon(ctx, home) {
  let beat = null;
  try {
    const db = await openIndex(home, { create: false });
    if (db) {
      beat = daemonBeat(db);
      db.close();
    }
  } catch {
    // The write is done: an index that cannot be read only means no daemon is known.
  }
  if (!isAlive(beat, Date.now())) ctx.warn('no daemon running: run fdeck reindex so the board uses it');
}

// The CLI's one way to config.json, shared with `fdeck project`: the app's own write. `patchFor(user)` gets the
// file's own object and returns the patch, or null to leave the file alone. Returns whether it wrote.
export async function changeConfig(ctx, patchFor) {
  const home = homeDir(ctx.env);
  try {
    const { version, user } = readConfigFile(home);
    const patch = patchFor(user);
    if (!patch) return false;
    writeConfig({ home, homeFolder: ctx.env.HOME || os.homedir(), version, patch });
  } catch (error) {
    // 400: a value the validator refuses. 409 (changed or broken on disk) and the rest are plain errors.
    if (error.status === 400) throw new CliError(error.message, 2);
    throw error;
  }
  await noteWithoutDaemon(ctx, home);
  return true;
}

function show(ctx, key) {
  const config = loadConfig(homeDir(ctx.env), { warn: ctx.warn });
  const value = key.split('.').reduce((at, part) => at?.[part], config) ?? (key === 'projects' ? {} : null);
  if (ctx.values.json) ctx.json({ type: 'config', key, value });
  else ctx.print(JSON.stringify(value));
}

const ACTIONS = {
  get: {
    args: 1,
    async run(ctx, key) {
      if (!SETTING_KEYS.includes(key)) throw new CliError(`unknown setting "${key}": one of ${SETTING_KEYS.join(', ')}`, 2);
      show(ctx, key);
      return 0;
    },
  },
  set: {
    args: 2,
    async run(ctx, key, json) {
      // Switching the autopilot on, its merge policy and its limits are the user's: an agent cannot raise them.
      if (key === 'pilot' || key.startsWith('pilot.')) {
        const where = key === 'pilot.enabled'
          ? 'switch a roadmap on in the Flightdeck app; fdeck pilot off turns it off'
          : `edit ${path.join(homeDir(ctx.env), 'config.json')} by hand or use the app's settings`;
        throw new CliError(`${key} cannot be changed from the CLI: ${where}`, 2);
      }
      let value;
      try {
        value = JSON.parse(json);
      } catch {
        throw new CliError(`the value of ${key} is not JSON: quote strings, e.g. '"dark"'`, 2);
      }
      await changeConfig(ctx, () => ({ [key]: value }));
      show(ctx, key);
      return 0;
    },
  },
};

export default {
  summary: 'read or change one setting, with the checks the app makes',
  usage: 'fdeck config get <key>|set <key> <json> [--json]',
  details: [
    'get prints the value in effect (defaults applied) as JSON. set takes a JSON value (quote strings: \'"dark"\'),',
    'writes config.json as the app\'s settings screen does and prints the new value. Keys:',
    ...[0, 6, 12].map((from) => `  ${SETTING_KEYS.slice(from, from + 6).join(', ')}`),
    'Without a running daemon, set says on stderr to run fdeck reindex.',
    '--json fields: type "config", key, value',
    'pilot.* is not set here: the merge policy and the limits are edited in config.json or the app.',
    'Exit 2 on an unknown key, a value that is not JSON or one the check refuses (config.json is left as it was),',
    '1 when config.json is invalid on disk or changed while being written. Never exits 3.',
  ],
  positionals: 3,
  async run(ctx) {
    const [action, ...args] = ctx.positionals;
    if (!Object.hasOwn(ACTIONS, action ?? '') || args.length !== ACTIONS[action].args) {
      throw new CliError(`usage: ${this.usage}`, 2);
    }
    return ACTIONS[action].run(ctx, ...args);
  },
};
