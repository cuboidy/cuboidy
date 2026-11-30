import {
  AIR,
  parseManifest,
  resolveProject,
  type InlineAnimation,
  type Manifest,
  type ResolvedPart,
} from '@cuboidy/core';

// The repository's own sample models, the ones in the README, read as text
// at build time and resolved in the browser exactly as the editor resolves a
// folder: the same parseManifest → resolveProject path, no pre-baked meshes.
// Lazy, so the page downloads one model's files when it is about to show it.
const files = import.meta.glob<string>('../../../../models/*/**/*.json', {
  query: '?raw',
  import: 'default',
});

const ROOT = '../../../../models/';

export { SHOWCASE } from './showcase.js';

export interface LoadedModel {
  dir: string;
  manifest: Manifest;
  parts: ReadonlyMap<string, ResolvedPart>;
  clip: InlineAnimation | undefined;
  clipName: string;
  stats: { parts: number; files: number; voxels: number; colors: number };
}

const cache = new Map<string, Promise<LoadedModel>>();

export function loadModel(dir: string, clipName = ''): Promise<LoadedModel> {
  const key = `${dir}#${clipName}`;
  let p = cache.get(key);
  if (p === undefined) {
    p = readModel(dir, clipName);
    cache.set(key, p);
  }
  return p;
}

async function readModel(dir: string, clipName: string): Promise<LoadedModel> {
  const prefix = `${ROOT}${dir}/`;
  const text = new Map<string, string>();
  await Promise.all(
    Object.entries(files)
      .filter(([path]) => path.startsWith(prefix))
      .map(async ([path, load]) => {
        text.set(path.slice(prefix.length), await load());
      }),
  );

  const manifestText = text.get('cuboidy.json');
  if (manifestText === undefined) throw new Error(`${dir}: no cuboidy.json`);
  const parsed = parseManifest(JSON.parse(manifestText));
  if (!parsed.ok) throw new Error(`${dir}: ${parsed.message}`);
  const manifest = parsed.value;
  const project = resolveProject(manifest, text);

  const inline = manifest.animations?.[clipName];
  const clip =
    inline === undefined
      ? undefined
      : typeof inline === 'string'
        ? project.externalAnims.get(clipName)?.anim
        : inline;

  let voxels = 0;
  const colors = new Set<string>();
  for (const { part, palette } of project.parts.values()) {
    for (const layer of part.voxels) {
      for (const row of layer) {
        for (const cell of row) {
          if (cell === AIR) continue;
          voxels++;
          colors.add(JSON.stringify(palette[cell]?.color ?? cell));
        }
      }
    }
  }

  return {
    dir,
    manifest,
    parts: project.parts,
    clip,
    clipName,
    stats: {
      parts: project.parts.size,
      files: project.geometries.length,
      voxels,
      colors: colors.size,
    },
  };
}
