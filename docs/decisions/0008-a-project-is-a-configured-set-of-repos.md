# 0008. A project is a configured set of repos, and only configured projects ask gh for pull requests

- Date: 2026-12-06
- Status: accepted
- Applies to: flightdeck

## Context
A project screen should show, per repo, its git state, its open pull requests, the ones that ask for the user's
review and the abandoned ones. Pull requests come from `gh`, and every `gh` call costs time on each refresh.

## Decision
- A project is a named set of repos, with no level above it. It is configured with `fdeck project set` or in the
  app, through the same validation and the same atomic write; `fdeck config` accepts only the settings keys.
- Review requests are listed only for the project's repos, and a repo can be left out (`reviewsIgnored`) even when it
  is cloned.
- Each refresh adds one `gh search prs` per project (naming only its repos, in batches that fit one query, so another
  project's requests never fill the 100-result limit) for review requests plus one open pull request list per repo of a configured
  project: no new call when no project is configured. Projects found by folder or session link get no pull request
  data, and their screen says to run `fdeck project set`.
- An abandoned pull request is open, by any author, with no update in `abandonedDays` (default 14). Its author is
  shown.
- A list that reaches its limit, or a `gh` call that fails, is unknown (`null`), never an empty list. The screen tells
  "not asked", "left out" and "gh failed" apart.

## Consequences
- The project view's shape is part of the agents' contract ([docs/agents.md](../agents.md),
  [0005](0005-the-cli-is-the-agents-interface.md)).
- More configured repos mean more `gh` calls per refresh, paced by the gh cache interval.

## Enforcement
- Invariant in `.claude/review.md`.
- `test/project-pulls.test.mjs`, `test/project-view.test.mjs`, `test/config-cli.test.mjs`,
  `test/project-screen.spec.mjs`.
