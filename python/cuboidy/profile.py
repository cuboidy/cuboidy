"""A game's requirements, as data: a PROFILE. The game says which clips it plays
and which scenes it shows; this draws those scenes from a model and says what
it found. It does not say whether the model passes -- that is the game's call,
made from the pictures and the facts, by its own rules.

    python -m cuboidy.profile <model dir | cuboidy.json> <profile.json> [--out DIR]

writes one PNG per scene and `report.json` into DIR (default: `profile-out`).
The format is described in docs/game-profiles.md. In short:

    {
      "cuboidyProfile": 1,
      "name": "acme-hero",
      "clips":  { "walk": { "required": true, "loop": true, "duration": 1.0 },
                  "look_hold": { "fallback": "look" } },
      "items":  { "sword": "items/sword" },
      "scenes": [ { "name": "walk-side", "layers": [{ "clip": "walk", "time": 0.25 }],
                    "held": [{ "item": "sword", "socket": "hand-r" }], "camera": "side" } ]
    }

Every other key, at any level, is the game's own: kept in the profile, read
by nothing here.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import re
import sys
from typing import Any, Dict, List, Mapping, Optional, Tuple

from .layers import Layer
from .model import CuboidyModel
from .render.stage import DEFAULT_SIZE, Eye, Held, SceneImage, View, render_scene

PROFILE_VERSION = 1
_SCENE_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*")


class ProfileError(ValueError):
    """The profile itself is not one this reader understands."""


def load_profile(path: str) -> Dict[str, Any]:
    with io.open(path, encoding="utf-8") as f:
        profile = json.load(f)
    check_profile(profile)
    return profile


def check_profile(profile: Any) -> None:
    """The shape this reader relies on, and nothing more."""
    if not isinstance(profile, dict):
        raise ProfileError("a profile is a JSON object")
    version = profile.get("cuboidyProfile")
    if version != PROFILE_VERSION:
        raise ProfileError(f'"cuboidyProfile" must be {PROFILE_VERSION} (got {version!r})')
    for key, kind in (("clips", dict), ("items", dict), ("scenes", list)):
        if key in profile and not isinstance(profile[key], kind):
            raise ProfileError(f'"{key}" must be a JSON {"object" if kind is dict else "array"}')
    seen = set()
    for i, scene in enumerate(profile.get("scenes", [])):
        if not isinstance(scene, dict):
            raise ProfileError(f"scenes[{i}] must be an object")
        name = scene.get("name")
        if not isinstance(name, str) or not _SCENE_NAME.fullmatch(name):
            raise ProfileError(f"scenes[{i}].name must be a file-safe name (letters, digits, _ . -)")
        if name in seen:
            raise ProfileError(f'two scenes are named "{name}"')
        seen.add(name)


def load_model(path: str) -> CuboidyModel:
    """A package directory, or one `cuboidy.json` (a one-file model)."""
    if os.path.isdir(path):
        r = CuboidyModel.load(path)
    else:
        with io.open(path, encoding="utf-8", newline="") as f:
            r = CuboidyModel.load_files({"cuboidy.json": f.read()})
    if not r.ok:
        raise ValueError(f"{path}: {r.code}: {r.message}")
    return r.value


def run_profile(
    model: CuboidyModel,
    profile: Mapping[str, Any],
    out_dir: Optional[str] = None,
    base_dir: str = ".",
    items: Optional[Mapping[str, CuboidyModel]] = None,
) -> Dict[str, Any]:
    """Draw every scene of `profile` from `model`. Returns the report (and,
    with `out_dir`, writes `<scene>.png` and `report.json` there). `items`
    supplies held models by name; otherwise the profile's `items` paths are
    loaded relative to `base_dir`."""
    check_profile(profile)
    clips_spec: Mapping[str, Any] = profile.get("clips", {})
    loaded: Dict[str, CuboidyModel] = dict(items or {})

    def item(name: str) -> CuboidyModel:
        if name not in loaded:
            path = profile.get("items", {}).get(name)
            if not isinstance(path, str):
                raise ValueError(f'no item "{name}" in the profile\'s "items"')
            loaded[name] = load_model(os.path.join(base_dir, path))
        return loaded[name]

    report: Dict[str, Any] = {
        "profile": profile.get("name"),
        "model": model.name,
        "resolved": model.resolved,
        "clips": _clip_facts(model, clips_spec),
        "scenes": [],
    }
    if out_dir is not None:
        os.makedirs(out_dir, exist_ok=True)
    for spec in profile.get("scenes", []):
        report["scenes"].append(_run_scene(model, spec, clips_spec, item, out_dir))
    if out_dir is not None:
        with io.open(os.path.join(out_dir, "report.json"), "w", encoding="utf-8", newline="\n") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
            f.write("\n")
    return report


def _clip_facts(model: CuboidyModel, spec: Mapping[str, Any]) -> Dict[str, Any]:
    """For every clip the profile names, and every clip the model has: what the
    profile asks, beside what the model has. No verdict."""
    out: Dict[str, Any] = {}
    for name in list(spec) + [c for c in model.clips if c not in spec]:
        asked = spec.get(name)
        clip = model.clips.get(name)
        entry: Dict[str, Any] = {"present": clip is not None}
        if clip is not None:
            entry["duration"] = clip.duration
            entry["loop"] = clip.loop
        if isinstance(asked, dict):
            entry["asked"] = {k: asked[k] for k in ("required", "loop", "duration", "fallback") if k in asked}
            if clip is None and "fallback" in asked:
                used = _resolve_clip(model, name, spec)
                entry["standsIn"] = used
        else:
            entry["asked"] = None
        out[name] = entry
    return out


def _resolve_clip(model: CuboidyModel, name: str, spec: Mapping[str, Any]) -> Optional[str]:
    """The clip a layer naming `name` plays: itself, else its `fallback`
    chain, else None."""
    seen = set()
    while name not in model.clips:
        if name in seen:
            return None
        seen.add(name)
        asked = spec.get(name)
        nxt = asked.get("fallback") if isinstance(asked, dict) else None
        if not isinstance(nxt, str):
            return None
        name = nxt
    return name


def _camera(raw: Any):
    if raw is None:
        return View()
    if isinstance(raw, str):
        return View(raw)
    if not isinstance(raw, dict):
        raise ValueError("camera must be an angle name or an object")
    kind = raw.get("type", "view")
    if kind == "view":
        return View(raw.get("angle", "front"))
    if kind == "eye":
        at = raw.get("at")
        return Eye(
            at=tuple(float(v) for v in at) if at is not None else None,
            socket=raw.get("socket"),
            yaw=float(raw.get("yaw", 0.0)),
            pitch=float(raw.get("pitch", 0.0)),
            fov=float(raw.get("fov", 60.0)),
            near=float(raw.get("near", 0.5)),
        )
    raise ValueError(f'unknown camera type "{kind}" (view or eye)')


def _run_scene(model, spec, clips_spec, item, out_dir) -> Dict[str, Any]:
    name = spec["name"]
    entry: Dict[str, Any] = {"name": name}
    if "note" in spec:
        entry["note"] = spec["note"]
    layers: List[Layer] = []
    used: List[Dict[str, Any]] = []
    for raw in spec.get("layers", []):
        asked = raw.get("clip")
        clip = _resolve_clip(model, asked, clips_spec) if isinstance(asked, str) else None
        fact: Dict[str, Any] = {"clip": asked, "mode": raw.get("mode", "base")}
        if clip is None:
            fact["missing"] = True
            used.append(fact)
            continue
        if clip != asked:
            fact["playedAs"] = clip
        duration = model.clips[clip].duration
        time = float(raw["phase"]) * duration if "phase" in raw else float(raw.get("time", 0.0))
        fact["time"] = time
        parts = raw.get("parts")
        layers.append(Layer(clip, time, raw.get("mode", "base"), tuple(parts) if parts is not None else None))
        used.append(fact)
    entry["layers"] = used

    held: List[Held] = []
    held_facts = []
    for raw in spec.get("held", []):
        fact = {"item": raw.get("item"), "socket": raw.get("socket")}
        try:
            held.append(Held(item(raw["item"]), raw["socket"]))
        except (KeyError, ValueError, OSError) as e:
            fact["error"] = str(e)
        held_facts.append(fact)
    published = set(model.socket_frames())
    kept = []
    for h, fact in zip(held, [f for f in held_facts if "error" not in f]):
        if h.socket in published:
            kept.append(h)
        else:
            fact["error"] = f'the model publishes no socket "{h.socket}"'
    if held_facts:
        entry["held"] = held_facts

    try:
        camera = _camera(spec.get("camera"))
        size = tuple(spec.get("size", DEFAULT_SIZE))
        image: SceneImage = render_scene(model, layers, kept, camera, size=(int(size[0]), int(size[1])),
                                         only=spec.get("only"), merge=spec.get("merge", True) is not False)
    except (KeyError, ValueError) as e:
        entry["error"] = str(e)
        return entry
    entry["camera"] = spec.get("camera", "front")
    entry["size"] = [image.width, image.height]
    entry["faces"] = image.faces
    entry["bounds"] = {"min": list(image.min), "max": list(image.max)}
    entry["sockets"] = {
        n: {"world": [round(v, 4) for v in f.world], "screen": list(f.screen) if f.screen else None,
            "inView": f.in_view}
        for n, f in image.sockets.items()
    }
    if out_dir is not None:
        file = f"{name}.png"
        with open(os.path.join(out_dir, file), "wb") as f:
            f.write(image.png)
        entry["file"] = file
    return entry


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m cuboidy.profile",
        description="Draw a game profile's scenes from a model, and report what was found. Judges nothing.",
    )
    parser.add_argument("model", help="a package directory, or a one-file model's cuboidy.json")
    parser.add_argument("profile", help="the profile JSON (docs/game-profiles.md)")
    parser.add_argument("--out", default="profile-out", help="where the PNGs and report.json go")
    args = parser.parse_args(argv)
    try:
        model = load_model(args.model)
        profile = load_profile(args.profile)
    except (OSError, ValueError) as e:
        print(f"cuboidy.profile: {e}", file=sys.stderr)
        return 2
    report = run_profile(model, profile, args.out, base_dir=os.path.dirname(os.path.abspath(args.profile)))
    for scene in report["scenes"]:
        status = scene.get("file") or f"not drawn: {scene.get('error')}"
        print(f"{scene['name']}: {status}")
    print(f"report: {os.path.join(args.out, 'report.json')}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
