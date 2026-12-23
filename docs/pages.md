# Pages and blocks

Everything on a page of the app is a block. You choose which, in what order, how wide, and what each one shows. A block you
make yourself is a [plugin](plugins.md), and goes on a page like any other.

- **In the app:** **Editar** on a page. Drag a block, change its width, open its options, add one with **Agregar un
  bloque**. **Nueva página** is in the side bar. The menu of a page hides it, moves it, or puts it back to how it came.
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
| Ahora | `ahora` | `summary`, `agents`, `needs`, `next`, `results`, `activity`, `stuck` |
| En vuelo | `en-vuelo` | `deck` |
| Roadmaps | `roadmaps` | `deck` |
| Tareas | `tareas` | `deck` |
| Resultados | `resultados` | `results` |

<!-- end generated -->

## Every block

<!-- generated: blocks -->

Sizes: `third`, `half`, `two-thirds`, `full`. Icons: `now`, `flight`, `map`, `agents`, `gallery`, `star`, `grid`, `chart`, `note`, `code`, `brush`, `cube`.

### `summary`: Resumen

Cuántos agentes trabajan, qué te espera y qué está parado. Size it comes in: `full`. No options.

### `needs`: Te esperan

Lo que necesita tu atención: preguntas, permisos y revisiones. Size it comes in: `two-thirds`.

| Option | Values | Default | In the app |
|---|---|---|---|
| `limit` | number, 1 to 100 | `8` | Cuántas mostrar |

### `agents`: Trabajando ahora

Qué hace cada agente en este momento y qué va a hacer después. Size it comes in: `full`.

| Option | Values | Default | In the app |
|---|---|---|---|
| `idle` | `true`, `false` | `false` | Mostrar también los que esperan |
| `results` | `true`, `false` | `true` | Ver el último resultado |

### `next`: Qué sigue

Las próximas tareas de cada roadmap. Size it comes in: `third`.

| Option | Values | Default | In the app |
|---|---|---|---|
| `limit` | number, 1 to 50 | `6` | Cuántas mostrar |

### `stuck`: Parado

Lo que está bloqueado y lo que hace días que no se mueve. Size it comes in: `half`. No options.

### `deck`: Tablero

Sesiones, tareas o roadmaps en tarjetas, lista o columnas, agrupados como quieras. Size it comes in: `full`.

| Option | Values | Default | In the app |
|---|---|---|---|
| `show` | `sessions`, `tasks`, `roadmaps` | `sessions` | Qué mostrar |
| `group` | `none`, `project`, `roadmap`, `agent`, `state`, `repo` | `project` | Agrupar por |
| `layout` | `cards`, `list`, `columns` | `cards` | Disposición |
| `sort` | `attention`, `recent`, `name` | `attention` | Orden |
| `include` | `active`, `open`, `all` | `active` | Incluir |
| `agent` | `any`, `claude`, `codex`, `cursor` | `any` | Agente |
| `project` | text | empty | Sólo del proyecto |
| `results` | `true`, `false` | `true` | Ver resultados en las tarjetas |
| `activity` | `true`, `false` | `true` | Ver qué hace ahora y qué sigue |

### `results`: Resultados

Las últimas imágenes, videos, modelos y documentos que hicieron tus agentes. Size it comes in: `full`.

| Option | Values | Default | In the app |
|---|---|---|---|
| `kind` | `any`, `image`, `video`, `model`, `audio`, `document` | `any` | Tipo |
| `project` | text | empty | Sólo del proyecto |
| `limit` | number, 1 to 200 | `12` | Cuántos mostrar |

### `activity`: Actividad

Lo último que pasó en tus roadmaps de Flightdeck. Size it comes in: `half`.

| Option | Values | Default | In the app |
|---|---|---|---|
| `limit` | number, 1 to 100 | `12` | Cuántas líneas |

### `note`: Nota

Un texto tuyo, en Markdown. Size it comes in: `third`.

| Option | Values | Default | In the app |
|---|---|---|---|
| `text` | text, Markdown | empty | Texto |

<!-- end generated -->
