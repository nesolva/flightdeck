// Answering what Claude asked, from a session's row. The panel lives on the body, not in the page (which re-renders on
// every change), and what the user picked lives only in its fields: closing it keeps nothing.
// Everything in a question (title, options, descriptions, previews) comes from an agent: it is only ever set as text.
import { el, loadingWave, postJson, theme } from './dom.js';
import { glass } from './glass.js';
import { tr } from './words.js';

const OTHER = tr('Otra respuesta');
const OTHER_MAX = 500; // characters; the server takes 2 KB

let open = null;
export const answerOpen = () => open !== null;
export function dismissAnswer() {
  if (open && !open.busy) open.dismiss();
}

// ---- reading the form ----

// One `{ options, other? }` per question, as the server takes them, or null while a question has no answer yet.
function collect(form) {
  const answers = [];
  for (const group of form.querySelectorAll('fieldset.q')) {
    const options = [...group.querySelectorAll('input[data-index]:checked')].map((box) => Number(box.dataset.index));
    const box = group.querySelector('input[data-other]');
    const text = group.querySelector('.otext').value.trim();
    const other = box.checked && text ? text : null;
    const multiple = group.dataset.multiple === '1';
    const count = options.length + (other ? 1 : 0);
    if (multiple ? count < 1 : count !== 1) return null;
    answers.push(other ? { options, other } : { options });
  }
  return answers;
}

function optionRow(option, index, name, multiple) {
  const input = el('input', { type: multiple ? 'checkbox' : 'radio', name, 'data-index': index });
  return el('label.opt', input,
    el('span.otxt', el('span.olabel', option.label), option.description ? el('span.odesc', option.description) : null,
      option.preview ? el('pre.preview', option.preview) : null));
}

function questionBlock(question, at) {
  const multiple = question.multiSelect;
  const name = `q${at}`;
  const other = el('input', { type: multiple ? 'checkbox' : 'radio', name, 'data-other': '' });
  // More than one line: Enter starts a new one, and ⌘ or Ctrl with Enter sends.
  const text = el('textarea.otext', { rows: 1, maxlength: OTHER_MAX, spellcheck: 'false', autocomplete: 'off', placeholder: OTHER, 'aria-label': OTHER });
  // Writing the answer is choosing it.
  text.addEventListener('input', () => {
    if (text.value.trim() && !other.checked) {
      other.checked = true;
      other.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  text.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    text.form?.requestSubmit();
  });
  return el('fieldset.q', { 'data-multiple': multiple ? '1' : '0' },
    el('legend', question.question, question.header ? el('span.qtag', question.header) : null),
    multiple ? el('p.qhint', tr('Podés elegir más de una.')) : null,
    question.options.map((option, index) => optionRow(option, index, name, multiple)),
    el('div.opt.other', other, text));
}

// ---- the panel ----

// `session`: the session's id (`claude:<id>`). `where`, `group`, `seed`: what the band says and paints.
// `returnKeys`: data-keys to take the focus back to, in order, as the page may have been rebuilt meanwhile.
export function openAnswer({ session, where, group, seed, returnKeys = [], say }) {
  if (open) return;
  hidePeek();
  const returnTo = document.activeElement;
  const scrim = el('div.scrim2', { onclick: () => dismissAnswer() });
  const band = glass(el('div.dband.glass', { 'data-group': group ?? '', 'data-seed': seed ?? '' },
    where ? el('div.muted', where) : null, el('h2.dt', { id: 'answer-title' }, tr('Claude te preguntó'))));
  const body = el('div.dbody.answer');
  const dialog = el('div.dlg.wide', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'answer-title', tabindex: '-1' }, band, body);
  document.body.append(scrim, dialog);
  document.body.classList.add('dialog-open');

  let ask = null;
  let form = null;
  let send = null;
  open = {
    busy: false,
    // The page says the session no longer asks: nothing is sent from here. A send in flight settles by itself.
    gone() {
      if (!open.busy && form) showGone();
    },
    dismiss() {
      scrim.remove();
      dialog.remove();
      document.body.classList.remove('dialog-open');
      open = null;
      const node = returnKeys.map((key) => document.querySelector(`[data-key="${CSS.escape(key)}"]`)).find(Boolean);
      focusQuietly(node ?? (returnTo?.isConnected ? returnTo : null));
    },
  };

  dialog.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') return dismissAnswer();
    if (event.key !== 'Tab') return;
    const stops = [...dialog.querySelectorAll('button, input, textarea, [tabindex="0"]')].filter((n) => !n.disabled && n.offsetParent !== null);
    if (!stops.length) return;
    const [first, last] = [stops[0], stops.at(-1)];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  const close = (label) => el('button.textbtn', { type: 'button', onclick: () => dismissAnswer() }, label);
  const doneButton = () => el('button.btn.primary.full', { type: 'button', onclick: () => dismissAnswer() }, tr('Listo'));

  function showState(title, note, { alert = false, actions = [doneButton()] } = {}) {
    form = send = null;
    body.replaceChildren(el('p.astate', title), el('p.muted.anote', { role: alert ? 'alert' : null }, note), ...actions);
    (body.querySelector('button') ?? dialog).focus({ preventScroll: true });
  }

  function showGone() {
    say?.(tr('Esa pregunta ya no está'));
    showState(tr('Esta pregunta ya no está'), tr('Se contestó en Claude o la sesión terminó. No se envió nada.'));
  }

  function showSent() {
    say?.(tr('Respuesta enviada'));
    // Handed to the session, not read by it: nothing here says Claude took it.
    showState(tr('Respuesta enviada'), tr('Flightdeck se la pasó a la sesión. Si la contestaste en Claude antes, vale la primera.'));
  }

  function showError(note) {
    const retry = el('button.btn.primary.full', { type: 'button', onclick: load }, tr('Probar de nuevo'));
    showState(tr('No se pudo leer la pregunta'), note, { alert: true, actions: [retry, el('div.dfoot', close(tr('Cerrar')))] });
  }

  const sendLabel = (busy) => (busy ? [el('fd-flap', { mode: 'loop', size: 14, label: '', theme: theme() === 'dark' ? 'oscuro' : 'claro' }), tr('Enviando')] : tr('Enviar'));

  function showForm(questions) {
    const note = el('p.anote.fail', { role: 'alert' });
    send = el('button.btn.primary.opens.sendbtn', { type: 'submit', disabled: true }, tr('Enviar'));
    // The note lives in the footer, which stays in view however long the questions are.
    form = el('form', { novalidate: true }, ...questions.map(questionBlock),
      el('div.afoot', note, close(tr('Cerrar sin enviar')), send));
    const refresh = () => {
      if (open.busy) return;
      send.disabled = collect(form) === null;
    };
    form.addEventListener('change', refresh);
    form.addEventListener('input', refresh);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const answers = collect(form);
      if (!answers || open.busy) return;
      open.busy = true;
      note.textContent = '';
      send.disabled = false;
      send.setAttribute('aria-disabled', 'true');
      send.replaceChildren(...[sendLabel(true)].flat());
      try {
        await postJson('/api/answer', { ask, answers });
        if (!open) return;
        open.busy = false;
        showSent();
      } catch (error) {
        if (!open) return;
        open.busy = false;
        if (error.status === 404) return showGone();
        send.removeAttribute('aria-disabled');
        send.replaceChildren(tr('Enviar'));
        send.disabled = collect(form) === null;
        // What was picked stays where it is: nothing but the button changes.
        note.textContent = error.status === 400
          ? tr('Flightdeck no aceptó esa respuesta. Revisala y probá de nuevo.')
          : tr('No se pudo enviar. Lo que elegiste sigue acá: probá de nuevo.');
        send.focus({ preventScroll: true });
      }
    });
    body.replaceChildren(form);
    (form.querySelector('input') ?? dialog).focus({ preventScroll: true });
  }

  async function load() {
    body.replaceChildren(loadingWave(tr('Leyendo la pregunta')));
    dialog.focus({ preventScroll: true });
    try {
      const answer = await postJson('/api/question', { id: session });
      if (!open) return;
      ask = answer.ask;
      showForm(answer.questions);
    } catch (error) {
      if (!open) return;
      if (error.status === 404) return showGone();
      showError(tr('No se pudo hablar con Flightdeck. Probá de nuevo en un momento.'));
    }
  }

  open.session = session;
  load();
}

// The board changed: `answerable(session)` is true, false, or null when the page does not know the session.
export function syncAnswer(answerable) {
  if (open && answerable(open.session) === false) open.gone();
}

// ---- the first lines of the question, ahead of opening it ----

// A hover or the focus on "Responder" shows what Claude asked, as text, under the button. Nothing is kept.
const PEEK_MS = 5000;
const seen = new Map(); // session -> { at, text }
let peekNode = null;
let peekButton = null;
let peeking = null;
let returning = false;

// A focus the page gives back, after the panel or a re-render, is not a new look at the question: no peek.
export function focusQuietly(node) {
  returning = true;
  try {
    node?.focus({ preventScroll: true });
  } finally {
    returning = false;
  }
}

export function hidePeek() {
  peeking = null;
  peekNode?.remove();
  peekNode = null;
  peekButton = null;
  document.querySelectorAll('[aria-describedby="answer-peek"]').forEach((n) => n.removeAttribute('aria-describedby'));
}

// The page was rebuilt under the peek: it moves to the same session's new button, or goes when there is none.
export function settlePeek(root) {
  if (!peekButton || peekButton.isConnected) return;
  const again = root.querySelector(`[data-key="${CSS.escape(peekButton.dataset.key ?? '')}"]`);
  if (again) showPeek(again, peekNode.textContent);
  else hidePeek();
}

function showPeek(button, text) {
  peekNode?.remove();
  peekButton = button;
  peekNode = el('div.peek', { id: 'answer-peek', role: 'tooltip' }, text);
  document.body.append(peekNode);
  const box = button.getBoundingClientRect();
  const width = peekNode.offsetWidth;
  peekNode.style.left = `${Math.max(8, Math.min(box.right - width, innerWidth - width - 8))}px`;
  peekNode.style.top = `${box.bottom + 6}px`;
  button.setAttribute('aria-describedby', 'answer-peek');
}

export async function peekAnswer(session, button) {
  if (open || returning) return;
  const mine = (peeking = { session });
  let known = seen.get(session);
  if (!known || Date.now() - known.at > PEEK_MS) {
    try {
      const { questions } = await postJson('/api/question', { id: session });
      known = { at: Date.now(), text: questions.length > 1 ? tr`${questions[0].question} (y ${questions.length - 1} más)` : questions[0].question };
      seen.set(session, known);
    } catch {
      return;
    }
  }
  if (peeking === mine && button.isConnected) showPeek(button, known.text);
}
