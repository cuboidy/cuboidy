import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { loadFromManifestText } from '../src/lib/load-model.js';
import {
  MAX_LINK_MODEL_BYTES,
  decodeModelLink,
  loadFromModelLink,
  modelLinkPayload,
} from '../src/lib/model-link.js';
import { isOneFileModel, oneFileText } from '../src/lib/save.js';

// The editor's link: `#model=` + base64url (unpadded) of the raw DEFLATE
// of a one-file model's JSON in UTF-8. The links are made by someone else
// — a game, another page — so these are encoded here with zlib, not with
// anything of the editor's own.

const TESTDATA = resolve(dirname(fileURLToPath(import.meta.url)), '../../../testdata');
const INLINE = readFileSync(resolve(TESTDATA, 'inline/cuboidy.json'), 'utf8');
const MULTIFILE = readFileSync(resolve(TESTDATA, 'multifile/cuboidy.json'), 'utf8');

const link = (text: string | Uint8Array): string =>
  deflateRawSync(typeof text === 'string' ? Buffer.from(text, 'utf8') : text).toString(
    'base64url',
  );

describe('modelLinkPayload', () => {
  it('reads model= from the fragment, with or without its #', () => {
    expect(modelLinkPayload('#model=abc_-')).toBe('abc_-');
    expect(modelLinkPayload('model=abc_-')).toBe('abc_-');
    expect(modelLinkPayload('#other=1&model=xyz')).toBe('xyz');
  });

  it('is null for an address that carries no model', () => {
    expect(modelLinkPayload('')).toBeNull();
    expect(modelLinkPayload('#')).toBeNull();
    expect(modelLinkPayload('#models=abc')).toBeNull();
  });
});

describe('decodeModelLink', () => {
  it('gives back the text the link was made from, UTF-8 included', async () => {
    const text = JSON.stringify({ name: 'tiny', description: 'うさぎの耳 — ears' });
    const payload = link(text);
    // base64url, unpadded: nothing a URL would have to escape.
    expect(payload).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(await decodeModelLink(payload)).toEqual({ ok: true, text });
  });

  it('takes a model of exactly 256 KB', async () => {
    const text = ' '.repeat(MAX_LINK_MODEL_BYTES);
    const r = await decodeModelLink(link(text));
    expect(r.ok).toBe(true);
  });

  it('refuses one byte more', async () => {
    const r = await decodeModelLink(link(' '.repeat(MAX_LINK_MODEL_BYTES + 1)));
    expect(r).toEqual({
      ok: false,
      error: 'The model in this link could not be opened: it unpacks to more than 256 KB.',
    });
  });

  it('refuses a bomb at the cap', async () => {
    // 64 MB of zeros in a link of about 87 kB. Reading stops at the first
    // chunk past 256 KB; the rest is never expanded.
    const bomb = deflateRawSync(Buffer.alloc(64 * 1024 * 1024), { level: 9 });
    const r = await decodeModelLink(bomb.toString('base64url'));
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toMatch(/more than 256 KB/);
  });

  it.each([
    ['a character outside base64url', 'abc$', /not base64url/],
    ['standard base64 padding', `${link('{}')}=`, /not base64url/],
    ['a length no base64 has', 'abcde', /not base64url/],
    ['bytes that are not DEFLATE', Buffer.from('not deflate at all').toString('base64url'), /does not unpack/],
    ['a DEFLATE stream cut short', link(INLINE).slice(0, 40), /does not unpack/],
    ['zlib framing instead of raw', Buffer.from([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01]).toString('base64url'), /does not unpack/],
    ['text that is not UTF-8', link(Uint8Array.of(0x7b, 0xff, 0x7d)), /not UTF-8/],
  ])('refuses %s', async (_what, payload, reason) => {
    const r = await decodeModelLink(payload);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toMatch(reason);
  });
});

describe('loadFromModelLink', () => {
  it('opens the model as Open file opens the same JSON', async () => {
    const r = await loadFromModelLink(link(INLINE));
    const asFile = loadFromManifestText(INLINE, 'tiny');
    expect(r.error).toBeUndefined();
    expect(r.source?.folderName).toBe('tiny');
    expect([...(r.source?.files ?? [])]).toEqual([...(asFile.source?.files ?? [])]);
    expect(r.source?.manifest).toEqual(asFile.source?.manifest);
    expect([...(r.source?.parts.keys() ?? [])]).toEqual(['body', 'head']);
  });

  it.each([
    ['JSON that is not a model', '{ "name": 42 }', /not a Cuboidy model/],
    ['text that is not JSON', '{ "name": ', /not JSON/],
  ])('refuses %s, opening nothing', async (_what, text, reason) => {
    // Open file opens a broken manifest so it can be fixed; a link is
    // someone else's data, and the editor stays at its empty start.
    const r = await loadFromModelLink(link(text));
    expect(r.source).toBeUndefined();
    expect(r.error).toMatch(reason);
  });
});

describe('the one-file form going out', () => {
  it('is the manifest minified, the same model as came in', () => {
    const src = loadFromManifestText(INLINE, 'tiny').source!;
    expect(isOneFileModel(src)).toBe(true);
    const out = oneFileText(src)!;
    expect(out).not.toMatch(/\n/);
    expect(out.length).toBeLessThan(INLINE.length);
    expect(JSON.parse(out)).toEqual(JSON.parse(INLINE));
  });

  it('is not offered for a model that needs files beside its manifest', () => {
    // multifile names its geometry files and a palette file (§6.9, §6.10).
    const src = loadFromManifestText(MULTIFILE, 'multifile').source!;
    expect(isOneFileModel(src)).toBe(false);
    expect(oneFileText(src)).toBeUndefined();
  });

  it('goes round: into a link, opened, copied out, and the same model again', async () => {
    const opened = await loadFromModelLink(link(INLINE));
    const copied = oneFileText(opened.source!)!;
    const reopened = await loadFromModelLink(link(copied));
    expect(reopened.error).toBeUndefined();
    expect(JSON.parse(copied)).toEqual(JSON.parse(INLINE));
    expect(reopened.source?.manifest).toEqual(opened.source?.manifest);
    expect(oneFileText(reopened.source!)).toBe(copied);
  });
});
