import { AIR, MATTE, type Geometry, type Palette, type Part } from '@cuboidy/core';

// SPEC §7.13 regions, as the editor shows them. Regions change nothing a
// renderer draws, so there is nothing to see of them until the editor draws
// them itself: the region view swaps every solid cell's colour for its
// region's, and the rest of the preview (meshing, rig, clip playback) runs
// unchanged on the swapped geometry.

// One region across the whole model. Names are model-wide (§7.13: "a region
// of one name on two parts is one region"), so this is keyed by name alone.
export interface RegionSummary {
  name: string;
  // Parts with at least one solid cell in it, in model order.
  parts: string[];
  // Solid cells in it, over every part.
  cells: number;
}

// The region a cell is in, or null: air, an unmarked cell, or a part with no
// regions. A name covers every solid cell; a grid marks cells one by one,
// and a mark on air means nothing (it lints as W12).
export function regionAt(part: Part, x: number, y: number, z: number): string | null {
  const v = part.voxels[y]?.[z]?.[x];
  if (v === undefined || v === AIR) return null;
  const r = part.regions;
  if (r === undefined) return null;
  if (typeof r === 'string') return r;
  const key = r.cells[y]?.[z]?.[x];
  if (key === undefined || key === '.') return null;
  return r.keys[key] ?? null;
}

// Every region the model uses, sorted by name.
export function modelRegions(geometry: Geometry): RegionSummary[] {
  const byName = new Map<string, RegionSummary>();
  for (const part of geometry.parts) {
    forEachSolid(part, (x, y, z) => {
      const name = regionAt(part, x, y, z);
      if (name === null) return;
      let s = byName.get(name);
      if (s === undefined) {
        s = { name, parts: [], cells: 0 };
        byName.set(name, s);
      }
      s.cells++;
      if (s.parts[s.parts.length - 1] !== part.name) s.parts.push(part.name);
    });
  }
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// Distinct hues that read on the dark stage and stay clear of the UI's
// violet. Past the list, hues continue round the wheel by the golden angle.
const REGION_COLORS = [
  '#e4572e',
  '#2fb3e8',
  '#f2c230',
  '#6cbf3f',
  '#e9559a',
  '#1fb8a6',
  '#f08a24',
  '#b7dd4a',
  '#6f9cf2',
  '#c98bdb',
];

// The Paint regions tool's "none": take cells out of their region. `.` is
// what a grid writes for such a cell, and no region can be named it.
export const NO_REGION = '.';

// A solid cell in no region: dim, so what is marked stands out.
export const UNMARKED_COLOR = '#4a505c';

export function regionColor(index: number): string {
  const listed = REGION_COLORS[index];
  if (listed !== undefined) return listed;
  const hue = (index * 137.508) % 360;
  return hslHex(hue, 0.62, 0.58);
}

// A region as the editor shows it: with the colour it is drawn in.
export interface ShownRegion extends RegionSummary {
  color: string;
}

// Colour slots by name. A region keeps the slot it was first given, so
// making or painting another one never recolours the ones already on screen
// (sorting names into colours did: a new `belt` turned the cloak blue).
// Names not seen before take the lowest free slots, in the order given.
export function assignColorSlots(
  prev: ReadonlyMap<string, number>,
  names: readonly string[],
): ReadonlyMap<string, number> {
  const fresh = names.filter((n) => !prev.has(n));
  if (fresh.length === 0) return prev;
  const next = new Map(prev);
  const taken = new Set(prev.values());
  let slot = 0;
  for (const name of fresh) {
    while (taken.has(slot)) slot++;
    next.set(name, slot);
    taken.add(slot);
  }
  return next;
}

export function withColors(
  regions: readonly RegionSummary[],
  slots: ReadonlyMap<string, number>,
): ShownRegion[] {
  return regions.map((r) => ({ ...r, color: regionColor(slots.get(r.name) ?? 0) }));
}

// The geometry the region view draws. Every part shares one palette —
// entry 0 is "no region", entry i + 1 is `regions[i]` — so parts that kept
// their own palettes (§6.10) are drawn against it too, and the caller drops
// its per-part palettes while this is on.
export function regionViewGeometry(
  geometry: Geometry,
  regions: readonly ShownRegion[],
): Geometry {
  const index = new Map(regions.map((r, i) => [r.name, i + 1]));
  const palette: Palette = [UNMARKED_COLOR, ...regions.map((r) => r.color)].map(
    (hex) => ({ color: hexColor(hex), material: MATTE }),
  );
  const parts = geometry.parts.map((part) => ({
    ...part,
    voxels: part.voxels.map((layer, y) =>
      layer.map((row, z) =>
        row.map((v, x) => {
          if (v === AIR) return AIR;
          const name = regionAt(part, x, y, z);
          return name === null ? 0 : (index.get(name) ?? 0);
        }),
      ),
    ),
  }));
  return { palette, parts };
}

function forEachSolid(part: Part, fn: (x: number, y: number, z: number) => void): void {
  part.voxels.forEach((layer, y) =>
    layer.forEach((row, z) =>
      row.forEach((v, x) => {
        if (v !== AIR) fn(x, y, z);
      }),
    ),
  );
}

function hexColor(hex: string) {
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
    a: 255,
  };
}

function hslHex(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

// The model's regions plus `extra` names no cell is in yet (made in the
// Regions panel and not painted), in the same name order, so a new region
// has its colour from the moment it is made.
export function withNewRegions(
  regions: readonly RegionSummary[],
  extra: readonly string[],
): RegionSummary[] {
  const have = new Set(regions.map((r) => r.name));
  const added = extra.filter((n) => !have.has(n)).map((name) => ({ name, parts: [], cells: 0 }));
  return [...regions, ...added].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
