import { sampleAnimation, type Pose } from '@cuboidy/core';
import {
  addStudioLighting,
  buildModelObject,
  STUDIO_KEY,
  type ModelObject,
} from '@cuboidy/three';
import {
  ACESFilmicToneMapping,
  Box3,
  DirectionalLight,
  Mesh,
  PCFSoftShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  Scene,
  ShaderMaterial,
  ShadowMaterial,
  Sphere,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  type Object3D,
} from 'three';
import { loadModel, SHOWCASE, type LoadedModel } from './models.js';

// The hero: each sample model arrives as loose parts, is put together by its
// rig — parents first, children after — and then plays its clip, before it
// comes apart again and the next one arrives. Parts → rig → clip is the
// order the format itself is written in, so the reel doubles as the
// explanation of what a Cuboidy file holds.

export type Phase = 'parts' | 'rig' | 'clip' | 'out';

export interface StageCallbacks {
  onModel(index: number, model: LoadedModel): void;
  onPhase(phase: Phase): void;
  // 0..1 through the current model's time on stage.
  onProgress(t: number): void;
}

export interface Stage {
  show(index: number): void;
  destroy(): void;
}

// Seconds.
const T_PARTS = 1.1;
const T_RIG = 1.6;
const T_CLIP = 7.5;
const T_OUT = 0.75;
const T_CLIP_REDUCED = 12;

const FOV = 32;

interface PartFx {
  pivot: Object3D;
  scaled: Object3D;
  depth: number;
  dir: Vector3;
  dist: number;
  axis: Vector3;
  angle: number;
  // 0..1, spreads the arrival of siblings.
  jitter: number;
}

interface Shown {
  index: number;
  data: LoadedModel;
  model: ModelObject;
  guests: ModelObject[];
  fx: PartFx[];
  maxDepth: number;
  center: Vector3;
  radius: number;
  floorY: number;
}

export function createStage(
  canvas: HTMLCanvasElement,
  cb: StageCallbacks,
  reducedMotion: boolean,
): Stage {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;

  const scene = new Scene();
  const teardownLighting = addStudioLighting(scene, renderer);
  const key = scene.children.find(
    (o): o is DirectionalLight =>
      o instanceof DirectionalLight && o.intensity === STUDIO_KEY.intensity,
  );
  const keyDir = new Vector3(...STUDIO_KEY.position).normalize();
  if (key !== undefined) {
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    scene.add(key.target);
  }

  const camera = new PerspectiveCamera(FOV, 1, 0.1, 2000);

  // ── Floor: a voxel-unit grid that fades out, a pool of accent light under
  // the model, and the ring that goes out when the rig locks. ─────────────
  const floorMat = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uCenter: { value: new Vector3() },
      uRadius: { value: 40 },
      uRing: { value: 0 },
      uRingAlpha: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uCenter;
      uniform float uRadius;
      uniform float uRing;
      uniform float uRingAlpha;
      varying vec3 vWorld;

      float grid(vec2 p) {
        vec2 g = abs(fract(p - 0.5) - 0.5) / fwidth(p);
        return 1.0 - min(min(g.x, g.y), 1.0);
      }

      void main() {
        vec2 xz = vWorld.xz;
        float d = length(xz - uCenter.xz);
        float fade = 1.0 - smoothstep(uRadius * 0.2, uRadius, d);
        float minor = grid(xz) * 0.10;
        float major = grid(xz / 8.0) * 0.32;
        float lines = max(minor, major) * fade;
        float pool = (1.0 - smoothstep(0.0, uRadius * 0.55, d)) * 0.16;
        float w = max(uRadius * 0.012, 0.35);
        float ring = exp(-pow((d - uRing) / w, 2.0)) * uRingAlpha;
        vec3 line = vec3(0.24, 0.27, 0.32);
        vec3 accent = vec3(0.514, 0.22, 0.925);
        vec3 col = mix(line, accent, clamp(pool * 4.0 + ring * 2.0, 0.0, 1.0));
        gl_FragColor = vec4(col, clamp(lines + pool + ring, 0.0, 1.0));
      }
    `,
  });
  const floor = new Mesh(new PlaneGeometry(1, 1), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.renderOrder = -1;
  scene.add(floor);

  const shadow = new Mesh(
    new PlaneGeometry(1, 1),
    new ShadowMaterial({ opacity: 0.45 }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.receiveShadow = true;
  scene.add(shadow);

  // ── Camera: orbits on its own, and a drag turns it. No zoom, so the page
  // still scrolls under a wheel. ───────────────────────────────────────────
  const view = {
    theta: 0.6,
    phi: 1.2,
    radius: 60,
    target: new Vector3(0, 10, 0),
    wantRadius: 60,
    wantTarget: new Vector3(0, 10, 0),
  };
  let dragging: { x: number; y: number; id: number } | null = null;
  let idleFor = 10;
  const onDown = (e: PointerEvent): void => {
    dragging = { x: e.clientX, y: e.clientY, id: e.pointerId };
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('dragging');
  };
  const onMove = (e: PointerEvent): void => {
    if (dragging === null || dragging.id !== e.pointerId) return;
    view.theta -= (e.clientX - dragging.x) * 0.008;
    view.phi = clamp(view.phi - (e.clientY - dragging.y) * 0.006, 0.55, 1.5);
    dragging.x = e.clientX;
    dragging.y = e.clientY;
    idleFor = 0;
  };
  const onUp = (e: PointerEvent): void => {
    if (dragging?.id !== e.pointerId) return;
    dragging = null;
    canvas.classList.remove('dragging');
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);

  let shown: Shown | null = null;
  let width = 1;
  let height = 1;
  const resize = (): void => {
    const r = canvas.getBoundingClientRect();
    width = Math.max(1, Math.round(r.width));
    height = Math.max(1, Math.round(r.height));
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    // Wide screens put the copy on the left, so the model's centre of frame
    // moves right; narrow ones stack the copy below, so it moves up.
    if (width >= 900) camera.setViewOffset(width, height, -width * 0.17, 0, width, height);
    else camera.setViewOffset(width, height, 0, height * 0.17, width, height);
    camera.updateProjectionMatrix();
    if (shown !== null) view.wantRadius = fitDistance(shown.radius);
  };

  // Far enough that the bounding sphere fits the NARROWER of the two fields
  // of view, so a portrait phone does not cut the knight's sword off; and on
  // a narrow screen, into the top half, above the copy.
  const fitDistance = (radius: number): number => {
    const v = ((FOV / 2) * Math.PI) / 180;
    const h = Math.atan(Math.tan(v) * camera.aspect);
    const half = Math.min(v, h);
    return (radius / Math.sin(half)) * 1.3;
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  // ── The reel. ─────────────────────────────────────────────────────────
  let phase: Phase = 'parts';
  let t = 0;
  let clipTime = 0;
  let queued: number | null = null;
  let loading = false;
  let first = true;
  let ring = 0;
  const tClip = reducedMotion ? T_CLIP_REDUCED : T_CLIP;
  const total = reducedMotion ? tClip : T_PARTS + T_RIG + tClip + T_OUT;

  // Leave the way every model leaves: come apart first.
  const jumpToOut = (): void => {
    const tOutStart = reducedMotion ? total : T_PARTS + T_RIG + tClip;
    if (t < tOutStart) t = tOutStart;
  };

  const setPhase = (p: Phase): void => {
    if (p === phase) return;
    phase = p;
    cb.onPhase(p);
  };

  const mount = async (index: number): Promise<void> => {
    loading = true;
    const entry = SHOWCASE[index]!;
    const data = await loadModel(entry.dir, entry.clip);
    const guestData =
      entry.holds !== undefined ? await loadModel(entry.holds.dir) : undefined;
    if (destroyed) return;

    if (shown !== null) unmount(shown);

    const model = buildModelObject(data);
    const guests: ModelObject[] = [];
    if (guestData !== undefined && entry.holds !== undefined) {
      const guest = buildModelObject(guestData);
      if (model.attach(entry.holds.socket, guest.object) !== null) guests.push(guest);
      else guest.dispose();
    }
    model.setPose(null);
    scene.add(model.object);
    model.object.updateMatrixWorld(true);

    // Framed on everything the clip does, not only the rest pose: the owl's
    // launch leaves the frame otherwise.
    const box = new Box3().setFromObject(model.object);
    const floorY = box.min.y;
    if (data.clip !== undefined) {
      const steps = 12;
      for (let i = 0; i < steps; i++) {
        model.setPose(sampleAnimation(data.clip, (data.clip.duration * i) / steps));
        model.object.updateMatrixWorld(true);
        box.union(new Box3().setFromObject(model.object));
      }
      model.setPose(null);
      model.object.updateMatrixWorld(true);
    }
    const sphere = box.getBoundingSphere(new Sphere());
    const center = sphere.center.clone();
    const radius = Math.max(sphere.radius, 4);

    for (const m of [model, ...guests]) {
      m.object.traverse((o) => {
        if (o instanceof Mesh) o.castShadow = true;
      });
    }

    const { fx, maxDepth } = choreograph(model, radius, data.dir);
    shown = { index, data, model, guests, fx, maxDepth, center, radius, floorY };

    view.wantTarget.copy(center);
    view.wantRadius = fitDistance(radius);
    if (first) {
      // The first model is framed where it stands; later ones glide.
      view.radius = view.wantRadius;
      view.target.copy(center);
      first = false;
    }

    const span = radius * 7;
    floor.position.set(center.x, floorY, center.z);
    floor.scale.set(span, span, 1);
    floorMat.uniforms.uCenter!.value.set(center.x, floorY, center.z);
    floorMat.uniforms.uRadius!.value = radius * 3.2;
    shadow.position.set(center.x, floorY + 0.01, center.z);
    shadow.scale.set(span, span, 1);

    if (key !== undefined) {
      key.target.position.copy(center);
      key.position.copy(center).addScaledVector(keyDir, radius * 4);
      const cam = key.shadow.camera;
      cam.left = -radius * 1.4;
      cam.right = radius * 1.4;
      cam.top = radius * 1.4;
      cam.bottom = -radius * 1.4;
      cam.near = radius * 0.5;
      cam.far = radius * 8;
      cam.updateProjectionMatrix();
    }

    t = 0;
    clipTime = 0;
    phase = reducedMotion ? 'clip' : 'parts';
    cb.onModel(index, data);
    cb.onPhase(phase);
    loading = false;
    // Picked while this one was still loading: let it arrive, then leave.
    if (queued !== null && queued !== index) jumpToOut();
    else queued = null;

    // The next one downloads while this one plays.
    const next = SHOWCASE[(index + 1) % SHOWCASE.length]!;
    void loadModel(next.dir, next.clip);
    if (next.holds !== undefined) void loadModel(next.holds.dir);
  };

  const unmount = (s: Shown): void => {
    for (const g of s.guests) g.dispose();
    s.model.dispose();
  };

  const advance = (index: number): void => {
    if (loading) {
      queued = index;
      return;
    }
    void mount(index).catch((e: unknown) => {
      loading = false;
      console.error('cuboidy hero:', e);
    });
  };

  // ── Per-frame. ────────────────────────────────────────────────────────
  const q = new Quaternion();
  const poseAt = (s: Shown): ReadonlyMap<string, Pose> | null =>
    s.data.clip === undefined ? null : sampleAnimation(s.data.clip, clipTime);

  const pose = (s: Shown, dt: number): void => {
    const tParts = reducedMotion ? 0 : T_PARTS;
    const tRig = reducedMotion ? 0 : T_RIG;
    const tOutStart = tParts + tRig + tClip;

    if (t < tParts) {
      setPhase('parts');
      s.model.setPose(null);
      const drift = 1.25 - 0.25 * easeOutCubic(t / tParts);
      for (const p of s.fx) {
        const appear = easeOutCubic(clamp((t - p.jitter * 0.45) / 0.55, 0, 1));
        explode(p, drift, appear, t);
      }
      return;
    }
    if (t < tParts + tRig) {
      setPhase('rig');
      s.model.setPose(null);
      const tt = t - tParts;
      const step = (tRig - 0.75) / Math.max(1, s.maxDepth + 0.6);
      for (const p of s.fx) {
        const k = clamp((tt - (p.depth + p.jitter * 0.6) * step) / 0.75, 0, 1);
        explode(p, 1 - easeOutBack(k), 1, t);
      }
      return;
    }
    if (t < tOutStart) {
      if (phase === 'rig') ring = 0.0001;
      setPhase('clip');
      clipTime += dt;
      s.model.setPose(poseAt(s));
      return;
    }
    setPhase('out');
    s.model.setPose(poseAt(s));
    const k = clamp((t - tOutStart) / T_OUT, 0, 1);
    for (const p of s.fx) {
      const shrink = 1 - easeInCubic(clamp((k - p.jitter * 0.25) / 0.75, 0, 1));
      explode(p, easeInCubic(k) * 1.6, shrink, t);
    }
  };

  const explode = (p: PartFx, e: number, scale: number, time: number): void => {
    if (e !== 0) {
      const wobble = Math.sin(time * 1.7 + p.jitter * 9) * 0.08 * Math.abs(e);
      p.pivot.position.addScaledVector(p.dir, p.dist * (e + wobble));
      q.setFromAxisAngle(p.axis, p.angle * clamp(e, -0.4, 1.6));
      p.pivot.quaternion.multiply(q);
    }
    if (scale !== 1) p.scaled.scale.multiplyScalar(Math.max(scale, 0.0001));
  };

  let last = performance.now();
  let raf = 0;
  let running = false;
  let destroyed = false;

  const frame = (now: number): void => {
    raf = requestAnimationFrame(frame);
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    idleFor += dt;

    if (shown !== null) {
      t += dt;
      pose(shown, dt);
      cb.onProgress(clamp(t / total, 0, 1));
      if (t >= total && !loading) {
        const next = queued ?? (shown.index + 1) % SHOWCASE.length;
        queued = null;
        advance(next);
      }
    }

    // The shockwave when the rig locks.
    if (ring > 0 && shown !== null) {
      ring += dt / 0.9;
      const k = clamp(ring, 0, 1);
      floorMat.uniforms.uRing!.value = shown.radius * (0.3 + 2.4 * easeOutCubic(k));
      floorMat.uniforms.uRingAlpha!.value = 0.55 * (1 - k);
      if (ring >= 1) ring = 0;
    }

    if (!reducedMotion && dragging === null && idleFor > 1.5) view.theta += dt * 0.12;
    const ease = 1 - Math.exp(-dt * 3);
    view.radius += (view.wantRadius - view.radius) * ease;
    view.target.lerp(view.wantTarget, ease);
    camera.position.set(
      view.target.x + view.radius * Math.sin(view.phi) * Math.sin(view.theta),
      view.target.y + view.radius * Math.cos(view.phi),
      view.target.z + view.radius * Math.sin(view.phi) * Math.cos(view.theta),
    );
    camera.lookAt(view.target);

    if (shown !== null) {
      shown.model.sortTranslucent(camera);
      for (const g of shown.guests) g.sortTranslucent(camera);
    }
    renderer.render(scene, camera);
  };

  const start = (): void => {
    if (running || destroyed) return;
    running = true;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  };
  const stop = (): void => {
    running = false;
    cancelAnimationFrame(raf);
  };

  // Draw only while the hero is on screen and the tab is visible.
  let onScreen = true;
  const io = new IntersectionObserver(([e]) => {
    onScreen = e?.isIntersecting ?? true;
    sync();
  });
  io.observe(canvas);
  const sync = (): void => {
    if (onScreen && document.visibilityState === 'visible') start();
    else stop();
  };
  document.addEventListener('visibilitychange', sync);

  advance(0);
  sync();

  return {
    show(index: number): void {
      if (shown?.index === index && phase !== 'out') return;
      if (loading) {
        queued = index;
        return;
      }
      queued = index;
      jumpToOut();
    },
    destroy(): void {
      destroyed = true;
      stop();
      io.disconnect();
      ro.disconnect();
      document.removeEventListener('visibilitychange', sync);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      if (shown !== null) unmount(shown);
      teardownLighting();
      floor.geometry.dispose();
      floorMat.dispose();
      shadow.geometry.dispose();
      renderer.dispose();
    },
  };
}

// Where each part waits before the rig claims it. Deterministic per model, so
// the knight comes apart the same way every time it is shown.
function choreograph(
  model: ModelObject,
  radius: number,
  seed: string,
): { fx: PartFx[]; maxDepth: number } {
  const rand = mulberry32(hash(seed));
  const fx: PartFx[] = [];
  let maxDepth = 0;
  const pivots = new Set<Object3D>(model.partObjects.values());

  for (const pivot of model.partObjects.values()) {
    let depth = 0;
    for (let o = pivot.parent; o !== null && o !== model.object; o = o.parent) {
      if (pivots.has(o)) depth++;
    }
    maxDepth = Math.max(maxDepth, depth);

    const random = randomUnit(rand);
    const rest = pivot.position.clone();
    const dir =
      rest.lengthSq() < 0.25
        ? random
        : rest.normalize().addScaledVector(random, 0.7).normalize();
    // Parts nest, so a child's push adds to its parent's: deeper parts get a
    // shorter one of their own.
    const reach = depth === 0 ? 0.3 : 0.6 / (1 + depth * 0.35);
    const scaled = pivot.children[0];
    if (scaled === undefined) continue;
    fx.push({
      pivot,
      scaled,
      depth,
      dir,
      dist: radius * reach * (0.75 + rand() * 0.5),
      axis: randomUnit(rand),
      angle: (0.5 + rand() * 0.8) * (rand() < 0.5 ? -1 : 1),
      jitter: rand(),
    });
  }
  return { fx, maxDepth };
}

function randomUnit(rand: () => number): Vector3 {
  const z = rand() * 2 - 1;
  const a = rand() * Math.PI * 2;
  const r = Math.sqrt(1 - z * z);
  return new Vector3(r * Math.cos(a), z, r * Math.sin(a));
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function mulberry32(a: number): () => number {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
const easeOutCubic = (k: number): number => 1 - (1 - k) ** 3;
const easeInCubic = (k: number): number => k ** 3;
function easeOutBack(k: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * (k - 1) ** 3 + c1 * (k - 1) ** 2;
}
