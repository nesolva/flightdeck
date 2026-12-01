// The app's HTTP server: guard, a fixed route table, the UI's files and the event stream.
import fs from 'node:fs';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { SECURITY_HEADERS, refusal } from './guard.mjs';
import { createPeerCheck } from './peer.mjs';

const HOST = '127.0.0.1';
const BODY_BYTES = 8 * 1024;
const MAX_STREAMS = 32;
const STREAM_BACKLOG_BYTES = 1024 * 1024;
const PING_MS = 15_000;

const UI = new URL('../ui/', import.meta.url);
const ICONS = [
  'icon-dark.svg', 'icon-dark-256.png', 'icon-dark-512.png', 'icon-dark-maskable-192.png',
  'icon-dark-maskable-512.png', 'favicon.svg', 'apple-touch-icon.png',
];
const TYPES = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  webmanifest: 'application/manifest+json', svg: 'image/svg+xml', png: 'image/png',
};
// What can be served, by name. A request path is looked up here and never joined to a folder.
const FILES = new Map(
  ['app.js', 'app.css', 'tokens.css', 'flap.js', 'dom.js', 'glass.js', 'markdown.js', 'menu.js', 'filters.js', 'screens.js', 'close.js',
    'drift.js', 'drift.css', 'settings.js', 'settings.css',
    'sw.js', 'offline.html', 'offline.js', 'manifest.webmanifest', ...ICONS.map((name) => `icons/${name}`)]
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

async function readBody(req) {
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'send application/json');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_BYTES) throw new HttpError(413, 'body too large');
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

// `api`: { board(), roadmap(id), task(id), repo(name), snooze(body), pin(body), close(body), open(body), show(body),
// ready() }.
// The token is new on every start.
// `preferredPort`: the installed app is bound to its origin, so the last port is tried before a random one.
// `isOwnPeer`: whether a connection comes from this user (peer.mjs). `settings`: the Settings API (settings.mjs).
// Flightdeck.app marks its event stream with `X-Flightdeck-Client: app`: only those streams get `notify` and `show`.
// `onAppStream()` runs each time one connects.
export async function startServer({
  api, settings = null, preferredPort = null, uiDir = UI, pid = process.pid, log = () => {}, isOwnPeer = createPeerCheck(),
  onAppStream = () => {},
}) {
  const token = randomBytes(32).toString('base64url');
  const boot = randomBytes(8).toString('hex');
  const streams = new Set();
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
    fs.readFileSync(new URL('index.html', uiDir), 'utf8').replaceAll('__TOKEN__', token).replaceAll('__BOOT__', boot);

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

  const READS = [
    [/^\/api\/health$/, () => ({ app: 'flightdeck', pid })],
    [/^\/api\/board$/, () => api.board()],
    [/^\/api\/roadmaps\/([^/]+)$/, (id) => api.roadmap(id)],
    [/^\/api\/tasks\/([^/]+)$/, (id) => api.task(id)],
    [/^\/api\/repos\/([^/]+)$/, (id) => api.repo(id)],
    ...(settings ? [[/^\/api\/settings$/, () => settings.read()]] : []),
  ];
  const WRITES = new Map([
    ['/api/snooze', (body) => api.snooze(body)],
    ['/api/pin', (body) => api.pin(body)],
    ['/api/close', (body) => api.close(body)],
    ['/api/open', (body) => api.open(body)],
    ['/api/show', (body) => api.show(body)],
    ...(settings ? [['/api/settings', (body) => settings.write(body)], ['/api/daemon/restart', () => settings.restart()]] : []),
  ]);

  async function route(req, res) {
    const pathname = req.url.split('?')[0];
    if (req.method === 'POST' && WRITES.has(pathname)) {
      return sendJson(res, 200, await WRITES.get(pathname)(await readBody(req)));
    }
    // Opening and showing have no read, and say so.
    if ((req.method !== 'GET' && req.method !== 'HEAD') || pathname === '/api/open' || pathname === '/api/show') {
      throw new HttpError(405, 'method not allowed');
    }
    if (pathname === '/api/events') return stream(req, res);
    // `/index.html` too, so the template is never served with its placeholders.
    if (pathname === '/' || pathname === '/index.html') return send(res, 200, TYPES.html, page());
    const file = FILES.get(pathname);
    if (file) return send(res, 200, TYPES[file.split('.').pop()], fs.readFileSync(new URL(file, uiDir)));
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
    close() {
      clearInterval(ping);
      return new Promise((resolve) => {
        server.close(() => resolve());
        // Open event streams would hold `close` for ever.
        server.closeAllConnections();
      });
    },
  };
}
