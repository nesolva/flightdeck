// The screens of one thing: a project, a repo, a roadmap and a task, and the rows and cards the blocks share with them.
// Each returns { title, back, center, right, band, body }; app.js puts them in the window.
import {
  DONE, NEED_WORDS, TASK_TONES, TASK_WORDS, TOOLS, age, ago, el, joinDot, plural, readAt, sessionWords, theme,
} from './dom.js';
import { hidePeek, peekAnswer } from './answer.js';
import { STATES, matches } from './filters.js';
import { glass } from './glass.js';
import { inline, markdown } from './markdown.js';
import { autopilotPanel, logPanel, questionPanel, roadmapTools, runsPanel, taskTools, toggleCriterion } from './plans.js';
import { gallery } from './results.js';
import { allSessions } from './work.js';
import { tr } from './words.js';

// ---- shared pieces ----

const enc = encodeURIComponent;
export const hrefs = {
  board: '#/',
  project: (name) => `#/p/${enc(name)}`,
  repo: (name) => `#/repo/${enc(name)}`,
  roadmap: (id, plan = false) => `#/r/${enc(id)}${plan ? '/plan' : ''}`,
  task: (id) => `#/t/${enc(id)}`,
};

const cardOf = (board, id) => board.cards.find((c) => c.id === id);
const taskRef = (ref, tid) => (ref && tid ? `${ref}:${tid}` : ref);

function segments(statuses, big = false) {
  return el(`div.segs${big ? '.big' : ''}`, { 'aria-hidden': 'true' }, statuses.map((s) =>
    el('i', { class: DONE.has(s) ? 'd' : s === 'in progress' ? 'p' : ['blocked', 'changes asked'].includes(s) ? 'b' : null })));
}

function section(title, count, ...content) {
  return el('section', el('h2', title, count === null ? null : el('span.n', String(count))), ...content);
}

// A task row that says less than its pull requests do. It reads after the row's own status: "Por hacer, pero…".
const CONFLICT_WORDS = { merged: tr('pero PR mergeado'), open: tr('pero PR abierto') };
const conflictMark = (conflict) => (CONFLICT_WORDS[conflict] ? el('span.conflict', CONFLICT_WORDS[conflict]) : null);

// Only an https URL is a link: anything else (a scheme like javascript:, a relative path) is shown, never followed.
const isHttps = (url) => typeof url === 'string' && url.startsWith('https://');

// What gh said of a pull request before it began to fail: shown with the time it was read, and used for nothing else.
function staleMark(pull, now) {
  const words = tr`PR #${pull.number} · dato de ${readAt(pull.asOf, now)}`;
  return isHttps(pull.url) ? el('a.stale', { href: pull.url, target: '_blank', rel: 'noopener noreferrer' }, words) : el('span.stale', words);
}

// The pull requests to show as of now: not the unread stand-in of one whose old data is shown instead.
const unlessStale = (pulls, stale) =>
  pulls.filter((p) => !(p.state === 'UNKNOWN' && stale.some((s) => s.number === p.number && s.repo === p.repo)));

// Asks for a session to be opened in the Claude app. While the request is out, clicks do nothing; the button keeps the
// focus, so it is marked busy rather than disabled.
export function openButton(id, view, { primary, key }) {
  const busy = view.opening.has(id);
  return el('button.btn.w.opens', {
    type: 'button', class: primary ? 'primary' : null, 'aria-disabled': busy ? 'true' : null, 'data-key': key,
    onclick: () => view.openSession(id),
  }, busy ? [el('fd-flap', { mode: 'loop', size: 14, label: '', theme: theme() === 'dark' ? 'oscuro' : 'claro' }), tr('Pidiendo')] : tr('Abrir sesión'));
}

// The next step of a plan kept locally, as a quiet button: it asks for a new Claude session with the command typed, and the
// user sends it. Said by its words ("Despachar T-02, T-03"), which are its accessible name too. Busy, it keeps the focus.
const STEP_VERBS = { dispatch: tr('Despachar'), integrate: tr('Integrar'), start: tr('Empezar'), resume: tr('Retomar') };
export function stepWords(next) {
  if (next.step === 'release') return tr('Publicar la release');
  const verb = STEP_VERBS[next.step];
  if (!verb || !Array.isArray(next.tasks)) return null;
  const many = next.tasks.length > 3;
  return many ? tr`${verb} ${next.tasks.length} tareas` : next.tasks.length ? `${verb} ${next.tasks.join(', ')}` : verb;
}

function stepButton(card, view) {
  const words = card.next?.step ? stepWords(card.next) : null;
  if (!words) return null;
  const busy = view.shipping.has(card.id);
  return el('button.btn.step', {
    type: 'button', 'aria-disabled': busy ? 'true' : null, 'data-key': `step:${card.id}`,
    // Inside a card that is a link: the click is the button's alone.
    onclick: (event) => {
      event.preventDefault();
      event.stopPropagation();
      view.shipStep(card.id, card.next.step);
    },
  }, words);
}

// Why there is no step to take, said once on the roadmap's own screen and never on its card.
const WHY_WORDS = {
  'plan-not-local': tr('Plan en git: el paso no se calcula'),
  'pulls-unknown': tr('PR sin leer: paso desconocido'),
  'ship-running': tr('Ya hay una sesión de gutix:ship en este paso'),
  path: tr('La ruta del plan tiene caracteres que no se pueden escribir'),
};
const stepWhy = (next) => (next && !next.step && WHY_WORDS[next.why] ? el('p.why.muted', WHY_WORDS[next.why]) : null);

// "Responder": opens the panel with the session's question. The hover and the focus only bring forward its first line.
export function answerButton(answer, view, { primary }) {
  const button = el('button.btn.w.answers', {
    type: 'button', class: primary ? 'primary' : null, 'data-key': answer.keys[0],
    onclick: () => {
      hidePeek();
      view.answerSession(answer);
    },
    onpointerenter: () => peekAnswer(answer.session, button),
    onfocus: () => peekAnswer(answer.session, button),
    onpointerleave: hidePeek,
    onblur: hidePeek,
  }, tr('Responder'));
  return button;
}

// What a needs-you item points at, for its row, its button and its menu.
function needTarget(item, board) {
  const card = item.roadmap ? cardOf(board, item.roadmap) : null;
  const session = item.session ? allSessions(board).find((s) => s.id === item.session) : null;
  const word = ['question', 'check', 'ready', 'gate'].includes(item.kind) ? item.kind : item.status;
  let title = item.title;
  if (item.kind === 'question' && item.count > 1) title = tr`${item.title} (${item.count} abiertas)`;
  if (item.kind === 'ready') title = joinDot(item.id, item.title);
  if (item.kind === 'check') title = tr`PR #${item.pr}: falla ${item.checks.join(', ')}`;
  if (item.kind === 'session' && !item.task) title = session?.title && !/^sesi[oó]n /i.test(session.title) ? session.title : session?.branch ? tr`Sesión suelta en ${session.branch}` : tr`Sesión suelta en ${item.title}`;
  else if (item.kind !== 'question' && item.kind !== 'ready' && item.id && !title.startsWith(item.id)) title = `${item.id} ${title}`;
  const where = joinDot(card?.title, item.kind === 'ready' || item.kind === 'check' ? (item.prUrl ? `PR #${item.pr}` : null) : null,
    session?.repo ?? card?.repo ?? item.project);
  const nav = item.task ? hrefs.task(item.task) : item.roadmap ? hrefs.roadmap(item.roadmap) : item.project ? hrefs.project(item.project) : null;
  const action = item.prUrl && (item.kind === 'ready' || item.kind === 'check')
    ? { label: tr('Ver PR'), href: item.prUrl, external: true }
    : item.task ? { label: tr('Ver tarea'), href: nav }
      : item.roadmap ? { label: tr('Ver roadmap'), href: nav }
        : { label: tr('Ver proyecto'), href: nav };
  // An older server says nothing of `openable`: the row is then what it always was.
  const open = item.openable ? item.session ?? item.task : null;
  // Likewise `answerable`: without it, nothing offers to answer.
  const answer = item.answerable && item.session
    ? { session: item.session, where: title, group: item.project, seed: item.session,
      keys: [`answer:${item.session}`, `need:${item.session}:${item.kind}`] }
    : null;
  // A session's own row is a live one, not a plan: only the rows of a roadmap can be dropped.
  const drop = item.roadmap && item.kind !== 'session'
    ? { id: item.roadmap, title: card?.title ?? item.ref, where: item.ref, group: item.project ?? '', seed: card?.repo ?? '' }
    : null;
  return {
    word: NEED_WORDS[word] ?? [word, 's-q'],
    title, where, nav, action, open, answer, session, card, drop, gate: item.kind === 'gate' ? item.gate : null,
    question: item.question ?? (item.task ? board.tasks?.find((each) => each.id === item.task)?.question : null) ?? null,
    tool: item.tool ? TOOLS[item.tool] : session ? TOOLS[session.tool] : null,
    since: session?.since ?? card?.updatedAt ?? null,
    menu: {
      id: item.session ?? item.task ?? item.roadmap, pinned: item.pinned, prUrl: item.prUrl, open, answer,
      task: item.task, roadmap: item.roadmap, copy: item.ref ? `fdeck show ${taskRef(item.ref, item.id)}` : null, drop,
    },
  };
}

export function needsFacets(item, board) {
  const t = needTarget(item, board);
  return {
    tools: [item.tool ?? t.session?.tool, ...(t.card?.sessions ?? []).map((s) => s.tool)].filter(Boolean),
    project: item.project, repos: t.card?.repos ?? [t.session?.repo].filter(Boolean), states: ['espera'],
    text: joinDot(t.title, item.gate, item.ref, item.project, t.card?.title),
  };
}

// The session a nested child's wait goes under, as a needs item names it.
const parentOf = (item) => (item.parent ? `${item.tool}:${item.parent.id}` : null);
const isHidden = (item, hidden) => hidden.has(item.session ?? item.task ?? item.roadmap);

// How deep each child's row is: one level under its parent when the parent's row is on screen. Without it (filtered or
// snoozed) a child is a row like any other. The list comes with each parent before its children.
function depths(items) {
  const bySession = new Map();
  return items.map((item) => {
    const depth = bySession.has(parentOf(item)) ? bySession.get(parentOf(item)) + 1 : 0;
    if (item.session) bySession.set(item.session, depth);
    return depth;
  });
}

// What the row of a session that is only listed because of its children says.
function childrenWords(item, board, hidden) {
  const n = board.needsYou.filter((i) => parentOf(i) === item.session && !isHidden(i, hidden)).length;
  return n > 1 ? tr`${n} hijos preguntan` : tr('Un hijo pregunta');
}

const NEEDS_ROWS = 8;
// A row that has waited longer than this asks whether its roadmap still goes.
const STALE_WAIT_MS = 7 * 24 * 60 * 60 * 1000;

// The meta line of a row, with «Ya no va» at its end when the row belongs to a roadmap. The button shows on hover or
// focus, and always on a row that has waited long, which also asks «¿Sigue vigente?».
function metaLine(t, now, view) {
  const text = [t.gate ? [el('span.gate', inline(t.gate)), t.where ? ' · ' : null] : null, t.where];
  if (!t.drop) return el('div.m', text);
  const since = Date.parse(t.since);
  const old = Number.isFinite(since) && now - since > STALE_WAIT_MS;
  return el('div.m.withdrop', el('span.mtext', text),
    old ? el('span.askold', tr('¿Sigue vigente?')) : null,
    el('button.textbtn.dropbtn', { type: 'button', class: old ? 'old' : null, 'aria-label': tr`Ya no va: ${t.drop.title}`,
      onclick: () => view.dropRoadmap(t.drop) }, tr('Ya no va')));
}

export function needsPanel(all, board, now, view, limit = NEEDS_ROWS) {
  const items = view?.allNeeds || all.length <= limit + 1 ? all : all.slice(0, limit);
  const rest = all.length - items.length;
  const asks = items.some((item) => item.answerable);
  const depth = depths(items);
  return [el('div.panel.needs', { class: asks ? 'asks' : null }, items.map((item, index) => {
    const t = needTarget(item, board);
    const [word, tone] = item.status === 'child asked' ? [childrenWords(item, board, view.hidden), 's-q'] : t.word;
    // With a session to open, that is the action: "Ver PR" stays in the row's menu, and the row still goes to its detail.
    const button = t.open
      ? openButton(t.open, view, { primary: index === 0, key: `open:${t.menu.id}:${item.kind}` })
      : t.action.external
        ? el('a.btn.w', { href: t.action.href, target: '_blank', rel: 'noopener noreferrer', class: index === 0 ? 'primary' : null }, t.action.label)
        : el('a.btn.w', { href: t.action.href, class: index === 0 ? 'primary' : null, tabindex: '-1' }, t.question ? tr('Responder') : t.action.label);
    // "Abrir sesión" stays the main button; with nothing to open, answering is the row's action.
    const actions = t.answer ? el('div.acts2', answerButton(t.answer, view, { primary: !t.open && index === 0 }), button) : button;
    const row = el('div.nrow', { 'data-href': t.nav, class: depth[index] ? `child${depth[index] > 1 ? ' deep' : ''}` : null },
      el('div.saying', el('span.state', { class: tone }, word), conflictMark(item.conflict)),
      el('div.what', el('a.t', { href: t.nav ?? t.action.href, 'data-nav': '', 'data-key': `need:${t.menu.id}:${item.kind}` }, inline(t.title)),
        t.question ? el('p.ask', inline(t.question)) : null, metaLine(t, now, view)),
      el('span.agent', t.tool ?? ''),
      el('span.age', t.since ? age(t.since, now) : ''),
      actions);
    row.menuTarget = t.menu;
    return row;
  })),
  rest ? el('div.qrow.focusrow.quiet', el('span', tr`y ${rest} más, de menos prioridad`),
    el('button.textbtn.link', { type: 'button', onclick: view.showAllNeeds }, tr('Ver todos'))) : null];
}

// Open questions are not waits: no state, so a status filter leaves them out.
function questionFacets(question, board) {
  const card = cardOf(board, question.roadmap);
  return {
    tools: (card?.sessions ?? []).map((s) => s.tool), project: question.project, repos: card?.repos ?? [], states: [],
    text: joinDot(question.title, question.ref, question.project, card?.title),
  };
}

// Quiet rows, one per roadmap: the first question, whose it is and how many there are. No count on the heading.
export function questionRows(questions, board) {
  if (!questions.length) return null;
  return el('section.quiet', el('h2', tr('Preguntas abiertas')), questions.map((q) => {
    const card = cardOf(board, q.roadmap);
    // As plain text: the row is a link, and a question may carry links of its own.
    const title = el('span', inline(q.title)).textContent;
    const row = el('a.qrow.question', { href: hrefs.roadmap(q.roadmap), 'data-nav': '', 'data-key': `question:${q.roadmap}` },
      el('span', title), el('span', card?.title ?? q.ref), el('span', plural(q.count, tr('abierta'), tr('abiertas'))));
    row.menuTarget = { id: q.roadmap, pinned: q.pinned, roadmap: q.roadmap, copy: `fdeck show ${q.ref}` };
    return row;
  }));
}

// What a card says on its live line: [word, tone, detail].
function liveLine(card) {
  const working = card.sessions.filter((s) => s.state === 'working');
  const tasksOf = (list) => [...new Set(list.map((s) => s.task).filter(Boolean))].join(', ');
  const tools = (list) => [...new Set(list.map((s) => TOOLS[s.tool]))].join(', ');
  if (card.error) return [tr('No se pudo leer'), 'k-stuck', card.error];
  if (working.length) return [tr('Trabajando'), 'k-work', joinDot(tasksOf(working), tools(working))];
  if (card.needsYou) return [tr('Nada corriendo'), 'k-idle', card.needsYou === 1 ? tr('1 te espera') : tr`${card.needsYou} te esperan`];
  return [tr('Nada corriendo'), 'k-idle', card.sessions.length ? joinDot(tasksOf(card.sessions), tr('en espera')) : null];
}

export function cardFacets(card) {
  const states = new Set();
  if (card.needsYou || card.state === 'needs you') states.add('espera');
  if (card.state === 'in flight' || card.sessions.some((s) => s.state === 'working')) states.add('trabajando');
  if (card.state === 'stuck') states.add('sin-movimiento');
  if (card.state === 'idle') states.add('sin-empezar');
  return {
    tools: card.sessions.map((s) => s.tool), project: card.project, repos: card.repos, states: [...states],
    text: joinDot(card.title, card.ref, card.project, card.repos),
  };
}

// `more`: what a board adds to it (deck.js), over the live line.
export function roadmapCard(card, view, { context = null, more = null } = {}) {
  const [word, tone, detail] = liveLine(card);
  const phase = card.phase ? card.phase.replace(/^Phase\s+/i, tr('Fase ')) : null;
  const node = glass(el('a.panel.card.glass', {
    href: hrefs.roadmap(card.id), 'data-nav': '', 'data-key': `card:${card.id}`,
    'data-group': card.project, 'data-seed': card.project === card.repo ? '' : card.repo,
  },
  el('div.proj', context ?? (card.project === card.repo ? card.repo : joinDot(card.project, card.repo))),
  el('div.title', card.title),
  card.total ? segments(card.segments) : null,
  el('div.line', el('span', card.total ? tr`${card.merged} de ${card.total}` : tr('sin tareas')), el('span', phase)),
  more,
  el('div.live', el('span.who', { class: tone }, word), el('span.muted', detail)),
  stepButton(card, view)));
  node.menuTarget = { id: card.id, pinned: card.pinned, roadmap: card.id, copy: `fdeck show ${card.ref}` };
  return node;
}

export function sessionFacets(session) {
  const states = [];
  if (session.state === 'working') states.push('trabajando');
  if (session.state === 'permission' || session.reason === 'asked') states.push('espera');
  return { tools: [session.tool], project: session.project, repos: [session.repo], states, text: joinDot(session.title, session.branch, session.repo, session.project) };
}

function sessionRows(sessions, now, pins) {
  return el('div.panel', sessions.map((s) => {
    const [word, tone] = sessionWords(s);
    const row = el('div.srow',
      el('span.state', { class: tone }, word),
      el('div.what', el('a.t', { href: hrefs.project(s.project ?? s.repo), 'data-nav': '', 'data-key': `session:${s.id}` },
        s.title || (s.branch ? tr`Sesión en ${s.branch}` : tr`Sesión en ${s.repo ?? tr('una carpeta')}`)),
      el('div.m', joinDot(s.repo, s.branch && s.title ? s.branch : null))),
      el('span.agent', TOOLS[s.tool] ?? s.tool),
      el('span.age', age(s.since, now)));
    row.menuTarget = { id: s.id, pinned: pins.some((p) => p.id === s.id), copy: s.roadmap && s.task ? `fdeck show ${s.roadmap}:${s.task}` : 'fdeck sessions' };
    return row;
  }));
}

const DAY = 24 * 60 * 60 * 1000;

// The section a roadmap sits in: `flying`, `still`, `unstarted` or `closed`. Null for an old `needs you` one, which is
// drawn as no card: its waits are in Te esperan. Without `staleDays` or a date, nothing counts as old.
export function sectionFor(card, staleDays, now) {
  if (card.state === 'done' || card.state === 'replaced') return 'closed';
  if (card.state === 'stuck') return 'still';
  if (card.state === 'idle') return 'unstarted';
  const old = now - Date.parse(card.updatedAt) >= staleDays * DAY;
  if (old && card.state === 'unparsed') return 'still';
  return old && card.state === 'needs you' ? null : 'flying';
}

// Why a roadmap does not move. A server that sends no `quiet` still gets the days, from the card's last change.
export function stillWhy(card, now) {
  if (card.state === 'unparsed') return tr('No se pudo leer');
  const { quiet } = card;
  const days = quiet?.days ?? Math.floor((now - Date.parse(card.updatedAt)) / DAY);
  const counts = quiet?.inProgress
    ? [[quiet.inProgress, tr('en curso')], [quiet.withoutPull, tr('sin PR')], [quiet.withoutSession, tr('sin sesión')]]
      .filter(([n]) => n).map(([n, what]) => `${n} ${what}`).join(', ')
    : null;
  return joinDot(counts, Number.isFinite(days) ? tr`sin cambios hace ${plural(days, tr('día'), tr('días'))}` : tr('sin cambios'));
}

// One row per roadmap that is not in flight. `say` gives its last column.
export function quietRows(cards, say, { key = 'card', kind = null } = {}) {
  return cards.map((card) => {
    const row = el('a.qrow.road', { class: kind, href: hrefs.roadmap(card.id), 'data-nav': '', 'data-key': `${key}:${card.id}` },
      el('span.name', el('span', { title: card.title }, card.title), card.state === 'replaced' ? el('span.tag', card.dropped ? tr('Dado de baja') : tr('Reemplazado')) : null),
      el('span.at', card.project === card.repo ? card.repo : joinDot(card.project, card.repo)),
      el('span.say', { title: card.error || null }, say(card)));
    row.menuTarget = { id: card.id, pinned: card.pinned, roadmap: card.id, copy: `fdeck show ${card.ref}` };
    return row;
  });
}

const quietSection = (title, count, rows) => (rows.length
  ? el('section.quiet', el('h2', title, count === null ? null : el('span.n', String(count))), rows)
  : null);

// The sections that follow En vuelo and the loose sessions, shared by the board, a project and a repo.
export function restingSections({ still, unstarted }, now) {
  return [
    quietSection(tr('Sin movimiento'), still.length, quietRows(still, (c) => stillWhy(c, now), { kind: 'still' })),
    quietSection(tr('Sin empezar'), unstarted.length, quietRows(unstarted, (c) => ago(c.updatedAt, now))),
  ];
}

export const closedSection = ({ closed }, now) =>
  quietSection(tr('Terminados'), null, quietRows(closed, (c) => ago(c.updatedAt, now), { key: 'done' }));

// ---- board (zoom 1), and the project and repo screens that share its pieces ----

// `scope` narrows the board to a project or a repo. Returns the sections, filtered and focused.
export function boardParts(board, view, scope = null) {
  const { filters, search, focus, now, hidden } = view;
  const inScope = (facets) => !scope || (scope.project ? facets.project === scope.project : facets.repos.includes(scope.repo));
  const keep = (facets, pinned) => inScope(facets) && matches(facets, filters, search) && (!focus || pinned);
  const pins = board.pins;
  const sessionPinned = (s) => pins.some((p) => p.id === s.id);
  // A parent listed only for its children goes with the last of them.
  const needs = board.needsYou.filter((i) => !isHidden(i, hidden) && keep(needsFacets(i, board), i.pinned)
    && (i.status !== 'child asked' || board.needsYou.some((c) => parentOf(c) === i.session && !isHidden(c, hidden))));
  const questions = (board.questions ?? []).filter((q) => !hidden.has(q.roadmap) && keep(questionFacets(q, board), q.pinned));
  const sectionOf = (c) => sectionFor(c, board.staleDays, now);
  const shown = board.cards.filter((c) => !hidden.has(c.id) && keep(cardFacets(c), c.pinned));
  const cards = { flying: [], still: [], unstarted: [], closed: [] };
  for (const card of shown) {
    const name = sectionOf(card);
    // A snooze does not take a finished roadmap off the list.
    if (name && (name === 'closed' || !card.snoozed)) cards[name].push(card);
  }
  const listed = new Set(board.needsYou.map((i) => i.session).filter(Boolean));
  const loose = board.loose.filter((s) => !listed.has(s.id) && !hidden.has(s.id) && keep(sessionFacets(s), sessionPinned(s)));
  // What focus leaves out, said once at the end.
  const outside = focus ? {
    needs: board.needsYou.filter((i) => inScope(needsFacets(i, board)) && !i.pinned).length,
    cards: board.cards.filter((c) => !['closed', null].includes(sectionOf(c)) && inScope(cardFacets(c)) && !c.pinned).length,
  } : null;
  // Every unfinished roadmap listed, wherever it sits.
  const open = shown.filter((c) => !c.snoozed && sectionOf(c) !== 'closed').length;
  return { needs, questions, cards, open, loose, outside };
}

function focusRow(outside, view) {
  if (!outside || (!outside.needs && !outside.cards)) return null;
  const said = [outside.needs && tr`${outside.needs} te ${outside.needs === 1 ? tr('espera') : tr('esperan')}`, outside.cards && plural(outside.cards, 'roadmap', 'roadmaps')];
  return el('section.quiet', el('div.qrow.focusrow', el('span', tr`Fuera de foco: ${said.filter(Boolean).join(', ')}`),
    el('button.textbtn.link', { type: 'button', onclick: view.showAll }, tr('Ver todo'))));
}

function band(seedGroup, seedKey, ...content) {
  return glass(el('div.band.glass', { 'data-group': seedGroup ?? '', 'data-seed': seedKey ?? '' }, el('div.wrap', ...content)));
}

const lastActivity = (cards, sessions) => {
  const times = [...cards.map((c) => c.updatedAt), ...sessions.map((s) => s.lastEvent)].map((t) => new Date(t).getTime()).filter(Number.isFinite);
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
};

// ---- project: git state and pull requests per repo, from /api/project/<name> ----

// "2 adelante · 1 atrás": only what is not zero. Nothing when the upstream is unknown.
const drift = (repo) => joinDot(repo.ahead ? tr`${repo.ahead} adelante` : null, repo.behind ? tr`${repo.behind} atrás` : null);

// What a repo's pull requests say in its row. Unknown is a dash: the screen says once why (`pullNotes`).
function pullCount(repo) {
  if (!repo.remote) return el('span.muted', tr('sin remoto'));
  const { open } = repo.pulls;
  if (open === null) return el('span.muted', '—');
  return open.length ? el('span', plural(open.length, tr('abierto'), tr('abiertos'))) : el('span.muted', tr('sin PRs abiertos'));
}

function repoRow(repo, { cards, sessions }) {
  const mine = cards.filter((c) => c.repos.includes(repo.name) && c.state !== 'done' && c.state !== 'replaced');
  const here = sessions.filter((s) => s.repo === repo.name);
  // Unknown open PRs (null) on a repo with a remote are not "nothing pending".
  const pending = repo.pulls.open === null ? repo.remote : repo.pulls.open.length > 0;
  const quiet = !mine.length && !here.length && !repo.dirty && !repo.ahead && !pending;
  const working = here.filter((s) => s.task).map((s) => s.task);
  const state = repo.dirty === null ? tr('no se pudo leer git') : repo.dirty ? tr('con cambios') : tr('limpio');
  const head = repo.head ? joinDot(repo.head.branch ?? tr('sin rama'), repo.head.sha) : null;
  const sessionsSay = here.length ? plural(here.length, tr('sesión'), tr('sesiones')) : null;
  return el('a.rrow', { href: hrefs.repo(repo.name), class: quiet ? 'q' : null, 'data-nav': '', 'data-key': `repo:${repo.name}` },
    el('span.name', repo.name),
    el('div.what', el('div.t.mono', head ?? '—'),
      el('div.m', el('span', { class: repo.dirty ? 'dirty' : null }, state), drift(repo) ? ` · ${drift(repo)}` : null)),
    mine.length || here.length
      ? el('div.what', el('div.t', working.length ? working.join(', ') : joinDot(mine.map((c) => c.title))),
        el('div.m', joinDot(working.length ? mine.map((c) => c.title) : mine.map((c) => c.phase?.replace(/^Phase\s+/i, tr('Fase '))), sessionsSay)))
      : el('span.muted', quiet ? tr('Nada pendiente') : '—'),
    el('span.right', pullCount(repo)),
    el('span.chev', { 'aria-hidden': 'true' }, '›'));
}

// One row per pull request: `repo#n`, title, who wrote it and how long ago, linked to GitHub when its URL is https.
function pullRows(pulls, say) {
  return el('div.panel', pulls.map((pull) => el(isHttps(pull.url) ? 'a.pullrow' : 'div.pullrow',
    isHttps(pull.url)
      ? { href: pull.url, target: '_blank', rel: 'noopener', 'data-nav': '', 'data-key': `pull:${pull.repo}#${pull.number}` }
      : { 'data-key': `pull:${pull.repo}#${pull.number}` },
    el('span.name.mono', `${pull.repo}#${pull.number}`),
    el('span.title', { title: pull.title }, pull.title, pull.isDraft ? el('span.tag', tr('borrador')) : null),
    el('span.muted', pull.author ?? tr('autor desconocido')),
    el('span.muted.right', say(pull)))));
}

// What could not be read, said once: a project gh is not asked about, or the repos whose lists came back empty-handed.
// Not unknown: a repo with no remote (its row says so) and the reviews of a repo the user left out.
function pullNotes(detail) {
  if (!detail.configured) {
    return el('p.muted.small.pnote', tr('Los PRs se leen solo en proyectos configurados: '), el('code', tr('fdeck project set <nombre> <repos>')));
  }
  const unread = detail.repos.filter(({ remote, reviewsIgnored, pulls }) =>
    remote && (pulls.open === null || pulls.abandoned === null || (!reviewsIgnored && pulls.reviewRequested === null)));
  return unread.length ? el('p.muted.small.pnote', tr`No se pudieron leer los PRs de ${unread.map((r) => r.name).join(', ')}`) : null;
}

export function projectScreen(board, view, name, detail) {
  const { needs, questions, cards: parts, loose, outside } = boardParts(board, view, { project: name });
  const cards = board.cards.filter((c) => c.project === name);
  const flying = cards.filter((c) => sectionFor(c, board.staleDays, view.now) === 'flying').length;
  const sessions = allSessions(board).filter((s) => s.project === name && s.state !== 'ended');
  const known = detail?.data ?? null;
  const count = known ? known.repos.length : new Set([...cards.flatMap((c) => c.repos), ...sessions.map((s) => s.repo)].filter(Boolean)).size;
  const last = lastActivity(cards, sessions);
  const pulls = (pick) => known?.repos.flatMap((repo) => repo.pulls[pick] ?? []) ?? [];
  const reviews = pulls('reviewRequested');
  const abandoned = pulls('abandoned');
  return {
    back: { label: tr('Inicio'), href: hrefs.board },
    title: name,
    band: band(name, '', el('div.muted', joinDot(tr('Proyecto'), plural(count, 'repo', 'repos'))), el('h1', name),
      el('div.stats.muted', el('span', plural(flying, tr('roadmap en vuelo'), tr('roadmaps en vuelo'))),
        el('span', plural(sessions.length, tr('sesión'), tr('sesiones'))), last ? el('span', tr`última actividad ${ago(last, view.now)}`) : null)),
    body: [
      needs.length ? section(tr('Te esperan'), needs.length, needsPanel(needs, board, view.now, view)) : null,
      questionRows(questions, board),
      reviews.length ? section(tr('Te piden revisión'), reviews.length, pullRows(reviews, (p) => ago(p.updatedAt, view.now))) : null,
      known ? section('Repos', known.repos.length,
        el('div.panel', known.repos.map((repo) => repoRow(repo, { cards, sessions }))), pullNotes(known))
        : detail?.error ? section('Repos', null, el('p.muted.pnote', tr('No se pudieron leer los repos de este proyecto.')))
          : section('Repos', null, view.loading(tr('Leyendo los repos'))),
      abandoned.length ? section(tr('PRs abandonados'), abandoned.length, pullRows(abandoned, (p) => tr`sin cambios ${ago(p.updatedAt, view.now)}`)) : null,
      parts.flying.length ? section(tr('En vuelo'), parts.flying.length,
        el('div.cards.two', parts.flying.map((c) => roadmapCard(c, view, { context: c.repos.join(', ') })))) : null,
      loose.length ? section(tr('Sesiones sin tarea'), loose.length, sessionRows(loose, view.now, board.pins)) : null,
      restingSections(parts, view.now),
      focusRow(outside, view),
      closedSection(parts, view.now),
    ],
  };
}

export function repoScreen(board, view, name, detail) {
  const { needs, questions, cards, open, loose, outside } = boardParts(board, view, { repo: name });
  const project = board.cards.find((c) => c.repos.includes(name))?.project ?? allSessions(board).find((s) => s.repo === name)?.project ?? detail?.project ?? null;
  const branches = detail?.branches ?? null;
  return {
    back: project && project !== name ? { label: project, href: hrefs.project(project) } : { label: tr('Inicio'), href: hrefs.board },
    title: name,
    band: band(project, name, el('div.muted', joinDot(project !== name ? project : null, 'repo', detail?.head ? tr`${detail.head.branch} en ${detail.head.sha}` : null)),
      el('h1', name),
      el('div.stats.muted', el('span', plural(open, 'roadmap', 'roadmaps')),
        branches ? el('span', plural(branches.filter((b) => b.worktree && !b.main).length, 'worktree', 'worktrees')) : null,
        detail?.buildBytes ? el('span', tr`${size(detail.buildBytes)} en compilaciones`) : null)),
    body: [
      needs.length ? section(tr('Te esperan'), needs.length, needsPanel(needs, board, view.now, view)) : null,
      questionRows(questions, board),
      branches ? (branches.length ? el('section',
        el('div.shead', el('h2', tr('Ramas y worktrees'), el('span.n', String(branches.length + (detail.more ?? 0)))),
          el('button.btn', { type: 'button', 'data-key': `sweep:${name}`, onclick: () => view.closeTask(sweepInfo(name, project)) }, tr('Limpiar repo…'))),
        branchRows(branches, view.now),
        detail.more ? el('p.muted.small.more', tr`y ${plural(detail.more, tr('rama más'), tr('ramas más'))}, las de menos actividad`) : null) : null)
        : el('section', el('h2', tr('Ramas y worktrees')), view.loading(tr('Leyendo las ramas'))),
      cards.flying.length ? section(tr('En vuelo'), cards.flying.length, el('div.cards.two', cards.flying.map((c) => roadmapCard(c, view, {
        context: c.repo === name ? joinDot(c.repos.length > 1 ? `${c.repos.length} repos` : null, tr('plan en este repo')) : tr`plan en ${c.repo}`,
      })))) : null,
      loose.length ? section(tr('Sesiones sin tarea'), loose.length, sessionRows(loose, view.now, board.pins)) : null,
      restingSections(cards, view.now),
      focusRow(outside, view),
      closedSection(cards, view.now),
    ],
  };
}

export const size = (bytes) =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1).replace('.', ',')} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;

function branchRows(branches, now) {
  return el('div.panel', branches.map((b) => {
    const quiet = !b.task && !b.session && !b.pr && !b.forgotten;
    const pr = b.pr ? `#${b.pr.number} ${{ OPEN: tr('abierto'), MERGED: tr('mergeado'), CLOSED: tr('cerrado') }[b.pr.state] ?? ''}`.trim() : tr('sin PR');
    const why = b.forgotten === 'merged' ? tr('olvidada: su PR se mergeó') : b.forgotten === 'stale' ? tr`olvidada: sin commits ${ago(b.lastCommit, now)}` : null;
    return el('div.brow', { class: quiet ? 'q' : null },
      el('div.what', el('div.t.mono', b.branch ?? tr('sin rama')), el('div.m', joinDot(b.task ? `${b.task.tid} · ${b.task.title}` : tr('sin tarea'), why, b.main ? tr('checkout principal') : null))),
      el('span.muted', b.worktree && !b.main ? b.worktree : '—'),
      el('span.muted', b.session ? joinDot(TOOLS[b.session.tool], sessionWords(b.session)[0].toLowerCase()) : '—'),
      el('span.muted', pr),
      el('span.muted.right', b.bytes === null || b.bytes === undefined ? '—' : size(b.bytes)));
  }));
}

// ---- roadmap (zoom 2) ----

// What the close dialog needs to sweep a whole repo (close.js): the focus goes back to «Limpiar repo…» after a run.
const sweepInfo = (repo, project) =>
  ({ repo, where: joinDot(project && project !== repo ? project : null, 'repo'), group: project ?? '', seed: project === repo ? '' : repo, returnKey: `sweep:${repo}` });

// What the close dialog needs to show a task (close.js). Only a row with its own task id can be closed.
export const closeInfo = (task, { roadmapTitle, project, repo }) =>
  task.tid && !task.id.includes('.row-')
    ? { id: task.id, tid: task.tid, where: joinDot(roadmapTitle, repo), group: project ?? '', seed: project === repo ? '' : repo ?? '' }
    : null;

function taskRow(task, roadmap, now) {
  const session = task.sessions[0];
  const words = sessionWords(session);
  const stale = task.stalePulls ?? [];
  const pulls = unlessStale(task.pulls, stale);
  const pull = pulls.find((p) => p.state === 'OPEN') ?? pulls[0];
  const detail = joinDot(task.depends && task.depends !== '—' && !DONE.has(task.status) ? tr`espera ${task.depends}` : null, ['needs you', 'blocked'].includes(task.status) ? task.question ?? task.note : task.note);
  // Old data first: the line is cut at its end.
  const sub = [...stale.map((old) => staleMark(old, now)), detail ? el('span', inline(detail)) : null].filter(Boolean)
    .flatMap((part, at) => (at ? [' · ', part] : [part]));
  const waiting = roadmap.needsYou.some((n) => n.task === task.id);
  const row = el('div.trow', { class: [waiting ? 'sel' : null, DONE.has(task.status) ? 'q' : null].filter(Boolean).join(' ') || null },
    el('span.id', task.tid ?? '—'),
    el('div', el('a.t', { href: hrefs.task(task.id), 'data-nav': '', 'data-key': `task:${task.id}` }, inline(task.title || task.tid)),
      sub.length ? el('div.dep', sub) : null),
    el('div.saying', el('span', { class: TASK_TONES[task.status] ?? 'st-todo' }, TASK_WORDS[task.status] ?? task.rawStatus), conflictMark(task.conflict)),
    pull?.url ? el('a.muted.prlink', { href: pull.url, target: '_blank', rel: 'noopener noreferrer' }, `#${pull.number}`)
      : el('span.muted', pull ? `#${pull.number}` : stale.length ? '' : '—'),
    el('span', { class: words ? words[1] : 'muted' }, words ? joinDot(words[0], age(session.since, now)) : '—'));
  row.menuTarget = {
    id: task.id.includes('.row-') ? null : task.id, pinned: task.pinned, prUrl: pull?.url ?? null, task: task.id,
    open: task.openable ? task.id : null,
    copy: task.tid ? `fdeck show ${roadmap.ref}:${task.tid}` : null,
    // Finished rows only: an open task is closed from its own screen.
    close: DONE.has(task.status) ? closeInfo(task, { roadmapTitle: roadmap.title, project: roadmap.project, repo: roadmap.repo }) : null,
  };
  row.dataset.href = hrefs.task(task.id);
  return row;
}

export function roadmapScreen(board, view, roadmap, plan) {
  const phases = [];
  for (const task of roadmap.tasks) {
    const name = task.phase ?? tr('Tareas');
    let phase = phases.find((p) => p.name === name);
    if (!phase) phases.push((phase = { name, tasks: [] }));
    phase.tasks.push(task);
  }
  const finished = phases.filter((p) => p.tasks.every((t) => DONE.has(t.status)));
  const open = phases.filter((p) => !finished.includes(p));
  const count = (pred) => roadmap.tasks.filter(pred).length;
  const todo = count((t) => !DONE.has(t.status) && t.status !== 'in progress');
  const statuses = roadmap.tasks.map((t) => t.status);
  const fase = (name) => name.replace(/^Phase\s+(\S+?):?\s+/i, tr('Fase $1 · '));
  const staleRelease = roadmap.staleReleasePulls ?? [];
  const releases = [...unlessStale(roadmap.releasePulls, staleRelease).map((p) => ({ pull: p })), ...staleRelease.map((old) => ({ old })),
    ...roadmap.releases.map((text) => ({ text }))];
  const { own } = roadmap;
  const made = roadmap.results ?? [];
  const tasksBody = el('div.cols',
    el('div',
      made.length ? el('section', el('h2', tr('Resultados'), el('span.n', String(made.length))), gallery(made.slice(0, 12), view.now)) : null,
      finished.length ? el('div.panel.quiet.phases', finished.map((p) => el('div.phase-q', el('span', fase(p.name)),
        el('span', tr`${p.tasks.length} de ${p.tasks.length}`)))) : null,
      open.map((p) => el('section', el('h2', fase(p.name)), el('div.panel', p.tasks.map((t) => taskRow(t, roadmap, view.now))))),
      !roadmap.tasks.length ? el('p.muted', roadmap.error ? tr`No se pudo leer la tabla de tareas: ${roadmap.error}` : own ? tr('Todavía no tiene tareas: agregá la primera.') : tr('Este roadmap no tiene tareas.')) : null),
    el('div.side',
      own ? autopilotPanel(roadmap, view) : null,
      releases.length ? el('div.panel', el('h3', 'Release'), releases.map(({ pull, old, text }) => pull
        ? el('dl.kv', el('dt', 'PR'), el('dd', pull.url ? el('a', { href: pull.url, target: '_blank', rel: 'noopener noreferrer' }, `#${pull.number}`) : `#${pull.number}`,
          ` ${pullState(pull)}`), el('dt', tr('Rama')), el('dd.mono', pull.headRefName ?? '—'), checkRows(pull))
        : el('p.rel', old ? staleMark(old, view.now) : inline(text)))) : null,
      roadmap.openQuestions.length ? el('div.panel', el('h3', tr('Preguntas abiertas '), el('span.muted.light', String(roadmap.openQuestions.length))),
        roadmap.openQuestions.map((q) => el('div.oq', inline(typeof q === 'string' ? q : q.text ?? '')))) : null,
      own ? logPanel(roadmap.events, view.now) : null, own ? runsPanel(roadmap.runs, view.now) : null,
    ));
  const node = {
    back: { label: roadmap.project && roadmap.project !== roadmap.repo ? roadmap.project : tr('Inicio'), href: roadmap.project && roadmap.project !== roadmap.repo ? hrefs.project(roadmap.project) : hrefs.board },
    title: roadmap.title,
    center: own ? null : el('div.seg', { role: 'group', 'aria-label': tr('Vista') },
      el('a', { href: hrefs.roadmap(roadmap.id), 'aria-current': plan ? null : 'page' }, tr('Tareas')),
      el('a', { href: hrefs.roadmap(roadmap.id, true), 'aria-current': plan ? 'page' : null }, 'Plan')),
    band: band(roadmap.project, roadmap.project === roadmap.repo ? '' : roadmap.repo, el('div.rhead',
      el('div', el('div.muted', joinDot(roadmap.project !== roadmap.repo ? roadmap.project : null, roadmap.repos.join(', '),
        /^local\b/i.test(roadmap.plan ?? '') ? tr('plan local') : null)),
        el('h1', inline(roadmap.title)), roadmap.goal ? el('p.goal', inline(roadmap.goal)) : null,
        own ? el('div.toolrow', stepButton(roadmap, view), roadmapTools(roadmap, view)) : stepButton(roadmap, view) ?? stepWhy(roadmap.next)),
      roadmap.tasks.length ? el('div.prog', segments(statuses, true),
        el('div.muted', joinDot(tr`${count((t) => DONE.has(t.status))} terminadas`, roadmap.inProgress ? tr`${roadmap.inProgress} en progreso` : null, todo ? tr`${todo} por hacer` : null))) : null)),
    body: [plan ? el('div.panel.md', markdown(roadmap.markdown ?? tr('No se pudo leer el archivo.'))) : tasksBody],
  };
  return node;
}

// ---- task (zoom 3) ----

const pullState = (pull) => (pull.isDraft ? tr('borrador') : { OPEN: tr('abierto'), MERGED: tr('mergeado'), CLOSED: tr('cerrado') }[pull.state] ?? tr('sin leer'));

// Checks that never started failed nothing, but they did not pass either: said apart, and the passes are not "all green".
function checks(pull) {
  const c = pull.checks;
  if (!c) return el('span.muted', tr('sin leer'));
  if (c.failing?.length) return el('span.s-fail', tr`falla ${c.failing.join(', ')}`);
  const idle = c.notStarted?.length ?? 0;
  const said = [
    c.pending && tr`${c.pending} pendientes`,
    c.passed && tr`${c.passed} en verde`,
    idle && `${idle} ${idle === 1 ? tr('no arrancó') : tr('no arrancaron')}`,
  ].filter(Boolean);
  if (!said.length) return el('span.muted', tr('sin checks'));
  return el(c.pending || idle ? 'span' : 'span.s-ready', said.join(', '));
}

// The checks of a pull request that is not open are history: none is listed.
const checkRows = (pull) => (pull.state === 'OPEN' ? [el('dt', 'Checks'), el('dd', checks(pull))] : null);

const COMMAND = /`([^`]+)`/g;
const words = (text) => new Set(text.toLowerCase().match(/[\p{L}\d-]{5,}/gu) ?? []);

// The evidence for a criterion is the Result line that names its command, else the one that shares most of its words.
export function evidence(criterion, result) {
  const commands = [...criterion.matchAll(COMMAND)].map((m) => m[1]);
  const lines = (result ?? '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('```') && !l.startsWith('#'));
  let line = commands.length ? lines.find((l) => commands.some((c) => l.includes(c))) : null;
  if (!line) {
    const mine = words(criterion.replace(COMMAND, ''));
    let best = 0;
    for (const candidate of lines.filter((l) => /^[-*]\s/.test(l))) {
      const shared = [...words(candidate)].filter((w) => mine.has(w)).length;
      if (shared >= 2 && shared > best) {
        best = shared;
        line = candidate;
      }
    }
  }
  return { commands, line: line ? line.replace(/^[-*]\s+/, '').replace(/\*\*/g, '') : null };
}

const KINDS = [
  ['e2e', /playwright|e2e|\.spec\./i],
  ['localci', /localci/i],
  ['Unit tests', /node --test|vitest|jest|npm (run )?test|mvn|cargo test|pytest|go test/i],
];

export function plannedChecks(criteria) {
  const found = [];
  for (const c of criteria) {
    for (const [, command] of c.text.matchAll(COMMAND)) {
      const kind = KINDS.find(([, re]) => re.test(command))?.[0];
      if (kind && !found.some((f) => f.command === command)) found.push({ kind, command });
    }
  }
  return found;
}

const SENTENCES = {
  permission: tr('pide permiso'), working: tr('está trabajando'), silent: tr('no da señales'), ended: tr('terminó'),
  asked: tr('te preguntó algo'), done: tr('espera integrar'), idle: tr('terminó su turno'),
};

function runRow(run, now) {
  const scope = run.scope === 'affected' ? tr('Lo que toca la rama') : tr('Suite completa');
  const secs = run.seconds;
  const took = secs === null ? null : secs >= 60 ? `${Math.floor(secs / 60)} min ${secs % 60} s` : `${secs} s`;
  const result = run.state === 'failed' ? (run.failed ? plural(run.failed, tr('falla'), tr('fallas')) : tr('falló'))
    : run.state === 'passed' ? tr('sin fallas') : run.state === 'running' ? tr('corriendo') : run.state;
  const failure = run.failure && !run.failure.error
    ? [run.failure.file && `${run.failure.file}${run.failure.line ? `:${run.failure.line}` : ''}`, run.failure.title, run.failure.message].filter(Boolean).join(' ')
    : null;
  return el('div.run',
    el('div.r1', el('b', joinDot(scope, run.suite)), el('span.muted', run.started ? ago(run.started, now) : '')),
    el('div.r2', { class: run.state === 'failed' ? 's-fail' : null }, joinDot(run.tests ? plural(run.tests, 'test', 'tests') : null, took, result, run.infra ? tr('falla de infraestructura') : null)),
    failure ? el('div.err', failure) : null);
}

export function taskScreen(board, view, task) {
  const session = task.sessions.find((s) => s.state !== 'ended') ?? null;
  const sentence = session ? SENTENCES[session.state === 'waiting' ? session.reason ?? 'idle' : session.state] : null;
  const [, tone] = sessionWords(session) ?? [null, 'k-idle'];
  const checked = task.criteria.filter((c) => c.checked).length;
  const stale = task.stalePulls ?? [];
  const pulls = unlessStale(task.pulls, stale);
  const pull = pulls.find((p) => p.state === 'OPEN') ?? pulls[0] ?? null;
  const planned = plannedChecks(task.criteria);
  const card = cardOf(board, task.roadmap);
  const phase = task.phase ? task.phase.replace(/^Phase\s+(\S+?):?\s.*$/i, tr('Fase $1')) : null;
  const close = closeInfo(task, { roadmapTitle: task.roadmapTitle, project: task.project, repo: card?.repo ?? task.repo });
  const open = task.openable ? task.id : null;
  const answer = session?.answerable && session.id
    ? { session: session.id, where: joinDot(task.tid, task.title), group: task.project, seed: session.id, keys: [`answer:${session.id}`, `open:${open}`] }
    : null;
  const target = { id: task.id.includes('.row-') ? null : task.id, pinned: task.pinned, prUrl: pull?.url ?? null, copy: `fdeck show ${task.ref}:${task.tid}`, close, open, answer };
  // What the panel says of the pull request: what is known now, then what was last read of those that are not.
  const said = [
    pull ? el('div', pull.url ? el('a', { href: pull.url, target: '_blank', rel: 'noopener noreferrer' }, `#${pull.number}`) : `#${pull.number}`, ` ${pullState(pull)}`) : null,
    ...stale.map((old) => el('div', staleMark(old, view.now))),
  ].filter(Boolean);
  const finished = DONE.has(task.status) || task.pulls.some((p) => p.state === 'MERGED');
  const sessionPanel = el('div.panel.session',
    el('div',
      el('div.big', session ? [el('span', { class: tone }, `${TOOLS[session.tool]} ${sentence}`), ' ', el('span.muted.light', ago(session.since, view.now))]
        : el('span.muted', tr('Ninguna sesión trabaja en esta tarea'))),
      el('div.sub', task.branch ? el('span.mono', task.branch) : null, task.baseBranch ? el('span', '→ ', el('span.mono', task.baseBranch)) : null,
        task.criteria.length ? el('span', tr`${checked} de ${task.criteria.length} criterios`) : null)),
    el('div.acts',
      target.id ? el('button.btn', { type: 'button', onclick: (e) => view.snoozeMenu(e.currentTarget, target) }, tr('Posponer')) : null,
      close && finished ? el('button.btn.w', { type: 'button', onclick: () => view.closeTask(close) }, tr('Cerrar tarea…')) : null,
      pull?.url ? el('a.btn', { href: pull.url, target: '_blank', rel: 'noopener noreferrer', class: open || answer ? null : 'primary' }, tr('Ver PR')) : null,
      answer ? answerButton(answer, view, { primary: !open }) : null,
      open ? openButton(open, view, { primary: true, key: `open:${open}` }) : null));
  sessionPanel.menuTarget = target;
  const { own } = task;
  const made = task.results ?? [];
  const criteria = task.criteria.map((c, at) => {
    const ev = evidence(c.text, task.result);
    const failing = !c.checked && ev.line && /\b(fail|falla|fallas|failed)\b/i.test(ev.line);
    const text = c.text.replace(/\s+[—-]+\s+`[^`]+`\s*$/, '');
    return el('div.citem', { class: c.checked ? 'ok' : failing ? 'fail' : null },
      task.own ? el('button.box', { type: 'button', role: 'checkbox', 'aria-checked': String(c.checked), 'aria-label': c.text, 'data-key': `check:${at}`, onclick: () => toggleCriterion(task, at, view) })
        : el('span.box', { role: 'img', 'aria-label': c.checked ? tr('cumplido') : failing ? tr('falla') : tr('pendiente') }),
      el('div', el('div.ct', inline(text)),
        ev.commands.length || ev.line ? el('div.ev', ev.commands.length ? el('span.mono', ev.commands.join(' · ')) : null,
          ev.commands.length && ev.line ? ' · ' : null, ev.line ? inline(ev.line) : null) : null));
  });
  const runs = task.localci;
  return {
    back: { label: task.roadmapTitle, href: hrefs.roadmap(task.roadmap) },
    title: joinDot(task.tid, task.title),
    body: [
      el('div.thead', el('div', el('div.kicker', joinDot(task.tid, phase, task.repo, TASK_WORDS[task.status] ?? task.rawStatus),
        task.conflict ? [' · ', conflictMark(task.conflict)] : null), el('h1', inline(task.title)))),
      own ? questionPanel(task, view) : null,
      sessionPanel,
      own ? taskTools(task, view) : null,
      el('div.cols',
        el('div',
          made.length ? el('section.made', el('h3', tr('Resultados')), gallery(made, view.now, { where: false })) : null,
          own && task.result ? [el('h3', tr('Qué se hizo')), el('div.para.md', markdown(task.result))] : null,
          task.goal ? [el('h3', tr('Objetivo')), el('div.para', markdown(task.goal))] : null,
          task.scope ? [el('h3', tr('Alcance')), el('div.para.md', markdown(task.scope))] : null,
          own && !task.criteria.length ? null : el('h3', own ? tr('Cómo se sabe que está lista') : tr('Criterios de aceptación')),
          own && !task.criteria.length ? null : task.criteria.length ? el('div.panel.crit', criteria) : el('p.muted', task.file ? tr('El archivo de la tarea no tiene criterios.') : tr('Esta tarea no tiene archivo.'))),
        own && !pull && !task.events?.length && !task.runs?.length ? null : el('div.side',
          own && !pull ? null : el('div.panel', el('h3', 'Pull request'), el('dl.kv',
            el('dt', tr('Estado')), said.length ? el('dd', said) : el('dd.muted', task.prKnown ? tr('sin PR todavía') : tr('sin leer: gh no respondió')),
            pull ? checkRows(pull) : null,
            el('dt', 'Base'), el('dd.mono', pull?.baseRefName ?? task.baseBranch ?? '—'),
            task.depends && task.depends !== '—' ? [el('dt', tr('Depende de')), el('dd', task.depends)] : null,
            card ? [el('dt', 'Roadmap'), el('dd', el('a', { href: hrefs.roadmap(card.id) }, card.title))] : null)),
          own ? [logPanel(task.events, view.now, { one: true }), runsPanel(task.runs, view.now)] : null,
          own ? null : el('div.panel', el('h3', tr('Checks previstos')), planned.length
            ? el('ul.planned', planned.map((p) => el('li', el('span', p.kind), ' · ', el('span.mono', p.command))))
            : el('p.muted.small', tr('Los criterios no nombran ningún comando.'))),
          own ? null : el('div.panel.runs', el('h3', tr('Corridas de localci')),
            runs === 'unknown' ? el('p.muted.small', tr('localci no respondió: no se pueden mostrar sus corridas.'))
              : !runs.length ? el('p.muted.small', tr('Ninguna corrida para esta rama.'))
                : runs.map((r) => runRow(r, view.now))))),
    ],
    menu: target,
  };
}

export { STATES };
