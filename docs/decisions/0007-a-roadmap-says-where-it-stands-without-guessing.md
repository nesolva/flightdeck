# 0007. A roadmap says where it stands without guessing

- Date: 2026-12-06
- Status: accepted
- Applies to: flightdeck

## Context
The board showed plans as in flight that had been replaced, finished or never started, and showed plans waiting on
the user as stuck. Each wrong card costs the user a look at a plan that needs nothing.

## Decision
- Any Markdown file with a `## Phases and tasks` heading outside code is a roadmap, and each file is its own roadmap,
  also when several share a folder. A file with the heading and no usable table is `unparsed`, never skipped.
- A roadmap whose status line says it is deprecated or superseded is `replaced`: never in flight, and never chosen by
  an id or a session link while an unfinished roadmap has that id.
- `done` is a closed row status; `deferred` is parked: the row stays visible but does not keep the roadmap open. The
  closed and parked sets have one owner, the parser; no other module keeps its own copy.
- A plan never started (no row merged, done or integrated, every open row `todo` or waiting on a row) is `idle`
  whatever its age. A half-done plan with no movement is `stuck`; the app calls it "Sin movimiento", keeps it out of
  "En vuelo" and says why on each card.
- A row in progress whose task file has a gate and no live session on it waits on the user (a gate wait), not stuck.
  Rejected: relying on every agent to set such rows to `needs you`, since not every session follows that convention.
  Known false positive: a row worked by a session Flightdeck cannot link (a cloud session, another tool) shows as a
  gate wait; the card shows the gate text so the user can tell.
- A child session is listed under its parent; it surfaces alone when it needs a permission or its parent is gone.
  Children are never hidden.

## Consequences
- Discovery reads every candidate `.md` and parses only those with the heading; there is no cache table for it.
- The `stuck` name stays in the command line and JSON ([0005](0005-the-cli-is-the-agents-interface.md)); only the
  app's label changed.

## Enforcement
- Invariant in `.claude/review.md`.
- `test/states-and-waits.test.mjs`, `test/roadmap-files.test.mjs`, `test/session-parent.test.mjs`,
  `test/board-states.spec.mjs`.
