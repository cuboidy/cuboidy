import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMesh, type MeshData } from '../src/mesh.js';
import { mergeFaces } from '../src/mesh-merge.js';
import type { Palette, Part } from '../src/geometry/types.js';
import { AIR } from '../src/geometry/voxel-row.js';
import { loadPackage } from '../src/package-loader.js';
import { rgba } from './helpers/palette.js';

// mergeFaces is a renderer's step: fewer quads, the SAME surface. The test
// that carries it cuts every merged quad back into unit faces and asks for
// exactly what buildMesh emitted -- same cells, normals, colours, alphas,
// materials -- over every shipped model.

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

interface Face {
  key: string;
  translucent: boolean;
}

// Every quad of `mesh` as unit faces, each as one comparable string.
function unitFaces(mesh: MeshData): Face[] {
  const out: Face[] = [];
  for (const g of mesh.groups) {
    const translucent = mesh.materials[g.material]!.translucent;
    for (let i = g.start; i < g.start + g.count; i += 6) {
      const v = mesh.indices[i]!;
      const corners = [0, 1, 2, 3].map((c) => [0, 1, 2].map((a) => mesh.positions[(v + c) * 3 + a]!));
      const n = [0, 1, 2].map((a) => mesh.normals[v * 3 + a]!);
      const axis = n.findIndex((x) => x !== 0);
      const [u, w] = [0, 1, 2].filter((a) => a !== axis);
      const lo = (a: number) => Math.min(...corners.map((c) => c[a]!));
      const hi = (a: number) => Math.max(...corners.map((c) => c[a]!));
      const colour = [0, 1, 2].map((a) => mesh.colors[v * 3 + a]!.toFixed(6)).join(',');
      for (let i0 = lo(u!); i0 < hi(u!); i0++) {
        for (let j0 = lo(w!); j0 < hi(w!); j0++) {
          out.push({
            key: `${n.join(',')}@${corners[0]![axis]}:${u}=${i0},${w}=${j0} ${colour} a${mesh.alphas[v]} m${g.material}`,
            translucent,
          });
        }
      }
    }
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

function quadCount(mesh: MeshData): number {
  return mesh.indices.length / 6;
}

// Each quad wound counter-clockwise seen from its normal's side.
function windingHolds(mesh: MeshData): boolean {
  for (let q = 0; q < mesh.indices.length; q += 6) {
    const v = mesh.indices[q]!;
    const p = (c: number) => [0, 1, 2].map((a) => mesh.positions[(v + c) * 3 + a]!);
    const [a, b, c] = [p(0), p(1), p(2)];
    const e1 = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
    const e2 = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
    const cross = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
    const n = [0, 1, 2].map((k) => mesh.normals[v * 3 + k]!);
    if (cross[0]! * n[0]! + cross[1]! * n[1]! + cross[2]! * n[2]! <= 0) return false;
  }
  return true;
}

function packages(): string[] {
  const models = readdirSync(join(REPO_ROOT, 'models')).map((m) => join(REPO_ROOT, 'models', m));
  const resolves = readdirSync(join(REPO_ROOT, 'fixtures', 'resolves')).map((m) =>
    join(REPO_ROOT, 'fixtures', 'resolves', m),
  );
  return [...models, ...resolves];
}

describe('mergeFaces over the shipped models', () => {
  it('covers exactly the faces buildMesh emitted, with fewer quads', async () => {
    let before = 0;
    let after = 0;
    for (const dir of packages()) {
      const loaded = await loadPackage(dir, (p) => readFile(join(dir, p), 'utf8').catch(() => null));
      expect(loaded.ok, dir).toBe(true);
      if (!loaded.ok) continue;
      for (const [name, rp] of loaded.value.project.parts) {
        const mesh = buildMesh(rp.part, rp.palette);
        const merged = mergeFaces(mesh);
        expect(unitFaces(merged), `${dir} ${name}`).toEqual(unitFaces(mesh));
        expect(windingHolds(merged), `${dir} ${name} winding`).toBe(true);
        expect(merged.materials).toBe(mesh.materials);
        expect(merged.groups.map((g) => g.material)).toEqual(mesh.groups.map((g) => g.material));
        // Opaque first, as buildMesh lays it out.
        const opaque = merged.groups
          .filter((g) => !merged.materials[g.material]!.translucent)
          .reduce((n, g) => n + g.count, 0);
        expect(merged.opaqueIndexCount).toBe(opaque);
        before += quadCount(mesh);
        after += quadCount(merged);
      }
    }
    // 26,126 unit faces across the nine models; about four in five go.
    expect(after).toBeLessThan(before * 0.3);
  }, 30_000); // every shipped model, meshed twice: seconds, not milliseconds
});

describe('mergeFaces rules', () => {
  const RED: Palette = [rgba(255, 0, 0, 255), rgba(0, 0, 255, 255), rgba(0, 255, 0, 128)];
  // A 4×1×1 row; `cells` gives each voxel's palette index.
  const row = (cells: number[]): Part => ({
    name: 'row',
    size: { w: cells.length, h: 1, d: 1 },
    pivot: { pos: { x: 0, y: 0, z: 0 } },
    sockets: [],
    voxels: [[cells]],
  });

  it('a row of one colour is six quads, whatever its length', () => {
    expect(quadCount(mergeFaces(buildMesh(row([0, 0, 0, 0]), RED)))).toBe(6);
  });

  it('keeps colours apart', () => {
    // Top, bottom, front, back each split in two; two ends.
    expect(quadCount(mergeFaces(buildMesh(row([0, 0, 1, 1]), RED)))).toBe(10);
  });

  it('keeps tags apart, and the tag is read off the cell behind the face', () => {
    const part = row([0, 0, 0, 0]);
    const seen = new Set<string>();
    const merged = mergeFaces(buildMesh(part, RED), {
      tagOf: (x, y, z) => {
        seen.add(`${x},${y},${z}`);
        return x < 2 ? 1 : 2;
      },
    });
    expect(quadCount(merged)).toBe(10);
    // Only real cells are asked about.
    expect([...seen].sort()).toEqual(['0,0,0', '1,0,0', '2,0,0', '3,0,0']);
  });

  it('leaves translucent faces one per cell', () => {
    const mesh = buildMesh(row([2, 2, 2, 2]), RED);
    // One translucent run is one surface (§7.4): its outer faces only.
    expect(quadCount(mergeFaces(mesh))).toBe(quadCount(mesh));
  });

  it('merges a hollowed plate around its hole', () => {
    const g = [
      [0, 0, 0],
      [0, AIR, 0],
      [0, 0, 0],
    ];
    const part: Part = {
      name: 'plate',
      size: { w: 3, h: 1, d: 3 },
      pivot: { pos: { x: 0, y: 0, z: 0 } },
      sockets: [],
      voxels: [g],
    };
    const mesh = buildMesh(part, RED);
    const merged = mergeFaces(mesh);
    expect(unitFaces(merged)).toEqual(unitFaces(mesh));
    expect(quadCount(merged)).toBeLessThan(quadCount(mesh));
  });
});
