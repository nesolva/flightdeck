# 0009. The next step is computed from the roadmap and written into Claude, never sent

- Date: 2026-12-08
- Status: accepted
- Amended: 2026-12-23: this is still so for roadmaps that are files. One of Flightdeck's own can run on autopilot when the user turns it on ([0012](0012-autopilot-is-turned-on-by-the-user-and-bounded.md)).
- Applies to: flightdeck

## Context
To decide which `gutix:ship` step a roadmap needs (dispatch, integrate or release), the user had to open the roadmap
and read its rows. Flightdeck already reads the rows, the pull requests and the sessions, so it can name that step and
start it in one click. Starting it has a cost: a Claude session that runs a step nobody asked for, or runs it twice.

## Decision
- The step is computed by one pure rule over the indexed roadmap and the board's sessions, in the order integrate,
  dispatch, release. A dependency counts as delivered only when it is `integrated` or `merged`. Release is offered only
  when every row is integrated, closed or parked and at least one is integrated (`Ships alone` is not read).
- Only roadmaps whose plan is local (`Plan: local`) get a step. A plan kept in git shows no button, and a line says why.
- When `gh` could not answer and a row may have a pull request, there is no step (`pulls-unknown`): the rule does not
  guess ([0001](0001-roadmaps-are-the-source-of-truth.md)). A `gutix:ship` session of the same step and roadmap that is
  still open also hides it (`ship-running`).
- The command is a fixed template, `/gutix:ship <step> <indexed roadmap path>`, never text from the roadmap. A path with
  a control character gives no command.
- The app's button opens a new Claude session in the repo's main checkout with that command written and **not sent**:
  the user sends it. The server recomputes the step on a fresh snapshot and refuses (409) when it changed; nothing
  from the request goes into the link, it only picks between indexed values.
- The step is shown apart: a button on the roadmap's card and screen, and `next` in `fdeck show` and
  `fdeck roadmaps --json`. It never counts in «Te esperan», never notifies and is not in the menu bar. The board's JSON
  carries the step without a path or a command; only the CLI prints the command to copy.
- An agent that reads `next` does not run the step on its own: starting a step is the user's.

## Consequences
- `next` is part of the agents' contract ([docs/agents.md](../agents.md), [0005](0005-the-cli-is-the-agents-interface.md)).
- When `gutix:ship` changes its rules, this rule must follow, or the button offers a step `gutix:ship` would not take.
- The `claude://code/new` link is built in one function, so a change in Claude's link format is one edit.

## Enforcement
- Invariant in `.claude/review.md`.
- `test/next-step.test.mjs`, `test/ship.test.mjs`, `test/server.test.mjs`, `test/ui.spec.mjs`.
