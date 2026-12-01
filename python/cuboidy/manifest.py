"""SPEC §6: what a valid `cuboidy.json` is. Port of
ts/packages/core/src/manifest.ts by way of csharp/Cuboidy/Manifest.cs.

The same two phases as the geometry reader (`_read` is phase 2,
`_check_cross_fields` phase 3), and inline geometry's cross-field rules go
through `geometry.schema.check_part_fields` -- the very code a geometry
file's part goes through.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Mapping, Optional, Tuple

from . import _json_read as jr
from .animation import Animation, read_animations
from .extensions import read_extensions
from .geometry import schema
from .geometry.schema import PaletteField
from .geometry.types import Pivot, Regions, Size, Socket, Vec3
from .identifier import is_identifier
from .result import DUPLICATE, INVALID_VALUE, MISSING, UNKNOWN, WRONG_ARITY, Result

# SPEC §6.14: the six planes, spelled as the file spells them.
BOUNDARY_FACES = ("+x", "-x", "+y", "-y", "+z", "-z")

# SPEC §6.15.
DESCRIPTION_MAX = 200


@dataclass(frozen=True)
class PartGeometry:
    """SPEC §6.13: where a part's shape comes from -- `path` (and optionally
    `part`) for a part in a file, or the inline fields."""

    path: Optional[str] = None
    part: Optional[str] = None
    size: Optional[Size] = None
    pivot: Optional[Pivot] = None
    sockets: Optional[Tuple[Socket, ...]] = None
    voxels: Optional[Tuple[Tuple[str, ...], ...]] = None
    palette: Optional[PaletteField] = None
    regions: Optional[Regions] = None


@dataclass(frozen=True)
class ManifestPart:
    name: str
    parent: Optional[str] = None
    position: Optional[Vec3] = None
    # §6.2: rest rotation in parent space, ZXY degrees, around the pivot.
    rotation: Optional[Vec3] = None
    # §6.2: rest scale about the pivot; does not reach the children (§7.7).
    scale: Optional[Vec3] = None
    # §6.14: planes of THIS part's bounds that are open.
    open_boundaries: Optional[Tuple[str, ...]] = None
    geometry: Optional[PartGeometry] = None
    # §6.16: a consumer's own data about this part, by namespace, as parsed
    # JSON. Nothing here reads inside it.
    extensions: Optional[Mapping[str, Any]] = None
    # §6.2 (v0.13): rest visibility; None when absent, which is visible.
    visible: Optional[bool] = None

    @property
    def rest_visible(self) -> bool:
        return self.visible is not False


@dataclass(frozen=True)
class PublishedSocket:
    """SPEC §6.12: a published name (the map key) aliasing a socket on a part."""

    part: str
    socket: str


@dataclass(frozen=True)
class Manifest:
    name: str
    version: Optional[str]
    # §6.9. None -> the default ["voxels.json"]; read it through
    # `manifest_geometry`.
    geometry: Optional[Tuple[str, ...]]
    # §6.1 / §6.13: the palette INLINE parts fall back to.
    palette: Optional[PaletteField]
    # §6.14: planes of the PACKAGE's bounds that are open.
    open_boundaries: Optional[Tuple[str, ...]]
    parts: Tuple[ManifestPart, ...]
    # §6.12, in document order; empty when the model publishes none.
    sockets: Mapping[str, PublishedSocket]
    # §6.3, in document order.
    animations: Mapping[str, Animation]
    # §6.15: one line saying what the model is and looks like.
    description: Optional[str] = field(default=None)
    # §6.16: a consumer's own data about the model, by namespace, as parsed
    # JSON. Nothing drawn, posed or sampled reads it.
    extensions: Optional[Mapping[str, Any]] = field(default=None)


def parse_manifest(value: Any) -> Result:
    """A parsed JSON value -> Result[Manifest]."""
    try:
        manifest = _read(value)  # phase 2
        _check_cross_fields(manifest)  # phase 3
        return Result.success(manifest)
    except jr.ReaderError as e:
        return e.to_result()


def parse_manifest_text(text: str) -> Result:
    return jr.parse_text(text, parse_manifest)


_DEFAULT_GEOMETRY = ("voxels.json",)


def manifest_geometry(manifest: Manifest) -> Tuple[str, ...]:
    """SPEC §6.9: `geometry` with its default applied."""
    return manifest.geometry if manifest.geometry is not None else _DEFAULT_GEOMETRY


# ----- phase 2: each field considered on its own ---------------------------


def _read(root: Any) -> Manifest:
    at: Tuple[Any, ...] = ()
    f = jr.fields(
        root, at, "name", "version", "description", "geometry", "palette", "openBoundaries", "parts", "sockets",
        "animations", "extensions",
    )
    name = jr.identifier_value(jr.required(f, "name", at), at + ("name",))
    version = jr.string(f["version"], at + ("version",)) if "version" in f else None
    description = _read_description(f["description"], at + ("description",)) if "description" in f else None
    geometry = _read_geometry_list(f["geometry"], at + ("geometry",)) if "geometry" in f else None
    palette = schema.read_palette_field(f["palette"], at + ("palette",)) if "palette" in f else None
    open_boundaries = (
        _read_open_boundaries(f["openBoundaries"], at + ("openBoundaries",)) if "openBoundaries" in f else None
    )
    parts = _read_parts(jr.required(f, "parts", at), at + ("parts",))
    sockets = _read_published_sockets(f["sockets"], at + ("sockets",)) if "sockets" in f else {}
    animations = read_animations(f["animations"], at + ("animations",)) if "animations" in f else {}
    extensions = read_extensions(f["extensions"], at + ("extensions",)) if "extensions" in f else None
    return Manifest(
        name, version, geometry, palette, open_boundaries, parts, sockets, animations, description, extensions
    )


def _breaks_the_line(cp: int) -> bool:
    """Unicode category Cc (U+0000-U+001F, U+007F-U+009F) and U+2028/U+2029."""
    return cp <= 0x1F or 0x7F <= cp <= 0x9F or cp == 0x2028 or cp == 0x2029


def _read_description(e: Any, at: Tuple[Any, ...]) -> str:
    """SPEC §6.15: one walk, in the reference's order -- nothing to walk, then
    a character that cannot be in a line, then the count in CODE POINTS.

    `json.loads` joins an escaped surrogate PAIR into one code point and leaves
    a lone half as a lone code point, so a Python string is already a sequence
    of code points; a half of a pair is not a character (invalid-value)."""
    text = jr.string(e, at)
    if len(text) == 0:
        raise jr.fail(WRONG_ARITY, "a description says something; leave the field out to say nothing", at)
    for ch in text:
        cp = ord(ch)
        if 0xD800 <= cp <= 0xDFFF:
            raise jr.fail(INVALID_VALUE, f"a description is text, and U+{cp:04X} is half of a surrogate pair", at)
        if _breaks_the_line(cp):
            raise jr.fail(
                INVALID_VALUE, f"a description is one line, and U+{cp:04X} is a line break or a control character", at
            )
    if len(text) > DESCRIPTION_MAX:
        raise jr.fail(
            WRONG_ARITY, f"a description is at most {DESCRIPTION_MAX} code points, and this one is {len(text)}", at
        )
    return text


def _read_geometry_list(e: Any, at: Tuple[Any, ...]) -> Tuple[str, ...]:
    items = jr.array_value(e, at)
    if len(items) == 0:
        # §11.5: `invalid-value`, where §11.2 codes an empty palette
        # `wrong-arity`. Stated rather than derived.
        raise jr.fail(INVALID_VALUE, "expected at least one geometry file", at)
    paths: List[str] = []
    for i, item in enumerate(items):
        path = jr.ref_path_value(item, at + (i,), ".json")
        if path in paths:
            raise jr.fail(INVALID_VALUE, "duplicate geometry entry", at + (i,))
        paths.append(path)
    return tuple(paths)


def _read_open_boundaries(e: Any, at: Tuple[Any, ...]) -> Tuple[str, ...]:
    """SPEC §6.14: non-empty, no repeats. An unrecognised spelling is
    `unknown` (a closed set, §11.2); a non-string is `invalid-value`."""
    items = jr.array_value(e, at)
    if len(items) == 0:
        raise jr.fail(INVALID_VALUE, "expected at least one open boundary", at)
    faces: List[str] = []
    for i, item in enumerate(items):
        wire = jr.string(item, at + (i,))
        if wire not in BOUNDARY_FACES:
            raise jr.fail(UNKNOWN, f'expected one of +x, -x, +y, -y, +z, -z, got "{wire}"', at + (i,))
        if wire in faces:
            raise jr.fail(INVALID_VALUE, "duplicate open boundary", at + (i,))
        faces.append(wire)
    return tuple(faces)


def _read_parts(e: Any, at: Tuple[Any, ...]) -> Tuple[ManifestPart, ...]:
    items = jr.array_value(e, at)
    if len(items) == 0:
        raise jr.fail(MISSING, "expected at least one part", at)
    return tuple(_read_part(p, at + (i,)) for i, p in enumerate(items))


def _read_part(e: Any, at: Tuple[Any, ...]) -> ManifestPart:
    f = jr.fields(
        e, at, "name", "parent", "position", "rotation", "scale", "visible", "openBoundaries", "geometry", "extensions"
    )
    return ManifestPart(
        jr.identifier_value(jr.required(f, "name", at), at + ("name",)),
        jr.identifier_value(f["parent"], at + ("parent",)) if "parent" in f else None,
        jr.vec3_value(f["position"], at + ("position",)) if "position" in f else None,
        jr.vec3_value(f["rotation"], at + ("rotation",)) if "rotation" in f else None,
        jr.scale_value(f["scale"], at + ("scale",)) if "scale" in f else None,
        _read_open_boundaries(f["openBoundaries"], at + ("openBoundaries",)) if "openBoundaries" in f else None,
        _read_part_geometry(f["geometry"], at + ("geometry",)) if "geometry" in f else None,
        read_extensions(f["extensions"], at + ("extensions",)) if "extensions" in f else None,
        jr.boolean(f["visible"], at + ("visible",)) if "visible" in f else None,
    )


def _read_part_geometry(e: Any, at: Tuple[Any, ...]) -> PartGeometry:
    f = jr.fields(e, at, "size", "pivot", "sockets", "voxels", "palette", "regions", "path", "part")
    # Every present field is validated on its own FIRST; the form check after.
    size = schema.read_size(f["size"], at + ("size",)) if "size" in f else None
    pivot = schema.read_placement(f["pivot"], at + ("pivot",)) if "pivot" in f else None
    sockets = schema.read_sockets(f["sockets"], at + ("sockets",)) if "sockets" in f else None
    voxels = schema.read_voxels(f["voxels"], at + ("voxels",)) if "voxels" in f else None
    palette = schema.read_palette_field(f["palette"], at + ("palette",)) if "palette" in f else None
    regions = schema.read_regions(f["regions"], at + ("regions",)) if "regions" in f else None
    path = jr.ref_path_value(f["path"], at + ("path",), ".json") if "path" in f else None
    part = jr.identifier_value(f["part"], at + ("part",)) if "part" in f else None

    if path is not None:
        for key, present in (
            ("size", size), ("pivot", pivot), ("sockets", sockets), ("voxels", voxels), ("palette", palette),
            ("regions", regions),
        ):
            if present is not None:
                raise jr.fail(
                    UNKNOWN, f"`{key}` belongs to inline geometry; a reference has only `path` and `part`", at + (key,)
                )
        return PartGeometry(path=path, part=part)

    # Inline form. `part` names a part of a REFERENCED file (§6.13, §11.5).
    if part is not None:
        raise jr.fail(
            UNKNOWN,
            "`part` names a part inside a referenced file; inline geometry has no file to name "
            "(did you mean to add `path`?)",
            at + ("part",),
        )
    if size is None:
        raise jr.fail(MISSING, "required field is missing", at + ("size",))
    if voxels is None:
        raise jr.fail(MISSING, "required field is missing", at + ("voxels",))
    # The cross-field rules are phase 3 and run from `_check_cross_fields`.
    return PartGeometry(size=size, pivot=pivot, sockets=sockets, voxels=voxels, palette=palette, regions=regions)


def _read_published_sockets(e: Any, at: Tuple[Any, ...]) -> Dict[str, PublishedSocket]:
    jr.object_value(e, at)
    out: Dict[str, PublishedSocket] = {}
    for key, value in e.items():
        entry_at = at + (key,)
        if not is_identifier(key):
            raise jr.fail(
                INVALID_VALUE,
                "published socket name must match the identifier regex "
                "(letters/digits/_/-, no leading digit or hyphen) and not be a reserved keyword",
                entry_at,
            )
        f = jr.fields(value, entry_at, "part", "socket")
        out[key] = PublishedSocket(
            jr.identifier_value(jr.required(f, "part", entry_at), entry_at + ("part",)),
            jr.identifier_value(jr.required(f, "socket", entry_at), entry_at + ("socket",)),
        )
    return out


# ----- phase 3: rules needing more than one field at a time ----------------


def _check_cross_fields(manifest: Manifest) -> None:
    """§11.5: duplicate part names, parents naming no part, parent cycles; and
    §6.13 inline geometry by the geometry file's own phase-3 code."""
    names = set()
    for i, part in enumerate(manifest.parts):
        if part.name in names:
            raise jr.fail(DUPLICATE, f'duplicate part name "{part.name}"', ("parts", i, "name"))
        names.add(part.name)
        g = part.geometry
        if g is not None and g.size is not None and g.voxels is not None:
            # Index range only against a palette written out HERE (§11.8).
            palette_size = len(g.palette.colors) if g.palette is not None and g.palette.colors is not None else None
            schema.check_part_fields(
                schema.GeometryDocPart(part.name, g.size, g.pivot, g.sockets or (), g.voxels, g.regions),
                ("parts", i, "geometry"),
                palette_size,
            )

    for i, part in enumerate(manifest.parts):
        if part.parent is not None and part.parent not in names:
            raise jr.fail(
                INVALID_VALUE, f'parent "{part.parent}" is not a part in this manifest', ("parts", i, "parent")
            )

    # §6.12: a published socket's host must be a part of this model; that it
    # DECLARES the socket needs the geometry files (§11.6).
    for key, target in manifest.sockets.items():
        if target.part not in names:
            raise jr.fail(
                INVALID_VALUE,
                f'published socket "{key}" names part "{target.part}", which is not a part in this manifest',
                ("sockets", key, "part"),
            )

    if len(names) != len(manifest.parts):
        return
    parent_of = {p.name: p.parent for p in manifest.parts}
    cleared = set()
    for i, part in enumerate(manifest.parts):
        seen = set()
        current: Optional[str] = part.name
        while current is not None and current not in cleared:
            if current in seen:
                raise jr.fail(
                    INVALID_VALUE, f'parent chain of "{part.name}" contains a cycle', ("parts", i, "parent")
                )
            seen.add(current)
            current = parent_of.get(current)
        cleared |= seen
