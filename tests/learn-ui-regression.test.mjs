// Physics Lab — learn-ui regression tests for H1/H4/M2/M5/M6/M7/M8/L2/L4
// (node --test tests/learn-ui-regression.test.mjs).
//
// Runs the REAL learn-ui against a minimal hand-rolled DOM (no browser):
// prediction DOM preservation across 250 ms ticks, Chaos reopen twin
// activation, strict applyExperiment ({ok:false,error} on unsafe shares),
// lab attach without setup(), running:true resume (M5), twin toggle
// lifecycle, rewind UI freshness, generic-equation mu/period (L2) and
// Physics-panel slider sync (L4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createEngine } from '../src/engine.js';
import { createShadowTwin, createSnapshotRing, encodeExperiment, decodeExperiment } from '../src/physics-analytics.js';
import { initLearnUI } from '../src/learn-ui.js';

// ---------------------------------------------------------------------------
// Minimal DOM fake (only the surface learn-ui touches)
// ---------------------------------------------------------------------------

class FakeClassList {
  constructor(el) { this.el = el; }
  _parts() { return this.el.className ? this.el.className.split(/\s+/).filter(Boolean) : []; }
  _write(parts) { this.el.className = parts.join(' '); }
  add(...names) {
    const p = new Set(this._parts());
    for (const n of names) p.add(n);
    this._write([...p]);
  }
  remove(...names) { this._write(this._parts().filter((c) => !names.includes(c))); }
  toggle(name, force) {
    const has = this.contains(name);
    const want = force === undefined ? !has : !!force;
    if (want && !has) this.add(name);
    if (!want && has) this.remove(name);
    return want;
  }
  contains(name) { return this._parts().includes(name); }
}

class FakeElement {
  constructor(tagName, id = '') {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.id = id;
    this.className = '';
    this.classList = new FakeClassList(this);
    this.children = [];
    this.dataset = {};
    this.style = {};
    this.attributes = {};
    this.listeners = new Map();
    this.textContent = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.open = true;
    this.max = '';
    this.parentElement = null;
    this._innerHTML = '';
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(html) {
    this._innerHTML = String(html == null ? '' : html);
    this.children = parseFakeChildren(this._innerHTML, this);
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const arr = this.listeners.get(type) || [];
    const i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  }
  dispatchEvent(ev) {
    const type = typeof ev === 'string' ? ev : ev.type;
    for (const fn of [...(this.listeners.get(type) || [])]) fn({ target: this, preventDefault() {} });
    return true;
  }
  click() { this.dispatchEvent({ type: 'click' }); }
  querySelectorAll(selector) { return queryAll(this, selector); }
  querySelector(selector) { return queryAll(this, selector)[0] || null; }
  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
}

function parseFakeChildren(html, parent) {
  // Tiny parser for the exact HTML shapes learn-ui emits:
  // <button ... data-... class="...">label</button>, <div class="...">, <span ...>
  const out = [];
  const re = /<(\w+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*>([^<]*)/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const [, tag, attrs, text] = m;
    const el = new FakeElement(tag);
    el.textContent = text || '';
    const attrRe = /([\w-]+)(?:="([^"]*)")?/g;
    let a;
    while ((a = attrRe.exec(attrs)) !== null) {
      const [, name, value] = a;
      if (name === 'class') el.className = value || '';
      else if (name.startsWith('data-')) el.dataset[name.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = value || '';
      else if (name === 'id') el.id = value || '';
      else el.attributes[name] = value || '';
    }
    // dataset keys in learn-ui: data-choice, data-plot, data-checkpoint, data-lab-id, data-action
    if (el.attributes['data-choice'] !== undefined) el.dataset.choice = el.attributes['data-choice'];
    el.parentElement = parent;
    out.push(el);
  }
  return out;
}

function matchesSelector(el, selector) {
  const s = selector.trim();
  if (s.startsWith('.')) {
    const cls = s.slice(1).split('.')[0];
    return el.classList.contains(cls);
  }
  if (s.includes('.')) {
    const [tag, cls] = s.split('.');
    return el.tagName === String(tag).toUpperCase() && el.classList.contains(cls);
  }
  return el.tagName === s.toUpperCase();
}

function queryAll(root, selector) {
  const out = [];
  const visit = (el) => {
    for (const child of el.children) {
      if (matchesSelector(child, selector)) out.push(child);
      visit(child);
    }
  };
  visit(root);
  return out;
}

function makeDocument() {
  const byId = new Map();
  const doc = {
    body: null,
    getElementById(id) { return byId.get(id) || null; },
    createElement(tag) { return new FakeElement(tag); },
    listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = this.listeners.get(type) || [];
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    register(el) { if (el.id) byId.set(el.id, el); return el; },
  };
  doc.body = new FakeElement('body');
  doc.body.classList = new FakeClassList(doc.body);
  return doc;
}

function buildPage() {
  const document = makeDocument();
  const ids = [
    'mode-learn', 'mode-sandbox', 'btn-share', 'btn-rewind', 'btn-checkpoint',
    'rewind-slider', 'rewind-label', 'checkpoint-list', 'lab-sect', 'lab-list',
    'lab-card', 'lab-title', 'lab-concept', 'lab-phase', 'lab-predict',
    'lab-criteria', 'lab-progress', 'lab-actions', 'lab-debrief', 'btn-lab-close',
    'btn-lab-continue', 'lab-continue-row', 'mastery-count', 'learn-live',
    'equation-inspector', 'telemetry-panel', 'telemetry-tabs', 'telemetry-status',
    'btn-telemetry-csv', 'btn-telemetry-json', 'plot-energy', 'plot-speed-radius',
    'plot-kepler', 'plot-chaos', 'tg-vectors', 'tg-gravity-well', 'tg-kepler-areas',
    'tg-stability', 'tg-launch-preview', 'tg-shadow-twin', 'tg-trails', 'tg-labels',
    'tg-nebula', 'tg-bloom', 'tg-bh', 'in-G', 'in-soft', 'in-theta', 'in-timescale',
    'in-G-val', 'in-soft-val', 'in-theta-val', 'in-timescale-val', 'toast',
    'challenge-list',
  ];
  for (const id of ids) {
    const el = new FakeElement(id.startsWith('plot-') ? 'canvas' : 'div', id);
    if (id === 'in-G') el.value = '60';
    if (id === 'in-soft') el.value = '2';
    if (id === 'in-theta') el.value = '0.7';
    if (id === 'in-timescale') el.value = '1';
    if (id === 'in-timescale-val') el.textContent = 'Speed 1×';
    if (id === 'tg-trails' || id === 'tg-labels' || id === 'tg-nebula' || id === 'tg-bloom' || id === 'tg-bh') el.checked = true;
    document.register(el);
  }
  document.getElementById('lab-card').hidden = true;
  document.getElementById('lab-debrief').hidden = true;
  return document;
}

function makeContext(document) {
  const engine = createEngine();
  engine.loadPreset('solar');
  const twin = createShadowTwin(engine); // inactive by default (M7)
  const ring = createSnapshotRing(engine);
  const renderer = {
    selectedId: engine.bodies[1] ? engine.bodies[1].id : null,
    camera: { position: { x: 0, y: 100, z: 400 } },
    controls: { target: { x: 0, y: 0, z: 0 } },
    update(dt) { this._lastDt = dt; },
    clearTrails() {},
    flyTo() {},
  };
  const runningCalls = [];
  const ui = {
    state: { selectedId: renderer.selectedId, followId: null, placeMode: false },
    isRunning: () => ui._running !== false,
    setRunning(v) { ui._running = !!v; runningCalls.push(!!v); },
    showToast() {},
    select(body) { ui.state.selectedId = body ? body.id : null; renderer.selectedId = body ? body.id : null; },
    cancelTour() {},
    loadPreset(key) { engine.loadPreset(key); return true; },
    resetChallengeTracking() {},
  };
  const overlays = {
    _enabled: false,
    setEnabled(b) { this._enabled = !!b; },
    setShowArrows() {}, setShowPotential() {}, setShowKeplerSector() {},
    setShowIndicators() {}, setShowGhostArc() {}, setShadowTwin() {},
    setDragLaunchEnabled() {}, setHabitableReference() {}, setSelectedBody() {},
    clearGhostLaunch() {}, update() {},
  };
  const telemetry = {
    setActivePlot() {}, clear() {}, sample() {}, render() {}, resize() {},
    getActivePlot: () => 'energy', describePlot: () => '',
    downloadCSV: () => false, downloadJSON: () => false,
  };
  globalThis.document = document;
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  const learn = initLearnUI({ engine, renderer, ui, overlays, telemetry, twin, ring });
  return { engine, renderer, ui, overlays, telemetry, twin, ring, learn, runningCalls, document };
}

// ---------------------------------------------------------------------------
// M2: prediction DOM survives uiTick (no 250 ms innerHTML rebuild)
// ---------------------------------------------------------------------------

test('M2: prediction buttons keep identity, highlight and focus across ticks', () => {
  const document = buildPage();
  const ctx = makeContext(document);
  ctx.learn.openLab('keplers-laws');
  const predictEl = document.getElementById('lab-predict');
  const firstBtns = predictEl.querySelectorAll('.pred-choice');
  assert.ok(firstBtns.length >= 2, 'prediction choices rendered');
  const target = firstBtns[0];
  target.click();
  assert.equal(ctx.learn.session.getState().prediction, null, 'click alone does not lock');
  // Simulate several 250 ms ticks by re-rendering via openLab-free path:
  // evaluateLab → refreshLab → renderPrediction.
  ctx.learn.evaluateLab();
  const afterBtns = predictEl.querySelectorAll('.pred-choice');
  assert.equal(afterBtns[0], target, 'button node identity preserved (no rebuild)');
  assert.ok(target.classList.contains('chosen'), 'chosen highlight preserved');
  assert.equal(target.getAttribute('aria-pressed'), 'true');
  ctx.learn.evaluateLab();
  assert.equal(predictEl.querySelectorAll('.pred-choice')[0], target, 'still same node after 2 ticks');
  ctx.learn.destroy();
});

// ---------------------------------------------------------------------------
// H4: Chaos reopen reactivates the twin
// ---------------------------------------------------------------------------

test('H4: closing and reopening Lab 6 activates + resyncs the Shadow Twin', () => {
  const document = buildPage();
  const ctx = makeContext(document);
  ctx.learn.openLab('chaos');
  assert.equal(ctx.twin.isActive(), true, 'twin active on first open');
  ctx.learn.closeLab();
  assert.equal(ctx.twin.isActive(), false, 'twin parked on close');
  ctx.learn.openLab('chaos');
  assert.equal(ctx.twin.isActive(), true, 'twin active again on reopen');
  assert.equal(ctx.twin.engine.bodies.length, ctx.engine.bodies.length, 'twin resynced to live trio');
  ctx.learn.destroy();
});

// ---------------------------------------------------------------------------
// M7: toggling Shadow Twin overlay on outside Chaos activates + resyncs
// ---------------------------------------------------------------------------

test('M7: Shadow Twin toggle-on activates and resyncs (no stale ghosts)', () => {
  const document = buildPage();
  const ctx = makeContext(document);
  assert.equal(ctx.twin.isActive(), false, 'starts inactive');
  const t0 = ctx.twin.engine.simTime;
  ctx.twin.advance(0.5);
  assert.equal(ctx.twin.engine.simTime, t0, 'inactive twin does not step');

  const tg = document.getElementById('tg-shadow-twin');
  tg.checked = true;
  tg.dispatchEvent({ type: 'change' });
  assert.equal(ctx.twin.isActive(), true, 'toggle-on activates twin');
  // Resynced: twin clock matches live engine clock.
  assert.equal(ctx.twin.engine.simTime, ctx.engine.simTime, 'twin resynced to live');
  ctx.twin.advance(0.1);
  assert.ok(ctx.twin.engine.simTime > t0, 'active twin advances');

  tg.checked = false;
  tg.dispatchEvent({ type: 'change' });
  assert.equal(ctx.twin.isActive(), false, 'toggle-off parks twin');
  ctx.learn.destroy();
});

// ---------------------------------------------------------------------------
// H1/M6: applyExperiment strictness + lab attach without setup()
// ---------------------------------------------------------------------------

test('H1/M6: applyExperiment rejects unsafe shares as {ok:false,error} untouched', () => {
  const document = buildPage();
  const ctx = makeContext(document);
  const before = {
    G: ctx.engine.G, softening: ctx.engine.softening, theta: ctx.engine.theta,
    bodies: ctx.engine.bodies.length, simTime: ctx.engine.simTime,
  };
  const good = {
    id: 1, name: 'A', type: 'star', mass: 1000, radius: 12, pos: [0, 0, 0], vel: [0, 0, 0],
  };
  const badStates = [
    [{ G: 99999, bodies: [good] }, 'G absurd'],
    [{ G: 0, bodies: [good] }, 'G zero'],
    [{ softening: 99, bodies: [good] }, 'softening absurd'],
    [{ theta: 0.001, bodies: [good] }, 'theta too small'],
    [{ theta: 9, bodies: [good] }, 'theta too large'],
    [{ timescaleSlider: 99, bodies: [good] }, 'timescale absurd'],
    [{ bodies: [{ ...good, mass: -1 }] }, 'mass negative'],
    [{ bodies: [{ ...good, mass: 0 }] }, 'mass zero'],
    [{ bodies: [{ ...good, radius: 1e9 }] }, 'radius absurd'],
    [{ bodies: [{ ...good, pos: [1e9, 0, 0] }] }, 'pos absurd'],
    [{ bodies: [{ ...good, vel: [0, 0, 1e9] }] }, 'vel absurd'],
    [{ bodies: [{ ...good, type: 'constructor' }] }, 'prototype type'],
    [{ bodies: [{ ...good, type: '__proto__' }] }, '__proto__ type'],
    [{
      softening: 0,
      bodies: [good, { ...good, id: 2, type: 'planet' }],
    }, 'coincident at softening 0'],
  ];
  for (const [state, label] of badStates) {
    const res = ctx.learn.applyExperiment(state);
    assert.equal(res && res.ok, false, `${label}: ok=false`);
    assert.equal(typeof res.error, 'string', `${label}: error string`);
    assert.equal(ctx.engine.G, before.G, `${label}: G untouched`);
    assert.equal(ctx.engine.softening, before.softening, `${label}: softening untouched`);
    assert.equal(ctx.engine.theta, before.theta, `${label}: theta untouched`);
    assert.equal(ctx.engine.bodies.length, before.bodies, `${label}: bodies untouched`);
    assert.equal(ctx.engine.simTime, before.simTime, `${label}: simTime untouched`);
  }
  ctx.learn.destroy();
});

test('M6: valid share restores bodies/simTime/substeps and attaches lab without setup()', () => {
  const document = buildPage();
  const ctx = makeContext(document);
  const state = {
    v: 1, G: 60, softening: 0, theta: 0.7, substeps: 4, useBarnesHut: false,
    simTime: 12.5, mode: 'learn',
    bodies: [
      { id: 'lagrange-a', name: 'Aurelia', type: 'star', mass: 1000, radius: 13, pos: [-3, 0, 0], vel: [0, 0, 3], temperature: 6400 },
      { id: 'lagrange-b', name: 'Lilliput', type: 'star', mass: 20, radius: 5, pos: [157, 0, 0], vel: [0, 0, -150], temperature: 3200 },
      { id: 'lagrange-l4', name: 'Trojan L4', type: 'asteroid', mass: 0.05, radius: 1.5, pos: [77, 138, 0], vel: [0, 0, 0], temperature: 180 },
      { id: 'lagrange-l5', name: 'Trojan L5', type: 'asteroid', mass: 0.05, radius: 1.5, pos: [77, -138, 0], vel: [0, 0, 0], temperature: 180 },
    ],
    selectedId: 'lagrange-l4',
    lab: {
      id: 'lagrange', step: 1, phase: 'experiment',
      prediction: { choiceId: 'librates', correct: true },
    },
  };
  const res = ctx.learn.applyExperiment(state);
  assert.deepEqual(res, { ok: true });
  assert.equal(ctx.engine.bodies.length, 4, 'shared bodies restored (setup did not clear)');
  assert.equal(ctx.engine.simTime, 12.5, 'simTime restored');
  assert.equal(ctx.engine.substeps, 4, 'substeps restored');
  assert.equal(ctx.engine.useBarnesHut, false, 'useBarnesHut restored');
  assert.equal(ctx.learn.activeLabId, 'lagrange', 'lab attached');
  const st = ctx.learn.session.getState();
  assert.equal(st.prediction && st.prediction.choiceId, 'librates', 'locked prediction restored');
  assert.equal(st.prediction.correct, true);
  const l4 = ctx.engine.getBody('lagrange-l4');
  assert.ok(l4 && Math.hypot(l4.pos[0] - 77, l4.pos[1] - 138) < 1e-9, 'trojan position intact');
  ctx.learn.destroy();
});

test('M6: full encode→decode→apply round-trip preserves lab state', () => {
  const document = buildPage();
  const ctx = makeContext(document);
  const state = {
    v: 1, G: 60, softening: 2, theta: 0.7, substeps: 3, useBarnesHut: true,
    simTime: 4, mode: 'sandbox', running: false,
    bodies: [
      { id: 'chaos-a', name: 'A', type: 'star', mass: 800, radius: 11, pos: [135, 0, 0], vel: [0, 0, -5] },
      { id: 'chaos-b', name: 'B', type: 'star', mass: 800, radius: 11, pos: [-67, 0, 117], vel: [0, 0, 5] },
      { id: 'chaos-c', name: 'C', type: 'star', mass: 800, radius: 11, pos: [-67, 0, -117], vel: [0, 0, 0] },
    ],
    lab: { id: 'chaos', step: 0, phase: 'experiment', prediction: { choiceId: 'diverge', correct: true } },
  };
  const decoded = decodeExperiment(encodeExperiment(state));
  assert.ok(decoded);
  const res = ctx.learn.applyExperiment(decoded);
  assert.deepEqual(res, { ok: true });
  assert.equal(ctx.learn.activeLabId, 'chaos');
  assert.equal(ctx.engine.substeps, 3);
  assert.equal(ctx.twin.isActive(), true, 'chaos attach activates twin');
  ctx.learn.destroy();
});

// ---------------------------------------------------------------------------
// M5: running:true resumes (no True ReferenceError)
// ---------------------------------------------------------------------------

test('M5: shared running:true resumes the sim in Sandbox mode', () => {
  const document = buildPage();
  const ctx = makeContext(document);
  ctx.ui._running = false;
  const res = ctx.learn.applyExperiment({
    v: 1, mode: 'sandbox', running: true,
    bodies: [{ id: 1, name: 'A', type: 'star', mass: 1000, radius: 12, pos: [0, 0, 0], vel: [0, 0, 0] }],
  });
  assert.deepEqual(res, { ok: true });
  assert.ok(ctx.runningCalls.includes(true), `setRunning(true) called: ${JSON.stringify(ctx.runningCalls)}`);
  assert.equal(ctx.ui._running, true);
  const src = readFileSync(new URL('../src/learn-ui.js', import.meta.url), 'utf8');
  assert.ok(!src.includes('setRunning?.(True)'), 'True typo gone');
  assert.ok(src.includes('setRunning?.(true)'), 'lowercase true present');
  ctx.learn.destroy();
});

// ---------------------------------------------------------------------------
// M8: rewind UI refreshes on ring growth and after openLab clear
// ---------------------------------------------------------------------------

test('M8: rewind label/chips refresh after capture and vanish after openLab clear', () => {
  const document = buildPage();
  const ctx = makeContext(document);
  const label = document.getElementById('rewind-label');
  const chips = document.getElementById('checkpoint-list');
  ctx.ring.captureNow();
  ctx.engine.step(0.5);
  ctx.ring.captureNow();
  ctx.ring.setCheckpoint('snap-a');
  // Drive the same polling path uiTick uses.
  ctx.learn.evaluateLab(); // harmless no-session path
  // Force tick work via rewind refresh API surface: openLab clears the ring.
  ctx.learn.openLab('keplers-laws');
  assert.equal(ctx.ring.size, 0, 'ring cleared by openLab');
  assert.match(label.textContent, /No snapshots yet/, `label reset: ${label.textContent}`);
  assert.match(chips.innerHTML, /No checkpoints yet/, 'stale chips cleared immediately');
  ctx.learn.destroy();
});

// ---------------------------------------------------------------------------
// L2: generic equation card uses mu = G*(M+m) and shows unbound period
// ---------------------------------------------------------------------------

test('L2: generic equations use combined mu and unbound period marker', () => {
  const document = buildPage();
  const ctx = makeContext(document);
  const eq = document.getElementById('equation-inspector');
  // Bound selection: planet around star. mu must include body mass:
  // g = G*(M+m)/r^2. With M=1000, m=3 (solar preset planet), the rendered
  // g differs from the primary-only value in the 3rd decimal+; assert the
  // card renders a period (bound) and no unbound marker.
  const planet = ctx.engine.bodies.find((b) => b.type === 'planet') || ctx.engine.bodies[1];
  ctx.renderer.selectedId = planet.id;
  ctx.ui.state.selectedId = planet.id;
  ctx.learn.setEquationBody(planet.id);
  const htmlBound = eq.innerHTML;
  assert.ok(htmlBound.length > 50, 'equation card rendered');
  assert.ok(!htmlBound.includes('— (unbound)'), 'bound body shows a real period');

  // Unbound: fast radial-out body.
  const rogue = ctx.engine.addBody({
    id: 'rogue', name: 'Rogue', type: 'planet', mass: 1, radius: 2,
    pos: [100, 0, 0], vel: [200, 0, 0],
  });
  ctx.learn.setEquationBody(rogue.id);
  assert.ok(eq.innerHTML.includes('— (unbound)'),
    `unbound period marker shown: ${eq.innerHTML.slice(0, 300)}`);

  // Source-level guard: mu combines both masses.
  const src = readFileSync(new URL('../src/learn-ui.js', import.meta.url), 'utf8');
  assert.match(src, /G \* \(M \+ body\.mass\)/, 'mu = G*(primary+body)');
  ctx.learn.destroy();
});

// ---------------------------------------------------------------------------
// L4: slider sync reflects lab-configured engine params
// ---------------------------------------------------------------------------

test('L4: opening a lab syncs Physics panel sliders to engine values', () => {
  const document = buildPage();
  const ctx = makeContext(document);
  // Labs configure softening=0/substeps=2 in setup (configureEngine).
  ctx.engine.softening = 3.5;
  ctx.engine.G = 77;
  document.getElementById('in-soft').value = '3.5';
  document.getElementById('in-G').value = '77';
  ctx.learn.openLab('keplers-laws');
  assert.equal(ctx.engine.softening, 0, 'lab setup applied softening 0');
  assert.equal(String(document.getElementById('in-soft').value), '0',
    `softening slider synced: ${document.getElementById('in-soft').value}`);
  assert.equal(String(document.getElementById('in-G').value), '60',
    `G slider synced: ${document.getElementById('in-G').value}`);
  ctx.learn.destroy();
});

// ---------------------------------------------------------------------------
// Residual: timescale readout must follow ui.js's slider->scale mapping
// (sliderToScale(v) = 2^((clamp(v,0,4)-1)*2), slider 2 -> Speed 4x, not the
// raw slider value). syncPhysicsSlidersFromEngine ran on every openLab and
// every 250 ms uiTick and overwrote #in-timescale-val with `Speed ${v}x`.
// ---------------------------------------------------------------------------

test('Residual: timescale readout stays Speed 4x (slider 2) across openLab and uiTick', () => {
  const document = buildPage();
  const ctx = makeContext(document);
  try {
    const tsEl = document.getElementById('in-timescale');
    const tsOut = document.getElementById('in-timescale-val');
    tsEl.value = '2';
    tsOut.textContent = 'Speed 4×';
    ctx.learn.openLab('keplers-laws');
    assert.equal(tsOut.textContent, 'Speed 4×',
      `openLab must not corrupt readout: ${tsOut.textContent}`);
    assert.equal(String(tsEl.value), '2', 'slider position untouched by sync');
    // Every 250 ms uiTick routes through refreshLab -> sync...; drive it twice.
    ctx.learn.evaluateLab();
    assert.equal(tsOut.textContent, 'Speed 4×', 'uiTick 1 preserves Speed 4×');
    ctx.learn.evaluateLab();
    assert.equal(tsOut.textContent, 'Speed 4×', 'uiTick 2 preserves Speed 4×');
    assert.notEqual(tsOut.textContent, 'Speed 2×', 'never flips to raw slider value');
  } finally { ctx.learn.destroy(); }
});

test('Residual: timescale sync prefers ui.getTimescale() when provided', () => {
  const document = buildPage();
  const ctx = makeContext(document);
  try {
    ctx.ui.getTimescale = () => 8;
    const tsOut = document.getElementById('in-timescale-val');
    document.getElementById('in-timescale').value = '2';
    tsOut.textContent = 'Speed 4×';
    ctx.learn.openLab('keplers-laws');
    assert.equal(tsOut.textContent, 'Speed 8×',
      `ui-owned scale wins: ${tsOut.textContent}`);
  } finally { ctx.learn.destroy(); }
});

// ---------------------------------------------------------------------------
// Residual: generic equation card arithmetic must match its printed formula.
// With comparable masses (M=1000, m=500, r=100, G=60) the old card printed
// G·M (60000) beside G·(M+m) results (90000): g=9, v_circ=30, eps=-450.
// ---------------------------------------------------------------------------

test('Residual: generic equations print G·(M+m) matching the computed RHS (comparable masses)', () => {
  const document = buildPage();
  const ctx = makeContext(document);
  try {
    ctx.engine.G = 60;
    ctx.engine.clear?.();
    ctx.engine.addBody({
      id: 'primary-eq', name: 'Primary', type: 'star', mass: 1000, radius: 12,
      pos: [0, 0, 0], vel: [0, 0, 0],
    });
    ctx.engine.addBody({
      id: 'companion-eq', name: 'Companion', type: 'planet', mass: 500, radius: 4,
      pos: [100, 0, 0], vel: [0, 0, 30],
    });
    ctx.renderer.selectedId = 'companion-eq';
    ctx.ui.state.selectedId = 'companion-eq';
    ctx.learn.setEquationBody('companion-eq');
    const html = document.getElementById('equation-inspector').innerHTML;
    // Combined mass is printed in every formula row.
    assert.ok(html.includes('(1000 + 500.0)'), `combined mass printed: ${html.slice(0, 400)}`);
    assert.ok(html.includes('G·(M + m)'), 'formula uses combined mass');
    // Arithmetic equality: 60*(1000+500)/100^2 = 9; sqrt(60*1500/100) = 30;
    // 30^2/2 - 60*1500/100 = -450; T = 2pi*sqrt(100^3/90000) = 20.94.
    // (fmt() renders 100.0 / 450.0 / -450.0 / 9.00 — match its exact output.)
    assert.ok(html.includes('60.00 × (1000 + 500.0) / 100.0² = 9.00'), 'g substitution equals RHS');
    assert.ok(html.includes('√(60.00 × (1000 + 500.0) / 100.0) = 30.00'), 'v_circ substitution equals RHS');
    assert.ok(html.includes('450.0 − 900.0 = -450.0'), 'energy substitution equals RHS');
    assert.ok(html.includes('2π√(100.0³ / (60.00 × (1000 + 500.0))) = 20.94'), 'period substitution equals RHS');
    // The old single-body prints must be gone.
    assert.ok(!html.includes('G·M /'), 'no primary-only G·M in g formula');
    assert.ok(!html.includes('60.00 × 1000'), 'no primary-only substitution');
  } finally { ctx.learn.destroy(); }
});
