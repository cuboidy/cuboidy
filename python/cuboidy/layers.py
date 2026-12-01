"""Posing a model from several clips at once: a stack of LAYERS, the way a
game lays a one-shot action and a head turn over a walk.

Not part of the format -- SPEC §14 lists animation blending as out of scope --
but every consumer that plays more than one clip at a time does something
like this, and an agent checking a model against a game needs to pose it the
way the game will. Three ways a layer goes on, applied in list order over the
rest pose:

  base   the clip sampled at its time by §6.7's own rule (a looping clip
         wraps, a non-looping one holds), REPLACING the pose of every part the
         clip keys. Parts it does not key keep what was beneath.
  once   the same, but only while 0 <= time <= duration: a one-shot that has
         not begun, or has ended, puts nothing on. It never wraps, whatever the
         clip's `loop` says.
  add    the clip sampled as `base` samples it, COMPOSED onto what is beneath:
         rotation turned on top (q = q_beneath * q_layer, the layer's turn in
         the part's own frame), `pos` added, `scale` multiplied, and a part the
         layer hides is hidden. §6.5's values are already changes from the rest
         pose, so a clip authored for this is an ordinary clip.

A layer can be limited to some parts (`parts`), as a game plays a hand pose
on the hands alone. The result is the same `{part: Pose}` mapping
`CuboidyModel.pose` returns, so everything that takes a pose takes it.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Callable, Dict, Iterable, Mapping, Optional, Sequence, Tuple

from .animation import DEFAULT_POSE, InlineAnimation, Pose, sample_animation
from .geometry.types import Vec3
from .rig_transform import Quat, quat_from_euler_zxy_deg, quat_multiply

MODES = ("base", "once", "add")


@dataclass(frozen=True)
class Layer:
    clip: str
    time: float = 0.0
    mode: str = "base"
    # Only these parts take the layer; None is every part the clip keys.
    parts: Optional[Tuple[str, ...]] = None

    def __post_init__(self) -> None:
        if self.mode not in MODES:
            raise ValueError(f"layer mode must be one of {', '.join(MODES)}, got '{self.mode}'")
        if self.parts is not None and not isinstance(self.parts, tuple):
            object.__setattr__(self, "parts", tuple(self.parts))


def layered_pose(
    clips: Mapping[str, InlineAnimation],
    layers: Iterable[Layer],
    rest_visible: Optional[Callable[[str], bool]] = None,
) -> Dict[str, Pose]:
    """The stack applied over the rest pose. `clips` is `CuboidyModel.clips`
    and `rest_visible` its `rest_visible` (§6.2): where each track's `visible`
    starts, and what an `add` layer lays its change over. KeyError for a layer
    naming a clip that is not there; a caller that wants a stand-in resolves it
    first (see `cuboidy.profile`)."""
    rest = rest_visible if rest_visible is not None else (lambda _part: True)
    out: Dict[str, Pose] = {}
    for layer in layers:
        clip = clips.get(layer.clip)
        if clip is None:
            has = f" (has: {', '.join(clips)})" if clips else ""
            raise KeyError(f"no animation '{layer.clip}'{has}")
        if layer.mode == "once" and not (0.0 <= layer.time <= clip.duration):
            continue
        sampled = sample_animation(clip, layer.time, rest)
        for part, pose in sampled.items():
            if layer.parts is not None and part not in layer.parts:
                continue
            if layer.mode == "add":
                out[part] = add_pose(out.get(part, DEFAULT_POSE._replace(visible=rest(part))), pose)
            else:
                out[part] = pose
    return out


def add_pose(beneath: Pose, change: Pose) -> Pose:
    """`change` laid on `beneath`, as an `add` layer lays it."""
    q = quat_multiply(quat_from_euler_zxy_deg(beneath.rot), quat_from_euler_zxy_deg(change.rot))
    return Pose(
        euler_zxy_deg_from_quat(q),
        Vec3(beneath.pos[0] + change.pos[0], beneath.pos[1] + change.pos[1], beneath.pos[2] + change.pos[2]),
        Vec3(beneath.scale[0] * change.scale[0], beneath.scale[1] * change.scale[1],
             beneath.scale[2] * change.scale[2]),
        beneath.visible and change.visible,
    )


def euler_zxy_deg_from_quat(q: Quat) -> Vec3:
    """The inverse of `quat_from_euler_zxy_deg`: degrees, ZXY intrinsic, as
    three.js `Euler.setFromRotationMatrix(m, 'ZXY')` reads them."""
    x, y, z, w = q
    n = math.sqrt(x * x + y * y + z * z + w * w) or 1.0
    x, y, z, w = x / n, y / n, z / n, w / n
    m11 = 1 - 2 * (y * y + z * z)
    m12 = 2 * (x * y - z * w)
    m21 = 2 * (x * y + z * w)
    m22 = 1 - 2 * (x * x + z * z)
    m31 = 2 * (x * z - y * w)
    m32 = 2 * (y * z + x * w)
    m33 = 1 - 2 * (x * x + y * y)
    rx = math.asin(max(-1.0, min(1.0, m32)))
    if abs(m32) < 0.9999999:
        ry = math.atan2(-m31, m33)
        rz = math.atan2(-m12, m22)
    else:
        ry = 0.0
        rz = math.atan2(m21, m11)
    d = 180 / math.pi
    return Vec3(rx * d, ry * d, rz * d)


def layers_from_json(items: Sequence[Mapping]) -> Tuple[Layer, ...]:
    """`[{"clip": "walk", "time": 0.25, "mode": "base", "parts": [...]}, ...]`
    -> layers. `phase` (0..1 of the clip) may stand in for `time` once the
    clip's duration is known; see `resolve_phase`."""
    out = []
    for item in items:
        parts = item.get("parts")
        out.append(Layer(
            clip=item["clip"],
            time=float(item.get("time", 0.0)),
            mode=item.get("mode", "base"),
            parts=tuple(parts) if parts is not None else None,
        ))
    return tuple(out)
