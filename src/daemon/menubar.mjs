// The menu-bar helper: a small native program (native/menubar/) that shows how many things wait on you. The daemon
// starts it and takes it down with it. It reads the app's server like any other page does, so nothing here feeds it.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { nodePath, scriptPath } from '../hooks/install.mjs';

export const HELPER = fileURLToPath(new URL('../../vendor/darwin/fdeck-menubar', import.meta.url));
const RESTARTS = 3;
// A helper that ran this long before it left was not failing to start.
const STEADY_MS = 60_000;
const RESTART_MS = 2000;

// Returns { stop() }. Without a helper there is simply no menu bar: nothing here may take the daemon down.
export function startMenuBar({
  env, home, log, platform = process.platform, binary = HELPER, launch = spawn, restartMs = RESTART_MS,
  node = nodePath(), script = scriptPath(),
}) {
  let child = null;
  let timer = null;
  let stopped = false;
  let failures = 0;
  const handle = {
    stop() {
      stopped = true;
      clearTimeout(timer);
      child?.kill();
      child = null;
    },
  };
  if (platform !== 'darwin') return handle;
  if (!fs.existsSync(binary)) {
    log('menubar: this install has no helper');
    return handle;
  }

  function start() {
    const startedAt = Date.now();
    let over = false;
    // A failed start can report `error` and then `exit`: it counts once.
    const gone = (why) => {
      if (over || stopped) return;
      over = true;
      child = null;
      failures = Date.now() - startedAt >= STEADY_MS ? 1 : failures + 1;
      if (failures > RESTARTS) {
        log(`menubar: ${why}; not starting it again`);
        return;
      }
      log(`menubar: ${why}; starting it again`);
      timer = setTimeout(start, restartMs);
      timer.unref();
    };
    try {
      // The pipe is its lifeline: it leaves when this process closes it or ends in any way, a crash included. The
      // data dir goes in the environment, so the `fdeck app` it runs on a click serves the same one.
      child = launch(binary, ['--node', node, '--script', script], {
        env: { ...env, FLIGHTDECK_HOME: home }, stdio: ['pipe', 'ignore', 'ignore'],
      });
    } catch (error) {
      gone(`not started (${error.code ?? error.name})`);
      return;
    }
    child.on('error', (error) => gone(`not started (${error.code ?? error.name})`));
    child.on('exit', (code, signal) => gone(`exited (${signal ?? code})`));
    child.stdin?.on('error', () => {});
  }

  start();
  return handle;
}
