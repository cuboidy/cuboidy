"""Read a package and resolve it. New surface rather than a port, as in C#
(csharp/Cuboidy/PackageLoader.cs): the reference fills the file map in
`cli/assemble.ts`, and the SEQUENCE is the contract.

It is a TWO-ROUND walk, because §7.4 palette references live INSIDE geometry
files and are not visible until those have been parsed:

  1  read cuboidy.json                         -- absent is `missing`
  2  parse_manifest_text                       -- stop here if it fails
  3  project_file_paths(manifest)              -- geometry, §6.1/§6.13 palette
                                                  and animation refs
  4  read all of those into the map
  5  resolve_geometries(manifest, files)       -- parse round one
  6  palette_paths_of(those geometries)        -- §7.4 refs, now visible
  7  read any of those not already in the map
  8  resolve_project(manifest, files)          -- the real call

`load(directory, read)` does this over any storage: `read` is handed a
package-relative path and returns its text or None. `load_directory` is
`load` over the file system; `load_files` over a map a caller already holds
(an upload, an archive it opened itself, one model held as a string).

SPEC §13 packed `.cuboidy` archives are NOT read here, as in C# and in core:
§13's MUST-level entry-path rules belong to an archive reader above this.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Callable, Dict, Mapping, Optional

from .manifest import Manifest, parse_manifest_text
from .project import (
    MANIFEST_FILE,
    ResolvedProject,
    palette_paths_of,
    project_file_paths,
    resolve_geometries,
    resolve_project,
)
from .result import MISSING, Result


@dataclass(frozen=True)
class CuboidyPackage:
    # Where the package was read from, as given; None for `load_files`.
    directory: Optional[str]
    manifest: Manifest
    project: ResolvedProject
    # Every package-relative path that was read, with its text.
    files: Mapping[str, str]


def read_package_file(path: str) -> Optional[str]:
    """UTF-8 with the BOM NOT stripped (hazard S2): §9 forbids a BOM and the
    JSON parser is what refuses it, as `JSON.parse` does in the reference.
    Lossy decoding, like Node's `readFile(path, 'utf8')`. `newline=''` keeps
    the bytes' line endings. None when the file cannot be read."""
    try:
        with open(path, "r", encoding="utf-8", errors="replace", newline="") as f:
            return f.read()
    except (OSError, ValueError):
        return None


def load_directory(directory: str) -> Result:
    """Result[CuboidyPackage]. The failure is only about the MANIFEST; a file
    it references that could not be read is a diagnostic on `project`, so
    check `project.resolved` before drawing."""

    def read(reference: str) -> Optional[str]:
        # §8 paths are forward-slashed; a leading `..` is kept, as §8 allows.
        return read_package_file(os.path.join(directory, *reference.split("/")))

    manifest_path = os.path.join(directory, MANIFEST_FILE)
    text = read(MANIFEST_FILE)
    if text is None:
        return Result.failure(MISSING, f"cannot read {manifest_path}")
    return _load(text, read, directory, manifest_path)


def load(directory: str, read: Callable[[str], Optional[str]]) -> Result:
    """Result[CuboidyPackage] over any storage, as C#'s `PackageLoader.Load`:
    `read` is handed package-relative §8 paths (`cuboidy.json`,
    `anims/walk.json`, ...) and returns the text, or None when it cannot.
    `directory` is only what the package records and what a manifest failure
    names. A host whose model of one file is not called `cuboidy.json`
    answers that name with the file it has."""
    where = f"{directory.rstrip('/').rstrip(chr(92))}/{MANIFEST_FILE}" if directory else MANIFEST_FILE
    text = read(MANIFEST_FILE)
    if text is None:
        return Result.failure(MISSING, f"cannot read {where}")
    return _load(text, read, directory, where)


def load_files(files: Mapping[str, str]) -> Result:
    """Result[CuboidyPackage] from texts keyed by package-relative §8 path,
    `cuboidy.json` among them. A one-file model is `{"cuboidy.json": text}`."""
    text = files.get(MANIFEST_FILE)
    if text is None:
        return Result.failure(MISSING, f"no {MANIFEST_FILE} among the files")
    return _load(text, files.get, None, MANIFEST_FILE)


def _load(text: str, read: Callable[[str], Optional[str]], directory: Optional[str], where: str) -> Result:
    parsed = parse_manifest_text(text)
    if not parsed.ok:
        return Result.failure(parsed.code, f"{where}: {parsed.message}", parsed.path)
    manifest = parsed.value
    files: Dict[str, str] = {}

    def stage(reference: str) -> None:
        if reference in files:
            return
        content = read(reference)
        if content is not None:
            files[reference] = content

    # Round one: everything the manifest names directly.
    paths = project_file_paths(manifest)
    for reference in paths.geometry:
        stage(reference)
    for reference in paths.palettes:
        stage(reference)
    for reference in paths.animations:
        stage(reference)
    # Round two: the §7.4 palette references, visible only now.
    for reference in palette_paths_of(resolve_geometries(manifest, files).geometries):
        stage(reference)

    return Result.success(CuboidyPackage(directory, manifest, resolve_project(manifest, files), files))
