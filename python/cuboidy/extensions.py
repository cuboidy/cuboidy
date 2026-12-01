"""SPEC §6.16: a consumer's own data, under a namespace of its own choosing --
on the manifest, a manifest part and an animation, and nowhere else.

Port of ts/packages/core/src/extensions.ts. The value is kept as the parsed
JSON value (dicts, lists, strings, numbers, booleans, None) and nothing in
this package reads inside it.
"""

from __future__ import annotations

from typing import Any, Dict, Tuple

from . import _json_read as jr
from .identifier import is_identifier
from .result import INVALID_VALUE

# A namespace's value nests at most this many arrays and objects, its own value
# counting as the first. Keeps a valid document inside the 64 levels .NET's
# JSON reader takes by default, so the C# reader agrees about what parses.
EXTENSION_DEPTH_MAX = 16


def read_extensions(e: Any, at: Tuple[Any, ...]) -> Dict[str, Any]:
    jr.object_value(e, at)
    out: Dict[str, Any] = {}
    for namespace, value in e.items():
        entry_at = at + (namespace,)
        if not is_identifier(namespace):
            raise jr.fail(
                INVALID_VALUE,
                "map key must match the identifier regex "
                "(letters/digits/_/-, no leading digit or hyphen) and not be a reserved keyword",
                entry_at,
            )
        if _nesting(value, EXTENSION_DEPTH_MAX + 1) > EXTENSION_DEPTH_MAX:
            raise jr.fail(
                INVALID_VALUE,
                f'extension "{namespace}" nests deeper than {EXTENSION_DEPTH_MAX} arrays and objects',
                entry_at,
            )
        _check_text(value, entry_at, namespace)
        out[namespace] = value
    return out


def _nesting(value: Any, cap: int) -> int:
    """0 for a scalar, 1 for `[]`, `{}` or a container of scalars; stops
    counting past `cap`."""
    if isinstance(value, dict):
        children = value.values()
    elif isinstance(value, list):
        children = value
    else:
        return 0
    if cap == 0:
        return 1
    deepest = 0
    for child in children:
        deepest = max(deepest, _nesting(child, cap - 1))
        if deepest >= cap:
            break
    return 1 + deepest


def _half_surrogate(text: str):
    # `json.loads` joins an escaped pair into one character, so anything left
    # in the surrogate range is half of one.
    for ch in text:
        if 0xD800 <= ord(ch) <= 0xDFFF:
            return ord(ch)
    return None


def _check_text(value: Any, at: Tuple[Any, ...], namespace: str) -> None:
    if isinstance(value, str):
        unit = _half_surrogate(value)
        if unit is not None:
            raise _half(namespace, unit, at)
    elif isinstance(value, list):
        for i, child in enumerate(value):
            _check_text(child, at + (i,), namespace)
    elif isinstance(value, dict):
        for key, child in value.items():
            unit = _half_surrogate(key)
            if unit is not None:
                raise _half(namespace, unit, at + (key,))
            _check_text(child, at + (key,), namespace)


def _half(namespace: str, unit: int, at: Tuple[Any, ...]):
    return jr.fail(
        INVALID_VALUE,
        f'extension "{namespace}" holds U+{unit:04X}, half of a surrogate pair, which is not text',
        at,
    )
