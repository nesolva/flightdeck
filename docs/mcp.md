# MCP server

`fdeck mcp` is a local [Model Context Protocol](https://modelcontextprotocol.io) server, for apps that cannot run
commands, such as Claude Desktop. **Claude Code and Codex don't need it:** the [skill](skill.md) and the command line do
the same with less context.

It speaks over standard input and output, and opens no port. Each tool runs an `fdeck` command and gives back what it
prints, so both ways behave the same.

## Connect it

`fdeck mcp --how` prints this with the paths of your install.

**Claude Desktop:** Settings, Developer, Edit Config:

```json
{ "mcpServers": { "flightdeck": { "command": "/usr/local/bin/node", "args": ["/usr/local/lib/node_modules/@nesolva/flightdeck/bin/deck.mjs", "mcp"] } } }
```

**Claude Code:** `claude mcp add --scope user flightdeck -- fdeck mcp`

**Codex:** `codex mcp add flightdeck -- fdeck mcp`

## What it cannot do

Delete or close work, install or update anything, change settings, or turn autopilot on. Those are for the user, in the app
or a terminal. `flightdeck_command` refuses any command that is not in its list.

An answer with `isError: true` says what was wrong in its text. "Nothing to report" is not an error. Protocol versions:
`2025-06-18`, `2025-03-26` and `2024-11-05`. It has tools only: no resources and no prompts.

## Tools

<!-- generated: tools -->

### flightdeck_status

What needs the user and what is in flight, across every project.

No arguments.

### flightdeck_show

One roadmap or one task in full.

| Argument | Type | Required | What it is |
|---|---|---|---|
| `ref` | string | yes | <roadmap>, a task id like T-02, or <roadmap>:T-02 |
| `folder` | string |  | Absolute path of the project folder this is about. Needed to make a roadmap; else only to tell which one is meant. |

### flightdeck_create_roadmap

Make a roadmap the user can follow in the Flightdeck app. Split the work in tasks that each end in something to show.

| Argument | Type | Required | What it is |
|---|---|---|---|
| `title` | string | yes | Short, in the user's language |
| `goal` | string |  | What will be true when it is done |
| `folder` | string | yes | Absolute path of the project folder this is about. Needed to make a roadmap; else only to tell which one is meant. |
| `tasks` | list of { title, detail, phase, depends, criteria } |  |  |

### flightdeck_next_task

Take the next task of a roadmap: it goes in progress, and everything known about it comes back.

| Argument | Type | Required | What it is |
|---|---|---|---|
| `roadmap` | string |  | Its ref; omit it for the one of the folder |
| `folder` | string |  | Absolute path of the project folder this is about. Needed to make a roadmap; else only to tell which one is meant. |

### flightdeck_update_task

Keep a task up to date while you work, so the user can follow it.

| Argument | Type | Required | What it is |
|---|---|---|---|
| `task` | string | yes | T-02 or <roadmap>:T-02 |
| `folder` | string |  | Absolute path of the project folder this is about. Needed to make a roadmap; else only to tell which one is meant. |
| `action` | `start`, `note`, `ask`, `block`, `done`, `reopen`, `drop` | yes | note: what you do now. ask: a question only the user can answer. block: something else stops it. done: finished and checked. |
| `text` | string |  | The note, question, reason or result |
| `pr` | string |  | Pull request number or address, with done |

### flightdeck_add_task

Add a task to a roadmap.

| Argument | Type | Required | What it is |
|---|---|---|---|
| `roadmap` | string | yes | Its ref |
| `title` | string | yes | Short |
| `detail` | string |  | What to know |
| `folder` | string |  | Absolute path of the project folder this is about. Needed to make a roadmap; else only to tell which one is meant. |

### flightdeck_add_result

Show the user what a task is making: an image, video, 3D model (glb, stl, obj), sound, page, document or address.

| Argument | Type | Required | What it is |
|---|---|---|---|
| `target` | string | yes | A task or a roadmap |
| `file` | string | yes | Absolute path, or an http address |
| `name` | string |  | Reuse it to add a new version |
| `note` | string |  | One line |
| `preview` | string |  | An image of a file that cannot be shown, like a .blend |
| `folder` | string |  | Absolute path of the project folder this is about. Needed to make a roadmap; else only to tell which one is meant. |

### flightdeck_command

Any other fdeck command, as a list of words. Start with ["help"] or ["help", "page"]. Allowed: board, waiting, roadmaps, show, sessions, stale, help, plan, task, result, page, plugin, recap, doctor, snoozed, reindex.

| Argument | Type | Required | What it is |
|---|---|---|---|
| `args` | list of strings | yes |  |
| `stdin` | string |  | For --from - |
| `folder` | string |  | Absolute path of the project folder this is about. Needed to make a roadmap; else only to tell which one is meant. |

<!-- end generated -->
