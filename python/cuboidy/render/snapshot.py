"""Render a model, at rest or posed, to PNG images from named viewpoints: the
counterpart of `cuboidy-snap` (ts/packages/core/src/render/{scene,snapshot}.ts
and cli/snap-runner.ts), with the same angles, lighting, labels, axis gnomon
and contact sheet.

The faces come from `build_mesh` -- the §7.4 surface the parity check
compares -- placed by `CuboidyModel.placements`, so what is drawn is what the
library computes. At rest a part's §6.14 seam faces are left out, as the
model's own `build_mesh` does; a posed part keeps every face, because a part
that moves takes its faces off the plane. A part a pose hides (§6.5
`visible: false`) is not drawn.

Standard library only: a software rasterizer and a `zlib` PNG encoder.
"""

from __future__ import annotations

import math
import os
from dataclasses import dataclass
from typing import List, Mapping, NamedTuple, Optional, Sequence, Tuple, Union

from ..animation import Pose
from ..mesh import build_mesh
from ..mesh_merge import merge_faces
from ..model import CuboidyModel
from .camera import STANDARD_IDS, ANGLES, Angle, Projector, resolve_angles
from .font import draw_text, text_height, text_width
from .framebuffer import Framebuffer, Rgb
from .png import encode_png

Vec = Tuple[float, float, float]

_AMBIENT = 0.42
_KEY = 0.42
_FILL = 0.22
_SPECULAR = 0.55  # §7.4 gloss highlight, gated by 1 - roughness


def _norm(v: Vec) -> Vec:
    n = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
    return (v[0] / n, v[1] / n, v[2] / n)


_KEY_DIR = _norm((-0.5, 1.0, -0.7))  # toward the key light
_FILL_DIR = _norm((0.9, 0.3, 0.3))  # toward the fill light

SHEET_BG: Rgb = (0.227, 0.239, 0.259)
_LABEL_FG: Rgb = (0.96, 0.97, 0.98)
_LABEL_BG: Rgb = (0.08, 0.09, 0.1)
_AXES = (((1.0, 0.0, 0.0), (0.95, 0.35, 0.35), "X"), ((0.0, 1.0, 0.0), (0.45, 0.85, 0.4), "Y"),
         ((0.0, 0.0, 1.0), (0.45, 0.6, 0.95), "Z"))

# cuboidy-snap's defaults.
DEFAULT_TILE_SIZE = 256
DEFAULT_SS = 2
DEFAULT_BG: Rgb = (0.533, 0.553, 0.58)
DEFAULT_COLS = 4
DEFAULT_ANGLES = STANDARD_IDS

_PAD_FRAC = 0.08  # of the tile left empty around the model


class Quad(NamedTuple):
    corners: Tuple[Vec, Vec, Vec, Vec]
    normal: Vec
    color: Rgb  # sRGB, 0..1
    alpha: float
    metallic: float
    roughness: float
    emissive: float


@dataclass(frozen=True)
class Scene:
    quads: List[Quad]
    center: Vec
    min: Vec
    max: Vec


def build_scene(model: CuboidyModel, poses: Optional[Mapping[str, Pose]] = None, merge: bool = True) -> Scene:
    """Every visible face of the model in world space. `merge` draws each part
    greedy-meshed (`merge_faces`): the same surface in fewer quads, which is
    most of what the rasterizer's time goes on."""
    posed = bool(poses)
    quads: List[Quad] = []
    lo = [math.inf] * 3
    hi = [-math.inf] * 3
    for placement in model.placements(poses):
        if not placement.visible:
            continue
        if posed:
            rp = model.project.parts[placement.name]
            mesh = build_mesh(rp.part, rp.palette)
        else:
            mesh = model.build_mesh(placement.name)
        if merge:
            mesh = merge_faces(mesh)
        quad_count = len(mesh.positions) // 12
        material_of = [0] * quad_count
        for g in mesh.groups:
            for i in range(g.start, g.start + g.count):
                material_of[mesh.indices[i] // 4] = g.material
        pos = mesh.positions
        to_world = placement.to_world
        # A negative scale mirrors the part (§6.5): the normal turns round and
        # the corners run the other way, so both are put back to an outward
        # face, counter-clockwise seen from outside.
        order = (0, 3, 2, 1) if placement.mirrored else (0, 1, 2, 3)
        for f in range(quad_count):
            o = f * 12
            corners = tuple(to_world((pos[o + 3 * c], pos[o + 3 * c + 1], pos[o + 3 * c + 2])) for c in order)
            normal = placement.normal_to_world((mesh.normals[o], mesh.normals[o + 1], mesh.normals[o + 2]))
            m = mesh.materials[material_of[f]]
            quads.append(Quad(
                corners, normal, (mesh.colors[o], mesh.colors[o + 1], mesh.colors[o + 2]), mesh.alphas[f * 4],
                m.metallic, m.roughness, m.emissive,
            ))
            for c in corners:
                for i in range(3):
                    if c[i] < lo[i]:
                        lo[i] = c[i]
                    if c[i] > hi[i]:
                        hi[i] = c[i]
    if not quads:
        z = (0.0, 0.0, 0.0)
        return Scene([], z, z, z)
    return Scene(quads, tuple((lo[i] + hi[i]) / 2 for i in range(3)), tuple(lo), tuple(hi))


def _shade(q: Quad) -> float:
    n = q.normal
    key = max(0.0, n[0] * _KEY_DIR[0] + n[1] * _KEY_DIR[1] + n[2] * _KEY_DIR[2])
    fill = max(0.0, n[0] * _FILL_DIR[0] + n[1] * _FILL_DIR[1] + n[2] * _FILL_DIR[2])
    gloss = 1 - q.roughness
    i = _AMBIENT * (1 - 0.7 * q.metallic) + _KEY * key + _FILL * fill + _SPECULAR * gloss * gloss * key * key
    lit = min(1.0, i)
    return lit + q.emissive * (1 - lit)


def _extent_corners(scene: Scene) -> List[Vec]:
    return [(x, y, z) for x in (scene.min[0], scene.max[0]) for y in (scene.min[1], scene.max[1])
            for z in (scene.min[2], scene.max[2])]


def compute_global_scale(scene: Scene, angles: Sequence[Angle], tile_size: int) -> float:
    """Pixels per voxel that fits the model in every tile, so all the tiles of
    one model share one scale and can be compared."""
    inner = tile_size * (1 - 2 * _PAD_FRAC)
    scale = math.inf
    for angle in angles:
        proj = Projector(angle, scene.center)
        pts = [proj.project(c) for c in _extent_corners(scene)]
        span_x = max(max(p[0] for p in pts) - min(p[0] for p in pts), 1e-6)
        span_y = max(max(p[1] for p in pts) - min(p[1] for p in pts), 1e-6)
        scale = min(scale, inner / span_x, inner / span_y)
    return scale if math.isfinite(scale) else 1.0


def render_tile(scene: Scene, angle: Angle, scale: float, tile_size: int = DEFAULT_TILE_SIZE, ss: int = DEFAULT_SS,
                bg: Rgb = DEFAULT_BG, overlay: bool = True) -> Framebuffer:
    """One view: opaque faces with the depth buffer, then translucent ones
    back to front per FACE (§7.4), then the label and the axis gnomon."""
    dim = tile_size * ss
    fb = Framebuffer(dim, dim, bg)
    proj = Projector(angle, scene.center)
    view = proj.view_dir
    c = dim / 2
    s = scale * ss

    def to_screen(p: Vec):
        x, y, depth = proj.project(p)
        return (c + x * s, c - y * s, depth)

    visible = [q for q in scene.quads if q.normal[0] * view[0] + q.normal[1] * view[1] + q.normal[2] * view[2] < 0]

    def draw(q: Quad) -> None:
        k = _shade(q)
        rgb = (q.color[0] * k, q.color[1] * k, q.color[2] * k)
        v = [to_screen(p) for p in q.corners]
        fb.fill_triangle(v[0], v[1], v[2], rgb, q.alpha)
        fb.fill_triangle(v[0], v[2], v[3], rgb, q.alpha)

    for q in visible:
        if q.alpha >= 1:
            draw(q)
    translucent = [q for q in visible if q.alpha < 1]
    if translucent:
        def depth_of(q: Quad) -> float:
            return sum(proj.project(p)[2] for p in q.corners) / 4
        for q in sorted(translucent, key=depth_of, reverse=True):  # farthest first
            draw(q)

    tile = fb.downsample(ss)
    if overlay:
        _draw_gnomon(tile, angle)
        az = int(angle.az) if float(angle.az).is_integer() else angle.az
        el = int(angle.el) if float(angle.el).is_integer() else angle.el
        _draw_label(tile, f"{angle.label} AZ{az} EL{el}")
    return tile


def _draw_label(fb: Framebuffer, text: str) -> None:
    scale = max(1, int(math.floor(fb.width / 128 + 0.5)))
    x = y = int(math.floor(fb.width * 0.04 + 0.5))
    for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        draw_text(fb, x + dx, y + dy, text, scale, _LABEL_BG)
    draw_text(fb, x, y, text, scale, _LABEL_FG)


def _draw_gnomon(fb: Framebuffer, angle: Angle) -> None:
    proj = Projector(angle, (0.0, 0.0, 0.0))
    r = int(math.floor(fb.width * 0.1 + 0.5))
    margin = int(math.floor(fb.width * 0.04 + 0.5))
    ox = margin + r
    oy = fb.height - margin - r
    chip = r + int(math.floor(fb.width * 0.05 + 0.5))
    fb.fill_rect(ox - chip, oy - chip, chip * 2, chip * 2, _LABEL_BG)
    label_scale = max(1, int(math.floor(fb.width / 200 + 0.5)))
    for direction, color, name in _AXES:
        sx, sy, _ = proj.project(direction)
        ex = ox + sx * r
        ey = oy - sy * r
        fb.draw_line(ox, oy, ex, ey, color)
        draw_text(fb, int(math.floor(ex - text_width(name, label_scale) / 2 + 0.5)),
                  int(math.floor(ey - text_height(label_scale) / 2 + 0.5)), name, label_scale, color)


def render_contact_sheet(tiles: Sequence[Framebuffer], title: str, cols: int) -> Framebuffer:
    tile_size = tiles[0].width if tiles else 256
    n = len(tiles)
    columns = min(cols, max(1, n))
    rows = (n + columns - 1) // columns
    pad = int(math.floor(tile_size * 0.04 + 0.5))
    title_scale = max(1, int(math.floor(tile_size / 110 + 0.5)))
    header_h = text_height(title_scale) + pad * 2
    sheet = Framebuffer(columns * tile_size + (columns + 1) * pad, header_h + rows * tile_size + (rows + 1) * pad, SHEET_BG)
    draw_text(sheet, pad, pad, title, title_scale, _LABEL_FG)
    for i, tile in enumerate(tiles):
        sheet.blit(tile, pad + (i % columns) * (tile_size + pad), header_h + pad + (i // columns) * (tile_size + pad))
    return sheet


@dataclass(frozen=True)
class RenderedSnapshots:
    # (angle id, angle label, PNG bytes), one per angle.
    tiles: List[Tuple[str, str, bytes]]
    # The contact sheet's PNG bytes, or None when not asked for.
    sheet: Optional[bytes]
    scale_px_per_voxel: float
    # World-space bounds of the drawn faces.
    min: Vec
    max: Vec


def render_snapshots(
    model: CuboidyModel,
    poses: Optional[Mapping[str, Pose]] = None,
    angles: Union[str, Sequence[Union[str, Angle]]] = DEFAULT_ANGLES,
    tile_size: int = DEFAULT_TILE_SIZE,
    ss: int = DEFAULT_SS,
    bg: Rgb = DEFAULT_BG,
    cols: int = DEFAULT_COLS,
    sheet: bool = True,
    overlay: bool = True,
    merge: bool = True,
) -> RenderedSnapshots:
    """The model -- at rest, or in `poses` (`model.pose(clip, t)`) -- drawn
    from each angle, as PNG bytes. Nothing is written to disk."""
    picked = resolve_angles(angles)
    scene = build_scene(model, poses, merge)
    if not scene.quads:
        raise ValueError(f"model '{model.name}' has no visible voxels")
    scale = compute_global_scale(scene, picked, tile_size)
    tiles = []
    fbs = []
    for angle in picked:
        fb = render_tile(scene, angle, scale, tile_size, ss, bg, overlay)
        fbs.append(fb)
        tiles.append((angle.id, angle.label, encode_png(fb.width, fb.height, bytes(fb.color))))
    sheet_png = None
    if sheet:
        lo = [int(math.floor(v)) for v in scene.min]
        hi = [int(math.ceil(v)) for v in scene.max]
        title = (f"{model.name}  X{lo[0]}..{hi[0]} Y{lo[1]}..{hi[1]} Z{lo[2]}..{hi[2]}  "
                 f"PX/VOX {int(math.floor(scale + 0.5))}")
        fb = render_contact_sheet(fbs, title, cols)
        sheet_png = encode_png(fb.width, fb.height, bytes(fb.color))
    return RenderedSnapshots(tiles, sheet_png, scale, scene.min, scene.max)


def snap(model: CuboidyModel, out_dir: str, poses: Optional[Mapping[str, Pose]] = None, individual: bool = True,
         **options) -> List[str]:
    """`render_snapshots`, written as `cuboidy-snap` writes them: one
    `<angle>.png` per angle and `contact.png`. Returns the paths written."""
    rendered = render_snapshots(model, poses, **options)
    os.makedirs(out_dir, exist_ok=True)
    written = []
    if individual:
        for angle_id, _, png in rendered.tiles:
            path = os.path.join(out_dir, f"{angle_id}.png")
            with open(path, "wb") as f:
                f.write(png)
            written.append(path)
    if rendered.sheet is not None:
        path = os.path.join(out_dir, "contact.png")
        with open(path, "wb") as f:
            f.write(rendered.sheet)
        written.append(path)
    return written
