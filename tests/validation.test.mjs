// Physics Lab — H1/M6 validation regression tests (node --test tests/).
// Strict share-payload bounds, prototype-key rejection, coincident-body
// guards, engine restore/addBody hardening, substeps/useBarnesHut and
// lab phase/prediction round-trips.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createEngine, pairwiseAccelerations, isValidBodyType,
} from '../src/engine.js';
import {
  encodeExperiment, decodeExperiment, buildShareURL,
} from '../src/physics-analytics.js';

function b64urlJson(value) {
  const json = typeof value === 'string' ? value : JSON.stringify(value);
  return `s=${Buffer.from(json, 'utf8').toString('base64url')}`;
}

function goodBody(overrides = {}) {
  return {
    id: 1, name: 'A', type: 'star', mass: 1000, radius: 12,
    pos: [0, 0, 0], vel: [0, 0, 0], color: 0xffb35c, temperature: 5800,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// H1: decoder bounds
// ---------------------------------------------------------------------------

test('H1: decoder rejects out-of-range mass/radius/pos/vel values', () => {
  const cases = [
    [{ mass: 0 }, 'mass zero'],
    [{ mass: -1 }, 'mass negative'],
    [{ mass: 1e9 + 1 }, 'mass above cap'],
    [{ mass: 1e12 }, 'mass huge'],
    [{ radius: 0 }, 'radius zero'],
    [{ radius: -3 }, 'radius negative'],
    [{ radius: 1e4 + 1 }, 'radius above cap'],
    [{ pos: [1e6 + 1, 0, 0] }, 'pos above cap'],
    [{ pos: [0, 0, -2e6] }, 'pos below cap'],
    [{ vel: [1e5 + 1, 0, 0] }, 'vel above cap'],
    [{ vel: [0, -1e6, 0] }, 'vel below cap'],
    [{ color: -1 }, 'color negative'],
    [{ color: 0x1000000 }, 'color above 24-bit'],
    [{ temperature: -1 }, 'temperature negative'],
  ];
  for (const [patch, label] of cases) {
    const payload = { v: 1, bodies: [goodBody(patch)] };
    assert.equal(decodeExperiment(b64urlJson(payload)), null, label);
  }
  // Boundary values are accepted.
  const ok = decodeExperiment(b64urlJson({
    v: 1, bodies: [goodBody({ mass: 1e9, radius: 1e4, pos: [1e6, 0, 0], vel: [1e5, 0, 0] })],
  }));
  assert.ok(ok && ok.bodies.length === 1, 'boundary values accepted');
});

test('H1: decoder rejects prototype-key body types and unknown types', () => {
  for (const type of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'prototype']) {
    const payload = { v: 1, bodies: [goodBody({ type })] };
    assert.equal(decodeExperiment(b64urlJson(payload)), null, `type=${type}`);
  }
  assert.equal(
    decodeExperiment(b64urlJson({ v: 1, bodies: [goodBody({ type: 'bogus' })] })), null,
    'unknown type rejected',
  );
  for (const type of ['star', 'planet', 'moon', 'blackhole', 'neutron', 'comet', 'asteroid']) {
    const dec = decodeExperiment(b64urlJson({ v: 1, bodies: [goodBody({ type })] }));
    assert.ok(dec && dec.bodies[0].type === type, `allowlisted type=${type}`);
  }
});

test('H1: decoder rejects out-of-range engine parameters', () => {
  const cases = [
    [{ G: 0 }, 'G zero'],
    [{ G: -60 }, 'G negative'],
    [{ G: 501 }, 'G above 500'],
    [{ softening: -0.1 }, 'softening negative'],
    [{ softening: 21 }, 'softening above 20'],
    [{ theta: 0.04 }, 'theta below 0.05'],
    [{ theta: 2.01 }, 'theta above 2.0'],
    [{ timescaleSlider: -1 }, 'timescale negative'],
    [{ timescaleSlider: 11 }, 'timescale above 10'],
    [{ simTime: -1 }, 'simTime negative'],
    [{ substeps: 0 }, 'substeps zero'],
    [{ substeps: 2.5 }, 'substeps fractional'],
    [{ substeps: 17 }, 'substeps above cap'],
    [{ useBarnesHut: 'yes' }, 'useBarnesHut non-boolean'],
  ];
  for (const [patch, label] of cases) {
    assert.equal(decodeExperiment(b64urlJson({ v: 1, ...patch })), null, label);
  }
  // In-range values pass.
  const ok = decodeExperiment(b64urlJson({
    v: 1, G: 500, softening: 20, theta: 0.05, timescaleSlider: 10,
    simTime: 0, substeps: 4, useBarnesHut: false,
  }));
  assert.ok(ok, 'boundary-valid engine params accepted');
  assert.equal(ok.substeps, 4);
  assert.equal(ok.useBarnesHut, false);
});

test('H1: decoder rejects coincident bodies only at zero softening', () => {
  const a = goodBody({ id: 1, pos: [10, 0, 0] });
  const b = goodBody({ id: 2, type: 'planet', mass: 1, radius: 2, pos: [10, 0, 0] });
  assert.equal(
    decodeExperiment(b64urlJson({ v: 1, softening: 0, bodies: [a, b] })), null,
    'coincident + softening 0 rejected',
  );
  const softOk = decodeExperiment(b64urlJson({ v: 1, softening: 2, bodies: [a, b] }));
  assert.ok(softOk && softOk.bodies.length === 2, 'coincident + softening > 0 accepted');
  const apart = decodeExperiment(b64urlJson({
    v: 1, softening: 0, bodies: [a, { ...b, pos: [11, 0, 0] }],
  }));
  assert.ok(apart, 'separated + softening 0 accepted');
});

test('H1 residual: decoder rejects coincident bodies when softening is omitted (effective 0)', () => {
  const a = goodBody({ id: 1, pos: [10, 0, 0] });
  const b = goodBody({ id: 2, type: 'planet', mass: 1, radius: 2, pos: [10, 0, 0] });
  // Omitted softening defaults to 0 on apply/restore, so decode must apply
  // the same coincident-body singularity check as explicit softening: 0.
  assert.equal(
    decodeExperiment(b64urlJson({ v: 1, bodies: [a, b] })), null,
    'coincident + softening omitted rejected',
  );
  const apart = decodeExperiment(b64urlJson({
    v: 1, bodies: [a, { ...b, pos: [11, 0, 0] }],
  }));
  assert.ok(apart && apart.bodies.length === 2, 'separated + softening omitted accepted');
  assert.equal(apart.softening, undefined, 'omitted softening stays omitted on success');
});

test('H1: engine addBody rejects prototype keys and clamps unsafe specs', () => {
  const e = createEngine();
  const body = e.addBody({
    type: 'constructor', mass: -5, radius: 1e9, pos: [1e9, 0, 0], vel: [0, 0, 1e9],
    color: -1, temperature: -50,
  });
  assert.equal(body.type, 'planet', 'prototype type falls back to planet');
  assert.equal(body.mass, 3, 'mass defaulted from planet');
  assert.equal(body.radius, 4, 'radius defaulted from planet');
  assert.deepEqual(body.pos, [0, 0, 0], 'unsafe pos defaulted');
  assert.deepEqual(body.vel, [0, 0, 0], 'unsafe vel defaulted');
  assert.equal(body.color, 0x2a9d8f);
  assert.equal(body.temperature, 280);

  for (const type of ['__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'bogus', 42, null, undefined]) {
    const b = e.addBody({ type, mass: undefined, radius: undefined });
    assert.equal(b.type, 'planet', `type=${String(type)} -> planet`);
  }
  assert.equal(isValidBodyType('constructor'), false);
  assert.equal(isValidBodyType('star'), true);
  assert.equal(isValidBodyType('__proto__'), false);
});

test('H1: engine restoreState enforces the same bounds (no partial apply)', () => {
  const e = createEngine();
  e.loadPreset('solar');
  const before = e.snapshotState({ includeDust: false });
  const base = {
    version: 1, simTime: 0, G: 60, softening: 2, theta: 0.7,
    bodies: [goodBody()],
  };
  const bad = [
    [{ ...base, G: 0 }, 'G zero'],
    [{ ...base, G: 501 }, 'G above 500'],
    [{ ...base, softening: -1 }, 'softening negative'],
    [{ ...base, softening: 21 }, 'softening above 20'],
    [{ ...base, theta: 0.01 }, 'theta below min'],
    [{ ...base, theta: 3 }, 'theta above max'],
    [{ ...base, simTime: -5 }, 'simTime negative'],
    [{ ...base, bodies: [goodBody({ mass: 0 })] }, 'mass zero'],
    [{ ...base, bodies: [goodBody({ mass: 2e9 })] }, 'mass above cap'],
    [{ ...base, bodies: [goodBody({ radius: 0 })] }, 'radius zero'],
    [{ ...base, bodies: [goodBody({ pos: [2e6, 0, 0] })] }, 'pos above cap'],
    [{ ...base, bodies: [goodBody({ vel: [0, 2e5, 0] })] }, 'vel above cap'],
    [{ ...base, bodies: [goodBody({ type: 'constructor' })] }, 'prototype type'],
    [{
      ...base, softening: 0,
      bodies: [goodBody({ id: 1 }), goodBody({ id: 2, type: 'planet' })],
    }, 'coincident at softening 0'],
  ];
  for (const [snap, label] of bad) {
    assert.equal(e.restoreState(snap), false, label);
    assert.equal(e.G, before.G, `${label}: G untouched`);
    assert.equal(e.bodies.length, before.bodies.length, `${label}: bodies untouched`);
    assert.equal(e.simTime, before.simTime, `${label}: simTime untouched`);
  }
  assert.equal(e.restoreState(base), true, 'valid snapshot restores');
});

test('H1: coincident bodies at zero softening never produce NaN', () => {
  const e = createEngine();
  e.softening = 0;
  e.addBody({ id: 1, type: 'planet', mass: 10, radius: 1, pos: [0, 0, 0], vel: [0, 0, 0] });
  e.addBody({ id: 2, type: 'planet', mass: 10, radius: 1, pos: [0, 0, 0], vel: [5, 0, 0] });
  e.step(0.01);
  for (const b of e.bodies) {
    assert.ok(b.pos.every(Number.isFinite), `finite pos for body ${b.id}`);
    assert.ok(b.vel.every(Number.isFinite), `finite vel for body ${b.id}`);
  }
  assert.ok(Number.isFinite(e.totalEnergy()), 'energy finite');

  // pairwiseAccelerations contract: coincident pair contributes zero.
  const acc = pairwiseAccelerations(
    [{ mass: 10, pos: [0, 0, 0] }, { mass: 10, pos: [0, 0, 0] }], 60, 0,
  );
  assert.deepEqual([...acc], [0, 0, 0, 0, 0, 0]);
});

// ---------------------------------------------------------------------------
// M6: round-trips
// ---------------------------------------------------------------------------

test('M6: substeps/useBarnesHut and lab phase/prediction round-trip', () => {
  const state = {
    v: 1, G: 60, softening: 0, theta: 0.7, substeps: 4, useBarnesHut: false,
    simTime: 3.25, running: true, mode: 'learn',
    bodies: [goodBody()],
    lab: {
      id: 'chaos', step: 2, phase: 'measure',
      prediction: { choiceId: 'diverge', correct: true },
    },
  };
  const dec = decodeExperiment(encodeExperiment(state));
  assert.ok(dec);
  assert.equal(dec.substeps, 4);
  assert.equal(dec.useBarnesHut, false);
  assert.deepEqual(dec.lab, {
    id: 'chaos', step: 2, phase: 'measure',
    prediction: { choiceId: 'diverge', correct: true },
  });
  // URL form round-trips too.
  const url = buildShareURL(state, 'http://localhost/');
  assert.deepEqual(decodeExperiment(url).lab, dec.lab);
  assert.equal(decodeExperiment(url).substeps, 4);
});

test('M6: encoder strips invalid lab prediction/phase instead of emitting them', () => {
  const dec = decodeExperiment(encodeExperiment({
    v: 1,
    lab: { id: 'chaos', step: 1, phase: 'bad phase!', prediction: { choiceId: 'bad id!', correct: true } },
  }));
  assert.ok(dec);
  assert.deepEqual(dec.lab, { id: 'chaos', step: 1 });
});

test('M6: decoded lab payloads with malformed phase/prediction are rejected', () => {
  assert.equal(decodeExperiment(b64urlJson({
    v: 1, lab: { id: 'chaos', phase: 'bad phase!' },
  })), null);
  assert.equal(decodeExperiment(b64urlJson({
    v: 1, lab: { id: 'chaos', prediction: { choiceId: 'bad id!' } },
  })), null);
  assert.equal(decodeExperiment(b64urlJson({
    v: 1, lab: { id: 'chaos', prediction: { correct: true } },
  })), null);
  assert.equal(decodeExperiment(b64urlJson({
    v: 1, lab: { id: 'chaos', prediction: { choiceId: 'diverge', correct: 'yes' } },
  })), null);
});
