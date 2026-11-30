"""Project resolution (SPEC §6.9, §6.10, §6.13, §7.4): manifest -> geometry
files -> external palettes -> external animations -> every manifest part bound
to a shape. Port of ts/packages/core/src/project.ts (csharp/Cuboidy/Project.cs).

PURE: the caller supplies file TEXTS keyed by package-relative §8 path; this
module never touches IO, which is what lets `package_loader` sit on top of it
and an in-memory caller sit beside it.

Palette index RANGE is deliberately not checked here: §11.6 makes an index past
the end of its resolved palette an error, and that check is lint. A runtime
that only draws has its answer from §7.4 -- an undefined index renders as
opaque magenta.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Callable, Dict, List, Mapping, Optional, Sequence, Tuple

from .animation import InlineAnimation, read_external_animation_text
from .geometry.parse import colors_to_palette, inline_part_to_ast, parse_geometry_text
from .geometry.schema import GeometryDocPart
from .geometry.types import Geometry, Palette, Part
from .manifest import Manifest, manifest_geometry
from .palette_file import parse_palette_file_text
from .result import ERROR, MISSING, ResolutionDiagnostic

# SPEC §3: the fixed name of the package anchor.
MANIFEST_FILE = "cuboidy.json"


@dataclass(frozen=True)
class GeometryFile:
    path: str
    geometry: Geometry


@dataclass(frozen=True)
class ProjectDiagnostic:
    """A diagnostic tagged with the package-relative path it belongs to."""

    file: str
    diag: ResolutionDiagnostic


@dataclass(frozen=True)
class ProjectPaths:
    # §6.9 geometry refs, default applied, normalized, in list order.
    geometry: Tuple[str, ...]
    # §6.3 external animation refs, normalized, deduped.
    animations: Tuple[str, ...]
    # The palette files the MANIFEST names, normalized, deduped: its §6.1
    # default for inline parts and any inline part's own §6.13 reference.
    # Visible from the manifest alone, so they belong to round one; a
    # geometry file's §7.4 reference is not here (see `palette_paths_of`).
    palettes: Tuple[str, ...]


@dataclass(frozen=True)
class UnresolvedPart:
    """A manifest part whose shape could not be found."""

    name: str
    message: str


@dataclass(frozen=True)
class DuplicatePartName:
    """SPEC §11.6: one part name defined by more than one listed file, so the
    by-`name` lookup has no answer and the name binds to NOTHING."""

    name: str
    files: Tuple[str, ...]


@dataclass(frozen=True)
class PartSource:
    """Where a shape was WRITTEN: the file, and the name the part has there."""

    file: str
    part: str


@dataclass(frozen=True)
class ResolvedPart:
    """SPEC §6.13: one manifest part's shape, wherever it was written.
    `part.name` is the manifest's name in every form; `palette` is what its
    voxel indices mean (empty when nothing supplied one); `source` is None for
    inline geometry."""

    part: Part
    palette: Palette
    source: Optional[PartSource]


@dataclass(frozen=True)
class ExternalAnimation:
    path: str
    anim: InlineAnimation


@dataclass(frozen=True)
class ResolvedProject:
    # Geometry files that parsed, in list order, §7.4 palette refs filled in.
    geometries: Tuple[GeometryFile, ...]
    # Every manifest part's shape by part name, IN MANIFEST ORDER. A part
    # that did not resolve is absent and listed in `unresolved`.
    parts: Mapping[str, ResolvedPart]
    unresolved: Tuple[UnresolvedPart, ...]
    duplicates: Tuple[DuplicatePartName, ...]
    # §6.3 external clips that loaded, keyed by CLIP name.
    external_anims: Mapping[str, ExternalAnimation]
    diagnostics: Tuple[ProjectDiagnostic, ...]
    # Every referenced file loaded and parsed.
    complete: bool
    # `complete`, every manifest part bound to a shape, and no ambiguous name:
    # the question a consumer that DRAWS has. Read this, not `complete`.
    resolved: bool


@dataclass(frozen=True)
class GeometryStage:
    geometries: Tuple[GeometryFile, ...]
    diagnostics: Tuple[ProjectDiagnostic, ...]


@dataclass(frozen=True)
class PartBinding:
    parts: Dict[str, ResolvedPart]
    unresolved: Tuple[UnresolvedPart, ...]
    duplicates: Tuple[DuplicatePartName, ...]


def normalize_ref_path(path: str) -> str:
    """Minimal posix-style normalize for §8 paths: resolves `.` and `..`,
    collapses empty segments, keeps leading `..`. Not `os.path.abspath`."""
    segments: List[str] = []
    for segment in path.split("/"):
        if segment == "" or segment == ".":
            continue
        if segment == ".." and segments and segments[-1] != "..":
            segments.pop()
        else:
            segments.append(segment)
    return "/".join(segments)


def resolve_ref_from(from_file: str, reference: str) -> str:
    """SPEC §8: a reference resolves relative to the file that contains it."""
    i = from_file.rfind("/")
    directory = "" if i == -1 else from_file[: i + 1]
    return normalize_ref_path(directory + reference)


def _distinct(values: Sequence[str]) -> List[str]:
    return list(dict.fromkeys(values))


def palette_paths_of(geometries: Sequence[GeometryFile]) -> Tuple[str, ...]:
    """Each geometry file's §7.4 palette reference, resolved against that
    file -- only discoverable AFTER the geometry files are read."""
    return tuple(
        _distinct([resolve_ref_from(g.path, g.geometry.palette_ref) for g in geometries if g.geometry.palette_ref])
    )


def _listed_geometry_paths(manifest: Manifest) -> List[str]:
    """§6.9: the files the by-`name` lookup searches. The default
    ["voxels.json"] only when some part still needs the lookup, so an
    all-inline manifest is a whole model in one file."""
    if manifest.geometry is not None:
        return [normalize_ref_path(p) for p in manifest.geometry]
    if not any(p.geometry is None for p in manifest.parts):
        return []
    return [normalize_ref_path(p) for p in manifest_geometry(manifest)]


def geometry_paths(manifest: Optional[Manifest]) -> Tuple[str, ...]:
    """SPEC §6.9 + §6.13: the geometry files a model actually reads."""
    if manifest is None:
        return ("voxels.json",)
    paths = _listed_geometry_paths(manifest)
    for p in manifest.parts:
        if p.geometry is not None and p.geometry.path is not None:
            paths.append(normalize_ref_path(p.geometry.path))
    return tuple(_distinct(paths))


def project_file_paths(manifest: Optional[Manifest]) -> ProjectPaths:
    """The package-relative files the manifest references: geometry,
    palettes and animations. A geometry file's own §7.4 palette reference
    is only visible once that file is read; see `palette_paths_of`."""
    animations: List[str] = []
    if manifest is not None:
        for anim in manifest.animations.values():
            if anim.ref is not None:
                animations.append(normalize_ref_path(anim.ref))
    return ProjectPaths(
        geometry_paths(manifest), tuple(_distinct(animations)), _manifest_palette_paths(manifest)
    )


def _manifest_palette_paths(manifest: Optional[Manifest]) -> Tuple[str, ...]:
    """SPEC §6.1 + §6.13: the palette references written in the manifest,
    which at the package root are already package-relative (§8). The model
    default is listed whether or not an inline part takes it, because
    `resolve_part_geometry` reads it either way.

    Leaving these out made `load` report a manifest's own
    `"palette": "colors.json"` as `missing`, as the TypeScript and C# staged
    readers did, while a whole-directory map resolved it fine."""
    if manifest is None:
        return ()
    refs: List[str] = []
    if manifest.palette is not None and manifest.palette.ref is not None:
        refs.append(normalize_ref_path(manifest.palette.ref))
    for p in manifest.parts:
        g = p.geometry
        if g is not None and g.path is None and g.palette is not None and g.palette.ref is not None:
            refs.append(normalize_ref_path(g.palette.ref))
    return tuple(_distinct(refs))


def _missing(file: str, message: str) -> ProjectDiagnostic:
    return ProjectDiagnostic(file, ResolutionDiagnostic(MISSING, ERROR, message))


def resolve_geometries(manifest: Optional[Manifest], files: Mapping[str, str]) -> GeometryStage:
    """Phase one of `resolve_project`: parse the manifest's geometry files."""
    diagnostics: List[ProjectDiagnostic] = []
    geometries: List[GeometryFile] = []
    for reference in project_file_paths(manifest).geometry:
        text = files.get(reference)
        if text is None:
            diagnostics.append(_missing(reference, f"cannot read {reference}"))
            continue
        r = parse_geometry_text(text)
        if not r.ok:
            diagnostics.append(ProjectDiagnostic(reference, ResolutionDiagnostic(r.code, ERROR, r.message)))
            continue
        geometries.append(GeometryFile(reference, r.value))
    return GeometryStage(tuple(geometries), tuple(diagnostics))


def resolve_project(manifest: Optional[Manifest], files: Mapping[str, str]) -> ResolvedProject:
    stage = resolve_geometries(manifest, files)
    parsed = list(stage.geometries)
    diagnostics = list(stage.diagnostics)
    palette_cache: Dict[str, Optional[Palette]] = {}

    def read_palette(path: str) -> Optional[Palette]:
        if path in palette_cache:
            return palette_cache[path]
        text = files.get(path)
        palette: Optional[Palette] = None
        if text is None:
            diagnostics.append(_missing(path, f"cannot read {path}"))
        else:
            r = parse_palette_file_text(text)
            if r.ok:
                palette = r.value
            else:
                diagnostics.append(ProjectDiagnostic(path, ResolutionDiagnostic(r.code, ERROR, r.message)))
        palette_cache[path] = palette
        return palette

    # §7.4 palette references, relative to the geometry file that wrote them.
    for i, g in enumerate(parsed):
        if g.geometry.palette_ref is None:
            continue
        palette = read_palette(resolve_ref_from(g.path, g.geometry.palette_ref))
        if palette is not None:
            parsed[i] = replace(g, geometry=replace(g.geometry, palette=palette))

    # §6.3 external clips, through the very reader an inline clip goes through.
    external: Dict[str, ExternalAnimation] = {}
    if manifest is not None:
        for clip, anim in manifest.animations.items():
            if anim.ref is None:
                continue
            path = normalize_ref_path(anim.ref)
            text = files.get(path)
            if text is None:
                diagnostics.append(_missing(path, f"cannot read {path} (animation '{clip}')"))
                continue
            r = read_external_animation_text(text)
            if not r.ok:
                diagnostics.append(
                    ProjectDiagnostic(path, ResolutionDiagnostic(r.code, ERROR, f"animation '{clip}': {r.message}"))
                )
                continue
            external[clip] = ExternalAnimation(path, r.value)

    if manifest is None:
        bound = PartBinding({}, (), ())
    else:
        bound = resolve_part_geometry(manifest, parsed, read_palette)

    complete = len(diagnostics) == 0
    return ResolvedProject(
        tuple(parsed),
        bound.parts,
        bound.unresolved,
        bound.duplicates,
        external,
        tuple(diagnostics),
        complete,
        complete and not bound.unresolved and not bound.duplicates,
    )


def resolve_part_geometry(
    manifest: Manifest,
    geometries: Sequence[GeometryFile],
    read_palette: Callable[[str], Optional[Palette]],
) -> PartBinding:
    """SPEC §6.13: bind every manifest part to its shape.

      geometry absent   -> the part of the same name among the LISTED files
      geometry.path     -> that file's part, named by `part` (default: this name)
      inline            -> the manifest's own object

    A name defined in two listed files binds to nothing (§11.6). A part that
    does not resolve is left out of `parts` and described in `unresolved`.
    """
    by_path = {g.path: g for g in geometries}
    listed = set(_listed_geometry_paths(manifest))
    by_name: Dict[str, GeometryFile] = {}
    defined_in: Dict[str, List[str]] = {}
    for g in geometries:
        if g.path not in listed:
            continue
        for p in g.geometry.parts:
            prior = defined_in.get(p.name)
            if prior is None:
                defined_in[p.name] = [g.path]
                by_name[p.name] = g
            elif g.path not in prior:
                prior.append(g.path)

    duplicates: List[DuplicatePartName] = []
    for name, files in defined_in.items():
        if len(files) <= 1:
            continue
        duplicates.append(DuplicatePartName(name, tuple(files)))
        del by_name[name]

    model_palette: Optional[Palette] = None
    if manifest.palette is not None:
        if manifest.palette.colors is not None:
            model_palette = colors_to_palette(manifest.palette.colors)
        elif manifest.palette.ref is not None:
            model_palette = read_palette(normalize_ref_path(manifest.palette.ref))

    bound: Dict[str, ResolvedPart] = {}
    unresolved: List[UnresolvedPart] = []
    for mp in manifest.parts:
        g = mp.geometry
        if g is not None and g.path is None:
            if g.size is None or g.voxels is None:
                continue
            if g.palette is None:
                palette = model_palette if model_palette is not None else ()
            elif g.palette.colors is not None:
                palette = colors_to_palette(g.palette.colors)
            else:
                palette = read_palette(normalize_ref_path(g.palette.ref or "")) or ()
            doc = GeometryDocPart(mp.name, g.size, g.pivot, g.sockets or (), g.voxels, g.regions)
            bound[mp.name] = ResolvedPart(inline_part_to_ast(doc, mp.name), palette, None)
            continue

        wanted = g.part if g is not None and g.part is not None else mp.name
        if g is not None and g.path is not None:
            file = by_path.get(normalize_ref_path(g.path))
        else:
            file = by_name.get(mp.name)

        if file is None:
            # An unreadable explicit path already has its own `missing`.
            if g is None or g.path is None:
                files = defined_in.get(mp.name)
                if files is not None and len(files) > 1:
                    message = (
                        f"part '{mp.name}' is defined in more than one geometry file "
                        f"({', '.join(files)}), so the by-name lookup has no answer"
                    )
                else:
                    message = f"part '{mp.name}' is in the manifest but defined in no geometry file"
                unresolved.append(UnresolvedPart(mp.name, message))
            continue

        found = next((p for p in file.geometry.parts if p.name == wanted), None)
        if found is None:
            unresolved.append(
                UnresolvedPart(mp.name, f"part '{mp.name}' points at '{wanted}' in {file.path}, which defines no such part")
            )
            continue
        bound[mp.name] = ResolvedPart(
            found if found.name == mp.name else replace(found, name=mp.name),
            file.geometry.palette,
            PartSource(file.path, found.name),
        )

    return PartBinding(bound, tuple(unresolved), tuple(duplicates))
