"""SPEC §7: what a valid geometry file is, stated as a reader. Port of
ts/packages/core/src/geometry/schema.ts by way of
csharp/Cuboidy/Geometry/Schema.cs, which states the same rules by hand
rather than through Zod; this follows the C# shape line for line.

§11.8's PHASE ORDER is the structure of this file, and it is a MUST:

  phase 2  `read`               -- each field considered on its own
  phase 3  `check_cross_fields` -- rules needing more than one field at a time

A reader that validated each part completely before moving to the next would
report a phase-3 violation ahead of a phase-2 one, which §11.8 forbids.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

from .. import _json_read as jr
from ..result import DUPLICATE, INVALID_VALUE, MISSING, WRONG_ARITY
from .palette import MAX_PALETTE, PaletteEntryDoc, parse_hex_color
from .types import Pivot, Regions, Size, Socket
from .voxel_row import AIR, ALPHABET, char_to_index

# SPEC §7.6.
SIZE_MAX = 1024

_VOXEL_ROW = re.compile(r"[.0-9a-zA-Z$%]*")


@dataclass(frozen=True)
class PaletteField:
    """SPEC §7.4: EITHER a list of colours, OR a §8 reference to a palette
    file. One field, two forms; exactly one of the two is set."""

    colors: Optional[Tuple[PaletteEntryDoc, ...]] = None
    ref: Optional[str] = None


@dataclass(frozen=True)
class GeometryDocPart:
    """A part as a FILE spells it: voxel rows still strings, since phase 3
    checks their lengths against `size`."""

    name: str
    size: Size
    pivot: Optional[Pivot]
    sockets: Tuple[Socket, ...]
    voxels: Tuple[Tuple[str, ...], ...]
    regions: Optional[Regions]


@dataclass(frozen=True)
class GeometryDoc:
    version: Optional[str]
    palette: Optional[PaletteField]
    parts: Tuple[GeometryDocPart, ...]


# ----- phase 2: each field considered on its own ---------------------------


def read(root: Any) -> GeometryDoc:
    at: Tuple[Any, ...] = ()
    f = jr.fields(root, at, "version", "palette", "parts")
    version = jr.string(f["version"], at + ("version",)) if "version" in f else None
    palette = read_palette_field(f["palette"], at + ("palette",)) if "palette" in f else None

    parts_at = at + ("parts",)
    parts_el = jr.array_value(jr.required(f, "parts", at), parts_at)
    if len(parts_el) == 0:
        # §11.2 files an empty `parts` under `missing`, not `wrong-arity`.
        raise jr.fail(MISSING, "expected at least one part", parts_at)
    parts = tuple(read_part(p, parts_at + (i,)) for i, p in enumerate(parts_el))
    return GeometryDoc(version, palette, parts)


def read_part(e: Any, at: Tuple[Any, ...]) -> GeometryDocPart:
    f = jr.fields(e, at, "name", "size", "pivot", "sockets", "voxels", "regions")
    return read_part_body(f, at, jr.identifier_value(jr.required(f, "name", at), at + ("name",)))


def read_part_body(f: Dict[str, Any], at: Tuple[Any, ...], name: str) -> GeometryDocPart:
    """Everything about a part except where its name came from: §6.13 writes a
    part inline in the manifest with the enclosing part's name, and the
    manifest reader calls this, so there is one definition of a part."""
    size = read_size(jr.required(f, "size", at), at + ("size",))
    pivot = read_placement(f["pivot"], at + ("pivot",)) if "pivot" in f else None
    sockets = read_sockets(f["sockets"], at + ("sockets",)) if "sockets" in f else ()
    voxels = read_voxels(jr.required(f, "voxels", at), at + ("voxels",))
    regions = read_regions(f["regions"], at + ("regions",)) if "regions" in f else None
    return GeometryDocPart(name, size, pivot, sockets, voxels, regions)


def read_regions(e: Any, at: Tuple[Any, ...]) -> Regions:
    """SPEC §7.13: a region NAME, or a GRID of `keys` and `cells`. Whether the
    grid has the part's shape and holds only declared keys is phase 3."""
    if isinstance(e, str):
        return Regions(whole=jr.identifier_value(e, at))
    if not isinstance(e, dict):
        raise jr.fail(INVALID_VALUE, "expected a region name, or an object of `keys` and `cells`", at)
    f = jr.fields(e, at, "keys", "cells")
    keys_at = at + ("keys",)
    keys_el = jr.object_value(jr.required(f, "keys", at), keys_at)
    cells_at = at + ("cells",)
    cells_el = jr.required(f, "cells", at)

    keys: Dict[str, str] = {}
    for key, value in keys_el.items():
        key_at = keys_at + (key,)
        if len(key) != 1 or key not in ALPHABET:
            raise jr.fail(INVALID_VALUE, "a region key is one character of [0-9a-zA-Z$%]", key_at)
        keys[key] = jr.identifier_value(value, key_at)
    if len(keys) == 0:
        raise jr.fail(WRONG_ARITY, "a region grid declares at least one key", keys_at)

    cells = _read_grid(cells_el, cells_at, "region cells use only [.0-9a-zA-Z$%]")
    return Regions(keys=keys, cells=cells)


def read_size(e: Any, at: Tuple[Any, ...]) -> Size:
    items = jr.tuple_of(e, at, 3)
    return Size(_dim(items[0], at + (0,)), _dim(items[1], at + (1,)), _dim(items[2], at + (2,)))


def read_placement(e: Any, at: Tuple[Any, ...]) -> Pivot:
    """SPEC §7.7 / §7.8: a point in part-local space with an optional ZXY
    rotation. Out-of-bounds positions are lint (W01), not a reader error."""
    f = jr.fields(e, at, "pos", "rot")
    pos = jr.vec3_value(jr.required(f, "pos", at), at + ("pos",))
    rot = jr.vec3_value(f["rot"], at + ("rot",)) if "rot" in f else None
    return Pivot(pos, rot)


def read_sockets(e: Any, at: Tuple[Any, ...]) -> Tuple[Socket, ...]:
    items = jr.array_value(e, at)
    return tuple(read_socket(s, at + (i,)) for i, s in enumerate(items))


def read_socket(e: Any, at: Tuple[Any, ...]) -> Socket:
    f = jr.fields(e, at, "name", "pos", "rot")
    name = jr.identifier_value(jr.required(f, "name", at), at + ("name",))
    pos = jr.vec3_value(jr.required(f, "pos", at), at + ("pos",))
    rot = jr.vec3_value(f["rot"], at + ("rot",)) if "rot" in f else None
    return Socket(name, pos, rot)


def read_voxels(e: Any, at: Tuple[Any, ...]) -> Tuple[Tuple[str, ...], ...]:
    """[y][z] -- H layers of D rows of W characters. Arity is phase 3; the
    alphabet is phase 2, because one row can be judged on its own."""
    return _read_grid(e, at, "voxel rows use only [.0-9a-zA-Z$%]")


def _read_grid(e: Any, at: Tuple[Any, ...], bad_row: str) -> Tuple[Tuple[str, ...], ...]:
    layers_el = jr.array_value(e, at)
    layers: List[Tuple[str, ...]] = []
    for y, layer_el in enumerate(layers_el):
        layer_at = at + (y,)
        rows_el = jr.array_value(layer_el, layer_at)
        rows: List[str] = []
        for z, row_el in enumerate(rows_el):
            row_at = layer_at + (z,)
            row = jr.string(row_el, row_at)
            if _VOXEL_ROW.fullmatch(row) is None:
                raise jr.fail(INVALID_VALUE, bad_row, row_at)
            rows.append(row)
        layers.append(tuple(rows))
    return tuple(layers)


def read_palette_field(e: Any, at: Tuple[Any, ...]) -> PaletteField:
    if isinstance(e, list):
        count = len(e)
        if count < 1 or count > MAX_PALETTE:
            # §11.2 `wrong-arity`. The manifest's `geometry` list codes the
            # same shape `invalid-value` (§11.5).
            raise jr.fail(WRONG_ARITY, f"expected 1..{MAX_PALETTE} colors, got {count}", at)
        return PaletteField(colors=tuple(read_palette_entry(x, at + (i,)) for i, x in enumerate(e)))
    # Anything else is the §8 reference form; a value that is neither reports
    # "expected string", which is what the reference reports for `7`.
    return PaletteField(ref=jr.ref_path_value(e, at, ".json"))


def read_palette_entry(e: Any, at: Tuple[Any, ...]) -> PaletteEntryDoc:
    """SPEC §7.4: a bare colour, or an object carrying it plus a material."""
    if isinstance(e, str):
        return PaletteEntryDoc(_hex(e, at))
    f = jr.fields(e, at, "color", "metallic", "roughness", "emissive")
    return PaletteEntryDoc(
        _hex(jr.required(f, "color", at), at + ("color",)),
        _unit(f, at, "metallic"),
        _unit(f, at, "roughness"),
        _unit(f, at, "emissive"),
    )


# ----- phase 3: rules needing more than one field at a time ----------------


def check_cross_fields(doc: GeometryDoc) -> None:
    # Only an INLINE palette gives the index range at parse time; a reference
    # defers it to cross-file validation (§11.6).
    palette_size = len(doc.palette.colors) if doc.palette is not None and doc.palette.colors is not None else None
    names = set()
    for i, part in enumerate(doc.parts):
        at = ("parts", i)
        if part.name in names:
            raise jr.fail(DUPLICATE, f'duplicate part name "{part.name}"', at + ("name",))
        names.add(part.name)
        check_part_fields(part, at, palette_size)


def check_part_fields(part: GeometryDocPart, at: Tuple[Any, ...], palette_size: Optional[int]) -> None:
    """SPEC §7.9 / §7.4 / §7.8 / §7.13 -- the cross-field rules for ONE part,
    shared with inline geometry (§6.13). `palette_size` is None when the range
    is not knowable at parse time."""
    w, h, d = part.size
    # Each level stops descending when it fails.
    if len(part.voxels) != h:
        raise jr.fail(WRONG_ARITY, f"{len(part.voxels)} layers, expected H={h}", at + ("voxels",))
    for y, layer in enumerate(part.voxels):
        if len(layer) != d:
            raise jr.fail(WRONG_ARITY, f"{len(layer)} rows, expected D={d}", at + ("voxels", y))
        for z, row in enumerate(layer):
            if len(row) != w:
                raise jr.fail(WRONG_ARITY, f"row length {len(row)}, expected W={w}", at + ("voxels", y, z))
            if palette_size is None:
                continue
            for ch in row:
                index = char_to_index(ch)
                if index is None or index == AIR:
                    continue
                if index >= palette_size:
                    raise jr.fail(
                        INVALID_VALUE,
                        f"'{ch}' is palette index {index}, palette has {palette_size}",
                        at + ("voxels", y, z),
                    )

    socket_names = set()
    for s, socket in enumerate(part.sockets):
        if socket.name in socket_names:
            raise jr.fail(DUPLICATE, f'duplicate socket "{socket.name}"', at + ("sockets", s, "name"))
        socket_names.add(socket.name)

    _check_regions(part, at)


def _check_regions(part: GeometryDocPart, at: Tuple[Any, ...]) -> None:
    regions = part.regions
    if regions is None or regions.keys is None or regions.cells is None:
        return
    keys, cells = regions.keys, regions.cells
    w, h, d = part.size
    cells_at = at + ("regions", "cells")
    shape = "(a region grid has the shape of `voxels`)"
    if len(cells) != h:
        raise jr.fail(WRONG_ARITY, f"{len(cells)} layers, expected H={h} {shape}", cells_at)
    for y, layer in enumerate(cells):
        if len(layer) != d:
            raise jr.fail(WRONG_ARITY, f"{len(layer)} rows, expected D={d} {shape}", cells_at + (y,))
        for z, row in enumerate(layer):
            if len(row) != w:
                raise jr.fail(WRONG_ARITY, f"row length {len(row)}, expected W={w} {shape}", cells_at + (y, z))
            for ch in row:
                if ch == "." or ch in keys:
                    continue
                raise jr.fail(INVALID_VALUE, f"'{ch}' is not one of this grid's keys", cells_at + (y, z))


# ----- leaves ---------------------------------------------------------------


def _dim(e: Any, at: Tuple[Any, ...]) -> int:
    value = jr.integer(e, at)
    if value < 1 or value > SIZE_MAX:
        raise jr.fail(INVALID_VALUE, f"expected 1..{SIZE_MAX}, got {value}", at)
    return value


def _hex(e: Any, at: Tuple[Any, ...]) -> str:
    value = jr.string(e, at)
    if parse_hex_color(value) is None:
        raise jr.fail(INVALID_VALUE, "must be #RGB, #RGBA, #RRGGBB or #RRGGBBAA", at)
    return value


def _unit(f: Dict[str, Any], at: Tuple[Any, ...], key: str) -> Optional[float]:
    return jr.unit(f[key], at + (key,)) if key in f else None
