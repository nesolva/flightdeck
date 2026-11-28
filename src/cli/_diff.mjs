// A small line diff for `fdeck install --dry-run`. Settings files are short, so a plain LCS table is enough.

function operations(a, b) {
  const rows = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      rows[i][j] = a[i] === b[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1]);
    }
  }
  const out = [];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push([' ', a[i]]);
      i++;
      j++;
    } else if (j >= b.length || (i < a.length && rows[i + 1][j] >= rows[i][j + 1])) {
      out.push(['-', a[i++]]);
    } else {
      out.push(['+', b[j++]]);
    }
  }
  return out;
}

const split = (text) => (text ? text.replace(/\n$/, '').split('\n') : []);

// Hunks with `context` unchanged lines around each change, separated by `@@ line N`.
export function lineDiff(before, after, context = 2) {
  const all = operations(split(before), split(after));
  const changed = all.flatMap(([mark], index) => (mark === ' ' ? [] : [index]));
  const lines = [];
  let line = 1;
  let shownUpTo = -1;
  all.forEach(([mark, value], index) => {
    if (changed.some((c) => Math.abs(c - index) <= context)) {
      if (index !== shownUpTo + 1 || shownUpTo === -1) lines.push(`@@ line ${line}`);
      lines.push(`${mark}${value}`);
      shownUpTo = index;
    }
    if (mark !== '+') line++;
  });
  return lines;
}
