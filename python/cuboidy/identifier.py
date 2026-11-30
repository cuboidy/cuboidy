"""SPEC §5: the identifier rule shared by every name in the format -- model,
part, socket, animation, region. Port of ts/packages/core/src/identifier.ts.

`re.fullmatch` rather than `^...$`: Python's `$`, like .NET's, also matches
before a trailing newline, so `"head\n"` would pass (hazard S1 in
docs/csharp-implementation.md).
"""

import re

RESERVED_KEYWORDS = ("palette", "part", "size", "pivot", "socket", "voxels", "rot")

_RESERVED = frozenset(RESERVED_KEYWORDS)
_IDENTIFIER = re.compile(r"[a-zA-Z_][a-zA-Z0-9_-]*")


def is_identifier(s: object) -> bool:
    if not isinstance(s, str):
        return False
    if s in _RESERVED:
        return False
    return _IDENTIFIER.fullmatch(s) is not None
