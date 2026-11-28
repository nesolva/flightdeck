// recon Q6: did the closing message ask something? It is read in memory and never stored.

const FENCE = /(```|~~~)[\s\S]*?(\1|$)/g;
const CODE_SPAN = /`[^`\n]*`/g;
const LINK_TARGET = /\]\([^)\s]*\)/g;
// The last character must not be punctuation, so a question mark that closes a sentence survives its URL.
const URL_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/\S*[^\s?？.,;:!)\]>"'*_]/gi;
// A `?` that ends a sentence: only closing quotes, brackets or emphasis may come before the space.
const SENTENCE_END = /[?？]["'”’»)\]*_]*(?=\s|$)|？/;

export function asksQuestion(message) {
  if (typeof message !== 'string') return false;
  const text = message
    .replace(FENCE, '\n\n')
    .replace(CODE_SPAN, ' ')
    .replace(LINK_TARGET, '] ')
    .replace(URL_TEXT, ' ');
  const last = text.split(/\n[ \t\r]*\n/).findLast((paragraph) => paragraph.trim());
  return last !== undefined && SENTENCE_END.test(last);
}
