// A project groups repos.
import path from 'node:path';
import { desktopSuggestions } from './desktop.mjs';
import { globMatcher } from './glob.mjs';

const segments = (repo) => path.relative(repo.root, repo.path).split(path.sep).filter(Boolean);

// Nested repos: a folder directly under a root that holds two or more different repos names a project.
function nestedFolders(repos) {
  const folders = new Map();
  for (const repo of repos) {
    const [first] = segments(repo);
    if (!first || !repo.main) continue;
    const key = path.join(repo.root, first);
    if (!folders.has(key)) folders.set(key, new Set());
    folders.get(key).add(repo.identity);
  }
  return new Map([...folders].filter(([, ids]) => ids.size > 1).map(([key]) => [key, path.basename(key)]));
}

export function configProject(name, config) {
  const found = Object.entries(config.projects ?? {}).find(([, globs]) => globMatcher(globs)(name));
  return found?.[0] ?? null;
}

// Repos tied by Claude settings join the nested project one of them is in, else take the name of the first repo
// that declares the tie. Repos the config or a nested folder already placed stay where they are.
function claudeProjects(links, placed) {
  const groups = new Map();
  for (const [from, to] of links) {
    const group = new Set([from.identity, to.identity].flatMap((id) => [...(groups.get(id)?.ids ?? [id])]));
    const names = [groups.get(from.identity)?.name, groups.get(to.identity)?.name, from.name];
    const merged = { ids: group, name: names.find(Boolean) };
    group.forEach((id) => groups.set(id, merged));
  }
  const assigned = new Map();
  for (const group of new Set(groups.values())) {
    const members = [...group.ids].map((id) => ({ id, ...placed.get(id) }));
    const nested = members.filter((m) => m.source === 'nested').map((m) => m.project).sort()[0];
    for (const member of members.filter((m) => m.source === 'self')) {
      assigned.set(member.id, { project: nested ?? group.name, source: 'claude' });
    }
  }
  return assigned;
}

// Returns a Map of checkout path to { project, source }. `config.json` always wins over what is detected.
export function assignProjects(repos, config, links = []) {
  const nested = nestedFolders(repos);
  const detect = (repo) => {
    const [first] = segments(repo);
    return first ? (nested.get(path.join(repo.root, first)) ?? null) : null;
  };
  // A worktree or clone belongs where its repo's main checkout does.
  const mains = new Map(repos.filter((repo) => repo.main).map((repo) => [repo.identity, repo]));
  const homeOf = (repo) => (repo.main ? repo : (mains.get(repo.identity) ?? repo));
  const place = (repo) => {
    const home = homeOf(repo);
    const chosen = configProject(home.name, config);
    if (chosen) return { project: chosen, source: 'config' };
    const folder = detect(home);
    return folder ? { project: folder, source: 'nested' } : { project: home.name, source: 'self' };
  };
  const placed = new Map(repos.map((repo) => [repo.identity, place(homeOf(repo))]));
  const named = links.map((link) => link.map((repo) => ({ identity: repo.identity, name: homeOf(repo).name })));
  const claude = claudeProjects(named, placed);
  return new Map(repos.map((repo) => [repo.path, claude.get(repo.identity) ?? place(repo)]));
}

// Sibling repos sharing a prefix. Only suggested: nothing is grouped until the user writes it to config.json, and a
// prefix in `ignored` (config `projectsIgnored`) is never suggested again.
export function suggestPrefixGroups(repos, ignored = []) {
  const groups = new Map();
  const skip = new Set(ignored);
  for (const repo of repos) {
    const prefix = /^([^-_]+)[-_]./.exec(repo.name)?.[1];
    if (!prefix || skip.has(prefix) || !repo.main || repo.source !== 'self') continue;
    const key = `${path.dirname(repo.path)}\0${prefix}`;
    if (!groups.has(key)) groups.set(key, { prefix, repos: new Map() });
    if (!groups.get(key).repos.has(repo.identity)) groups.get(key).repos.set(repo.identity, repo.name);
  }
  return [...groups.values()]
    .filter((group) => group.repos.size > 1)
    .map((group) => ({ prefix: group.prefix, repos: [...group.repos.values()].sort() }));
}

// What the app and `fdeck reindex` suggest grouping: nothing a configured project already holds. Placed by
// config.json now, whatever the index last said.
export function unplacedSuggestions(db, config) {
  const placed = (name) => Boolean(configProject(name, config));
  const unplaced = db.prepare('SELECT name, identity, source, path, main FROM repos WHERE main = 1').all()
    .filter((row) => !placed(row.name));
  return [
    ...suggestPrefixGroups(unplaced, config.projectsIgnored).map((s) => ({ source: 'prefix', ...s })),
    ...desktopSuggestions(db, config.projectsIgnored).filter((s) => !s.repos.some(placed)),
  ];
}
