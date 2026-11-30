"""A PNG encoder over `zlib`, the counterpart of
ts/packages/core/src/render/png.ts: 8-bit truecolour, filter 0 on every
scanline, no interlace. Standard library only, so a sandbox with nothing but
Python can still write a picture."""

from __future__ import annotations

import struct
import zlib

_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def _chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)


def encode_png(width: int, height: int, rgb: bytes) -> bytes:
    """`rgb` is width * height * 3 bytes, row-major, top row first."""
    if width <= 0 or height <= 0:
        raise ValueError(f"encode_png: dimensions must be positive; got {width}x{height}")
    stride = width * 3
    if len(rgb) != stride * height:
        raise ValueError(f"encode_png: {len(rgb)} bytes for {width}x{height}x3 ({stride * height})")
    raw = bytearray()
    for y in range(height):
        raw.append(0)
        raw += rgb[y * stride:(y + 1) * stride]
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return _SIGNATURE + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + _chunk(b"IEND", b"")
