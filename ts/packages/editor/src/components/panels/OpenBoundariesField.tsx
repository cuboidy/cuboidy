import { BOUNDARY_FACES, type BoundaryFace } from '@cuboidy/core';

interface Props {
  value: readonly BoundaryFace[] | undefined;
  disabled: boolean;
  // Whose bounds the planes are on (SPEC §6.14): the whole package's at the
  // top level, or one part's own. Only the wording differs.
  scope: 'model' | 'part';
  // The planes left switched on, in BOUNDARY_FACES order. Empty means
  // closed, and the handler drops the key: §6.14 refuses an empty list.
  onChange: (next: BoundaryFace[]) => void;
}

// SPEC §6.14: the sides of a bounds that a neighbouring package covers, so a
// bake leaves their faces out. Six independent on/off buttons, one per plane.
// A div rather than a <label>, because a label forwards its clicks to the
// first button inside it.
export function OpenBoundariesField({ value, disabled, scope, onChange }: Props) {
  const open = new Set(value ?? []);
  const whose = scope === 'model' ? "the model's bounds" : "this part's own bounds";

  const toggle = (face: BoundaryFace) => {
    const next = new Set(open);
    if (next.has(face)) next.delete(face);
    else next.add(face);
    onChange(BOUNDARY_FACES.filter((f) => next.has(f)));
  };

  return (
    <div
      className="property-field property-field-stacked"
      title={`Sides of ${whose} that another model is placed against. A bake leaves out the faces lying on them, in the rest pose only.`}
    >
      <span className="property-field-label">open boundaries</span>
      <div
        className="boundary-toggles"
        role="group"
        aria-label={scope === 'model' ? 'Model open boundaries' : 'Part open boundaries'}
      >
        {BOUNDARY_FACES.map((face) => (
          <button
            key={face}
            type="button"
            className={open.has(face) ? 'active' : undefined}
            aria-pressed={open.has(face)}
            disabled={disabled}
            onClick={() => toggle(face)}
          >
            {face.replace('-', '−')}
          </button>
        ))}
      </div>
    </div>
  );
}
