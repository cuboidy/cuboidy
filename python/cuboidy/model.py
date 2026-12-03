"""`CuboidyModel`, the entry point a consumer calls: load a package, sample a
clip, place every part, find every published socket, build each part's mesh.

New surface rather than a port, as csharp/Cuboidy/CuboidyModel.cs is: the
TypeScript composes these calls only inside `cli/query-runner.ts`. The names
follow the C# class. What the order of calls has to be:

  pivot_rots_of(resolved parts)                         -> per-part pivot.rot
  sample_animation(clip, time)                          -> part -> Pose (omit for rest)
  compute_world_transforms(manifest.parts, rots, poses) -> part -> Frame
  published_socket_frames(manifest, parts, poses)       -> name -> Frame (§6.12)
  build_mesh(part, part's OWN palette)                  -> vertex data, PART-LOCAL
  local_point_to_world(v, pivot, scale, world)          -> each vertex into world
"""

from __future__ import annotations

from typing import Dict, List, Mapping, NamedTuple, Optional

from .animation import DEFAULT_POSE, InlineAnimation, Pose, sample_animation
from .geometry.types import Vec3
from .manifest import Manifest
from .mesh import MeshData, OpenBoundaryCull, build_mesh
from .open_boundary import RestPlacement, open_planes_for
from .package_loader import CuboidyPackage, load_directory, load_files
from .project import ResolvedProject
from .result import Result
from .rig_transform import (
    Bounds,
    Frame,
    compose_scale,
    face_normal_to_world,
    local_point_to_world,
    parts_world_bounds,
    scale_mirrors,
)
from .socket_frame import published_socket_frame, published_socket_frames, world_transforms_for

_ONE = Vec3(1.0, 1.0, 1.0)


class Placement(NamedTuple):
    """What placing one part's part-local mesh takes: where its pivot sits and
    how it is turned, the pivot the mesh is measured from, the §6.2 x §6.5
    scale to apply about that pivot, and whether to draw it at all."""

    name: str
    world: Frame
    pivot: Vec3
    scale: Vec3
    visible: bool

    def to_world(self, local: Vec3) -> Vec3:
        """A point written in the part's local space, in world space."""
        return local_point_to_world(local, self.pivot, self.scale, self.world)

    def normal_to_world(self, normal: Vec3) -> Vec3:
        """A face's outward normal, written in the part's local space, in world
        space -- turned round along an axis a negative scale mirrors (§6.5)."""
        return face_normal_to_world(normal, self.scale, self.world)

    @property
    def mirrored(self) -> bool:
        """Whether the scale mirrors the part, so a face's corners placed by
        `to_world` run clockwise seen from outside and want reversing."""
        return scale_mirrors(self.scale)


class CuboidyModel:
    # The rest pose is literally NO poses.
    REST_POSE: Mapping[str, Pose] = {}

    def __init__(self, package: CuboidyPackage):
        self.package = package
        # §6.3 clips in both forms, flattened: inline first, then external.
        clips: Dict[str, InlineAnimation] = {}
        for name, anim in package.manifest.animations.items():
            if anim.inline is not None:
                clips[name] = anim.inline
        for name, ext in package.project.external_anims.items():
            clips[name] = ext.anim
        self.clips: Mapping[str, InlineAnimation] = clips
        self._culls: Optional[Dict[str, OpenBoundaryCull]] = None

    @staticmethod
    def load(directory: str, references: str = "package") -> Result:
        """Result[CuboidyModel] from a package directory. The failure is only
        about the MANIFEST; check `resolved` before drawing. References stay
        inside `directory` unless `references` says otherwise ("none" for a
        model received from elsewhere, "any" to follow `..`; SPEC §8)."""
        r = load_directory(directory, references)
        return Result.success(CuboidyModel(r.value)) if r.ok else r

    @staticmethod
    def load_files(files: Mapping[str, str], references: str = "package") -> Result:
        """Result[CuboidyModel] from texts keyed by package-relative path,
        `cuboidy.json` among them -- `{"cuboidy.json": text}` for a one-file
        model."""
        r = load_files(files, references)
        return Result.success(CuboidyModel(r.value)) if r.ok else r

    @property
    def manifest(self) -> Manifest:
        return self.package.manifest

    @property
    def project(self) -> ResolvedProject:
        return self.package.project

    @property
    def name(self) -> str:
        return self.manifest.name

    @property
    def resolved(self) -> bool:
        """§11.6's question for a consumer that DRAWS: is there a shape for
        every part I am about to place? Read this, not `project.complete`."""
        return self.project.resolved

    def pose(self, clip: str, time: float) -> Dict[str, Pose]:
        """Sample a clip at `time` seconds; outside the clip a looping one
        wraps and a non-looping one holds (§6.7). KeyError for a clip the model
        does not have."""
        animation = self.clips.get(clip)
        if animation is None:
            has = f" (has: {', '.join(self.clips)})" if self.clips else ""
            raise KeyError(f"model '{self.name}' has no animation '{clip}'{has}")
        return sample_animation(animation, time, self.rest_visible)

    def rest_visible(self, part: str) -> bool:
        """§6.2 rest visibility by part name: False only for a manifest part
        that says `"visible": false`. A name the manifest lacks is visible."""
        for mp in self.manifest.parts:
            if mp.name == part:
                return mp.rest_visible
        return True

    def world_transforms(self, poses: Optional[Mapping[str, Pose]] = None) -> Dict[str, Frame]:
        """§7.7 placement per part, every part after its effective parent."""
        return world_transforms_for(self.manifest, self.project.parts, poses)

    def socket_frames(self, poses: Optional[Mapping[str, Pose]] = None) -> Dict[str, Frame]:
        """§6.12: every frame the model publishes, by published name."""
        return published_socket_frames(self.manifest, self.project.parts, poses)

    def published_socket_frame(self, published_name: str, poses: Optional[Mapping[str, Pose]] = None) -> Optional[Frame]:
        return published_socket_frame(self.manifest, self.project.parts, published_name, poses)

    def placements(self, poses: Optional[Mapping[str, Pose]] = None) -> List[Placement]:
        """The draw list: every part that resolved to a shape, parents first.
        Parts that did not resolve are absent -- `resolved` says if any."""
        world = self.world_transforms(poses)
        rest_scales = {mp.name: mp.scale for mp in self.manifest.parts}  # last of a name wins
        out: List[Placement] = []
        for name, frame in world.items():
            resolved = self.project.parts.get(name)
            if resolved is None:
                continue
            pose = poses.get(name) if poses is not None else None
            # A part the pose does not mention is at rest, drawn by its §6.2
            # rest visibility.
            p = pose if pose is not None else DEFAULT_POSE._replace(visible=self.rest_visible(name))
            scale = compose_scale(rest_scales.get(name), p.scale) or _ONE
            out.append(Placement(name, frame, resolved.part.pivot.pos, scale, p.visible))
        return out

    def _cull_for(self, part_name: str) -> Optional[OpenBoundaryCull]:
        """§6.14 at REST, resolved once: a manifest-level plane costs a pass
        over every part, and a part is baked once and drawn many times."""
        if self._culls is None:
            world = self.world_transforms()
            placements: Dict[str, RestPlacement] = {}
            for mp in self.manifest.parts:
                resolved = self.project.parts.get(mp.name)
                frame = world.get(mp.name)
                if resolved is None or frame is None:
                    continue
                placements[mp.name] = RestPlacement(resolved.part, frame, mp.scale)
            culls = {}
            for name, planes in open_planes_for(self.manifest, placements).items():
                placement = placements[name]
                culls[name] = OpenBoundaryCull(planes, placement.transform, placement.scale)
            self._culls = culls
        return self._culls.get(part_name)

    def build_mesh(self, part_name: str) -> MeshData:
        """§7.4 vertex data for one part, PART-LOCAL, against its OWN palette,
        with §6.14's seam faces left out. KeyError for a part the model does
        not have or did not resolve."""
        resolved = self.project.parts.get(part_name)
        if resolved is None:
            raise KeyError(f"model '{self.name}' has no resolved part '{part_name}'")
        return build_mesh(resolved.part, resolved.palette, self._cull_for(part_name))

    def world_bounds(self, poses: Optional[Mapping[str, Pose]] = None) -> Bounds:
        """One AABB over every resolved part's box corners -- the box the PARTS
        occupy, not their meshes, and without scale."""
        parts = [(name, rp.part) for name, rp in self.project.parts.items()]
        return parts_world_bounds(parts, self.world_transforms(poses))
