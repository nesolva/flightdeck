// Who is at the other end of a loopback connection. Host, Origin and token stop web pages, not local programs:
// another user's on the same machine can ask for the page, read its token and forge the rest. So only a connection
// whose other end is held by a process of the daemon's own user is served. Anything unsure is a no.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import { system32 } from '../platform/open.mjs';

const LSOF = '/usr/sbin/lsof';
const TCP_TABLE = '/proc/net/tcp';
const TIMEOUT_MS = 3000;
const AT_ONCE = 4;
const WAITING = 64;

// Absolute paths and argument arrays only.
const program = (command, env = {}) => (args) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { env, timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout) =>
      error ? reject(error) : resolve(stdout));
  });

// Each of these answers `({ remotePort, localPort }) => Promise<boolean>`, ports as the server sees them, and may throw.
// The server's own end is listed too, the other way round: only the client's end counts.

// macOS. `-a -u`: only this user's sockets are listed at all.
const byLsof = ({ run = program(LSOF), uid = process.getuid?.() }) => async ({ remotePort, localPort }) => {
  if (uid === undefined) return false;
  const out = await run(['-nP', '-w', '-a', '-u', String(uid), `-iTCP@127.0.0.1:${remotePort}`, '-Fn']);
  return out.split('\n').includes(`n127.0.0.1:${remotePort}->127.0.0.1:${localPort}`);
};

const LOOPBACK = '0100007F';
const ESTABLISHED = '01';
const hexPort = (port) => port.toString(16).toUpperCase().padStart(4, '0');

// Linux. The kernel's own table names the owner of each socket. Only an established one: a socket that was closed is
// listed under root whoever had it.
const byTable = ({ read = () => fs.readFile(TCP_TABLE, 'utf8'), uid = process.getuid?.() }) => async ({ remotePort, localPort }) => {
  if (uid === undefined) return false;
  const [local, remote] = [`${LOOPBACK}:${hexPort(remotePort)}`, `${LOOPBACK}:${hexPort(localPort)}`];
  const row = (await read()).split('\n').map((line) => line.trim().split(/\s+/))
    .find((fields) => fields[1] === local && fields[2] === remote);
  return row?.[3] === ESTABLISHED && row[7] === String(uid);
};

const windowsUser = () => {
  const { username } = os.userInfo();
  return process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${username}` : username;
};

// Windows. `netstat` names the process at each end, and `tasklist` lists that process only when it is this user's.
// The words in both outputs are translated, so only addresses and numbers are read.
const byProcess = ({
  netstat = program(system32('netstat.exe'), { SystemRoot: process.env.SystemRoot }),
  tasklist = program(system32('tasklist.exe'), { SystemRoot: process.env.SystemRoot }),
  user = windowsUser(),
}) => async ({ remotePort, localPort }) => {
  const [local, remote] = [`127.0.0.1:${remotePort}`, `127.0.0.1:${localPort}`];
  const row = (await netstat(['-ano', '-p', 'TCP'])).split(/\r?\n/).map((line) => line.trim().split(/\s+/))
    .find((fields) => fields[1] === local && fields[2] === remote);
  const pid = row?.at(-1);
  if (!/^[1-9]\d*$/.test(pid ?? '')) return false;
  const out = await tasklist(['/FI', `PID eq ${pid}`, '/FI', `USERNAME eq ${user}`, '/NH', '/FO', 'CSV']);
  return out.split(/\r?\n/).some((line) => line.split('","')[1] === pid);
};

const BY_PLATFORM = { darwin: byLsof, linux: byTable, win32: byProcess };

export function createPeerCheck({ platform = process.platform, ...options } = {}) {
  let running = 0;
  const queue = [];
  const check = Object.hasOwn(BY_PLATFORM, platform) ? BY_PLATFORM[platform](options) : async () => false;

  async function ask(ends) {
    if (!Number.isInteger(ends.remotePort) || !Number.isInteger(ends.localPort)) return false;
    try {
      return await check(ends);
    } catch {
      return false;
    }
  }

  // A few processes at a time, so a flood of connections does not become a flood of processes.
  return async (ends) => {
    if (running >= AT_ONCE) {
      if (queue.length >= WAITING) return false;
      await new Promise((resolve) => queue.push(resolve));
    } else running += 1;
    try {
      return await ask(ends);
    } finally {
      // The slot goes to the next in line, if any.
      const next = queue.shift();
      if (next) next();
      else running -= 1;
    }
  };
}
