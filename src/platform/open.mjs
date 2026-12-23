// Hands a link to the system, which opens it with the app registered for it: `open` on macOS, `xdg-open` on Linux and
// the URL handler of Windows. Always an argument array, never a shell: on Windows `start` would read a `&` in the link.
import path from 'node:path';
import { run } from '../collect/run.mjs';

export const system32 = (name, env = process.env) =>
  path.win32.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32', name);

// The program and its arguments for one link.
export function openCommand(link, { platform = process.platform, env = process.env } = {}) {
  if (platform === 'darwin') return ['/usr/bin/open', [link]];
  if (platform === 'win32') return [system32('rundll32.exe', env), ['url.dll,FileProtocolHandler', link]];
  return ['xdg-open', [link]];
}

// Resolves to the exit code, null when there was none. What these print can quote the link, so it is not read.
export async function openLink(link, runner = run, options) {
  const { code } = await runner(...openCommand(link, options));
  return code;
}
