import { describe, expect, it } from 'vitest';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseManifest, type Manifest } from '../src/manifest.js';
import { restVisibility, sampleAnimation, samplePart, type InlineAnimation } from '../src/animation.js';
import { resolveProject } from '../src/project.js';
import { validateProject } from '../src/lint/cross-file.js';
import { loadAndAssemble } from '../src/cli/assemble.js';
import { runQuery } from '../src/cli/query-runner.js';

// SPEC §6.2 `visible`: a part hidden at rest. Hidden in the rest pose, in
// every clip that does not key it, and in one that does until a key shows it.

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const BLINKER = join(REPO_ROOT, 'fixtures', 'resolves', 'rest-visibility');
const CELL = { size: [1, 1, 1], voxels: [['0']] };

function manifest(json: unknown): Manifest {
  const r = parseManifest(json);
  if (!r.ok) throw new Error(r.message);
  return r.value;
}

describe('rest visibility (§6.2)', () => {
  it('is a boolean on a part, absent meaning visible', () => {
    const m = manifest({ name: 'm', parts: [{ name: 'a', visible: false }, { name: 'b' }] });
    const rest = restVisibility(m);
    expect(rest('a')).toBe(false);
    expect(rest('b')).toBe(true);
    // A track for a part the model lacks (§6.8) is visible, as it always was.
    expect(rest('nobody')).toBe(true);
    const bad = parseManifest({ name: 'm', parts: [{ name: 'a', visible: 'no' }] });
    expect(bad.ok ? 'ok' : bad.code).toBe('invalid-value');
  });

  it("starts a track's `visible` from the rest value (§6.5)", () => {
    const track = { '0.0': {}, '1.0': { visible: true }, '1.5': {} };
    expect(samplePart(track, 0.5, 2, false, false).visible).toBe(false);
    expect(samplePart(track, 1.2, 2, false, false).visible).toBe(true);
    // Carryover after a key, whatever the rest value.
    expect(samplePart(track, 1.7, 2, false, false).visible).toBe(true);
    // Without a rest value, as before.
    expect(samplePart(track, 0.5, 2, false).visible).toBe(true);
  });

  it('sampleAnimation reads the rest value per part', () => {
    const clip: InlineAnimation = {
      duration: 1,
      loop: true,
      parts: { shut: { '0.0': {} }, open: { '0.0': {} } },
    };
    const m = manifest({ name: 'm', parts: [{ name: 'shut', visible: false }, { name: 'open' }] });
    const poses = sampleAnimation(clip, 0.5, restVisibility(m));
    expect(poses.get('shut')?.visible).toBe(false);
    expect(poses.get('open')?.visible).toBe(true);
  });
});

describe('the rest-visibility fixture through the CLIs', () => {
  const visibleOf = async (at: { anim?: string; time?: number }) => {
    const r = await runQuery(BLINKER, { queries: [{ kind: 'transforms' }], ...at });
    expect(r.exitCode, r.text).toBe(0);
    const out = new Map<string, string>();
    for (const line of r.text.split('\n')) {
      const m = /^transform (\S+) .* visible=(\d)$/.exec(line);
      if (m !== null) out.set(m[1]!, m[2]!);
    }
    return out;
  };

  it('hides the closed eye at rest, in a clip that never keys it, and in blink until 1.8', async () => {
    expect((await visibleOf({})).get('eye_closed')).toBe('0');
    expect((await visibleOf({ anim: 'nod', time: 0.5 })).get('eye_closed')).toBe('0');
    expect((await visibleOf({ anim: 'blink', time: 0.5 })).get('eye_closed')).toBe('0');
    const shut = await visibleOf({ anim: 'blink', time: 1.85 });
    expect([shut.get('eye_closed'), shut.get('eye_open')]).toEqual(['1', '0']);
  });

  it('leaves the hidden part out of the rest grid, and keeps it placed', async () => {
    const loaded = await loadAndAssemble(BLINKER);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const asm = loaded.assembly;
    const closed = asm.resolvedParts.find((p) => p.name === 'eye_closed');
    expect(closed?.restVisible).toBe(false);
    // Head 48 cells, open eye 3, flower 2 -- and none of the closed eye's 3,
    // whose colour (#8f563b) appears nowhere in the rest grid.
    expect(asm.grid.size).toBe(48 + 3 + 2);
    const colours = [...asm.grid.values()].map((v) => asm.palette[v]!.color);
    expect(colours.some((c) => c.r === 0x8f && c.g === 0x56 && c.b === 0x3b)).toBe(false);
  });

  it('a keyframe scale of 0 is read and posed', async () => {
    const r = await runQuery(BLINKER, { queries: [{ kind: 'transforms' }], anim: 'pop', time: 0 });
    expect(r.text).toMatch(/transform flower .* scale=0\.000000,0\.000000,0\.000000 visible=1/);
  });
});

describe('flipbook lint and rest visibility', () => {
  const frames = ['flame_f0', 'flame_f1', 'flame_f2', 'flame_f3'];
  // Shows f0 then f1 only, never keying f2 or f3.
  const clip = {
    duration: 0.4,
    loop: true,
    parts: {
      flame_f0: { '0.0': { visible: true }, '0.2': { visible: false }, '0.4': { visible: true } },
      flame_f1: { '0.0': { visible: false }, '0.2': { visible: true }, '0.4': { visible: false } },
    },
  };
  const lint = (hideRest: boolean) => {
    const m = manifest({
      name: 'fire',
      palette: ['#FF7700'],
      parts: [
        { name: 'hearth', geometry: CELL },
        ...frames.map((name) => ({
          name,
          parent: 'hearth',
          geometry: CELL,
          ...(hideRest && name !== 'flame_f0' && name !== 'flame_f1' ? { visible: false } : {}),
        })),
      ],
      animations: { burn: clip },
    });
    const p = resolveProject(m, new Map());
    return validateProject({
      manifest: m,
      geometries: p.geometries,
      parts: p.parts,
      unresolved: p.unresolved,
      externalAnims: p.externalAnims,
    }).map((d) => d.ruleId);
  };

  it('W09 for an unkeyed frame visible at rest, nothing for one hidden at rest', () => {
    expect(lint(false)).toContain('W09');
    expect(lint(true)).toEqual([]);
  });
});
