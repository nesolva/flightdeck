// `fdeck hook claude ask`: the one hook that may print. It carries Claude's question (AskUserQuestion) to the local
// Flightdeck server, waits for the answer the user gave in the app, and prints it as the permission decision. The
// question lives in this process's memory and in the server's; nothing is written. In any other case it prints
// nothing, and Claude asks the user as it always did.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { homeDir } from '../index/config.mjs';
import { HookError, parsePayload, readStdin } from './run.mjs';
import { logLine, readJson } from './session-files.mjs';

const TOOL = 'AskUserQuestion';
const TOKEN_HEADER = 'x-flightdeck-token';
const CONNECT_MS = 800;
const ANSWER_BYTES = 256 * 1024;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.length > 0;

// The questions as Claude sent them, or null when they are not something a person could answer.
function questionsOf(toolInput) {
  const questions = toolInput?.questions;
  if (!Array.isArray(questions) || !questions.length) return null;
  const texts = new Set();
  for (const question of questions) {
    if (!isObject(question) || !isText(question.question) || texts.has(question.question)) return null;
    texts.add(question.question);
    if (!Array.isArray(question.options) || !question.options.every((option) => isObject(option) && isText(option.label))) return null;
  }
  return questions;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Where our server listens, or null. A server.json left behind by a crash names a process that is gone.
function target(home) {
  const { port, token, pid } = readJson(path.join(home, 'server.json')) ?? {};
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !isText(token) || !Number.isInteger(pid) || !isAlive(pid)) return null;
  return { port, token };
}

// Resolves with the response body of a 200, or null for anything else: refused, 204, an error status, a cut
// connection. `fail` gets a fixed word for the cases worth a line in the log.
function post({ port, token }, body, fail) {
  return new Promise((resolve) => {
    let connected = false;
    let settled = false;
    const done = (value, reason) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (reason) fail(reason);
      resolve(value);
    };
    const request = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/api/ask',
        agent: false,
        headers: {
          origin: `http://127.0.0.1:${port}`,
          [TOKEN_HEADER]: token,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        },
      },
      (response) => {
        const chunks = [];
        let size = 0;
        response.on('data', (chunk) => {
          size += chunk.length;
          if (size > ANSWER_BYTES) {
            request.destroy();
            done(null, 'answer too large');
          } else chunks.push(chunk);
        });
        response.on('error', () => done(null));
        response.on('close', () => {
          if (!response.complete) return done(null, 'connection cut');
          if (response.statusCode === 200) return done(Buffer.concat(chunks).toString('utf8'));
          done(null, response.statusCode === 204 ? null : `status ${response.statusCode}`);
        });
      },
    );
    // Only the connection is timed: the answer takes as long as the user does.
    const timer = setTimeout(() => {
      if (connected) return;
      request.destroy();
      done(null);
    }, CONNECT_MS);
    request.on('socket', (socket) => socket.on('connect', () => (connected = true)));
    request.on('error', (error) => done(null, error.code === 'ECONNREFUSED' ? null : (error.code ?? 'request failed')));
    request.end(body);
  });
}

// Turns the server's choices into the text Claude expects for each question, or null when they do not fit the
// questions that were asked. Only indexes and free text are taken from the server.
export function answerTexts(questions, answers) {
  if (!Array.isArray(answers) || answers.length !== questions.length) return null;
  const result = {};
  for (const [at, question] of questions.entries()) {
    const answer = answers[at];
    if (!isObject(answer) || !Array.isArray(answer.options)) return null;
    const { options, other } = answer;
    if (other !== undefined && !isText(other)) return null;
    const picked = [];
    for (const index of options) {
      if (!Number.isInteger(index) || index < 0 || index >= question.options.length || picked.includes(index)) return null;
      picked.push(index);
    }
    const labels = picked.map((index) => question.options[index].label);
    if (other !== undefined) labels.push(other);
    if (!labels.length || (question.multiSelect !== true && labels.length !== 1)) return null;
    result[question.question] = labels.join(', ');
  }
  return result;
}

// Whole writes to a pipe: it can take part of the text, or say to try again.
export function writeOut(text, fd = 1) {
  const bytes = Buffer.from(text);
  let done = 0;
  while (done < bytes.length) {
    try {
      done += fs.writeSync(fd, bytes, done);
    } catch (error) {
      if (error.code !== 'EAGAIN') throw error;
    }
  }
}

async function ask(home, stdin, write, fail) {
  const payload = parsePayload(await readStdin(stdin));
  if (payload.tool_name !== TOOL) return;
  const toolInput = payload.tool_input;
  const questions = questionsOf(toolInput);
  const server = target(home);
  if (!questions || !isText(payload.session_id) || !server) return;
  const text = await post(server, JSON.stringify({ session: `claude:${payload.session_id}`, questions }), fail);
  if (text === null) return;
  let answers;
  try {
    answers = answerTexts(questions, JSON.parse(text)?.answers);
  } catch {
    answers = null;
  }
  if (!answers) return fail('answer does not fit the question');
  write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'allow', updatedInput: { ...toolInput, answers } },
      },
    }),
  );
}

export async function runAsk({ env = process.env, stdin = process.stdin, write = writeOut } = {}) {
  let home = null;
  try {
    home = homeDir(env);
    await ask(home, stdin, write, (reason) => logLine(home, `hook claude ask: ${reason}`));
  } catch (error) {
    // Only this file's own words and error codes reach the log.
    const reason = error instanceof HookError ? error.message : (error?.code ?? error?.name ?? 'error');
    if (home) logLine(home, `hook claude ask: ${reason}`);
  }
  return 0;
}
