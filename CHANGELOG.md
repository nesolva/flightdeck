# Changelog

## 0.1.0

First release.

- Finds gutix roadmaps under your folders by their format and indexes them locally.
- Session hooks for Claude Code and Cursor (`fdeck install`) that print nothing and store no prompt or response
  text (only the title the tool gives a session, which it may derive from your first message), and a link from each
  session to its task where one can be told.
- `fdeck close --fingerprint <value>` runs a close only if its plan is the one a dry run showed; agents pass it.
- Command line for people and agents: `fdeck`, `waiting`, `roadmaps`, `show`, `sessions`, `stale`, `branches`,
  `disk`, `reindex` and `help`, with `--json` and stable exit codes.
- Pull requests and checks through `gh`, and test runs through localci, both optional.
- Snooze and focus (`snooze`, `snoozed`, `unsnooze`, `pin`).
- A daemon that keeps the index current and sends macOS notifications (`fdeck daemon`).
- A local app for macOS (`fdeck app`), in Spanish: board, project, repo, roadmap and task screens, filters, search,
  a right-click menu, settings and optional animated colour.
- Closing a finished task from the app or with `fdeck close`, with a dry run and guards over worktrees, branches and
  build output, and `fdeck closed`.
- A menu-bar counter on macOS: how many things wait on you, the first five with a one-hour snooze, and a click that
  opens the app at the first one (`fdeck app --task`, `--roadmap`).
- An agent skill file (`skill/SKILL.md`).
- The package installs only on macOS. The menu-bar helper is started again, with growing waits, if it stops.
