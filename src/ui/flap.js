// <fd-flap>: the Flightdeck split-flap, as a dependency-free custom element.
//
//   <fd-flap mode="intro" theme="oscuro" size="160"></fd-flap>            launch: F-L-I-G-H-T-D-E-C-K, lands on the arrow
//   <fd-flap mode="loop" theme="claro" size="28" period="1400" delay="160"></fd-flap>   loading: blank flaps
//
// Attributes
//   mode    intro | loop                        (default intro)
//   theme   oscuro | claro                      (default oscuro)
//   size    edge in px                          (default 160; pins show from 48px up)
//   period  loop only: ms between flips         (default 700)
//   delay   loop only: ms before the first flip (default 0; stagger it for a wave)
//   repeat  intro only: replay after a 1.8s hold instead of stopping on the arrow
//   label   accessible name                     (default "Flightdeck" for intro, "Cargando" for loop;
//           label="" hides the flap from assistive tech when words or a wrapper already say it)
//
// API: el.land() cuts the launch short and shows the arrow (call it when the board is ready);
//      el.replay() starts the launch again. The element fires `end` when the launch lands on the arrow.
//
// Ported from flap-reference.dc.html with the same timing, easing, layers and colours. Per frame only transform
// and opacity change; glyphs change once per flip. The clock pauses while the page is hidden or the flap is off
// screen, and under Reduce Motion nothing moves: intro shows the arrow, loop a blank flap.
//
// A classic script, so it also works from file://: <script src="flap.js"></script>, or `import './flap.js'`.

(() => {

const LETTERS = ['F', 'L', 'I', 'G', 'H', 'T', 'D', 'E', 'C', 'K'];
const SEQ = [''].concat(LETTERS, ['>']); // '' is a blank flap, '>' the arrow
const INTRO = { flip: 130, step: 190, lead: 500, hold: 1800 };
const LOOP_FLIP = 240;
const INTRO_LANDS = INTRO.lead + (SEQ.length - 1) * INTRO.step;
const INTRO_TOTAL = INTRO_LANDS + INTRO.hold;
const ARROW = 'M270 437 H600 V292 L790 512 L600 732 V587 H270 Z';

const THEMES = {
  oscuro: { top: 'linear-gradient(#333336, #1f1f21)', bot: 'linear-gradient(#18181a, #0f0f10)', gap: '#050506',
    ink: '#f5f5f7', arrow: '#0a84ff', pin: '#8e8e93', ring: 'none', band: '.3' },
  claro: { top: 'linear-gradient(#ffffff, #f0f0f3)', bot: 'linear-gradient(#e9e9ee, #dedee4)', gap: '#b8b8be',
    ink: '#1d1d1f', arrow: '#0071e3', pin: '#8e8e93', ring: '0 0 0 1px rgba(0,0,0,.08)', band: '.07' },
};

const CSS = `
:host { display: inline-block; vertical-align: middle; width: var(--S); height: var(--S); flex: none; }
.flap { position: relative; width: var(--S); height: var(--S); perspective: var(--persp); border-radius: var(--R);
  background: var(--gap); box-shadow: var(--ring);
  font-family: -apple-system, 'SF Pro Display', BlinkMacSystemFont, 'Helvetica Neue', sans-serif; }
.half { position: absolute; left: 0; width: var(--S); height: var(--H); overflow: hidden; }
.top { top: 0; border-radius: var(--R) var(--R) 0 0; background: var(--top); }
.bot { top: var(--B); border-radius: 0 0 var(--R) var(--R); background: var(--bot); }
.fall { transform-origin: 50% 100%; opacity: 0; will-change: transform, opacity; backface-visibility: hidden; }
.rise { transform-origin: 50% 0; opacity: 0; will-change: transform, opacity; backface-visibility: hidden; }
.face { position: absolute; left: 0; width: var(--S); height: var(--S); display: grid; place-items: center; }
.top .face { top: 0; }
.bot .face { top: calc(var(--B) * -1); }
.face > * { grid-area: 1 / 1; }
.ch { display: inline-block; font-size: var(--fs); font-weight: 700; line-height: 1; color: var(--ink);
  transform: translateY(var(--dy)); opacity: 0; }
.arrow { width: var(--S); height: var(--S); opacity: 0; }
.arrow path { fill: var(--arrow); }
.band { position: absolute; left: 0; top: 0; width: var(--S); height: var(--band); background: rgba(0,0,0,var(--band-a)); }
.shade { position: absolute; inset: 0; background: #000; opacity: 0; }
.pin { position: absolute; top: var(--pinTop); width: var(--pinW); height: var(--pinH); border-radius: var(--pinR);
  background: var(--pin); }
.pin.l { left: var(--pinL); }
.pin.r { left: var(--pinRight); }
:host(:not([data-pins])) .pin { display: none; }
`;

function face() {
  return `<div class="face"><span class="ch"></span><svg class="arrow" viewBox="100 100 824 824" aria-hidden="true"><path d="${ARROW}"/></svg></div>`;
}

const TEMPLATE = `<style>${CSS}</style>
<div class="flap" role="img">
  <div class="half top" data-slot="next">${face()}</div>
  <div class="half bot" data-slot="cur">${face()}<div class="band"></div></div>
  <div class="half top fall" data-slot="cur">${face()}<div class="shade"></div></div>
  <div class="half bot rise" data-slot="next">${face()}<div class="shade"></div></div>
  <div class="pin l"></div><div class="pin r"></div>
</div>`;

// Same curve as the reference: accelerate through 180deg over 85% of the flip, then an 8deg settle.
function angle(phase) {
  if (phase < 0.85) { const u = phase / 0.85; return 180 * u * u; }
  return 180 - 8 * Math.sin(Math.PI * (phase - 0.85) / 0.15);
}

const reduceQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

class FdFlap extends HTMLElement {
  static get observedAttributes() { return ['mode', 'theme', 'size', 'period', 'delay', 'repeat', 'label']; }

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = TEMPLATE;
    this._flap = root.querySelector('.flap');
    const halves = root.querySelectorAll('.half');
    this._faces = [...halves].map((el) => ({
      slot: el.dataset.slot,
      ch: el.querySelector('.ch'),
      arrow: el.querySelector('.arrow'),
      glyph: null,
    }));
    this._fall = root.querySelector('.fall');
    this._rise = root.querySelector('.rise');
    this._fallShade = this._fall.querySelector('.shade');
    this._riseShade = this._rise.querySelector('.shade');
    this._t = 0;
    this._last = null;
    this._raf = 0;
    this._landed = false;
    this._onScreen = true;
    this._tick = this._tick.bind(this);
    this._update = this._update.bind(this);
  }

  get mode() { return this.getAttribute('mode') === 'loop' ? 'loop' : 'intro'; }
  get _reduced() { return !!(reduceQuery && reduceQuery.matches); }
  _num(name, fallback) { const v = Number(this.getAttribute(name)); return Number.isFinite(v) && this.hasAttribute(name) ? v : fallback; }

  connectedCallback() {
    this._style();
    this._render();
    document.addEventListener('visibilitychange', this._update);
    if (reduceQuery) reduceQuery.addEventListener('change', this._update);
    if (typeof IntersectionObserver === 'function') {
      this._io = new IntersectionObserver((entries) => {
        this._onScreen = entries[entries.length - 1].isIntersecting;
        this._update();
      });
      this._io.observe(this);
    }
    this._update();
  }

  disconnectedCallback() {
    this._stop();
    document.removeEventListener('visibilitychange', this._update);
    if (reduceQuery) reduceQuery.removeEventListener('change', this._update);
    if (this._io) { this._io.disconnect(); this._io = null; }
  }

  attributeChangedCallback(name) {
    if (!this.isConnected) return;
    if (name === 'mode') { this._t = 0; this._landed = false; }
    if (name === 'repeat' && this.hasAttribute('repeat')) this._landed = false;
    this._style();
    this._render();
    this._update();
  }

  /** Cut the launch short: show the arrow now and fire `end`. */
  land() {
    if (this.mode !== 'intro' || this._landed) return;
    this._t = INTRO_LANDS;
    this._finish();
  }

  /** Play the launch again from the first blank flap. */
  replay() {
    this._t = 0;
    this._landed = false;
    this._render();
    this._update();
  }

  _style() {
    const S = this._num('size', 160);
    const c = THEMES[this.getAttribute('theme')] || THEMES.oscuro;
    const G = Math.max(1, S * 0.029);
    const H = (S - G) / 2;
    const pinW = S * 0.0485, pinH = S * 0.0437;
    const v = {
      S, R: S * 0.2245, H, B: H + G, persp: S * 4, band: Math.max(1, S * 0.03),
      fs: S * 0.58, dy: -S * 0.02,
      pinW, pinH, pinR: pinH * 0.28, pinTop: S / 2 - pinH / 2, pinL: -S * 0.0243, pinRight: S - pinW + S * 0.0243,
    };
    const s = this._flap.style;
    for (const k in v) s.setProperty('--' + k, v[k] + 'px');
    s.setProperty('--top', c.top);
    s.setProperty('--bot', c.bot);
    s.setProperty('--gap', c.gap);
    s.setProperty('--ink', c.ink);
    s.setProperty('--arrow', c.arrow);
    s.setProperty('--pin', c.pin);
    s.setProperty('--ring', c.ring);
    s.setProperty('--band-a', c.band);
    this.style.setProperty('--S', S + 'px');
    this.toggleAttribute('data-pins', S >= 48);
    // label="" makes the flap decorative: the words beside it, or a role="status" wrapper, carry the name.
    const label = this.getAttribute('label');
    if (label === '') {
      this._flap.removeAttribute('role');
      this._flap.removeAttribute('aria-label');
      this._flap.setAttribute('aria-hidden', 'true');
    } else {
      this._flap.setAttribute('role', 'img');
      this._flap.setAttribute('aria-label', label || (this.mode === 'loop' ? (document.documentElement.lang === 'en' ? 'Loading' : 'Cargando') : 'Flightdeck'));
      this._flap.removeAttribute('aria-hidden');
    }
  }

  _shouldRun() {
    if (!this.isConnected || this._reduced || document.hidden || !this._onScreen) return false;
    return !(this.mode === 'intro' && this._landed);
  }

  _update() {
    if (this._shouldRun()) {
      if (!this._raf) { this._last = null; this._raf = requestAnimationFrame(this._tick); }
    } else {
      this._stop();
      this._render();
      // Under Reduce Motion the launch is already on the arrow: let the app move on.
      if (this._reduced && this.mode === 'intro' && !this._landed) { this._t = INTRO_LANDS; this._finish(); }
    }
  }

  _stop() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    this._last = null;
  }

  _tick(now) {
    // The clock only advances while running, so a hidden or off-screen flap resumes where it paused.
    if (this._last !== null) this._t += Math.min(now - this._last, 100);
    this._last = now;
    if (this.mode === 'intro' && !this.hasAttribute('repeat') && this._t >= INTRO_LANDS) {
      this._raf = 0;
      this._finish();
      return;
    }
    this._render();
    this._raf = requestAnimationFrame(this._tick);
  }

  _finish() {
    this._stop();
    this._landed = true;
    this._render();
    // Async, so a listener added right after the element is inserted still hears it.
    queueMicrotask(() => this.dispatchEvent(new Event('end')));
  }

  // The frame at the current clock, as in the reference's renderVals().
  _frame() {
    const t = this._t;
    if (this.mode === 'loop') {
      if (this._reduced) return { cur: '', next: '', phase: -1 };
      const tl = t - this._num('delay', 0);
      const P = this._num('period', 700);
      const local = tl >= 0 ? tl % P : -1;
      return { cur: '', next: '', phase: local >= 0 && local < LOOP_FLIP ? local / LOOP_FLIP : -1 };
    }
    if (this._reduced || this._landed) return { cur: '>', next: '>', phase: -1 };
    const tt = (this.hasAttribute('repeat') ? t % INTRO_TOTAL : t) - INTRO.lead;
    if (tt < 0) return { cur: '', next: '', phase: -1 };
    const k = Math.floor(tt / INTRO.step);
    if (k >= SEQ.length - 1) return { cur: '>', next: '>', phase: -1 };
    const local = tt - k * INTRO.step;
    if (local < INTRO.flip) return { cur: SEQ[k], next: SEQ[k + 1], phase: local / INTRO.flip };
    return { cur: SEQ[k + 1], next: SEQ[k + 1], phase: -1 };
  }

  _render() {
    const f = this._frame();
    for (const face of this._faces) {
      const g = face.slot === 'cur' ? f.cur : f.next;
      if (face.glyph === g) continue;
      face.glyph = g;
      const letter = g !== '' && g !== '>';
      if (letter) face.ch.textContent = g;
      face.ch.style.opacity = letter ? '1' : '0';
      face.arrow.style.opacity = g === '>' ? '1' : '0';
    }
    let fallDeg = 0, fallOp = 0, fallShade = 0, riseDeg = 0, riseOp = 0, riseShade = 0;
    if (f.phase >= 0) {
      const th = angle(f.phase);
      if (th < 90) { fallDeg = -th; fallOp = 1; fallShade = 0.5 * th / 90; }
      else { riseDeg = 180 - th; riseOp = 1; riseShade = 0.3 * (180 - th) / 90; }
    }
    this._fall.style.transform = `rotateX(${fallDeg}deg)`;
    this._fall.style.opacity = fallOp;
    this._fallShade.style.opacity = fallShade.toFixed(3);
    this._rise.style.transform = `rotateX(${riseDeg}deg)`;
    this._rise.style.opacity = riseOp;
    this._riseShade.style.opacity = riseShade.toFixed(3);
  }
}

if (!customElements.get('fd-flap')) customElements.define('fd-flap', FdFlap);
})();
