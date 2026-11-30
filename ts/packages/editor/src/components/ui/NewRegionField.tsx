import { useState, type KeyboardEvent } from 'react';
import { Plus } from 'lucide-react';
import { isIdentifier } from '@cuboidy/core';

// "New region": a button that turns into a name field. Shared by the Regions
// panel and the region strip over the preview, so a region can be made
// without leaving the brush. The name is checked as a §5 identifier and
// against the regions there already are.
export function NewRegionField({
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
