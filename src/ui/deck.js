// The board of cards: sessions, tasks or roadmaps, grouped, laid out and sorted as its options say. The options are on
// the board itself, one click each, and stay with the page.
import { TASK_TONES, TASK_WORDS, TOOLS, age, ago, el, icon, joinDot } from './dom.js';
import { matches } from './filters.js';
import { inline } from './markdown.js';
import { cardFacets, closedSection, hrefs, openButton, answerButton, quietRows, restingSections, roadmapCard, sectionFor, sessionFacets, stillWhy } from './screens.js';
import { strip } from './results.js';
import { TASK_STATES, about, allSessions, doing, projectDot, sessionRank, stateMark, steps, taskState, toolMark, waitsOnYou } from './work.js';
import { tr } from './words.js';

const SESSION_GROUPS = { you: tr('Te esperan'), working: tr('Trabajando'), waiting: tr('En pausa'), silent: tr('Sin señales') };
const ROADMAP_GROUPS = { flying: tr('En vuelo'), still: tr('Sin movimiento'), unstarted: tr('Sin empezar'), closed: tr('Terminados') };
const sessionGroup = (s) => (waitsOnYou(s) ? 'you' : s.state === 'working' ? 'working' : s.state === 'silent' ? 'silent' : 'waiting');

const resultsOf = (board, { task, roadmap }) => (board.results ?? []).filter((r) => (task ? r.task === task : r.roadmap === roadmap));
const resumeOf = (session) => ({ claude: `claude --resume ${session.sessionId}`, codex: `codex resume ${session.sessionId}` })[session.tool] ?? null;

// What a session's menu and buttons act on.
export function sessionTarget(session, board) {
  const where = joinDot(about(session)) || session.title || session.repo;
  return {
    id: session.id, pinned: board.pins.some((p) => p.id === session.id), open: session.openable ? session.id : null,
    answer: session.answerable ? { session: session.id, where, group: session.project, seed: session.id, keys: [`answer:${session.id}`, `session:${session.id}`] } : null,
    task: session.taskId, roadmap: session.roadmapId, copy: session.roadmap && session.task ? `fdeck show ${session.roadmap}:${session.task}` : null, resume: resumeOf(session),
  };
}
export const sessionHref = (session) => (session.taskId ? hrefs.task(session.taskId) : session.roadmapId ? hrefs.roadmap(session.roadmapId) : hrefs.project(session.project ?? session.repo));

export function sessionActions(session, target, view, { primary = true } = {}) {
  if (!waitsOnYou(session)) return null;
  const buttons = [
    target.answer ? answerButton(target.answer, view, { primary }) : null,
    target.open ? openButton(target.open, view, { primary: primary && !target.answer, key: `open:${session.id}` }) : null,
    !target.answer && !target.open && target.resume ? el('button.btn', { type: 'button', onclick: () => view.copy(target.resume), title: target.resume }, icon('copy', 14), tr('Copiar para retomar')) : null,
  ].filter(Boolean);
  return buttons.length ? el('div.acts2', buttons) : null;
}

function sessionCard(session, board, view, options) {
  const { now, also, next, done, total } = doing(session);
  const target = sessionTarget(session, board);
  const on = about(session);
  const node = el('article.work', { 'data-href': sessionHref(session), class: waitsOnYou(session) ? 'you' : session.state },
    el('header', stateMark(session), el('span.muted', age(session.since, view.now))),
    el('a.now', { href: sessionHref(session), 'data-nav': '', 'data-key': `session:${session.id}` }, now),
    options.activity !== false && also ? el('p.also', also) : null,
    options.activity !== false && next ? el('p.next', el('span', tr('Después')), next) : null,
    options.activity !== false ? steps(done, total) : null,
    options.results !== false ? strip(resultsOf(board, { task: session.taskId, roadmap: session.roadmapId }), 4) : null,
    sessionActions(session, target, view),
    el('footer', projectDot(session.project), el('span.where', joinDot(session.project !== session.repo ? session.project : null, session.repo, on[0])), toolMark(session.tool)));
  node.menuTarget = target;
  return node;
}

function sessionRow(session, board, view, options) {
  const { now, next, done, total } = doing(session);
  const target = sessionTarget(session, board);
  const row = el('div.wrow', { 'data-href': sessionHref(session) },
    stateMark(session),
    el('div.what', el('a.t', { href: sessionHref(session), 'data-nav': '', 'data-key': `session:${session.id}` }, now),
      el('div.m', joinDot(session.repo, about(session)[0], options.activity !== false && next ? tr`después: ${next}` : null))),
    options.results !== false ? strip(resultsOf(board, { task: session.taskId, roadmap: session.roadmapId }), 2) ?? el('span') : null,
    options.activity !== false ? steps(done, total) ?? el('span') : null, toolMark(session.tool), el('span.age', age(session.since, view.now)));
  row.menuTarget = target;
  return row;
}

const taskTarget = (task) => ({
  id: task.id.includes('.row-') ? null : task.id, pinned: task.pinned, task: task.id, roadmap: task.roadmap, copy: task.tid ? `fdeck show ${task.ref}:${task.tid}` : null,
});
function taskCard(task, board, view, options, { word = true } = {}) {
  const session = task.sessions[0];
  const running = session ? doing(session) : null;
  const said = task.question ?? (session?.state === 'working' ? running.now !== task.title ? running.now : running.also : task.note);
  const node = el('article.work.task', { 'data-href': hrefs.task(task.id), class: taskState(task) === 'waits' ? 'you' : taskState(task) },
    word ? el('header', session?.state === 'working' ? stateMark(session) : el('span.mark', { class: TASK_TONES[task.status] ?? 'st-todo' }, el('i', { 'aria-hidden': 'true' }), TASK_WORDS[task.status] ?? task.status)) : null,
    el('a.now', { href: hrefs.task(task.id), 'data-nav': '', 'data-key': `task:${task.id}` }, inline(task.title || task.tid)),
    said ? el('p.also', inline(said)) : null,
    options.activity !== false && running ? steps(running.done, running.total) : null,
    options.results !== false ? strip(resultsOf(board, { task: task.id }), 4) : null,
    el('footer', projectDot(task.project), el('span.where', joinDot(task.tid, task.roadmapTitle)), session ? toolMark(session.tool) : null));
  node.menuTarget = taskTarget(task);
  return node;
}

function taskRow(task, board, view, options) {
  const session = task.sessions[0];
  const row = el('div.wrow', { 'data-href': hrefs.task(task.id) },
    el('span.mark', { class: TASK_TONES[task.status] ?? 'st-todo' }, el('i', { 'aria-hidden': 'true' }), TASK_WORDS[task.status] ?? task.status),
    el('div.what', el('a.t', { href: hrefs.task(task.id), 'data-nav': '', 'data-key': `task:${task.id}` }, inline(task.title || task.tid)), el('div.m', joinDot(task.tid, task.roadmapTitle, task.question ?? task.note))),
    options.results !== false ? strip(resultsOf(board, { task: task.id }), 2) ?? el('span') : null,
    options.activity !== false ? el('span') : null, session ? toolMark(session.tool) : el('span'), el('span.age', age(task.updatedAt, view.now)));
  row.menuTarget = taskTarget(task);
  return row;
}

export const taskFacets = (task) => ({
  tools: task.sessions.map((s) => s.tool), project: task.project, repos: [task.repo].filter(Boolean),
  states: { waits: ['espera'], going: ['trabajando'], todo: ['sin-empezar'], done: [] }[taskState(task)],
  text: joinDot(task.tid, task.title, task.roadmapTitle, task.project, task.ref),
});

// ---- the items of a board: what is in it, and what each is grouped and sorted by ----

const FROM = {
  sessions(board, view, include) {
    const pinned = (s) => board.pins.some((p) => p.id === s.id);
    return allSessions(board).filter((s) => include !== 'active' || waitsOnYou(s) || s.state === 'working').map((s) => ({
      it: s, key: s.id, facets: sessionFacets(s), pinned: pinned(s), rank: sessionRank(s), at: s.lastEvent ?? s.since, name: doing(s).now, tools: [s.tool],
      project: s.project, repo: s.repo, roadmap: s.roadmapTitle, state: sessionGroup(s),
    }));
  },
  tasks(board, view, include) {
    const wanted = { active: ['waits', 'going'], open: ['waits', 'going', 'todo'], all: ['waits', 'going', 'todo', 'done'] }[include];
    return (board.tasks ?? []).filter((t) => wanted.includes(taskState(t))).map((t) => ({
      it: t, key: t.id, facets: taskFacets(t), pinned: t.pinned, rank: { waits: 1, going: 2, todo: 3, done: 4 }[taskState(t)], at: t.updatedAt, name: t.title, tools: t.sessions.map((s) => s.tool),
      project: t.project, repo: t.repo, roadmap: t.roadmapTitle, state: taskState(t), snoozed: t.snoozed,
    }));
  },
  roadmaps(board, view, include) {
    return board.cards.map((c) => ({ c, where: sectionFor(c, board.staleDays, view.now) })).filter(({ c, where }) => where && (where === 'closed' || !c.snoozed) && (include === 'all' || (include === 'open' ? where !== 'closed' : where === 'flying'))).map(({ c, where }) => ({
      it: c, key: c.id, facets: cardFacets(c), pinned: c.pinned, rank: c.needsYou ? 0 : { flying: 1, still: 2, unstarted: 3, closed: 4 }[where], at: c.updatedAt, name: c.title, tools: c.sessions.map((s) => s.tool),
      project: c.project, repo: c.repo, roadmap: c.title, state: where,
    }));
  },
};
const STATE_NAMES = { sessions: SESSION_GROUPS, tasks: TASK_STATES, roadmaps: ROADMAP_GROUPS };

function itemsOf(board, view, options, include = options.include) {
  const project = (options.project ?? '').trim().toLowerCase();
  const items = FROM[options.show](board, view, include).filter((item) => !view.hidden.has(item.key) && !item.snoozed && (!view.focus || item.pinned) &&
    (options.agent === 'any' || item.tools.includes(options.agent)) && (!project || String(item.project).toLowerCase() === project) && matches(item.facets, view.filters, view.search));
  const by = { attention: (a, b) => a.rank - b.rank, recent: () => 0, name: (a, b) => a.name.localeCompare(b.name) }[options.sort];
  // Roadmaps come from the server in the order of the board, which already says what matters first.
  return options.sort === 'attention' && options.show === 'roadmaps' ? items : items.sort((a, b) => by(a, b) || String(b.at).localeCompare(String(a.at)));
}

function groupsOf(items, options) {
  if (options.group === 'none') return [{ key: 'all', name: null, items }];
  if (options.group === 'state') return Object.entries(STATE_NAMES[options.show]).map(([key, name]) => ({ key, name, items: items.filter((item) => item.state === key) }));
  const of = { project: (i) => i.project, roadmap: (i) => i.roadmap, repo: (i) => i.repo, agent: (i) => TOOLS[i.tools[0]] }[options.group];
  const none = { project: tr('Sin proyecto'), roadmap: tr('Sin roadmap'), repo: tr('Sin repo'), agent: tr('Sin agente') }[options.group];
  const groups = Map.groupBy(items, (item) => of(item) ?? none);
  // The loose ones last.
  return [...groups].map(([name, list]) => ({ key: name, name, items: list, dot: options.group === 'project' && name !== none ? name : null, project: options.group === 'project' ? name : null, loose: name === none }))
    .sort((a, b) => a.loose - b.loose);
}

// ---- drawing ----

const CARD = { sessions: sessionCard, tasks: taskCard, roadmaps: (card, board, view, options) => roadmapCard(card, view, { more: roadmapMore(card, board, options) }) };
const ROW = { sessions: sessionRow, tasks: taskRow };

function roadmapMore(card, board, options) {
  const next = options.activity !== false && card.upNext?.[0] && card.state !== 'done' ? el('p.next', el('span', tr('Después')), card.upNext[0].title) : null;
  return [next, options.results !== false ? strip(resultsOf(board, { roadmap: card.id }), 4) : null];
}

const rows = (items, board, view, options) => (options.show === 'roadmaps'
  ? el('div.quiet', quietRows(items.map((i) => i.it), (c) => (c.state === 'stuck' || c.state === 'unparsed' ? stillWhy(c, view.now) : joinDot(c.total ? tr`${c.merged} de ${c.total}` : null, ago(c.updatedAt, view.now)))))
  : el('div.panel.wrows', { class: [options.results === false ? 'nores' : null, options.activity === false ? 'noact' : null].filter(Boolean).join(' ') || null }, items.map((i) => ROW[options.show](i.it, board, view, options))));
const cards = (items, board, view, options) => el(options.show === 'roadmaps' ? 'div.cards' : 'div.works', items.map((i) => CARD[options.show](i.it, board, view, options)));

const heading = (group) => el('h2', group.dot ? projectDot(group.dot) : null, group.name, el('span.n', String(group.items.length)));

const WORDS = { sessions: [tr('No hay agentes trabajando ahora'), tr('Cuando Claude o Codex empiecen algo, aparece acá solo.')], tasks: [tr('No hay tareas para mostrar'), tr('Se crean solas cuando tu agente arma un roadmap, o podés crear uno vos.')], roadmaps: [tr('Todavía no hay roadmaps'), tr('Pedile a Claude que arme uno, o creá el primero vos.')] };

function draw(board, view, options) {
  const items = itemsOf(board, view, options);
  if (!items.length) {
    const [title, words] = WORDS[options.show];
    const more = options.include === 'active' ? itemsOf(board, view, options, 'all').length : 0;
    return el('div.nothing-here', el('p.t', title), el('p.muted', more ? tr`Hay ${more} que no se mueven ahora: elegí «Lo abierto» para verlos.` : words));
  }
  const groups = groupsOf(items, options);
  // Roadmaps by state, in cards: those that move are cards, the rest are lines that say why they do not.
  if (options.show === 'roadmaps' && options.group === 'state' && options.layout === 'cards') {
    const by = Object.fromEntries(groups.map((group) => [group.key, group.items.map((i) => i.it)]));
    return [by.flying.length ? el('section', heading(groups[0]), cards(groups[0].items, board, view, options)) : null, restingSections(by, view.now), closedSection(by, view.now)];
  }
  if (options.layout === 'columns') {
    const shown = options.group === 'state' ? groups.filter((group) => group.items.length || !(group.key === 'silent' || group.key === 'closed' || (group.key === 'done' && options.include !== 'all') || (group.key === 'todo' && options.include === 'active'))) : groups;
    return el('div.columns', { tabindex: '-1' }, shown.map((group) => el('section.column', group.name ? heading(group) : null,
      group.items.slice(0, 60).map((i) => CARD[options.show](i.it, board, view, options, { word: options.group !== 'state' })),
      group.items.length > 60 ? el('p.muted', tr`y ${group.items.length - 60} más`) : null, !group.items.length ? el('p.muted.void', tr('Nada acá')) : null)));
  }
  const put = options.layout === 'list' ? rows : cards;
  const drawn = groups.filter((group) => group.items.length).map((group) => (group.name ? el('section', { 'data-n': options.layout === 'cards' ? String(Math.min(3, group.items.length)) : null }, heading(group), put(group.items, board, view, options)) : el('div', put(group.items, board, view, options))));
  return options.layout === 'cards' && options.group !== 'none' ? el('div.groups', drawn) : drawn;
}

// The options as controls: `change(patch)` saves them with the page.
function toolbar(board, options, definitions, change) {
  const choice = (key, name, said = false) => el('label.pickone', said ? el('span', name) : null, el('select', { 'data-key': `deck:${key}`, 'aria-label': said ? null : name, onchange: (event) => change({ [key]: event.target.value }) },
    Object.entries(definitions[key].choices).map(([value, label]) => el('option', { value, selected: options[key] === value }, label))));
  const agents = new Set(allSessions(board).map((session) => session.tool)).size;
  const flag = (key, name) => el('button.flag', { type: 'button', 'aria-pressed': String(options[key]), 'data-key': `deck:${key}`, onclick: () => change({ [key]: !options[key] }) }, name);
  return el('div.deckbar', { role: 'toolbar', 'aria-label': tr('Cómo se ve el tablero') },
    el('div.seg', { role: 'group', 'aria-label': tr('Qué mostrar') }, Object.entries(definitions.show.choices).map(([value, label]) =>
      el('button', { type: 'button', 'aria-pressed': String(options.show === value), 'data-key': `deck:show:${value}`, onclick: () => change({ show: value }) }, label))),
    choice('group', tr('Agrupar'), true), choice('include', tr('Incluir')), choice('layout', tr('Ver como')), choice('sort', tr('Orden')), agents > 1 || options.agent !== 'any' ? choice('agent', tr('Agente')) : null,
    el('div.flags', flag('results', tr('Resultados')), flag('activity', tr('Qué sigue'))));
}

export const deck = ({ board, view, options, definition, change }) => [definition ? toolbar(board, options, definition.options, change) : null, draw(board, view, options)];
