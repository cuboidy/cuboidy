"""SPEC §6.14 open boundaries: the planes of a package's (or a part's) bounds
that another package sits against, whose faces are a seam and are not baked.
Port of ts/packages/core/src/open-boundary.ts.

The test is EXACT, with no epsilon: a face is dropped only when all four
corners have the plane's coordinate. That holds because the plane comes from
`bounds_of`, which places a box corner through the very
`local_point_to_world` a face corner goes through -- same arithmetic, same
double.
"""

from __future__ import annotations

import math
from typing import Dict, Iterable, List, Mapping, NamedTuple, Optional, Sequence, Tuple

from .geometry.types import Part, Vec3
from .manifest import BOUNDARY_FACES, Manifest
from .rig_transform import Bounds, Frame, local_point_to_world


class OpenPlane(NamedTuple):
    face: str  # the declaration, `+x` ... `-z`
    axis: int
    positive: bool
    at: float


class RestPlacement(NamedTuple):
    """A part at rest: its shape, where the rig puts it, its total scale."""

    part: Part
    transform: Frame
    scale: Optional[Vec3]


def boundary_axis(face: str) -> int:
    return BOUNDARY_FACES.index(face) // 2


def boundary_is_positive(face: str) -> bool:
    return BOUNDARY_FACES.index(face) % 2 == 0


def bounds_of(placements: Iterable[RestPlacement]) -> Bounds:
    """The package-space box of parts at rest, over each part's declared size."""
    lo = [math.inf] * 3
    hi = [-math.inf] * 3
    for placement in placements:
        part = placement.part
        for cx in (0, part.size.w):
            for cy in (0, part.size.h):
                for cz in (0, part.size.d):
                    w = local_point_to_world(Vec3(cx, cy, cz), part.pivot.pos, placement.scale, placement.transform)
                    for i in range(3):
                        if w[i] < lo[i]:
                            lo[i] = w[i]
                        if w[i] > hi[i]:
                            hi[i] = w[i]
    return Bounds(Vec3(*lo), Vec3(*hi))


def _planes_from(faces: Sequence[str], bounds: Bounds) -> List[OpenPlane]:
    out = []
    for face in faces:
        axis = boundary_axis(face)
        positive = boundary_is_positive(face)
        out.append(OpenPlane(face, axis, positive, bounds.max[axis] if positive else bounds.min[axis]))
    return out


def open_planes_for(manifest: Manifest, placements: Mapping[str, RestPlacement]) -> Dict[str, List[OpenPlane]]:
    """Which planes apply to which part, in package coordinates, at rest. A
    manifest-level plane is of the WHOLE package's bounds and applies to every
    part; a part-level one is of that part's own bounds. A part absent from
    `placements` (no shape) takes part in neither."""
    shared = _planes_from(manifest.open_boundaries, bounds_of(placements.values())) if manifest.open_boundaries else []
    out: Dict[str, List[OpenPlane]] = {}
    for mp in manifest.parts:
        placement = placements.get(mp.name)
        if placement is None:
            continue
        own = _planes_from(mp.open_boundaries, bounds_of([placement])) if mp.open_boundaries else []
        if not shared and not own:
            continue
        out[mp.name] = shared + own
    return out


def face_on_open_plane(planes: Sequence[OpenPlane], corners: Sequence[Vec3], normal: Vec3) -> bool:
    """Does this face lie on an open plane? Corners and normal in PACKAGE
    space. The normal must point OUT through the plane and all four corners
    must sit exactly on it."""
    for plane in planes:
        toward = normal[plane.axis]
        outward = toward > 0 if plane.positive else toward < 0
        if not outward:
            continue
        if all(c[plane.axis] == plane.at for c in corners):
            return True
    return False
