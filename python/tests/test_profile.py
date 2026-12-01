"""Profiles: a game's requirements as data, drawn and reported, never judged."""

import contextlib
import io
import json
import os
import shutil
import tempfile
import unittest

from cuboidy.profile import ProfileError, check_profile, load_model, main, run_profile

from .parity_format import MODELS_DIR, REPO_ROOT

EXAMPLE = os.path.join(REPO_ROOT, "docs", "profiles", "example.json")


def _profile(**extra):
    p = {"cuboidyProfile": 1, "name": "t"}
    p.update(extra)
    return p


class ProfileShapeTests(unittest.TestCase):
    def test_the_header_names_the_format_and_its_version(self):
        check_profile(_profile())
        for bad in ({}, {"cuboidyProfile": 2}, [], "x"):
            with self.assertRaises(ProfileError, msg=repr(bad)):
                check_profile(bad)

    def test_scene_names_are_file_names_and_unique(self):
        with self.assertRaises(ProfileError):
            check_profile(_profile(scenes=[{"name": "../up"}]))
        with self.assertRaises(ProfileError):
            check_profile(_profile(scenes=[{"name": "a"}, {"name": "a"}]))

    def test_keys_it_does_not_know_are_the_games_own(self):
        check_profile(_profile(acme={"eyeHeight": 26}, scenes=[{"name": "a", "acmeRule": "x"}]))


class ProfileRunTests(unittest.TestCase):
    def setUp(self):
        self.knight = load_model(os.path.join(MODELS_DIR, "knight"))
        self.sword = load_model(os.path.join(MODELS_DIR, "sword"))
        self.out = tempfile.mkdtemp(prefix="cuboidy-profile-")

    def tearDown(self):
        shutil.rmtree(self.out, ignore_errors=True)

    def test_clips_are_reported_beside_what_was_asked(self):
        profile = _profile(clips={
            "walk": {"required": True, "loop": True, "duration": 2.0},
            "idle": {"required": True},
            "look_hold": {"fallback": "look"},
            "look": {"fallback": "walk"},
        })
        clips = run_profile(self.knight, profile)["clips"]
        self.assertEqual(clips["walk"], {"present": True, "duration": 1.0, "loop": True,
                                         "asked": {"required": True, "loop": True, "duration": 2.0}})
        # No verdict: a required clip that is absent is reported absent.
        self.assertEqual(clips["idle"], {"present": False, "asked": {"required": True}})
        self.assertEqual(clips["look_hold"]["standsIn"], "walk")

    def test_scenes_are_drawn_with_what_they_found(self):
        profile = _profile(
            clips={"hold": {"fallback": "walk"}},
            scenes=[
                {"name": "side", "layers": [{"clip": "walk", "phase": 0.25}],
                 "held": [{"item": "sword", "socket": "weapon"}], "camera": "side", "size": [320, 180],
                 "note": "the sword in the hand"},
                {"name": "eye", "layers": [{"clip": "hold", "time": 0.1}, {"clip": "wave", "mode": "once"}],
                 "camera": {"type": "eye", "at": [0, 26, 0], "pitch": -40}, "size": [320, 180],
                 "only": ["arm-r", "forearm-r", "hand-r"]},
                {"name": "lost", "held": [{"item": "sword", "socket": "tail"}], "size": [160, 90]},
            ],
        )
        report = run_profile(self.knight, profile, self.out, items={"sword": self.sword})
        side, eye, lost = report["scenes"]

        self.assertEqual(side["file"], "side.png")
        self.assertEqual(side["layers"], [{"clip": "walk", "mode": "base", "time": 0.25}])
        self.assertEqual(side["note"], "the sword in the hand")
        self.assertEqual(side["size"], [320, 180])
        self.assertTrue(side["sockets"]["weapon"]["inView"])

        self.assertEqual(eye["layers"][0], {"clip": "hold", "mode": "base", "playedAs": "walk", "time": 0.1})
        self.assertEqual(eye["layers"][1], {"clip": "wave", "mode": "once", "missing": True})

        # A socket the model does not publish is a fact about the scene, and
        # the scene is drawn without the item.
        self.assertIn("publishes no socket", lost["held"][0]["error"])
        self.assertEqual(lost["file"], "lost.png")

        for name in ("side.png", "eye.png", "lost.png", "report.json"):
            self.assertTrue(os.path.isfile(os.path.join(self.out, name)), name)
        with io.open(os.path.join(self.out, "report.json"), encoding="utf-8") as f:
            self.assertEqual(json.load(f), report)
        # Nothing in it is a verdict.
        self.assertNotIn("pass", json.dumps(report).lower())

    def test_a_camera_it_cannot_place_is_reported_not_raised(self):
        report = run_profile(self.knight, _profile(scenes=[{"name": "a", "camera": {"type": "eye"}}]))
        self.assertIn("needs `at` or `socket`", report["scenes"][0]["error"])

    def test_the_shipped_example_runs_from_the_command_line(self):
        printed = io.StringIO()
        with contextlib.redirect_stdout(printed):
            code = main([os.path.join(MODELS_DIR, "knight"), EXAMPLE, "--out", self.out])
        self.assertIn("walk-side: walk-side.png", printed.getvalue())
        self.assertEqual(code, 0)
        with io.open(os.path.join(self.out, "report.json"), encoding="utf-8") as f:
            report = json.load(f)
        self.assertEqual(report["model"], "knight")
        self.assertTrue(all("file" in s for s in report["scenes"]), report["scenes"])

    def test_a_one_file_model_loads_from_its_cuboidy_json(self):
        model = load_model(os.path.join(REPO_ROOT, "ts", "testdata", "inline", "cuboidy.json"))
        self.assertTrue(model.resolved)


if __name__ == "__main__":
    unittest.main()
