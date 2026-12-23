# Roadmaps and tasks

A roadmap is a goal split in tasks. There are two kinds, and the app shows them side by side:

- **Flightdeck's own**, made by your agent or by you. They live in Flightdeck, and nothing is written in your project.
- **[Files](#roadmaps-that-are-files)** in your repos, such as gutix's. Flightdeck reads them and never changes them.

## Being kept in the loop

Say "let's use Flightdeck to keep me in the loop". With the [skill](skill.md), or the [MCP server](mcp.md), the agent:

1. makes a roadmap of the work, with tasks that each end in something you can see or check;
2. takes a task, and says in a line what it does at each real step;
3. shows you [what it makes](results.md);
4. asks through the task when only you can decide;
5. ends the task with what it did, and takes the next.

You can do the same from the app: **New roadmap**, **Add tasks**, and the buttons of each task.

## From the command line

```bash
fdeck plan new "Online shop" --goal "Sell the first lamp" --task "Catalog" --task "Checkout" --task "Shipping"
fdeck plan next --claim                      # takes the first task that can start, and prints all about it
fdeck task note T-01 "Loading the photos"    # what the user sees under Now
fdeck task ask T-01 "Prices with tax?"       # waits under Waiting for you
fdeck task done T-01 "12 products, checked on a phone"
```

A whole roadmap at once, with details:

```bash
fdeck plan new --from - <<'JSON'
{ "title": "Online shop", "goal": "Sell the first lamp",
  "tasks": [
    { "title": "Catalog", "detail": "Photos are in assets/", "criteria": ["12 products", "Works on a phone"] },
    { "title": "Checkout", "depends": ["T-01"], "phase": "Selling" } ] }
JSON
```

Only `title` is needed. Tasks get ids in order: `T-01`, `T-02`. [`fdeck plan`](cli.md#fdeck-plan) and
[`fdeck task`](cli.md#fdeck-task) have every option.

**Which roadmap?** Without a name, a command means the roadmap this session is on, or else the only unfinished one of the
folder. Name one by its ref, `acme-shop/online-shop`, and a task as `online-shop:T-02`.

## Statuses of a task

| Status | In the app | It means |
|---|---|---|
| `todo` | Por hacer | can start, or waits for the tasks it depends on |
| `in progress` | En progreso | an agent, or you, is on it |
| `needs you` | Te espera | there is a question only you can answer |
| `blocked` | Bloqueada | something else stops it, with the reason |
| `done` | Lista | finished, with what was done |
| `dropped` | Descartada | not going to be done |

A roadmap is done when every task is `done` or `dropped`. A task that is in progress and whose session ended is offered
again by `fdeck plan next`.

What happened, with who did it, is under **What happened** in the app and in `fdeck plan log`. `fdeck plan export`
prints a roadmap as Markdown.

## Roadmaps that are files

A Markdown file with a `## Phases and tasks` heading outside code blocks, and a table with `Task` and `Status` columns, is
a roadmap, wherever it is under your [projects folders](settings.md) and whatever its name:

```markdown
# Checkout v2: roadmap

## Phases and tasks
| Task | Repo | Status | PR |
|---|---|---|---|
| [T-01](tasks/T-01.md) Cart service | acme-api | merged | |
| [T-02](tasks/T-02.md) Pay endpoint | acme-api | in progress | |
```

A linked task file can add `**Branch:**` and `**Gate:**` lines and `## Goal`, `## Acceptance criteria` and `## Result`
sections. The files are the source of truth: `fdeck task` and the app refuse to change them, and autopilot does not run
them. [Results](results.md) can be added to their tasks, and are kept in Flightdeck.

- Each file is its own roadmap. A `ROADMAP.md` is named after its folder, any other file after itself.
- A file with the heading and no table that can be read is listed as unparsed. If it is a template, add it to `exclude`.
- A line that starts with `Status:` before the first `##` and says `deprecated` or `superseded` makes it **replaced**.
- A row is closed when its status is `merged`, `dropped`, `cancelled` or `done`. A `deferred` row stays listed and does
  not keep the roadmap open.

[Roadmap states](agents.md#roadmap-states) has the exact rules for `in flight`, `stuck`, `idle` and the others.

## Retire a roadmap

`fdeck drop <roadmap> --reason "…"`, or **No longer needed** in the app, takes a roadmap of either kind out of what waits on you.
It changes no file. `fdeck undrop` brings it back.
