import { z } from 'zod';
import { Identifier } from './identifier-schema.js';

// SPEC §6.16: a consumer's own data, under a namespace of its own choosing.
//
//   "extensions": { "<namespace>": <any JSON> }
//
// Three places may carry it — the manifest's top level, a manifest part, and
// an animation (inline or in its own file) — and nowhere else. The format
// names no namespace and reserves none; what is inside one is the
// consumer's. Nothing drawn, posed or linted reads it, and every reader and
// writer carries it through as a JSON value.
//
// Two bounds are the reader's, so that a document one implementation accepts
// is one every implementation accepts:
//
//   depth   — a namespace's value nests at most EXTENSION_DEPTH_MAX arrays
//             and objects. The deepest place an extension sits is level 4 of
//             a manifest (root, parts, part, extensions), so 16 more keeps a
//             valid document well inside System.Text.Json's default reader
//             depth of 64, which a C# reader would otherwise hit first and
//             report differently.
//   text    — an escape spelling half of a surrogate pair, in a string or a
//             key, is not text (§6.15 says why), and is `invalid-value`.

export const EXTENSION_DEPTH_MAX = 16;

// How deeply `value` nests arrays and objects: 0 for a scalar, 1 for `[]`,
// `{}` or a container of scalars. Stops counting past `cap`, so a hostile
// document costs no more than a valid one.
function nesting(value: unknown, cap: number): number {
  if (value === null || typeof value !== 'object') return 0;
  if (cap === 0) return 1;
  let deepest = 0;
  for (const child of Object.values(value)) {
    const d = nesting(child, cap - 1);
    if (d > deepest) deepest = d;
    if (deepest >= cap) break;
  }
  return 1 + deepest;
}

function halfSurrogate(text: string): number | undefined {
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
        continue;
      }
    }
    if (unit >= 0xd800 && unit <= 0xdfff) return unit;
  }
  return undefined;
}

// The first half surrogate anywhere in `value`, keys included, with the path
// to it. Only called once the depth is known to be bounded.
function findHalfSurrogate(
  value: unknown,
  path: PropertyKey[],
): { path: PropertyKey[]; unit: number } | undefined {
  if (typeof value === 'string') {
    const unit = halfSurrogate(value);
    return unit === undefined ? undefined : { path, unit };
  }
  if (Array.isArray(value)) {
    for (const [i, child] of value.entries()) {
      const found = findHalfSurrogate(child, [...path, i]);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      const unit = halfSurrogate(key);
      if (unit !== undefined) return { path: [...path, key], unit };
      const found = findHalfSurrogate(child, [...path, key]);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

const hex = (unit: number): string =>
  `U+${unit.toString(16).toUpperCase().padStart(4, '0')}`;

export const ExtensionsSchema = z
  .record(Identifier, z.unknown())
  .superRefine((ext, ctx) => {
    for (const [namespace, value] of Object.entries(ext)) {
      if (nesting(value, EXTENSION_DEPTH_MAX + 1) > EXTENSION_DEPTH_MAX) {
        ctx.addIssue({
          code: 'custom',
          path: [namespace],
          message: `extension "${namespace}" nests deeper than ${EXTENSION_DEPTH_MAX} arrays and objects`,
          params: { cuboidyCode: 'invalid-value' },
        });
        continue;
      }
      const half = findHalfSurrogate(value, [namespace]);
      if (half !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: half.path,
          message: `extension "${namespace}" holds ${hex(half.unit)}, half of a surrogate pair, which is not text`,
          params: { cuboidyCode: 'invalid-value' },
        });
      }
    }
  })
  .meta({
    description:
      'SPEC §6.16: a consumer\'s own data, keyed by a namespace (a §5 identifier) the format does not define. Nothing drawn, posed or checked reads it, and tools carry it through. Runtime-only: a namespace\'s value nests at most 16 arrays and objects, and holds no half of a surrogate pair.',
  });

export type Extensions = z.infer<typeof ExtensionsSchema>;
