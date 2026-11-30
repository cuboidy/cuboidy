"""The positive half of the contract, and the runtime against the reference.

`models/`: every shipped model loads clean and fully resolved.

`csharp/Cuboidy.Tests/parity/{runtime,mesh}.txt` are `cuboidy-query`'s own
output over every model, every clip, and 27 sample times per clip
(t = k * duration / 24, k = -1 .. 25), written by
`npm run -w @cuboidy/core dump:parity`. The rig lines are compared as parsed
doubles with the C# port's 2e-6 tolerance; the mesh lines -- a face count, a
digest over the sorted face lines, and each part's material list in §7.4's
order -- exactly.
"""

import os
import unittest

from cuboidy import CuboidyModel

from .parity_format import (
    FIXTURES_DIR,
    MODELS_DIR,
    PARITY_DIR,
    compare_line,
    mesh_lines,
    read_sections,
    sections_of,
    transforms_and_sockets,
)

TOLERANCE = 2e-6

MODELS = ["fox", "herbalist", "knight", "koi", "orrery", "owl", "submersible", "sword", "windmill"]


def _models():
    """Every package `parity/` has a section for, labelled as
    `dump-parity.ts` labels them: each model by name, then each positive
    fixture as `resolves/<name>`."""
    for name in sorted(os.listdir(MODELS_DIR)):
        yield name, CuboidyModel.load(os.path.join(MODELS_DIR, name)).value
    resolves = os.path.join(FIXTURES_DIR, "resolves")
    for name in sorted(os.listdir(resolves)):
        yield f"resolves/{name}", CuboidyModel.load(os.path.join(resolves, name)).value


class ModelTests(unittest.TestCase):
    def test_the_gallery_is_the_nine_models(self):
        self.assertEqual(sorted(os.listdir(MODELS_DIR)), MODELS)

    def test_every_shipped_model_loads_clean_and_resolved(self):
        for name in MODELS:
            with self.subTest(model=name):
                r = CuboidyModel.load(os.path.join(MODELS_DIR, name))
                self.assertTrue(r.ok, r.message)
                m = r.value
                self.assertEqual(m.project.diagnostics, ())
                self.assertTrue(m.resolved)
                self.assertEqual([p.name for p in m.placements()], list(m.project.parts))

    def test_the_submersible_keeps_its_materials(self):
        # The only shipped model with §7.4 materials: a reader that threw the
        # object form away would pass everything else.
        m = CuboidyModel.load(os.path.join(MODELS_DIR, "submersible")).value
        materials = {e.material for rp in m.project.parts.values() for e in rp.palette}
        self.assertTrue(any(mat.metallic > 0 or mat.emissive > 0 for mat in materials))


class ParityTests(unittest.TestCase):
    def _check(self, file, produce, compare):
        reference = read_sections(os.path.join(PARITY_DIR, file))
        failures = []
        seen = set()
        compared = 0
        for name, model in _models():
            for label, clip, t in sections_of(model, name):
                seen.add(label)
                expected = reference.get(label)
                if expected is None:
                    failures.append(f"[{label}] has no section in the reference")
                    continue
                lines = produce(model, clip, t)
                if len(lines) != len(expected):
                    failures.append(f"[{label}] {len(lines)} lines, reference has {len(expected)}")
                    continue
                for e, a in zip(expected, lines):
                    problem = compare(e, a)
                    if problem:
                        failures.append(f"[{label}] {problem}")
                    compared += 1
        for label in reference:
            if label not in seen:
                failures.append(f"[{label}] is in the reference and was not produced")
        self.assertEqual(failures[:30], [])
        self.assertGreater(compared, 0)

    def test_every_transform_and_socket_matches_the_reference(self):
        self._check("runtime.txt", transforms_and_sockets, lambda e, a: compare_line(e, a, TOLERANCE)[0])

    def test_every_face_set_and_material_list_matches_the_reference(self):
        self._check("mesh.txt", mesh_lines, lambda e, a: None if e == a else f"\n  expected `{e}`\n  got      `{a}`")


if __name__ == "__main__":
    unittest.main()
