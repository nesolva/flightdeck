# Plugins

A plugin is a block of your own: a folder with a bit of JavaScript that draws what you want with what Flightdeck knows.
You don't need to know how to write one: ask your agent for it.

> Make me a Flightdeck block with the tasks finished this week, by project.

## Make one

```bash
fdeck plugin new week --title "My week"          # a block that already works
fdeck page block ahora plugin:week --place 1     # put it on a page
```

The app loads it again each time you save a file. `fdeck plugin list` says which one is broken, and why.

| File in `~/.flightdeck/plugins/<name>/` | What it is |
|---|---|
| `plugin.json` | its title, what it is about, its size and its options |
| `index.js` | the code |
| `style.css` | the styles, optional |

The name has lower-case letters, digits and hyphens. To share one, share the folder.

## plugin.json

```json
{
  "title": "My week",
  "about": "What was finished in the last days.",
  "size": "half",
  "options": {
    "days": { "label": "How many days", "type": "number", "default": 7 },
    "by": { "label": "Group by", "choices": { "project": "Project", "roadmap": "Roadmap" }, "default": "project" }
  }
}
```

`size` is `third`, `half`, `two-thirds` or `full`. Each option is a field in the app and a `--set key=value` in the command
line. Its `type` is `text`, `long`, `number` or `boolean`; with `choices` it is one of those.

## index.js

```js
const list = document.createElement('ul');
document.body.append(list);

flightdeck.onUpdate(({ data, options, theme }) => {
  const done = data.tasks.filter((task) => task.status === 'done');
  list.replaceChildren(...done.map((task) => {
    const item = document.createElement('li');
    item.textContent = `${task.project}: ${task.title}`;
    item.onclick = () => flightdeck.open({ task: task.id });
    return item;
  }));
});
```

| `flightdeck` | |
|---|---|
| `onUpdate(({ data, options, theme }) => …)` | runs at once, and again whenever anything changes |
| `open({ task: id })`, `open({ roadmap: id })` | shows that task or roadmap in the app |

The page is yours: put what you want in `document.body`. The block grows with it. Use `textContent`, not `innerHTML`, for
what comes in `data`: titles are text that anyone may have written.

## data

| List | Fields of each |
|---|---|
| `data.agents` | `id`, `tool` (`claude`, `codex`, `cursor`), `state` (`working`, `permission`, `waiting`, `silent`), `reason` (why it waits: `asked`, `done` or `idle`), `project`, `repo`, `title`, `now` (what it does), `next` (what it does next), `done` and `total` (steps of its own list), `taskId`, `taskTitle`, `roadmapId`, `roadmapTitle`, `since` |
| `data.needs` | `status`, `title`, `question`, `project`, `taskId`, `roadmapId`, `sessionId` |
| `data.roadmaps` | `id`, `title`, `state`, `project`, `done`, `total`, `autopilot`, `updatedAt` |
| `data.tasks` | `id`, `tid` (`T-02`), `title`, `status`, `project`, `roadmapId`, `roadmapTitle`, `note`, `question` |
| `data.results` | `id`, `name`, `kind`, `src`, `project`, `taskId`, `roadmapId`, `at` |

Any field can be `null`. Dates are ISO text. New fields can be added; the ones here keep their name and meaning.

`theme` is `{ name, colors }`, with `name` `light` or `dark`. The colours are also CSS variables that follow the theme:
`--ink`, `--ink-2`, `--ink-3` (text, from strong to quiet), `--surface`, `--rule`, `--accent`, `--accent-ink`, `--green`,
`--amber`, `--red`.

## What it cannot do

It runs in a frame of its own, apart from the app. It has no network and no files. It cannot load a library from the web
(paste it in `index.js` instead), and it cannot answer, start, close or change anything. It cannot show the image of a
result: `src` is an address of the app, for it to know which one it is. So a plugin someone gives you can see the titles
of your work, and can send them nowhere.
