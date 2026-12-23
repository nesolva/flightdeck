// The documentation in docs/ has every command, tool, route, action, block, setting and environment variable there is, and
// its links go somewhere. What is generated is as the code has it now: `npm run docs` writes it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { docFiles, filled } from '../scripts/docs.mjs';
import { commandNames, loadCommand } from '../src/cli/_main.mjs';
import { TOOLS } from '../src/cli/mcp.mjs';
import { SETTING_KEYS } from '../src/index/config.mjs';
import { BLOCKS } from '../src/index/pages.mjs';
import { TYPES } from '../src/index/results.mjs';
import { createOwn } from '../src/server/own.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const sources = (dir) => fs.readdirSync(path.join(ROOT, dir), { recursive: true }).filter((name) => /\.m?js$/.test(name)).map((name) => read(path.join(dir, name)));

test('docs: what is generated is up to date (npm run docs)', async () => {
  for (const file of docFiles()) assert.equal(await filled(fs.readFileSync(file, 'utf8')), fs.readFileSync(file, 'utf8'), path.basename(file.pathname));
  assert.match(read('docs/cli.md'), /generated: commands/);
  assert.match(read('docs/mcp.md'), /generated: tools/);
  assert.match(read('docs/pages.md'), /generated: blocks/);
});

test('docs: every command says how it is used and what it does, and every tool and option what it is', async () => {
  for (const name of commandNames()) {
    const { summary, usage, details } = await loadCommand(name);
    assert.ok(summary && usage?.startsWith('fdeck') && Array.isArray(details), name);
  }
  for (const [name, { description, inputSchema }] of Object.entries(TOOLS)) {
    assert.ok(description, name);
    for (const [key, each] of Object.entries(inputSchema.properties)) {
      if (!['tasks', 'args'].includes(key)) assert.ok(each.description, `${name}.${key}`);
    }
  }
  for (const [name, { about, options }] of Object.entries(BLOCKS)) {
    assert.ok(about && Object.values(options).every((option) => option.label), name);
  }
});

test('docs: every route of the server is in api.md, with every action', async () => {
  const api = read('docs/api.md');
  const server = read('src/server/server.mjs');
  const reads = [...server.matchAll(/\[\/\^\\\/api\\\/([a-z]+)/g)].map(([, name]) => `GET /api/${name}`);
  const writes = [...server.matchAll(/\['(\/api\/[a-z/]+)', \((?:body)?\)/g)].map(([, route]) => `POST ${route}`);
  assert.ok(reads.length > 8 && writes.length > 12);
  for (const route of [...reads, ...writes, 'POST /api/ask', 'GET /api/events', 'GET /files/', 'GET /frame/']) {
    assert.ok(api.includes(`\`${route}`), `${route} is not in docs/api.md`);
  }
  // The server names its own actions when it is asked for one that is not there.
  const own = createOwn({ db: null, config: null, env: {}, home: '/nowhere', now: Date.now });
  const refused = async (work) => {
    try {
      await work();
    } catch (error) {
      return /action is one of (.*)/.exec(error.message)[1].split(', ');
    }
    return assert.fail('not refused');
  };
  const actions = {
    '/api/plan': ['create', ...await refused(() => own.changePlan({ own: true }, { action: '?' }))],
    '/api/task': await refused(() => own.changeTask({ own: true }, {}, { action: '?' })),
    '/api/page': await refused(() => own.changePage({ action: '?' })),
    '/api/result': await refused(() => own.changeResult({ action: '?' })),
    '/api/update': await refused(() => own.changeUpdate({ action: '?' })),
    '/api/account': await refused(() => own.changeAccount({ action: '?' })),
  };
  for (const [route, names] of Object.entries(actions)) {
    const from = api.indexOf(`\`POST ${route}\``);
    const table = /\n\| `action`[\s\S]*?\n\n/.exec(api.slice(from))[0];
    const listed = [...table.matchAll(/^\| `([a-z]+)` \|/gm)].map(([, name]) => name).filter((name) => name !== 'action');
    assert.deepEqual(listed.sort(), [...names].sort(), route);
  }
});

test('docs: every setting, environment variable and kind of file is written down', () => {
  const settings = read('docs/settings.md');
  for (const key of SETTING_KEYS) assert.ok(settings.includes(`\`${key}\``), `${key} is not in docs/settings.md`);
  const names = new Set([...sources('src'), ...sources('bin')].flatMap((text) => text.match(/\b(?:FLIGHTDECK_[A-Z_]+|CODEX_HOME|CLAUDE_CONFIG_DIR)\b/g) ?? []));
  for (const name of names) assert.ok(settings.includes(`\`${name}\``), `${name} is not in docs/settings.md`);
  const results = read('docs/results.md');
  for (const ext of Object.keys(TYPES)) if (!['jpeg', 'm4v'].includes(ext)) assert.match(results, new RegExp(`\\b${ext}\\b`), ext);
});

test('docs: what a plugin gets is what plugins.md says', () => {
  const made = /export function pluginData[\s\S]*?\n}\n/.exec(read('src/ui/pages.js'))[0];
  const guide = read('docs/plugins.md');
  for (const [, list, fields] of made.matchAll(/^ {4}(\w+): [\s\S]*?(?:=> \(|return )\{([^}]*)\}/gm)) {
    const row = guide.split('\n').find((line) => line.startsWith(`| \`data.${list}\``));
    assert.ok(row, `data.${list}`);
    for (const [name] of fields.matchAll(/(?<=^|, )\s*\w+(?=:|,|\s*$)/g)) assert.ok(row.includes(`\`${name.trim()}\``), `data.${list}: ${name.trim()}`);
  }
});

test('docs: every link to a file or a heading goes somewhere', () => {
  const slug = (heading) => heading.toLowerCase().replace(/[`*]/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replaceAll(' ', '-');
  const pages = ['README.md', 'skill/SKILL.md', ...docFiles().map((file) => `docs/${path.basename(file.pathname)}`)];
  const headings = (file) => new Set([...read(file).replace(/```[\s\S]*?```/g, '').matchAll(/^#+ (.*)$/gm)].map(([, text]) => slug(text)));
  for (const page of pages) {
    for (const [, target] of read(page).replace(/```[\s\S]*?```/g, '').matchAll(/\]\((?!https?:|mailto:)([^)\s]+)\)/g)) {
      const [file, anchor] = target.split('#');
      const wanted = file ? path.join(path.dirname(page), file) : page;
      assert.ok(fs.existsSync(path.join(ROOT, wanted)), `${page}: ${target}`);
      if (anchor) assert.ok(headings(wanted).has(anchor), `${page}: ${target}`);
    }
  }
  const index = read('docs/README.md');
  for (const page of pages.filter((each) => /^docs\/(?!README)/.test(each))) assert.ok(index.includes(`(${path.basename(page)})`), `${page} is not in docs/README.md`);
});
