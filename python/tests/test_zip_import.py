"""The package imported from a zip, as a file uploaded to a Python-only
sandbox would be: a fresh `python -I` with the zip on `sys.path` and nothing
else, loading a model, posing it and rendering it."""

import os
import subprocess
import sys
import tempfile
import unittest
import zipfile

from .parity_format import MODELS_DIR

PACKAGE_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "cuboidy")

SCRIPT = r"""
import sys
sys.path.insert(0, sys.argv[1])
import cuboidy
from cuboidy.render import render_snapshots
assert cuboidy.__file__.startswith(sys.argv[1]), cuboidy.__file__
m = cuboidy.CuboidyModel.load(sys.argv[2]).value
png = render_snapshots(m, m.pose("walk", 0.5), angles="fr-up", sheet=False).tiles[0][2]
print(m.name, m.resolved, len(m.placements()), len(png) > 1000)
"""


def build_zip(path: str) -> None:
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for folder, dirs, files in os.walk(PACKAGE_DIR):
            dirs[:] = [d for d in dirs if d != "__pycache__"]
            for name in sorted(files):
                if name.endswith(".py"):
                    full = os.path.join(folder, name)
                    z.write(full, os.path.relpath(full, os.path.dirname(PACKAGE_DIR)))


class ZipImportTests(unittest.TestCase):
    def test_the_package_runs_from_a_zip_in_an_isolated_interpreter(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive = os.path.join(tmp, "cuboidy.zip")
            build_zip(archive)
            out = subprocess.run(
                [sys.executable, "-I", "-c", SCRIPT, archive, os.path.join(MODELS_DIR, "knight")],
                capture_output=True, text=True, cwd=tmp, timeout=120,
            )
            self.assertEqual(out.returncode, 0, out.stderr)
            self.assertEqual(out.stdout.split(), ["knight", "True", "18", "True"])


if __name__ == "__main__":
    unittest.main()
