// The screens: board (zoom 1), project, repo, roadmap (zoom 2) and task (zoom 3).
// Each returns { title, back, center, right, band, body }; app.js puts them in the window.
import {
  DONE, NEED_WORDS, TASK_TONES, TASK_WORDS, TOOLS, age, ago, el, joinDot, plural, readAt, sessionWords, theme,
} from './dom.js';
import { hidePeek, peekAnswer } from './answer.js';
import { STATES, matches } from './filters.js';
import { glass } from './glass.js';
import { inline, markdown } from './markdown.js';

// ---- shared pieces ----

const enc = encodeURIComponent;
export const hrefs = {
  board: '#/',
  project: (name) => `#/p/${enc(name)}`,
  repo: (name) => `#/repo/${enc(name)}`,
  roadmap: (id, plan = false) => `#/r/${enc(id)}${plan ? '/plan' : ''}`,
  task: (id) => `#/t/${enc(id)}`,
};

const allSessions = (board) => [...board.cards.flatMap((c) => c.sessions), ...board.loose];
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
const CONFLICT_WORDS = { merged: 'pero PR mergeado', open: 'pero PR abierto' };
const conflictMark = (conflict) => (CONFLICT_WORDS[conflict] ? el('span.conflict', CONFLICT_WORDS[conflict]) : null);

// What gh said of a pull request before it began to fail: shown with the time it was read, and used for nothing else.
function staleMark(pull, now) {
  const words = `PR #${pull.number} · dato de ${readAt(pull.asOf, now)}`;
  return pull.url ? el('a.stale', { href: pull.url, target: '_blank', rel: 'noopener noreferrer' }, words) : el('span.stale', words);
}

// The pull requests to show as of now: not the unread stand-in of one whose old data is shown instead.
const unlessStale = (pulls, stale) =>
  pulls.filter((p) => !(p.state === 'UNKNOWN' && stale.some((s) => s.number === p.number && s.repo === p.repo)));

// Asks for a session to be opened in the Claude app. While the request is out, clicks do nothing; the button keeps the
// focus, so it is marked busy rather than disabled.
function openButton(id, view, { primary, key }) {
  const busy = view.opening.has(id);
  return el('button.btn.w.opens', {
    type: 'button', class: primary ? 'primary' : null, 'aria-disabled': busy ? 'true' : null, 'data-key': key,
    onclick: () => view.openSession(id),
  }, busy ? [el('fd-flap', { mode: 'loop', size: 14, label: '', theme: theme() === 'dark' ? 'oscuro' : 'claro' }), 'Pidiendo'] : 'Abrir sesión');
}

// "Responder": opens the panel with the session's question. The hover and the focus only bring forward its first line.
function answerButton(answer, view, { primary }) {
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
  }, 'Responder');
  return button;
}

// What a needs-you item points at, for its row, its button and its menu.
function needTarget(item, board) {
  const card = item.roadmap ? cardOf(board, item.roadmap) : null;
  const session = item.session ? allSessions(board).find((s) => s.id === item.session) : null;
  const word = item.kind === 'question' ? 'question' : item.kind === 'check' ? 'check' : item.kind === 'ready' ? 'ready' : item.status;
  let title = item.title;
  if (item.kind === 'question' && item.count > 1) title = `${item.title} (${item.count} abiertas)`;
  if (item.kind === 'ready') title = joinDot(item.id, item.title);
  if (item.kind === 'check') title = `PR #${item.pr}: falla ${item.checks.join(', ')}`;
  if (item.kind === 'session' && !item.task) title = session?.branch ? `Sesión suelta en ${session.branch}` : `Sesión suelta en ${item.title}`;
  else if (item.kind !== 'question' && item.kind !== 'ready' && item.id && !title.startsWith(item.id)) title = `${item.id} ${title}`;
  const where = joinDot(card?.title, item.kind === 'ready' || item.kind === 'check' ? (item.prUrl ? `PR #${item.pr}` : null) : null,
    session?.repo ?? card?.repo ?? item.project);
  const nav = item.task ? hrefs.task(item.task) : item.roadmap ? hrefs.roadmap(item.roadmap) : item.project ? hrefs.project(item.project) : null;
  const action = item.prUrl && (item.kind === 'ready' || item.kind === 'check')
    ? { label: 'Ver PR', href: item.prUrl, external: true }
    : item.task ? { label: 'Ver tarea', href: nav }
      : item.roadmap ? { label: 'Ver roadmap', href: nav }
        : { label: 'Ver proyecto', href: nav };
  // An older server says nothing of `openable`: the row is then what it always was.
  const open = item.openable ? item.session ?? item.task : null;
  // Likewise `answerable`: without it, nothing offers to answer.
  const answer = item.answerable && item.session
    ? { session: item.session, where: title, group: item.project, seed: item.session,
      keys: [`answer:${item.session}`, `need:${item.session}:${item.kind}`] }
    : null;
  return {
    word: NEED_WORDS[word] ?? [word, 's-q'],
    title, where, nav, action, open, answer, session, card,
    tool: item.tool ? TOOLS[item.tool] : session ? TOOLS[session.tool] : null,
    since: session?.since ?? card?.updatedAt ?? null,
    menu: {
      id: item.session ?? item.task ?? item.roadmap, pinned: item.pinned, prUrl: item.prUrl, open, answer,
      task: item.task, roadmap: item.roadmap, copy: item.ref ? `fdeck show ${taskRef(item.ref, item.id)}` : null,
    },
  };
}

export function needsFacets(item, board) {
  const t = needTarget(item, board);
  return {
    tools: [item.tool ?? t.session?.tool, ...(t.card?.sessions ?? []).map((s) => s.tool)].filter(Boolean),
    project: item.project, repos: t.card?.repos ?? [t.session?.repo].filter(Boolean), states: ['espera'],
    text: joinDot(t.title, item.ref, item.project, t.card?.title),
  };
}

const NEEDS_ROWS = 8;

function needsPanel(all, board, now, view) {
  const items = view?.allNeeds || all.length <= NEEDS_ROWS + 1 ? all : all.slice(0, NEEDS_ROWS);
  const rest = all.length - items.length;
  const asks = items.some((item) => item.answerable);
  return [el('div.panel.needs', { class: asks ? 'asks' : null }, items.map((item, index) => {
    const t = needTarget(item, board);
    // With a session to open, that is the action: "Ver PR" stays in the row's menu, and the row still goes to its detail.
    const button = t.open
      ? openButton(t.open, view, { primary: index === 0, key: `open:${t.menu.id}:${item.kind}` })
      : t.action.external
        ? el('a.btn.w', { href: t.action.href, target: '_blank', rel: 'noopener noreferrer', class: index === 0 ? 'primary' : null }, t.action.label)
        : el('a.btn.w', { href: t.action.href, class: index === 0 ? 'primary' : null, tabindex: '-1' }, t.action.label);
    // "Abrir sesión" stays the main button; with nothing to open, answering is the row's action.
    const actions = t.answer ? el('div.acts2', answerButton(t.answer, view, { primary: !t.open && index === 0 }), button) : button;
    const row = el('div.nrow', { 'data-href': t.nav },
      el('div.saying', el('span.state', { class: t.word[1] }, t.word[0]), conflictMark(item.conflict)),
      el('div.what', el('a.t', { href: t.nav ?? t.action.href, 'data-nav': '', 'data-key': `need:${t.menu.id}:${item.kind}` }, inline(t.title)),
        el('div.m', t.where)),
      el('span.agent', t.tool ?? '—'),
      el('span.age', t.since ? age(t.since, now) : ''),
      actions);
    row.menuTarget = t.menu;
    return row;
  })),
  rest ? el('div.qrow.focusrow.quiet', el('span', `y ${rest} más, de menos prioridad`),
    el('button.textbtn.link', { type: 'button', onclick: view.showAllNeeds }, 'Ver todos')) : null];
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
function questionRows(questions, board) {
  if (!questions.length) return null;
  return el('section.quiet', el('h2', 'Preguntas abiertas'), questions.map((q) => {
    const card = cardOf(board, q.roadmap);
    // As plain text: the row is a link, and a question may carry links of its own.
    const title = el('span', inline(q.title)).textContent;
    const row = el('a.qrow.question', { href: hrefs.roadmap(q.roadmap), 'data-nav': '', 'data-key': `question:${q.roadmap}` },
      el('span', title), el('span', card?.title ?? q.ref), el('span', plural(q.count, 'abierta', 'abiertas')));
    row.menuTarget = { id: q.roadmap, pinned: q.pinned, roadmap: q.roadmap, copy: `fdeck show ${q.ref}` };
    return row;
  }));
}

// What a card says on its live line: [word, tone, detail].
function liveLine(card, now) {
  const working = card.sessions.filter((s) => s.state === 'working');
  const tasksOf = (list) => [...new Set(list.map((s) => s.task).filter(Boolean))].join(', ');
  const tools = (list) => [...new Set(list.map((s) => TOOLS[s.tool]))].join(', ');
  if (card.error) return ['No se pudo leer', 'k-stuck', card.error];
  if (working.length) return ['Trabajando', 'k-work', joinDot(tasksOf(working), tools(working))];
  if (card.state === 'stuck') return ['Trancado', 'k-stuck', `sin cambios ${ago(card.updatedAt, now)}`];
  if (card.state === 'idle') return ['Sin empezar', 'k-idle', 'listo para despachar'];
  if (card.needsYou) return ['Nada corriendo', 'k-idle', card.needsYou === 1 ? '1 te espera' : `${card.needsYou} te esperan`];
  return ['Nada corriendo', 'k-idle', card.sessions.length ? joinDot(tasksOf(card.sessions), 'en espera') : null];
}

export function cardFacets(card) {
  const states = new Set();
  if (card.needsYou || card.state === 'needs you') states.add('espera');
  if (card.state === 'in flight' || card.sessions.some((s) => s.state === 'working')) states.add('trabajando');
  if (card.state === 'stuck') states.add('trancado');
  if (card.state === 'idle') states.add('sin-empezar');
  return {
    tools: card.sessions.map((s) => s.tool), project: card.project, repos: card.repos, states: [...states],
    text: joinDot(card.title, card.ref, card.project, card.repos),
  };
}

function roadmapCard(card, now, { context = null } = {}) {
  const [word, tone, detail] = liveLine(card, now);
  const phase = card.phase ? card.phase.replace(/^Phase\s+/i, 'Fase ') : null;
  const node = glass(el('a.panel.card.glass', {
    href: hrefs.roadmap(card.id), 'data-nav': '', 'data-key': `card:${card.id}`,
    'data-group': card.project, 'data-seed': card.project === card.repo ? '' : card.repo,
  },
  el('div.proj', context ?? (card.project === card.repo ? card.repo : joinDot(card.project, card.repo))),
  el('div.title', card.title),
  card.total ? segments(card.segments) : null,
  el('div.line', el('span', card.total ? `${card.merged} de ${card.total}` : 'sin tareas'), el('span', phase)),
  el('div.live', el('span.who', { class: tone }, word), el('span.muted', detail))));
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
        s.title || (s.branch ? `Sesión en ${s.branch}` : `Sesión en ${s.repo ?? 'una carpeta'}`)),
      el('div.m', joinDot(s.repo, s.branch && s.title ? s.branch : null))),
      el('span.agent', TOOLS[s.tool] ?? s.tool),
      el('span.age', age(s.since, now)));
    row.menuTarget = { id: s.id, pinned: pins.some((p) => p.id === s.id), copy: s.roadmap && s.task ? `fdeck show ${s.roadmap}:${s.task}` : 'fdeck sessions' };
    return row;
  }));
}

function quietRows(cards, now) {
  return cards.map((card) => {
    const row = el('a.qrow', { href: hrefs.roadmap(card.id), 'data-nav': '', 'data-key': `done:${card.id}` },
      el('span', card.title), el('span', card.project === card.repo ? card.repo : joinDot(card.project, card.repo)),
      el('span', ago(card.updatedAt, now)));
    row.menuTarget = { id: card.id, pinned: card.pinned, roadmap: card.id, copy: `fdeck show ${card.ref}` };
    return row;
  });
}

// ---- board (zoom 1), and the project and repo screens that share its pieces ----

// `scope` narrows the board to a project or a repo. Returns the sections, filtered and focused.
function boardParts(board, view, scope = null) {
  const { filters, search, focus, now, hidden } = view;
  const inScope = (facets) => !scope || (scope.project ? facets.project === scope.project : facets.repos.includes(scope.repo));
  const keep = (facets, pinned) => inScope(facets) && matches(facets, filters, search) && (!focus || pinned);
  const pins = board.pins;
  const sessionPinned = (s) => pins.some((p) => p.id === s.id);
  const needs = board.needsYou.filter((i) => !hidden.has(i.session ?? i.task ?? i.roadmap) && keep(needsFacets(i, board), i.pinned));
  const questions = (board.questions ?? []).filter((q) => !hidden.has(q.roadmap) && keep(questionFacets(q, board), q.pinned));
  const live = board.cards.filter((c) => !c.snoozed && !hidden.has(c.id) && c.state !== 'done' && keep(cardFacets(c), c.pinned));
  const done = board.cards.filter((c) => c.state === 'done' && !hidden.has(c.id) && keep(cardFacets(c), c.pinned));
  const listed = new Set(board.needsYou.map((i) => i.session).filter(Boolean));
  const loose = board.loose.filter((s) => !listed.has(s.id) && !hidden.has(s.id) && keep(sessionFacets(s), sessionPinned(s)));
  // What focus leaves out, said once at the end.
  const outside = focus ? {
    needs: board.needsYou.filter((i) => inScope(needsFacets(i, board)) && !i.pinned).length,
    cards: board.cards.filter((c) => c.state !== 'done' && inScope(cardFacets(c)) && !c.pinned).length,
  } : null;
  return { needs, questions, live, done, loose, outside };
}

function focusRow(outside, view) {
  if (!outside || (!outside.needs && !outside.cards)) return null;
  const said = [outside.needs && `${outside.needs} te ${outside.needs === 1 ? 'espera' : 'esperan'}`, outside.cards && plural(outside.cards, 'roadmap', 'roadmaps')];
  return el('section.quiet', el('div.qrow.focusrow', el('span', `Fuera de foco: ${said.filter(Boolean).join(', ')}`),
    el('button.textbtn.link', { type: 'button', onclick: view.showAll }, 'Ver todo')));
}

function emptyState() {
  return el('div.empty',
    el('h1', 'Todavía no hay nada en vuelo'),
    el('p.muted', 'Flightdeck muestra los roadmaps de gutix y las sesiones de tus agentes. Faltan dos pasos.'),
    el('div.panel.steps',
      el('div.step', el('span.num', '1'), el('div', el('div.t', 'Conectar Claude Code y Cursor'),
        el('div.c.muted', 'Instala hooks que avisan cuándo un agente trabaja o te espera. No gastan tokens: ', el('span.mono', 'fdeck install')))),
      el('div.step', el('span.num', '2'), el('div', el('div.t', 'Planificar algo con gutix'),
        el('div.c.muted', 'Un roadmap aparece acá apenas existe: ', el('span.mono', '/gutix:feature-intake'))))));
}

export function boardScreen(board, view) {
  const { needs, questions, live, done, loose, outside } = boardParts(board, view);
  const nothing = !board.cards.length && !board.loose.length && !board.needsYou.length;
  const filtered = !needs.length && !questions.length && !live.length && !done.length && !loose.length;
  return {
    title: 'Flightdeck',
    body: nothing ? [emptyState()] : [
      needs.length ? section('Te esperan', needs.length, needsPanel(needs, board, view.now, view)) : null,
      questionRows(questions, board),
      live.length ? section('En vuelo', live.length, el('div.cards', live.map((c) => roadmapCard(c, view.now)))) : null,
      loose.length ? section('Sesiones sin tarea', loose.length, sessionRows(loose, view.now, board.pins)) : null,
      filtered && !outside ? el('section.quiet', el('div.qrow.focusrow', el('span', 'Nada coincide con los filtros'),
        el('button.textbtn.link', { type: 'button', onclick: view.clearFilters }, 'Limpiar filtros'))) : null,
      focusRow(outside, view),
      done.length ? el('section.quiet', el('h2', 'Terminados'), quietRows(done, view.now)) : null,
      board.warnings.length ? el('p.warn.muted', board.warnings.join(' · ')) : null,
    ],
  };
}

function band(seedGroup, seedKey, ...content) {
  return glass(el('div.band.glass', { 'data-group': seedGroup ?? '', 'data-seed': seedKey ?? '' }, el('div.wrap', ...content)));
}

const lastActivity = (cards, sessions) => {
  const times = [...cards.map((c) => c.updatedAt), ...sessions.map((s) => s.lastEvent)].map((t) => new Date(t).getTime()).filter(Number.isFinite);
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
};

export function projectScreen(board, view, name) {
  const { needs, questions, live, loose, outside } = boardParts(board, view, { project: name });
  const cards = board.cards.filter((c) => c.project === name);
  const sessions = allSessions(board).filter((s) => s.project === name && s.state !== 'ended');
  const repos = [...new Set([...cards.flatMap((c) => c.repos), ...sessions.map((s) => s.repo)].filter(Boolean))].sort();
  const last = lastActivity(cards, sessions);
  const repoRows = repos.map((repo) => {
    const mine = cards.filter((c) => c.repos.includes(repo) && c.state !== 'done');
    const here = sessions.filter((s) => s.repo === repo);
    const quiet = !mine.length && !here.length;
    const working = here.filter((s) => s.task).map((s) => s.task);
    const row = el('a.rrow', { href: hrefs.repo(repo), class: quiet ? 'q' : null, 'data-nav': '', 'data-key': `repo:${repo}` },
      el('span.name', repo),
      quiet ? el('span', 'Nada pendiente') : el('div.what', el('div.t', working.length ? working.join(', ') : joinDot(mine.map((c) => c.title))),
        el('div.m', working.length ? joinDot(mine.map((c) => c.title)) : joinDot(mine.map((c) => c.phase?.replace(/^Phase\s+/i, 'Fase '))))),
      el('span.muted', here.length ? joinDot(String(here.length), [...new Set(here.map((s) => TOOLS[s.tool]))].join(', ')) : '—'),
      el('span.muted.right', ago(lastActivity(cards.filter((c) => c.repos.includes(repo)), here), view.now) || '—'),
      el('span.chev', { 'aria-hidden': 'true' }, '›'));
    return row;
  });
  return {
    back: { label: 'Tablero', href: hrefs.board },
    title: name,
    band: band(name, '', el('div.muted', joinDot('Proyecto', plural(repos.length, 'repo', 'repos'))), el('h1', name),
      el('div.stats.muted', el('span', plural(cards.filter((c) => c.state !== 'done').length, 'roadmap en vuelo', 'roadmaps en vuelo')),
        el('span', plural(sessions.length, 'sesión', 'sesiones')), last ? el('span', `última actividad ${ago(last, view.now)}`) : null)),
    body: [
      needs.length ? section('Te esperan', needs.length, needsPanel(needs, board, view.now, view)) : null,
      questionRows(questions, board),
      repos.length ? section('Repos', repos.length, el('div.panel', repoRows)) : null,
      live.length ? section('Roadmaps', live.length, el('div.cards.two', live.map((c) => roadmapCard(c, view.now, { context: c.repos.join(', ') })))) : null,
      loose.length ? section('Sesiones sin tarea', loose.length, sessionRows(loose, view.now, board.pins)) : null,
      focusRow(outside, view),
    ],
  };
}

export function repoScreen(board, view, name, detail) {
  const { needs, questions, live, loose, outside } = boardParts(board, view, { repo: name });
  const project = board.cards.find((c) => c.repos.includes(name))?.project ?? allSessions(board).find((s) => s.repo === name)?.project ?? null;
  const branches = detail?.branches ?? null;
  return {
    back: project && project !== name ? { label: project, href: hrefs.project(project) } : { label: 'Tablero', href: hrefs.board },
    title: name,
    band: band(project, name, el('div.muted', joinDot(project !== name ? project : null, 'repo', detail?.head ? `${detail.head.branch} en ${detail.head.sha}` : null)),
      el('h1', name),
      el('div.stats.muted', el('span', plural(live.length, 'roadmap', 'roadmaps')),
        branches ? el('span', plural(branches.filter((b) => b.worktree && !b.main).length, 'worktree', 'worktrees')) : null,
        detail?.buildBytes ? el('span', `${size(detail.buildBytes)} en compilaciones`) : null)),
    body: [
      needs.length ? section('Te esperan', needs.length, needsPanel(needs, board, view.now, view)) : null,
      questionRows(questions, board),
      branches ? (branches.length ? section('Ramas y worktrees', branches.length + (detail.more ?? 0), branchRows(branches, view.now),
        detail.more ? el('p.muted.small.more', `y ${plural(detail.more, 'rama más', 'ramas más')}, las de menos actividad`) : null) : null)
        : el('section', el('h2', 'Ramas y worktrees'), view.loading('Leyendo las ramas')),
      live.length ? section('Roadmaps', live.length, el('div.cards.two', live.map((c) => roadmapCard(c, view.now, {
        context: c.repo === name ? joinDot(c.repos.length > 1 ? `${c.repos.length} repos` : null, 'plan en este repo') : `plan en ${c.repo}`,
      })))) : null,
      loose.length ? section('Sesiones sin tarea', loose.length, sessionRows(loose, view.now, board.pins)) : null,
      focusRow(outside, view),
    ],
  };
}

export const size = (bytes) =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1).replace('.', ',')} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;

function branchRows(branches, now) {
  return el('div.panel', branches.map((b) => {
    const quiet = !b.task && !b.session && !b.pr && !b.forgotten;
    const pr = b.pr ? `#${b.pr.number} ${{ OPEN: 'abierto', MERGED: 'mergeado', CLOSED: 'cerrado' }[b.pr.state] ?? ''}`.trim() : 'sin PR';
    const why = b.forgotten === 'merged' ? 'olvidada: su PR se mergeó' : b.forgotten === 'stale' ? `olvidada: sin commits ${ago(b.lastCommit, now)}` : null;
    return el('div.brow', { class: quiet ? 'q' : null },
      el('div.what', el('div.t.mono', b.branch ?? 'sin rama'), el('div.m', joinDot(b.task ? `${b.task.tid} · ${b.task.title}` : 'sin tarea', why, b.main ? 'checkout principal' : null))),
      el('span.muted', b.worktree && !b.main ? b.worktree : '—'),
      el('span.muted', b.session ? joinDot(TOOLS[b.session.tool], sessionWords(b.session)[0].toLowerCase()) : '—'),
      el('span.muted', pr),
      el('span.muted.right', b.bytes === null || b.bytes === undefined ? '—' : size(b.bytes)));
  }));
}

// ---- roadmap (zoom 2) ----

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
  const detail = joinDot(task.depends && task.depends !== '—' ? `espera ${task.depends}` : null, task.note);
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
    const name = task.phase ?? 'Tareas';
    let phase = phases.find((p) => p.name === name);
    if (!phase) phases.push((phase = { name, tasks: [] }));
    phase.tasks.push(task);
  }
  const finished = phases.filter((p) => p.tasks.every((t) => DONE.has(t.status)));
  const open = phases.filter((p) => !finished.includes(p));
  const count = (pred) => roadmap.tasks.filter(pred).length;
  const todo = count((t) => !DONE.has(t.status) && t.status !== 'in progress');
  const statuses = roadmap.tasks.map((t) => t.status);
  const fase = (name) => name.replace(/^Phase\s+(\S+?):?\s+/i, 'Fase $1 · ');
  const staleRelease = roadmap.staleReleasePulls ?? [];
  const releases = [...unlessStale(roadmap.releasePulls, staleRelease).map((p) => ({ pull: p })), ...staleRelease.map((old) => ({ old })),
    ...roadmap.releases.map((text) => ({ text }))];
  const tasksBody = el('div.cols',
    el('div',
      finished.length ? el('div.panel.quiet.phases', finished.map((p) => el('div.phase-q', el('span', fase(p.name)),
        el('span', `${p.tasks.length} de ${p.tasks.length}`)))) : null,
      open.map((p) => el('section', el('h2', fase(p.name)), el('div.panel', p.tasks.map((t) => taskRow(t, roadmap, view.now))))),
      !roadmap.tasks.length ? el('p.muted', roadmap.error ? `No se pudo leer la tabla de tareas: ${roadmap.error}` : 'Este roadmap no tiene tareas.') : null),
    el('div.side',
      releases.length ? el('div.panel', el('h3', 'Release'), releases.map(({ pull, old, text }) => pull
        ? el('dl.kv', el('dt', 'PR'), el('dd', pull.url ? el('a', { href: pull.url, target: '_blank', rel: 'noopener noreferrer' }, `#${pull.number}`) : `#${pull.number}`,
          ` ${pullState(pull)}`), el('dt', 'Rama'), el('dd.mono', pull.headRefName ?? '—'), checkRows(pull))
        : el('p.rel', old ? staleMark(old, view.now) : inline(text)))) : null,
      roadmap.openQuestions.length ? el('div.panel', el('h3', 'Preguntas abiertas ', el('span.muted.light', String(roadmap.openQuestions.length))),
        roadmap.openQuestions.map((q) => el('div.oq', inline(typeof q === 'string' ? q : q.text ?? '')))) : null,
    ));
  const node = {
    back: { label: roadmap.project && roadmap.project !== roadmap.repo ? roadmap.project : 'Tablero', href: roadmap.project && roadmap.project !== roadmap.repo ? hrefs.project(roadmap.project) : hrefs.board },
    title: roadmap.title,
    center: el('div.seg', { role: 'group', 'aria-label': 'Vista' },
      el('a', { href: hrefs.roadmap(roadmap.id), 'aria-current': plan ? null : 'page' }, 'Tareas'),
      el('a', { href: hrefs.roadmap(roadmap.id, true), 'aria-current': plan ? 'page' : null }, 'Plan')),
    band: band(roadmap.project, roadmap.project === roadmap.repo ? '' : roadmap.repo, el('div.rhead',
      el('div', el('div.muted', joinDot(roadmap.project !== roadmap.repo ? roadmap.project : null, roadmap.repos.join(', '),
        /^local\b/i.test(roadmap.plan ?? '') ? 'plan local' : null)),
        el('h1', inline(roadmap.title)), roadmap.goal ? el('p.goal', inline(roadmap.goal)) : null),
      roadmap.tasks.length ? el('div.prog', segments(statuses, true),
        el('div.muted', joinDot(`${count((t) => DONE.has(t.status))} terminadas`, roadmap.inProgress ? `${roadmap.inProgress} en progreso` : null, todo ? `${todo} por hacer` : null))) : null)),
    body: [plan ? el('div.panel.md', markdown(roadmap.markdown ?? 'No se pudo leer el archivo.')) : tasksBody],
  };
  return node;
}

// ---- task (zoom 3) ----

const pullState = (pull) => (pull.isDraft ? 'borrador' : { OPEN: 'abierto', MERGED: 'mergeado', CLOSED: 'cerrado' }[pull.state] ?? 'sin leer');

// Checks that never started failed nothing, but they did not pass either: said apart, and the passes are not "all green".
function checks(pull) {
  const c = pull.checks;
  if (!c) return el('span.muted', 'sin leer');
  if (c.failing?.length) return el('span.s-fail', `falla ${c.failing.join(', ')}`);
  const idle = c.notStarted?.length ?? 0;
  const said = [
    c.pending && `${c.pending} pendientes`,
    c.passed && `${c.passed} en verde`,
    idle && `${idle} ${idle === 1 ? 'no arrancó' : 'no arrancaron'}`,
  ].filter(Boolean);
  if (!said.length) return el('span.muted', 'sin checks');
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
  permission: 'pide permiso', working: 'está trabajando', silent: 'no da señales', ended: 'terminó',
  asked: 'te preguntó algo', done: 'espera integrar', idle: 'terminó su turno',
};

function runRow(run, now) {
  const scope = run.scope === 'affected' ? 'Lo que toca la rama' : 'Suite completa';
  const secs = run.seconds;
  const took = secs === null ? null : secs >= 60 ? `${Math.floor(secs / 60)} min ${secs % 60} s` : `${secs} s`;
  const result = run.state === 'failed' ? (run.failed ? plural(run.failed, 'falla', 'fallas') : 'falló')
    : run.state === 'passed' ? 'sin fallas' : run.state === 'running' ? 'corriendo' : run.state;
  const failure = run.failure && !run.failure.error
    ? [run.failure.file && `${run.failure.file}${run.failure.line ? `:${run.failure.line}` : ''}`, run.failure.title, run.failure.message].filter(Boolean).join(' ')
    : null;
  return el('div.run',
    el('div.r1', el('b', joinDot(scope, run.suite)), el('span.muted', run.started ? ago(run.started, now) : '')),
    el('div.r2', { class: run.state === 'failed' ? 's-fail' : null }, joinDot(run.tests ? plural(run.tests, 'test', 'tests') : null, took, result, run.infra ? 'falla de infraestructura' : null)),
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
  const phase = task.phase ? task.phase.replace(/^Phase\s+(\S+?):?\s.*$/i, 'Fase $1') : null;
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
        : el('span.muted', 'Ninguna sesión trabaja en esta tarea')),
      el('div.sub', task.branch ? el('span.mono', task.branch) : null, task.baseBranch ? el('span', '→ ', el('span.mono', task.baseBranch)) : null,
        task.criteria.length ? el('span', `${checked} de ${task.criteria.length} criterios`) : null)),
    el('div.acts',
      target.id ? el('button.btn', { type: 'button', onclick: (e) => view.snoozeMenu(e.currentTarget, target) }, 'Posponer') : null,
      close && finished ? el('button.btn.w', { type: 'button', onclick: () => view.closeTask(close) }, 'Cerrar tarea…') : null,
      pull?.url ? el('a.btn', { href: pull.url, target: '_blank', rel: 'noopener noreferrer', class: open || answer ? null : 'primary' }, 'Ver PR') : null,
      answer ? answerButton(answer, view, { primary: !open }) : null,
      open ? openButton(open, view, { primary: true, key: `open:${open}` }) : null));
  sessionPanel.menuTarget = target;
  const criteria = task.criteria.map((c) => {
    const ev = evidence(c.text, task.result);
    const failing = !c.checked && ev.line && /\b(fail|falla|fallas|failed)\b/i.test(ev.line);
    const text = c.text.replace(/\s+[—-]+\s+`[^`]+`\s*$/, '');
    return el('div.citem', { class: c.checked ? 'ok' : failing ? 'fail' : null },
      el('span.box', { role: 'img', 'aria-label': c.checked ? 'cumplido' : failing ? 'falla' : 'pendiente' }),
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
      sessionPanel,
      el('div.cols',
        el('div',
          task.goal ? [el('h3', 'Objetivo'), el('div.para', markdown(task.goal))] : null,
          task.scope ? [el('h3', 'Alcance'), el('div.para.md', markdown(task.scope))] : null,
          el('h3', 'Criterios de aceptación'),
          task.criteria.length ? el('div.panel.crit', criteria) : el('p.muted', task.file ? 'El archivo de la tarea no tiene criterios.' : 'Esta tarea no tiene archivo.')),
        el('div.side',
          el('div.panel', el('h3', 'Pull request'), el('dl.kv',
            el('dt', 'Estado'), said.length ? el('dd', said) : el('dd.muted', task.prKnown ? 'sin PR todavía' : 'sin leer: gh no respondió'),
            pull ? checkRows(pull) : null,
            el('dt', 'Base'), el('dd.mono', pull?.baseRefName ?? task.baseBranch ?? '—'),
            task.depends && task.depends !== '—' ? [el('dt', 'Depende de'), el('dd', task.depends)] : null,
            card ? [el('dt', 'Roadmap'), el('dd', el('a', { href: hrefs.roadmap(card.id) }, card.title))] : null)),
          el('div.panel', el('h3', 'Checks previstos'), planned.length
            ? el('ul.planned', planned.map((p) => el('li', el('span', p.kind), ' · ', el('span.mono', p.command))))
            : el('p.muted.small', 'Los criterios no nombran ningún comando.')),
          el('div.panel.runs', el('h3', 'Corridas de localci'),
            runs === 'unknown' ? el('p.muted.small', 'localci no respondió: no se pueden mostrar sus corridas.')
              : !runs.length ? el('p.muted.small', 'Ninguna corrida para esta rama.')
                : runs.map((r) => runRow(r, view.now))))),
    ],
    menu: target,
  };
}

export { STATES };
