# Getting started

Flightdeck shows what your coding agents are doing, what they do next, what stopped, and what needs you. It runs on your
computer, on macOS, Linux and Windows.

## The easy way: ask your agent

Paste this to Claude Code or Codex:

> Install Flightdeck for me, following https://github.com/nesolva/flightdeck/blob/main/docs/install-for-agents.md, and
> leave it open.

## By hand

You need [Node](https://nodejs.org) 24 or newer, and git.

```bash
npm i -g @nesolva/flightdeck
fdeck setup
```

`fdeck setup` connects Claude Code, Codex and Cursor, finds your projects folder, keeps Flightdeck running from when you
log in, and opens it. It is safe to run again. If something is missing it says what, with the command that fixes it.
`fdeck doctor` says the same at any time.

| | How the app opens | What keeps it running |
|---|---|---|
| **macOS** | Flightdeck.app, with a menu-bar item | a LaunchAgent |
| **Linux** | your browser; it can install it as an app | a systemd user service |
| **Windows** | your browser; it can install it as an app | an entry in your logon programs |

On Linux without systemd (some containers, WSL without it), open it with `fdeck app`, which leaves it running until you
log out.

## The first five minutes

1. Open a **new** session of Claude Code or Codex in your project. Sessions that were open before the install are not
   seen until they do something new. Codex asks you once to trust the new hook.
2. Tell it: **"Let's use Flightdeck to keep me in the loop"**, and what you want done.
3. It makes a roadmap with its tasks. Look at **Ahora**: what it does now, what comes next, and what it made.
4. When it needs a decision, the question is under **Te esperan**. Answer it there. The agent reads the answer when it
   goes on.
5. If you want the roadmap to move on its own, turn on its **Autopilot** switch. Read [what it may do](autopilot.md) first.

You never have to write a roadmap file or learn a format. If you already keep roadmaps in Markdown, or use gutix,
Flightdeck [reads those too](roadmaps.md#roadmaps-that-are-files).

## Make it yours

- **Editar** on any page moves, resizes, adds and removes its blocks. See [Pages and blocks](pages.md).
- Or ask: "in Flightdeck, group En vuelo by roadmap and hide the results". Your agent can do it with `fdeck page`.
- Or ask for something that does not exist yet: "make me a Flightdeck block with this week's finished tasks". See
  [Plugins](plugins.md).

## Update

When there is a new version, a card in the side bar says so. **Actualizar** installs it and opens Flightdeck again.
**Ajustes, Actualización** has the same button. In a terminal: `fdeck update`.

## Uninstall

```bash
fdeck install --remove     # the hooks, the skill and the Mac app
fdeck daemon uninstall     # what keeps it running
npm uninstall -g @nesolva/flightdeck
```

Your roadmaps, results and settings stay in `~/.flightdeck`. Delete that folder to remove them too.
