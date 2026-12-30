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
- A row its merged pull request overtook does not keep a plan open or in flight (amended 2026-12-08). The board
  showed finished plans as in flight because their last rows were never edited: pull requests merged by another
  team, or a release whose last bookkeeping step did not run. What `gh` says about a merge is a fact, not a guess, so:
  a row whose pull requests are on the default branch (merged into it, or into a release branch a later merged pull
  request took there) counts as closed; a row whose pull request is merged anywhere else is neither in progress nor
  never started. Unknown stays unknown: an open or unreadable pull request, or a repo with no recorded default
  branch, decides nothing, and `needs you` rows and gates are left as written. Rejected: reading the plan from
  another branch ([0001](0001-roadmaps-are-the-source-of-truth.md)), and a new state for "rows not updated", since
  the roadmap is simply done.
- Tasks worked straight on their base branch (`Branch` and `Base branch` are the same) have no pull request into it. An
  `integrated` one takes the merged pull request of that branch as its own (amended 2026-12-30: a plan with every row
  delivered stayed without movement for a month). Any other status does not, since the branch is shared by all the rows,
  and neither does an `integrated` one while that branch has an open pull request, or commits after the merged one.
- A session in the main checkout whose title names a task or a roadmap that is not the one in progress is left without a
  task (amended 2026-12-30: sessions of a plan Flightdeck did not read were shown on another plan's task). A
  ticket's key in the title (`ACME-1637`) is not a task.
- A child session is listed under its parent; it surfaces alone when it needs a permission or its parent is gone.
  Children are never hidden.

## Consequences
- Discovery reads every candidate `.md` and parses only those with the heading; there is no cache table for it.
- The `stuck` name stays in the command line and JSON ([0005](0005-the-cli-is-the-agents-interface.md)); only the
  app's label changed.

## Enforcement
- Invariant in `.claude/review.md`.
- `test/states-and-waits.test.mjs`, `test/collect.test.mjs` ("a merged pull request has landed…"),
  `test/roadmap-files.test.mjs`, `test/session-parent.test.mjs`, `test/board-states.spec.mjs`.
