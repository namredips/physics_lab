// Physics Lab — integration / smoke tests (node --test tests/).
//
// Verifies the assembled learning platform end-to-end without a browser:
//  1. Clean ESM loading of every module the page imports (with a minimal
//     `three` stub, mirroring tests/overlays.test.mjs).
//  2. URL round-trips: ExperimentState → encodeExperiment/buildShareURL →
//     decodeExperiment preserves bodies, sliders, mode, lab and camera.
//  3. All 7 lab lifecycles: setup → predict → experiment → measure →
//     discover/complete, driven through the real curriculum sessions with
//     the real engine (the same sequences the UI drives via buttons).
//  4. Wiring contracts: learn-ui exports initLearnUI, the page declares
//     every id learn-ui queries, overlays/telemetry expose the surfaces
//     learn-ui calls, and style.css keeps PRD discipline (no linear
//     gradients on chrome, no purple UI fills).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createEngine } from '../src/engine.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------------
// Minimal three stub (only the surface overlays.js touches at import +
// construction). Registered before overlays/learn-ui are imported.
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

const analytics = await import('../src/physics-analytics.js');
const curriculum = await import('../src/curriculum.js');
const telemetryMod = await import('../src/telemetry.js');
const overlaysMod = await import('../src/overlays.js');
const learnUi = await import('../src/learn-ui.js');

function approx(actual, expected, tol, msg) {
  assert.ok(Math.abs(actual - expected) <= tol, `${msg || 'approx'}: ${actual} vs ${expected} (±${tol})`);
}

// ---------------------------------------------------------------------------
// 1. Clean ESM loading
// ---------------------------------------------------------------------------

test('integration: every page module loads cleanly as ESM', () => {
  assert.equal(typeof analytics.encodeExperiment, 'function');
  assert.equal(typeof analytics.decodeExperiment, 'function');
  assert.equal(typeof analytics.buildShareURL, 'function');
  assert.equal(typeof analytics.createShadowTwin, 'function');
  assert.equal(typeof analytics.createSnapshotRing, 'function');
  assert.equal(curriculum.LABS.length, 7);
  assert.equal(typeof curriculum.createLabSession, 'function');
  assert.equal(typeof curriculum.createMasteryStore, 'function');
  assert.equal(typeof telemetryMod.createTelemetry, 'function');
  assert.deepEqual([...telemetryMod.PLOT_IDS], ['energy', 'speed-radius', 'kepler', 'chaos']);
  assert.equal(typeof overlaysMod.createOverlays, 'function');
  assert.equal(typeof overlaysMod.normalizePredictionPoints, 'function');
  assert.equal(typeof learnUi.initLearnUI, 'function');
});

// ---------------------------------------------------------------------------
// 2. URL round-trips
// ---------------------------------------------------------------------------

test('integration: share URL round-trips a full experiment state', () => {
  const engine = createEngine();
  engine.loadPreset('solar');
  const state = {
    v: 1,
    G: engine.G,
    softening: engine.softening,
    theta: engine.theta,
    timescaleSlider: 1.5,
    running: true,
    simTime: engine.simTime,
    bodies: engine.snapshotState({ includeDust: false }).bodies.slice(0, 12),
    selectedId: engine.bodies[1] ? engine.bodies[1].id : null,
    followId: null,
    toggles: { trails: true, labels: true, nebula: false, bloom: true, bh: true },
    mode: 'learn',
    lab: { id: 'keplers-laws', step: 2 },
    camera: { pos: [120, 180, 420], target: [0, 0, 0] },
  };
  const url = analytics.buildShareURL(state, 'http://localhost:8741/index.html#s=stale');
  assert.ok(url.startsWith('http://localhost:8741/index.html#s='), url.slice(0, 60));
  assert.ok(!url.includes('stale'), 'stale hash replaced');

  const decoded = analytics.decodeExperiment(url);
  assert.ok(decoded, 'decode succeeds');
  assert.equal(decoded.mode, 'learn');
  assert.deepEqual(decoded.lab, { id: 'keplers-laws', step: 2 });
  assert.equal(decoded.toggles.nebula, false);
  assert.equal(decoded.bodies.length, state.bodies.length);
  for (let i = 0; i < decoded.bodies.length; i++) {
    assert.equal(String(decoded.bodies[i].id), String(state.bodies[i].id), `body ${i} id`);
    approx(decoded.bodies[i].pos[0], state.bodies[i].pos[0], 1e-3, `body ${i} pos x`);
    approx(decoded.bodies[i].mass, state.bodies[i].mass, 1e-4, `body ${i} mass`);
  }
  approx(decoded.G, state.G, 1e-4, 'G');
  approx(decoded.timescaleSlider, 1.5, 1e-4, 'timescaleSlider');
  assert.deepEqual(decoded.camera.pos, [120, 180, 420]);

  // Raw fragment and bare s= forms decode identically.
  const raw = url.split('#s=')[1];
  assert.deepEqual(analytics.decodeExperiment(`#s=${raw}`).bodies.length, decoded.bodies.length);
  assert.deepEqual(analytics.decodeExperiment(raw).bodies.length, decoded.bodies.length);

  // Malformed input decodes to null (page keeps the bootstrap scene).
  assert.equal(analytics.decodeExperiment('#s=!!!not-base64!!!'), null);
  assert.equal(analytics.decodeExperiment(''), null);
  assert.equal(analytics.decodeExperiment(null), null);
});

test('integration: decoded share state restores into a fresh engine', () => {
  const engine = createEngine();
  engine.loadPreset('binary');
  const snap = engine.snapshotState({ includeDust: false });
  const shared = analytics.decodeExperiment(analytics.buildShareURL({
    v: 1, G: snap.G, softening: snap.softening, theta: snap.theta,
    simTime: snap.simTime, bodies: snap.bodies, mode: 'sandbox',
  }, 'http://localhost:8741/'));
  assert.ok(shared);

  const fresh = createEngine();
  const restored = fresh.restoreState({
    version: 1,
    simTime: shared.simTime,
    G: shared.G,
    softening: shared.softening,
    theta: shared.theta,
    useBarnesHut: true,
    substeps: 1,
    bodies: shared.bodies,
  });
  assert.equal(restored, true);
  assert.equal(fresh.bodies.length, snap.bodies.length);
  assert.equal(fresh.bodies[0].name, snap.bodies[0].name);
});

// ---------------------------------------------------------------------------
// 3. All 7 lab lifecycles (real sessions, real engine)
// ---------------------------------------------------------------------------

function driveLab(id, correctChoice, drive) {
  const engine = createEngine();
  const lab = curriculum.getLab(id);
  assert.ok(lab, `lab ${id} exists`);
  lab.setup(engine, { loadPreset: (key) => engine.loadPreset(key) });
  const session = curriculum.createLabSession(lab.id, engine);
  // Predict gates measurement.
  const gated = session.evaluate();
  assert.equal(gated.phase, 'predict');
  assert.equal(gated.criteria.every((c) => !c.met), true, `${id} predict gate`);
  const locked = session.choosePrediction(correctChoice);
  assert.ok(locked && locked.correct === true, `${id} correct prediction`);
  drive(engine, session);
  const ev = session.evaluate();
  assert.equal(ev.criteria.every((c) => c.met), true,
    `${id} all criteria met: ${JSON.stringify(ev.criteria.map((c) => [c.id, c.met, c.detail]))}`);
  assert.ok(ev.phase === 'discover' || ev.phase === 'complete', `${id} reaches discover/complete`);
  assert.equal(session.evaluate().complete, true, `${id} completes`);
  return { engine, lab, session, ev };
}

function stepObserve(engine, session, seconds, dt = 0.05, twin = null) {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) {
    engine.step(dt);
    if (twin) twin.advance(dt);
    session.observe();
  }
}

test('integration: lab 1 Kepler lifecycle', () => {
  driveLab('keplers-laws', 'periapsis', (engine, session) => {
    stepObserve(engine, session, 28);
  });
});

test('integration: lab 2 Escape Velocity lifecycle', () => {
  driveLab('escape-velocity', 'parabolic', (engine, session) => {
    // Bound phase first: the circular launch must be observed (and evaluated)
    // so its latch arms before the relaunches below.
    stepObserve(engine, session, 2.5);
    let ev = session.evaluate();
    assert.equal(ev.criteria.find((c) => c.id === 'bound-orbit').met, true);
    assert.equal(session.applyAction('launch-parabolic', { engine, session }), true);
    ev = session.evaluate();
    assert.equal(ev.criteria.find((c) => c.id === 'parabolic-threshold').met, true);
    assert.equal(session.applyAction('launch-hyperbolic', { engine, session }), true);
    stepObserve(engine, session, 3);
  });
});

test('integration: lab 3 Slingshot lifecycle', () => {
  driveLab('slingshot', 'momentum', (engine, session) => {
    stepObserve(engine, session, 17, 0.02);
  });
});

test('integration: lab 4 Roche Limit lifecycle', () => {
  driveLab('roche-limit', 'limit-marked', (engine, session) => {
    assert.equal(session.applyAction('lower-inner', { engine, session }), true);
    session.evaluate();
    assert.equal(session.applyAction('lower-below', { engine, session }), true);
    session.evaluate();
    // Honest model: moon survives intact inside the fluid limit.
    assert.ok(engine.getBody('roche-moon'), 'moon intact (no fragmentation claimed)');
  });
});

test('integration: lab 5 Lagrange lifecycle', () => {
  driveLab('lagrange', 'librates', (engine, session) => {
    stepObserve(engine, session, 20);
  });
});

test('integration: lab 6 Chaos + real Shadow Twin lifecycle', () => {
  const engine = createEngine();
  const lab = curriculum.getLab('chaos');
  lab.setup(engine, { loadPreset: (key) => engine.loadPreset(key) });
  const twin = analytics.createShadowTwin(engine, { active: true });
  const session = curriculum.createLabSession(lab.id, engine, { twin });
  session.choosePrediction('diverge');
  // Drive live + twin in lockstep exactly as learn-ui's onStep hook does.
  for (let i = 0; i < 1600 && engine.simTime < 40; i++) {
    engine.step(0.05);
    twin.advance(0.05);
    session.observe();
  }
  const ev = session.evaluate();
  assert.equal(ev.criteria.find((c) => c.id === 'twin-linked').met, true,
    JSON.stringify(ev.criteria.map((c) => [c.id, c.met, c.detail])));
  assert.equal(ev.criteria.find((c) => c.id === 'divergence-grows').met, true,
    JSON.stringify(ev.criteria.map((c) => [c.id, c.met, c.detail])));
});

test('integration: lab 7 Photon Sphere lifecycle', () => {
  driveLab('photon-sphere', 'captured', (engine, session) => {
    stepObserve(engine, session, 4, 1 / 120);
    assert.equal(session.applyAction('tighten-probe', { engine, session }), true);
    stepObserve(engine, session, 2.5, 1 / 120);
  });
});

test('integration: mastery records a completed lab and counts it', () => {
  const backing = new Map();
  const store = curriculum.createMasteryStore({
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, String(v)),
  });
  assert.equal(store.completionFraction(), 0);
  store.record('keplers-laws', { predictionCorrect: true });
  assert.equal(store.isComplete('keplers-laws'), true);
  approx(store.completionFraction(), 1 / 7, 1e-9, 'fraction');
  assert.equal(curriculum.MASTERY_STORAGE_KEY, 'physics-lab-mastery-v1');
});

// ---------------------------------------------------------------------------
// 4. Wiring contracts
// ---------------------------------------------------------------------------

test('integration: index.html declares every id learn-ui queries', () => {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const learnSrc = readFileSync(join(ROOT, 'src/learn-ui.js'), 'utf8');
  const queried = new Set();
  for (const m of learnSrc.matchAll(/\$\('([^']+)'\)/g)) queried.add(m[1]);
  // ui.js owns these; learn-ui reads/writes them too.
  for (const id of ['toast', 'in-G', 'in-soft', 'in-theta', 'in-timescale',
    'tg-trails', 'tg-labels', 'tg-nebula', 'tg-bloom', 'tg-bh', 'challenge-list']) {
    queried.add(id);
  }
  const missing = [...queried].filter((id) => !html.includes(`id="${id}"`));
  assert.deepEqual(missing, [], `ids missing from index.html: ${missing.join(', ')}`);
  // Bootstrap constructs the learning layer.
  for (const needle of ['createOverlays', 'createTelemetry', 'createSnapshotRing',
    'createShadowTwin', 'createMasteryStore', 'initLearnUI', 'window.__learn']) {
    assert.ok(html.includes(needle), `index.html bootstrap missing ${needle}`);
  }
  // The four telemetry canvases the module renders into.
  for (const id of ['plot-energy', 'plot-speed-radius', 'plot-kepler', 'plot-chaos']) {
    assert.ok(html.includes(`id="${id}"`), `missing canvas ${id}`);
  }
});

test('integration: package.json test script runs every test file', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.test, 'node --test tests/*.test.mjs');
});

test('integration: PRD chrome discipline — no linear gradients, no purple UI', () => {
  const css = readFileSync(join(ROOT, 'src/style.css'), 'utf8');
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  assert.ok(!css.includes('linear-gradient'), 'style.css must not use linear-gradient');
  assert.ok(!html.includes('linear-gradient'), 'index.html must not use linear-gradient');
  // Nebula violet (#4c1d95) is skybox-only; it must never appear in chrome.
  assert.ok(!css.toLowerCase().includes('#4c1d95'), 'violet token leaked into UI chrome');
  assert.ok(!html.toLowerCase().includes('#4c1d95'), 'violet token leaked into index.html');
  // Reduced-motion support stays in place.
  assert.ok(css.includes('prefers-reduced-motion'), 'reduced-motion block missing');
});

test('integration: overlays + telemetry expose the surfaces learn-ui calls', () => {
  const engine = createEngine();
  engine.loadPreset('solar');
  const calls = [];
  const fakeRenderer = {
    scene: { children: [], add(o) { this.children.push(o); }, remove() {} },
    selectedId: engine.bodies[0] ? engine.bodies[0].id : null,
    reducedMotion: false,
    registerOverlayGroup(g) { this.scene.add(g); return g; },
    setControlsEnabled() { return true; },
    screenToWorldOnPlane(x, y) { return [x, 0, y]; },
  };
  const fakeCanvas = {
    listeners: new Map(),
    addEventListener(t, fn) {
      if (!this.listeners.has(t)) this.listeners.set(t, new Set());
      this.listeners.get(t).add(fn);
    },
    removeEventListener(t, fn) { this.listeners.get(t)?.delete(fn); },
    setPointerCapture() {}, releasePointerCapture() {},
  };
  const overlays = overlaysMod.createOverlays(fakeRenderer, engine, fakeCanvas, {
    dragLaunchEnabled: true,
    onLaunch: (pos, vel) => calls.push({ pos, vel }),
  });
  for (const fn of ['update', 'setEnabled', 'setShowArrows', 'setShowPotential',
    'setShowKeplerSector', 'setShowIndicators', 'setHabitableReference',
    'setShadowTwin', 'setDragLaunchEnabled', 'setSelectedBody', 'setGhostLaunch',
    'clearGhostLaunch', 'dispose']) {
    assert.equal(typeof overlays[fn], 'function', `overlays.${fn}`);
  }
  overlays.setEnabled(true);
  overlays.setShowArrows({ velocity: true, acceleration: true, force: true });
  overlays.setShowGhostArc?.(true);
  // Launch a circular-speed orbit from the solar preset star's vicinity.
  const sun = engine.bodies.find((b) => b.type === 'star') || engine.getDominantBody();
  const r = 260;
  const vc = Math.sqrt(60 * sun.mass / r);
  overlays.setGhostLaunch([sun.pos[0] + r, sun.pos[1], sun.pos[2]], [0, 0, -vc]);
  overlays.update(0.05);
  assert.equal(overlays.getState().ghostOutcome, 'bound');
  overlays.dispose();

  const telemetry = telemetryMod.createTelemetry(engine, {
    energy: null, 'speed-radius': null, kepler: null, chaos: null,
  }, {
    getSelectedBody: () => engine.bodies[1] || null,
    getDivergence: () => null,
  });
  for (const fn of ['sample', 'render', 'resize', 'setActivePlot', 'getActivePlot',
    'clear', 'getSeries', 'describePlot', 'exportCSV', 'exportJSON', 'dispose']) {
    assert.equal(typeof telemetry[fn], 'function', `telemetry.${fn}`);
  }
  telemetry.sample(true);
  assert.ok(telemetry.getSeries('energy').length >= 1, 'energy series sampled');
  for (const id of telemetryMod.PLOT_IDS) telemetry.setActivePlot(id);
  assert.equal(telemetry.getActivePlot(), 'chaos');
  assert.ok(telemetry.exportCSV('energy').startsWith('t,kinetic,potential,total'));
  assert.equal(telemetry.exportJSON().version, 1);
  telemetry.dispose();
});

test('integration: snapshot ring + shadow twin drive rewind/checkpoint flows', () => {
  const engine = createEngine();
  engine.loadPreset('solar');
  const ring = analytics.createSnapshotRing(engine);
  ring.captureNow();
  const t0 = engine.simTime;
  for (let i = 0; i < 40; i++) engine.step(0.05);
  ring.captureNow();
  assert.ok(ring.size >= 2);
  const back = ring.stepBack();
  assert.ok(back && back.simTime <= t0 + 1e-9, 'stepBack returns the earlier snapshot');
  const name = ring.setCheckpoint('before-test');
  engine.step(0.1);
  assert.equal(ring.restoreCheckpoint(name), true);
  assert.deepEqual(ring.listCheckpoints().map((c) => c.name), ['before-test']);

  const twin = analytics.createShadowTwin(engine, { active: true });
  assert.equal(twin.isActive(), true);
  const before = engine.simTime;
  twin.advance(0.1);
  assert.equal(engine.simTime, before, 'twin never steps the live engine');
  const div = twin.divergence();
  assert.ok(Number.isFinite(div.rms) && div.rms >= 0);
});
