// The app's language. What it says is written in Spanish where it is used, inside `tr`; words-en.js has it in English.
// The page the server sends holds what the user chose; "auto" is the browser's language. The daemon imports this file
// too, and has no page: it asks for a language by name (src/index/language.mjs).
import en from './words-en.js';

const WORDS = { es: {}, en };
const root = globalThis.document?.documentElement;
export const chosen = root?.dataset.language ?? 'auto';
export const languageFrom = (tag) => (/^es\b/i.test(tag ?? '') ? 'es' : 'en');
export const language = Object.hasOwn(WORDS, chosen) ? chosen : languageFrom(globalThis.navigator?.language);
if (root) {
  root.lang = language;
  try {
    localStorage.setItem('fdeck.language', language);
  } catch { /* offline.js goes by the browser's */ }
}

const fill = (text, values) => text.replace(/\{(\d)\}/g, (whole, i) => (i in values ? values[i] : whole));

// tr('Guardado.') or tr`y ${n} más`. A text that came already written, like the server's, is looked up by itself and
// then with its numbers taken out. What is not found stays as it is.
export function wordsIn(name) {
  const words = WORDS[name];
  const find = (text) => (Object.hasOwn(words, text) ? words[text] : null);
  return (text, ...values) => {
    if (Array.isArray(text)) {
      const whole = text.reduce((said, part, i) => `${said}{${i - 1}}${part}`);
      return fill(find(whole) ?? whole, values);
    }
    if (typeof text !== 'string' || name === 'es') return text;
    const said = find(text);
    if (said !== null) return said;
    const numbers = [];
    const bare = text.replace(/\d+/g, (n) => `{${numbers.push(n) - 1}}`);
    return numbers.length && find(bare) !== null ? fill(find(bare), numbers) : text;
  };
}
export const tr = wordsIn(language);
