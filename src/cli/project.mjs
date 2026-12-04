import { homeDir, loadConfig } from '../index/config.mjs';
import { openIndex } from '../index/db.mjs';
import { globMatcher } from '../index/glob.mjs';
import { changeConfig } from './config.mjs';
import { CliError, capped } from './_output.mjs';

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
  summary: 'list, set or remove the projects in config.json',
  usage: 'fdeck project list|set <name> <repo-glob>…|rm <name> [--json]',
  details: [
    'A project is a named set of repos. A glob matches a repo\'s folder name (quote it: \'acme-*\').',
    'list  one line per project: name, globs and the indexed repos they match; 10 lines, --all for every one',
    'set   creates the project or replaces its globs, and prints it; the other projects stay',
    'rm    removes the project; prints nothing',
    'set and rm write config.json as the app\'s settings screen does. Without a running daemon they say on stderr to',
    'run fdeck reindex.',
    '--json (list, set) fields: type "project", name, globs, repos (null with no index yet)',
    'Exit 3 when list has no project to show or rm finds no project of that name. Exit 2 on wrong usage or a value',
    'the check refuses (config.json is left as it was), 1 when config.json is invalid on disk or changed meanwhile.',
  ],
  positionals: Infinity,
  async run(ctx) {
    const [action, ...args] = ctx.positionals;
    if (!Object.hasOwn(ACTIONS, action ?? '') || !ACTIONS[action].takes(args)) throw new CliError(`usage: ${this.usage}`, 2);
    return ACTIONS[action].run(ctx, ...args);
  },
};
