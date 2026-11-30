import { useState, type KeyboardEvent } from 'react';
import { Plus } from 'lucide-react';
import { AIR, isIdentifier, type Geometry } from '@cuboidy/core';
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
}: Props) {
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
            <li
              key={r.name}
              className="region-row"
              title={r.parts.length === 0 ? 'Not painted yet' : r.parts.join(', ')}
            >
              <span className="region-swatch" style={{ background: r.color }} />
              <span className="region-name">{r.name}</span>
              <span className="region-meta">
                {r.cells === 0
                  ? 'not painted yet'
                  : `${plural(r.parts.length, 'part')} · ${plural(r.cells, 'cell')}`}
              </span>
            </li>
          ))}
          <li className="region-row region-row-none">
            <span className="region-swatch" style={{ background: UNMARKED_COLOR }} />
            <span className="region-name">no region</span>
            <span className="region-meta">{plural(solid - marked, 'cell')}</span>
          </li>
        </ul>
      )}

      <NewRegion
        taken={new Set(regions.map((r) => r.name))}
        disabled={disabled}
        onCreate={onCreateRegion}
      />
    </section>
  );
}

function NewRegion({
  taken,
  disabled,
  onCreate,
}: {
  taken: ReadonlySet<string>;
  disabled: boolean;
  onCreate: (name: string) => void;
}) {
  const [text, setText] = useState<string | null>(null);

  if (text === null) {
    return (
      <button
        type="button"
        className="btn btn-create btn-sm region-add"
        disabled={disabled}
        onClick={() => setText('')}
      >
        <Plus size={13} />
        New region
      </button>
    );
  }

  const name = text.trim();
  const problem =
    name === ''
      ? null
      : !isIdentifier(name)
        ? 'Letters, digits, _ and -, starting with a letter or _'
        : taken.has(name)
          ? 'There is already a region with that name'
          : null;

  const commit = () => {
    if (name !== '' && problem === null) onCreate(name);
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
    <div className="region-new">
      <input
        className="text-input"
        autoFocus
        value={text}
        aria-label="New region name"
        placeholder="skin, cloth, hair…"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={handleKey}
        onBlur={() => (problem === null ? commit() : setText(null))}
      />
      {problem !== null && <p className="region-new-problem">{problem}</p>}
    </div>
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
