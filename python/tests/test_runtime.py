"""The runtime's rules that the parity files reach only indirectly, or where
Python's arithmetic is not JavaScript's."""

import json
import math
import unittest

from cuboidy import (
    EASING_NAMES,
    CuboidyModel,
    Part,
    Pivot,
    Size,
    Vec3,
    apply_easing,
    build_mesh,
    clamp_to_clip,
    parse_palette_file_text,
)


class EasingTests(unittest.TestCase):
    def test_every_preset_lands_exactly_on_its_endpoints(self):
        # §6.7: MUST return 0 and 1, not what the formula evaluates to.
        for name in EASING_NAMES:
            self.assertEqual(apply_easing(name, 0.0), 0.0, name)
            self.assertEqual(math.copysign(1, apply_easing(name, -0.0)), 1.0, name)
            self.assertEqual(apply_easing(name, 1.0), 1.0, name)


class ClockTests(unittest.TestCase):
    def test_a_loop_wraps_by_the_truncated_remainder(self):
        # JavaScript's `%`. Python's `%` floors, and on a negative clock it is
        # not the same number.
        self.assertEqual(clamp_to_clip(5, 0.1, True), math.fmod(5, 0.1))
        self.assertEqual(clamp_to_clip(-0.3, 1.0, True), math.fmod(-0.3, 1.0) + 1.0)

    def test_a_clock_with_no_position_samples_as_zero(self):
        self.assertEqual(clamp_to_clip(math.nan, 1.0, True), 0.0)
        self.assertEqual(clamp_to_clip(math.inf, 1.0, True), 0.0)
        self.assertEqual(clamp_to_clip(math.nan, 1.0, False), 0.0)
        self.assertEqual(clamp_to_clip(math.inf, 1.0, False), 1.0)
        self.assertEqual(clamp_to_clip(-math.inf, 1.0, False), 0.0)

    def test_a_keyed_value_survives_its_own_time(self):
        anim = {"duration": 1.0, "loop": True, "parts": {"a": {"0.0": {"pos": [0, 0, 0]}, "0.5": {"pos": [0, -0.02, 0]}}}}
        doc = {"name": "m", "parts": [{"name": "a", "geometry": {"size": [1, 1, 1], "voxels": [["0"]]}}],
               "animations": {"go": anim}}
        m = CuboidyModel.load_files({"cuboidy.json": json.dumps(doc)}).value
        self.assertEqual(m.pose("go", 0.5)["a"].pos, (0.0, -0.02, 0.0))


class MeshTests(unittest.TestCase):
    def test_an_index_no_palette_defines_is_opaque_magenta(self):
        # §7.4. Live here, not defensive: this package carries no lint.
        part = Part("a", Size(1, 1, 1), Pivot(Vec3(0.5, 0, 0.5)), (), (((5,),),))
        mesh = build_mesh(part, ())
        self.assertEqual(len(mesh.positions), 6 * 4 * 3)
        self.assertEqual(mesh.colors[:3], [1.0, 0.0, 1.0])
        self.assertEqual(mesh.alphas[0], 1.0)

    def test_a_ragged_part_reads_absent_cells_as_air(self):
        # Hazard A1: a Part built by hand may be shorter than its size says.
        palette = parse_palette_file_text('{"colors": ["#fff"]}').value
        part = Part("a", Size(2, 1, 1), Pivot(Vec3(1, 0, 0.5)), (), (((0,),),))
        self.assertEqual(len(build_mesh(part, palette).positions) // 12, 6)

    def test_a_translucent_run_of_one_colour_is_one_surface(self):
        palette = parse_palette_file_text('{"colors": ["#0000FF80"]}').value
        part = Part("a", Size(3, 1, 1), Pivot(Vec3(1.5, 0, 0.5)), (), (((0, 0, 0),),))
        mesh = build_mesh(part, palette)
        self.assertEqual(len(mesh.positions) // 12, 2 + 4 * 3)
        self.assertEqual(mesh.opaque_index_count, 0)
        self.assertTrue(mesh.materials[0].translucent)


if __name__ == "__main__":
    unittest.main()
