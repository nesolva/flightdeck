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
- A main checkout is never removed. Of a main checkout, and of a worktree that stays, only the build output that git
  ignores can go, and only when no session is open there (a session that is not `ended`, with its folder inside it, nested
  worktrees included) and fdeck is not running inside it. A worktree stays when it is dirty, locked, has work that exists nowhere else, has no
  commits of its own, holds an ignored git repo or another worktree, or an agent is working in it.
- A local branch goes only when its work is in the default branch or in a merged or closed pull request. A remote branch
  goes only when its merged pull request holds exactly its latest commit.
- Build output goes only from the folders in `buildDirs` that git ignores. One inside a folder whose whole content git
  ignores is not build output (a Python environment has pip's own `build` module).
- A sweep (the whole of one repo, `fdeck close --sweep`) follows the same rules, and a branch goes in it only when its
  work is merged: in the default branch, or a merged pull request holds its tip. A pull request closed without merging
  is not enough (`closed-pr`), and a branch no one merged stays. Nothing goes that is the default branch, the branch a
  row that is not closed (or a release line that is not merged, or an open pull request) merges into, a branch with no
  commits of its own, a worktree with no branch, or a branch or worktree where a session is open. A worktree goes only
  when its branch does.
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
- The sweep, in the same file: "a sweep lists what goes and keeps the rest with its reason, and touches nothing", "a sweep
  with gh unanswered removes no branch that is not in the default branch, and no remote one", "a sweep outside the roots, or
  with none, lists nothing as a candidate", "a sweep does what its dry run listed and nothing else, stops at the first
  step that fails, and forgets what it measured", "a sweep keeps a build folder that holds another worktree, and a run leaves that
  worktree and its work" and "a sweep takes the build output of a versioned package, and nothing
  inside an ignored folder that is not build output".
