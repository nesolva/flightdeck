// The app's HTTP server: guard, a fixed route table, the UI's files and the event stream.
import fs from 'node:fs';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { languageOf, noteLanguage } from '../index/language.mjs';
import { SECURITY_HEADERS, refusal } from './guard.mjs';
import { PLUGIN_HEADERS, pluginPage, sendResult } from './files.mjs';
import { createPeerCheck } from './peer.mjs';

const HOST = '127.0.0.1';
const BODY_BYTES = 8 * 1024;
// A question carries its options, and four questions can be long.
const ASK_BODY_BYTES = 40 * 1024;
// A roadmap with its tasks, or a page with its blocks.
const LARGE_BODY_BYTES = 512 * 1024;
const LARGE = new Set(['/api/plan', '/api/task', '/api/page']);
// A held answer that was ended is given this long to leave before its connection is cut.
const FLUSH_MS = 500;
const MAX_STREAMS = 32;
const STREAM_BACKLOG_BYTES = 1024 * 1024;
const PING_MS = 15_000;

const UI = new URL('../ui/', import.meta.url);
const ICONS = [
  'icon-dark.svg', 'icon-dark-256.png', 'icon-dark-512.png', 'icon-dark-maskable-192.png',
  'icon-dark-maskable-512.png', 'favicon.svg', 'pick.svg', 'apple-touch-icon.png',
];
const TYPES = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  webmanifest: 'application/manifest+json', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2',
};
// What can be served, by name. A request path is looked up here and never joined to a folder.
const FILES = new Map(
  ['app.js', 'words.js', 'words-en.js', 'app.css', 'tokens.css', 'flap.js', 'dom.js', 'glass.js', 'markdown.js', 'menu.js', 'filters.js', 'screens.js', 'close.js', 'answer.js',
    'drift.js', 'drift.css', 'shell.css', 'blocks.js', 'pages.js', 'results.js', 'recap.js', 'account.js', 'model.js', 'plans.js', 'sidebar.js', 'deck.js', 'work.js', 'sheet.js', 'settings.js', 'settings.css',
    'sw.js', 'offline.html', 'offline.js', 'manifest.webmanifest',
    ...['b612-latin-400-normal.woff2', 'b612-latin-700-normal.woff2', 'b612-mono-latin-700-normal.woff2'].map((name) => `fonts/${name}`), ...ICONS.map((name) => `icons/${name}`)]
    .map((name) => [`/${name}`, name]),
);

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(res, status, type, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), ...headers });
  res.end(res.req.method === 'HEAD' ? undefined : body);
}

const sendJson = (res, status, value) => send(res, status, 'application/json; charset=utf-8', JSON.stringify(value));

async function readBody(req, limit = BODY_BYTES) {
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'send application/json');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'body too large');
    chunks.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'body is not JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'body is not a JSON object');
  return value;
}

// `api`: { board(), roadmap(id), task(id), repo(name), snooze(body), pin(body), drop(body), close(body), open(body), show(body),
// ask(body, settle), question(body), answer(body), dropAsk(id), releaseAsks(), ready() }.
// The token is new on every start.
// `preferredPort`: the installed app is bound to its origin, so the last port is tried before a random one.
// `isOwnPeer`: whether a connection comes from this user (peer.mjs). `settings`: the Settings API (settings.mjs).
// Flightdeck.app marks its event stream with `X-Flightdeck-Client: app`: only those streams get `notify` and `show`.
// `onAppStream()` runs each time one connects. `config()`: the settings as they are now, for the page's language.
export async function startServer({
  api, settings = null, preferredPort = null, uiDir = UI, pid = process.pid, log = () => {}, isOwnPeer = createPeerCheck(),
  onAppStream = () => {}, db = null, home = null,
  config = () => null,
}) {
  const token = randomBytes(32).toString('base64url');
  const boot = randomBytes(8).toString('hex');
  const streams = new Set();
  // The responses left open on purpose, one for each question a hook waits on.
  const held = new Set();
  const appStreams = new Set();
  // Asked once per connection: its two ends cannot change hands while it is open.
  const owners = new WeakMap();
  let toldOfStranger = false;
  const fromThisUser = ({ socket }) => {
    if (!owners.has(socket)) owners.set(socket, isOwnPeer({ remotePort: socket.remotePort, localPort: socket.localPort }));
    return owners.get(socket);
  };
  let port = null;

  const page = () =>
    fs.readFileSync(new URL('index.html', uiDir), 'utf8').replaceAll('__TOKEN__', token).replaceAll('__BOOT__', boot)
      .replaceAll('__LANGUAGE__', config()?.appearance.language ?? 'auto');

  // False when the event did not go out.
  const event = (res, name, data) => {
    if (res.destroyed) return false;
    // A reader that stopped reading is dropped: it reconnects and refetches.
    if (res.writableLength > STREAM_BACKLOG_BYTES) {
      res.destroy();
      return false;
    }
    res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    return true;
  };
  const broadcast = (name, data) => streams.forEach((res) => event(res, name, data));
  // How many app streams got it.
  const tellApp = (name, data) => [...appStreams].filter((res) => event(res, name, data)).length;

  async function stream(req, res) {
    if (streams.size >= MAX_STREAMS) throw new HttpError(503, 'too many event streams');
    // A baseline first, so that what changes from now on is told.
    const { version } = await api.ready();
    if (res.destroyed) return;
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    if (req.method === 'HEAD') return res.end();
    res.write('retry: 2000\n\n');
    // A new `boot` tells an open page that its token is from an earlier start: it reloads.
    event(res, 'hello', { boot, version });
    streams.add(res);
    // The header marks the stream and goes nowhere else.
    const fromApp = req.headers['x-flightdeck-client'] === 'app';
    if (fromApp) appStreams.add(res);
    res.on('close', () => {
      streams.delete(res);
      appStreams.delete(res);
    });
    if (fromApp) onAppStream();
  }

  // `POST /api/ask`: the answer is left open. It ends with the user's answer (200), when the question is let go (204),
  // or when the hook's connection does, which is also how a hook that was killed takes its question with it.
  async function ask(req, res) {
    const body = await readBody(req, ASK_BODY_BYTES);
    const id = api.ask(body, (status, data) => {
      held.delete(res);
      if (res.destroyed || res.headersSent) return;
      if (status === 204) {
        res.writeHead(204);
        res.end();
      } else {
        sendJson(res, status, data);
      }
    });
    held.add(res);
    const gone = () => {
      held.delete(res);
      api.dropAsk(id);
    };
    res.on('close', gone);
    // The hook may have gone while its body was read.
    if (res.socket?.destroyed) gone();
  }

  const READS = [
    [/^\/api\/health$/, () => ({ app: 'flightdeck', pid })],
    [/^\/api\/board$/, () => api.board()],
    [/^\/api\/roadmaps\/([^/]+)$/, (id) => api.roadmap(id)],
    [/^\/api\/tasks\/([^/]+)$/, (id) => api.task(id)],
    [/^\/api\/repos\/([^/]+)$/, (id) => api.repo(id)],
    [/^\/api\/project\/([^/]+)$/, (name) => api.project(name)],
    [/^\/api\/recap\/([a-z]+)$/, (period) => api.recap(period)],
    [/^\/api\/blocks$/, () => api.blocks()],
    [/^\/api\/account$/, () => api.account()],
    [/^\/api\/welcome$/, () => api.welcome(port)],
    ...(settings ? [[/^\/api\/settings$/, () => settings.read()]] : []),
  ];
  const WRITES = new Map([
    ['/api/snooze', (body) => api.snooze(body)],
    ['/api/pin', (body) => api.pin(body)],
    ['/api/drop', (body) => api.drop(body)],
    ['/api/close', (body) => api.close(body)],
    ['/api/open', (body) => api.open(body)],
    ['/api/ship', (body) => api.ship(body)],
    ['/api/show', (body) => api.show(body)],
    ['/api/plan', (body) => api.plan(body)],
    ['/api/task', (body) => api.planTask(body)],
    ['/api/page', (body) => api.page(body)],
    ['/api/result', (body) => api.result(body)],
    ['/api/update', (body) => api.update(body)],
    ['/api/account', (body) => api.changeAccount(body)],
    ['/api/question', (body) => api.question(body)],
    ['/api/answer', (body) => api.answer(body)],
    ...(settings ? [['/api/settings', (body) => settings.write(body)], ['/api/daemon/restart', () => settings.restart()]] : []),
  ]);

  // Writes with no read, and say so.
  const WRITE_ONLY = new Set(['/api/open', '/api/ship', '/api/show', '/api/ask', '/api/question', '/api/answer',
    '/api/plan', '/api/task', '/api/page', '/api/result', '/api/update']);

  async function route(req, res) {
    const pathname = req.url.split('?')[0];
    if (req.method === 'POST' && pathname === '/api/ask') return ask(req, res);
    if (req.method === 'POST' && WRITES.has(pathname)) {
      return sendJson(res, 200, await WRITES.get(pathname)(await readBody(req, LARGE.has(pathname) ? LARGE_BODY_BYTES : BODY_BYTES)));
    }
    if ((req.method !== 'GET' && req.method !== 'HEAD') || WRITE_ONLY.has(pathname)) {
      throw new HttpError(405, 'method not allowed');
    }
    if (pathname === '/api/events') return stream(req, res);
    // `/index.html` too, so the template is never served with its placeholders.
    if (pathname === '/' || pathname === '/index.html') {
      noteLanguage(db, req.headers['accept-language']);
      return send(res, 200, TYPES.html, page());
    }
    const file = FILES.get(pathname);
    if (file) return send(res, 200, TYPES[file.split('.').pop()], fs.readFileSync(new URL(file, uiDir)));
    // A result of a task, and the frame of a plugin (files.mjs). Both are looked up by id or name.
    const [, kind, name] = /^\/(files|frame)\/([a-z0-9.-]{1,60})$/.exec(pathname) ?? [];
    if (kind === 'files' && db && sendResult(req, res, { db, home, name, download: /[?&]download\b/.test(req.url) })) return undefined;
    if (kind === 'frame' && home) {
      const html = pluginPage(home, name, languageOf(db, config()));
      if (html) return send(res, 200, TYPES.html, html, PLUGIN_HEADERS);
    }
    for (const [pattern, read] of READS) {
      const match = pattern.exec(pathname);
      if (!match) continue;
      let id = match[1];
      try {
        id = id && decodeURIComponent(id);
      } catch {
        throw new HttpError(404, 'not found');
      }
      return sendJson(res, 200, await read(id));
    }
    throw new HttpError(404, 'not found');
  }

  const forbid = (res) => sendJson(res, 403, { error: 'forbidden' });

  const server = http.createServer((req, res) => {
    Object.entries(SECURITY_HEADERS).forEach(([name, value]) => res.setHeader(name, value));
    // Nothing thrown here may reach the process: it is the daemon's.
    (async () => {
      // The cheap checks first. Nothing is served, the page with the token included, before both pass.
      if (refusal(req, { port, token })) return forbid(res);
      if (!(await fromThisUser(req))) {
        // A failed lookup must not stick: the connection is closed, and the next one is asked about again.
        res.shouldKeepAlive = false;
        if (!toldOfStranger) log('server: refused a connection not seen to be this user\'s');
        toldOfStranger = true;
        return forbid(res);
      }
      return route(req, res);
    })().catch((error) => {
      // Codes and names only: a message can quote a file or a body. The path is not logged either.
      if (!(error instanceof HttpError)) log(`server: request failed (${error.code ?? error.name})`);
      if (res.headersSent) return res.destroy();
      const known = error instanceof HttpError;
      sendJson(res, known ? error.status : 500, { error: known ? error.message : 'internal error', ...(known && error.detail) });
    });
  });

  // 127.0.0.1 by name: without a host, Node listens on every interface.
  const listen = (wanted) =>
    new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen({ host: HOST, port: wanted, exclusive: true }, () => {
        server.off('error', reject);
        resolve(server.address().port);
      });
    });
  const usable = Number.isInteger(preferredPort) && preferredPort >= 1024 && preferredPort <= 65535;
  try {
    port = await listen(usable ? preferredPort : 0);
  } catch (error) {
    if (!usable || error.code !== 'EADDRINUSE') throw error;
    port = await listen(0);
  }
  // A later failure to accept must not take the daemon down.
  server.on('error', (error) => log(`server: ${error.code ?? error.name}`));

  const ping = setInterval(() => streams.forEach((res) => res.write(': ping\n\n')), PING_MS);
  ping.unref();

  return {
    port,
    token,
    boot,
    url: `http://${HOST}:${port}/`,
    address: () => server.address(),
    broadcast,
    notify: (note) => tellApp('notify', note),
    show: (route) => tellApp('show', route),
    watching: () => streams.size > 0,
    async close() {
      clearInterval(ping);
      // A hook is never kept waiting by a stop: its question ends with 204, and gets a moment to leave.
      const waiting = [...held];
      api.releaseAsks?.();
      await Promise.all(waiting.map((res) => (res.writableFinished || res.destroyed
        ? null : new Promise((done) => {
          res.once('finish', done);
          res.once('close', done);
          setTimeout(done, FLUSH_MS).unref();
        }))));
      return new Promise((resolve) => {
        server.close(() => resolve());
        // Open event streams would hold `close` for ever.
        server.closeAllConnections();
      });
    },
  };
}
