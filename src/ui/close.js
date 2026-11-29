// Closing a task (T-08, design/screens-2.html): the dry run, slide to confirm, then what was freed. The dialog lives
// on the body, not in the page, which re-renders on every change.
import { el, loadingWave, postJson } from './dom.js';
import { glass } from './glass.js';

const KEPT = {
  'no-roots': 'no hay carpetas a revisar en la configuración',
  'outside-roots': 'está fuera de las carpetas a revisar',
  'main-checkout': 'es el checkout principal',
  'default-branch': 'es la rama principal',
  'base-branch': 'la cierra el release',
  gone: 'su carpeta ya no está',
  locked: 'está bloqueado en git',
  nested: 'tiene otro worktree adentro',
  'agent-working': 'un agente está trabajando ahí',
  here: 'Flightdeck corre desde ahí',
  dirty: 'tiene cambios sin commitear',
  unpushed: 'tiene commits sin pushear ni mergear',
  'not-ignored': 'git no la ignora',
  'ignored-repo': 'guarda un repo git ignorado',
  'no-own-commits': 'todavía no tiene commits propios',
  'checked-out': 'la usa un worktree que se queda',
  unmerged: 'no está mergeada',
  'pr-unknown': 'no se pudo leer su PR',
  'no-merged-pr': 'su PR no se mergeó',
  'pushed-after-merge': 'tiene commits después del merge',
  'setting-off': 'apagado en la configuración',
  'session-busy': 'el agente sigue trabajando',
};
const KINDS = { worktree: 'Worktree', branch: 'Rama', remote: 'Remota', session: 'Sesión', build: 'Compilación' };
const DONE_WORDS = { worktree: 'borrado', branch: 'borrada', remote: 'borrada', session: 'oculta del tablero', build: 'borrada' };
const TOOLS = { claude: 'Claude Code', cursor: 'Cursor' };
const STEP = 0.25;

// [number, unit] in Spanish: 380 MB, 1,2 GB, 64 KB.
export function sizeParts(bytes) {
  const [n, unit] = bytes >= 1024 ** 3 ? [bytes / 1024 ** 3, 'GB'] : bytes >= 1024 ** 2 ? [bytes / 1024 ** 2, 'MB'] : [bytes / 1024, 'KB'];
  return [n.toLocaleString('es', { maximumFractionDigits: n < 10 && unit === 'GB' ? 1 : 0 }), unit];
}
const size = (bytes) => sizeParts(bytes).join(' ');
const base = (p) => p.split('/').filter(Boolean).pop();

function named(item) {
  if (item.kind === 'session') return el('span', `${TOOLS[item.tool] ?? item.tool}${item.title ? ` · ${item.title}` : ''}`);
  return el('span.mono', item.kind === 'worktree' || item.kind === 'build' ? base(item.path) : item.name);
}

function goneRow(item) {
  const pr = item.pr ? ` · PR #${item.pr.number} ${item.pr.state === 'MERGED' ? 'mergeado' : 'cerrado'}` : '';
  const also = item.ignored?.length ? ` · también ${item.ignored.slice(0, 3).join(', ')}${item.ignored.length > 3 ? '…' : ''}` : '';
  const detail = item.kind === 'session' ? ', se oculta del tablero' : item.kind === 'branch' && !item.pr ? ' · mergeada' : item.kind === 'worktree' ? also : pr;
  return el('div.g', el('span.kind', KINDS[item.kind]), el('span', named(item), el('span.muted', detail)));
}

const keptRow = (item) => el('div.g.keep', el('span.kind', 'Se queda'), el('span', named(item), ` · ${KEPT[item.reason] ?? item.why}`));

// Build output by folder name, then the rest of the worktrees as "código", largest first.
function breakdown(items) {
  const parts = new Map();
  for (const item of items.filter((i) => i.bytes)) {
    const name = item.kind === 'build' ? base(item.path) : 'código';
    parts.set(name, (parts.get(name) ?? 0) + item.bytes);
  }
  return [...parts].sort((a, b) => b[1] - a[1]).slice(0, 3);
}

function freeBlock(bytes, words) {
  const [n, unit] = sizeParts(bytes);
  return el('div.free', el('span.fn', n), el('span.fu', unit), el('span.fl.muted', words));
}

// Left to right confirms: by pointer (mouse, pen or touch), or by arrows (four steps) and End. A tap, Enter or Space
// shows how. Reset when it is let go short of the end, or when it loses focus.
function slider(say, confirm) {
  const knob = el('span.knob', { 'aria-hidden': 'true' }, '›');
  const words = el('span.slabel', 'Deslizá para cerrar');
  const track = el('div.slide', {
    role: 'slider', tabindex: '0', 'aria-label': 'Deslizá para cerrar la tarea', 'aria-valuemin': '0', 'aria-valuemax': '100',
    'aria-valuenow': '0', 'aria-valuetext': 'sin confirmar',
  }, words, knob);
  let at = 0;
  let done = false;
  const span = () => track.clientWidth - knob.offsetWidth - 2 * knob.offsetLeft;
  const set = (value, { snap = false } = {}) => {
    at = Math.max(0, Math.min(1, value));
    track.classList.toggle('snap', snap);
    knob.style.transform = `translateX(${at * span()}px)`;
    words.style.opacity = String(Math.max(0, 1 - at * 1.6));
    track.setAttribute('aria-valuenow', String(Math.round(at * 100)));
    track.setAttribute('aria-valuetext', at >= 1 ? 'confirmado' : `${Math.round(at * 100)} %`);
  };
  const finish = () => {
    if (done) return;
    done = true;
    set(1, { snap: true });
    confirm();
  };
  const hint = () => {
    track.classList.remove('hint');
    void track.offsetWidth;
    track.classList.add('hint');
    say('Deslizá el círculo hasta el final para cerrar');
  };
  track.addEventListener('animationend', () => track.classList.remove('hint'));

  let drag = null;
  track.addEventListener('pointerdown', (event) => {
    if (done || event.button !== 0) return;
    event.preventDefault();
    track.focus({ preventScroll: true });
    track.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, from: at, moved: false };
  });
  track.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x;
    if (Math.abs(dx) > 4) drag.moved = true;
    if (drag.moved) set(drag.from + dx / span());
  });
  const release = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const { moved } = drag;
    drag = null;
    if (done) return;
    if (!moved) return hint();
    if (at >= 0.92) finish();
    else set(0, { snap: true });
  };
  track.addEventListener('pointerup', release);
  track.addEventListener('pointercancel', (event) => {
    drag = null;
    if (!done) set(0, { snap: true });
  });
  track.addEventListener('keydown', (event) => {
    if (done) return;
    const to = { ArrowRight: at + STEP, ArrowUp: at + STEP, ArrowLeft: at - STEP, ArrowDown: at - STEP, Home: 0, End: 1 }[event.key];
    if (to !== undefined) {
      event.preventDefault();
      if (to >= 1) finish();
      else set(to, { snap: true });
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      hint();
    }
  });
  track.addEventListener('blur', () => !done && !drag && set(0, { snap: true }));
  return track;
}

let open = null;
export const closeOpen = () => open !== null;
export function dismissClose() {
  if (open && !open.busy) open.dismiss();
}

// `task`: { id, tid, where, group, seed }. `onClosed` runs after a close that did something.
export function openClose(task, { say, onClosed }) {
  if (open) return;
  const returnTo = document.activeElement;
  const scrim = el('div.scrim2', { onclick: () => dismissClose() });
  const title = el('h2.dt', { id: 'close-title' }, `Cerrar ${task.tid}`);
  const band = glass(el('div.dband.glass', { 'data-group': task.group ?? '', 'data-seed': task.seed ?? '' },
    el('div.muted', task.where), title));
  const body = el('div.dbody');
  const dialog = el('div.dlg', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'close-title', tabindex: '-1' }, band, body);
  document.body.append(scrim, dialog);
  document.body.classList.add('dialog-open');
  open = {
    busy: false,
    dismiss() {
      scrim.remove();
      dialog.remove();
      document.body.classList.remove('dialog-open');
      open = null;
      returnTo?.focus?.({ preventScroll: true });
    },
  };

  // Focus stays in the dialog; keys go no further than it.
  dialog.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') return dismissClose();
    if (event.key !== 'Tab') return;
    const stops = [...dialog.querySelectorAll('button, [tabindex="0"]')].filter((n) => !n.disabled);
    if (!stops.length) return;
    const [first, last] = [stops[0], stops.at(-1)];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  const cancel = () => el('div.dfoot', el('button.textbtn', { type: 'button', onclick: () => dismissClose() }, 'Cancelar'));
  const doneButton = () => el('button.btn.primary.full', { type: 'button', onclick: () => dismissClose() }, 'Listo');

  function showPlan(plan, note) {
    const parts = breakdown(plan.items);
    const total = parts.reduce((sum, [, bytes]) => sum + bytes, 0) || 1;
    if (!plan.items.length) {
      body.replaceChildren(
        el('p.nothing', 'No hay nada para borrar.'),
        plan.kept.length ? el('div.gone', plan.kept.map(keptRow)) : null,
        doneButton(),
      );
      body.querySelector('button').focus();
      return;
    }
    body.replaceChildren(...[
      note ? el('p.note', { role: 'alert' }, note) : null,
      freeBlock(plan.bytes, 'se liberan'),
      parts.length ? el('div.fbar', { 'aria-hidden': 'true' }, parts.map(([, bytes]) => el('i', { style: `flex:${bytes / total}` }))) : null,
      parts.length ? el('div.flegend.muted', parts.map(([name, bytes]) => el('span', el('b', { 'aria-hidden': 'true' }), `${name} ${size(bytes)}`))) : null,
      el('div.gone', plan.items.filter((i) => i.kind !== 'build').map(goneRow), plan.kept.map(keptRow)),
      slider(say, () => run(plan)),
      cancel(),
    ].filter(Boolean));
    dialog.focus({ preventScroll: true });
  }

  function showResult(result) {
    const failed = result.items.find((i) => i.status === 'failed');
    band.className = 'dband tall glass';
    band.replaceChildren(el('div.muted', failed ? `${task.tid} quedó a medias` : `${task.tid} cerrada`),
      el('div.big', ...freeBlock(result.freed, '').children), el('div.muted', 'liberados'));
    const rows = result.items.filter((i) => i.kind !== 'build').map((item) => el('div.g', { class: item.status === 'done' ? null : 'fail' },
      el('span.kind', KINDS[item.kind]),
      el('span', named(item), el('span.muted', ` · ${item.status === 'done' ? DONE_WORDS[item.kind] : item.status === 'failed' ? `falló: ${item.error}` : 'no se intentó'}`))));
    body.replaceChildren(el('div.gone', rows), doneButton());
    say(failed ? `${task.tid} quedó a medias: ${size(result.freed)} liberados` : `${task.tid} cerrada: ${size(result.freed)} liberados`);
    body.querySelector('button').focus();
  }

  function showError() {
    body.replaceChildren(el('p.note', { role: 'alert' }, 'No se pudo hablar con Flightdeck. Probá de nuevo en un momento.'), doneButton());
    body.querySelector('button').focus();
  }

  async function run(plan) {
    open.busy = true;
    body.querySelector('.dfoot')?.remove();
    body.append(loadingWave('Cerrando'));
    try {
      const answer = await postJson('/api/close', { id: task.id, dryRun: false, plan: plan.fingerprint });
      open.busy = false;
      if (answer.changed) return showPlan(answer.plan, 'Algo cambió desde que abriste esto: revisá la lista de nuevo.');
      showResult(answer.result);
      onClosed?.();
    } catch {
      open.busy = false;
      showError();
    }
  }

  body.replaceChildren(loadingWave('Mirando qué se puede borrar'));
  dialog.focus({ preventScroll: true });
  postJson('/api/close', { id: task.id, dryRun: true }).then((answer) => open && showPlan(answer.plan), () => open && showError());
}
