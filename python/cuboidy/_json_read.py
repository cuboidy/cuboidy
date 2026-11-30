"""The structural reader's leaves: one JSON value checked against what its slot
allows, raising `ReaderError` with the §11.2 code where it fails.

Mirrors csharp/Cuboidy/Internal/JsonRead.cs. A failure is raised where it is
found and caught once at each reader's boundary, where it becomes the
`Result` the public API returns -- the shape TypeScript gets from Zod
collecting issues and reporting the first.

Python's `json` gives every value as a plain object, so the type checks that
`System.Text.Json` makes by `ValueKind` are `isinstance` checks here, with one
trap: `bool` is a subclass of `int`, so `True` would pass for a number.
"""

from __future__ import annotations

import json
import math
from typing import Any, Dict, List, Tuple

from .geometry.types import Vec3
from .identifier import is_identifier
from .ref_path import validate_ref_path
from .result import INVALID_VALUE, MISSING, UNKNOWN, WRONG_ARITY, Result

Path = Tuple[Any, ...]


class ReaderError(Exception):
    def __init__(self, code: str, message: str, path: Path):
        super().__init__(message)
        self.code = code
        self.message = message
        self.path = path

    def to_result(self) -> Result:
        return Result.failure(self.code, self.message, tuple(self.path))


def label(at: Path) -> str:
    """How a path reads at the head of a message: `parts.2.size`, or `<root>`."""
    if not at:
        return "<root>"
    return ".".join(str(s) for s in at)


def fail(code: str, message: str, at: Path) -> ReaderError:
    return ReaderError(code, f"{label(at)}: {message}", at)


def _reject_constant(name: str) -> Any:
    raise ValueError(f"{name} is not JSON")


def loads(text: str) -> Any:
    """SPEC §11.8 phase 1: the JSON parser's own business.

    Python's parser accepts `NaN`, `Infinity` and `-Infinity`, which JSON does
    not; they are refused here so a document reads the same as under
    `JSON.parse`. A UTF-8 BOM left in the text (§9 forbids one) is refused by
    the parser itself. Raises `ValueError`.
    """
    return json.loads(text, parse_constant=_reject_constant)


def parse_text(text: str, read, prefix: str = "invalid JSON") -> Result:
    """Phase 1 then the reader `read(value) -> Result`."""
    try:
        value = loads(text)
    except (ValueError, RecursionError) as e:
        return Result.failure(INVALID_VALUE, f"{prefix}: {e}")
    return read(value)


def describe(e: Any) -> str:
    if isinstance(e, dict):
        return "object"
    if isinstance(e, list):
        return "array"
    if isinstance(e, str):
        return "string"
    if isinstance(e, bool):
        return "boolean"
    if isinstance(e, (int, float)):
        return "number"
    if e is None:
        return "null"
    return "nothing"


def _invalid_type(e: Any, at: Path, wanted: str) -> ReaderError:
    return fail(INVALID_VALUE, f"expected {wanted}, got {describe(e)}", at)


def fields(e: Any, at: Path, *allowed: str) -> Dict[str, Any]:
    """An object whose keys are a closed set: any other key is `unknown`,
    reported at the OBJECT's path. Duplicate keys are last-wins, as under
    `JSON.parse` -- `json.loads` builds a dict the same way."""
    if not isinstance(e, dict):
        raise _invalid_type(e, at, "object")
    for key in e:
        if key not in allowed:
            raise fail(UNKNOWN, f'unrecognized key "{key}"', at)
    return e


def required(f: Dict[str, Any], key: str, at: Path) -> Any:
    """False only when the key is ABSENT: an explicit `null` is a present value
    of the wrong type, `invalid-value` rather than `missing`."""
    if key in f:
        return f[key]
    where = at + (key,)
    raise ReaderError(MISSING, f"{label(where)}: required field is missing", where)


def array_value(e: Any, at: Path) -> List[Any]:
    if not isinstance(e, list):
        raise _invalid_type(e, at, "array")
    return e


def object_value(e: Any, at: Path) -> Dict[str, Any]:
    """An object with an OPEN key set (§6.3, §6.4, §6.6, §6.12)."""
    if not isinstance(e, dict):
        raise _invalid_type(e, at, "object")
    return e


def string(e: Any, at: Path) -> str:
    if not isinstance(e, str):
        raise _invalid_type(e, at, "string")
    return e


def boolean(e: Any, at: Path) -> bool:
    if not isinstance(e, bool):
        raise _invalid_type(e, at, "boolean")
    return e


def number(e: Any, at: Path) -> float:
    """Any §10 number. Non-finite (`1e400` parses to infinity) is
    `invalid-value`, as in the reference."""
    if isinstance(e, bool) or not isinstance(e, (int, float)):
        raise _invalid_type(e, at, "number")
    try:
        value = float(e)
    except OverflowError:
        raise fail(INVALID_VALUE, "number is not finite", at)
    if math.isnan(value) or math.isinf(value):
        raise fail(INVALID_VALUE, "number is not finite", at)
    return value


def integer(e: Any, at: Path) -> int:
    """SPEC §10: `3.0` is an integer here (hazard N5)."""
    value = number(e, at)
    if value % 1 != 0:
        raise fail(INVALID_VALUE, f"expected an integer, got {value!r}", at)
    return int(value)


def tuple_of(e: Any, at: Path, arity: int) -> List[Any]:
    """A fixed-length array: the wrong LENGTH is `wrong-arity`, a bad ELEMENT
    is `invalid-value`."""
    items = array_value(e, at)
    if len(items) != arity:
        raise fail(WRONG_ARITY, f"expected {arity} items, got {len(items)}", at)
    return items


def vec3_value(e: Any, at: Path):
    items = tuple_of(e, at, 3)
    return Vec3(number(items[0], at + (0,)), number(items[1], at + (1,)), number(items[2], at + (2,)))


def scale_value(e: Any, at: Path):
    """SPEC §6.2's rest `scale`: three strictly positive factors."""
    items = tuple_of(e, at, 3)
    return Vec3(_factor(items[0], at + (0,)), _factor(items[1], at + (1,)), _factor(items[2], at + (2,)))


def _factor(e: Any, at: Path) -> float:
    value = number(e, at)
    if not value > 0:
        raise fail(INVALID_VALUE, f"expected a finite number greater than 0, got {value!r}", at)
    return value


def unit(e: Any, at: Path) -> float:
    """A number in 0..1 -- §7.4's three material fields."""
    value = number(e, at)
    if value < 0 or value > 1:
        raise fail(INVALID_VALUE, f"expected a number in 0..1, got {value!r}", at)
    return value


def identifier_value(e: Any, at: Path) -> str:
    value = string(e, at)
    if not is_identifier(value):
        raise fail(
            INVALID_VALUE,
            "must match the identifier regex "
            "(letters/digits/_/-, no leading digit or hyphen) and not be a reserved keyword",
            at,
        )
    return value


def ref_path_value(e: Any, at: Path, ext: str) -> str:
    value = string(e, at)
    problem = validate_ref_path(value, ext)
    if problem is not None:
        raise fail(INVALID_VALUE, problem, at)
    return value
