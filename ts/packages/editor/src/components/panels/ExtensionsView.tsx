import { ChevronRight } from 'lucide-react';
import type { Extensions } from '@cuboidy/core';

// SPEC §6.16: a consumer's own data on the model, a part or a clip, shown
// READ-ONLY. The editor carries it through every edit as a JSON value and
// never writes into it; what a namespace means is its consumer's, so there
// is nothing here to edit it with. Changing it is a source-tab edit.
//
// Nothing renders when there are none: the field is rare, and an empty
// "extensions" row on every part would be noise.

interface Props {
  extensions: Extensions | undefined;
  // What carries them, for the accessible name ("Model extensions").
  scope: 'Model' | 'Part' | 'Clip';
  // The timeline's toolbar has one line to spare: one collapsed control
  // there, where the property panels list each namespace.
  compact?: boolean;
}

export function ExtensionsView({ extensions, scope, compact = false }: Props) {
  const entries = Object.entries(extensions ?? {});
  if (entries.length === 0) return null;
  const list = (
    <div className="extensions-list">
      {entries.map(([namespace, value]) => (
        <details key={namespace} className="extensions-entry">
          <summary>
            <ChevronRight size={12} className="extensions-chevron" aria-hidden />
            <span className="extensions-namespace">{namespace}</span>
            <span className="extensions-preview">{preview(value)}</span>
          </summary>
          <pre className="extensions-json">{JSON.stringify(value, null, 2)}</pre>
        </details>
      ))}
    </div>
  );
  if (compact) {
    return (
      <details className="extensions-compact" aria-label={`${scope} extensions`}>
        <summary title="A consumer's own data on this clip (SPEC §6.16), kept as written. Edit it in the source tab.">
          <ChevronRight size={12} className="extensions-chevron" aria-hidden />
          extensions ({entries.length})
        </summary>
        {list}
      </details>
    );
  }
  return (
    <div
      className="property-field property-field-stacked extensions-view"
      role="group"
      aria-label={`${scope} extensions`}
    >
      <span
        className="property-field-label"
        title="A consumer's own data (SPEC §6.16), kept as written. Edit it in the source tab."
      >
        extensions
      </span>
      {list}
    </div>
  );
}

// One line saying what a namespace holds, before it is opened.
function preview(value: unknown): string {
  if (Array.isArray(value)) return `[${value.length} item${value.length === 1 ? '' : 's'}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value);
    const shown = keys.slice(0, 3).join(', ');
    return `{ ${shown}${keys.length > 3 ? ', …' : ''} }`;
  }
  const text = JSON.stringify(value);
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}
