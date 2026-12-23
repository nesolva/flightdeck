// The context menu and its snooze submenu (screens-2.html, Menú contextual). Fixed to the viewport, so no panel
// clips it. Keyboard: arrows move, → opens the submenu, ← or Esc closes it, Enter runs an item.
import { el } from './dom.js';
import { tr } from './words.js';

let open = null;

export const menuOpen = () => Boolean(open);

export function closeMenu({ restore = true } = {}) {
  if (!open) return;
  const { nodes, returnTo } = open;
  open = null;
  nodes.forEach((node) => node.remove());
  document.removeEventListener('pointerdown', outside, true);
  if (restore && returnTo?.isConnected) returnTo.focus({ preventScroll: true });
}

function outside(event) {
  if (!open?.nodes.some((node) => node.contains(event.target))) closeMenu({ restore: false });
}

function place(node, x, y) {
  const { innerWidth: w, innerHeight: h } = window;
  const box = node.getBoundingClientRect();
  node.style.left = `${Math.max(8, Math.min(x, w - box.width - 8))}px`;
  node.style.top = `${Math.max(8, Math.min(y, h - box.height - 8))}px`;
}

const focusables = (menu) => [...menu.querySelectorAll('.mi:not([disabled])')];

function build(items, level) {
  const menu = el('div.menu', { role: 'menu', 'data-level': level });
  for (const item of items) {
    if (item === 'sep') {
      menu.append(el('div.msep', { role: 'separator' }));
      continue;
    }
    const button = el('button.mi', {
      type: 'button', role: 'menuitem', class: item.danger ? 'danger' : null, disabled: item.disabled,
      'aria-haspopup': item.submenu ? 'menu' : null,
    }, el('span', item.label, item.mono ? el('span.mono', ` ${item.mono}`) : null), item.submenu ? el('span.k', '›') : null);
    if (item.submenu) {
      button.subItems = item.submenu;
      const show = () => openSub(button);
      button.addEventListener('click', show);
      button.addEventListener('pointerenter', show);
    } else {
      button.addEventListener('pointerenter', () => closeSub(level));
      button.addEventListener('click', () => {
        closeMenu();
        item.action?.();
      });
    }
    menu.append(button);
  }
  menu.addEventListener('keydown', (event) => keys(event, menu, level));
  return menu;
}

function closeSub(level) {
  if (!open) return;
  open.nodes.splice(level + 1).forEach((node) => {
    node.owner?.setAttribute('aria-expanded', 'false');
    node.remove();
  });
}

function openSub(button) {
  const level = Number(button.closest('.menu').dataset.level);
  if (open.nodes[level + 1]?.owner === button) return open.nodes[level + 1];
  closeSub(level);
  const sub = build(button.subItems, level + 1);
  sub.owner = button;
  button.setAttribute('aria-expanded', 'true');
  sub.classList.add('sub');
  document.body.append(sub);
  open.nodes.push(sub);
  const box = button.getBoundingClientRect();
  const right = box.right + 4 + sub.offsetWidth < window.innerWidth;
  place(sub, right ? box.right + 4 : box.left - sub.offsetWidth - 4, box.top - 5);
  return sub;
}

function keys(event, menu, level) {
  const items = focusables(menu);
  const at = items.indexOf(document.activeElement);
  const move = (step) => items[(at + step + items.length) % items.length]?.focus();
  if (event.key === 'ArrowDown') move(1);
  else if (event.key === 'ArrowUp') move(-1);
  else if (event.key === 'Home') items[0]?.focus();
  else if (event.key === 'End') items.at(-1)?.focus();
  else if (event.key === 'ArrowRight' && document.activeElement?.getAttribute('aria-haspopup')) {
    focusables(openSub(document.activeElement))[0]?.focus();
  } else if ((event.key === 'ArrowLeft' || event.key === 'Escape') && level > 0) {
    const owner = menu.owner;
    closeSub(level - 1);
    owner.focus();
  } else if (event.key === 'Escape' || event.key === 'Tab') closeMenu();
  else return;
  event.preventDefault();
  event.stopPropagation();
}

// `items`: { label, mono?, action?, submenu?, danger?, disabled? } or 'sep'. `returnTo` gets the focus back.
export function openMenu({ x, y, items, returnTo, byKeyboard = false, label = tr('Acciones') }) {
  closeMenu({ restore: false });
  const menu = build(items, 0);
  menu.setAttribute('aria-label', label);
  document.body.append(menu);
  open = { nodes: [menu], returnTo };
  place(menu, x, y);
  document.addEventListener('pointerdown', outside, true);
  // A mouse opens it without moving the focus ring onto the first item.
  focusables(menu)[0]?.focus({ focusVisible: byKeyboard });
}
