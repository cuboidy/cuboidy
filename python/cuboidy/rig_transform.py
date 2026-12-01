"""SPEC §7.7 rig math: where a part sits and how it is turned. Port of
ts/packages/core/src/rig-transform.ts.

Rotations are Euler degrees, ZXY intrinsic (§4). Quaternions are (x, y, z, w),
the component order three.js and Godot use.
"""

from __future__ import annotations

import math
from typing import Dict, Iterable, Mapping, NamedTuple, Optional, Tuple

from .animation import Pose
from .forest import resolve_hierarchy
from .geometry.types import Part, Vec3


class Quat(NamedTuple):
    x: float
    y: float
    z: float
    w: float


QUAT_IDENTITY = Quat(0.0, 0.0, 0.0, 1.0)


class Frame(NamedTuple):
    """A rigid placement: a part's world transform, or a socket's frame. A
    part-local point v lands at `pos + rotate(quat, v - pivot.pos)`."""

    pos: Vec3
    quat: Quat


class Bounds(NamedTuple):
    min: Vec3
    max: Vec3


def quat_from_euler_zxy_deg(e: Vec3) -> Quat:
    """Euler degrees (ZXY intrinsic) -> quaternion; the closed form of
    q_z * q_x * q_y, equal to three.js `setFromEuler(..., 'ZXY')`."""
    hx = (e[0] * math.pi) / 360
    hy = (e[1] * math.pi) / 360
    hz = (e[2] * math.pi) / 360
    c1 = math.cos(hx)
    s1 = math.sin(hx)
    c2 = math.cos(hy)
    s2 = math.sin(hy)
    c3 = math.cos(hz)
    s3 = math.sin(hz)
    return Quat(
        s1 * c2 * c3 - c1 * s2 * s3,
        c1 * s2 * c3 + s1 * c2 * s3,
        c1 * c2 * s3 + s1 * s2 * c3,
        c1 * c2 * c3 - s1 * s2 * s3,
    )


def quat_multiply(a: Quat, b: Quat) -> Quat:
    """Hamilton product a * b: b applied first, then a."""
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return Quat(
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    )


def quat_rotate_vec3(q: Quat, v: Vec3) -> Vec3:
    """q v q^-1 by the t = 2(q_v x v) shortcut."""
    qx, qy, qz, qw = q
    vx, vy, vz = v
    tx = 2 * (qy * vz - qz * vy)
    ty = 2 * (qz * vx - qx * vz)
    tz = 2 * (qx * vy - qy * vx)
    return Vec3(
        vx + qw * tx + qy * tz - qz * ty,
        vy + qw * ty + qz * tx - qx * tz,
        vz + qw * tz + qx * ty - qy * tx,
    )


def compose_part_rotation(
    rotation: Optional[Vec3], pivot_rot: Optional[Vec3], anim_rot: Optional[Vec3] = None
) -> Quat:
    """SPEC §7.7: q_local = q_rotation * q_pivot * q_anim, absent = identity.
    The animation turns first, in the rest-local frame, so a keyframe
    `rot: [0, 0, 0]` always reproduces the rest pose."""
    q = QUAT_IDENTITY
    if rotation is not None:
        q = quat_from_euler_zxy_deg(rotation)
    if pivot_rot is not None:
        q = quat_multiply(q, quat_from_euler_zxy_deg(pivot_rot))
    if anim_rot is not None:
        q = quat_multiply(q, quat_from_euler_zxy_deg(anim_rot))
    return q


def compute_world_transforms(parts, pivot_rots: Mapping[str, Vec3], poses: Optional[Mapping[str, Pose]] = None) -> Dict[str, Frame]:
    """SPEC §7.7 down every parent chain, every part after its effective
    parent (the lenient `forest` policy: a parent naming nothing, itself, or a
    cycle makes the part a root):

      W.pos  = parent.pos + rotate(parent.quat, part.position + anim.pos)
      W.quat = parent.quat * (q_rotation * q_pivot * q_anim)

    `parts` are manifest parts; `poses` None is the rest pose -- one
    implementation of the hierarchy math for a still and a moving model.
    """
    by_name = {}
    for p in parts:
        by_name.setdefault(p.name, p)  # first part of a name wins
    hierarchy = resolve_hierarchy(parts, lambda p: p.name, lambda p: p.parent)

    world: Dict[str, Frame] = {}
    for name in hierarchy.order:
        mp = by_name[name]
        baseline = mp.position if mp.position is not None else Vec3(0.0, 0.0, 0.0)
        pose = poses.get(name) if poses is not None else None
        if pose is not None:
            # §6.5: `pos` is a DELTA on `position`, in the parent's frame.
            local = Vec3(baseline[0] + pose.pos[0], baseline[1] + pose.pos[1], baseline[2] + pose.pos[2])
        else:
            local = baseline
        local_q = compose_part_rotation(mp.rotation, pivot_rots.get(name), pose.rot if pose is not None else None)
        parent_name = hierarchy.parent_of.get(name)
        parent = world.get(parent_name) if parent_name is not None else None
        if parent is None:
            world[name] = Frame(local, local_q)
            continue
        off = quat_rotate_vec3(parent.quat, local)
        world[name] = Frame(
            Vec3(parent.pos[0] + off[0], parent.pos[1] + off[1], parent.pos[2] + off[2]),
            quat_multiply(parent.quat, local_q),
        )
    return world


def compute_rest_world_transforms(parts, pivot_rots: Mapping[str, Vec3]) -> Dict[str, Frame]:
    return compute_world_transforms(parts, pivot_rots)


def compose_scale(rest: Optional[Vec3], anim: Optional[Vec3]) -> Optional[Vec3]:
    """SPEC §6.2 x §6.5: one operator reached twice, so the total is the
    per-axis product. None on both sides stays None."""
    if rest is None:
        return anim
    if anim is None:
        return rest
    return Vec3(rest[0] * anim[0], rest[1] * anim[1], rest[2] * anim[2])


def local_point_to_world(local: Vec3, pivot: Vec3, scale: Optional[Vec3], world: Frame) -> Vec3:
    """SPEC §7.7 / §6.5: `world.pos + world.quat * ((v - pivot) * scale)`.
    Scale acts about the pivot and does NOT reach the children, which is why it
    is applied here, per part, rather than folded into the frame."""
    if scale is None:
        sx = sy = sz = 1.0
    else:
        sx, sy, sz = scale
    r = quat_rotate_vec3(
        world.quat, Vec3((local[0] - pivot[0]) * sx, (local[1] - pivot[1]) * sy, (local[2] - pivot[2]) * sz)
    )
    return Vec3(world.pos[0] + r[0], world.pos[1] + r[1], world.pos[2] + r[2])


def face_normal_to_world(normal: Vec3, scale: Optional[Vec3], world: Frame) -> Vec3:
    """A voxel face's outward normal in world space, under the part's total
    scale. A face normal is axis-aligned, so the inverse-transpose of a
    diagonal scale only ever flips it: a negative factor mirrors the part
    along that axis (SPEC §6.5) and turns the faces normal to that axis inside
    out, so their normals turn round with them. A factor of 0 leaves the normal
    as it is -- the face has no area, and nothing draws it."""
    if scale is None:
        return quat_rotate_vec3(world.quat, Vec3(*normal))
    return quat_rotate_vec3(
        world.quat,
        Vec3(
            -normal[0] if scale[0] < 0 else normal[0],
            -normal[1] if scale[1] < 0 else normal[1],
            -normal[2] if scale[2] < 0 else normal[2],
        ),
    )


def scale_mirrors(scale: Optional[Vec3]) -> bool:
    """Whether the total scale mirrors the part: an odd number of negative
    factors. Corners placed through `local_point_to_world` then run the other
    way round, so a face listed counter-clockwise seen from outside (§7.4)
    comes out clockwise, and a consumer that keeps winding reverses them."""
    if scale is None:
        return False
    return sum(1 for f in scale if f < 0) % 2 == 1


def pivot_rots_of(parts: Iterable[Tuple[str, Part]]) -> Dict[str, Vec3]:
    """The geometry-side `pivot.rot` map, keyed by the RIG's name for each
    part (§6.13 renaming can make it differ from `part.name`)."""
    return {name: part.pivot.rot for name, part in parts if part.pivot.rot is not None}


def parts_world_bounds(
    parts: Iterable[Tuple[str, Part]], transforms: Mapping[str, Frame], seed: Optional[Bounds] = None
) -> Bounds:
    """One AABB over every part's eight world-space box corners. A part with
    no transform falls back to an origin-anchored identity."""
    if seed is not None:
        lo = list(seed.min)
        hi = list(seed.max)
    else:
        lo = [math.inf] * 3
        hi = [-math.inf] * 3
    fallback = Frame(Vec3(0.0, 0.0, 0.0), QUAT_IDENTITY)
    for name, part in parts:
        wt = transforms.get(name, fallback)
        px, py, pz = part.pivot.pos
        for cx in (0, part.size.w):
            for cy in (0, part.size.h):
                for cz in (0, part.size.d):
                    r = quat_rotate_vec3(wt.quat, Vec3(cx - px, cy - py, cz - pz))
                    w = (wt.pos[0] + r[0], wt.pos[1] + r[1], wt.pos[2] + r[2])
                    for i in range(3):
                        if w[i] < lo[i]:
                            lo[i] = w[i]
                        if w[i] > hi[i]:
                            hi[i] = w[i]
    return Bounds(Vec3(*lo), Vec3(*hi))
