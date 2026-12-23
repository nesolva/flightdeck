import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../collect/run.mjs';
import { APP_FOLDERS, APP_NAME, BUNDLE_ID, bundleId } from '../daemon/app.mjs';
import {
  leavesNothing, planInstall, quietTools, quietWarning, recordInstall, inWorktree, writeSettings,
} from '../hooks/install.mjs';
import { planSkills, writeSkill } from '../hooks/skill.mjs';
import { expandHome, homeDir } from '../index/config.mjs';
import { lineDiff } from './_diff.mjs';
import { CliError } from './_output.mjs';

// Where this command and `fdeck app` look for Flightdeck.app. FLIGHTDECK_APPLICATIONS is one folder that replaces
// both of the real ones, with no way back to them. The daemon never reads it.
export const applicationFolders = (env) =>
  env.FLIGHTDECK_APPLICATIONS ? [path.resolve(expandHome(env.FLIGHTDECK_APPLICATIONS))] : APP_FOLDERS;

// The bundle this package ships.
const SHIPPED_APP = fileURLToPath(new URL('../../vendor/darwin.noindex/Flightdeck.app', import.meta.url));
const NOT_ALLOWED = new Set(['EACCES', 'EPERM', 'EROFS']);

// 'absent', 'ours' or 'other'. A bundle whose id cannot be read is not ours.
async function whatIs(app) {
  try {
    fs.lstatSync(app);
  } catch (error) {
    if (error.code === 'ENOENT') return 'absent';
  }
  return (await bundleId(app)) === BUNDLE_ID ? 'ours' : 'other';
}

// The same names, bytes, links and executable bits. What cannot be read is not the same.
function sameTree(a, b) {
  try {
    const [from, to] = [a, b].map((each) => fs.lstatSync(each));
    if (from.isSymbolicLink() || to.isSymbolicLink()) {
      return from.isSymbolicLink() && to.isSymbolicLink() && fs.readlinkSync(a) === fs.readlinkSync(b);
    }
    if (from.isDirectory() || to.isDirectory()) {
      const [mine, theirs] = [a, b].map((each) => fs.readdirSync(each).sort());
      return mine.join('/') === theirs.join('/') && mine.every((name) => sameTree(path.join(a, name), path.join(b, name)));
    }
    return Boolean(from.mode & 0o111) === Boolean(to.mode & 0o111) && fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
}

// Whether the folder, or the one it would be made in, can be written.
function writable(folder) {
  for (let dir = folder; ; dir = path.dirname(dir)) {
    try {
      fs.accessSync(dir, fs.constants.W_OK);
      return true;
    } catch (error) {
      if (error.code !== 'ENOENT' || dir === path.dirname(dir)) return false;
    }
  }
}

// A bundle is never changed or deleted in place: it is renamed aside first, which either works whole or not at all.
const aside = (app, suffix) => path.join(path.dirname(app), `.${path.basename(app)}.${process.pid}.${suffix}`);
const discard = (dir) => fs.rmSync(dir, { recursive: true, force: true });

// Deletes a bundle already renamed aside. Returns where it stayed when that failed, else null: the rename is done, so a
// failure here must not read as a change that was not allowed.
function discardOld(old) {
  try {
    discard(old);
    return null;
  } catch {
    return old;
  }
}

// Copies `source` under a temporary name and renames it to `app`. Only with `replaces`, the caller having just read our
// bundle id there, is what holds that name moved away: anything else makes the rename fail.
function putCopy(source, app, replaces) {
  fs.mkdirSync(path.dirname(app), { recursive: true });
  const [fresh, old] = [aside(app, 'new'), aside(app, 'old')];
  try {
    discard(fresh);
    fs.cpSync(source, fresh, { recursive: true, verbatimSymlinks: true });
    if (replaces) fs.renameSync(app, old);
    try {
      fs.renameSync(fresh, app);
    } catch (error) {
      if (replaces) fs.renameSync(old, app);
      throw error;
    }
  } finally {
    discard(fresh);
  }
  return replaces ? discardOld(old) : null;
}

function removeBundle(app) {
  const old = aside(app, 'old');
  fs.renameSync(app, old);
  return discardOld(old);
}

async function isRunning(app) {
  const { stdout } = await run('/bin/ps', ['-axww', '-o', 'command=']);
  return stdout.split('\n').some((line) => line.startsWith(`${app}/Contents/MacOS/`));
}

const stayed = (leftover) => leftover && `the previous copy could not be deleted: remove ${leftover}`;
const notOurs = (app) => `${app} is not Flightdeck's app and was left alone`;

// Into the first folder that can be written, replacing only a bundle with our id. One line of result.
async function installApp({ folders, source, dryRun, running }) {
  if ((await bundleId(source)) !== BUNDLE_ID) {
    return [{ file: null, changed: false, text: 'not in this install', warnings: ['this install has no Flightdeck.app'] }];
  }
  let keptBack = null; // an older copy of ours, in a folder that cannot be written
  for (const folder of folders) {
    const file = path.join(folder, APP_NAME);
    const found = await whatIs(file);
    if (found === 'other') throw new CliError(`${notOurs(file)}: move it and run fdeck install again`);
    if (found === 'ours' && sameTree(source, file)) return [{ file, changed: false, text: 'already installed' }];
    const wasOpen = found === 'ours' && !dryRun && (await running(file));
    let allowed = writable(folder);
    let leftover = null;
    if (allowed && !dryRun) {
      try {
        leftover = putCopy(source, file, found === 'ours');
      } catch (error) {
        if (!NOT_ALLOWED.has(error.code)) {
          throw new CliError(`could not install Flightdeck.app in ${folder} (${error.code ?? error.name})`);
        }
        allowed = false;
      }
    }
    if (!allowed) {
      if (found === 'ours') keptBack ??= file;
      continue;
    }
    const done = found === 'ours' ? 'update' : 'install';
    const warnings = [
      wasOpen && 'Flightdeck is open: quit it and open it again to run this version',
      keptBack && `an older copy stays at ${keptBack} and is the one that opens: remove it`,
      stayed(leftover),
    ].filter(Boolean);
    const past = done === 'update' ? 'updated' : 'installed';
    return [{ file, changed: true, text: dryRun ? `would ${done}` : past, warnings }];
  }
  throw new CliError(`could not install Flightdeck.app: cannot write ${folders.join(' or ')}`);
}

// Every copy that carries our bundle id, and nothing else.
async function removeApp({ folders, dryRun, running }) {
  const lines = [];
  for (const folder of folders) {
    const file = path.join(folder, APP_NAME);
    const found = await whatIs(file);
    if (found === 'absent') continue;
    if (found === 'other') {
      lines.push({ file, changed: false, text: 'left alone', warnings: [notOurs(file)] });
      continue;
    }
    const wasOpen = !dryRun && (await running(file));
    let leftover = null;
    if (!dryRun) {
      try {
        leftover = removeBundle(file);
      } catch (error) {
        throw new CliError(`could not remove ${file} (${error.code ?? error.name})`);
      }
    }
    lines.push({
      file, changed: true, text: dryRun ? 'would remove' : 'removed',
      warnings: [wasOpen && 'Flightdeck is still open: quit it', stayed(leftover)].filter(Boolean),
    });
  }
  return lines.length ? lines : [{ file: null, changed: false, text: 'nothing to remove' }];
}

const verb = ({ changed }, { remove, dryRun }) => {
  if (!changed) return remove ? 'no Flightdeck hooks to remove' : 'already installed';
  const done = remove ? 'hooks removed' : 'hooks installed';
  return dryRun ? (remove ? 'would remove hooks' : 'would add hooks') : done;
};

// The command. `source` is the bundle to install, `folders` where, and `running(app)` whether that copy is open.
export async function install(ctx, {
  source = SHIPPED_APP, folders = applicationFolders(ctx.env), running = isRunning, platform = process.platform,
} = {}) {
  const dryRun = Boolean(ctx.values['dry-run']);
  const remove = Boolean(ctx.values.remove);
  const home = homeDir(ctx.env);
  let plans;
  let skills;
  try {
    plans = planInstall(ctx.env, { remove });
    skills = planSkills(ctx.env, home, { remove });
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
  if (!dryRun) {
    recordInstall(home, plans, { remove, now: Date.now() });
    if (!remove) {
      if (inWorktree()) {
        ctx.warn('the hooks point into a git worktree and stop working when it is removed: install from a lasting checkout');
      }
      quietTools(home, Date.now()).forEach((quiet) => ctx.warn(quietWarning(quiet)));
    }
  }
  for (const skill of skills) {
    const backup = !dryRun && skill.changed ? writeSkill(home, skill) : null;
    if (ctx.values.json) {
      ctx.json({ type: 'install', tool: `${skill.tool}-skill`, file: skill.file, changed: skill.changed, backup, dryRun, remove });
      continue;
    }
    const done = remove ? ['would remove', 'removed'] : skill.before === null ? ['would install', 'installed'] : ['would update', 'updated'];
    const same = !remove ? 'already installed' : skill.edited ? 'yours, left alone' : 'nothing to remove';
    ctx.print(`${skill.tool} skill: ${skill.changed ? done[dryRun ? 0 : 1] : same} · ${skill.file}${backup ? ` (backup ${backup})` : ''}`);
  }
  if (!remove && !dryRun && !ctx.values.json && plans.some((plan) => plan.tool === 'codex' && plan.changed)) {
    ctx.print('codex: open it once and trust the new hooks when it asks (or with /hooks): until then it does not run them');
  }
  // Elsewhere the board opens in the browser.
  if (platform !== 'darwin') return 0;
  // After the hooks, which an app that cannot be installed must not hold back.
  const lines = remove
    ? await removeApp({ folders, dryRun, running })
    : await installApp({ folders, source, dryRun, running });
  for (const { file, changed, text, warnings = [] } of lines) {
    if (ctx.values.json) ctx.json({ type: 'install', tool: 'app', file, changed, backup: null, dryRun, remove });
    else ctx.print(`app: ${text}${file ? ` · ${file}` : ''}`);
    warnings.forEach(ctx.warn);
  }
  return 0;
}

export default {
  summary: 'add the session hooks and the skill to Claude Code, Codex and Cursor, and the app on macOS',
  usage: 'fdeck install [--dry-run] [--remove] [--json]',
  details: [
    'Merges into ~/.claude/settings.json, ~/.codex/hooks.json (when ~/.codex is there) and ~/.cursor/hooks.json, or',
    'FLIGHTDECK_CLAUDE_SETTINGS, FLIGHTDECK_CODEX_HOOKS and FLIGHTDECK_CURSOR_HOOKS. CLAUDE_CONFIG_DIR and CODEX_HOME',
    'are followed. Your own hooks are kept as they are. The first change of a file saves <file>.flightdeck-bak. A second',
    'run changes nothing. Codex runs a new hook only after you trust it there.',
    'Writes the flightdeck skill to skills/flightdeck/SKILL.md beside the settings of Claude Code and Codex, so that',
    '"use flightdeck to keep me in the loop" is enough. A copy you changed is backed up before it is replaced.',
    'macOS: copies Flightdeck.app to /Applications when it can be written, else to ~/Applications. It replaces, and',
    '--remove deletes, only an app with Flightdeck\'s own bundle id. FLIGHTDECK_APPLICATIONS is one folder used',
    'in place of both. Run it again after an upgrade.',
    '--dry-run  show what would change and write nothing',
    '--remove   take Flightdeck\'s hooks and app out, and delete a file that only the install had created',
    '--json fields: type, tool ("claude", "codex", "cursor", "claude-skill", "codex-skill" or "app"), file, changed, backup, dryRun, remove',
  ],
  options: { 'dry-run': { type: 'boolean' }, remove: { type: 'boolean' } },
  run: (ctx) => install(ctx),
};
