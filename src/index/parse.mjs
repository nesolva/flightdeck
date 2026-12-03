// Parser for gutix roadmaps and task files. It reads what is written and never guesses: a task table it cannot
// read makes the roadmap `unparsed`, with the reason.

// Bump when the parsed shape changes, so reindex re-reads files whose mtime did not move.
export const PARSER_VERSION = 4;
// A larger Markdown file is not read.
export const MAX_BYTES = 2 * 1024 * 1024;

const PHASES_HEADING = /^phases and tasks\b/i;
// No file without these words holds the heading, so the rest of the Markdown under a root costs one search each.
const PHASES_WORDS = /phases and tasks/i;
// A line above the first `##` that retires the whole roadmap.
const REPLACED_LINE = /^status\s*:.*\b(deprecated|superseded)\b/i;
// `done` closes a row only alone or with a note after a comma: "done soon" says something else.
const DONE = /^done\s*(?:$|,)/;
// The statuses that close a row, and those that park it. Every module reads these.
export const CLOSED = new Set(['merged', 'dropped', 'cancelled', 'done']);
export const PARKED = new Set(['deferred']);
// What a task id looks like, wherever one is read: a table row, a session title, a pull request.
export const ID_PATTERN = '[A-Z][A-Z0-9]{0,5}-\\d+[a-z]?';
const TASK_ID = new RegExp(`^${ID_PATTERN}$`);
const BARE_TASK_ID = new RegExp(`^(${ID_PATTERN})(?=$|[\\s:.,])[\\s:.]*(.*)$`);
// Older roadmaps write the release line as text; today's write it as a comment.
const RELEASE_LINE = /^Release PR:/;
const LINK = /\[([^\]]*)\]\(([^)\s]+)\)/g;
const KNOWN_STATUSES = [
  'changes asked',
  'in progress',
  'needs you',
  'integrated',
  'cancelled',
  'canceled',
  'deferred',
  'dropped',
  'blocked',
  'merged',
  'ready',
  'todo',
];

// Replaces the content of inline code spans with filler of the same length, so `|` and `<!--` inside backticks
// are not read as table or comment syntax.
function maskCode(line) {
  return line.replace(/(`+)(.+?)\1/g, (_, ticks, body) => ticks + 'x'.repeat(body.length) + ticks);
}

// Splits a document into lines with HTML comments and fenced code removed. Line numbers are preserved, and each
// comment keeps the index of the line it starts on.
export function readLines(text) {
  const lines = [];
  const comments = [];
  let comment = null;
  let commentLine = 0;
  let fence = null;
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    if (comment === null) {
      const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(raw);
      if (fence) {
        if (marker && marker[1].startsWith(fence)) fence = null;
        lines.push({ text: '', fenced: raw });
        continue;
      }
      if (marker) {
        fence = marker[1];
        lines.push({ text: '', fenced: raw });
        continue;
      }
    }
    const masked = maskCode(raw);
    let kept = '';
    let at = 0;
    while (at <= raw.length) {
      if (comment === null) {
        const open = masked.indexOf('<!--', at);
        if (open === -1) {
          kept += raw.slice(at);
          break;
        }
        kept += raw.slice(at, open);
        comment = '';
        commentLine = lines.length;
        at = open + 4;
      } else {
        const close = raw.indexOf('-->', at);
        if (close === -1) {
          comment += raw.slice(at) + ' ';
          break;
        }
        comment += raw.slice(at, close);
        comments.push({ text: squash(comment), line: commentLine });
        comment = null;
        at = close + 3;
      }
    }
    lines.push({ text: kept, fenced: null });
  }
  return { lines, comments };
}

function squash(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function heading(text) {
  const match = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(text);
  return match ? { level: match[1].length, title: match[2] } : null;
}

export function splitRow(line) {
  const trimmed = line.trim();
  const masked = maskCode(trimmed);
  const cells = [];
  let start = 0;
  for (let i = 0; i < masked.length; i++) {
    if (masked[i] === '|' && masked[i - 1] !== '\\') {
      cells.push(trimmed.slice(start, i));
      start = i + 1;
    }
  }
  cells.push(trimmed.slice(start));
  if (trimmed.startsWith('|')) cells.shift();
  if (cells.length && cells.at(-1).trim() === '') cells.pop();
  return cells.map((cell) => cell.replaceAll('\\|', '|').trim());
}

const isSeparator = (line) => {
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell));
};

export function normalizeStatus(cell) {
  const text = cell.replace(/[*_~`]/g, '').trim().toLowerCase();
  if (DONE.test(text)) return 'done';
  const known = KNOWN_STATUSES.find((status) => text === status || new RegExp(`^${status}\\b`).test(text));
  if (!known) return 'other';
  return known === 'canceled' ? 'cancelled' : known;
}

function parseTaskCell(cell) {
  const plain = cell.replace(/\*\*|~~/g, '').trim();
  for (const match of plain.matchAll(LINK)) {
    const label = match[1].replace(/`/g, '').trim();
    if (!TASK_ID.test(label)) continue;
    const before = plain.slice(0, match.index).trim();
    const after = plain.slice(match.index + match[0].length).trim();
    return { id: label, link: match[2], title: [before, after].filter(Boolean).join(' ') };
  }
  const bare = BARE_TASK_ID.exec(plain);
  if (bare) return { id: bare[1], link: null, title: bare[2].trim() };
  return { id: null, link: null, title: plain };
}

function parsePrs(cell) {
  const prs = [];
  const rest = cell.replace(LINK, (_, label, url) => {
    prs.push({ label: label.trim(), url });
    return ' ';
  });
  for (const [token] of rest.matchAll(/https?:\/\/[^\s,;)<>]+|(?:[\w.-]+\/[\w.-]+)?#\d+/g)) {
    prs.push(token.startsWith('http') ? { label: token, url: token } : { label: token, url: null });
  }
  return prs;
}

// Reads one table block. Returns null when it is not a task table (it has no Task and Status columns).
function readTaskTable(block, phase) {
  const header = splitRow(block[0].text).map((cell) => cell.replace(/[*_`]/g, '').trim().toLowerCase());
  const column = (...names) => header.findIndex((cell) => names.includes(cell));
  const at = {
    task: column('task'),
    status: column('status'),
    repo: column('repo'),
    depends: column('depends on', 'depends'),
    pr: column('pr', 'prs'),
    note: column('note', 'notes'),
  };
  if (at.task === -1 || at.status === -1) return null;
  if (block.length < 2 || !isSeparator(block[1].text)) {
    return { rows: [], error: `line ${block[0].number}: task table has no separator row under its header` };
  }
  const rows = [];
  for (const { text, number } of block.slice(2)) {
    const cells = splitRow(text);
    if (cells.every((cell) => cell === '')) continue;
    const rawStatus = cells[at.status] ?? '';
    const status = normalizeStatus(rawStatus);
    // A row with the wrong number of cells is only trusted when its status still reads where it should.
    if (cells.length !== header.length && status === 'other') {
      return { rows: [], error: `line ${number}: row has ${cells.length} cells, header has ${header.length}` };
    }
    const cell = (index) => (index === -1 ? '' : (cells[index] ?? ''));
    const dash = (value) => (/^(—|–|-)?$/.test(value) ? '' : value);
    // What follows `done,` says how it ended, so it is kept with the row's note.
    const outcome = status === 'done' && rawStatus.includes(',')
      ? rawStatus.slice(rawStatus.indexOf(',') + 1).replace(/\*\*|~~/g, '').trim()
      : '';
    rows.push({
      ...parseTaskCell(cell(at.task)),
      repo: dash(cell(at.repo)),
      depends: dash(cell(at.depends)),
      status,
      rawStatus,
      prs: parsePrs(cell(at.pr)),
      note: [outcome, dash(cell(at.note))].filter(Boolean).join(' · '),
      phase,
    });
  }
  return { rows, error: null };
}

// Top-level list items of a section, with their continuation lines.
function listItems(lines) {
  const items = [];
  let open = false;
  for (const { text } of lines) {
    const bullet = /^ ?(?:[-*+]|\d+\.)\s+(.*)$/.exec(text);
    if (bullet) {
      items.push(bullet[1]);
      open = true;
    } else if (open && /^\s+\S/.test(text)) {
      items[items.length - 1] += ` ${text.trim()}`;
    } else {
      open = false;
    }
  }
  return items.map(squash);
}

// A struck question is closed even when the reason it was closed follows.
const isOpenQuestion = (item) => item !== '' && !/^(none\b|n\/a\b|—$|<|~~(?!\s).*?~~|\[[xX]\])/i.test(item);

function firstParagraph(lines) {
  const paragraph = [];
  for (const { text } of lines) {
    if (text.trim() === '') {
      if (paragraph.length) break;
    } else if (heading(text)) {
      break;
    } else {
      paragraph.push(text);
    }
  }
  return squash(paragraph.join(' '));
}

// Returns null for a file that is not a gutix roadmap (no `## Phases and tasks` heading).
export function parseRoadmap(text) {
  if (!PHASES_WORDS.test(text)) return null;
  const { lines, comments } = readLines(text);
  lines.forEach((line, index) => (line.number = index + 1));

  let title = null;
  let plan = null;
  const sections = [];
  // The `##` section and the `###` title each line is under.
  const places = [];
  let section = null;
  let phase = null;
  for (const line of lines) {
    const head = heading(line.text);
    if (head?.level === 1 && title === null) {
      title = head.title.replace(/\s*(?::|—|–|\s-)\s*roadmap\s*$/i, '');
    } else if (head?.level === 2) {
      section = { title: head.title, lines: [] };
      sections.push(section);
      phase = null;
    } else {
      if (head?.level === 3) phase = head.title;
      if (section) section.lines.push({ ...line, phase });
      else if (plan === null) plan = /^Plan:\s*(.+?)\s*$/.exec(line.text)?.[1] ?? null;
    }
    places.push({ section, phase });
  }
  const phasesSection = sections.find((s) => PHASES_HEADING.test(s.title));
  if (!phasesSection) return null;
  const preamble = lines.slice(0, lines.findIndex((line) => heading(line.text)?.level === 2));
  const replaced = preamble.some((line) => REPLACED_LINE.test(line.text.replace(/[*_]/g, '').trim()));

  // Task tables are recognised by their header, wherever they are: some roadmaps keep extra tracks under their
  // own `##` headings. `Phases and tasks` goes first, so its row wins when an id repeats elsewhere.
  const tasks = [];
  const seen = new Set();
  let error = null;
  let readable = 0;
  let readableInPhases = 0;
  let unreadableInPhases = 0;
  for (const current of [phasesSection, ...sections.filter((s) => s !== phasesSection)]) {
    let block = [];
    const flush = () => {
      if (!block.length) return;
      const fallback = current === phasesSection ? null : current.title;
      const table = readTaskTable(block, block[0].phase ?? fallback);
      if (table) {
        readable += table.error ? 0 : 1;
        if (current === phasesSection && !table.error) readableInPhases += 1;
        error ??= table.error;
        for (const row of table.rows) {
          if (row.id && seen.has(row.id)) continue;
          if (row.id) seen.add(row.id);
          tasks.push(row);
        }
      } else if (current === phasesSection) {
        unreadableInPhases += 1;
      }
      block = [];
    };
    for (const line of current.lines) {
      if (/^\s{0,3}\|/.test(line.text)) block.push(line);
      else flush();
    }
    flush();
  }
  if (!error && unreadableInPhases && !readableInPhases) {
    // A table under the heading that cannot be read is not made up for by one found elsewhere.
    error = 'no table with Task and Status columns under "Phases and tasks"';
  } else if (!error && !tasks.length) {
    error = readable ? 'task tables have no rows' : 'no task table under "Phases and tasks"';
  }

  // A release line belongs where a row would: its `###`, else the title of a `##` other than "Phases and tasks".
  const phaseOfLine = ({ section: under, phase: h3 }) => h3 ?? (under === phasesSection ? null : (under?.title ?? null));
  const releases = [
    ...comments
      .filter((comment) => /^release\b/i.test(comment.text))
      .map((comment) => ({ text: comment.text, phase: phaseOfLine(places[comment.line]) })),
    ...phasesSection.lines
      .filter((line) => RELEASE_LINE.test(line.text))
      .map((line) => ({ text: squash(line.text), phase: line.phase })),
  ];

  const sectionNamed = (pattern) => sections.find((s) => pattern.test(s.title))?.lines ?? [];
  const planPath = plan?.split('·').map((part) => part.trim()).find((part) => /^(~|\/)/.test(part)) ?? null;
  return {
    title,
    plan,
    planPath,
    goal: firstParagraph(sectionNamed(/^goal\b/i)),
    releases: releases.map((release) => release.text),
    // One per entry of `releases`, in its order.
    releasePhases: releases.map((release) => release.phase),
    phases: [...new Set(tasks.map((task) => task.phase).filter(Boolean))],
    tasks: error ? [] : tasks,
    questions: listItems(sectionNamed(/^open questions\b/i)).filter(isOpenQuestion),
    replaced,
    error,
  };
}

const HEADER_FIELDS = { branch: 'branch', 'base branch': 'baseBranch', gate: 'gate', 'review tier': 'reviewTier' };

function headerFields(lines) {
  const joined = [];
  for (const { text } of lines) {
    if (/^\s+\S/.test(text) && joined.length) joined[joined.length - 1] += ` ${text.trim()}`;
    else joined.push(text);
  }
  const fields = { branch: null, baseBranch: null, gate: null, reviewTier: null };
  for (const line of joined) {
    const parts = line.split(/\*\*([^*]+?):\*\*/);
    for (let i = 1; i < parts.length; i += 2) {
      const key = HEADER_FIELDS[parts[i].trim().toLowerCase()];
      let value = squash(parts[i + 1].replace(/\s*·\s*$/, ''));
      if (key === 'branch' || key === 'baseBranch') value = value.replace(/\s+\(.*$/, '').replace(/`/g, '');
      if (key && value) fields[key] ??= value;
    }
  }
  return fields;
}

// The branch the worker says it worked on, from its Result: hosts name it themselves, so it is often not the one
// `Branch:` planned. Read from the stored Result, so an index built before this needs no reindex.
export function resultBranch(result) {
  for (const { text } of readLines(result ?? '').lines) {
    const found = /^\*\*Branch to integrate:\*\*\s*`([^`\s]+)`/.exec(text);
    if (found) return found[1];
  }
  return null;
}

// The branches a task file names for its own work: the one `Branch:` planned and the one its Result says was used.
export const taskBranches = (detail) => [detail?.branch, resultBranch(detail?.result)].filter(Boolean);

export function parseTaskFile(text) {
  const { lines } = readLines(text);
  // Fenced blocks are kept in section bodies (a Result often quotes output) but never read as headings.
  const body = (part) => part.map((line) => line.fenced ?? line.text).join('\n').trim() || null;
  const h2 = [];
  lines.forEach((line, index) => {
    const head = heading(line.text);
    if (head?.level === 2) h2.push({ title: head.title, index });
  });
  const section = (pattern, toEnd = false) => {
    const found = h2.findIndex((h) => pattern.test(h.title));
    if (found === -1) return [];
    const end = toEnd ? lines.length : (h2[found + 1]?.index ?? lines.length);
    return lines.slice(h2[found].index + 1, end);
  };

  const criteria = [];
  let open = false;
  for (const { text: line } of section(/^acceptance criteria\b/i)) {
    const box = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    if (box) {
      criteria.push({ checked: box[1] !== ' ', text: squash(box[2]) });
      open = true;
    } else if (open && /^\s+(?![-*+]\s)\S/.test(line)) {
      criteria.at(-1).text += ` ${squash(line)}`;
    } else {
      open = false;
    }
  }

  const title = lines.map((line) => heading(line.text)).find((head) => head?.level === 1)?.title ?? null;
  return {
    title,
    ...headerFields(lines.slice(0, h2[0]?.index ?? lines.length)),
    goal: body(section(/^goal\b/i)),
    criteria,
    result: body(section(/^result\b/i, true)),
  };
}
