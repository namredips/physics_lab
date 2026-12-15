// Physics Lab — curriculum regression tests for L5/L7
// (node --test tests/curriculum-regression.test.mjs).
// Lab 5 L4/L5 criteria require true-point proximity (not just equilateral
// error); Lab 6/7 criteria rely on real divergence/capture/sweep metrics
// with no simTime fallbacks; Photon Sphere debrief explains the ~28%
// inelastic energy drop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../src/engine.js';
import {
  getLab, createLabSession,
} from '../src/curriculum.js';

function drive(engine, session, seconds, dt = 0.05) {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) {
    engine.step(dt);
    session.observe();
  }
}

// ---------------------------------------------------------------------------
// L7 (Lab 5): proximity required, mirror point must fail
// ---------------------------------------------------------------------------

test('L7: Lab 5 Trojan criteria require proximity to the true L4/L5 points', () => {
  const engine = createEngine();
  const lab = getLab('lagrange');
  lab.setup(engine);
  const session = createLabSession(lab.id, engine);
  session.choosePrediction('librates');

  // Honest run: trojans librate near their points -> criteria met.
  drive(engine, session, 20);
  let ev = session.evaluate();
  assert.equal(ev.criteria.find((c) => c.id === 'l4-trojan-stable').met, true,
    `honest L4: ${ev.criteria.find((c) => c.id === 'l4-trojan-stable').detail}`);
  assert.equal(ev.criteria.find((c) => c.id === 'l5-trojan-stable').met, true,
    `honest L5: ${ev.criteria.find((c) => c.id === 'l5-trojan-stable').detail}`);

  // Mirror spoof: fresh session, swap the two trojans' positions. Each
  // still forms a perfect equilateral triangle (old test would pass), but
  // each is now at the WRONG point (L5 body at L4 and vice versa).
  const engine2 = createEngine();
  lab.setup(engine2);
  const l4 = engine2.getBody('lagrange-l4');
  const l5 = engine2.getBody('lagrange-l5');
  const tmp = l4.pos.slice();
  l4.pos = l5.pos.slice();
  l5.pos = tmp;
  const session2 = createLabSession(lab.id, engine2);
  session2.choosePrediction('librates');
  // Give simTime past the threshold WITHOUT real libration time (positions
  // are teleported; no stepping): criteria must still fail on proximity.
  engine2.simTime = 20;
  const ev2 = session2.evaluate();
  assert.equal(ev2.criteria.find((c) => c.id === 'l4-trojan-stable').met, false,
    'mirrored L4 (at true L5) must fail proximity');
  assert.equal(ev2.criteria.find((c) => c.id === 'l5-trojan-stable').met, false,
    'mirrored L5 (at true L4) must fail proximity');
});

// ---------------------------------------------------------------------------
// L7 (Lab 6): divergence metrics, no simTime shortcuts
// ---------------------------------------------------------------------------

test('L7: Lab 6 criteria need real growing divergence samples', () => {
  const engine = createEngine();
  const lab = getLab('chaos');
  lab.setup(engine, { loadPreset: (key) => engine.loadPreset(key) });
  const session = createLabSession(lab.id, engine);
  session.choosePrediction('diverge');

  // Frozen divergence (constant rms over time): twin-linked must NOT latch
  // on flat samples, and sensitive-dependence needs rms >= 1.
  let rms = 0.001;
  const flatTwin = { divergence: () => ({ rms }) };
  session.observe(flatTwin);
  for (let i = 0; i < 30; i++) {
    engine.step(0.06);
    session.observe();
  }
  let ev = session.evaluate();
  assert.equal(ev.criteria.find((c) => c.id === 'twin-linked').met, false,
    'flat divergence must not count as linked growth');

  // Now grow rms for real: criteria latch on measured values only.
  session.onRewind();
  session.choosePrediction('diverge'); // already locked; keeps state sane
  rms = 0.001;
  session.observe(flatTwin);
  for (let i = 0; i < 60; i++) {
    engine.step(0.06);
    rms = Math.min(20, rms * 1.35);
    session.observe();
  }
  ev = session.evaluate();
  assert.equal(ev.criteria.find((c) => c.id === 'twin-linked').met, true);
  assert.equal(ev.criteria.find((c) => c.id === 'divergence-grows').met, true);
  assert.equal(ev.criteria.find((c) => c.id === 'sensitive-dependence').met, true);
});

// ---------------------------------------------------------------------------
// L7 (Lab 7): sweep/capture metrics, no simTime fallbacks
// ---------------------------------------------------------------------------

test('L7: Lab 7 photon criteria need measured sweep and real capture evidence', () => {
  const engine = createEngine();
  const lab = getLab('photon-sphere');
  lab.setup(engine);
  const session = createLabSession(lab.id, engine);
  session.choosePrediction('captured');

  // No observe() calls: sweep never accumulates, skydiver never "seen".
  // Even with simTime forced past every old threshold, nothing may latch.
  engine.simTime = 10;
  let ev = session.evaluate();
  assert.equal(ev.criteria.find((c) => c.id === 'extreme-speed').met, false,
    'no sweep -> no extreme-speed latch');
  assert.equal(ev.criteria.find((c) => c.id === 'photon-sphere-orbit').met, false,
    'no sweep -> no photon-sphere latch');
  assert.equal(ev.criteria.find((c) => c.id === 'horizon-capture').met, false,
    'unseen skydiver -> no capture latch');

  // Real drive: probe completes laps (sweep accumulates) and the skydiver
  // is genuinely observed then consumed.
  const engine2 = createEngine();
  lab.setup(engine2);
  const session2 = createLabSession(lab.id, engine2);
  session2.choosePrediction('captured');
  drive(engine2, session2, 4, 1 / 120);
  ev = session2.evaluate();
  assert.equal(ev.criteria.find((c) => c.id === 'extreme-speed').met, true);
  assert.equal(ev.criteria.find((c) => c.id === 'horizon-capture').met, true,
    `real capture latches: ${ev.criteria.find((c) => c.id === 'horizon-capture').detail}`);
});

// ---------------------------------------------------------------------------
// L5: photon-sphere debrief energy note
// ---------------------------------------------------------------------------

test('L5: Photon Sphere debrief explains the ~28% inelastic energy drop', () => {
  const lab = getLab('photon-sphere');
  const text = [lab.debrief.heading, ...lab.debrief.paragraphs, lab.debrief.takeaway].join('\n');
  assert.match(text, /28\s*%/, 'debrief names the ~28% drop');
  assert.match(text, /inelastic/i, 'debrief says inelastic capture');
  assert.match(text, /horizon/i, 'debrief references the horizon');
  assert.match(text, /momentum-weighted|momentum weighted/i, 'momentum-weighted survivor velocity');
});
