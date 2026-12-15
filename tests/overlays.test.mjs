// Physics Lab — overlay controller tests (node --test tests/).
// Runs without a browser or a WebGL context: a lightweight Three.js stub is
// registered as the "three" module via node:module registerHooks, then the
// real overlays module is imported and exercised against the real engine.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createEngine } from '../src/engine.js';

// ---------------------------------------------------------------------------
// Lightweight Three.js stub (only the surface overlays.js touches)
// ---------------------------------------------------------------------------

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
    this.x = ay * bz - az * by; this.y = az * bx - ax * bz; this.z = ax * by - ay * bx;
    return this;
  }
}

function hexToRgb(hex) {
  let h;
  if (typeof hex === 'number') h = hex;
  else if (typeof hex === 'string') h = parseInt(hex.replace('#', ''), 16);
  else h = 0xffffff;
  if (!Number.isFinite(h)) h = 0;
  return { r: ((h >> 16) & 255) / 255, g: ((h >> 8) & 255) / 255, b: (h & 255) / 255 };
}

export class Color {
  constructor(hex) {
    this.r = 1; this.g = 1; this.b = 1;
    if (hex !== undefined) this.set(hex);
  }
  set(value) {
    if (value && typeof value === 'object') return this.copy(value);
    return this.setHex(value);
  }
  setHex(hex) { const c = hexToRgb(hex); this.r = c.r; this.g = c.g; this.b = c.b; return this; }
  copy(c) { this.r = c.r; this.g = c.g; this.b = c.b; return this; }
  clone() { return new Color().copy(this); }
  multiplyScalar(s) { this.r *= s; this.g *= s; this.b *= s; return this; }
  lerp(c, t) {
    this.r += (c.r - this.r) * t; this.g += (c.g - this.g) * t; this.b += (c.b - this.b) * t;
    return this;
  }
}

class Material {
  constructor(params = {}) {
    const p = params || {};
    this.transparent = false; this.opacity = 1; this.depthWrite = true;
    this.wireframe = false; this.depthTest = true; this.vertexColors = false;
    this.side = 0; this.blending = 1;
    for (const k of ['transparent', 'opacity', 'depthWrite', 'wireframe', 'depthTest', 'vertexColors', 'side', 'blending']) {
      if (p[k] !== undefined) this[k] = p[k];
    }
    this.color = p.color instanceof Color ? p.color : new Color(p.color != null ? p.color : 0xffffff);
    this.disposed = false;
  }
  dispose() { this.disposed = true; }
}
export class LineBasicMaterial extends Material {}
export class MeshBasicMaterial extends Material {}

export class BufferAttribute {
  constructor(array, itemSize) {
    this.array = array; this.itemSize = itemSize;
    this.count = Math.floor(array.length / itemSize);
    this.needsUpdate = false;
  }
  setXYZ(i, x, y, z) { this.array[i * 3] = x; this.array[i * 3 + 1] = y; this.array[i * 3 + 2] = z; }
  setX(i, x) { this.array[i * 3] = x; }
  setY(i, y) { this.array[i * 3 + 1] = y; }
  setZ(i, z) { this.array[i * 3 + 2] = z; }
}

export class BufferGeometry {
  constructor() {
    this.attributes = {}; this.index = null;
    this.drawRange = { start: 0, count: Infinity };
    this.disposed = false;
  }
  setAttribute(name, attr) { this.attributes[name] = attr; return this; }
  setIndex(index) { this.index = index; return this; }
  setDrawRange(start, count) { this.drawRange = { start, count }; return this; }
  computeBoundingSphere() {}
  dispose() { this.disposed = true; }
}
export class SphereGeometry extends BufferGeometry { constructor(...args) { super(); this.args = args; } }
export class TorusGeometry extends BufferGeometry { constructor(...args) { super(); this.args = args; } }
export class PlaneGeometry extends BufferGeometry { constructor(...args) { super(); this.args = args; } }
export class RingGeometry extends BufferGeometry { constructor(...args) { super(); this.args = args; } }

class Object3D {
  constructor() {
    this.children = []; this.parent = null;
    this.position = new Vector3(); this.scale = new Vector3(1, 1, 1);
    this.rotation = { x: 0, y: 0, z: 0 };
    this.visible = true; this.name = ''; this.renderOrder = 0;
    this.userData = {}; this.geometry = null; this.material = null;
    this.frustumCulled = true;
  }
  add(child) {
    if (!child) return this;
    if (child.parent) child.parent.remove(child);
    child.parent = this; this.children.push(child);
    return this;
  }
  remove(child) {
    const i = this.children.indexOf(child);
    if (i >= 0) { this.children.splice(i, 1); if (child.parent === this) child.parent = null; }
    return this;
  }
  traverse(fn) {
    fn(this);
    for (const c of this.children.slice()) c.traverse(fn);
  }
}
export class Group extends Object3D {}
export class Mesh extends Object3D {
  constructor(geometry, material) { super(); this.geometry = geometry || null; this.material = material || null; }
}
export class Line extends Mesh {}
export class LineSegments extends Line {}
export class Points extends Mesh {}
`;

const threeStubUrl = 'data:text/javascript;base64,' + Buffer.from(THREE_STUB_SOURCE).toString('base64');

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'three') return { url: threeStubUrl, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const overlays = await import('../src/overlays.js');
const {
  createOverlays, COLORS, OVERLAY_DIM, RENDER_ORDER, MAX_ARROW_TARGETS, MAX_KEPLER_SAMPLES,
  dim, hexLuminance, withinBloomBudget, potentialVertexColor, arrowLength, unitVec,
  resolveArrowTargets, majorBodyIds, buildArrows, normalizePotential, sectorSignedArea,
  keplerStep, classifyGhostOutcome, ghostOutcomeColor, findApsides, writeAnnulusPositions,
  writeDashedRingPositions,
} = overlays;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function collect(root, predicate, out = []) {
  if (!root) return out;
  if (predicate(root)) out.push(root);
  for (const child of root.children || []) collect(child, predicate, out);
  return out;
}

function findNamed(root, name) {
  return collect(root, (o) => o.name === name)[0] || null;
}

function closeTo(actual, expected, tol, message) {
  assert.ok(Math.abs(actual - expected) <= tol, `${message || 'value'}: ${actual} vs ${expected} (±${tol})`);
}

function colorClose(actual, expected, message) {
  closeTo(actual.r, expected.r, 1e-9, `${message} r`);
  closeTo(actual.g, expected.g, 1e-9, `${message} g`);
  closeTo(actual.b, expected.b, 1e-9, `${message} b`);
}

function makeRenderer(overrides = {}) {
  const controlsCalls = [];
  const scene = {
    children: [],
    add(o) {
      if (o && !this.children.includes(o)) { o.parent = this; this.children.push(o); }
      return this;
    },
    remove(o) {
      const i = this.children.indexOf(o);
      if (i >= 0) { this.children.splice(i, 1); if (o) o.parent = null; }
      return this;
    },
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
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    dispatch(type, ev) {
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    },
    listenerCount(type) { return (listeners.get(type) || new Set()).size; },
    setPointerCapture() {},
    releasePointerCapture() {},
  };
}

function pointerEvent(clientX, clientY, pointerId = 1, button = 0) {
  return { clientX, clientY, pointerId, button, preventDefault() {} };
}

function makeSystem(overlayOpts = {}, rendererOverrides = {}) {
  const engine = createEngine();
  engine.G = 60;
  engine.softening = 2;
  const sun = engine.addBody({
    name: 'Sun', type: 'star', mass: 1000, radius: 14, pos: [0, 0, 0], vel: [0, 0, 0],
    temperature: 5800, color: 0xffb35c,
  });
  const planet = engine.addBody({
    name: 'P', type: 'planet', mass: 3, radius: 4, pos: [150, 0, 0], vel: [0, 0, -20],
    temperature: 288, color: 0x2a9d8f,
  });
  const renderer = makeRenderer(rendererOverrides);
  renderer.selectedId = planet.id;
  const canvas = makeCanvas();
  const api = createOverlays(renderer, engine, canvas, {
    potential: { nx: 9, nz: 9, height: 30, opacity: 0.35 },
    ...overlayOpts,
  });
  return { engine, sun, planet, renderer, canvas, overlays: api };
}

// ---------------------------------------------------------------------------
// Pure helper tests
// ---------------------------------------------------------------------------

test('palette discipline: dimmed overlay colours stay under the 0.82 bloom threshold', () => {
  assert.equal(OVERLAY_DIM, 0.72);
  assert.ok(hexLuminance(0xffffff) > 0.82, 'metric sanity: full white blooms');
  for (const [name, hex] of Object.entries(COLORS)) {
    assert.ok(withinBloomBudget(hex), `${name} (${hex}) must stay below 0.82 after dimming`);
    assert.ok(hexLuminance(hex) * OVERLAY_DIM < 0.82, `${name} dimmed luminance`);
  }
  // dim() scales each channel by OVERLAY_DIM.
  const d = dim(COLORS.velocity);
  closeTo(d.r, (0x2d / 255) * OVERLAY_DIM, 1e-9, 'dim r');
  closeTo(d.g, (0xd4 / 255) * OVERLAY_DIM, 1e-9, 'dim g');
  closeTo(d.b, (0xbf / 255) * OVERLAY_DIM, 1e-9, 'dim b');
});

test('arrowLength clamps to 4..120 and hides zero/non-finite vectors', () => {
  assert.equal(arrowLength(0, 2), 0);
  assert.equal(arrowLength(-1, 2), 0);
  assert.equal(arrowLength(NaN, 2), 0);
  assert.equal(arrowLength(Infinity, 2), 0);
  assert.equal(arrowLength(1, 2), 4, 'tiny vector clamps up to 4');
  assert.equal(arrowLength(10, 2), 20);
  assert.equal(arrowLength(1000, 2), 120, 'huge vector clamps to 120');
  assert.equal(arrowLength(10, 0), 0, 'zero scale hides the arrow');
});

test('unitVec normalises and rejects degenerate vectors', () => {
  assert.deepEqual(unitVec([0, 0, 2]), [0, 0, 1]);
  assert.deepEqual(unitVec([1, 2, 2]), [1 / 3, 2 / 3, 2 / 3]);
  assert.equal(unitVec([0, 0, 0]), null);
  assert.equal(unitVec([NaN, 1, 0]), null);
  assert.equal(unitVec('nope'), null);
});

test('resolveArrowTargets defaults to the selected body and caps explicit lists', () => {
  const bodies = [
    { id: 1, type: 'star', mass: 1000, pos: [0, 0, 0], vel: [0, 0, 0] },
    { id: 2, type: 'planet', mass: 3, pos: [150, 0, 0], vel: [0, 0, -20] },
    { id: 3, type: 'asteroid', mass: 0.05, pos: [200, 0, 0], vel: [0, 0, -10] },
  ];
  assert.deepEqual(resolveArrowTargets(bodies, null, null), [], 'no selection, no explicit set');
  assert.deepEqual(resolveArrowTargets(bodies, 2, null).map((b) => b.id), [2], 'selected only');
  assert.deepEqual(resolveArrowTargets(bodies, 2, [1, 999, 3]).map((b) => b.id), [1, 3], 'explicit set, unknown dropped');
  assert.equal(resolveArrowTargets(bodies, null, [2]).length, 1);

  const many = [];
  for (let i = 0; i < MAX_ARROW_TARGETS + 40; i++) {
    many.push({ id: i + 1, type: 'planet', pos: [i, 0, 0], vel: [0, 0, 1] });
  }
  const ids = many.map((b) => b.id);
  assert.equal(resolveArrowTargets(many, null, ids).length, MAX_ARROW_TARGETS, 'explicit list capped at 200');
});

test('majorBodyIds excludes asteroid shards and respects the cap', () => {
  const bodies = [
    { id: 1, type: 'star' }, { id: 2, type: 'planet' }, { id: 3, type: 'asteroid' },
    { id: 4, type: 'moon' }, { id: 5, type: 'comet' },
  ];
  assert.deepEqual(majorBodyIds(bodies), [1, 2, 4, 5]);
  const many = Array.from({ length: MAX_ARROW_TARGETS + 5 }, (_, i) => ({ id: i + 1, type: 'planet' }));
  assert.equal(majorBodyIds(many).length, MAX_ARROW_TARGETS);
});

test('buildArrows emits velocity, acceleration and offset force arrows; zero vectors hidden', () => {
  const body = { id: 1, mass: 2, radius: 5, pos: [10, 0, 0], vel: [0, 0, 3] };
  const acc = new Float64Array([0, 0, -4]);
  const segs = buildArrows([body], acc, { selectedId: 1 });
  const byKind = Object.fromEntries(segs.map((s) => [s.kind, s]));
  assert.deepEqual(Object.keys(byKind).sort(), ['acceleration', 'force', 'velocity']);

  // velocity: |v| = 3, scale 2 → length 6 along +z
  closeTo(byKind.velocity.length, 6, 1e-9);
  assert.deepEqual(byKind.velocity.origin, [10, 0, 0]);
  closeTo(byKind.velocity.tip[2], 6, 1e-9);
  assert.deepEqual(byKind.velocity.tip.slice(0, 2), [10, 0]);

  // acceleration: |a| = 4, scale 30 → 120 (clamped at 120) along -z
  closeTo(byKind.acceleration.length, 120, 1e-9);
  closeTo(byKind.acceleration.tip[2], -120, 1e-9);

  // force: F = m·a = 8, scale 30 → 240 clamped to 120 along -z; origin offset 1.2·r = 6
  closeTo(byKind.force.length, 120, 1e-9);
  const off = byKind.force.origin.map((v, i) => v - body.pos[i]);
  closeTo(Math.hypot(...off), 6, 1e-9, 'force offset = 1.2*radius');
  closeTo(off[0] * 0 + off[1] * 0 + off[2] * -1, 0, 1e-9, 'offset perpendicular to acceleration');

  // Zero vectors hidden.
  const still = { id: 2, mass: 1, radius: 3, pos: [0, 0, 0], vel: [0, 0, 0] };
  assert.deepEqual(buildArrows([still], new Float64Array([0, 0, 0]), { selectedId: 2 }), []);

  // Selected null and no explicit targets → no arrows.
  assert.deepEqual(buildArrows([body], acc, {}), []);
});

test('normalizePotential maps deep wells to depthNorm 1 and guards flat grids', () => {
  const values = new Float32Array([-10, -5, 0]);
  const { depth, y } = normalizePotential(values, { height: 30, planeY: 2 });
  closeTo(depth[0], 1, 1e-6, 'deepest well');
  closeTo(depth[1], 0.5, 1e-6, 'mid');
  closeTo(depth[2], 0, 1e-6, 'shallowest');
  closeTo(y[0], 2 - 30, 1e-6);
  closeTo(y[1], 2 - 15, 1e-6);
  closeTo(y[2], 2, 1e-6);

  const flat = normalizePotential(new Float32Array([3, 3, 3]), { height: 30, planeY: 0 });
  for (let i = 0; i < 3; i++) {
    closeTo(flat.depth[i], 0, 1e-9, 'flat grid depth guard');
    closeTo(flat.y[i], 0, 1e-9, 'flat grid y');
  }
  assert.deepEqual(normalizePotential(new Float32Array(0)).y.length, 0);
});

test('potentialVertexColor runs panel-2 → teal-deep → teal and stays dimmed', () => {
  const low = potentialVertexColor(0);
  const mid = potentialVertexColor(0.5);
  const high = potentialVertexColor(1);
  colorClose(low, dim(COLORS.potentialLow), 'shallow');
  colorClose(mid, dim(COLORS.potentialMid), 'mid');
  colorClose(high, dim(COLORS.potentialHigh), 'deep');
  for (const c of [low, mid, high]) {
    for (const ch of [c.r, c.g, c.b]) assert.ok(ch >= 0 && ch <= 1, 'colour channel in range');
  }
  // Values outside 0..1 clamp.
  colorClose(potentialVertexColor(-2), dim(COLORS.potentialLow), 'clamped low');
  colorClose(potentialVertexColor(3), dim(COLORS.potentialHigh), 'clamped high');
});

test('sectorSignedArea sums the triangle fan area about the primary', () => {
  closeTo(sectorSignedArea([[1, 0, 0]]), 0, 1e-12, 'single sample');
  closeTo(sectorSignedArea([[1, 0, 0], [0, 0, 1]]), 0.5, 1e-12, 'unit right triangle');
  closeTo(sectorSignedArea([[1, 0, 0], [0, 0, 1], [0, 0, 1]]), 0.5, 1e-12, 'degenerate second triangle adds 0');
  closeTo(sectorSignedArea([[1, 0, 0], [0, 1, 0], [0, 0, 1]]), 1, 1e-12, '3D fan');
  assert.equal(sectorSignedArea(null), 0);
});

test('keplerStep enforces the move threshold and jump reset', () => {
  assert.deepEqual(keplerStep(null, [1, 0, 0]), { moved: false, reset: false });
  assert.deepEqual(keplerStep([0, 0, 0], [1, 0, 0]), { moved: false, reset: false });
  assert.deepEqual(keplerStep([0, 0, 0], [2, 0, 0]), { moved: false, reset: false });
  assert.deepEqual(keplerStep([0, 0, 0], [2.01, 0, 0]), { moved: true, reset: false });
  assert.deepEqual(keplerStep([0, 0, 0], [150, 0, 0]), { moved: true, reset: true });
  assert.deepEqual(keplerStep([0, 0, 0], [NaN, 0, 0]), { moved: false, reset: true });
});

test('classifyGhostOutcome covers bound, escape, impact and timeout', () => {
  assert.equal(classifyGhostOutcome(null), 'none');
  assert.equal(classifyGhostOutcome({ classification: 'bound' }), 'bound');
  assert.equal(classifyGhostOutcome({ analyticClassification: 'bound' }), 'bound');
  assert.equal(classifyGhostOutcome({ classification: 'escape' }), 'escape');
  assert.equal(classifyGhostOutcome({ classification: 'unbound' }), 'escape');
  assert.equal(classifyGhostOutcome({ analyticClassification: 'hyperbolic' }), 'escape');
  assert.equal(classifyGhostOutcome({ classification: 'timeout' }), 'timeout');
  assert.equal(classifyGhostOutcome({ classification: 'impact' }), 'impact');
  // Impact during integration outranks the analytic orbit class.
  assert.equal(classifyGhostOutcome({ classification: 'impact', analyticClassification: 'bound' }), 'impact');
  assert.equal(classifyGhostOutcome({ classification: 'bound', impactBodyId: 7 }), 'impact');
  // Shape fallback: radius grows 5× → escape.
  assert.equal(classifyGhostOutcome({ points: [[150, 0, 0], [900, 0, 0]] }), 'escape');
  // Bound final elements fallback.
  assert.equal(classifyGhostOutcome({ points: [[150, 0, 0], [140, 0, 0]], finalElements: { bound: true } }), 'bound');
});

test('ghostOutcomeColor returns dimmed PRD outcome tokens', () => {
  colorClose(ghostOutcomeColor('bound'), dim(COLORS.bound), 'bound teal');
  colorClose(ghostOutcomeColor('escape'), dim(COLORS.escape), 'escape amber');
  colorClose(ghostOutcomeColor('impact'), dim(COLORS.impact), 'impact danger');
  colorClose(ghostOutcomeColor('timeout'), dim(COLORS.timeout), 'timeout ink-dim');
  colorClose(ghostOutcomeColor('unknown'), dim(COLORS.timeout), 'unknown falls back');
});

test('findApsides locates periapsis and apoapsis relative to a centre', () => {
  const pts = [[10, 0, 0], [20, 0, 0], [5, 0, 0], [30, 0, 0], [15, 0, 0]];
  const aps = findApsides(pts, [0, 0, 0]);
  assert.equal(aps.periapsis.index, 2);
  closeTo(aps.periapsis.radius, 5, 1e-9);
  assert.equal(aps.apoapsis.index, 3);
  closeTo(aps.apoapsis.radius, 30, 1e-9);

  const shifted = findApsides(pts, [10, 0, 0]);
  assert.equal(shifted.periapsis.index, 0);
  closeTo(shifted.periapsis.radius, 0, 1e-9);
  assert.equal(shifted.apoapsis.index, 3);
  closeTo(shifted.apoapsis.radius, 20, 1e-9);
  assert.equal(findApsides([[0, 0, 0], [1, 0, 0]]), null);
});

test('writeAnnulusPositions writes a flat XZ annulus into a preallocated buffer', () => {
  const positions = new Float32Array(8 * 6 * 3);
  const verts = writeAnnulusPositions(positions, 10, 20, 8);
  assert.equal(verts, 48);
  for (let i = 0; i < verts; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    assert.equal(y, 0, 'annulus lies in the XZ plane');
    const r = Math.hypot(x, z);
    assert.ok(r >= 10 - 1e-4 && r <= 20 + 1e-4, `radius ${r} in [inner, outer]`);
  }
  assert.equal(writeAnnulusPositions(positions, 0, 10, 8), 0, 'invalid inner');
  assert.equal(writeAnnulusPositions(positions, 20, 10, 8), 0, 'outer <= inner');
  assert.equal(writeAnnulusPositions(null, 1, 2, 8), 0);
});

test('writeDashedRingPositions writes alternating unit arcs in the XZ plane', () => {
  const positions = new Float32Array(16 * 2 * 3);
  const verts = writeDashedRingPositions(positions, 16);
  assert.equal(verts, 16, '8 dashes × 2 vertices');
  for (let i = 0; i < verts; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    assert.equal(y, 0, 'ring lies in the XZ plane');
    closeTo(Math.hypot(x, z), 1, 1e-6, 'unit radius circle');
  }
  // Consecutive vertices in one dash differ (an arc), and dashes have gaps.
  const v0 = [positions[0], positions[2]];
  const v1 = [positions[3], positions[5]];
  assert.ok(Math.hypot(v1[0] - v0[0], v1[1] - v0[1]) > 0, 'dash has length');
  assert.equal(writeDashedRingPositions(null, 16), 0);
});

// ---------------------------------------------------------------------------
// Overlay controller state + rendering tests (stub Three.js + real engine)
// ---------------------------------------------------------------------------

test('createOverlays starts disabled with every overlay off and mounted', () => {
  const { renderer, overlays: api, canvas } = makeSystem();
  assert.equal(api.isEnabled(), false);
  assert.equal(api.group.visible, false);
  assert.ok(renderer.scene.children.includes(api.group), 'group registered in the scene');
  const st = api.getState();
  assert.equal(st.enabled, false);
  assert.equal(st.showPotential, false);
  assert.equal(st.showKepler, false);
  assert.equal(st.showGhostArc, false);
  assert.equal(st.dragLaunch, false);
  assert.equal(st.hasShadowTwin, false);
  assert.deepEqual(st.showIndicators, { hill: false, roche: false, lagrange: false, habitableZone: false, barycenter: false });
  assert.deepEqual(st.showArrows, { velocity: true, acceleration: true, force: true });

  // Update while disabled is a no-op, never throws.
  api.update(0.05);
  assert.equal(api.group.visible, false);
  assert.equal(canvas.listenerCount('pointerdown'), 1, 'one pointerdown listener per overlay instance');
});

test('arrows draw for the selected body and honour per-kind toggles + target sets', () => {
  const { renderer, sun, planet, overlays: api } = makeSystem();
  api.setEnabled(true);
  api.update(0.016);

  const arrowLine = collect(api.group, (o) => o.renderOrder === RENDER_ORDER.arrows && o.geometry)[0];
  assert.ok(arrowLine, 'arrow LineSegments exists');
  assert.equal(arrowLine.visible, true);
  assert.equal(arrowLine.geometry.drawRange.count, 18, '3 arrows × 3 segments × 2 vertices');
  const pos = arrowLine.geometry.attributes.position.array;
  for (let i = 0; i < 18 * 3; i++) assert.ok(Number.isFinite(pos[i]), 'arrow buffer finite');
  // Vertex colours use the dimmed PRD tokens.
  const col = arrowLine.geometry.attributes.color.array;
  closeTo(col[0], dim(COLORS.velocity).r, 1e-6, 'first arrow is teal velocity');

  // Disable force → only velocity + acceleration (12 vertices).
  api.setShowArrows({ force: false });
  api.update(0.016);
  assert.equal(arrowLine.geometry.drawRange.count, 12);
  assert.deepEqual(api.getState().showArrows, { velocity: true, acceleration: true, force: false });

  // Explicit target set: sunlight + planet → more arrows (sun velocity hidden).
  api.setShowArrows({ force: true });
  api.setArrowTargets([sun.id, planet.id]);
  api.update(0.016);
  assert.deepEqual(api.getState().arrowTargets, [sun.id, planet.id]);
  assert.ok(arrowLine.geometry.drawRange.count > 18, 'two targets draw more arrows');

  // Nothing selected and no explicit set → arrows hidden.
  api.setArrowTargets(null);
  renderer.selectedId = null;
  api.update(0.016);
  assert.equal(arrowLine.visible, false);
  assert.equal(arrowLine.geometry.drawRange.count, 0);
});

test('potential mesh displaces a reused plane and updates on the 4 Hz throttle', () => {
  const { engine, sun, planet, overlays: api } = makeSystem();
  api.setEnabled(true);
  api.setShowPotential(true);
  api.update(0.3);

  const potGroup = findNamed(api.group, 'overlay-potential');
  assert.equal(potGroup.visible, true);
  assert.equal(potGroup.children.length, 2, 'fill mesh + wireframe twin');
  const fill = potGroup.children[0];
  const wire = potGroup.children[1];
  assert.equal(fill.geometry, wire.geometry, 'wireframe twin shares the geometry');
  assert.equal(wire.material.wireframe, true);
  assert.ok(fill.material.opacity <= 0.6, 'translucent potential surface');

  const posAttr = fill.geometry.attributes.position;
  assert.equal(posAttr.count, 9 * 9, '9×9 grid');
  const arr = posAttr.array;
  let minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < posAttr.count; i++) {
    const y = arr[i * 3 + 1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  closeTo(minY, -30, 0.5, 'deepest well displaced -height');
  assert.ok(maxY <= 1e-6, 'shallow vertices sit at the plane');

  // Reuse check: same buffer object across updates, even after the system moves.
  const before = fill.geometry.attributes.position.array;
  planet.pos[0] += 1;
  api.update(0.3);
  assert.equal(fill.geometry.attributes.position.array, before, 'position buffer reused (no GC churn)');
  assert.equal(potGroup.visible, true);

  // Toggling off hides the group.
  api.setShowPotential(false);
  api.update(0.01);
  assert.equal(potGroup.visible, false);
  assert.equal(sun.mass, 1000);
});

test('Kepler sector wedge accumulates samples, alternates colours, and resets on selection/jump', () => {
  const { engine, renderer, sun, planet, overlays: api } = makeSystem();
  api.setEnabled(true);
  api.setShowKeplerSector(true);
  api.update(0.01);
  api.update(0.01);

  const sectorGroup = findNamed(api.group, 'overlay-kepler');
  assert.ok(sectorGroup, 'kepler group exists');
  const sectorMesh = sectorGroup.children[0];
  assert.equal(sectorGroup.visible, false, 'no wedge before movement');

  for (let i = 0; i < 6; i++) {
    engine.step(0.2);
    api.update(0.2);
  }
  assert.equal(sectorGroup.visible, true);
  const count = sectorMesh.geometry.drawRange.count;
  assert.ok(count >= 6 && count % 3 === 0, `fan vertices ${count}`);
  assert.ok(count / 3 <= MAX_KEPLER_SAMPLES - 1, 'fan capped by ring buffer');

  const cols = sectorMesh.geometry.attributes.color.array;
  closeTo(cols[0], dim(COLORS.sectorA).r, 1e-6, 'first wedge teal');
  closeTo(cols[9], dim(COLORS.sectorB).r, 1e-6, 'second wedge amber');
  assert.notEqual(cols[0], cols[9], 'wedges alternate teal/amber');

  // Selecting the primary clears the fan (no primary above the sun).
  renderer.selectedId = sun.id;
  api.update(0.01);
  assert.equal(sectorGroup.visible, false);
  assert.equal(sectorMesh.geometry.drawRange.count, 0);

  // Back to the planet: tracking restarts from a fresh baseline.
  renderer.selectedId = planet.id;
  api.update(0.01);
  assert.equal(sectorGroup.visible, false, 'one sample is not enough for a wedge');
  engine.step(0.2);
  api.update(0.2);
  assert.equal(sectorGroup.visible, true);

  // Teleport jump > 100 units resets the ring.
  planet.pos[0] += 400;
  api.update(0.01);
  assert.equal(sectorGroup.visible, false, 'jump resets the sector history');
});

test('indicators: Hill sphere, Roche ring, habitable annulus, Lagrange points, barycentre', () => {
  const { sun, planet, overlays: api } = makeSystem();
  api.setEnabled(true);
  api.setShowIndicators({ hill: true, roche: true, lagrange: true, habitableZone: true, barycenter: true });
  api.setHabitableReference(150);
  api.update(0.3);
  assert.deepEqual(api.getState().showIndicators, { hill: true, roche: true, lagrange: true, habitableZone: true, barycenter: true });

  const ind = findNamed(api.group, 'overlay-indicators');
  assert.equal(ind.visible, true);

  // Hill sphere: r = d*(m/(3M))^(1/3) = 150*(3/3000)^(1/3) = 15 around the orbiter.
  const hill = collect(ind, (o) => o.material && o.material.wireframe === true && o.geometry && o.geometry.constructor.name === 'SphereGeometry')[0];
  assert.ok(hill && hill.visible, 'hill wireframe sphere visible');
  closeTo(hill.scale.x, 15, 1e-6, 'hill radius');
  closeTo(hill.position.x, planet.pos[0], 1e-9, 'hill centred on orbiter');

  // Roche limit ring: dashed circle 2.44 * R_p * (rho_p/rho_s)^(1/3), centred on the primary.
  const roche = collect(ind, (o) => o.constructor.name === 'LineSegments'
    && o.material && Math.abs(o.material.color.r - dim(COLORS.roche).r) < 1e-6 && o.renderOrder === RENDER_ORDER.markers)[0];
  assert.ok(roche && roche.visible, 'roche dashed ring visible');
  const rhoP = sun.mass / ((4 / 3) * Math.PI * sun.radius ** 3);
  const rhoS = planet.mass / ((4 / 3) * Math.PI * planet.radius ** 3);
  const expectedRoche = 2.44 * sun.radius * Math.cbrt(rhoP / rhoS);
  closeTo(roche.scale.x, expectedRoche, 1e-6, 'roche limit');
  closeTo(roche.position.x, sun.pos[0], 1e-9, 'roche centred on primary');

  // Habitable zone annulus: star-anchored (L3). The band is computed from
  // the primary star's luminosity scale L = (R/12)^2*(T/5800)^4 with the
  // fixed 112 sim-u reference — NOT from the selected body's orbital
  // radius (150 here), so it no longer jumps when the selection changes.
  const habitable = collect(ind, (o) => o.material && Math.abs(o.material.opacity - 0.18) < 1e-9 && o.geometry)[0];
  assert.ok(habitable && habitable.visible, 'habitable annulus visible');
  const L = (sun.radius / 12) ** 2 * (sun.temperature / 5800) ** 4;
  const inner = 0.95 * 112 * Math.sqrt(L);
  const outer = 1.37 * 112 * Math.sqrt(L);
  const hPos = habitable.geometry.attributes.position.array;
  const hVerts = habitable.geometry.drawRange.count;
  let minR = Infinity, maxR = -Infinity;
  for (let i = 0; i < hVerts; i++) {
    const r = Math.hypot(hPos[i * 3], hPos[i * 3 + 2]);
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
  }
  closeTo(minR, inner, 1e-3, 'habitable inner radius');
  closeTo(maxR, outer, 1e-3, 'habitable outer radius');

  // Lagrange points: L4/L5 form equilateral triangles with the binary.
  const lagGroup = findNamed(ind, 'overlay-lagrange');
  const lagMeshes = lagGroup.children;
  assert.equal(lagMeshes.length, 5);
  const byLabel = Object.fromEntries(lagMeshes.map((m) => [m.userData.label, m]));
  for (const key of ['L1', 'L2', 'L3', 'L4', 'L5']) assert.ok(byLabel[key].visible, `${key} visible`);
  const dL4Sun = Math.hypot(byLabel.L4.position.x - sun.pos[0], byLabel.L4.position.y - sun.pos[1], byLabel.L4.position.z - sun.pos[2]);
  const dL4P = Math.hypot(byLabel.L4.position.x - planet.pos[0], byLabel.L4.position.y - planet.pos[1], byLabel.L4.position.z - planet.pos[2]);
  closeTo(dL4Sun, 150, 5, 'L4 equilateral from sun');
  closeTo(dL4P, 150, 5, 'L4 equilateral from planet');
  assert.ok(byLabel.L1.position.x > 0 && byLabel.L1.position.x < 150, 'L1 between the bodies');
  assert.ok(byLabel.L2.position.x > 150, 'L2 beyond the secondary');
  assert.ok(byLabel.L3.position.x < 0, 'L3 opposite the secondary');

  // Barycentre crosshair: centre of mass of sun + planet (x ≈ 0.4487).
  const cross = collect(ind, (o) => o.material && o.geometry && o.geometry.attributes && o.geometry.attributes.position && o.renderOrder === RENDER_ORDER.crosshair)[0];
  assert.ok(cross && cross.visible, 'barycentre crosshair visible');
  const cPos = cross.geometry.attributes.position.array;
  const cx = (cPos[0] + cPos[3]) / 2;
  const expectedBary = (sun.mass * sun.pos[0] + planet.mass * planet.pos[0]) / (sun.mass + planet.mass);
  closeTo(cx, expectedBary, 1e-3, 'barycentre x');

  // Toggling hill off hides it immediately (signature change bypasses throttle).
  api.setShowIndicators({ hill: false });
  api.update(0.01);
  assert.equal(hill.visible, false);

  // Clearing the habitable reference hides the annulus.
  api.setHabitableReference(null);
  api.update(0.01);
  assert.equal(habitable.visible, false);
  assert.equal(api.getState().habitableReference, null);
});

test('ghost arc colours bound teal / escape amber, shows apsis markers, and clears', () => {
  const { overlays: api } = makeSystem();
  api.setEnabled(true);
  api.setShowGhostArc(true);

  // Circular speed at r=150 around M=1000: v = sqrt(60*1000/150) ≈ 20 → bound.
  api.setGhostLaunch([150, 0, 0], [0, 0, -20]);
  api.update(0.05);
  const ghostGroup = findNamed(api.group, 'overlay-ghost');
  assert.equal(ghostGroup.visible, true);
  const ghostLine = ghostGroup.children[0];
  assert.equal(ghostLine.visible, true);
  assert.ok(ghostLine.geometry.drawRange.count > 0, 'ghost path drawn');
  assert.equal(api.getState().ghostOutcome, 'bound');
  colorClose(ghostLine.material.color, dim(COLORS.bound), 'bound ghost colour');
  const markers = ghostGroup.children[2];
  assert.equal(markers.visible, true, 'periapsis/apoapsis markers visible');

  // 3× circular speed → escape.
  api.setGhostLaunch([150, 0, 0], [0, 0, -60]);
  api.update(0.05);
  assert.equal(api.getState().ghostOutcome, 'escape');
  colorClose(ghostLine.material.color, dim(COLORS.escape), 'escape ghost colour');

  api.clearGhostLaunch();
  api.update(0.01);
  assert.equal(api.getState().ghostLaunch, null);
  assert.equal(api.getState().ghostOutcome, 'none');
  assert.equal(ghostLine.visible, false);
});

test('ghost arc on draws the analytic dashed ellipse when a bound body is selected', () => {
  const { overlays: api } = makeSystem();
  api.setEnabled(true);
  api.setShowGhostArc(true);
  api.update(0.05);

  const ghostGroup = findNamed(api.group, 'overlay-ghost');
  assert.equal(ghostGroup.visible, true, 'ellipse keeps the ghost group visible');
  const ghostLine = ghostGroup.children[0];
  const ellipseLine = ghostGroup.children[1];
  assert.equal(ghostLine.visible, false, 'no drag ghost');
  assert.equal(ellipseLine.visible, true, 'analytic ellipse visible');
  assert.ok(ellipseLine.geometry.drawRange.count > 0, 'ellipse dashed path drawn');

  // Toggle off hides the ellipse too.
  api.setShowGhostArc(false);
  api.update(0.01);
  assert.equal(ellipseLine.visible, false);
  assert.equal(api.getState().showGhostArc, false);
});

test('drag-to-launch suspends controls, clamps velocity to 90 and reports the launch', () => {
  const launches = [];
  const { renderer, canvas, overlays: api } = makeSystem({
    dragLaunchEnabled: true,
    onLaunch: (pos, vel) => launches.push({ pos, vel }),
  });
  api.setEnabled(true);
  assert.equal(api.getState().dragLaunch, true);

  canvas.dispatch('pointerdown', pointerEvent(0, 0));
  // M3: a pending click (< 8 px of movement) must NOT suspend controls yet —
  // normal body selection still works. Suspension starts once the drag
  // activates at >= 8 px.
  assert.equal(renderer.controlsCalls.length, 0, 'controls untouched before drag threshold');
  canvas.dispatch('pointermove', pointerEvent(30, 0));
  assert.equal(renderer.controlsCalls[renderer.controlsCalls.length - 1], false, 'controls suspended once drag activates');
  canvas.dispatch('pointerup', pointerEvent(30, 0));
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0].pos, [0, 0, 0]);
  assert.deepEqual(launches[0].vel, [30, 0, 0]);
  assert.equal(renderer.controlsCalls[renderer.controlsCalls.length - 1], true, 'controls restored on release');

  // Velocity clamp: 200 units of drag → speed 90.
  canvas.dispatch('pointerdown', pointerEvent(0, 0));
  canvas.dispatch('pointermove', pointerEvent(0, 200));
  canvas.dispatch('pointerup', pointerEvent(0, 200));
  assert.equal(launches.length, 2);
  closeTo(Math.hypot(...launches[1].vel), 90, 1e-9, 'launch speed clamped to 90');
  closeTo(launches[1].vel[2], 90, 1e-9, 'clamped along drag direction');
});

test('drag-to-launch is inert until enabled', () => {
  const launches = [];
  const { renderer, canvas, overlays: api } = makeSystem({ onLaunch: (pos, vel) => launches.push({ pos, vel }) });
  api.setEnabled(true);
  canvas.dispatch('pointerdown', pointerEvent(0, 0));
  canvas.dispatch('pointermove', pointerEvent(30, 0));
  canvas.dispatch('pointerup', pointerEvent(30, 0));
  assert.equal(launches.length, 0);
  assert.equal(renderer.controlsCalls.length, 0);

  api.setDragLaunchEnabled(true);
  canvas.dispatch('pointerdown', pointerEvent(0, 0));
  canvas.dispatch('pointerup', pointerEvent(10, 0));
  assert.equal(launches.length, 1);
});

test('reduced motion: flag is surfaced and live drag ghost preview does not animate', () => {
  const launches = [];
  const { overlays: api, canvas } = makeSystem({
    dragLaunchEnabled: true,
    onLaunch: (pos, vel) => launches.push({ pos, vel }),
  }, { reducedMotion: true });
  assert.equal(api.isReducedMotion(), true);

  api.setEnabled(true);
  api.setShowGhostArc(true);
  canvas.dispatch('pointerdown', pointerEvent(0, 0));
  canvas.dispatch('pointermove', pointerEvent(40, 0));
  assert.equal(api.getState().ghostLaunch, null, 'no live ghost preview under reduced motion');
  canvas.dispatch('pointerup', pointerEvent(40, 0));
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0].vel, [40, 0, 0]);
  api.update(0.05);
  assert.equal(api.getState().ghostOutcome, 'bound');
});

test('shadow twin: ghost spheres keyed by body id and a divergence tether', () => {
  const { planet, overlays: api } = makeSystem();
  api.setEnabled(true);
  const twinBody = { id: planet.id, type: 'planet', mass: 3, radius: 4, pos: [152, 0, 2], vel: [0, 0, -20] };
  const twin = {
    engine: { bodies: [twinBody] },
    isActive: () => true,
    divergence: () => ({ rms: 2.8, max: 2.8, perBody: [{ id: planet.id, dist: 2.8 }] }),
  };
  api.setShadowTwin(twin);
  api.update(0.05);

  const twinGroup = findNamed(api.group, 'overlay-twin');
  assert.equal(twinGroup.visible, true);
  assert.equal(twinGroup.children.length, 1, 'one ghost per twin body');
  const ghost = twinGroup.children[0];
  closeTo(ghost.position.x, 152, 1e-9);
  closeTo(ghost.position.z, 2, 1e-9);
  closeTo(ghost.scale.x, 4 * 1.15, 1e-9, 'ghost radius = radius*1.15');
  assert.equal(ghost.material.wireframe, true);
  closeTo(ghost.material.opacity, 0.55, 1e-9);
  colorClose(ghost.material.color, dim(COLORS.twinGhost), 'twin ghost ice colour');

  const tether = collect(api.group, (o) => o.geometry && o.geometry.attributes
    && o.geometry.attributes.position && o.geometry.attributes.position.count === 2
    && o.renderOrder === RENDER_ORDER.twinGhost && o.type === undefined && o.children.length === 0)[0]
    || api.group.children.find((c) => c.renderOrder === RENDER_ORDER.twinGhost);
  assert.ok(tether, 'tether line exists');
  assert.equal(tether.visible, true, 'tether visible for most-diverged body');
  const tp = tether.geometry.attributes.position.array;
  closeTo(tp[0], planet.pos[0], 1e-9, 'tether live end x');
  closeTo(tp[3], 152, 1e-9, 'tether twin end x');

  // Explicit tether body that does not exist hides the tether.
  api.setTetherBody('missing');
  api.update(0.05);
  assert.equal(tether.visible, false);

  // Inactive twin hides ghosts and tether.
  twin.isActive = () => false;
  api.update(0.05);
  assert.equal(twinGroup.visible, false);
  assert.equal(tether.visible, false);

  // Removing the twin clears state.
  api.setShadowTwin(null);
  api.update(0.05);
  assert.equal(api.getState().hasShadowTwin, false);
  assert.equal(twinGroup.children.length, 0);
});

test('setEnabled(false) hides everything and re-enabling draws fresh', () => {
  const { overlays: api } = makeSystem();
  api.setEnabled(true);
  api.setShowPotential(true);
  api.setShowGhostArc(true);
  api.setGhostLaunch([150, 0, 0], [0, 0, -20]);
  api.update(0.3);
  assert.equal(api.group.visible, true);

  api.setEnabled(false);
  assert.equal(api.group.visible, false);
  assert.equal(api.isEnabled(), false);
  api.update(0.016);
  assert.equal(api.group.visible, false);

  api.setEnabled(true);
  api.update(0.016);
  assert.equal(api.group.visible, true);
  assert.equal(api.getState().ghostOutcome, 'bound');
});

test('dispose is idempotent, detaches canvas listeners, disposes resources and removes the group', () => {
  const { renderer, canvas, overlays: api } = makeSystem({ dragLaunchEnabled: true });
  api.setEnabled(true);
  api.setShowPotential(true);
  api.update(0.3);

  const all = collect(api.group, () => true);
  const geometries = all.map((o) => o.geometry).filter(Boolean);
  const materials = all.map((o) => o.material).filter(Boolean);
  assert.ok(geometries.length > 0 && materials.length > 0);

  api.dispose();
  api.dispose(); // idempotent
  assert.equal(renderer.scene.children.includes(api.group), false, 'group removed from scene');
  for (const g of geometries) assert.equal(g.disposed, true, 'geometry disposed');
  for (const m of materials) assert.equal(m.disposed, true, 'material disposed');
  assert.equal(canvas.listenerCount('pointerdown'), 0, 'pointerdown listener removed');
  assert.equal(canvas.listenerCount('pointermove'), 0, 'pointermove listener removed');
  api.update(0.1); // no throw after dispose
  api.setEnabled(true); // no throw, stays disposed
  assert.equal(api.isEnabled(), false);
});
