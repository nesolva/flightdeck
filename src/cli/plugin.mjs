import path from 'node:path';
import { homeDir, loadConfig } from '../index/config.mjs';
import { wordsFor } from '../index/language.mjs';
import { createPlugin, listPlugins, pluginsDir } from '../index/plugins.mjs';
import { CliError } from './_output.mjs';
import { said } from './_plans.mjs';

const actions = {
  new(ctx, [name], home) {
    if (!name) throw new CliError('new needs a name: fdeck plugin new my-block', 2);
    const dir = said(() => createPlugin(home, name, ctx.values.title, wordsFor(null, loadConfig(home))));
    if (ctx.values.json) ctx.json({ type: 'plugin', name, dir });
    else ctx.print(`created ${dir}`), ctx.print(`next: edit its index.js, then fdeck page block <page> plugin:${name}`);
    return 0;
  },
  list(ctx, _, home) {
    const found = listPlugins(home);
    for (const plugin of found) {
      const dir = path.join(pluginsDir(home), plugin.name);
      if (ctx.values.json) ctx.json({ type: 'plugin', ...plugin, dir });
      else ctx.print(`${plugin.name}  ${plugin.error ? `BROKEN: ${plugin.error}` : plugin.title}  ${dir}`);
    }
    if (!found.length && !ctx.values.json) ctx.print('no plugins yet: fdeck plugin new <name>');
    return found.length ? (found.some((plugin) => plugin.error) ? 1 : 0) : 3;
  },
};

export default {
  summary: 'the user\'s own blocks for the app: make one that works, and list them',
  usage: 'fdeck plugin <new <name>|list> [--title <text>] [--json]',
  options: { title: { type: 'string' } },
  details: [
    'A plugin is a folder in <data dir>/plugins with plugin.json (title, about, size, options), index.js and style.css.',
    'new makes one that already shows something, with the whole API written at the top of its index.js. The app reloads a',
    'plugin when its files change. Put it on a page with fdeck page block <page> plugin:<name>.',
    'It runs in a frame of its own: it gets what the board knows and can open a task or a roadmap in the app. It has no',
    'network, no access to files, and cannot answer, close or change anything.',
    'list exits 1 when one is broken, with the reason, and 3 when there is none.',
  ],
  positionals: 2,
  run(ctx) {
    const [action = 'list', ...rest] = ctx.positionals;
    if (!Object.hasOwn(actions, action)) throw new CliError(`unknown plugin action "${action}": see fdeck help plugin`, 2);
    return actions[action](ctx, rest, homeDir(ctx.env));
  },
};
