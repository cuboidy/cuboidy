"""Draw a model to PNG with nothing but the standard library: the
counterpart of `cuboidy-snap`, posed or at rest (`snapshot`), and a scene --
a posed model holding things, from one camera, 16:9 (`stage`)."""

from .camera import ANGLES, CARDINAL_IDS, CORNER_IDS, STANDARD_IDS, UNDER_IDS, Angle, camera_dir, resolve_angles
from .png import encode_png
from .snapshot import RenderedSnapshots, build_scene, render_snapshots, snap
from .stage import Eye, Held, SceneImage, SocketFact, View, render_scene
