# Pages and blocks

Everything on a page of the app is a block. You choose which, in what order, how wide, and what each one shows. A block you
make yourself is a [plugin](plugins.md), and goes on a page like any other.

- **In the app:** **Edit** on a page. Drag a block, change its width, open its options, add one with **Add a
  block**. **New page** is in the side bar. The menu of a page hides it, moves it, or puts it back to how it came.
- **Decks** have their options at hand: what to show, how to group it, cards or list or columns, with results or without.
- **By asking:** "make a page for design with the results and what waits for me".

## From the command line

```bash
fdeck page list                                          # the pages, with the id of each block
fdeck page blocks                                        # every block there is, with its options
fdeck page block en-vuelo deck --set group=roadmap --set results=false
fdeck page new "Design" --icon brush
fdeck page block design results --size full --set kind=image
fdeck page block design needs --size third --place 1
fdeck page reset en-vuelo                                # back to how it came
```

`fdeck page block <page> <block>`: with the name of a block it adds one, with the id of one that is there it changes it.
`fdeck page show <page>` prints a page as JSON and `fdeck page save <page> --from <file>` takes it back:

```json
{ "id": "design", "name": "Design", "icon": "brush", "hidden": false,
  "blocks": [ { "id": "b1", "block": "results", "size": "full", "title": "Renders", "options": { "kind": "image" } } ] }
```

An open app shows a change at once. A value that does not fit is refused, saying which ones do. At most 30 blocks a page
and 40 pages.

## The pages it comes with

<!-- generated: pages -->

| Page | Id | Blocks |
|---|---|---|
| Now | `ahora` | `summary`, `agents`, `needs`, `next`, `results`, `activity`, `stuck` |
| In flight | `en-vuelo` | `deck` |
| Roadmaps | `roadmaps` | `deck` |
| Tasks | `tareas` | `deck` |
| Results | `resultados` | `results` |

<!-- end generated -->

## Every block

<!-- generated: blocks -->

Sizes: `third`, `half`, `two-thirds`, `full`. Icons: `now`, `flight`, `map`, `agents`, `gallery`, `star`, `grid`, `chart`, `note`, `code`, `brush`, `cube`.

### `summary`: Summary

How many agents work, what waits for you and what is stuck. Size it comes in: `full`. No options.

### `needs`: Waiting for you

What needs your attention: questions, permissions and reviews. Size it comes in: `two-thirds`.

| Option | Values | Default | In the app |
|---|---|---|---|
| `limit` | number, 1 to 100 | `8` | How many to show |

### `agents`: Working now

What each agent does at this moment and what it will do next. Size it comes in: `full`.

| Option | Values | Default | In the app |
|---|---|---|---|
| `idle` | `true`, `false` | `false` | Show those that wait too |
| `results` | `true`, `false` | `true` | Show the last result |

### `next`: What’s next

The next tasks of each roadmap. Size it comes in: `third`.

| Option | Values | Default | In the app |
|---|---|---|---|
| `limit` | number, 1 to 50 | `6` | How many to show |

### `stuck`: Stuck

What is blocked, and what has not moved for days. Size it comes in: `half`. No options.

### `deck`: Board

Sessions, tasks or roadmaps as cards, a list or columns, grouped as you like. Size it comes in: `full`.

| Option | Values | Default | In the app |
|---|---|---|---|
| `show` | `sessions`, `tasks`, `roadmaps` | `sessions` | What to show |
| `group` | `none`, `project`, `roadmap`, `agent`, `state`, `repo` | `project` | Group by |
| `layout` | `cards`, `list`, `columns` | `cards` | Layout |
| `sort` | `attention`, `recent`, `name` | `attention` | Order |
| `include` | `active`, `open`, `all` | `active` | Include |
| `agent` | `any`, `claude`, `codex`, `cursor` | `any` | Agent |
| `project` | text | empty | Only of the project |
| `results` | `true`, `false` | `true` | Show results on the cards |
| `activity` | `true`, `false` | `true` | Show what it does now and next |

### `results`: Results

The last pictures, videos, models and documents your agents made. Size it comes in: `full`.

| Option | Values | Default | In the app |
|---|---|---|---|
| `kind` | `any`, `image`, `video`, `model`, `audio`, `document` | `any` | Kind |
| `project` | text | empty | Only of the project |
| `limit` | number, 1 to 200 | `12` | How many to show |

### `activity`: Activity

The last things that happened in your Flightdeck roadmaps. Size it comes in: `half`.

| Option | Values | Default | In the app |
|---|---|---|---|
| `limit` | number, 1 to 100 | `12` | How many lines |

### `note`: Note

A text of yours, in Markdown. Size it comes in: `third`.

| Option | Values | Default | In the app |
|---|---|---|---|
| `text` | text, Markdown | empty | Text |

<!-- end generated -->
