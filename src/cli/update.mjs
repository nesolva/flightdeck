import { homeDir } from '../index/config.mjs';
import { applyUpdate, checkUpdate } from '../platform/update.mjs';
import { liveServer, startDaemon } from './app.mjs';
import { CliError } from './_output.mjs';
import { ownAgentLoaded } from './app.mjs';
import { serviceOf } from '../daemon/service.mjs';

export default {
  summary: 'say whether there is a newer Flightdeck, and install it',
  usage: 'fdeck update [--check] [--json]',
  options: { check: { type: 'boolean' } },
  details: [
    'Asks the npm registry for the last version. With --check, only says it. Otherwise installs it the way this copy was',
    'installed (npm i -g, or a fast-forward of a git checkout with no changes), updates the hooks and the skill, and',
    'restarts the daemon. The app does the same with its «Actualizar» button.',
    'The daemon asks once a day, sending nothing about you: fdeck config set updates.check false stops it.',
    '--json fields: type "update", current, latest, available, checkedAt, how ("npm", "git" or "other"), command, error, last',
    'Exit 3 when this is the last version.',
  ],
  async run(ctx) {
    const home = homeDir(ctx.env);
    const status = await checkUpdate(home, { force: true });
    if (ctx.values.json) ctx.json({ type: 'update', ...status });
    if (status.error) throw new CliError(`could not ask for the last version: ${status.error}`);
    if (!status.available) {
      if (!ctx.values.json) ctx.print(`Flightdeck ${status.current} is the last version`);
      return 3;
    }
    if (ctx.values.check) {
      if (!ctx.values.json) ctx.print(`Flightdeck ${status.latest} is available (this is ${status.current}): fdeck update`);
      return 0;
    }
    const done = await applyUpdate(home, { env: ctx.env });
    if (!done.ok) throw new CliError(done.error);
    if (done.error) ctx.warn(done.error);
    if (await ownAgentLoaded(ctx.env)) await serviceOf().restart(ctx.env);
    else if (await liveServer(home)) ctx.warn('restart the daemon to use it: close Flightdeck and run fdeck app');
    else await startDaemon(ctx.env);
    if (!ctx.values.json) ctx.print(`updated to ${done.version}`);
    return 0;
  },
};
