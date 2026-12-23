# Flightdeck documentation

**To use it**

| Page | What is in it |
|---|---|
| [Getting started](getting-started.md) | Install it on macOS, Linux or Windows, and the first five minutes |
| [Guide](guide.md) | The app, page by page: what waits on you, sessions, projects, closing tasks, notifications, privacy |
| [Roadmaps and tasks](roadmaps.md) | How your agent keeps you in the loop, and what each status means |
| [Autopilot](autopilot.md) | Letting a roadmap move on its own, and what it may do |
| [Results](results.md) | Images, videos, 3D models and documents your agents make, seen as they make them |
| [Pages and blocks](pages.md) | Shaping the app: every block and every option |
| [Plugins](plugins.md) | Making a block of your own |
| [Your account](account.md) | Optional: what it is for, signing in, and exactly what it sends |
| [Settings](settings.md) | Every setting, the environment variables, and where the data is |

**For agents, and for whoever connects something**

| Page | What is in it |
|---|---|
| [Install it for someone](install-for-agents.md) | The steps for an agent that is asked to install or set up Flightdeck |
| [Using Flightdeck from an agent](agents.md) | The output contract, exit codes and states |
| [Skill](skill.md) | What the skill teaches Claude Code and Codex, and where it goes |
| [Command line](cli.md) | Every command |
| [MCP server](mcp.md) | Every tool, and how to connect it |
| [Local HTTP API](api.md) | Every route, event and check of the local server |
| [Accounts server](cloud-api.md) | What Flightdeck asks the server of the accounts, and what it has to answer |

**How it is built:** [decisions](decisions/), [models](models/README.md), [visual identity](design/IDENTITY.md). **What you may do with it:**
[license and commercial use](license.md).

The parts of `cli.md`, `mcp.md` and `pages.md` marked as generated come from the code: run `npm run docs` after changing
a command, a tool or a block. `npm test` fails when a command, tool, route, action, block, setting or environment
variable is missing here.
