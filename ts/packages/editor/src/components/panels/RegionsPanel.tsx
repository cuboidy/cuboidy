import { useState, type KeyboardEvent } from 'react';
import { X } from 'lucide-react';
import { AIR, isIdentifier, type Geometry } from '@cuboidy/core';
import { NewRegionField } from '../ui/NewRegionField.js';
import { UNMARKED_COLOR, type ShownRegion } from '../../lib/region-view.js';

interface Props {
  geometry: Geometry;
  // Every region the preview knows: the model's, plus any made here and not
  // painted yet. Same order as the preview's colours.
  regions: readonly ShownRegion[];
  showRegions: boolean;
  disabled: boolean;
  onToggleRegions: () => void;
  // A region exists in the file only once a cell is in it, so a new one is
  // held by the editor until it is painted.
  onCreateRegion: (name: string) => void;
  // Model-wide, one undo step each: every part the region is on.
  onRenameRegion: (from: string, to: string) => void;
  onDeleteRegion: (name: string) => void;
}

// SPEC §7.13: the model's regions, by name across every part. Each row's
// swatch is the colour the preview's region view paints it in.
export function RegionsPanel({
  geometry,
  regions,
  showRegions,
  disabled,
  onToggleRegions,
  onCreateRegion,
  onRenameRegion,
  onDeleteRegion,
}: Props) {
  const taken = new Set(regions.map((r) => r.name));
  const solid = countSolid(geometry);
  const marked = regions.reduce((n, r) => n + r.cells, 0);

  return (
    <section className="regions-panel">
      <label className="property-check">
        <input type="checkbox" checked={showRegions} onChange={onToggleRegions} />
        <span>Colour the preview by region</span>
      </label>

      {regions.length === 0 ? (
        <p className="property-group-empty">No part has regions yet.</p>
      ) : (
        <ul className="region-list" aria-label="Regions">
          {regions.map((r) => (
            <RegionRow
              key={r.name}
              region={r}
              taken={taken}
              disabled={disabled}
              onRename={(to) => onRenameRegion(r.name, to)}
              onDelete={() => onDeleteRegion(r.name)}
            />
          ))}
          <li className="region-row region-row-none">
            <span className="region-swatch" style={{ background: UNMARKED_COLOR }} />
            <span className="region-name">no region</span>
            <span className="region-meta">{plural(solid - marked, 'cell')}</span>
          </li>
        </ul>
      )}

      <NewRegionField
        taken={taken}
        disabled={disabled}
        onCreate={onCreateRegion}
      />
    </section>
  );
}

// One region: double-click its name to rename it everywhere, × to take it
// off every cell it is on. Neither asks first; both are one undo step.
function RegionRow({
  region,
  taken,
  disabled,
  onRename,
  onDelete,
}: {
  region: ShownRegion;
  taken: ReadonlySet<string>;
  disabled: boolean;
  onRename: (to: string) => void;
  onDelete: () => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const name = text?.trim() ?? '';
  const problem =
    text === null || name === '' || name === region.name
      ? null
      : !isIdentifier(name)
        ? 'Letters, digits, _ and -, starting with a letter or _'
        : taken.has(name)
          ? 'There is already a region with that name'
          : null;

  const commit = () => {
    if (name !== '' && name !== region.name && problem === null) onRename(name);
    setText(null);
  };
  const handleKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      if (problem === null) commit();
    } else if (e.key === 'Escape') {
      setText(null);
    }
  };

  return (
    <li
      className="region-row"
      title={region.parts.length === 0 ? 'Not painted yet' : region.parts.join(', ')}
    >
      <span className="region-swatch" style={{ background: region.color }} />
      {text === null ? (
        <span
          className="region-name"
          title="Double-click to rename"
          onDoubleClick={() => {
            if (!disabled) setText(region.name);
          }}
        >
          {region.name}
        </span>
      ) : (
        <span className="region-rename">
          <input
            className="text-input"
            autoFocus
            value={text}
            aria-label={`Rename region ${region.name}`}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={handleKey}
            onBlur={() => (problem === null ? commit() : setText(null))}
          />
          {problem !== null && <span className="region-new-problem">{problem}</span>}
        </span>
      )}
      <span className="region-meta">
        {region.cells === 0
          ? 'not painted yet'
          : `${plural(region.parts.length, 'part')} · ${plural(region.cells, 'cell')}`}
      </span>
      <button
        type="button"
        className="region-delete"
        aria-label={`Delete region ${region.name}`}
        title={
          region.cells === 0
            ? 'Delete this region'
            : `Take every cell out of ${region.name}`
        }
        disabled={disabled}
        onClick={onDelete}
      >
        <X size={12} />
      </button>
    </li>
  );
}

function countSolid(geometry: Geometry): number {
  let n = 0;
  for (const part of geometry.parts)
    for (const layer of part.voxels)
      for (const row of layer) for (const v of row) if (v !== AIR) n++;
  return n;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}
