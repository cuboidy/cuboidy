# Cuboidy — Python

The format's third implementation: read a Cuboidy package, pose it, and draw
it — the resolved rig, a clip sampled at a time, every part's world
transform, the published socket frames, each part's voxel mesh, and PNG
pictures of the whole model from the angles `cuboidy-snap` uses.

**Standard library only, Python 3.10 or later.** Nothing to install, no
native code, no network: the renderer is a small software rasterizer with a
`zlib` PNG encoder. It exists for places that run Python and nothing else —
the code sandboxes of chat assistants, where Node and .NET are not available
and an uploaded file is all there is.

```
cuboidy/          the package
  geometry/       §7: the data model, the colour codec, the reader
  render/         PNG renders: camera angles, rasterizer, font, encoder
tests/            unittest; reads ../fixtures/, ../models/ and the parity files
```

```sh
cd python
python -m unittest discover -s tests -t .
```

## Using it

```python
from cuboidy import CuboidyModel

model = CuboidyModel.load("models/knight").value   # raises CuboidyError if the manifest is bad
if not model.resolved:
    print(model.project.unresolved, model.project.diagnostics)   # §11.6

poses = model.pose("walk", 0.25)                    # {part: Pose}; {} is the rest pose
for p in model.placements(poses):                   # parents first
    mesh = model.build_mesh(p.name)                 # PART-LOCAL, the part's own palette
    corner = p.to_world((0, 0, 0))                  # pivot, scale and rotation applied

hand = model.socket_frames(poses).get("weapon")     # §6.12, a Frame(pos, quat)
```

A model of one file needs no directory: `CuboidyModel.load_files({"cuboidy.json":
text})`. Any package can be handed over the same way, as texts keyed by
their package-relative paths.

`load` and `load_files` return a `Result`: `ok`, and `value` or `code`,
`message` and `path`. `value` on a failed result raises `CuboidyError`. The
failure is only about the manifest; a file it names that could not be read
is a diagnostic on `model.project`, and `model.resolved` is the one flag to
read before drawing.

A consumer's own data (§6.16) is on `model.manifest.extensions`, on each
`ManifestPart.extensions` and on each clip's `InlineAnimation.extensions`,
as the parsed JSON (dicts, lists, strings, numbers, booleans, `None`) keyed
by namespace, or `None` when absent. Nothing in the package reads inside it.

## Drawing it

```python
from cuboidy.render import render_snapshots, snap

snap(model, "out/knight")                           # front.png, side.png, … and contact.png
snap(model, "out/knight-walk", poses=model.pose("walk", 0.25), angles="fr-up,side")

shots = render_snapshots(model, angles="az30el10", sheet=False)
png_bytes = shots.tiles[0][2]
```

The views, the lighting, the labels and the contact sheet are
`cuboidy-snap`'s. Angles are named the same way: `standard` (the default),
`cardinal`, `corners`, `unders`, `all`, single ids such as `fr-up`, or
`az<deg>el<deg>`. A part the pose hides (§6.5 `visible: false`) is not
drawn, and §6.14's seam faces are left out at rest only, as `build_mesh`
leaves them out.

## Layers, scenes and profiles

For checking a model the way a game will use it. None of this is in the
format; it is what a game does with a model, written once here.

```python
from cuboidy.layers import Layer
from cuboidy.render import Eye, Held, View, render_scene

poses = model.pose("walk", 0.25)                     # one clip, as above
scene = render_scene(
    knight,
    layers=[Layer("walk", 0.25), Layer("wave", 0.1, "once"), Layer("look", 0.4, "add")],
    held=[Held(sword, "weapon")],                     # at a PUBLISHED socket, §6.12
    camera=Eye(at=(0, 34, 0), pitch=-25),            # or View("side"), View("fr-up"), …
    only=["arm-r", "forearm-r", "hand-r"],           # first person: the arms, not the head
)
scene.png                                            # 640×360 PNG bytes
scene.sockets["weapon"].in_view                      # where each socket landed, and whether in frame
```

A **layer** is a clip at a time, put on as `base` (replaces the parts it
keys), `once` (the same, only while the clip is playing) or `add` (laid on
top: turned, moved and scaled from what is beneath). A **scene** is a posed
model, things held at its published sockets, and one camera: any
`cuboidy-snap` angle, orthographic and framed to fit, or an eye — perspective,
60° tall by default, cut at a near plane so it can sit inside a head.

Both renderers draw each part **greedy-meshed** by default (`merge_faces`:
coplanar opaque faces of one colour and material as one quad, about 1.7×
faster on the windmill, the same surface); `merge=False` draws one quad per
voxel side. `merge_faces(mesh, tag_of=...)` is there for anyone else drawing
`build_mesh`'s output, and `build_mesh` itself is unchanged.

A **profile** is a game's list of clips and scenes as JSON;
`python -m cuboidy.profile <model> <profile.json> --out DIR` draws every
scene and writes what it found to `report.json`, and judges nothing. See
[docs/game-profiles.md](../docs/game-profiles.md) and the example in
`docs/profiles/example.json`.

## Reading it

`ts/packages/core/` is the reference and `csharp/` is the second
implementation; this package follows the C# library's boundaries and both
libraries' names, in snake_case. `docs/csharp-implementation.md` is the
document to read before changing anything here: its porting hazards are
about any second implementation, and several of them bite in Python too —
`json.loads` accepts `NaN`, `bool` is an `int`, `%` is a floored modulo,
`round` is banker's, and `$` matches before a trailing newline. Each is
pinned by a test in `tests/test_reader.py` or `tests/test_runtime.py`.

Left out, as the C# library leaves them out: lint (the W/H rules), the
canonical writer, the authoring operations (mirror, duplicate), and §13
`.cuboidy` archives. A diagnostic carries its document path
(`parts.2.voxels.0.3`) but not a line number.

One thing the loader does exactly as the other two do, because two
implementations disagreeing about which packages load is what a second one
exists to prevent: the files a package is read from are the manifest's
geometry list, the files its parts reference, the palette files the manifest
names (at its top level or on an inline part, §6.1 and §6.13), its animation
files, and then the palette files its geometry files reference.
`load_files` stages the same paths out of the map it is given.

## How it is checked

- **`fixtures/`** — every document reports the §11.2 code its directory is
  named after, every `project/` package does not resolve, and every
  `resolves/` package loads clean through `load`. The kinds are
  discovered from the directory, so a new kind with no reader fails.
- **`models/`** — all nine load clean and fully resolved.
- **`csharp/Cuboidy.Tests/parity/runtime.txt`** and **`mesh.txt`** —
  `cuboidy-query`'s own output over every model and every `resolves/`
  fixture, every clip and 27 sample times per clip. The rig lines are compared as parsed doubles with the C#
  port's 2e-6 tolerance; the mesh lines, a face count with a digest over the
  sorted face lines, exactly.
- **A zip of the package** is imported by a fresh `python -I` and asked to
  load, pose and render a model, as an uploaded file would be.
