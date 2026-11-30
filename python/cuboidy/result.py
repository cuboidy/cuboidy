"""What a reader returns. Port of ts/packages/core/src/result.ts and the
narrow half of diagnostic.ts.

SPEC §11.2: five structural codes, spelled exactly as `fixtures/` names its
directories, because the corpus is matched by this string. They are plain
strings here, as they are in TypeScript; `ERROR_CODES` is the closed set.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Generic, Optional, Tuple, TypeVar, Union

MISSING = "missing"
DUPLICATE = "duplicate"
UNKNOWN = "unknown"
INVALID_VALUE = "invalid-value"
WRONG_ARITY = "wrong-arity"

ERROR_CODES = (MISSING, DUPLICATE, UNKNOWN, INVALID_VALUE, WRONG_ARITY)

# One step of a document path: an object key or an array index.
PathSegment = Union[str, int]

T = TypeVar("T")


class CuboidyError(Exception):
    """Raised by `Result.value` on a failed result, carrying what it says."""

    def __init__(self, code: str, message: str, path: Optional[Tuple[PathSegment, ...]] = None):
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.path = path


@dataclass(frozen=True)
class Result(Generic[T]):
    """`ok` and the value, or the code, the message and where in the document.

    `path` is the document path from the root (object keys and array
    indices), present for readers of structured documents and None where a
    position means nothing (a file that is not JSON, a file that is absent).
    """

    ok: bool
    _value: Optional[T] = None
    code: Optional[str] = None
    message: str = ""
    path: Optional[Tuple[PathSegment, ...]] = None

    @staticmethod
    def success(value: T) -> "Result[T]":
        return Result(True, value)

    @staticmethod
    def failure(code: str, message: str, path: Optional[Tuple[PathSegment, ...]] = None) -> "Result":
        return Result(False, None, code, message, path)

    @property
    def value(self) -> T:
        """The value, or `CuboidyError` when the result is an error."""
        if not self.ok:
            raise CuboidyError(self.code or "", self.message, self.path)
        return self._value  # type: ignore[return-value]


# SPEC §11.1.
ERROR = "error"
WARNING = "warning"
HINT = "hint"


@dataclass(frozen=True)
class ResolutionDiagnostic:
    """What a RESOLVER can say: a file it could not read, a reference it
    could not bind. `Diagnostic` without `ruleId` -- this package has no lint,
    so the W/H rule vocabulary is not carried (as in the C# port)."""

    code: str
    severity: str
    message: str
