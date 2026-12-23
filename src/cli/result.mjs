import path from 'node:path';
import { loadRoadmaps } from '../index/query.mjs';
import { MAX_BYTES, addResult, listResults, readResult, removeResult, resultFile } from '../index/results.mjs';
import { planPath } from '../index/plans.mjs';
import { find } from './_find.mjs';
import { CliError, capped } from './_output.mjs';
import { openPlans, planNamed, said, taskNamed } from './_plans.mjs';
import { localTime } from './_time.mjs';

// Any roadmap or task can have results. One of Flightdeck's own is looked for first, so that `T-02` alone is the task
// this session is on.
function targetOf(ctx, context, query) {
  if (!query) return { roadmap: planPath(planNamed(context, ctx, null).id), tid: null };
  const all = loadRoadmaps(context.db, context.config, { now: context.now });
  const found = find(all, query, ctx.cwd);
  if (found.kind === 'task' && found.matches.length !== 1 && context.plans.length) {
    const { plan, tid } = taskNamed(context, ctx, query);
    return { roadmap: plan.path, tid, label: `${plan.ref}:${tid}` };
  }
  if (!found.matches.length) throw new CliError(`no roadmap or task "${query}"`);
  if (found.matches.length > 1) throw new CliError(`"${query}" matches ${found.matches.length}: name one as <roadmap>:<id>, like ${found.matches[0].roadmap.ref}${found.matches[0].task ? `:${found.matches[0].task.tid}` : ''}`, 2);
  const [{ roadmap, task }] = found.matches;
  return { roadmap: roadmap.path, tid: task?.tid ?? null, label: `${roadmap.ref}${task ? `:${task.tid}` : ''}` };
}

const size = (bytes) => (bytes === null ? '' : bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const line = (each) => [each.id, each.kind, each.name, each.versions > 1 && `${each.versions} versions`, size(each.bytes), each.tid, localTime(Date.parse(each.at)), each.url].filter(Boolean).join('  ');
const object = (each, target) => ({ type: 'result', target: target.label ?? null, ...each });

const actions = {
  add(ctx, given, context) {
    if (!given.length) throw new CliError('add needs a file: fdeck result add <task|roadmap> <file|address>', 2);
    const source = given.at(-1);
    const target = targetOf(ctx, context, given.length > 1 ? given[0] : null);
    const { name, note, preview } = ctx.values;
    const added = said(() => addResult(context.db, context.home, {
      ...target, source: /^https?:\/\//i.test(source) ? source : path.resolve(ctx.cwd, source), name, note,
      preview: preview && path.resolve(ctx.cwd, preview), session: context.session,
    }, context.now));
    const [shown] = listResults(context.db, target.roadmap, { tid: target.tid, older: false }).filter((each) => each.id === added.id);
    if (ctx.values.json) ctx.json(object(shown, target));
    else ctx.print(`added ${line(shown)}`);
    if (added.kind === 'file' && !added.preview) ctx.warn(`the app cannot show a .${added.ext ?? '?'}: add an image of it with --preview`);
    return 0;
  },
  list(ctx, [query], context) {
    const target = targetOf(ctx, context, query);
    const found = listResults(context.db, target.roadmap, { ...(target.tid ? { tid: target.tid } : {}), older: Boolean(ctx.values.all) });
    if (ctx.values.json) found.forEach((each) => ctx.json(object(each, target)));
    else {
      const lines = found.flatMap((each) => [line(each), ...(each.older ?? []).map((old) => `  before  ${line(old)}`)]);
      if (lines.length) capped(lines, { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
      else ctx.print('no results yet');
    }
    return found.length ? 0 : 3;
  },
  path(ctx, [id], context) {
    const row = said(() => readResult(context.db, id ?? ''));
    ctx.print(row.url ?? resultFile(context.home, row));
    return 0;
  },
  rm(ctx, [id], context) {
    const row = said(() => removeResult(context.db, context.home, id ?? ''));
    if (ctx.values.json) ctx.json({ type: 'result', id: row.id, removed: true });
    else ctx.print(`removed ${row.name}`);
    return 0;
  },
};

export default {
  summary: 'show what a task or roadmap is making: images, videos, 3D models, sound, pages, documents, links',
  usage: 'fdeck result <add|list|path|rm> [...] [--json]',
  options: { name: { type: 'string' }, note: { type: 'string' }, preview: { type: 'string' } },
  details: [
    'add [<task|roadmap>] <file|address> [--name <name>] [--note <text>] [--preview <image>]',
    '     Keeps a copy and shows it on the task, the roadmap and the board. Add it again with the same name as the work',
    '     goes on: the app shows the newest and keeps the last 20 versions to compare.',
    '     Shown: png jpg webp gif avif svg bmp · mp4 webm mov · mp3 wav ogg m4a flac · glb stl obj (3D, can be turned)',
    '     · html (runs on its own, with no network) · pdf · md txt json csv. Anything else (.blend, .psd, .fbx, …) is kept',
    `     to download: export a .glb or render an image too, or pass --preview. At most ${MAX_BYTES / 1024 / 1024} MB each.`,
    'list [<task|roadmap>]   newest first; --all adds the older versions.   path <id>   where its copy is.   rm <id>',
    'Works on any roadmap, also on one read from a file. Without a target: the roadmap this session or folder is on.',
    '--json fields: type "result", target, id, name, kind (image, video, audio, model, page, document, text, link, file), ext,',
    'bytes, url, note, tool, preview, tid, at, versions, older. Exit 3 when list finds none.',
  ],
  positionals: 3,
  async run(ctx) {
    const [action, ...rest] = ctx.positionals;
    if (!action) throw new CliError('result needs an action: see fdeck help result', 2);
    if (!Object.hasOwn(actions, action)) throw new CliError(`unknown result action "${action}": see fdeck help result`, 2);
    return actions[action](ctx, rest, await openPlans(ctx));
  },
};
