import { AIR, indexToChar, isIdentifier, type Part, type RegionGrid, type Regions } from '@cuboidy/core';
import { regionAt } from './region-view.js';

// SPEC §7.13 region painting: one stroke's worth of cells put into a region
// (or taken out of every region, `region: null`).
export interface RegionMark {
  x: number;
  y: number;
  z: number;
  region: string | null;
}

// The keys a grid may use, in the order §7.13 says to write them: the §7.4
// voxel alphabet, `.` excepted.
const KEY_ORDER: readonly string[] = Array.from({ length: 64 }, (_, i) => indexToChar(i));

// `part` with `marks` applied to its regions, in the form §7.13 calls for:
//
// - no cell in any region      → the field is dropped;
// - every solid cell in one    → the NAME form (`"regions": "skin"`), which
//   is also the form that keeps covering cells added later;
// - anything else              → a GRID.
//
// Working on the grid's characters rather than on names keeps what the
// author wrote: an unedited cell keeps its key even where two keys name the
// same region, and a region already in the grid is painted with the key it
// already has. A new region gets its name's first letter when that is free,
// else the first free key. Marks on air are ignored; a mark left on air by
// some earlier edit (W12) is left to the voxel tools' refit, not cleared
// here behind the author's back.
export function markRegions(part: Part, marks: readonly RegionMark[]): Part {
  const { w, h, d } = part.size;
  const solid = (x: number, y: number, z: number) => {
    const v = part.voxels[y]?.[z]?.[x];
    return v !== undefined && v !== AIR;
  };

  // Start from the grid the part has, the name form spelled out as one.
  const keys = new Map<string, string>(); // key → name
  const cells: string[][][] = [];
  const prev = part.regions;
  if (prev !== undefined && typeof prev !== 'string') {
    for (const [k, n] of Object.entries(prev.keys)) keys.set(k, n);
  }
  const nameKey = typeof prev === 'string' ? allocKey(prev, keys) : null;
  for (let y = 0; y < h; y++) {
    const layer: string[][] = [];
    for (let z = 0; z < d; z++) {
      const row: string[] = [];
      for (let x = 0; x < w; x++) {
        if (prev === undefined) row.push('.');
        else if (typeof prev === 'string') row.push(solid(x, y, z) ? nameKey! : '.');
        else row.push(prev.cells[y]?.[z]?.[x] ?? '.');
      }
      layer.push(row);
    }
    cells.push(layer);
  }

  let changed = false;
  for (const m of marks) {
    if (!solid(m.x, m.y, m.z)) continue;
    if (m.region !== null && !isIdentifier(m.region)) continue;
    const row = cells[m.y]![m.z]!;
    const cur = row[m.x]!;
    const curName = cur === '.' ? null : (keys.get(cur) ?? null);
    if (curName === m.region) continue;
    row[m.x] = m.region === null ? '.' : keyFor(m.region, keys);
    changed = true;
  }
  if (!changed) return part;

  // Which names the solid cells hold now, and whether any mark sits on air.
  const used = new Set<string>();
  const names = new Set<string>();
  let unmarkedSolid = false;
  let markOnAir = false;
  for (let y = 0; y < h; y++)
    for (let z = 0; z < d; z++)
      for (let x = 0; x < w; x++) {
        const c = cells[y]![z]![x]!;
        if (c === '.') {
          if (solid(x, y, z)) unmarkedSolid = true;
          continue;
        }
        used.add(c);
        if (solid(x, y, z)) names.add(keys.get(c)!);
        else markOnAir = true;
      }

  const { regions: _old, ...rest } = part;
  if (used.size === 0) return rest;
  if (!unmarkedSolid && !markOnAir && names.size === 1) {
    return { ...rest, regions: [...names][0]! };
  }
  const grid: RegionGrid = {
    keys: Object.fromEntries(
      KEY_ORDER.filter((k) => used.has(k)).map((k) => [k, keys.get(k)!]),
    ),
    cells: cells.map((layer) => layer.map((row) => row.join(''))),
  };
  return { ...rest, regions: grid satisfies Regions };
}

// The key a region is painted with: the first (in §7.13 order) that already
// names it, or a new one.
function keyFor(name: string, keys: Map<string, string>): string {
  for (const k of KEY_ORDER) if (keys.get(k) === name) return k;
  return allocKey(name, keys);
}

function allocKey(name: string, keys: Map<string, string>): string {
  const first = name[0]!;
  const key =
    KEY_ORDER.includes(first) && !keys.has(first)
      ? first
      : KEY_ORDER.find((k) => !keys.has(k));
  // 64 keys and more distinct regions than that on one part is not a model
  // anyone draws; refuse loudly rather than reuse a key.
  if (key === undefined) throw new Error('a part cannot hold more than 64 regions');
  keys.set(key, name);
  return key;
}

// The cells a fill from (x, y, z) reaches: that solid cell and every solid
// cell joined to it face to face through cells of the same palette entry.
// Read from the voxels as they are, not from what the region view draws,
// so cells already in a region are reached by their colour too — filling a
// face reaches the skin cells that were marked one by one before.
export function connectedSameColor(
  part: Part,
  x: number,
  y: number,
  z: number,
): { x: number; y: number; z: number }[] {
  const at = (cx: number, cy: number, cz: number) => part.voxels[cy]?.[cz]?.[cx];
  const value = at(x, y, z);
  if (value === undefined || value === AIR) return [];
  const seen = new Set<string>();
  const out: { x: number; y: number; z: number }[] = [];
  const stack: [number, number, number][] = [[x, y, z]];
  while (stack.length > 0) {
    const [cx, cy, cz] = stack.pop()!;
    const key = `${cx},${cy},${cz}`;
    if (seen.has(key) || at(cx, cy, cz) !== value) continue;
    seen.add(key);
    out.push({ x: cx, y: cy, z: cz });
    stack.push(
      [cx + 1, cy, cz],
      [cx - 1, cy, cz],
      [cx, cy + 1, cz],
      [cx, cy - 1, cz],
      [cx, cy, cz + 1],
      [cx, cy, cz - 1],
    );
  }
  return out;
}

// A region renamed on one part (§7.13): the name form, or the grid's keys
// that name it, now name `to`. Cells and keys stay as the author wrote them.
// The caller refuses a `to` that is already a region; regions are
// model-wide, so that would be a merge, not a rename.
export function renameRegion(part: Part, from: string, to: string): Part {
  const r = part.regions;
  if (r === undefined) return part;
  if (typeof r === 'string') return r === from ? { ...part, regions: to } : part;
  if (!Object.values(r.keys).includes(from)) return part;
  const keys = Object.fromEntries(
    Object.entries(r.keys).map(([k, n]) => [k, n === from ? to : n]),
  );
  return { ...part, regions: { keys, cells: r.cells } };
}

// A region taken off one part: its cells go into no region, and what is
// left is written in the form §7.13 calls for, as a brush stroke's is.
export function deleteRegion(part: Part, name: string): Part {
  const marks: RegionMark[] = [];
  part.voxels.forEach((layer, y) =>
    layer.forEach((row, z) =>
      row.forEach((_, x) => {
        if (regionAt(part, x, y, z) === name) marks.push({ x, y, z, region: null });
      }),
    ),
  );
  return marks.length === 0 ? part : markRegions(part, marks);
}
