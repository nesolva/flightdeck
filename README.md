# Flightdeck

**Know what your coding agents are doing.** What each one works on now, what comes next, what stopped, and what needs you:
in one place, for Claude Code, Codex and Cursor, on macOS, Linux and Windows.

![The Now page: what each agent is doing now and next, what waits for an answer, and the last results](docs/screenshot.png)

## Install

Ask your agent. Paste this to Claude Code or Codex:

> Install Flightdeck for me, following https://github.com/nesolva/flightdeck/blob/main/docs/install-for-agents.md, and
> leave it open.

Or do it yourself, with [Node](https://nodejs.org) 24 or newer:

```bash
npm i -g @nesolva/flightdeck
fdeck setup
```

Then open a new session of your agent and say: **"Let's use Flightdeck to keep me in the loop"**.
[Getting started](docs/getting-started.md) has the rest.

## What it does

- **Follows the work.** Your agent makes a roadmap, takes its tasks one by one, and says in a line what it is on. There is no
  format to learn, and nothing is written in your project. Already have roadmaps in Markdown, or use gutix? It
  [reads those too](docs/roadmaps.md#roadmaps-that-are-files).
- **Asks you once, in one place.** Questions, permissions and blocks are under **Waiting for you**. You answer there.
- **Shows what is being made.** [Images, textures, 3D models, videos and pages](docs/results.md), version after version.
- **Goes on by itself, if you say so.** [Autopilot](docs/autopilot.md) runs a roadmap's tasks one after another, within your
  limits, and stops when it needs you.
- **Is yours to shape.** Everything on a page is a [block](docs/pages.md): move it, group it, filter it, or ask your agent to
  [make a new one](docs/plugins.md).
- **Cleans up after.** The worktrees, branches and build output a finished task left, removed after showing you the list.
- **Stays on your computer.** No account needed, no telemetry. [What it reads and keeps](docs/guide.md#what-the-hooks-store).

The app is in English and Spanish: it follows your browser, or what you choose in its settings. The command line and the
documentation are in English.

## Made for agents

You can ask for any of it in your own words: installing it, setting it up, changing a page, making a block. The
[skill](docs/skill.md) teaches Claude Code and Codex how. The [command line](docs/cli.md) has short output, stable exit codes
and `--json`. Apps that cannot run commands, such as Claude Desktop, connect to the local [MCP server](docs/mcp.md).

```bash
fdeck                 # what needs you, and what is moving
fdeck plan next       # what to go on with
fdeck doctor          # what is wrong, with the fix for each thing
```

## Documentation

All of it is in [`docs/`](docs/README.md): the [guide to the app](docs/guide.md), the [settings](docs/settings.md), the
[command line](docs/cli.md), the [MCP server](docs/mcp.md), the [local API](docs/api.md) and more.

## Requirements

- Node 24 or newer, and git. There are no other packages to install.
- macOS 13 or newer, Linux, or Windows 10 or newer. The native app with its menu-bar item is only for macOS; on the others
  the board opens in your browser.
- Optional: [`gh`](https://cli.github.com), for pull requests and checks, and
  [localci](https://github.com/nesolva/localci), for local test runs. Without them, that is shown as unknown.

## Development

```bash
npm ci
npm test              # unit tests
npm run test:ui       # the app in a browser; once: npx playwright install chromium
npm run demo          # the app with made-up data
npm run docs          # writes the generated parts of docs/
```

After changing `native/app/`, run `npm run build:app` (needs Xcode or its Command Line Tools) and commit the app it writes
with the source. The rules of the code are in [`.claude/review.md`](.claude/review.md) and the
[decisions](docs/decisions/).

## License

Free for personal and noncommercial use, under the [PolyForm Noncommercial License 1.0.0](LICENSE). For commercial or
enterprise use, [write to us](docs/license.md). Versions up to 0.7.0 are under MIT.
