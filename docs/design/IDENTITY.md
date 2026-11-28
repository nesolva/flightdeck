# Flightdeck visual identity

This is how Flightdeck looks and why, written as a designer's hand-over. The values live in [tokens.css](tokens.css);
this file explains them and the rules around them. The look was approved on 2026-11-28 from a set of mockups that
are not kept in the repo, so everything needed to rebuild it is here. Examples use made-up projects (`web-app`,
`billing-api`, "Checkout redesign"), never real ones.

## Principles

1. **Calm, like a Mac app.** System font, a light gray window, white panels, hairline separators, no decoration. It
   should feel like something that shipped with macOS.
2. **One accent.** Blue is the only brand colour. It marks the primary action, links, the selection and "working".
3. **Colour only for status.** Green, amber, orange and red each mean one state and nothing else. A word in colour
   is a state; everything else is ink.
4. **One focal element per screen.** On the board it is the "Te esperan" list. On a task it is the session panel. In
   the close dialog it is the amount of disk that will be freed. Everything else is quieter than that.
5. **Project colour is the only ornament.** Each project gets its own frosted glass, seeded by its name. It is what
   tells projects apart at a glance, and it is the one thing that is allowed to be beautiful for its own sake.

## Colour

Tokens are written once with `light-dark()` and follow the OS; Settings can force a look with
`<html data-theme="light|dark">`.

### Surfaces

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--bg` | `#f5f5f7` | `#1c1c1e` | window ground |
| `--surface` | `#ffffff` | `#262628` | panels, cards, settings groups |
| `--raised` | `#ffffff` | `#2c2c2e` | popovers, menus, dialogs, the pressed segment |

**Shadows in light, borders in dark.** In light a panel floats on `--shadow` (`0 1px 2px` at 6% plus `0 8px 28px` at
8%) with no border. In dark the shadow is gone and the panel gets a 1px `--line` border instead, because a shadow on
a dark ground reads as dirt and depth comes from the lighter surface. Glass cards use a slightly stronger edge in
dark (white at 10%). Overlays (menu, popover, dialog) keep a shadow in both looks and add a 0.5px `--line2` ring so
their edge holds on any ground.

### Inks and contrast

Five inks. Ratios are measured on `--surface` / `--bg`.

| Token | Light | Dark | Contrast light | Contrast dark | Use |
| --- | --- | --- | --- | --- | --- |
| `--ink` | `#1d1d1f` | `#f5f5f7` | 16.8 / 15.5 | 13.9 / 15.6 | text, headings, values |
| `--ink2` | `#6e6e73` | `#a1a1a6` | 5.1 / 4.7 | 5.9 / 6.6 | meta lines, counts, labels, quiet rows |
| `--ink3` | `#8e8e93` | `#7c7c80` | 3.3 / 3.0 | 3.6 / 4.1 | hints only: `⌘K`, chevrons, menu shortcuts |
| `--ink-glass` | ink at 68% | ink at 68% | 5.8 | 7.2 | secondary text on project glass |
| `--on-accent` | `#ffffff` | `#ffffff` | 4.7 on accent | **3.65 on accent** | text on a blue or red fill |

Two known gaps, kept as approved:
- `--ink3` is under 4.5:1 in both looks. It is for glyphs that repeat what is already said (the `⌘K` beside
  "Buscar", the `›` at the end of a row). Never put information in it.
- White on the dark accent (`#0a84ff`) is 3.65:1, which is what macOS itself does for its blue buttons. It passes only
  for large or bold text. Button labels are 13px at weight 500, so if an audit flags it, darken the dark `--accent`
  for fills rather than changing the label colour.

### Accent and status

| Token | Light | Dark | Means |
| --- | --- | --- | --- |
| `--accent` | `#0071e3` | `#0a84ff` | fills: primary button, checked box, focus ring, in-progress segment |
| `--accent-ink` | `#0066cc` | `#4da3ff` | accent as text: "Te preguntó algo", "Trabajando", back button, links |
| `--accent-soft` | blue 10% | blue 16% | selection, chips, selected row, selected sidebar item |
| `--green` | `#1d7a35` | `#30d158` | "Listo para integrar", "Conectado", switch on |
| `--amber` | `#a35200` | `#ffb340` | "Cambios pedidos", "Trancado", a blocked segment |
| `--orange` | `#c43c00` | `#ff9f0a` | "Pide permiso" |
| `--red` | `#c4241c` | `#ff6961` | a failing check, a destructive action |

All status inks pass 4.5:1 on both surfaces. "Pregunta abierta" is deliberately plain `--ink`: it needs you but is not
urgent, and a sixth colour would dilute the others.

### Line and hover

`--line` (8%) separates rows and fills quiet controls (button, segmented control, search). `--line2` (14%) is the
hover of those fills and the ring of overlays. `--hover` (4% light, 5% dark) is the row hover. Separators are drawn
between rows only (`.row + .row { border-top }`), never above the first or below the last.

## Type

One family, the system stack (`-apple-system`, SF Pro). Monospace (`ui-monospace`, SF Mono) only for things you
could paste into a terminal: branch names, commands, paths, globs, `fdeck` commands, search tokens like
`agente:cursor`. Never for labels or numbers.

| Role | Size | Weight | Notes |
| --- | --- | --- | --- |
| Body, rows, buttons | 13px | 400 / 500 | line-height 1.4 |
| Meta line, legend, setting description | 12px | 400 | `--ink2` |
| Mono | 12px | 400 | 11.5px inside a 12px meta line; `⌘K` at 11px |
| h3, side panel title | 13px | 600 | |
| h2, section title, card title | 15px | 600 | count beside it in `--ink2` at 400: "Te esperan 5" |
| h1, screen title | 22px | 600 | line-height 1.25, letter-spacing -0.01em |
| Dialog title | 20px | 600 | |
| Focal number | 40px | 600 | letter-spacing -0.02em, unit beside it at 17px 600 |

Three weights and no more: 400 for text, 500 for the thing you act on (row titles, buttons, chips, the selected
segment), 600 for headings and state words. Hierarchy comes from one weight step and space, never from size jumps
or capitals. Sentence case everywhere.

`font-variant-numeric: tabular-nums` is set on `body`, so every count, age and size lines up in its column.

## Spacing and size

- Content column: 1152px max, padding 28px top, 32px sides and bottom. Sections are 28px apart.
- Gaps: 16px between cards and between row columns, 32px between the main column and the 300px side column.
- Rows: padding 12px 16px. Minimum heights carry the hierarchy: needs-you 60px, repo and branch 56px, task 52px,
  setting 44px, menu item 24px.
- Controls: 28px tall (button, search, filter button, segmented control); chips 24px; the slide-to-confirm track 46px.
- Title bar: 52px, a three-column grid (`1fr auto 1fr`): back or title on the left, the segmented control centred,
  filters and search on the right.

### Radii

Window and panel 12px, settings group 10px, dialog 16px, popover 12px, menu 10px, menu item 5px, button 7px,
control 8px with a 6px inner segment, checkbox 5px (4px in popovers), progress segment 2px. Pills (chips, switch,
slide track, counters) are fully round. Nested shapes follow outer = inner + padding: the segmented control is 8px
with 2px padding around 6px segments.

## Project glass

Every project has a colour field of its own. It is the background of its cards and of the header band on the
project, repo, roadmap and close-task screens.

1. **Seed.** FNV-1a over the project name (offset `0x811c9dc5`, prime `0x01000193`) seeds a small PRNG, so a project
   looks the same on every machine and every load.
2. **Palette.** The first draw picks the base hue `h1`. A spread of 35° to 85° and a direction give two neighbours:
   `h1 + dir·spread` and `h1 − dir·spread·0.7`. Three related hues, never a rainbow.
3. **Repo inside a project.** A repo keeps its project's palette and shifts `h1` by `(seed(repo) mod 50) − 25`
   degrees, so the repos of one project are visibly family.
4. **Blobs.** Radial gradients of a fixed 190px radius. A wider surface gets more blobs, never bigger ones:
   `n = max(3, round((width + 80) / 120))`. Alphas cycle 0.75, 0.65, 0.6. Light: `hsl(h 90% 60%)` blobs over a
   `hsl(h1 60% 90%)` base. Dark: `hsl(h 80% 48%)` over `hsl(h1 30% 18%)`.
5. **Blob layer.** A `::before` at `inset: -40px` with `filter: blur(14px)`, so the blur has no soft edge inside the
   card.
6. **Frost.** An `::after` over it: a vertical gradient of `--surface` from 58% to 72% (52% to 70% in dark), with
   `backdrop-filter: blur(20px) saturate(1.5)`, a 1px inner top highlight and a 0.5px inner ring. Text on glass then
   reads as on a plain card; secondary text uses `--ink-glass`.
7. **Repaint** on resize and on theme change; blob count depends on width. The theme in JS is
   `document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')`,
   and a change of either triggers the repaint.
8. **Small swatches** (the project dot in Settings, the app icon in a notification) use the blob layer alone: no
   frost and no blur.

The generator is about 25 lines and has no dependencies. It lives in the repo's UI code (T-07); the gutix `ui-craft`
skill carries a copy in its assets.

## Motion

Headers, and cards when the user turns it on, can let their glass drift.

- Each blob is its own element. Its x, y, scale and opacity follow two octaves of seeded 1D value noise (a 256-point
  lattice with smoothstep). Noise never repeats, so the motion is endless rather than a loop.
- Ranges per blob: x ±90 to 200px, y ±30 to 70px, frequency 0.07 to 0.13, scale 0.85 to 1.15, opacity 0.75 to 1.
  Blob radius varies 0.85× to 1.25× of 190px.
- **Performance rules.** Only `transform` and `opacity` change per frame, so the compositor does the work and
  nothing repaints. No `filter: blur` and no `backdrop-filter` on an animated band: the frost is a plain gradient,
  slightly lighter (50% to 66%, 46% to 64% in dark). Frames are capped at 30 fps, which is plenty for drifting
  colour. The loop skips frames when the document is hidden, when the band is off screen (IntersectionObserver)
  and when Reduce Motion is on.
- Defaults: headers animate, cards do not. Settings › Apariencia has a switch for each, and says that nothing moves
  under Reduce Motion.
- The static and animated generators use the same seed and palette but draw from the PRNG in a different order, so
  a project keeps its colours and the blob layout differs between them. That is expected.

Everything else in the UI moves little: hover fills appear instantly, popovers and menus open without a bounce.

## Components

**Buttons.** One shape: 28px tall, 12px horizontal padding, radius 7px, weight 500, no border. Default fill
`--line`, hover `--line2`. Primary is `--accent` with white text; hover mixes 12% black into the accent, so it stays
blue. At most one primary per row and per screen region; in the needs-you list only the first row's button is
primary. Text buttons (`3 pospuestos`, `Cancelar`, `Limpiar`) have no fill at rest, `--ink2`, and get `--hover` on
hover. The back button is accent text with a `‹`: "‹ Tablero".

**Segmented control.** A `--line` track with 2px padding, radius 8px. The pressed segment gets `--raised`, a 1px
shadow and weight 500. Used for view switches only: "Todo / Foco", "Tareas / Plan", "Sistema / Claro / Oscuro".

**Search.** A 220×28px `--line` field reading "Buscar" in `--ink2`, with `⌘K` in mono `--ink3` at the right end. It
accepts the same tokens as the filters.

**Filters.** A "Filtrar" text button in the title bar. With filters on it shows their count in an accent pill
("Filtrar 2") and keeps its hover look while the popover is open. Active filters show as chips on the left of the
title bar: `--accent-soft` fill, accent text, weight 500, a × to remove each. The popover (300px, radius 12) groups
options under Agente, Proyecto and Estado, each with a square check and a count on the right; a long group ends in
"5 más…". Its footer teaches the search syntax, "También en Buscar: `agente:cursor`", and offers "Limpiar".

**Rows.** Every list is rows in one panel, sharing one grid template with fixed tracks, so columns line up from row
to row. The needs-you row is `150px 1fr 150px 72px 104px`: state word, what and where (title over a meta line, both
ellipsised), agent, age right-aligned, action. Titles are weight 500; the meta line under them is `--ink2`, 2px below.
A row that is optional content keeps its track empty rather than collapsing.

**Quiet rows.** Done or idle things are rows in `--ink2` with no button and lighter weight: "Terminados" at the
bottom of the board, the finished phases above a roadmap's tasks ("Fase 1 · backend · 8 de 8 · release #12"), a
repo with "Nada pendiente", a branch that is only a release branch.

**Cards.** A roadmap card is a glass panel, 16px padding, 10px between lines: project (12px, `--ink-glass`), title
(15px 600), progress segments, a line with "6 de 8" on the left and "Fase 2 · UI" on the right, then a hairline and
the live state: "Trabajando · T-02 · Claude Code". Hover raises the shadow; nothing scales.

**Progress segments.** One segment per task, 2px apart, 6px tall (8px in a header), radius 2px. Done is `--seg-done`
at 55% opacity, in progress `--accent`, blocked `--amber`, to do `--seg-todo`. You count them; a percentage bar
would hide that 15 of 19 is four tasks away.

**Checklist.** Acceptance criteria are rows with a 16px box. Met: a filled box at 50% and the text in `--ink2`, with
its evidence below in 12px (`npm run lint` · 0 hallazgos). Failing: a red box outline and the evidence in red. To do:
an empty box.

**Key-value lists.** A side panel uses an 88px label column in `--ink2`: Rama, PR, Próximo paso. A missing value is
written as a sentence ("se abre al integrar la primera tarea"), not a dash, when it helps to know why.

**Error block.** A failing run shows its first error line in 11.5px mono on red at 9% with red text, radius 8.

**Menus.** The context menu is 236px, `--raised`, radius 10, 5px padding, `--shadow-menu`. Items are 24px with 10px
padding; the highlighted item is a solid accent fill with white text. Groups are split by a hairline inset 8px.
Shortcuts and submenu arrows sit at the right in `--ink3`. The destructive item is last, in red, and ends in an
ellipsis because it opens a dialog: "Cerrar tarea…". "Posponer ›" opens a submenu: 1 hora, Mañana a las 9:00, El
lunes a las 9:00, Hasta que cambie, then "Elegir fecha…".

**Popover list.** The snoozed list is a 560px popover under its trigger: a header ("Pospuestos" and, on the right,
"vuelven solos" in `--ink2`), then rows with what, its state, when it returns, and an 88px "Despertar" button.

**Dialogs.** 440px wide, radius 16, `--raised`, `--shadow-dialog`. The page behind stays visible but softened: a
scrim of `--bg` at 35% with an 8px blur, starting under the title bar. The top band carries the project's glass,
with the context (12px, `--ink-glass`) over a 20px title. A destructive dialog is built like this:
1. The amount as the focal number: "380 MB se liberan".
2. A breakdown bar under it: one red segment per kind, sized by its share, at 85%, 50% and 30% opacity, with a legend
   ("node_modules 352 MB · dist 21 MB · código 7 MB").
3. Kind and value rows of what goes (Worktree, Rama, Remota, Sesión), names in mono, and one quiet row for what stays
   ("Se queda · `release/…` · la cierra el release").
4. Slide to confirm, with "Cancelar" as a text button under it.
5. A result state in the same dialog: the band grows and centres the number ("380 MB liberados"), the rows say what
   happened ("borrado", "archivada"), and one full-width primary button closes it: "Listo".

**Slide to confirm.** Every destructive action. A 46px track of red at 12% with the label centred in red ("Deslizá
para cerrar"), and a 38px red knob with `›` at the left. Drag the knob to the right end to confirm; let go before
the end and it springs back. A tap animates the knob part of the way and back, to show what to do. Keyboard: the
knob is focusable and Enter or → confirms, so the slide is never the only way. Under Reduce Motion the hint is a
highlight, not a movement.

**Switches.** 38×22px, radius 11. Off is `--line2`, on is `--green`, with an 18px white knob and a small shadow.

**Settings panes.** A macOS-style window: a 176px sidebar on a slightly darker ground (General, Proyectos,
Notificaciones, Apariencia, Integraciones, Limpieza), the selected item in `--accent-soft` with accent text, and the
pane's title in the title bar. Panes are grouped rows on white (radius 10) under a small `--ink2` label ("Avisarme
cuando", "Al cerrar una tarea"). Each row is a sentence on the left and one control on the right: a switch, a
stepper ("− 5 min +"), a button, or a status word ("Conectado" in green). Explanations go in the row's 12px meta
line ("Si lo atendés antes, no llega"), never in a paragraph above the group.

**Empty state.** A 560px column centred in the window: a title that says the situation ("Todavía no hay nada en
vuelo"), one line on what the app shows, and the steps left as numbered rows, each with its one action. A step
already done is quiet with its number filled. The empty screen is the setup guide.

**Menu bar and notification.** The menu bar shows only a count of what waits on you; its menu repeats the needs-you
rows, then "Abrir Flightdeck ⌥⌘F" and "Posponer todo 1 hora". A notification is the state as its title ("Claude Code
te preguntó algo"), the task and project as its line, and two actions: "Abrir sesión", "Posponer 1 hora". Its icon
is the Flightdeck glass swatch.

## The details that make it look designed

Each of these is visible in the approved screens. Most AI-made interfaces miss them.

- **Tabular numerals everywhere.** Ages ("14 min", "1 h", "2 d"), counts and sizes line up in their column without
  any per-column fix.
- **Aligned action columns.** Buttons in repeated rows share one width (104px), so "Abrir sesión", "Integrar" and
  "Ver PR" end on one straight edge. Status words share a fixed column too (150px).
- **A status is said once.** A needs-you row says "Pide permiso" in orange and nothing else repeats it: no badge, no
  icon, no tinted row. On a task screen the state is in the session panel, not again in the title.
- **Quiet rows for what is done.** Done work drops to `--ink2`, loses its button and sits at the end. It is there if
  you look and silent if you don't.
- **No badges, dots or icons for decoration.** The only pill with a number is the filter count, because it is a
  control. There are no icons in rows at all; state is a word in a colour.
- **Real copy.** States are sentences a person would say: "Te preguntó algo", "Listo para integrar", "sin cambios
  hace 4 días", "Si lo atendés antes, no llega". Numbers are written as people say them: "15 de 19", "1,2 GB", "hace
  2 min". Rioplatense voseo throughout: "Deslizá", "decide: vos".
- **One primary per region.** The first needs-you row gets the blue button; the rest are default. The eye has one
  place to start.
- **The focal number is the one big number.** 40px in the close dialog; everywhere else numbers are body text.
- **Titles over meta lines read as one item.** 2px between title and meta, 12px row padding around them; the air is
  in the padding, not between the lines.
- **Ellipsis, never wrap, in rows.** Long task titles end in "…" inside their track so every row keeps its height.
- **Hairlines between rows only**, and the panel's corners are clipped (`overflow: hidden`) so hover fills follow
  the radius.
- **Shadows in light, borders in dark.** The same panel is a soft shadow on gray in light and a lighter surface with
  a hairline in dark.
- **Glass corners.** `backdrop-filter` inside a rounded box leaks square corners in WebKit. The dialog clips with
  `clip-path: inset(0 round 16px)`, and the glass `::after` takes `border-radius: inherit`. `clip-path` also clips
  `box-shadow`, so the shadow must sit on an outer wrapper, not on the clipped element.
- **The pressed trigger stays pressed.** "Filtrar" keeps its hover fill while its popover is open.
- **Filters say how to type them.** The popover footer teaches the search token, and the CLI takes the same words,
  so one vocabulary works in three places.
- **Hints are muted, content is not.** `⌘K`, chevrons and shortcuts are `--ink3`; anything you need to read is at
  least `--ink2`.
- **Destructive is last, red and has an ellipsis.** "Cerrar tarea…" at the bottom of the menu, separated by a
  hairline.
- **Settings explain in the row.** No paragraph of help text; a 12px line under the setting it explains.
- **The dialog keeps the project's colour.** Closing a task happens inside that project's glass, so you know what
  you are about to delete before you read a word.
