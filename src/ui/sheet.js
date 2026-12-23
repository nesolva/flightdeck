// The app's forms and viewers: a native modal dialog, which keeps the focus inside and gives it back when it closes.
import { el, iconButton } from './dom.js';
import { tr } from './words.js';

export const sheetOpen = () => Boolean(document.querySelector('dialog[open]'));

// `body(close)` returns what goes inside. Escape and a click outside close it unless `busy()`. Returns { node, close }.
export function openSheet({ title, about = null, wide = false, kind = '', body, onClose = () => {}, busy = () => false }) {
  const close = () => node.close();
  const node = el('dialog.sheet', { class: [wide ? 'wide' : null, kind].filter(Boolean).join(' ') || null, 'aria-label': title });
  node.append(el('header.sheet-head', el('div', el('h2', title), about ? el('p.muted', about) : null), iconButton('close', tr('Cerrar'), () => !busy() && close())), el('div.sheet-body', body(close)));
  node.addEventListener('cancel', (event) => busy() && event.preventDefault());
  node.addEventListener('keydown', (event) => event.stopPropagation());
  node.addEventListener('pointerdown', (event) => event.target === node && !busy() && close());
  node.addEventListener('close', () => {
    node.remove();
    onClose();
  });
  document.body.append(node);
  node.showModal();
  node.querySelector('[autofocus]')?.focus();
  return { node, close };
}

// A form in a sheet. `fields(form)` builds it; `send(form)` returns a promise, and what it throws is shown.
export function openForm({ title, about, wide, fields, action, send, after = () => {}, danger = false }) {
  let sending = false;
  const note = el('p.ferror', { role: 'alert' });
  const button = el('button.btn.big', { type: 'submit', class: danger ? 'danger' : 'primary' }, action);
  return openSheet({
    title, about, wide, busy: () => sending,
    body(close) {
      const form = el('form.form');
      form.append(...[fields(form)].flat(3).filter(Boolean), note, el('footer.sheet-foot', el('button.btn.big', { type: 'button', onclick: () => !sending && close() }, tr('Cancelar')), button));
      form.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) form.requestSubmit();
      });
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (sending) return;
        sending = true;
        button.disabled = true;
        note.textContent = '';
        try {
          const done = await send(form);
          sending = false;
          close();
          after(done);
        } catch (error) {
          note.textContent = error.shown ?? tr('No se pudo guardar. Revisá los datos y probá de nuevo.');
          if (error.say && !error.shown) note.append(el('span.detail', error.say));
        } finally {
          sending = false;
          button.disabled = false;
        }
      });
      return form;
    },
  });
}

export const fieldOf = (label, control, hint = null) => el('label.field', el('span.flabel', label), control, hint ? el('span.fhint', hint) : null);
