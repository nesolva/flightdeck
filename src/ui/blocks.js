// What each block draws, by the name it has in the server's list (index/pages.mjs). A block gives its nodes, or null when
// it has nothing to say: its place then closes up. What the user adds as a plugin is drawn in a frame by pages.js.
import { ago, el, icon, joinDot, plural } from './dom.js';
import { deck, sessionHref, sessionTarget } from './deck.js';
import { matches } from './filters.js';
import { markdown } from './markdown.js';
import { eventLine } from './plans.js';
import { gallery, strip } from './results.js';
import { boardParts, hrefs, needsPanel, questionRows, quietRows, sessionFacets, stillWhy } from './screens.js';
import { about, allSessions, doing, projectDot, sessionRank, stateMark, steps, toolMark, waitsOnYou } from './work.js';

const title = (text, n = null, more = null) => el('div.bhead', el('h2', text, n === null ? null : el('span.n', String(n))), more);
const AGENTS = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor' };
const list = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} y ${names.at(-1)}` : names[0]);

// The state of everything in one sentence: what someone who opens the app for five seconds came for.
function summary({ board, view }) {
  const working = allSessions(board).filter((s) => s.state === 'working');
  const { needs, cards } = boardParts(board, view);
  const names = [...new Set(working.map((s) => AGENTS[s.tool] ?? s.tool))];
  const first = working.length ? `${list(names)} ${names.length > 1 ? 'están' : 'está'} trabajando${working.length > names.length ? ` en ${working.length} cosas` : ''}.` : 'Nadie está trabajando ahora.';
  const second = needs.length ? el('a', { href: '#te-esperan', onclick: (event) => {
    event.preventDefault();
    document.querySelector('.needs a.t')?.focus();
    document.querySelector('.needs')?.scrollIntoView({ block: 'center' });
  } }, `${needs.length === 1 ? 'Una cosa te espera' : `${needs.length} cosas te esperan`}.`) : 'Nada te espera.';
  const flying = board.cards.filter((c) => c.own && c.autopilot && c.state !== 'done').length;
  const said = [
    cards.flying.length ? plural(cards.flying.length, 'roadmap en marcha', 'roadmaps en marcha') : null,
    cards.still.length ? `${cards.still.length} sin movimiento` : null,
    flying ? `${plural(flying, 'avanza solo', 'avanzan solos')}` : null,
  ].filter(Boolean);
  return el('div.hero', el('h1', first, ' ', el('span', { class: needs.length ? 'calls' : 'calm' }, second)), said.length ? el('p.muted', said.join(' · ')) : null);
}

function agents({ board, view, options }) {
  const all = allSessions(board).filter((s) => !view.hidden.has(s.id) && matches(sessionFacets(s), view.filters, view.search) && (!view.focus || board.pins.some((p) => p.id === s.id)));
  const shown = all.filter((s) => s.state === 'working' || (options.idle && s.state !== 'ended')).sort((a, b) => sessionRank(a) - sessionRank(b) || String(b.lastEvent).localeCompare(String(a.lastEvent)));
  if (!shown.length) return null;
  return [title('Trabajando ahora', shown.length), el('div.panel.flights', shown.map((s) => {
    const { now, also, next, done, total } = doing(s);
    const results = options.results === false ? [] : (board.results ?? []).filter((r) => (s.taskId ? r.task === s.taskId : s.roadmapId && r.roadmap === s.roadmapId));
    const row = el('div.flight', { 'data-href': sessionHref(s), class: waitsOnYou(s) ? 'you' : s.state },
      el('div.who', el('span.proj', projectDot(s.project), s.project ?? s.repo), el('span.muted', about(s)[0] ?? (s.repo !== s.project ? s.repo : null) ?? ''), toolMark(s.tool)),
      el('div.saying', el('a.now', { href: sessionHref(s), 'data-nav': '', 'data-key': `session:${s.id}` }, now), also ? el('p.also', also) : null, next ? el('p.next', el('span', 'Después'), next) : null),
      el('div.tail', stateMark(s), el('span.muted', ago(s.since, view.now)), steps(done, total)),
      strip(results, 1) ?? el('span.nostrip'));
    row.menuTarget = sessionTarget(s, board);
    return row;
  }))];
}

function needs({ board, view, options }) {
  const { needs: items, questions } = boardParts(board, view);
  const asks = questionRows(questions, board);
  if (!items.length && !asks && (view.searching || view.focus)) return null;
  return [title('Te esperan', items.length || null), items.length ? needsPanel(items, board, view.now, view, options.limit) : el('div.panel.allclear', icon('check', 18), el('span', 'Nada te espera. Seguí con lo tuyo.')), asks];
}

function next({ board, view, options }) {
  const rows = board.cards.filter((c) => c.state !== 'done' && c.state !== 'replaced' && !c.snoozed && !view.hidden.has(c.id)).flatMap((c) => (c.upNext ?? []).map((task) => ({ c, task })))
    .filter(({ c, task }) => matches({ tools: [], project: c.project, repos: c.repos, states: ['sin-empezar'], text: joinDot(task.title, c.title, c.project) }, view.filters, view.search) && (!view.focus || c.pinned));
  if (!rows.length) return null;
  // One of each roadmap first, then the second ones.
  const turn = new Map();
  const order = rows.map((row) => ({ ...row, turn: turn.set(row.c.id, (turn.get(row.c.id) ?? -1) + 1).get(row.c.id) })).sort((a, b) => a.turn - b.turn || (b.task.after !== null) - (a.task.after !== null));
  return [title('Qué sigue'), el('div.panel.nexts', order.slice(0, options.limit).map(({ c, task }) =>
    el('a.nextrow', { href: hrefs.task(task.id), 'data-nav': '', 'data-key': `next:${task.id}` }, projectDot(c.project),
      el('div.what', el('span.t', task.title), el('span.m', joinDot(task.after ? `cuando termine ${task.after}` : null, c.title))), c.autopilot ? el('span.auto', { title: 'Avanza solo' }, icon('play', 12)) : null)))];
}

function stuck({ board, view }) {
  const { cards } = boardParts(board, view);
  const blocked = (board.tasks ?? []).filter((t) => t.status === 'blocked' && !t.snoozed && !view.hidden.has(t.id) && matches({ tools: [], project: t.project, repos: [t.repo], states: ['sin-movimiento'], text: joinDot(t.title, t.roadmapTitle) }, view.filters, view.search) && (!view.focus || t.pinned));
  if (!cards.still.length && !blocked.length) return null;
  return [title('Parado', cards.still.length + blocked.length), el('div.panel.quiet',
    blocked.map((t) => el('a.qrow.road.still', { href: hrefs.task(t.id), 'data-nav': '', 'data-key': `stuck:${t.id}` }, el('span.name', el('span', t.title)), el('span.at', t.roadmapTitle), el('span.say', t.question ?? t.note ?? 'Bloqueada'))),
    quietRows(cards.still, (c) => stillWhy(c, view.now), { key: 'stuck', kind: 'still' }))];
}

const KIND_GROUPS = { document: ['document', 'page', 'text', 'link', 'file'] };
function results({ board, view, options }) {
  const kinds = options.kind === 'any' ? null : KIND_GROUPS[options.kind] ?? [options.kind];
  const project = (options.project ?? '').trim().toLowerCase();
  const found = (board.results ?? []).filter((r) => (!kinds || kinds.includes(r.kind)) && (!project || String(r.project).toLowerCase() === project)
    && matches({ tools: [r.tool].filter(Boolean), project: r.project, repos: [], states: [], text: joinDot(r.name, r.taskTitle, r.roadmapTitle, r.note) }, view.filters, view.search));
  if (!found.length) return null;
  return [title('Resultados', found.length), gallery(found.slice(0, options.limit), view.now)];
}

function activity({ board, view, options }) {
  const events = (board.events ?? []).filter((e) => matches({ tools: [e.actor], project: e.project, repos: [], states: [], text: joinDot(e.text, e.taskTitle, e.roadmapTitle) }, view.filters, view.search));
  if (!events.length) return null;
  return [title('Actividad'), el('div.panel.log', events.slice(0, options.limit).map((e) => eventLine(e, view.now, { where: true })))];
}

export const RENDER = {
  summary, agents, needs, next, stuck, results, activity, deck,
  note: ({ options }) => (options.text.trim() ? el('div.panel.md.notebox', markdown(options.text)) : null),
};
// What a block without anything to show says while the page is being arranged.
export const WHEN_EMPTY = {
  agents: 'Acá va a aparecer cada agente que esté trabajando.', next: 'Acá van las próximas tareas.', stuck: 'Nada parado ahora.', results: 'Acá van las imágenes, videos y modelos que hagan tus agentes.',
  activity: 'Acá va lo que pasa en tus roadmaps.', note: 'Una nota tuya: escribila en sus opciones.', needs: 'Nada te espera.',
};
