# Install Flightdeck for someone

For an agent whose user asked to install, set up or repair Flightdeck. The user may not be technical: do the steps
yourself, and tell them only what they have to do or decide.

## Install

1. **Node 24 or newer.** `node --version`. If it is missing or older, ask before installing it, and use what the system
   already uses (nvm, fnm, Homebrew, winget, the distribution's packages, or https://nodejs.org).
2. **Install the package:** `npm i -g @nesolva/flightdeck`. On `EACCES`, do not use `sudo`: set a prefix the user owns
   (`npm config set prefix ~/.local`, with `~/.local/bin` in the `PATH`) and run it again.
3. **Set it up:** `fdeck setup`. It adds the hooks and the skill, finds the projects folder, starts the service and opens
   the app. It is safe to run again. On a machine without a screen: `fdeck setup --no-open`.
4. **Check it:** `fdeck doctor`. One line each: `ok`, `warn` (works without it) or `fail`, and `fix:` with the command.
   Run the fixes for each `fail`. `gh` is optional: offer it, don't insist.
5. **Where the projects are.** If `doctor` warns about the projects folder, ask the user where they keep them, then
   `fdeck config set roots '["~/their-folder"]'`.

## Tell the user

- Open a **new** session of Claude Code or Codex: the hooks and the skill load when a session starts. Codex asks once to
  trust the hook.
- Then say: "Let's use Flightdeck to keep me in the loop".
- The app is `fdeck app`. On macOS it is also in Applications.

## Configure it when they ask

| They ask | Do |
|---|---|
| "Group it by roadmap", "hide the images", "make me a page for design" | [`fdeck page`](pages.md): `fdeck page list`, `fdeck page blocks`, then `fdeck page block …` |
| "I want a block that shows …" | [`fdeck plugin new <name>`](plugins.md), edit it, then put it on a page |
| "Don't notify me so much", "dark theme" | `fdeck help config`, `fdeck config get <key>`, `fdeck config set <key> <json>` |
| "Update it" | `fdeck update` |
| "It is not working" | `fdeck doctor`, and fix what it says |
| "Remove it" | [Uninstall](getting-started.md#uninstall) |

An open app shows each change at once.

## Do not

- Do not turn on [autopilot](autopilot.md), or widen what it may do, because it seems useful. Only when the user asks for
  it in so many words, after telling them what it does: it runs Claude Code without anyone watching.
- Do not edit `~/.flightdeck/index.sqlite` or the hook lines in the settings of Claude Code, Codex or Cursor: use the
  commands.
- Do not delete `~/.flightdeck`: the user's roadmaps and results are in it.
