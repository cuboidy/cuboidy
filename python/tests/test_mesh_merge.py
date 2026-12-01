"""merge_faces: fewer quads, the SAME surface (SPEC §7.4). Every merged quad
cut back into unit faces is exactly what build_mesh emitted, over every
package the parity data covers."""

import json
import os
import unittest

from cuboidy import CuboidyModel
from cuboidy.mesh import build_mesh
from cuboidy.mesh_merge import merge_faces
from cuboidy.render.stage import View, render_scene

from .parity_format import FIXTURES_DIR, MODELS_DIR


def _unit_faces(mesh):
    out = []
    for g in mesh.groups:
        for i in range(g.start, g.start + g.count, 6):
            v = mesh.indices[i]
            corners = [mesh.positions[(v + c) * 3:(v + c) * 3 + 3] for c in range(4)]
            n = tuple(mesh.normals[v * 3:v * 3 + 3])
            axis = next(a for a in range(3) if n[a] != 0)
            u, w = [a for a in range(3) if a != axis]
            colour = ",".join(f"{mesh.colors[v * 3 + a]:.6f}" for a in range(3))
            for i0 in range(int(min(c[u] for c in corners)), int(max(c[u] for c in corners))):
                for j0 in range(int(min(c[w] for c in corners)), int(max(c[w] for c in corners))):
                    out.append(f"{n}@{corners[0][axis]}:{u}={i0},{w}={j0} {colour} a{mesh.alphas[v]} m{g.material}")
    return sorted(out)


def _winding_holds(mesh):
    for q in range(0, len(mesh.indices), 6):
        v = mesh.indices[q]
        p = [mesh.positions[(v + c) * 3:(v + c) * 3 + 3] for c in range(3)]
        e1 = [p[1][i] - p[0][i] for i in range(3)]
        e2 = [p[2][i] - p[0][i] for i in range(3)]
        cross = (e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0])
        n = mesh.normals[v * 3:v * 3 + 3]
        if sum(cross[i] * n[i] for i in range(3)) <= 0:
            return False
    return True


def _packages():
    for name in sorted(os.listdir(MODELS_DIR)):
        yield os.path.join(MODELS_DIR, name)
    resolves = os.path.join(FIXTURES_DIR, "resolves")
    for name in sorted(os.listdir(resolves)):
        yield os.path.join(resolves, name)


class MergeTests(unittest.TestCase):
    def test_the_merged_mesh_covers_exactly_the_faces_build_mesh_emitted(self):
        before = after = 0
        for path in _packages():
            model = CuboidyModel.load(path).value
            for name, rp in model.project.parts.items():
                with self.subTest(package=os.path.basename(path), part=name):
                    mesh = build_mesh(rp.part, rp.palette)
                    merged = merge_faces(mesh)
                    self.assertEqual(_unit_faces(merged), _unit_faces(mesh))
                    self.assertTrue(_winding_holds(merged))
                    self.assertIs(merged.materials, mesh.materials)
                    self.assertEqual([g.material for g in merged.groups], [g.material for g in mesh.groups])
                    opaque = sum(g.count for g in merged.groups if not merged.materials[g.material].translucent)
                    self.assertEqual(merged.opaque_index_count, opaque)
                    before += len(mesh.indices) // 6
                    after += len(merged.indices) // 6
        self.assertLess(after, before * 0.3)

    def test_colours_and_tags_are_kept_apart_and_translucent_faces_left_alone(self):
        def row(cells, colours):
            doc = {"name": "m", "palette": colours,
                   "parts": [{"name": "row", "geometry": {"size": [len(cells), 1, 1], "voxels": [["".join(cells)]]}}]}
            model = CuboidyModel.load_files({"cuboidy.json": json.dumps(doc)}).value
            rp = model.project.parts["row"]
            return build_mesh(rp.part, rp.palette)

        quads = lambda m: len(m.indices) // 6  # noqa: E731
        self.assertEqual(quads(merge_faces(row("0000", ["#FF0000"]))), 6)
        self.assertEqual(quads(merge_faces(row("0011", ["#FF0000", "#0000FF"]))), 10)
        asked = set()

        def tag(x, y, z):
            asked.add((x, y, z))
            return 1 if x < 2 else 2

        self.assertEqual(quads(merge_faces(row("0000", ["#FF0000"]), tag)), 10)
        self.assertEqual(asked, {(0, 0, 0), (1, 0, 0), (2, 0, 0), (3, 0, 0)})
        glass = row("0000", ["#00FF0080"])
        self.assertEqual(quads(merge_faces(glass)), quads(glass))

    def test_a_scene_reports_unit_faces_and_looks_the_same_merged(self):
        model = CuboidyModel.load(os.path.join(MODELS_DIR, "sword")).value
        merged = render_scene(model, camera=View("fr-up"), size=(320, 180))
        unit = render_scene(model, camera=View("fr-up"), size=(320, 180), merge=False)
        self.assertEqual(merged.faces, unit.faces)
        self.assertEqual(merged.sockets, unit.sockets)


if __name__ == "__main__":
    unittest.main()
