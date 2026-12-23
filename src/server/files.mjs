// The two things the app shows that are not its own: the results agents added, and the user's plugins. Both are served so
// that nothing in them can act as the app: a fixed type per extension, and for whatever can run a script, a sandbox with
// an origin of its own and no network.
import fs from 'node:fs';
import { PLUGIN_NAME, pluginSource, readPlugin } from '../index/plugins.mjs';
import { previewFile, readResult, resultFile, typeOf } from '../index/results.mjs';

const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox; frame-ancestors 'none'";
const PAGE_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; frame-ancestors 'self'";
const PLUGIN_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; frame-ancestors 'self'";
const ID = /^([a-f0-9]{16})(\.preview)?$/;

// One range, as a video asks for. Null: the whole file. False: a range that is not in it.
export function rangeOf(header, size) {
  const found = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!found || (!found[1] && !found[2])) return null;
  const start = found[1] ? Number(found[1]) : Math.max(0, size - Number(found[2]));
  const end = found[1] && found[2] ? Math.min(Number(found[2]), size - 1) : size - 1;
  return start < size && start <= end ? { start, end } : false;
}

// Answers `/files/<id>` or `/files/<id>.preview`. False when there is no such result. `download` offers it as a file.
export function sendResult(req, res, { db, home, name, download }) {
  const [, id, preview] = ID.exec(name) ?? [];
  if (!id) return false;
  let row;
  try {
    row = readResult(db, id);
  } catch {
    return false;
  }
  const file = preview ? previewFile(home, row) : row.url ? null : resultFile(home, row);
  if (!file) return false;
  let handle;
  try {
    handle = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch {
    return false;
  }
  const ext = preview ? row.preview : row.ext;
  const [kind, type] = typeOf(ext);
  const { size } = fs.fstatSync(handle);
  const range = rangeOf(req.headers.range, size);
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=31536000, immutable' };
  if (ext === 'svg') headers['Content-Security-Policy'] = SVG_CSP;
  if (kind === 'page') Object.assign(headers, { 'Content-Security-Policy': PAGE_CSP, 'X-Frame-Options': 'SAMEORIGIN' });
  if (download || kind === 'file') {
    const plain = `${row.name.replace(/[^\w. -]+/g, '_').slice(0, 100)}${ext && !row.name.toLowerCase().endsWith(`.${ext}`) ? `.${ext}` : ''}`;
    headers['Content-Disposition'] = `attachment; filename="${plain}"`;
  }
  if (range === false) {
    fs.closeSync(handle);
    res.writeHead(416, { 'Content-Range': `bytes */${size}` });
    res.end();
    return true;
  }
  const { start = 0, end = size - 1 } = range ?? {};
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': size ? end - start + 1 : 0 });
  if (req.method === 'HEAD' || !size) {
    fs.closeSync(handle);
    res.end();
    return true;
  }
  const stream = fs.createReadStream(null, { fd: handle, start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
  return true;
}

// What a plugin's script finds as `flightdeck`. It runs in the frame, before the plugin.
const RUNTIME = `
const flightdeck = (() => {
  const listeners = [];
  let last = null;
  const tell = (message) => parent.postMessage({ flightdeck: message.type, ...message }, '*');
  addEventListener('message', (event) => {
    if (event.source !== parent || event.data?.flightdeck !== 'update') return;
    last = event.data.update;
    for (const [name, value] of Object.entries(last.theme.colors)) document.documentElement.style.setProperty(name, value);
    document.documentElement.style.colorScheme = last.theme.name;
    document.documentElement.dataset.theme = last.theme.name;
    listeners.forEach((each) => { try { each(last); } catch (error) { fail(error); } });
  });
  const fail = (error) => tell({ type: 'error', text: String(error?.message ?? error).slice(0, 300) });
  addEventListener('error', (event) => fail(event.error ?? event.message));
  addEventListener('unhandledrejection', (event) => fail(event.reason));
  new ResizeObserver(() => tell({ type: 'height', height: Math.ceil(document.documentElement.getBoundingClientRect().height) })).observe(document.documentElement);
  return Object.freeze({
    onUpdate(listener) { listeners.push(listener); if (last) listener(last); },
    open(target) { tell({ type: 'open', task: target?.task, roadmap: target?.roadmap }); },
    ready() { tell({ type: 'ready' }); },
  });
})();
`;
const BASE = `html { font: 13px/1.45 system-ui, sans-serif; color: var(--ink); background: transparent; } body { margin: 0; }
button { font: inherit; } a { color: var(--accent-ink); }`;
const inTag = (source, tag) => source.replace(new RegExp(`</(?=${tag})`, 'gi'), '<\\/');

// The page of a plugin's frame, all in one: from an origin of its own, it could load no other file. Null: no such plugin.
export function pluginPage(home, name, language = 'es') {
  if (!PLUGIN_NAME.test(name) || readPlugin(home, name).error) return null;
  const { script, style } = pluginSource(home, name);
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><title>${name}</title><style>${BASE}\n${inTag(style ?? '', 'style')}</style></head>` +
    `<body><script>${RUNTIME}</script><script>(async () => {\n${inTag(script ?? '', 'script')}\n})().catch((error) => { throw error; });\nflightdeck.ready();</script></body></html>`;
}

export const PLUGIN_HEADERS = { 'Content-Security-Policy': PLUGIN_CSP, 'X-Frame-Options': 'SAMEORIGIN' };
