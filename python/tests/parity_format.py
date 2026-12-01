"""The `transform`, `socket` and `mesh` lines `cuboidy-query --transforms
--sockets --mesh` prints, produced from this package, so the two can be
compared number for number. A port of the C# test assembly's
ParityFormat.cs; it lives with the tests because the CLI is an author's tool
and what the library owes is the numbers.
"""

from __future__ import annotations

import math
import os
from typing import Dict, List, Optional, Tuple

from cuboidy import CuboidyModel, compose_scale, face_normal_to_world, local_point_to_world, scale_mirrors
from cuboidy.mesh import build_mesh

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MODELS_DIR = os.path.join(REPO_ROOT, "models")
FIXTURES_DIR = os.path.join(REPO_ROOT, "fixtures")
# `cuboidy-query`'s own output over every model, written by
# `npm run -w @cuboidy/core dump:parity`. It sits with the C# tests, which
# read it first; it is the reference's output, not the C# port's.
PARITY_DIR = os.path.join(REPO_ROOT, "csharp", "Cuboidy.Tests", "parity")


def round6(n: float) -> float:
    """JavaScript's `Math.round(n * 1e6) / 1e6`: half toward +infinity.
    Python's `round` is banker's (hazard N3)."""
    return math.floor(n * 1e6 + 0.5) / 1e6


def num(n: float) -> str:
    r = round6(n)
    if r == 0:
        r = 0.0  # fold -0 (hazard N4)
    return f"{r:.6f}"


def vec(v) -> str:
    return f"{num(v[0])},{num(v[1])},{num(v[2])}"


def quat(q) -> str:
    return f"{num(q[0])},{num(q[1])},{num(q[2])},{num(q[3])}"


def _rest_scale(model: CuboidyModel, part: str):
    return next((mp.scale for mp in model.manifest.parts if mp.name == part), None)


def transforms_and_sockets(model: CuboidyModel, clip: Optional[str], time: float) -> List[str]:
    poses = model.pose(clip, time) if clip is not None else {}
    lines = []
    for name, frame in model.world_transforms(poses).items():
        pose = poses.get(name)
        # The TOTAL scale, §6.2's rest term times §6.5's, as the reference
        # prints it. (The C# harness prints the posed term alone; no shipped
        # model has a rest scale, so the parity files cannot tell the two
        # apart.)
        scale = compose_scale(_rest_scale(model, name), pose.scale if pose is not None else None) or (1.0, 1.0, 1.0)
        visible = pose.visible if pose is not None else model.rest_visible(name)
        lines.append(
            f"transform {name} pos={vec(frame.pos)} quat={quat(frame.quat)} "
            f"scale={vec(scale)} visible={1 if visible else 0}"
        )
    frames = model.socket_frames(poses)
    if not frames:
        lines.append("sockets: (model publishes none)")
        return lines
    for name in sorted(frames):  # code-point order, as `Array.prototype.sort()` on ASCII
        f = frames[name]
        lines.append(f"socket {name} pos={vec(f.pos)} quat={quat(f.quat)}")
    return lines


def _channel(v: float) -> str:
    # Recover the 8-bit channel before printing, as the reference does.
    return num(round(v * 255) / 255)


def _material_word(m) -> str:
    return f"{num(m.metallic)}:{num(m.roughness)}:{num(m.emissive)}:{'t' if m.translucent else 'o'}"


def _opaque_split_is_sound(mesh) -> bool:
    for g in mesh.groups:
        translucent = 0 <= g.material < len(mesh.materials) and mesh.materials[g.material].translucent
        end = g.start + g.count
        before = end <= mesh.opaque_index_count
        after = g.start >= mesh.opaque_index_count
        if not before and not after:
            return False
        if before == translucent:
            return False
    return True


def _digest(lines: List[str]) -> str:
    """32-bit FNV-1a over each line's UTF-16 code units, a newline after
    each. The lines are ASCII, where a code unit is a byte."""
    data = "".join(line + "\n" for line in lines).encode("ascii")
    h = 0x811C9DC5
    for unit in data:
        h = ((h ^ unit) * 0x01000193) & 0xFFFFFFFF
    return f"{h:08x}"


def mesh_lines(model: CuboidyModel, clip: Optional[str], time: float, with_faces: bool = False) -> List[str]:
    poses = model.pose(clip, time) if clip is not None else {}
    faces: List[str] = []
    part_lines: List[str] = []
    for name, wt in model.world_transforms(poses).items():
        rp = model.project.parts.get(name)
        if rp is None:
            continue
        pose = poses.get(name)
        if not (pose.visible if pose is not None else model.rest_visible(name)):
            part_lines.append(f"mesh-part {name} hidden")
            continue
        # §6.14 is a rest-pose statement: with no pose the seam faces are
        # left out, as the reference's `--mesh` leaves them out.
        mesh = model.build_mesh(name) if not poses else build_mesh(rp.part, rp.palette)
        pivot = rp.part.pivot.pos
        scale = compose_scale(_rest_scale(model, name), pose.scale if pose is not None else None)
        quad_count = len(mesh.positions) // 12
        mat_of_quad = [0] * quad_count
        for g in mesh.groups:
            for i in range(g.start, g.start + g.count):
                mat_of_quad[mesh.indices[i] // 4] = g.material
        opaque_faces = 0
        mirrored = scale_mirrors(scale)
        for f in range(quad_count):
            corners = []
            for c in range(4):
                at = (f * 4 + c) * 3
                p = local_point_to_world(
                    (mesh.positions[at], mesh.positions[at + 1], mesh.positions[at + 2]), pivot, scale, wt
                )
                corners.append(vec(p))
            # §6.5: a mirrored part's faces printed outward and
            # counter-clockwise, as the reference prints them.
            if mirrored:
                corners = [corners[0], corners[3], corners[2], corners[1]]
            n0 = f * 12
            normal = face_normal_to_world((mesh.normals[n0], mesh.normals[n0 + 1], mesh.normals[n0 + 2]), scale, wt)
            m = mesh.materials[mat_of_quad[f]]
            if not m.translucent:
                opaque_faces += 1
            start = min(range(4), key=lambda i: corners[i])
            rotated = corners[start:] + corners[:start]
            faces.append(
                f"face n={vec(normal)} {' '.join(rotated)} "
                f"rgb={_channel(mesh.colors[n0])},{_channel(mesh.colors[n0 + 1])},{_channel(mesh.colors[n0 + 2])} "
                f"a={_channel(mesh.alphas[f * 4])} "
                f"metallic={num(m.metallic)} roughness={num(m.roughness)} emissive={num(m.emissive)}"
            )
        words = ",".join(_material_word(m) for m in mesh.materials) if mesh.materials else "(none)"
        part_lines.append(
            f"mesh-part {name} faces={quad_count} opaque-faces={opaque_faces} "
            f"opaque-split={'ok' if _opaque_split_is_sound(mesh) else 'BROKEN'} materials={words}"
        )
    faces.sort()
    lines = [f"mesh faces={len(faces)} digest={_digest(faces)}"] + part_lines
    if with_faces:
        lines.extend(faces)
    return lines


def read_sections(path: str) -> Dict[str, List[str]]:
    sections: Dict[str, List[str]] = {}
    current: Optional[List[str]] = None
    with open(path, encoding="utf-8") as f:
        for raw in f:
            line = raw.rstrip("\r\n")
            if line.startswith("## "):
                current = []
                sections[line[3:]] = current
                continue
            if line == "":
                continue
            assert current is not None, "a line before the first section header"
            current.append(line)
    return sections


def sections_of(model: CuboidyModel, label: str) -> List[Tuple[str, Optional[str], float]]:
    """`<label> rest`, then every clip in code-point order at
    t = k * duration / 24 for k = -1 .. 25 -- the criterion's sample times."""
    out: List[Tuple[str, Optional[str], float]] = [(f"{label} rest", None, 0.0)]
    for clip in sorted(model.clips):
        duration = model.clips[clip].duration
        for k in range(-1, 26):
            out.append((f"{label} {clip} k={k}", clip, (k * duration) / 24))
    return out


def compare_line(expected: str, actual: str, tolerance: float) -> Tuple[Optional[str], float]:
    """None when the two agree to `tolerance` per number, else why; plus the
    largest difference seen."""
    a = expected.split(" ")
    b = actual.split(" ")
    worst = 0.0
    if len(a) != len(b):
        return f"expected `{expected}` got `{actual}`", worst
    for x, y in zip(a, b):
        if x == y:
            continue
        ea, eb = x.find("="), y.find("=")
        if ea < 0 or ea != eb or x[:ea] != y[:eb]:
            return f"expected `{expected}` got `{actual}`", worst
        na = x[ea + 1:].split(",")
        nb = y[eb + 1:].split(",")
        if len(na) != len(nb):
            return f"expected `{expected}` got `{actual}`", worst
        for p, q in zip(na, nb):
            try:
                va, vb = float(p), float(q)
            except ValueError:
                return f"expected `{expected}` got `{actual}`", worst
            diff = abs(va - vb)
            worst = max(worst, diff)
            if diff > tolerance:
                return f"{x[:ea]} {vb!r} vs reference {va!r} (diff {diff!r})\n  expected `{expected}`\n  got      `{actual}`", worst
    return None, worst
