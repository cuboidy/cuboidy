"""SPEC §6.16: a consumer's own data on the manifest, a part or an animation.
The reader keeps it as JSON and nothing else reads it. The shared fixtures
carry the codes; this checks the values, and that a model with extensions is
the same model without them."""

import io
import json
import os
import unittest

from cuboidy import EXTENSION_DEPTH_MAX, CuboidyModel, parse_manifest_text

from .parity_format import FIXTURES_DIR, mesh_lines, transforms_and_sockets

FIXTURE = os.path.join(FIXTURES_DIR, "resolves", "extensions")


def _model(extra: str) -> str:
    return '{ "name": "m", "parts": [{ "name": "a" }]' + extra + " }"


def _nest(levels: int) -> str:
    v = "1"
    for _ in range(levels):
        v = "[" + v + "]"
    return v


def _code(text: str) -> str:
    r = parse_manifest_text(text)
    return "ok" if r.ok else r.code


def _fixture_files():
    out = {}
    for root, _, names in os.walk(FIXTURE):
        for name in names:
            path = os.path.join(root, name)
            rel = os.path.relpath(path, FIXTURE).replace(os.sep, "/")
            with io.open(path, encoding="utf-8", newline="") as f:
                out[rel] = f.read()
    return out


def _stripped(files):
    out = {}
    for rel, text in files.items():
        doc = json.loads(text)
        doc.pop("extensions", None)
        if isinstance(doc.get("parts"), list):
            for p in doc["parts"]:
                p.pop("extensions", None)
        for clip in (doc.get("animations") or {}).values():
            if isinstance(clip, dict):
                clip.pop("extensions", None)
        out[rel] = json.dumps(doc)
    return out


class ExtensionsTests(unittest.TestCase):
    def test_the_fixture_reads_back_at_all_three_places(self):
        model = CuboidyModel.load(FIXTURE).value
        m = model.manifest
        self.assertEqual(list(m.extensions), ["acme", "zeta"])
        self.assertEqual(m.extensions["acme"]["label"], "宝箱 \U0001F381")
        self.assertEqual(m.extensions["acme"]["nested"], {"a": {"b": [1, {"c": "deep"}]}})
        self.assertEqual(m.extensions["zeta"], 0)
        self.assertEqual(m.parts[0].extensions, {"acme": {"role": "body", "tags": ["solid", 3, True, None]}})
        self.assertIsNone(m.parts[1].extensions)
        self.assertEqual(m.animations["open"].inline.extensions, {"acme": {"sound": "creak", "at": 0.25}})
        # The clip in its own file is the same object, extensions included.
        self.assertEqual(model.project.external_anims["spin"].anim.extensions, {"acme": {"loopSound": "whirr"}})

    def test_any_json_is_a_value_and_empty_is_allowed(self):
        for value in ["null", "0", "-1.5", "true", '"t"', "[]", "{}", '[1, "a", { "b": null }]']:
            self.assertEqual(_code(_model(f', "extensions": {{ "acme": {value} }}')), "ok", value)
        self.assertEqual(_code(_model(', "extensions": {}')), "ok")

    def test_the_bounds_are_the_references_bounds(self):
        self.assertEqual(_code(_model(f', "extensions": {{ "acme": {_nest(EXTENSION_DEPTH_MAX)} }}')), "ok")
        self.assertEqual(
            _code(_model(f', "extensions": {{ "acme": {_nest(EXTENSION_DEPTH_MAX + 1)} }}')), "invalid-value"
        )
        for bad in ["5", '"acme"', '["acme"]', "null", '{ "my game": 1 }', '{ "9lives": 1 }']:
            self.assertEqual(_code(_model(f', "extensions": {bad}')), "invalid-value", bad)
        self.assertEqual(_code(_model(r', "extensions": { "acme": { "s": "a \ud83d" } }')), "invalid-value")
        self.assertEqual(_code(_model(r', "extensions": { "acme": { "\udc00": 1 } }')), "invalid-value")
        self.assertEqual(_code(_model(r', "extensions": { "acme": "🎁" }')), "ok")

    def test_only_three_places_carry_them(self):
        socket = (
            '{ "name": "m", "parts": [{ "name": "a" }], '
            '"sockets": { "w": { "part": "a", "socket": "s", "extensions": {} } } }'
        )
        self.assertEqual(_code(socket), "unknown")
        track = (
            '{ "name": "m", "parts": [{ "name": "a" }], "animations": { "idle": '
            '{ "duration": 1.0, "loop": true, "parts": { "a": { "0.0": { "extensions": {} } } } } } }'
        )
        self.assertEqual(_code(track), "unknown")

    def test_the_fixture_poses_and_meshes_as_the_same_package_without_them(self):
        files = _fixture_files()
        with_ = CuboidyModel.load_files(files).value
        without = CuboidyModel.load_files(_stripped(files)).value
        self.assertTrue(with_.resolved and without.resolved)
        for clip, t in [(None, 0.0), ("open", 0.25), ("open", 0.5), ("spin", 0.7)]:
            self.assertEqual(transforms_and_sockets(with_, clip, t), transforms_and_sockets(without, clip, t))
            self.assertEqual(mesh_lines(with_, clip, t, True), mesh_lines(without, clip, t, True))


if __name__ == "__main__":
    unittest.main()
