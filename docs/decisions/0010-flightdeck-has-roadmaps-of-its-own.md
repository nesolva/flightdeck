# 0010. Flightdeck has roadmaps of its own, kept in its data folder

- Date: 2026-12-23
- Status: accepted
- Applies to: flightdeck

## Context
Only someone who kept roadmap files, in gutix's format, had something to see. Most people ask their agent for the work and
want to follow it, without learning a format or having files added to their project.

## Decision
- An agent (`fdeck plan`, `fdeck task`) or the user (the app) can make a roadmap that lives in `index.sqlite`. Nothing is
  written in the project.
- The same rules, states and screens serve both kinds. A roadmap that is a file is still never written
  ([0001](0001-roadmaps-are-the-source-of-truth.md)): the commands and the API refuse to change one.
- Each change is recorded with who made it (the user, or a session) and when. The user's answer to a task goes to the agent
  through the task.
- A session is linked to its task by the id its tool sets in the environment, not by guessing.
- A task taken by a session that is still alive is not given to another one, unless forced.

## Options considered
- Writing a Markdown file in the repo: it would need commits, would be in the way of people who don't want it, and two
  writers would conflict.

## Consequences
- `index.sqlite` is no longer only an index that can be rebuilt: deleting it loses the user's own roadmaps. A rebuild never
  drops those tables, and `fdeck plan export` prints one as Markdown.

## Enforcement
- Invariants in `.claude/review.md`.
- `test/plans.test.mjs`, `test/own-api.test.mjs` ("a roadmap that is a file is never written").
