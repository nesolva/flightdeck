import fs from 'node:fs';
import {
  leavesNothing, planInstall, quietTools, quietWarning, recordInstall, scriptPath, writeSettings,
} from '../hooks/install.mjs';
import { homeDir } from '../index/config.mjs';
import { lineDiff } from './_diff.mjs';
import { CliError } from './_output.mjs';

const verb = ({ changed }, { remove, dryRun }) => {
  if (!changed) return remove ? 'no Flightdeck hooks to remove' : 'already installed';
  const done = remove ? 'hooks removed' : 'hooks installed';
  return dryRun ? (remove ? 'would remove hooks' : 'would add hooks') : done;
};

export default {
  summary: 'add the session hooks to Claude Code and Cursor',
  usage: 'fdeck install [--dry-run] [--remove] [--json]',
  details: [
    'Merges into ~/.claude/settings.json and ~/.cursor/hooks.json (or FLIGHTDECK_CLAUDE_SETTINGS and',
    'FLIGHTDECK_CURSOR_HOOKS). Your own hooks are kept as they are. The first change of a file saves',
    '<file>.flightdeck-bak. A second run changes nothing.',
    '--dry-run  print the diff and write nothing',
    '--remove   take Flightdeck\'s hooks out, and delete a file that only the install had created',
    '--json fields: type, tool, file, changed, backup, dryRun, remove',
  ],
  options: { 'dry-run': { type: 'boolean' }, remove: { type: 'boolean' } },
  async run(ctx) {
    const dryRun = Boolean(ctx.values['dry-run']);
    const remove = Boolean(ctx.values.remove);
    const home = homeDir(ctx.env);
    let plans;
    try {
      plans = planInstall(ctx.env, { remove });
    } catch (error) {
      throw new CliError(error.message);
    }
    for (const plan of plans) {
      let backup = null;
      if (!dryRun && plan.changed) {
        if (remove && leavesNothing(home, plan)) fs.rmSync(plan.file);
        else backup = writeSettings(plan);
      }
      if (ctx.values.json) {
        ctx.json({ type: 'install', tool: plan.tool, file: plan.file, changed: plan.changed, backup, dryRun, remove });
        continue;
      }
      ctx.print(`${plan.tool}: ${verb(plan, { remove, dryRun })} · ${plan.file}${backup ? ` (backup ${backup})` : ''}`);
      if (dryRun && plan.changed) lineDiff(plan.before, plan.after).forEach(ctx.print);
      if (!remove && plan.config.disableAllHooks === true) {
        ctx.warn(`${plan.file} sets disableAllHooks, so no hook runs`);
      }
    }
    if (dryRun) return 0;
    recordInstall(home, plans, { remove, now: Date.now() });
    if (!remove) {
      if (scriptPath().includes('/.claude/worktrees/')) {
        ctx.warn('the hooks point into a git worktree and stop working when it is removed: install from a lasting checkout');
      }
      quietTools(home, Date.now()).forEach((quiet) => ctx.warn(quietWarning(quiet)));
    }
    return 0;
  },
};
