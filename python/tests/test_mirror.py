"""SPEC §6.5: a negative keyframe `scale` mirrors the part, and the renderers
draw it the right way out -- outward normals, counter-clockwise faces -- as
three.js and Godot do."""

import os
import unittest

from cuboidy import CuboidyModel
from cuboidy.render.stage import _model_quads

from .parity_format import FIXTURES_DIR

FLAG = os.path.join(FIXTURES_DIR, "resolves", "mirror")


def _turn(q):
    c, n = q.corners, q.normal
    a = [c[1][i] - c[0][i] for i in range(3)]
    b = [c[2][i] - c[0][i] for i in range(3)]
    x = (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])
    return sum(x[i] * n[i] for i in range(3))


class MirrorTests(unittest.TestCase):
    def setUp(self):
        self.m = CuboidyModel.load(FLAG).value

    def test_the_placement_says_when_it_mirrors(self):
        cloth = lambda clip, t: next(p for p in self.m.placements(self.m.pose(clip, t)) if p.name == "cloth")
        self.assertFalse(cloth("flip", 0.0).mirrored)
        self.assertTrue(cloth("flip", 0.5).mirrored)
        # Two axes negated is a half turn.
        self.assertFalse(cloth("turn", 0.0).mirrored)
        self.assertEqual(tuple(cloth("flip", 0.5).normal_to_world((1.0, 0.0, 0.0))), (-1.0, 0.0, 0.0))

    def test_every_drawn_face_turns_counter_clockwise_about_an_outward_normal(self):
        for clip, t in (("flip", 0.0), ("flip", 0.5), ("turn", 0.0), ("turn", 1.0)):
            for merge in (False, True):
                quads, _ = _model_quads(self.m, self.m.pose(clip, t), None, merge)
                self.assertTrue(quads)
                for q in quads:
                    self.assertGreater(_turn(q), 0, (clip, t, merge))

    def test_the_end_face_points_away_from_the_pole_once_mirrored(self):
        quads, _ = _model_quads(self.m, self.m.pose("flip", 0.5), None, False)
        edge = min(c[0] for q in quads for c in q.corners)
        ends = [q.normal[0] for q in quads if all(c[0] == edge for c in q.corners)]
        self.assertEqual(ends, [-1.0, -1.0])


if __name__ == "__main__":
    unittest.main()
