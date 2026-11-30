import '@fontsource/ibm-plex-sans/300.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@cuboidy/ui/tokens.css';
import './style.css';
import type { LoadedModel } from './models.js';
import { SHOWCASE } from './showcase.js';
import type { Phase, Stage } from './stage.js';

const $ = <T extends Element>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (el === null) throw new Error(`missing ${sel}`);
  return el;
};

const canvas = $<HTMLCanvasElement>('.stage');
const reel = $<HTMLElement>('[data-reel]');
const indexEl = $<HTMLElement>('[data-index]');
const nameEl = $<HTMLElement>('[data-name]');
const progressEl = $<HTMLElement>('[data-progress]');
const phases = Array.from(document.querySelectorAll<HTMLElement>('[data-phase]'));
const stat = (k: string): HTMLElement => $<HTMLElement>(`[data-stat="${k}"]`);

const pad = (n: number): string => String(n).padStart(2, '0');
const fmt = new Intl.NumberFormat('en-US');

const buttons = SHOWCASE.map((entry, i) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = entry.dir;
  b.addEventListener('click', () => stage?.show(i));
  reel.append(b);
  return b;
});

const onModel = (index: number, m: LoadedModel): void => {
  indexEl.textContent = `${pad(index + 1)} / ${pad(SHOWCASE.length)}`;
  nameEl.textContent = m.manifest.name;
  stat('parts').textContent = fmt.format(m.stats.parts);
  stat('voxels').textContent = fmt.format(m.stats.voxels);
  stat('files').textContent = fmt.format(m.stats.files);
  stat('clip').textContent =
    m.clip === undefined ? 'rest' : `${m.clipName} · ${m.clip.duration}s`;
  buttons.forEach((b, i) => b.setAttribute('aria-current', String(i === index)));
  nameEl.classList.remove('swap');
  void nameEl.offsetWidth;
  nameEl.classList.add('swap');
};

const onPhase = (phase: Phase): void => {
  const order: Phase[] = ['parts', 'rig', 'clip'];
  const at = phase === 'out' ? 3 : order.indexOf(phase);
  phases.forEach((el, i) => {
    el.dataset.state = i < at ? 'done' : i === at ? 'active' : 'idle';
  });
};

const onProgress = (t: number): void => {
  progressEl.style.transform = `scaleX(${t})`;
};

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// The copy and the links paint first; three.js and the renderer follow in
// their own chunk.
let stage: Stage | null = null;
document.documentElement.classList.add('ready');
import('./stage.js')
  .then(({ createStage }) => {
    stage = createStage(canvas, { onModel, onPhase, onProgress }, reduced);
  })
  .catch((e: unknown) => {
    // No WebGL: the copy and the links are the page; the stage just is not.
    console.error('cuboidy hero:', e);
    document.documentElement.classList.add('no-stage');
  });
