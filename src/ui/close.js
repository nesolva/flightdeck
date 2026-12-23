// Closing a task, or sweeping a whole repo: the dry run, slide to confirm, then what was freed. The dialog lives
// on the body, not in the page, which re-renders on every change.
import { el, loadingWave, postJson } from './dom.js';
import { glass } from './glass.js';
import { language, tr } from './words.js';

const KEPT = {
  'no-roots': tr('no hay carpetas a revisar en la configuración'),
  'outside-roots': tr('está fuera de las carpetas a revisar'),
  'main-checkout': tr('es el checkout principal'),
  'default-branch': tr('es la rama principal'),
  'base-branch': tr('la cierra el release'),
  gone: tr('su carpeta ya no está'),
  locked: tr('está bloqueado en git'),
  nested: tr('tiene otro worktree adentro'),
  'agent-working': tr('un agente está trabajando ahí'),
  here: tr('Flightdeck corre desde ahí'),
  dirty: tr('tiene cambios sin commitear'),
  unpushed: tr('tiene commits sin pushear ni mergear'),
  'not-ignored': tr('git no la ignora'),
  'ignored-repo': tr('guarda un repo git ignorado'),
  'no-own-commits': tr('todavía no tiene commits propios'),
  'checked-out': tr('la usa un worktree que se queda'),
  unmerged: tr('no está mergeada'),
  'pr-unknown': tr('no se pudo leer su PR'),
  'no-merged-pr': tr('su PR no se mergeó'),
  'pushed-after-merge': tr('tiene commits después del merge'),
  'setting-off': tr('apagado en la configuración'),
  'session-busy': tr('el agente sigue trabajando'),
  'session-open': tr('hay una sesión abierta ahí'),
  detached: tr('no tiene rama'),
  'closed-pr': tr('su PR se cerró sin mergear'),
};
const KINDS = { worktree: 'Worktree', branch: tr('Rama'), remote: tr('Remota'), session: tr('Sesión'), build: tr('Compilación') };
const GROUPS = { worktree: 'Worktrees', branch: tr('Ramas'), remote: tr('Ramas remotas'), session: tr('Sesiones'), build: tr('Compilaciones') };
// A sweep can keep dozens of things: the first few are shown, then how many more.
const KEPT_SHOWN = 5;
const DONE_WORDS = { worktree: tr('borrado'), branch: tr('borrada'), remote: tr('borrada'), session: tr('oculta del tablero'), build: tr('borrada') };
const TOOLS = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor' };
const STEP = 0.25;

// [number, unit] in Spanish: 380 MB, 1,2 GB, 64 KB.
export function sizeParts(bytes) {
  const [n, unit] = bytes >= 1024 ** 3 ? [bytes / 1024 ** 3, 'GB'] : bytes >= 1024 ** 2 ? [bytes / 1024 ** 2, 'MB'] : [bytes / 1024, 'KB'];
  return [n.toLocaleString(language, { maximumFractionDigits: n < 10 && unit === 'GB' ? 1 : 0 }), unit];
}
const size = (bytes) => sizeParts(bytes).join(' ');
const base = (p) => p.split('/').filter(Boolean).pop();

function named(item) {
  if (item.kind === 'session') return el('span', `${TOOLS[item.tool] ?? item.tool}${item.title ? ` · ${item.title}` : ''}`);
  return el('span.mono', item.kind === 'worktree' || item.kind === 'build' ? base(item.path) : item.name);
}

function goneRow(item, { grouped = false } = {}) {
  const pr = item.pr ? ` · PR #${item.pr.number} ${item.pr.state === 'MERGED' ? tr('mergeado') : tr('cerrado')}` : '';
  const also = item.ignored?.length ? tr` · también ${item.ignored.slice(0, 3).join(', ')}${item.ignored.length > 3 ? '…' : ''}` : '';
  const detail = item.kind === 'build' ? tr` · en ${base(item.worktree ?? item.path)} · ${size(item.bytes ?? 0)}` : item.kind === 'session' ? tr(', se oculta del tablero') : item.kind === 'branch' && !item.pr ? tr(' · mergeada') : item.kind === 'worktree' ? also : pr;
  if (grouped) return el('div.g.one', el('span', named(item), el('span.muted', detail)));
  return el('div.g', el('span.kind', KINDS[item.kind]), el('span', named(item), el('span.muted', detail)));
}

const keptRow = (item) => el('div.g.keep', el('span.kind', tr('Se queda')), el('span', named(item), ` · ${KEPT[item.reason] ?? item.why}`));

// A sweep: what goes, grouped by kind (build folders last, each with where it is), then what stays with its reason,
// bounded. In a sweep the build is most of what goes, also from checkouts that stay, so each folder has its row.
function sweepRows(items, kept) {
  const kinds = [...new Set(items.map((i) => i.kind))].sort((a, b) => (a === 'build') - (b === 'build'));
  const groups = kinds.map((kind) => {
    const rows = items.filter((i) => i.kind === kind);
    return [el('h3.gh', GROUPS[kind] ?? KINDS[kind], el('span.n', String(rows.length))), ...rows.map((item) => goneRow(item, { grouped: true }))];
  });
  const more = kept.length - KEPT_SHOWN;
  const stays = kept.length ? [
    el('h3.gh', tr('Se quedan'), el('span.n', String(kept.length))),
    ...kept.slice(0, KEPT_SHOWN).map((item) => el('div.g.keep', el('span.kind', KINDS[item.kind] ?? ''), el('span', named(item), ` · ${KEPT[item.reason] ?? item.why}`))),
    more > 0 ? el('p.gmore.muted', tr`y ${more} más que se ${more === 1 ? tr('queda') : tr('quedan')}`) : null,
  ] : [];
  return el('div.gone.swept', ...groups.flat(), ...stays);
}

// Build output by folder name, then the rest of the worktrees as "código", largest first.
function breakdown(items) {
  const parts = new Map();
  for (const item of items.filter((i) => i.bytes)) {
    const name = item.kind === 'build' ? base(item.path) : tr('código');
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
function slider(say, confirm, { verb = tr('cerrar'), what = tr('la tarea') } = {}) {
  const knob = el('span.knob', { 'aria-hidden': 'true' }, '›');
  const words = el('span.slabel', tr`Deslizá para ${verb}`);
  const track = el('div.slide', {
    role: 'slider', tabindex: '0', 'aria-label': tr`Deslizá para ${verb} ${what}`, 'aria-valuemin': '0', 'aria-valuemax': '100',
    'aria-valuenow': '0', 'aria-valuetext': tr('sin confirmar'),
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
    track.setAttribute('aria-valuetext', at >= 1 ? tr('confirmado') : `${Math.round(at * 100)} %`);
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
    say(tr`Deslizá el círculo hasta el final para ${verb}`);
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

// The dialog's frame, shared by closing and dropping: a scrim, a band with `where` and the title, and a body. Focus
// stays in the dialog and its keys go no further. `returnKey`: where the focus goes back when the page was rebuilt.
function frame({ where, group, seed, returnKey, heading }) {
  const returnTo = document.activeElement;
  const scrim = el('div.scrim2', { onclick: () => dismissClose() });
  const title = el('h2.dt', { id: 'close-title' }, heading);
  const band = glass(el('div.dband.glass', { 'data-group': group ?? '', 'data-seed': seed ?? '' },
    el('div.muted', where), title));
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
      const again = returnKey ? document.querySelector(`[data-key="${CSS.escape(returnKey)}"]`) : null;
      (again ?? (returnTo?.isConnected ? returnTo : null))?.focus?.({ preventScroll: true });
    },
  };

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
  return { band, body, dialog };
}

// `roadmap`: { id, title, where, group, seed, returnKey }. Asks once, naming the roadmap, then retires it in Flightdeck
// only. `onDropped` runs after it was; the page offers the way back.
export function openDrop(roadmap, { say, onDropped }) {
  if (open) return;
  const { body, dialog } = frame({ ...roadmap, heading: tr`¿Dar de baja ${roadmap.title}?` });
  const stay = el('button.textbtn', { type: 'button', onclick: () => dismissClose() }, tr('Cancelar'));
  const note = el('p.note', { role: 'alert', hidden: true }, tr('No se pudo dar de baja. Probá de nuevo en un momento.'));
  const confirm = el('button.btn.primary.full', { type: 'button', onclick: async () => {
    open.busy = true;
    confirm.disabled = true;
    note.hidden = true;
    try {
      await postJson('/api/drop', { id: roadmap.id, dropped: true });
      open.busy = false;
      dismissClose();
      onDropped?.();
    } catch {
      open.busy = false;
      confirm.disabled = false;
      note.hidden = false;
    }
  } }, tr('Dar de baja'));
  body.replaceChildren(
    el('p', tr('Deja de aparecer en «Te esperan» y en «En vuelo». No se toca ningún archivo del proyecto.')),
    note, confirm, el('div.dfoot', stay));
  say?.(tr`¿Dar de baja ${roadmap.title}?`);
  dialog.focus({ preventScroll: true });
  confirm.focus({ preventScroll: true });
}

// `task`: { id, tid, where, group, seed } closes a task; { repo, where, group, seed, returnKey } sweeps that repo. The
// focus goes back to the `returnKey` element when the page was rebuilt meanwhile. `onClosed` runs after a run.
export function openClose(task, { say, onClosed }) {
  if (open) return;
  const sweep = task.repo !== undefined;
  const name = sweep ? task.repo : task.tid;
  const asked = sweep ? { repo: task.repo } : { id: task.id };
  const { band, body, dialog } = frame({ ...task, heading: sweep ? tr`Limpiar ${name}` : tr`Cerrar ${name}` });

  const cancel = () => el('div.dfoot', el('button.textbtn', { type: 'button', onclick: () => dismissClose() }, tr('Cancelar')));
  const doneButton = () => el('button.btn.primary.full', { type: 'button', onclick: () => dismissClose() }, tr('Listo'));

  function showPlan(plan, note) {
    const parts = breakdown(plan.items);
    const total = parts.reduce((sum, [, bytes]) => sum + bytes, 0) || 1;
    if (!plan.items.length) {
      body.replaceChildren(...[
        el('p.nothing', sweep ? tr`No hay nada para quitar en ${name}.` : tr('No hay nada para borrar.')),
        !plan.kept.length ? null : sweep ? sweepRows([], plan.kept) : el('div.gone', plan.kept.map(keptRow)),
        doneButton(),
      ].filter(Boolean));
      body.querySelector('button').focus();
      return;
    }
    body.replaceChildren(...[
      note ? el('p.note', { role: 'alert' }, note) : null,
      freeBlock(plan.bytes, tr('se liberan')),
      parts.length ? el('div.fbar', { 'aria-hidden': 'true' }, parts.map(([, bytes]) => el('i', { style: `flex:${bytes / total}` }))) : null,
      parts.length ? el('div.flegend.muted', parts.map(([name, bytes]) => el('span', el('b', { 'aria-hidden': 'true' }), `${name} ${size(bytes)}`))) : null,
      sweep ? sweepRows(plan.items, plan.kept) : el('div.gone', plan.items.filter((i) => i.kind !== 'build').map((i) => goneRow(i)), plan.kept.map(keptRow)),
      slider(say, () => run(plan), sweep ? { verb: tr('limpiar'), what: tr('el repo') } : undefined),
      cancel(),
    ].filter(Boolean));
    dialog.focus({ preventScroll: true });
  }

  function showResult(result) {
    const failed = result.items.find((i) => i.status === 'failed');
    band.className = 'dband tall glass';
    const outcome = failed ? tr`${name} quedó a medias` : sweep ? tr`${name} limpio` : tr`${name} cerrada`;
    band.replaceChildren(el('div.muted', outcome),
      el('div.big', ...freeBlock(result.freed, '').children), el('div.muted', tr('liberados')));
    const rows = result.items.filter((i) => i.kind !== 'build').map((item) => el('div.g', { class: item.status === 'done' ? null : 'fail' },
      el('span.kind', KINDS[item.kind]),
      el('span', named(item), el('span.muted', ` · ${item.status === 'done' ? DONE_WORDS[item.kind] : item.status === 'failed' ? tr`falló: ${item.error}` : tr('no se intentó')}`))));
    body.replaceChildren(el('div.gone', rows), doneButton());
    say(tr`${outcome}: ${size(result.freed)} liberados`);
    body.querySelector('button').focus();
  }

  function showError() {
    body.replaceChildren(el('p.note', { role: 'alert' }, tr('No se pudo hablar con Flightdeck. Probá de nuevo en un momento.')), doneButton());
    body.querySelector('button').focus();
  }

  async function run(plan) {
    open.busy = true;
    body.querySelector('.dfoot')?.remove();
    body.append(loadingWave(sweep ? tr('Limpiando') : tr('Cerrando')));
    try {
      const answer = await postJson('/api/close', { ...asked, dryRun: false, plan: plan.fingerprint });
      open.busy = false;
      if (answer.changed) return showPlan(answer.plan, tr('Algo cambió desde que abriste esto: revisá la lista de nuevo.'));
      showResult(answer.result);
      onClosed?.();
    } catch {
      open.busy = false;
      showError();
    }
  }

  body.replaceChildren(loadingWave(tr('Mirando qué se puede borrar')));
  dialog.focus({ preventScroll: true });
  postJson('/api/close', { ...asked, dryRun: true }).then((answer) => open && showPlan(answer.plan), () => open && showError());
}
