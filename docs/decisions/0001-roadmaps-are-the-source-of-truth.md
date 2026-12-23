# 0001. Roadmap files are the source of truth, and Flightdeck never edits them

- Date: 2026-11-28
- Status: accepted
- Amended: 2026-12-23: Flightdeck also has roadmaps of its own, which live in its data folder ([0010](0010-flightdeck-has-roadmaps-of-its-own.md)). Files are still never written.
- Applies to: flightdeck

## Context
The tools and agents that build a feature already read and write its roadmap in each repo. A second copy of that state
would drift, and a second writer would conflict with them.

## Decision
Flightdeck scans roadmaps where they are and keeps a local index that can be rebuilt at any time. It never writes to a
roadmap or a task file. What belongs to Flightdeck only (snoozes, pins, hidden sessions, settings) lives in its own
data folder. A roadmap is recognised by its format (a `## Phases and tasks` heading and a table with `Task` and
`Status` columns), never by its path. Claude desktop's session records are read the same way: never written, and an
unreadable one is unknown.

## Options considered
- Snooze and focus marks inside the roadmap: every tool that edits the file would have to understand them.
- Recognising roadmaps by folder: projects keep their plans in different places.

## Consequences
- Data that cannot be read shows as unknown or unparsed instead of a guess.
- Closing a task does not change its status in the roadmap.
- Only the file in the working tree is read, never another branch or ref. A plan whose rows are updated on a branch
  the checkout is not on (for example a committed plan kept up to date on its release branch) shows the checkout's
  rows until that branch is merged. Plans kept outside git are followed live. (Amended 2026-12-07: reading a plan
  from its release branch was considered and rejected.)

## Enforcement
- Invariant in `.claude/review.md`.
- `test/index.test.mjs`: "marks a task table it cannot read as unparsed instead of guessing"; `test/daemon.test.mjs`:
  "a snooze hides an item until it is woken or its time passes, and survives a reindex with the pins".
