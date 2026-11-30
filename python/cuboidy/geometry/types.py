"""The decoded data model of a geometry file. Port of
ts/packages/core/src/geometry/types.ts (csharp/Cuboidy/Geometry/Types.cs).

The reader produces these; the resolver, the rig, the sampler and the mesher
only ever see this shape, whichever file or form a part was written in.
Small values are named tuples, so `x, y, z = v` and `v.x` are one type, as
the C# positional records are.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, NamedTuple, Optional, Tuple


class Vec3(NamedTuple):
    """The §4 triple."""

    x: float
    y: float
    z: float


class Color(NamedTuple):
    """0..255 per channel, as the file spells them."""

    r: int
    g: int
    b: int
    a: int


class Material(NamedTuple):
    """SPEC §7.4 surface response, glTF metal-rough names. Every field is
    required; the reader fills the defaults in from ONE place
    (`palette_entry_from`). `roughness` defaults to 1, not 0 (hazard T2)."""

    metallic: float
    roughness: float
    emissive: float


class PaletteEntry(NamedTuple):
    color: Color
    material: Material


# SPEC §7 `Palette` is a tuple of PaletteEntry.
Palette = Tuple[PaletteEntry, ...]


class Size(NamedTuple):
    w: int
    h: int
    d: int


class Pivot(NamedTuple):
    pos: Vec3
    rot: Optional[Vec3] = None


class Socket(NamedTuple):
    name: str
    pos: Vec3
    rot: Optional[Vec3] = None


@dataclass(frozen=True)
class Regions:
    """SPEC §7.13: a NAME for the whole part (`whole`), or a GRID -- `cells`
    has the shape of the part's voxels ([y][z], one character a cell) and each
    character is `.` or a key `keys` maps to a region name. Exactly one of
    `whole` and the pair is set. Nothing drawn reads it."""

    whole: Optional[str] = None
    keys: Optional[Dict[str, str]] = None
    cells: Optional[Tuple[Tuple[str, ...], ...]] = None


@dataclass(frozen=True)
class Part:
    """A §7.5 part. `voxels` is [y][z][x] palette indices, -1 for air; read it
    through `mesh.voxel_at`, which treats an absent cell as air (hazard A1)."""

    name: str
    size: Size
    pivot: Pivot
    sockets: Tuple[Socket, ...]
    voxels: Tuple[Tuple[Tuple[int, ...], ...], ...]
    regions: Optional[Regions] = field(default=None)


@dataclass(frozen=True)
class Geometry:
    """A geometry file, decoded. An EMPTY palette means the file declared none,
    or declared a §7.4 reference (`palette_ref`) the project layer has not
    resolved yet."""

    palette: Palette
    palette_ref: Optional[str]
    parts: Tuple[Part, ...]
