// A small Markdown renderer for roadmaps and task sections. It builds DOM nodes and text only, never HTML strings,
// and keeps only http(s) links: the files come from agents.
import { el } from './dom.js';

const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\([^)\s]+\))|(https?:\/\/[^\s)<>]+)/g;

export function inline(text) {
  const out = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const [token] = match;
    if (match[1]) out.push(el('code', token.slice(1, -1)));
    else if (match[2]) out.push(el('strong', inline(token.slice(2, -2))));
    else if (match[4]) out.push(el('a', { href: token, target: '_blank', rel: 'noopener noreferrer' }, token));
    else {
      const [, label, href] = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      out.push(/^https?:\/\//.test(href)
        ? el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, inline(label))
        : el('span', inline(label)));
    }
    last = match.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

export function markdown(text) {
  const lines = String(text ?? '').replace(/<!--[\s\S]*?-->/g, '').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      const body = [];
      for (i += 1; i < lines.length && !lines[i].trim().startsWith(fence[1]); i += 1) body.push(lines[i]);
      out.push(el('pre', el('code', body.join('\n'))));
      i += 1;
      continue;
    }
    const head = /^(#{1,6})\s+(.*)$/.exec(line);
    if (head) {
      out.push(el(`h${Math.min(6, head[1].length + 1)}`, inline(head[2])));
      i += 1;
      continue;
    }
    if (/^\s*(---|\*\*\*)\s*$/.test(line)) {
      out.push(el('hr'));
      i += 1;
      continue;
    }
    if (/^\s*\|/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? '')) {
      const header = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i += 1) rows.push(cells(lines[i]));
      out.push(el('div.table', el('table',
        el('thead', el('tr', header.map((c) => el('th', inline(c))))),
        el('tbody', rows.map((r) => el('tr', r.map((c) => el('td', inline(c)))))))));
      continue;
    }
    const item = /^(\s*)([-*+]|\d+\.)\s+(.*)$/;
    if (item.test(line)) {
      const ordered = /\d/.test(item.exec(line)[2]);
      const items = [];
      for (; i < lines.length && lines[i].trim(); i += 1) {
        const m = item.exec(lines[i]);
        if (m) {
          const box = /^\[([ xX])\]\s+(.*)$/.exec(m[3]);
          items.push({ depth: m[1].length, checked: box ? box[1] !== ' ' : null, text: box ? box[2] : m[3] });
        } else if (items.length) {
          items.at(-1).text += ` ${lines[i].trim()}`;
        }
      }
      out.push(el(ordered ? 'ol' : 'ul', items.map((it) =>
        el('li', { class: it.depth >= 2 ? 'nested' : null },
          it.checked === null ? null : el('span.box', { class: it.checked ? 'on' : null, 'aria-hidden': 'true' }),
          inline(it.text)))));
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i += 1) body.push(lines[i].replace(/^\s*>\s?/, ''));
      out.push(el('blockquote', inline(body.join(' '))));
      continue;
    }
    const para = [];
    for (; i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*```|\s*[-*+]\s|\s*\d+\.\s|\s*\|)/.test(lines[i]); i += 1) {
      para.push(lines[i].trim());
    }
    if (!para.length) {
      para.push(line.trim());
      i += 1;
    }
    out.push(el('p', inline(para.join(' '))));
  }
  return out;
}
