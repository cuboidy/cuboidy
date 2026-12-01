"""Greedy meshing, as an OPTIONAL step applied to `build_mesh`'s output. Port
of ts/packages/core/src/mesh-merge.ts.

`build_mesh` is unchanged: one quad per exposed voxel side, the unit-face form
the parity data and anything counting or comparing faces reads. SPEC §7.4
compares meshes by the SURFACE they cover, so a merged mesh is the same mesh
with fewer quads; this need not merge exactly as the reference does, only
cover the same cells.

Merged: OPAQUE faces in one plane, facing one way, of one colour, alpha and
material -- and of one cell tag when `tag_of` is given. Translucent faces
pass through one per side, since §7.4 sorts them back to front per face.
"""

from __future__ import annotations

import math
from typing import Callable, Dict, List, Optional, Tuple

from .mesh import MeshData, MeshGroup

# A part is at most 1024 voxels on a side (§7.6): a face's lower corner packs
# into one int exactly.
_SPAN = 2048
_OTHER = ((1, 2), (0, 2), (0, 1))


def merge_faces(mesh: MeshData, tag_of: Optional[Callable[[int, int, int], int]] = None) -> MeshData:
    """`tag_of(x, y, z)` gives a number per CELL of the part's grid; faces merge
    only within cells of one number. A face's cell is the voxel half a voxel
    behind its middle."""
    positions: List[float] = []
    normals: List[float] = []
    colors: List[float] = []
    alphas: List[float] = []
    indices: List[int] = []
    groups: List[MeshGroup] = []
    opaque_index_count = 0
    count = [0]
    pos, nor, col, alp = mesh.positions, mesh.normals, mesh.colors, mesh.alphas

    def emit(corners, normal, rgb, alpha):
        for c in corners:
            positions.extend(c)
            normals.extend(normal)
            colors.extend(rgb)
            alphas.append(alpha)
        v = count[0]
        indices.extend((v, v + 1, v + 2, v, v + 2, v + 3))
        count[0] = v + 4

    for group in mesh.groups:
        start = len(indices)
        translucent = mesh.materials[group.material].translucent
        quads = [mesh.indices[i] for i in range(group.start, group.start + group.count, 6)]
        if translucent:
            for v in quads:
                emit([tuple(pos[(v + c) * 3:(v + c) * 3 + 3]) for c in range(4)], tuple(nor[v * 3:v * 3 + 3]),
                     tuple(col[v * 3:v * 3 + 3]), alp[v])
        else:
            sets: Dict[tuple, dict] = {}
            for v in quads:
                normal = tuple(nor[v * 3:v * 3 + 3])
                axis = max(range(3), key=lambda a: abs(normal[a]))
                u, w = _OTHER[axis]
                corners = [pos[(v + c) * 3:(v + c) * 3 + 3] for c in range(4)]
                rgb = tuple(col[v * 3:v * 3 + 3])
                tag = 0
                if tag_of is not None:
                    mid = [sum(c[a] for c in corners) / 4 - normal[a] * 0.5 for a in range(3)]
                    tag = tag_of(math.floor(mid[0]), math.floor(mid[1]), math.floor(mid[2]))
                plane = corners[0][axis]
                key = (axis, normal[axis], plane, rgb, alp[v], tag)
                s = sets.get(key)
                if s is None:
                    s = {"axis": axis, "u": u, "w": w, "plane": plane, "normal": normal, "rgb": rgb,
                         "alpha": alp[v], "cells": {}}
                    sets[key] = s
                cu = int(min(c[u] for c in corners))
                cw = int(min(c[w] for c in corners))
                s["cells"][cu * _SPAN + cw] = None  # insertion-ordered set
            for s in sets.values():
                for rect in _greedy(s["cells"]):
                    emit(_rect_corners(s, rect), s["normal"], s["rgb"], s["alpha"])
        groups.append(MeshGroup(start, len(indices) - start, group.material))
        if not translucent:
            opaque_index_count = len(indices)

    return MeshData(positions, normals, colors, alphas, indices, count[0] > 65535, opaque_index_count,
                    mesh.materials, groups)


def _greedy(cells) -> List[Tuple[int, int, int, int]]:
    """The lowest row first, each rectangle as wide as the row runs and then
    as tall as every cell under it allows."""
    left = set(cells)
    out = []
    for key in sorted(cells, key=lambda k: (k % _SPAN, k)):
        if key not in left:
            continue
        u, w = divmod(key, _SPAN)
        du = 1
        while (u + du) * _SPAN + w in left:
            du += 1
        dw = 1
        while all((u + i) * _SPAN + w + dw in left for i in range(du)):
            dw += 1
        for i in range(du):
            for j in range(dw):
                left.discard((u + i) * _SPAN + w + j)
        out.append((u, w, du, dw))
    return out


def _rect_corners(s, rect):
    """Counter-clockwise seen from the side the normal points to (§7.4)."""
    u, w, du, dw = rect

    def at(a, b):
        p = [0.0, 0.0, 0.0]
        p[s["axis"]] = s["plane"]
        p[s["u"]] = float(a)
        p[s["w"]] = float(b)
        return tuple(p)

    ring = [at(u, w), at(u + du, w), at(u + du, w + dw), at(u, w + dw)]
    e1 = [ring[1][i] - ring[0][i] for i in range(3)]
    e2 = [ring[2][i] - ring[0][i] for i in range(3)]
    cross = (e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0])
    n = s["normal"]
    facing = cross[0] * n[0] + cross[1] * n[1] + cross[2] * n[2] > 0
    return ring if facing else [ring[0], ring[3], ring[2], ring[1]]
