// The side bar: the user's pages, their projects, and at its foot the new version when there is one, and the settings.
import { accountRow } from './account.js';
import { el, icon, iconButton, postJson } from './dom.js';
import { pageHref, pageMenu, pageName } from './pages.js';
import { allSessions, projectDot } from './work.js';
import { tr } from './words.js';

const PROJECTS = 10;

function projectsOf(board) {
  const found = new Map();
  const at = (name) => name && (found.get(name) ?? found.set(name, { name, working: 0, waits: 0, last: '' }).get(name));
  const seen = (project, when) => {
    const each = at(project);
    if (each && String(when) > each.last) each.last = String(when);
    return each;
  };
  for (const card of board.cards) if (!['done', 'replaced'].includes(card.state)) seen(card.project, card.updatedAt);
  for (const session of allSessions(board)) {
    const each = seen(session.project ?? session.repo, session.lastEvent ?? session.since);
    if (each && session.state === 'working') each.working += 1;
  }
  for (const item of board.needsYou) if (item.project && at(item.project)) at(item.project).waits += 1;
  return [...found.values()].sort((a, b) => b.waits - a.waits || b.working - a.working || b.last.localeCompare(a.last));
}

// ---- the new version ----

let applying = false;
let failed = null;
export async function applyUpdate(view) {
  if (applying) return;
  applying = true;
  failed = null;
  view.redraw();
  try {
    const done = await postJson('/api/update', { action: 'apply' });
    if (done.ok) {
      // The page loads itself again when the new version answers (`hello`). A process that cannot start itself again is said.
      if (!done.restarting) {
        applying = false;
        view.tell(tr('Actualizado. Cerrá y volvé a abrir Flightdeck para usar la versión nueva.'));
      }
      return;
    }
    failed = done.error;
  } catch (error) {
    failed = error.say ?? tr('No se pudo actualizar.');
  }
  applying = false;
  view.redraw();
  view.refresh();
}
export const updateStamp = () => [applying, failed];

export function updateCard(view) {
  const { update } = view.board;
  if (!update) return null;
  if (applying || update.updating) return el('div.newver', { role: 'status' }, el('div.t', el('i.live', { 'aria-hidden': 'true' }), tr('Actualizando…')), el('p', tr('Se vuelve a abrir solo. No cierres nada.')));
  if (!update.available) return null;
  const error = failed ?? (update.last?.to === update.latest ? update.last?.error : null);
  return el('div.newver', { role: 'status' }, el('div.t', tr('Hay una versión nueva')), el('p', error ? tr`No se pudo actualizar sola: ${error}` : `Flightdeck ${update.latest}`),
    el('button.btn.primary', { type: 'button', 'data-key': 'update', onclick: () => applyUpdate(view) }, error ? tr('Probar de nuevo') : tr('Actualizar')),
    error ? el('button.btn', { type: 'button', 'data-key': 'updatecopy', onclick: () => view.copy(update.byHand) }, tr('Copiar el comando')) : null);
}

// ---- the bar ----

export function sidebar(view, here) {
  const { board } = view;
  const waits = board.needsYou.filter((item) => !view.hidden.has(item.session ?? item.task ?? item.roadmap)).length;
  const pages = board.pages.filter((page) => !page.hidden || page.id === here.page);
  const projects = projectsOf(board);
  const account = here.kind === 'settings' && here.id === 'cuenta';
  const settings = here.kind === 'settings' && !account;
  return [
    el('a.brand', { href: '#/' }, el('img', { src: '/icons/favicon.svg', width: 22, height: 22, alt: '' }), 'Flightdeck'),
    el('button.newroad', { type: 'button', 'data-key': 'newroadmap', onclick: () => view.newRoadmap() }, icon('plus', 16), tr('Nuevo roadmap')),
    el('nav', { 'aria-label': tr('Páginas') }, pages.map((page, i) => {
      const link = el('a.navrow', { href: pageHref(page, board.pages), 'aria-current': here.page === page.id ? 'page' : null, 'data-key': `page:${page.id}` }, icon(page.icon), el('span', pageName(page)),
        i === 0 && waits ? el('span.count', { 'aria-label': waits === 1 ? tr('1 te espera') : tr`${waits} te esperan` }, String(waits)) : null);
      link.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        pageMenu(page, view, { x: event.clientX, y: event.clientY });
      });
      return link;
    }), el('button.navrow.quietrow', { type: 'button', 'data-key': 'newpage', onclick: () => view.newPage() }, icon('plus'), el('span', tr('Nueva página')))),
    projects.length ? el('nav.projects', { 'aria-label': tr('Proyectos') }, el('h2', tr('Proyectos')), projects.slice(0, PROJECTS).map((each) => el('a.navrow', { href: `#/p/${encodeURIComponent(each.name)}`, 'aria-current': here.kind === 'project' && here.id === each.name ? 'page' : null, 'data-key': `project:${each.name}` },
      projectDot(each.name), el('span', each.name), each.waits ? el('span.count.soft', String(each.waits)) : each.working ? el('i.live', { title: tr('Hay un agente trabajando') }) : null))) : null,
    el('div.sidefoot', updateCard(view), el('nav', { 'aria-label': tr('Más') }, el('a.navrow', { href: '#/compartir', 'aria-current': here.kind === 'recap' ? 'page' : null, 'data-key': 'recap' }, icon('share'), el('span', tr('Compartir mi semana'))), accountRow(view, account), el('a.navrow', { href: '#/ajustes/general', 'aria-current': settings ? 'page' : null, 'aria-label': tr('Ajustes'), title: tr('Ajustes (⌘,)'), 'data-key': 'settings' }, icon('gear'), el('span', tr('Ajustes'))))),
  ];
}
export const menuButton = (toggle) => iconButton('menu', tr('Menú'), toggle, { class: 'burger', 'aria-expanded': 'false' });
