// Puts the editor and the workspace under the landing page's build, so one
// directory is the whole of cuboidy.com:
//
//   site/dist/            <- this package's `vite build`
//   site/dist/editor/     <- editor/dist
//   site/dist/workspace/  <- workspace/dist
//
// Each app must already be built. A missing one is an error rather than a
// skipped directory: a deploy that silently drops /editor/ would replace a
// working page with a 404.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = dirname(dirname(fileURLToPath(import.meta.url)));
const out = join(site, 'dist');
const apps = ['editor', 'workspace'];

if (!existsSync(join(out, 'index.html'))) {
  console.error('site: dist/index.html missing, run `npm run build -w @cuboidy/site` first');
  process.exit(1);
}

for (const app of apps) {
  const from = join(site, '..', app, 'dist');
  if (!existsSync(join(from, 'index.html'))) {
    console.error(`site: ${app}/dist/index.html missing, build @cuboidy/${app} first`);
    process.exit(1);
  }
  const to = join(out, app);
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
  console.log(`site: ${app}/dist -> dist/${app}`);
}
