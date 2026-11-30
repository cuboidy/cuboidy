"""The named viewpoints and the orthographic projection. Port of
ts/packages/core/src/render/camera.ts, so a render here is seen from the
same angles `cuboidy-snap` draws.

Azimuth turns about +Y starting from the front (the model faces -Z, §4, so
the camera sits on -Z at az 0); elevation tilts up from the horizon.
"""

from __future__ import annotations

import math
import re
from typing import Dict, List, NamedTuple, Sequence, Tuple, Union

Vec = Tuple[float, float, float]


class Angle(NamedTuple):
    id: str
    label: str  # baked into the render (upper-case ASCII)
    az: float  # azimuth, degrees
    el: float  # elevation, degrees


STANDARD_IDS = ("fr-up", "fl-up", "br-up", "bl-up", "front", "side", "top")
CARDINAL_IDS = ("front", "back", "side", "left", "top", "bottom")
CORNER_IDS = ("fr-up", "fl-up", "br-up", "bl-up")
UNDER_IDS = ("fr-dn", "fl-dn", "br-dn", "bl-dn")

_EL = 30  # three-quarter elevation

ANGLES: Dict[str, Angle] = {
    "front": Angle("front", "FRONT", 0, 0),
    "back": Angle("back", "BACK", 180, 0),
    "side": Angle("side", "SIDE-R", 90, 0),
    "left": Angle("left", "SIDE-L", 270, 0),
    "top": Angle("top", "TOP", 0, 90),
    "bottom": Angle("bottom", "BOTTOM", 0, -90),
    "fr-up": Angle("fr-up", "FR-UP", 45, _EL),
    "fl-up": Angle("fl-up", "FL-UP", 315, _EL),
    "br-up": Angle("br-up", "BR-UP", 135, _EL),
    "bl-up": Angle("bl-up", "BL-UP", 225, _EL),
    "fr-dn": Angle("fr-dn", "FR-DN", 45, -_EL),
    "fl-dn": Angle("fl-dn", "FL-DN", 315, -_EL),
    "br-dn": Angle("br-dn", "BR-DN", 135, -_EL),
    "bl-dn": Angle("bl-dn", "BL-DN", 225, -_EL),
}

_GROUPS = {
    "standard": STANDARD_IDS,
    "cardinal": CARDINAL_IDS,
    "corners": CORNER_IDS,
    "unders": UNDER_IDS,
    "all": tuple(ANGLES),
}

_CUSTOM = re.compile(r"az(-?\d+(?:\.\d+)?)el(-?\d+(?:\.\d+)?)", re.IGNORECASE)


def _num(s: str) -> Union[int, float]:
    v = float(s)
    return int(v) if v.is_integer() else v


def _custom_angle(spec: str):
    m = _CUSTOM.fullmatch(spec)
    if m is None:
        return None
    az, el = _num(m.group(1)), _num(m.group(2))
    if el < -90 or el > 90:
        return None
    return Angle(f"az{az}el{el}", "CUSTOM", az, el)


def resolve_angles(spec: Union[str, Sequence[Union[str, Angle]]]) -> List[Angle]:
    """`standard`, `front,side`, `az45el-30` ... -> the angles, deduped in
    order. Raises ValueError for a name it does not know."""
    items = spec.split(",") if isinstance(spec, str) else list(spec)
    picked: List[Angle] = []
    for raw in items:
        if isinstance(raw, Angle):
            picked.append(raw)
            continue
        t = raw.strip()
        if t == "":
            continue
        if t in _GROUPS:
            picked.extend(ANGLES[i] for i in _GROUPS[t])
        elif t in ANGLES:
            picked.append(ANGLES[t])
        else:
            custom = _custom_angle(t)
            if custom is None:
                raise ValueError(
                    f'unknown angle "{t}" (choices: {", ".join(ANGLES)}; groups: {", ".join(_GROUPS)}; '
                    "or a custom view like az45el-30, elevation -90..90)"
                )
            picked.append(custom)
    if not picked:
        raise ValueError("no angles selected")
    seen = set()
    out = []
    for a in picked:
        if a.id in seen:
            continue
        seen.add(a.id)
        out.append(a)
    return out


def camera_dir(angle: Angle) -> Vec:
    """Unit vector from the model toward the camera."""
    az = (angle.az * math.pi) / 180
    el = (angle.el * math.pi) / 180
    return (math.sin(az) * math.cos(el), math.sin(el), -math.cos(az) * math.cos(el))


def _dot(a: Vec, b: Vec) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _cross(a: Vec, b: Vec) -> Vec:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _normalize(a: Vec) -> Vec:
    n = math.sqrt(_dot(a, a))
    return (0.0, 0.0, 0.0) if n == 0 else (a[0] / n, a[1] / n, a[2] / n)


class Projector:
    """Orthographic: `project(p)` -> (screen right, screen up, depth), in world
    units, depth smaller = nearer."""

    def __init__(self, angle: Angle, center: Vec):
        cam = camera_dir(angle)
        self.view_dir: Vec = (-cam[0], -cam[1], -cam[2])
        if abs(_dot(self.view_dir, (0.0, 1.0, 0.0))) > 0.999:
            self.right: Vec = (1.0, 0.0, 0.0)
            self.up: Vec = (0.0, 0.0, -1.0) if cam[1] > 0 else (0.0, 0.0, 1.0)
        else:
            self.right = _normalize(_cross((0.0, 1.0, 0.0), self.view_dir))
            self.up = _normalize(_cross(self.view_dir, self.right))
        self.center = center

    def project(self, p: Vec) -> Vec:
        rel = (p[0] - self.center[0], p[1] - self.center[1], p[2] - self.center[2])
        return (_dot(rel, self.right), _dot(rel, self.up), _dot(rel, self.view_dir))
