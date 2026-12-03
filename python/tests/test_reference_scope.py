"""SPEC §8: a load reads inside the package folder unless its caller says
otherwise. The fixture's model reaches `../shared/` through all five reference
kinds -- the geometry list, a part's `geometry.path`, a clip, the manifest's
palette and a geometry file's palette (from `parts/`)."""

import os
import unittest

from cuboidy import CuboidyModel, load, reference_allowed
from cuboidy.package_loader import read_package_file
from cuboidy.result import MISSING

from .parity_format import FIXTURES_DIR

MODEL = os.path.join(FIXTURES_DIR, "references", "outside-package", "model")


def _load(references=None):
    asked = []

    def read(path):
        asked.append(path)
        return read_package_file(os.path.join(MODEL, *path.split("/")))

    r = load(MODEL, read) if references is None else load(MODEL, read, references)
    assert r.ok, r.message
    return asked, r.value.project


class ReferenceScopeTests(unittest.TestCase):
    def test_keeps_a_path_inside_the_package_however_it_is_spelled(self):
        self.assertTrue(reference_allowed("anims/walk.json"))
        self.assertTrue(reference_allowed("a/../b.json"))
        self.assertFalse(reference_allowed("../shared/walk.json"))
        self.assertFalse(reference_allowed("a/../../x.json"))
        self.assertTrue(reference_allowed("../x.json", "any"))
        self.assertFalse(reference_allowed("cuboidy.json", "none"))
        with self.assertRaises(ValueError):
            reference_allowed("x.json", "outside")

    def test_by_default_never_asks_for_a_file_outside_the_package_and_says_why(self):
        asked, project = _load()
        self.assertEqual(asked, ["cuboidy.json", "parts/body.json"])
        self.assertEqual([d.file for d in project.diagnostics],
                         ["../shared/secret.json", "../shared/palette.json", "../shared/walk.json"])
        for d in project.diagnostics:
            self.assertEqual(d.diag.code, MISSING)
            self.assertTrue(d.diag.message.startswith(f"not read: {d.file} — it is outside the package folder"), d)
        self.assertTrue(project.diagnostics[2].diag.message.endswith("(animation 'walk')"))
        # And the same through the disk loader.
        self.assertEqual(len(CuboidyModel.load(MODEL).value.project.diagnostics), 3)

    def test_with_any_follows_dot_dot_and_loads_every_reference(self):
        asked, project = _load("any")
        self.assertIn("../shared/walk.json", asked)
        self.assertEqual(project.diagnostics, ())
        c = project.parts["body"].palette[0].color
        self.assertEqual((c.r, c.g, c.b), (0, 255, 0))
        c = project.parts["cap"].palette[0].color
        self.assertEqual((c.r, c.g, c.b), (255, 0, 0))
        self.assertIn("walk", project.external_anims)

    def test_with_none_reads_the_manifest_and_nothing_else(self):
        asked, project = _load("none")
        self.assertEqual(asked, ["cuboidy.json"])
        inside = next(d for d in project.diagnostics if d.file == "parts/body.json")
        self.assertTrue(inside.diag.message.startswith(
            "not read: parts/body.json — this load allows no files but the manifest"))


if __name__ == "__main__":
    unittest.main()
