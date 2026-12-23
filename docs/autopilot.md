# Autopilot

With autopilot on, Flightdeck runs the tasks of a roadmap on its own, one after another, each in a new Claude Code
session. You see each one as any other session, and it stops when it needs you.

**It runs Claude Code without anyone watching, and it uses your Claude plan or API credit.** It is off until you turn it
on, roadmap by roadmap. An agent does not turn it on by itself.

- **In the app:** the **Autopilot** switch of the roadmap. **Stop** ends the task that is running now.
- **In a terminal:** `fdeck plan autopilot <roadmap> on`, and `off`. `off --now` ends the running task too.

It works on Flightdeck's own roadmaps, not on [roadmaps that are files](roadmaps.md#roadmaps-that-are-files). It needs
Claude Code installed. It does not run Codex or Cursor in this version.

## What happens

1. Flightdeck takes the first task that can start, and runs `claude -p` with fixed instructions and the name of the task.
2. In a git repo, the work goes to a **worktree and a branch of the roadmap's own**. Your checkout is not touched. It
   commits there, and does not push, merge or open a pull request unless the task says so.
   Outside git, it works in the folder itself.
3. The run ends its task as `done`, or asks you, or says what stops it. Then the next task starts.
4. The roadmap holds when a task it ran asks you something or is blocked, when a run ends without closing its task, or when
   it goes over the time or budget. The roadmap's screen says why. Answer, or press **Reopen**, and it goes on.

It does not start a task while another session works in that roadmap, or while one you began by hand is in progress.

## What a run may do

| Setting | Default | What it sets |
|---|---|---|
| `autopilot.enabled` | `true` | `false` holds every roadmap at once |
| `autopilot.permissionMode` | `"acceptEdits"` | Claude Code's permission mode: `acceptEdits`, `auto` or `dontAsk`. The mode that skips every permission is not accepted |
| `autopilot.allowedTools` | `[]` | commands it may also run, such as `["Bash(npm test *)"]` |
| `autopilot.parallel` | `2` | roadmaps running at the same time, 1 to 6 |
| `autopilot.maxMinutes` | `60` | how long one task may take, 5 to 480 |
| `autopilot.maxBudgetUsd` | `0` | the most one task may spend, in dollars. `0`: no limit |
| `autopilot.model` | `""` | a model. Empty: Claude Code's own default |

Always allowed, so that it can report and commit: `fdeck task`, `fdeck plan next`, `fdeck plan log`, `fdeck show`,
`fdeck result`, and `git status`, `diff`, `log`, `add` and `commit`. Whatever your own Claude Code settings allow or deny
applies too. When it needs a command it has no permission for, the task ends blocked and names it: add it to
`allowedTools` if you agree.

A run cannot turn autopilot on, or change these settings through `fdeck`.

The settings are under **Settings, Autopilot**, or `fdeck config set autopilot.maxMinutes 90`.
