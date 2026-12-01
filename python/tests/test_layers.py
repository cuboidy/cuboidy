"""Layers: base, once and add, over the rest pose."""

import json
import random
import unittest

from cuboidy import CuboidyModel
from cuboidy.layers import Layer, add_pose, euler_zxy_deg_from_quat, layered_pose, layers_from_json
from cuboidy.animation import DEFAULT_POSE
from cuboidy.rig_transform import quat_from_euler_zxy_deg, quat_multiply

CELL = {"size": [1, 1, 1], "voxels": [["0"]]}


def _model() -> CuboidyModel:
    doc = {
        "name": "m",
        "palette": ["#888888"],
        "parts": [
            {"name": "body", "geometry": CELL},
            {"name": "head", "parent": "body", "position": [0, 1, 0], "geometry": CELL},
            {"name": "hand", "parent": "body", "position": [1, 0, 0], "geometry": CELL},
        ],
        "animations": {
            # Turns the head 0 -> 90 degrees about Y over 1 s, and the hand.
            "walk": {"duration": 1.0, "loop": True, "parts": {
                "head": {"0.0": {"rot": [0, 0, 0]}, "1.0": {"rot": [0, 90, 0]}},
                "hand": {"0.0": {"pos": [0, 0, 0]}, "1.0": {"pos": [0, 2, 0]}},
            }},
            # A one-shot that lifts the hand.
            "wave": {"duration": 0.5, "loop": False, "parts": {
                "hand": {"0.0": {"pos": [0, 4, 0]}, "0.5": {"pos": [0, 4, 0]}},
            }},
            # A change laid on top: the head pitched down 20, and moved.
            "nod": {"duration": 1.0, "loop": False, "parts": {
                "head": {"0.0": {"rot": [-20, 0, 0], "pos": [0, -1, 0], "scale": [2, 1, 1]}},
            }},
        },
    }
    return CuboidyModel.load_files({"cuboidy.json": json.dumps(doc)}).value


def _close(a, b, tol=1e-6):
    return all(abs(x - y) <= tol for x, y in zip(a, b))


class EulerTests(unittest.TestCase):
    def test_quat_to_euler_is_the_inverse_of_euler_to_quat(self):
        rng = random.Random(7)
        for _ in range(200):
            e = (rng.uniform(-80, 80), rng.uniform(-170, 170), rng.uniform(-170, 170))
            back = euler_zxy_deg_from_quat(quat_from_euler_zxy_deg(e))
            q1 = quat_from_euler_zxy_deg(e)
            q2 = quat_from_euler_zxy_deg(back)
            # The same rotation (q and -q are one rotation).
            dot = abs(sum(a * b for a, b in zip(q1, q2)))
            self.assertAlmostEqual(dot, 1.0, places=9, msg=str(e))


class LayerTests(unittest.TestCase):
    def setUp(self):
        self.model = _model()

    def test_no_layers_is_the_rest_pose(self):
        self.assertEqual(layered_pose(self.model.clips, []), {})

    def test_base_is_the_clip_by_its_own_loop_rule(self):
        poses = layered_pose(self.model.clips, [Layer("walk", 1.5)])  # wraps to 0.5
        self.assertTrue(_close(poses["head"].rot, (0, 45, 0)))
        self.assertEqual(set(poses), {"head", "hand"})
        self.assertEqual(poses, self.model.pose("walk", 1.5))

    def test_a_later_base_or_once_replaces_only_the_parts_it_keys(self):
        poses = layered_pose(self.model.clips, [Layer("walk", 0.5), Layer("wave", 0.25, "once")])
        self.assertTrue(_close(poses["hand"].pos, (0, 4, 0)))
        self.assertTrue(_close(poses["head"].rot, (0, 45, 0)))

    def test_once_puts_nothing_on_outside_its_clip(self):
        for t in (-0.1, 0.6, 3.0):
            poses = layered_pose(self.model.clips, [Layer("walk", 0.5), Layer("wave", t, "once")])
            self.assertTrue(_close(poses["hand"].pos, (0, 1, 0)), t)

    def test_add_composes_onto_what_is_beneath(self):
        poses = layered_pose(self.model.clips, [Layer("walk", 0.5), Layer("nod", 0, "add")])
        head = poses["head"]
        # The nod turns in the head's own frame, after the walk's turn.
        want = euler_zxy_deg_from_quat(
            quat_multiply(quat_from_euler_zxy_deg((0, 45, 0)), quat_from_euler_zxy_deg((-20, 0, 0)))
        )
        self.assertTrue(_close(head.rot, want))
        self.assertTrue(_close(head.pos, (0, -1, 0)))
        self.assertTrue(_close(head.scale, (2, 1, 1)))

    def test_add_over_nothing_is_the_change_itself(self):
        poses = layered_pose(self.model.clips, [Layer("nod", 0, "add")])
        self.assertTrue(_close(poses["head"].rot, (-20, 0, 0)))

    def test_a_layer_can_be_kept_to_some_parts(self):
        poses = layered_pose(self.model.clips, [Layer("walk", 0.5, parts=("hand",))])
        self.assertEqual(set(poses), {"hand"})

    def test_a_missing_clip_and_a_bad_mode_are_refused(self):
        with self.assertRaises(KeyError):
            layered_pose(self.model.clips, [Layer("run")])
        with self.assertRaises(ValueError):
            Layer("walk", mode="blend")

    def test_layers_read_from_json(self):
        got = layers_from_json([{"clip": "walk", "time": 0.5}, {"clip": "nod", "mode": "add", "parts": ["head"]}])
        self.assertEqual(got, (Layer("walk", 0.5), Layer("nod", 0.0, "add", ("head",))))

    def test_add_pose_hides_what_either_hides(self):
        hidden = DEFAULT_POSE._replace(visible=False)
        self.assertFalse(add_pose(DEFAULT_POSE, hidden).visible)
        self.assertFalse(add_pose(hidden, DEFAULT_POSE).visible)


if __name__ == "__main__":
    unittest.main()
