"""The shared corpus, `fixtures/`: every document reports the §11.2 code its
directory is named after, every `project/` package does not resolve, and
every `resolves/` package does -- read off disk by `load` itself. The cross-implementation contract; passing it is what "an
implementation exists" means here.

The kinds are DISCOVERED from the directory, as in the TypeScript test
(ts/packages/core/test/fixtures-parity.test.ts): a new kind with no reader
below fails rather than being skipped, and so does an empty code directory.
"""

import os
import unittest

from cuboidy import ERROR_CODES, CuboidyModel, parse_geometry_text, parse_manifest_text, parse_palette_file_text

from .parity_format import FIXTURES_DIR

DOCUMENT_READERS = {
    "geometry": parse_geometry_text,
    "manifest": parse_manifest_text,
    "palette": parse_palette_file_text,
}
PACKAGE_KINDS = {"project", "resolves"}
# Read by a test of their own, because what they pin is how a load is called
# rather than a code a document reports.
OWN_TEST_KINDS = {"references": "test_reference_scope.py"}


def _read(path):
    with open(path, encoding="utf-8", newline="") as f:
        return f.read()


class FixtureTests(unittest.TestCase):
    def test_every_fixture_kind_has_a_reader(self):
        kinds = sorted(e.name for e in os.scandir(FIXTURES_DIR) if e.is_dir())
        self.assertTrue(kinds)
        for kind in kinds:
            self.assertTrue(
                kind in DOCUMENT_READERS or kind in PACKAGE_KINDS or kind in OWN_TEST_KINDS,
                f"fixtures/{kind}/ has no reader in test_fixtures.py",
            )

    def test_every_document_reports_the_code_its_directory_is_named_after(self):
        checked = 0
        for kind, read in DOCUMENT_READERS.items():
            root = os.path.join(FIXTURES_DIR, kind)
            codes = sorted(os.listdir(root))
            self.assertTrue(codes, f"fixtures/{kind} is empty")
            for code in codes:
                self.assertIn(code, ERROR_CODES, f"fixtures/{kind}/{code} is not a §11.2 code")
                names = sorted(os.listdir(os.path.join(root, code)))
                self.assertTrue(names, f"fixtures/{kind}/{code} is empty")
                for name in names:
                    where = f"fixtures/{kind}/{code}/{name}"
                    with self.subTest(fixture=where):
                        r = read(_read(os.path.join(root, code, name)))
                        self.assertFalse(r.ok, f"{where} was accepted; it must fail with '{code}'")
                        self.assertEqual(r.code, code, f"{where}: got '{r.code}' -- {r.message}")
                    checked += 1
        self.assertGreater(checked, 0)

    def test_every_project_package_does_not_resolve(self):
        root = os.path.join(FIXTURES_DIR, "project")
        packages = 0
        for code in sorted(os.listdir(root)):
            for name in sorted(os.listdir(os.path.join(root, code))):
                where = f"fixtures/project/{code}/{name}"
                with self.subTest(fixture=where):
                    r = CuboidyModel.load(os.path.join(root, code, name))
                    self.assertTrue(r.ok, f"{where}: the manifest itself must parse -- {r.message}")
                    self.assertFalse(r.value.resolved, f"{where} should NOT resolve, but did")
                    self.assertTrue(r.value.project.complete, f"{where}: every file it names was read")
                packages += 1
        self.assertGreater(packages, 0)

    def test_every_resolving_package_loads_whole_through_the_loader(self):
        # Through `load`, never a map of every file in the directory: the
        # staged reader decides what to read, and a manifest's own
        # `"palette": "colors.json"` went unread by it.
        root = os.path.join(FIXTURES_DIR, "resolves")
        names = sorted(os.listdir(root))
        self.assertTrue(names)
        for name in names:
            with self.subTest(fixture=f"fixtures/resolves/{name}"):
                r = CuboidyModel.load(os.path.join(root, name))
                self.assertTrue(r.ok, r.message)
                self.assertEqual(r.value.project.diagnostics, ())
                self.assertTrue(r.value.resolved)

    def test_a_manifest_palette_file_colours_the_inline_parts_that_take_it(self):
        # §6.13, both routes: `body` takes the manifest's `colors.json`, `cap`
        # names its own `skins/cap.json`.
        parts = CuboidyModel.load(os.path.join(FIXTURES_DIR, "resolves", "manifest-palette")).value.project.parts
        rgba = lambda rp: [(e.color.r, e.color.g, e.color.b, e.color.a) for e in rp.palette]
        self.assertEqual(rgba(parts["body"]), [(0xC0, 0x39, 0x2B, 255), (0x7F, 0x8C, 0x8D, 255)])
        self.assertEqual(parts["body"].palette[1].material.metallic, 1)
        self.assertEqual(parts["body"].palette[1].material.roughness, 0.3)
        self.assertEqual(rgba(parts["cap"]), [(0x2E, 0x86, 0xDE, 255)])

    def test_an_ambiguous_name_binds_to_nothing(self):
        # §11.6: a runtime that bound one of two candidate shapes would make
        # the answer a fact about its dict rather than about the model.
        p = CuboidyModel.load(os.path.join(FIXTURES_DIR, "project", "duplicate", "part-in-two-files")).value.project
        self.assertNotIn("head", p.parts)
        self.assertEqual([d.name for d in p.duplicates], ["head"])
        self.assertEqual(p.duplicates[0].files, ("a.json", "b.json"))

    def test_a_part_no_file_defines_leaves_its_siblings_bound(self):
        p = CuboidyModel.load(os.path.join(FIXTURES_DIR, "project", "missing", "part-in-no-file")).value.project
        self.assertEqual(list(p.parts), ["head"])
        self.assertEqual([u.name for u in p.unresolved], ["tail"])
        self.assertEqual((p.parts["head"].source.file, p.parts["head"].source.part), ("a.json", "head"))


if __name__ == "__main__":
    unittest.main()
