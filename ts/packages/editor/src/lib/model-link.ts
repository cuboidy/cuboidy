import { parseManifest } from '@cuboidy/core';
import { loadFromManifestText } from './load-model.js';
import type { LoadResult } from './types.js';

// Opening the editor on a model carried in its own address:
//
//   https://cuboidy.com/editor/#model=<payload>
//
// The payload is base64url, unpadded, of the raw DEFLATE (RFC 1951, what
// `CompressionStream('deflate-raw')` writes) of a one-file model's JSON
// in UTF-8. It lives in the fragment, which a browser never sends to the
// server: the model goes from the page that made the link to this one
// and nowhere else.
//
// Whoever made the link is not trusted. The payload is bounded before it
// is expanded, refused whole when anything about it is wrong, and opened
// only once it is a model — a bad one leaves the editor at its empty
// start with the reason, rather than opening a document to repair.

const LINK_KEY = 'model';

// The most a link may unpack to. The same 256 KB a game reading the
// one-file form back accepts, so a model that opens here can go back.
export const MAX_LINK_MODEL_BYTES = 256 * 1024;

// The payload in an address's fragment (`location.hash`, with or without
// its `#`), or null when it carries none.
export function modelLinkPayload(hash: string): string | null {
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  return params.get(LINK_KEY);
}

// Read the payload out of the page's own address and take it out of the
// address at once, so a reload, a bookmark or a copied address does not
// carry the model on. Read once at startup, before anything renders.
export function takeModelLinkPayload(): string | null {
  const payload = modelLinkPayload(window.location.hash);
  if (payload !== null) {
    window.history.replaceState(
      window.history.state,
      '',
      window.location.pathname + window.location.search,
    );
  }
  return payload;
}

export type DecodedLink = { ok: true; text: string } | { ok: false; error: string };

// The payload back to the model's JSON text.
export async function decodeModelLink(payload: string): Promise<DecodedLink> {
  const bytes = fromBase64Url(payload);
  if (bytes === null) {
    return { ok: false, error: linkError('the link is damaged (it is not base64url)') };
  }
  let inflated: Uint8Array | null;
  try {
    inflated = await inflateRawCapped(bytes, MAX_LINK_MODEL_BYTES);
  } catch {
    return { ok: false, error: linkError('the link is damaged (its data does not unpack)') };
  }
  if (inflated === null) {
    return {
      ok: false,
      error: linkError(`it unpacks to more than ${MAX_LINK_MODEL_BYTES / 1024} KB`),
    };
  }
  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(inflated) };
  } catch {
    return { ok: false, error: linkError('its text is not UTF-8') };
  }
}

// The payload to an opened model, as Open file would have opened the same
// JSON — or the reason it was refused.
export async function loadFromModelLink(payload: string): Promise<LoadResult> {
  const decoded = await decodeModelLink(payload);
  if (!decoded.ok) return { error: decoded.error };
  let json: unknown;
  try {
    json = JSON.parse(decoded.text);
  } catch (e) {
    return { error: linkError(`it is not JSON (${(e as Error).message})`) };
  }
  const manifest = parseManifest(json);
  if (!manifest.ok) {
    return { error: linkError(`it is not a Cuboidy model (${manifest.message})`) };
  }
  return loadFromManifestText(decoded.text, manifest.value.name);
}

function linkError(reason: string): string {
  return `The model in this link could not be opened: ${reason}.`;
}

// RFC 4648 §5, no padding. Null for anything that is not exactly that.
function fromBase64Url(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) return null;
  const binary = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

// Raw-inflate `bytes`, stopping the moment the output passes `cap`: null
// then, and nothing past the cap is ever expanded. Throws when the data is
// not one complete raw DEFLATE stream.
async function inflateRawCapped(
  bytes: Uint8Array,
  cap: number,
): Promise<Uint8Array | null> {
  const reader = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'))
    .getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
