import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { ClipboardPaste, Folder } from 'lucide-react';
import { canUseDirectoryPicker, pickDirectory } from '@cuboidy/ui';
import type { LoadResult } from '../../lib/types.js';
import { loadFromDirectoryEntry, loadFromDirectoryHandle, loadFromFileList, loadSingleFile } from '../../lib/load-model.js';
import { loadFromPastedText } from '../../lib/paste-model.js';

interface Props {
  onLoad: (result: LoadResult) => void;
}

// Combined dropzone + Open buttons. Drop area auto-detects file vs
// folder; explicit "Open file" / "Open folder" buttons offer click-driven
// alternatives. On Chrome/Edge the FSA path is preferred (returns a
// writable handle); on Firefox/Safari we fall back to the legacy
// FileSystemEntry / webkitdirectory paths (read-only).
//
// Paste opens a model of one file from the clipboard (lib/paste-model) —
// how a game hands a model over. Ctrl+V anywhere on this screen does the
// same, and needs no permission: a paste event carries its text. The button
// asks the browser to read the clipboard, which it may refuse; then a box
// opens to paste into by hand.

export function FileDropZone({ onLoad }: Props) {
  const [isDragging, setIsDragging] = useState(false);
  const [pasteByHand, setPasteByHand] = useState(false);
  const pasteBoxRef = useRef<HTMLTextAreaElement>(null);

  // Only this screen listens: once a model is open, Ctrl+V belongs to the
  // timeline's keyframe paste, and this component is gone.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData('text/plain');
      if (text === undefined) return;
      e.preventDefault();
      setPasteByHand(false);
      onLoad(loadFromPastedText(text));
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [onLoad]);

  useEffect(() => {
    if (pasteByHand) pasteBoxRef.current?.focus();
  }, [pasteByHand]);

  const handlePasteButton = useCallback(async () => {
    let text: string;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      setPasteByHand(true);
      return;
    }
    setPasteByHand(false);
    onLoad(loadFromPastedText(text));
  }, [onLoad]);

  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback(() => setIsDragging(false), []);

  const handleDrop = useCallback(
    async (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsDragging(false);
      const item = e.dataTransfer.items[0];
      if (item === undefined) return;
      const result = await processDroppedItem(item);
      if (result !== null) onLoad(result);
    },
    [onLoad],
  );

  const handlePickFile = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file !== undefined) onLoad(await loadSingleFile(file));
      // Clear the input so re-picking the same file re-fires onChange.
      e.target.value = '';
    },
    [onLoad],
  );

  const handlePickFolderLegacy = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (files !== null && files.length > 0) {
        onLoad(await loadFromFileList(files));
      }
      e.target.value = '';
    },
    [onLoad],
  );

  const handleOpenFolderFSA = useCallback(async () => {
    if (!canUseDirectoryPicker()) return;
    try {
      onLoad(await loadFromDirectoryHandle(await pickDirectory()));
    } catch (e) {
      // User cancelled — silent. Real errors fall through to console.
      if ((e as Error).name !== 'AbortError') {
        // eslint-disable-next-line no-console
        console.error(e);
      }
    }
  }, [onLoad]);

  const hasFsa = canUseDirectoryPicker();

  return (
    <div
      className={`dropzone${isDragging ? ' dragging' : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="dropzone-icon">
        <Folder size={44} strokeWidth={1.5} />
      </div>
      <p className="dropzone-headline">
        Drop a cuboidy folder, <code>.json</code>, or <code>.cuboidy</code> file
      </p>
      <p className="dropzone-sub">or</p>
      <div className="dropzone-buttons">
        {hasFsa ? (
          <button type="button" className="btn open-btn" onClick={handleOpenFolderFSA}>
            Open folder
          </button>
        ) : (
          <label className="btn open-btn">
            <input
              type="file"
              {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
              onChange={handlePickFolderLegacy}
            />
            <span>Open folder</span>
          </label>
        )}
        <label className="btn open-btn">
          <input
            type="file"
            accept=".json,.cuboidy,application/json,application/zip"
            onChange={handlePickFile}
          />
          <span>Open file</span>
        </label>
        <button
          type="button"
          className="btn open-btn"
          title="Open a model of one file from the clipboard (or press Ctrl+V)"
          onClick={() => void handlePasteButton()}
        >
          <ClipboardPaste size={14} />
          Paste
        </button>
      </div>
      <p className="dropzone-note">Ctrl+V on this page pastes a model you copied.</p>
      {pasteByHand && (
        <div className="paste-by-hand">
          <p>The browser did not let this page read the clipboard. Paste the model here:</p>
          <textarea
            ref={pasteBoxRef}
            aria-label="Paste the model here"
            placeholder="Ctrl+V"
            rows={3}
            spellCheck={false}
          />
        </div>
      )}
      {!hasFsa && (
        <p className="dropzone-note">
          Your browser does not support direct folder writeback. Edits will be
          saved as a downloadable ZIP.
        </p>
      )}
    </div>
  );
}

// Dispatches a dropped DataTransferItem to the appropriate loader based
// on availability of FSA APIs and whether the item is a file or folder.
async function processDroppedItem(item: DataTransferItem): Promise<LoadResult | null> {
  // Chrome path: getAsFileSystemHandle gives a writable handle for
  // folders (used for in-place Save). File-kind handles are dispatched
  // via loadSingleFile so .cuboidy ZIPs are unpacked, a bare .json loads raw.
  if ('getAsFileSystemHandle' in item) {
    try {
      const handle = await (item as DataTransferItemWithFSA).getAsFileSystemHandle();
      if (handle !== null) {
        if (handle.kind === 'directory') {
          return loadFromDirectoryHandle(handle as FileSystemDirectoryHandle);
        }
        const file = await (handle as FileSystemFileHandle).getFile();
        return loadSingleFile(file);
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn('FSA-aware drop failed, falling back to entry API', e);
    }
  }
  // Fallback path (Firefox/Safari, or FSA failure): legacy
  // FileSystemEntry. Read-only — no folder writeback available.
  const entry = item.webkitGetAsEntry();
  if (entry === null) return null;
  if (entry.isDirectory) {
    return loadFromDirectoryEntry(entry as FileSystemDirectoryEntry);
  }
  const fileEntry = entry as FileSystemFileEntry;
  const file = await new Promise<File>((resolve, reject) =>
    fileEntry.file(resolve, reject),
  );
  return loadSingleFile(file);
}

// Minimal local type augmentation for an API not yet in all TS lib.dom
// distributions (FSA is shipping but inclusion in lib.dom lags).
interface DataTransferItemWithFSA extends DataTransferItem {
  getAsFileSystemHandle(): Promise<FileSystemHandle | null>;
}
