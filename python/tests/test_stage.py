"""Scenes: a posed model, things held at its sockets, one camera, 16:9."""

import json
import os
import struct
import unittest
import zlib

from cuboidy import CuboidyModel
from cuboidy.layers import Layer
from cuboidy.render.stage import Eye, Held, View, _clip_near, eye_basis, render_scene

from .parity_format import MODELS_DIR

RED = "#ff0000"
BLUE = "#0000ff"


def _model(doc) -> CuboidyModel:
    return CuboidyModel.load_files({"cuboidy.json": json.dumps(doc)}).value


def _host() -> CuboidyModel:
    # A 2x4x2 post, red, with a published socket at its top front, and a clip
    # that lifts it by 10.
    return _model({
        "name": "post",
        "palette": [RED],
        "parts": [{"name": "body", "geometry": {
            "size": [2, 4, 2], "pivot": {"pos": [1, 0, 1]},
            "voxels": [["00", "00"]] * 4,
            "sockets": [{"name": "top", "pos": [1, 4, 0]}, {"name": "look", "pos": [1, 7, -5]}],
        }}],
        "sockets": {"tip": {"part": "body", "socket": "top"}, "eye": {"part": "body", "socket": "look"}},
        "animations": {"lift": {"duration": 1.0, "loop": False, "parts": {
            "body": {"0.0": {"pos": [0, 0, 0]}, "1.0": {"pos": [0, 10, 0]}}}}},
    })


def _item() -> CuboidyModel:
    # A blue 1x1x1 cube whose origin is its bottom-centre.
    return _model({"name": "cube", "palette": [BLUE], "parts": [{"name": "c", "geometry": {
        "size": [1, 1, 1], "pivot": {"pos": [0.5, 0, 0.5]}, "voxels": [["0"]]}}]})


def _pixels(png: bytes):
    """(width, height, rows of (r, g, b)) from an 8-bit RGB PNG."""
    w, h = struct.unpack(">II", png[16:24])
    data = b""
    i = 8
    while i < len(png):
        n = struct.unpack(">I", png[i:i + 4])[0]
        if png[i + 4:i + 8] == b"IDAT":
            data += png[i + 8:i + 8 + n]
        i += 12 + n
    raw = zlib.decompress(data)
    stride = w * 3
    rows, prev, o = [], bytearray(stride), 0
    for _ in range(h):
        f = raw[o]
        line = bytearray(raw[o + 1:o + 1 + stride])
        o += 1 + stride
        for x in range(stride):
            a = line[x - 3] if x >= 3 else 0
            b = prev[x]
            c = prev[x - 3] if x >= 3 else 0
            if f == 1:
                line[x] = (line[x] + a) & 255
            elif f == 2:
                line[x] = (line[x] + b) & 255
            elif f == 3:
                line[x] = (line[x] + (a + b) // 2) & 255
            elif f == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        rows.append([tuple(line[k:k + 3]) for k in range(0, stride, 3)])
        prev = line
    return w, h, rows


def _count(png: bytes, test) -> int:
    _, _, rows = _pixels(png)
    return sum(1 for row in rows for p in row if test(p))


def _reddish(p):
    return p[0] > 100 and p[1] < 60 and p[2] < 60


def _bluish(p):
    return p[2] > 100 and p[0] < 60 and p[1] < 60


class StageTests(unittest.TestCase):
    def test_a_scene_is_16_by_9_and_says_where_each_socket_is(self):
        img = render_scene(_host(), camera=View("front"))
        self.assertEqual((img.width, img.height), (640, 360))
        w, h, _ = _pixels(img.png)
        self.assertEqual((w, h), (640, 360))
        tip = img.sockets["tip"]
        self.assertEqual(tip.world, (0.0, 4.0, -1.0))
        self.assertTrue(tip.in_view)
        # The socket is at the top of the post, centred left to right.
        self.assertAlmostEqual(tip.screen[0], 0.5, places=2)
        self.assertLess(tip.screen[1], 0.3)
        self.assertGreater(_count(img.png, _reddish), 1000)

    def test_layers_pose_the_scene(self):
        rest = render_scene(_host(), camera=View("front"))
        lifted = render_scene(_host(), [Layer("lift", 1.0)], camera=View("front"))
        self.assertEqual(lifted.sockets["tip"].world, (0.0, 14.0, -1.0))
        self.assertAlmostEqual(lifted.min[1] - rest.min[1], 10.0)

    def test_a_held_model_sits_on_the_socket(self):
        img = render_scene(_host(), held=[Held(_item(), "tip")], camera=View("front"))
        # The cube's origin is on the socket, so it stands on the post's top.
        self.assertAlmostEqual(img.max[1], 5.0)
        self.assertGreater(_count(img.png, _bluish), 100)
        with self.assertRaises(ValueError):
            render_scene(_host(), held=[Held(_item(), "nowhere")])

    def test_an_eye_looks_toward_the_models_front(self):
        forward, right, up = eye_basis(0, 0)
        self.assertEqual(forward, (0.0, 0.0, -1.0))
        self.assertEqual(right, (1.0, 0.0, 0.0))
        self.assertEqual(up, (0.0, 1.0, 0.0))
        f, _, _ = eye_basis(0, 90)
        self.assertAlmostEqual(f[1], 1.0)
        f, _, _ = eye_basis(90, 0)
        self.assertAlmostEqual(f[0], -1.0)

    def test_an_eye_sees_what_is_in_front_and_not_what_is_behind(self):
        # The post stands at the origin; an eye 10 behind it (+Z) looks at it,
        # one 10 in front (-Z) looks away from it.
        facing = render_scene(_host(), camera=Eye(at=(0, 2, 10)))
        away = render_scene(_host(), camera=Eye(at=(0, 2, -10)))
        self.assertGreater(_count(facing.png, _reddish), 1000)
        self.assertEqual(_count(away.png, _reddish), 0)
        self.assertIsNone(away.sockets["tip"].screen)
        self.assertFalse(away.sockets["tip"].in_view)

    def test_an_eye_inside_the_model_sees_out_of_it(self):
        # Without the near plane the faces behind the eye would be projected
        # through it; with it, an eye inside the post sees its inner faces cut
        # away and nothing breaks.
        img = render_scene(_host(), camera=Eye(at=(0, 2, 0), near=0.5))
        self.assertEqual((img.width, img.height), (640, 360))

    def test_the_eye_can_be_put_at_a_published_socket(self):
        # Above and in front of the post, looking back and down at it.
        img = render_scene(_host(), camera=Eye(socket="eye", yaw=180, pitch=-30))
        self.assertGreater(_count(img.png, _reddish), 1000)
        same = render_scene(_host(), camera=Eye(at=img.sockets["eye"].world, yaw=180, pitch=-30))
        self.assertEqual(img.png, same.png)
        with self.assertRaises(ValueError):
            render_scene(_host(), camera=Eye(socket="nowhere"))

    def test_only_limits_the_hosts_parts(self):
        img = render_scene(_host(), held=[Held(_item(), "tip")], camera=View("front"), only=[])
        self.assertEqual(_count(img.png, _reddish), 0)
        self.assertGreater(_count(img.png, _bluish), 100)

    def test_near_clipping_keeps_the_part_in_front(self):
        quad = [(0, 0, -1), (1, 0, -1), (1, 0, 3), (0, 0, 3)]
        clipped = _clip_near(quad, 0.5)
        self.assertTrue(all(v[2] >= 0.5 for v in clipped))
        self.assertEqual(len(clipped), 4)
        self.assertEqual(_clip_near([(0, 0, 0), (1, 0, 0), (0, 1, 0)], 0.5), [])

    def test_the_knight_holds_the_sword(self):
        knight = CuboidyModel.load(os.path.join(MODELS_DIR, "knight")).value
        sword = CuboidyModel.load(os.path.join(MODELS_DIR, "sword")).value
        img = render_scene(knight, [Layer("walk", 0.25)], [Held(sword, "weapon")], View("side"), size=(320, 180))
        alone = render_scene(knight, [Layer("walk", 0.25)], camera=View("side"), size=(320, 180))
        self.assertGreater(img.faces, alone.faces)
        self.assertTrue(img.sockets["weapon"].in_view)


if __name__ == "__main__":
    unittest.main()
