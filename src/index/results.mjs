// The results of a task or a roadmap: images, videos, sound, 3D models, documents and links that show what is being
// made. A file is copied when it is added, so that each version stays as it was while the work goes on.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { transaction } from './db.mjs';
import { PlanError } from './plans.mjs';

const MB = 1024 * 1024;
export const MAX_BYTES = 1024 * MB;
const MAX_VERSIONS = 20;

// What each extension is shown as and served with. Anything else is a `file`: kept, and downloaded to be opened.
export const TYPES = {
  png: ['image', 'image/png'], jpg: ['image', 'image/jpeg'], jpeg: ['image', 'image/jpeg'], webp: ['image', 'image/webp'],
  gif: ['image', 'image/gif'], avif: ['image', 'image/avif'], bmp: ['image', 'image/bmp'], svg: ['image', 'image/svg+xml'],
  mp4: ['video', 'video/mp4'], m4v: ['video', 'video/mp4'], webm: ['video', 'video/webm'], mov: ['video', 'video/quicktime'],
  mp3: ['audio', 'audio/mpeg'], wav: ['audio', 'audio/wav'], ogg: ['audio', 'audio/ogg'], m4a: ['audio', 'audio/mp4'], flac: ['audio', 'audio/flac'],
  glb: ['model', 'model/gltf-binary'], stl: ['model', 'model/stl'], obj: ['model', 'text/plain; charset=utf-8'],
  html: ['page', 'text/html; charset=utf-8'], pdf: ['document', 'application/pdf'],
  md: ['text', 'text/plain; charset=utf-8'], txt: ['text', 'text/plain; charset=utf-8'], json: ['text', 'text/plain; charset=utf-8'], csv: ['text', 'text/plain; charset=utf-8'],
};
const FILE = ['file', 'application/octet-stream'];

export const typeOf = (ext) => (Object.hasOwn(TYPES, ext ?? '') ? TYPES[ext] : FILE);
export const resultsDir = (home) => path.join(home, 'results');
export const resultFile = (home, { id, ext }) => path.join(resultsDir(home), ext ? `${id}.${ext}` : id);
export const previewFile = (home, { id, preview }) => (preview ? path.join(resultsDir(home), `${id}.preview.${preview}`) : null);

const extOf = (file) => {
  const ext = path.extname(file).slice(1).toLowerCase();
  return /^[a-z0-9]{1,10}$/.test(ext) ? ext : null;
};
const oneLine = (value, max, what) => {
  const flat = String(value ?? '').replace(/[\0-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (flat.length > max) throw new PlanError(`${what} is too long: at most ${max} characters`);
  return flat || null;
};

function regular(file, what) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    throw new PlanError(`${what}: cannot be read (${error.code ?? error.name})`, 'missing');
  }
  if (!stat.isFile()) throw new PlanError(`${what} is not a file`);
  if (stat.size > MAX_BYTES) throw new PlanError(`${what} is ${Math.round(stat.size / MB)} MB: at most ${MAX_BYTES / MB}`);
  return stat;
}

// COPYFILE_FICLONE: on a disk that can, a copy takes no room.
function keep(from, to) {
  fs.copyFileSync(from, to, fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL);
  fs.chmodSync(to, 0o600);
}

const drop = (home, row) => {
  for (const file of [row.url ? null : resultFile(home, row), previewFile(home, row)]) if (file) fs.rmSync(file, { force: true });
};

// `source`: a file, or an http(s) address. A name used before in the same place is its next version. `preview`: an image
// to show for what a browser cannot, like a .blend.
export function addResult(db, home, { roadmap, tid = null, source, name, note, preview, session = null }, now) {
  const id = randomBytes(8).toString('hex');
  const link = /^https?:\/\//i.test(source);
  let row;
  if (link) {
    let url;
    try {
      url = new URL(source);
    } catch {
      throw new PlanError('that is not an address');
    }
    if (url.username || url.password) throw new PlanError('an address with a user or a password in it is not kept');
    row = { ext: null, kind: 'link', bytes: null, url: url.href, name: oneLine(name, 120, 'the name') ?? url.host };
  } else {
    const stat = regular(source, path.basename(source));
    const ext = extOf(source);
    row = { ext, kind: typeOf(ext)[0], bytes: stat.size, url: null, name: oneLine(name ?? path.basename(source), 120, 'the name') };
  }
  let previewExt = null;
  if (preview) {
    regular(preview, 'the preview');
    previewExt = extOf(preview);
    if (typeOf(previewExt)[0] !== 'image') throw new PlanError('the preview is an image');
  }
  Object.assign(row, { id, roadmap, tid, preview: previewExt, note: oneLine(note, 500, 'the note'), tool: session?.tool ?? null, session_id: session?.sessionId ?? null, at: now });
  fs.mkdirSync(resultsDir(home), { recursive: true, mode: 0o700 });
  try {
    if (!link) keep(source, resultFile(home, row));
    if (preview) keep(preview, previewFile(home, row));
    const old = transaction(db, () => {
      db.prepare(`INSERT INTO results (id, roadmap, tid, name, ext, kind, bytes, preview, url, note, tool, session_id, at)
        VALUES (:id, :roadmap, :tid, :name, :ext, :kind, :bytes, :preview, :url, :note, :tool, :session_id, :at)`).run(row);
      const extra = db.prepare('SELECT * FROM results WHERE roadmap = ? AND tid IS ? AND name = ? ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ?')
        .all(roadmap, tid, row.name, MAX_VERSIONS);
      extra.forEach((each) => db.prepare('DELETE FROM results WHERE id = ?').run(each.id));
      return extra;
    });
    old.forEach((each) => drop(home, each));
  } catch (error) {
    drop(home, row);
    if (error.code === 'ENOSPC') throw new PlanError('there is no room on the disk for it', 'conflict');
    throw error;
  }
  return readResult(db, id);
}

export function readResult(db, id) {
  const row = db.prepare('SELECT * FROM results WHERE id = ?').get(String(id));
  if (!row) throw new PlanError(`no result "${String(id).slice(0, 40)}"`, 'missing');
  return row;
}

// One version. The others of its name stay.
export function removeResult(db, home, id) {
  const row = readResult(db, id);
  db.prepare('DELETE FROM results WHERE id = ?').run(row.id);
  drop(home, row);
  return row;
}

export const publicResult = ({ roadmap, session_id, ...row }) => ({
  id: row.id, name: row.name, kind: row.kind, ext: row.ext, bytes: row.bytes, url: row.url, note: row.note, tool: row.tool,
  preview: Boolean(row.preview), tid: row.tid, at: new Date(row.at).toISOString(),
});

// The newest version of each name, newest first, with `versions`: how many there are, and the older ones when asked.
function newest(rows, { older = false } = {}) {
  const byName = Map.groupBy(rows, (row) => `${row.tid ?? ''}\0${row.name}`);
  return [...byName.values()].map((versions) => ({
    ...publicResult(versions[0]), versions: versions.length, ...(older ? { older: versions.slice(1).map(publicResult) } : {}),
  }));
}

const NEWEST = 'ORDER BY at DESC, rowid DESC';

export const listResults = (db, roadmap, { tid, older = true } = {}) =>
  newest(tid === undefined ? db.prepare(`SELECT * FROM results WHERE roadmap = ? ${NEWEST}`).all(roadmap)
    : db.prepare(`SELECT * FROM results WHERE roadmap = ? AND tid IS ? ${NEWEST}`).all(roadmap, tid), { older });

// Gives each roadmap its `results`, a task's among them told by `tid`.
export function attachResults(db, roadmaps) {
  const rows = db.prepare(`SELECT * FROM results ${NEWEST}`).all();
  const byRoadmap = Map.groupBy(rows, (row) => row.roadmap);
  for (const roadmap of roadmaps) roadmap.results = byRoadmap.has(roadmap.path) ? newest(byRoadmap.get(roadmap.path)) : [];
  return roadmaps;
}
