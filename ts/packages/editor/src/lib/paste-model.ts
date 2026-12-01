import { parseManifest } from '@cuboidy/core';
import { loadFromManifestText } from './load-model.js';
import type { LoadResult } from './types.js';

// Opening a model of one file from the clipboard: the way a game hands a
// model to the editor. The game copies the model's JSON; the person opens
// the editor and pastes. Copy (CopyButton) is the way back.
//
// This replaces carrying the model in the editor's address (`#model=`),
// which Chrome took for a dangerous site — and then blocked the editor's
// plain address as well, in that browser. Nothing about a model goes into
// a URL any more.
//
// Whatever is on the clipboard is not trusted. It is bounded, refused whole
// when anything about it is wrong, with the reason, and opened only once it
// is a model.

// The most a pasted model may be, in UTF-8 bytes: the same 256 KB a game
// reading the one-file form back accepts, so a model that opens here can go
// back the way it came.
export const MAX_PASTED_MODEL_BYTES = 256 * 1024;

// The text to an opened model, as Open file would have opened the same
// JSON — or the reason it was refused.
export function loadFromPastedText(text: string): LoadResult {
  if (text.trim() === '') return { error: pasteError('the clipboard holds no text') };
  // UTF-8 never takes fewer bytes than UTF-16 takes units, so a text longer
  // than the bound in units is over it in bytes without encoding it.
  if (
    text.length > MAX_PASTED_MODEL_BYTES ||
    new TextEncoder().encode(text).length > MAX_PASTED_MODEL_BYTES
  ) {
    return { error: pasteError(`it is more than ${MAX_PASTED_MODEL_BYTES / 1024} KB`) };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return { error: pasteError(`it is not JSON (${(e as Error).message})`) };
  }
  const manifest = parseManifest(json);
  if (!manifest.ok) {
    return { error: pasteError(`it is not a Cuboidy model (${manifest.message})`) };
  }
  return loadFromManifestText(text, manifest.value.name);
}

function pasteError(reason: string): string {
  return `The model on the clipboard could not be opened: ${reason}.`;
}

// An address that still carries `#model=` from before: taken out of the
// address, and true so the page can say what to do instead. Read once at
// startup.
export function takeStaleModelLink(): boolean {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  if (!params.has('model')) return false;
  window.history.replaceState(
    window.history.state,
    '',
    window.location.pathname + window.location.search,
  );
  return true;
}

export const STALE_LINK_NOTICE =
  'This editor no longer opens a model carried in its address. Copy the model, then press Paste here (or Ctrl+V).';
