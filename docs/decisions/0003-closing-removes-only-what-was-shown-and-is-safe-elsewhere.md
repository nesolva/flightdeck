# 0003. Closing removes only what the plan showed and what is safe elsewhere

- Date: 2026-11-29
- Status: accepted
- Applies to: flightdeck

## Context
Closing a task deletes worktrees, branches and build output. A wrong delete can lose work that exists nowhere else.

## Decision
- The plan is worked out from git when it is asked for, and again when it runs. With a fingerprint, a plan that has
  changed since removes nothing (with `--merged`, the changed task is skipped). The app always sends it.
- Only `roots` in `config.json` bound what can be deleted. No flag or request widens them.
- A main checkout is never touched. A worktree stays when it is dirty, locked, has work that exists nowhere else, has no
  commits of its own, holds an ignored git repo or another worktree, or an agent is working in it.
- A local branch goes only when its work is in the default branch or in a merged or closed pull request. A remote branch
  goes only when its merged pull request holds exactly its latest commit.
- Build output goes only from the folders in `buildDirs` that git ignores.
- When a check cannot be answered, the item stays. Everything kept is listed with its reason.

## Options considered
- Archiving the agent's chat: there is no supported way from outside, so the session is hidden and comes back if it
  becomes active.

## Consequences
- Other ignored files inside a removed worktree go with it, so the plan names them.
- A branch merged in a way git and `gh` cannot show stays, and the user removes it.

## Enforcement
- Invariant in `.claude/review.md`.
- `test/cleanup.test.mjs`: "close refuses what the guards protect, says why, and touches nothing", "a close does what its
  dry run listed, nothing else, and says how much it freed" and "a close given the fingerprint of its dry run refuses,
  and removes nothing, when the plan has changed since".
