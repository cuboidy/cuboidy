import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The landing page is plain TypeScript + CSS; no framework plugin. `base: './'`
// for the same reason as the apps: the built site works wherever it is served
// from, including `vite preview` on localhost.
//
// The hero draws the sample models straight out of the repository's
// `models/` directory, which sits above the npm workspace root that Vite
// would otherwise confine the dev server to.
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

export default defineConfig({
  base: './',
  server: { fs: { allow: [repoRoot] } },
});
