// Flightdeck.app as the daemon sees it: which installed bundle is ours, how it is launched, and what is held for it
// while it is not listening. Its path comes from the Applications folders given in code, never from a request, an event
// or config. `open` runs with an argument array, and no text of a notification is ever one of them.
import os from 'node:os';
import path from 'node:path';
import { run } from '../collect/run.mjs';

export const BUNDLE_ID = 'com.nesolva.flightdeck';
export const APP_NAME = 'Flightdeck.app';
export const APP_FOLDERS = ['/Applications', path.join(os.homedir(), 'Applications')];
export const PENDING_LIMIT = 20;
export const PENDING_MS = 60_000;

// The bundle id in a bundle's Info.plist, or null when it cannot be read. `plutil` reads both forms of a plist.
export async function bundleId(app) {
  const plist = path.join(app, 'Contents', 'Info.plist');
  const { code, stdout } = await run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist]);
  return code === 0 ? stdout.trim() : null;
}

// The first Flightdeck.app in `folders` that carries our bundle id, or null.
export async function installedApp(folders = APP_FOLDERS) {
  for (const folder of folders) {
    const app = path.join(folder, APP_NAME);
    if ((await bundleId(app)) === BUNDLE_ID) return app;
  }
  return null;
}

// Starts the installed app without bringing it forward, asks it for no window and names the data dir it is for. `app` is
// null when none is installed.
export async function launchApp({ home, folders = APP_FOLDERS, runner = run }) {
  const app = await installedApp(folders);
  if (!app) return { app: null, code: null };
  const { code } = await runner('/usr/bin/open', ['-g', '-a', app, '--args', '--background', '--home', home]);
  return { app, code };
}

// What the daemon tells the app. `deliver(name, data)` returns how many app streams got the event. With none, it is
// held (PENDING_LIMIT events, PENDING_MS each) and the app is launched once for all that wait: again only after one of
// its streams has connected, or PENDING_MS later. Without `launch` nothing is started. `ready()`: the server listens,
// so a launched app would find it. Nothing here is kept on disk.
export function createAppChannel({ deliver, launch = null, ready = () => true, now = Date.now, log }) {
  let held = [];
  let launchedAt = null;
  let saidMissing = false;
  let saidFull = false;

  function expire() {
    const kept = held.filter((event) => event.until > now());
    const dropped = held.length - kept.length;
    held = kept;
    if (dropped) log(`app: dropped ${dropped} event(s) it did not collect in time`);
  }

  // False only when there is no app to launch.
  async function start() {
    if (!launch || !ready() || (launchedAt !== null && now() - launchedAt < PENDING_MS)) return true;
    // Set before the wait, so that what comes meanwhile does not launch it again.
    launchedAt = now();
    try {
      const { app, code } = await launch();
      if (!app) {
        launchedAt = null;
        held = [];
        if (!saidMissing) log('app: Flightdeck.app is not installed, so nothing is notified: run fdeck install');
        saidMissing = true;
        return false;
      }
      saidMissing = false;
      // The code only: what `open` prints holds paths.
      if (code !== 0) log(`app: open failed (${code ?? 'no exit code'})`);
    } catch (error) {
      log(`app: not launched (${error.code ?? error.name})`);
    }
    return true;
  }

  return {
    start,
    expire,
    // True when the event was sent or is held, false when there is no app to hold it for.
    async send(name, data) {
      expire();
      if (deliver(name, data) > 0) return true;
      held.push({ name, data, until: now() + PENDING_MS });
      if (held.length > PENDING_LIMIT) {
        held.shift();
        if (!saidFull) log(`app: more than ${PENDING_LIMIT} events wait for it, dropping the oldest`);
        saidFull = true;
      }
      return start();
    },
    // An app stream just connected: it gets what waited, and quitting it later is answered with a new launch.
    connected() {
      launchedAt = null;
      saidFull = false;
      expire();
      held = held.filter(({ name, data }) => deliver(name, data) === 0);
    },
    drop() {
      if (held.length) log(`app: dropped ${held.length} event(s) it never collected`);
      held = [];
    },
  };
}
