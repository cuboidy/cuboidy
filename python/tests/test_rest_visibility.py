"""SPEC §6.2 `visible`: hidden at rest, in a clip that never keys the part,
and in one that does until a key shows it; and §6.5's scale of 0."""

import os
import unittest

from cuboidy import CuboidyModel
from cuboidy.layers import Layer, layered_pose
from cuboidy.render.stage import View, render_scene

from .parity_format import FIXTURES_DIR

BLINKER = os.path.join(FIXTURES_DIR, "resolves", "rest-visibility")


def _shown(placements, part):
    return next(p for p in placements if p.name == part).visible


class RestVisibilityTests(unittest.TestCase):
    def setUp(self):
        self.m = CuboidyModel.load(BLINKER).value

    def test_hidden_at_rest_and_in_a_clip_that_never_keys_it(self):
        self.assertIs(self.m.manifest.parts[2].visible, False)
        self.assertFalse(self.m.rest_visible("eye_closed"))
        self.assertTrue(self.m.rest_visible("eye_open"))
        self.assertFalse(_shown(self.m.placements(), "eye_closed"))
        self.assertFalse(_shown(self.m.placements(self.m.pose("nod", 0.5)), "eye_closed"))

    def test_a_clip_shows_it_only_where_its_keys_do(self):
        for t, closed in ((0.5, False), (1.85, True), (1.95, False)):
            placements = self.m.placements(self.m.pose("blink", t))
            self.assertEqual(_shown(placements, "eye_closed"), closed, t)
            self.assertEqual(_shown(placements, "eye_open"), not closed, t)

    def test_layers_start_from_the_rest_value_too(self):
        poses = layered_pose(self.m.clips, [Layer("blink", 0.5)], self.m.rest_visible)
        self.assertFalse(poses["eye_closed"].visible)
        # An `add` layer over a part no earlier layer posed lays its change
        # over the rest pose, rest visibility included.
        poses = layered_pose(self.m.clips, [Layer("nod", 0.5), Layer("blink", 0.5, "add")], self.m.rest_visible)
        self.assertFalse(poses["eye_closed"].visible)

    def test_a_rest_picture_leaves_the_hidden_part_out(self):
        shown = render_scene(self.m, camera=View("front"), size=(160, 90))
        blinking = render_scene(self.m, [Layer("blink", 1.85)], camera=View("front"), size=(160, 90))
        # Unit faces drawn: the closed eye's 3 cells only while the blink shows it.
        self.assertGreater(blinking.faces, 0)
        self.assertNotEqual(shown.png, blinking.png)

    def test_a_keyframe_scale_of_zero_is_posed(self):
        flower = next(p for p in self.m.placements(self.m.pose("pop", 0.0)) if p.name == "flower")
        self.assertEqual(tuple(flower.scale), (0.0, 0.0, 0.0))
        self.assertTrue(flower.visible)
        # And drawn without failing.
        render_scene(self.m, [Layer("pop", 0.0)], camera=View("fr-up"), size=(160, 90))


if __name__ == "__main__":
    unittest.main()
