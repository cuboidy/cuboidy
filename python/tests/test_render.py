"""The renderer: PNG bytes a decoder accepts, from the angles cuboidy-snap
uses, at rest and posed. Decoded here with `zlib` alone, so the check needs
nothing beyond the standard library either."""

import os
import struct
import unittest
import zlib

from cuboidy import CuboidyModel
from cuboidy.render import STANDARD_IDS, render_snapshots, resolve_angles
from cuboidy.render.snapshot import DEFAULT_BG
from cuboidy.render.framebuffer import to8

from .parity_format import MODELS_DIR


def decode_png(data: bytes):
    """(width, height, rgb bytes) of a filter-0, 8-bit RGB PNG."""
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    pos = 8
    idat = b""
    width = height = None
    while pos < len(data):
        length, kind = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + length]
        crc = struct.unpack(">I", data[pos + 8 + length:pos + 12 + length])[0]
        assert zlib.crc32(kind + body) & 0xFFFFFFFF == crc, kind
        if kind == b"IHDR":
            width, height, depth, colour = struct.unpack(">IIBB", body[:10])
            assert (depth, colour) == (8, 2)
        elif kind == b"IDAT":
            idat += body
        pos += 12 + length
    raw = zlib.decompress(idat)
    stride = width * 3
    rows = [raw[y * (stride + 1) + 1:(y + 1) * (stride + 1)] for y in range(height)]
    assert all(raw[y * (stride + 1)] == 0 for y in range(height))
    return width, height, b"".join(rows)


class RenderTests(unittest.TestCase):
    def setUp(self):
        self.knight = CuboidyModel.load(os.path.join(MODELS_DIR, "knight")).value

    def test_the_standard_views_and_the_contact_sheet(self):
        r = render_snapshots(self.knight)
        self.assertEqual([t[0] for t in r.tiles], list(STANDARD_IDS))
        bg = bytes(to8(c) for c in DEFAULT_BG)
        for angle_id, _, png in r.tiles:
            w, h, rgb = decode_png(png)
            self.assertEqual((w, h), (256, 256))
            drawn = sum(1 for i in range(0, len(rgb), 3) if rgb[i:i + 3] != bg)
            self.assertGreater(drawn, 2000, angle_id)  # the model, not just the overlay
        w, h, _ = decode_png(r.sheet)
        self.assertEqual((w, h), (4 * 256 + 5 * 10, 7 * 2 + 10 * 2 + 2 * 256 + 3 * 10))

    def test_a_pose_moves_the_picture(self):
        rest = render_snapshots(self.knight, angles="side", sheet=False).tiles[0][2]
        posed = render_snapshots(self.knight, self.knight.pose("walk", 0.25), angles="side", sheet=False).tiles[0][2]
        self.assertNotEqual(decode_png(rest)[2], decode_png(posed)[2])

    def test_angles_are_named_as_cuboidy_snap_names_them(self):
        self.assertEqual([a.id for a in resolve_angles("front,az45el-30,front")], ["front", "az45el-30"])
        with self.assertRaises(ValueError):
            resolve_angles("sideways")


if __name__ == "__main__":
    unittest.main()
