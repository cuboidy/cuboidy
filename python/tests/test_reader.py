"""Where a literal translation into Python reads a document differently from
the reference: each case here is one `json`, `float` or `str` behaviour that
is not `JSON.parse`'s or JavaScript's."""

import json
import unittest

from cuboidy import (
    INVALID_VALUE,
    MISSING,
    WRONG_ARITY,
    CuboidyError,
    CuboidyModel,
    load,
    parse_geometry_text,
    parse_manifest_text,
)

PART = {"name": "a", "size": [1, 1, 1], "voxels": [["0"]]}


def geometry(**top):
    doc = {"palette": ["#FF0000"], "parts": [dict(PART)]}
    doc.update(top)
    return doc


def manifest(**top):
    doc = {"name": "m", "parts": [{"name": "a", "geometry": {"size": [1, 1, 1], "voxels": [["0"]], "palette": ["#fff"]}}]}
    doc.update(top)
    return doc


class ReaderTests(unittest.TestCase):
    def test_json_constants_python_accepts_are_not_json(self):
        # `json.loads` reads NaN / Infinity; `JSON.parse` refuses them.
        for literal in ("NaN", "Infinity", "-Infinity"):
            text = json.dumps(geometry()).replace('"size": [1, 1, 1]', f'"size": [1, 1, {literal}]')
            r = parse_geometry_text(text)
            self.assertFalse(r.ok, literal)
            self.assertEqual(r.code, INVALID_VALUE)
            self.assertIn("JSON", r.message)

    def test_an_overflowing_number_is_not_finite(self):
        r = parse_geometry_text(json.dumps(geometry()).replace('"size": [1, 1, 1]', '"size": [1, 1, 1e400]'))
        self.assertEqual((r.ok, r.code), (False, INVALID_VALUE))

    def test_a_bom_is_refused(self):
        r = parse_geometry_text("﻿" + json.dumps(geometry()))
        self.assertEqual((r.ok, r.code), (False, INVALID_VALUE))

    def test_true_is_not_a_number(self):
        # `bool` is a subclass of `int` in Python.
        doc = geometry()
        doc["parts"][0]["size"] = [True, 1, 1]
        r = parse_geometry_text(json.dumps(doc))
        self.assertEqual((r.ok, r.code), (False, INVALID_VALUE))

    def test_a_decimal_literal_is_an_integer(self):
        doc = geometry()
        doc["parts"][0]["size"] = [1.0, 1, 1]
        self.assertTrue(parse_geometry_text(json.dumps(doc)).ok)

    def test_an_identifier_with_a_trailing_newline_is_refused(self):
        # Python's `$` matches before a trailing newline (hazard S1).
        doc = geometry()
        doc["parts"][0]["name"] = "a\n"
        self.assertEqual(parse_geometry_text(json.dumps(doc)).code, INVALID_VALUE)

    def test_duplicate_keys_are_last_wins(self):
        text = '{"parts": [], "palette": ["#000"], "parts": [{"name": "a", "size": [1,1,1], "voxels": [["0"]]}]}'
        self.assertTrue(parse_geometry_text(text).ok)

    def test_an_empty_parts_list_is_missing(self):
        self.assertEqual(parse_geometry_text(json.dumps(geometry(parts=[]))).code, MISSING)

    def test_a_description_with_half_a_surrogate_pair_is_not_text(self):
        text = json.dumps(manifest(description="x")).replace('"x"', '"x\\ud83d"')
        self.assertEqual(parse_manifest_text(text).code, INVALID_VALUE)

    def test_a_description_counts_code_points(self):
        # An escaped pair is one code point, as in the reference.
        pair = json.dumps(manifest(description="x" * 199 + "Z")).replace("Z", "\\ud83d\\ude00")
        self.assertTrue(parse_manifest_text(pair).ok)
        self.assertEqual(parse_manifest_text(json.dumps(manifest(description="x" * 201))).code, WRONG_ARITY)

    def test_a_time_key_needs_its_point(self):
        anim = {"duration": 1.0, "loop": True, "parts": {"a": {"0.0": {}, "1": {}}}}
        self.assertEqual(parse_manifest_text(json.dumps(manifest(animations={"go": anim}))).code, INVALID_VALUE)

    def test_a_failed_result_raises_with_its_code(self):
        r = parse_geometry_text("{")
        with self.assertRaises(CuboidyError) as caught:
            r.value
        self.assertEqual(caught.exception.code, INVALID_VALUE)


class LoaderTests(unittest.TestCase):
    def test_a_one_file_model_loads_from_its_text(self):
        m = CuboidyModel.load_files({"cuboidy.json": json.dumps(manifest())}).value
        self.assertTrue(m.resolved)
        self.assertEqual(list(m.project.parts), ["a"])
        self.assertIsNone(m.project.parts["a"].source)

    def test_files_beside_the_manifest_are_found_by_their_paths(self):
        files = {
            "cuboidy.json": json.dumps({"name": "m", "geometry": ["parts/body.json"], "parts": [{"name": "a"}]}),
            "parts/body.json": json.dumps({"palette": "colors.json", "parts": [PART]}),
            "parts/colors.json": json.dumps({"colors": ["#00FF00"]}),
        }
        m = CuboidyModel.load_files(files).value
        self.assertTrue(m.resolved)
        self.assertEqual(m.project.parts["a"].palette[0].color, (0, 255, 0, 255))

    def test_without_a_manifest_there_is_no_package(self):
        r = CuboidyModel.load_files({"voxels.json": "{}"})
        self.assertEqual((r.ok, r.code), (False, MISSING))

    def test_load_reads_through_the_reader_it_is_given(self):
        # The same walk over any storage; the directory is only a label.
        texts = {
            "cuboidy.json": json.dumps({"name": "m", "palette": "colors.json", "parts": [
                {"name": "a", "geometry": {"size": [1, 1, 1], "voxels": [["0"]]}}]}),
            "colors.json": json.dumps({"colors": ["#FF0000"]}),
        }
        asked = []

        def read(path):
            asked.append(path)
            return texts.get(path)

        r = load("res://nowhere", read)
        self.assertTrue(r.ok, r.message)
        self.assertEqual(r.value.directory, "res://nowhere")
        self.assertTrue(r.value.project.resolved)
        self.assertEqual(asked, ["cuboidy.json", "colors.json"])

    def test_load_reports_an_absent_manifest_against_the_directory(self):
        r = load("res://models/gone", lambda path: None)
        self.assertEqual((r.code, r.message), (MISSING, "cannot read res://models/gone/cuboidy.json"))


if __name__ == "__main__":
    unittest.main()
