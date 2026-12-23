import { execFile } from 'node:child_process';
import fs from 'node:fs';

// Runs a tool with an argument array, never a shell string. Never rejects.
export function run(command, args, { cwd, env = process.env, timeout = 15_000, input } = {}) {
  return new Promise((resolve) => {
    if (cwd && !fs.existsSync(cwd)) {
      resolve({ code: null, stdout: '', stderr: `${cwd} is gone`, missing: false });
      return;
    }
    const child = execFile(command, args, { cwd, env, timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const missing = error?.code === 'ENOENT';
      const code = !error ? 0 : typeof error.code === 'number' ? error.code : null;
      const why = error?.killed ? `${command} timed out` : stderr || error?.message || '';
      resolve({ code, stdout: stdout ?? '', stderr: why, missing });
    });
    // A tool that is missing, or exits without reading, breaks the pipe: the callback already reports that.
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

export const firstLine = (text) => String(text).trim().split('\n')[0].slice(0, 160);

// `Promise.all` over `items`, at most `size` at a time.
export async function pool(items, size, work) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const at = next++;
      results[at] = await work(items[at]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return results;
}
