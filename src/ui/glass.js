// Project glass (IDENTITY.md, Project glass), ported from the approved design. One seed per project (FNV-1a over its
// name), so a project looks the same on every machine. A repo inside a project keeps the project's family and shifts
// its hue a little. Blobs have a fixed size: a wider surface gets more of them, never stretched ones.
import { theme } from './dom.js';
import { drift, redrawDrift } from './drift.js';

function seed(text) {
  let h = 0x811c9dc5;
  for (const c of text) {
    h ^= c.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

function rng(n) {
  return () => {
    n = (Math.imul(n ^ (n >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
    return n / 4294967296;
  };
}

const BLOB = 190;
const PITCH = 120;
const painted = new WeakMap();

// `group`: the project; `key`: the repo, when the surface belongs to one repo of it.
function paint(node) {
  const { group = '', seed: key = '' } = node.dataset;
  const width = node.offsetWidth + 80;
  const height = node.offsetHeight + 80;
  const look = theme();
  const stamp = `${group}|${key}|${width}|${height}|${look}`;
  if (painted.get(node) === stamp) return;
  painted.set(node, stamp);
  const r = rng(seed(group || key));
  let h1 = r() * 360;
  const spread = 35 + r() * 50;
  const dir = r() < 0.5 ? -1 : 1;
  if (group && key && key !== group) h1 = (h1 + (seed(key) % 50) - 25 + 360) % 360;
  const hues = [h1, (h1 + dir * spread + 360) % 360, (h1 - dir * spread * 0.7 + 360) % 360];
  const n = Math.max(3, Math.round(width / PITCH));
  const blobs = [];
  for (let i = 0; i < n; i += 1) {
    const x = Math.round(r() * width);
    const y = Math.round((0.1 + r() * 0.8) * height);
    const hue = Math.round(hues[i % 3]);
    const a = [0.75, 0.65, 0.6][i % 3];
    const color = look === 'dark' ? `hsl(${hue} 80% 48% / ${a})` : `hsl(${hue} 90% 60% / ${a})`;
    blobs.push(`radial-gradient(circle ${BLOB}px at ${x}px ${y}px, ${color}, transparent)`);
  }
  const base = look === 'dark' ? `hsl(${Math.round(h1)} 30% 18%)` : `hsl(${Math.round(h1)} 60% 90%)`;
  node.style.setProperty('--blobs', blobs.join(','));
  node.style.setProperty('--base', base);
}

// Repaints a surface when its size changes; the observer also paints it once when it first lays out.
const resized = new ResizeObserver((entries) => entries.forEach((entry) => paint(entry.target)));

export function glass(node) {
  resized.observe(node);
  // Moves when the settings say so (drift.js); otherwise this static glass is all there is.
  return drift(node);
}

export function repaintAll() {
  document.querySelectorAll('.glass').forEach(paint);
  redrawDrift();
}

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', repaintAll);
