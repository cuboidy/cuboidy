// The reel, kept apart from models.ts so the page can list it without
// pulling @cuboidy/core into the first chunk.

export interface ShowcaseEntry {
  dir: string;
  clip: string;
  // A model that holds another on one of its published sockets.
  holds?: { socket: string; dir: string };
}

// Order is the reel's order. Each is shown with the clip that best says what
// it is; sword has none of its own and appears in the knight's hand.
export const SHOWCASE: readonly ShowcaseEntry[] = [
  { dir: 'knight', clip: 'walk', holds: { socket: 'weapon', dir: 'sword' } },
  { dir: 'owl', clip: 'launch' },
  { dir: 'fox', clip: 'trot' },
  { dir: 'windmill', clip: 'turning' },
  { dir: 'koi', clip: 'swim' },
  { dir: 'herbalist', clip: 'walk' },
  { dir: 'submersible', clip: 'hover' },
];
