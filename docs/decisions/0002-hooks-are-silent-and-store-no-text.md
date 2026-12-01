# 0002. Session hooks print nothing, always exit 0 and store no conversation text

- Date: 2026-11-28
- Status: accepted
- Amended: 2026-12-01: one hook may print ([0006](0006-one-hook-may-print-the-answer-the-user-gave.md)).
- Applies to: flightdeck

## Context
The hooks run inside someone's agent session. Printed text would cost tokens, a failing hook could block a prompt, and
what a hook receives includes the conversation.

## Decision
- A hook prints nothing and exits 0, whatever it is given and even when Flightdeck cannot start. The one exception is
  the `ask` hook, which may print an answer the user gave in the app ([0006](0006-one-hook-may-print-the-answer-the-user-gave.md)).
- It keeps only state: ids, paths, branch, title, times, and the name of the last question or wrap-up tool. Prompt
  text, responses, tool inputs and commands are never written, to a file or to the log.
- A tool hook is allowed only for the few tools that run about once a turn.
- A hook never opens the database. A transcript file is never read: only its modification time is used.

## Consequences
- The state is an estimate. Whatever the events do not say is worked out when the index is read.
- Cursor sends no approval event, so its sessions never show as waiting for approval.

## Enforcement
- Invariant in `.claude/review.md`.
- `test/hooks.test.mjs`: "whatever it is given, the hook prints nothing, exits 0 and logs no payload text" and "a Claude
  session walks through its states, and its file keeps no user text".
