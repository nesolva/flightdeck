// What keeps the daemon running, by system: a LaunchAgent on macOS, a systemd user service on Linux, an entry in the
// user's Run key on Windows. Everything outside this folder asks here.
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { daemonBeat, isAlive } from '../collect/keeper.mjs';
import { homeDir } from '../index/config.mjs';
import { openIndex } from '../index/db.mjs';
import { LABEL, agentStatus, installAgent, launchctl, plistPath, uninstallAgent } from './launchd.mjs';
import * as logon from './logon.mjs';
import * as systemd from './systemd.mjs';

const xml = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const userId = (uid) => uid ?? process.getuid();

export const SERVICE_NAMES = { darwin: 'LaunchAgent', linux: 'systemd user service', win32: 'logon entry' };

async function pidOf(env) {
  const db = await openIndex(homeDir(env), { create: false });
  if (!db) return null;
  const beat = daemonBeat(db);
  db.close();
  return isAlive(beat, Date.now()) ? beat.pid : null;
}

// Windows has no signal a process can answer: this ends it at once, and its heartbeat goes stale.
async function stopByPid(env) {
  const pid = await pidOf(env);
  if (pid === null) return;
  try {
    process.kill(pid);
  } catch {
    return;
  }
  for (let left = 50; left > 0; left -= 1) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await sleep(100);
  }
}

const SERVICES = {
  darwin: {
    status: async (env, { runner = launchctl, uid } = {}) => {
      const { plist, ...rest } = await agentStatus(env, { runner, uid: userId(uid) });
      return { file: plist, ...rest };
    },
    install: (env) => installAgent(env),
    uninstall: (env) => uninstallAgent(env),
    // An agent installed for another data dir is someone else's daemon: starting it would not serve this one.
    owns: async (env, { runner = launchctl, uid } = {}) => {
      let plist = '';
      try {
        plist = fs.readFileSync(plistPath(env), 'utf8');
      } catch {
        return false;
      }
      return plist.includes(`<string>${xml(path.join(homeDir(env), 'daemon.err.log'))}</string>`) &&
        (await agentStatus(env, { runner, uid: userId(uid) })).loaded;
    },
    start: async (env, { runner = launchctl, uid } = {}) => (await runner(['kickstart', `gui/${userId(uid)}/${LABEL}`])).code === 0,
    restart: async (env, { runner = launchctl, uid } = {}) => (await runner(['kickstart', '-k', `gui/${userId(uid)}/${LABEL}`])).code === 0,
    how: 'launchd',
  },
  linux: {
    status: (env, options) => systemd.status(env, options),
    install: (env) => systemd.install(env),
    uninstall: (env) => systemd.uninstall(env),
    owns: async (env, options) => systemd.serves(env) && (await systemd.status(env, options)).loaded,
    start: (env, { runner } = {}) => systemd.start(runner),
    restart: (env, { runner } = {}) => systemd.restart(runner),
    how: 'systemd',
  },
  win32: {
    status: (env, options) => logon.status(env, { pidOf, ...options }),
    install: async (env, { launch } = {}) => {
      await logon.install(env, { stop: stopByPid, launch });
      return logon.status(env, { pidOf });
    },
    uninstall: (env) => logon.uninstall(env, { stop: stopByPid }),
    // Nothing manages the process: it is started and restarted as any daemon without a service.
    owns: async () => false,
    start: async () => false,
    restart: async () => false,
    how: 'logon',
  },
};

// The service of this system, or null where there is none to install.
export const serviceOf = (platform = process.platform) => (Object.hasOwn(SERVICES, platform) ? SERVICES[platform] : null);
