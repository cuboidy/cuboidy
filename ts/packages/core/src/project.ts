import type { ResolutionDiagnostic } from './diagnostic.js';
import { InlineAnimationSchema, type InlineAnimation } from './animation.js';
import {
  colorsToPalette,
  inlinePartToAst,
  parseGeometryText,
} from './geometry/parse.js';
import type { Geometry, Palette, Part } from './geometry/types.js';
import { manifestGeometry, type Manifest } from './manifest.js';
import { parsePaletteFileText } from './palette-file.js';
import { resultFromZodError } from './zod-diagnostic.js';

// Shared project-resolution layer (SPEC §6.10): manifest → geometry files
// → external palette. Pure — the caller supplies file TEXTS (from fs, a
// ZIP, or the editor's in-memory map); this module never touches IO. lint,
// the inspection CLIs (view/query/snap) and the editor all resolve a
// package through here so every tool interprets the same model identically.

// SPEC §3: the fixed name of the package anchor. Every loader keys the
// manifest under this name; four hand-written copies of the literal used
// to live across the packages.
export const MANIFEST_FILE = 'cuboidy.json';

export interface GeometryFile {
  path: string;
  geometry: Geometry;
}

// A diagnostic tagged with the package-relative path it belongs to (the
// same shape lint uses, minus path resolution — callers absolutize).
export interface ProjectDiagnostic {
  file: string;
  diag: ResolutionDiagnostic;
}

export interface ProjectPaths {
  // Geometry refs (§6.9) with the ["voxels.json"] default applied,
  // normalized. List order is preserved (the first entry is the model's
  // primary file).
  geometry: string[];
  // Normalized §6.3 external animation refs (deduped — two clips may
  // share one file).
  animations: string[];
  // The palette files the MANIFEST names (deduped): its §6.1 default for
  // inline parts, and any inline part's own §6.13 reference. Visible from
  // the manifest alone, so they belong to round one. A geometry file's §7.4
  // reference is not here — see palettePathsOf.
  palettes: string[];
}

// SPEC §8: a reference resolves relative to **the file that contains it**.
// Everything the manifest writes — the geometry list, animation refs, its
// own §6.13 palette, a part's `geometry.path` — is contained by
// `cuboidy.json` at the package root, so for those the ref as written is
// already the package-relative path. A geometry file's §7.4 palette is the
// one reference written somewhere else, and it is the one this exists for:
// `gear/body.json` naming `palette.json` means `gear/palette.json`, not a
// `palette.json` at the root.
export function resolveRefFrom(fromFile: string, ref: string): string {
  const i = fromFile.lastIndexOf('/');
  const dir = i === -1 ? '' : fromFile.slice(0, i + 1);
  return normalizeRefPath(dir + ref);
}

// Each geometry file's §7.4 palette reference, resolved against that file
// (§8). Only discoverable AFTER the geometry files are read, so callers
// that stage IO in one pass (the CLIs read every path up front) need this
// second round.
export function palettePathsOf(
  geometries: ReadonlyArray<GeometryFile>,
): string[] {
  return [
    ...new Set(
      geometries
        .filter((g) => g.geometry.paletteRef !== undefined)
        .map((g) => resolveRefFrom(g.path, g.geometry.paletteRef!)),
    ),
  ];
}

// SPEC §6.9 + §6.13: the geometry files a model actually reads. Two sources
// now — the top-level `geometry` list, and each part's own `geometry.path`.
//
// The DEFAULT `["voxels.json"]` is supplied only when some part still needs
// the by-`name` lookup. This is what lets a model be a single file: an
// all-inline manifest never looks in the list, and demanding a `voxels.json`
// beside it would make the one-file form impossible (§6.9). An explicitly
// written list is always read, even if nothing resolves to it, so a stale
// entry still surfaces as the §11.6 `unknown` warning rather than being
// dropped in silence.
export function geometryPaths(manifest: Manifest | null): string[] {
  if (manifest === null) return ['voxels.json'];
  const out = listedGeometryPaths(manifest);
  for (const p of manifest.parts) {
    if (p.geometry?.path !== undefined) out.push(normalizeRefPath(p.geometry.path));
  }
  return [...new Set(out)];
}

// SPEC §6.9: the files the by-`name` lookup searches — the manifest's
// `geometry` list, with its default applied only when some part actually
// needs the lookup.
//
// A file reached ONLY by an explicit §6.13 `geometry.path` is deliberately
// not in it. That form binds by path, and §11.6 says such files "do not take
// part" in the name-uniqueness check — so they must not be searched by name
// either, or a name they happen to share would bind without ever being
// checked for being ambiguous.
function listedGeometryPaths(manifest: Manifest): string[] {
  if (manifest.geometry !== undefined) {
    return manifest.geometry.map(normalizeRefPath);
  }
  if (manifest.parts.some((p) => p.geometry === undefined)) {
    return manifestGeometry(manifest).map(normalizeRefPath);
  }
  return [];
}

// The package-relative files a project references. Callers read these
// (fs/ZIP/memory) into the map handed to resolveProject().
export function projectFilePaths(manifest: Manifest | null): ProjectPaths {
  const geometry = geometryPaths(manifest);
  const animations = [
    ...new Set(
      Object.values(manifest?.animations ?? {})
        .filter((a): a is string => typeof a === 'string')
        .map(normalizeRefPath),
    ),
  ];
  // A palette the manifest writes is read here with everything else it
  // names. Leaving these out used to make every staged reader — assemble,
  // lint, the C# and Python loaders — report a §6.1 `"palette":
  // "colors.json"` as `missing`, while the editor, which hands
  // resolveProject the whole folder, drew the model fine.
  //
  // A §7.4 reference lives INSIDE a geometry file, so it is only
  // discoverable once those are read: callers that stage IO up front do a
  // second round via palettePathsOf().
  return { geometry, animations, palettes: manifestPalettePaths(manifest) };
}

// SPEC §6.1 + §6.13: the palette references written in the manifest. Each
// is contained by `cuboidy.json` at the package root, so (§8) the ref as
// written is already the package-relative path. The model default is listed
// whether or not an inline part ends up using it, because
// resolvePartGeometry reads it either way.
function manifestPalettePaths(manifest: Manifest | null): string[] {
  if (manifest === null) return [];
  const refs: string[] = [];
  if (typeof manifest.palette === 'string') refs.push(manifest.palette);
  for (const p of manifest.parts) {
    const g = p.geometry;
    if (g !== undefined && g.path === undefined && typeof g.palette === 'string') {
      refs.push(g.palette);
    }
  }
  return [...new Set(refs.map(normalizeRefPath))];
}

// A manifest part whose shape could not be found. Carries the explanation
// rather than a formatted diagnostic so the reporting layer decides where it
// is attributed (§11.6 puts it with the other cross-file findings).
export interface UnresolvedPart {
  name: string;
  message: string;
}

// SPEC §11.6: one part name defined by more than one file of the `geometry`
// list, which makes the by-`name` lookup ambiguous. Unlike UnresolvedPart
// this IS a resolution failure — see resolvePartGeometry.
export interface DuplicatePartName {
  name: string;
  files: string[];
}

// SPEC §6.13: one manifest part's shape, wherever it was written. Every
// consumer downstream of resolution reads this instead of joining manifest
// parts to geometry parts by name — that join is now the resolver's job, and
// doing it once is what makes the three forms indistinguishable.
export interface ResolvedPart {
  // The §7.5 shape, with `name` set from the manifest part in every form.
  part: Part;
  // What this part's voxel indices mean. Empty when nothing supplied a
  // palette, which cross-file validation reports if any index is used.
  palette: Palette;
  // Where the shape was WRITTEN: the geometry file and the name the part
  // has *there*, or null when it is inline in the manifest (§6.13).
  //
  // Both halves are needed. `part` differs from the rig's name whenever
  // `geometry.part` renames it or two rig parts share one shape, and
  // without it a consumer cannot say which definition in the file this
  // came from — which is how "used by no manifest part" came to fire on a
  // part that two manifest parts were using.
  source: { file: string; part: string } | null;
}

export interface ResolvedProject {
  // Geometry files that parsed, in manifest list order. A file that
  // declared a §7.4 palette REFERENCE has had it resolved: `geometry.palette`
  // holds the colors and `geometry.paletteRef` records where they came from,
  // so consumers never branch on which form the author used.
  geometries: GeometryFile[];
  // SPEC §6.13: every manifest part's shape, keyed by part name, in manifest
  // order. A part whose geometry could not be resolved is ABSENT and has a
  // diagnostic instead.
  parts: Map<string, ResolvedPart>;
  // Parts that found no shape (§6.13). Reported by validateProject, not
  // here — see resolvePartGeometry for why.
  unresolved: UnresolvedPart[];
  // §11.6 names defined by more than one listed geometry file. Bound to
  // nothing, and reported by validateProject for the same reason.
  duplicates: DuplicatePartName[];
  // Resolved §6.3 external animations, keyed by CLIP name (two clips may
  // reference the same file). Only entries that loaded and validated.
  externalAnims: Map<string, { path: string; anim: InlineAnimation }>;
  diagnostics: ProjectDiagnostic[];
  // True when `diagnostics` is empty: every referenced file loaded and
  // parsed, and no part name was ambiguous across the geometry list.
  // Callers gate downstream validation/assembly on this — validating a
  // partially-resolved project only piles noise on top of the diagnostics
  // already reported.
  //
  // Deliberately NOT affected by `unresolved`. A part that found no shape
  // is a fault in the model rather than in loading it, and §11.6 is where
  // it gets reported — which requires this flag to stay true, or the report
  // would gate off the reporting. The comment here used to promise "reuse
  // fully resolved", which is the opposite of what the code does and of
  // what the design needs. Read `resolved` for that.
  complete: boolean;
  // True when `complete` AND every manifest part is bound to a shape AND no
  // part name was ambiguous across the geometry list. This is the question a
  // consumer that DRAWS has: is there a shape for every part I am about to
  // place?
  //
  // The two flags exist because they answer different questions and only one
  // of them can gate lint. `complete` means "reading the package went fine",
  // which is what cross-file validation needs to be true before it says
  // anything — gating it on `resolved` would mean an unresolved part silences
  // the very rule that reports it (§11.6). `resolved` means "the model is
  // whole", which is what a runtime needs and what §11.6 requires it to
  // refuse without.
  //
  // Split out because the alternative was a documented behavioural difference
  // between implementations: `docs/csharp-implementation.md` told the C# side
  // to refuse a model that TypeScript loads, on the grounds that TypeScript
  // could not refuse it without breaking its own lint. Two implementations
  // disagreeing about which packages load is the one thing a second
  // implementation exists to prevent.
  resolved: boolean;
}

// Phase one of resolveProject: parse the manifest's geometry files. Exposed
// because §7.4 palette references live INSIDE those files, so a caller that
// stages its IO up front (the CLIs read from disk) has to parse geometry
// before it knows which palette files to fetch. Cheap enough to run twice —
// a package holds a handful of small files.
export function resolveGeometries(
  manifest: Manifest | null,
  files: ReadonlyMap<string, string>,
  // Live-edited geometry ASTs that WIN over the file map's text for
  // their (normalized) paths — the editor's mid-edit primary. An
  // override stands in even while the file's text does not parse, which
  // is the point: the last good AST keeps rendering.
  overrides?: ReadonlyMap<string, Geometry>,
): { geometries: GeometryFile[]; diagnostics: ProjectDiagnostic[] } {
  const diagnostics: ProjectDiagnostic[] = [];
  const geometries: GeometryFile[] = [];
  for (const ref of projectFilePaths(manifest).geometry) {
    const override = overrides?.get(ref);
    if (override !== undefined) {
      geometries.push({ path: ref, geometry: override });
      continue;
    }
    const text = files.get(ref);
    if (text === undefined) {
      diagnostics.push({
        file: ref,
        diag: {
          code: 'missing',
          severity: 'error',
          message: `cannot read ${ref}`,
        },
      });
      continue;
    }
    const r = parseGeometryText(text);
    if (!r.ok) {
      diagnostics.push({
        file: ref,
        diag: { code: r.code, severity: 'error', message: r.message },
      });
      continue;
    }
    geometries.push({ path: ref, geometry: r.value });
  }
  return { geometries, diagnostics };
}

// SPEC §6.13: bind every manifest part to its shape. Three forms, one
// output — which is the point of doing it here rather than leaving each
// consumer to work it out:
//
//   geometry absent   → the part of the same name among the listed files
//   geometry.path     → that file's part, named by `part` (default: this name)
//   inline            → the manifest's own object
//
// `readPalette` resolves a §8 palette reference; it is passed in because the
// caller owns the file map.
//
// A part that does not resolve is left OUT of `parts` and described in
// `unresolved` — it is not reported as a project diagnostic, on purpose.
// resolveProject's diagnostics gate cross-file validation off entirely
// (running §11.6 on a half-loaded project is noise), so reporting a
// misnamed part here would suppress every other cross-file rule for the
// model. A part that cannot be found is a fault in the model, not in
// loading it, so validateProject reports it beside its peers.
export function resolvePartGeometry(
  manifest: Manifest,
  geometries: ReadonlyArray<GeometryFile>,
  readPalette: (ref: string) => Palette | null,
): {
  parts: Map<string, ResolvedPart>;
  unresolved: UnresolvedPart[];
  duplicates: DuplicatePartName[];
} {
  const byPath = new Map(geometries.map((g) => [g.path, g]));

  // SPEC §11.6 / §11.8 phase 4: "the same part name defined in more than one
  // file of the `geometry` list" is an error, and §5 uniqueness being
  // model-wide is exactly what makes the by-`name` lookup unambiguous.
  //
  // The lookup used to take the first file silently and leave the report to
  // lint. That left a runtime — which is what the C# port is, and it carries
  // no lint — binding an ambiguous name to whichever file it happened to see
  // first, a choice that depends on collection ordering rather than on the
  // model. Resolution refuses instead: an ambiguous reference has not
  // resolved, which is this layer's own business.
  const listed = new Set(listedGeometryPaths(manifest));
  const byName = new Map<string, GeometryFile>();
  const definedIn = new Map<string, string[]>();
  for (const g of geometries) {
    if (!listed.has(g.path)) continue;
    for (const p of g.geometry.parts) {
      const prior = definedIn.get(p.name);
      if (prior === undefined) {
        definedIn.set(p.name, [g.path]);
        byName.set(p.name, g);
      } else if (!prior.includes(g.path)) {
        prior.push(g.path);
      }
    }
  }
  const duplicates: DuplicatePartName[] = [];
  for (const [name, files] of definedIn) {
    if (files.length > 1) {
      duplicates.push({ name, files });
      // And the name binds to NOTHING. Reporting the ambiguity while still
      // handing back the first file's part would leave the very
      // non-determinism the refusal exists to remove: which file is "first"
      // is a fact about the loader's collections, and JS Maps preserve
      // insertion order where `Dictionary` does not. Two implementations
      // must not disagree about which shape a name means — so neither of
      // them gets to answer.
      byName.delete(name);
    }
  }

  // The manifest's default palette for inline parts (§6.13), resolved once.
  const modelPalette =
    manifest.palette === undefined
      ? null
      : Array.isArray(manifest.palette)
        ? colorsToPalette(manifest.palette)
        : readPalette(normalizeRefPath(manifest.palette));

  const out = new Map<string, ResolvedPart>();
  const unresolved: UnresolvedPart[] = [];
  for (const mp of manifest.parts) {
    const g = mp.geometry;

    // Inline (§6.13): the shape is right here. Its colors are its own, else
    // the model's — never a geometry file's, since it belongs to none.
    if (g !== undefined && g.path === undefined) {
      // The schema guarantees these when `path` is absent.
      if (g.size === undefined || g.voxels === undefined) continue;
      const palette =
        g.palette === undefined
          ? (modelPalette ?? [])
          : Array.isArray(g.palette)
            ? colorsToPalette(g.palette)
            : (readPalette(normalizeRefPath(g.palette)) ?? []);
      const { palette: _p, path: _q, part: _r, ...shape } = g;
      out.set(mp.name, {
        part: inlinePartToAst({ ...shape, size: g.size, voxels: g.voxels }, mp.name),
        palette,
        source: null,
      });
      continue;
    }

    // Reference (§6.13) or the by-name lookup. Both end at a part in a file,
    // so both take that file's palette (§7.4) — the manifest's never applies.
    const wanted = g?.part ?? mp.name;
    const file =
      g?.path !== undefined
        ? byPath.get(normalizeRefPath(g.path))
        : byName.get(mp.name);
    if (file === undefined) {
      // An unreadable or unparsable path already has its own `missing` from
      // resolveGeometries; saying it twice helps nobody.
      if (g?.path === undefined) {
        const ambiguous = definedIn.get(mp.name);
        unresolved.push({
          name: mp.name,
          message:
            ambiguous !== undefined && ambiguous.length > 1
              ? `part '${mp.name}' is defined in more than one geometry file (${ambiguous.join(', ')}), so the by-name lookup has no answer`
              : `part '${mp.name}' is in the manifest but defined in no geometry file`,
        });
      }
      continue;
    }
    const found = file.geometry.parts.find((p) => p.name === wanted);
    if (found === undefined) {
      unresolved.push({
        name: mp.name,
        message: `part '${mp.name}' points at '${wanted}' in ${file.path}, which defines no such part`,
      });
      continue;
    }
    out.set(mp.name, {
      // The rig knows this part by the MANIFEST's name; under an explicit
      // `part` the two differ on purpose (one shape, two rig slots). The
      // name it has in the FILE survives in `source`, because renaming it
      // here would otherwise lose which definition this is.
      part: found.name === mp.name ? found : { ...found, name: mp.name },
      palette: file.geometry.palette,
      source: { file: file.path, part: found.name },
    });
  }
  return { parts: out, unresolved, duplicates };
}

export function resolveProject(
  manifest: Manifest | null,
  files: ReadonlyMap<string, string>,
  opts: {
    // See resolveGeometries — the editor's live-edited ASTs.
    overrides?: ReadonlyMap<string, Geometry>;
  } = {},
): ResolvedProject {
  const { geometries: parsed, diagnostics } = resolveGeometries(
    manifest,
    files,
    opts.overrides,
  );

  // §7.4 palette references, resolved per geometry file. Filling `palette`
  // in HERE is what keeps every consumer downstream free of "inline or
  // reference?" branches. Cached by path so two files sharing one palette
  // read it once and report at most one diagnostic.
  const paletteCache = new Map<string, Palette | null>();
  for (const g of parsed) {
    if (g.geometry.paletteRef === undefined) continue;
    // §8: relative to the geometry file that wrote it, not to the package
    // root — two files in different directories may name `palette.json`
    // and mean different files.
    const path = resolveRefFrom(g.path, g.geometry.paletteRef);
    let palette = paletteCache.get(path);
    if (palette === undefined) {
      palette = readPalette(path, files, diagnostics);
      paletteCache.set(path, palette);
    }
    if (palette !== null) g.geometry = { ...g.geometry, palette };
  }

  // External animations (§6.3 string refs): each names a JSON file
  // holding ONE inline-animation object, validated with the same schema
  // (and semantic rules) as inline clips.
  const externalAnims = new Map<
    string,
    { path: string; anim: InlineAnimation }
  >();
  for (const [clip, ref] of Object.entries(manifest?.animations ?? {})) {
    if (typeof ref !== 'string') continue;
    const path = normalizeRefPath(ref);
    const text = files.get(path);
    if (text === undefined) {
      diagnostics.push({
        file: path,
        diag: {
          code: 'missing',
          severity: 'error',
          message: `cannot read ${path} (animation '${clip}')`,
        },
      });
      continue;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (e) {
      diagnostics.push({
        file: path,
        diag: {
          code: 'invalid-value',
          severity: 'error',
          message: `JSON parse: ${(e as Error).message}`,
        },
      });
      continue;
    }
    const parsedAnim = InlineAnimationSchema.safeParse(json);
    if (!parsedAnim.success) {
      // Through the SAME mapping an inline clip goes through. This used to
      // hand-build the diagnostic with the code hardcoded to
      // `invalid-value`, so the identical mistake reported one code written
      // in the manifest and another written in a file beside it: an absent
      // `loop` was `missing` inline and `invalid-value` here, a misspelled
      // ease preset `unknown` inline and `invalid-value` here.
      const r = resultFromZodError<never>(parsedAnim.error, json);
      diagnostics.push({
        file: path,
        diag: {
          code: r.ok ? 'invalid-value' : r.code,
          severity: 'error',
          message: `animation '${clip}': ${r.ok ? '' : r.message}`,
        },
      });
      continue;
    }
    externalAnims.set(clip, { path, anim: parsedAnim.data });
  }

  // §6.13 part binding, last: it needs the geometry files parsed AND their
  // palette references filled in above, because a referenced part takes its
  // colors from the file it lives in.
  const bound =
    manifest === null
      ? {
          parts: new Map<string, ResolvedPart>(),
          unresolved: [],
          duplicates: [],
        }
      : resolvePartGeometry(manifest, parsed, (path) => {
          let p = paletteCache.get(path);
          if (p === undefined) {
            p = readPalette(path, files, diagnostics);
            paletteCache.set(path, p);
          }
          return p;
        });

  // §11.6's name-uniqueness rule is NOT a diagnostic here. Resolution's part
  // in it is the refusal to bind (see resolvePartGeometry), and that is
  // already done. Reporting it here too would set `complete: false`, which
  // gates cross-file validation off entirely — so one ambiguous name would
  // hide every other §11.6 finding for the model, including ones about
  // unrelated files. The report belongs with its peers: `validateProject`
  // takes `duplicates` and says it there.

  return {
    geometries: parsed,
    parts: bound.parts,
    unresolved: bound.unresolved,
    duplicates: bound.duplicates,
    externalAnims,
    diagnostics,
    complete: diagnostics.length === 0,
    resolved:
      diagnostics.length === 0 &&
      bound.unresolved.length === 0 &&
      bound.duplicates.length === 0,
  };
}

// Read + validate one referenced palette file (§6.10). Returns null and
// records a diagnostic when it is missing or malformed; the referring
// geometry then keeps its empty palette, and cross-file validation reports
// the resulting index problems in terms the author can act on.
function readPalette(
  path: string,
  files: ReadonlyMap<string, string>,
  diagnostics: ProjectDiagnostic[],
): Palette | null {
  const text = files.get(path);
  if (text === undefined) {
    diagnostics.push({
      file: path,
      diag: { code: 'missing', severity: 'error', message: `cannot read ${path}` },
    });
    return null;
  }
  const pR = parsePaletteFileText(text);
  if (pR.ok) return pR.value;
  diagnostics.push({
    file: path,
    diag: { code: pR.code, severity: 'error', message: pR.message },
  });
  return null;
}

// Minimal posix-style normalize for SPEC §8 reference paths and package
// file paths: resolves `.` / `..` segments and collapses empty ones.
// Leading `..` segments are preserved (they mean "outside the package").
export function normalizeRefPath(path: string): string {
  const out: string[] = [];
  for (const seg of path.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..' && out.length > 0 && out[out.length - 1] !== '..') {
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.join('/');
}
