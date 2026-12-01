"""Write the addon into a cuboidy-godot checkout. One way only.

    python godot/publish.py [path/to/cuboidy-godot]     (default: ../cuboidy-godot beside this repo)

The addon's source is `godot/addons/cuboidy/` in THIS repository, and nowhere
else. cuboidy-godot is where it is shown (the demo) and where the Godot Asset
Library takes it from; nothing there is edited by hand. This script:

  1. replaces cuboidy-godot's `addons/cuboidy/` with this one, file for file --
     a file removed here is removed there;
  2. replaces each `demo/models/<name>/` with the model of that name under
     `models/` here, as git tracks it (so no snapshots or scratch files);
  3. prints what changed, and commits nothing.

Then, in cuboidy-godot: build, look at the demo, and commit with the cuboidy
commit the copy came from (it is printed at the end).

Standard library only, like the rest of the Python here.
"""

from __future__ import annotations

import filecmp
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
ADDON = os.path.join(HERE, "addons", "cuboidy")


def _tracked(paths):
    """Files git tracks under `paths`, relative to the repository."""
    out = subprocess.run(["git", "ls-files", "-z", "--", *paths], cwd=REPO, check=True,
                         capture_output=True).stdout.decode("utf-8")
    return [p for p in out.split("\0") if p]


def _replace_dir(source_files, source_root, target_dir):
    """Make `target_dir` hold exactly `source_files` (paths under
    `source_root`). Returns (added, changed, removed)."""
    wanted = {os.path.relpath(os.path.join(REPO, f), source_root).replace(os.sep, "/") for f in source_files}
    existing = set()
    if os.path.isdir(target_dir):
        for root, _, names in os.walk(target_dir):
            for name in names:
                existing.add(os.path.relpath(os.path.join(root, name), target_dir).replace(os.sep, "/"))
    added, changed, removed = [], [], []
    for rel in sorted(existing - wanted):
        os.remove(os.path.join(target_dir, *rel.split("/")))
        removed.append(rel)
    for rel in sorted(wanted):
        src = os.path.join(source_root, *rel.split("/"))
        dst = os.path.join(target_dir, *rel.split("/"))
        if os.path.exists(dst):
            if filecmp.cmp(src, dst, shallow=False):
                continue
            changed.append(rel)
        else:
            added.append(rel)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copyfile(src, dst)
    # Directories a removal left empty.
    for root, dirs, files in os.walk(target_dir, topdown=False):
        if root != target_dir and not dirs and not files:
            os.rmdir(root)
    return added, changed, removed


def main(argv):
    target = os.path.abspath(argv[1] if len(argv) > 1 else os.path.join(REPO, "..", "cuboidy-godot"))
    if not os.path.isfile(os.path.join(target, "project.godot")) or not os.path.isdir(os.path.join(target, "demo")):
        print(f"publish.py: {target} is not a cuboidy-godot checkout", file=sys.stderr)
        return 2

    report = []
    addon_files = _tracked(["godot/addons/cuboidy"])
    if not addon_files:
        print("publish.py: git tracks nothing under godot/addons/cuboidy", file=sys.stderr)
        return 2
    report.append(("addons/cuboidy", _replace_dir(addon_files, ADDON, os.path.join(target, "addons", "cuboidy"))))

    models_root = os.path.join(REPO, "models")
    for name in sorted(os.listdir(models_root)):
        files = _tracked([f"models/{name}"])
        if not files:
            continue
        report.append((f"demo/models/{name}",
                       _replace_dir(files, os.path.join(models_root, name),
                                    os.path.join(target, "demo", "models", name))))

    for where, (added, changed, removed) in report:
        for verb, rels in (("added", added), ("changed", changed), ("removed", removed)):
            for rel in rels:
                print(f"  {verb:8} {where}/{rel}")
    total = sum(len(a) + len(c) + len(r) for _, (a, c, r) in report)
    head = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=REPO, check=True,
                          capture_output=True, text=True).stdout.strip()
    dirty = subprocess.run(["git", "status", "--porcelain", "--", "godot/addons", "models"], cwd=REPO,
                           check=True, capture_output=True, text=True).stdout.strip()
    print(f"{total} file(s) written into {target} from cuboidy {head}"
          + (" -- WITH UNCOMMITTED CHANGES here; commit them first" if dirty else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
