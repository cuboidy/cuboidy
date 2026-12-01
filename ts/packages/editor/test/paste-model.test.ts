import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MAX_PASTED_MODEL_BYTES, loadFromPastedText } from '../src/lib/paste-model.js';

// The clipboard's text is not trusted: bounded, refused whole with the
// reason when anything is wrong, and opened only once it is a model.

const MODEL = readFileSync(
  resolve(__dirname, '../../../testdata/inline/cuboidy.json'),
  'utf8',
);

describe('loadFromPastedText', () => {
  it('opens a model of one file, as Open file would', () => {
    const r = loadFromPastedText(MODEL);
    expect(r.error).toBeUndefined();
    expect(r.source?.manifest?.name).toBeDefined();
    expect([...(r.source?.parts.keys() ?? [])]).toContain('head');
  });

  it('opens the minified form Copy writes', () => {
    const r = loadFromPastedText(JSON.stringify(JSON.parse(MODEL)));
    expect(r.error).toBeUndefined();
  });

  it('refuses, with the reason, what is not a model', () => {
    const cases: Array<[string, string]> = [
      ['', 'the clipboard holds no text'],
      ['   \n', 'the clipboard holds no text'],
      ['hello', 'it is not JSON'],
      ['{ "name": 42 }', 'it is not a Cuboidy model'],
      ['[1, 2]', 'it is not a Cuboidy model'],
    ];
    for (const [text, reason] of cases) {
      const r = loadFromPastedText(text);
      expect(r.source, text).toBeUndefined();
      expect(r.error, text).toContain('The model on the clipboard could not be opened');
      expect(r.error, text).toContain(reason);
    }
  });

  it('refuses more than 256 KB, counted in UTF-8 bytes', () => {
    const padded = (n: number) => `{"name":"m","parts":[{"name":"a"}],"pad":"${'x'.repeat(n)}"}`;
    const base = padded(0).length;
    const at = loadFromPastedText(padded(MAX_PASTED_MODEL_BYTES - base));
    // At the bound it is read (and refused for the field, not the size).
    expect(at.error).toContain('it is not a Cuboidy model');
    expect(loadFromPastedText(padded(MAX_PASTED_MODEL_BYTES - base + 1)).error).toContain(
      'it is more than 256 KB',
    );
    // Fewer UTF-16 units than the bound, more bytes: three bytes each.
    const wide = `{"name":"m","parts":[{"name":"a"}],"pad":"${'宝'.repeat(MAX_PASTED_MODEL_BYTES / 3 + 1)}"}`;
    expect(wide.length).toBeLessThan(MAX_PASTED_MODEL_BYTES);
    expect(loadFromPastedText(wide).error).toContain('it is more than 256 KB');
  });
});
