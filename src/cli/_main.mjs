import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { CliError, clean } from './_output.mjs';

// A command is a file in this folder. Files starting with `_` are helpers.
export const commandNames = () =>
  fs
    .readdirSync(new URL('./', import.meta.url))
    .filter((name) => /^[a-z][\w-]*\.mjs$/.test(name))
    .map((name) => name.slice(0, -4))
    .sort();

export async function loadCommand(name) {
  if (!commandNames().includes(name)) throw new CliError(`unknown command "${name}": see fdeck help`, 2);
  return (await import(`./${name}.mjs`)).default;
}

const COMMON = {
  json: { type: 'boolean' },
  all: { type: 'boolean' },
  root: { type: 'string', multiple: true },
};

export async function main(argv, { env = process.env, cwd = process.cwd(), stdin, stdout = process.stdout, stderr = process.stderr } = {}) {
  const opened = [];
  try {
    const wantsHelp = argv.includes('--help') || argv.includes('-h');
    const rest = argv.filter((arg) => arg !== '--help' && arg !== '-h');
    const named = rest[0] !== undefined && !rest[0].startsWith('-');
    let name = named ? rest.shift() : 'board';
    if (wantsHelp) {
      if (named) rest.splice(0, rest.length, name);
      name = 'help';
    }
    const command = await loadCommand(name);
    const { values, positionals } = parseArgs({
      args: rest,
      options: { ...COMMON, ...command.options },
      allowPositionals: true,
    });
    if (positionals.length > (command.positionals ?? 0)) {
      throw new CliError(`too many arguments: see fdeck help ${name}`, 2);
    }
    const print = (line) => stdout.write(`${clean(line)}\n`);
    return await command.run({
      env,
      cwd,
      stdin,
      // Closes an index when the command ends: `fdeck mcp` runs many in one process, and Windows deletes no open file.
      closeAfter: (db) => opened.push(db),
      values,
      positionals,
      // The command as typed, so "see more" hints can repeat it.
      typed: ['fdeck', ...argv].join(' '),
      print,
      json: (object) => stdout.write(`${JSON.stringify(object)}\n`),
      warn: (line) => stderr.write(`fdeck: ${clean(line)}\n`),
    });
  } catch (error) {
    stderr.write(`fdeck: ${clean(error.message)}\n`);
    if (String(error.code).startsWith('ERR_PARSE_ARGS')) return 2;
    return error.exitCode ?? 1;
  } finally {
    opened.forEach((db) => db.close());
  }
}
