"""Cuboidy for Python: read a Cuboidy package, pose it, and draw it.

Standard library only. The third implementation of the format, beside
`ts/packages/core` (the reference) and `csharp/`; names follow theirs in
snake_case. See python/README.md.
"""

from .animation import (
    DEFAULT_POSE,
    TIME_KEY_RE,
    Animation,
    AnimationTrack,
    EaseMap,
    InlineAnimation,
    Keyframe,
    Pose,
    clamp_to_clip,
    sample_animation,
    sample_part,
)
from .easing import DEFAULT_EASING, EASING_NAMES, apply_easing
from .forest import Hierarchy, resolve_hierarchy
from .geometry.palette import MATTE, MAX_PALETTE, PaletteEntryDoc, palette_entry_from, parse_hex_color
from .geometry.parse import parse_geometry, parse_geometry_text
from .geometry.types import (
    Color,
    Geometry,
    Material,
    Palette,
    PaletteEntry,
    Part,
    Pivot,
    Regions,
    Size,
    Socket,
    Vec3,
)
from .geometry.voxel_row import AIR, char_to_index, index_to_char
from .extensions import EXTENSION_DEPTH_MAX
from .identifier import RESERVED_KEYWORDS, is_identifier
from .manifest import (
    BOUNDARY_FACES,
    DESCRIPTION_MAX,
    Manifest,
    ManifestPart,
    PartGeometry,
    PublishedSocket,
    manifest_geometry,
    parse_manifest,
    parse_manifest_text,
)
from .mesh import MeshData, MeshGroup, MeshMaterial, OpenBoundaryCull, build_mesh, compare_materials, voxel_at
from .model import CuboidyModel, Placement
from .open_boundary import OpenPlane, RestPlacement, bounds_of, face_on_open_plane, open_planes_for
from .package_loader import (
    REFERENCE_SCOPES,
    CuboidyPackage,
    explain_refused_references,
    load,
    load_directory,
    load_files,
    reference_allowed,
)
from .palette_file import parse_palette_file, parse_palette_file_text
from .project import (
    MANIFEST_FILE,
    DuplicatePartName,
    ExternalAnimation,
    GeometryFile,
    PartSource,
    ProjectDiagnostic,
    ProjectPaths,
    ResolvedPart,
    ResolvedProject,
    UnresolvedPart,
    geometry_paths,
    normalize_ref_path,
    palette_paths_of,
    project_file_paths,
    resolve_geometries,
    resolve_part_geometry,
    resolve_project,
    resolve_ref_from,
)
from .ref_path import is_valid_ref_path, validate_ref_path
from .result import (
    DUPLICATE,
    ERROR_CODES,
    INVALID_VALUE,
    MISSING,
    UNKNOWN,
    WRONG_ARITY,
    CuboidyError,
    ResolutionDiagnostic,
    Result,
)
from .rig_transform import (
    QUAT_IDENTITY,
    Bounds,
    Frame,
    Quat,
    compose_part_rotation,
    compose_scale,
    compute_rest_world_transforms,
    compute_world_transforms,
    face_normal_to_world,
    local_point_to_world,
    parts_world_bounds,
    scale_mirrors,
    pivot_rots_of,
    quat_from_euler_zxy_deg,
    quat_multiply,
    quat_rotate_vec3,
)
from .socket_frame import (
    compose_frames,
    published_socket_frame,
    published_socket_frames,
    socket_frame_on,
    world_transforms_for,
)

# Tracks the spec version it implements, as the npm packages do.
__version__ = "0.13.0"
