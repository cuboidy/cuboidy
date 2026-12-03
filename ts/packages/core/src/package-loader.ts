import { parseManifest, type Manifest } from './manifest.js';
import {
  MANIFEST_FILE,
  normalizeRefPath,
  palettePathsOf,
  projectFilePaths,
  resolveGeometries,
  resolveProject,
  type ResolvedProject,
} from './project.js';
import { err, ok, type Result } from './result.js';

// Reading a package from any storage, in ONE place.
//
// `resolveProject` takes file texts and never touches IO, so every host fills
// the map itself — and every host used to do it by copying the same two-round
// walk (projectFilePaths → read → resolveGeometries → palettePathsOf → read):
// assemble, lint, the C# loader, the Python loader, the Godot addon. Five
// copies is how a palette the manifest names came to be unread by all of
// them at once (aabae4d). Hosts now hand a reader to this instead. The C#
// `PackageLoader.Load(directory, read)` and Python `load(directory, read)`
// are the same function.

// Handed a package-relative SPEC §8 path (`cuboidy.json`, `anims/walk.json`)
// and returns the file's text, or null when it cannot be read. Text as the
// file holds it: UTF-8, a BOM left in so the JSON parser refuses it (§9).
export type PackageReader = (path: string) => string | null | Promise<string | null>;

// Which references a load may follow (SPEC §8).
//
// - `package` — the default: only files inside the package folder. A path
//   that resolves above it (`../shared/walk.json`, or `a/../../x.json`) is
//   not handed to `read` at all.
// - `none` — no file but the manifest: for a one-file model received from
//   elsewhere, whose folder is not its own (a folder of imported models,
//   each filed under a name of its own, can otherwise name its neighbours).
// - `any` — follow `..` wherever it leads: for a workspace-aware caller that
//   knows what is above the package and means to read it.
//
// Absolute paths, drive letters, URLs and backslashes never get this far:
// they fail the §8 path check in the manifest or geometry parser, whatever
// the scope.
export type ReferenceScope = 'package' | 'none' | 'any';

export interface LoadOptions {
  references?: ReferenceScope;
}

// Whether a package-relative path may be read under `scope`.
export function referenceAllowed(path: string, scope: ReferenceScope = 'package'): boolean {
  if (scope === 'any') return true;
  if (scope === 'none') return false;
  const p = normalizeRefPath(path);
  return p !== '..' && !p.startsWith('../');
}

// A refused reference is left out of the files, so the resolver reports it as
// `missing` like any file it was not given; this says why, on that same
// diagnostic. §8 already calls an out-of-package reference unreadable to a
// tool scoped to one folder, so the code stays `missing`.
export function explainRefusedReferences(
  project: ResolvedProject,
  scope: ReferenceScope = 'package',
): ResolvedProject {
  if (scope === 'any') return project;
  const why =
    scope === 'none'
      ? 'this load allows no files but the manifest'
      : 'it is outside the package folder (SPEC §8)';
  let changed = false;
  const diagnostics = project.diagnostics.map((d) => {
    const prefix = `cannot read ${d.file}`;
    const refused =
      d.diag.code === 'missing' &&
      !referenceAllowed(d.file, scope) &&
      d.diag.message.startsWith(prefix);
    if (!refused) return d;
    changed = true;
    return {
      ...d,
      diag: { ...d.diag, message: `not read: ${d.file} — ${why}${d.diag.message.slice(prefix.length)}` },
    };
  });
  return changed ? { ...project, diagnostics } : project;
}

export interface LoadedPackage {
  // What the caller called it. Only recorded, and named in a failure.
  directory: string;
  manifest: Manifest;
  project: ResolvedProject;
  // Every package-relative path that was read, with its text — the map
  // `resolveProject` was handed. The manifest is not in it.
  files: ReadonlyMap<string, string>;
}

// The two rounds: everything the manifest names (geometry, its own palettes,
// animations), then the palette files named INSIDE geometry files, visible
// only once those are parsed. A path that cannot be read is left out, and
// `resolveProject` reports it as `missing` against the path the author wrote.
//
// `opts.references` (default `package`) decides which paths are handed to
// `read` at all; a refused one is left out like an unreadable one.
export async function stagePackageFiles(
  manifest: Manifest,
  read: PackageReader,
  opts: LoadOptions = {},
): Promise<Map<string, string>> {
  const scope = opts.references ?? 'package';
  const files = new Map<string, string>();
  const stage = async (path: string) => {
    if (files.has(path) || !referenceAllowed(path, scope)) return;
    const text = await read(path);
    if (text !== null) files.set(path, text);
  };
  const paths = projectFilePaths(manifest);
  for (const path of [...paths.geometry, ...paths.palettes, ...paths.animations]) {
    await stage(path);
  }
  for (const path of palettePathsOf(resolveGeometries(manifest, files).geometries)) {
    await stage(path);
  }
  return files;
}

// A package, read through `read` and resolved. Fails only on the MANIFEST —
// absent, not JSON, or not a valid §6 document; anything it names that could
// not be read is a diagnostic on `project`, so check `project.resolved`
// before drawing. A host whose model of one file is not called
// `cuboidy.json` answers that name with the file it has.
//
// References stay inside the package folder unless `opts.references` says
// otherwise (see ReferenceScope).
export async function loadPackage(
  directory: string,
  read: PackageReader,
  opts: LoadOptions = {},
): Promise<Result<LoadedPackage>> {
  const scope = opts.references ?? 'package';
  const where =
    directory === '' ? MANIFEST_FILE : `${directory.replace(/[/\\]+$/, '')}/${MANIFEST_FILE}`;
  const text = await read(MANIFEST_FILE);
  if (text === null) return err('missing', `cannot read ${where}`);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return err('invalid-value', `${where}: invalid JSON: ${(e as Error).message}`);
  }
  const parsed = parseManifest(json);
  if (!parsed.ok) return err(parsed.code, `${where}: ${parsed.message}`, parsed.path);
  const files = await stagePackageFiles(parsed.value, read, { references: scope });
  return ok({
    directory,
    manifest: parsed.value,
    project: explainRefusedReferences(resolveProject(parsed.value, files), scope),
    files,
  });
}
