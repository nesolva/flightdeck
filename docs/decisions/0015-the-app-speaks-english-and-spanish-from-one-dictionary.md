# 0015. The app speaks English and Spanish, from one dictionary

- Date: 2026-12-23
- Status: accepted
- Applies to: flightdeck

## Context
The app was only in Spanish, while its command line, its documentation and most of the people who could use it are not.

## Decision
- Texts stay where they are used, in Spanish, inside `tr('…')` or tr`…`. `src/ui/words-en.js` has the English of each one.
- `appearance.language` is `auto`, `es` or `en`. `auto` is the browser's language: Spanish, or else English. Choosing another one
  opens the page again.
- The daemon writes in the same language: its notifications, what autopilot asks, and the command it types in a new session.
  With `auto` it goes by the browser that last opened the app.
- What a person or an agent wrote is never translated. Ids, addresses and the names in `--json` do not change with the language.
- The command line and the documentation are in English.

## Consequences
- A third language is another file like `words-en.js`.

## Enforcement
- Invariant in `.claude/review.md`.
- `test/words.test.mjs` fails on a text with no English and on Spanish outside `tr`. `test/language.spec.mjs` looks for Spanish on
  every screen in English.
