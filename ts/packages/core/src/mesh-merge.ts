import type { MeshData, MeshGroup } from './mesh.js';

// Greedy meshing, as an OPTIONAL step a renderer applies to `buildMesh`'s
// output. `buildMesh` itself is unchanged: it emits one face per exposed
// voxel side, and that unit-face form stays what everything that compares
// or counts faces reads — `cuboidy-query --mesh`, the parity data the C#
// and Python ports are checked against, `cuboidy-clash`, a game's own face
// budget. SPEC §7.4 compares meshes by the SURFACE they cover, so a merged
// mesh is the same mesh drawn with fewer quads; two implementations need not
// merge alike, only cover the same cells.
//
// What merges: OPAQUE faces lying in one plane, facing one way, of one
// colour, alpha and material, and — when the caller tags cells — of one tag.
// Each such set is covered with rectangles grown greedily (row by row, each
// as wide and then as tall as it will go). On the shipped models that is
// about four faces in five gone.
//
// What does not:
//   - translucent faces. §7.4 sorts them back to front PER FACE, and a large
//     face sorted by its middle is wrong more often than a unit one; there
//     are few of them, and they pass through as they came.
//   - anything a caller keeps per CELL. A face no longer belongs to one
//     voxel once it is merged, so a renderer that reads a cell off each face
//     (a recolour tag, a face drawing swapped per cell, a part shattering
//     voxel by voxel) either passes `tagOf`, which keeps cells of different
//     tags apart, or does not merge that part at all.
//
// Merging can leave a T-junction where a large face meets smaller ones
// along an edge without sharing a corner. Voxel faces meet on exact integer
// coordinates, so the rasterizer's shared-edge rule normally closes the
// seam; a renderer that sees hairline cracks can leave the part unmerged.

export interface MergeOptions {
  // A number per CELL (voxel x, y, z in the part's own grid). Faces merge
  // only within cells of one number. The cell a face belongs to is the voxel
  // half a voxel behind the face's middle.
  tagOf?: (x: number, y: number, z: number) => number;
}

export function mergeFaces(mesh: MeshData, options: MergeOptions = {}): MeshData {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const alphas: number[] = [];
  const indices: number[] = [];
  const groups: MeshGroup[] = [];
  let opaqueIndexCount = 0;
  let vertCount = 0;

  const emitQuad = (
    corners: ReadonlyArray<readonly [number, number, number]>,
    normal: readonly [number, number, number],
    rgb: readonly [number, number, number],
    alpha: number,
  ): void => {
    for (const c of corners) {
      positions.push(c[0], c[1], c[2]);
      normals.push(normal[0], normal[1], normal[2]);
      colors.push(rgb[0], rgb[1], rgb[2]);
      alphas.push(alpha);
    }
    indices.push(vertCount, vertCount + 1, vertCount + 2, vertCount, vertCount + 2, vertCount + 3);
    vertCount += 4;
  };

  for (const group of mesh.groups) {
    const start = indices.length;
    const translucent = mesh.materials[group.material]?.translucent ?? false;
    // A quad is six indices laid out (v, v+1, v+2, v, v+2, v+3) by
    // `buildMesh`; its first index is its first vertex.
    const quads: number[] = [];
    for (let i = group.start; i < group.start + group.count; i += 6) quads.push(mesh.indices[i]!);

    if (translucent) {
      for (const v of quads) {
        emitQuad(cornersAt(mesh, v), normalAt(mesh, v), colorAt(mesh, v), mesh.alphas[v]!);
      }
    } else {
      const sets = new Map<string, FaceSet>();
      for (const v of quads) {
        const corners = cornersAt(mesh, v);
        const normal = normalAt(mesh, v);
        const axis = dominantAxis(normal);
        const [u, w] = OTHER_AXES[axis]!;
        const rgb = colorAt(mesh, v);
        const alpha = mesh.alphas[v]!;
        const tag = options.tagOf === undefined ? 0 : options.tagOf(...cellOf(corners, normal));
        const plane = corners[0]![axis]!;
        const key = `${axis}|${normal[axis]}|${plane}|${rgb.join(',')}|${alpha}|${tag}`;
        const set: FaceSet = sets.get(key) ?? { axis, u, w, plane, normal, rgb, alpha, cells: new Set() };
        sets.set(key, set);
        set.cells.add(cellKey(minOf(corners, u), minOf(corners, w)));
      }
      for (const set of sets.values()) {
        for (const rect of greedyRectangles(set.cells)) {
          emitQuad(rectCorners(set, rect), set.normal, set.rgb, set.alpha);
        }
      }
    }

    groups.push({ start, count: indices.length - start, material: group.material });
    if (!translucent) opaqueIndexCount = indices.length;
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    alphas: new Float32Array(alphas),
    indices: vertCount > 65535 ? new Uint32Array(indices) : new Uint16Array(indices),
    opaqueIndexCount,
    materials: mesh.materials,
    groups,
  };
}

type Vec3 = readonly [number, number, number];

interface FaceSet {
  axis: number;
  u: number;
  w: number;
  plane: number;
  normal: Vec3;
  rgb: Vec3;
  alpha: number;
  // Each face's lower corner in the plane, as `cellKey(u, w)`.
  cells: Set<number>;
}

interface Rect {
  u: number;
  w: number;
  du: number;
  dw: number;
}

const OTHER_AXES: ReadonlyArray<readonly [number, number]> = [
  [1, 2],
  [0, 2],
  [0, 1],
];

// A part is at most 1024 voxels on a side (§7.6), so a face's lower corner
// is 0..1024 on each in-plane axis and packs into one number exactly.
const SPAN = 2048;
const cellKey = (u: number, w: number): number => u * SPAN + w;

function cornersAt(mesh: MeshData, v: number): Vec3[] {
  const out: Vec3[] = [];
  for (let c = 0; c < 4; c++) {
    const o = (v + c) * 3;
    out.push([mesh.positions[o]!, mesh.positions[o + 1]!, mesh.positions[o + 2]!]);
  }
  return out;
}

const normalAt = (mesh: MeshData, v: number): Vec3 => [
  mesh.normals[v * 3]!,
  mesh.normals[v * 3 + 1]!,
  mesh.normals[v * 3 + 2]!,
];

const colorAt = (mesh: MeshData, v: number): Vec3 => [
  mesh.colors[v * 3]!,
  mesh.colors[v * 3 + 1]!,
  mesh.colors[v * 3 + 2]!,
];

function dominantAxis(n: Vec3): number {
  const ax = Math.abs(n[0]);
  const ay = Math.abs(n[1]);
  const az = Math.abs(n[2]);
  return ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
}

const minOf = (corners: readonly Vec3[], axis: number): number =>
  Math.min(...corners.map((c) => c[axis]!));

// The voxel a face belongs to: half a voxel behind its middle.
function cellOf(corners: readonly Vec3[], normal: Vec3): [number, number, number] {
  const mid = [0, 1, 2].map(
    (a) => (corners[0]![a]! + corners[1]![a]! + corners[2]![a]! + corners[3]![a]!) / 4 - normal[a]! * 0.5,
  );
  return [Math.floor(mid[0]!), Math.floor(mid[1]!), Math.floor(mid[2]!)];
}

// Cover `cells` with rectangles: the lowest row first, each rectangle as
// wide as the row runs and then as tall as every cell under it allows.
function greedyRectangles(cells: Set<number>): Rect[] {
  const left = new Set(cells);
  const order = [...cells].sort((a, b) => {
    const dw = (a % SPAN) - (b % SPAN);
    return dw !== 0 ? dw : a - b;
  });
  const out: Rect[] = [];
  for (const key of order) {
    if (!left.has(key)) continue;
    const u = Math.floor(key / SPAN);
    const w = key % SPAN;
    let du = 1;
    while (left.has(cellKey(u + du, w))) du++;
    let dw = 1;
    for (;;) {
      let row = true;
      for (let i = 0; i < du; i++) {
        if (!left.has(cellKey(u + i, w + dw))) {
          row = false;
          break;
        }
      }
      if (!row) break;
      dw++;
    }
    for (let i = 0; i < du; i++) {
      for (let j = 0; j < dw; j++) left.delete(cellKey(u + i, w + j));
    }
    out.push({ u, w, du, dw });
  }
  return out;
}

// A rectangle's four corners, wound counter-clockwise seen from the side the
// normal points to (§7.4), which is what every unit face it replaces was.
function rectCorners(set: FaceSet, r: Rect): Vec3[] {
  const at = (u: number, w: number): Vec3 => {
    const p: [number, number, number] = [0, 0, 0];
    p[set.axis] = set.plane;
    p[set.u] = u;
    p[set.w] = w;
    return p;
  };
  const ring = [
    at(r.u, r.w),
    at(r.u + r.du, r.w),
    at(r.u + r.du, r.w + r.dw),
    at(r.u, r.w + r.dw),
  ];
  const a = sub(ring[1]!, ring[0]!);
  const b = sub(ring[2]!, ring[0]!);
  const cross = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const facing = cross[0]! * set.normal[0] + cross[1]! * set.normal[1] + cross[2]! * set.normal[2];
  return facing > 0 ? ring : [ring[0]!, ring[3]!, ring[2]!, ring[1]!];
}

const sub = (a: Vec3, b: Vec3): [number, number, number] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
