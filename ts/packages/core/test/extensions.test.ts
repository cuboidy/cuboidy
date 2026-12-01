import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseManifest } from '../src/manifest.js';
import { EXTENSION_DEPTH_MAX } from '../src/extensions.js';
import { InlineAnimationSchema } from '../src/animation.js';
import { runQuery } from '../src/cli/query-runner.js';
import { runLint } from '../src/cli/lint-runner.js';

// SPEC §6.16: a consumer's own data, under a namespace the format does not
// define. The rules are the reader's; the promise is that nothing drawn,
// posed or checked reads it, and that tools carry it through.

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const FIXTURE = join(REPO_ROOT, 'fixtures', 'resolves', 'extensions');

const part = { name: 'a', geometry: { size: [1, 1, 1], voxels: [['.']] } };
const model = (extra: object, partExtra: object = {}) => ({
  name: 'm',
  parts: [{ ...part, ...partExtra }],
  ...extra,
});
const clip = (extensions: unknown) => ({
  animations: { idle: { duration: 1, loop: true, parts: {}, extensions } },
});
const nest = (n: number): unknown => (n === 0 ? 'leaf' : [nest(n - 1)]);

function codeOf(json: unknown): string {
  const r = parseManifest(json);
  return r.ok ? 'ok' : r.code;
}

describe('extensions (§6.16): where they may be', () => {
  it('on the manifest, a part and a clip', () => {
    expect(codeOf(model({ extensions: { acme: { kind: 'chest' } } }))).toBe('ok');
    expect(codeOf(model({}, { extensions: { acme: [1, 2] } }))).toBe('ok');
    expect(codeOf(model(clip({ acme: 'creak' })))).toBe('ok');
    // A clip in its own file is the same object.
    const r = InlineAnimationSchema.safeParse({
      duration: 1,
      loop: false,
      parts: {},
      extensions: { acme: null },
    });
    expect(r.success).toBe(true);
  });

  it('nowhere else: a published socket and inline geometry say unknown', () => {
    expect(
      codeOf(model({ sockets: { w: { part: 'a', socket: 's', extensions: {} } } })),
    ).toBe('unknown');
    expect(
      codeOf(model({}, { geometry: { ...part.geometry, extensions: {} } })),
    ).toBe('unknown');
  });

  it('a namespace holds any JSON, and the format names none', () => {
    for (const value of [null, 0, -1.5, true, 'text', [], {}, [1, 'a', { b: null }]]) {
      expect(codeOf(model({ extensions: { anyName: value } })), JSON.stringify(value)).toBe('ok');
    }
    expect(codeOf(model({ extensions: {} }))).toBe('ok');
  });
});

describe('extensions (§6.16): what the reader refuses', () => {
  it('extensions that are not an object of namespaces', () => {
    for (const bad of [5, 'acme', ['acme'], null]) {
      expect(codeOf(model({ extensions: bad })), JSON.stringify(bad)).toBe('invalid-value');
    }
  });

  it('a namespace that is not a §5 identifier', () => {
    expect(codeOf(model({ extensions: { 'my game': 1 } }))).toBe('invalid-value');
    expect(codeOf(model({ extensions: { '9lives': 1 } }))).toBe('invalid-value');
  });

  it(`nesting past ${EXTENSION_DEPTH_MAX}, counting the namespace's own value as the first level`, () => {
    expect(codeOf(model({ extensions: { acme: nest(EXTENSION_DEPTH_MAX) } }))).toBe('ok');
    expect(codeOf(model({ extensions: { acme: nest(EXTENSION_DEPTH_MAX + 1) } }))).toBe(
      'invalid-value',
    );
    // Objects count the same as arrays, and on a clip as on the manifest.
    let deep: unknown = 1;
    for (let i = 0; i <= EXTENSION_DEPTH_MAX; i++) deep = { k: deep };
    expect(codeOf(model(clip({ acme: deep })))).toBe('invalid-value');
  });

  it('half of a surrogate pair, in a string or in a key', () => {
    expect(codeOf(model({ extensions: { acme: { s: 'a sigh \ud83d' } } }))).toBe('invalid-value');
    expect(codeOf(model({ extensions: { acme: { ['\udc00']: 1 } } }))).toBe('invalid-value');
    // A whole pair is a character like any other.
    expect(codeOf(model({ extensions: { acme: { s: '\u{1F381}' } } }))).toBe('ok');
  });
});

describe('extensions (§6.16): carried through', () => {
  it('read back as the same JSON value, at all three places', async () => {
    const text = await readFile(join(FIXTURE, 'cuboidy.json'), 'utf8');
    const json = JSON.parse(text) as {
      extensions: unknown;
      parts: Array<{ extensions?: unknown }>;
      animations: { open: { extensions: unknown } };
    };
    const r = parseManifest(json);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.extensions).toEqual(json.extensions);
    expect(r.value.parts[0]!.extensions).toEqual(json.parts[0]!.extensions);
    const open = r.value.animations?.['open'];
    expect(typeof open === 'object' && open.extensions).toEqual(json.animations.open.extensions);
    // Written out and read again, nothing is lost or changed.
    const again = parseManifest(JSON.parse(JSON.stringify(r.value)));
    expect(again.ok && again.value).toEqual(r.value);
  });
});

// Copies the fixture with every `extensions` removed from the three places
// they may be, into a fresh directory.
async function strippedCopy(): Promise<string> {
  const out = await mkdtemp(join(tmpdir(), 'cuboidy-ext-'));
  const walk = async (dir: string): Promise<string[]> => {
    const found: string[] = [];
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) found.push(...(await walk(p)));
      else found.push(p);
    }
    return found;
  };
  for (const file of await walk(FIXTURE)) {
    const json = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    delete json['extensions'];
    // A manifest's `parts` is a list of parts; a clip file's is a map of
    // tracks, which carry none.
    const parts = json['parts'];
    if (Array.isArray(parts)) {
      for (const p of parts) delete (p as Record<string, unknown>)['extensions'];
    }
    for (const a of Object.values((json['animations'] as Record<string, unknown>) ?? {})) {
      if (typeof a === 'object' && a !== null) delete (a as Record<string, unknown>)['extensions'];
    }
    const target = join(out, relative(FIXTURE, file));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, JSON.stringify(json, null, 2));
  }
  return out;
}

describe('extensions (§6.16): nothing drawn, posed or checked reads them', () => {
  it('the fixture poses and meshes exactly as the same package without them', async () => {
    const bare = await strippedCopy();
    const ask = async (dir: string, at: { anim?: string; time?: number }) => {
      const rig = await runQuery(dir, {
        queries: [{ kind: 'transforms' }, { kind: 'sockets' }, { kind: 'mesh', faces: true }],
        ...at,
      });
      expect(rig.exitCode, rig.text).toBe(0);
      return rig.text;
    };
    for (const at of [
      {},
      { anim: 'open', time: 0.25 },
      { anim: 'open', time: 0.5 },
      { anim: 'spin', time: 0.7 },
    ]) {
      expect(await ask(FIXTURE, at), JSON.stringify(at)).toBe(await ask(bare, at));
    }
  });

  it('lint says the same of both', async () => {
    const bare = await strippedCopy();
    const a = await runLint(FIXTURE, { strict: true });
    const b = await runLint(bare, { strict: true });
    expect(a.diagnostics).toEqual([]);
    expect(b.diagnostics).toEqual([]);
  });
});
