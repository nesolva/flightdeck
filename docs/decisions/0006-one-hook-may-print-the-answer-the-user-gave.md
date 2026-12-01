# 0006. One hook may print: the answer the user gave in the app

- Date: 2026-12-01
- Status: accepted
- Applies to: flightdeck
- Narrows: [0002](0002-hooks-are-silent-and-store-no-text.md)

## Context
Claude Code asks the user questions with options. Flightdeck can show them in its app, and the user can answer there.
Claude takes the answer from a permission hook's output, so the hook that waits for the app has to print.

## Decision
- Exactly one hook may print: the `ask` hook of Claude's permission event, for the question tool and nothing else.
- It prints only a decision built from the question it received and an answer the user gave in the app. From the
  server it takes choices and the user's own text, never the question and never another tool.
- The question travels in the memory of that hook and of the local server. It is never written to a file, to the
  database or to the log, and an error line never quotes it.
- When anything is missing or does not fit, the hook prints nothing and exits 0, and Claude asks the user as it did
  before. Without a running Flightdeck it leaves at once.
- Every other hook keeps 0002 as it is. `fdeck install` adds the `ask` hook with the rest, in a group of its own.

## Consequences
- Claude's own prompt stays available whenever the app does not answer.
- The hook waits for as long as the user takes, and ends when Claude stops it or the server releases it.

## Enforcement
- Invariant in `.claude/review.md`.
- `test/ask-hook.test.mjs`: the exact output, every case where it stays silent, that it does not linger, and that it
  keeps no text.
- `test/hooks.test.mjs`: the install of its group.
