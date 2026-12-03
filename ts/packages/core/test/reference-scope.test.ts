import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPackage, referenceAllowed, type ReferenceScope } from '../src/package-loader.js';

// SPEC §8: a load reads inside the package folder unless its caller says
// otherwise. The fixture's model reaches `../shared/` through all five
// reference kinds — the geometry list, a part's `geometry.path`, a clip, the
// manifest's palette and a geometry file's palette (from `parts/`).

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const MODEL = join(REPO_ROOT, 'fixtures', 'references', 'outside-package', 'model');

async function load(scope?: ReferenceScope) {
  const asked: string[] = [];
  const r = await loadPackage(
    MODEL,
    async (path) => {
      asked.push(path);
      try {
        return await readFile(join(MODEL, path), 'utf8');
      } catch {
        return null;
      }
    },
    scope === undefined ? {} : { references: scope },
  );
  if (!r.ok) throw new Error(r.message);
  return { asked, project: r.value.project };
}

describe('referenceAllowed', () => {
  it('keeps a path inside the package, however it is spelled', () => {
    expect(referenceAllowed('anims/walk.json')).toBe(true);
    expect(referenceAllowed('a/../b.json')).toBe(true);
    expect(referenceAllowed('../shared/walk.json')).toBe(false);
    expect(referenceAllowed('a/../../x.json')).toBe(false);
    expect(referenceAllowed('../x.json', 'any')).toBe(true);
    expect(referenceAllowed('cuboidy.json', 'none')).toBe(false);
  });
});

describe('loading the outside-package fixture', () => {
  it('by default never asks for a file outside the package, and says why', async () => {
    const { asked, project } = await load();
    expect(asked).toEqual(['cuboidy.json', 'parts/body.json']);
    const refused = project.diagnostics.map((d) => [d.file, d.diag.code, d.diag.message]);
    expect(refused).toEqual([
      ['../shared/secret.json', 'missing', expect.stringMatching(/^not read: .* outside the package folder/)],
      ['../shared/palette.json', 'missing', expect.stringMatching(/^not read: .* outside the package folder/)],
      ['../shared/walk.json', 'missing', expect.stringMatching(/outside the package folder .*\(animation 'walk'\)$/)],
    ]);
    expect(project.complete).toBe(false);
  });

  it("with 'any', follows `..` and loads every reference", async () => {
    const { asked, project } = await load('any');
    expect(asked).toContain('../shared/walk.json');
    expect(project.diagnostics).toEqual([]);
    expect(project.complete).toBe(true);
    // The body's colour comes from the shared palette, the lid's from the
    // shared geometry file, and the clip from the shared animation.
    expect(project.parts.get('body')?.palette[0]?.color).toMatchObject({ r: 0, g: 255, b: 0 });
    expect(project.parts.get('cap')?.palette[0]?.color).toMatchObject({ r: 255, g: 0, b: 0 });
    expect(project.externalAnims.has('walk')).toBe(true);
  });

  it("with 'none', reads the manifest and nothing else", async () => {
    const { asked, project } = await load('none');
    expect(asked).toEqual(['cuboidy.json']);
    const inside = project.diagnostics.find((d) => d.file === 'parts/body.json');
    expect(inside?.diag.message).toMatch(/^not read: parts\/body.json — this load allows no files but the manifest/);
  });
});
