import { describe, expect, it } from 'vitest';
import { AIR, MATTE, type Geometry, type Part } from '@cuboidy/core';
import {
  assignColorSlots,
  modelRegions,
  regionAt,
  regionColor,
  regionOfViewValue,
  regionViewGeometry,
  withColors,
} from '../src/lib/region-view.js';

// A 2×1×2 part: [y][z][x]. Cell (1,0,1) is air.
function part(name: string, regions?: Part['regions']): Part {
  return {
    name,
    size: { w: 2, h: 1, d: 2 },
    pivot: { pos: { x: 0, y: 0, z: 0 } },
    sockets: [],
    voxels: [
      [
        [0, 1],
        [1, AIR],
      ],
    ],
    ...(regions !== undefined && { regions }),
  };
}

const grid = {
  keys: { s: 'skin', c: 'cloth' },
  // The `c` on the air cell is a stale mark (W12) and must count for nothing.
  cells: [['sc', '.c']],
};

describe('regionAt', () => {
  it('a name covers every solid cell and no air', () => {
    const p = part('arm', 'cloak');
    expect(regionAt(p, 0, 0, 0)).toBe('cloak');
    expect(regionAt(p, 1, 0, 1)).toBeNull();
  });

  it('a grid marks cells one by one, through its keys', () => {
    const p = part('hand', grid);
    expect(regionAt(p, 0, 0, 0)).toBe('skin');
    expect(regionAt(p, 1, 0, 0)).toBe('cloth');
    expect(regionAt(p, 0, 0, 1)).toBeNull();
    expect(regionAt(p, 1, 0, 1)).toBeNull();
  });

  it('a part without regions has none', () => {
    expect(regionAt(part('hips'), 0, 0, 0)).toBeNull();
  });
});

describe('modelRegions', () => {
  it('is one entry per name across parts, sorted, with solid cells counted', () => {
    const g: Geometry = {
      palette: [],
      parts: [part('hand', grid), part('hips'), part('arm', 'cloth')],
    };
    expect(modelRegions(g)).toEqual([
      { name: 'cloth', parts: ['hand', 'arm'], cells: 1 + 3 },
      { name: 'skin', parts: ['hand'], cells: 1 },
    ]);
  });
});

describe('regionViewGeometry', () => {
  it('recolours solid cells by region and keeps air', () => {
    const g: Geometry = { palette: [], parts: [part('hand', grid), part('hips')] };
    const found = modelRegions(g);
    const regions = withColors(found, assignColorSlots(new Map(), found.map((r) => r.name)));
    const view = regionViewGeometry(g, regions);
    // 0 = no region, 1 = cloth, 2 = skin.
    expect(view.parts[0]!.voxels).toEqual([
      [
        [2, 1],
        [0, AIR],
      ],
    ]);
    expect(view.parts[1]!.voxels).toEqual([
      [
        [0, 0],
        [0, AIR],
      ],
    ]);
    expect(view.palette).toHaveLength(3);
  });

  it('keeps an unmarked cell in its own colour, dimmed, one slot per colour', () => {
    const red = { color: { r: 200, g: 40, b: 40, a: 255 }, material: MATTE };
    const blue = { color: { r: 40, g: 40, b: 200, a: 255 }, material: MATTE };
    const g: Geometry = { palette: [red, blue], parts: [part('hand', grid), part('hips')] };
    const found = modelRegions(g);
    const view = regionViewGeometry(g, withColors(found, assignColorSlots(new Map(), ['cloth', 'skin'])));
    // Slots 0 (none), 1 cloth, 2 skin; then one dimmed slot per colour in
    // the order they are met: the hand's unmarked blue 3, the hips' red 4.
    expect(view.parts[0]!.voxels).toEqual([
      [
        [2, 1],
        [3, AIR],
      ],
    ]);
    expect(view.parts[1]!.voxels).toEqual([
      [
        [4, 3],
        [3, AIR],
      ],
    ]);
    expect(view.palette).toHaveLength(5);
    const dim = view.palette[4]!.color;
    expect(dim.r).toBeLessThan(200);
    expect(dim.r).toBeGreaterThan(dim.b);
    // A brush value reads back as its region, anything past them as none.
    expect(regionOfViewValue(2, withColors(found, new Map()))).toBe('skin');
    expect(regionOfViewValue(3, withColors(found, new Map()))).toBeNull();
    expect(regionOfViewValue(0, withColors(found, new Map()))).toBeNull();
  });

  it('gives every region a distinct colour, past the listed ones too', () => {
    const colors = Array.from({ length: 24 }, (_, i) => regionColor(i));
    expect(new Set(colors).size).toBe(24);
    for (const c of colors) expect(c).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe('assignColorSlots', () => {
  it('keeps the slots already given and fills the lowest free ones', () => {
    const first = assignColorSlots(new Map(), ['cloak', 'skin']);
    expect([...first]).toEqual([
      ['cloak', 0],
      ['skin', 1],
    ]);
    // `belt` sorts first, but cloak and skin keep their colours.
    const next = assignColorSlots(first, ['belt', 'cloak', 'skin']);
    expect(next.get('cloak')).toBe(0);
    expect(next.get('skin')).toBe(1);
    expect(next.get('belt')).toBe(2);
    // Nothing new: the same map, so callers can tell nothing changed.
    expect(assignColorSlots(next, ['skin'])).toBe(next);
  });
});
