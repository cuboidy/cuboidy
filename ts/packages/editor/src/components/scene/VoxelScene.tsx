import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { OrbitControls } from '@react-three/drei';
import { Canvas, type ThreeEvent } from '@react-three/fiber';
import type { Object3D } from 'three';
import { AIR, quatFromEulerZXYDeg, type Geometry, type Manifest, type Palette, type Part, type QuatTuple } from '@cuboidy/core';

import {
  PartGizmos,
  PartMesh,
  RiggedParts,
  TransformGizmoHost,
  StudioBackground,
  StudioGrid,
  StudioLighting,
  type GizmoPicking,
  type GizmoVisibility,
  type TransformSubTarget,
  type VoxelStrokeHandlers,
} from '@cuboidy/r3f';
import {
  buildRigTreeOf,
  computeSceneBounds,
  computeSceneCenter,
  computeSceneSpan,
  type PartLayout,
} from '@cuboidy/three';
import type { PreviewTool, ViewMode, VoxelEdit } from '@cuboidy/ui';

// The framing functions ask how the parts are LAID OUT, not which view
// button is lit: geometry view stacks every part at the origin, and the
// other two place them by the rig.
function layoutOf(mode: ViewMode): PartLayout {
  return mode === 'geometry' ? 'stacked' : 'rigged';
}

interface Props {
  geometry: Geometry;
  // Required position so the App can pass `manifest: undefined` directly
  // under `exactOptionalPropertyTypes: true` (the strict optional rule
  // forbids omit-OR-undefined slots without explicit `| undefined`).
  manifest: Manifest | undefined;
  viewMode: ViewMode;
  hiddenParts: ReadonlySet<string>;
  // Per-part palette override (SPEC §6.10): with no manifest binding,
  // each part resolves against its DEFINING file's inline palette.
  // Absent = every part uses geometry.palette (bound or single-file model).
  partPalettes?: ReadonlyMap<string, Palette> | undefined;
  // Selection gizmos (pivot / sockets / frame) for the selected part.
  selectedPart: string | null;
  gizmos: GizmoVisibility;
  // Ground grid on/off, a view preference owned by the App.
  showGrid: boolean;
  // Click-to-select: a part click selects it; a click that hits nothing
  // (r3f fires onPointerMissed only for non-drag clicks) deselects.
  onSelectPart: (name: string | null) => void;
  // Active preview tool. This component acts on 'move' /
  // 'rotate' (rig view only — the App disables them elsewhere);
  // everything else behaves as 'select' here.
  tool: PreviewTool;
  // Transform-gizmo drag commits, once per completed drag: the selected
  // part's new parent-relative manifest position / rest rotation (ZXY
  // euler degrees; all-zero = drop the field).
  onMovePart: (name: string, position: [number, number, number]) => void;
  onRotatePart: (name: string, rotation: [number, number, number]) => void;
  // Sub-target commits, all in part-local voxel
  // coords: pivot move (compensated upstream), pivot rotation
  // (geometry-side pivot.rot), socket move, socket rotation (rotations
  // in ZXY euler degrees; all-zero = drop the field).
  onMovePivot: (name: string, pos: [number, number, number]) => void;
  onRotatePivot: (name: string, rot: [number, number, number]) => void;
  onMoveSocket: (
    name: string,
    socket: string,
    pos: [number, number, number],
  ) => void;
  onRotateSocket: (
    name: string,
    socket: string,
    rot: [number, number, number],
  ) => void;
  // Voxel tools: the active paint color (index into the
  // selected part's effective palette; -1 = none available) and the
  // stroke commit — one completed stroke = one call = one undo.
  activeColorIndex: number;
  onStrokeVoxels: (name: string, edits: readonly VoxelEdit[]) => void;
  // A stroke may start on any visible part rather than only the selected
  // one, and does not select it (the region tool: see VoxelStrokeHandlers).
  strokeAnyPart?: boolean;
  // Shift+click on a cell, when given: the cell is handed over instead of
  // starting a stroke (the region tool's fill).
  onFillCell?: ((part: string, cell: { x: number; y: number; z: number }) => void) | undefined;
  // Bumped by the App on model LOAD. Camera framing (orbit target +
  // radius) recomputes only then and on view switch — never on edits,
  // so a gizmo drag can't move the viewpoint under the user.
  framingKey: number;
}

// Ghost cubes never take raycasts (stroke targets are the snapshot).
const ghostNoRaycast = () => null;

// The cell whose face the pointer is on, in `part`'s voxel coordinates:
// half a cell AGAINST the face normal lands inside the voxel that owns it.
// Null off the grid.
function ownedCell(
  e: ThreeEvent<PointerEvent>,
  part: Part | undefined,
): { x: number; y: number; z: number } | null {
  if (part === undefined || e.face === undefined || e.face === null) return null;
  const local = e.object.worldToLocal(e.point.clone());
  const n = e.face.normal;
  const x = Math.floor(local.x - n.x * 0.5);
  const y = Math.floor(local.y - n.y * 0.5);
  const z = Math.floor(local.z - n.z * 0.5);
  const { w, h, d } = part.size;
  return x < 0 || x >= w || y < 0 || y >= h || z < 0 || z >= d ? null : { x, y, z };
}

// Renders the model in one of two static modes:
//   - Geometry view: every part sits at world origin [0,0,0], the literal
//     file-local convention. Multi-part files overlap; the sidebar
//     visibility toggles are the way to peel layers.
//   - Rig view: the rest pose through the SAME RiggedParts transform
//     tree the animation view uses (poses = null), so both views agree
//     on §7.7 semantics — pivot.rot included. Previously this view
//     applied translations only, silently ignoring rest rotations.
// Rig view requires a manifest; the view toggle disables rig when
// none is loaded. The animation view (parts in motion) lives in its own
// AnimationViewport component — this one renders the rest pose only.
//
// Camera target / radius are computed from the full geometry bounding box,
// not the visible subset, so toggling visibility doesn't make the camera
// jump. (drei OrbitControls re-snaps to a changed `target` prop.) They
// are additionally frozen against edits via `framingKey` — see the memo
// below.

export function VoxelScene({
  showGrid,
  geometry,
  manifest,
  viewMode,
  hiddenParts,
  partPalettes,
  selectedPart,
  gizmos,
  onSelectPart,
  tool,
  onMovePart,
  onRotatePart,
  onMovePivot,
  onRotatePivot,
  onMoveSocket,
  onRotateSocket,
  activeColorIndex,
  onStrokeVoxels,
  strokeAnyPart = false,
  onFillCell,
  framingKey,
}: Props) {
  const rigMode = viewMode !== 'geometry' && manifest !== undefined;
  const voxelActive =
    tool === 'erase' || tool === 'paint' || tool === 'attach';

  // ── Voxel stroke. The in-progress stroke lives here as
  // a cell→value overlay; the model renders through `displayGeometry` so
  // the mesh updates live, and pointer-up commits everything as ONE
  // dispatch upstream. A ref mirrors the state for the event handlers
  // (pointermove bursts within one frame must see their own writes).
  const [stroke, setStroke] = useState<ReadonlyMap<string, number> | null>(
    null,
  );
  const strokeRef = useRef<Map<string, number> | null>(null);
  const strokeActiveRef = useRef(false);
  // Geometry frozen at stroke start — the drag's raycast target, so
  // erasing can't tunnel into freshly-revealed voxels (one drag =
  // one layer). See VoxelStrokeHandlers.snapshot.
  const [strokeSnapshot, setStrokeSnapshot] = useState<Part | null>(null);
  // The part the stroke in progress is on: the selected part, or with
  // `strokeAnyPart` whichever part it started on. Null between strokes.
  const [strokePart, setStrokePart] = useState<string | null>(null);
  const strokePartRef = useRef<string | null>(null);

  const selectedPartData = useMemo(
    () =>
      selectedPart === null
        ? undefined
        : geometry.parts.find((p) => p.name === selectedPart),
    [geometry, selectedPart],
  );

  const strokeHit = (e: ThreeEvent<PointerEvent>) => {
    const name = strokePartRef.current;
    const target =
      name === null ? undefined : geometry.parts.find((p) => p.name === name);
    if (target === undefined) return;
    const face = e.face;
    if (face === undefined || face === null) return;
    // Hit point (world) → the mesh's local frame == part-local voxel
    // coords. The raycast target is the start-of-stroke snapshot (the
    // live mesh's raycast is suppressed during the stroke), so these
    // are BASE coordinates, stable for the whole drag — and a stroke
    // can never hit its own freshly-attached voxels, which is what
    // keeps a drag one layer thick instead of stacking toward the
    // camera.
    const local = e.object.worldToLocal(e.point.clone());
    const n = face.normal;
    const { w, h, d } = target.size;
    if (tool === 'attach') {
      const value = activeColorIndex;
      if (value < 0) return; // empty palette
      // Stepping half a cell ALONG the normal lands in the empty cell
      // the hit face borders — possibly outside the grid (grown at
      // commit; previewed as ghost cubes meanwhile).
      const cx = Math.floor(local.x + n.x * 0.5);
      const cy = Math.floor(local.y + n.y * 0.5);
      const cz = Math.floor(local.z + n.z * 0.5);
      const key = `${cx},${cy},${cz}`;
      if (strokeRef.current?.has(key) === true) return;
      const inBounds =
        cx >= 0 && cx < w && cy >= 0 && cy < h && cz >= 0 && cz < d;
      if (inBounds && target.voxels[cy]?.[cz]?.[cx] !== AIR) {
        return; // occupied
      }
      const next = new Map(strokeRef.current ?? []);
      next.set(key, value);
      strokeRef.current = next;
      setStroke(next);
      return;
    }
    const value = tool === 'erase' ? AIR : activeColorIndex;
    if (tool === 'paint' && value < 0) return; // empty palette
    // Stepping half a cell AGAINST the normal lands inside the voxel
    // that OWNS the hit face.
    const vx = Math.floor(local.x - n.x * 0.5);
    const vy = Math.floor(local.y - n.y * 0.5);
    const vz = Math.floor(local.z - n.z * 0.5);
    if (vx < 0 || vx >= w || vy < 0 || vy >= h || vz < 0 || vz >= d) return;
    const key = `${vx},${vy},${vz}`;
    const cur =
      strokeRef.current?.get(key) ??
      target.voxels[vy]?.[vz]?.[vx];
    if (cur === undefined || cur === value) return;
    const next = new Map(strokeRef.current ?? []);
    next.set(key, value);
    strokeRef.current = next;
    setStroke(next);
  };

  // Attach cells outside the current grid, previewed as ghost cubes
  // (the grid itself grows only at commit — regrowing mid-stroke would
  // shift the part's local frame under the drag).
  const ghost = useMemo(() => {
    if (
      tool !== 'attach' ||
      stroke === null ||
      stroke.size === 0 ||
      selectedPart === null ||
      selectedPartData === undefined
    ) {
      return null;
    }
    const { w, h, d } = selectedPartData.size;
    const cells: [number, number, number][] = [];
    for (const [k] of stroke) {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      if (x < 0 || x >= w || y < 0 || y >= h || z < 0 || z >= d) {
        cells.push([x, y, z]);
      }
    }
    if (cells.length === 0) return null;
    const pal = partPalettes?.get(selectedPart) ?? geometry.palette;
    const c = pal[activeColorIndex];
    const color =
      c === undefined
        ? 0xffffff
        : (c.color.r << 16) | (c.color.g << 8) | c.color.b;
    return { cells, color };
  }, [
    tool,
    stroke,
    selectedPart,
    selectedPartData,
    partPalettes,
    geometry,
    activeColorIndex,
  ]);

  const voxelStroke: VoxelStrokeHandlers | null =
    voxelActive &&
    (strokeAnyPart ||
      (selectedPart !== null && !hiddenParts.has(selectedPart)))
      ? {
          anyPart: strokeAnyPart,
          part: strokePart ?? selectedPart,
          onPointerDown: (e, name) => {
            // Alt+drag stays the camera; only a plain
            // left press starts a stroke.
            if (e.altKey || e.button !== 0) return;
            // A hidden part lets the ray through to what is behind it.
            if (hiddenParts.has(name)) return;
            if (!strokeAnyPart && name !== selectedPart) return;
            if (e.shiftKey && onFillCell !== undefined) {
              const cell = ownedCell(e, geometry.parts.find((p) => p.name === name));
              if (cell === null) return;
              e.stopPropagation();
              onFillCell(name, cell);
              return;
            }
            e.stopPropagation();
            strokeActiveRef.current = true;
            strokePartRef.current = name;
            setStrokePart(name);
            setStrokeSnapshot(geometry.parts.find((p) => p.name === name) ?? null);
            strokeHit(e);
          },
          onPointerMove: (e, name) => {
            // A stroke stays on its part; a part passed over in front of
            // it lets the ray through to the stroke's own surface.
            if (!strokeActiveRef.current || name !== strokePartRef.current) return;
            // The nearest intersection is the snapshot surface; stop
            // here so the same event doesn't ALSO fire for the visible
            // mesh's face behind it.
            e.stopPropagation();
            strokeHit(e);
          },
          snapshot: strokeSnapshot,
          ghost,
        }
      : null;

  const commitStroke = useCallback(() => {
    const s = strokeRef.current;
    const name = strokePartRef.current;
    strokeRef.current = null;
    strokeActiveRef.current = false;
    strokePartRef.current = null;
    setStroke(null);
    setStrokeSnapshot(null);
    setStrokePart(null);
    if (s === null || s.size === 0 || name === null) return;
    const edits: VoxelEdit[] = [...s].map(([k, value]) => {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      return { x, y, z, value };
    });
    onStrokeVoxels(name, edits);
  }, [onStrokeVoxels]);

  // The stroke ends wherever the pointer goes up — including off the
  // mesh and outside the canvas.
  useEffect(() => {
    const up = () => {
      if (strokeActiveRef.current) commitStroke();
    };
    window.addEventListener('pointerup', up);
    return () => window.removeEventListener('pointerup', up);
  }, [commitStroke]);

  // Tool/selection changed out from under an in-progress stroke —
  // commit what's there rather than dropping the work.
  useEffect(() => {
    if (!voxelActive && strokeRef.current !== null) commitStroke();
  }, [voxelActive, commitStroke]);

  // Alt = orbit while a voxel tool holds the plain left-drag.
  const [altHeld, setAltHeld] = useState(false);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Alt') setAltHeld(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === 'Alt') setAltHeld(false);
    };
    const blur = () => setAltHeld(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);

  // The rendered model: the base geometry with the in-progress stroke
  // overlaid on the part it is on.
  const displayGeometry = useMemo(() => {
    if (stroke === null || stroke.size === 0 || strokePart === null) {
      return geometry;
    }
    const parts = geometry.parts.map((p) => {
      if (p.name !== strokePart) return p;
      const voxels = p.voxels.map((layer, y) =>
        layer.map((row, z) =>
          row.map((v, x) => stroke.get(`${x},${y},${z}`) ?? v),
        ),
      );
      return { ...p, voxels };
    });
    return { ...geometry, parts };
  }, [geometry, stroke, strokePart]);

  const visibleParts = displayGeometry.parts.filter(
    (p) => !hiddenParts.has(p.name),
  );

  // name → outer rig group, registered by RiggedParts. Held in a ref
  // (registration happens during commit, reads during render see the
  // previous completed pass — selection/tool changes always re-render
  // after that, so the lookup can't go stale).
  const partObjects = useRef(new Map<string, Object3D>());
  const registerPartObject = useCallback(
    (name: string, obj: Object3D | null) => {
      if (obj === null) partObjects.current.delete(name);
      else partObjects.current.set(name, obj);
    },
    [],
  );
  const transformMode =
    tool === 'move' ? 'translate' : tool === 'rotate' ? 'rotate' : null;
  // The selected part's geometry pivot rotation and manifest rest
  // rotation — the rotate commits factor one of them back out of the
  // composed group quaternion (§7.7), depending on which is edited. The
  // gizmo takes quaternions; euler → quat is the exact direction.
  const selectedPivotRot = useMemo<QuatTuple | undefined>(() => {
    if (selectedPart === null) return undefined;
    const rot = geometry.parts.find((p) => p.name === selectedPart)?.pivot.rot;
    return rot === undefined
      ? undefined
      : quatFromEulerZXYDeg([rot.x, rot.y, rot.z]);
  }, [geometry, selectedPart]);
  const selectedRestRot = useMemo<QuatTuple | undefined>(() => {
    if (selectedPart === null || manifest === undefined) return undefined;
    const rot = manifest.parts.find((p) => p.name === selectedPart)?.rotation;
    return rot === undefined
      ? undefined
      : quatFromEulerZXYDeg([rot[0], rot[1], rot[2]]);
  }, [manifest, selectedPart]);

  // ── Transform sub-target: what the tools grip. ──
  // Marker registry, keyed 'pivot' / 'socket:<name>' — only the
  // selected part's PartGizmos registers, so no part prefix needed.
  const subObjects = useRef(new Map<string, Object3D>());
  const registerSubObject = useCallback(
    (key: string, obj: Object3D | null) => {
      if (obj === null) subObjects.current.delete(key);
      else subObjects.current.set(key, obj);
    },
    [],
  );
  // The raw pick, tagged with the part it was made on; treated as
  // 'part' whenever it doesn't validate against the current selection
  // (selection changed, socket renamed away, pivot under rotate tool).
  const [subPick, setSubPick] = useState<{
    part: string;
    sub: TransformSubTarget;
  }>({ part: '', sub: { kind: 'part' } });
  const subTarget: TransformSubTarget = useMemo(() => {
    if (selectedPart === null || subPick.part !== selectedPart) {
      return { kind: 'part' };
    }
    const sub = subPick.sub;
    if (sub.kind === 'pivot' && tool !== 'move' && tool !== 'rotate') {
      return { kind: 'part' };
    }
    if (sub.kind === 'socket') {
      const part = geometry.parts.find((p) => p.name === selectedPart);
      if (
        part === undefined ||
        !part.sockets.some((s) => s.name === sub.socket)
      ) {
        return { kind: 'part' };
      }
    }
    return sub;
  }, [selectedPart, subPick, tool, geometry]);

  // Clicking a part body (or empty space) resets the sub-target along
  // with the selection. Inert while a voxel tool is active: clicks are
  // edits there, and losing the selection mid-paint would be an accident.
  // (Cited "design §2.6" until docs/preview-editing-design.md was deleted
  // in b110ec7 — the reasoning is short enough to just say.)
  const selectAndResetSub = useCallback(
    (name: string | null) => {
      if (tool === 'erase' || tool === 'paint') return;
      setSubPick({ part: name ?? '', sub: { kind: 'part' } });
      onSelectPart(name);
    },
    [onSelectPart, tool],
  );

  // Marker picking config for the selected part's PartGizmos. While a
  // transform tool is active, pivot + socket markers are forced visible
  // (they're the pick targets) regardless of the overlay toggles.
  const picking: GizmoPicking | null =
    transformMode !== null && selectedPart !== null
      ? {
          pivotPickable: tool === 'move' || tool === 'rotate',
          active: subTarget,
          onPick: (sub) => setSubPick({ part: selectedPart, sub }),
          register: registerSubObject,
        }
      : null;
  const gizmoShow: GizmoVisibility =
    transformMode !== null
      ? { ...gizmos, pivot: true, sockets: true }
      : gizmos;

  const roots = useMemo(
    () => buildRigTreeOf(displayGeometry.parts, manifest),
    [displayGeometry, manifest],
  );

  // Framing deliberately does NOT track geometry/manifest edits: it
  // recomputes on load (framingKey) and view switch only. A move-gizmo
  // drag rewrites the manifest, and recomputing the center from the new
  // bbox would make OrbitControls re-snap — the viewpoint drifting
  // after every edit.
  /* eslint-disable react-hooks/exhaustive-deps */
  const target = useMemo<[number, number, number]>(
    () => computeSceneCenter(geometry, manifest, layoutOf(viewMode)),
    [framingKey, viewMode],
  );

  const radius = useMemo(() => {
    const span = computeSceneSpan(geometry, manifest, layoutOf(viewMode));
    return Math.max(span.w, span.h, span.d) * 1.8;
  }, [framingKey, viewMode]);
  /* eslint-enable react-hooks/exhaustive-deps */

  // The grid's extent comes from the model's WORLD bounds, not from the
  // largest part's own size: rig positions are signed, and the old formula
  // could not grow past its floor of 20 however far a model reached.
  const bounds = useMemo(
    () => computeSceneBounds(geometry, manifest, layoutOf(viewMode)),
    [geometry, manifest, viewMode],
  );

  // Which gizmo host to mount for the current sub-target. Part-body
  // transforms exist only in rig view; pivot / socket
  // markers are grabbable in both geometry and rig views.
  let gizmoHost = null;
  if (
    transformMode !== null &&
    selectedPart !== null &&
    !hiddenParts.has(selectedPart)
  ) {
    if (subTarget.kind === 'pivot') {
      gizmoHost =
        transformMode === 'translate' ? (
          <TransformGizmoHost
            registry={subObjects}
            objectKey="pivot"
            mode="translate"
            snapCoarse={0.5}
            factorOutLeft={undefined}
            factorOutRight={undefined}
            onCommitPosition={(p) => onMovePivot(selectedPart, p)}
            onCommitRotation={() => {}}
          />
        ) : rigMode ? (
          // Pivot ROTATE (rig view) edits pivot.rot but attaches to the
          // part's rig group — same live preview as a part rotate (the
          // whole subtree turns around the pivot); the commit just
          // factors the MANIFEST rotation out from the left instead,
          // keeping q_pivot's share of the §7.7 composite.
          <TransformGizmoHost
            registry={partObjects}
            objectKey={selectedPart}
            mode="rotate"
            snapCoarse={1}
            factorOutLeft={selectedRestRot}
            factorOutRight={undefined}
            onCommitPosition={() => {}}
            onCommitRotation={(r) => onRotatePivot(selectedPart, r)}
          />
        ) : (
          // Pivot ROTATE (geometry view): the geometry renders untransformed
          // here, so the marker's own axes cross — which this view
          // rotates by pivot.rot (PartGizmos applyPivotRot) — IS the
          // live preview. World frame == part frame, so the marker's
          // quaternion is stored as-is.
          <TransformGizmoHost
            registry={subObjects}
            objectKey="pivot"
            mode="rotate"
            snapCoarse={1}
            factorOutLeft={undefined}
            factorOutRight={undefined}
            onCommitPosition={() => {}}
            onCommitRotation={(r) => onRotatePivot(selectedPart, r)}
          />
        );
    } else if (subTarget.kind === 'socket') {
      const socket = subTarget.socket;
      gizmoHost = (
        <TransformGizmoHost
          registry={subObjects}
          objectKey={`socket:${socket}`}
          mode={transformMode}
          snapCoarse={0.5}
          factorOutLeft={undefined}
          factorOutRight={undefined}
          onCommitPosition={(p) => onMoveSocket(selectedPart, socket, p)}
          onCommitRotation={(r) => onRotateSocket(selectedPart, socket, r)}
        />
      );
    } else if (rigMode) {
      gizmoHost = (
        <TransformGizmoHost
          registry={partObjects}
          objectKey={selectedPart}
          mode={transformMode}
          snapCoarse={1}
          factorOutLeft={undefined}
          factorOutRight={selectedPivotRot}
          onCommitPosition={(p) => onMovePart(selectedPart, p)}
          onCommitRotation={(r) => onRotatePart(selectedPart, r)}
        />
      );
    }
  }

  return (
    <Canvas
      camera={{ position: [radius, radius, radius], fov: 50 }}
      shadows={false}
      onPointerMissed={() => selectAndResetSub(null)}
    >
      <StudioBackground />
      <StudioLighting />
      <StudioGrid min={bounds.min} max={bounds.max} visible={showGrid} />
      {rigMode ? (
        <RiggedParts
          roots={roots}
          palette={geometry.palette}
          poses={null}
          hiddenParts={hiddenParts}
          partPalettes={partPalettes}
          selectedPart={selectedPart}
          gizmos={gizmoShow}
          onSelectPart={selectAndResetSub}
          registerObject={registerPartObject}
          picking={picking}
          voxelStroke={voxelStroke}
          // A part hidden at rest (§6.2) is drawn while it is selected, so
          // it can be found and edited in place.
          revealPart={selectedPart}
        />
      ) : (
        // Geometry view: origin-stacked, no rig transforms by design. Part
        // local coords ARE world coords here, so gizmos render in place.
        visibleParts.map((part) => (
          <group
            key={part.name}
            position={[0, 0, 0]}
            {...(voxelStroke !== null &&
              (voxelStroke.anyPart || part.name === selectedPart) && {
                onPointerDown: (e: ThreeEvent<PointerEvent>) =>
                  voxelStroke.onPointerDown(e, part.name),
                onPointerMove: (e: ThreeEvent<PointerEvent>) =>
                  voxelStroke.onPointerMove(e, part.name),
              })}
            onClick={(e) => {
              // delta > 2px = an orbit drag's terminal click, not a
              // pick. A ray that also hit a gizmo marker yields to it
              // (markers sit inside the mesh — see RiggedParts).
              if (e.delta > 2) return;
              if (
                e.intersections.some(
                  (i) => i.object.userData['gizmoMarker'] === true,
                )
              ) {
                return;
              }
              e.stopPropagation();
              selectAndResetSub(part.name);
            }}
          >
            <PartMesh
              part={part}
              palette={partPalettes?.get(part.name) ?? geometry.palette}
              raycastDisabled={
                part.name === voxelStroke?.part && voxelStroke.snapshot != null
              }
            />
            {/* Invisible stroke-start hit proxy — see RiggedParts. */}
            {voxelStroke !== null &&
              part.name === voxelStroke.part &&
              voxelStroke.snapshot !== null && (
                <group visible={false}>
                  <PartMesh
                    part={voxelStroke.snapshot}
                    palette={partPalettes?.get(part.name) ?? geometry.palette}
                  />
                </group>
              )}
            {part.name === voxelStroke?.part &&
              voxelStroke.ghost != null &&
              voxelStroke.ghost.cells.map(([x, y, z]) => (
                <mesh
                  key={`${x},${y},${z}`}
                  position={[x + 0.5, y + 0.5, z + 0.5]}
                  raycast={ghostNoRaycast}
                >
                  <boxGeometry args={[1, 1, 1]} />
                  <meshStandardMaterial color={voxelStroke.ghost!.color} />
                </mesh>
              ))}
            {part.name === selectedPart && (
              <PartGizmos
                part={part}
                show={gizmoShow}
                picking={picking}
                applyPivotRot
              />
            )}
          </group>
        ))
      )}
      {gizmoHost}
      {/* While a voxel tool holds the plain left-drag for strokes, the
          orbit moves to Alt+drag. Pan/zoom unchanged. */}
      <OrbitControls
        target={target}
        makeDefault
        enableRotate={!voxelActive || altHeld}
      />
    </Canvas>
  );
}
