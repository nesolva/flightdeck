# 0012. Autopilot is turned on by the user, roadmap by roadmap, and is bounded

- Date: 2026-12-23
- Status: accepted
- Applies to: flightdeck

## Context
A roadmap whose tasks are clear can move without someone starting each one. Running an agent with nobody watching costs
money and can do harm, and [0009](0009-the-next-step-is-written-never-sent.md) kept Flightdeck from starting anything.

## Decision
- Off by default, for one of Flightdeck's own roadmaps at a time, and only the user turns it on. The skill says so, the MCP
  server refuses it, and a run cannot do it for itself or others.
- One task at a time in a roadmap, each in a new `claude -p`, in a worktree and branch of the roadmap's own when the folder
  is a git repo. It does not push, merge or open pull requests.
- The prompt is fixed words around the task's ref. The task's own text is read by the agent through `fdeck`, as data.
- What it may do is the user's Claude Code permissions, plus its own `fdeck` and git commands, plus what the user adds. The
  mode that skips every permission is not accepted as a setting.
- A limit of time for each task, and one of money when the user sets it. A run that asks, blocks, fails or ends with its task
  open holds the roadmap until the user acts.
- The log gets ids and codes, never a title. The output of a run stays in the data folder for 30 days.

## Options considered
- Skipping permissions, so that nothing stops it: what it runs, nobody is watching.
- Doing it with the user's open session: it would type in a session the user is in.

## Consequences
- A task that needs a command with no permission ends blocked and names it, and the user decides whether to allow it.
- It runs Claude Code only. Codex has another set of permissions and would need its own rules.

## Enforcement
- Invariants in `.claude/review.md`.
- `test/autopilot.test.mjs`, `test/own-api.test.mjs` ("what is the user's to decide stays out of reach").
