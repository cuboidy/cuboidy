"""SPEC §7.10: the voxel-row alphabet. Port of
ts/packages/core/src/geometry/voxel-row.ts.

`.` is air; 0-9 -> 0-9, a-z -> 10-35, A-Z -> 36-61, `$` -> 62, `%` -> 63.
"""

from typing import Optional

AIR = -1

ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ$%"

_INDEX = {c: i for i, c in enumerate(ALPHABET)}
_INDEX["."] = AIR


def char_to_index(c: str) -> Optional[int]:
    """None for a character outside the alphabet."""
    return _INDEX.get(c)


def index_to_char(index: int) -> str:
    if index == AIR:
        return "."
    if 0 <= index < len(ALPHABET):
        return ALPHABET[index]
    raise ValueError(f"expected AIR or 0..63, got {index}")
