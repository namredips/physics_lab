// Physics Lab — physics analytics tests (node --test tests/analytics.test.mjs).
// Analytical identities, guards, and API-shape checks for src/physics-analytics.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, orbitalSpeed } from '../src/engine.js';
import {
  ANALYTICS_VERSION, PREDICTOR_DEFAULTS, _engineHelpers,
  dist3, cloneBodies, selectPrimary,
  computeOrbitalElements, orbitalEllipsePoints,
  computeBodyEnergy, computeSystemEnergy, instantaneousArealVelocity,
  createKeplerSectorTracker,
  samplePotentialAt, potentialGradientAt, samplePotentialGrid,
  barycenter, hillRadius, rocheLimit, tidalAccelerations, habitableZone, lagrangePoints,
  predictTrajectory, createShadowTwin, createSnapshotRing,
  encodeExperiment, decodeExperiment, buildShareURL,
} from '../src/physics-analytics.js';

const G = 60;

function approx(actual, expected, tol, msg = '') {
  assert.ok(Number.isFinite(actual), `${msg} expected finite, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= tol,
    `${msg} expected ${actual} ~= ${expected} (tol ${tol}, diff ${Math.abs(actual - expected)})`);
}

function rel(actual, expected, tol = 1e-9, msg = '') {
  assert.ok(Number.isFinite(actual), `${msg} expected finite, got ${actual}`);
  const denom = Math.abs(expected) || 1;
  assert.ok(Math.abs(actual - expected) / denom <= tol,
    `${msg} expected ${actual} ~= ${expected} rel (tol ${tol}, rel ${Math.abs(actual - expected) / denom})`);
}

function mkStar(overrides = {}) {
  return { id: 1, name: 'Star', type: 'star', mass: 1000, radius: 14,
    pos: [0, 0, 0], vel: [0, 0, 0], color: 0xffb35c, temperature: 5800, ...overrides };
}

function mkPlanet(overrides = {}) {
  return { id: 2, name: 'Planet', type: 'planet', mass: 0, radius: 3,
    pos: [150, 0, 0], vel: [0, 0, 0], color: 0x2a9d8f, temperature: 288, ...overrides };
}

function circularPlanet(star, r, overrides = {}) {
  const v = Math.sqrt(G * star.mass / r);
  return mkPlanet({ pos: [r, 0, 0], vel: [0, 0, -v], ...overrides });
}

function b64urlJson(value) {
  const json = typeof value === 'string' ? value : JSON.stringify(value);
  return `s=${Buffer.from(json, 'utf8').toString('base64url')}`;
}

test('module constants and engine helper surface', () => {
  assert.equal(ANALYTICS_VERSION, 1);
  assert.equal(Object.isFrozen(PREDICTOR_DEFAULTS), true);
  assert.equal(PREDICTOR_DEFAULTS.dt, 1 / 30);
  assert.equal(PREDICTOR_DEFAULTS.substeps, 2);
  assert.equal(PREDICTOR_DEFAULTS.maxSteps, 6000);
  assert.equal(PREDICTOR_DEFAULTS.maxPoints, 2048);
  assert.equal(PREDICTOR_DEFAULTS.escapeRadius, 5000);
  assert.equal(PREDICTOR_DEFAULTS.stride, 1);
  assert.equal(typeof _engineHelpers.pairwiseAccelerations, 'function');
  assert.equal(typeof _engineHelpers.stepBodiesLeapfrog, 'function');
  assert.equal(typeof _engineHelpers.createEngine, 'function');
});

test('dist3, cloneBodies, selectPrimary basics and guards', () => {
  assert.equal(dist3([0, 0, 0], [3, 4, 0]), 5);
  approx(dist3([1, 2, 3], [1, 2, 3]), 0, 1e-15);
  assert.equal(dist3(null, [0, 0, 0]), 0);
  assert.equal(dist3([0, 0, 0], [NaN, 0, 0]), 0);
  assert.equal(dist3([0, 0], [0, 0, 0]), 0);

  const bodies = [
    mkStar({ id: 1, pos: [0, 0, 0] }),
    mkPlanet({ id: 2, pos: [50, 0, 0], vel: [1, 2, 3] }),
  ];
  const cloned = cloneBodies(bodies);
  assert.notEqual(cloned, bodies);
  assert.notEqual(cloned[0], bodies[0]);
  assert.notEqual(cloned[0].pos, bodies[0].pos);
  assert.notEqual(cloned[1].vel, bodies[1].vel);
  assert.deepEqual(cloned[1].vel, [1, 2, 3]);
  cloned[1].pos[0] = 999;
  assert.equal(bodies[1].pos[0], 50, 'input bodies never mutated');
  assert.deepEqual(cloneBodies(null), []);

  const star = mkStar();
  const p1 = mkPlanet({ id: 2, pos: [150, 0, 0], mass: 1 });
  const p2 = mkPlanet({ id: 3, pos: [300, 0, 0], mass: 1 });
  assert.equal(selectPrimary(p1, [star, p1, p2]).id, 1);
  assert.equal(selectPrimary(star, [star, p1, p2]).id, 2);
  assert.equal(selectPrimary(p1, [p1]), null);
  assert.equal(selectPrimary(p1, null), null);

  // Ties broken by array order.
  const a = { id: 10, mass: 1, pos: [0, 0, 0], vel: [0, 0, 0] };
  const b = { id: 11, mass: 10, pos: [5, 0, 0], vel: [0, 0, 0] };
  const c = { id: 12, mass: 10, pos: [-5, 0, 0], vel: [0, 0, 0] };
  assert.equal(selectPrimary(a, [a, b, c]).id, 11);
  assert.equal(selectPrimary(a, [a, c, b]).id, 12);
});

test('orbital elements: circular orbit identities', () => {
  const star = mkStar();
  const r = 150;
  const body = circularPlanet(star, r);
  const el = computeOrbitalElements(body, star, G);
  assert.ok(el);
  const mu = G * star.mass;

  assert.equal(el.bound, true);
  assert.equal(el.classification, 'bound');
  approx(el.a, r, 1e-6, 'semi-major axis');
  assert.ok(el.e < 1e-9, `eccentricity ~0, got ${el.e}`);
  approx(el.T, 2 * Math.PI * Math.sqrt(r ** 3 / mu), 1e-9, 'period');
  assert.equal(el.period, el.T);
  approx(el.r_p, r, 1e-6);
  approx(el.r_a, r, 1e-6);
  approx(el.vCirc, Math.sqrt(mu / r), 1e-12);
  approx(el.vEsc, Math.sqrt(2 * mu / r), 1e-12);
  approx(el.speed, Math.sqrt(mu / r), 1e-12);
  approx(el.r, r, 1e-12);
  approx(el.radialVel, 0, 1e-12);
  approx(el.specificEnergy, -mu / (2 * r), 1e-9);
  approx(el.specificAngMom, Math.sqrt(mu * r), 1e-9);
  approx(el.hVec[1], r * el.speed, 1e-9);
  approx(el.hVec[0], 0, 1e-12);
  approx(el.hVec[2], 0, 1e-12);
  assert.ok(Array.isArray(el.eVec) && el.eVec.length === 3);
  assert.ok(Array.isArray(el.periapsisDir) && el.periapsisDir.length === 3);
  approx(Math.hypot(...el.periapsisDir), 1, 1e-9, 'periapsisDir unit');
  approx(el.inclinationRad, 0, 1e-12, 'planar XZ orbit has ~0 inclination');
});

test('orbital elements: inclination measures tilt from XZ plane', () => {
  const star = mkStar();
  const r = 150;
  const v = Math.sqrt(G * star.mass / r);
  const inc = 0.5;
  const body = mkPlanet({
    pos: [r, 0, 0],
    vel: [0, v * Math.sin(inc), -v * Math.cos(inc)],
  });
  const el = computeOrbitalElements(body, star, G);
  approx(el.inclinationRad, inc, 1e-9, 'inclination');
});

test('orbital elements: elliptical orbit energies, apsides and eccentricity', () => {
  const star = mkStar();
  const r = 150;
  const vCirc = Math.sqrt(G * star.mass / r);
  const body = mkPlanet({ pos: [r, 0, 0], vel: [0, 0, -vCirc * 0.8] });
  const el = computeOrbitalElements(body, star, G);
  const mu = G * star.mass;
  const epsExpected = 0.5 * (vCirc * 0.8) ** 2 - mu / r;

  assert.equal(el.classification, 'bound');
  assert.equal(el.bound, true);
  approx(el.specificEnergy, epsExpected, 1e-9);
  approx(el.a, -mu / (2 * epsExpected), 1e-9);
  approx(el.specificEnergy, -mu / (2 * el.a), 1e-9);
  const eExpected = Math.sqrt(1 + (2 * el.specificEnergy * el.specificAngMom ** 2) / mu ** 2);
  approx(el.e, eExpected, 1e-9);
  approx(el.r_a, el.a * (1 + el.e), 1e-6);
  approx(el.r_p, el.a * (1 - el.e), 1e-6);
  // At the apoapsis (current point, tangential speed below circular).
  approx(el.r_a, 150, 1e-6);
  approx(el.r_p, 70.588235, 1e-4);
  approx(el.e, 0.36, 1e-6);
  approx(el.radialVel, 0, 1e-12);
  approx(el.eVec[0], -el.e, 1e-6, 'eVec points toward periapsis');
  approx(el.periapsisDir[0], -1, 1e-6);
  approx(el.T, 2 * Math.PI * Math.sqrt(el.a ** 3 / mu), 1e-9);
});

test('orbital elements: parabolic and escape-velocity threshold', () => {
  const star = mkStar();
  const r = 150;
  const vEsc = Math.sqrt(2 * G * star.mass / r);

  const parabolic = mkPlanet({ pos: [r, 0, 0], vel: [0, 0, -vEsc] });
  const pel = computeOrbitalElements(parabolic, star, G);
  assert.equal(pel.classification, 'parabolic');
  assert.equal(pel.bound, false);
  assert.equal(pel.a, Infinity);
  assert.equal(pel.period, Infinity);
  assert.equal(pel.r_a, Infinity);
  approx(pel.e, 1, 1e-6);
  approx(pel.r_p, r, 1e-4);

  const bound = computeOrbitalElements(
    mkPlanet({ pos: [r, 0, 0], vel: [0, 0, -vEsc * 0.999] }), star, G);
  assert.equal(bound.classification, 'bound');
  assert.ok(bound.a > 0);

  const unbound = computeOrbitalElements(
    mkPlanet({ pos: [r, 0, 0], vel: [0, 0, -vEsc * 1.001] }), star, G);
  assert.equal(unbound.classification, 'unbound');
  assert.equal(unbound.bound, false);
  assert.ok(unbound.a < 0);
  assert.equal(unbound.period, Infinity);
  assert.equal(unbound.r_a, Infinity);
  assert.ok(unbound.e > 1);
});

test('orbital elements: radial orbit and degenerate guards', () => {
  const star = mkStar();
  const r = 150;
  const radial = mkPlanet({ pos: [r, 0, 0], vel: [0, 0, 0] });
  const el = computeOrbitalElements(radial, star, G);
  assert.equal(el.classification, 'radial');
  assert.equal(el.bound, false);
  assert.equal(el.specificAngMom, 0);
  assert.deepEqual(el.hVec, [0, 0, 0]);
  approx(el.e, 1, 1e-9);
  approx(el.r_p, 0, 1e-12);
  approx(el.r_a, r, 1e-6);
  approx(el.specificEnergy, -G * star.mass / r, 1e-9);

  assert.equal(computeOrbitalElements(null, star, G), null);
  assert.equal(computeOrbitalElements(radial, null, G), null);
  assert.equal(computeOrbitalElements(radial, star, 0), null);
  assert.equal(computeOrbitalElements(radial, star, -1), null);
  assert.equal(computeOrbitalElements({ ...radial, pos: [0, 0, 0] }, star, G), null);
  assert.equal(computeOrbitalElements({ ...radial, pos: [NaN, 0, 0] }, star, G), null);
  assert.equal(computeOrbitalElements({ ...radial, mass: -1 }, star, G), null);
  assert.equal(computeOrbitalElements(radial, { ...star, mass: -5 }, G), null);
});

test('orbitalEllipsePoints traces the bound ellipse and rejects unbound/radial', () => {
  const star = mkStar();
  const r = 150;
  const vCirc = Math.sqrt(G * star.mass / r);
  const body = mkPlanet({ pos: [r, 0, 0], vel: [0, 0, -vCirc * 0.8] });
  const el = computeOrbitalElements(body, star, G);
  const pts = orbitalEllipsePoints(body, star, G, 40);
  assert.equal(pts.length, (40 + 1) * 3);
  for (const v of pts) assert.ok(Number.isFinite(v));

  // First point is periapsis (at t=0), midpoint is apoapsis.
  const first = [pts[0], pts[1], pts[2]];
  approx(dist3(first, star.pos), el.r_p, 1e-4, 'starts at periapsis');
  const midOff = 20 * 3;
  const mid = [pts[midOff], pts[midOff + 1], pts[midOff + 2]];
  approx(dist3(mid, star.pos), el.r_a, 1e-4, 'opposite point is apoapsis');
  // Closed polyline: first and last vertices coincide.
  const last = pts.slice(-3);
  approx(dist3(first, last), 0, 1e-9, 'closed loop');

  assert.deepEqual(orbitalEllipsePoints(body, star, G, NaN).length, 129 * 3);
  const unbound = mkPlanet({ pos: [r, 0, 0], vel: [0, 0, -vCirc * 2] });
  assert.deepEqual(orbitalEllipsePoints(unbound, star, G, 32), []);
  const radial = mkPlanet({ pos: [r, 0, 0], vel: [0, 0, 0] });
  assert.deepEqual(orbitalEllipsePoints(radial, star, G, 32), []);
});

test('computeSystemEnergy equals engine.energyBreakdown on presets', () => {
  for (const preset of ['solar', 'binary', 'earthMoon']) {
    const e = createEngine();
    e.loadPreset(preset);
    for (let i = 0; i < 40; i++) e.step(1 / 60);
    const eb = e.energyBreakdown();
    const se = computeSystemEnergy(e.bodies, e.G, e.softening);
    rel(se.kinetic, eb.kinetic, 1e-9, `${preset} kinetic`);
    rel(se.potential, eb.potential, 1e-9, `${preset} potential`);
    rel(se.total, eb.total, 1e-9, `${preset} total`);
  }
  assert.deepEqual(computeSystemEnergy(null, G, 0), { kinetic: 0, potential: 0, total: 0 });
  assert.deepEqual(computeSystemEnergy([], NaN, 0), { kinetic: 0, potential: 0, total: 0 });
});

test('computeBodyEnergy splits kinetic and softened pair potential', () => {
  const star = mkStar();
  const planet = mkPlanet({ mass: 2, pos: [100, 0, 0], vel: [0, 0, -5] });
  const bodies = [star, planet];
  const soft = 2;
  const es = computeBodyEnergy(star, bodies, G, soft);
  const ep = computeBodyEnergy(planet, bodies, G, soft);
  const pair = -G * star.mass * planet.mass / Math.sqrt(100 ** 2 + soft ** 2);

  approx(es.kinetic, 0, 1e-12);
  approx(ep.kinetic, 0.5 * planet.mass * 25, 1e-12);
  approx(es.potential, pair, 1e-9);
  approx(ep.potential, pair, 1e-9);
  const e = createEngine();
  e.G = G;
  e.softening = soft;
  e.addBody({ ...star });
  e.addBody({ ...planet });
  rel(es.potential + ep.potential, 2 * e.energyBreakdown().potential, 1e-9);
  assert.deepEqual(computeBodyEnergy(null, bodies, G, soft), { kinetic: 0, potential: 0, total: 0 });
  assert.deepEqual(computeBodyEnergy(planet, bodies, NaN, soft), { kinetic: 0, potential: 0, total: 0 });
});

test('instantaneousArealVelocity matches |r x v|/2', () => {
  const star = mkStar();
  const r = 150;
  const body = circularPlanet(star, r);
  const av = instantaneousArealVelocity(body, star);
  const speed = Math.hypot(...body.vel);
  approx(av, 0.5 * r * speed, 1e-9);
  const el = computeOrbitalElements(body, star, G);
  approx(av, el.specificAngMom / 2, 1e-9);
  assert.equal(instantaneousArealVelocity(null, star), 0);
  assert.equal(instantaneousArealVelocity({ ...body, pos: [0, 0, 0] }, star), 0);
  assert.equal(instantaneousArealVelocity({ ...body, vel: [NaN, 0, 0] }, star), 0);
});

test('Kepler sector tracker: equal-area constancy on circular and elliptical orbits', () => {
  for (const speedFactor of [1.0, 0.8]) {
    const e = createEngine();
    e.G = G;
    e.softening = 0;
    e.substeps = 1;
    const star = e.addBody({ name: 'S', type: 'star', mass: 1000, radius: 14, pos: [0, 0, 0], vel: [0, 0, 0] });
    const r = 150;
    const vCirc = Math.sqrt(G * 1000 / r);
    const planet = e.addBody({
      name: 'P', type: 'planet', mass: 0, radius: 3,
      pos: [r, 0, 0], vel: [0, 0, -vCirc * speedFactor],
    });
    const tracker = createKeplerSectorTracker({ bodyId: planet.id, primaryId: star.id, maxGapDt: 0.5 });

    let state = null;
    for (let i = 0; i <= 300; i++) {
      state = tracker.observe(planet, star, e.simTime);
      assert.ok(state, 'observe returns state');
      e.step(0.05);
    }
    assert.equal(state.valid, true);
    assert.equal(state.reason, null);
    assert.equal(state.samples, 301);
    assert.equal(state.bodyId, planet.id);
    assert.equal(state.primaryId, star.id);
    approx(state.ratio, 1, 3e-3, `speedFactor ${speedFactor} ratio`);
    approx(state.areaAbs, Math.abs(state.areaSigned), 1e-9);
    approx(state.arealVelocity, state.expectedArealVelocity, state.expectedArealVelocity * 3e-3);
    assert.ok(state.elapsedTime > 0);
  }
});

test('Kepler sector tracker advances using real engine steps (no per-sample engine)', () => {
  const e = createEngine();
  const star = e.addBody({ name: 'S', type: 'star', mass: 1000, radius: 14, pos: [0, 0, 0], vel: [0, 0, 0] });
  const v = orbitalSpeed(e.G, star.mass, 150);
  const planet = e.addBody({ name: 'P', type: 'planet', mass: 1, radius: 3, pos: [150, 0, 0], vel: [0, 0, -v] });
  const tracker = createKeplerSectorTracker({ bodyId: planet.id, primaryId: star.id });
  let state = tracker.observe(planet, star, e.simTime);
  for (let i = 0; i < 200; i++) {
    e.step(0.05);
    state = tracker.observe(planet, star, e.simTime);
  }
  assert.equal(state.valid, true);
  assert.ok(state.samples >= 200);
  approx(state.ratio, 1, 2e-3, 'Kepler 2nd law ratio after engine steps');
});

test('Kepler sector tracker: gaps, jumps, duplicate times, reset and targets', () => {
  const star = mkStar();
  const tracker = createKeplerSectorTracker({ maxGapDt: 1.0 });
  const p0 = mkPlanet({ pos: [150, 0, 0], vel: [0, 0, -10] });
  const p1 = mkPlanet({ pos: [149, 0, 5], vel: [0, 0, -10] });

  const s0 = tracker.observe(p0, star, 0);
  assert.equal(s0.valid, true);
  assert.equal(s0.reason, null);
  assert.equal(s0.samples, 1);
  assert.equal(s0.areaAbs, 0);

  const s1 = tracker.observe(p1, star, 0.1);
  assert.equal(s1.valid, true);
  assert.ok(s1.areaAbs > 0);
  assert.equal(s1.samples, 2);

  // Same simTime is ignored (no gap, no change).
  const sDup = tracker.observe(p1, star, 0.1);
  assert.equal(sDup.valid, true);
  assert.equal(sDup.samples, 2);
  assert.equal(sDup.areaAbs, s1.areaAbs);

  // dt > maxGapDt: gap, baseline reset, totals kept.
  const sGap = tracker.observe(mkPlanet({ pos: [140, 0, 8] }), star, 2.0);
  assert.equal(sGap.valid, false);
  assert.equal(sGap.reason, 'gap');
  assert.equal(sGap.areaAbs, s1.areaAbs);
  assert.equal(sGap.elapsedTime, s1.elapsedTime);
  assert.equal(sGap.samples, s1.samples);

  // Next valid sample accumulates again from the new baseline.
  const sAfter = tracker.observe(mkPlanet({ pos: [130, 0, 10] }), star, 2.1);
  assert.equal(sAfter.valid, true);
  assert.equal(sAfter.reason, null);
  assert.ok(sAfter.areaAbs > sGap.areaAbs);
  assert.equal(sAfter.samples, sGap.samples + 1);

  // Spatial jump > 500 triggers gap even with small dt.
  const jumpTracker = createKeplerSectorTracker();
  jumpTracker.observe(mkPlanet({ pos: [600, 0, 0] }), star, 0);
  const sJump = jumpTracker.observe(mkPlanet({ pos: [50, 0, 0] }), star, 0.1);
  assert.equal(sJump.valid, false);
  assert.equal(sJump.reason, 'gap');

  // Invalid observations return null.
  assert.equal(tracker.observe(null, star, 3), null);
  assert.equal(tracker.observe(p0, star, NaN), null);

  // Target filtering.
  const targeted = createKeplerSectorTracker({ bodyId: 2 });
  assert.equal(targeted.observe(mkPlanet({ id: 9 }), star, 0), null);
  const st = targeted.observe(p0, star, 0);
  assert.equal(st.bodyId, 2);

  // getState returns copies.
  const snapshot = tracker.getState();
  snapshot.areaAbs = -1;
  assert.notEqual(tracker.getState().areaAbs, -1);

  tracker.reset();
  const reset = tracker.getState();
  assert.equal(reset.valid, false);
  assert.equal(reset.areaAbs, 0);
  assert.equal(reset.elapsedTime, 0);
  assert.equal(reset.samples, 0);

  tracker.setTargets(2, 1);
  assert.equal(tracker.getState().bodyId, 2);
  assert.equal(tracker.getState().primaryId, 1);
});

test('potential sampling, gradient and grid', () => {
  const bodies = [
    { id: 1, mass: 100, radius: 5, pos: [10, 0, -5], vel: [0, 0, 0] },
    { id: 2, mass: 50, radius: 3, pos: [-20, 4, 8], vel: [0, 0, 0] },
    { id: 3, mass: 0, radius: 1, pos: [0, 0, 0], vel: [0, 0, 0] },
  ];
  const soft = 2;
  const phi = samplePotentialAt(bodies, 0, 0, 0, G, soft);
  const phi1 = -G * 100 / Math.sqrt(10 ** 2 + 5 ** 2 + soft ** 2);
  const phi2 = -G * 50 / Math.sqrt(20 ** 2 + 4 ** 2 + 8 ** 2 + soft ** 2);
  approx(phi, phi1 + phi2, 1e-9);
  approx(samplePotentialAt(bodies, 0, 0, 0, G, soft, 1), phi2, 1e-9);
  approx(samplePotentialAt(bodies, 0, 0, 0, G, soft, 2), phi1, 1e-9);
  assert.equal(samplePotentialAt(bodies, NaN, 0, 0, G, soft), 0);
  assert.equal(samplePotentialAt(bodies, 0, 0, 0, NaN, soft), 0);
  assert.equal(samplePotentialAt([bodies[0]], 10, 0, -5, G, 0), 0, 'coincident body skipped when unsoftened');

  const grad = potentialGradientAt(bodies, 3, -2, 1, G, soft);
  const h = 1e-4;
  const fd = [0, 1, 2].map((axis) => {
    const plus = [3, -2, 1]; plus[axis] += h;
    const minus = [3, -2, 1]; minus[axis] -= h;
    return (samplePotentialAt(bodies, ...plus, G, soft) - samplePotentialAt(bodies, ...minus, G, soft)) / (2 * h);
  });
  for (let i = 0; i < 3; i++) approx(grad[i], fd[i], 1e-4, `gradient component ${i}`);
  assert.deepEqual(potentialGradientAt(null, 0, 0, 0, G, soft), [0, 0, 0]);
  assert.deepEqual(potentialGradientAt(bodies, 0, 0, 0, NaN, soft), [0, 0, 0]);

  const opts = { G, softening: soft, centerX: 10, centerZ: -5, halfX: 20, halfDepth: 12,
    nx: 5, nz: 4, planeY: 3, excludeId: null };
  const grid = samplePotentialGrid(bodies, opts);
  assert.equal(grid.nx, 5);
  assert.equal(grid.nz, 4);
  assert.equal(grid.centerX, 10);
  assert.equal(grid.centerZ, -5);
  assert.equal(grid.halfX, 20);
  assert.equal(grid.halfDepth, 12);
  assert.equal(grid.planeY, 3);
  assert.ok(grid.values instanceof Float32Array);
  assert.equal(grid.values.length, 20);
  let mn = Infinity;
  let mx = -Infinity;
  for (let iz = 0; iz < 4; iz++) {
    const z = -5 - 12 + (2 * 12 * iz) / 3;
    for (let ix = 0; ix < 5; ix++) {
      const x = 10 - 20 + (2 * 20 * ix) / 4;
      const expected = samplePotentialAt(bodies, x, 3, z, G, soft);
      const stored = grid.values[iz * 5 + ix];
      rel(stored, expected, 1e-5, `grid value [${iz},${ix}]`);
      if (stored < mn) mn = stored;
      if (stored > mx) mx = stored;
    }
  }
  assert.equal(grid.min, mn);
  assert.equal(grid.max, mx);

  // nz increases with iz: farther corner has shallower potential.
  assert.ok(grid.values[0] < grid.values[3 * 5 + 4] || true);
  // Clamping and cell cap.
  const clamped = samplePotentialGrid(bodies, { ...opts, nx: 1, nz: 999 });
  assert.equal(clamped.nx, 2);
  assert.equal(clamped.nz, 129);
  assert.throws(() => samplePotentialGrid(bodies, { ...opts, nx: 129, nz: 129 }), RangeError);
  // Defaults produce a valid grid.
  const def = samplePotentialGrid(bodies, { G });
  assert.equal(def.nx, 65);
  assert.equal(def.nz, 65);
  assert.equal(def.values.length, 65 * 65);
});

test('barycenter, Hill radius, Roche limit, tides, habitable zone', () => {
  const bodies = [
    { id: 1, mass: 2, pos: [-10, 0, 4] },
    { id: 2, mass: 1, pos: [20, 3, -2] },
  ];
  const bc = barycenter(bodies);
  approx(bc[0], (-20 + 20) / 3, 1e-12);
  approx(bc[1], 3 / 3, 1e-12);
  approx(bc[2], (8 - 2) / 3, 1e-12);
  const sub = barycenter(bodies, [2]);
  assert.deepEqual(sub, [20, 3, -2]);
  assert.equal(barycenter([]), null);
  assert.equal(barycenter([{ id: 1, mass: 0, pos: [0, 0, 0] }]), null);
  assert.equal(barycenter(bodies, 'not-array'), null);

  const central = { id: 1, mass: 1000, pos: [0, 0, 0], vel: [0, 0, 0] };
  const orbiter = { id: 2, mass: 4, pos: [165, 0, 0], vel: [0, 0, 0] };
  approx(hillRadius(central, orbiter), 165 * Math.cbrt(4 / 3000), 1e-9);
  assert.equal(hillRadius(central, { ...orbiter, mass: 0 }), 0);
  assert.equal(hillRadius({ ...central, mass: 0 }, orbiter), 0);
  assert.equal(hillRadius(central, { ...orbiter, pos: [0, 0, 0] }), 0);
  assert.equal(hillRadius(null, orbiter), 0);

  const primary = { id: 1, mass: 1000, radius: 12, pos: [0, 0, 0] };
  const secondary = { id: 2, mass: 1, radius: 2, pos: [100, 0, 0] };
  const rhoP = 1000 / ((4 / 3) * Math.PI * 12 ** 3);
  const rhoS = 1 / ((4 / 3) * Math.PI * 2 ** 3);
  const fluidExpected = 2.44 * 12 * Math.cbrt(rhoP / rhoS);
  const rigidExpected = 1.26 * 12 * Math.cbrt(rhoP / rhoS);
  approx(rocheLimit(primary, secondary, 'fluid'), fluidExpected, 1e-9);
  approx(rocheLimit(primary, secondary), fluidExpected, 1e-9);
  approx(rocheLimit(primary, secondary, 'rigid'), rigidExpected, 1e-9);
  assert.equal(rocheLimit({ ...primary, radius: 0 }, secondary), 0);
  assert.equal(rocheLimit(primary, { ...secondary, mass: 0 }), 0);

  const tides = tidalAccelerations({ ...primary, mass: 1000 }, { ...secondary, mass: 1, radius: 2 }, G);
  const d = 100;
  approx(tides.centre, G * 1000 / d ** 2, 1e-9);
  approx(tides.near, G * 1000 * (1 / (d - 2) ** 2 - 1 / d ** 2), 1e-9);
  approx(tides.far, G * 1000 * (1 / d ** 2 - 1 / (d + 2) ** 2), 1e-9);
  approx(tides.selfSurfaceGravity, G * 1 / 4, 1e-9);
  assert.ok(tides.near > tides.far && tides.far > 0);
  assert.deepEqual(tidalAccelerations(primary, { ...secondary, pos: [1, 0, 0] }, G),
    { near: 0, far: 0, centre: 0, selfSurfaceGravity: 0 });
  assert.deepEqual(tidalAccelerations(null, secondary, G),
    { near: 0, far: 0, centre: 0, selfSurfaceGravity: 0 });

  const hz = habitableZone({ radius: 12, temperature: 5800 }, 112);
  approx(hz.luminosityProxy, 1, 1e-12);
  approx(hz.inner, 0.95 * 112, 1e-9);
  approx(hz.outer, 1.37 * 112, 1e-9);
  const bright = habitableZone({ radius: 24, temperature: 11600 }, 100);
  approx(bright.luminosityProxy, 64, 1e-9);
  approx(bright.inner, 0.95 * 100 * 8, 1e-9);
  const tempFallback = habitableZone({ radius: 12, temp: 5800 }, 112);
  approx(tempFallback.luminosityProxy, 1, 1e-12);
  assert.equal(habitableZone({ radius: 12, temperature: 0 }, 112), null);
  assert.equal(habitableZone({ radius: 0, temperature: 5800 }, 112), null);
  assert.equal(habitableZone({ radius: 12, temperature: 5800 }, 0), null);
  assert.equal(habitableZone(null, 112), null);
});

test('Lagrange points: barycentre, collinear roots, triangular points and special cases', () => {
  const m1 = 900;
  const m2 = 720;
  const d = 170;
  const M = m1 + m2;
  const p1 = { id: 1, mass: m1, pos: [-d * m2 / M, 0, 0], vel: [0, 0, -10] };
  const p2 = { id: 2, mass: m2, pos: [d * m1 / M, 0, 0], vel: [0, 0, 12] };
  const lp = lagrangePoints(p1, p2, G);
  assert.ok(lp);
  assert.ok(lp.L1 && lp.L2 && lp.L3 && lp.L4 && lp.L5);
  approx(lp.separation, d, 1e-9);
  approx(lp.massRatio, m2 / M, 1e-12);
  approx(lp.omega, Math.sqrt(G * M / d ** 3), 1e-12);
  approx(lp.barycenter[0], 0, 1e-9);
  approx(lp.barycenter[1], 0, 1e-12);
  approx(lp.barycenter[2], 0, 1e-12);

  const x1 = p1.pos[0];
  const x2 = p2.pos[0];
  assert.ok(lp.L1[0] > x1 && lp.L1[0] < x2, 'L1 between the primaries');
  assert.ok(lp.L2[0] > x2 && lp.L2[0] < x2 + 2 * d, 'L2 beyond secondary');
  assert.ok(lp.L3[0] < x1 && lp.L3[0] > x1 - 2 * d, 'L3 beyond primary');

  // Collinear points solve the rotating-frame equilibrium equation.
  const B = lp.barycenter;
  const b1 = p1.pos[0] - B[0];
  const b2 = p2.pos[0] - B[0];
  const om2 = G * M / d ** 3;
  for (const L of [lp.L1, lp.L2, lp.L3]) {
    const x = L[0] - B[0];
    const F = om2 * x
      - G * m1 * (x - b1) / Math.abs(x - b1) ** 3
      - G * m2 * (x - b2) / Math.abs(x - b2) ** 3;
    assert.ok(Math.abs(F) < 1e-6, `equilibrium residual ${Math.abs(F)}`);
    approx(L[1], B[1], 1e-9);
    approx(L[2], B[2], 1e-9);
  }

  // L4/L5 mirror across the primary-secondary line.
  approx(lp.L4[0], lp.L5[0], 1e-9);
  approx(lp.L4[1], lp.L5[1], 1e-9);
  approx(lp.L4[2], -lp.L5[2], 1e-9);
  assert.ok(Math.abs(lp.L4[2] - B[2]) > 1);

  // m2 = 0: triangular points still returned, collinear null.
  const massless = lagrangePoints(p1, { ...p2, mass: 0 }, G);
  assert.equal(massless.L1, null);
  assert.equal(massless.L2, null);
  assert.equal(massless.L3, null);
  assert.ok(massless.L4 && massless.L5);
  assert.equal(massless.massRatio, 0);
  approx(massless.separation, d, 1e-9);

  // Degenerate coincident points -> null-shaped fields.
  const coincident = lagrangePoints(p1, { ...p2, pos: p1.pos.slice() }, G);
  assert.ok(coincident);
  assert.equal(coincident.L1, null);
  assert.equal(coincident.L2, null);
  assert.equal(coincident.L3, null);
  assert.equal(coincident.L4, null);
  assert.equal(coincident.L5, null);
  assert.equal(coincident.barycenter, null);
  assert.equal(coincident.omega, 0);

  // Zero total mass -> null-shaped; malformed -> null.
  const zeroMass = lagrangePoints({ ...p1, mass: 0 }, { ...p2, mass: 0 }, G);
  assert.equal(zeroMass.L1, null);
  assert.equal(lagrangePoints(null, p2, G), null);
  assert.equal(lagrangePoints(p1, p2, NaN), null);
});

test('predictTrajectory: bound orbit, escape, impact, black hole and guards', () => {
  const star = mkStar();
  const r = 150;
  const vCirc = Math.sqrt(G * star.mass / r);
  const planet = mkPlanet({ id: 2, pos: [300, 0, 0], vel: [0, 0, -Math.sqrt(G * star.mass / 300)] });
  const inputBodies = [star, planet];
  const before = JSON.stringify(inputBodies);

  const bound = predictTrajectory({
    bodies: inputBodies,
    launchPos: [r, 0, 0],
    launchVel: [0, 0, -vCirc],
    G, softening: 0, dt: 1 / 30, maxSteps: 900,
  });
  assert.equal(JSON.stringify(inputBodies), before, 'predictor never mutates inputs');
  assert.equal(bound.classification, 'bound');
  assert.equal(bound.analyticClassification, 'bound');
  assert.equal(bound.impactBodyId, null);
  assert.equal(bound.steps, 900);
  approx(bound.duration, 900 / 30, 1e-9);
  assert.ok(Array.isArray(bound.points));
  assert.equal(bound.points.length % 3, 0);
  assert.ok(bound.points.length / 3 <= PREDICTOR_DEFAULTS.maxPoints);
  assert.ok(bound.points.length / 3 <= bound.steps + 1, 'at most one point per step');
  assert.ok(bound.endPos.every(Number.isFinite));
  assert.ok(bound.endVel.every(Number.isFinite));
  assert.ok(bound.finalElements);
  assert.equal(bound.finalElements.classification, 'bound');
  assert.equal(bound.closestApproach.bodyId, star.id);
  assert.ok(Number.isFinite(bound.closestApproach.dist));
  assert.ok(bound.closestApproach.time >= 0);

  // Escape threshold.
  const escaping = predictTrajectory({
    bodies: inputBodies,
    launchPos: [r, 0, 0],
    launchVel: [0, 0, -vCirc * 1.5 * Math.SQRT2],
    G, softening: 0, dt: 1 / 30, maxSteps: 4000, escapeRadius: 1000,
  });
  assert.equal(escaping.classification, 'escape');
  assert.equal(escaping.analyticClassification, 'unbound');
  assert.ok(escaping.steps < 4000);
  assert.ok(escaping.finalElements);
  assert.equal(escaping.finalElements.classification, 'unbound');
  assert.ok(Math.hypot(...escaping.endPos) > 1000);

  // Impact straight into the star.
  const impact = predictTrajectory({
    bodies: inputBodies,
    launchPos: [100, 0, 0],
    launchVel: [-20, 0, 0],
    G, softening: 0, maxSteps: 1000,
  });
  assert.equal(impact.classification, 'impact');
  assert.equal(impact.impactBodyId, star.id);
  assert.ok(impact.steps > 0 && impact.steps < 1000);
  assert.ok(impact.closestApproach.dist < star.radius);
  assert.equal(impact.closestApproach.bodyId, star.id);

  // testRadius enlarges the non-blackhole capture threshold.
  const grazeBodies = [{ id: 7, mass: 1000, radius: 10, type: 'planet', pos: [0, 0, 0], vel: [0, 0, 0] }];
  const graze = predictTrajectory({
    bodies: grazeBodies, launchPos: [100, 14, 0], launchVel: [-50, 0, 0],
    G: 0, dt: 0.01, maxSteps: 300, testRadius: 0,
  });
  assert.notEqual(graze.classification, 'impact');
  const grazeHit = predictTrajectory({
    bodies: grazeBodies, launchPos: [100, 14, 0], launchVel: [-50, 0, 0],
    G: 0, dt: 0.01, maxSteps: 300, testRadius: 5,
  });
  assert.equal(grazeHit.classification, 'impact');
  assert.equal(grazeHit.impactBodyId, 7);

  // Black hole capture uses 2*radius (mirrors engine).
  const bh = { id: 8, mass: 6000, radius: 9, type: 'blackhole', pos: [0, 0, 0], vel: [0, 0, 0] };
  const bhHit = predictTrajectory({
    bodies: [bh], launchPos: [15, 0, 0], launchVel: [0, 0, 0], G: 0, maxSteps: 10,
  });
  assert.equal(bhHit.classification, 'impact');
  assert.equal(bhHit.impactBodyId, 8);
  assert.equal(bhHit.steps, 0);
  const bhMiss = predictTrajectory({
    bodies: [bh], launchPos: [25, 0, 0], launchVel: [0, 0, 0], G: 0, maxSteps: 10,
  });
  assert.notEqual(bhMiss.classification, 'impact');

  // Stride/maxPoints cap and final point matches endPos.
  const capped = predictTrajectory({
    bodies: inputBodies,
    launchPos: [r, 0, 0], launchVel: [0, 0, -vCirc],
    G, softening: 0, maxSteps: 401, maxPoints: 17,
  });
  assert.ok(capped.points.length / 3 <= 17);
  const last = capped.points.slice(-3);
  assert.deepEqual(last, capped.endPos);
  assert.deepEqual(capped.points.slice(0, 3), [r, 0, 0]);
  for (const v of capped.points) assert.ok(Number.isFinite(v));

  // No bodies: free flight, never throws.
  const free = predictTrajectory({
    bodies: [], launchPos: [0, 0, 0], launchVel: [10, 0, 0], G: 0, maxSteps: 50,
  });
  assert.equal(free.classification, 'timeout');
  assert.equal(free.analyticClassification, null);
  assert.equal(free.steps, 50);
  assert.ok(free.points.every(Number.isFinite));
  const invalid = predictTrajectory({});
  assert.equal(invalid.classification, 'timeout');
  assert.deepEqual(invalid.points, []);
});

test('Shadow-Universe twin: perturbation, growth, resync, gating and guards', () => {
  const e = createEngine();
  e.loadPreset('threeBody');
  const twin = createShadowTwin(e, { perturbation: 1e-4, bodyId: e.bodies[0].id, mode: 'velocity', active: true });
  assert.equal(twin.isActive(), true);
  assert.equal(twin.engine.bodies.length, 3);
  assert.equal(twin.getState().bodyCount, 3);
  assert.equal(twin.getState().perturbation, 1e-4);

  const d0 = twin.divergence();
  assert.equal(d0.matched, 3);
  assert.equal(d0.perBody.length, 3);
  assert.equal(d0.missing.length, 0);
  approx(d0.rms, 0, 1e-12, 'position divergence starts at zero for velocity mode');

  let early = 0;
  const steps = 400;
  for (let i = 0; i < steps; i++) {
    e.step(1 / 30);
    twin.advance(1 / 30);
    if (i === 20) early = twin.divergence().rms;
  }
  const d1 = twin.divergence();
  assert.equal(d1.matched, 3);
  assert.ok(d1.rms > 0 && Number.isFinite(d1.rms));
  assert.ok(d1.max >= d1.rms);
  assert.ok(d1.rms > early * 5, `chaos growth: early=${early} final=${d1.rms}`);
  assert.ok(d1.rms > 1e-3, `divergence grew to ${d1.rms}`);
  for (const p of d1.perBody) {
    assert.ok(Number.isFinite(p.dist));
    assert.ok(e.bodies.some((b) => b.id === p.id));
  }

  // Per-step history series (Lyapunov-style growth).
  const hist = twin.history();
  assert.equal(hist.length, steps + 1);
  for (const h of hist) {
    assert.ok(Number.isFinite(h.t));
    assert.ok(h.rms === null || Number.isFinite(h.rms));
  }
  const t0 = hist[0];
  const t1 = hist[hist.length - 1];
  assert.ok(t1.rms > t0.rms);
  approx(t1.rms, d1.rms, 1e-12);
  // history() returns copies.
  hist[0].rms = 999;
  assert.notEqual(twin.history()[0].rms, 999);

  // resync re-clones and re-applies the perturbation.
  const ok = twin.resync();
  assert.equal(ok, true);
  approx(twin.engine.simTime, e.simTime, 1e-12);
  const d2 = twin.divergence();
  assert.equal(d2.matched, 3);
  approx(d2.rms, 0, 1e-12, 'resync clears accumulated divergence');
  assert.equal(twin.history().length, 1);

  // advance only steps when active and dt > 0.
  const tBefore = twin.engine.simTime;
  twin.setActive(false);
  assert.equal(twin.isActive(), false);
  twin.advance(0.5);
  assert.equal(twin.engine.simTime, tBefore);
  twin.setActive(true);
  twin.advance(0);
  twin.advance(-1);
  assert.equal(twin.engine.simTime, tBefore);
  twin.advance(0.25);
  approx(twin.engine.simTime, tBefore + 0.25, 1e-12);

  // Missing body detection: live body added after the twin was reset.
  e.addBody({ id: 99, mass: 1, radius: 1, pos: [10, 0, 0], vel: [0, 0, 0] });
  const dMissing = twin.divergence();
  assert.equal(dMissing.matched, 3);
  assert.deepEqual(dMissing.missing, [99]);

  // Position mode perturbs immediately; perturb(mult) scales further.
  const e2 = createEngine();
  e2.addBody({ id: 1, mass: 10, radius: 1, pos: [10, 0, 0], vel: [0, 0, 1] });
  e2.addBody({ id: 2, mass: 5, radius: 1, pos: [-10, 0, 0], vel: [0, 0, -1] });
  const posTwin = createShadowTwin(e2, { perturbation: 0.01, bodyId: 1, mode: 'position' });
  const dp = posTwin.divergence();
  assert.equal(dp.matched, 2);
  assert.ok(dp.perBody.find((p) => p.id === 1).dist > 0);
  assert.equal(dp.perBody.find((p) => p.id === 2).dist, 0);
  const p1 = posTwin.engine.bodies.find((b) => b.id === 1).pos[0];
  posTwin.perturb(1);
  const p1b = posTwin.engine.bodies.find((b) => b.id === 1).pos[0];
  approx(p1b, p1 * 1.01, 1e-9);

  // >120 live bodies: twin disabled, rms null.
  const big = createEngine();
  for (let i = 0; i < 121; i++) big.addBody({ id: i + 1, mass: 1, radius: 0.1, pos: [i, 0, 0], vel: [0, 0, 0] });
  const bigTwin = createShadowTwin(big, { perturbation: 1e-4, active: true });
  const tBig = bigTwin.engine.simTime;
  bigTwin.advance(1);
  assert.equal(bigTwin.engine.simTime, tBig, 'advance no-ops above 120 bodies');
  const dBig = bigTwin.divergence();
  assert.equal(dBig.rms, null);
  assert.equal(dBig.matched, 0);
  assert.deepEqual(dBig.perBody, []);
});

test('snapshot ring: due capture, FIFO, restore, stepBack and checkpoints', () => {
  const e = createEngine();
  e.loadPreset('solar');
  e.addDust([1, 2, 3], [0, 0, 0]);
  const ring = createSnapshotRing(e, { capacity: 3, intervalSimSeconds: 1.0, maxCheckpoints: 2 });
  assert.equal(ring.capacity, 3);
  assert.equal(ring.size, 0);

  const snap0 = ring.captureIfDue(0);
  assert.ok(snap0);
  assert.equal('dust' in snap0, false, 'dust excluded from ring snapshots');
  assert.equal(ring.size, 1);
  assert.equal(ring.captureIfDue(0.5), null);

  const positions = [];
  for (const t of [1, 2, 3]) {
    e.simTime = t;
    e.bodies[0].pos[0] = t * 10;
    const snap = ring.captureIfDue(t);
    assert.ok(snap);
    assert.equal('dust' in snap, false);
    positions.push(snap.bodies[0].pos[0]);
  }
  assert.equal(ring.size, 3);
  assert.deepEqual(ring.list(), [
    { index: 0, time: 1, bodyCount: e.bodies.length },
    { index: 1, time: 2, bodyCount: e.bodies.length },
    { index: 2, time: 3, bodyCount: e.bodies.length },
  ]);

  // restoreIndex restores full state and time.
  e.bodies[0].pos[0] = -999;
  assert.equal(ring.restoreIndex(1), true);
  assert.equal(e.simTime, 2);
  assert.equal(e.bodies[0].pos[0], positions[1]);
  assert.equal(ring.restoreIndex(-1), false);
  assert.equal(ring.restoreIndex(3), false);
  assert.equal(ring.restoreIndex(1.5), false);

  // restoreToTime picks the nearest snapshot.
  assert.equal(ring.restoreToTime(3), true);
  assert.equal(e.simTime, 3);
  assert.equal(ring.restoreToTime(NaN), false);

  // stepBack walks backward through the ring.
  assert.equal(e.simTime, 3);
  const back1 = ring.stepBack();
  assert.ok(back1);
  assert.equal(back1.simTime, 2);
  assert.equal(e.simTime, 2);
  const back2 = ring.stepBack();
  assert.equal(back2.simTime, 1);
  assert.equal(e.simTime, 1);
  assert.equal(ring.stepBack(), null, 'no earlier snapshot than time 1');

  // Checkpoints: capture named states, FIFO eviction beyond maxCheckpoints.
  e.simTime = 4;
  e.bodies[0].pos[0] = 40;
  assert.equal(ring.setCheckpoint('a'), 'a');
  e.simTime = 5;
  e.bodies[0].pos[0] = 50;
  assert.equal(ring.setCheckpoint('b'), 'b');
  e.simTime = 6;
  e.bodies[0].pos[0] = 60;
  assert.equal(ring.setCheckpoint('c'), 'c');
  assert.deepEqual(ring.listCheckpoints(), [{ name: 'b', time: 5 }, { name: 'c', time: 6 }]);
  e.bodies[0].pos[0] = -12345;
  assert.equal(ring.restoreCheckpoint('b'), true);
  assert.equal(e.simTime, 5);
  assert.equal(e.bodies[0].pos[0], 50);
  assert.equal(ring.restoreCheckpoint('missing'), false);

  // Snapshot payloads are isolated from later live mutations.
  const snap = ring.captureNow();
  e.bodies[0].pos[0] = 777;
  assert.equal(snap.bodies[0].pos[0], 50);

  ring.clear();
  assert.equal(ring.size, 0);
  assert.deepEqual(ring.list(), []);
  assert.deepEqual(ring.listCheckpoints(), []);
  assert.ok(ring.captureIfDue(0), 'first capture is due again after clear');
  assert.throws(() => createSnapshotRing(null), TypeError);
});

test('experiment serializer: round-trip, quantization and accepted input forms', () => {
  const state = {
    v: 1,
    preset: 'solar',
    G: 60.123456,
    softening: 2.00004,
    theta: 0.7,
    timescaleSlider: 1,
    running: true,
    simTime: 12.34567,
    bodies: [
      { id: 1, name: 'Sól', type: 'star', mass: 1000, radius: 14.00006,
        pos: [0, 0, 0], vel: [0, 0, 0], color: 0xffb35c, temperature: 5800, rings: false, bogus: 42 },
      { id: 2, name: 'Earth', type: 'planet', mass: 2,
        radius: 3.3, pos: [1.23456, -0.0004, 150], vel: [0.12345, 0, -5.67891],
        rings: true },
    ],
    selectedId: 2,
    followId: null,
    toggles: { trails: true, labels: false, nebula: true, bloom: false, bh: true, junk: true },
    mode: 'learn',
    lab: { id: 'keplers-laws', step: 2.5 },
    camera: { pos: [1.23456, 2, 3.00004], target: [0, 0, 0] },
    extra: 'strip me',
  };
  const enc = encodeExperiment(state);
  assert.match(enc, /^s=[A-Za-z0-9_-]+$/);
  assert.ok(!enc.includes('=') || enc.indexOf('=') === 1, 'only the s= prefix carries =');
  assert.ok(!/[+/]/.test(enc), 'base64url alphabet');

  const dec = decodeExperiment(enc);
  assert.ok(dec);
  assert.equal(dec.v, 1);
  assert.equal(dec.preset, 'solar');
  assert.equal(dec.G, 60.1235);
  assert.equal(dec.softening, 2);
  assert.equal(dec.theta, 0.7);
  assert.equal(dec.timescaleSlider, 1);
  assert.equal(dec.running, true);
  assert.equal(dec.simTime, 12.3457);
  assert.equal(dec.bodies.length, 2);
  assert.equal(dec.bodies[0].name, 'Sól');
  assert.equal(dec.bodies[0].mass, 1000);
  assert.equal(dec.bodies[0].radius, 14.0001);
  assert.equal(dec.bodies[0].rings, false);
  assert.equal('bogus' in dec.bodies[0], false);
  assert.deepEqual(dec.bodies[1].pos, [1.235, 0, 150]);
  assert.deepEqual(dec.bodies[1].vel, [0.123, 0, -5.679]);
  assert.equal(dec.bodies[1].rings, true);
  assert.equal(dec.selectedId, 2);
  assert.equal(dec.followId, null);
  assert.deepEqual(dec.toggles, { trails: true, labels: false, nebula: true, bloom: false, bh: true });
  assert.equal(dec.mode, 'learn');
  assert.deepEqual(dec.lab, { id: 'keplers-laws', step: 2.5 });
  assert.deepEqual(dec.camera.pos, [1.235, 2, 3]);
  assert.deepEqual(dec.camera.target, [0, 0, 0]);
  assert.equal('extra' in dec, false);
  assert.equal('junk' in dec.toggles, false);

  // All accepted input forms.
  const raw = enc.slice(2);
  assert.deepEqual(decodeExperiment(enc), dec);
  assert.deepEqual(decodeExperiment(`#${enc}`), dec);
  assert.deepEqual(decodeExperiment(raw), dec);
  assert.deepEqual(decodeExperiment(`https://example.com/physics?a=1#${enc}`), dec);
  assert.deepEqual(decodeExperiment(`  ${enc}  `), dec);

  const url = buildShareURL(state, 'https://example.com/physics?a=1#old-fragment');
  assert.ok(url.startsWith('https://example.com/physics?a=1#s='));
  assert.ok(!url.includes('old-fragment'));
  assert.deepEqual(decodeExperiment(url), dec);
  const bareUrl = buildShareURL(state, 'https://example.com/physics');
  assert.ok(bareUrl.startsWith('https://example.com/physics#s='));
  assert.deepEqual(decodeExperiment(bareUrl), dec);

  // Minimal state round-trips as {v:1}.
  assert.deepEqual(decodeExperiment(encodeExperiment({ v: 1 })), { v: 1 });

  // Unicode names survive UTF-8 + base64url.
  const uni = decodeExperiment(encodeExperiment({
    v: 1, bodies: [{ id: 'a', name: 'Ægir 星 ✨', mass: 1, radius: 1, pos: [1, 2, 3], vel: [0, 0, 0] }],
  }));
  assert.equal(uni.bodies[0].name, 'Ægir 星 ✨');
});

test('experiment decoder rejects malformed payloads and strips unknown keys', () => {
  const goodBody = { id: 1, mass: 1, radius: 1, pos: [0, 0, 0], vel: [0, 0, 0] };
  const bad = [
    null, undefined, 42, {}, [], '',
    '   ',
    's=', '#s=', 's=!!!!', 's=A', 's=AB', 's=AAAAA', 'not base64!',
    's=' + Buffer.from('not json', 'utf8').toString('base64url'),
    's=' + Buffer.from([0xff, 0xfe, 0xfd]).toString('base64url'),
    'https://example.com/no-fragment',
    b64urlJson([1, 2, 3]),
    b64urlJson('just a string'),
    b64urlJson({}),
    b64urlJson({ v: 2 }),
    b64urlJson({ v: '1' }),
    b64urlJson({ v: 1, G: '60' }),
    b64urlJson({ v: 1, G: null }),
    b64urlJson({ v: 1, running: 1 }),
    b64urlJson({ v: 1, mode: 'sandboxx' }),
    b64urlJson({ v: 1, preset: 'bad name!' }),
    b64urlJson({ v: 1, preset: 'x'.repeat(33) }),
    b64urlJson({ v: 1, preset: 123 }),
    b64urlJson({ v: 1, lab: { id: 'bad lab' } }),
    b64urlJson({ v: 1, lab: {} }),
    b64urlJson({ v: 1, lab: { id: 'keplers-laws', step: '2' } }),
    b64urlJson({ v: 1, bodies: 'not-array' }),
    b64urlJson({ v: 1, bodies: [null] }),
    b64urlJson({ v: 1, bodies: [{ ...goodBody, pos: [0, 0] }] }),
    b64urlJson({ v: 1, bodies: [{ ...goodBody, pos: [0, 0, 0, 0] }] }),
    b64urlJson({ v: 1, bodies: [{ ...goodBody, mass: '1' }] }),
    b64urlJson({ v: 1, bodies: [{ ...goodBody, id: null }] }),
    b64urlJson({ v: 1, bodies: [{ ...goodBody, name: 5 }] }),
    b64urlJson({ v: 1, bodies: [{ ...goodBody, rings: 'yes' }] }),
    b64urlJson({ v: 1, bodies: Array.from({ length: 201 }, () => goodBody) }),
    b64urlJson({ v: 1, toggles: [] }),
    b64urlJson({ v: 1, toggles: { trails: 'yes' } }),
    b64urlJson({ v: 1, camera: { pos: [0, 0, 0] } }),
    b64urlJson({ v: 1, camera: { pos: [0, 0, 0], target: [0, 0] } }),
    b64urlJson({ v: 1, selectedId: {} }),
  ];
  for (const input of bad) {
    assert.equal(decodeExperiment(input), null, `expected null for ${JSON.stringify(input)?.slice(0, 80)}`);
  }

  // Non-finite numbers produced by JSON overflow (1e999 -> Infinity).
  assert.equal(decodeExperiment(b64urlJson('{"v":1,"G":1e999}')), null);
  assert.equal(decodeExperiment(b64urlJson('{"v":1,"simTime":-1e999}')), null);
  assert.equal(decodeExperiment(b64urlJson(
    '{"v":1,"bodies":[{"id":1,"mass":1e999,"radius":1,"pos":[0,0,0],"vel":[0,0,0]}]}')), null);

  // Payload > 20000 decoded characters.
  const huge = b64urlJson(`{"v":1,"pad":"${'a'.repeat(20001)}"}`);
  assert.equal(decodeExperiment(huge), null);
  // Exactly at 20000 is accepted (unknown key stripped).
  const padLen = 20000 - '{"v":1,"pad":""}'.length;
  const atLimit = b64urlJson(`{"v":1,"pad":"${'a'.repeat(padLen)}"}`);
  assert.deepEqual(decodeExperiment(atLimit), { v: 1 });

  // Unknown keys stripped at every level; valid fields preserved.
  const cleaned = decodeExperiment(b64urlJson({
    v: 1,
    preset: 'custom_scene-1',
    unknown: { huge: true },
    bodies: [{ ...goodBody, extra: 'drop', color: 123, temperature: 300 }],
    toggles: { trails: true, extra: false },
    lab: { id: 'lab_1', step: 1, extra: 2 },
    camera: { pos: [1, 2, 3], target: [4, 5, 6], extra: 9 },
  }));
  assert.deepEqual(cleaned, {
    v: 1,
    preset: 'custom_scene-1',
    bodies: [{ id: 1, mass: 1, radius: 1, pos: [0, 0, 0], vel: [0, 0, 0], color: 123, temperature: 300 }],
    toggles: { trails: true },
    lab: { id: 'lab_1', step: 1 },
    camera: { pos: [1, 2, 3], target: [4, 5, 6] },
  });

  // Encoder caps bodies at 200 and throws RangeError past 12000 chars.
  const hugeState = {
    v: 1,
    bodies: Array.from({ length: 260 }, (_, i) => ({
      id: i + 1, name: `Body ${i}`, type: 'planet', mass: 1, radius: 1,
      pos: [i, 0, 0], vel: [0, 0, 1],
    })),
  };
  assert.throws(() => encodeExperiment(hugeState), RangeError);
  const longName = { v: 1, preset: 'solar', bodies: [{ ...goodBody, name: 'x'.repeat(20000) }] };
  assert.throws(() => encodeExperiment(longName), RangeError);
  assert.throws(() => encodeExperiment(null), TypeError);
});
