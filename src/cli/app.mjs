// `fdeck app`: finds the daemon's server, starting the daemon if it has to, and opens Flightdeck.app on it.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { daemonBeat, isAlive } from '../collect/keeper.mjs';
import { run } from '../collect/run.mjs';
import { installedApp } from '../daemon/app.mjs';
import { LABEL, NODE_FLAGS, agentStatus, launchctl, plistPath } from '../daemon/launchd.mjs';
import { nodePath, scriptPath } from '../hooks/install.mjs';
import { homeDir } from '../index/config.mjs';
import { openIndex } from '../index/db.mjs';
import { TOKEN_HEADER } from '../server/guard.mjs';
import { privateDir, readServerFile, storedPathFolders } from '../server/server-file.mjs';
import { CliError } from './_output.mjs';
import { applicationFolders } from './install.mjs';

const START_MS = 20_000;
const POLL_MS = 200;

// The body of /api/health on this port, or null.
const health = (port) =>
  new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', agent: false, timeout: 5000 }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (text += chunk.slice(0, 4096 - text.length)));
      res.on('end', () => {
        try {
          resolve(res.statusCode === 200 ? JSON.parse(text) : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });

const processExists = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // Another user's process included: it is not our daemon.
    return false;
  }
};

// The port of a server that is really ours, or null. A server.json left by a crash can name a port that something
// else holds by now, so its process must be alive and the port must answer as that process.
export async function liveServer(home) {
  const { port, pid } = readServerFile(home) ?? {};
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(pid) || !processExists(pid)) return null;
  const answer = await health(port);
  return answer?.app === 'flightdeck' && answer.pid === pid ? port : null;
}

const xml = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// Starts the daemon: through its LaunchAgent when the installed one serves this data dir, else on its own.
// True when Flightdeck's LaunchAgent is loaded and is this data dir's. An agent installed for another data dir is
// someone else's daemon: starting it would not serve this one.
export async function ownAgentLoaded(env, { runner = launchctl, uid = process.getuid() } = {}) {
  const errors = path.join(homeDir(env), 'daemon.err.log');
  let plist = '';
  try {
    plist = fs.readFileSync(plistPath(env), 'utf8');
  } catch {
    return false;
  }
  return plist.includes(`<string>${xml(errors)}</string>`) && (await agentStatus(env, { runner, uid })).loaded;
}

// Started by Flightdeck.app opened from the Finder, a daemon would get the short PATH macOS gives an app, without gh or
// localci. The stored folders it lacks go after its own, so a terminal's PATH still decides what is found first.
function withStoredPath(env, home) {
  const own = env.PATH ? env.PATH.split(path.delimiter) : [];
  const missing = [...new Set(storedPathFolders(home))].filter((folder) => !own.includes(folder));
  return missing.length ? { ...env, PATH: [...own, ...missing].join(path.delimiter) } : env;
}

export async function startDaemon(env, { runner = launchctl, uid = process.getuid(), launch = spawn } = {}) {
  const home = homeDir(env);
  const errors = path.join(home, 'daemon.err.log');
  if (await ownAgentLoaded(env, { runner, uid })) {
    const result = await runner(['kickstart', `gui/${uid}/${LABEL}`]);
    if (result.code === 0) return 'launchd';
  }
  privateDir(home);
  const output = fs.openSync(errors, 'a', 0o600);
  try {
    launch(nodePath(), [...NODE_FLAGS, scriptPath(), 'daemon'], {
      detached: true, stdio: ['ignore', output, output], env: withStoredPath(env, home),
    }).unref();
  } finally {
    fs.closeSync(output);
  }
  return 'process';
}

async function daemonRuns(home) {
  const db = await openIndex(home, { create: false });
  if (!db) return false;
  const beat = daemonBeat(db);
  db.close();
  return isAlive(beat, Date.now());
}

// Returns { port, started }.
export async function ensureServer(env, { start = startDaemon, waitMs = START_MS, pollMs = POLL_MS } = {}) {
  const home = homeDir(env);
  const running = await liveServer(home);
  if (running) return { port: running, started: false };
  // A daemon that beats may be a moment away from listening. A second one would only leave.
  const already = await daemonRuns(home);
  if (!already) await start(env);
  const deadline = Date.now() + (already ? Math.min(waitMs, 5000) : waitMs);
  while (Date.now() < deadline) {
    await sleep(pollMs);
    const port = await liveServer(home);
    if (port) return { port, started: !already };
  }
  throw new CliError(already
    ? `the daemon runs but its app does not answer: see flightdeck.log in ${home}, then restart it (fdeck daemon install, or stop yours and run fdeck app)`
    : `the daemon did not start the app: see daemon.err.log and flightdeck.log in ${home}`);
}

// The app's address, at a task or a roadmap when one is named. The app routes by the fragment (ui/app.js), which
// never reaches the server. The token is never part of it: the page carries its own.
export function appUrl(port, { task, roadmap } = {}) {
  const route = task ? `#/t/${encodeURIComponent(task)}` : roadmap ? `#/r/${encodeURIComponent(roadmap)}` : '';
  return `http://127.0.0.1:${port}/${route}`;
}

// POST /api/show on our own server: the status, or null when it did not answer.
const postShow = (port, token, route) =>
  new Promise((resolve) => {
    const body = JSON.stringify(route);
    const req = http.request({
      host: '127.0.0.1', port, path: '/api/show', method: 'POST', agent: false, timeout: 20_000,
      headers: {
        origin: `http://127.0.0.1:${port}`, [TOKEN_HEADER]: token, 'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
      },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end(body);
  });

// The command. `runner(command, args)` runs `open`, like `run`; `ensure` is ensureServer.
export async function openApp({ env, values, print, json }, { runner = run, ensure = ensureServer } = {}) {
  if (process.platform !== 'darwin') throw new CliError('the app needs macOS in this version');
  const { task, roadmap } = values;
  if (task && roadmap) throw new CliError('app takes --task or --roadmap, not both', 2);
  const opens = !values['no-open'];
  // Looked for first: without it there is no reason to start anything.
  const app = opens ? await installedApp(applicationFolders(env)) : null;
  if (opens && !app) throw new CliError('Flightdeck.app is not installed: run fdeck install');
  const { port, started } = await ensure(env);
  const url = appUrl(port, { task, roadmap });
  if (opens) {
    const { code } = await runner('/usr/bin/open', ['-a', app, '--args', '--home', homeDir(env)]);
    if (code !== 0) throw new CliError(`could not open Flightdeck.app (open exit ${code ?? 'unknown'}): run fdeck install`);
    // The app may still be starting: the daemon holds this until it listens.
    if (task || roadmap) {
      const server = readServerFile(homeDir(env));
      const status = server?.port === port ? await postShow(port, server.token, task ? { task } : { roadmap }) : null;
      if (status !== 200) {
        throw new CliError(`the app opened but was not told where to go (${status ?? 'no answer'}): ` +
          'if you just upgraded, restart the daemon (fdeck daemon install, or stop yours and run fdeck app)');
      }
    }
  }
  const window = opens ? 'app' : null;
  if (values.json) json({ type: 'app', url, started, window });
  else print(`${window ? 'opened' : 'serving'} ${url}${started ? ' (daemon started)' : ''}`);
  return 0;
}

export default {
  summary: 'open the Flightdeck app, starting the daemon if needed',
  usage: 'fdeck app [--task <id> | --roadmap <id>] [--no-open] [--json]',
  options: { 'no-open': { type: 'boolean' }, task: { type: 'string' }, roadmap: { type: 'string' } },
  details: [
    'Opens Flightdeck.app, which fdeck install puts in /Applications (or ~/Applications).',
    'The server listens on 127.0.0.1 only and answers only programs run by the same macOS user as the daemon.',
    'It runs inside the daemon: without a LaunchAgent (fdeck daemon install), fdeck app leaves a daemon running in',
    'the background until you log out or end that process.',
    '--no-open starts the server and prints its address, and opens nothing.',
    '--task opens one task, by T-nn or the id in the app\'s address; --roadmap one roadmap, by that id.',
    '--json fields: type "app", url, started, window ("app", or null with --no-open)',
  ],
  run: (ctx) => openApp(ctx),
};
