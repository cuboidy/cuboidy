"""A SCENE: one model posed by a stack of layers, with other models held at
its published sockets, drawn by one camera into a 16:9 picture.

Where `snapshot` answers "what does this model look like" from the fixed
`cuboidy-snap` angles, this answers "what does the player see": the walk at
0.3 s with a sword in the hand, from the side, or from the eye with the head
pitched up. Nothing here judges the picture; it is drawn, and the facts about
it (where each socket landed, and whether it is in view) are returned beside
it for whoever does.

Cameras:

  View(angle)   orthographic, from any `cuboidy-snap` angle (`front`, `side`,
                `fr-up`, `az30el10`, ...), framed so the whole scene fits.
  Eye(...)      perspective, from a point in the model's space -- `at`, or a
                published socket's position -- looking toward the model's
                front (-Z, §4) turned by `yaw` and `pitch`, `fov` degrees tall.
                Faces nearer than `near` are cut away, so a camera inside a
                head sees out of it.

Held models are placed by §6.12's attachment rule: the guest's model origin on
the socket's origin, its axes turned by the socket's orientation.

Standard library only, like the rest of `cuboidy.render`.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Dict, List, Mapping, Optional, Sequence, Tuple, Union

from ..animation import Pose
from ..layers import Layer, layered_pose
from ..mesh import build_mesh
from ..mesh_merge import merge_faces
from ..model import CuboidyModel
from ..rig_transform import Frame, quat_rotate_vec3
from .camera import Angle, Projector, resolve_angles
from .framebuffer import Framebuffer, Rgb
from .png import encode_png
from .snapshot import DEFAULT_BG, Quad, _shade

Vec = Tuple[float, float, float]

DEFAULT_SIZE = (640, 360)
DEFAULT_FOV = 60.0
DEFAULT_NEAR = 0.5
_PAD_FRAC = 0.08


@dataclass(frozen=True)
class Held:
    """A model held at one of the host's published sockets (§6.12)."""

    model: CuboidyModel
    socket: str
    layers: Tuple[Layer, ...] = ()


@dataclass(frozen=True)
class View:
    """Orthographic, from a `cuboidy-snap` angle, framed to fit."""

    angle: str = "front"


@dataclass(frozen=True)
class Eye:
    """Perspective, from a point in the host model's space."""

    at: Optional[Vec] = None
    socket: Optional[str] = None  # a published socket's position, posed
    yaw: float = 0.0  # degrees about +Y; + turns toward the model's left
    pitch: float = 0.0  # degrees; + looks up
    fov: float = DEFAULT_FOV  # vertical, degrees
    near: float = DEFAULT_NEAR  # voxels


Camera = Union[View, Eye]


@dataclass(frozen=True)
class SocketFact:
    world: Vec
    # Where it lands in the picture: 0..1 from the left and from the top.
    # None when it is behind an Eye camera.
    screen: Optional[Tuple[float, float]]
    in_view: bool


@dataclass(frozen=True)
class SceneImage:
    width: int
    height: int
    png: bytes
    # Every published socket of the host, posed.
    sockets: Dict[str, SocketFact]
    # World-space bounds of everything drawn (host and held).
    min: Vec
    max: Vec
    # Unit faces drawn -- one per exposed voxel side, as `build_mesh` counts
    # them -- whether or not they were merged to draw.
    faces: int


def _held_quads(held: Held, frame: Frame, merge: bool) -> Tuple[List[Quad], int]:
    poses = layered_pose(held.model.clips, held.layers, held.model.rest_visible) if held.layers else None
    quads = []
    model_quads, faces = _model_quads(held.model, poses, None, merge)
    for q in model_quads:
        corners = tuple(_place(frame, c) for c in q.corners)
        quads.append(q._replace(corners=corners, normal=quat_rotate_vec3(frame.quat, q.normal)))
    return quads, faces


def _place(frame: Frame, p: Vec) -> Vec:
    r = quat_rotate_vec3(frame.quat, p)
    return (frame.pos[0] + r[0], frame.pos[1] + r[1], frame.pos[2] + r[2])


def _model_quads(model: CuboidyModel, poses: Optional[Mapping[str, Pose]],
                 only: Optional[Sequence[str]], merge: bool) -> Tuple[List[Quad], int]:
    """The drawn quads, and how many unit faces they stand for."""
    posed = bool(poses)
    quads: List[Quad] = []
    faces = 0
    for placement in model.placements(poses):
        if not placement.visible:
            continue
        if only is not None and placement.name not in only:
            continue
        if posed:
            rp = model.project.parts[placement.name]
            mesh = build_mesh(rp.part, rp.palette)
        else:
            mesh = model.build_mesh(placement.name)
        faces += len(mesh.positions) // 12
        if merge:
            mesh = merge_faces(mesh)
        quad_count = len(mesh.positions) // 12
        material_of = [0] * quad_count
        for g in mesh.groups:
            for i in range(g.start, g.start + g.count):
                material_of[mesh.indices[i] // 4] = g.material
        pos = mesh.positions
        # Outward and counter-clockwise even on a part a negative scale
        # mirrors (§6.5).
        order = (0, 3, 2, 1) if placement.mirrored else (0, 1, 2, 3)
        for f in range(quad_count):
            o = f * 12
            corners = tuple(placement.to_world((pos[o + 3 * c], pos[o + 3 * c + 1], pos[o + 3 * c + 2]))
                            for c in order)
            normal = placement.normal_to_world((mesh.normals[o], mesh.normals[o + 1], mesh.normals[o + 2]))
            m = mesh.materials[material_of[f]]
            quads.append(Quad(corners, normal, (mesh.colors[o], mesh.colors[o + 1], mesh.colors[o + 2]),
                              mesh.alphas[f * 4], m.metallic, m.roughness, m.emissive))
    return quads, faces


def render_scene(
    model: CuboidyModel,
    layers: Sequence[Layer] = (),
    held: Sequence[Held] = (),
    camera: Camera = View(),
    size: Tuple[int, int] = DEFAULT_SIZE,
    only: Optional[Sequence[str]] = None,
    bg: Rgb = DEFAULT_BG,
    ss: int = 2,
    merge: bool = True,
) -> SceneImage:
    """The scene as a PNG, with the facts about it. `only` limits the HOST's
    drawn parts (a first-person picture shows the hands, not the head); held
    models are always drawn whole. `merge` draws every model greedy-meshed
    (`merge_faces`): the same surface in fewer quads. ValueError for a socket
    the host does not publish."""
    poses = layered_pose(model.clips, layers, model.rest_visible) if layers else None
    sockets = model.socket_frames(poses)
    quads, faces = _model_quads(model, poses, only, merge)
    for h in held:
        frame = sockets.get(h.socket)
        if frame is None:
            raise ValueError(f"model '{model.name}' publishes no socket '{h.socket}' "
                             f"(publishes: {', '.join(sockets) or 'none'})")
        held_quads, held_faces = _held_quads(h, frame, merge)
        quads.extend(held_quads)
        faces += held_faces

    width, height = size
    fb = Framebuffer(width * ss, height * ss, bg)
    lo, hi = _bounds(quads)
    if isinstance(camera, Eye):
        to_screen = _draw_eye(fb, quads, camera, sockets, ss)
    else:
        to_screen = _draw_view(fb, quads, camera, lo, hi, ss)
    picture = fb.downsample(ss)

    facts = {}
    for name, frame in sockets.items():
        p = (frame.pos[0], frame.pos[1], frame.pos[2])
        at = to_screen(p)
        if at is None:
            facts[name] = SocketFact(p, None, False)
            continue
        u, v = at[0] / (width * ss), at[1] / (height * ss)
        facts[name] = SocketFact(p, (round(u, 4), round(v, 4)), 0.0 <= u <= 1.0 and 0.0 <= v <= 1.0)
    return SceneImage(width, height, encode_png(width, height, bytes(picture.color)), facts, lo, hi, faces)


def _bounds(quads: Sequence[Quad]) -> Tuple[Vec, Vec]:
    if not quads:
        z = (0.0, 0.0, 0.0)
        return z, z
    lo = [math.inf] * 3
    hi = [-math.inf] * 3
    for q in quads:
        for c in q.corners:
            for i in range(3):
                lo[i] = min(lo[i], c[i])
                hi[i] = max(hi[i], c[i])
    return tuple(lo), tuple(hi)


def _fill(fb: Framebuffer, q: Quad, verts: Sequence[Tuple[float, float, float]]) -> None:
    k = _shade(q)
    rgb = (q.color[0] * k, q.color[1] * k, q.color[2] * k)
    for i in range(1, len(verts) - 1):
        fb.fill_triangle(verts[0], verts[i], verts[i + 1], rgb, q.alpha)


def _draw_view(fb: Framebuffer, quads: Sequence[Quad], camera: View, lo: Vec, hi: Vec, ss: int):
    angle: Angle = resolve_angles(camera.angle)[0]
    center = tuple((lo[i] + hi[i]) / 2 for i in range(3))
    proj = Projector(angle, center)
    corners = [(x, y, z) for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])]
    pts = [proj.project(c) for c in corners]
    span_x = max(max(p[0] for p in pts) - min(p[0] for p in pts), 1e-6)
    span_y = max(max(p[1] for p in pts) - min(p[1] for p in pts), 1e-6)
    w, h = fb.width, fb.height
    scale = min(w * (1 - 2 * _PAD_FRAC) / span_x, h * (1 - 2 * _PAD_FRAC) / span_y)

    def to_screen(p: Vec):
        x, y, depth = proj.project(p)
        return (w / 2 + x * scale, h / 2 - y * scale, depth)

    view = proj.view_dir
    visible = [q for q in quads if q.normal[0] * view[0] + q.normal[1] * view[1] + q.normal[2] * view[2] < 0]
    for q in visible:
        if q.alpha >= 1:
            _fill(fb, q, [to_screen(c) for c in q.corners])
    translucent = sorted((q for q in visible if q.alpha < 1),
                         key=lambda q: sum(proj.project(c)[2] for c in q.corners), reverse=True)
    for q in translucent:
        _fill(fb, q, [to_screen(c) for c in q.corners])
    return to_screen


def eye_basis(yaw: float, pitch: float) -> Tuple[Vec, Vec, Vec]:
    """(forward, right, up) for an Eye: forward is the model's front (-Z)
    turned by `yaw` about +Y, then tilted up by `pitch`."""
    cy, sy = math.cos(math.radians(yaw)), math.sin(math.radians(yaw))
    cp, sp = math.cos(math.radians(pitch)), math.sin(math.radians(pitch))
    forward = (-sy * cp, sp, -cy * cp)
    right = (cy, 0.0, -sy)
    up = (forward[1] * right[2] - forward[2] * right[1],
          forward[2] * right[0] - forward[0] * right[2],
          forward[0] * right[1] - forward[1] * right[0])
    # forward x right points down; the camera's up is right x forward.
    up = (-up[0], -up[1], -up[2])
    return forward, right, up


def _draw_eye(fb: Framebuffer, quads: Sequence[Quad], camera: Eye, sockets: Mapping[str, Frame], ss: int):
    if camera.socket is not None:
        frame = sockets.get(camera.socket)
        if frame is None:
            raise ValueError(f"no published socket '{camera.socket}' to put the eye at")
        eye = (frame.pos[0], frame.pos[1], frame.pos[2])
    elif camera.at is not None:
        eye = tuple(float(v) for v in camera.at)
    else:
        raise ValueError("an Eye camera needs `at` or `socket`")
    forward, right, up = eye_basis(camera.yaw, camera.pitch)
    w, h = fb.width, fb.height
    focal = (h / 2) / math.tan(math.radians(camera.fov) / 2)
    near = camera.near

    def to_view(p: Vec) -> Vec:
        d = (p[0] - eye[0], p[1] - eye[1], p[2] - eye[2])
        return (d[0] * right[0] + d[1] * right[1] + d[2] * right[2],
                d[0] * up[0] + d[1] * up[1] + d[2] * up[2],
                d[0] * forward[0] + d[1] * forward[1] + d[2] * forward[2])

    def project(v: Vec) -> Tuple[float, float, float]:
        # Depth is -1/z: linear across the screen under perspective, and
        # smaller for nearer, which is the framebuffer's convention.
        return (w / 2 + focal * v[0] / v[2], h / 2 - focal * v[1] / v[2], -1.0 / v[2])

    def to_screen(p: Vec):
        v = to_view(p)
        return None if v[2] < near else project(v)

    def facing(q: Quad) -> bool:
        c = q.corners[0]
        return q.normal[0] * (c[0] - eye[0]) + q.normal[1] * (c[1] - eye[1]) + q.normal[2] * (c[2] - eye[2]) < 0

    drawn = []
    for q in quads:
        if not facing(q):
            continue
        poly = _clip_near([to_view(c) for c in q.corners], near)
        if len(poly) >= 3:
            drawn.append((q, poly))
    for q, poly in drawn:
        if q.alpha >= 1:
            _fill(fb, q, [project(v) for v in poly])
    for q, poly in sorted((d for d in drawn if d[0].alpha < 1), key=lambda d: sum(v[2] for v in d[1]) / len(d[1]),
                          reverse=True):
        _fill(fb, q, [project(v) for v in poly])
    return to_screen


def _clip_near(poly: Sequence[Vec], near: float) -> List[Vec]:
    """Sutherland-Hodgman against the plane z = near, keeping z >= near."""
    out: List[Vec] = []
    n = len(poly)
    for i in range(n):
        a = poly[i]
        b = poly[(i + 1) % n]
        a_in = a[2] >= near
        b_in = b[2] >= near
        if a_in:
            out.append(a)
        if a_in != b_in:
            t = (near - a[2]) / (b[2] - a[2])
            out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, near))
    return out
