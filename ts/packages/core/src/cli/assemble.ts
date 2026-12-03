import { join, resolve } from 'node:path';
import { parseManifest } from '../manifest.js';
import { isInlineAnimation, type InlineAnimation } from '../animation.js';
import { resolveHierarchy } from '../forest.js';
import type { Manifest, ManifestPart } from '../manifest.js';
import type { PaletteEntry, Palette, Part, Vec3 } from '../geometry/types.js';
import { AIR, maxPaletteIndex } from './../geometry/voxel-row.js';
import { MAX_PALETTE } from '../geometry/palette.js';
import { round6 } from '../num.js';
import { openPlanesFor } from '../open-boundary.js';
import type { OrientedPart } from '../render/scene.js';
import { computeRestWorldTransforms, pivotRotsOf } from '../rig-transform.js';
import {
  MANIFEST_FILE,
  resolveProject,
  type GeometryFile,
  type ResolvedPart as ProjectPart,
} from '../project.js';
import { explainRefusedReferences, stagePackageFiles } from '../package-loader.js';
import { tryReadText } from './fs.js';

// Shared assembly layer used by cuboidy-view (2D projection),
// cuboidy-query (coordinate lookup) and cuboidy-snap (PNG rendering).
// Reads a model directory THROUGH the shared project-resolution layer
// (SPEC §6.9 geometry list, §7.4 palette resolution), so
// these tools interpret a package exactly like lint and the editor do.
// The result is a world-space voxel grid keyed by **fractional**
// coordinates. Rounding (if any) is the consumer's responsibility —
// query mode wants exact fractional matching, projection mode rounds at
// projection time. Keeping the grid fractional lets a half-voxel offset
// (a part whose pivot is 0.5 or whose position contains 0.5) survive
// assembly intact.

export interface BBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface Assembly {
  manifest: Manifest;
  // Resolved geometry files in manifest list order (§6.9). The first
  // entry is the model's primary file (its header labels view output).
  // EMPTY for an all-inline model (§6.13), which references none — read
  // `resolvedParts` for the shapes, never this.
  geometries: readonly GeometryFile[];
  // Effective palette for `grid` values: every geometry file's resolved
  // palette (§7.4), merged (per-file indices remapped, duplicate colors
  // deduped across files).
  palette: Palette;
  // Topologically-sorted parts so consumers iterating in order see
  // parents before children. Useful when emitting per-part diagnostics.
  order: readonly ManifestPart[];
  // Per manifest part (in `order`): the resolved geometry geometry, its
  // palette remap into `palette`, and its SPEC §7.7 rest world transform
  // from the shared rig-transform layer (rotation-aware). Quad-based
  // consumers (cuboidy-snap) render the true orientation from here;
  // `grid` below is the axis-aligned projection of the same data.
  resolvedParts: readonly PlacedPart[];
  // Every §6.3 clip the model defines, keyed by name, with external
  // references already resolved — inline and external look the same here.
  animations: ReadonlyMap<string, InlineAnimation>;
  // World-space voxel grid. Key is `${X},${Y},${Z}` where X/Y/Z are the
  // raw fractional world coords (no rounding). Use stringifyCoord() to
  // build keys, parseCoordKey() to read them back. Values index into
  // `palette`. Each part's voxels stay axis-aligned (a rest rotation
  // moves the part's pivot but does not turn its cells — the grid is an
  // integer-lattice representation; see gridRotationWarnings).
  grid: Map<string, number>;
  bbox: BBox;
  // True if any voxel cell sits at a non-integer world coordinate. This
  // is the signal the consumer uses to decide whether to warn the user
  // or switch to a finer projection grid.
  hasFractional: boolean;
  warnings: string[];
}

// OrientedPart (the render layer's input) plus the name the rig uses.
// The remap is the same table the grid values went through.
export interface PlacedPart extends OrientedPart {
  name: string;
  // The part's OWN resolved palette (§7.4), before the merge — i.e. what
  // `resolveProject` bound to it, and the palette its raw indices address.
  // `remap` + `Assembly.palette` say the same thing for the merged grid;
  // this is what `buildMesh(part, palette)` takes, and what a runtime that
  // draws each part in its own call has. The merge is a CLI concern (one
  // ASCII legend, one draw), so a consumer that does not merge should read
  // this and never build the table.
  palette: Palette;
  // SPEC §6.2 rest visibility. A part hidden at rest is absent from the
  // rest `grid` and from a rest-pose picture; a posed consumer draws it as
  // `pose?.visible ?? restVisible`.
  restVisible: boolean;
}

export interface LoadResult {
  ok: true;
  assembly: Assembly;
}

export interface LoadError {
  ok: false;
  message: string;
  exitCode: 1 | 2;
}

// Load + resolve + assemble in one go. Errors are returned (not thrown)
// so CLI shells can map them to the right exit code: 2 for unreadable
// files (setup failure), 1 for parse/validation problems.
export async function loadAndAssemble(dir: string): Promise<LoadResult | LoadError> {
  const root = resolve(dir);
  const manifestPath = join(root, MANIFEST_FILE);

  const manifestText = await tryReadText(manifestPath);
  if (manifestText === null) {
    return { ok: false, message: `cannot read ${manifestPath}`, exitCode: 2 };
  }
  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(manifestText);
  } catch (e) {
    return {
      ok: false,
      message: `${manifestPath}: JSON parse: ${(e as Error).message}`,
      exitCode: 1,
    };
  }
  const mR = parseManifest(manifestJson);
  if (!mR.ok) {
    return { ok: false, message: `${manifestPath}: ${mR.message}`, exitCode: 1 };
  }
  const manifest = mR.value;

  // Every file the package references, read by the one staging walk every
  // loader shares (package-loader.ts). An unreadable reference is a setup
  // failure here (exit 2) — same policy the fixed voxels.json had before the
  // manifest could name other files — so the reader notes the first one.
  let unreadable: string | null = null;
  const files = await stagePackageFiles(manifest, async (ref) => {
    const text = await tryReadText(join(root, ref));
    if (text === null) unreadable ??= join(root, ref);
    return text;
  });
  if (unreadable !== null) {
    return { ok: false, message: `cannot read ${unreadable}`, exitCode: 2 };
  }

  const project = explainRefusedReferences(resolveProject(manifest, files));
  if (!project.complete) {
    const first = project.diagnostics[0]!;
    return {
      ok: false,
      message: `${join(root, first.file)}: ${first.diag.message}`,
      exitCode: 1,
    };
  }

  // Parent-before-child order for the world composition below, from the
  // shared hierarchy resolution. This used to be a fourth walk with a fourth
  // failure policy — hard errors on a duplicate name, an unknown parent or a
  // cycle — restating §11.5 in different words and unreachable behind the
  // parseManifest above, which rejects all three. Only the ordering was ever
  // live.
  const byPartName = new Map(manifest.parts.map((p) => [p.name, p]));
  const partOrder = resolveHierarchy(
    manifest.parts,
    (p) => p.name,
    (p) => p.parent,
  ).order.map((name) => byPartName.get(name)!);

  const pal = buildEffectivePalette(project.parts);
  if (!pal.ok) {
    return { ok: false, message: pal.message, exitCode: 1 };
  }

  const assembly = assembleWorld(
    manifest,
    project.parts,
    project.geometries,
    pal.value,
    partOrder,
  );
  // §6.3 clips in both forms, flattened to one map so consumers never
  // branch on whether the author wrote the animation inline or pointed
  // at a file. External entries win only because a clip name cannot be
  // both — resolveProject keys them by clip, not by path.
  const animations = new Map<string, InlineAnimation>();
  for (const [name, anim] of Object.entries(manifest.animations ?? {})) {
    if (isInlineAnimation(anim)) animations.set(name, anim);
  }
  for (const [name, rec] of project.externalAnims) animations.set(name, rec.anim);
  return { ok: true, assembly: { ...assembly, animations } };
}

// The effective palette for the assembled grid, plus a per-file index
// remap into it (null = identity). Every geometry file arrives with its
// palette already resolved (§7.4 — written inline or read in from the
// referenced file), so this is one merge: the first palette-bearing file
// maps identically and later files are appended with duplicate colors
// deduped. Files SHARING one palette file therefore all dedupe onto the
// same entries and all map identically, which is the common case.
interface EffectivePalette {
  palette: Palette;
  // Keyed by MANIFEST part name, not by file: with inline geometry a part
  // may belong to no file, and two parts in one file can now resolve
  // against different palettes.
  remap: Map<string, readonly number[] | null>;
  warnings: string[];
}

type PaletteResult =
  | { ok: true; value: EffectivePalette }
  | { ok: false; message: string };

function buildEffectivePalette(
  parts: ReadonlyMap<string, ProjectPart>,
): PaletteResult {
  const warnings: string[] = [];
  const merged: PaletteEntry[] = [];
  const byKey = new Map<string, number>();
  const remap = new Map<string, readonly number[] | null>();
  // Parts sharing one palette object (the common case — a whole file's
  // worth, or every inline part on the manifest default) merge once and
  // then reuse the table, so the dedup work is per distinct palette rather
  // than per part.
  const tableByPalette = new Map<Palette, readonly number[] | null>();
  let first = true;

  for (const [name, r] of parts) {
    const palette = r.palette;
    const maxIdx = maxPaletteIndex(r.part);
    const where = r.source?.file ?? `inline part '${name}'`;
    if (palette.length === 0) {
      // §7.4 / §6.13: no palette resolved by any route — the part may then
      // not name a color.
      if (maxIdx !== AIR) {
        return {
          ok: false,
          message: `${where} uses color indices but no palette is available`,
        };
      }
      remap.set(name, null);
      continue;
    }
    // A palette written out in place was range-checked at parse time; a
    // REFERENCED one could not be, since its length is known only once the
    // project layer has read the file it points at.
    if (maxIdx >= palette.length) {
      return {
        ok: false,
        message: `${where} references palette index ${maxIdx}, but its palette has ${palette.length} color(s)`,
      };
    }
    const cached = tableByPalette.get(palette);
    if (cached !== undefined) {
      remap.set(name, cached);
      continue;
    }
    if (first) {
      // First palette-bearing part: identity mapping, palette verbatim.
      for (const [i, c] of palette.entries()) {
        merged.push(c);
        const key = entryKey(c);
        if (!byKey.has(key)) byKey.set(key, i);
      }
      remap.set(name, null);
      tableByPalette.set(palette, null);
      first = false;
      continue;
    }
    const table: number[] = [];
    for (const c of palette) {
      const key = entryKey(c);
      let idx = byKey.get(key);
      if (idx === undefined) {
        idx = merged.length;
        merged.push(c);
        byKey.set(key, idx);
      }
      table.push(idx);
    }
    remap.set(name, table);
    tableByPalette.set(palette, table);
  }
  // An ERROR, not a warning. SPEC §7.4 caps a palette at 62 because that is
  // how many single characters the voxel alphabet has, so a merged palette
  // of 80 is not a cuboidy palette and cannot be written, printed or
  // indexed. It was a warning — pushed onto a list the runners print at the
  // END of their output — and every consumer reached `indexToChar` first
  // and died with a RangeError, so the advice arrived after the crash it
  // was meant to prevent. Nothing downstream survives it: the legend, the
  // ASCII grids and the query output all spell indices as characters.
  if (merged.length > MAX_PALETTE) {
    return {
      ok: false,
      message:
        `merged palettes hold ${merged.length} colors (max ${MAX_PALETTE}) — ` +
        'point the geometry files at one shared palette file, or reduce the colors they define',
    };
  }
  return { ok: true, value: { palette: merged, remap, warnings } };
}

// Two entries share a merged slot only when they agree on EVERYTHING a slot
// carries. The material belongs in the key for the same reason alpha does:
// the same rgb polished and unpolished are two different palette entries,
// and folding them together would silently repaint one of the parts.
function entryKey(e: PaletteEntry): string {
  const { color: c, material: m } = e;
  return `${c.r},${c.g},${c.b},${c.a},${m.metallic},${m.roughness},${m.emissive}`;
}

function assembleWorld(
  manifest: Manifest,
  parts: ReadonlyMap<string, ProjectPart>,
  geometries: readonly GeometryFile[],
  eff: EffectivePalette,
  order: readonly ManifestPart[],
): Omit<Assembly, 'animations'> {
  const warnings: string[] = [...eff.warnings];

  // SPEC §6.13: parts come pre-bound to their shapes by the project layer,
  // keyed by the name the RIG uses. Assembly no longer joins anything — it
  // used to search every geometry file by name, which is exactly the join
  // that could not see a part written inline in the manifest.
  const shapesByName = new Map<
    string,
    { part: Part; remap: readonly number[] | null; palette: Palette }
  >();
  for (const [name, r] of parts) {
    shapesByName.set(name, {
      part: r.part,
      remap: eff.remap.get(name) ?? null,
      palette: r.palette,
    });
  }

  // SPEC §7.7 rest world transforms from the shared rig-transform layer
  // (the same math the editor renders through). Pivot placement is exact
  // — a child of a rotated parent lands where the rig puts it; only each
  // part's own voxel orientation is approximated below (axis-aligned).
  //
  // The occupancy grid below is likewise built at scale 1: it is a map of
  // which CELL a voxel is, and a part's rest `scale` (§6.2) does not move
  // voxels between cells, it changes how big they are drawn. Scale rides
  // on PlacedPart to the render layer, which is geometric, and stops here.
  // This is the same line already drawn for rotation one sentence up.
  const pivotRots = pivotRotsOf(
    Array.from(shapesByName, ([name, { part }]) => [name, part] as const),
  );
  const transforms = computeRestWorldTransforms(manifest.parts, pivotRots);

  const resolvedParts: PlacedPart[] = [];
  const grid = new Map<string, number>();
  const bbox: BBox = {
    minX: Infinity, maxX: -Infinity,
    minY: Infinity, maxY: -Infinity,
    minZ: Infinity, maxZ: -Infinity,
  };
  let hasFractional = false;

  for (const mp of order) {
    const entry = shapesByName.get(mp.name);
    if (entry === undefined) {
      warnings.push(`part "${mp.name}" in manifest has no matching geometry part — skipping`);
      continue;
    }
    const { part, remap, palette } = entry;
    const transform = transforms.get(mp.name)!;
    const restVisible = mp.visible !== false;
    resolvedParts.push({ name: mp.name, part, remap, transform, palette, scale: mp.scale, restVisible });
    // The rest grid is what is drawn at rest, so a part hidden at rest is
    // not in it (§6.2). It is still placed above: a clip may show it.
    if (!restVisible) continue;
    const wp = transform.pos;
    const px = part.pivot.pos.x;
    const py = part.pivot.pos.y;
    const pz = part.pivot.pos.z;
    const { w, h, d } = part.size;
    for (let y = 0; y < h; y++) {
      const layer = part.voxels[y]!;
      for (let z = 0; z < d; z++) {
        const row = layer[z]!;
        for (let x = 0; x < w; x++) {
          const idx = row[x]!;
          if (idx === AIR) continue;
          const effIdx = remap === null ? idx : remap[idx]!;
          // round6 strips quaternion float noise (a 90° parent rotation
          // must land a child at exactly −2, not −2.0000000000000004) so
          // grid keys stay queryable; genuinely fractional placements
          // (0.5 offsets, 45° rotations) survive. Same convention as the
          // W06 lint's cell keys.
          const wx = round6(wp[0] + x - px);
          const wy = round6(wp[1] + y - py);
          const wz = round6(wp[2] + z - pz);
          if (!Number.isInteger(wx) || !Number.isInteger(wy) || !Number.isInteger(wz)) {
            hasFractional = true;
          }
          grid.set(stringifyCoord(wx, wy, wz), effIdx);
          if (wx < bbox.minX) bbox.minX = wx;
          if (wx > bbox.maxX) bbox.maxX = wx;
          if (wy < bbox.minY) bbox.minY = wy;
          if (wy > bbox.maxY) bbox.maxY = wy;
          if (wz < bbox.minZ) bbox.minZ = wz;
          if (wz > bbox.maxZ) bbox.maxZ = wz;
        }
      }
    }
  }

  // SPEC §6.14, resolved only now: a manifest-level open boundary is a plane
  // of the WHOLE package's bounds, so it does not exist until every part has
  // been placed. The planes ride on PlacedPart, and every consumer that draws
  // the REST pose (cuboidy-snap, cuboidy-query --mesh, a still gif) passes
  // them straight through; one that samples a clip drops them, because a
  // posed part is no longer on the plane.
  const openPlanes = openPlanesFor(
    manifest,
    new Map(resolvedParts.map((rp) => [rp.name, rp] as const)),
  );
  for (const rp of resolvedParts) {
    const planes = openPlanes.get(rp.name);
    if (planes !== undefined) rp.open = planes;
  }

  return {
    manifest,
    geometries,
    palette: eff.palette,
    order,
    resolvedParts,
    grid,
    bbox,
    hasFractional,
    warnings,
  };
}

// Warning lines for the grid-based consumers (cuboidy-view /
// cuboidy-query): the merged world grid keeps every part's voxels
// axis-aligned, so a rest rotation (§6.2 manifest `rotation` or §7.7
// `pivot.rot`) shows up in pivot placement only. cuboidy-snap renders
// the true orientation and does not carry these.
export function gridRotationWarnings(asm: Assembly): string[] {
  const mpByName = new Map(asm.manifest.parts.map((p) => [p.name, p]));
  const out: string[] = [];
  for (const rp of asm.resolvedParts) {
    const kinds: string[] = [];
    if (mpByName.get(rp.name)?.rotation !== undefined) {
      kinds.push('manifest rotation');
    }
    if (rp.part.pivot.rot !== undefined) kinds.push('pivot rotation');
    if (kinds.length > 0) {
      out.push(
        `part "${rp.name}" has ${kinds.join(' and ')}; this grid projection keeps its voxels axis-aligned (pivot placement follows the rig — use cuboidy-snap for the true orientation)`,
      );
    }
  }
  return out;
}

// Canonical coord-key encoding. JavaScript's String(n) is canonical for
// finite numbers (no trailing zeros, no leading +), so two assemblies of
// the same model produce byte-identical keys. Keep both halves of the
// encoding/decoding pair here so consumers can build queries the same
// way the assembler does.
export function stringifyCoord(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

export function parseCoordKey(key: string): Vec3 {
  const parts = key.split(',');
  return { x: Number(parts[0]), y: Number(parts[1]), z: Number(parts[2]) };
}

