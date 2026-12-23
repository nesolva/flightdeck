// Opening a new Claude session with the next step already typed, and the one call that asks for it. The link is built
// here, from values the index holds (the command is a fixed template over an indexed path; the folder is the repo's main
// checkout): nothing a request carries goes into it. The prompt is loaded and not sent; the user sends it. The link is
// not a documented API of the app.
import { run } from '../collect/run.mjs';
import { isWithin } from '../index/paths.mjs';
import { openLink } from '../platform/open.mjs';

// The one place the link is made. Both parts are encoded, so a path with a space or an `&` arrives whole.
export const shipLink = (command, folder) =>
  `claude://code/new?q=${encodeURIComponent(command)}&folder=${encodeURIComponent(folder)}`;

// The main checkout of the roadmap's repo that holds the roadmap file, or null: not known, or the plan is somewhere
// else (another clone, a linked worktree). `rows` are the indexed repos.
export function mainCheckoutOf(rows, roadmap) {
  if (!roadmap.identity || !roadmap.path) return null;
  return rows.find((row) => row.main && row.identity === roadmap.identity && isWithin(row.path, roadmap.path))?.path ?? null;
}

// The same for the terminal: Claude Code's own documented link, for a machine without the desktop app.
export const terminalLink = (command, folder) =>
  `claude-cli://open?q=${encodeURIComponent(command)}&cwd=${encodeURIComponent(folder)}`;

// Resolves to the exit code, null when there was none. Where the desktop app may not be there (Linux), a link nothing
// answers is followed by the terminal's.
export async function openShip(command, folder, runner = run, { platform = process.platform } = {}) {
  const code = await openLink(shipLink(command, folder), runner, { platform });
  return code === 0 || platform !== 'linux' ? code : openLink(terminalLink(command, folder), runner, { platform });
}
