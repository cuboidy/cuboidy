import type { ShownRegion } from '../../lib/region-view.js';

interface Props {
  regions: readonly ShownRegion[];
  active: string | null;
  onPick: (name: string) => void;
}

// The region the paint tool marks cells with, picked over the preview as
// the PaletteStrip picks a colour (painting keeps the eyes on the 3D). The
// Regions panel is where regions are made; this only chooses among them.
export function RegionStrip({ regions, active, onPick }: Props) {
  if (regions.length === 0) {
    return (
      <div className="palette-strip">
        <span className="strip-empty">No regions — create one in the Regions panel</span>
      </div>
    );
  }
  return (
    <div className="palette-strip region-strip" role="listbox" aria-label="Paint region">
      {regions.map((r) => (
        <button
          key={r.name}
          type="button"
          role="option"
          aria-selected={r.name === active}
          className={`region-chip${r.name === active ? ' active' : ''}`}
          onClick={() => onPick(r.name)}
        >
          <span className="region-swatch" style={{ background: r.color }} />
          {r.name}
        </button>
      ))}
    </div>
  );
}
