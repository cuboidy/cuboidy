import { parseManifest, type Manifest } from './manifest.js';
import {
  MANIFEST_FILE,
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
export async function stagePackageFiles(
  manifest: Manifest,
  read: PackageReader,
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const stage = async (path: string) => {
    if (files.has(path)) return;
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
export async function loadPackage(
  directory: string,
  read: PackageReader,
): Promise<Result<LoadedPackage>> {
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
  const files = await stagePackageFiles(parsed.value, read);
  return ok({
    directory,
    manifest: parsed.value,
    project: resolveProject(parsed.value, files),
    files,
  });
}
