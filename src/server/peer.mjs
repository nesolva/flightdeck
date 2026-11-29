// Who is at the other end of a loopback connection. Host, Origin and token stop web pages, not local programs:
// another macOS user's can ask for the page, read its token and forge the rest. So only a connection whose other
// end is held by a process of the daemon's own user is served. Anything unsure is a no.
import { execFile } from 'node:child_process';

const LSOF = '/usr/sbin/lsof';
const TIMEOUT_MS = 3000;
const AT_ONCE = 4;
const WAITING = 64;

// An absolute path and an argument array. `-a -u`: only this user's sockets are listed at all.
const lsof = (args) =>
  new Promise((resolve, reject) => {
    execFile(LSOF, args, { env: {}, timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout));
  });

// Returns `({ remotePort, localPort }) => Promise<boolean>`, ports as the server sees them.
export function createPeerCheck({ run = lsof, uid = process.getuid?.() } = {}) {
  let running = 0;
  const queue = [];

  async function ask({ remotePort, localPort }) {
    if (uid === undefined || !Number.isInteger(remotePort) || !Number.isInteger(localPort)) return false;
    try {
      const out = await run(['-nP', '-w', '-a', '-u', String(uid), `-iTCP@127.0.0.1:${remotePort}`, '-Fn']);
      // The server's own end is listed too, the other way round. Only the client's end counts.
      return out.split('\n').includes(`n127.0.0.1:${remotePort}->127.0.0.1:${localPort}`);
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
