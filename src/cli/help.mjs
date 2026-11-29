import { commandNames, loadCommand } from './_main.mjs';

export default {
  summary: 'this list, or one command in detail',
  usage: 'fdeck help [command]',
  details: [],
  positionals: 1,
  async run(ctx) {
    const [name] = ctx.positionals;
    if (name) {
      const command = await loadCommand(name);
      [command.usage, command.summary, ...command.details].forEach(ctx.print);
      return 0;
    }
    ctx.print('fdeck <command> · exit codes: 0 ok, 1 error, 2 usage, 3 nothing to report');
    for (const each of commandNames()) ctx.print(`  ${each.padEnd(9)} ${(await loadCommand(each)).summary}`);
    return 0;
  },
};
