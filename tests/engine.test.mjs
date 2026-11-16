// Physics Lab — engine substrate tests (node --test tests/).
// These guard the behaviors the UI challenges and presets rely on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, orbitalSpeed } from '../src/engine.js';

test('solar preset loads a finite-energy system', () => {
  const e = createEngine();
  e.loadPreset('solar');
  assert.ok(e.bodies.length >= 10, `expected >=10 bodies, got ${e.bodies.length}`);
  for (let i = 0; i < 200; i++) e.step(1 / 60);
  assert.ok(Number.isFinite(e.totalEnergy()), 'energy stays finite');
  assert.ok(e.bodies.length >= 9, 'no spurious body loss');
});

test('circular orbit stays bound and near its radius', () => {
  const e = createEngine();
  const star = e.addBody({ name: 'S', type: 'star', mass: 1000, radius: 10, pos: [0, 0, 0], vel: [0, 0, 0] });
  const v = orbitalSpeed(e.G, star.mass, 150);
  const p = e.addBody({ name: 'P', type: 'planet', mass: 1, radius: 3, pos: [150, 0, 0], vel: [0, 0, v] });
  for (let i = 0; i < 600; i++) e.step(1 / 60);
  const r = Math.hypot(p.pos[0], p.pos[1], p.pos[2]);
  assert.ok(r > 110 && r < 200, `radius drifted to ${r}`);
});

test('spawnGalaxy marks its core and adds dust', () => {
  const e = createEngine();
  const core = e.spawnGalaxy(0, 0, 0, { name: 'G', mass: 5000, radius: 150, n: 300 });
  assert.equal(core.galaxyCore, true);
  assert.equal(core.galaxyRadius, 150);
  assert.ok(e.dust.length >= 300, `dust ${e.dust.length}`);
});

test('head-on merge conserves momentum', () => {
  const e = createEngine();
  e.addBody({ name: 'A', type: 'planet', mass: 2, radius: 5, pos: [-8, 0, 0], vel: [10, 0, 0] });
  e.addBody({ name: 'B', type: 'planet', mass: 2, radius: 5, pos: [8, 0, 0], vel: [-10, 0, 0] });
  const p0 = e.totalMomentum();
  for (let i = 0; i < 240; i++) e.step(1 / 60);
  assert.equal(e.bodies.length, 1, 'bodies merged');
  const p1 = e.totalMomentum();
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(p1[k] - p0[k]) < 1e-6, `momentum[${k}] conserved`);
});

test('every preset loads without throwing', () => {
  for (const name of ['solar', 'binary', 'blackHole', 'galaxyCollision', 'threeBody', 'earthMoon', 'cometShower']) {
    const e = createEngine();
    e.loadPreset(name);
    assert.ok(e.bodies.length >= 2, `${name} has bodies`);
    for (let i = 0; i < 60; i++) e.step(1 / 60);
    assert.ok(Number.isFinite(e.totalEnergy()), `${name} energy finite`);
  }
});
