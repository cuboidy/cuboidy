import { AIR, indexToChar, isIdentifier, type Part, type RegionGrid, type Regions } from '@cuboidy/core';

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
