import { describe, expect, it } from 'vitest';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { faceNormalToWorld, scaleMirrors, type WorldTransform } from '../src/rig-transform.js';
import { runQuery } from '../src/cli/query-runner.js';

// SPEC §6.5: a negative keyframe `scale` mirrors the part, and a mirrored
// part is drawn the right way out — outward normals, counter-clockwise faces.

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const FLAG = join(REPO_ROOT, 'fixtures', 'resolves', 'mirror');
const STILL: WorldTransform = { pos: [0, 0, 0], quat: [0, 0, 0, 1] };

describe('mirroring helpers', () => {
  it('turns a normal round along each negated axis only', () => {
    expect(faceNormalToWorld([1, 0, 0], [-1, 1, 1], STILL)).toEqual([-1, 0, 0]);
    expect(faceNormalToWorld([0, 1, 0], [-1, 1, 1], STILL)).toEqual([0, 1, 0]);
    expect(faceNormalToWorld([0, 0, 1], [2, 0, 1], STILL)).toEqual([0, 0, 1]);
    expect(faceNormalToWorld([0, 0, 1], undefined, STILL)).toEqual([0, 0, 1]);
  });

  it('mirrors on an odd number of negative factors', () => {
    expect(scaleMirrors(undefined)).toBe(false);
    expect(scaleMirrors([1, 1, 1])).toBe(false);
    expect(scaleMirrors([-1, 1, 1])).toBe(true);
    expect(scaleMirrors([-1, -0.5, 1])).toBe(false);
    expect(scaleMirrors([-1, -1, -1])).toBe(true);
    expect(scaleMirrors([0, 1, 1])).toBe(false);
  });
});

describe('the mirror fixture through --mesh', () => {
  type Face = { n: number[]; c: number[][] };
  const facesAt = async (anim: string, time: number): Promise<Face[]> => {
    const r = await runQuery(FLAG, { queries: [{ kind: 'mesh', faces: true }], anim, time });
    expect(r.exitCode, r.text).toBe(0);
    return r.text
      .split('\n')
      .filter((l) => l.startsWith('face '))
      .map((l) => {
        const w = l.split(' ');
        return {
          n: w[1]!.slice(2).split(',').map(Number),
          c: w.slice(2, 6).map((p) => p.split(',').map(Number)),
        };
      });
  };
  // (c1 - c0) x (c2 - c0) . n: positive when the corners turn
  // counter-clockwise about the normal.
  const turn = ({ n, c }: Face): number => {
    const a = [0, 1, 2].map((i) => c[1]![i]! - c[0]![i]!);
    const b = [0, 1, 2].map((i) => c[2]![i]! - c[0]![i]!);
    const x = [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
    return x[0]! * n[0]! + x[1]! * n[1]! + x[2]! * n[2]!;
  };

  it('prints every face counter-clockwise about an outward normal, mirrored or not', async () => {
    for (const [anim, time] of [['flip', 0], ['flip', 0.5], ['turn', 0], ['turn', 1]] as const) {
      const faces = await facesAt(anim, time);
      expect(faces.length).toBe(48);
      for (const f of faces) expect(turn(f), `${anim} ${time}`).toBeGreaterThan(0);
    }
  });

  it("points the cloth's end face away from the pole once mirrored", async () => {
    // The cloth's far end, the blue cell, faces +x at rest and -x mirrored:
    // the faces lying in the outermost plane on that side point out of it.
    const endNormals = (faces: Face[], sign: 1 | -1) => {
      const xs = faces.flatMap((f) => f.c.map((p) => p[0]!));
      const edge = sign > 0 ? Math.max(...xs) : Math.min(...xs);
      return faces.filter((f) => f.c.every((p) => p[0] === edge)).map((f) => f.n[0]);
    };
    expect(endNormals(await facesAt('flip', 0), 1)).toEqual([1, 1]);
    expect(endNormals(await facesAt('flip', 0.5), -1)).toEqual([-1, -1]);
  }, 30000);
});
