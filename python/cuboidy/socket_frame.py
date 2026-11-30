"""SPEC §7.8 + §6.12: where a published socket IS, in world space. Port of
ts/packages/core/src/socket-frame.ts.

The join two packages meet at: a host offers a frame and a guest is placed
on it, so both sides must compute the same point.
"""

from __future__ import annotations

from typing import Dict, Mapping, Optional

from .animation import Pose
from .geometry.types import Part, Socket, Vec3
from .manifest import Manifest
from .project import ResolvedPart
from .rig_transform import (
    Frame,
    compose_scale,
    compute_world_transforms,
    local_point_to_world,
    pivot_rots_of,
    quat_from_euler_zxy_deg,
    quat_multiply,
    quat_rotate_vec3,
)


def compose_frames(parent: Frame, child: Frame) -> Frame:
    """parent o child: the child frame carried into the parent's."""
    off = quat_rotate_vec3(parent.quat, child.pos)
    return Frame(
        Vec3(parent.pos[0] + off[0], parent.pos[1] + off[1], parent.pos[2] + off[2]),
        quat_multiply(parent.quat, child.quat),
    )


def frame_of(socket: Socket, part: Part, world: Frame, scale: Optional[Vec3]) -> Frame:
    """A socket is a point in the part's local space, so it goes through the
    same mapping a voxel corner does -- scale included, so a socket on a
    lengthened arm stays at its tip. The frame carries position and
    orientation only; the guest is not resized."""
    pos = local_point_to_world(socket.pos, part.pivot.pos, scale, world)
    rot = socket.rot if socket.rot is not None else Vec3(0.0, 0.0, 0.0)
    return Frame(pos, quat_multiply(world.quat, quat_from_euler_zxy_deg(rot)))


def socket_frame_on(part: Part, world: Frame, socket_name: str, scale: Optional[Vec3] = None) -> Optional[Frame]:
    """The frame of one socket declared on one part, given that part's world
    transform and its TOTAL scale. None when the part declares no such socket."""
    for s in part.sockets:
        if s.name == socket_name:
            return frame_of(s, part, world, scale)
    return None


def world_transforms_for(
    manifest: Manifest, parts: Mapping[str, ResolvedPart], poses: Optional[Mapping[str, Pose]] = None
) -> Dict[str, Frame]:
    """Rest-or-posed world transforms for a resolved model."""
    return compute_world_transforms(
        manifest.parts, pivot_rots_of((k, v.part) for k, v in parts.items()), poses
    )


def _scale_of(manifest: Manifest, poses: Optional[Mapping[str, Pose]], part: str) -> Optional[Vec3]:
    pose = poses.get(part) if poses is not None else None
    anim = pose.scale if pose is not None else None
    rest = next((mp.scale for mp in manifest.parts if mp.name == part), None)
    return compose_scale(rest, anim)


def published_socket_frame(
    manifest: Manifest,
    parts: Mapping[str, ResolvedPart],
    published_name: str,
    poses: Optional[Mapping[str, Pose]] = None,
) -> Optional[Frame]:
    """The frame a model offers under a PUBLISHED name (§6.12). None when the
    model does not publish it or what it publishes does not resolve."""
    target = manifest.sockets.get(published_name)
    if target is None:
        return None
    resolved = parts.get(target.part)
    if resolved is None:
        return None
    world = world_transforms_for(manifest, parts, poses).get(target.part)
    if world is None:
        return None
    return socket_frame_on(resolved.part, world, target.socket, _scale_of(manifest, poses, target.part))


def published_socket_frames(
    manifest: Manifest, parts: Mapping[str, ResolvedPart], poses: Optional[Mapping[str, Pose]] = None
) -> Dict[str, Frame]:
    """Every frame the model publishes, keyed by published name, with the rig
    computed once. Names that do not resolve are absent."""
    if not manifest.sockets:
        return {}
    world = world_transforms_for(manifest, parts, poses)
    out: Dict[str, Frame] = {}
    for name, target in manifest.sockets.items():
        resolved = parts.get(target.part)
        if resolved is None:
            continue
        wt = world.get(target.part)
        if wt is None:
            continue
        frame = socket_frame_on(resolved.part, wt, target.socket, _scale_of(manifest, poses, target.part))
        if frame is not None:
            out[name] = frame
    return out
