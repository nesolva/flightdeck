// Opens the app in a window of its own on macOS. `open` runs with an argument array, through a runner the tests
// replace.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../collect/run.mjs';

// Browsers with an app mode, in the order they are tried.
const BROWSERS = [['chrome', 'Google Chrome.app'], ['edge', 'Microsoft Edge.app']];
const FOLDERS = ['/Applications', path.join(os.homedir(), 'Applications')];

// Returns which window opened: "chrome", "edge", or "default" (a tab of the default browser).
export async function openWindow(url, { runner = (args) => run('/usr/bin/open', args), exists = fs.existsSync, folders = FOLDERS } = {}) {
  let window = 'default';
  let args = [url];
  for (const [name, bundle] of BROWSERS) {
    const found = folders.map((folder) => path.join(folder, bundle)).find((each) => exists(each));
    if (!found) continue;
    window = name;
    args = ['-na', found, '--args', `--app=${url}`];
    break;
  }
  const result = await runner(args);
  if (result.code !== 0) throw new Error(`open failed: open ${url} yourself`);
  return window;
}
