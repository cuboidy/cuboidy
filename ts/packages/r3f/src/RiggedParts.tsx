import { useMemo } from 'react';
import type { ThreeEvent } from '@react-three/fiber';
import type { Palette, Part, Pose } from '@cuboidy/core';
import type { Object3D } from 'three';
import { partPlacement, type RigNode } from '@cuboidy/three';
import type { GizmoVisibility } from './view-types.js';
import { PartGizmos, type GizmoPicking } from './PartGizmos.js';
import { PartMesh } from './PartMesh.js';

interface Props {
  roots: readonly RigNode[];
  palette: Palette;
  // Per-part sampled poses. `null` → rest pose for every part (the static
  // rig). A part absent from the map also falls back to rest.
  poses: Map<string, Pose> | null;
  hiddenParts: ReadonlySet<string>;
  // Per-part palette override (SPEC §6.10): with no manifest binding,
  // each part resolves against its DEFINING file's inline palette.
  // Absent = every part uses `palette`.
  partPalettes?: ReadonlyMap<string, Palette> | undefined;
  // Selection gizmos: the selected part draws pivot / socket / frame
  // overlays per the visibility flags. Null = no part selected.
  selectedPart: string | null;
  // Absent = every flag off (a caller that never selects a part, such as
  // the workspace's per-instance RiggedParts, has nothing to toggle these
  // for and previously had to pass an all-false constant just to satisfy
  // this prop).
  gizmos?: GizmoVisibility | undefined;
  // Click-to-select: fired with the clicked part's name. The caller
  // owns deselection (Canvas onPointerMissed).
  onSelectPart: (name: string) => void;
  // Exposes each part's outer rig group (whose local transform IS the
  // parent-relative manifest position/rotation) so the owner can attach
  // a transform gizmo to it. Called with null on unmount.
  registerObject?: ((name: string, obj: Object3D | null) => void) | undefined;
  // Marker picking for the SELECTED part's gizmos — see PartGizmos.
  picking?: GizmoPicking | null | undefined;
  // Voxel-tool stroke handlers, attached to the SELECTED part's mesh
  // group only — or to every part's, with `anyPart`.
  voxelStroke?: VoxelStrokeHandlers | null | undefined;
  // A part drawn even though it is hidden at rest (§6.2) — an editor showing
  // the part being edited. Only the rest-pose hiding is lifted: a part a
  // clip's pose hides stays hidden, and so does one in `hiddenParts`.
  revealPart?: string | null | undefined;
}

export interface VoxelStrokeHandlers {
  // Strokes may start on any part, not only the selected one (the editor's
  // region tool: marking cells changes no shape, so there is no reason to
  // make you select a part first). A stroke still stays on the part it
  // started on.
  anyPart: boolean;
  // The part the stroke in progress belongs to (the snapshot's and the
  // ghost's), else the one a stroke would start on.
  part: string | null;
  onPointerDown: (e: ThreeEvent<PointerEvent>, part: string) => void;
  onPointerMove: (e: ThreeEvent<PointerEvent>, part: string) => void;
  // Non-null while a stroke is in progress: the part's geometry as it
  // was at STROKE START. Rendered as an invisible hit proxy so the
  // whole drag raycasts against the start-of-stroke surface — erasing
  // must not tunnel into the voxels a just-erased cell was hiding
  // (MagicaVoxel semantics: one drag shaves one layer).
  snapshot: Part | null;
  // Attach cells outside the current grid, previewed as ghost cubes in
  // part-local coords (the grid grows only at commit). Raycast-inert:
  // they must never become stroke targets themselves.
  ghost: {
    cells: readonly (readonly [number, number, number])[];
    color: number;
  } | null;
}

// Ghost cubes / hit proxies never take raycasts.
const noRaycast = () => null;

// Default for the `gizmos` prop: nothing selectable draws an overlay,
// which is correct for a caller with no selection concept at all.
const ALL_GIZMOS_OFF: GizmoVisibility = {
  pivot: false,
  sockets: false,
  frame: false,
};

// Renders the rig forest as nested three.js groups so a parent's animated
// transform carries its whole subtree (SPEC §6.2 rigid hierarchy). Each
// part-group's transform reproduces the SPEC §7.7 formula
//   v_parent = part.position + anim.pos + M_rot·M_pivot·M_anim·S_anim·(v_local − pivot.pos)
// by placing the group at part.position+anim.pos (so the group origin IS the
// part's pivot), rotating/scaling there, and offsetting the mesh by −pivot.
// The rotation composition itself lives in @cuboidy/core (rig-transform),
// so this view can never drift from the CLI's interpretation of §7.7.
export function RiggedParts({
  roots,
  palette,
  poses,
  hiddenParts,
  partPalettes,
  selectedPart,
  gizmos = ALL_GIZMOS_OFF,
  onSelectPart,
  registerObject,
  picking,
  voxelStroke,
  revealPart,
}: Props) {
  return (
    <>
      {roots.map((node) => (
        <RigNodeView
          key={node.part.name}
          node={node}
          palette={palette}
          poses={poses}
          hiddenParts={hiddenParts}
          partPalettes={partPalettes}
          selectedPart={selectedPart}
          gizmos={gizmos}
          onSelectPart={onSelectPart}
          registerObject={registerObject}
          picking={picking}
          voxelStroke={voxelStroke}
          revealPart={revealPart}
        />
      ))}
    </>
  );
}

interface NodeProps {
  node: RigNode;
  palette: Palette;
  poses: Map<string, Pose> | null;
  hiddenParts: ReadonlySet<string>;
  partPalettes?: ReadonlyMap<string, Palette> | undefined;
  selectedPart: string | null;
  gizmos: GizmoVisibility;
  onSelectPart: (name: string) => void;
  registerObject?: ((name: string, obj: Object3D | null) => void) | undefined;
  picking?: GizmoPicking | null | undefined;
  voxelStroke?: VoxelStrokeHandlers | null | undefined;
  revealPart?: string | null | undefined;
}

function RigNodeView({
  node,
  palette,
  poses,
  hiddenParts,
  partPalettes,
  selectedPart,
  gizmos,
  onSelectPart,
  registerObject,
  picking,
  voxelStroke,
  revealPart,
}: NodeProps) {
  const part = node.part;
  // Absent: at rest, drawn by its §6.2 rest visibility (partPlacement).
  const pose = poses?.get(part.name);

  // SPEC §7.7, from @cuboidy/three: the group's parent-relative position,
  // q_rotation · q_pivot · q_anim, S_total = rest scale ⊙ animated scale,
  // and the −pivot offset the mesh sits at inside the scaled group.
  //
  // The same call the imperative builder makes. It used to be spelled out
  // here, and the rest half of S_total was missing from that spelling —
  // which made this viewport blind to a whole field: a model whose only
  // difference from another was its parts' rest `scale` drew identically,
  // and rest scale is exactly what an author reaches for to lift a buried
  // surface off the one covering it.
  const placement = useMemo(() => partPlacement(node, pose), [node, pose]);

  const meshVisible =
    (placement.visible || (pose === undefined && part.name === revealPart)) &&
    !hiddenParts.has(part.name);

  return (
    // Outer group carries position + rotation only: child PART groups are
    // siblings of the scale group below, so they attach at this part's pivot
    // (the outer group origin) and ride its position/rotation — but are NOT
    // scaled by this part's own scale, rest or animated (SPEC §7.7 scopes
    // S_total to the part's own (v_local − pivot.pos), and §6.2 places
    // children at the pivot in parent space).
    <group
      position={placement.position}
      quaternion={placement.quaternion}
      ref={(obj: Object3D | null) => registerObject?.(part.name, obj)}
    >
      {/* Scale group: applies S_total, the manifest's rest scale times the
          animated one. The −pivot offset lives INSIDE it so the scale is
          centered on pivot.pos (scaling (v_local − pivot.pos), not
          (v_local) − pivot). At [1,1,1] this is a no-op. */}
      <group scale={placement.scale}>
        <group
          position={placement.pivotOffset}
          visible={meshVisible}
          {...(voxelStroke != null &&
            (voxelStroke.anyPart || part.name === selectedPart) && {
              onPointerDown: (e: ThreeEvent<PointerEvent>) =>
                voxelStroke.onPointerDown(e, part.name),
              onPointerMove: (e: ThreeEvent<PointerEvent>) =>
                voxelStroke.onPointerMove(e, part.name),
            })}
          onClick={(e) => {
            // An orbit drag ends in a click too — r3f's delta (px moved
            // between down and up) tells them apart. A hidden part lets
            // the ray pass through to whatever is behind it (three's
            // raycaster ignores `visible`, so guard here). A ray that
            // also hit a gizmo marker yields to it: the marker usually
            // sits INSIDE the mesh, so the part surface is the nearer
            // hit and would otherwise swallow the pick.
            if (!meshVisible || e.delta > 2) return;
            if (
              e.intersections.some(
                (i) => i.object.userData['gizmoMarker'] === true,
              )
            ) {
              return;
            }
            e.stopPropagation();
            onSelectPart(part.name);
          }}
        >
          <PartMesh
            part={part}
            palette={partPalettes?.get(part.name) ?? palette}
            raycastDisabled={
              part.name === voxelStroke?.part && voxelStroke.snapshot != null
            }
          />
          {/* Invisible stroke-start hit proxy (see VoxelStrokeHandlers.
              snapshot): invisible objects still raycast, and since a
              stroke only removes material, its surface is always the
              NEAREST hit — the visible, partially-erased mesh sits at
              or behind it. */}
          {voxelStroke != null &&
            part.name === voxelStroke.part &&
            voxelStroke.snapshot !== null && (
              <group visible={false}>
                <PartMesh
                  part={voxelStroke.snapshot}
                  palette={partPalettes?.get(part.name) ?? palette}
                />
              </group>
            )}
          {part.name === voxelStroke?.part &&
            voxelStroke.ghost != null &&
            voxelStroke.ghost.cells.map(([x, y, z]) => (
              <mesh
                key={`${x},${y},${z}`}
                position={[x + 0.5, y + 0.5, z + 0.5]}
                raycast={noRaycast}
              >
                <boxGeometry args={[1, 1, 1]} />
                <meshStandardMaterial color={voxelStroke.ghost!.color} />
              </mesh>
            ))}
          {/* Gizmos live in the same local frame as the mesh (and inside
              the scale group), so the frame follows animated scale while
              the pivot marker — the scale center — stays put. */}
          {part.name === selectedPart && (
            <PartGizmos part={part} show={gizmos} picking={picking ?? null} />
          )}
        </group>
      </group>
      {node.children.map((child) => (
        <RigNodeView
          key={child.part.name}
          node={child}
          palette={palette}
          poses={poses}
          hiddenParts={hiddenParts}
          partPalettes={partPalettes}
          selectedPart={selectedPart}
          gizmos={gizmos}
          onSelectPart={onSelectPart}
          registerObject={registerObject}
          picking={picking}
          voxelStroke={voxelStroke}
          revealPart={revealPart}
        />
      ))}
    </group>
  );
}
