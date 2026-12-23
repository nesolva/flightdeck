# Settings

Change them in **Settings**, or with `fdeck config set <key> <json>`, or in `~/.flightdeck/config.json`. All three check the
value in the same way. A key that is missing uses its default.

```bash
fdeck config get notify.states
fdeck config set staleDays 5
fdeck config set appearance.theme '"dark"'
fdeck config set roots '["~/projects", "~/work"]'
```

| Key | Default | What it sets |
|---|---|---|
| `roots` | `["~/projects"]` | folders to look for projects in, and the only places closing can delete from |
| `exclude` | `**/.claude/worktrees/**`, `**/node_modules/**`, `**/.planning/**`, `**/test/fixtures/**`, `**/templates/ROADMAP.md` | globs to skip. Your list replaces this one |
| `projects` | `{}` | project name to repo-name globs, such as `{"Acme": ["acme-*"]}`. `fdeck project` changes one at a time |
| `projectsIgnored` | `[]` | suggested projects you said no to |
| `reviewsIgnored` | `[]` | repo-name globs: pull requests that ask for your review there are not listed |
| `staleDays` | `3` | days with no change before a started roadmap is "Not moving". 1 to 60 |
| `silentMinutes` | `20` | a working session this quiet shows as silent. 5 to 240 |
| `abandonedDays` | `14` | days with no update before an open pull request counts as abandoned. 1 to 365 |
| `notify.states` | `["permission", "asked"]` | what notifies. The rest of them: `fdeck help daemon` |
| `notify.afterMinutes` | `5` | how long it waits before notifying. 0 to 120 |
| `notify.sound` | `false` | whether it plays a sound |
| `appearance.theme` | `"system"` | `system`, `light` or `dark` |
| `appearance.language` | `"auto"` | `es`, `en`, or `auto`: the browser's language, Spanish or else English. Notifications and what autopilot writes follow it |
| `appearance.animateHeaders` | `true` | motion in the headers |
| `appearance.animateCards` | `false` | motion in the cards |
| `buildDirs` | `target`, `node_modules`, `dist`, `.next`, `build` | build folders, for disk use and cleaning up |
| `cleanup.deleteRemoteBranch` | `true` | whether closing a task deletes its branch on `origin` |
| `cleanup.hideSession` | `true` | whether closing a task hides its sessions |
| `autopilot.enabled` | `true` | `false` holds every roadmap. No roadmap runs until you turn it on in it |
| `autopilot.permissionMode` | `"acceptEdits"` | `acceptEdits`, `auto` or `dontAsk` |
| `autopilot.allowedTools` | `[]` | what a run may also use, such as `["Bash(npm test *)"]` |
| `autopilot.parallel` | `2` | roadmaps running at the same time. 1 to 6 |
| `autopilot.maxMinutes` | `60` | how long one task may take. 5 to 480 |
| `autopilot.maxBudgetUsd` | `0` | the most one task may spend, in dollars. `0`: no limit |
| `autopilot.model` | `""` | a model for the runs. Empty: Claude Code's default |
| `updates.check` | `true` | asking the npm registry, once a day, for the last version |

[Autopilot](autopilot.md) says more about its settings. Pages are not a setting: see [Pages and blocks](pages.md).

## Environment variables

| Variable | What it sets |
|---|---|
| `FLIGHTDECK_HOME` | the data folder, instead of `~/.flightdeck`. Install the service again after changing it |
| `CLAUDE_CONFIG_DIR`, `CODEX_HOME` | where Claude Code and Codex keep theirs, as those tools read them |
| `FLIGHTDECK_CLAUDE_SETTINGS`, `FLIGHTDECK_CODEX_HOOKS`, `FLIGHTDECK_CURSOR_HOOKS` | the settings file `fdeck install` adds the hooks to |
| `FLIGHTDECK_APPLICATIONS` | the folder `fdeck install` puts the Mac app in |
| `FLIGHTDECK_DESKTOP_SESSIONS` | the folder of the Claude desktop app's session records |
| `FLIGHTDECK_LAUNCH_AGENTS`, `FLIGHTDECK_SYSTEMD_UNITS` | the folder the service's file goes to |
| `FLIGHTDECK_DEBUG` | `gh`: each command says on stderr when it really calls `gh` |
| `FLIGHTDECK_CLOUD_URL` | the address of the [accounts server](cloud-api.md), for whoever works on it: `https`, or `http` on this computer. Without it there are no accounts yet |
| `FLIGHTDECK_AUTOPILOT` | set by Flightdeck in the runs of autopilot, so that a run cannot turn it on or widen it |

## The data folder

| In `~/.flightdeck/` | What it is |
|---|---|
| `config.json` | the settings |
| `index.sqlite` | your roadmaps, pages, snoozes and pins, and what was read from your repos |
| `results/` | the copies of your results |
| `plugins/` | your blocks |
| `sessions/` | one small file for each session |
| `runs/` | the output of autopilot's runs, for 30 days |
| `account.json` | your session, if you signed in to a [Flightdeck account](account.md). Only your user can read it. Do not copy it to another computer: sign in there |
| `update.json` | the last version found, and how the last update went |
| `flightdeck.log` | what the daemon did, with no prompt text and no titles |

To back up your roadmaps, copy the whole folder while Flightdeck is not running.
