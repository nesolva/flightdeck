// The user LaunchAgent that keeps the daemon running. `launchctl` runs with an argument array, through a runner the
// tests replace.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { run } from '../collect/run.mjs';
import { nodePath, scriptPath } from '../hooks/install.mjs';
import { expandHome, homeDir } from '../index/config.mjs';

export const LABEL = 'com.nesolva.flightdeck';
// For the idle memory limit. Each tick parses megabytes of cached pull requests: left to itself V8 let that grow past
// 150 MB. With a small young generation, and `gc` for the daemon to call after each piece of work, it stays near 55.
export const NODE_FLAGS = ['--expose-gc', '--max-semi-space-size=1'];
const ATTEMPTS = 50;
const PAUSE_MS = 200;
// launchd starts agents with a bare PATH and none of the shell's variables.
const CARRIED = ['PATH', 'FLIGHTDECK_DESKTOP_SESSIONS'];

export const plistPath = (env) =>
  path.join(
    path.resolve(expandHome(env.FLIGHTDECK_LAUNCH_AGENTS || path.join(os.homedir(), 'Library/LaunchAgents'))),
    `${LABEL}.plist`,
  );

const xml = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const string = (value) => `<string>${xml(value)}</string>`;

// Without the PATH it was installed with, the daemon would not find gh or localci, and would cache that as their
// answer for every command.
export function plistText({ env, node = nodePath(), script = scriptPath() }) {
  const variables = CARRIED.filter((name) => env[name]).map((name) => [name, env[name]]);
  if (env.FLIGHTDECK_HOME) variables.push(['FLIGHTDECK_HOME', homeDir(env)]);
  const errors = path.join(homeDir(env), 'daemon.err.log');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${string(LABEL)}
  <key>ProgramArguments</key>
  <array>
    ${[node, ...NODE_FLAGS, script, 'daemon'].map(string).join('\n    ')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${variables.map(([name, value]) => `    <key>${xml(name)}</key>\n    ${string(value)}`).join('\n')}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  ${string(errors)}
  <key>StandardErrorPath</key>
  ${string(errors)}
</dict>
</plist>
`;
}

export const launchctl = (args) => run('launchctl', args);

const domain = (uid) => `gui/${uid}`;

// `loaded`: launchd knows the agent. `pid` only while its process runs.
export function parsePrint(result) {
  if (result.code !== 0) return { loaded: false, running: false, pid: null };
  // The job's own lines are indented once; deeper ones belong to its parts.
  const state = /^\tstate = (.+)$/m.exec(result.stdout)?.[1];
  const pid = /^\tpid = (\d+)$/m.exec(result.stdout)?.[1];
  return { loaded: true, running: state === 'running' && Boolean(pid), pid: pid ? Number(pid) : null };
}

export async function agentStatus(env, { runner = launchctl, uid = process.getuid() } = {}) {
  const file = plistPath(env);
  const found = parsePrint(await runner(['print', `${domain(uid)}/${LABEL}`]));
  return { plist: file, installed: fs.existsSync(file), ...found };
}

async function until(check, pause) {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const result = await check();
    if (result) return result;
    await sleep(pause);
  }
  return null;
}

const unload = async (options, pause) => {
  const target = `${domain(options.uid)}/${LABEL}`;
  await options.runner(['bootout', target]);
  // `bootout` returns before the agent is gone.
  return until(async () => (await options.runner(['print', target])).code !== 0, pause);
};

// Writes the plist and (re)loads it. Returns the status once launchd shows the process running.
export async function installAgent(env, { runner = launchctl, uid = process.getuid(), pause = PAUSE_MS, paths = {} } = {}) {
  const file = plistPath(env);
  const options = { runner, uid };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(homeDir(env), { recursive: true, mode: 0o700 });
  await unload(options, pause);
  fs.writeFileSync(file, plistText({ env, ...paths }), { mode: 0o644 });
  const loaded = await runner(['bootstrap', domain(uid), file]);
  if (loaded.code !== 0) throw new Error(`launchctl bootstrap failed: ${String(loaded.stderr).trim().slice(0, 200)}`);
  const running = await until(async () => {
    const status = await agentStatus(env, options);
    return status.running ? status : null;
  }, pause);
  return running ?? agentStatus(env, options);
}

// Stops the agent and removes its plist. Returns false when there was nothing to remove.
export async function uninstallAgent(env, { runner = launchctl, uid = process.getuid(), pause = PAUSE_MS } = {}) {
  const file = plistPath(env);
  const before = await agentStatus(env, { runner, uid });
  if (before.loaded && !(await unload({ runner, uid }, pause))) {
    throw new Error(`launchd still holds ${LABEL}; the plist was left in place`);
  }
  fs.rmSync(file, { force: true });
  return before.installed || before.loaded;
}
