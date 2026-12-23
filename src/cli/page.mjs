import fs from 'node:fs';
import path from 'node:path';
import { BLOCKS, ICONS, SIZES, listPages, orderPages, resetPage, savePage } from '../index/pages.mjs';
import { listPlugins, pluginMap } from '../index/plugins.mjs';
import { wordsIn } from '../ui/words.js';
import { CliError } from './_output.mjs';
import { openPlans, said } from './_plans.mjs';

async function input(ctx, from) {
  let source = '';
  try {
    if (from === '-') for await (const chunk of ctx.stdin ?? process.stdin) source += chunk;
    else source = fs.readFileSync(path.resolve(ctx.cwd, from), 'utf8');
    return JSON.parse(source);
  } catch (error) {
    throw new CliError(`--from ${from}: ${error instanceof SyntaxError ? 'not valid JSON' : `cannot be read (${error.code ?? error.name})`}`, 2);
  }
}

// What a terminal shows is in English. A page that came with the app can be asked for by its name in either language.
const tr = wordsIn('en');
const named = (page) => (page.builtIn ? tr(page.name) : page.name);
const pageOf = (db, id) => {
  const page = listPages(db).find((each) => each.id === id || each.name === id || named(each) === id);
  if (!page) throw new CliError(id ? `no page "${id}": fdeck page list` : 'which page? fdeck page list says which there are', id ? 1 : 2);
  return page;
};
const line = (page) => `${page.id}  ${named(page)}${page.hidden ? '  hidden' : ''}  ${page.blocks.map((each) => `${each.id}:${each.block}/${each.size}`).join(' ')}`;
// `key=value`: true, false and numbers as such, anything else as text.
const setting = (each) => {
  const at = each.indexOf('=');
  if (at < 1) throw new CliError('--set takes key=value', 2);
  const value = each.slice(at + 1);
  return [each.slice(0, at), value === 'true' ? true : value === 'false' ? false : value !== '' && !Number.isNaN(Number(value)) ? Number(value) : value];
};

const actions = {
  list(ctx, _, { db }) {
    listPages(db).forEach((page) => (ctx.values.json ? ctx.json({ type: 'page', ...page }) : ctx.print(line(page))));
    return 0;
  },
  show(ctx, [id], { db }) {
    const { builtIn, changed, ...page } = pageOf(db, id);
    ctx.print(JSON.stringify(page));
    return 0;
  },
  blocks(ctx, _, { home }) {
    const all = [...Object.entries(BLOCKS), ...listPlugins(home).map((plugin) => [`plugin:${plugin.name}`, plugin])];
    for (const [name, each] of all) {
      if (ctx.values.json) ctx.json({ type: 'block', name, title: each.title, about: each.about, size: each.size, options: each.options, error: each.error ?? null });
      else {
        const options = Object.entries(each.options).map(([key, option]) => `${key}=${option.choices ? Object.keys(option.choices).join('|') : option.type}`);
        ctx.print(`${name}  ${each.error ? `BROKEN: ${each.error}` : tr(each.about)}${options.length ? `  [${options.join(' ')}]` : ''}`);
      }
    }
    return 0;
  },
  async save(ctx, [id], { db, home, now }) {
    if (!ctx.values.from) throw new CliError('save needs --from <file.json|->: start from fdeck page show <page>', 2);
    const given = await input(ctx, ctx.values.from);
    const page = said(() => savePage(db, { ...given, id: id ? pageOf(db, id).id : null }, { plugins: pluginMap(home) }, now));
    return done(ctx, page, 'saved');
  },
  new(ctx, [name], { db, home, now }) {
    const page = said(() => savePage(db, { name, icon: ctx.values.icon, blocks: [] }, { plugins: pluginMap(home) }, now));
    return done(ctx, page, 'created');
  },
  // Adds a block, or changes one that is there when the id of a block is given.
  block(ctx, [id, name], { db, home, now }) {
    const page = pageOf(db, id);
    if (!name) throw new CliError('which block? fdeck page blocks says which there are', 2);
    const { size, title, set = [], place, remove } = ctx.values;
    const blocks = [...page.blocks];
    const at = blocks.findIndex((each) => each.id === name);
    if (remove) {
      if (at < 0) throw new CliError(`${page.id} has no block "${name}"`);
      blocks.splice(at, 1);
    } else {
      const before = at < 0 ? { block: name, options: {} } : blocks.splice(at, 1)[0];
      const next = { ...before, ...(size ? { size } : {}), ...(title === undefined ? {} : { title }), options: { ...before.options, ...Object.fromEntries(set.map(setting)) } };
      const to = place === undefined ? (at < 0 ? blocks.length : at) : Number(place) - 1;
      if (!Number.isInteger(to) || to < 0) throw new CliError('--place is a number from 1', 2);
      blocks.splice(to, 0, next);
    }
    return done(ctx, said(() => savePage(db, { ...page, blocks }, { plugins: pluginMap(home) }, now)), 'saved');
  },
  edit(ctx, [id], { db, home, now }) {
    const page = pageOf(db, id);
    const { name, icon, hide, show } = ctx.values;
    if ([name, icon, hide, show].every((value) => value === undefined)) throw new CliError('edit needs --name, --icon, --hide or --show', 2);
    return done(ctx, said(() => savePage(db, { ...page, ...(name ? { name } : {}), ...(icon ? { icon } : {}), hidden: hide ? true : show ? false : page.hidden }, { plugins: pluginMap(home) }, now)), 'saved');
  },
  order(ctx, ids, { db, now }) {
    said(() => orderPages(db, ids.map((id) => pageOf(db, id).id), now)).forEach((page) => ctx.print(line(page)));
    return 0;
  },
  reset(ctx, [id], { db }) {
    const { builtIn } = said(() => resetPage(db, pageOf(db, id).id));
    ctx.print(builtIn ? `${id} is as it came` : `removed ${id}`);
    return 0;
  },
};

function done(ctx, page, what) {
  if (ctx.values.json) ctx.json({ type: 'page', ...page });
  else ctx.print(`${what} ${line(page)}`);
  return 0;
}

export default {
  summary: 'shape the app\'s pages: which blocks each has, their size, order and options',
  usage: 'fdeck page <list|show|blocks|new|block|edit|order|save|reset> [...] [--json]',
  options: {
    from: { type: 'string' }, name: { type: 'string' }, icon: { type: 'string' }, hide: { type: 'boolean' }, show: { type: 'boolean' },
    size: { type: 'string' }, title: { type: 'string' }, set: { type: 'string', multiple: true }, place: { type: 'string' }, remove: { type: 'boolean' },
  },
  details: [
    'Everything on a page of the app is a block. An open app shows a change at once.',
    'blocks                      every block there is, the user\'s plugins too, with its options.',
    'list · show <page>          the pages, with the id of each of their blocks · one, as JSON.',
    'new "<name>" [--icon <i>]   an empty page. Then add its blocks.',
    'block <page> <block> [--size <s>] [--title <t>] [--set key=value]… [--place <n>] [--remove]',
    '                            adds a block, or changes the one with that id.',
    'edit <page> [--name <n>] [--icon <i>] [--hide|--show] · order <page>… · reset <page> (one of yours is removed)',
    'save [<page>] --from <file.json|->   a whole page at once; without <page>, a new one.',
    `sizes: ${SIZES.join(', ')}. icons: ${ICONS.join(', ')}.`,
    'Example: fdeck page block en-vuelo deck --set group=roadmap --set results=false',
  ],
  positionals: 40,
  async run(ctx) {
    const [action = 'list', ...rest] = ctx.positionals;
    if (!Object.hasOwn(actions, action)) throw new CliError(`unknown page action "${action}": see fdeck help page`, 2);
    return actions[action](ctx, rest, await openPlans(ctx));
  },
};
