import fs from 'node:fs';
import os from 'node:os';
import { expandHome, homeDir, loadConfig } from '../index/config.mjs';
import { readConfigFile } from '../server/settings.mjs';
import { ensureServer, liveServer, openApp } from './app.mjs';
import { checks, likelyRoots } from './_checks.mjs';
import { changeConfig } from './config.mjs';
import { loadCommand } from './_main.mjs';

export default {
  summary: 'do everything a new install needs, in one go, and open the app',
  usage: 'fdeck setup [--no-open] [--json]',
  options: { 'no-open': { type: 'boolean' } },
  details: [
    'For whoever installs Flightdeck, a person or an agent for them. Safe to run again: it does only what is missing.',
    '1. fdeck install: the hooks and the skill for Claude Code, Codex and Cursor, and the app on macOS.',
    '2. Finds the folder the projects are in, when none is set and the default is not there.',
    '3. fdeck daemon install: keeps Flightdeck running from logon. Where that cannot be, it is started for now.',
    '4. Opens the app, and prints what fdeck doctor would.',
    'Then the user can say to their agent: "use flightdeck to keep me in the loop".',
    '--json: the lines of each step, then a "check" per line of fdeck doctor. Exit 1 when something still fails.',
  ],
  async run(ctx) {
    const step = async (name) => {
      const command = await loadCommand(name);
      try {
        return await command.run({ ...ctx, values: { json: ctx.values.json }, positionals: name === 'daemon' ? ['install'] : [] });
      } catch (error) {
        ctx.warn(`${name}: ${error.message}`);
        return 1;
      }
    };
    await step('install');
    const home = homeDir(ctx.env);
    if (!loadConfig(home).roots.some((root) => fs.existsSync(expandHome(root))) && !readConfigFile(home).user.roots) {
      const roots = likelyRoots(ctx.env.HOME || os.homedir());
      if (roots.length) {
        try {
          await changeConfig({ ...ctx, warn: () => {} }, () => ({ roots }));
          if (!ctx.values.json) ctx.print(`projects: looking in ${roots.join(', ')}`);
        } catch (error) {
          ctx.warn(`projects folder not set: ${error.message}`);
        }
      }
    }
    await step('daemon');
    let server = null;
    try {
      ({ port: server } = await ensureServer(ctx.env));
    } catch (error) {
      ctx.warn(error.message);
    }
    if (server && !ctx.values['no-open']) await openApp({ ...ctx, values: { json: ctx.values.json } }).catch((error) => ctx.warn(error.message));
    const found = await checks(ctx.env, { server: server ?? await liveServer(home) });
    for (const each of found) {
      if (ctx.values.json) ctx.json({ type: 'check', ...each });
      else if (each.state !== 'ok') ctx.print(`${each.state}  ${each.text}${each.fix ? ` · fix: ${each.fix}` : ''}`);
    }
    const failed = found.some((each) => each.state === 'fail');
    if (!failed && !ctx.values.json) ctx.print('ready. In a new session, tell your agent: "use flightdeck to keep me in the loop"');
    return failed ? 1 : 0;
  },
};
