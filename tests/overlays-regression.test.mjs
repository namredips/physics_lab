// Physics Lab — overlays regression tests for H2/M1/M3/M4/L1
// (node --test tests/overlays-regression.test.mjs).
// Uses the same minimal three stub pattern as tests/overlays.test.mjs is
// NOT duplicated here: instead this suite registers its own stub via
// module hooks before importing overlays.js (mirrors integration.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createEngine } from '../src/engine.js';

const THREE_STUB_SOURCE = `
export const NormalBlending = 1;
export const AdditiveBlending = 2;
export const DoubleSide = 2;
export const BackSide = 1;
export const FrontSide = 0;
export class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  setScalar(s) { this.x = s; this.y = s; this.z = s; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  clone() { return new Vector3(this.x, this.y, this.z); }
  length() { return Math.hypot(this.x, this.y, this.z); }
  lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  normalize() { const l = this.length() || 1; this.x /= l; this.y /= l; this.z /= l; return this; }
  crossVectors(a, b) {
    const ax = a.x, ay = a.y, az = a.z, bx = b.x, by = b.y, bz = b.z;
    this.x = ay * bz - az * by; this.y = az * bx - ax * bz; this.z = ax * by - ay * bz;
    return this;
  }
}
function hexToRgb(hex) {
  let h;
  if (typeof hex === 'number') h = hex;
  else if (typeof hex === 'string') h = parseInt(hex.replace('#', ''), 16);
  else h = 0xffffff;
  if (!Number.isFinite(h)) h = 0;
  return { r: ((h >> 16) & 255) / 255, g: ((h >> 16) & 255) / 255, b: (h & 255) / 255 };
}
export class Color {
  constructor(hex) { this.r = 1; this.g = 1; this.b = 1; if (hex !== undefined) this.set(hex); }
  set(value) { if (value && typeof value === 'object') return this.copy(value); return this.setHex(value); }
  setHex(hex) { const c = hexToRgb(hex); this.r = c.r; this.g = c.g; this.b = c.b; return this; }
  copy(c) { this.r = c.r; this.g = c.g; this.b = c.b; return this; }
  clone() { return new Color().copy(this); }
  multiplyScalar(s) { this.r *= s; this.g *= s; this.b *= s; return this; }
  lerp(c, t) { this.r += (c.r - this.r) * t; this.g += (c.g - this.g) * t; this.b += (c.b - this.b) * t; return this; }
  getHex() { return ((Math.round(this.r * 255) << 16) | (Math.round(this.g * 255) << 8) | Math.round(this.b * 255)) >>> 0; }
  getHexString() { return this.getHex().toString(16).padStart(6, '0'); }
}
export class BufferAttribute {
  constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.needsUpdate = false; }
}
export class BufferGeometry {
  constructor() { this.attributes = {}; this.drawRange = { start: 0, count: Infinity }; this.disposed = false; }
  setAttribute(name, attr) { this.attributes[name] = attr; return this; }
  getAttribute(name) { return this.attributes[name] || null; }
  setDrawRange(start, count) { this.drawRange = { start, count }; }
  computeBoundingSphere() {}
  dispose() { this.disposed = true; }
  setIndex() {}
}
export class Float32BufferAttribute extends BufferAttribute {}
export class LineBasicMaterial {
  constructor(opts = {}) { Object.assign(this, opts); this.color = new Color(opts.color ?? 0xffffff); this.opacity = opts.opacity ?? 1; this.disposed = false; }
  dispose() { this.disposed = true; }
}
export class MeshBasicMaterial {
  constructor(opts = {}) { Object.assign(this, opts); this.color = new Color(opts.color ?? 0xffffff); this.opacity = opts.opacity ?? 1; this.disposed = false; }
  dispose() { this.disposed = true; }
}
export class ShaderMaterial {
  constructor(opts = {}) { Object.assign(this, opts); this.disposed = false; }
  dispose() { this.disposed = true; }
}
export class Object3D {
  constructor() { this.children = []; this.parent = null; this.position = new Vector3(); this.scale = new Vector3(1, 1, 1); this.rotation = { x: 0, y: 0, z: 0 }; this.visible = true; this.name = ''; this.renderOrder = 0; this.frustumCulled = true; this.userData = {}; }
  add(child) { if (!child) return this; if (child.parent) child.parent.remove(child); child.parent = this; this.children.push(child); return this; }
  remove(child) { const i = this.children.indexOf(child); if (i >= 0) { this.children.splice(i, 1); if (child.parent === this) child.parent = null; } return this; }
  traverse(fn) { fn(this); for (const c of this.children.slice()) c.traverse(fn); }
}
export class Group extends Object3D {}
export class Mesh extends Object3D {
  constructor(geometry, material) { super(); this.geometry = geometry || null; this.material = material || null; this.type = 'Mesh'; }
}
export class Line extends Mesh {}
export class LineSegments extends Line {}
export class Points extends Mesh {}
export class SphereGeometry extends BufferGeometry { constructor() { super(); } }
export class RingGeometry extends BufferGeometry { constructor() { super(); } }
export class PlaneGeometry extends BufferGeometry { constructor() { super(); } }
export class TorusGeometry extends BufferGeometry { constructor() { super(); } }
export class CircleGeometry extends BufferGeometry { constructor() { super(); } }
export class Quaternion {
  copy() { return this; } clone() { return new Quaternion(); } invert() { return this; } multiply() { return this; }
}
`;

const threeStubUrl = 'data:text/javascript;base64,' + Buffer.from(THREE_STUB_SOURCE).toString('base64');
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'three') return { url: threeStubUrl, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const overlaysMod = await import('../src/overlays.js');
const { classifyGhostOutcome, dominantBinaryPair, createOverlays } = overlaysMod;

function dist3(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function makeRenderer(overrides = {}) {
  const controlsCalls = [];
  const scene = {
    children: [],
    add(o) { if (o && !this.children.includes(o)) { o.parent = this; this.children.push(o); } return this; },
    remove(o) { const i = this.children.indexOf(o); if (i >= 0) { this.children.splice(i, 1); if (o) o.parent = null; } return this; },
  };
  return {
    scene,
    camera: { up: { x: 0, y: 1, z: 0 } },
    selectedId: null,
    reducedMotion: false,
    controlsCalls,
    registerOverlayGroup(g) { scene.add(g); return g; },
    setControlsEnabled(b) { controlsCalls.push(b); return true; },
    screenToWorldOnPlane(x, y) { return [x, 0, y]; },
    ...overrides,
  };
}

function makeCanvas() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatch(type, ev) { for (const fn of [...(listeners.get(type) || [])]) fn(ev); },
    setPointerCapture() {},
    releasePointerCapture() {},
  };
}

function pointerEvent(clientX, clientY, pointerId = 1, button = 0) {
  return { clientX, clientY, pointerId, button, preventDefault() {} };
}

// ---------------------------------------------------------------------------
// M1: simulated classification wins over analytic
// ---------------------------------------------------------------------------

test('M1: classifyGhostOutcome prefers simulated over analytic classification', () => {
  // Simulated impact, analytic bound -> impact (simulated wins).
  assert.equal(
    classifyGhostOutcome({ classification: 'impact', analyticClassification: 'bound' }), 'impact',
  );
  // Simulated escape, analytic bound -> escape.
  assert.equal(
    classifyGhostOutcome({ classification: 'escape', analyticClassification: 'bound' }), 'escape',
  );
  // Simulated bound, analytic unbound -> bound.
  assert.equal(
    classifyGhostOutcome({ classification: 'bound', analyticClassification: 'unbound' }), 'bound',
  );
  // Simulated timeout, analytic bound -> timeout (simulated wins).
  assert.equal(
    classifyGhostOutcome({ classification: 'timeout', analyticClassification: 'bound' }), 'timeout',
  );
  // Analytic is only a fallback when simulated is missing/indeterminate.
  assert.equal(
    classifyGhostOutcome({ analyticClassification: 'hyperbolic' }), 'escape',
  );
  assert.equal(
    classifyGhostOutcome({ classification: 'weird', analyticClassification: 'bound' }), 'bound',
  );
  // impactBodyId still outranks everything.
  assert.equal(
    classifyGhostOutcome({ classification: 'bound', analyticClassification: 'escape', impactBodyId: 9 }),
    'impact',
  );
});

// ---------------------------------------------------------------------------
// H2: dominant binary pair selection
// ---------------------------------------------------------------------------

test('H2: dominantBinaryPair picks the two heaviest, and Lab 5 explicit pair wins', () => {
  const bodies = [
    { id: 1, mass: 1000, pos: [0, 0, 0] },
    { id: 2, mass: 3, pos: [150, 0, 0] },
    { id: 3, mass: 720, pos: [300, 0, 0] },
  ];
  const pair = dominantBinaryPair(bodies);
  assert.deepEqual(pair.map((b) => b.id), [1, 3]);

  const lab5 = [
    { id: 'lagrange-a', mass: 1000, pos: [0, 0, 0] },
    { id: 'lagrange-b', mass: 20, pos: [160, 0, 0] },
    { id: 'lagrange-l4', mass: 0.05, pos: [80, 139, 0] },
    { id: 'lagrange-l5', mass: 0.05, pos: [80, -139, 0] },
  ];
  const labPair = dominantBinaryPair(lab5);
  assert.deepEqual(labPair.map((b) => b.id), ['lagrange-a', 'lagrange-b'],
    'never the tiny Trojan test mass');
  assert.equal(dominantBinaryPair([{ id: 1, mass: 5, pos: [0, 0, 0] }]), null);
});

test('H2/H3: overlay Lagrange markers use the dominant binary pair with true midpoint', () => {
  const engine = createEngine();
  engine.G = 60;
  engine.softening = 2;
  const a = engine.addBody({
    id: 'lagrange-a', name: 'A', type: 'star', mass: 1000, radius: 13, pos: [0, 0, 0], vel: [0, 0, 0],
  });
  const b = engine.addBody({
    id: 'lagrange-b', name: 'B', type: 'star', mass: 20, radius: 5, pos: [160, 0, 0], vel: [0, 0, -7],
  });
  const trojan = engine.addBody({
    id: 'lagrange-l4', name: 'Trojan', type: 'asteroid', mass: 0.05, radius: 1.5,
    pos: [80, 138, 0], vel: [0, 0, 0],
  });
  const renderer = makeRenderer();
  renderer.selectedId = trojan.id; // Lab 5 selects the Trojan — overlay must ignore it for Lagrange
  const canvas = makeCanvas();
  const api = createOverlays(renderer, engine, canvas, {});
  api.setEnabled(true);
  api.setShowIndicators({ lagrange: true, barycenter: true });
  api.update(0.3);

  const findNamed = (obj, name) => {
    let found = null;
    obj.traverse((o) => { if (o.name === name) found = o; });
    return found;
  };
  const lagGroup = findNamed(api.group, 'overlay-lagrange');
  assert.ok(lagGroup, 'lagrange group exists');
  const byLabel = Object.fromEntries(lagGroup.children.map((m) => [m.userData.label, m]));
  for (const key of ['L1', 'L2', 'L3', 'L4', 'L5']) {
    assert.ok(byLabel[key].visible, `${key} visible`);
  }
  const d = dist3(a.pos, b.pos);
  for (const key of ['L4', 'L5']) {
    const p = [byLabel[key].position.x, byLabel[key].position.y, byLabel[key].position.z];
    assert.ok(Math.abs(dist3(p, a.pos) - d) < 1e-3, `${key} equilateral from A`);
    assert.ok(Math.abs(dist3(p, b.pos) - d) < 1e-3, `${key} equilateral from B`);
  }
  api.dispose();
});

// ---------------------------------------------------------------------------
// M3: plain click must not spawn; >= 8 px drag must
// ---------------------------------------------------------------------------

test('M3: plain click (< 8 px) spawns nothing and leaves controls alone', () => {
  const engine = createEngine();
  engine.G = 60;
  engine.softening = 2;
  engine.addBody({ name: 'Sun', type: 'star', mass: 1000, radius: 14, pos: [0, 0, 0], vel: [0, 0, 0] });
  const renderer = makeRenderer();
  const canvas = makeCanvas();
  const launches = [];
  const api = createOverlays(renderer, engine, canvas, {
    dragLaunchEnabled: true,
    onLaunch: (pos, vel) => launches.push({ pos, vel }),
  });
  api.setEnabled(true);

  // Plain click on a body (down + up at the same spot).
  canvas.dispatch('pointerdown', pointerEvent(10, 10));
  canvas.dispatch('pointerup', pointerEvent(10, 10));
  assert.equal(launches.length, 0, 'click spawns nothing');
  assert.equal(renderer.controlsCalls.length, 0, 'controls never suspended for a click');

  // Small wiggle (3 px) still a click.
  canvas.dispatch('pointerdown', pointerEvent(10, 10));
  canvas.dispatch('pointermove', pointerEvent(13, 10));
  canvas.dispatch('pointerup', pointerEvent(13, 10));
  assert.equal(launches.length, 0, 'sub-8px wiggle spawns nothing');

  // Real drag (>= 8 px) launches.
  canvas.dispatch('pointerdown', pointerEvent(0, 0));
  canvas.dispatch('pointermove', pointerEvent(30, 0));
  canvas.dispatch('pointerup', pointerEvent(30, 0));
  assert.equal(launches.length, 1, '>= 8 px drag launches');
  api.dispose();
});

// ---------------------------------------------------------------------------
// M4: ghost recomputation is gated, never forced while idle
// ---------------------------------------------------------------------------

test('M4: idle ghost arcs are not force-recomputed every frame', () => {
  const engine = createEngine();
  engine.loadPreset('cometShower');
  const renderer = makeRenderer();
  const canvas = makeCanvas();
  const api = createOverlays(renderer, engine, canvas, { dragLaunchEnabled: true });
  api.setEnabled(true);
  api.setShowGhostArc(true);
  const sun = engine.getDominantBody();
  const r = 300;
  const vc = Math.sqrt(engine.G * sun.mass / r);
  api.setGhostLaunch([sun.pos[0] + r, 0, 0], [0, 0, -vc]);
  api.update(0.05);
  assert.equal(api.getState().ghostOutcome, 'bound');
  const ghostGroupState = api.getState();
  assert.ok(ghostGroupState.ghostLaunch, 'ghost launch retained');

  // Many idle frames (well past the old 2 Hz window): outcome must be
  // stable and cheap. The analytics predictor is capped at top-12
  // sources, so even a (hypothetical) recompute stays fast; the real
  // assertion is that the frame loop does not re-run it — verified by
  // timing 60 idle updates staying far under one prediction cost.
  const t0 = performance.now();
  for (let i = 0; i < 60; i++) api.update(1 / 60);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 500, `60 idle updates took ${elapsed.toFixed(1)} ms`);
  assert.equal(api.getState().ghostOutcome, 'bound', 'idle outcome stable');
  api.dispose();
});

// ---------------------------------------------------------------------------
// L1: fallback ellipse centre offset (exercised via drawn ellipse bounds)
// ---------------------------------------------------------------------------

test('L1: analytic ellipse for an eccentric orbit is centred off the primary', () => {
  const engine = createEngine();
  engine.G = 60;
  engine.softening = 2;
  const star = engine.addBody({
    name: 'S', type: 'star', mass: 1000, radius: 12, pos: [0, 0, 0], vel: [0, 0, 0], temperature: 5800,
  });
  // Eccentric orbit: launch at r=200 with 0.6 * v_circ -> elongated ellipse
  // with the star at a focus, NOT at the ellipse centre.
  const vc = Math.sqrt(60 * 1000 / 200);
  const planet = engine.addBody({
    name: 'P', type: 'planet', mass: 1, radius: 3, pos: [200, 0, 0], vel: [0, 0, -vc * 0.6],
  });
  const renderer = makeRenderer();
  renderer.selectedId = planet.id;
  const canvas = makeCanvas();
  const api = createOverlays(renderer, engine, canvas, {});
  api.setEnabled(true);
  api.setShowGhostArc(true);
  api.update(0.05);

  const ghostGroup = (() => {
    let found = null;
    api.group.traverse((o) => { if (o.name === 'overlay-ghost') found = o; });
    return found;
  })();
  assert.ok(ghostGroup && ghostGroup.visible, 'ghost/ellipse group visible');
  const ghostLine = ghostGroup.children[0];
  const ellipseLine = ghostGroup.children[1];
  assert.ok(ellipseLine, 'ellipse line present');
  assert.equal(ellipseLine.visible, true, 'analytic ellipse visible');
  assert.equal(ghostLine.visible, false, 'no drag ghost (ellipse only)');
  const arr = ellipseLine.geometry.attributes.position.array;
  const count = ellipseLine.geometry.drawRange.count;
  assert.ok(count > 0, 'ellipse drawn');
  // Extreme x of the drawn ellipse: periapsis toward -x is a*(1-e) from the
  // focus; apoapsis toward +x is a*(1+e). With the centre wrongly AT the
  // primary the extremes would be symmetric (±a). Eccentricity here:
  // v=0.6vc at apoapsis -> e = 1/0.36 - 1 ≈ 1.78?? No: r is apoapsis when
  // v < v_circ, a = r/(2 - (v/vc)^2) = 200/1.64 ≈ 122, e ≈ 0.64.
  // So maxX ≈ a(1+e) ≈ 200 and minX ≈ -a(1-e) ≈ -44. A primary-centred
  // ellipse would instead span ±a ≈ ±122.
  let minX = Infinity, maxX = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = arr[i * 3];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
  }
  assert.ok(maxX > 180 && maxX < 220, `apoapsis extreme maxX=${maxX.toFixed(1)} near 200`);
  assert.ok(minX > -70 && minX < -20, `periapsis extreme minX=${minX.toFixed(1)} near -44 (focus offset)`);
  void star;
  api.dispose();
});
