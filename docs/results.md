# Results

What a task or a roadmap is making, seen while it is made: a render, a texture, a 3D model, a video, a page.

```bash
fdeck result add T-03 renders/front.png --name "Front view" --note "Warmer light"
```

It shows on the task, on the roadmap, under **Resultados**, and on the cards of **En vuelo**. Add it again with the same
`--name` as the work goes on: the app shows the newest, and keeps the last 20 versions to look back at.

With the [skill](skill.md), your agent does this by itself when what it makes can be seen or heard. Results can be added to
any roadmap, also to [one that is a file](roadmaps.md#roadmaps-that-are-files).

## What the app can show

| Kind | Files |
|---|---|
| Images and textures | png, jpg, webp, gif, avif, svg, bmp |
| Video | mp4, webm, mov |
| Sound | mp3, wav, ogg, m4a, flac |
| 3D models, to turn around | glb, stl, obj |
| Pages | html, running alone with no network |
| Documents | pdf, md, txt, json, csv |
| Links | any `http` or `https` address |

Anything else, such as `.blend`, `.psd` or `.fbx`, is kept to download. Give it an image to be seen by:

```bash
fdeck result add T-03 lamp.blend --preview lamp.png
```

For Blender it is better to also export a `.glb`: `blender lamp.blend --background --python-expr "import bpy;
bpy.ops.export_scene.gltf(filepath='lamp.glb')"`.

## Show them or not

Each deck has a **Resultados** button. It is the `results` option of the [`deck` block](pages.md#deck-tablero):

```bash
fdeck page block en-vuelo deck --set results=false
```

## Where they are

Each one is a copy in `~/.flightdeck/results`, so the original can move or go. At most 1 GB each. Remove a version with
**Quitar** in the viewer or `fdeck result rm <id>`; `fdeck result path <id>` says where a copy is. Nothing is uploaded.

A page or an SVG a task made is shown in a sandbox: it cannot reach the network, the app or your other results.
