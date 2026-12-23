import { homeDir } from '../index/config.mjs';
import { liveServer } from './app.mjs';
import { checks } from './_checks.mjs';

export default {
  summary: 'check that everything is in place, with the command that fixes what is not',
  usage: 'fdeck doctor [--json]',
  details: [
    'One line each: ok, warn (works without it) or fail, and `fix:` with the command to run.',
    '--json fields: type "check", id, state ("ok", "warn", "fail"), text, fix',
    'Exit 1 when something fails.',
  ],
  async run(ctx) {
    const found = await checks(ctx.env, { server: await liveServer(homeDir(ctx.env)) });
    for (const each of found) {
      if (ctx.values.json) ctx.json({ type: 'check', ...each });
      else ctx.print(`${each.state.padEnd(4)}  ${each.text}${each.fix ? ` · fix: ${each.fix}` : ''}`);
    }
    return found.some((each) => each.state === 'fail') ? 1 : 0;
  },
};
