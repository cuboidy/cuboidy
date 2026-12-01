import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPackage } from '../src/package-loader.js';

// The one staging walk every loader shares: a host hands a reader of
// package-relative paths, and nothing else is opened.

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

describe('loadPackage', () => {
  it('reads through the reader it is given, and the directory is only a label', async () => {
    const texts = new Map([
      [
        'cuboidy.json',
        JSON.stringify({
          name: 'm',
          palette: 'colors.json',
          parts: [{ name: 'head', geometry: { size: [1, 1, 1], voxels: [['0']] } }],
        }),
      ],
      ['colors.json', '{ "colors": ["#FF0000"] }'],
    ]);
    const asked: string[] = [];
    const r = await loadPackage('res://nowhere', (path) => {
      asked.push(path);
      return texts.get(path) ?? null;
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.directory).toBe('res://nowhere');
    expect(r.value.project.resolved).toBe(true);
    expect(asked).toEqual(['cuboidy.json', 'colors.json']);
    expect([...r.value.files.keys()]).toEqual(['colors.json']);
  });

  it('fails only on the manifest, naming it under the directory', async () => {
    const gone = await loadPackage('res://models/gone', () => null);
    expect(gone).toMatchObject({ ok: false, code: 'missing', message: 'cannot read res://models/gone/cuboidy.json' });
    const broken = await loadPackage('m', (p) => (p === 'cuboidy.json' ? '{ "name": ' : null));
    expect(broken).toMatchObject({ ok: false, code: 'invalid-value' });
    const unknown = await loadPackage('m', (p) =>
      p === 'cuboidy.json' ? '{ "name": "m", "parts": [{ "name": "a", "mystery": 1 }] }' : null,
    );
    expect(unknown).toMatchObject({ ok: false, code: 'unknown' });
  });

  it('leaves an unreadable reference to the project, as missing', async () => {
    const r = await loadPackage('m', (p) =>
      p === 'cuboidy.json' ? '{ "name": "m", "geometry": ["gone.json"], "parts": [{ "name": "a" }] }' : null,
    );
    expect(r.ok && r.value.project.diagnostics.map((d) => [d.file, d.diag.code])).toEqual([
      ['gone.json', 'missing'],
    ]);
  });

  it('reads the shared fixture the other loaders read, with an async reader', async () => {
    const dir = join(REPO_ROOT, 'fixtures', 'resolves', 'manifest-palette');
    const r = await loadPackage(dir, async (p) => {
      try {
        return await readFile(join(dir, p), 'utf8');
      } catch {
        return null;
      }
    });
    expect(r.ok && r.value.project.resolved).toBe(true);
    expect(r.ok && r.value.project.parts.get('cap')?.palette.length).toBe(1);
  });
});
