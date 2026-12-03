# Cuboidy for Godot

The Godot 4 (.NET) addon for the Cuboidy format. **This folder is its only
source.** The cuboidy-godot repository, which holds the demo and is what the
Godot Asset Library takes, is written from here by `publish.py` and is not
edited by hand; a game that uses the addon takes it from here too.

```
addons/cuboidy/          the addon: what a game copies into its own addons/
  CuboidyModelInstance3D   the node: point ModelPath at a package and it draws
  CuboidyModelCache        one package read and meshed once, however many nodes
                           draw it; Prepare reads on a worker, Finish puts the
                           engine meshes up a few at a time
  CuboidyPackageReader     a package through Godot's FileAccess (res://, user://,
                           an OS path, inside a .pck), by handing a reader to
                           PackageLoader.Load
  CuboidyMeshBuilder       MeshData -> ArrayMesh, through Staged (public, for a
                           consumer building meshes of its own), IsBlended/Repaint
  CuboidyTransforms        the library's frames as Transform3D (Of, OfFrame)
tests/                   checks run inside the engine
publish.py               writes addons/ and the demo's models into cuboidy-godot
```

The addon depends on the `Cuboidy` C# library (`csharp/` in this repository)
and on nothing else. Nothing in `addons/cuboidy/` names a game.

## Using it in a game

Copy `addons/cuboidy/` into the game's `addons/`, or point the game's
`.csproj` at it, and reference the library — `csharp/Cuboidy/Cuboidy.csproj`
from a checkout, or the `Cuboidy` NuGet package. `[GlobalClass]` puts
`CuboidyModelInstance3D` in the Add Node dialog; there is no `plugin.cfg`.

A package is a directory holding `cuboidy.json`, or one `.json` file that is
a whole model of one file under any name. What the node offers beyond
drawing and playing a clip: `Socket(name)` for each published socket,
`PartFrame(part)` to hang something on a part's own pivot, `OnlyPart` to
build a single part of a package, `SetHiddenParts` to choose which of a
package's drawings an instance shows, and `Parts` / `Model` for a game that
paints the instances itself.

**Greedy meshing** is off unless asked for. `CuboidyModelCache.MergeFaces`
decides per package and per part — `(path, model, part) => true` merges
everything — and a merged part draws the same surface with about four quads
in five gone (the library's `MeshMerge.MergeFaces`; opaque faces only, since
translucent ones are sorted per face). `CellTags` are part of what must match
before faces merge, so every vertex still carries its own cell's number;
answer false for a part whose faces are read one cell at a time in any other
way. Set it before the first model is read: a package already cached keeps
its meshes until `Forget`.

**References** stay inside the package folder (SPEC §8): a `../` reference is
not opened and is reported as `missing`. `CuboidyPackageReader.LoadModel(path,
scope)` takes a `ReferenceScope`; the cache, which every drawing node reads
through, takes it from `CuboidyModelCache.References` — `(path) => scope`, set
once like `MergeFaces`. A game that draws models other players sent answers
`None` for those, so a received body cannot name any file at all.

A package whose reading **throws** — a `CellTags` or `MergeFaces` that fails
on it — is reported once and drawn as nothing until `Forget`, rather than
thrown into every node that draws it. `Forget` also releases packages a game is
done with, such as the bodies other players brought into a world it is
leaving.

## Building and testing

```sh
dotnet build godot/CuboidyGodot.csproj
godot --headless --path godot res://tests/AddonTests.tscn
```

`godot` is the .NET build of Godot 4.7. The tests print one line per check
and exit 1 if any failed; they read the shared fixtures in `fixtures/` where
they lie, including `resolves/manifest-palette`, which an addon that copied
the loader's steps instead of handing it a reader could not read. Run
`--import` once first on a fresh checkout. On Windows, `--log-file out.txt`
captures the output when the console wrapper is not to hand.

## Publishing to cuboidy-godot

```sh
python godot/publish.py ../cuboidy-godot
```

Replaces cuboidy-godot's `addons/cuboidy/` with this one (a file removed here
is removed there) and its `demo/models/` with the models here, then prints
what changed and the cuboidy commit it came from. It commits nothing: build
cuboidy-godot, look at the demo, and commit there naming that commit. A fix
needed in the addon is made here and published, never made there.
