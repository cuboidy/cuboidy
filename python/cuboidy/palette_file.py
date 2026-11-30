"""SPEC §6.10: an external palette file, `{ "colors": [...] }`. Port of
ts/packages/core/src/palette-file.ts. The entry reader is the geometry
file's own, shared rather than restated."""

from __future__ import annotations

from typing import Any

from . import _json_read as jr
from .geometry import schema
from .geometry.palette import MAX_PALETTE
from .geometry.parse import colors_to_palette
from .result import WRONG_ARITY, Result


def parse_palette_file(value: Any) -> Result:
    """A parsed JSON value -> Result[Palette]."""
    try:
        at = ()
        f = jr.fields(value, at, "colors")
        colors_at = ("colors",)
        colors = jr.array_value(jr.required(f, "colors", at), colors_at)
        if len(colors) < 1 or len(colors) > MAX_PALETTE:
            raise jr.fail(WRONG_ARITY, f"expected 1..{MAX_PALETTE} colors, got {len(colors)}", colors_at)
        entries = [schema.read_palette_entry(e, colors_at + (i,)) for i, e in enumerate(colors)]
        return Result.success(colors_to_palette(entries))
    except jr.ReaderError as e:
        return e.to_result()


def parse_palette_file_text(text: str) -> Result:
    return jr.parse_text(text, parse_palette_file, "JSON parse")
