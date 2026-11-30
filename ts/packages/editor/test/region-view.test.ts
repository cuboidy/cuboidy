import { describe, expect, it } from 'vitest';
import { AIR, type Geometry, type Part } from '@cuboidy/core';
import {
  assignColorSlots,
  modelRegions,
  regionAt,
  regionColor,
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
