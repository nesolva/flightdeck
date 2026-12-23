# 0016. A week in numbers is counted here and shared by the user

- Date: 2026-12-23
- Status: accepted
- Applies to: flightdeck

## Context
People want to show what they did with their agents. That needs numbers Flightdeck did not have, lines of code and tokens,
and a way to share them with no server and no telemetry ([0004](0004-local-only-with-no-runtime-dependencies.md)).

## Decision
- The numbers are counted when the user opens the screen or runs `fdeck recap`, never in the background. Nothing is stored.
- Tokens come from the transcripts of Claude Code and Codex. Only the counts, the model, the time and the id of each answer are
  taken. Reading from the cache is left out: it repeats the same text on each step and would be nearly all of the number.
- Lines are what the user's own commits added to the default branch. Branches are left out: a squashed one would count twice.
- What cannot be known is `null` and says "no data", never 0.
- The picture is drawn in the app, on a canvas. It goes nowhere: the user copies or saves it. Projects are not named until they
  say so.
- It uses B612, the typeface of the website, shipped with the app under the SIL Open Font License.

## Consequences
- Codex and Claude Code can change their files: then a number is missing, and the rest still works.
- Commits an agent made under its own name are not counted as the user's.

## Enforcement
- Invariant in `.claude/review.md`.
- `test/recap.test.mjs`, `test/recap.spec.mjs`.
