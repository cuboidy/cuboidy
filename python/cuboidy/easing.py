"""SPEC §6.7: the named easing presets. Port of ts/packages/core/src/easing.ts.

An easing remaps normalized segment progress u (0 at the outgoing keyframe,
1 at the next) before linear interpolation. `back` / `elastic` / `bounce`
leave [0, 1] on purpose; the lerp extrapolates.

==> DO NOT TIDY THE FORMULAS BELOW. <==

§6.7 requires the expressions as written (hazard N9): an algebraically
equivalent rewrite changes the last bits. Every `Math.pow` of the reference is
`math.pow` here and every `*` is a `*`.
"""

import math

EASING_NAMES = (
    "linear",
    "step",
    "in-sine",
    "out-sine",
    "in-out-sine",
    "in-quad",
    "out-quad",
    "in-out-quad",
    "in-cubic",
    "out-cubic",
    "in-out-cubic",
    "in-back",
    "out-back",
    "in-out-back",
    "in-elastic",
    "out-elastic",
    "in-out-elastic",
    "in-bounce",
    "out-bounce",
    "in-out-bounce",
)

# SPEC §6.5: the default easing.
DEFAULT_EASING = "linear"

_C1 = 1.70158
_C2 = _C1 * 1.525
_C3 = _C1 + 1
_C4 = (2 * math.pi) / 3
_C5 = (2 * math.pi) / 4.5


def _out_bounce(u: float) -> float:
    n1 = 7.5625
    d1 = 2.75
    if u < 1 / d1:
        return n1 * u * u
    if u < 2 / d1:
        u -= 1.5 / d1
        return n1 * u * u + 0.75
    if u < 2.5 / d1:
        u -= 2.25 / d1
        return n1 * u * u + 0.9375
    u -= 2.625 / d1
    return n1 * u * u + 0.984375


def apply_easing(name: str, u: float) -> float:
    """Remap `u` through the named preset. The endpoints are CLAMPED rather
    than trusted, because five of the formulas miss them by a rounding step
    (§6.7: implementations MUST return 0 and 1 there)."""
    if u == 0:
        return 0.0  # also normalizes -0
    if u == 1:
        return 1.0
    if name == "linear":
        return u
    if name == "step":
        return 0.0 if u < 1 else 1.0

    if name == "in-sine":
        return 1 - math.cos((u * math.pi) / 2)
    if name == "out-sine":
        return math.sin((u * math.pi) / 2)
    if name == "in-out-sine":
        return -(math.cos(math.pi * u) - 1) / 2

    if name == "in-quad":
        return u * u
    if name == "out-quad":
        return 1 - (1 - u) * (1 - u)
    if name == "in-out-quad":
        return 2 * u * u if u < 0.5 else 1 - math.pow(-2 * u + 2, 2) / 2

    if name == "in-cubic":
        return u * u * u
    if name == "out-cubic":
        return 1 - math.pow(1 - u, 3)
    if name == "in-out-cubic":
        return 4 * u * u * u if u < 0.5 else 1 - math.pow(-2 * u + 2, 3) / 2

    if name == "in-back":
        return _C3 * u * u * u - _C1 * u * u
    if name == "out-back":
        return 1 + _C3 * math.pow(u - 1, 3) + _C1 * math.pow(u - 1, 2)
    if name == "in-out-back":
        if u < 0.5:
            return (math.pow(2 * u, 2) * ((_C2 + 1) * 2 * u - _C2)) / 2
        return (math.pow(2 * u - 2, 2) * ((_C2 + 1) * (u * 2 - 2) + _C2) + 2) / 2

    if name == "in-elastic":
        return -math.pow(2, 10 * u - 10) * math.sin((u * 10 - 10.75) * _C4)
    if name == "out-elastic":
        return math.pow(2, -10 * u) * math.sin((u * 10 - 0.75) * _C4) + 1
    if name == "in-out-elastic":
        if u < 0.5:
            return -(math.pow(2, 20 * u - 10) * math.sin((20 * u - 11.125) * _C5)) / 2
        return (math.pow(2, -20 * u + 10) * math.sin((20 * u - 11.125) * _C5)) / 2 + 1

    if name == "in-bounce":
        return 1 - _out_bounce(1 - u)
    if name == "out-bounce":
        return _out_bounce(u)
    if name == "in-out-bounce":
        return (1 - _out_bounce(1 - 2 * u)) / 2 if u < 0.5 else (1 + _out_bounce(2 * u - 1)) / 2

    raise ValueError(f"unknown easing preset {name!r}")
