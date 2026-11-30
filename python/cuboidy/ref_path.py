"""SPEC §8 reference paths, syntax only. Port of ts/packages/core/src/ref-path.ts.

Whether the target exists -- and whether a `../` path is loadable at all --
is the consuming tool's concern.
"""

from typing import Optional


def validate_ref_path(s: str, ext: str) -> Optional[str]:
    """None when the path is valid, otherwise the message for the first rule
    it breaks. All five rules map to the same §11.2 code."""
    if not s.endswith(ext) or len(s) <= len(ext):
        return f"must be a relative path ending in {ext}"
    if "\\" in s:
        return "must use forward slashes"
    if s.startswith("/"):
        return "absolute paths are forbidden"
    if ":" in s:
        return "URLs and namespace:key URIs are forbidden"
    for segment in s.split("/"):
        if segment == "":
            return "empty path segment"
    return None


def is_valid_ref_path(s: str, ext: str) -> bool:
    return validate_ref_path(s, ext) is None
