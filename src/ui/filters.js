// Filters by agent, project, repo and status. The popover, the chips and the search box
// share one state, and search takes the same tokens: agente:cursor proyecto:acme repo:acme-api estado:trabajando.
import { TOOLS, el } from './dom.js';
import { tr } from './words.js';

export const STATES = { espera: tr('Te espera'), trabajando: tr('Trabajando'), 'sin-movimiento': tr('Sin movimiento'), 'sin-empezar': tr('Sin empezar') };
// A name a status had before: a saved filter or a typed search that uses it still works.
const RENAMED = { trancado: 'sin-movimiento', waiting: 'espera', working: 'trabajando', 'not-moving': 'sin-movimiento', 'not-started': 'sin-empezar' };
const stateName = (value) => RENAMED[value] ?? value;
const KEY = 'fdeck.filters';
// A search written in either language works in both: the values stay the Spanish ones.
const TOKENS = { agente: 'tools', agent: 'tools', proyecto: 'projects', project: 'projects', repo: 'repos', estado: 'states', status: 'states' };
const GROUP_ROWS = 6;

export function loadFilters() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { tools: new Set(saved.tools), projects: new Set(saved.projects), repos: new Set(saved.repos), states: new Set((saved.states ?? []).map(stateName)) };
  } catch {
    return { tools: new Set(), projects: new Set(), repos: new Set(), states: new Set() };
  }
}

export function saveFilters(filters) {
  const plain = Object.fromEntries(Object.entries(filters).map(([k, v]) => [k, [...v]]));
  localStorage.setItem(KEY, JSON.stringify(plain));
}

export const activeCount = (filters) => Object.values(filters).reduce((n, set) => n + (set.size ? 1 : 0), 0);

// The search box: tokens become filters for this search only; the rest is text to find.
export function parseSearch(text) {
  const extra = { tools: new Set(), projects: new Set(), repos: new Set(), states: new Set() };
  const words = [];
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    const m = /^(agente|agent|proyecto|project|repo|estado|status):(.+)$/i.exec(word);
    if (!m) words.push(word.toLowerCase());
    else {
      const group = TOKENS[m[1].toLowerCase()];
      let value = m[2].toLowerCase();
      if (group === 'tools') value = Object.keys(TOOLS).find((t) => t.startsWith(value) || TOOLS[t].toLowerCase().startsWith(value)) ?? value;
      if (group === 'states') value = stateName(value);
      extra[group].add(value);
    }
  }
  return { extra, words };
}

// `facets`: { tools: [], project, repos: [], states: [], text } of one row or card.
export function matches(facets, filters, search) {
  const any = (set, values) => !set.size || values.some((v) => set.has(v) || set.has(String(v).toLowerCase()));
  for (const source of [filters, search.extra]) {
    if (!any(source.tools, facets.tools)) return false;
    if (!any(source.projects, [facets.project])) return false;
    if (!any(source.repos, facets.repos)) return false;
    if (!any(source.states, facets.states)) return false;
  }
  const text = facets.text.toLowerCase();
  return search.words.every((w) => text.includes(w));
}

function count(entities, pick) {
  const counts = new Map();
  for (const facets of entities) for (const value of new Set(pick(facets))) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

let pop = null;

export function closeFilters() {
  if (!pop) return false;
  pop.node.remove();
  pop.anchor.removeAttribute('data-open');
  pop.anchor.setAttribute('aria-expanded', 'false');
  document.removeEventListener('pointerdown', pop.outside, true);
  const { anchor } = pop;
  pop = null;
  anchor.focus({ preventScroll: true });
  return true;
}

export const filtersOpen = () => Boolean(pop);

// The popover under its button. `entities`: the facets of everything on the board, for the counts.
export function openFilters(anchor, entities, filters, onChange) {
  if (pop) return closeFilters();
  const more = { projects: false };
  const node = el('div.pop', { role: 'dialog', 'aria-label': tr('Filtros') });
  const toggle = (group, value) => {
    const set = filters[group];
    if (set.has(value)) set.delete(value);
    else set.add(value);
    onChange();
    draw();
  };
  const option = (group, value, label, n) =>
    el('button.opt', { type: 'button', 'aria-pressed': String(filters[group].has(value)), onclick: () => toggle(group, value) },
      el('span.ck', { 'aria-hidden': 'true' }), el('span', label), el('span.n', String(n ?? 0)));
  function draw() {
    const tools = count(entities, (f) => f.tools);
    const projects = count(entities, (f) => [f.project]);
    const states = count(entities, (f) => f.states);
    const projectList = [...projects.keys()].filter(Boolean).sort((a, b) => projects.get(b) - projects.get(a) || a.localeCompare(b));
    // A chosen project stays visible even past the first rows.
    const shown = more.projects ? projectList : projectList.filter((p, i) => i < GROUP_ROWS || filters.projects.has(p));
    node.replaceChildren(...[
      el('div.grp', tr('Agente')),
      Object.entries(TOOLS).map(([tool, label]) => option('tools', tool, label, tools.get(tool))),
      el('hr'),
      el('div.grp', tr('Proyecto')),
      shown.map((p) => option('projects', p, p, projects.get(p))),
      shown.length < projectList.length
        ? el('button.opt.more', { type: 'button', onclick: () => { more.projects = true; draw(); } },
          el('span'), el('span.muted', tr`${projectList.length - shown.length} más…`), el('span'))
        : null,
      el('hr'),
      el('div.grp', tr('Estado')),
      Object.entries(STATES).map(([state, label]) => option('states', state, label, states.get(state))),
      el('hr'),
      el('div.foot', el('span.hint', tr('También en Buscar: '), el('span.mono', tr('agente:cursor'))),
        el('button.textbtn', { type: 'button', onclick: () => { Object.values(filters).forEach((s) => s.clear()); onChange(); draw(); } }, tr('Limpiar'))),
    ].flat(Infinity).filter(Boolean));
  }
  draw();
  document.body.append(node);
  const box = anchor.getBoundingClientRect();
  node.style.top = `${box.bottom + 8}px`;
  node.style.left = `${Math.max(8, Math.min(box.right - node.offsetWidth, window.innerWidth - node.offsetWidth - 8))}px`;
  const outside = (event) => {
    if (!node.contains(event.target) && !anchor.contains(event.target)) closeFilters();
  };
  document.addEventListener('pointerdown', outside, true);
  node.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeFilters();
    }
  });
  anchor.setAttribute('data-open', '');
  anchor.setAttribute('aria-expanded', 'true');
  pop = { node, anchor, outside };
  node.querySelector('button')?.focus();
  return true;
}
