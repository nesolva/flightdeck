// Writes the parts of docs/ that are the code's own words: every command, MCP tool and block. Between
// `<!-- generated: <name> -->` and `<!-- end generated -->` nothing is written by hand.
//   npm run docs            writes them
//   test/docs.test.mjs      fails when they are out of date
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { TOOLS } from '../src/cli/mcp.mjs';
import { commandNames, loadCommand } from '../src/cli/_main.mjs';
import { wordsIn } from '../src/ui/words.js';
import { BLOCKS, DEFAULT_PAGES, ICONS, SIZES } from '../src/index/pages.mjs';

// The documentation is in English, and names what is in the app as the app does in English.
const tr = wordsIn('en');
const DOCS = new URL('../docs/', import.meta.url);
export const docFiles = () => fs.readdirSync(DOCS).filter((name) => name.endsWith('.md')).map((name) => new URL(name, DOCS));

const cell = (text) => String(text).replaceAll('|', '\\|');
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`)].join('\n');

const PARTS = {
  async commands() {
    const names = commandNames();
    const all = await Promise.all(names.map(async (name) => [name, await loadCommand(name)]));
    const list = table(['Command', 'What it does'], all.map(([name, { summary }]) => [`[\`fdeck ${name}\`](#fdeck-${name})`, summary]));
    return [list, ...all.map(([name, { usage, summary, details }]) =>
      `## fdeck ${name}\n\n${summary[0].toUpperCase()}${summary.slice(1)}.\n\n\`\`\`text\n${[usage, ...(details.length ? ['', ...details] : [])].join('\n')}\n\`\`\``)].join('\n\n');
  },
  tools() {
    const typeOf = ({ type, items, enum: values }) => (values ? values.map((value) => `\`${value}\``).join(', ') : type === 'array' ? `list of ${items.type === 'object' ? `{ ${Object.keys(items.properties).join(', ')} }` : `${items.type}s`}` : type);
    return Object.entries(TOOLS).map(([name, { description, inputSchema: { properties, required } }]) => {
      const rows = Object.entries(properties).map(([key, each]) => [`\`${key}\``, typeOf(each), required.includes(key) ? 'yes' : '', each.description ?? '']);
      return `### ${name}\n\n${description}\n\n${rows.length ? table(['Argument', 'Type', 'Required', 'What it is'], rows) : 'No arguments.'}`;
    }).join('\n\n');
  },
  blocks() {
    const values = ({ choices, type, min, max }) => (choices ? Object.keys(choices).map((value) => `\`${value}\``).join(', ') : type === 'number' ? `number${min === undefined ? '' : `, ${min} to ${max}`}` : { boolean: '`true`, `false`', long: 'text, Markdown' }[type] ?? type);
    const given = ({ default: value }) => (value === '' ? 'empty' : `\`${value}\``);
    return [
      `Sizes: ${SIZES.map((size) => `\`${size}\``).join(', ')}. Icons: ${ICONS.map((icon) => `\`${icon}\``).join(', ')}.`,
      ...Object.entries(BLOCKS).map(([name, { title, about, size, options }]) => {
        const rows = Object.entries(options).map(([key, option]) => [`\`${key}\``, values(option), given(option), tr(option.label)]);
        return `### \`${name}\`: ${tr(title)}\n\n${tr(about)} Size it comes in: \`${size}\`.${rows.length ? `\n\n${table(['Option', 'Values', 'Default', 'In the app'], rows)}` : ' No options.'}`;
      }),
    ].join('\n\n');
  },
  pages: () => table(['Page', 'Id', 'Blocks'], DEFAULT_PAGES.map((page) => [tr(page.name), `\`${page.id}\``, page.blocks.map((each) => `\`${each.block}\``).join(', ')])),
};

// `text` with its generated parts as the code has them now.
export async function filled(text) {
  let out = text;
  for (const [name, make] of Object.entries(PARTS)) {
    const [open, close] = [`<!-- generated: ${name} -->`, '<!-- end generated -->'];
    const from = out.indexOf(open);
    if (from < 0) continue;
    const to = out.indexOf(close, from);
    if (to < 0) throw new Error(`${open} has no end`);
    out = `${out.slice(0, from + open.length)}\n\n${await make()}\n\n${out.slice(to)}`;
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  for (const file of docFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    const next = await filled(text);
    if (next !== text) fs.writeFileSync(file, next), console.log(`wrote ${file.pathname.split('/').pop()}`);
  }
}
