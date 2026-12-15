// Physics Lab — telemetry plots tests (node --test tests/).
// Covers bounded ring buffers, energy / speed-radius / Kepler / chaos
// aggregation, Kepler slope/fit computation, CSV / JSON exports, and a
// Canvas 2D render smoke test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../src/engine.js';
import { PLOT_IDS, createTelemetry, computeKeplerFit } from '../src/telemetry.js';

function makeCircularSystem(radii) {
  const engine = createEngine();
  const starMass = 1000;
  const sun = engine.addBody({
    id: 1, name: 'Sun', type: 'star', mass: starMass, radius: 12,
    pos: [0, 0, 0], vel: [0, 0, 0],
  });
  const planets = [];
  radii.forEach((r, idx) => {
    const mass = 0.01;
    const mu = engine.G * (starMass + mass);
    const v = Math.sqrt(mu / r);
    const p = engine.addBody({
      id: idx + 2, name: `P${idx + 1}`, type: 'planet', mass, radius: 3,
      pos: [r, 0, 0], vel: [0, 0, -v],
    });
    planets.push(p);
  });
  return { engine, sun, planets };
}

function createMockCanvas(width = 320, height = 200) {
  const calls = [];
  const texts = [];
  const fills = [];
  const strokes = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() { calls.push('save'); },
    restore() { calls.push('restore'); },
    setTransform(...args) { calls.push(['setTransform', ...args]); },
    translate(x, y) { calls.push(['translate', x, y]); },
    rotate(a) { calls.push(['rotate', a]); },
    clearRect(x, y, w, h) { calls.push(['clearRect', x, y, w, h]); },
    fillRect(x, y, w, h) { calls.push(['fillRect', x, y, w, h]); fills.push(this.fillStyle); },
    strokeRect(x, y, w, h) { calls.push(['strokeRect', x, y, w, h]); },
    beginPath() { calls.push('beginPath'); },
    moveTo(x, y) { calls.push(['moveTo', x, y]); },
    lineTo(x, y) { calls.push(['lineTo', x, y]); },
    arc(x, y, r) { calls.push(['arc', x, y, r]); },
    rect(x, y, w, h) { calls.push(['rect', x, y, w, h]); },
    clip() { calls.push('clip'); },
    stroke() { calls.push('stroke'); strokes.push(this.strokeStyle); },
    fill() { calls.push('fill'); fills.push(this.fillStyle); },
    setLineDash(arr) { calls.push(['setLineDash', Array.isArray(arr) ? arr.slice() : []]); },
    measureText(text) { return { width: String(text).length * 5.6 }; },
    fillText(text, x, y) { calls.push(['fillText', text, x, y]); texts.push(String(text)); },
  };
  return {
    width: 0,
    height: 0,
    clientWidth: width,
    clientHeight: height,
    _ctx: ctx,
    _texts: texts,
    _calls: calls,
    _fills: fills,
    _strokes: strokes,
    getContext(type) { return type === '2d' ? ctx : null; },
  };
}

test('PLOT_IDS is the frozen panel-order list; active plot is switchable', () => {
  assert.deepEqual([...PLOT_IDS], ['energy', 'speed-radius', 'kepler', 'chaos']);
  assert.ok(Object.isFrozen(PLOT_IDS));

  const { engine } = makeCircularSystem([120]);
  const tel = createTelemetry(engine, {}, {});
  assert.equal(tel.getActivePlot(), 'energy');
  tel.setActivePlot('chaos');
  assert.equal(tel.getActivePlot(), 'chaos');
  tel.setActivePlot('not-a-plot');
  assert.equal(tel.getActivePlot(), 'chaos');
  assert.equal(tel.getSeries('bogus').length, 0);
  assert.equal(tel.describePlot('bogus'), '');
});

test('sample() throttles on sim time unless forced and clear() resets', () => {
  const { engine } = makeCircularSystem([150]);
  const tel = createTelemetry(engine, {}, { maxSamples: 20 });

  tel.sample();
  assert.equal(tel.getSeries('energy').length, 1);
  engine.step(0.1);
  tel.sample();
  assert.equal(tel.getSeries('energy').length, 1, '0.1 sim-s throttled');
  engine.step(0.1);
  tel.sample();
  assert.equal(tel.getSeries('energy').length, 1, '0.2 sim-s throttled');
  engine.step(0.1);
  tel.sample();
  assert.equal(tel.getSeries('energy').length, 2, '0.3 sim-s sampled');
  engine.step(0.01);
  tel.sample(true);
  assert.equal(tel.getSeries('energy').length, 3, 'forced sample');

  tel.clear();
  assert.equal(tel.getSeries('energy').length, 0);
  assert.equal(tel.getSeries('speed-radius').length, 0);
  assert.equal(tel.getSeries('kepler').length, 0);
  assert.equal(tel.getSeries('chaos').length, 0);
  tel.sample();
  assert.equal(tel.getSeries('energy').length, 1, 'first sample after clear');
});

test('ring buffers stay bounded, keep newest samples in order', () => {
  const { engine, planets } = makeCircularSystem([150]);
  const tel = createTelemetry(engine, {}, {
    getSelectedBody: () => planets[0],
    getDivergence: () => 0.001,
    maxSamples: 5,
  });

  for (let i = 0; i < 30; i++) {
    engine.step(0.05);
    tel.sample(true);
  }

  const energy = tel.getSeries('energy');
  assert.equal(energy.length, 5, 'energy ring capped at maxSamples');
  assert.ok(Math.abs(energy[energy.length - 1].t - engine.simTime) < 1e-9);
  assert.ok(Math.abs(energy[0].t - 1.3) < 1e-9, `oldest retained t ${energy[0].t}`);
  for (let i = 1; i < energy.length; i++) {
    assert.ok(energy[i].t > energy[i - 1].t, 'chronological order kept');
  }
  assert.equal(tel.getSeries('speed-radius').length, 5);
  assert.equal(tel.getSeries('chaos').length, 5);
  assert.ok(tel.getSeries('kepler').length <= 5);

  // getSeries returns copies, never live refs.
  const copy = tel.getSeries('energy');
  copy[0].total = 123456;
  copy.push({ t: 999 });
  assert.equal(tel.getSeries('energy').length, 5);
  assert.notEqual(tel.getSeries('energy')[0].total, 123456);
});

test('energy samples match engine.energyBreakdown()', () => {
  const { engine } = makeCircularSystem([150]);
  const tel = createTelemetry(engine, {}, { maxSamples: 10 });
  engine.step(0.1);
  tel.sample(true);

  const series = tel.getSeries('energy');
  assert.equal(series.length, 1);
  const s = series[0];
  assert.deepEqual(Object.keys(s).sort(), ['kinetic', 'potential', 't', 'total']);
  assert.ok(Math.abs(s.t - engine.simTime) < 1e-12);

  const bd = engine.energyBreakdown();
  assert.ok(Math.abs(s.kinetic - bd.kinetic) <= 1e-9 * Math.max(1, Math.abs(bd.kinetic)));
  assert.ok(Math.abs(s.potential - bd.potential) <= 1e-9 * Math.max(1, Math.abs(bd.potential)));
  assert.ok(Math.abs(s.total - bd.total) <= 1e-9 * Math.max(1, Math.abs(bd.total)));
  assert.ok(s.kinetic > 0);
  assert.ok(s.potential < 0);
  assert.ok(Math.abs(s.total - (s.kinetic + s.potential)) < 1e-9);

  assert.match(tel.describePlot('energy'), /^E /);
});

test('speed-radius aggregates selected body against selectPrimary; empty selection skips', () => {
  const { engine, planets } = makeCircularSystem([150]);
  const tel = createTelemetry(engine, {}, {
    getSelectedBody: () => planets[0],
    maxSamples: 20,
  });
  tel.sample(true);

  const series = tel.getSeries('speed-radius');
  assert.equal(series.length, 1);
  const s = series[0];
  assert.deepEqual(Object.keys(s).sort(), ['radius', 'speed', 't', 'vCirc', 'vEsc']);
  const r = 150;
  const vCircExpected = Math.sqrt(engine.G * (1000 + 0.01) / r);
  assert.ok(Math.abs(s.radius - r) < 1e-9, `radius ${s.radius}`);
  assert.ok(Math.abs(s.speed - vCircExpected) < 1e-9, `speed ${s.speed}`);
  assert.ok(Math.abs(s.vCirc - vCircExpected) < 1e-9, `vCirc ${s.vCirc}`);
  assert.ok(Math.abs(s.vEsc - Math.sqrt(2) * vCircExpected) < 1e-9, `vEsc ${s.vEsc}`);
  assert.ok(Math.abs(s.speed / s.vCirc - 1) < 1e-9);
  const desc = tel.describePlot('speed-radius');
  assert.match(desc, /^v /);
  assert.match(desc, /r /);

  const emptyTel = createTelemetry(engine, {}, { getSelectedBody: () => null });
  emptyTel.sample(true);
  assert.equal(emptyTel.getSeries('speed-radius').length, 0);
  assert.equal(emptyTel.describePlot('speed-radius'), 'Select a body to plot speed / radius');
});

test('kepler collects latest (a, T) for bound bodies around the primary only', () => {
  const { engine, sun, planets } = makeCircularSystem([80, 160, 260]);
  // Unbound interloper: same mass, 1.5x escape speed at r=120.
  const vEsc = Math.sqrt((2 * engine.G * 1000) / 120);
  const unbound = engine.addBody({
    id: 99, name: 'Free', type: 'planet', mass: 0.01, radius: 3,
    pos: [120, 0, 0], vel: [0, 0, -1.5 * vEsc],
  });

  const tel = createTelemetry(engine, {}, {
    getSelectedBody: () => planets[0],
    maxSamples: 100,
  });
  tel.sample(true);

  const series = tel.getSeries('kepler');
  assert.equal(series.length, 3, 'three bound planets, no sun, no unbound body');
  const ids = series.map((s) => s.bodyId).sort((a, b) => a - b);
  assert.deepEqual(ids, planets.map((p) => p.id).sort((a, b) => a - b));
  assert.ok(!ids.includes(sun.id));
  assert.ok(!ids.includes(unbound.id));

  const mu = engine.G * (1000 + 0.01);
  for (const entry of series) {
    const planet = planets.find((p) => p.id === entry.bodyId);
    const r = planet.pos[0];
    assert.deepEqual(Object.keys(entry).sort(), ['T', 'a', 'bodyId']);
    assert.ok(Math.abs(entry.a - r) <= 1e-6 * r, `a ${entry.a} vs r ${r}`);
    const expectedT = 2 * Math.PI * Math.sqrt((r * r * r) / mu);
    assert.ok(Math.abs(entry.T - expectedT) <= 1e-6 * expectedT, `T ${entry.T} vs ${expectedT}`);
  }

  const desc = tel.describePlot('kepler');
  assert.match(desc, /slope 1\.000/);
  assert.match(desc, /R² 1\.0000/);
  assert.match(desc, /ratio 1\.000/);
});

test('computeKeplerFit recovers slope 1, R², ratio and handles degenerate input', () => {
  const mu = 1.5;
  const k = (2 * Math.PI) / Math.sqrt(mu);
  const aVals = [1, 2, 4, 8];
  const entries = aVals.map((a, i) => ({ bodyId: i + 1, a, T: k * Math.pow(a, 1.5) }));

  const fit = computeKeplerFit(entries, mu);
  assert.equal(fit.n, 4);
  assert.ok(Math.abs(fit.slope - 1) < 1e-9, `slope ${fit.slope}`);
  assert.ok(Math.abs(fit.r2 - 1) < 1e-9, `r2 ${fit.r2}`);
  assert.ok(Math.abs(fit.ratio - 1) < 1e-9, `ratio ${fit.ratio}`);
  const theoryIntercept = Math.log10((4 * Math.PI * Math.PI) / mu);
  assert.ok(Math.abs(fit.theoryIntercept - theoryIntercept) < 1e-9);
  assert.ok(Math.abs(fit.intercept - theoryIntercept) < 1e-9);

  const scale = 1.1;
  const scaled = computeKeplerFit(entries.map((e) => ({ ...e, T: e.T * scale })), mu);
  assert.ok(Math.abs(scaled.slope - 1) < 1e-9);
  assert.ok(Math.abs(scaled.r2 - 1) < 1e-9);
  assert.ok(Math.abs(scaled.ratio - scale * scale) < 1e-9);

  const noisy = aVals.map((a, i) => ({
    bodyId: i + 1,
    a,
    T: k * Math.pow(a, 1.5) * (1 + 0.01 * (i - 1.5)),
  }));
  const nf = computeKeplerFit(noisy, mu);
  assert.ok(nf.slope > 0.9 && nf.slope < 1.1, `noisy slope ${nf.slope}`);
  assert.ok(nf.r2 > 0.99 && nf.r2 <= 1, `noisy r2 ${nf.r2}`);

  const empty = computeKeplerFit([], mu);
  assert.equal(empty.n, 0);
  assert.equal(empty.slope, null);
  assert.equal(empty.r2, null);
  assert.equal(empty.ratio, null);

  const one = computeKeplerFit([entries[0]], mu);
  assert.equal(one.n, 1);
  assert.equal(one.slope, null);
  assert.ok(Math.abs(one.ratio - 1) < 1e-9);
});

test('chaos divergence aggregates dr / log10dr, skips null, bounds ring', () => {
  const { engine } = makeCircularSystem([150]);
  let divergence = 0.0001;
  const tel = createTelemetry(engine, {}, {
    getDivergence: () => divergence,
    maxSamples: 3,
  });

  engine.step(0.05);
  tel.sample(true);
  let series = tel.getSeries('chaos');
  assert.equal(series.length, 1);
  assert.deepEqual(Object.keys(series[0]).sort(), ['dr', 'log10dr', 't']);
  assert.ok(Math.abs(series[0].dr - 1e-4) < 1e-15);
  assert.ok(Math.abs(series[0].log10dr - (-4)) < 1e-9);

  divergence = 0.5;
  engine.step(0.05);
  tel.sample(true);
  series = tel.getSeries('chaos');
  assert.equal(series.length, 2);
  assert.ok(Math.abs(series[1].dr - 0.5) < 1e-12);
  assert.ok(Math.abs(series[1].log10dr - Math.log10(0.5)) < 1e-9);

  divergence = null;
  engine.step(0.05);
  tel.sample(true);
  assert.equal(tel.getSeries('chaos').length, 2, 'null divergence adds nothing');

  divergence = 2;
  for (let i = 0; i < 5; i++) {
    engine.step(0.05);
    tel.sample(true);
  }
  series = tel.getSeries('chaos');
  assert.equal(series.length, 3);
  assert.ok(series.every((s) => s.dr === 2));
  assert.match(tel.describePlot('chaos'), /^dr /);

  const none = createTelemetry(engine, {}, { getDivergence: () => null });
  none.sample(true);
  assert.equal(none.getSeries('chaos').length, 0);
});

test('CSV exports have exact headers, values, and derived kepler columns', () => {
  const { engine, planets } = makeCircularSystem([80, 160]);
  let divergence = 0.01;
  const tel = createTelemetry(engine, {}, {
    getSelectedBody: () => planets[0],
    getDivergence: () => divergence,
    maxSamples: 10,
  });

  tel.sample(true);
  engine.step(0.3);
  tel.sample(true);

  const energyLines = tel.exportCSV('energy').split('\n');
  assert.equal(energyLines[0], 't,kinetic,potential,total');
  assert.equal(energyLines.length, 3);
  const energySeries = tel.getSeries('energy');
  const eRow = energyLines[1].split(',').map(Number);
  assert.equal(eRow.length, 4);
  assert.ok(eRow.every(Number.isFinite));
  assert.ok(Math.abs(eRow[0] - energySeries[0].t) < 1e-9);
  assert.ok(Math.abs(eRow[1] - energySeries[0].kinetic)
    <= 1e-6 * Math.max(1, Math.abs(energySeries[0].kinetic)));

  const srLines = tel.exportCSV('speed-radius').split('\n');
  assert.equal(srLines[0], 't,speed,radius,vCirc,vEsc');
  assert.equal(srLines.length, 3);
  assert.equal(srLines[1].split(',').length, 5);
  for (const line of srLines.slice(1)) {
    assert.ok(line.split(',').map(Number).every(Number.isFinite));
  }

  const chaosLines = tel.exportCSV('chaos').split('\n');
  assert.equal(chaosLines[0], 't,dr,log10dr');
  assert.equal(chaosLines.length, 3);
  const cRow = chaosLines[1].split(',').map(Number);
  assert.ok(Math.abs(cRow[1] - 0.01) < 1e-12);
  assert.ok(Math.abs(cRow[2] - (-2)) < 1e-9);

  const keplerLines = tel.exportCSV('kepler').split('\n');
  assert.equal(keplerLines[0], 'bodyId,a,T,T2,a3');
  assert.equal(keplerLines.length, 3, 'header + two planets');
  for (const line of keplerLines.slice(1)) {
    const [bodyId, a, T, T2, a3] = line.split(',');
    assert.ok(bodyId.length > 0);
    const an = Number(a);
    const Tn = Number(T);
    assert.ok(Number.isFinite(an) && Number.isFinite(Tn));
    assert.ok(Math.abs(Number(T2) - Tn * Tn) <= 1e-6 * Math.max(1, Math.abs(T2)));
    assert.ok(Math.abs(Number(a3) - an * an * an) <= 1e-6 * Math.max(1, Math.abs(a3)));
  }

  // Default exportCSV() uses the active plot.
  tel.setActivePlot('chaos');
  assert.equal(tel.exportCSV().split('\n')[0], 't,dr,log10dr');
  assert.equal(tel.exportCSV('bogus'), '');
});

test('exportJSON returns a versioned, detached snapshot of all series', () => {
  const { engine, planets } = makeCircularSystem([120]);
  const tel = createTelemetry(engine, {}, {
    getSelectedBody: () => planets[0],
    getDivergence: () => 0.005,
    maxSamples: 10,
  });
  engine.step(0.1);
  tel.sample(true);

  const json = tel.exportJSON();
  assert.equal(json.version, 1);
  assert.equal(typeof json.exportedAt, 'string');
  assert.ok(!Number.isNaN(Date.parse(json.exportedAt)));
  assert.ok(Math.abs(json.simTime - engine.simTime) < 1e-12);
  assert.deepEqual(Object.keys(json.plots).sort(), ['chaos', 'energy', 'kepler', 'speed-radius']);
  for (const id of PLOT_IDS) {
    assert.deepEqual(json.plots[id], tel.getSeries(id));
  }

  const round = JSON.parse(JSON.stringify(json));
  assert.equal(round.plots.energy.length, 1);
  json.plots.energy[0].total = -999;
  assert.notEqual(tel.getSeries('energy')[0].total, -999, 'JSON is detached');

  assert.equal(tel.downloadCSV('energy'), false, 'no DOM -> false, no throw');
  assert.equal(tel.downloadJSON(), false, 'no DOM -> false, no throw');

  tel.dispose();
  assert.equal(tel.getSeries('energy').length, 0);
  tel.sample(true);
  tel.render();
});

test('Canvas renderer draws all four plots in PRD colors, labels, and legends', () => {
  const { engine, planets } = makeCircularSystem([90, 170]);
  const canvases = {
    energy: createMockCanvas(),
    'speed-radius': createMockCanvas(),
    kepler: createMockCanvas(),
    chaos: createMockCanvas(),
  };
  const tel = createTelemetry(engine, canvases, {
    getSelectedBody: () => planets[0],
    getDivergence: () => 0.01,
    maxSamples: 10,
  });
  tel.resize();
  assert.equal(canvases.energy.width, 320, 'backing width sized');
  assert.equal(canvases.energy.height, 200, 'backing height sized');
  tel.sample(true);

  for (const id of PLOT_IDS) {
    for (const c of Object.values(canvases)) {
      c._texts.length = 0;
      c._fills.length = 0;
      c._strokes.length = 0;
    }
    tel.setActivePlot(id);
    tel.render();
    const canvas = canvases[id];
    assert.ok(canvas._texts.length > 0, `${id} drew text`);
    assert.ok(canvas._fills.includes('#0d1117'), `${id} panel bg #0d1117`);
    assert.ok(canvas._fills.includes('#131a24'), `${id} plot bg #131a24`);
    assert.ok(canvas._strokes.includes('#223044'), `${id} gridline #223044`);

    if (id === 'energy') {
      assert.ok(canvas._strokes.includes('#f5a524'), 'energy amber total');
      assert.ok(canvas._strokes.includes('#2dd4bf'), 'energy teal kinetic');
      assert.ok(canvas._strokes.includes('#8b9bb4'), 'energy dashed potential');
      assert.ok(canvas._texts.includes('E total'));
      assert.ok(canvas._texts.includes('t (sim-s)'));
    } else if (id === 'speed-radius') {
      assert.ok(canvas._strokes.includes('#2dd4bf'), 'speed teal');
      assert.ok(canvas._strokes.includes('#f5a524'), 'radius amber');
      assert.ok(canvas._strokes.includes('#3b82f6'), 'v_circ jet-blue');
      assert.ok(canvas._texts.includes('v_circ'));
      assert.ok(canvas._texts.includes('radius'));
      assert.ok(canvas._texts.includes('t (sim-s)'));
    } else if (id === 'kepler') {
      assert.ok(canvas._fills.includes('#f5a524'), 'kepler scatter amber');
      assert.ok(canvas._strokes.includes('#2dd4bf'), 'kepler theory teal');
      assert.ok(canvas._strokes.includes('#3b82f6'), 'kepler fit jet-blue');
      assert.ok(canvas._texts.includes('log10 a^3'));
      assert.ok(canvas._texts.includes('log10 T^2'));
      assert.ok(canvas._texts.some((t) => t.startsWith('R² ')), 'R² readout');
    } else if (id === 'chaos') {
      assert.ok(canvas._strokes.includes('#2dd4bf'), 'chaos series teal');
      assert.ok(canvas._strokes.includes('#ef4444'), 'chaos threshold danger');
      assert.ok(canvas._texts.includes('log10 dr'));
      assert.ok(canvas._texts.includes('t (sim-s)'));
    }
  }

  // Empty selection draws the flat hint text.
  const srCanvas = createMockCanvas();
  const noSel = createTelemetry(engine, { 'speed-radius': srCanvas }, {
    getSelectedBody: () => null,
  });
  noSel.setActivePlot('speed-radius');
  noSel.render();
  assert.ok(srCanvas._texts.includes('Select a body to plot speed / radius'));
  assert.ok(srCanvas._texts.includes('ORBIT SPEED & RADIUS'));

  // Zero-size canvases are guarded.
  const tiny = createMockCanvas(0, 0);
  const zero = createTelemetry(engine, { energy: tiny }, { getSelectedBody: () => null });
  zero.render();
  assert.equal(tiny._calls.length, 0);
});
