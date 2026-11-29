// Animated project glass (IDENTITY.md, Motion), ported from design/animated-header.html. Each blob drifts on two
// octaves of seeded 1D value noise, so the motion never repeats. Per frame only `transform` and `opacity` change, in
// one style write per blob; size and gradient sit on an inner element that is written once. One shared loop for every
// band, capped at 30 fps, that skips bands off screen, a hidden document and Reduce Motion.
import { theme } from './dom.js';

const BLOB = 190;
const PITCH = 120;
const FRAME_MS = 1000 / 30 - 4; // under 1/30 s, so 60 and 120 Hz screens both land on 30 fps
const MAX_STEP_S = 1 / 15; // a band that sat still resumes where it stopped, not where it would have been

// Which surfaces move: headers (project, repo and roadmap bands) and cards. A preview always moves.
const wanted = { headers: true, cards: false };
const live = new Set(); // animated nodes
const parts = new WeakMap(); // node -> { field, blobs, width, height, look, key, visible, last }
// Noise time per seed and place, kept across renders: a re-render builds new nodes that pick up where the old ones were.
const clocks = new Map();
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
let frame = null;
let lastFrame = 0;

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

// Seeded smooth value noise: a 256-point lattice, smoothstep between points.
function noise1(r) {
  const v = Float32Array.from({ length: 256 }, r);
  return (t) => {
    const i = Math.floor(t);
    const f = t - i;
    const a = v[i & 255];
    const b = v[(i + 1) & 255];
    return a + (b - a) * f * f * (3 - 2 * f);
  };
}

// A band is a header, a card a card; the Apariencia preview always moves; anything else (a swatch) never does.
const kindOf = (node) => (node.classList.contains('preview') ? 'preview' : node.classList.contains('card') ? 'cards'
  : node.classList.contains('band') ? 'headers' : null);
const wants = (node) => kindOf(node) === 'preview' || Boolean(wanted[kindOf(node)]);
const clockKey = (node) => {
  const { group = '', seed: key = '' } = node.dataset;
  return `${group}|${key}|${node.dataset.key ?? kindOf(node)}`;
};

// Lays the blobs out for the surface's size and theme. Draws from the PRNG in its own order, so the layout differs
// from the static glass while the colours match (IDENTITY.md, Motion).
function build(node, width, height) {
  const p = parts.get(node);
  const look = theme();
  p.width = width;
  p.height = height;
  p.look = look;
  const { group = '', seed: key = '' } = node.dataset;
  const r = rng(seed(group || key));
  let h1 = r() * 360;
  const spread = 35 + r() * 50;
  const dir = r() < 0.5 ? -1 : 1;
  if (group && key && key !== group) h1 = (h1 + (seed(key) % 50) - 25 + 360) % 360;
  const hues = [h1, (h1 + dir * spread + 360) % 360, (h1 - dir * spread * 0.7 + 360) % 360];
  const dark = look === 'dark';
  p.field.style.background = dark ? `hsl(${h1 | 0} 30% 18%)` : `hsl(${h1 | 0} 60% 90%)`;
  const n = Math.max(3, Math.round((width + 80) / PITCH));
  p.blobs = [];
  const nodes = [];
  for (let i = 0; i < n; i += 1) {
    const R = BLOB * (0.85 + r() * 0.4);
    const hue = hues[i % 3] | 0;
    const a = [0.75, 0.65, 0.6][i % 3];
    const blob = document.createElement('div');
    blob.className = 'blob';
    const paint = document.createElement('div');
    paint.style.cssText = `width:${2 * R}px;height:${2 * R}px;background:radial-gradient(circle, ${
      dark ? `hsl(${hue} 80% 48% / ${a})` : `hsl(${hue} 90% 60% / ${a})`}, transparent 70%)`;
    blob.append(paint);
    nodes.push(blob);
    p.blobs.push({
      el: blob, R, x0: r() * width, y0: (0.1 + r() * 0.8) * height, nx: noise1(r), ny: noise1(r), ns: noise1(r),
      ax: 90 + r() * 110, ay: 30 + r() * 40, f: 0.07 + r() * 0.06, off: r() * 100,
    });
  }
  p.field.replaceChildren(...nodes);
  draw(node, clocks.get(p.key) ?? 0);
}

function draw(node, t) {
  for (const b of parts.get(node).blobs) {
    const u = b.off + t * b.f;
    const x = b.x0 + (b.nx(u) + 0.5 * b.nx(u * 2.3 + 17) - 0.75) * 2 * b.ax;
    const y = b.y0 + (b.ny(u) + 0.5 * b.ny(u * 2.1 + 41) - 0.75) * 2 * b.ay;
    const s = 0.85 + 0.3 * b.ns(u * 0.7);
    const o = 0.75 + 0.25 * b.ns(u * 0.5 + 9);
    // One write per blob per frame: transform and opacity together.
    b.el.style.cssText = `transform:translate3d(${(x - b.R).toFixed(1)}px,${(y - b.R).toFixed(1)}px,0) scale(${s.toFixed(3)});opacity:${o.toFixed(3)}`;
  }
}

const sized = new ResizeObserver((entries) => {
  for (const entry of entries) {
    const p = parts.get(entry.target);
    if (!p) continue;
    const box = entry.borderBoxSize?.[0];
    const width = Math.round(box?.inlineSize ?? entry.contentRect.width);
    const height = Math.round(box?.blockSize ?? entry.contentRect.height);
    if (width && height && (width !== p.width || height !== p.height || p.look !== theme())) build(entry.target, width, height);
  }
});

// `will-change` only while on screen: a board of animated cards would otherwise hold a layer per blob.
const seen = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    const p = parts.get(entry.target);
    if (!p) continue;
    p.visible = entry.isIntersecting;
    p.field.classList.toggle('on', p.visible);
    p.last = null;
  }
});

function start(node) {
  if (parts.has(node)) return;
  // The loop drops nodes a render took away; under Reduce Motion it does not run, so they are dropped here too.
  for (const old of live) if (!old.isConnected && parts.get(old).width) stop(old);
  const field = document.createElement('div');
  field.className = 'drift';
  field.setAttribute('aria-hidden', 'true');
  node.prepend(field);
  node.classList.add('anim');
  parts.set(node, { field, blobs: [], width: 0, height: 0, look: null, key: clockKey(node), visible: false, last: null });
  live.add(node);
  sized.observe(node);
  seen.observe(node);
  loop();
}

function stop(node) {
  const p = parts.get(node);
  if (!p) return;
  sized.unobserve(node);
  seen.unobserve(node);
  p.field.remove();
  node.classList.remove('anim');
  parts.delete(node);
  live.delete(node);
}

function tick(now) {
  frame = null;
  if (!live.size || reduce.matches) return;
  frame = requestAnimationFrame(tick);
  if (document.hidden || now - lastFrame < FRAME_MS) return;
  lastFrame = now;
  for (const node of live) {
    if (!node.isConnected) {
      stop(node);
      continue;
    }
    const p = parts.get(node);
    if (!p.visible || !p.blobs.length) continue;
    const step = p.last === null ? 0 : Math.min((now - p.last) / 1000, MAX_STEP_S);
    p.last = now;
    const t = (clocks.get(p.key) ?? 0) + step;
    clocks.set(p.key, t);
    draw(node, t);
  }
}

function loop() {
  if (frame === null && live.size && !reduce.matches) {
    // Each band takes up from its own clock, not from the time the loop was away.
    live.forEach((node) => (parts.get(node).last = null));
    frame = requestAnimationFrame(tick);
  }
}

reduce.addEventListener('change', loop);
document.addEventListener('visibilitychange', () => {
  live.forEach((node) => (parts.get(node).last = null));
  loop();
});

// Starts or stops a glass surface by what the settings say. glass.js calls it for every surface it paints.
export function drift(node) {
  if (wants(node)) start(node);
  else stop(node);
  return node;
}

// { headers, cards }: from appearance.animateHeaders and appearance.animateCards.
export function setDrift({ headers, cards }) {
  wanted.headers = Boolean(headers);
  wanted.cards = Boolean(cards);
  document.querySelectorAll('.glass').forEach(drift);
}

// After a theme change: the blobs take the other look's colours, at the same noise time.
export function redrawDrift() {
  for (const node of live) {
    const p = parts.get(node);
    if (p.width && p.height) build(node, p.width, p.height);
  }
}

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', redrawDrift);
