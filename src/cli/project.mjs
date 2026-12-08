import { daemonBeat, isAlive } from '../collect/keeper.mjs';
import { projectRepos } from '../collect/project-view.mjs';
import { repoRows } from '../collect/signals.mjs';
import { homeDir, loadConfig } from '../index/config.mjs';
import { openIndex } from '../index/db.mjs';
import { globMatcher } from '../index/glob.mjs';
import { hiddenAsOld } from '../index/state.mjs';
import { changeConfig } from './config.mjs';
import { roadmapLine, roadmapObject } from './_format.mjs';
import { ghDebug, readIndex } from './_index.mjs';
import { needsLines, needsList } from './_needs.mjs';
import { CliError, capped, truncate } from './_output.mjs';
import { age, sessionObject } from './_sessions.mjs';

// The names of the main checkouts the index holds, or null with no index: unknown, never "none".
async function repoNames(home) {
  const db = await openIndex(home, { create: false });
  if (!db) return null;
  const names = db.prepare('SELECT DISTINCT name FROM repos WHERE main = 1').all().map((r) => r.name).sort();
  db.close();
  return names;
}

async function projectsNow(ctx) {
  const home = homeDir(ctx.env);
  const { projects = {} } = loadConfig(home, { warn: ctx.warn });
  const names = await repoNames(home);
  return Object.entries(projects).map(([name, globs]) => ({ name, globs, repos: names && names.filter(globMatcher(globs)) }));
}

function line({ name, globs, repos }) {
  const held = repos === null
    ? 'repos unknown (no index yet: run fdeck reindex)'
    : `${repos.length} ${repos.length === 1 ? 'repo' : 'repos'}${repos.length ? `: ${repos.join(', ')}` : ''}`;
  return `${name}  ${globs.join(' ')}  · ${held}`;
}

const printOne = (ctx, project) => (ctx.values.json ? ctx.json({ type: 'project', ...project }) : ctx.print(line(project)));

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const unknown = (value) => value ?? '?';

function repoLine(repo) {
  const { head, dirty, ahead, behind, pulls } = repo;
  const where = head ? `${head.branch ?? 'detached'} ${unknown(head.sha)}` : '? ?';
  const state = dirty === null ? '?' : dirty ? 'dirty' : 'clean';
  // With git unreadable the upstream is unknown too, and only a readable repo can have none.
  const upstream = ahead === null ? (head ? 'no upstream' : 'ahead ? behind ?') : `ahead ${ahead} behind ${behind}`;
  const prs = pulls.open === null
    ? 'PRs unknown'
    : `${pulls.open.length} open, ${unknown(pulls.reviewRequested?.length)} review, ${unknown(pulls.abandoned?.length)} abandoned`;
  return `repo  ${repo.name}  ${where}  ${state}  ${upstream}  ${prs}`;
}

const pullLine = (kind, pull, now) =>
  `${kind.padEnd(9)}  ${pull.repo}#${pull.number}  ${unknown(pull.author)}  ${age(pull.updatedAt, now)}  ${pull.isDraft ? 'draft  ' : ''}${truncate(pull.title, 70)}`;

// The project's repos, then what waits on you and its roadmaps. A "waiting" item belongs to the project of its
// roadmap, or of its session when the session is loose.
async function show(ctx, name) {
  const index = await readIndex(ctx, { quiet: true });
  const { db, config, roadmaps, sessions, roots, now } = index;
  const view = await projectRepos(name, {
    db, config, env: ctx.env, now, debug: ghDebug(ctx), keptWarm: isAlive(daemonBeat(db), now),
  });
  if (!view) {
    ctx.warn(`no project "${name}" in the index`);
    return 3;
  }
  // The repos this prints, not every indexed repo: gh warnings about the others are not its business.
  index.warningsFor(repoRows(db).filter((row) => row.project === name).map((row) => row.identity)).forEach(ctx.warn);
  view.warnings.forEach(ctx.warn);
  const own = roadmaps.filter((roadmap) => roadmap.project === name
    && !hiddenAsOld(roadmap, { now, doneHiddenDays: config.doneHiddenDays }));
  const live = sessions.filter((session) => session.project === name && session.state !== 'ended');
  const sessionProject = (item) => sessions.find((s) => s.tool === item.tool && s.sessionId === item.sessionId)?.project;
  const waits = needsList(roadmaps, sessions, roots, null, (item, roadmap) =>
    ({ ...item, project: roadmap ? roadmap.project : sessionProject(item) ?? null }))
    .filter((item) => item.project === name)
    .map(({ project, ...item }) => item);

  if (ctx.values.json) {
    ctx.json({
      type: 'project-view',
      name,
      configured: view.configured,
      repos: view.repos,
      roadmaps: own.map(roadmapObject),
      sessions: live.map(sessionObject),
      waits: waits.map((item) => ({ type: 'needs-you', ...item })),
    });
    return 0;
  }
  const head = `${name}  ${view.configured ? 'configured' : 'not configured: PRs are read only for projects in config.json'}`
    + ` · ${count(view.repos.length, 'repo')} · ${count(own.length, 'roadmap')} · ${count(live.length, 'session')} · ${waits.length} waiting`;
  const asked = view.repos.flatMap((repo) => repo.pulls.reviewRequested ?? []).map((pull) => pullLine('review', pull, now));
  const abandoned = view.repos.flatMap((repo) => repo.pulls.abandoned ?? []).map((pull) => pullLine('abandoned', pull, now));
  const lines = [head, ...view.repos.map(repoLine), ...asked, ...abandoned, ...needsLines(waits), ...own.map(roadmapLine)];
  capped(lines, { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
  return 0;
}

// Each action says whether its arguments are the right number.
const ACTIONS = {
  list: {
    takes: (args) => !args.length,
    async run(ctx) {
      const projects = await projectsNow(ctx);
      if (ctx.values.json) projects.forEach((project) => printOne(ctx, project));
      else capped(projects.map(line), { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
      return projects.length ? 0 : 3;
    },
  },
  set: {
    takes: (args) => args.length >= 2,
    async run(ctx, name, ...globs) {
      await changeConfig(ctx, (user) => ({ projects: { ...user.projects, [name]: globs } }));
      printOne(ctx, (await projectsNow(ctx)).find((project) => project.name === name));
      return 0;
    },
  },
  show: {
    takes: (args) => args.length === 1,
    run: show,
  },
  rm: {
    takes: (args) => args.length === 1,
    async run(ctx, name) {
      const removed = await changeConfig(ctx, (user) => {
        if (!Object.hasOwn(user.projects ?? {}, name)) return null;
        const { [name]: gone, ...kept } = user.projects;
        return { projects: kept };
      });
      if (removed) return 0;
      ctx.warn(`no project "${name}"`);
      return 3;
    },
  },
};

export default {
  summary: 'list, set, remove or show the projects in config.json',
  usage: 'fdeck project list|set <name> <repo-glob>…|rm <name>|show <name> [--all] [--json]',
  details: [
    'A project is a named set of repos. A glob matches a repo\'s folder name (quote it: \'acme-*\').',
    'list  one line per project: name, globs and the indexed repos they match; 10 lines, --all for every one',
    'set   creates the project or replaces its globs, and prints it; the other projects stay',
    'rm    removes the project; prints nothing',
    'show  one project: its repos with branch, changes and ahead/behind the upstream as last fetched (never fetched here),',
    '       their open, review-requested and abandoned pull requests, then what waits on you and its roadmaps. One line',
    '       per item, 10 lines, --all for every one. Pull requests are read for configured projects only; ? is unknown.',
    'set and rm write config.json as the app\'s settings screen does. Without a running daemon they say on stderr to',
    'run fdeck reindex.',
    '--json (list, set) fields: type "project", name, globs, repos (null with no index yet)',
    '--json (show) one line, fields: type "project-view", name, configured, repos [{ name, head { branch, sha },',
    '       dirty, ahead, behind, remote, reviewsIgnored, pulls { open, reviewRequested, abandoned } }], roadmaps,',
    '       sessions, waits (the objects of fdeck roadmaps, sessions and waiting). null is unknown, never an empty list.',
    'Exit 3 when list has no project to show or rm or show finds no project of that name. Exit 2 on wrong usage or a value',
    'the check refuses (config.json is left as it was), 1 when config.json is invalid on disk or changed meanwhile.',
  ],
  positionals: Infinity,
  async run(ctx) {
    const [action, ...args] = ctx.positionals;
    if (!Object.hasOwn(ACTIONS, action ?? '') || !ACTIONS[action].takes(args)) throw new CliError(`usage: ${this.usage}`, 2);
    return ACTIONS[action].run(ctx, ...args);
  },
};
