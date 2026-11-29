// The shell: a plain list of /api/board, kept fresh by the event stream. The board's design comes later.
const root = document.getElementById('board');
const boot = document.querySelector('meta[name="flightdeck-boot"]').content;
const LOOSE_ROWS = 5;
const SESSION_WORDS = { working: 'working', waiting: 'waiting', permission: 'permission', silent: 'silent' };
const TONES = {
  permission: 'orange', asked: 'accent', ready: 'green', check: 'red', failing: 'red', blocked: 'amber',
  'changes asked': 'amber', stuck: 'amber', working: 'accent',
};

// Text only ever goes in as text: titles and questions come from files and agents.
function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((child) => child !== null && child !== ''));
  return node;
}

const row = (mark, tone, title, meta) =>
  el('li', 'row',
    el('span', `mark ${tone ?? ''}`, mark),
    el('span', 'text', el('span', 'title', title), el('span', 'meta', meta)));

const where = (...parts) => parts.filter(Boolean).join(' · ');

function needRow(item) {
  const ref = item.ref ? `${item.ref}${item.id && item.kind !== 'question' ? `:${item.id}` : ''}` : null;
  const word = item.kind === 'question' ? 'question' : item.kind === 'check' ? 'failing' : item.status;
  let title = item.title;
  if (item.kind === 'question' && item.count > 1) title = `${item.title} (${item.count} open)`;
  if (item.kind === 'ready') title = `PR #${item.pr} is ready to integrate: ${item.title}`;
  if (item.kind === 'check') title = `PR #${item.pr}: ${item.checks.join(', ')}`;
  return row(word, TONES[word], title, where(item.project, ref, item.kind === 'session' ? item.tool : null));
}

// A card already listed above says nothing more about needing you: its row shows progress only.
const cardRow = (card) =>
  row(`${card.merged}/${card.total}`, 'count', card.title,
    where(card.project, card.ref, card.state === 'needs you' ? null : card.state));

const sessionRow = (session) =>
  row(SESSION_WORDS[session.state] ?? session.state, TONES[session.state], session.title || session.branch || session.repo || 'Session',
    where(session.project, session.tool));

function section(label, rows, className = '') {
  return rows.length ? el('section', className, el('h2', '', label), el('ul', '', ...rows)) : null;
}

function render(board) {
  const waiting = board.needsYou.length;
  const loose = board.loose.filter((session) => !board.needsYou.some((item) => item.session === session.id));
  const head = el('header', '',
    el('h1', '', waiting ? `${waiting} waiting on you` : 'Nothing is waiting on you'),
    ...board.warnings.map((warning) => el('p', 'warning', warning)));
  root.replaceChildren(...[
    head,
    waiting ? el('section', 'needs', el('ul', '', ...board.needsYou.map(needRow))) : null,
    section('Roadmaps', board.cards.filter((card) => !card.snoozed).map(cardRow), 'quiet'),
    section('Other sessions', loose.slice(0, LOOSE_ROWS).map(sessionRow), 'quiet'),
    loose.length > LOOSE_ROWS ? el('p', 'meta more', `and ${loose.length - LOOSE_ROWS} more: fdeck sessions`) : null,
    !board.cards.length && !loose.length
      ? el('p', 'meta more', 'No roadmaps yet. Run fdeck reindex, then check the roots in config.json.') : null,
  ].filter(Boolean));
}

let loading = false;
let again = false;
async function load() {
  // One request at a time; a change during it asks once more.
  if (loading) {
    again = true;
    return;
  }
  loading = true;
  try {
    const answer = await fetch('/api/board');
    if (!answer.ok) throw new Error(String(answer.status));
    render(await answer.json());
  } catch {
    root.replaceChildren(el('header', '', el('h1', '', 'The board could not be read'),
      el('p', 'warning', 'Run fdeck app again. It will retry on the next change.')));
  } finally {
    loading = false;
    if (again) {
      again = false;
      load();
    }
  }
}

const events = new EventSource('/api/events');
// A new start has a new token: only a new page has it.
events.addEventListener('hello', (event) => (JSON.parse(event.data).boot === boot ? load() : location.reload()));
events.addEventListener('board', load);

navigator.serviceWorker?.register('/sw.js').catch(() => {});
load();
