// Every text of the app in both languages.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import en from '../src/ui/words-en.js';
import { languageFrom, wordsIn } from '../src/ui/words.js';
import { BLOCKS, DEFAULT_PAGES } from '../src/index/pages.mjs';
import { SETTING_KEYS, settingError } from '../src/index/config.mjs';
import { languageOf, noteLanguage } from '../src/index/language.mjs';
import { startPrompt } from '../src/index/next-step.mjs';

const source = (dir, end) => fs.readdirSync(new URL(dir, import.meta.url)).filter((name) => name.endsWith(end) && name !== 'words-en.js')
  .map((name) => [name, fs.readFileSync(new URL(dir + name, import.meta.url), 'utf8')]);
const files = [...source('../src/account/', '.mjs'), ...source('../src/ui/', '.js').filter(([name]) => name !== 'words.js'), ...source('../src/daemon/', '.mjs'), ...source('../src/index/', '.mjs')];

// What is written in `tr('…')`, tr`…` and words()`…`, with {0} for each value. A value may hold a `tr` of its own.
function texts(code) {
  const found = [];
  for (const { index } of code.matchAll(/(?:\btr|\bwords\(\))(?=[(`])/g)) {
    let i = index + (code.startsWith('tr', index) ? 2 : 7);
    if (code[i] === '(') {
      const [, text] = /^\('((?:[^'\\]|\\.)*)'\)/.exec(code.slice(i)) ?? [];
      if (text !== undefined) found.push(text.replaceAll("\\'", "'"));
      continue;
    }
    let text = '';
    let n = 0;
    for (i += 1; code[i] !== '`'; i += 1) {
      if (code[i] === '\\') text += code[(i += 1)];
      else if (code[i] === '$' && code[i + 1] === '{') {
        text += `{${n++}}`;
        let depth = 1;
        for (i += 2; ; i += 1) {
          if (code[i] === '{') depth += 1;
          else if (code[i] === '}' && (depth -= 1) === 0) break;
        }
      } else text += code[i];
    }
    found.push(text);
  }
  return found;
}

const places = (text) => [...text.matchAll(/\{\d\}|\$\d/g)].map(([each]) => each).sort().join();

test('every text of the app has an English one, with the same values in it', () => {
  const missing = files.flatMap(([name, code]) => texts(code).filter((text) => !Object.hasOwn(en, text)).map((text) => `${name}: ${text}`));
  assert.deepEqual(missing, []);
  assert.ok(files.flatMap(([, code]) => texts(code)).length > 800);
  // A value can be left out where English needs none of it; it can never name one that is not there.
  for (const [text, said] of Object.entries(en)) for (const each of places(said).split(',').filter(Boolean)) assert.ok(places(text).includes(each), text);
});

test('no Spanish is left in the code of the app outside tr', () => {
  const left = files.filter(([name]) => !['words.js', 'offline.js', 'flap.js'].includes(name) && name.endsWith('.js')).flatMap(([name, code]) => {
    const bare = code.replace(/^\s*\/\/.*$/gm, '').replace(/\/\/ .*$/gm, '');
    return [...bare.matchAll(/(tr\(|tr)?(['`])((?:(?!\2)[^\\\n]|\\.)*[áéíóúñ¿¡](?:(?!\2)[^\\\n]|\\.)*)\2/g)].filter(([, call]) => !call).map(([, , , text]) => `${name}: ${text}`);
  }).filter((each) => !/Español$/.test(each) && !/\btr[(`]/.test(each));
  assert.deepEqual(left, []);
});

test('what the server says has an English text too', () => {
  const said = [
    ...Object.values(BLOCKS).flatMap((block) => [block.title, block.about, ...Object.values(block.options).flatMap((each) => [each.label, ...Object.values(each.choices ?? {})])]),
    ...DEFAULT_PAGES.map((page) => page.name),
    ...SETTING_KEYS.map((key) => settingError(key, { not: 'a value' }).message),
    settingError('roots', []).message, settingError('exclude', ['**/**/**/**/**/**/**']).message,
  ];
  const tr = wordsIn('en');
  // Words that are the same in both.
  const same = new Set(['Roadmaps', 'Roadmap', 'Repo', 'Videos', 'Audio', 'Claude', 'Codex', 'Cursor']);
  assert.deepEqual([...new Set(said.filter((text) => tr(text) === text && !same.has(text)))], []);
});

test('a text is said in the language asked for, with its values', () => {
  const [es, english] = [wordsIn('es'), wordsIn('en')];
  assert.equal(es`y ${3} más`, 'y 3 más');
  assert.equal(english`y ${3} más`, 'and 3 more');
  assert.equal(english('Tiene que ser un número entero entre 5 y 480.'), 'It has to be a whole number from 5 to 480.');
  assert.equal(english('Whatever a person wrote'), 'Whatever a person wrote');
  assert.equal(english(undefined), undefined);
  assert.equal(english`Editar ${'{1} $&'}`, 'Edit {1} $&');
});

test('the daemon speaks what was chosen, else the language of the browser that opened the app', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE cache (key TEXT PRIMARY KEY, value TEXT)');
  const auto = { appearance: { language: 'auto' } };
  assert.equal(languageOf(db, auto), languageFrom(Intl.DateTimeFormat().resolvedOptions().locale));
  noteLanguage(db, 'es-AR,es;q=0.9,en;q=0.8');
  assert.equal(languageOf(db, auto), 'es');
  assert.equal(languageOf(db, { appearance: { language: 'en' } }), 'en');
  noteLanguage(db, 'fr-FR,fr;q=0.9');
  assert.equal(languageOf(db, auto), 'en');
  assert.match(startPrompt({ ref: 'acme/site' }, wordsIn('en')), /^Go on with the Flightdeck roadmap acme\/site: .*`fdeck plan next acme\/site --claim`/);
  assert.match(startPrompt({ ref: 'acme/site' }), /^Seguí el roadmap acme\/site/);
});
