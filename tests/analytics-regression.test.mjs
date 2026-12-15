// Physics Lab — analytics regression tests for H3/M4/M7/M9/L3
// (node --test tests/analytics-regression.test.mjs).
// True-midpoint L4/L5 geometry, predictor source capping on 61-body
// scenes, primary-only shadow-twin perturbation + inactive default, and
// monotonic default checkpoint naming beyond the FIFO cap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../src/engine.js';
import {
  lagrangePoints, predictTrajectory, createShadowTwin, createSnapshotRing,
  habitableZoneForStar,
} from '../src/physics-analytics.js';

const G = 60;

function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function approx(actual, expected, tol, msg = '') {
  assert.ok(Number.isFinite(actual), `${msg} expected finite, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= tol,
    `${msg} expected ${actual} ~= ${expected} (tol ${tol}, diff ${Math.abs(actual - expected)})`);
}

// ---------------------------------------------------------------------------
// H3: L4/L5 true-midpoint geometry for ALL mass ratios
// ---------------------------------------------------------------------------

test('H3: L4/L5 are equilateral (|L-pos1| == |L-pos2| == d) for every mass ratio', () => {
  const ratios = [
    [1000, 1000], [900, 720], [1000, 20], [1000, 1], [20, 1000], [1, 1], [5000, 0.05],
  ];
  for (const [m1, m2] of ratios) {
    const d = 170;
    const M = m1 + m2;
    const p1 = { id: 1, mass: m1, pos: [-(m2 / M) * d, 7, -3], vel: [0, 0, -9] };
    const p2 = { id: 2, mass: m2, pos: [(m1 / M) * d, 7, -3], vel: [0, 0, 11] };
    const lp = lagrangePoints(p1, p2, G);
    assert.ok(lp && lp.L4 && lp.L5, `m1=${m1} m2=${m2}: L4/L5 exist`);
    for (const [label, L] of [['L4', lp.L4], ['L5', lp.L5]]) {
      approx(dist(L, p1.pos), d, 1e-6 * d, `${label} |L-p1| m1=${m1} m2=${m2}`);
      approx(dist(L, p2.pos), d, 1e-6 * d, `${label} |L-p2| m1=${m1} m2=${m2}`);
    }
    // L4/L5 sit on opposite sides of the separation axis.
    assert.ok(lp.L4[2] * lp.L5[2] < 0, `L4/L5 opposite sides m1=${m1} m2=${m2}`);
  }
});

// ---------------------------------------------------------------------------
// M4: predictor capping keeps 61-body scenes fast
// ---------------------------------------------------------------------------

test('M4: predictTrajectory caps sources on cometShower (61 bodies) and stays fast', () => {
  const engine = createEngine();
  engine.loadPreset('cometShower');
  assert.ok(engine.bodies.length >= 60, `cometShower bodies=${engine.bodies.length}`);
  const sun = engine.getDominantBody();
  const r = 300;
  const vc = Math.sqrt(engine.G * sun.mass / r);
  const t0 = performance.now();
  const pred = predictTrajectory({
    bodies: engine.bodies,
    launchPos: [sun.pos[0] + r, 0, 0],
    launchVel: [0, 0, -vc],
    G: engine.G,
    softening: engine.softening,
    maxPoints: 512,
  });
  const elapsed = performance.now() - t0;
  assert.equal(pred.classification, 'bound');
  assert.ok(pred.points.length >= 6, 'ghost points produced');
  assert.ok(elapsed < 250, `capped prediction took ${elapsed.toFixed(1)} ms (budget 250 ms; uncapped ~476 ms)`);
  // Some source body was tracked for closest approach (the cap keeps the
  // dominant star plus the next-heaviest shards; whichever the ghost
  // passes nearest is reported).
  assert.ok(pred.closestApproach.bodyId != null && Number.isFinite(pred.closestApproach.dist),
    'closest approach tracked');
});

test('M4: small scenes are not capped (<= 16 bodies integrate fully)', () => {
  const engine = createEngine();
  engine.loadPreset('solar');
  const n = engine.bodies.length;
  assert.ok(n <= 16, `solar bodies=${n}`);
  const sun = engine.getDominantBody();
  const r = 200;
  const vc = Math.sqrt(engine.G * sun.mass / r);
  const pred = predictTrajectory({
    bodies: engine.bodies,
    launchPos: [sun.pos[0] + r, 0, 0],
    launchVel: [0, 0, -vc * 0.9],
    G: engine.G, softening: engine.softening, maxSteps: 600, maxPoints: 512,
  });
  assert.ok(pred.steps > 0, 'prediction integrated');
  assert.ok(pred.points.length >= 6);
});

// ---------------------------------------------------------------------------
// M7: shadow twin lifecycle + primary-only perturbation
// ---------------------------------------------------------------------------

test('M7: twin starts inactive by default; advance is a no-op until activated', () => {
  const e = createEngine();
  e.loadPreset('threeBody');
  const twin = createShadowTwin(e);
  assert.equal(twin.isActive(), false, 'inactive by default');
  assert.equal(twin.getState().active, false);
  const t0 = twin.engine.simTime;
  twin.advance(0.5);
  assert.equal(twin.engine.simTime, t0, 'advance no-ops while inactive');
  twin.setActive(true);
  twin.advance(0.25);
  approx(twin.engine.simTime, t0 + 0.25, 1e-12, 'advance steps once active');
});

test('M7: default perturbation scales ONLY the primary star velocity by 0.5%', () => {
  const e = createEngine();
  e.G = 60;
  const heavy = e.addBody({
    id: 'heavy', type: 'star', mass: 1000, radius: 12, pos: [0, 0, 0], vel: [10, 0, 0],
  });
  const light = e.addBody({
    id: 'light', type: 'planet', mass: 2, radius: 3, pos: [150, 0, 0], vel: [0, 0, -20],
  });
  const twin = createShadowTwin(e); // defaults: perturbation 0.005, no bodyId
  const tHeavy = twin.engine.bodies.find((b) => b.id === 'heavy');
  const tLight = twin.engine.bodies.find((b) => b.id === 'light');
  approx(tHeavy.vel[0], heavy.vel[0] * 1.005, 1e-9, 'primary velocity +0.5%');
  assert.deepEqual(tLight.vel, light.vel, 'non-primary velocity untouched');
  assert.deepEqual(tLight.pos, light.pos, 'non-primary position untouched');
  assert.deepEqual(tHeavy.pos, heavy.pos, 'position mode untouched (velocity mode)');

  // Explicit bodyId still targets exactly that body.
  const targeted = createShadowTwin(e, { bodyId: 'light', perturbation: 0.01, active: true });
  const tl = targeted.engine.bodies.find((b) => b.id === 'light');
  const th = targeted.engine.bodies.find((b) => b.id === 'heavy');
  approx(tl.vel[2], light.vel[2] * 1.01, 1e-9, 'explicit target perturbed');
  assert.deepEqual(th.vel, heavy.vel, 'non-target untouched with explicit bodyId');
});

// ---------------------------------------------------------------------------
// M9: monotonic default checkpoint names beyond capacity
// ---------------------------------------------------------------------------

test('M9: default checkpoint names never collide once maxCheckpoints is reached', () => {
  const e = createEngine();
  e.loadPreset('solar');
  const ring = createSnapshotRing(e, { maxCheckpoints: 2 });
  const names = [];
  for (let i = 0; i < 5; i++) {
    e.simTime = i + 1;
    names.push(ring.setCheckpoint());
  }
  assert.deepEqual(names, [
    'checkpoint-1', 'checkpoint-2', 'checkpoint-3', 'checkpoint-4', 'checkpoint-5',
  ]);
  assert.equal(new Set(names).size, 5, 'names unique');
  // FIFO keeps only the newest two, under their own (non-colliding) names.
  assert.deepEqual(ring.listCheckpoints(), [
    { name: 'checkpoint-4', time: 4 },
    { name: 'checkpoint-5', time: 5 },
  ]);
  // The sequence keeps climbing after evictions.
  e.simTime = 99;
  assert.equal(ring.setCheckpoint(), 'checkpoint-6');
  assert.deepEqual(ring.listCheckpoints().map((c) => c.name), ['checkpoint-5', 'checkpoint-6']);
});

// ---------------------------------------------------------------------------
// L3: star-anchored habitable zone
// ---------------------------------------------------------------------------

test('L3: habitableZoneForStar depends only on the star (selection-independent)', () => {
  const star = { radius: 14, temperature: 5800 };
  const hz = habitableZoneForStar(star);
  assert.ok(hz);
  const L = (14 / 12) ** 2;
  approx(hz.inner, 0.95 * 112 * Math.sqrt(L), 1e-9, 'inner from star scale');
  approx(hz.outer, 1.37 * 112 * Math.sqrt(L), 1e-9, 'outer from star scale');
  // Same star -> identical band regardless of any caller reference distance.
  assert.deepEqual(habitableZoneForStar(star), hz);
  assert.equal(habitableZoneForStar({ radius: 14, temperature: 0 }), null);
  assert.equal(habitableZoneForStar(null), null);
});
