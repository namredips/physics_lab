// Physics Lab — guided-lab curriculum.
//
// Pure data + session logic. No three, no DOM; the mastery store abstracts
// storage so the module loads cleanly in Node. Imports only orbitalSpeed
// from the engine (all orbital-element / Roche / tidal diagnostics needed
// by the checkpoints are computed locally below so the curriculum never
// depends on UI or renderer state).
//
// The frozen export surface (design sec. 5):
//   LABS, LAB_MAP, getLab(id), createLabSession(labId, engine),
//   createMasteryStore(storage)
// Plus small helpers used by the Live Equation Inspector and checkpoint
// evaluators: markDone(ctx, id), formatEquation(eq, ctx),
// formatEquations(equations, ctx), MASTERY_STORAGE_KEY.

import { orbitalSpeed } from './engine.js';

const TAU = Math.PI * 2;
const FOUR_PI_SQ = 4 * Math.PI * Math.PI;

/** Mastery storage key (schema v1). */
export const MASTERY_STORAGE_KEY = 'physics-lab-mastery-v1';

/** Lab ids, in teaching order 1..7. */
export const LAB_IDS = Object.freeze({
  kepler: 'keplers-laws',
  escape: 'escape-velocity',
  slingshot: 'slingshot',
  roche: 'roche-limit',
  lagrange: 'lagrange',
  chaos: 'chaos',
  photon: 'photon-sphere',
});

// ---------------------------------------------------------------------------
// Small math / formatting helpers (pure)
// ---------------------------------------------------------------------------

function num(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value, lo, hi) {
  return Math.min(hi, Math.max(lo, value));
}

function clamp01(value) {
  return clamp(value, 0, 1);
}

function vecSub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function len3(v) {
  return Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
}

function normalize3(v) {
  const l = len3(v);
  if (!(l > 1e-12)) return [0, 0, 0];
  return [v[0] / l, v[1] / l, v[2] / l];
}

function distBetween(a, b) {
  if (!a || !b || !a.pos || !b.pos) return NaN;
  return Math.hypot(
    a.pos[0] - b.pos[0],
    a.pos[1] - b.pos[1],
    a.pos[2] - b.pos[2],
  );
}

function wrapAngle(delta) {
  let d = delta;
  while (d > Math.PI) d -= TAU;
  while (d < -Math.PI) d += TAU;
  return d;
}

function angleBetween(a, b) {
  const la = len3(a);
  const lb = len3(b);
  if (!(la > 1e-12) || !(lb > 1e-12)) return NaN;
  const cos = clamp(dot(a, b) / (la * lb), -1, 1);
  return Math.acos(cos);
}

function fmtNum(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '—';
    const abs = Math.abs(value);
    if (abs === 0) return '0';
    if (abs >= 1e6 || abs < 1e-3) return value.toExponential(2);
    if (abs >= 1000) return value.toFixed(0);
    if (abs >= 100) return value.toFixed(1);
    if (abs >= 1) return value.toFixed(2);
    return value.toFixed(3);
  }
  if (typeof value === 'string') return value;
  return '—';
}

function fmtValue(value) {
  if (typeof value === 'string') return value;
  return fmtNum(value);
}

// ---------------------------------------------------------------------------
// Body lookup / physics diagnostics (pure; mirrors the analytics contract)
// ---------------------------------------------------------------------------

function bodyOf(ctx, id) {
  if (!ctx) return null;
  if (typeof ctx.getBody === 'function') {
    const b = ctx.getBody(id);
    if (b) return b;
  }
  if (ctx.engine && typeof ctx.engine.getBody === 'function') {
    const b = ctx.engine.getBody(id);
    if (b) return b;
  }
  if (Array.isArray(ctx.bodies)) {
    for (const b of ctx.bodies) {
      if (b && b.id === id) return b;
    }
  }
  return null;
}

function engineG(ctx) {
  const g = ctx && ctx.engine ? ctx.engine.G : NaN;
  return Number.isFinite(g) && g > 0 ? g : 60;
}

function totalMomentumOf(bodies) {
  const p = [0, 0, 0];
  if (!Array.isArray(bodies)) return p;
  for (const b of bodies) {
    if (!b || !Array.isArray(b.vel)) continue;
    const m = num(b.mass);
    p[0] += m * b.vel[0];
    p[1] += m * b.vel[1];
    p[2] += m * b.vel[2];
  }
  return p;
}

function barycenterOf(bodies) {
  if (!Array.isArray(bodies)) return null;
  let m = 0;
  const c = [0, 0, 0];
  for (const b of bodies) {
    if (!b || !Array.isArray(b.pos) || !Number.isFinite(b.mass)) continue;
    m += b.mass;
    c[0] += b.pos[0] * b.mass;
    c[1] += b.pos[1] * b.mass;
    c[2] += b.pos[2] * b.mass;
  }
  if (!(m > 0)) return null;
  return [c[0] / m, c[1] / m, c[2] / m];
}

/**
 * Two-body orbital elements of `body` relative to `primary`.
 * Same shape/semantics as physics-analytics computeOrbitalElements.
 */
function orbitElements(body, primary, G) {
  if (!body || !primary || !Array.isArray(body.pos) || !Array.isArray(primary.pos)) return null;
  const g = Number.isFinite(G) && G > 0 ? G : 0;
  const mu = g * (num(body.mass) + num(primary.mass));
  if (!(mu > 0)) return null;
  const rvec = [
    body.pos[0] - primary.pos[0],
    body.pos[1] - primary.pos[1],
    body.pos[2] - primary.pos[2],
  ];
  const vvec = [
    num(body.vel?.[0]) - num(primary.vel?.[0]),
    num(body.vel?.[1]) - num(primary.vel?.[1]),
    num(body.vel?.[2]) - num(primary.vel?.[2]),
  ];
  const r = len3(rvec);
  if (!(r > 1e-9)) return null;
  const v2 = dot(vvec, vvec);
  const hVec = cross(rvec, vvec);
  const hMag = len3(hVec);
  const eps = 0.5 * v2 - mu / r;
  const vxh = cross(vvec, hVec);
  const eVec = [
    vxh[0] / mu - rvec[0] / r,
    vxh[1] / mu - rvec[1] / r,
    vxh[2] / mu - rvec[2] / r,
  ];
  const e = len3(eVec);
  const parabolicTol = 1e-3 * (mu / r);
  let classification;
  if (hMag <= 1e-9 * Math.sqrt(mu * r)) classification = 'radial';
  else if (Math.abs(eps) <= parabolicTol) classification = 'parabolic';
  else if (eps < 0 && e < 1) classification = 'bound';
  else classification = 'unbound';
  const a = Math.abs(eps) > 1e-12 * (mu / r) ? -mu / (2 * eps) : Infinity;
  const T = a > 0 && Number.isFinite(a) ? TAU * Math.sqrt((a * a * a) / mu) : Infinity;
  const p = hMag > 0 ? (hMag * hMag) / mu : 0;
  const r_p = p > 0 ? p / (1 + e) : 0;
  const r_a = p > 0 && e < 1 ? p / (1 - e) : Infinity;
  const vCirc = Math.sqrt(mu / r);
  const vEsc = Math.sqrt((2 * mu) / r);
  const speed = Math.sqrt(v2);
  const radialVel = dot(rvec, vvec) / r;
  let periapsisDir;
  if (e > 1e-9) periapsisDir = [eVec[0] / e, eVec[1] / e, eVec[2] / e];
  else periapsisDir = [rvec[0] / r, rvec[1] / r, rvec[2] / r];
  const inclinationRad = Math.acos(clamp(hMag > 0 ? hVec[1] / hMag : 1, -1, 1));
  return {
    bound: eps < -parabolicTol,
    classification,
    a,
    e,
    T,
    period: T,
    r_p,
    r_a,
    vCirc,
    vEsc,
    speed,
    r,
    radialVel,
    specificEnergy: eps,
    specificAngMom: hMag,
    hVec,
    eVec,
    periapsisDir,
    inclinationRad,
  };
}

function rocheRadiusOf(primary, secondary, mode = 'fluid') {
  if (!primary || !secondary) return 0;
  const Rp = num(primary.radius);
  const Rs = num(secondary.radius);
  const Mp = num(primary.mass);
  const Ms = num(secondary.mass);
  if (!(Rp > 0 && Rs > 0 && Mp > 0 && Ms > 0)) return 0;
  const rhoP = Mp / ((4 / 3) * Math.PI * Rp * Rp * Rp);
  const rhoS = Ms / ((4 / 3) * Math.PI * Rs * Rs * Rs);
  if (!(rhoP > 0 && rhoS > 0)) return 0;
  const k = mode === 'rigid' ? 1.26 : 2.44;
  return k * Rp * Math.cbrt(rhoP / rhoS);
}

function tidalOf(primary, secondary, G) {
  if (!primary || !secondary) return null;
  const d = distBetween(primary, secondary);
  const Rp = num(primary.radius);
  const Rs = num(secondary.radius);
  const Mp = num(primary.mass);
  const Ms = num(secondary.mass);
  const g = Number.isFinite(G) && G > 0 ? G : 0;
  if (!(d > Rs) || !(Rp > 0) || !(Rs > 0) || !(Mp > 0) || !(Ms > 0) || !(g > 0)) return null;
  const GM = g * Mp;
  const centre = GM / (d * d);
  const near = GM * (1 / ((d - Rs) * (d - Rs)) - 1 / (d * d));
  const far = GM * (1 / (d * d) - 1 / ((d + Rs) * (d + Rs)));
  const selfSurfaceGravity = (g * Ms) / (Rs * Rs);
  return { near, far, centre, selfSurfaceGravity };
}

function configureEngine(engine, opts = {}) {
  engine.G = 60;
  engine.softening = 0;
  engine.theta = 0.7;
  engine.useBarnesHut = false;
  engine.substeps = Number.isFinite(opts.substeps) ? opts.substeps : 2;
}

function zeroMomentum(engine) {
  const bodies = engine.bodies;
  if (!Array.isArray(bodies) || !bodies.length) return;
  let px = 0;
  let py = 0;
  let pz = 0;
  let heavy = null;
  for (const b of bodies) {
    const m = num(b.mass);
    px += m * num(b.vel[0]);
    py += m * num(b.vel[1]);
    pz += m * num(b.vel[2]);
    if (!heavy || m > num(heavy.mass)) heavy = b;
  }
  if (!heavy || !(num(heavy.mass) > 0)) return;
  heavy.vel[0] -= px / heavy.mass;
  heavy.vel[1] -= py / heavy.mass;
  heavy.vel[2] -= pz / heavy.mass;
}

/**
 * Place two existing bodies on a circular barycentric orbit with zero net
 * momentum. Body A starts on the -X side, body B on +X, orbiting about +Y.
 */
function placeCircularPair(engine, idA, idB, separation) {
  const a = engine.getBody(idA);
  const b = engine.getBody(idB);
  if (!a || !b || !(separation > 0)) return false;
  const G = Number.isFinite(engine.G) && engine.G > 0 ? engine.G : 60;
  const M = num(a.mass) + num(b.mass);
  if (!(M > 0)) return false;
  const vRel = orbitalSpeed(G, M, separation);
  const xa = -(num(b.mass) / M) * separation;
  const xb = (num(a.mass) / M) * separation;
  a.pos[0] = xa;
  a.pos[1] = 0;
  a.pos[2] = 0;
  b.pos[0] = xb;
  b.pos[1] = 0;
  b.pos[2] = 0;
  // Tangential direction for +X radial vector in the XZ plane is -Z.
  a.vel[0] = 0;
  a.vel[1] = 0;
  a.vel[2] = (num(b.mass) / M) * vRel;
  b.vel[0] = 0;
  b.vel[1] = 0;
  b.vel[2] = -(num(a.mass) / M) * vRel;
  return true;
}

/** Place `bodyId` on a circular orbit of radius `radius` around `centerId`. */
function placeOrbitAround(engine, bodyId, centerId, radius) {
  const b = engine.getBody(bodyId);
  const c = engine.getBody(centerId);
  if (!b || !c || !(radius > 0)) return false;
  const G = Number.isFinite(engine.G) && engine.G > 0 ? engine.G : 60;
  const mu = G * (num(b.mass) + num(c.mass));
  if (!(mu > 0)) return false;
  const v = orbitalSpeed(G, num(b.mass) + num(c.mass), radius);
  b.pos[0] = c.pos[0] + radius;
  b.pos[1] = c.pos[1];
  b.pos[2] = c.pos[2];
  b.vel[0] = c.vel[0];
  b.vel[1] = c.vel[1];
  b.vel[2] = c.vel[2] - v;
  return true;
}

// ---------------------------------------------------------------------------
// Local Kepler equal-area sector tracker (sessionCtx.tracker)
// ---------------------------------------------------------------------------

function createLocalKeplerTracker(opts = {}) {
  const maxGapDt = Number.isFinite(opts.maxGapDt) && opts.maxGapDt > 0 ? opts.maxGapDt : 3.0;
  let bodyId = opts.bodyId !== undefined ? opts.bodyId : null;
  let primaryId = opts.primaryId !== undefined ? opts.primaryId : null;
  let basis = null;
  let last = null;
  let areaSigned = 0;
  let areaAbs = 0;
  let elapsedTime = 0;
  let sampleCount = 0;
  let valid = true;
  let reason = null;
  let expectedArealVelocity = 0;

  function snapshot() {
    const arealVelocity = elapsedTime > 0 ? areaAbs / elapsedTime : 0;
    const ratio = expectedArealVelocity > 0 && elapsedTime > 0
      ? arealVelocity / expectedArealVelocity
      : 0;
    return {
      valid,
      reason,
      bodyId,
      primaryId,
      areaSigned,
      areaAbs,
      elapsedTime,
      arealVelocity,
      expectedArealVelocity,
      ratio,
      samples: sampleCount,
    };
  }

  function reset() {
    basis = null;
    last = null;
    areaSigned = 0;
    areaAbs = 0;
    elapsedTime = 0;
    sampleCount = 0;
    valid = true;
    reason = null;
    expectedArealVelocity = 0;
  }

  function observe(body, primary, simTime) {
    if (!body || !primary || !Array.isArray(body.pos) || !Array.isArray(primary.pos)) return null;
    if (!Number.isFinite(simTime)) return null;
    const rel = [
      body.pos[0] - primary.pos[0],
      body.pos[1] - primary.pos[1],
      body.pos[2] - primary.pos[2],
    ];
    const relVel = [
      num(body.vel?.[0]) - num(primary.vel?.[0]),
      num(body.vel?.[1]) - num(primary.vel?.[1]),
      num(body.vel?.[2]) - num(primary.vel?.[2]),
    ];
    const hVec = cross(rel, relVel);
    const hMag = len3(hVec);
    expectedArealVelocity = hMag / 2;
    if (!basis) {
      const r = len3(rel);
      if (!(r > 1e-9)) return null;
      const u = [rel[0] / r, rel[1] / r, rel[2] / r];
      let w;
      if (hMag > 1e-9) w = [hVec[0] / hMag, hVec[1] / hMag, hVec[2] / hMag];
      else w = [0, 1, 0];
      const v = cross(w, u);
      basis = { u, v, w };
      last = { x: dot(rel, u), y: dot(rel, v), t: simTime };
      valid = true;
      reason = null;
      sampleCount = 0;
      return snapshot();
    }
    const x = dot(rel, basis.u);
    const y = dot(rel, basis.v);
    const dt = simTime - last.t;
    if (!(dt > 0)) return snapshot();
    const jump = Math.hypot(x - last.x, y - last.y);
    if (dt > maxGapDt || jump > 500) {
      valid = false;
      reason = 'gap';
      last = { x, y, t: simTime };
      return snapshot();
    }
    const dArea = 0.5 * (last.x * y - x * last.y);
    areaSigned += dArea;
    areaAbs += Math.abs(dArea);
    elapsedTime += dt;
    sampleCount += 1;
    valid = true;
    reason = null;
    last = { x, y, t: simTime };
    return snapshot();
  }

  return {
    observe,
    reset,
    getState: snapshot,
    setTargets(nextBodyId, nextPrimaryId) {
      bodyId = nextBodyId;
      primaryId = nextPrimaryId;
    },
  };
}

// ---------------------------------------------------------------------------
// Shared construction helpers for labs
// ---------------------------------------------------------------------------

const INDICATOR_KEYS = ['hill', 'roche', 'lagrange', 'habitableZone', 'barycenter'];

function makeOverlaysHint({
  velocity = false,
  acceleration = false,
  force = false,
  potential = false,
  sector = false,
  indicators = {},
  twin = false,
} = {}) {
  const ind = {};
  for (const key of INDICATOR_KEYS) ind[key] = !!indicators[key];
  return {
    arrows: { velocity: !!velocity, acceleration: !!acceleration, force: !!force },
    potential: !!potential,
    sector: !!sector,
    indicators: ind,
    twin: !!twin,
  };
}

function makeEquation(id, heading, expression, units, intuition, values) {
  return { id, heading, expression, units, intuition, values };
}

// ---------------------------------------------------------------------------
// Lab 1 — Kepler's Laws: Areas and Periods
// ---------------------------------------------------------------------------

const KEPLER = {
  starId: 'kepler-star',
  probeId: 'kepler-probe',
  a: 100,
  e: 0.55,
  starMass: 1000,
  probeMass: 1,
  r0: 240,
};

function setupKeplers(engine) {
  configureEngine(engine);
  engine.clear();
  const G = engine.G;
  const { starId, probeId, a, e, starMass, probeMass } = KEPLER;
  const mu = G * (starMass + probeMass);
  const rp = a * (1 - e);
  const vp = Math.sqrt((mu * (1 + e)) / (a * (1 - e)));
  engine.addBody({
    id: starId,
    name: 'Helios',
    type: 'star',
    mass: starMass,
    radius: 14,
    pos: [0, 0, 0],
    vel: [0, 0, 0],
    color: 0xffb35c,
    temperature: 5800,
  });
  engine.addBody({
    id: probeId,
    name: 'Eccentric Probe',
    type: 'planet',
    mass: probeMass,
    radius: 2.2,
    pos: [rp, 0, 0],
    vel: [0, 0, -vp],
    color: 0x2dd4bf,
    temperature: 280,
  });
  return { ids: { star: starId, probe: probeId }, selectedId: probeId };
}

function setupKeplersCircular(engine) {
  configureEngine(engine);
  engine.clear();
  const G = engine.G;
  const { starId, probeId, a, starMass, probeMass } = KEPLER;
  const mu = G * (starMass + probeMass);
  const vCirc = Math.sqrt(mu / a);
  engine.addBody({
    id: starId, name: 'Helios', type: 'star', mass: starMass, radius: 14,
    pos: [0, 0, 0], vel: [0, 0, 0], color: 0xffb35c, temperature: 5800,
  });
  engine.addBody({
    id: probeId, name: 'Circular Probe', type: 'planet', mass: probeMass, radius: 2.2,
    pos: [a, 0, 0], vel: [0, 0, -vCirc], color: 0x2dd4bf, temperature: 280,
  });
  return { ids: { star: starId, probe: probeId }, selectedId: probeId };
}

const labKeplers = {
  id: LAB_IDS.kepler,
  order: 1,
  title: "Kepler's Laws: Areas and Periods",
  concept: "Kepler's three laws of planetary motion",
  minutes: 7,
  camera: { focusKey: 'probe', distance: 380 },
  setup: setupKeplers,
  prediction: {
    question: 'On an eccentric orbit, where does the planet move fastest?',
    choices: [
      { id: 'periapsis', label: 'At periapsis — its closest approach to the star' },
      { id: 'apoapsis', label: 'At apoapsis — farthest from the star' },
      { id: 'constant', label: 'At the same speed everywhere on the orbit' },
      { id: 'halfway', label: 'Halfway between periapsis and apoapsis' },
    ],
    correctChoiceId: 'periapsis',
  },
  criteria: [
    {
      id: 'eccentric-orbit',
      label: 'Confirm a bound, eccentric orbit (0.35 ≤ e ≤ 0.75)',
      evaluate(ctx) {
        const star = bodyOf(ctx, KEPLER.starId);
        const probe = bodyOf(ctx, KEPLER.probeId);
        if (!star || !probe) {
          return { met: false, value: null, detail: 'Star or probe missing — restart the lab.' };
        }
        const el = orbitElements(probe, star, engineG(ctx));
        if (!el) {
          return { met: false, value: null, detail: 'Orbit is degenerate; restart the lab.' };
        }
        const ok = el.classification === 'bound'
          && el.e >= 0.35 && el.e <= 0.75
          && el.a > 80 && el.a < 125
          && num(ctx.simTime) >= 1;
        if (ok) markDone(ctx, 'eccentric-orbit');
        return {
          met: ok,
          value: el.e,
          detail: ok
            ? `Bound ellipse measured: a = ${fmtNum(el.a)} sim-u, e = ${el.e.toFixed(2)}.`
            : `Waiting for a bound ellipse with e ≈ 0.55 (now a = ${fmtNum(el.a)} sim-u, e = ${fmtNum(el.e)}).`,
        };
      },
    },
    {
      id: 'equal-area',
      label: 'Verify equal areas in equal times (areal rate ≈ |h|/2)',
      evaluate(ctx) {
        const tracker = ctx && ctx.tracker;
        const st = tracker && typeof tracker.getState === 'function' ? tracker.getState() : null;
        if (!st || !(st.samples >= 1)) {
          return {
            met: false,
            value: null,
            detail: 'Collecting sweep samples — let the orbit run.',
          };
        }
        const ratio = st.ratio;
        const ok = st.valid
          && st.elapsedTime >= 10
          && st.samples >= 15
          && Number.isFinite(ratio)
          && Math.abs(ratio - 1) <= 0.08;
        if (ok) markDone(ctx, 'equal-area');
        return {
          met: ok,
          value: Number.isFinite(ratio) ? ratio : null,
          detail: ok
            ? `Swept-area rate / (|h|/2) = ${ratio.toFixed(3)} over ${st.elapsedTime.toFixed(1)} sim-s — equal areas in equal times.`
            : st.valid
              ? `Measured area-rate ratio ${fmtNum(ratio)} after ${st.elapsedTime.toFixed(1)} sim-s — keep sweeping (need ≥ 10 sim-s near 1.00).`
              : 'Sampling gap was too large — slow the simulation or lower the time scale so the sweep stays continuous.',
        };
      },
    },
    {
      id: 'period-law',
      label: 'Measure the period and check T² ∝ a³ (Kepler’s third law)',
      evaluate(ctx) {
        const star = bodyOf(ctx, KEPLER.starId);
        const probe = bodyOf(ctx, KEPLER.probeId);
        const el = star && probe ? orbitElements(probe, star, engineG(ctx)) : null;
        const measured = ctx && ctx.metrics ? ctx.metrics.measuredPeriod : null;
        if (!el || !Number.isFinite(measured) || measured <= 0) {
          return {
            met: false,
            value: Number.isFinite(measured) ? measured : null,
            detail: 'Complete one full orbit so the period can be timed from the sweep.',
          };
        }
        const predicted = el.T;
        const relErr = Number.isFinite(predicted) && predicted > 0
          ? Math.abs(measured - predicted) / predicted
          : Infinity;
        const ok = predicted > 0 && relErr <= 0.06 && el.a > 0;
        if (ok) markDone(ctx, 'period-law');
        const t2a3 = el.a > 0 ? (measured * measured) / (el.a * el.a * el.a) : NaN;
        const expectedRatio = FOUR_PI_SQ / (engineG(ctx) * (KEPLER.starMass + KEPLER.probeMass));
        return {
          met: ok,
          value: measured,
          detail: ok
            ? `Measured T = ${fmtNum(measured)} sim-s vs predicted ${fmtNum(predicted)} sim-s; T²/a³ = ${fmtNum(t2a3)} vs 4π²/(G·M) = ${fmtNum(expectedRatio)}.`
            : `Measured T = ${fmtNum(measured)} sim-s vs predicted ${fmtNum(predicted)} sim-s — finish a clean orbit for the T²/a³ check.`,
        };
      },
    },
  ],
  equations: [
    makeEquation(
      'newton-gravity',
      "Newton's law of gravity",
      'g = G·M / r² = {G} × {M} / {r}² = {g}',
      { G: 'sim-u^3/(sim-M·s^2)', M: 'sim-M', r: 'sim-u', g: 'sim-u/s^2' },
      'Gravity weakens with the square of distance: double the separation and the pull drops to a quarter.',
      (ctx) => {
        const star = bodyOf(ctx, KEPLER.starId);
        const probe = bodyOf(ctx, KEPLER.probeId);
        const G = engineG(ctx);
        const M = star ? num(star.mass) : 0;
        const r = star && probe ? distBetween(probe, star) : 0;
        const g = r > 0 ? (G * M) / (r * r) : 0;
        return { G, M, r, g };
      },
    ),
    makeEquation(
      'circular-speed',
      'Circular orbital speed',
      'v_circ = √(G·M / r) = √({G} × {M} / {r}) = {vCirc}',
      { G: 'sim-u^3/(sim-M·s^2)', M: 'sim-M', r: 'sim-u', vCirc: 'sim-u/s' },
      'A circular orbit is a permanent fall: the sideways speed needed so gravity bends the path exactly as fast as the planet moves away.',
      (ctx) => {
        const star = bodyOf(ctx, KEPLER.starId);
        const probe = bodyOf(ctx, KEPLER.probeId);
        const G = engineG(ctx);
        const M = star ? num(star.mass) + (probe ? num(probe.mass) : 0) : 0;
        const r = star && probe ? distBetween(probe, star) : 0;
        const vCirc = r > 0 ? Math.sqrt((G * M) / r) : 0;
        return { G, M, r, vCirc };
      },
    ),
    makeEquation(
      'kepler-third',
      "Kepler's third law",
      'T = 2π√(a³ / (G·M)) = 2π√({a}³ / ({G} × {M})) = {T}',
      { a: 'sim-u', G: 'sim-u^3/(sim-M·s^2)', M: 'sim-M', T: 'sim-s' },
      'The square of the period grows with the cube of the orbit’s average radius — measure a, and you know the clock.',
      (ctx) => {
        const star = bodyOf(ctx, KEPLER.starId);
        const probe = bodyOf(ctx, KEPLER.probeId);
        const G = engineG(ctx);
        const M = star ? num(star.mass) + (probe ? num(probe.mass) : 0) : 0;
        const el = star && probe ? orbitElements(probe, star, G) : null;
        const a = el && Number.isFinite(el.a) && el.a > 0 ? el.a : 0;
        const T = a > 0 && M > 0 ? TAU * Math.sqrt((a * a * a) / (G * M)) : 0;
        return { a, G, M, T };
      },
    ),
  ],
  actions: [
    {
      id: 'restart',
      label: 'Restart the eccentric orbit (a = 100, e = 0.55)',
      apply(ctx) {
        const engine = ctx && ctx.engine;
        if (!engine) return;
        setupKeplers(engine);
        ctx.session?.resetObservations?.();
      },
    },
    {
      id: 'try-circular',
      label: 'Compare a circular orbit at the same semi-major axis',
      apply(ctx) {
        const engine = ctx && ctx.engine;
        if (!engine) return;
        setupKeplersCircular(engine);
        ctx.session?.resetObservations?.();
      },
    },
  ],
  overlaysHint: makeOverlaysHint({ velocity: true, acceleration: true, sector: true }),
  telemetryPlot: 'kepler',
  debrief: {
    heading: 'What you just discovered',
    paragraphs: [
      "Kepler's second law is conservation of angular momentum in disguise: the line from star to planet sweeps equal areas in equal times, so the planet races through periapsis and crawls near apoapsis.",
      "The shape fixes the clock. Squaring the period and dividing by the cube of the semi-major axis gives the same number, 4π²/(G·M), for every orbit around the same mass — Kepler's third law, live from your measurements.",
      'Compare the circular-orbit action: at the same semi-major axis it has the same period as the eccentric ellipse, but a constant speed instead of a racing periapsis.',
    ],
    takeaway: 'Equal areas, and T² ∝ a³ — geometry and time locked together by gravity.',
    nextExperiment: 'Open Escape Velocity & Orbital Energy and raise the launch speed until the ellipse opens into a parabola, then a hyperbola.',
  },
};

// ---------------------------------------------------------------------------
// Lab 2 — Escape Velocity & Orbital Energy
// ---------------------------------------------------------------------------

const ESCAPE = {
  starId: 'escape-star',
  probeId: 'escape-probe',
  starMass: 1000,
  probeMass: 1,
  r0: 120,
  circularFactor: Math.SQRT1_2,
};

function placeEscapeProbe(engine, factor) {
  const star = engine.getBody(ESCAPE.starId);
  const probe = engine.getBody(ESCAPE.probeId);
  if (!star || !probe) return false;
  const G = Number.isFinite(engine.G) && engine.G > 0 ? engine.G : 60;
  const mu = G * (num(star.mass) + num(probe.mass));
  const r = ESCAPE.r0;
  const vEsc = Math.sqrt((2 * mu) / r);
  star.pos[0] = 0; star.pos[1] = 0; star.pos[2] = 0;
  star.vel[0] = 0; star.vel[1] = 0; star.vel[2] = 0;
  probe.pos[0] = r; probe.pos[1] = 0; probe.pos[2] = 0;
  probe.vel[0] = 0; probe.vel[1] = 0; probe.vel[2] = -vEsc * factor;
  return true;
}

function setupEscape(engine) {
  configureEngine(engine);
  engine.clear();
  engine.addBody({
    id: ESCAPE.starId, name: 'Hearth', type: 'star', mass: ESCAPE.starMass, radius: 14,
    pos: [0, 0, 0], vel: [0, 0, 0], color: 0xffb35c, temperature: 5800,
  });
  engine.addBody({
    id: ESCAPE.probeId, name: 'Test Probe', type: 'planet', mass: ESCAPE.probeMass, radius: 2.2,
    pos: [ESCAPE.r0, 0, 0], vel: [0, 0, 0], color: 0x2dd4bf, temperature: 280,
  });
  placeEscapeProbe(engine, ESCAPE.circularFactor);
  return { ids: { star: ESCAPE.starId, probe: ESCAPE.probeId }, selectedId: ESCAPE.probeId };
}

const labEscape = {
  id: LAB_IDS.escape,
  order: 2,
  title: 'Escape Velocity & Orbital Energy',
  concept: 'Specific orbital energy and the escape speed',
  minutes: 6,
  camera: { focusKey: 'probe', distance: 420 },
  setup: setupEscape,
  prediction: {
    question: 'A probe is launched from r = 120 exactly at escape speed. What happens?',
    choices: [
      { id: 'parabolic', label: 'It escapes, slowing to zero speed as it reaches infinity — a parabolic path' },
      { id: 'hyperbolic', label: 'It escapes at constant speed forever — a hyperbolic path' },
      { id: 'bound', label: 'It falls back because escape speed is only for circular orbits' },
      { id: 'stop', label: 'It stops instantly once the engines cut off' },
    ],
    correctChoiceId: 'parabolic',
  },
  criteria: [
    {
      id: 'bound-orbit',
      label: 'Observe a bound orbit (ε < 0)',
      evaluate(ctx) {
        const star = bodyOf(ctx, ESCAPE.starId);
        const probe = bodyOf(ctx, ESCAPE.probeId);
        if (!star || !probe) {
          return { met: false, value: null, detail: 'Star or probe missing — relaunch the lab.' };
        }
        const el = orbitElements(probe, star, engineG(ctx));
        if (!el) return { met: false, value: null, detail: 'Orbit is degenerate.' };
        const ok = el.classification === 'bound' && num(ctx.simTime) >= 2;
        if (ok) markDone(ctx, 'bound-orbit');
        return {
          met: ok,
          value: el.specificEnergy,
          detail: ok
            ? `Bound: specific energy ε = ${fmtNum(el.specificEnergy)} sim-u²/s² is negative — the probe is trapped in the well.`
            : `Let the circular launch run — currently ε = ${fmtNum(el.specificEnergy)} sim-u²/s² (${el.classification}).`,
        };
      },
    },
    {
      id: 'parabolic-threshold',
      label: 'Hit escape speed exactly (ε ≈ 0, speed ≈ v_esc)',
      evaluate(ctx) {
        const star = bodyOf(ctx, ESCAPE.starId);
        const probe = bodyOf(ctx, ESCAPE.probeId);
        if (!star || !probe) {
          return { met: false, value: null, detail: 'Star or probe missing — relaunch the lab.' };
        }
        const el = orbitElements(probe, star, engineG(ctx));
        if (!el) return { met: false, value: null, detail: 'Orbit is degenerate.' };
        const ratio = el.vEsc > 0 ? el.speed / el.vEsc : 0;
        const ok = el.classification === 'parabolic' && Math.abs(ratio - 1) <= 0.01;
        if (ok) markDone(ctx, 'parabolic-threshold');
        return {
          met: ok,
          value: ratio,
          detail: ok
            ? `Launch speed = ${ratio.toFixed(4)} × v_esc and ε = ${fmtNum(el.specificEnergy)} — the orbit is a parabola.`
            : `Current speed is ${ratio.toFixed(3)} × v_esc (ε = ${fmtNum(el.specificEnergy)}). Use “Launch at exactly escape speed”.`,
        };
      },
    },
    {
      id: 'hyperbolic-escape',
      label: 'Launch faster than escape speed (ε > 0) and watch it recede',
      evaluate(ctx) {
        const star = bodyOf(ctx, ESCAPE.starId);
        const probe = bodyOf(ctx, ESCAPE.probeId);
        if (!star || !probe) {
          return { met: false, value: null, detail: 'Star or probe missing — relaunch the lab.' };
        }
        const el = orbitElements(probe, star, engineG(ctx));
        if (!el) return { met: false, value: null, detail: 'Orbit is degenerate.' };
        const ok = el.classification === 'unbound'
          && el.specificEnergy > 0
          && el.r > ESCAPE.r0 * 1.15;
        if (ok) markDone(ctx, 'hyperbolic-escape');
        return {
          met: ok,
          value: el.specificEnergy,
          detail: ok
            ? `Hyperbolic escape: ε = ${fmtNum(el.specificEnergy)} sim-u²/s² > 0, and the probe has climbed to r = ${fmtNum(el.r)} sim-u.`
            : `Current ε = ${fmtNum(el.specificEnergy)} sim-u²/s² at r = ${fmtNum(el.r)} sim-u. A 1.4× launch will escape; let it climb past ${fmtNum(ESCAPE.r0 * 1.15)} sim-u.`,
        };
      },
    },
  ],
  equations: [
    makeEquation(
      'escape-speed',
      'Escape speed',
      'v_esc = √(2·G·M / r) = √(2 × {G} × {M} / {r}) = {vEsc}',
      { G: 'sim-u^3/(sim-M·s^2)', M: 'sim-M', r: 'sim-u', vEsc: 'sim-u/s' },
      'Escape speed is where kinetic energy exactly cancels the gravity well: reach it and you coast to infinity with zero speed left over.',
      (ctx) => {
        const star = bodyOf(ctx, ESCAPE.starId);
        const probe = bodyOf(ctx, ESCAPE.probeId);
        const G = engineG(ctx);
        const M = (star ? num(star.mass) : 0) + (probe ? num(probe.mass) : 0);
        const r = star && probe ? distBetween(probe, star) : 0;
        const vEsc = r > 0 ? Math.sqrt((2 * G * M) / r) : 0;
        return { G, M, r, vEsc };
      },
    ),
    makeEquation(
      'specific-energy',
      'Specific orbital energy',
      'ε = v²/2 − G·M/r = {v}²/2 − ({G} × {M}) / {r} = {epsilon}',
      {
        v: 'sim-u/s',
        G: 'sim-u^3/(sim-M·s^2)',
        M: 'sim-M',
        r: 'sim-u',
        epsilon: 'sim-u^2/s^2',
      },
      'Energy per unit mass is the orbit’s label: negative = bound ellipse, zero = exact escape parabola, positive = hyperbolic fly-by.',
      (ctx) => {
        const star = bodyOf(ctx, ESCAPE.starId);
        const probe = bodyOf(ctx, ESCAPE.probeId);
        const G = engineG(ctx);
        const M = (star ? num(star.mass) : 0) + (probe ? num(probe.mass) : 0);
        const r = star && probe ? distBetween(probe, star) : 0;
        const el = star && probe ? orbitElements(probe, star, G) : null;
        const v = el ? el.speed : 0;
        const epsilon = el ? el.specificEnergy : 0;
        return { v, G, M, r, epsilon };
      },
    ),
    makeEquation(
      'circular-speed',
      'Circular speed at the launch radius',
      'v_circ = √(G·M / r) = √({G} × {M} / {r}) = {vCirc}',
      { G: 'sim-u^3/(sim-M·s^2)', M: 'sim-M', r: 'sim-u', vCirc: 'sim-u/s' },
      'Circular speed is 1/√2 of escape speed: launch at v_circ and you orbit; at v_esc you leave.',
      (ctx) => {
        const star = bodyOf(ctx, ESCAPE.starId);
        const probe = bodyOf(ctx, ESCAPE.probeId);
        const G = engineG(ctx);
        const M = (star ? num(star.mass) : 0) + (probe ? num(probe.mass) : 0);
        const r = star && probe ? distBetween(probe, star) : 0;
        const vCirc = r > 0 ? Math.sqrt((G * M) / r) : 0;
        return { G, M, r, vCirc };
      },
    ),
  ],
  actions: [
    {
      id: 'launch-bound',
      label: 'Relaunch on a circular bound orbit (v = v_circ)',
      apply(ctx) {
        const engine = ctx && ctx.engine;
        if (!engine) return;
        placeEscapeProbe(engine, ESCAPE.circularFactor);
        ctx.session?.resetObservations?.();
      },
    },
    {
      id: 'launch-parabolic',
      label: 'Relaunch at exactly escape speed (v = v_esc)',
      apply(ctx) {
        const engine = ctx && ctx.engine;
        if (!engine) return;
        placeEscapeProbe(engine, 1);
        ctx.session?.resetObservations?.();
      },
    },
    {
      id: 'launch-hyperbolic',
      label: 'Relaunch at 1.4 × escape speed',
      apply(ctx) {
        const engine = ctx && ctx.engine;
        if (!engine) return;
        placeEscapeProbe(engine, 1.4);
        ctx.session?.resetObservations?.();
      },
    },
  ],
  overlaysHint: makeOverlaysHint({ velocity: true, acceleration: true }),
  telemetryPlot: 'energy',
  debrief: {
    heading: 'What you just discovered',
    paragraphs: [
      "Specific orbital energy doesn't care how you launch, only how fast: negative means bound, zero is the knife-edge parabola at escape speed, positive means the probe will coast to infinity forever.",
      'Escape speed is √2 times circular speed at the same radius. The energy plot stays flat during each launch because gravity is conservative — the sign of that total is the whole story.',
      'At exactly escape speed the probe keeps climbing forever while its speed tends to zero; give it any extra and its speed at infinity stays positive.',
    ],
    takeaway: 'The sign of specific orbital energy decides your fate: bound, parabolic, or gone.',
    nextExperiment: 'Move to Gravity Assist: Stealing Momentum and see how a moving giant can change a probe’s energy without firing a rocket.',
  },
};

// ---------------------------------------------------------------------------
// Lab 3 — Gravity Assist: Stealing Momentum
// ---------------------------------------------------------------------------

const SLING = {
  giantId: 'slingshot-giant',
  probeId: 'slingshot-probe',
  giantMass: 3000,
  giantRadius: 20,
  probeMass: 1,
  probeRadius: 2,
  giantVel: [0, 0, 30],
  probePos: [-400, 0, -100],
  probeVel: [44, 0, 30],
  initialSpeed: Math.hypot(44, 0, 30),
  initialDir: normalize3([44, 0, 30]),
  initialMomentum: [
    1 * 44 + 3000 * 0,
    1 * 0 + 3000 * 0,
    1 * 30 + 3000 * 30,
  ],
  momentumScale: Math.hypot(44, 0, 90030),
};

function setupSlingshot(engine) {
  configureEngine(engine);
  engine.clear();
  engine.addBody({
    id: SLING.giantId, name: 'Jove', type: 'planet', mass: SLING.giantMass, radius: SLING.giantRadius,
    pos: [0, 0, 0], vel: SLING.giantVel.slice(), color: 0xd6a86a, temperature: 165, rings: true,
  });
  engine.addBody({
    id: SLING.probeId, name: 'Voyager Probe', type: 'comet', mass: SLING.probeMass, radius: SLING.probeRadius,
    pos: SLING.probePos.slice(), vel: SLING.probeVel.slice(), color: 0xa5f3fc, temperature: 120,
  });
  return { ids: { giant: SLING.giantId, probe: SLING.probeId }, selectedId: SLING.probeId };
}

const labSlingshot = {
  id: LAB_IDS.slingshot,
  order: 3,
  title: 'Gravity Assist: Stealing Momentum',
  concept: 'Momentum exchange and gravitational slingshot',
  minutes: 7,
  camera: { focusKey: 'probe', distance: 520 },
  setup: setupSlingshot,
  prediction: {
    question: 'A probe passes behind a giant that is moving forward. What can it steal from the giant?',
    choices: [
      { id: 'momentum', label: 'Momentum — the probe speeds up while the giant slows by a tiny amount' },
      { id: 'nothing', label: 'Nothing — a flyby always leaves the probe’s speed unchanged' },
      { id: 'unlimited', label: 'Unlimited energy — the probe always leaves faster than escape speed' },
      { id: 'mass', label: 'Mass — the giant transfers some of its mass to the probe' },
    ],
    correctChoiceId: 'momentum',
  },
  criteria: [
    {
      id: 'close-approach',
      label: 'Pass close behind the giant (within 100 sim-u of its centre)',
      evaluate(ctx) {
        const giant = bodyOf(ctx, SLING.giantId);
        const probe = bodyOf(ctx, SLING.probeId);
        if (!giant || !probe) {
          return { met: false, value: null, detail: 'Giant or probe missing — reset the flyby.' };
        }
        const d = distBetween(probe, giant);
        const minDist = ctx.metrics && Number.isFinite(ctx.metrics.minDist)
          ? ctx.metrics.minDist
          : d;
        const ok = Number.isFinite(minDist) && minDist <= 100;
        if (ok) markDone(ctx, 'close-approach');
        return {
          met: ok,
          value: Number.isFinite(minDist) ? minDist : null,
          detail: ok
            ? `Closest approach recorded: ${fmtNum(minDist)} sim-u from the giant’s centre (radius ${SLING.giantRadius}).`
            : `Closest approach so far: ${fmtNum(minDist)} sim-u. Let the probe fall past the giant; do not reset mid-pass.`,
        };
      },
    },
    {
      id: 'speed-boost',
      label: 'Measure a speed boost after the encounter (≥ 20% faster once clear of the giant)',
      evaluate(ctx) {
        const giant = bodyOf(ctx, SLING.giantId);
        const probe = bodyOf(ctx, SLING.probeId);
        if (!giant || !probe) {
          return { met: false, value: null, detail: 'Giant or probe missing — reset the flyby.' };
        }
        const speed = len3(probe.vel);
        const d = distBetween(probe, giant);
        const gain = speed / SLING.initialSpeed - 1;
        const ok = d > 300 && speed >= SLING.initialSpeed * 1.2;
        if (ok) markDone(ctx, 'speed-boost');
        return {
          met: ok,
          value: gain,
          detail: ok
            ? `Probe speed rose from ${fmtNum(SLING.initialSpeed)} to ${fmtNum(speed)} sim-u/s (+${(gain * 100).toFixed(1)}%) after leaving the giant.`
            : `Current speed ${fmtNum(speed)} sim-u/s vs launch ${fmtNum(SLING.initialSpeed)} sim-u/s at separation ${fmtNum(d)} sim-u — let it recede past 300 sim-u to measure the boost.`,
        };
      },
    },
    {
      id: 'trajectory-deflected',
      label: 'Confirm the trajectory was bent (≥ 25° from launch heading)',
      evaluate(ctx) {
        const probe = bodyOf(ctx, SLING.probeId);
        const giant = bodyOf(ctx, SLING.giantId);
        if (!probe || !giant) {
          return { met: false, value: null, detail: 'Giant or probe missing — reset the flyby.' };
        }
        const d = distBetween(probe, giant);
        const angleRad = angleBetween(probe.vel, SLING.initialDir);
        const angleDeg = Number.isFinite(angleRad) ? (angleRad * 180) / Math.PI : 0;
        const ok = d > 300 && Number.isFinite(angleDeg) && angleDeg >= 25;
        if (ok) markDone(ctx, 'trajectory-deflected');
        return {
          met: ok,
          value: angleDeg,
          detail: ok
            ? `Velocity direction changed by ${angleDeg.toFixed(1)}° from the launch heading once clear of the giant.`
            : `Heading currently deflected ${fmtNum(angleDeg)}° at ${fmtNum(d)} sim-u — let it exit past 300 sim-u.`,
        };
      },
    },
    {
      id: 'momentum-conserved',
      label: 'Check total momentum is conserved (giant lost what the probe gained)',
      evaluate(ctx) {
        const p = ctx && ctx.engine && typeof ctx.engine.totalMomentum === 'function'
          ? ctx.engine.totalMomentum()
          : totalMomentumOf(ctx && ctx.bodies);
        const dp = Math.hypot(
          p[0] - SLING.initialMomentum[0],
          p[1] - SLING.initialMomentum[1],
          p[2] - SLING.initialMomentum[2],
        );
        const ok = Number.isFinite(dp) && dp <= 1e-4 * SLING.momentumScale;
        if (ok) markDone(ctx, 'momentum-conserved');
        return {
          met: ok,
          value: dp,
          detail: ok
            ? `Total momentum drift: ${dp.toExponential(2)} (|P| ≈ ${fmtNum(SLING.momentumScale)}) — the giant paid exactly what the probe gained.`
            : `Momentum drift ${dp.toExponential(2)} — reset the flyby and keep the system intact.`,
        };
      },
    },
  ],
  equations: [
    makeEquation(
      'specific-energy',
      'Specific orbital energy relative to the giant',
      'ε = v_rel²/2 − G·M/r = {v}²/2 − ({G} × {M}) / {r} = {epsilon}',
      {
        v: 'sim-u/s',
        G: 'sim-u^3/(sim-M·s^2)',
        M: 'sim-M',
        r: 'sim-u',
        epsilon: 'sim-u^2/s^2',
      },
      'In the giant’s rest frame the flyby is elastic: ε stays constant. All the speed gain comes from switching back to the simulation frame where the giant is moving.',
      (ctx) => {
        const giant = bodyOf(ctx, SLING.giantId);
        const probe = bodyOf(ctx, SLING.probeId);
        const G = engineG(ctx);
        const M = (giant ? num(giant.mass) : 0) + (probe ? num(probe.mass) : 0);
        const r = giant && probe ? distBetween(probe, giant) : 0;
        const el = giant && probe ? orbitElements(probe, giant, G) : null;
        return { v: el ? el.speed : 0, G, M, r, epsilon: el ? el.specificEnergy : 0 };
      },
    ),
    makeEquation(
      'newton-gravity',
      "Newton's law of gravity",
      'g = G·M / r² = {G} × {M} / {r}² = {g}',
      { G: 'sim-u^3/(sim-M·s^2)', M: 'sim-M', r: 'sim-u', g: 'sim-u/s^2' },
      'The giant’s pull is strongest at closest approach — that is where the trajectory bends and the momentum trade happens.',
      (ctx) => {
        const giant = bodyOf(ctx, SLING.giantId);
        const probe = bodyOf(ctx, SLING.probeId);
        const G = engineG(ctx);
        const M = giant ? num(giant.mass) : 0;
        const r = giant && probe ? distBetween(probe, giant) : 0;
        const g = r > 0 ? (G * M) / (r * r) : 0;
        return { G, M, r, g };
      },
    ),
  ],
  actions: [
    {
      id: 'reset-flyby',
      label: 'Reset the flyby approach',
      apply(ctx) {
        const engine = ctx && ctx.engine;
        if (!engine) return;
        setupSlingshot(engine);
        ctx.session?.resetObservations?.();
      },
    },
  ],
  overlaysHint: makeOverlaysHint({ velocity: true, acceleration: true }),
  telemetryPlot: 'speed-radius',
  debrief: {
    heading: 'What you just discovered',
    paragraphs: [
      'In the giant’s own frame the flyby is an elastic bounce: the probe’s speed relative to the giant is unchanged, only its direction bends. Switch back to the simulation frame and that bent direction adds to the giant’s forward motion — the probe leaves faster.',
      'Momentum is the bookkeeping that makes it legal: whatever momentum the probe gains along the giant’s motion, the giant loses. With a mass ratio of 3000 to 1 the giant’s recoil is imperceptible, but total momentum stays conserved to machine precision.',
    ],
    takeaway: 'A gravity assist is a momentum trade: the probe borrows speed from a moving world and the world pays the tiny recoil.',
    nextExperiment: 'Open Tides & the Roche Limit and trade a single flyby for a slow inward spiral, watching the tidal gradient grow as the gap shrinks.',
  },
};

// ---------------------------------------------------------------------------
// Lab 4 — Tides & the Roche Limit (honest Newtonian model)
// ---------------------------------------------------------------------------

const ROCHE = {
  primaryId: 'roche-primary',
  moonId: 'roche-moon',
  primaryMass: 4000,
  primaryRadius: 30,
  moonMass: 25,
  moonRadius: 8,
  startSeparation: 240,
};

function setupRoche(engine) {
  configureEngine(engine);
  engine.clear();
  engine.addBody({
    id: ROCHE.primaryId, name: 'Thrym', type: 'planet', mass: ROCHE.primaryMass, radius: ROCHE.primaryRadius,
    pos: [0, 0, 0], vel: [0, 0, 0], color: 0xd6a86a, temperature: 420,
  });
  engine.addBody({
    id: ROCHE.moonId, name: 'Ymir', type: 'moon', mass: ROCHE.moonMass, radius: ROCHE.moonRadius,
    pos: [0, 0, 0], vel: [0, 0, 0], color: 0xcbd5e1, temperature: 110,
  });
  placeCircularPair(engine, ROCHE.primaryId, ROCHE.moonId, ROCHE.startSeparation);
  return { ids: { primary: ROCHE.primaryId, moon: ROCHE.moonId }, selectedId: ROCHE.moonId };
}

function rocheStateOf(ctx) {
  const primary = bodyOf(ctx, ROCHE.primaryId);
  const moon = bodyOf(ctx, ROCHE.moonId);
  if (!primary || !moon) return null;
  const G = engineG(ctx);
  const d = distBetween(primary, moon);
  const roche = rocheRadiusOf(primary, moon, 'fluid');
  const rocheRigid = rocheRadiusOf(primary, moon, 'rigid');
  const tidal = tidalOf(primary, moon, G);
  return { primary, moon, G, d, roche, rocheRigid, tidal };
}

function placeRocheSeparation(engine, separation) {
  const ok = placeCircularPair(engine, ROCHE.primaryId, ROCHE.moonId, separation);
  return ok;
}

const labRoche = {
  id: LAB_IDS.roche,
  order: 4,
  title: 'Tides & the Roche Limit',
  concept: 'Tidal gradients and the Roche limit (honest Newtonian model)',
  minutes: 7,
  camera: { focusKey: 'moon', distance: 520 },
  setup: setupRoche,
  prediction: {
    question: 'A fluid moon spirals inside its Roche limit. What should this honest model show?',
    choices: [
      { id: 'limit-marked', label: 'Tidal stretch is measured and the crossing is marked, but the moon stays intact — the simulation does not model fragmentation' },
      { id: 'explodes', label: 'The moon breaks into a ring of debris automatically' },
      { id: 'nothing', label: 'Nothing measurable changes with distance' },
      { id: 'escape', label: 'The moon is flung away faster than escape speed' },
    ],
    correctChoiceId: 'limit-marked',
  },
  criteria: [
    {
      id: 'tidal-gradient-measured',
      label: 'Bring the moon inward and compare near-side vs far-side tides',
      evaluate(ctx) {
        const s = rocheStateOf(ctx);
        if (!s || !s.tidal) {
          return { met: false, value: null, detail: 'Bodies missing or too close — restart or raise the moon.' };
        }
        const ok = Number.isFinite(s.d)
          && s.d <= 0.7 * ROCHE.startSeparation
          && s.tidal.near > s.tidal.far
          && s.tidal.far > 0;
        if (ok) markDone(ctx, 'tidal-gradient-measured');
        return {
          met: ok,
          value: s.tidal.near - s.tidal.far,
          detail: ok
            ? `At d = ${fmtNum(s.d)} sim-u: near-side tide ${fmtNum(s.tidal.near)} vs far-side ${fmtNum(s.tidal.far)} sim-u/s² — the near side is pulled harder.`
            : `Separation ${fmtNum(s.d)} sim-u. Lower the moon inward (action below) until d ≤ ${fmtNum(0.7 * ROCHE.startSeparation)} sim-u and compare the two tidal magnitudes.`,
        };
      },
    },
    {
      id: 'crossed-roche-limit',
      label: 'Cross inside the fluid Roche limit',
      evaluate(ctx) {
        const s = rocheStateOf(ctx);
        if (!s || !s.tidal) {
          return { met: false, value: null, detail: 'Bodies missing or too close — restart or raise the moon.' };
        }
        const minSep = num(s.primary.radius) + num(s.moon.radius);
        const ok = s.roche > 0 && s.d < s.roche && s.d > minSep;
        if (ok) markDone(ctx, 'crossed-roche-limit');
        return {
          met: ok,
          value: s.roche > 0 ? s.d / s.roche : null,
          detail: ok
            ? `Crossed: d = ${fmtNum(s.d)} sim-u < R_roche = ${fmtNum(s.roche)} sim-u (fluid). The moon is still drawn intact — fragmentation is not modelled.`
            : s.roche > 0
              ? `d = ${fmtNum(s.d)} sim-u vs fluid Roche limit ${fmtNum(s.roche)} sim-u (rigid limit ${fmtNum(s.rocheRigid)} sim-u). Lower it inside the limit to mark the crossing.`
              : 'Roche limit is undefined for these bodies.',
        };
      },
    },
    {
      id: 'tidal-beats-self-gravity',
      label: 'Compare the near-side tide against the moon’s own surface gravity',
      evaluate(ctx) {
        const s = rocheStateOf(ctx);
        if (!s || !s.tidal || !(s.tidal.selfSurfaceGravity > 0)) {
          return { met: false, value: null, detail: 'Tidal or self-gravity data missing — restart the lab.' };
        }
        const ratio = s.tidal.near / s.tidal.selfSurfaceGravity;
        const ok = s.roche > 0 && s.d < s.roche && ratio >= 0.15;
        if (ok) markDone(ctx, 'tidal-beats-self-gravity');
        return {
          met: ok,
          value: ratio,
          detail: ok
            ? `Near-side tide ${fmtNum(s.tidal.near)} is ${(ratio * 100).toFixed(0)}% of the moon’s surface gravity ${fmtNum(s.tidal.selfSurfaceGravity)} sim-u/s² — deep inside the Roche limit.`
            : `Tidal / self-gravity ratio = ${fmtNum(ratio)} (needs to be inside the Roche limit and ≥ 0.15).`,
        };
      },
    },
  ],
  equations: [
    makeEquation(
      'roche-limit',
      'Fluid Roche limit',
      'R_roche = 2.44 · R_p · (ρ_p / ρ_s)^(1/3) = 2.44 × {Rp} × ({rhoP} / {rhoS})^(1/3) = {Rroche}',
      {
        Rp: 'sim-u',
        rhoP: 'sim-M/sim-u^3',
        rhoS: 'sim-M/sim-u^3',
        Rroche: 'sim-u',
      },
      'The Roche limit is the distance where a fluid moon’s own gravity can no longer resist the tidal stretch from its giant. Denser moons survive closer in.',
      (ctx) => {
        const s = rocheStateOf(ctx);
        const Rp = s ? num(s.primary.radius) : 0;
        const rhoP = s ? num(s.primary.mass) / ((4 / 3) * Math.PI * Rp ** 3) : 0;
        const Rs = s ? num(s.moon.radius) : 0;
        const rhoS = s ? num(s.moon.mass) / ((4 / 3) * Math.PI * Rs ** 3) : 0;
        const Rroche = s ? s.roche : 0;
        return { Rp, rhoP, rhoS, Rroche };
      },
    ),
    makeEquation(
      'tidal-gradient',
      'Tidal acceleration across the moon',
      'a_near = G·M_p·(1/(d−R_s)² − 1/d²) = {near}  ·  a_far = G·M_p·(1/d² − 1/(d+R_s)²) = {far}',
      {
        G: 'sim-u^3/(sim-M·s^2)',
        Mp: 'sim-M',
        d: 'sim-u',
        Rs: 'sim-u',
        near: 'sim-u/s^2',
        far: 'sim-u/s^2',
      },
      'Tides are a difference of pulls, not a single pull: the near side feels more gravity than the centre, the far side less, and the stretching grows rapidly as distance shrinks.',
      (ctx) => {
        const s = rocheStateOf(ctx);
        const G = engineG(ctx);
        const Mp = s ? num(s.primary.mass) : 0;
        const d = s ? s.d : 0;
        const Rs = s ? num(s.moon.radius) : 0;
        const near = s && s.tidal ? s.tidal.near : 0;
        const far = s && s.tidal ? s.tidal.far : 0;
        return { G, Mp, d, Rs, near, far };
      },
    ),
    makeEquation(
      'moon-self-gravity',
      "Moon's own surface gravity",
      'g_self = G·m_s / R_s² = {G} × {ms} / {Rs}² = {gSelf}',
      {
        G: 'sim-u^3/(sim-M·s^2)',
        ms: 'sim-M',
        Rs: 'sim-u',
        gSelf: 'sim-u/s^2',
      },
      'Self-gravity is the moon’s glue. Comparing the tidal stretch to g_self tells you how close the moon is to losing its grip on its own surface.',
      (ctx) => {
        const s = rocheStateOf(ctx);
        const G = engineG(ctx);
        const ms = s ? num(s.moon.mass) : 0;
        const Rs = s ? num(s.moon.radius) : 0;
        const gSelf = s && s.tidal ? s.tidal.selfSurfaceGravity : 0;
        return { G, ms, Rs, gSelf };
      },
    ),
  ],
  actions: [
    {
      id: 'lower-inner',
      label: 'Lower the moon to 1.4 × the Roche limit',
      apply(ctx) {
        const engine = ctx && ctx.engine;
        if (!engine) return;
        const s = rocheStateOf({ engine, bodies: engine.bodies, getBody: (id) => engine.getBody(id) });
        if (!s || !(s.roche > 0)) return;
        placeRocheSeparation(engine, s.roche * 1.4);
        ctx.session?.resetObservations?.();
      },
    },
    {
      id: 'lower-below',
      label: 'Lower the moon inside the Roche limit (0.8 × R_roche)',
      apply(ctx) {
        const engine = ctx && ctx.engine;
        if (!engine) return;
        const s = rocheStateOf({ engine, bodies: engine.bodies, getBody: (id) => engine.getBody(id) });
        if (!s || !(s.roche > 0)) return;
        placeRocheSeparation(engine, s.roche * 0.8);
        ctx.session?.resetObservations?.();
      },
    },
    {
      id: 'raise-safe',
      label: 'Raise the moon back to a safe orbit',
      apply(ctx) {
        const engine = ctx && ctx.engine;
        if (!engine) return;
        placeRocheSeparation(engine, ROCHE.startSeparation);
        ctx.session?.resetObservations?.();
      },
    },
  ],
  overlaysHint: makeOverlaysHint({
    velocity: true,
    acceleration: true,
    indicators: { roche: true, hill: true },
  }),
  telemetryPlot: 'speed-radius',
  debrief: {
    heading: 'What you just discovered',
    paragraphs: [
      'Tidal acceleration is a gradient: the near side of the moon is pulled harder than its centre and the far side less, and the difference grows steeply as the separation shrinks. Comparing that stretch with the moon’s own surface gravity tells you when a fluid body could no longer hold itself together.',
      'The fluid Roche limit R_roche = 2.44·R_p·(ρ_p/ρ_s)^(1/3) is the distance where that balance fails for a fluid moon; the rigid-body estimate (1.26) sits much closer in, which is why real rubble piles survive inside the fluid limit.',
      'Honest model limit: this simulator treats both bodies as point masses with collision radii. It computes the tidal gradient analytically, but it does not apply tidal deformation, does not fragment or shred the moon at the Roche limit, and makes no claim to model tidal fragmentation.',
    ],
    takeaway: 'Tides are a gradient, not a pull — and when they beat self-gravity, a fluid body can no longer hold its shape.',
    nextExperiment: 'Open Binary Barycentre & Lagrange Points to see a different kind of gravity balance: whole swarms of Trojans held at L4 and L5.',
  },
};

// ---------------------------------------------------------------------------
// Lab 5 — Binary Barycentre & Lagrange Points
// ---------------------------------------------------------------------------

const LAGRANGE = {
  primaryId: 'lagrange-a',
  companionId: 'lagrange-b',
  l4Id: 'lagrange-l4',
  l5Id: 'lagrange-l5',
  primaryMass: 1000,
  companionMass: 20,
  separation: 160,
  trojanMass: 0.05,
  trojanRadius: 1.5,
  kick: 0.1,
};

function computeEquilateralPoints(primary, companion, G) {
  if (!primary || !companion) return null;
  const d = distBetween(primary, companion);
  if (!(d > 1e-9)) return null;
  const M = num(primary.mass) + num(companion.mass);
  if (!(M > 0)) return null;
  const u = normalize3(vecSub(companion.pos, primary.pos));
  const vRel = vecSub(companion.vel, primary.vel);
  let w = normalize3(cross(vecSub(companion.pos, primary.pos), vRel));
  if (len3(w) < 0.5) w = [0, 1, 0];
  const p = normalize3(cross(w, u));
  const mid = [
    (primary.pos[0] + companion.pos[0]) / 2,
    (primary.pos[1] + companion.pos[1]) / 2,
    (primary.pos[2] + companion.pos[2]) / 2,
  ];
  const h = (Math.sqrt(3) / 2) * d;
  const L4 = [mid[0] + p[0] * h, mid[1] + p[1] * h, mid[2] + p[2] * h];
  const L5 = [mid[0] - p[0] * h, mid[1] - p[1] * h, mid[2] - p[2] * h];
  const B = barycenterOf([primary, companion]);
  const omega = Math.sqrt((G * M) / (d * d * d));
  const velocityAt = (point) => {
    if (!B) return [0, 0, 0];
    const r = [point[0] - B[0], point[1] - B[1], point[2] - B[2]];
    const v = cross(w, r);
    return [v[0] * omega, v[1] * omega, v[2] * omega];
  };
  return { d, B, w, L4, L5, v4: velocityAt(L4), v5: velocityAt(L5), omega };
}

function setupLagrange(engine) {
  configureEngine(engine);
  engine.clear();
  engine.addBody({
    id: LAGRANGE.primaryId, name: 'Aurelia', type: 'star', mass: LAGRANGE.primaryMass, radius: 13,
    pos: [0, 0, 0], vel: [0, 0, 0], color: 0xfff3d6, temperature: 6400,
  });
  engine.addBody({
    id: LAGRANGE.companionId, name: 'Lilliput', type: 'star', mass: LAGRANGE.companionMass, radius: 5,
    pos: [0, 0, 0], vel: [0, 0, 0], color: 0xffb35c, temperature: 3200,
  });
  placeCircularPair(engine, LAGRANGE.primaryId, LAGRANGE.companionId, LAGRANGE.separation);
  const primary = engine.getBody(LAGRANGE.primaryId);
  const companion = engine.getBody(LAGRANGE.companionId);
  const pts = computeEquilateralPoints(primary, companion, engine.G);
  if (!pts) return { ids: { primary: LAGRANGE.primaryId, companion: LAGRANGE.companionId }, selectedId: LAGRANGE.primaryId };
  engine.addBody({
    id: LAGRANGE.l4Id, name: 'Trojan L4', type: 'asteroid', mass: LAGRANGE.trojanMass, radius: LAGRANGE.trojanRadius,
    pos: pts.L4.slice(),
    vel: [pts.v4[0], pts.v4[1], pts.v4[2] + LAGRANGE.kick],
    color: 0x2dd4bf, temperature: 180,
  });
  engine.addBody({
    id: LAGRANGE.l5Id, name: 'Trojan L5', type: 'asteroid', mass: LAGRANGE.trojanMass, radius: LAGRANGE.trojanRadius,
    pos: pts.L5.slice(),
    vel: [pts.v5[0], pts.v5[1], pts.v5[2] - LAGRANGE.kick],
    color: 0x2dd4bf, temperature: 180,
  });
  return {
    ids: {
      primary: LAGRANGE.primaryId,
      companion: LAGRANGE.companionId,
      l4: LAGRANGE.l4Id,
      l5: LAGRANGE.l5Id,
    },
    selectedId: LAGRANGE.l4Id,
  };
}

function trojanEquilateralError(ctx, trojanId) {
  const a = bodyOf(ctx, LAGRANGE.primaryId);
  const b = bodyOf(ctx, LAGRANGE.companionId);
  const t = bodyOf(ctx, trojanId);
  if (!a || !b || !t) return null;
  const d = distBetween(a, b);
  if (!(d > 0)) return null;
  const dA = distBetween(t, a);
  const dB = distBetween(t, b);
  return {
    d,
    dA,
    dB,
    error: Math.max(Math.abs(dA - d), Math.abs(dB - d)) / d,
  };
}

/**
 * L7: geometric proximity of a Trojan to the TRUE L4/L5 point of the
 * current binary (midpoint-based equilateral apex), normalised by the
 * separation. Equilateral error alone can't distinguish "near L4" from
 * "near the mirror-image L5" (both form equilateral triangles), so the
 * criteria additionally require the Trojan to sit close to its own point.
 */
function trojanProximity(ctx, trojanId, pointKey) {
  const a = bodyOf(ctx, LAGRANGE.primaryId);
  const b = bodyOf(ctx, LAGRANGE.companionId);
  const t = bodyOf(ctx, trojanId);
  if (!a || !b || !t) return null;
  const pts = computeEquilateralPoints(a, b, engineG(ctx));
  if (!pts || !(pts.d > 0)) return null;
  const target = pts[pointKey];
  if (!target) return null;
  const dist = Math.hypot(t.pos[0] - target[0], t.pos[1] - target[1], t.pos[2] - target[2]);
  return { proximity: dist / pts.d, dist, d: pts.d };
}

const labLagrange = {
  id: LAB_IDS.lagrange,
  order: 5,
  title: 'Binary Barycentre & Lagrange Points',
  concept: 'Shared centre of mass and L4/L5 Trojan stability',
  minutes: 8,
  camera: { focusKey: 'l4', distance: 460 },
  setup: setupLagrange,
  prediction: {
    question: 'A small asteroid sits at L4, 60° ahead of the companion on the same orbit. If nudged slightly, what happens?',
    choices: [
      { id: 'librates', label: 'It librates around L4 and stays trapped there' },
      { id: 'spirals', label: 'It immediately spirals into the star' },
      { id: 'escapes', label: 'It shoots off to infinity within one orbit' },
      { id: 'stops', label: 'It stops moving relative to the stars' },
    ],
    correctChoiceId: 'librates',
  },
  criteria: [
    {
      id: 'barycenter-balance',
      label: 'Verify the shared barycentre (m₁·r₁ = m₂·r₂) while both stars orbit it',
      evaluate(ctx) {
        const a = bodyOf(ctx, LAGRANGE.primaryId);
        const b = bodyOf(ctx, LAGRANGE.companionId);
        if (!a || !b) {
          return { met: false, value: null, detail: 'Binary stars missing — restart the lab.' };
        }
        const B = barycenterOf([a, b]);
        if (!B) return { met: false, value: null, detail: 'Barycentre undefined.' };
        const d = distBetween(a, b);
        if (!(d > 0)) return { met: false, value: null, detail: 'Binary separation collapsed.' };
        const r1 = Math.hypot(a.pos[0] - B[0], a.pos[1] - B[1], a.pos[2] - B[2]);
        const r2 = Math.hypot(b.pos[0] - B[0], b.pos[1] - B[1], b.pos[2] - B[2]);
        const denom = num(a.mass) * r1 + num(b.mass) * r2;
        const imbalance = denom > 0 ? Math.abs(num(a.mass) * r1 - num(b.mass) * r2) / denom : 1;
        const drift = Math.hypot(B[0], B[1], B[2]);
        const sweep = ctx.metrics && Number.isFinite(ctx.metrics.binarySweep)
          ? ctx.metrics.binarySweep
          : (num(ctx.simTime) >= 12 ? TAU : 0);
        const ok = num(ctx.simTime) >= 8 && drift <= 1 && imbalance <= 0.03 && sweep >= 0.7;
        if (ok) markDone(ctx, 'barycenter-balance');
        return {
          met: ok,
          value: imbalance,
          detail: ok
            ? `Centre of mass stayed within ${fmtNum(drift)} sim-u of the origin; m₁r₁ vs m₂r₂ mismatch ${(imbalance * 100).toFixed(2)}% after ${fmtNum(sweep)} rad of the dance.`
            : `Barycentre drift ${fmtNum(drift)} sim-u, mass-radius mismatch ${(imbalance * 100).toFixed(2)}%, companion sweep ${fmtNum(sweep)} rad — let the binary run.`,
        };
      },
    },
    {
      id: 'l4-trojan-stable',
      label: 'Watch the L4 Trojan hold its equilateral triangle near L4',
      evaluate(ctx) {
        const info = trojanEquilateralError(ctx, LAGRANGE.l4Id);
        const prox = trojanProximity(ctx, LAGRANGE.l4Id, 'L4');
        if (!info || !prox) {
          return { met: false, value: null, detail: 'L4 Trojan or binary stars missing — restart the lab.' };
        }
        // L7: require BOTH an equilateral triangle AND proximity to the
        // true L4 point (proximity ≤ 12% of the separation), sustained
        // past 15 sim-s. Either check alone is spoofable by the mirror point.
        const ok = num(ctx.simTime) >= 15 && info.error <= 0.12 && prox.proximity <= 0.12;
        if (ok) markDone(ctx, 'l4-trojan-stable');
        return {
          met: ok,
          value: Math.max(info.error, prox.proximity),
          detail: ok
            ? `L4 Trojan still sits at L4 after ${fmtNum(ctx.simTime)} sim-s (edge error ${(info.error * 100).toFixed(1)}% of d, offset from L4 ${(prox.proximity * 100).toFixed(1)}% of d).`
            : `L4 edge error ${(info.error * 100).toFixed(1)}% of d, offset from true L4 ${(prox.proximity * 100).toFixed(1)}% of d after ${fmtNum(ctx.simTime)} sim-s — keep Trojans near L4 to ≥ 15 sim-s.`,
        };
      },
    },
    {
      id: 'l5-trojan-stable',
      label: 'Watch the L5 Trojan hold its equilateral triangle near L5',
      evaluate(ctx) {
        const info = trojanEquilateralError(ctx, LAGRANGE.l5Id);
        const prox = trojanProximity(ctx, LAGRANGE.l5Id, 'L5');
        if (!info || !prox) {
          return { met: false, value: null, detail: 'L5 Trojan or binary stars missing — restart the lab.' };
        }
        const ok = num(ctx.simTime) >= 15 && info.error <= 0.12 && prox.proximity <= 0.12;
        if (ok) markDone(ctx, 'l5-trojan-stable');
        return {
          met: ok,
          value: Math.max(info.error, prox.proximity),
          detail: ok
            ? `L5 Trojan still sits at L5 after ${fmtNum(ctx.simTime)} sim-s (edge error ${(info.error * 100).toFixed(1)}% of d, offset from L5 ${(prox.proximity * 100).toFixed(1)}% of d).`
            : `L5 edge error ${(info.error * 100).toFixed(1)}% of d, offset from true L5 ${(prox.proximity * 100).toFixed(1)}% of d after ${fmtNum(ctx.simTime)} sim-s — keep Trojans near L5 to ≥ 15 sim-s.`,
        };
      },
    },
  ],
  equations: [
    makeEquation(
      'barycenter-balance',
      'Barycentre balance',
      'm₁·r₁ = m₂·r₂  →  {m1} × {r1} = {m2} × {r2}',
      { m1: 'sim-M', m2: 'sim-M', r1: 'sim-u', r2: 'sim-u' },
      'The barycentre is the mass-weighted pivot: the heavy star crawls a tiny circle while its light companion swings wide, keeping both sides of m·r equal.',
      (ctx) => {
        const a = bodyOf(ctx, LAGRANGE.primaryId);
        const b = bodyOf(ctx, LAGRANGE.companionId);
        const B = a && b ? barycenterOf([a, b]) : null;
        const r1 = a && B ? Math.hypot(a.pos[0] - B[0], a.pos[1] - B[1], a.pos[2] - B[2]) : 0;
        const r2 = b && B ? Math.hypot(b.pos[0] - B[0], b.pos[1] - B[1], b.pos[2] - B[2]) : 0;
        return { m1: a ? num(a.mass) : 0, m2: b ? num(b.mass) : 0, r1, r2 };
      },
    ),
    makeEquation(
      'circular-speed',
      'Binary circular speed',
      'v_circ = √(G·(m₁+m₂) / d) = √({G} × {M} / {d}) = {vCirc}',
      { G: 'sim-u^3/(sim-M·s^2)', M: 'sim-M', d: 'sim-u', vCirc: 'sim-u/s' },
      'The relative orbital speed of the pair is set by the total mass and their separation; each star carries the fraction the other’s mass dictates.',
      (ctx) => {
        const a = bodyOf(ctx, LAGRANGE.primaryId);
        const b = bodyOf(ctx, LAGRANGE.companionId);
        const G = engineG(ctx);
        const M = (a ? num(a.mass) : 0) + (b ? num(b.mass) : 0);
        const d = a && b ? distBetween(a, b) : 0;
        const vCirc = d > 0 ? Math.sqrt((G * M) / d) : 0;
        return { G, M, d, vCirc };
      },
    ),
    makeEquation(
      'kepler-third',
      "Kepler's third law for the binary",
      'T = 2π√(d³ / (G·(m₁+m₂))) = 2π√({d}³ / ({G} × {M})) = {T}',
      { d: 'sim-u', G: 'sim-u^3/(sim-M·s^2)', M: 'sim-M', T: 'sim-s' },
      'The pair’s orbital clock depends only on the separation and total mass — the same third law you measured for a single planet.',
      (ctx) => {
        const a = bodyOf(ctx, LAGRANGE.primaryId);
        const b = bodyOf(ctx, LAGRANGE.companionId);
        const G = engineG(ctx);
        const M = (a ? num(a.mass) : 0) + (b ? num(b.mass) : 0);
        const d = a && b ? distBetween(a, b) : 0;
        const T = d > 0 && M > 0 ? TAU * Math.sqrt((d * d * d) / (G * M)) : 0;
        return { d, G, M, T };
      },
    ),
  ],
  actions: [
    {
      id: 'nudge-trojans',
      label: 'Nudge both Trojans a little harder',
      apply(ctx) {
        const engine = ctx && ctx.engine;
        if (!engine) return;
        const l4 = engine.getBody(LAGRANGE.l4Id);
        const l5 = engine.getBody(LAGRANGE.l5Id);
        if (l4) l4.vel[2] += 0.15;
        if (l5) l5.vel[2] -= 0.15;
      },
    },
    {
      id: 'restart-binary',
      label: 'Restart the binary and Trojans',
      apply(ctx) {
        const engine = ctx && ctx.engine;
        if (!engine) return;
        setupLagrange(engine);
        ctx.session?.resetObservations?.();
      },
    },
  ],
  overlaysHint: makeOverlaysHint({
    indicators: { lagrange: true, barycenter: true },
  }),
  telemetryPlot: 'speed-radius',
  debrief: {
    heading: 'What you just discovered',
    paragraphs: [
      'Both stars orbit the barycentre on opposite sides, with m₁·r₁ = m₂·r₂: the heavier star barely moves while its light companion swings a wide circle, and the centre of mass itself stays put.',
      'L4 and L5 sit 60° ahead of and behind the companion, forming an equilateral triangle with both stars. When the mass ratio is small enough (q ≲ 0.04), a nudge does not eject a Trojan — it librates around the point, trapped by the combined gravity and rotation.',
      'The Trojans are test particles here: they feel the binary’s gravity but are light enough not to disturb it, which is exactly the circular restricted three-body problem in miniature.',
    ],
    takeaway: 'Shared centre of mass, two quiet parking spots: L4 and L5 are stable when the companion is much lighter than the primary.',
    nextExperiment: 'Open Three-Body Chaos & the Shadow Twin and speed up a trio of equal stars to watch gravitational bookkeeping become unpredictable.',
  },
};

// ---------------------------------------------------------------------------
// Lab 6 — Three-Body Chaos & the Shadow Twin
// ---------------------------------------------------------------------------

const CHAOS = {
  ids: ['chaos-a', 'chaos-b', 'chaos-c'],
  preset: 'threeBody',
};

function setupChaos(engine, helpers) {
  const loadPreset = helpers && typeof helpers.loadPreset === 'function'
    ? helpers.loadPreset
    : (key) => engine.loadPreset(key);
  configureEngine(engine);
  loadPreset(CHAOS.preset);
  configureEngine(engine);
  const count = Math.min(3, engine.bodies.length);
  for (let i = 0; i < count; i++) engine.bodies[i].id = CHAOS.ids[i];
  const ids = {};
  if (engine.bodies[0]) ids.a = CHAOS.ids[0];
  if (engine.bodies[1]) ids.b = CHAOS.ids[1];
  if (engine.bodies[2]) ids.c = CHAOS.ids[2];
  return { ids, selectedId: engine.bodies[0] ? CHAOS.ids[0] : null };
}

function chaosTwinSamples(ctx) {
  if (!ctx || !Array.isArray(ctx.samples)) return [];
  return ctx.samples.filter((s) => s && Number.isFinite(s.logDr));
}

const labChaos = {
  id: LAB_IDS.chaos,
  order: 6,
  title: 'Three-Body Chaos & the Shadow Twin',
  concept: 'Chaos, sensitivity to initial conditions, and the Shadow Twin',
  minutes: 8,
  camera: { focusKey: 'a', distance: 560 },
  preset: CHAOS.preset,
  setup: setupChaos,
  prediction: {
    question: 'Two identical three-star systems start almost the same, except one star’s velocity differs by 0.5%. After a few close encounters, what do you expect?',
    choices: [
      { id: 'diverge', label: 'They look nearly identical at first, then diverge dramatically — tiny differences are amplified' },
      { id: 'same', label: 'They stay practically identical forever' },
      { id: 'smooth', label: 'The difference shrinks as gravity smooths it out' },
      { id: 'collapse', label: 'Both immediately collapse into a black hole' },
    ],
    correctChoiceId: 'diverge',
  },
  criteria: [
    {
      id: 'twin-linked',
      label: 'Track the Shadow Twin divergence',
      evaluate(ctx) {
        const valid = chaosTwinSamples(ctx);
        // L7: "linked" requires real, growing samples — at least 3 samples
        // spanning a positive time window with strictly increasing
        // magnitude — not merely the passage of simTime with a frozen
        // divergence.
        const span = valid.length >= 2 ? valid[valid.length - 1].t - valid[0].t : 0;
        const growing = valid.length >= 3
          && valid[valid.length - 1].logDr > valid[0].logDr;
        if (valid.length >= 3 && span > 0 && growing) {
          markDone(ctx, 'twin-linked');
          const last = valid[valid.length - 1];
          return {
            met: true,
            value: valid.length,
            detail: `Shadow Twin linked: ${valid.length} divergence samples logged (latest log10 RMS = ${last.logDr.toFixed(2)}).`,
          };
        }
        return {
          met: false,
          value: valid.length,
          detail: 'Waiting for Shadow Twin divergence samples — keep the twin active and let the three stars move.',
        };
      },
    },
    {
      id: 'divergence-grows',
      label: 'Watch the divergence grow by at least one decade',
      evaluate(ctx) {
        const valid = chaosTwinSamples(ctx);
        if (valid.length < 4) {
          return {
            met: false,
            value: 0,
            detail: 'Need a few more twin samples to measure growth.',
          };
        }
        const first = valid[0];
        const last = valid[valid.length - 1];
        const growth = last.logDr - first.logDr;
        const ok = growth >= 1.0;
        if (ok) markDone(ctx, 'divergence-grows');
        return {
          met: ok,
          value: growth,
          detail: ok
            ? `Divergence grew by ${growth.toFixed(2)} decades (×${fmtNum(10 ** growth)}) — a tiny nudge is being amplified.`
            : `Divergence growth so far: ${growth.toFixed(2)} of 1.00 decades needed. Keep the simulation running.`,
        };
      },
    },
    {
      id: 'sensitive-dependence',
      label: 'See the twin drift at least 1 sim-u away (RMS)',
      evaluate(ctx) {
        const valid = chaosTwinSamples(ctx);
        if (valid.length < 3) {
          return {
            met: false,
            value: 0,
            detail: 'Waiting for twin divergence samples.',
          };
        }
        // L7: rely on the measured RMS itself (max over the sampled series
        // must reach 1 sim-u), not on a simTime shortcut.
        let maxLog = -Infinity;
        for (const s of valid) maxLog = Math.max(maxLog, s.logDr);
        const last = valid[valid.length - 1];
        const rmsMax = 10 ** maxLog;
        const rmsLast = 10 ** last.logDr;
        const ok = rmsMax >= 1;
        if (ok) markDone(ctx, 'sensitive-dependence');
        return {
          met: ok,
          value: Math.max(rmsMax, rmsLast),
          detail: ok
            ? `Twin positions now differ by RMS ≈ ${fmtNum(Math.max(rmsMax, rmsLast))} sim-u — a 0.5% nudge has grown into a different future.`
            : `Largest twin offset so far: RMS ${fmtNum(rmsMax)} sim-u (needs ≥ 1 sim-u). Let the stars keep moving.`,
        };
      },
    },
  ],
  equations: [
    makeEquation(
      'newton-gravity',
      "Newton's law of gravity between two stars",
      'g = G·M / r² = {G} × {M} / {r}² = {g}',
      { G: 'sim-u^3/(sim-M·s^2)', M: 'sim-M', r: 'sim-u', g: 'sim-u/s^2' },
      'Every star pulls on every other star at once; with three comparable masses there is no single fixed centre to hide the tangle.',
      (ctx) => {
        const a = bodyOf(ctx, CHAOS.ids[0]);
        const b = bodyOf(ctx, CHAOS.ids[1]);
        const G = engineG(ctx);
        const M = a ? num(a.mass) : 0;
        const r = a && b ? distBetween(a, b) : 0;
        const g = r > 0 ? (G * M) / (r * r) : 0;
        return { G, M, r, g };
      },
    ),
    makeEquation(
      'system-energy',
      'Total energy of the trio (live)',
      'E = K + U = {K} + ({U}) = {E}',
      { K: 'sim-M·sim-u^2/s^2', U: 'sim-M·sim-u^2/s^2', E: 'sim-M·sim-u^2/s^2' },
      'In a chaotic three-body dance, kinetic and potential energy trade places wildly, but their sum stays constant to many decimals.',
      (ctx) => {
        const engine = ctx && ctx.engine;
        let K = 0;
        let U = 0;
        let E = 0;
        if (engine && typeof engine.energyBreakdown === 'function') {
          const b = engine.energyBreakdown();
          K = num(b.kinetic);
          U = num(b.potential);
          E = num(b.total);
        } else {
          const bodies = (ctx && ctx.bodies) || [];
          for (const body of bodies) K += 0.5 * num(body.mass) * dot(body.vel || [0, 0, 0], body.vel || [0, 0, 0]);
          const G = engineG(ctx);
          const soft = num(engine && engine.softening, 0);
          for (let i = 0; i < bodies.length; i++) {
            for (let j = i + 1; j < bodies.length; j++) {
              const d = distBetween(bodies[i], bodies[j]);
              U -= (G * num(bodies[i].mass) * num(bodies[j].mass)) / Math.sqrt(d * d + soft * soft);
            }
          }
          E = K + U;
        }
        return { K, U, E };
      },
    ),
  ],
  actions: [
    {
      id: 'kick-twin',
      label: 'Kick the Shadow Twin a little harder (3× nudge)',
      apply(ctx) {
        const twin = (ctx && ctx.twin) || ctx?.session?.twin;
        if (twin && typeof twin.perturb === 'function') twin.perturb(3);
        else if (twin && typeof twin.resync === 'function') twin.resync();
      },
    },
    {
      id: 'resync-twin',
      label: 'Resync the twin to the live trio and watch again',
      apply(ctx) {
        const twin = (ctx && ctx.twin) || ctx?.session?.twin;
        if (twin && typeof twin.resync === 'function') twin.resync();
        ctx?.session?.resetObservations?.();
      },
    },
    {
      id: 'restart-trio',
      label: 'Restart with a fresh three-body preset',
      apply(ctx) {
        const engine = ctx && ctx.engine;
        if (!engine) return;
        setupChaos(engine, null);
        ctx.session?.resetObservations?.();
        const twin = (ctx && ctx.twin) || ctx?.session?.twin;
        if (twin && typeof twin.resync === 'function') twin.resync();
      },
    },
  ],
  overlaysHint: makeOverlaysHint({ twin: true }),
  telemetryPlot: 'chaos',
  debrief: {
    heading: 'What you just discovered',
    paragraphs: [
      'The Shadow Twin began as the same three stars with one velocity nudged by half a percent. For a few sim-seconds the two universes looked identical — then the divergence grew by orders of magnitude as close encounters amplified the tiny difference.',
      'That is sensitive dependence on initial conditions: in a chaotic three-body system, prediction horizons are finite even though the underlying Newtonian rules are perfectly deterministic. The energy equation stays flat while the futures split apart.',
      'This is still ordinary Newtonian gravity — no friction, no randomness, no extra force. Chaos is what three-body gravity does when no single mass dominates.',
    ],
    takeaway: 'Three bodies, one deterministic rulebook, zero long-term predictability — tiny nudges grow into different futures.',
    nextExperiment: 'Open Black Hole & the Photon Sphere to replace the trio with one compact mass and see how close a stable orbit can get.',
  },
};

// ---------------------------------------------------------------------------
// Lab 7 — Black Hole & the Photon Sphere (honest Newtonian model)
// ---------------------------------------------------------------------------

const PHOTON = {
  bhId: 'bh',
  probeId: 'photon-probe',
  skydiverId: 'skydiver',
  bhMass: 6000,
  bhRadius: 11,
  probeMass: 1,
  probeRadius: 2,
  skydiverMass: 0.5,
  skydiverRadius: 1.5,
  probeOrbitRadius: 36,
  skydiverStartRadius: 90,
  skydiverTangential: 8,
};

function photonGeometry(bh) {
  const rbh = bh ? num(bh.radius) : PHOTON.bhRadius;
  const captureRadius = 2 * rbh;
  const photonSphere = 1.5 * captureRadius;
  return { captureRadius, photonSphere };
}

function placeSkydiver(engine) {
  const bh = engine.getBody(PHOTON.bhId);
  if (!bh) return;
  let sky = engine.getBody(PHOTON.skydiverId);
  if (!sky) {
    sky = engine.addBody({
      id: PHOTON.skydiverId, name: 'Doomed Probe', type: 'comet', mass: PHOTON.skydiverMass,
      radius: PHOTON.skydiverRadius, pos: [bh.pos[0] + PHOTON.skydiverStartRadius, bh.pos[1], bh.pos[2]],
      vel: [bh.vel[0], bh.vel[1], bh.vel[2] - PHOTON.skydiverTangential],
      color: 0xa5f3fc, temperature: 120,
    });
  } else {
    sky.pos[0] = bh.pos[0] + PHOTON.skydiverStartRadius;
    sky.pos[1] = bh.pos[1];
    sky.pos[2] = bh.pos[2];
    sky.vel[0] = bh.vel[0];
    sky.vel[1] = bh.vel[1];
    sky.vel[2] = bh.vel[2] - PHOTON.skydiverTangential;
  }
}

function setupPhoton(engine) {
  configureEngine(engine, { substeps: 4 });
  engine.clear();
  engine.addBody({
    id: PHOTON.bhId, name: 'Niflheim', type: 'blackhole', mass: PHOTON.bhMass, radius: PHOTON.bhRadius,
    pos: [0, 0, 0], vel: [0, 0, 0], color: 0x000000, temperature: 0,
  });
  engine.addBody({
    id: PHOTON.probeId, name: 'Close Orbiter', type: 'planet', mass: PHOTON.probeMass, radius: PHOTON.probeRadius,
    pos: [PHOTON.probeOrbitRadius, 0, 0], vel: [0, 0, 0], color: 0x2dd4bf, temperature: 300,
  });
  engine.addBody({
    id: PHOTON.skydiverId, name: 'Doomed Probe', type: 'comet', mass: PHOTON.skydiverMass, radius: PHOTON.skydiverRadius,
    pos: [PHOTON.skydiverStartRadius, 0, 0], vel: [0, 0, -PHOTON.skydiverTangential],
    color: 0xa5f3fc, temperature: 120,
  });
  placeOrbitAround(engine, PHOTON.probeId, PHOTON.bhId, PHOTON.probeOrbitRadius);
  zeroMomentum(engine);
  return {
    ids: { bh: PHOTON.bhId, probe: PHOTON.probeId, skydiver: PHOTON.skydiverId },
    selectedId: PHOTON.probeId,
  };
}

function photonProbeState(ctx) {
  const bh = bodyOf(ctx, PHOTON.bhId);
  const probe = bodyOf(ctx, PHOTON.probeId);
  if (!bh || !probe) return null;
  const G = engineG(ctx);
  const geo = photonGeometry(bh);
  const el = orbitElements(probe, bh, G);
  return { bh, probe, G, el, ...geo };
}

const labPhoton = {
  id: LAB_IDS.photon,
  order: 7,
  title: 'Black Hole & the Photon Sphere',
  concept: 'Extreme orbital speeds and horizon capture (honest Newtonian model)',
  minutes: 8,
  camera: { focusKey: 'probe', distance: 300 },
  setup: setupPhoton,
  prediction: {
    question: 'A probe on a tight circular orbit just outside the horizon is moving at ~100 sim-u/s. If it slows slightly, what happens?',
    choices: [
      { id: 'captured', label: 'Its orbit shrinks and it is swallowed once it crosses the capture radius' },
      { id: 'escapes', label: 'It escapes because it is so close and moving so fast' },
      { id: 'same-orbit', label: 'It stays on the same orbit forever regardless of speed' },
      { id: 'photon', label: 'It turns into a photon and flies away' },
    ],
    correctChoiceId: 'captured',
  },
  criteria: [
    {
      id: 'extreme-speed',
      label: 'Measure a bound orbit at extreme speed (≥ 80 sim-u/s)',
      evaluate(ctx) {
        const s = photonProbeState(ctx);
        if (!s || !s.el) {
          return { met: false, value: null, detail: 'Black hole or probe missing — restart the lab.' };
        }
        // L7: rely on the measured angular sweep (accumulated by observe()
        // from real positions) — never grant a full orbit from simTime.
        const sweep = ctx.metrics && Number.isFinite(ctx.metrics.probeSweep)
          ? ctx.metrics.probeSweep
          : 0;
        const ok = s.el.classification === 'bound'
          && s.el.speed >= 80
          && s.el.r <= 60
          && Math.abs(sweep) >= TAU;
        if (ok) markDone(ctx, 'extreme-speed');
        return {
          met: ok,
          value: s.el.speed,
          detail: ok
            ? `Bound orbit measured: r = ${fmtNum(s.el.r)} sim-u, v = ${fmtNum(s.el.speed)} sim-u/s — one full orbit completed at extreme speed.`
            : `Currently r = ${fmtNum(s.el.r)} sim-u, v = ${fmtNum(s.el.speed)} sim-u/s, swept ${fmtNum(Math.abs(sweep))} rad. Let the close orbit run at least one full lap.`,
        };
      },
    },
    {
      id: 'photon-sphere-orbit',
      label: 'Orbit inside the photon-sphere reference radius (r ≤ 1.5 × capture radius)',
      evaluate(ctx) {
        const s = photonProbeState(ctx);
        if (!s || !s.el) {
          return { met: false, value: null, detail: 'Black hole or probe missing — restart the lab.' };
        }
        // L7: measured sweep only (see extreme-speed).
        const sweep = ctx.metrics && Number.isFinite(ctx.metrics.probeSweep)
          ? ctx.metrics.probeSweep
          : 0;
        const ok = s.el.classification === 'bound'
          && s.el.r <= s.photonSphere
          && s.el.r > s.captureRadius
          && Math.abs(sweep) >= TAU;
        if (ok) markDone(ctx, 'photon-sphere-orbit');
        return {
          met: ok,
          value: s.photonSphere > 0 ? s.el.r / s.photonSphere : null,
          detail: ok
            ? `r = ${fmtNum(s.el.r)} sim-u is inside the photon-sphere reference ${fmtNum(s.photonSphere)} sim-u (capture radius ${fmtNum(s.captureRadius)}) — still a stable Newtonian orbit at ${fmtNum(s.el.speed)} sim-u/s.`
            : `r = ${fmtNum(s.el.r)} sim-u vs photon-sphere reference ${fmtNum(s.photonSphere)} sim-u (capture radius ${fmtNum(s.captureRadius)}). Use “Tighten the probe orbit” to move inside it.`,
        };
      },
    },
    {
      id: 'horizon-capture',
      label: 'Observe a probe crossing the capture radius and vanishing',
      evaluate(ctx) {
        const bh = bodyOf(ctx, PHOTON.bhId);
        if (!bh) return { met: false, value: null, detail: 'Black hole missing — restart the lab.' };
        // L7: real capture evidence only — the session must have previously
        // SEEN the skydiver (seenBodies) and recorded its capture
        // (captured set / horizonCapture flag, fed by observe() and engine
        // events). simTime alone never grants this criterion.
        const seenNow = !!(ctx.metrics && ctx.metrics.seenBodies && ctx.metrics.seenBodies.has(PHOTON.skydiverId));
        const captured = !!(ctx.metrics && ctx.metrics.captured && ctx.metrics.captured.has(PHOTON.skydiverId))
          || !!(ctx.metrics && ctx.metrics.horizonCapture === true);
        const seen = seenNow || captured;
        const gone = !bodyOf(ctx, PHOTON.skydiverId);
        const ok = seen && gone && captured && num(ctx.simTime) > 0.5;
        if (ok) markDone(ctx, 'horizon-capture');
        const geo = photonGeometry(bh);
        return {
          met: ok,
          value: ok ? 'captured' : (gone ? 'unknown' : 'orbiting'),
          detail: ok
            ? `Doomed probe crossed the capture radius ${fmtNum(geo.captureRadius)} sim-u (2 × R_bh) and was removed from the simulation.`
            : gone
              ? 'Probe absent before it was observed — use “Drop the doomed probe” to watch the capture.'
              : 'Doomed probe is still falling — let it spiral in until the black hole consumes it.',
        };
      },
    },
  ],
  equations: [
    makeEquation(
      'circular-speed',
      'Circular orbital speed near the horizon',
      'v_circ = √(G·M / r) = √({G} × {M} / {r}) = {vCirc}',
      { G: 'sim-u^3/(sim-M·s^2)', M: 'sim-M', r: 'sim-u', vCirc: 'sim-u/s' },
      'Close to a compact mass the required circular speed climbs as 1/√r — which is why the probe is already moving at ~100 sim-u/s at r = 36.',
      (ctx) => {
        const s = photonProbeState(ctx);
        const G = engineG(ctx);
        const M = s ? num(s.bh.mass) + num(s.probe.mass) : 0;
        const r = s && s.el ? s.el.r : 0;
        const vCirc = s && s.el ? s.el.vCirc : 0;
        return { G, M, r, vCirc };
      },
    ),
    makeEquation(
      'specific-energy',
      'Specific orbital energy of the probe',
      'ε = v²/2 − G·M/r = {v}²/2 − ({G} × {M}) / {r} = {epsilon}',
      {
        v: 'sim-u/s',
        G: 'sim-u^3/(sim-M·s^2)',
        M: 'sim-M',
        r: 'sim-u',
        epsilon: 'sim-u^2/s^2',
      },
      'A Newtonian orbit is still bound while ε < 0 — here that negative energy keeps the probe circling just outside the capture radius.',
      (ctx) => {
        const s = photonProbeState(ctx);
        const G = engineG(ctx);
        const M = s ? num(s.bh.mass) + num(s.probe.mass) : 0;
        const r = s && s.el ? s.el.r : 0;
        const v = s && s.el ? s.el.speed : 0;
        const epsilon = s && s.el ? s.el.specificEnergy : 0;
        return { v, G, M, r, epsilon };
      },
    ),
    makeEquation(
      'photon-sphere-radius',
      'Photon-sphere reference radius',
      'r_ph = 1.5 × r_capture = 1.5 × (2·R_bh) = 1.5 × (2 × {Rbh}) = {rPh}',
      { Rbh: 'sim-u', rPh: 'sim-u' },
      'In general relativity the photon sphere sits at 1.5× the Schwarzschild radius. Here it is only a reference radius — the simulation is Newtonian and does not integrate light.',
      (ctx) => {
        const bh = bodyOf(ctx, PHOTON.bhId);
        const Rbh = bh ? num(bh.radius) : 0;
        const rPh = bh ? photonGeometry(bh).photonSphere : 0;
        return { Rbh, rPh };
      },
    ),
  ],
  actions: [
    {
      id: 'reset-probe',
      label: 'Reset the close orbiter to r = 36 sim-u',
      apply(ctx) {
        const engine = ctx && ctx.engine;
        if (!engine) return;
        placeOrbitAround(engine, PHOTON.probeId, PHOTON.bhId, PHOTON.probeOrbitRadius);
        ctx.session?.resetObservations?.();
      },
    },
    {
      id: 'tighten-probe',
      label: 'Tighten the probe orbit inside the photon sphere (0.9 × r_ph)',
      apply(ctx) {
        const engine = ctx && ctx.engine;
        if (!engine) return;
        const bh = engine.getBody(PHOTON.bhId);
        if (!bh) return;
        const geo = photonGeometry(bh);
        placeOrbitAround(engine, PHOTON.probeId, PHOTON.bhId, geo.photonSphere * 0.9);
        ctx.session?.resetObservations?.();
      },
    },
    {
      id: 'drop-skydiver',
      label: 'Drop the doomed probe toward the horizon again',
      apply(ctx) {
        const engine = ctx && ctx.engine;
        if (!engine) return;
        placeSkydiver(engine);
      },
    },
  ],
  overlaysHint: makeOverlaysHint({ velocity: true, acceleration: true }),
  telemetryPlot: 'energy',
  debrief: {
    heading: 'What you just discovered',
    paragraphs: [
      'Closer to a compact mass, the circular speed climbs as 1/√r: at r = 36 sim-u around a 6000-mass black hole the probe is already moving at ~100 sim-u/s, and it still closes a full orbit in a couple of sim-seconds.',
      'Cross the capture radius — twice the black hole’s drawn radius in this engine — and the body is consumed: at extreme gravity no Newtonian orbit brings it back. The “photon sphere” circle is drawn at 1.5× that capture radius for orientation. When the probe vanishes over the horizon, the total mechanical energy you can measure in the scene drops by roughly 28% in a single step: that missing energy did not vanish — the perfectly inelastic capture (merge into the black hole’s mass, survivor velocity set to the momentum-weighted average) turns orbital kinetic energy into heat carried across the horizon, and the absorbed mass leaves the bookkeeping. Energy leaves the visible system because the horizon is a one-way door, not because the integrator broke conservation.',
      'Honest model limit: this is a Newtonian N-body simulation, not general relativity. No relativistic integration is claimed: spacetime curvature, gravitational redshift, photon trajectories and light-speed limits are not simulated, and the photon sphere is only a geometric reference radius.',
    ],
    takeaway: 'Speed rises steeply near a compact mass and a capture radius swallows anything that strays inside — but this lab shows Newtonian gravity, not full relativity.',
    nextExperiment: 'Return to Gravity Assist: Stealing Momentum and use a moving giant instead of a black hole to steal speed and keep the probe.',
  },
};

// ---------------------------------------------------------------------------
// Exported lab table
// ---------------------------------------------------------------------------

/** The 7 guided labs, in teaching order 1..7. */
export const LABS = [
  labKeplers,
  labEscape,
  labSlingshot,
  labRoche,
  labLagrange,
  labChaos,
  labPhoton,
];

/** @type {Record<string, object>} id -> lab */
export const LAB_MAP = {};
for (const lab of LABS) LAB_MAP[lab.id] = lab;

/**
 * Look up a lab by id.
 * @param {string} id
 * @returns {object|null}
 */
export function getLab(id) {
  if (typeof id !== 'string') return null;
  return LAB_MAP[id] || null;
}

// ---------------------------------------------------------------------------
// Live Equation Inspector helpers
// ---------------------------------------------------------------------------

/**
 * Latch a one-way fact on a session context. Criteria call this when a
 * measurement succeeds; latches clear only on onRewind()/reset.
 */
export function markDone(ctx, id) {
  if (ctx && ctx.latched && typeof ctx.latched.add === 'function' && typeof id === 'string') {
    ctx.latched.add(id);
  }
}

function renderExpression(eq, values) {
  const expr = eq && typeof eq.expression === 'string' ? eq.expression : '';
  const vals = values && typeof values === 'object' ? values : {};
  return expr.replace(/\{([A-Za-z0-9_]+)\}/g, (match, token) => {
    if (Object.prototype.hasOwnProperty.call(vals, token)) return fmtValue(vals[token]);
    return '—';
  });
}

function safeEquationValues(eq, ctx) {
  const out = {};
  if (!eq || typeof eq.values !== 'function') return out;
  let raw;
  try {
    raw = eq.values(ctx);
  } catch (_) {
    raw = null;
  }
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') out[key] = value;
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'number') out[key] = '—';
  }
  return out;
}

/**
 * Resolve an equation definition against a live session context.
 * Returns { id, heading, expression, rendered, intuition, units, values }.
 */
export function formatEquation(eq, ctx) {
  if (!eq) return null;
  const values = safeEquationValues(eq, ctx);
  return {
    id: eq.id,
    heading: eq.heading,
    expression: eq.expression,
    rendered: renderExpression(eq, values),
    intuition: eq.intuition || '',
    units: { ...(eq.units || {}) },
    values,
  };
}

/**
 * Resolve a list of equation definitions (e.g. lab.equations).
 * @returns {Array<object>}
 */
export function formatEquations(equations, ctx) {
  if (!Array.isArray(equations)) return [];
  return equations.map((eq) => formatEquation(eq, ctx));
}

function computeEquationValues(lab, ctx) {
  const out = {};
  for (const eq of lab.equations) {
    const values = safeEquationValues(eq, ctx);
    for (const [key, value] of Object.entries(values)) {
      out[`${eq.id}.${key}`] = value;
      if (!(key in out)) out[key] = value;
    }
    out[eq.id] = renderExpression(eq, values);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Lab sessions
// ---------------------------------------------------------------------------

/**
 * Create a lab session bound to a live engine.
 * @param {string} labId
 * @param {object} engine
 * @param {object} [options] optional { twin, tracker } (learn-ui may attach
 *   the Shadow Twin later via session.twin / session.setTwin / observe(twin)).
 */
export function createLabSession(labId, engine, options = {}) {
  const lab = getLab(labId);
  if (!lab) throw new Error(`Unknown lab id: ${labId}`);
  if (!engine) throw new Error('createLabSession requires an engine');

  const opts = options && typeof options === 'object' ? options : {};
  const latched = new Set();
  const samples = [];
  const metrics = {
    seenBodies: new Set(),
    captured: new Set(),
    initialMomentum: null,
    minDist: Infinity,
    maxSpeed: 0,
    prevAngle: null,
    periodStart: null,
    angleSweep: 0,
    measuredPeriod: null,
    prevCompanionAngle: null,
    binarySweep: 0,
    prevProbeAngle: null,
    probeSweep: 0,
    minProbeR: Infinity,
    horizonCapture: false,
    captureTime: null,
  };
  const trackConfig = lab.track || null;
  const tracker = createLocalKeplerTracker({
    bodyId: trackConfig ? trackConfig.bodyId : null,
    primaryId: trackConfig ? trackConfig.primaryId : null,
    maxGapDt: 3.0,
  });

  let twin = opts.twin && typeof opts.twin === 'object' ? opts.twin : null;
  let prediction = null;
  let phase = 'predict';
  let discovered = false;

  const session = {
    lab,
    get phase() {
      return phase;
    },
    /**
     * M6: restore a saved session (from a share URL) WITHOUT re-running
     * lab.setup() — the caller restored the bodies/simTime already, so
     * clear()/setup would destroy them. Locks the saved prediction (when
     * it names a real choice) at the saved phase/step.
     */
    restoreSaved(saved) {
      const s = saved && typeof saved === 'object' ? saved : {};
      const pred = s.prediction && typeof s.prediction === 'object' ? s.prediction : null;
      if (pred && typeof pred.choiceId === 'string') {
        const choices = lab.prediction && Array.isArray(lab.prediction.choices) ? lab.prediction.choices : [];
        if (choices.some((c) => c.id === pred.choiceId)) {
          prediction = {
            choiceId: pred.choiceId,
            correct: pred.correct === true || pred.choiceId === lab.prediction.correctChoiceId,
          };
          phase = typeof s.phase === 'string' && s.phase ? s.phase : 'experiment';
          discovered = false;
        }
      }
      return getState();
    },
    get twin() {
      return twin;
    },
    set twin(value) {
      twin = value && typeof value === 'object' ? value : null;
    },
    ids: {},
    choosePrediction,
    observe,
    evaluate,
    handleEngineEvent,
    applyAction,
    onRewind,
    getState,
    setTwin,
    attachTwin: setTwin,
    resetObservations,
    recordDivergence,
  };

  const labTrack = lab.id === LAB_IDS.kepler
    ? { bodyId: KEPLER.probeId, primaryId: KEPLER.starId }
    : null;
  const activeTrack = trackConfig || labTrack;
  if (activeTrack) tracker.setTargets(activeTrack.bodyId, activeTrack.primaryId);

  function setTwin(nextTwin) {
    twin = nextTwin && typeof nextTwin === 'object' ? nextTwin : null;
    return twin;
  }

  function buildContext() {
    return {
      engine,
      bodies: engine.bodies,
      simTime: engine.simTime,
      getBody: (id) => (typeof engine.getBody === 'function'
        ? engine.getBody(id)
        : engine.bodies.find((b) => b.id === id) || null),
      tracker,
      latched,
      samples,
      metrics,
      labId: lab.id,
      lab,
      session,
    };
  }

  function resetMetricFields() {
    metrics.initialMomentum = null;
    metrics.minDist = Infinity;
    metrics.maxSpeed = 0;
    metrics.prevAngle = null;
    metrics.periodStart = null;
    metrics.angleSweep = 0;
    metrics.measuredPeriod = null;
    metrics.prevCompanionAngle = null;
    metrics.binarySweep = 0;
    metrics.prevProbeAngle = null;
    metrics.probeSweep = 0;
    metrics.minProbeR = Infinity;
  }

  /**
   * Clear observation history (sweeps, samples, period timing) without
   * touching one-way latches or the seen/captured body sets. Used by lab
   * actions that reposition bodies.
   */
  function resetObservations() {
    samples.length = 0;
    tracker.reset();
    resetMetricFields();
  }

  function recordDivergence(rms, simTimeOverride) {
    if (!Number.isFinite(rms)) return;
    const t = Number.isFinite(simTimeOverride) ? simTimeOverride : num(engine.simTime);
    const logDr = Math.log10(Math.max(rms, 1e-12));
    const last = samples[samples.length - 1];
    if (last && t - last.t < 0.05) return;
    samples.push({ t, logDr });
    if (samples.length > 600) samples.splice(0, samples.length - 600);
  }

  function recordTwinSample(arg) {
    let source = null;
    if (arg && typeof arg === 'object' && typeof arg.divergence === 'function') source = arg;
    else if (typeof arg === 'number') {
      recordDivergence(arg);
      return;
    } else if (arg && typeof arg === 'object' && arg.twin && typeof arg.twin.divergence === 'function') {
      source = arg.twin;
    }
    if (!source) source = twin;
    if (!source || typeof source.divergence !== 'function') return;
    try {
      const d = source.divergence();
      const rms = typeof d === 'number' ? d : (d && typeof d === 'object' ? d.rms : null);
      if (Number.isFinite(rms)) recordDivergence(rms);
    } catch (_) { /* twin errors never break observation */ }
  }

  function updateMetrics(ctx, arg) {
    for (const b of engine.bodies) {
      if (b && b.id !== undefined && b.id !== null) metrics.seenBodies.add(String(b.id));
    }

    if (lab.id === LAB_IDS.kepler) {
      const probe = ctx.getBody(KEPLER.probeId);
      const star = ctx.getBody(KEPLER.starId);
      if (probe && star) {
        const rx = probe.pos[0] - star.pos[0];
        const rz = probe.pos[2] - star.pos[2];
        if (Math.hypot(rx, rz) > 1e-9) {
          const angle = Math.atan2(rz, rx);
          if (metrics.prevAngle === null || metrics.periodStart === null) {
            metrics.prevAngle = angle;
            metrics.periodStart = ctx.simTime;
            metrics.angleSweep = 0;
          } else {
            const delta = wrapAngle(angle - metrics.prevAngle);
            metrics.angleSweep += delta;
            metrics.prevAngle = angle;
            if (Math.abs(metrics.angleSweep) >= TAU) {
              metrics.measuredPeriod = ctx.simTime - metrics.periodStart;
              metrics.periodStart = ctx.simTime;
              metrics.angleSweep -= Math.sign(metrics.angleSweep) * TAU;
            }
          }
        }
      }
    } else if (lab.id === LAB_IDS.slingshot) {
      const probe = ctx.getBody(SLING.probeId);
      const giant = ctx.getBody(SLING.giantId);
      if (probe && giant) {
        const d = distBetween(probe, giant);
        if (Number.isFinite(d)) metrics.minDist = Math.min(metrics.minDist, d);
        metrics.maxSpeed = Math.max(metrics.maxSpeed, len3(probe.vel));
      }
    } else if (lab.id === LAB_IDS.lagrange) {
      const a = ctx.getBody(LAGRANGE.primaryId);
      const b = ctx.getBody(LAGRANGE.companionId);
      if (a && b) {
        const B = barycenterOf([a, b]);
        if (B) {
          const rx = b.pos[0] - B[0];
          const rz = b.pos[2] - B[2];
          if (Math.hypot(rx, rz) > 1e-9) {
            const angle = Math.atan2(rz, rx);
            if (metrics.prevCompanionAngle === null) {
              metrics.prevCompanionAngle = angle;
            } else {
              metrics.binarySweep += Math.abs(wrapAngle(angle - metrics.prevCompanionAngle));
              metrics.prevCompanionAngle = angle;
            }
          }
        }
      }
    } else if (lab.id === LAB_IDS.photon) {
      const bh = ctx.getBody(PHOTON.bhId);
      const probe = ctx.getBody(PHOTON.probeId);
      if (bh && probe) {
        const rx = probe.pos[0] - bh.pos[0];
        const rz = probe.pos[2] - bh.pos[2];
        const r = Math.hypot(rx, rz);
        metrics.minProbeR = Math.min(metrics.minProbeR, r);
        if (r > 1e-9) {
          const angle = Math.atan2(rz, rx);
          if (metrics.prevProbeAngle === null) {
            metrics.prevProbeAngle = angle;
          } else {
            metrics.probeSweep += wrapAngle(angle - metrics.prevProbeAngle);
            metrics.prevProbeAngle = angle;
          }
        }
      } else {
        metrics.prevProbeAngle = null;
      }
      if (!ctx.getBody(PHOTON.skydiverId) && metrics.seenBodies.has(PHOTON.skydiverId)) {
        if (!metrics.horizonCapture) {
          metrics.horizonCapture = true;
          metrics.captureTime = ctx.simTime;
        }
        metrics.captured.add(PHOTON.skydiverId);
      }
    }
    if (lab.id === LAB_IDS.chaos) recordTwinSample(arg);
  }

  function observe(arg) {
    if (arg && typeof arg === 'object' && typeof arg.divergence === 'function') {
      twin = arg;
    } else if (arg && typeof arg === 'object' && arg.twin && typeof arg.twin === 'object') {
      twin = arg.twin;
    }
    const ctx = buildContext();
    // Update the Kepler sector tracker whenever the lab tracks a body/primary.
    if (activeTrack) {
      const body = ctx.getBody(activeTrack.bodyId);
      const primary = ctx.getBody(activeTrack.primaryId);
      if (body && primary) tracker.observe(body, primary, ctx.simTime);
    }
    updateMetrics(ctx, arg);
  }

  function choosePrediction(choiceId) {
    if (prediction) return { ...prediction };
    const choices = lab.prediction && Array.isArray(lab.prediction.choices) ? lab.prediction.choices : [];
    if (!choices.some((c) => c.id === choiceId)) return null;
    const correct = choiceId === lab.prediction.correctChoiceId;
    prediction = { choiceId, correct };
    phase = 'experiment';
    discovered = false;
    return { ...prediction };
  }

  function evaluate() {
    const ctx = buildContext();
    const total = lab.criteria.length;
    const results = [];

    if (!prediction) {
      for (const crit of lab.criteria) {
        results.push({
          id: crit.id,
          label: crit.label,
          met: false,
          value: null,
          detail: 'Lock in a prediction to begin measuring.',
        });
      }
      phase = 'predict';
      discovered = false;
      return {
        phase,
        criteria: results,
        progress: 0,
        complete: false,
        equationValues: computeEquationValues(lab, ctx),
      };
    }

    let metCount = 0;
    for (const crit of lab.criteria) {
      let raw;
      try {
        raw = crit.evaluate(ctx) || {};
      } catch (err) {
        raw = {
          met: false,
          value: null,
          detail: `evaluation error: ${err && err.message ? err.message : String(err)}`,
        };
      }
      const met = raw.met === true || latched.has(crit.id);
      if (met) {
        latched.add(crit.id);
        metCount += 1;
      }
      results.push({
        id: crit.id,
        label: crit.label,
        met,
        value: raw.value === undefined ? null : raw.value,
        detail: raw.detail === undefined ? '' : String(raw.detail),
      });
    }

    const progress = total > 0 ? metCount / total : 0;
    let complete = false;
    if (total > 0 && metCount === total) {
      if (!discovered) {
        discovered = true;
        phase = 'discover';
      } else {
        phase = 'complete';
        complete = true;
      }
    } else {
      discovered = false;
      phase = metCount > 0 ? 'measure' : 'experiment';
    }

    return {
      phase,
      criteria: results,
      progress,
      complete,
      equationValues: computeEquationValues(lab, ctx),
    };
  }

  function handleEngineEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (typeof ev.divergence === 'number') {
      recordDivergence(ev.divergence, Number.isFinite(ev.simTime) ? ev.simTime : undefined);
    }
    if (ev.twin && typeof ev.twin === 'object') twin = ev.twin;
    const absorbedId = ev.absorbedId !== undefined
      ? ev.absorbedId
      : ev.consumed && ev.consumed.id !== undefined
        ? ev.consumed.id
        : (ev.kind === 'consume' && ev.b && ev.b.id !== undefined ? ev.b.id : null);
    if (absorbedId !== null && absorbedId !== undefined) {
      metrics.captured.add(String(absorbedId));
      if (lab.id === LAB_IDS.photon && String(absorbedId) === PHOTON.skydiverId) {
        if (!metrics.horizonCapture) metrics.captureTime = num(engine.simTime);
        metrics.horizonCapture = true;
      }
    }
    if (ev.simTime !== undefined && !Number.isFinite(engine.simTime)) {
      engine.simTime = num(ev.simTime);
    }
  }

  function applyAction(actionId, actionCtx = {}) {
    const action = lab.actions.find((a) => a.id === actionId);
    if (!action) return false;
    const incoming = actionCtx && typeof actionCtx === 'object' ? actionCtx : {};
    if (incoming.twin && typeof incoming.twin === 'object') twin = incoming.twin;
    const ctx = {
      engine,
      session,
      twin,
      overlays: incoming.overlays ?? null,
      ui: incoming.ui ?? null,
      renderer: incoming.renderer ?? null,
    };
    const result = action.apply(ctx);
    return result === undefined ? true : result;
  }

  function onRewind() {
    latched.clear();
    samples.length = 0;
    tracker.reset();
    resetMetricFields();
    metrics.seenBodies.clear();
    metrics.captured.clear();
    metrics.horizonCapture = false;
    metrics.captureTime = null;
    discovered = false;
    phase = prediction ? 'experiment' : 'predict';
    return getState();
  }

  function getState() {
    return {
      phase,
      prediction: prediction ? { ...prediction } : null,
      latched: Array.from(latched),
    };
  }

  return session;
}

// ---------------------------------------------------------------------------
// Mastery / progress persistence
// ---------------------------------------------------------------------------

function sanitizeMastery(raw) {
  if (!raw || typeof raw !== 'object' || raw.version !== 1) return null;
  if (!raw.labs || typeof raw.labs !== 'object') return null;
  const labs = {};
  for (const [id, entry] of Object.entries(raw.labs)) {
    if (typeof id !== 'string' || !id) continue;
    if (!entry || typeof entry !== 'object') continue;
    const best = Number.isFinite(entry.bestProgress) ? clamp01(entry.bestProgress) : 0;
    const completedAt = typeof entry.completedAt === 'string' && entry.completedAt ? entry.completedAt : null;
    const predictionCorrect = typeof entry.predictionCorrect === 'boolean' ? entry.predictionCorrect : null;
    labs[id] = {
      completedAt,
      bestProgress: completedAt && best < 1 ? 1 : best,
      predictionCorrect,
    };
  }
  return {
    version: 1,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : new Date().toISOString(),
    labs,
  };
}

/**
 * Mastery persistence. Storage key "physics-lab-mastery-v1"; schema
 *   { version:1, updatedAt:ISO, labs:{ [id]:{ completedAt, bestProgress,
 *     predictionCorrect:boolean|null } } }
 * Storage failures (private mode) fall back to in-memory silently.
 *
 * record(id, { predictionCorrect }) records a completed lab (progress = 1)
 * and stores whether the prediction was correct. Passing a finite
 * opts.progress < 1 records partial progress without completing.
 *
 * @param {Storage|null} [storage=globalThis.localStorage]
 */
export function createMasteryStore(storage) {
  let store;
  if (storage === undefined) {
    try {
      store = globalThis.localStorage || null;
    } catch (_) {
      store = null;
    }
  } else {
    store = storage || null;
  }

  function freshState() {
    return { version: 1, updatedAt: new Date().toISOString(), labs: {} };
  }

  function load() {
    if (!store || typeof store.getItem !== 'function') return freshState();
    try {
      const raw = store.getItem(MASTERY_STORAGE_KEY);
      if (!raw) return freshState();
      const parsed = JSON.parse(raw);
      return sanitizeMastery(parsed) || freshState();
    } catch (_) {
      // Private mode / corrupted payload: silently fall back to memory.
      return freshState();
    }
  }

  let state = load();

  function persist() {
    if (!store || typeof store.setItem !== 'function') return;
    try {
      store.setItem(MASTERY_STORAGE_KEY, JSON.stringify(state));
    } catch (_) {
      // Quota / private mode: in-memory state still works.
    }
  }

  function cloneState() {
    const labs = {};
    for (const [id, entry] of Object.entries(state.labs)) labs[id] = { ...entry };
    return { version: 1, updatedAt: state.updatedAt, labs };
  }

  function ensureEntry(id) {
    if (!state.labs[id]) {
      state.labs[id] = { completedAt: null, bestProgress: 0, predictionCorrect: null };
    }
    return state.labs[id];
  }

  function isComplete(id) {
    const entry = state.labs[id];
    if (!entry) return false;
    return !!(entry.completedAt || entry.bestProgress >= 1);
  }

  return {
    getState() {
      return cloneState();
    },
    isComplete,
    record(id, opts = {}) {
      if (typeof id !== 'string' || !id) return null;
      const entry = ensureEntry(id);
      const options = opts && typeof opts === 'object' ? opts : {};
      const now = new Date().toISOString();
      if ('predictionCorrect' in options) {
        entry.predictionCorrect = typeof options.predictionCorrect === 'boolean'
          ? options.predictionCorrect
          : null;
      }
      if (Number.isFinite(options.progress)) {
        const progress = clamp01(options.progress);
        if (progress >= 1) {
          entry.bestProgress = 1;
          if (!entry.completedAt) entry.completedAt = now;
        } else {
          if (progress > entry.bestProgress) entry.bestProgress = progress;
          if (options.completed === true || options.complete === true) {
            entry.bestProgress = 1;
            if (!entry.completedAt) entry.completedAt = now;
          }
        }
      } else {
        // Completion record (the default record(id, {predictionCorrect}) path).
        entry.bestProgress = 1;
        if (!entry.completedAt) entry.completedAt = now;
      }
      state.updatedAt = now;
      persist();
      return { ...entry };
    },
    markComplete(id) {
      if (typeof id !== 'string' || !id) return null;
      const entry = ensureEntry(id);
      const now = new Date().toISOString();
      entry.bestProgress = 1;
      if (!entry.completedAt) entry.completedAt = now;
      state.updatedAt = now;
      persist();
      return { ...entry };
    },
    completionFraction() {
      if (!LABS.length) return 0;
      let done = 0;
      for (const lab of LABS) {
        if (isComplete(lab.id)) done += 1;
      }
      return done / LABS.length;
    },
    reset() {
      state = freshState();
      persist();
      return cloneState();
    },
  };
}
