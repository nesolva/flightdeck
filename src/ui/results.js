// What the agents made, shown as what it is: pictures, films, sound, 3D models, pages and documents. Small on a card,
// larger in a gallery, whole in the viewer with every version there was.
import { ago, el, getJson, icon, iconButton, joinDot, plural, postJson } from './dom.js';
import { markdown } from './markdown.js';
import { drawThumb, showModel } from './model.js';
import { openSheet } from './sheet.js';
import { language, tr } from './words.js';

export const KINDS = {
  image: [tr('Imagen'), 'gallery'], video: ['Video', 'play'], audio: ['Audio', 'sound'], model: [tr('Modelo 3D'), 'cube'], page: [tr('Página'), 'code'],
  document: [tr('Documento'), 'note'], text: [tr('Texto'), 'note'], link: [tr('Enlace'), 'link'], file: [tr('Archivo'), 'download'],
};
const kindOf = (result) => KINDS[result.kind] ?? KINDS.file;
const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};
export const bytesSay = (n) => (n >= 1e6 ? `${(n / 1e6).toLocaleString(language, { maximumFractionDigits: 1 })} MB` : `${Math.max(1, Math.round(n / 1e3))} kB`);

// The picture of a result. Whatever has none shows its kind.
function picture(result) {
  if (result.previewSrc) return el('img', { src: result.previewSrc, alt: '', loading: 'lazy', decoding: 'async' });
  if (result.kind === 'image') return el('img', { src: result.src, alt: '', loading: 'lazy', decoding: 'async' });
  // A moment in: the first frame of a render is often black.
  if (result.kind === 'video') return el('video', { src: `${result.src}#t=0.5`, muted: true, preload: 'metadata', playsinline: true, tabindex: '-1', 'aria-hidden': 'true' });
  const [word, sign] = kindOf(result);
  const plain = el('span.noimg', icon(sign, 22), el('span', result.kind === 'link' ? hostOf(result.url) : result.ext?.toUpperCase() ?? word));
  if (result.kind !== 'model') return plain;
  const canvas = el('canvas', { 'aria-hidden': 'true', hidden: true });
  drawThumb(canvas, result).then((drawn) => {
    if (!drawn) return;
    canvas.hidden = false;
    plain.remove();
  });
  return [plain, canvas];
}

const badge = (result) => (['video', 'model', 'audio'].includes(result.kind) ? el('span.kindmark', icon(kindOf(result)[1], 12)) : null);
const nameOf = (result) => `${kindOf(result)[0]}: ${result.name}`;

function thumb(results, at) {
  const result = results[at];
  return el('button.thumb', {
    type: 'button', 'data-kind': result.kind, 'aria-label': tr`Ver ${nameOf(result)}`, title: result.name, 'data-key': `result:${result.id}`,
    onclick: (event) => {
      event.preventDefault();
      event.stopPropagation();
      openResult(results, at);
    },
  }, picture(result), badge(result));
}

// The last few on a card.
export function strip(results, max = 4) {
  if (!results?.length) return null;
  const shown = results.slice(0, max);
  return el('div.strip', shown.map((_, at) => thumb(results, at)), results.length > max ? el('span.muted.rest', `+${results.length - max}`) : null);
}

export function gallery(results, now, { where = true } = {}) {
  return el('div.gallery', results.map((result, at) => {
    const node = el('figure.shot', thumb(results, at),
      el('figcaption', el('span.t', { title: result.name }, result.name),
        el('span.m', joinDot(where ? result.taskTitle ?? result.roadmapTitle : null, result.versions > 1 ? plural(result.versions, tr('versión'), tr('versiones')) : null, ago(result.at, now)))));
    return node;
  }));
}

// ---- the viewer ----

// Everything there was of a result, newest first. The board knows only the last one of each.
async function versionsOf(result) {
  if (result.versions < 2) return [result];
  if (result.older) return [result, ...result.older];
  try {
    const { results } = await getJson(result.task ? `/api/tasks/${encodeURIComponent(result.task)}` : `/api/roadmaps/${encodeURIComponent(result.roadmap)}`);
    const found = results.find((each) => each.name === result.name && each.tid === result.tid);
    return [found ?? result, ...(found?.older ?? [])];
  } catch {
    return [result];
  }
}

// What is seen of one version, and how to put it away.
function stage(result, say) {
  if (result.kind === 'image') return { node: el('img.whole', { src: result.src, alt: result.name }) };
  if (result.kind === 'video') return { node: el('video.whole', { src: result.src, controls: true, autoplay: true, loop: true, playsinline: true }) };
  if (result.kind === 'audio') return { node: el('div.soundbox', result.previewSrc ? el('img', { src: result.previewSrc, alt: '' }) : icon('sound', 56), el('audio', { src: result.src, controls: true })) };
  if (result.kind === 'model') {
    const canvas = el('canvas.whole.model', { tabindex: '0', role: 'img', 'aria-label': tr`${result.name}. Las flechas lo giran; más y menos lo acercan y alejan.` });
    const shown = showModel(canvas, result.src, result.ext);
    const box = el('div.modelbox', canvas, el('p.hint', tr('Arrastrá para girar · rueda para acercar')), iconButton('reset', tr('Volver a la vista inicial'), () => shown.reset()));
    shown.ready.then((info) => info && say(tr`${info.triangles.toLocaleString(language)} triángulos`), (error) => box.replaceChildren(el('p.cannot', error.message), download(result)));
    return { node: box, stop: () => shown.stop() };
  }
  if (result.kind === 'text') {
    const box = el('div.textbox', el('p.muted', tr('Leyendo…')));
    fetch(result.src).then((answer) => answer.text()).then((text) => {
      const cut = text.length > 400_000 ? `${text.slice(0, 400_000)}\n…` : text;
      box.replaceChildren(...(result.ext === 'md' ? [el('div.md', markdown(cut))] : [el('pre', cut)]));
    }, () => box.replaceChildren(el('p.cannot', tr('No se pudo leer el archivo.'))));
    return { node: box };
  }
  // It runs in an origin of its own, with no network (server/files.mjs).
  if (result.kind === 'page') return { node: el('iframe.whole', { src: result.src, sandbox: 'allow-scripts', title: result.name }) };
  const open = result.kind === 'link' ? el('a.btn.big.primary', { href: result.url, target: '_blank', rel: 'noopener noreferrer' }, tr`Abrir en ${hostOf(result.url)}`)
    : result.kind === 'document' ? el('a.btn.big.primary', { href: result.src, target: '_blank', rel: 'noopener' }, tr('Abrir el documento')) : download(result, true);
  return { node: el('div.outside', result.previewSrc ? el('img', { src: result.previewSrc, alt: '' }) : icon(kindOf(result)[1], 48), el('p', result.name), open) };
}

const download = (result, big = false) => el(`a.btn${big ? '.big.primary' : ''}`, { href: `${result.src}?download`, download: '' }, tr('Descargar'));

export function openResult(results, start = 0) {
  let at = start;
  let stop = null;
  let asked = 0;
  const main = el('div.stage');
  const caption = el('div.viewcap');
  const versions = el('div.versions', { role: 'group', 'aria-label': tr('Versiones') });
  const detail = el('span.muted');
  const put = (result, of) => {
    stop?.();
    detail.textContent = '';
    const { node, stop: next } = stage(result, (words) => (detail.textContent = `· ${words}`));
    stop = next ?? null;
    main.replaceChildren(node);
    sheet.node.querySelector('h2').textContent = result.name;
    caption.replaceChildren(...[
      el('div', result.note ? el('p', result.note) : null,
        el('p.muted', joinDot(kindOf(result)[0], result.bytes ? bytesSay(result.bytes) : null, ago(result.at)), ' ', detail)),
      el('div.acts', result.task ? el('a.btn', { href: `#/t/${encodeURIComponent(result.task)}`, onclick: () => sheet.close() }, tr('Ver tarea'))
        : result.roadmap ? el('a.btn', { href: `#/r/${encodeURIComponent(result.roadmap)}`, onclick: () => sheet.close() }, tr('Ver roadmap')) : null,
      result.src ? download(result) : null, el('button.btn.quietdanger', { type: 'button', onclick: (event) => remove(event.currentTarget, result) }, tr('Quitar'))),
    ]);
    versions.replaceChildren(...(of.length > 1 ? of.map((each, i) => el('button', {
      type: 'button', 'aria-pressed': String(each.id === result.id), onclick: () => put({ ...results[at], ...each }, of),
    }, i === 0 ? tr('Última') : `${of.length - i}`, el('span.muted', ago(each.at)))) : []));
  };
  // Asked twice: there is no way back.
  const remove = async (button, result) => {
    if (!button.dataset.sure) {
      button.dataset.sure = '1';
      button.textContent = tr('¿Quitar esta versión?');
      return;
    }
    try {
      await postJson('/api/result', { action: 'remove', id: result.id });
      sheet.close();
    } catch {
      button.textContent = tr('No se pudo quitar');
    }
  };
  const go = async (to) => {
    at = (to + results.length) % results.length;
    const mine = (asked += 1);
    put(results[at], [results[at]]);
    const of = await versionsOf(results[at]);
    if (mine === asked && of.length > 1) put({ ...results[at], ...of[0] }, of);
  };
  const several = results.length > 1;
  const arrows = (event) => {
    if (!several || event.target.closest?.('canvas, video, audio, input')) return;
    if (event.key === 'ArrowLeft') go(at - 1);
    if (event.key === 'ArrowRight') go(at + 1);
  };
  const sheet = openSheet({
    title: tr('Resultado'), kind: 'viewer', onClose: () => {
      stop?.();
      document.removeEventListener('keydown', arrows, true);
    },
    body: () => [el('div.viewmain', several ? iconButton('left', tr('Anterior'), () => go(at - 1)) : null, main, several ? iconButton('right', tr('Siguiente'), () => go(at + 1)) : null), versions, caption],
  });
  // On the document: the button that had the focus may be gone with the version it showed.
  document.addEventListener('keydown', arrows, true);
  go(at);
}
