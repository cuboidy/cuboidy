# Game profiles

A game that takes Cuboidy models asks things of them: clips it plays by
name, a hand that holds things, a first-person view that shows that hand. A
**profile** is those asks written down as data, so that a tool, or an agent
making a model for the game, can draw the scenes the game will draw and see
what the game will see, before the model is in the game.

This repository supplies the general part: the profile format, a runner that
draws a profile's scenes from a model, and the posing and scene tools under
it (Python, standard library only, in `python/`). A game supplies its
profile, and keeps its own judgement. **The runner draws and reports; it
never says whether a model passes.** What counts as wrong — a missing clip,
a hand out of view, a sword through a leg — is the game's to decide, from
the pictures and the facts, by its own rules.

Two things are easy to confuse:

- A **profile** is what a game asks of every model. It lives with the game.
- **Extensions** (SPEC §6.16) are what one model says about itself for some
  game — `"extensions": { "acme": { … } }` in the model's own files. A game
  can read its namespace and use it to fill in a profile's scene (an eye
  height, a hand socket); the runner itself reads no extension.

## Running it

```sh
cd python
python -m cuboidy.profile ../models/knight ../docs/profiles/example.json --out out
```

The model is a package directory, or the `cuboidy.json` of a model of one
file. It writes one PNG per scene and `report.json` into `--out`, and prints
one line per scene. From Python:

```python
from cuboidy.profile import load_model, load_profile, run_profile

report = run_profile(load_model("models/knight"), load_profile("docs/profiles/example.json"),
                     out_dir="out", base_dir="docs/profiles")
```

`run_profile` also takes `items={"sword": model}` when the held models are
already loaded, which is how a browser-hosted assistant with only uploaded
files uses it.

## The format

```json
{
  "cuboidyProfile": 1,
  "name": "acme-hero",
  "description": "optional, for people",
  "clips":  { "walk": { "required": true, "loop": true, "duration": 1.0 },
              "look_hold": { "fallback": "look" } },
  "items":  { "sword": "items/sword" },
  "scenes": [ { "name": "walk-side",
                "layers": [{ "clip": "walk", "phase": 0.25 }],
                "held":   [{ "item": "sword", "socket": "hand-r" }],
                "camera": "side" } ]
}
```

- **`cuboidyProfile`** — the format's version, `1`. Required; a reader that
  does not know the number refuses the profile.
- **`name`**, **`description`** — for people.
- **Any other key, at any level, is the game's own.** The runner reads none
  of it and refuses none of it, so a game can keep its own rules beside the
  ones the runner acts on — a clip's purpose, a socket's meaning, the
  measures it compares against.

### `clips`

What the game asks of each clip it plays, by name. The runner reports it
beside what the model has; it checks nothing.

| Field | Meaning |
|---|---|
| `required` | Whether the game needs the clip. Echoed into the report |
| `loop`, `duration` | What the game expects. Echoed beside the model's own values |
| `fallback` | Another clip name the game plays when this one is missing. A scene layer that names this clip plays the fallback instead, following the chain |

### `items`

Models a scene can hold, by name: a path, relative to the profile file, to a
package directory or to a one-file `cuboidy.json`.

### `scenes`

Each scene is one picture. Every field but `name` is optional.

| Field | Meaning |
|---|---|
| `name` | The file name of the picture: letters, digits, `_ . -`. Unique |
| `layers` | The pose: a stack of clips, below. Absent → the rest pose |
| `held` | `[{ "item": …, "socket": … }]`: an item placed at one of the model's **published** sockets (SPEC §6.12) — its origin on the socket, its axes turned by the socket's |
| `camera` | Below. Absent → `"front"` |
| `size` | `[width, height]` in pixels. Absent → `[640, 360]`, 16:9 |
| `only` | Draw only these of the model's parts. A first-person picture shows the arms, not the inside of the head. Held items are always drawn |
| `merge` | `false` draws every face one per voxel side; by default faces are merged to draw faster (the same surface, and `faces` in the report counts unit faces either way) |
| `note` | For people; copied into the report |

### Layers

A layer is `{ "clip": …, "time": seconds }` (or `"phase"`: a fraction of the
clip's duration), with a `mode`. They apply in order, over the rest pose:

| `mode` | What it does |
|---|---|
| `base` (default) | The clip at that time by its own loop rule (a looping clip wraps, a non-looping one holds), **replacing** the pose of every part the clip keys. Parts it does not key keep what was beneath |
| `once` | The same, but only while `0 ≤ time ≤ duration`: a one-shot that has not begun or has ended puts nothing on |
| `add` | The clip **laid on** what is beneath: its rotation turned on top, in the part's own frame; its `pos` added; its `scale` multiplied; a part it hides, hidden. Keyframe values are already changes from the rest pose (SPEC §6.5), so a clip made for this is an ordinary clip — a crouch is a clip that lowers the hips, a head turn one that turns the head |

`"parts": [ … ]` limits a layer to some parts (a hand pose on the hands
alone). A layer whose clip the model lacks, and whose clip has no
`fallback` the model has, is skipped and reported `missing`.

A game that drives a clip by something other than time — a head turn whose
clock is the pitch — computes the time itself and writes it here.

### Cameras

| `camera` | What it is |
|---|---|
| `"front"`, `"side"`, `"fr-up"`, `"az30el10"`, … | Orthographic, from one of `cuboidy-snap`'s angles, framed so the whole scene fits. Same as `{ "type": "view", "angle": … }` |
| `{ "type": "eye", … }` | Perspective, from a point in the model's space, looking toward the model's front (-Z, SPEC §4) |

An eye takes:

| Field | Meaning |
|---|---|
| `at` | `[x, y, z]` in the model's space — on the body's axis at eye height is `[0, eyeY, 0]` |
| `socket` | Or the position of a published socket, posed with the scene |
| `pitch` | Degrees; positive looks up |
| `yaw` | Degrees about +Y; positive turns toward the model's left |
| `fov` | Vertical field of view, degrees. Default 60 |
| `near` | Nearer than this, in voxels, is cut away, so an eye inside a head sees out of it. Default 0.5 |

## The report

```json
{
  "profile": "example-holder",
  "model": "knight",
  "resolved": true,
  "clips": {
    "walk": { "present": true, "duration": 1.0, "loop": true,
              "asked": { "required": true, "loop": true, "duration": 1.0 } },
    "idle": { "present": false, "asked": { "required": false, "loop": true } },
    "walk_hold": { "present": false, "asked": { "fallback": "walk" }, "standsIn": "walk" }
  },
  "scenes": [
    { "name": "eye-ahead", "file": "eye-ahead.png", "size": [640, 360],
      "layers": [{ "clip": "walk", "mode": "base", "time": 0.25 }],
      "held": [{ "item": "sword", "socket": "weapon" }],
      "faces": 1336,
      "bounds": { "min": [ … ], "max": [ … ] },
      "sockets": { "weapon": { "world": [6.74, 16.0, -3.0], "screen": [0.82, 1.76], "inView": false } } }
  ]
}
```

- `clips` lists every clip the profile names and every clip the model has.
- A scene's `layers` say what was played: `playedAs` when a fallback stood
  in, `missing` when nothing could.
- `sockets` is every published socket of the model, posed: where it is in the
  model's space, and where it landed in the picture (0..1 from the left and
  from the top; `null` behind an eye). `inView` is whether that is inside the
  frame. In the example, the grip is below the first-person frame while
  walking — a fact; whether the game minds is the game's.
- A scene that could not be drawn has `error` and no `file`. A held item that
  could not be placed has its own `error`, and the scene is drawn without it.

## For a game

- **Write the profile from the game's code**, so it says what the game does
  rather than what someone remembers it doing. Commit it, and test that the
  committed copy matches a fresh one.
- **Keep the judgement in the game.** The runner gives numbers and pictures; a
  game that already checks models in its own code can compare its numbers
  with the report's, and a game that does not can hand both to an agent with
  its rules.
- **Ship it with the game's instructions.** An agent that has this
  repository runs `python -m cuboidy.profile`; one that only has uploaded
  files runs the same code from `python/` with `items=` and `load_files`.

The example, `docs/profiles/example.json`, is a made-up game run against
`models/knight` holding `models/sword`.
