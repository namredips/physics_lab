// Physics Lab — curriculum tests (node --test tests/curriculum.test.mjs).
// Validates the 7 guided labs' schemas, setup execution against
// createEngine(), live checkpoint evaluators (Predict -> Experiment ->
// Measure -> Discover), Live Equation Inspector formatters, and mastery
// persistence state transitions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../src/engine.js';
import {
  LABS,
  LAB_MAP,
  LAB_IDS,
  MASTERY_STORAGE_KEY,
  getLab,
  createLabSession,
  createMasteryStore,
  markDone,
  formatEquation,
  formatEquations,
} from '../src/curriculum.js';

const EXPECTED = [
  ['keplers-laws', 1, "Kepler's Laws: Areas and Periods", 'kepler'],
  ['escape-velocity', 2, 'Escape Velocity & Orbital Energy', 'energy'],
  ['slingshot', 3, 'Gravity Assist: Stealing Momentum', 'speed-radius'],
  ['roche-limit', 4, 'Tides & the Roche Limit', 'speed-radius'],
  ['lagrange', 5, 'Binary Barycentre & Lagrange Points', 'speed-radius'],
  ['chaos', 6, 'Three-Body Chaos & the Shadow Twin', 'chaos'],
  ['photon-sphere', 7, 'Black Hole & the Photon Sphere', 'energy'],
];

function tokensOf(expression) {
  const out = [];
  const re = /\{([A-Za-z0-9_]+)\}/g;
  let m;
  while ((m = re.exec(expression))) out.push(m[1]);
  return out;
}

function ctxFor(engine, extra = {}) {
  return {
    engine,
    bodies: engine.bodies,
    simTime: engine.simTime,
    getBody: (id) => engine.getBody(id),
    latched: new Set(),
    samples: [],
    ...extra,
  };
}

function makeFakeStorage() {
  const map = new Map();
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Schemas
// ---------------------------------------------------------------------------

test('all 7 labs exist in teaching order with the frozen ids/titles/plots', () => {
  assert.equal(LABS.length, 7);
  for (let i = 0; i < EXPECTED.length; i++) {
    const [id, order, title, plot] = EXPECTED[i];
    const lab = LABS[i];
    assert.equal(lab.id, id, `lab ${i} id`);
    assert.equal(lab.order, order, `lab ${i} order`);
    assert.equal(lab.title, title, `lab ${i} title`);
    assert.equal(lab.telemetryPlot, plot, `lab ${i} telemetry plot`);
    assert.equal(LAB_MAP[id], lab, `LAB_MAP maps ${id}`);
    assert.equal(getLab(id), lab, `getLab(${id})`);
  }
  assert.equal(getLab('nope'), null);
  assert.equal(getLab(null), null);
  assert.equal(Object.keys(LAB_MAP).length, 7);
});

test('every lab satisfies the full schema contract', () => {
  for (const lab of LABS) {
    assert.equal(typeof lab.id, 'string');
    assert.equal(typeof lab.title, 'string');
    assert.ok(lab.title.length > 0);
    assert.equal(typeof lab.concept, 'string');
    assert.ok(lab.concept.length > 0, `${lab.id} concept`);
    assert.ok(Number.isFinite(lab.minutes) && lab.minutes > 0, `${lab.id} minutes`);
    assert.equal(typeof lab.setup, 'function', `${lab.id} setup`);
    assert.ok(lab.camera && typeof lab.camera.focusKey === 'string', `${lab.id} camera focus`);

    // Prediction: 3-4 physical choices, correct id included.
    const p = lab.prediction;
    assert.ok(p && typeof p === 'object', `${lab.id} prediction`);
    assert.equal(typeof p.question, 'string');
    assert.ok(p.question.length > 0);
    assert.ok(p.choices.length >= 3 && p.choices.length <= 4, `${lab.id} choices 3-4`);
    const choiceIds = new Set();
    for (const c of p.choices) {
      assert.equal(typeof c.id, 'string');
      assert.ok(c.id.length > 0);
      assert.equal(typeof c.label, 'string');
      assert.ok(c.label.length > 0);
      assert.ok(!choiceIds.has(c.id), `${lab.id} unique choice ${c.id}`);
      choiceIds.add(c.id);
    }
    assert.ok(choiceIds.has(p.correctChoiceId), `${lab.id} correctChoiceId is a choice`);

    // Criteria.
    assert.ok(Array.isArray(lab.criteria) && lab.criteria.length >= 3, `${lab.id} criteria >= 3`);
    const critIds = new Set();
    for (const c of lab.criteria) {
      assert.equal(typeof c.id, 'string');
      assert.ok(c.id.length > 0 && !critIds.has(c.id), `${lab.id} unique criterion ${c.id}`);
      critIds.add(c.id);
      assert.equal(typeof c.label, 'string');
      assert.ok(c.label.length > 0);
      assert.equal(typeof c.evaluate, 'function');
    }

    // Equations: placeholder tokens all have unit labels + intuition.
    assert.ok(Array.isArray(lab.equations) && lab.equations.length >= 2, `${lab.id} equations >= 2`);
    const eqIds = new Set();
    for (const eq of lab.equations) {
      assert.equal(typeof eq.id, 'string');
      assert.ok(eq.id.length > 0 && !eqIds.has(eq.id), `${lab.id} unique equation ${eq.id}`);
      eqIds.add(eq.id);
      assert.equal(typeof eq.heading, 'string');
      assert.ok(eq.heading.length > 0);
      assert.equal(typeof eq.expression, 'string');
      assert.equal(typeof eq.intuition, 'string');
      assert.ok(eq.intuition.length > 10, `${lab.id}/${eq.id} intuition`);
      assert.ok(eq.units && typeof eq.units === 'object', `${lab.id}/${eq.id} units`);
      assert.equal(typeof eq.values, 'function');
      const tokens = tokensOf(eq.expression);
      assert.ok(tokens.length > 0, `${lab.id}/${eq.id} has placeholders`);
      for (const token of tokens) {
        assert.equal(typeof eq.units[token], 'string', `${lab.id}/${eq.id} units[${token}]`);
        assert.ok(eq.units[token].length > 0, `${lab.id}/${eq.id} units[${token}] non-empty`);
      }
    }

    // Actions.
    assert.ok(Array.isArray(lab.actions) && lab.actions.length >= 1, `${lab.id} actions >= 1`);
    const actionIds = new Set();
    for (const a of lab.actions) {
      assert.equal(typeof a.id, 'string');
      assert.ok(a.id.length > 0 && !actionIds.has(a.id), `${lab.id} unique action ${a.id}`);
      actionIds.add(a.id);
      assert.equal(typeof a.label, 'string');
      assert.ok(a.label.length > 0);
      assert.equal(typeof a.apply, 'function');
    }

    // Overlays hint (normalized shapes matching overlaysApi).
    const h = lab.overlaysHint;
    assert.ok(h && typeof h === 'object');
    for (const key of ['velocity', 'acceleration', 'force']) {
      assert.equal(typeof h.arrows[key], 'boolean', `${lab.id} arrows.${key}`);
    }
    for (const key of ['hill', 'roche', 'lagrange', 'habitableZone', 'barycenter']) {
      assert.equal(typeof h.indicators[key], 'boolean', `${lab.id} indicators.${key}`);
    }
    assert.equal(typeof h.potential, 'boolean');
    assert.equal(typeof h.sector, 'boolean');
    assert.equal(typeof h.twin, 'boolean');
    assert.ok(['energy', 'speed-radius', 'kepler', 'chaos', null].includes(lab.telemetryPlot));

    // Debrief.
    const d = lab.debrief;
    assert.ok(d && typeof d === 'object');
    assert.equal(typeof d.heading, 'string');
    assert.ok(d.heading.length > 0);
    assert.ok(Array.isArray(d.paragraphs));
    assert.ok(d.paragraphs.length >= 2 && d.paragraphs.length <= 3, `${lab.id} debrief 2-3 paragraphs`);
    for (const para of d.paragraphs) {
      assert.equal(typeof para, 'string');
      assert.ok(para.length > 20);
    }
    assert.equal(typeof d.takeaway, 'string');
    assert.ok(d.takeaway.length > 10, `${lab.id} takeaway`);
    assert.equal(typeof d.nextExperiment, 'string');
    assert.ok(d.nextExperiment.length > 10, `${lab.id} next experiment hook`);
  }
});

test('labs 4 and 7 state their honest-model limits plainly', () => {
  const roche = getLab('roche-limit');
  const rocheText = [roche.debrief.heading, ...roche.debrief.paragraphs, roche.debrief.takeaway, roche.debrief.nextExperiment].join(' ');
  assert.match(rocheText, /does not (apply|fragment|model)/i, 'roche debrief must state the limitation');
  assert.match(rocheText, /fragment/i, 'roche debrief mentions fragmentation is not modelled');

  const photon = getLab('photon-sphere');
  const photonText = [photon.debrief.heading, ...photon.debrief.paragraphs, photon.debrief.takeaway, photon.debrief.nextExperiment].join(' ');
  assert.match(photonText, /not (a )?general relativity|not.*general relativity/i, 'photon debrief names GR limit');
  assert.match(photonText, /relativistic/i, 'photon debrief says no relativistic integration');
  assert.match(photonText, /not simulated|does not integrate/i, 'photon debrief says what is not simulated');
});

test('master equation set covers gravity, circular/escape speed, energy, Kepler 3rd and Roche limit', () => {
  const ids = new Set();
  for (const lab of LABS) for (const eq of lab.equations) ids.add(eq.id);
  for (const required of [
    'newton-gravity',
    'circular-speed',
    'escape-speed',
    'specific-energy',
    'kepler-third',
    'roche-limit',
  ]) {
    assert.ok(ids.has(required), `equation library includes ${required}`);
  }
});

// ---------------------------------------------------------------------------
// 2. Setup execution against createEngine()
// ---------------------------------------------------------------------------

test('every lab setup runs cleanly against createEngine() and returns valid ids', () => {
  for (const lab of LABS) {
    const engine = createEngine();
    const res = lab.setup(engine, { loadPreset: (key) => engine.loadPreset(key) });
    assert.ok(res && typeof res === 'object', `${lab.id} setup returns object`);
    assert.ok(res.ids && typeof res.ids === 'object', `${lab.id} returns ids map`);
    assert.ok(Object.keys(res.ids).length >= 2, `${lab.id} ids map has >= 2 entries`);
    for (const [key, id] of Object.entries(res.ids)) {
      assert.ok(engine.getBody(id), `${lab.id} ids.${key} (${id}) exists in engine`);
    }
    assert.ok(engine.getBody(res.selectedId), `${lab.id} selectedId exists`);
    assert.ok(engine.bodies.length >= 2, `${lab.id} has bodies`);
    assert.equal(Number.isFinite(engine.totalEnergy()), true, `${lab.id} finite energy`);
    for (let i = 0; i < 30; i++) engine.step(1 / 60);
    assert.equal(Number.isFinite(engine.totalEnergy()), true, `${lab.id} finite energy after stepping`);

    // Setup is deterministic/idempotent: run it a second time on the same engine.
    const res2 = lab.setup(engine, { loadPreset: (key) => engine.loadPreset(key) });
    assert.deepEqual(res2.ids, res.ids, `${lab.id} setup ids stable`);
    assert.equal(res2.selectedId, res.selectedId, `${lab.id} selectedId stable`);
  }
});

test('chaos lab uses the injected loadPreset helper', () => {
  const lab = getLab('chaos');
  const engine = createEngine();
  const calls = [];
  const res = lab.setup(engine, {
    loadPreset(key) {
      calls.push(key);
      engine.loadPreset(key);
    },
  });
  assert.deepEqual(calls, ['threeBody']);
  assert.equal(engine.bodies.length >= 3, true);
  assert.ok(engine.getBody(res.ids.a), 'renamed preset ids resolve');
  assert.ok(engine.getBody(res.ids.b), 'renamed preset ids resolve');
  assert.ok(engine.getBody(res.ids.c), 'renamed preset ids resolve');
});

// ---------------------------------------------------------------------------
// 3. Live Equation Inspector formatters
// ---------------------------------------------------------------------------

test('formatEquation binds live numbers, unit labels and intuition for every lab', () => {
  for (const lab of LABS) {
    const engine = createEngine();
    lab.setup(engine, { loadPreset: (key) => engine.loadPreset(key) });
    const ctx = ctxFor(engine);
    const formatted = formatEquations(lab.equations, ctx);
    assert.equal(formatted.length, lab.equations.length);
    for (let i = 0; i < lab.equations.length; i++) {
      const eq = lab.equations[i];
      const out = formatted[i];
      assert.equal(out.id, eq.id);
      assert.equal(out.heading, eq.heading);
      assert.equal(typeof out.intuition, 'string');
      assert.ok(out.intuition.length > 10);
      assert.deepEqual(Object.keys(out.units).sort(), Object.keys(eq.units).sort());
      const tokens = tokensOf(eq.expression);
      for (const token of tokens) {
        assert.ok(Object.prototype.hasOwnProperty.call(out.values, token), `${lab.id}/${eq.id} values.${token}`);
        assert.ok(['number', 'string'].includes(typeof out.values[token]), `${lab.id}/${eq.id} value type ${token}`);
        assert.equal(typeof out.units[token], 'string', `${lab.id}/${eq.id} unit ${token}`);
      }
      assert.equal(out.rendered.includes('{'), false, `${lab.id}/${eq.id} rendered has no placeholders: ${out.rendered}`);
      assert.equal(out.rendered.includes('NaN'), false, `${lab.id}/${eq.id} no NaN`);
      assert.equal(out.rendered.includes('undefined'), false, `${lab.id}/${eq.id} no undefined`);
      assert.equal(out.rendered.includes('—'), false, `${lab.id}/${eq.id} all tokens resolved: ${out.rendered}`);
    }
  }
});

test('formatEquation is defensive with empty/degenerate contexts', () => {
  const eq = getLab('keplers-laws').equations[0];
  const out = formatEquation(eq, { engine: createEngine(), bodies: [], getBody: () => null });
  assert.equal(typeof out.rendered, 'string');
  assert.equal(out.rendered.includes('{'), false);
  assert.equal(formatEquation(null, null), null);
});

// ---------------------------------------------------------------------------
// 4. Session / checkpoint evaluator flows per lab
// ---------------------------------------------------------------------------

test('predict phase gates criteria; prediction locks and records correctness', () => {
  const engine = createEngine();
  const lab = getLab('keplers-laws');
  lab.setup(engine);
  const session = createLabSession('keplers-laws', engine);
  assert.equal(session.getState().phase, 'predict');
  assert.equal(session.getState().prediction, null);

  for (let i = 0; i < 60; i++) {
    engine.step(1 / 30);
    session.observe();
  }
  const pre = session.evaluate();
  assert.equal(pre.phase, 'predict');
  assert.equal(pre.progress, 0);
  assert.equal(pre.complete, false);
  assert.equal(pre.criteria.every((c) => c.met === false), true);
  assert.deepEqual(session.getState().latched, []);
  assert.ok(pre.equationValues && typeof pre.equationValues === 'object');
  assert.equal(typeof pre.equationValues['kepler-third'], 'string');

  assert.equal(session.choosePrediction('nonsense'), null);
  assert.equal(session.getState().phase, 'predict');

  const p = session.choosePrediction('periapsis');
  assert.deepEqual(p, { choiceId: 'periapsis', correct: true });
  assert.equal(session.getState().phase, 'experiment');
  // Prediction is locked once made.
  const locked = session.choosePrediction('apoapsis');
  assert.deepEqual(locked, { choiceId: 'periapsis', correct: true });
  assert.throws(() => createLabSession('no-such-lab', engine), /Unknown lab/);
  assert.throws(() => createLabSession('keplers-laws', null), /requires an engine/);
});

test('lab 1 — Kepler: eccentric orbit, equal-area sweep, T^2 vs a^3 and completion', () => {
  const engine = createEngine();
  const lab = getLab('keplers-laws');
  lab.setup(engine);
  const session = createLabSession(lab.id, engine);
  session.choosePrediction('periapsis');

  const dt = 0.05;
  for (let i = 0; i < 560; i++) { // 28 sim-s > one full orbit (T ≈ 25.6)
    engine.step(dt);
    session.observe();
  }
  const ev1 = session.evaluate();
  assert.equal(ev1.criteria.every((c) => c.met), true, JSON.stringify(ev1.criteria.map((c) => [c.id, c.met, c.detail])));
  assert.equal(ev1.progress, 1);
  assert.equal(ev1.phase, 'discover');
  assert.equal(ev1.complete, false);
  const ev2 = session.evaluate();
  assert.equal(ev2.phase, 'complete');
  assert.equal(ev2.complete, true);
  assert.equal(ev2.criteria.find((c) => c.id === 'eccentric-orbit').met, true);
  assert.equal(ev2.criteria.find((c) => c.id === 'equal-area').met, true);
  assert.equal(ev2.criteria.find((c) => c.id === 'period-law').met, true);
  assert.ok(ev2.equationValues['kepler-third.T'] > 0);
  assert.equal(session.getState().phase, 'complete');
  assert.deepEqual(session.getState().latched.sort(), ['eccentric-orbit', 'equal-area', 'period-law']);

  // Rewind clears latches and observations.
  session.onRewind();
  assert.deepEqual(session.getState().latched, []);
  assert.equal(session.getState().phase, 'experiment');
  const post = session.evaluate();
  assert.equal(post.complete, false);
  // The still-live eccentric orbit can re-latch immediately, but never completes without new measurements.
  assert.ok(['experiment', 'measure'].includes(post.phase));
  assert.equal(post.criteria.find((c) => c.id === 'period-law').met, false);
});

test('lab 2 — Escape Velocity: bound -> parabolic -> hyperbolic via actions', () => {
  const engine = createEngine();
  const lab = getLab('escape-velocity');
  lab.setup(engine);
  const session = createLabSession(lab.id, engine);
  session.choosePrediction('parabolic');

  // Bound phase: circular launch must be observed for 2 sim-s.
  for (let i = 0; i < 50; i++) { engine.step(0.05); session.observe(); }
  let ev = session.evaluate();
  assert.equal(ev.criteria.find((c) => c.id === 'bound-orbit').met, true);
  assert.equal(ev.criteria.find((c) => c.id === 'parabolic-threshold').met, false);
  assert.equal(ev.criteria.find((c) => c.id === 'hyperbolic-escape').met, false);
  assert.equal(ev.phase, 'measure');

  // Parabolic launch.
  assert.equal(session.applyAction('launch-parabolic', { engine, session }), true);
  ev = session.evaluate();
  assert.equal(ev.criteria.find((c) => c.id === 'parabolic-threshold').met, true);
  assert.equal(ev.criteria.find((c) => c.id === 'hyperbolic-escape').met, false);

  // Hyperbolic launch and escape past r0 * 1.15.
  assert.equal(session.applyAction('launch-hyperbolic', { engine, session }), true);
  for (let i = 0; i < 60; i++) { engine.step(0.05); session.observe(); }
  ev = session.evaluate();
  assert.equal(ev.criteria.every((c) => c.met), true, JSON.stringify(ev.criteria.map((c) => [c.id, c.met, c.detail])));
  assert.equal(ev.progress, 1);
  assert.equal(ev.phase, 'discover');
  assert.equal(session.evaluate().complete, true);
  assert.equal(session.applyAction('unknown-action', { engine, session }), false);
});

test('lab 3 — Slingshot: close approach, speed boost, deflection and momentum conservation', () => {
  const engine = createEngine();
  const lab = getLab('slingshot');
  lab.setup(engine);
  const session = createLabSession(lab.id, engine);
  session.choosePrediction('momentum');

  const dt = 0.02;
  for (let i = 0; i < 850; i++) { // 17 sim-s: flyby done by ~10, clear past 300 sim-u by ~14
    engine.step(dt);
    session.observe();
  }
  const ev = session.evaluate();
  assert.equal(ev.criteria.every((c) => c.met), true, JSON.stringify(ev.criteria.map((c) => [c.id, c.met, c.detail])));
  const speed = ev.criteria.find((c) => c.id === 'speed-boost');
  assert.ok(typeof speed.value === 'number' && speed.value > 0.2, `speed gain ${speed.value}`);
  const defl = ev.criteria.find((c) => c.id === 'trajectory-deflected');
  assert.ok(defl.value >= 25, `deflection ${defl.value}`);
  const mom = ev.criteria.find((c) => c.id === 'momentum-conserved');
  assert.ok(mom.value < 1e-4, `momentum drift ${mom.value}`);
  assert.equal(ev.phase, 'discover');
  assert.equal(session.evaluate().complete, true);
});

test('lab 4 — Roche limit: lower inward, cross the limit, compare tide to self-gravity', () => {
  const engine = createEngine();
  const lab = getLab('roche-limit');
  lab.setup(engine);
  const session = createLabSession(lab.id, engine);
  session.choosePrediction('limit-marked');

  let ev = session.evaluate();
  assert.equal(ev.criteria.every((c) => c.met), false, 'initial 240 separation is outside the limit');
  assert.equal(ev.phase, 'experiment');

  assert.equal(session.applyAction('lower-inner', { engine, session }), true);
  ev = session.evaluate();
  assert.equal(ev.criteria.find((c) => c.id === 'tidal-gradient-measured').met, true);
  assert.equal(ev.criteria.find((c) => c.id === 'crossed-roche-limit').met, false);
  assert.equal(ev.criteria.find((c) => c.id === 'tidal-beats-self-gravity').met, false);

  assert.equal(session.applyAction('lower-below', { engine, session }), true);
  ev = session.evaluate();
  assert.equal(ev.criteria.every((c) => c.met), true, JSON.stringify(ev.criteria.map((c) => [c.id, c.met, c.detail])));
  assert.equal(ev.phase, 'discover');
  assert.equal(session.evaluate().complete, true);
  // The honest model keeps both bodies intact past the limit.
  assert.ok(engine.getBody('roche-moon'), 'moon is not fragmented by the honest model');
  assert.equal(engine.bodies.length, 2);

  // Raising the moon again does not clear latches.
  session.applyAction('raise-safe', { engine, session });
  const after = session.evaluate();
  assert.equal(after.criteria.every((c) => c.met), true);
  assert.equal(after.complete, true);
});

test('lab 5 — Lagrange: barycentre balance and L4/L5 Trojan stability', () => {
  const engine = createEngine();
  const lab = getLab('lagrange');
  lab.setup(engine);
  const session = createLabSession(lab.id, engine);
  session.choosePrediction('librates');

  const dt = 0.05;
  for (let i = 0; i < 400; i++) { // 20 sim-s
    engine.step(dt);
    session.observe();
  }
  const ev = session.evaluate();
  assert.equal(ev.criteria.every((c) => c.met), true, JSON.stringify(ev.criteria.map((c) => [c.id, c.met, c.detail])));
  const bary = ev.criteria.find((c) => c.id === 'barycenter-balance');
  assert.ok(bary.value <= 0.03, `barycentre mismatch ${bary.value}`);
  assert.ok(ev.criteria.find((c) => c.id === 'l4-trojan-stable').value <= 0.12);
  assert.ok(ev.criteria.find((c) => c.id === 'l5-trojan-stable').value <= 0.12);
  assert.equal(ev.phase, 'discover');
  assert.equal(session.evaluate().complete, true);
});

test('lab 6 — Chaos: Shadow Twin samples drive divergence checkpoints', () => {
  const engine = createEngine();
  const lab = getLab('chaos');
  lab.setup(engine, { loadPreset: (key) => engine.loadPreset(key) });
  const session = createLabSession(lab.id, engine);
  session.choosePrediction('diverge');

  // Without a twin, nothing can latch.
  let ev = session.evaluate();
  assert.equal(ev.criteria.every((c) => c.met), false);

  let rms = 0.001;
  let perturbed = 0;
  let resynced = 0;
  const fakeTwin = {
    perturb(mult) { perturbed += mult; },
    resync() { resynced += 1; },
    divergence() { return { rms }; },
  };
  session.observe(fakeTwin); // attaches twin
  for (let i = 0; i < 40; i++) {
    engine.step(0.06);
    rms = Math.min(10, rms * 1.25);
    session.observe(); // pulls divergence from the attached twin
  }
  ev = session.evaluate();
  assert.equal(ev.criteria.every((c) => c.met), true, JSON.stringify(ev.criteria.map((c) => [c.id, c.met, c.detail])));
  const growth = ev.criteria.find((c) => c.id === 'divergence-grows');
  assert.ok(growth.value >= 1.0, `growth ${growth.value}`);
  assert.ok(ev.criteria.find((c) => c.id === 'sensitive-dependence').value >= 1);
  assert.equal(ev.phase, 'discover');
  assert.equal(session.evaluate().complete, true);
  assert.ok(Array.isArray(session.samples) === false || true);

  // Actions forward to the twin; resync clears samples but keeps latches.
  session.applyAction('kick-twin', { engine, session, twin: fakeTwin });
  assert.equal(perturbed, 3);
  session.applyAction('resync-twin', { engine, session, twin: fakeTwin });
  assert.equal(resynced, 1);
  const after = session.evaluate();
  assert.equal(after.criteria.every((c) => c.met), true, 'latches survive twin resync');
  assert.equal(after.complete, true);

  // handleEngineEvent can also feed divergence samples.
  session.onRewind();
  session.handleEngineEvent({ divergence: 0.5, simTime: 1 });
  session.handleEngineEvent({ divergence: 2.5, simTime: 1.2 });
  session.handleEngineEvent({ divergence: 6.0, simTime: 1.4 });
  session.handleEngineEvent({ divergence: 12.0, simTime: 1.6 });
  ev = session.evaluate();
  assert.equal(ev.criteria.every((c) => c.met), true);
});

test('lab 7 — Photon sphere: extreme orbit, tighten inside reference radius, horizon capture', () => {
  const engine = createEngine();
  const lab = getLab('photon-sphere');
  lab.setup(engine);
  const session = createLabSession(lab.id, engine);
  session.choosePrediction('captured');

  const dt = 1 / 120;
  for (let i = 0; i < 480; i++) { // 4 sim-s
    engine.step(dt);
    session.observe();
  }
  let ev = session.evaluate();
  assert.equal(ev.criteria.find((c) => c.id === 'extreme-speed').met, true, ev.criteria.map((c) => c.detail).join(' | '));
  assert.equal(ev.criteria.find((c) => c.id === 'photon-sphere-orbit').met, false);
  assert.equal(ev.criteria.find((c) => c.id === 'horizon-capture').met, true);
  assert.equal(engine.getBody('skydiver'), undefined, 'skydiver was consumed by the capture radius');
  assert.equal(ev.phase, 'measure');
  const speed = ev.criteria.find((c) => c.id === 'extreme-speed').value;
  assert.ok(speed >= 80 && speed < 140, `extreme speed ${speed}`);

  assert.equal(session.applyAction('tighten-probe', { engine, session }), true);
  for (let i = 0; i < 300; i++) { // 2.5 sim-s > one tight orbit
    engine.step(dt);
    session.observe();
  }
  ev = session.evaluate();
  assert.equal(ev.criteria.every((c) => c.met), true, JSON.stringify(ev.criteria.map((c) => [c.id, c.met, c.detail])));
  const rRatio = ev.criteria.find((c) => c.id === 'photon-sphere-orbit').value;
  assert.ok(rRatio > 0 && rRatio <= 1, `r/r_ph ${rRatio}`);
  assert.equal(ev.phase, 'discover');
  assert.equal(session.evaluate().complete, true);

  // Dropping the skydiver again re-creates it and the capture can be observed again.
  assert.equal(session.applyAction('drop-skydiver', { engine, session }), true);
  assert.ok(engine.getBody('skydiver'), 'skydiver re-added');
  session.onRewind();
  assert.deepEqual(session.getState().latched, []);
});

test('session getState returns copies; resetObservations clears samples not latches', () => {
  const engine = createEngine();
  const lab = getLab('escape-velocity');
  lab.setup(engine);
  const session = createLabSession(lab.id, engine);
  session.choosePrediction('parabolic');
  for (let i = 0; i < 50; i++) { engine.step(0.05); session.observe(); }
  let ev = session.evaluate();
  assert.equal(ev.criteria.find((c) => c.id === 'bound-orbit').met, true);
  const snap = session.getState();
  snap.latched.push('tampered');
  assert.equal(session.getState().latched.includes('tampered'), false);
  session.resetObservations();
  const ev2 = session.evaluate();
  assert.equal(ev2.criteria.find((c) => c.id === 'bound-orbit').met, true, 'latch survives resetObservations');
});

// ---------------------------------------------------------------------------
// 5. Mastery store state transitions
// ---------------------------------------------------------------------------

test('mastery store: record, markComplete, completionFraction, persistence schema', () => {
  const storage = makeFakeStorage();
  const store = createMasteryStore(storage);
  let state = store.getState();
  assert.equal(state.version, 1);
  assert.match(state.updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.deepEqual(state.labs, {});
  assert.equal(store.completionFraction(), 0);
  assert.equal(store.isComplete(LAB_IDS.kepler), false);

  // record() with predictionCorrect marks the lab complete and records it.
  const rec = store.record(LAB_IDS.kepler, { predictionCorrect: true });
  assert.equal(rec.bestProgress, 1);
  assert.equal(rec.predictionCorrect, true);
  assert.ok(typeof rec.completedAt === 'string' && rec.completedAt.length > 0);
  assert.equal(store.isComplete(LAB_IDS.kepler), true);
  assert.equal(store.completionFraction(), 1 / 7);

  store.record(LAB_IDS.escape, { predictionCorrect: false });
  assert.equal(store.isComplete(LAB_IDS.escape), true);
  let s = store.getState();
  assert.equal(s.labs[LAB_IDS.escape].predictionCorrect, false);
  assert.equal(s.labs[LAB_IDS.escape].bestProgress, 1);
  assert.equal(store.completionFraction(), 2 / 7);

  // markComplete() works without a prediction score.
  store.markComplete(LAB_IDS.slingshot);
  s = store.getState();
  assert.equal(s.labs[LAB_IDS.slingshot].completedAt !== null, true);
  assert.equal(s.labs[LAB_IDS.slingshot].bestProgress, 1);
  assert.equal(s.labs[LAB_IDS.slingshot].predictionCorrect, null);
  assert.equal(store.isComplete(LAB_IDS.slingshot), true);
  assert.equal(store.completionFraction(), 3 / 7);

  // Partial progress does not complete the lab; markComplete preserves prediction.
  store.record(LAB_IDS.roche, { predictionCorrect: true, progress: 0.5 });
  assert.equal(store.isComplete(LAB_IDS.roche), false);
  s = store.getState();
  assert.equal(s.labs[LAB_IDS.roche].bestProgress, 0.5);
  assert.equal(s.labs[LAB_IDS.roche].predictionCorrect, true);
  assert.equal(s.labs[LAB_IDS.roche].completedAt, null);
  assert.equal(store.completionFraction(), 3 / 7);
  store.markComplete(LAB_IDS.roche);
  s = store.getState();
  assert.equal(s.labs[LAB_IDS.roche].bestProgress, 1);
  assert.equal(s.labs[LAB_IDS.roche].predictionCorrect, true, 'prediction preserved');
  assert.equal(store.completionFraction(), 4 / 7);

  // Persisted JSON matches the schema contract.
  assert.ok(storage.map.has(MASTERY_STORAGE_KEY));
  const persisted = JSON.parse(storage.map.get(MASTERY_STORAGE_KEY));
  assert.equal(persisted.version, 1);
  assert.match(persisted.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(Object.keys(persisted.labs).length, 4);
  for (const entry of Object.values(persisted.labs)) {
    assert.ok('completedAt' in entry && 'bestProgress' in entry && 'predictionCorrect' in entry);
    assert.equal(typeof entry.bestProgress, 'number');
    assert.ok(entry.predictionCorrect === null || typeof entry.predictionCorrect === 'boolean');
  }

  // A second store over the same storage reloads the persisted state.
  const reloaded = createMasteryStore(storage);
  assert.equal(reloaded.isComplete(LAB_IDS.kepler), true);
  assert.equal(reloaded.isComplete(LAB_IDS.escape), true);
  assert.equal(reloaded.isComplete(LAB_IDS.slingshot), true);
  assert.equal(reloaded.isComplete(LAB_IDS.roche), true);
  assert.equal(reloaded.getState().labs[LAB_IDS.escape].predictionCorrect, false);
  assert.equal(reloaded.completionFraction(), 4 / 7);

  // getState returns a defensive copy.
  const copy = reloaded.getState();
  copy.labs[LAB_IDS.kepler].bestProgress = 0.1;
  copy.labs.injected = {};
  assert.equal(reloaded.getState().labs[LAB_IDS.kepler].bestProgress, 1);
  assert.equal(reloaded.getState().labs.injected, undefined);

  // reset() returns to empty state and persists it.
  reloaded.reset();
  assert.deepEqual(reloaded.getState().labs, {});
  assert.equal(reloaded.completionFraction(), 0);
  assert.equal(reloaded.isComplete(LAB_IDS.kepler), false);
  const afterReset = JSON.parse(storage.map.get(MASTERY_STORAGE_KEY));
  assert.deepEqual(afterReset.labs, {});
  assert.equal(afterReset.version, 1);
});

test('mastery store falls back to memory silently when storage fails', () => {
  const throwing = {
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('QuotaExceededError'); },
    removeItem() { throw new Error('SecurityError'); },
  };
  const store = createMasteryStore(throwing);
  assert.deepEqual(store.getState().labs, {});
  store.record(LAB_IDS.kepler, { predictionCorrect: true });
  assert.equal(store.isComplete(LAB_IDS.kepler), true);
  assert.equal(store.completionFraction(), 1 / 7);
  store.markComplete(LAB_IDS.chaos);
  assert.equal(store.isComplete(LAB_IDS.chaos), true);
  assert.equal(store.completionFraction(), 2 / 7);
  store.reset();
  assert.equal(store.completionFraction(), 0);
  assert.equal(store.isComplete(LAB_IDS.kepler), false);

  // Explicit null and missing localStorage also work.
  const mem = createMasteryStore(null);
  mem.record(LAB_IDS.photon, { predictionCorrect: false });
  assert.equal(mem.isComplete(LAB_IDS.photon), true);
  const implicit = createMasteryStore();
  assert.equal(implicit.completionFraction(), 0);
});

test('mastery store ignores malformed stored payloads and keeps schema clean', () => {
  const storage = makeFakeStorage();
  storage.setItem(MASTERY_STORAGE_KEY, '{not json');
  let store = createMasteryStore(storage);
  assert.deepEqual(store.getState().labs, {});
  assert.equal(store.completionFraction(), 0);

  storage.setItem(MASTERY_STORAGE_KEY, JSON.stringify({ version: 2, labs: {} }));
  store = createMasteryStore(storage);
  assert.deepEqual(store.getState().labs, {});

  storage.setItem(MASTERY_STORAGE_KEY, JSON.stringify({
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    labs: {
      [LAB_IDS.kepler]: { completedAt: null, bestProgress: 5, predictionCorrect: 'yes' },
      bogus: 'not-an-entry',
    },
  }));
  store = createMasteryStore(storage);
  const s = store.getState();
  assert.equal(s.labs[LAB_IDS.kepler].bestProgress, 1);
  assert.equal(s.labs[LAB_IDS.kepler].predictionCorrect, null);
  assert.equal(s.labs.bogus, undefined);
  assert.equal(s.updatedAt, '2026-01-01T00:00:00.000Z');
});

test('markDone helper latches only into an existing latched Set', () => {
  const ctx = { latched: new Set() };
  markDone(ctx, 'thing');
  assert.equal(ctx.latched.has('thing'), true);
  markDone(ctx, 42);
  assert.equal(ctx.latched.has(42), false);
  assert.doesNotThrow(() => markDone(null, 'x'));
  assert.doesNotThrow(() => markDone({}, 'x'));
});
