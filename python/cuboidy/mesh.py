"""Engine-agnostic mesh data for one part. Port of ts/packages/core/src/mesh.ts.

Colours are sRGB in 0..1 (§7.4). Only the SET of faces is normative (§7.4):
the y -> z -> x walk, the face order and the triangulation below are one valid
choice. This mesher does not merge faces, which the cross-implementation
check (`cuboidy-query --mesh`) requires; merge above `build_mesh`, not in it.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import cmp_to_key
from typing import Dict, List, NamedTuple, Optional, Sequence, Tuple

from .geometry.palette import MATTE
from .geometry.types import Material, Palette, Part, Vec3
from .geometry.voxel_row import AIR
from .open_boundary import OpenPlane, face_on_open_plane
from .rig_transform import Frame, local_point_to_world, quat_rotate_vec3


class MeshMaterial(NamedTuple):
    """A §7.4 material plus whether its faces need the blended pass. A tuple,
    so buckets are keyed by value (hazard S5: never by a formatted string)."""

    metallic: float
    roughness: float
    emissive: float
    translucent: bool

    @property
    def material(self) -> Material:
        return Material(self.metallic, self.roughness, self.emissive)


class MeshGroup(NamedTuple):
    """A contiguous index range and the material to draw it with."""

    start: int
    count: int
    material: int


@dataclass(frozen=True)
class MeshData:
    positions: List[float]
    normals: List[float]
    colors: List[float]
    # §7.4 opacity, 0..1, one per vertex.
    alphas: List[float]
    indices: List[int]
    use_32bit_indices: bool
    # Indices are OPAQUE FIRST: draw [0, opaque_index_count) writing depth,
    # then the rest blended, back to front.
    opaque_index_count: int
    # Distinct materials ordered by VALUE (§7.4): translucent last, then
    # metallic, roughness, emissive ascending -- never first-seen order.
    materials: List[MeshMaterial]
    groups: List[MeshGroup]


@dataclass(frozen=True)
class OpenBoundaryCull:
    """SPEC §6.14: the planes that apply to a part, and the rest placement
    that puts its local corners into package space."""

    planes: Sequence[OpenPlane]
    transform: Frame
    scale: Optional[Vec3]


_MATTE_OPAQUE = MeshMaterial(MATTE.metallic, MATTE.roughness, MATTE.emissive, False)


def compare_materials(a: MeshMaterial, b: MeshMaterial) -> int:
    """SPEC §7.4's order. Returns a SIGN (hazard N7)."""
    if a.translucent != b.translucent:
        return 1 if a.translucent else -1
    for x, y in ((a.metallic, b.metallic), (a.roughness, b.roughness), (a.emissive, b.emissive)):
        if x < y:
            return -1
        if x > y:
            return 1
    return 0


# (normal, neighbour offset, four corners CCW seen from outside). Face order
# +X, -X, +Y, -Y, +Z, -Z; a quad is triangulated (0,1,2) + (0,2,3).
FACES: Tuple[Tuple[Tuple[int, int, int], Tuple[Tuple[int, int, int], ...]], ...] = (
    ((1, 0, 0), ((1, 0, 0), (1, 1, 0), (1, 1, 1), (1, 0, 1))),
    ((-1, 0, 0), ((0, 0, 0), (0, 0, 1), (0, 1, 1), (0, 1, 0))),
    ((0, 1, 0), ((0, 1, 0), (0, 1, 1), (1, 1, 1), (1, 1, 0))),
    ((0, -1, 0), ((0, 0, 0), (1, 0, 0), (1, 0, 1), (0, 0, 1))),
    ((0, 0, 1), ((0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1))),
    ((0, 0, -1), ((0, 0, 0), (0, 1, 0), (1, 1, 0), (1, 0, 0))),
)


def voxel_at(part: Part, x: int, y: int, z: int) -> int:
    """A cell, or AIR when there is none -- outside the declared size OR past
    the end of the actual arrays (hazard A1: one answer for both)."""
    if x < 0 or y < 0 or z < 0:
        return AIR
    if x >= part.size.w or y >= part.size.h or z >= part.size.d:
        return AIR
    voxels = part.voxels
    if y >= len(voxels):
        return AIR
    layer = voxels[y]
    if z >= len(layer):
        return AIR
    row = layer[z]
    return AIR if x >= len(row) else row[x]


def build_mesh(part: Part, palette: Palette, open: Optional[OpenBoundaryCull] = None) -> MeshData:
    """§7.4 vertex data for one part, in PART-LOCAL space, against the part's
    OWN palette. A face is dropped when its neighbour hides it -- an opaque
    neighbour, or the very same palette index -- and, with `open`, when it
    lies on a §6.14 open plane. An index no palette defines is opaque magenta.
    """
    cull = open if open is not None and len(open.planes) > 0 else None
    pivot = part.pivot.pos
    n = len(palette)
    srgb = [(e.color.r / 255, e.color.g / 255, e.color.b / 255) for e in palette]
    alpha_of = [e.color.a / 255 for e in palette]
    opaque = [e.color.a == 255 for e in palette]
    material_of = [MeshMaterial(e.material.metallic, e.material.roughness, e.material.emissive, e.color.a < 255) for e in palette]

    def hidden_by(neighbour: int, own: int) -> bool:
        if neighbour == AIR:
            return False
        if neighbour == own:
            return True
        return neighbour < 0 or neighbour >= n or opaque[neighbour]

    positions: List[float] = []
    normals: List[float] = []
    colors: List[float] = []
    alphas: List[float] = []
    vert_count = 0
    buckets: Dict[MeshMaterial, List[int]] = {}

    w, h, d = part.size
    for y in range(h):
        for z in range(d):
            for x in range(w):
                idx = voxel_at(part, x, y, z)
                if idx == AIR:
                    continue
                known = 0 <= idx < n
                r, g, b = srgb[idx] if known else (1.0, 0.0, 1.0)
                a = alpha_of[idx] if known else 1.0
                into: Optional[List[int]] = None
                for normal, corners in FACES:
                    if hidden_by(voxel_at(part, x + normal[0], y + normal[1], z + normal[2]), idx):
                        continue
                    if cull is not None:
                        world_corners = [
                            local_point_to_world(Vec3(x + c[0], y + c[1], z + c[2]), pivot, cull.scale, cull.transform)
                            for c in corners
                        ]
                        if face_on_open_plane(
                            cull.planes, world_corners, quat_rotate_vec3(cull.transform.quat, Vec3(*normal))
                        ):
                            continue
                    if into is None:
                        # Bucketed on the first face that SURVIVES, so a
                        # fully enclosed voxel advertises no material.
                        key = material_of[idx] if known else _MATTE_OPAQUE
                        into = buckets.setdefault(key, [])
                    for c in corners:
                        positions.extend((x + c[0], y + c[1], z + c[2]))
                        normals.extend(normal)
                        colors.extend((r, g, b))
                        alphas.append(a)
                    v = vert_count
                    into.extend((v, v + 1, v + 2, v, v + 2, v + 3))
                    vert_count += 4

    ordered = sorted(buckets.items(), key=cmp_to_key(lambda p, q: compare_materials(p[0], q[0])))
    indices: List[int] = []
    materials: List[MeshMaterial] = []
    groups: List[MeshGroup] = []
    opaque_index_count = 0
    for material, idx_list in ordered:
        groups.append(MeshGroup(len(indices), len(idx_list), len(materials)))
        materials.append(material)
        indices.extend(idx_list)
        if not material.translucent:
            opaque_index_count = len(indices)

    return MeshData(
        [float(v) for v in positions],
        [float(v) for v in normals],
        colors,
        alphas,
        indices,
        vert_count > 65535,
        opaque_index_count,
        materials,
        groups,
    )
