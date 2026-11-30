"""SPEC §7.4: the colour codec, shared by a geometry file's own palette and an
external palette file (§6.10). Port of the reading half of
ts/packages/core/src/geometry/palette.ts.
"""

from __future__ import annotations

import re
from typing import NamedTuple, Optional

from .types import Color, Material, PaletteEntry

MAX_PALETTE = 64

# The material an entry has when it says nothing: a plain matte dielectric.
# `roughness` is 1 (hazard T2); nothing reaches a Material except through
# `palette_entry_from`.
MATTE = Material(0.0, 1.0, 0.0)

_HEX = re.compile(r"#([0-9a-fA-F]+)")


def parse_hex_color(s: object) -> Optional[Color]:
    """None for anything that is not #RGB / #RGBA / #RRGGBB / #RRGGBBAA."""
    if not isinstance(s, str):
        return None
    m = _HEX.fullmatch(s)
    if m is None:
        return None
    h = m.group(1)
    if len(h) == 3:
        return Color(int(h[0] * 2, 16), int(h[1] * 2, 16), int(h[2] * 2, 16), 255)
    if len(h) == 4:
        return Color(int(h[0] * 2, 16), int(h[1] * 2, 16), int(h[2] * 2, 16), int(h[3] * 2, 16))
    if len(h) == 6:
        return Color(int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), 255)
    if len(h) == 8:
        return Color(int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), int(h[6:8], 16))
    return None


class PaletteEntryDoc(NamedTuple):
    """A palette entry as a FILE spells it, before defaults: the bare string
    form is this with all three material fields None."""

    color: str
    metallic: Optional[float] = None
    roughness: Optional[float] = None
    emissive: Optional[float] = None


def palette_entry_from(doc: PaletteEntryDoc) -> Optional[PaletteEntry]:
    """A validated entry -> the runtime shape. The single place the §7.4
    material defaults are applied. None only for a malformed colour."""
    color = parse_hex_color(doc.color)
    if color is None:
        return None
    return PaletteEntry(
        color,
        Material(
            MATTE.metallic if doc.metallic is None else doc.metallic,
            MATTE.roughness if doc.roughness is None else doc.roughness,
            MATTE.emissive if doc.emissive is None else doc.emissive,
        ),
    )
