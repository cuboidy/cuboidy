import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useSaveFlash } from '@cuboidy/ui';
import type { LoadedSource } from '../../lib/types.js';
import { oneFileText } from '../../lib/save.js';

interface Props {
  source: LoadedSource;
  // The manifest's text does not parse as it stands, so there is no model
  // to copy until it does.
  blocked: boolean;
}

// Copies a one-file model to the clipboard as its minified JSON — the way
// back for a model that came in by link (lib/model-link): the page that
// made the link reads it from the clipboard. App renders this only for a
// one-file model (lib/save isOneFileModel).
//
// A browser may refuse the clipboard (an insecure origin, a denied
// permission). The text is then shown under the button, already selected,
// with how to copy it by hand. Success flashes on the button, the way
// Save does.
export function CopyButton({ source, blocked }: Props) {
  const flash = useSaveFlash();
  const [manual, setManual] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  // The fallback opens with its text selected, so the one key press it
  // asks for is all that is left to do.
  useEffect(() => {
    if (manual !== null) textRef.current?.select();
  }, [manual]);

  // Outside-click + Escape close the fallback, as they close Export's menu.
  useEffect(() => {
    if (manual === null) return;
    const onMouseDown = (e: MouseEvent) => {
      if (
        containerRef.current !== null &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setManual(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setManual(null);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [manual]);

  const handleCopy = async () => {
    const text = oneFileText(source);
    if (text === undefined) return;
    flash.setSaving();
    try {
      await navigator.clipboard.writeText(text);
      setManual(null);
      flash.flashSaved();
    } catch {
      flash.reset();
      setManual(text);
    }
  };

  return (
    <div className="copy-menu" ref={containerRef}>
      <button
        type="button"
        className="btn"
        title={
          blocked
            ? 'Fix the errors in cuboidy.json first'
            : 'Copy this model to the clipboard as one file'
        }
        disabled={blocked || flash.state === 'saving'}
        onClick={() => void handleCopy()}
      >
        {flash.state === 'saved' ? <Check size={14} /> : <Copy size={14} />}
        {flash.state === 'saved' ? 'Copied' : 'Copy'}
      </button>
      {manual !== null && (
        <div className="menu copy-manual" role="dialog" aria-label="Copy by hand">
          <p className="copy-manual-note">
            The browser did not allow copying. The model is selected below:
            press Ctrl+C (⌘C on a Mac) to copy it.
          </p>
          <textarea
            ref={textRef}
            className="copy-manual-text"
            readOnly
            value={manual}
            spellCheck={false}
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>
      )}
    </div>
  );
}
