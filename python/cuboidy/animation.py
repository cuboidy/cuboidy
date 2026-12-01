"""SPEC §6.3-6.8: animations -- the schema the manifest reader shares, and the
renderer-agnostic sampler. Port of ts/packages/core/src/animation.ts (the C#
port splits it into Animation.cs and AnimationSampler.cs).

Poses come out in the SPEC's native units: rot = Euler degrees, ZXY intrinsic
(§4); pos = a voxel-unit delta; scale = a per-axis multiplier. The sampler
never touches quaternions -- that is the rig's job.

Maps keep DOCUMENT ORDER. Python dicts keep insertion order and `json.loads`
inserts in document order, last value winning for a repeated key, which is
what `JSON.parse` does too (hazards C1-C3).
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Mapping, NamedTuple, Optional, Tuple

from . import _json_read as jr
from .easing import DEFAULT_EASING, EASING_NAMES, apply_easing
from .extensions import read_extensions
from .geometry.types import Vec3
from .identifier import is_identifier
from .result import INVALID_VALUE, UNKNOWN, Result


@dataclass(frozen=True)
class EaseMap:
    """SPEC §6.5: each entry names the curve of the OUTGOING segment for that
    attribute alone; absent means linear. Not carried over."""

    rot: Optional[str] = None
    pos: Optional[str] = None
    scale: Optional[str] = None


@dataclass(frozen=True)
class Keyframe:
    """SPEC §6.5: every value field optional -- an omitted one inherits from
    the previous keyframe when the track is sampled; `ease` is exempt."""

    rot: Optional[Vec3] = None
    pos: Optional[Vec3] = None
    scale: Optional[Vec3] = None
    visible: Optional[bool] = None
    ease: Optional[EaseMap] = None


@dataclass(frozen=True)
class AnimationTrack:
    """SPEC §6.6: a part's keyframes by decimal-string time key, AS WRITTEN and
    in document order."""

    keys: Mapping[str, Keyframe]


@dataclass(frozen=True)
class InlineAnimation:
    duration: float
    loop: bool
    parts: Mapping[str, AnimationTrack]
    # §6.16: a consumer's own data about this clip, inline or in its own
    # file. Not on a track or a keyframe.
    extensions: Optional[Mapping[str, Any]] = None


@dataclass(frozen=True)
class Animation:
    """SPEC §6.3: an inline object or a §8 reference to a clip file. Exactly
    one of the two is set."""

    inline: Optional[InlineAnimation] = None
    ref: Optional[str] = None

    @property
    def is_inline(self) -> bool:
        return self.inline is not None


# SPEC §6.6: the point is REQUIRED -- "1.0", never "1".
TIME_KEY_RE = re.compile(r"[0-9]+\.[0-9]+")


# ----- schema ---------------------------------------------------------------


def read_animations(e: Any, at: Tuple[Any, ...]) -> Dict[str, Animation]:
    """SPEC §5 / §6.3: animation names obey the identifier rule."""
    return _read_identifier_map(e, at, read_animation)


def read_animation(e: Any, at: Tuple[Any, ...]) -> Animation:
    if isinstance(e, dict):
        return Animation(inline=read_inline_animation(e, at))
    return Animation(ref=jr.ref_path_value(e, at, ".json"))


def read_inline_animation(e: Any, at: Tuple[Any, ...]) -> InlineAnimation:
    f = jr.fields(e, at, "duration", "loop", "parts", "extensions")
    duration = jr.number(jr.required(f, "duration", at), at + ("duration",))
    loop = jr.boolean(jr.required(f, "loop", at), at + ("loop",))
    # §6.4: the keys of `parts` are PART names, so identifiers.
    parts = _read_identifier_map(jr.required(f, "parts", at), at + ("parts",), _read_track)
    extensions = read_extensions(f["extensions"], at + ("extensions",)) if "extensions" in f else None
    animation = InlineAnimation(duration, loop, parts, extensions)
    _check_animation(animation, at)
    return animation


def _read_track(e: Any, at: Tuple[Any, ...]) -> AnimationTrack:
    jr.object_value(e, at)
    return AnimationTrack({k: _read_keyframe(v, at + (k,)) for k, v in e.items()})


def _read_keyframe(e: Any, at: Tuple[Any, ...]) -> Keyframe:
    f = jr.fields(e, at, "rot", "pos", "scale", "visible", "ease")
    return Keyframe(
        jr.vec3_value(f["rot"], at + ("rot",)) if "rot" in f else None,
        jr.vec3_value(f["pos"], at + ("pos",)) if "pos" in f else None,
        jr.vec3_value(f["scale"], at + ("scale",)) if "scale" in f else None,
        jr.boolean(f["visible"], at + ("visible",)) if "visible" in f else None,
        _read_ease_map(f["ease"], at + ("ease",)) if "ease" in f else None,
    )


def _read_ease_map(e: Any, at: Tuple[Any, ...]) -> EaseMap:
    f = jr.fields(e, at, "rot", "pos", "scale")
    return EaseMap(_preset(f, at, "rot"), _preset(f, at, "pos"), _preset(f, at, "scale"))


def _preset(f: Dict[str, Any], at: Tuple[Any, ...], key: str) -> Optional[str]:
    """§11.2: a STRING outside the closed set is `unknown`; a value of the
    wrong JSON type is `invalid-value`."""
    if key not in f:
        return None
    where = at + (key,)
    name = jr.string(f[key], where)
    if name not in EASING_NAMES:
        raise jr.fail(UNKNOWN, f'unknown easing preset "{name}"', where)
    return name


def _check_animation(animation: InlineAnimation, at: Tuple[Any, ...]) -> None:
    """SPEC §6.4 / §6.6: duration positive and covering every key; each track's
    keys decimal strings starting at 0.0 and strictly increasing."""
    d = animation.duration
    if math.isnan(d) or math.isinf(d) or d <= 0:
        raise jr.fail(INVALID_VALUE, "duration must be a positive number of seconds", at + ("duration",))
    for part, track in animation.parts.items():
        track_at = at + ("parts", part)
        previous = -math.inf
        first = True
        for key in track.keys:
            key_at = track_at + (key,)
            if TIME_KEY_RE.fullmatch(key) is None:
                raise jr.fail(
                    INVALID_VALUE,
                    f'time key "{key}" is not a decimal number string '
                    '(the point is required: "1.0", not "1")',
                    key_at,
                )
            t = float(key)
            if first and t != 0:
                raise jr.fail(INVALID_VALUE, f'first time key must be "0.0" (got "{key}")', key_at)
            if not first and t <= previous:
                raise jr.fail(
                    INVALID_VALUE, f'time keys must be strictly increasing ("{key}" after {previous!r})', key_at
                )
            if t > d:
                raise jr.fail(INVALID_VALUE, f'time key "{key}" exceeds duration {d!r}', key_at)
            first = False
            previous = t


def _read_identifier_map(e: Any, at: Tuple[Any, ...], read_value: Callable[[Any, Tuple[Any, ...]], Any]) -> Dict[str, Any]:
    jr.object_value(e, at)
    out: Dict[str, Any] = {}
    for key, value in e.items():
        entry_at = at + (key,)
        if not is_identifier(key):
            raise jr.fail(
                INVALID_VALUE,
                "map key must match the identifier regex "
                "(letters/digits/_/-, no leading digit or hyphen) and not be a reserved keyword",
                entry_at,
            )
        out[key] = read_value(value, entry_at)
    return out


def read_external_animation_text(text: str):
    """§6.3: an external clip file holds ONE inline-animation object, read by
    exactly the code an inline clip goes through. Result[InlineAnimation]."""

    def read(value: Any):
        try:
            return Result.success(read_inline_animation(value, ()))
        except jr.ReaderError as e:
            return e.to_result()

    return jr.parse_text(text, read, "JSON parse")


# ----- sampler --------------------------------------------------------------


class Pose(NamedTuple):
    """A part's whole pose at one instant, carryover and interpolation applied."""

    rot: Vec3
    pos: Vec3
    scale: Vec3
    visible: bool


# SPEC §6.5 first-keyframe defaults.
DEFAULT_POSE = Pose(Vec3(0.0, 0.0, 0.0), Vec3(0.0, 0.0, 0.0), Vec3(1.0, 1.0, 1.0), True)


class _ResolvedKey(NamedTuple):
    t: float
    pose: Pose
    ease_rot: str
    ease_pos: str
    ease_scale: str


def _resolve_track(track: AnimationTrack, rest_visible: bool = True) -> List[_ResolvedKey]:
    """§6.5 carryover + §6.6 order: time keys to numbers (non-numeric dropped
    defensively), sorted ascending -- `sorted` is stable, as
    `Array.prototype.sort` is -- then each key's omitted VALUE fields filled
    from the previous one. `ease` is exempt."""
    timed = []
    for key, frame in track.keys.items():
        try:
            t = float(key)
        except ValueError:
            continue
        if math.isnan(t) or math.isinf(t):
            continue
        timed.append((t, frame))
    timed.sort(key=lambda e: e[0])

    out: List[_ResolvedKey] = []
    # `visible` starts from the part's §6.2 rest visibility (§6.5).
    previous = DEFAULT_POSE._replace(visible=rest_visible)
    for t, kf in timed:
        pose = Pose(
            previous.rot if kf.rot is None else kf.rot,
            previous.pos if kf.pos is None else kf.pos,
            previous.scale if kf.scale is None else kf.scale,
            previous.visible if kf.visible is None else kf.visible,
        )
        ease = kf.ease
        out.append(
            _ResolvedKey(
                t,
                pose,
                (ease.rot if ease is not None and ease.rot is not None else DEFAULT_EASING),
                (ease.pos if ease is not None and ease.pos is not None else DEFAULT_EASING),
                (ease.scale if ease is not None and ease.scale is not None else DEFAULT_EASING),
            )
        )
        previous = pose
    return out


def _lerp3(a: Vec3, b: Vec3, u: float) -> Vec3:
    """§6.7 names this form, `a*(1-u) + b*u`: exact at both ends, where
    `a + (b-a)*u` is not. Do not rewrite it."""
    v = 1 - u
    return Vec3(a[0] * v + b[0] * u, a[1] * v + b[1] * u, a[2] * v + b[2] * u)


def _step_visible(keys: List[_ResolvedKey], t: float) -> bool:
    v = keys[0].pose.visible
    for k in keys:
        if k.t <= t:
            v = k.pose.visible
        else:
            break
    return v


def _snap_to_key(keys: List[_ResolvedKey], t: float, time: float, duration: float) -> float:
    """§6.7: a time within `min(max(|time|, duration) * 1e-12, gap / 1000)` of a
    keyframe IS that keyframe, for every attribute at once; a tie keeps the
    earlier key."""
    min_gap = math.inf
    for i in range(1, len(keys)):
        gap = keys[i].t - keys[i - 1].t
        if 0 < gap < min_gap:
            min_gap = gap
    eps = min(max(abs(time), duration) * 1e-12, min_gap * 1e-3)
    best = t
    best_dist = math.inf
    for k in keys:
        d = abs(k.t - t)
        if d <= eps and d < best_dist:
            best_dist = d
            best = k.t
    return best


def clamp_to_clip(time: float, duration: float, loop: bool) -> float:
    """§6.7: a looping clip wraps (positive remainder), a non-looping one holds
    at its ends; a non-finite time samples as 0 (±inf clamps when not looping).

    `math.fmod`, never `%`: Python's `%` is the floored modulo, JavaScript's
    and C#'s are the truncated IEEE remainder, and only the latter is what the
    wrap rule was measured against.
    """
    if not duration > 0:
        return 0.0
    if not loop:
        if math.isnan(time):
            return 0.0
        return min(max(time, 0.0), duration)
    if math.isnan(time) or math.isinf(time):
        return 0.0
    wrapped = math.fmod(time, duration)
    return wrapped + duration if wrapped < 0 else wrapped


def sample_part(track: AnimationTrack, time: float, duration: float, loop: bool, rest_visible: bool = True) -> Pose:
    """SPEC §6.7: one part's track at `time` seconds. `rest_visible` is the
    part's §6.2 rest visibility, where `visible` starts."""
    return _sample_keys(_resolve_track(track, rest_visible), time, duration, loop, rest_visible)


def _sample_keys(keys: List[_ResolvedKey], time: float, duration: float, loop: bool, rest_visible: bool = True) -> Pose:
    if not keys:
        return DEFAULT_POSE._replace(visible=rest_visible)
    first = keys[0]
    last = keys[-1]
    t = _snap_to_key(keys, clamp_to_clip(time, duration, loop), time, duration)

    if t <= first.t:
        rot, pos, scale = first.pose.rot, first.pose.pos, first.pose.scale
    elif t >= last.t:
        if loop and last.t < duration:
            # §6.7 wrap interval: last -> first along the last key's eases.
            span = duration - last.t
            u = (t - last.t) / span if span > 0 else 0.0
            rot = _lerp3(last.pose.rot, first.pose.rot, apply_easing(last.ease_rot, u))
            pos = _lerp3(last.pose.pos, first.pose.pos, apply_easing(last.ease_pos, u))
            scale = _lerp3(last.pose.scale, first.pose.scale, apply_easing(last.ease_scale, u))
        else:
            rot, pos, scale = last.pose.rot, last.pose.pos, last.pose.scale
    else:
        i = 0
        while i < len(keys) - 1 and keys[i + 1].t < t:
            i += 1
        a = keys[i]
        b = keys[i + 1]
        u = (t - a.t) / (b.t - a.t) if b.t > a.t else 0.0
        rot = _lerp3(a.pose.rot, b.pose.rot, apply_easing(a.ease_rot, u))
        pos = _lerp3(a.pose.pos, b.pose.pos, apply_easing(a.ease_pos, u))
        scale = _lerp3(a.pose.scale, b.pose.scale, apply_easing(a.ease_scale, u))

    return Pose(rot, pos, scale, _step_visible(keys, t))


def sample_animation(
    animation: InlineAnimation, time: float, rest_visible: Optional[Callable[[str], bool]] = None
) -> Dict[str, Pose]:
    """Every animated part of a clip at `time` seconds. Parts the clip does not
    animate are ABSENT (rest pose, drawn by their §6.2 rest visibility); a
    track naming a part the model lacks is the renderer's to skip (§6.8).
    `rest_visible(part)` is where each track's `visible` starts (§6.5)."""
    return {
        part: sample_part(
            track, time, animation.duration, animation.loop, rest_visible(part) if rest_visible is not None else True
        )
        for part, track in animation.parts.items()
    }
