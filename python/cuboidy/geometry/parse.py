"""SPEC §7: read a geometry file into the AST every downstream consumer
expects. Port of ts/packages/core/src/geometry/parse.ts.

Validation is wholly `schema`'s, so there is one definition of a valid file.
This module's own job is the mapping a schema cannot express: hex strings to
`Color`, row strings to palette indices, and the §7.7 default pivot.
"""

from __future__ import annotations

from dataclasses import replace
from typing import Any, Sequence, Tuple

from .. import _json_read as jr
from ..result import Result
from . import schema
from .palette import PaletteEntryDoc, palette_entry_from
from .types import Geometry, Palette, Part, Pivot, Size, Vec3
from .voxel_row import char_to_index


def parse_geometry(value: Any) -> Result:
    """A parsed JSON value -> Result[Geometry]. §11.8 phase 1 (JSON syntax) is
    the caller's; `parse_geometry_text` is the entry for text."""
    try:
        doc = schema.read(value)  # phase 2
        schema.check_cross_fields(doc)  # phase 3
        return Result.success(to_ast(doc))
    except jr.ReaderError as e:
        return e.to_result()


def parse_geometry_text(text: str) -> Result:
    return jr.parse_text(text, parse_geometry)


def to_ast(doc: schema.GeometryDoc) -> Geometry:
    colors = doc.palette.colors if doc.palette is not None else None
    palette = colors_to_palette(colors) if colors is not None else ()
    parts = tuple(_to_part(p) for p in doc.parts)
    return Geometry(palette, doc.palette.ref if doc.palette is not None else None, parts)


def colors_to_palette(entries: Sequence[PaletteEntryDoc]) -> Palette:
    """§7.4 entries -> the runtime palette, shared by geometry files, inline
    geometry and the manifest's default palette (§6.13)."""
    out = []
    for doc in entries:
        entry = palette_entry_from(doc)
        if entry is None:
            raise AssertionError(f"unreachable: reader accepted bad color {doc.color}")
        out.append(entry)
    return tuple(out)


def inline_part_to_ast(doc: schema.GeometryDocPart, name: str) -> Part:
    """SPEC §6.13: the runtime Part for geometry written INLINE in the
    manifest, named after the enclosing manifest part."""
    return _to_part(replace(doc, name=name))


def _to_part(part: schema.GeometryDocPart) -> Part:
    voxels = tuple(tuple(_to_row(row) for row in layer) for layer in part.voxels)
    return Part(part.name, part.size, _to_pivot(part.pivot, part.size), tuple(part.sockets), voxels, part.regions)


def _to_pivot(pivot, size: Size) -> Pivot:
    """SPEC §7.7: absent pivot is bottom-centre. `/ 2` is true division in
    Python 3, so a width-3 part gets 1.5 (hazard N1 cannot happen here)."""
    if pivot is not None:
        return pivot
    return Pivot(Vec3(size.w / 2, 0.0, size.d / 2), None)


def _to_row(row: str) -> Tuple[int, ...]:
    out = []
    for ch in row:
        index = char_to_index(ch)
        if index is None:
            raise AssertionError(f"unreachable: reader accepted bad cell '{ch}'")
        out.append(index)
    return tuple(out)
