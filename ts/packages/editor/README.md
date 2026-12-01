# @cuboidy/editor

Web-based editor for Cuboidy voxel model packages: load, inspect, edit
and save a whole model — geometry, rig, palettes and animations — in
the browser.

## Run locally

```bash
# from the cuboidy repo root
cd ts
npm install            # installs all workspace deps, and builds
                       # @cuboidy/core and @cuboidy/three into their dist/
cd packages/editor
npm run dev            # opens http://localhost:5173
```

The editor reads `@cuboidy/core` and `@cuboidy/three` from their built
`dist/`, which `npm install` produces. After changing either package,
rebuild it (`npm run build -w @cuboidy/core -w @cuboidy/three` from `ts/`),
or the editor keeps running the old code.

For a production build:

```bash
npm run build          # output goes to ts/packages/editor/dist/
npm run preview        # serves dist/ on a local port
```

## What the editor does

**Loading** — drop (or pick) a model folder, a one-file model's
`cuboidy.json`, or a packed `.cuboidy` ZIP. Folder loads resolve the whole SPEC §6.9/§6.10
project: the manifest's `geometry` list, the external palette binding,
and external animation files. Load problems appear in the Console panel
and as red names in the Files tree. The Console also lists lint findings —
the same rules as `cuboidy-lint` — and they follow the model as it is
edited.

**Pasting** — **Paste** on the start screen, or Ctrl+V anywhere on it,
opens a one-file model from the clipboard: its JSON as text, as Copy
writes it. It may be at most 256 KB in UTF-8; anything larger, not JSON or
not a model is refused with the reason, and nothing opens. Ctrl+V needs no
permission; the button asks the browser to read the clipboard, and if it
refuses, a box opens to paste into. This is how a game hands a model over.
Models used to come in the address (`#model=`), which Chrome took for a
dangerous site; an address that still carries one is cleared, with a note
to paste instead.

**Views** — a dockable panel layout (drag tabs to split/rearrange) with
three 3D modes:

- **Geometry view** — every part at the origin, the literal file reading
- **Rig view** — the assembled rest pose (manifest hierarchy, §7.7
  transforms including `pivot.rot`)
- **Anim view** — animation playback (loop-aware) plus the keyframe
  editor: per-attribute timeline lanes, marker drag with snapping,
  easing presets, keyframe copy/paste, clip create/rename/delete, and
  inline ⇄ external clip conversion

**Editing** — everything goes through one undo/redo history:

- Source text for any package file (geometry, manifest, palette,
  animation), reparsed as you type; structural edits work from the text on
  screen and refuse to run while it does not parse
- Preview tools: move and rotate a part, its pivot or a socket with
  gizmos; add, erase and paint voxels on the selected part (Alt+drag
  orbits while a voxel tool is in hand)
- Model fields (Model panel): name, version, the one-line `description`
  (§6.15, kept to one line and 200 code points), and `openBoundaries`
  (§6.14)
- Part fields (Properties): parent, position, rest rotation and rest
  `scale` (§6.2, every factor > 0), visible at rest (§6.2 `visible`; a part
  hidden at rest is left out of the rig view except while it is selected),
  the part's own `openBoundaries`; its
  shape's size, pivot and sockets, and which sockets the model publishes
  (§6.12)
- Part operations: create (with target-file picker), rename, delete,
  duplicate, mirror, drag-and-drop reparenting, move between geometry
  files (voxel colors remapped between inline palettes)
- Palette: edit/add/delete colors and their materials, bind/unbind an
  external `palette.json`, externalize/inline
- Regions (§7.13): the Regions panel lists every region with its parts
  and cell count, and renames or deletes one across the whole model. The
  **Paint regions** tool shows the model in region colours (cells in no
  region keep their own colour, dimmed), paints whichever part is under
  the pointer, and Shift+click fills every cell joined to the clicked one
  through the same palette entry. A part's regions are written as a name
  when one region covers all of it, else as a grid, keeping the author's
  keys
- Extensions (§6.16) on the model, a part or a clip are shown read-only (the
  Model panel, Properties, and the timeline toolbar) and kept through every
  edit: a rename keeps a part's, a duplicate copies them, a delete removes
  them, and nothing rewrites what is inside
- Renames and deletes cascade atomically — a part rename rewrites its
  geometry entry, manifest entries, published sockets, and inline AND
  external animation tracks in one undo step

**Saving** — in-place folder writeback on Chrome/Edge (File System
Access API) or a ZIP download elsewhere; Export produces a packed
`.cuboidy`. A one-file model (every part, palette and clip inline) also
has **Copy**, which puts it on the clipboard as minified JSON — the way
back to the game it was pasted from — and its `cuboidy.json` download
is minified too.

## Tests

```bash
npm test               # Vitest unit tests
npm run test:e2e       # Playwright (headless Chromium, boots vite on :5199)
```

The E2E suite covers multi-file and one-file project loading, the
reparse/structural-edit race fixes, undo consistency, lint findings,
socket publication, the model and part fields above, regions, and opening
by pasting and Copy.

## Tech stack

- **Vite 6** — dev server + production bundler
- **React 19** — UI framework
- **react-three-fiber 9 + drei 10** — declarative React wrapper over
  Three.js. The `<Canvas>` / `<mesh>` / `<OrbitControls />` JSX is just
  Three.js scene graph in React component form
- **Three.js 0.170** — the underlying 3D engine (peer of r3f)
- **plain CSS** — no Tailwind / CSS-in-JS, kept simple for contributors
- **Vitest + Playwright** — unit and E2E tests

## Bundle size note

The production bundle is ~1.4 MB minified, ~400 KB gzipped. Most of
this is Three.js. For a static site this is fine; if it ever needs to
shrink, swap to a smaller subset import or lazy-load the 3D canvas.
