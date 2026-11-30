import { defineConfig } from 'vite';

// The landing page is plain HTML + CSS; no framework plugin. `base: './'` for
// the same reason as the apps: the built site works wherever it is served
// from, including `vite preview` on localhost.
export default defineConfig({
  base: './',
});
