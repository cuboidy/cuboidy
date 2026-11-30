import { describe, expect, it } from 'vitest';
import { AIR, type Part } from '@cuboidy/core';
import { connectedSameColor, deleteRegion, markRegions, renameRegion } from '../src/lib/region-edit.js';

// A 2×1×2 part: [y][z][x]. Cell (1,0,1) is air.
function part(regions?: Part['regions']): Part {
  return {
    name: 'hand',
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

const at = (x: number, z: number, region: string | null) => ({ x, y: 0, z, region });

describe('markRegions', () => {
  it('a first mark on an unmarked part writes a grid keyed by the name', () => {
    expect(markRegions(part(), [at(0, 0, 'skin')]).regions).toEqual({
      keys: { s: 'skin' },
      cells: [['s.', '..']],
    });
  });

  it('every solid cell in one region collapses to the name form', () => {
    const p = markRegions(part(), [at(0, 0, 'skin'), at(1, 0, 'skin'), at(0, 1, 'skin')]);
    expect(p.regions).toBe('skin');
  });

  it('painting part of a named part spells the name out as a grid', () => {
    expect(markRegions(part('cloak'), [at(1, 0, 'skin')]).regions).toEqual({
      keys: { c: 'cloak', s: 'skin' },
      cells: [['cs', 'c.']],
    });
  });

  it('unmarking the last cell drops the field', () => {
    const p = markRegions(part({ keys: { s: 'skin' }, cells: [['s.', '..']] }), [
      at(0, 0, null),
    ]);
    expect(p).not.toHaveProperty('regions');
  });

  it("keeps the author's keys, and reuses the key a region already has", () => {
    const p = markRegions(
      part({ keys: { x: 'skin', c: 'cloth' }, cells: [['xc', 'c.']] }),
      [at(0, 1, 'skin')],
    );
    // Painted with `x`, the key skin already has, not a new `s`; keys are
    // written in §7.13 order.
    expect(p.regions).toEqual({ keys: { c: 'cloth', x: 'skin' }, cells: [['xc', 'x.']] });
    expect(Object.keys((p.regions as { keys: object }).keys)).toEqual(['c', 'x']);
  });

  it('a key that no longer marks anything is dropped', () => {
    const p = markRegions(
      part({ keys: { k: 'skin', x: 'skin', c: 'cloth' }, cells: [['kc', 'x.']] }),
      [at(0, 1, 'cloth')],
    );
    expect(p.regions).toEqual({ keys: { c: 'cloth', k: 'skin' }, cells: [['kc', 'c.']] });
  });

  it('a taken first letter falls back to the first free key', () => {
    const p = markRegions(part({ keys: { s: 'skin' }, cells: [['s.', '..']] }), [
      at(1, 0, 'sash'),
    ]);
    expect(p.regions).toEqual({ keys: { '0': 'sash', s: 'skin' }, cells: [['s0', '..']] });
  });

  it('ignores air and a mark that changes nothing', () => {
    const p = part('cloak');
    expect(markRegions(p, [at(1, 1, 'skin'), at(0, 0, 'cloak')])).toBe(p);
  });
});

describe('connectedSameColor', () => {
  // 3×1×2: [y][z][x]. Entry 0 runs along the front row and down the left,
  // entry 1 sits between, and one more 0 at the back right is cut off from
  // the rest by the 1 beside it.
  const p: Part = {
    name: 'face',
    size: { w: 3, h: 1, d: 2 },
    pivot: { pos: { x: 0, y: 0, z: 0 } },
    sockets: [],
    voxels: [
      [
        [0, 0, 1],
        [0, 1, 0],
      ],
    ],
  };
  const key = (c: { x: number; z: number }) => `${c.x},${c.z}`;

  it('reaches the same entry face to face, and stops at another', () => {
    expect(connectedSameColor(p, 0, 0, 0).map(key).sort()).toEqual(['0,0', '0,1', '1,0']);
    expect(connectedSameColor(p, 2, 0, 1).map(key)).toEqual(['2,1']);
  });

  it('reaches nothing from air or outside the grid', () => {
    expect(connectedSameColor(p, 5, 0, 0)).toEqual([]);
  });
});

describe('renameRegion / deleteRegion', () => {
  const grid = { keys: { c: 'cloth', s: 'skin' }, cells: [['sc', 'c.']] };

  it('renames the name form and the keys that name it, leaving cells alone', () => {
    expect(renameRegion(part('skin'), 'skin', 'flesh').regions).toBe('flesh');
    expect(renameRegion(part(grid), 'skin', 'flesh').regions).toEqual({
      keys: { c: 'cloth', s: 'flesh' },
      cells: [['sc', 'c.']],
    });
    const other = part(grid);
    expect(renameRegion(other, 'hair', 'fur')).toBe(other);
  });

  it('deletes a region from its cells, writing what is left in its form', () => {
    // Only cloth is left, over every solid cell but one: still a grid.
    expect(deleteRegion(part(grid), 'skin').regions).toEqual({
      keys: { c: 'cloth' },
      cells: [['.c', 'c.']],
    });
    expect(deleteRegion(part('skin'), 'skin')).not.toHaveProperty('regions');
    const none = part();
    expect(deleteRegion(none, 'skin')).toBe(none);
  });
});
