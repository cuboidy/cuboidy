import { NO_REGION, UNMARKED_COLOR, type ShownRegion } from '../../lib/region-view.js';
import { NewRegionField } from './NewRegionField.js';

interface Props {
  regions: readonly ShownRegion[];
  // A region's name, or NO_REGION: the brush then takes cells out of every
  // region, which is what an eraser did before the tool had its own strip.
  active: string;
  disabled: boolean;
  onPick: (name: string) => void;
  onCreate: (name: string) => void;
}

// What the Paint regions tool marks cells with, picked over the preview as
// the PaletteStrip picks a colour (painting keeps the eyes on the 3D). Every
// choice the tool has is here — a region, no region, or a new one — so it
// never sends you to a panel.
export function RegionStrip({ regions, active, disabled, onPick, onCreate }: Props) {
  return (
    <div className="palette-strip region-strip">
      <div className="region-chips" role="listbox" aria-label="Paint region">
        {regions.map((r) => (
          <Chip
            key={r.name}
            label={r.name}
            color={r.color}
            active={r.name === active}
            onPick={() => onPick(r.name)}
          />
        ))}
        <Chip
          label="none"
          color={UNMARKED_COLOR}
          active={active === NO_REGION}
          title="Take cells out of their region"
          onPick={() => onPick(NO_REGION)}
        />
      </div>
      <NewRegionField
        taken={new Set(regions.map((r) => r.name))}
        disabled={disabled}
        onCreate={onCreate}
      />
      <span className="region-hint">Shift+click fills a colour</span>
    </div>
  );
}

function Chip({
  label,
  color,
  active,
  title,
  onPick,
}: {
  label: string;
  color: string;
  active: boolean;
  title?: string;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={active}
      className={`region-chip${active ? ' active' : ''}`}
      title={title}
      onClick={onPick}
    >
      <span className="region-swatch" style={{ background: color }} />
      {label}
    </button>
  );
}
