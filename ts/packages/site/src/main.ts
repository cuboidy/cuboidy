import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@cuboidy/ui/tokens.css';
import './style.css';
import { SHOWCASE } from './showcase.js';
import type { Phase, Stage } from './stage.js';

const canvas = document.querySelector<HTMLCanvasElement>('.stage');
const reel = document.querySelector<HTMLElement>('[data-reel]');
const steps = Array.from(document.querySelectorAll<HTMLElement>('[data-phase]'));
if (canvas === null || reel === null) throw new Error('page markup is missing the stage');

let stage: Stage | null = null;

const buttons = SHOWCASE.map((entry, i) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = entry.dir;
  b.addEventListener('click', () => stage?.show(i));
  reel.append(b);
  return b;
});

const onModel = (index: number): void => {
  buttons.forEach((b, i) => b.setAttribute('aria-current', String(i === index)));
};

const onPhase = (phase: Phase): void => {
  for (const el of steps) {
    el.dataset.state = el.dataset.phase === phase ? 'active' : 'idle';
  }
};

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// The text paints first; three.js and the renderer follow in their own chunk.
document.documentElement.classList.add('ready');
import('./stage.js')
  .then(({ createStage }) => {
    stage = createStage(canvas, { onModel, onPhase }, reduced);
  })
  .catch((e: unknown) => {
    // No WebGL: the text and the links are the page; the stage just is not.
    console.error('cuboidy hero:', e);
    document.documentElement.classList.add('no-stage');
  });
