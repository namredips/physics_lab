// Physics Lab — physics analytics.
//
// Pure ES module: no three, no DOM, no localStorage, no location access in
// pure functions. Imports only { pairwiseAccelerations, stepBodiesLeapfrog,
// createEngine } from "./engine.js". Zero build steps; bare specifiers other
// than "three" are forbidden (this module needs none).
//
// Guards for every exported numeric fn: non-finite input, zero/negative mass
// where division occurs, or coincident points (r < 1e-9) return null
// (object results) or 0 (scalar results) — never leak NaN to callers.
//
// Shared payload types (see design sec. 1 for full field definitions):
//   Vec3                = [number, number, number]
//   BodyLike            = { id, name?, type?, mass, radius, pos:Vec3, vel:Vec3,
//                           color?, temperature?, rings? }
//   OrbitalElements     = { bound, classification, a, e, T, period, r_p, r_a,
//                           vCirc, vEsc, speed, r, radialVel, specificEnergy,
//                           specificAngMom, hVec, eVec, periapsisDir,
//                           inclinationRad }
//   Snapshot            = { version:1, simTime, G, softening, theta,
//                           useBarnesHut, substeps, bodies:BodyLike[],
//                           dust?:{pos:Vec3,vel:Vec3}[] }  // omitted dust =
//                           // "leave live dust untouched" on restore
//   TrajectoryPrediction= { classification, analyticClassification, points,
//                           endPos, endVel, duration, steps, impactBodyId,
//                           closestApproach:{bodyId,dist,time},
//                           finalElements:OrbitalElements|null }
//   ExperimentState     = { v:1, preset?, G?, softening?, theta?,
//                           timescaleSlider?, running?, simTime?,
//                           bodies?:BodyLike[], selectedId?, followId?,
//                           toggles?:{trails,labels,nebula,bloom,bh},
//                           mode?:"learn"|"sandbox",
//                           lab?:{id,step?}, camera?:{pos:Vec3,target:Vec3} }

import {
  pairwiseAccelerations, stepBodiesLeapfrog, createEngine,
  isValidBodyType, boundedVec3, VALIDATION_LIMITS,
} from './engine.js';

// Re-exported for stub consumers; the implementation module may also use
// them internally. (Keeps the import surface explicit for Builder B.)
export const _engineHelpers = { pairwiseAccelerations, stepBodiesLeapfrog, createEngine };

// Share-payload safety bounds (H1/M6), shared with the engine validator so
// decode, restore and applyExperiment can never disagree about what is safe.
export const SHARE_LIMITS = VALIDATION_LIMITS;
export { isValidBodyType };

/** Analytics contract version. Bump only on breaking payload changes. */
export const ANALYTICS_VERSION = 1;

// ---------------------------------------------------------------------------
// small numeric helpers
// ---------------------------------------------------------------------------

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isVec3(v) {
  return Array.isArray(v) && v.length >= 3
    && isNum(v[0]) && isNum(v[1]) && isNum(v[2]);
}

function vec3Copy(v) {
  return [v[0], v[1], v[2]];
}

function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function len3(v) {
  const l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
  return isNum(l) ? l : 0;
}

function clamp(x, lo, hi) {
  return x < lo ? lo : (x > hi ? hi : x);
}

function zeroEnergy() {
  return { kinetic: 0, potential: 0, total: 0 };
}

function safeBodyVec(b, key) {
  return b && isVec3(b[key]) ? vec3Copy(b[key]) : null;
}

// ---------------------------------------------------------------------------
// 1. geometry / primary selection
// ---------------------------------------------------------------------------

/**
 * 3D Euclidean distance between two Vec3-like points.
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number} |a-b|, or 0 on non-finite input
 */
export function dist3(a, b) {
  if (!isVec3(a) || !isVec3(b)) return 0;
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  return isNum(d) ? d : 0;
}

/**
 * Deep clone bodies (pos/vel sliced). Input never mutated.
 * @param {Array<object>} bodies
 * @returns {Array<object>} cloned BodyLike[]
 */
export function cloneBodies(bodies) {
  if (!Array.isArray(bodies)) return [];
  const out = [];
  for (const b of bodies) {
    if (!b || typeof b !== 'object') continue;
    const pos = Array.isArray(b.pos) ? b.pos.slice() : [0, 0, 0];
    const vel = Array.isArray(b.vel) ? b.vel.slice() : [0, 0, 0];
    out.push({ ...b, pos, vel });
  }
  return out;
}

/**
 * Strongest m/d^2 primary excluding self (mirrors ui orbitalStats);
 * ties broken by array order. Null if fewer than 2 bodies.
 * @param {object} body BodyLike
 * @param {Array<object>} bodies
 * @returns {object|null} primary BodyLike or null
 */
export function selectPrimary(body, bodies) {
  if (!body || typeof body !== 'object' || !Array.isArray(bodies)) return null;
  if (bodies.length < 2) return null;
  if (!isVec3(body.pos)) return null;
  let primary = null;
  let bestPull = -1;
  for (const o of bodies) {
    if (!o || typeof o !== 'object') continue;
    if (o === body) continue;
    if (body.id !== undefined && o.id !== undefined && String(o.id) === String(body.id)) continue;
    if (!isVec3(o.pos)) continue;
    const d = Math.max(1, dist3(body.pos, o.pos));
    const mass = isNum(o.mass) ? o.mass : 0;
    const pull = mass / (d * d);
    if (pull > bestPull) {
      bestPull = pull;
      primary = o;
    }
  }
  return primary;
}

// ---------------------------------------------------------------------------
// 2. two-body orbital elements
// ---------------------------------------------------------------------------

/**
 * Two-body orbital elements of `body` relative to `primary`.
 * mu = G*(m_body+m_primary); hVec = r x v; eps = v^2/2 - mu/r;
 * a = -mu/(2*eps) (clamped when |eps| ~ 0); T = 2*pi*sqrt(a^3/mu) if a>0
 * else Infinity; r_p = h^2/mu/(1+e); vCirc = sqrt(mu/r); vEsc = sqrt(2mu/r).
 * classification: "radial" (h~0) | "bound" (eps<0, e<1) | "parabolic"
 * (|eps|~0) | "unbound". inclinationRad vs the sim XZ plane.
 * @param {object} body
 * @param {object} primary
 * @param {number} G
 * @returns {object|null} OrbitalElements or null on degenerate input
 */
export function computeOrbitalElements(body, primary, G) {
  if (!body || typeof body !== 'object' || !primary || typeof primary !== 'object') return null;
  if (!isNum(G) || !(G > 0)) return null;
  if (!isVec3(body.pos) || !isVec3(body.vel) || !isVec3(primary.pos) || !isVec3(primary.vel)) return null;
  if (!isNum(body.mass) || body.mass < 0 || !isNum(primary.mass) || primary.mass < 0) return null;
  const mu = G * (body.mass + primary.mass);
  if (!isNum(mu) || !(mu > 0)) return null;

  const rVec = sub3(body.pos, primary.pos);
  const vRel = sub3(body.vel, primary.vel);
  const r = len3(rVec);
  if (!isNum(r) || r < 1e-9) return null;
  const v = len3(vRel);
  const hVec = cross3(rVec, vRel);
  const h = len3(hVec);
  if (!isNum(h)) return null;

  const specificEnergy = 0.5 * v * v - mu / r;
  if (!isNum(specificEnergy)) return null;

  const energyScale = mu / r;
  const epsTol = 1e-12 * energyScale;
  const nearZeroEps = Math.abs(specificEnergy) <= epsTol;

  let a;
  if (nearZeroEps) a = Infinity;
  else a = -mu / (2 * specificEnergy);
  if (!isNum(a) && a !== Infinity) return null;

  // eVec = (v x h)/mu - rHat
  const vxh = cross3(vRel, hVec);
  const rHat = [rVec[0] / r, rVec[1] / r, rVec[2] / r];
  const eVec = [
    vxh[0] / mu - rHat[0],
    vxh[1] / mu - rHat[1],
    vxh[2] / mu - rHat[2],
  ];
  if (!isVec3(eVec)) return null;
  const e = len3(eVec);
  if (!isNum(e)) return null;

  const hTol = 1e-9 * r * Math.max(v, 1e-12);
  const radial = h <= hTol;

  let classification;
  if (radial) classification = 'radial';
  else if (specificEnergy < -epsTol && e < 1) classification = 'bound';
  else if (nearZeroEps) classification = 'parabolic';
  else classification = 'unbound';

  const bound = classification === 'bound';
  const h2 = h * h;
  const r_p = (h2 / mu) / (1 + e);
  let r_a;
  if (specificEnergy < -epsTol && Number.isFinite(a) && a > 0) r_a = a * (1 + e);
  else r_a = Infinity;
  let T = Infinity;
  if (Number.isFinite(a) && a > 0) {
    T = 2 * Math.PI * Math.sqrt((a * a * a) / mu);
    if (!isNum(T)) T = Infinity;
  }
  const vCirc = Math.sqrt(mu / r);
  const vEsc = Math.sqrt((2 * mu) / r);
  if (!isNum(r_p) || !isNum(vCirc) || !isNum(vEsc)) return null;

  let periapsisDir;
  if (e > 1e-12) {
    periapsisDir = [eVec[0] / e, eVec[1] / e, eVec[2] / e];
  } else {
    periapsisDir = [rHat[0], rHat[1], rHat[2]];
  }
  if (!isVec3(periapsisDir)) return null;

  let inclinationRad = 0;
  if (h > 0) {
    // Angle between the orbital plane and the sim XZ plane (unsigned).
    inclinationRad = Math.acos(clamp(Math.abs(hVec[1]) / h, 0, 1));
    if (!isNum(inclinationRad)) inclinationRad = 0;
  }

  const radialVel = dot3(rVec, vRel) / r;

  return {
    bound,
    classification,
    a,
    e,
    T,
    period: T,
    r_p,
    r_a,
    vCirc,
    vEsc,
    speed: v,
    r,
    radialVel,
    specificEnergy,
    specificAngMom: h,
    hVec: [hVec[0], hVec[1], hVec[2]],
    eVec: [eVec[0], eVec[1], eVec[2]],
    periapsisDir,
    inclinationRad,
  };
}

/**
 * Flat xyz polyline of the bound-orbit ellipse (primary-centred).
 * [] unless bound. P = periapsisDir; Q = hHat x P; b = a*sqrt(1-e^2).
 * @param {object} body
 * @param {object} primary
 * @param {number} G
 * @param {number} [segments=128]
 * @returns {number[]} flat [x,y,z,...]
 */
export function orbitalEllipsePoints(body, primary, G, segments = 128) {
  const el = computeOrbitalElements(body, primary, G);
  if (!el || !el.bound) return [];
  const n = isNum(segments) ? Math.max(3, Math.floor(segments)) : 128;
  if (!isNum(el.a) || !(el.a > 0) || !Number.isFinite(el.a)) return [];
  if (el.specificAngMom <= 0) return [];
  const hHat = [
    el.hVec[0] / el.specificAngMom,
    el.hVec[1] / el.specificAngMom,
    el.hVec[2] / el.specificAngMom,
  ];
  const P = el.periapsisDir;
  const Q = cross3(hHat, P);
  const b = el.a * Math.sqrt(Math.max(0, 1 - el.e * el.e));
  if (!isNum(b)) return [];
  const center = [
    primary.pos[0] - P[0] * el.a * el.e,
    primary.pos[1] - P[1] * el.a * el.e,
    primary.pos[2] - P[2] * el.a * el.e,
  ];
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = (2 * Math.PI * i) / n;
    const ct = Math.cos(t);
    const st = Math.sin(t);
    const x = center[0] + P[0] * el.a * ct + Q[0] * b * st;
    const y = center[1] + P[1] * el.a * ct + Q[1] * b * st;
    const z = center[2] + P[2] * el.a * ct + Q[2] * b * st;
    if (!isNum(x) || !isNum(y) || !isNum(z)) return [];
    pts.push(x, y, z);
  }
  return pts;
}

// ---------------------------------------------------------------------------
// 3. energy + Kepler areal velocity
// ---------------------------------------------------------------------------

/**
 * Per-body energy in the inertial frame. K = 0.5*m*v^2; U over all j!=body
 * with the engine softened pair potential -G*m*m_j/sqrt(d2+soft^2).
 * @returns {{kinetic:number, potential:number, total:number}}
 */
export function computeBodyEnergy(body, bodies, G, softening) {
  if (!body || typeof body !== 'object' || !Array.isArray(bodies)) return zeroEnergy();
  if (!isNum(G) || !isVec3(body.pos) || !isVec3(body.vel) || !isNum(body.mass)) return zeroEnergy();
  if (body.mass < 0) return zeroEnergy();
  const soft = isNum(softening) ? softening : 0;
  const eps2 = soft * soft;
  const kinetic = 0.5 * body.mass * (
    body.vel[0] * body.vel[0] + body.vel[1] * body.vel[1] + body.vel[2] * body.vel[2]
  );
  let potential = 0;
  for (const o of bodies) {
    if (!o || typeof o !== 'object') continue;
    if (o === body) continue;
    if (body.id !== undefined && o.id !== undefined && String(o.id) === String(body.id)) continue;
    if (!isNum(o.mass) || o.mass <= 0) continue;
    if (!isVec3(o.pos)) continue;
    const dx = o.pos[0] - body.pos[0];
    const dy = o.pos[1] - body.pos[1];
    const dz = o.pos[2] - body.pos[2];
    const rr = dx * dx + dy * dy + dz * dz + eps2;
    if (!(rr > 1e-18)) continue;
    potential -= (G * body.mass * o.mass) / Math.sqrt(rr);
  }
  if (!isNum(kinetic) || !isNum(potential)) return zeroEnergy();
  return { kinetic, potential, total: kinetic + potential };
}

/**
 * Whole-system energy. MUST equal engine.energyBreakdown() on the same
 * state (test gate, rel 1e-9). Dust excluded.
 * @returns {{kinetic:number, potential:number, total:number}}
 */
export function computeSystemEnergy(bodies, G, softening) {
  if (!Array.isArray(bodies) || !isNum(G)) return zeroEnergy();
  const soft = isNum(softening) ? softening : 0;
  const eps2 = soft * soft;
  const list = [];
  for (const b of bodies) {
    if (!b || typeof b !== 'object') continue;
    if (!isNum(b.mass) || !isVec3(b.pos) || !isVec3(b.vel)) continue;
    list.push(b);
  }
  // Same accumulation order / formula as engine.energyBreakdown() so the
  // equality gate holds to tight tolerance.
  let kinetic = 0;
  for (const b of list) {
    kinetic += 0.5 * b.mass * (b.vel[0] ** 2 + b.vel[1] ** 2 + b.vel[2] ** 2);
  }
  let potential = 0;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i];
      const b = list[j];
      const dx = b.pos[0] - a.pos[0];
      const dy = b.pos[1] - a.pos[1];
      const dz = b.pos[2] - a.pos[2];
      potential -= (G * a.mass * b.mass) / Math.sqrt(dx * dx + dy * dy + dz * dz + eps2);
    }
  }
  if (!isNum(kinetic) || !isNum(potential)) return zeroEnergy();
  return { kinetic, potential, total: kinetic + potential };
}

/**
 * Instantaneous areal (Kepler 2nd-law) velocity |r x v|/2 in
 * primary-relative coordinates.
 * @returns {number}
 */
export function instantaneousArealVelocity(body, primary) {
  if (!body || !primary || typeof body !== 'object' || typeof primary !== 'object') return 0;
  if (!isVec3(body.pos) || !isVec3(body.vel) || !isVec3(primary.pos) || !isVec3(primary.vel)) return 0;
  const rVec = sub3(body.pos, primary.pos);
  if (len3(rVec) < 1e-9) return 0;
  const vRel = sub3(body.vel, primary.vel);
  const h = len3(cross3(rVec, vRel));
  const area = 0.5 * h;
  return isNum(area) ? area : 0;
}

/**
 * Kepler equal-area sector accumulator.
 * opts = { bodyId=null, primaryId=null, maxGapDt=1.0 }.
 * Returns { observe(body, primary, simTime)->SectorState|null, reset(),
 * getState()->SectorState, setTargets(bodyId, primaryId) } where
 * SectorState = { valid, reason, bodyId, primaryId, areaSigned, areaAbs,
 * elapsedTime, arealVelocity, expectedArealVelocity, ratio, samples }.
 * First valid sample builds the orbit-plane basis (u, w=hHat, v=w x u);
 * each observe() adds 0.5*(x0*y1-x1*y0). expectedArealVelocity = |h|/2.
 * dt > maxGapDt or jump > 500: mark that interval valid=false,
 * reason="gap" (reset baseline, keep totals) so labs cannot latch on
 * undersampled data at high timescale.
 * @param {{bodyId?:(string|number|null), primaryId?:(string|number|null), maxGapDt?:number}} [opts]
 */
export function createKeplerSectorTracker(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  let targetBodyId = o.bodyId !== undefined ? o.bodyId : null;
  let targetPrimaryId = o.primaryId !== undefined ? o.primaryId : null;
  const maxGapDt = isNum(o.maxGapDt) && o.maxGapDt > 0 ? o.maxGapDt : 1.0;

  let basis = null; // { u, v, w }
  let prev = null; // { x, y, r, time }
  let state = freshState(targetBodyId, targetPrimaryId);

  function freshState(bId, pId) {
    return {
      valid: false,
      reason: 'empty',
      bodyId: bId === undefined ? null : bId,
      primaryId: pId === undefined ? null : pId,
      areaSigned: 0,
      areaAbs: 0,
      elapsedTime: 0,
      arealVelocity: 0,
      expectedArealVelocity: 0,
      ratio: 0,
      samples: 0,
    };
  }

  function copyState() {
    return { ...state };
  }

  function resetAccumulation(bId, pId) {
    state = freshState(bId, pId);
    basis = null;
    prev = null;
  }

  function buildBasis(rVec, r, hVec, hMag) {
    const u = [rVec[0] / r, rVec[1] / r, rVec[2] / r];
    let w;
    if (hMag > 1e-12) {
      w = [hVec[0] / hMag, hVec[1] / hMag, hVec[2] / hMag];
    } else {
      const ref = Math.abs(u[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      const c = cross3(u, ref);
      const cl = len3(c);
      w = cl > 1e-12 ? [c[0] / cl, c[1] / cl, c[2] / cl] : [0, 0, 1];
    }
    let v = cross3(w, u);
    const vl = len3(v);
    if (vl > 1e-12) v = [v[0] / vl, v[1] / vl, v[2] / vl];
    else v = [1, 0, 0];
    return { u, v, w };
  }

  function observe(body, primary, simTime) {
    if (!body || !primary || typeof body !== 'object' || typeof primary !== 'object') return null;
    if (!isVec3(body.pos) || !isVec3(body.vel) || !isVec3(primary.pos) || !isVec3(primary.vel)) return null;
    if (!isNum(simTime)) return null;
    if (targetBodyId !== null && String(body.id) !== String(targetBodyId)) return null;
    if (targetPrimaryId !== null && String(primary.id) !== String(targetPrimaryId)) return null;

    // Target changed (when ids are unconstrained): start a fresh accumulation.
    if (state.bodyId !== null && state.primaryId !== null
      && (String(state.bodyId) !== String(body.id) || String(state.primaryId) !== String(primary.id))) {
      resetAccumulation(body.id, primary.id);
    }
    state.bodyId = body.id !== undefined ? body.id : null;
    state.primaryId = primary.id !== undefined ? primary.id : null;

    const rVec = sub3(body.pos, primary.pos);
    const vRel = sub3(body.vel, primary.vel);
    const r = len3(rVec);
    if (!isNum(r) || r < 1e-9) return null;
    const hVec = cross3(rVec, vRel);
    const hMag = len3(hVec);
    if (!isNum(hMag)) return null;

    if (!basis) basis = buildBasis(rVec, r, hVec, hMag);
    const x = dot3(rVec, basis.u);
    const y = dot3(rVec, basis.v);
    const rCopy = [rVec[0], rVec[1], rVec[2]];

    if (!prev) {
      prev = { x, y, r: rCopy, time: simTime };
      state.valid = true;
      state.reason = null;
      state.samples += 1;
      state.expectedArealVelocity = 0.5 * hMag;
      state.arealVelocity = state.elapsedTime > 0 ? state.areaAbs / state.elapsedTime : 0;
      state.ratio = state.expectedArealVelocity > 0
        ? state.arealVelocity / state.expectedArealVelocity : 0;
      return copyState();
    }

    const dt = simTime - prev.time;
    const jump = dist3(rVec, prev.r);
    if (Math.abs(dt) < 1e-12) return copyState();

    if (!(dt > 0) || dt > maxGapDt || jump > 500) {
      // Gap: do not accumulate this interval; reset the baseline, keep totals.
      state.valid = false;
      state.reason = 'gap';
      state.expectedArealVelocity = 0.5 * hMag;
      state.arealVelocity = state.elapsedTime > 0 ? state.areaAbs / state.elapsedTime : 0;
      state.ratio = state.expectedArealVelocity > 0
        ? state.arealVelocity / state.expectedArealVelocity : 0;
      prev = { x, y, r: rCopy, time: simTime };
      return copyState();
    }

    const dA = 0.5 * (prev.x * y - x * prev.y);
    state.areaSigned += dA;
    state.areaAbs += Math.abs(dA);
    state.elapsedTime += dt;
    state.samples += 1;
    state.valid = true;
    state.reason = null;
    state.expectedArealVelocity = 0.5 * hMag;
    state.arealVelocity = state.elapsedTime > 0 ? state.areaAbs / state.elapsedTime : 0;
    state.ratio = state.expectedArealVelocity > 0
      ? state.arealVelocity / state.expectedArealVelocity : 0;
    prev = { x, y, r: rCopy, time: simTime };
    return copyState();
  }

  function reset() {
    resetAccumulation(targetBodyId, targetPrimaryId);
  }

  function getState() {
    return copyState();
  }

  function setTargets(bodyId, primaryId) {
    const nextB = bodyId === undefined ? null : bodyId;
    const nextP = primaryId === undefined ? null : primaryId;
    const changed = (nextB === null ? targetBodyId !== null : String(nextB) !== String(targetBodyId))
      || (nextP === null ? targetPrimaryId !== null : String(nextP) !== String(targetPrimaryId));
    targetBodyId = nextB;
    targetPrimaryId = nextP;
    if (changed) resetAccumulation(targetBodyId, targetPrimaryId);
    return copyState();
  }

  return { observe, reset, getState, setTargets };
}

// ---------------------------------------------------------------------------
// 4. gravitational potential field
// ---------------------------------------------------------------------------

function skipExcluded(b, excludeId) {
  if (excludeId === null || excludeId === undefined) return false;
  if (b.id === undefined) return false;
  return String(b.id) === String(excludeId);
}

/**
 * Gravitational potential Phi = -sum_j G*m_j/sqrt(d2+soft^2) at (x,y,z).
 * Masses <= 0 skipped. excludeId skips one body.
 * @param {Array<object>} bodies
 * @returns {number}
 */
export function samplePotentialAt(bodies, x, y, z, G, softening, excludeId = null) {
  if (!Array.isArray(bodies)) return 0;
  if (!isNum(x) || !isNum(y) || !isNum(z) || !isNum(G) || G < 0) return 0;
  const soft = isNum(softening) ? softening : 0;
  const eps2 = soft * soft;
  let sum = 0;
  for (const b of bodies) {
    if (!b || typeof b !== 'object') continue;
    if (skipExcluded(b, excludeId)) continue;
    if (!isNum(b.mass) || b.mass <= 0) continue;
    if (!isVec3(b.pos)) continue;
    const dx = x - b.pos[0];
    const dy = y - b.pos[1];
    const dz = z - b.pos[2];
    const rr = dx * dx + dy * dy + dz * dz + eps2;
    if (!(rr > 1e-18)) continue;
    sum -= (G * b.mass) / Math.sqrt(rr);
  }
  return isNum(sum) ? (sum === 0 ? 0 : sum) : 0;
}

/**
 * Analytic gradient of the potential Phi at (x,y,z).
 * @param {Array<object>} bodies
 * @returns {[number,number,number]} Vec3 gradient ([0,0,0] if degenerate)
 */
export function potentialGradientAt(bodies, x, y, z, G, softening, excludeId = null) {
  if (!Array.isArray(bodies)) return [0, 0, 0];
  if (!isNum(x) || !isNum(y) || !isNum(z) || !isNum(G) || G < 0) return [0, 0, 0];
  const soft = isNum(softening) ? softening : 0;
  const eps2 = soft * soft;
  let gx = 0;
  let gy = 0;
  let gz = 0;
  for (const b of bodies) {
    if (!b || typeof b !== 'object') continue;
    if (skipExcluded(b, excludeId)) continue;
    if (!isNum(b.mass) || b.mass <= 0) continue;
    if (!isVec3(b.pos)) continue;
    const dx = x - b.pos[0];
    const dy = y - b.pos[1];
    const dz = z - b.pos[2];
    const rr = dx * dx + dy * dy + dz * dz + eps2;
    if (!(rr > 1e-18)) continue;
    const inv = 1 / Math.sqrt(rr);
    const s = (G * b.mass) * inv * inv * inv;
    gx += dx * s;
    gy += dy * s;
    gz += dz * s;
  }
  if (!isNum(gx) || !isNum(gy) || !isNum(gz)) return [0, 0, 0];
  return [gx === 0 ? 0 : gx, gy === 0 ? 0 : gy, gz === 0 ? 0 : gz];
}

/**
 * Sample Phi on a regular XZ grid (row-major [iz*nx+ix], z increases with
 * iz). opts = { G, softening, centerX, centerZ, halfX, halfDepth, nx, nz,
 * planeY=0, excludeId=null }. nx/nz clamped to [2,129]; total cells capped
 * at 16384 (RangeError beyond). Grid point x = centerX-halfX+2*halfX*ix/(nx-1).
 * @returns {{nx:number,nz:number,centerX:number,centerZ:number,halfX:number,
 *   halfDepth:number,planeY:number,values:Float32Array,min:number,max:number}}
 */
export function samplePotentialGrid(bodies, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const G = isNum(o.G) && o.G >= 0 ? o.G : 0;
  const softening = isNum(o.softening) && o.softening >= 0 ? o.softening : 0;
  const nx = clamp(isNum(o.nx) ? Math.floor(o.nx) : 65, 2, 129);
  const nz = clamp(isNum(o.nz) ? Math.floor(o.nz) : 65, 2, 129);
  if (nx * nz > 16384) throw new RangeError(`samplePotentialGrid: ${nx}x${nz} exceeds 16384 cells`);
  const centerX = isNum(o.centerX) ? o.centerX : 0;
  const centerZ = isNum(o.centerZ) ? o.centerZ : 0;
  const halfX = isNum(o.halfX) ? o.halfX : 100;
  const halfDepth = isNum(o.halfDepth) ? o.halfDepth : 100;
  const planeY = isNum(o.planeY) ? o.planeY : 0;
  const excludeId = o.excludeId !== undefined ? o.excludeId : null;
  const list = Array.isArray(bodies) ? bodies : [];
  const values = new Float32Array(nx * nz);
  let min = Infinity;
  let max = -Infinity;
  for (let iz = 0; iz < nz; iz++) {
    const z = centerZ - halfDepth + (2 * halfDepth * iz) / (nz - 1);
    for (let ix = 0; ix < nx; ix++) {
      const x = centerX - halfX + (2 * halfX * ix) / (nx - 1);
      let phi = samplePotentialAt(list, x, planeY, z, G, softening, excludeId);
      if (!isNum(phi)) phi = 0;
      values[iz * nx + ix] = phi;
      const stored = values[iz * nx + ix];
      if (stored < min) min = stored;
      if (stored > max) max = stored;
    }
  }
  if (!isNum(min)) min = 0;
  if (!isNum(max)) max = 0;
  return { nx, nz, centerX, centerZ, halfX, halfDepth, planeY, values, min, max };
}

// ---------------------------------------------------------------------------
// 5. system geometry: barycenter, Hill, Roche, tides, HZ, Lagrange
// ---------------------------------------------------------------------------

/**
 * Mass-weighted centre of mass of bodies (or the given id subset).
 * @param {Array<object>} bodies
 * @param {Array<string|number>|null} [ids=null]
 * @returns {[number,number,number]|null} Vec3 or null if no mass
 */
export function barycenter(bodies, ids = null) {
  if (!Array.isArray(bodies)) return null;
  let filter = null;
  if (ids !== null && ids !== undefined) {
    if (!Array.isArray(ids)) return null;
    filter = new Set(ids.map((x) => String(x)));
  }
  let m = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const b of bodies) {
    if (!b || typeof b !== 'object') continue;
    if (filter && !filter.has(String(b.id))) continue;
    if (!isNum(b.mass) || b.mass <= 0) continue;
    if (!isVec3(b.pos)) continue;
    m += b.mass;
    cx += b.pos[0] * b.mass;
    cy += b.pos[1] * b.mass;
    cz += b.pos[2] * b.mass;
  }
  if (!(m > 0)) return null;
  const out = [cx / m, cy / m, cz / m];
  return isVec3(out) ? out : null;
}

/**
 * Hill radius d * (m_orbiter/(3*M_central))^(1/3), d = separation.
 * @returns {number} 0 if invalid
 */
export function hillRadius(central, orbiter) {
  if (!central || !orbiter || typeof central !== 'object' || typeof orbiter !== 'object') return 0;
  if (!isNum(central.mass) || central.mass <= 0) return 0;
  if (!isNum(orbiter.mass) || orbiter.mass < 0) return 0;
  if (!isVec3(central.pos) || !isVec3(orbiter.pos)) return 0;
  const d = dist3(central.pos, orbiter.pos);
  if (!isNum(d) || d < 1e-9) return 0;
  if (orbiter.mass === 0) return 0;
  const r = d * Math.cbrt(orbiter.mass / (3 * central.mass));
  return isNum(r) && r >= 0 ? r : 0;
}

/**
 * Roche limit from sim mass+radius densities (rho = m/(4/3*pi*R^3)).
 * fluid: 2.44*R_p*(rho_p/rho_s)^(1/3); rigid: 1.26*R_p*(...)^(1/3).
 * @param {string} [mode="fluid"] "fluid"|"rigid"
 * @returns {number} 0 if invalid
 */
export function rocheLimit(primary, secondary, mode = 'fluid') {
  if (!primary || !secondary || typeof primary !== 'object' || typeof secondary !== 'object') return 0;
  if (!isNum(primary.mass) || primary.mass <= 0 || !isNum(primary.radius) || primary.radius <= 0) return 0;
  if (!isNum(secondary.mass) || secondary.mass <= 0 || !isNum(secondary.radius) || secondary.radius <= 0) return 0;
  const rhoP = primary.mass / ((4 / 3) * Math.PI * primary.radius ** 3);
  const rhoS = secondary.mass / ((4 / 3) * Math.PI * secondary.radius ** 3);
  if (!isNum(rhoP) || !isNum(rhoS) || !(rhoP > 0) || !(rhoS > 0)) return 0;
  const coeff = mode === 'rigid' ? 1.26 : 2.44;
  const limit = coeff * primary.radius * Math.cbrt(rhoP / rhoS);
  return isNum(limit) && limit > 0 ? limit : 0;
}

/**
 * Tidal acceleration magnitudes: near = G*M_p*(1/(d-R_s)^2 - 1/d^2),
 * far = G*M_p*(1/d^2 - 1/(d+R_s)^2), centre = G*M_p/d^2,
 * selfSurfaceGravity = G*m_s/R_s^2.
 * @returns {{near:number, far:number, centre:number, selfSurfaceGravity:number}}
 */
export function tidalAccelerations(primary, secondary, G) {
  const zeros = { near: 0, far: 0, centre: 0, selfSurfaceGravity: 0 };
  if (!primary || !secondary || typeof primary !== 'object' || typeof secondary !== 'object') return zeros;
  if (!isNum(G) || G < 0) return zeros;
  if (!isNum(primary.mass) || primary.mass <= 0) return zeros;
  if (!isNum(secondary.mass) || secondary.mass <= 0) return zeros;
  if (!isNum(secondary.radius) || secondary.radius <= 0) return zeros;
  if (!isVec3(primary.pos) || !isVec3(secondary.pos)) return zeros;
  const d = dist3(primary.pos, secondary.pos);
  const Rs = secondary.radius;
  if (!isNum(d) || d < 1e-9 || d <= Rs) return zeros;
  const GM = G * primary.mass;
  const near = GM * (1 / ((d - Rs) * (d - Rs)) - 1 / (d * d));
  const far = GM * (1 / (d * d) - 1 / ((d + Rs) * (d + Rs)));
  const centre = GM / (d * d);
  const selfSurfaceGravity = (G * secondary.mass) / (Rs * Rs);
  if (![near, far, centre, selfSurfaceGravity].every(isNum)) return zeros;
  return { near, far, centre, selfSurfaceGravity };
}

/**
 * Habitable zone from a luminosity proxy L=(R/12)^2*(T/5800)^4.
 * Returns { inner:0.95*dE*sqrt(L), outer:1.37*dE*sqrt(L), luminosityProxy:L }
 * or null if T<=0, R<=0, or dE<=0. earthDistance is caller-supplied
 * (distance of a reference planet around the same star).
 * @returns {{inner:number, outer:number, luminosityProxy:number}|null}
 */
export function habitableZone(star, earthDistance) {
  if (!star || typeof star !== 'object') return null;
  const R = star.radius;
  const T = isNum(star.temperature) ? star.temperature : star.temp;
  const dE = earthDistance;
  if (!isNum(R) || R <= 0 || !isNum(T) || T <= 0 || !isNum(dE) || dE <= 0) return null;
  const L = ((R / 12) ** 2) * ((T / 5800) ** 4);
  if (!isNum(L) || L <= 0) return null;
  const sqrtL = Math.sqrt(L);
  const inner = 0.95 * dE * sqrtL;
  const outer = 1.37 * dE * sqrtL;
  if (!isNum(inner) || !isNum(outer)) return null;
  return { inner, outer, luminosityProxy: L };
}

/**
 * Habitable-zone annulus anchored to a primary star's own luminosity scale
 * (L3): the band depends only on the star, never on whichever body happens
 * to be selected, so it stays put when the selection changes.
 * inner = 0.95 * 112 * sqrt(L), outer = 1.37 * 112 * sqrt(L) with
 * L = (R/12)^2 * (T/5800)^4 (112 sim-u ≈ Earth's orbit in the solar preset).
 * @returns {{inner:number, outer:number, luminosityProxy:number}|null}
 */
export function habitableZoneForStar(star) {
  return habitableZone(star, 112);
}

/**
 * Lagrange points L1..L5 (circular restricted 3-body approximation).
 * u = normalize(pos2-pos1); d = separation; M = m1+m2;
 * B = pos1 + u*(d*m2/M); omega = sqrt(G*M/d^3);
 * w = normalize(cross(r_rel, v_rel)); p = cross(w, u).
 * L4 = B + (d/2)*u + (sqrt(3)*d/2)*p; L5 with -p. L1/L2/L3 are 1D
 * bisection roots (80 iters, tol 1e-10*d) on (x1,x2), (x2,x2+2d),
 * (x1-2d,x1) in barycentre-relative x.
 * Degenerate (d<1e-9 or M<=0): all points null. m2=0: L1/L2/L3 null,
 * L4/L5 still returned.
 * @returns {{L1:Vec3|null,L2:Vec3|null,L3:Vec3|null,L4:Vec3|null,
 *   L5:Vec3|null,barycenter:Vec3|null,separation:number,massRatio:number,
 *   omega:number}|null}
 */
export function lagrangePoints(primary, secondary, G) {
  if (!primary || !secondary || typeof primary !== 'object' || typeof secondary !== 'object') return null;
  if (!isNum(G) || G < 0) return null;
  if (!isVec3(primary.pos) || !isVec3(secondary.pos)) return null;
  const m1 = primary.mass;
  const m2 = secondary.mass;
  if (!isNum(m1) || !isNum(m2) || m1 < 0 || m2 < 0) return null;

  const M = m1 + m2;
  const d = dist3(primary.pos, secondary.pos);
  const nullShape = () => ({
    L1: null,
    L2: null,
    L3: null,
    L4: null,
    L5: null,
    barycenter: null,
    separation: isNum(d) ? d : 0,
    massRatio: M > 0 ? m2 / M : 0,
    omega: 0,
  });
  if (!isNum(d) || d < 1e-9 || !(M > 0)) return nullShape();

  const mu1 = m1 / M;
  const mu2 = m2 / M;
  const u = [
    (secondary.pos[0] - primary.pos[0]) / d,
    (secondary.pos[1] - primary.pos[1]) / d,
    (secondary.pos[2] - primary.pos[2]) / d,
  ];
  const rRel = [
    secondary.pos[0] - primary.pos[0],
    secondary.pos[1] - primary.pos[1],
    secondary.pos[2] - primary.pos[2],
  ];
  const pv1 = safeBodyVec(primary, 'vel') || [0, 0, 0];
  const pv2 = safeBodyVec(secondary, 'vel') || [0, 0, 0];
  const vRel = [pv2[0] - pv1[0], pv2[1] - pv1[1], pv2[2] - pv1[2]];

  const B = [
    primary.pos[0] + u[0] * (d * m2) / M,
    primary.pos[1] + u[1] * (d * m2) / M,
    primary.pos[2] + u[2] * (d * m2) / M,
  ];

  let omega = Math.sqrt((G * M) / (d * d * d));
  if (!isNum(omega)) omega = 0;

  // Orbit-plane basis for the triangular points.
  const hRel = cross3(rRel, vRel);
  const hMag = len3(hRel);
  const vMag = len3(vRel);
  let w;
  if (hMag > 1e-12 * Math.max(1, d) * Math.max(1, vMag)) {
    w = [hRel[0] / hMag, hRel[1] / hMag, hRel[2] / hMag];
  } else {
    const ref = Math.abs(u[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const c = cross3(u, ref);
    const cl = len3(c);
    w = cl > 1e-12 ? [c[0] / cl, c[1] / cl, c[2] / cl] : [0, 0, 1];
  }
  let p = cross3(w, u);
  const pl = len3(p);
  if (pl > 1e-12) p = [p[0] / pl, p[1] / pl, p[2] / pl];

  const tri = (Math.sqrt(3) * d) / 2;
  // True midpoint of the two masses, (pos1 + pos2)/2 = B + u*d*(mu1-mu2)/2,
  // so |L4-pos1| == |L4-pos2| == d for EVERY mass ratio. (B + u*d/2 is only
  // the midpoint for equal masses and breaks the equilateral geometry
  // otherwise.)
  const midOffset = (d * (mu1 - mu2)) / 2;
  const L4 = [
    B[0] + u[0] * midOffset + p[0] * tri,
    B[1] + u[1] * midOffset + p[1] * tri,
    B[2] + u[2] * midOffset + p[2] * tri,
  ];
  const L5 = [
    B[0] + u[0] * midOffset - p[0] * tri,
    B[1] + u[1] * midOffset - p[1] * tri,
    B[2] + u[2] * midOffset - p[2] * tri,
  ];

  let L1 = null;
  let L2 = null;
  let L3 = null;
  if (m1 > 0 && m2 > 0) {
    // Barycentre-relative coordinate s, in units of d:
    // primary at s1 = -mu2, secondary at s2 = mu1.
    // Equilibrium: f(s) = s - mu1*(s-s1)/|s-s1|^3 - mu2*(s-s2)/|s-s2|^3 = 0.
    const s1 = -mu2;
    const s2 = mu1;
    const term = (mu, delta) => {
      if (delta === 0) return 0;
      const ad = Math.abs(delta);
      return (mu * delta) / (ad * ad * ad);
    };
    const f = (s) => s - term(mu1, s - s1) - term(mu2, s - s2);
    const bisect = (lo, hi) => {
      for (let i = 0; i < 80; i++) {
        if (hi - lo <= 1e-10) break;
        const mid = (lo + hi) / 2;
        const fm = f(mid);
        if (fm === 0) return mid;
        if (fm < 0) lo = mid;
        else hi = mid;
      }
      return (lo + hi) / 2;
    };
    const at = (s) => [
      B[0] + u[0] * (s * d),
      B[1] + u[1] * (s * d),
      B[2] + u[2] * (s * d),
    ];
    L1 = at(bisect(s1, s2));
    L2 = at(bisect(s2, s2 + 2));
    L3 = at(bisect(s1 - 2, s1));
  }

  return {
    L1,
    L2,
    L3,
    L4,
    L5,
    barycenter: [B[0], B[1], B[2]],
    separation: d,
    massRatio: mu2,
    omega,
  };
}

// ---------------------------------------------------------------------------
// 6. launch-trajectory ghost predictor
// ---------------------------------------------------------------------------

/** Frozen predictor defaults (design sec. 3.7). */
export const PREDICTOR_DEFAULTS = Object.freeze({
  dt: 1 / 30, substeps: 2, maxSteps: 6000, maxPoints: 2048,
  escapeRadius: 5000, stride: 1,
});

function validBodyForSim(b) {
  return b && typeof b === 'object'
    && isVec3(b.pos) && isVec3(b.vel)
    && isNum(b.mass) && b.mass >= 0;
}

function strongestBodyNear(point, bodies) {
  let best = null;
  let bestPull = -1;
  for (const b of bodies) {
    if (!b || typeof b !== 'object' || !isVec3(b.pos)) continue;
    const mass = isNum(b.mass) ? b.mass : 0;
    const d = Math.max(1, dist3(point.pos, b.pos));
    const pull = mass / (d * d);
    if (pull > bestPull) {
      bestPull = pull;
      best = b;
    }
  }
  return best;
}

/**
 * Launch-trajectory ghost predictor. opts = { bodies, launchPos,
 * launchVel, G, softening, testMass=0, testRadius=0, dt?, substeps?,
 * maxSteps?, maxPoints?, escapeRadius? }. Clones bodies (inputs never
 * mutated), integrates with stepBodiesLeapfrog (direct pairwise;
 * documented approximation vs live Barnes-Hut when n > 80). Impact when
 * dist < body.radius+testRadius (or < 2*radius for a black hole, mirroring
 * engine capture); escape when dist from the massive-body barycentre
 * exceeds escapeRadius with outward radial velocity. Stride-adjusted so
 * retained points <= maxPoints.
 * @returns {object} TrajectoryPrediction
 */
export function predictTrajectory(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const launchOk = isVec3(o.launchPos);
  const velOk = isVec3(o.launchVel);
  const empty = () => ({
    classification: 'timeout',
    analyticClassification: null,
    points: [],
    endPos: launchOk ? vec3Copy(o.launchPos) : [0, 0, 0],
    endVel: velOk ? vec3Copy(o.launchVel) : [0, 0, 0],
    duration: 0,
    steps: 0,
    impactBodyId: null,
    closestApproach: { bodyId: null, dist: 0, time: 0 },
    finalElements: null,
  });
  if (!launchOk || !velOk) return empty();

  const dt = isNum(o.dt) && o.dt > 0 ? o.dt : PREDICTOR_DEFAULTS.dt;
  const substeps = isNum(o.substeps) && o.substeps >= 1
    ? Math.floor(o.substeps) : PREDICTOR_DEFAULTS.substeps;
  const maxSteps = isNum(o.maxSteps) && o.maxSteps >= 1
    ? Math.floor(o.maxSteps) : PREDICTOR_DEFAULTS.maxSteps;
  const maxPoints = isNum(o.maxPoints) && o.maxPoints >= 1
    ? Math.floor(o.maxPoints) : PREDICTOR_DEFAULTS.maxPoints;
  const escapeRadius = isNum(o.escapeRadius) && o.escapeRadius > 0
    ? o.escapeRadius : PREDICTOR_DEFAULTS.escapeRadius;
  const requestedStride = isNum(o.stride) && o.stride >= 1
    ? Math.floor(o.stride) : PREDICTOR_DEFAULTS.stride;
  const G = isNum(o.G) && o.G >= 0 ? o.G : (isNum(o.G) ? 0 : 60);
  const softening = isNum(o.softening) && o.softening >= 0 ? o.softening : 0;
  const testMass = isNum(o.testMass) && o.testMass >= 0 ? o.testMass : 0;
  const testRadius = isNum(o.testRadius) && o.testRadius >= 0 ? o.testRadius : 0;

  let neededStride = 1;
  if (maxPoints < 2) neededStride = maxSteps;
  else neededStride = Math.max(1, Math.ceil(maxSteps / Math.max(1, maxPoints - 2)));
  const stride = Math.max(1, requestedStride, neededStride);

  const rawBodies = Array.isArray(o.bodies) ? o.bodies : [];
  const gravCap = isNum(o.gravitatingCap) && o.gravitatingCap >= 1
    ? Math.floor(o.gravitatingCap) : 12;
  let predictorSources = rawBodies;
  if (rawBodies.length > 16) {
    // Interactive-drag budget (M4): integrate only the heaviest sources.
    // A 61-body comet shower otherwise costs O(n²·steps) ≈ 500 ms per
    // pointermove; the top-12 cap keeps the ghost responsive (< 25 ms)
    // while the dominant pull (what the arc mostly shows) is preserved.
    predictorSources = rawBodies.slice()
      .sort((x, y) => ((y && y.mass) || 0) - ((x && x.mass) || 0))
      .slice(0, gravCap);
  }
  const baseBodies = [];
  for (const b of cloneBodies(predictorSources)) {
    if (!validBodyForSim(b)) continue;
    baseBodies.push({
      ...b,
      mass: b.mass,
      radius: isNum(b.radius) && b.radius >= 0 ? b.radius : 0,
      pos: vec3Copy(b.pos),
      vel: vec3Copy(b.vel),
    });
  }
  const clones = baseBodies.map((b) => ({
    ...b,
    pos: b.pos.slice(),
    vel: b.vel.slice(),
  }));
  const ghostId = '__ghost__';
  const ghost = {
    id: ghostId,
    name: 'Ghost',
    type: 'planet',
    mass: testMass,
    radius: testRadius,
    pos: vec3Copy(o.launchPos),
    vel: vec3Copy(o.launchVel),
  };
  clones.push(ghost);
  const ghostIdx = clones.length - 1;
  const baseCount = baseBodies.length;

  const ghostAt = (pos, vel) => ({
    id: ghostId,
    mass: testMass,
    pos: [pos[0], pos[1], pos[2]],
    vel: [vel[0], vel[1], vel[2]],
  });

  // Analytic two-body classification from the launch state.
  let analyticClassification = null;
  const primary0 = strongestBodyNear(ghostAt(ghost.pos, ghost.vel), baseBodies);
  if (primary0 && G > 0) {
    const el0 = computeOrbitalElements(ghostAt(ghost.pos, ghost.vel), primary0, G);
    if (el0) analyticClassification = el0.classification;
  }

  const points = [];
  const record = (p) => {
    const count = points.length / 3;
    if (count < maxPoints) {
      points.push(p[0], p[1], p[2]);
    } else {
      const off = (maxPoints - 1) * 3;
      points[off] = p[0];
      points[off + 1] = p[1];
      points[off + 2] = p[2];
    }
  };
  record(clones[ghostIdx].pos);

  let closest = { bodyId: null, dist: Infinity, time: 0 };
  const updateClosest = (p, time) => {
    for (let i = 0; i < baseCount; i++) {
      const b = clones[i];
      const dist = dist3(p, b.pos);
      if (dist < closest.dist) {
        closest = { bodyId: b.id !== undefined ? b.id : null, dist, time };
      }
    }
  };
  const findImpact = (p) => {
    for (let i = 0; i < baseCount; i++) {
      const b = clones[i];
      const r = isNum(b.radius) && b.radius > 0 ? b.radius : 0;
      const threshold = b.type === 'blackhole' ? 2 * r : r + testRadius;
      if (!(threshold > 0)) continue;
      if (dist3(p, b.pos) < threshold) return b;
    }
    return null;
  };
  const massiveFrame = () => {
    let m = 0;
    let cx = 0, cy = 0, cz = 0;
    let vx = 0, vy = 0, vz = 0;
    for (let i = 0; i < baseCount; i++) {
      const b = clones[i];
      if (!isNum(b.mass) || b.mass <= 0) continue;
      m += b.mass;
      cx += b.pos[0] * b.mass;
      cy += b.pos[1] * b.mass;
      cz += b.pos[2] * b.mass;
      vx += b.vel[0] * b.mass;
      vy += b.vel[1] * b.mass;
      vz += b.vel[2] * b.mass;
    }
    if (!(m > 0)) return { pos: [0, 0, 0], vel: [0, 0, 0] };
    return { pos: [cx / m, cy / m, cz / m], vel: [vx / m, vy / m, vz / m] };
  };
  const isEscaping = (g) => {
    const frame = massiveFrame();
    const dx = g.pos[0] - frame.pos[0];
    const dy = g.pos[1] - frame.pos[1];
    const dz = g.pos[2] - frame.pos[2];
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (!isNum(dist) || !(dist > escapeRadius)) return false;
    const dvx = g.vel[0] - frame.vel[0];
    const dvy = g.vel[1] - frame.vel[1];
    const dvz = g.vel[2] - frame.vel[2];
    return (dx * dvx + dy * dvy + dz * dvz) > 0;
  };

  let classification = null;
  let impactBodyId = null;
  let steps = 0;

  updateClosest(clones[ghostIdx].pos, 0);
  let hit = findImpact(clones[ghostIdx].pos);
  if (hit) {
    classification = 'impact';
    impactBodyId = hit.id !== undefined ? hit.id : null;
  } else if (isEscaping(clones[ghostIdx])) {
    classification = 'escape';
  }

  if (!classification) {
    for (let step = 1; step <= maxSteps; step++) {
      stepBodiesLeapfrog(clones, dt, { G, softening, substeps });
      steps = step;
      const g = clones[ghostIdx];
      const time = step * dt;
      updateClosest(g.pos, time);
      const hitBody = findImpact(g.pos);
      if (hitBody) {
        classification = 'impact';
        impactBodyId = hitBody.id !== undefined ? hitBody.id : null;
        record(g.pos);
        break;
      }
      if (isEscaping(g)) {
        classification = 'escape';
        record(g.pos);
        break;
      }
      if (step % stride === 0) record(g.pos);
    }
  }

  const gEnd = clones[ghostIdx];
  const endPos = vec3Copy(gEnd.pos);
  const endVel = vec3Copy(gEnd.vel);
  // Ensure the final retained point is exactly endPos.
  if (points.length >= 3) {
    const off = points.length - 3;
    if (points[off] !== endPos[0] || points[off + 1] !== endPos[1] || points[off + 2] !== endPos[2]) {
      if (points.length / 3 < maxPoints) points.push(endPos[0], endPos[1], endPos[2]);
      else {
        const last = (maxPoints - 1) * 3;
        points[last] = endPos[0];
        points[last + 1] = endPos[1];
        points[last + 2] = endPos[2];
      }
    }
  } else {
    record(endPos);
  }

  const finalGhost = ghostAt(endPos, endVel);
  let finalElements = null;
  if (G > 0) {
    const primary1 = strongestBodyNear(finalGhost, clones.slice(0, baseCount));
    if (primary1) finalElements = computeOrbitalElements(finalGhost, primary1, G);
  }
  if (!classification) {
    if (finalElements && (finalElements.bound
      || (finalElements.classification === 'radial' && finalElements.specificEnergy < 0))) {
      classification = 'bound';
    } else {
      classification = 'timeout';
    }
  }

  const closestApproach = isNum(closest.dist) && closest.bodyId !== null
    ? { bodyId: closest.bodyId, dist: closest.dist, time: closest.time }
    : { bodyId: null, dist: 0, time: 0 };

  return {
    classification,
    analyticClassification,
    points,
    endPos,
    endVel,
    duration: steps * dt,
    steps,
    impactBodyId,
    closestApproach,
    finalElements,
  };
}

// ---------------------------------------------------------------------------
// 7. Shadow-Universe twin
// ---------------------------------------------------------------------------

/**
 * Shadow-Universe twin: a second engine stepped in lockstep with a small
 * perturbation, for chaos labs. opts = { perturbation=0.005 (relative),
 * bodyId=null, mode="velocity"|"position", active=false }. With no
 * explicit bodyId the DEFAULT perturbation targets only the primary
 * (heaviest / target) star — matching Lab 6's "one star's velocity
 * differs by 0.5%" narrative (M7) instead of scaling every body.
 * Internally created via
 * createEngine() + restoreState(source.snapshotState()).
 * Returns { engine, isActive(), setActive(bool), advance(dt), resync(),
 * divergence()->{rms,max,matched,missing:[],perBody:[{id,dist}]},
 * perturb(mult=1), getState() }.
 * advance(dt) steps the twin engine only when active and dt>0 — the ONE
 * funnel learn-ui's onStep handler must call. resync() re-clones and
 * re-applies the perturbation. divergence() matches by id; rms=null and
 * twin disabled when live bodies > 120.
 * @param {object} sourceEngine
 */
export function createShadowTwin(sourceEngine, opts) {
  if (!sourceEngine || typeof sourceEngine !== 'object'
    || typeof sourceEngine.snapshotState !== 'function'
    || !Array.isArray(sourceEngine.bodies)) {
    throw new TypeError('createShadowTwin requires an engine');
  }
  const o = opts && typeof opts === 'object' ? opts : {};
  const perturbation = isNum(o.perturbation) ? o.perturbation : 0.005;
  const bodyId = o.bodyId !== undefined ? o.bodyId : null;
  const mode = o.mode === 'position' ? 'position' : 'velocity';

  const engine = createEngine();
  // M7: the twin starts INACTIVE (opts.active === true opts in). A hidden
  // second simulation must never run behind Sandbox free-play; callers
  // activate + resync explicitly (Lab 6 open, Shadow Twin toggle).
  let active = o.active === true;
  let lastDivergence = { rms: 0, max: 0, matched: 0, missing: [], perBody: [] };
  const history = [];
  const HISTORY_CAP = 4096;

  function recordHistory() {
    const d = divergence();
    history.push({
      t: engine.simTime,
      rms: d.rms,
      max: d.max,
      matched: d.matched,
      log10Rms: isNum(d.rms) && d.rms > 0 ? Math.log10(d.rms) : null,
    });
    if (history.length > HISTORY_CAP) history.shift();
  }

  function applyPerturbation(mult) {
    const m = isNum(mult) ? mult : 1;
    if (m === 0 || perturbation === 0) return;
    const factor = 1 + perturbation * m;
    if (!isNum(factor)) return;
    // M7: with no explicit bodyId, perturb ONLY the primary star (heaviest
    // body; falling back to the first) — Lab 6's narrative is "one star's
    // velocity differs by 0.5%", not "every body scaled".
    let targetId = bodyId;
    if (targetId === null || targetId === undefined) {
      let heaviest = null;
      for (const b of engine.bodies) {
        if (!b || !isNum(b.mass)) continue;
        if (!heaviest || b.mass > heaviest.mass) heaviest = b;
      }
      targetId = heaviest ? heaviest.id : (engine.bodies[0] ? engine.bodies[0].id : undefined);
    }
    for (const b of engine.bodies) {
      if (targetId === undefined || !(b.id !== undefined && String(b.id) === String(targetId))) continue;
      if (mode === 'position') {
        if (!isVec3(b.pos)) continue;
        b.pos[0] *= factor;
        b.pos[1] *= factor;
        b.pos[2] *= factor;
      } else {
        if (!isVec3(b.vel)) continue;
        b.vel[0] *= factor;
        b.vel[1] *= factor;
        b.vel[2] *= factor;
      }
    }
  }

  function resync() {
    const snap = sourceEngine.snapshotState();
    const ok = engine.restoreState(snap);
    if (ok) {
      applyPerturbation(1);
      history.length = 0;
      recordHistory();
    }
    return ok;
  }

  function advance(dt) {
    if (!active) return;
    if (!isNum(dt) || !(dt > 0)) return;
    if (sourceEngine.bodies.length > 120) return;
    engine.step(dt);
    recordHistory();
  }

  function divergence() {
    if (sourceEngine.bodies.length > 120) {
      lastDivergence = { rms: null, max: null, matched: 0, missing: [], perBody: [] };
      return cloneDivergence(lastDivergence);
    }
    const map = new Map();
    for (const b of engine.bodies) {
      if (b && b.id !== undefined) map.set(String(b.id), b);
    }
    const perBody = [];
    const missing = [];
    let sumSq = 0;
    let max = 0;
    for (const b of sourceEngine.bodies) {
      if (!b || typeof b !== 'object') continue;
      const key = b.id !== undefined ? String(b.id) : null;
      const twin = key !== null ? map.get(key) : null;
      if (!twin) {
        if (b.id !== undefined) missing.push(b.id);
        continue;
      }
      const dist = dist3(b.pos, twin.pos);
      perBody.push({ id: b.id, dist });
      sumSq += dist * dist;
      if (dist > max) max = dist;
    }
    const matched = perBody.length;
    const rms = matched > 0 ? Math.sqrt(sumSq / matched) : 0;
    lastDivergence = { rms, max, matched, missing, perBody };
    return cloneDivergence(lastDivergence);
  }

  function cloneDivergence(d) {
    return {
      rms: d.rms,
      max: d.max,
      matched: d.matched,
      missing: d.missing.slice(),
      perBody: d.perBody.map((p) => ({ id: p.id, dist: p.dist })),
    };
  }

  function getState() {
    return {
      active,
      perturbation,
      bodyId,
      mode,
      simTime: engine.simTime,
      bodyCount: engine.bodies.length,
      historyLength: history.length,
    };
  }

  /** Copy of the per-step divergence series (Lyapunov-style growth). */
  function getHistory() {
    return history.map((h) => ({ ...h }));
  }

  // Initial clone + perturbation.
  if (!resync()) {
    // Fall back to a direct restore without perturbation if the source
    // snapshot was unavailable/invalid.
    engine.restoreState(sourceEngine.snapshotState());
  }

  return {
    engine,
    isActive: () => active,
    setActive(bool) { active = !!bool; return active; },
    advance,
    resync,
    divergence,
    perturb(mult = 1) { applyPerturbation(mult); },
    getState,
    history: getHistory,
    getHistory,
  };
}

// ---------------------------------------------------------------------------
// 8. rewind snapshot ring buffer
// ---------------------------------------------------------------------------

/**
 * Rewind ring buffer of immutable snapshots (dust excluded via
 * snapshotState({includeDust:false})). opts = { capacity=90,
 * intervalSimSeconds=1.0, maxCheckpoints=8 }. FIFO eviction.
 * Returns { captureIfDue(simTime)->Snapshot|null, captureNow()->Snapshot,
 * restoreIndex(i)->boolean, restoreToTime(t)->boolean,
 * stepBack()->Snapshot|null, list()->{index,time,bodyCount}[],
 * setCheckpoint(name)->string, restoreCheckpoint(name)->boolean,
 * listCheckpoints()->{name,time}[], clear(), size, capacity }.
 * @param {object} engine
 */
function cloneSnapshot(snap) {
  if (!snap || typeof snap !== 'object') return snap;
  const out = { ...snap };
  if (Array.isArray(snap.bodies)) {
    out.bodies = snap.bodies.map((b) => ({
      ...b,
      pos: Array.isArray(b.pos) ? b.pos.slice() : [0, 0, 0],
      vel: Array.isArray(b.vel) ? b.vel.slice() : [0, 0, 0],
    }));
  }
  if (Array.isArray(snap.dust)) {
    out.dust = snap.dust.map((p) => ({
      pos: Array.isArray(p.pos) ? p.pos.slice() : [0, 0, 0],
      vel: Array.isArray(p.vel) ? p.vel.slice() : [0, 0, 0],
    }));
  }
  return out;
}

export function createSnapshotRing(engine, opts) {
  if (!engine || typeof engine !== 'object'
    || typeof engine.snapshotState !== 'function'
    || typeof engine.restoreState !== 'function') {
    throw new TypeError('createSnapshotRing requires an engine');
  }
  const o = opts && typeof opts === 'object' ? opts : {};
  const capacity = isNum(o.capacity) ? Math.max(1, Math.floor(o.capacity)) : 90;
  const interval = isNum(o.intervalSimSeconds) && o.intervalSimSeconds > 0
    ? o.intervalSimSeconds : 1.0;
  const maxCheckpoints = isNum(o.maxCheckpoints)
    ? Math.max(1, Math.floor(o.maxCheckpoints)) : 8;

  const ring = [];
  const checkpoints = [];
  let lastCaptureTime = null;
  // M9: monotonic sequence for default checkpoint names. Deriving the name
  // from checkpoints.length collides (and silently overwrites) once the
  // FIFO cap evicts the oldest entry.
  let checkpointSeq = 0;

  function captureNow() {
    const snap = engine.snapshotState({ includeDust: false });
    if (!snap || typeof snap !== 'object') return null;
    ring.push(cloneSnapshot(snap));
    while (ring.length > capacity) ring.shift();
    if (isNum(snap.simTime)) lastCaptureTime = snap.simTime;
    return snap;
  }

  function captureIfDue(simTime) {
    if (!isNum(simTime)) return null;
    let due = false;
    if (lastCaptureTime === null) due = true;
    else if (simTime < lastCaptureTime - 1e-9) due = true;
    else if (simTime - lastCaptureTime >= interval - 1e-9) due = true;
    if (!due) return null;
    return captureNow();
  }

  function restoreIndex(i) {
    if (!Number.isInteger(i) || i < 0 || i >= ring.length) return false;
    const snap = ring[i];
    if (!engine.restoreState(snap)) return false;
    if (isNum(snap.simTime)) lastCaptureTime = snap.simTime;
    return true;
  }

  function restoreToTime(t) {
    if (!isNum(t) || ring.length === 0) return false;
    let best = -1;
    let bestDiff = Infinity;
    for (let i = 0; i < ring.length; i++) {
      const st = ring[i].simTime;
      if (!isNum(st)) continue;
      const diff = Math.abs(st - t);
      if (diff < bestDiff - 1e-12) {
        bestDiff = diff;
        best = i;
      }
    }
    if (best < 0) return false;
    return restoreIndex(best);
  }

  function stepBack() {
    const current = engine.simTime;
    if (!isNum(current)) return null;
    let best = -1;
    let bestTime = -Infinity;
    for (let i = 0; i < ring.length; i++) {
      const st = ring[i].simTime;
      if (!isNum(st)) continue;
      if (st < current - 1e-9 && st > bestTime) {
        bestTime = st;
        best = i;
      }
    }
    if (best < 0) return null;
    if (!restoreIndex(best)) return null;
    return cloneSnapshot(ring[best]);
  }

  function list() {
    return ring.map((snap, index) => ({
      index,
      time: snap.simTime,
      bodyCount: Array.isArray(snap.bodies) ? snap.bodies.length : 0,
    }));
  }

  function setCheckpoint(name) {
    let nm = typeof name === 'string' ? name : (name === undefined || name === null
      ? `checkpoint-${++checkpointSeq}` : String(name));
    if (!nm) nm = `checkpoint-${++checkpointSeq}`;
    const snap = engine.snapshotState({ includeDust: false });
    const existing = checkpoints.find((c) => c.name === nm);
    if (existing) existing.snapshot = cloneSnapshot(snap);
    else {
      checkpoints.push({ name: nm, snapshot: cloneSnapshot(snap) });
      while (checkpoints.length > maxCheckpoints) checkpoints.shift();
    }
    return nm;
  }

  function restoreCheckpoint(name) {
    const nm = String(name);
    const cp = checkpoints.find((c) => c.name === nm);
    if (!cp) return false;
    if (!engine.restoreState(cp.snapshot)) return false;
    if (isNum(cp.snapshot.simTime)) lastCaptureTime = cp.snapshot.simTime;
    return true;
  }

  function listCheckpoints() {
    return checkpoints.map((c) => ({ name: c.name, time: c.snapshot.simTime }));
  }

  function clear() {
    ring.length = 0;
    checkpoints.length = 0;
    lastCaptureTime = null;
  }

  return {
    captureIfDue,
    captureNow,
    restoreIndex,
    restoreToTime,
    stepBack,
    list,
    setCheckpoint,
    restoreCheckpoint,
    listCheckpoints,
    clear,
    get size() { return ring.length; },
    get capacity() { return capacity; },
  };
}

// ---------------------------------------------------------------------------
// 9. experiment serializer
// ---------------------------------------------------------------------------

const NAME_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_LOOKUP = (() => {
  const m = new Map();
  for (let i = 0; i < B64URL.length; i++) m.set(B64URL[i], i);
  return m;
})();

function quantize(x, decimals) {
  if (!isNum(x)) return undefined;
  const f = 10 ** decimals;
  const r = Math.round(x * f) / f;
  if (!isNum(r)) return x;
  return r === 0 ? 0 : r;
}

function encodeVec3(v, decimals) {
  if (!isVec3(v)) return null;
  return [quantize(v[0], decimals), quantize(v[1], decimals), quantize(v[2], decimals)];
}

function decodeVec3(v) {
  if (!Array.isArray(v) || v.length !== 3) return null;
  if (!isNum(v[0]) || !isNum(v[1]) || !isNum(v[2])) return null;
  return [v[0], v[1], v[2]];
}

// H1 share bounds. The engine exports the same limits so decode (here),
// restore (engine.restoreState) and applyExperiment (learn-ui) enforce one
// policy: finite, strictly positive mass/radius, bounded pos/vel, validated
// engine parameters and no coincident bodies at zero softening.
function inRange(v, lo, hi) {
  return isNum(v) && v >= lo && v <= hi;
}

function bodiesCoincide(bodies) {
  for (let i = 0; i < bodies.length; i++) {
    for (let j = i + 1; j < bodies.length; j++) {
      const dx = bodies[j].pos[0] - bodies[i].pos[0];
      const dy = bodies[j].pos[1] - bodies[i].pos[1];
      const dz = bodies[j].pos[2] - bodies[i].pos[2];
      if (dx * dx + dy * dy + dz * dz < 1e-12) return true;
    }
  }
  return false;
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function validIdValue(v) {
  if (v === null) return true;
  if (typeof v === 'string') return true;
  return isNum(v);
}

function encodeBody(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  if (!(typeof b.id === 'string' || isNum(b.id))) return null;
  if (!isNum(b.mass) || !isNum(b.radius)) return null;
  const pos = encodeVec3(b.pos, 3);
  const vel = encodeVec3(b.vel, 3);
  if (!pos || !vel) return null;
  const out = { id: b.id };
  if (typeof b.name === 'string') out.name = b.name;
  if (typeof b.type === 'string') out.type = b.type;
  out.mass = quantize(b.mass, 4);
  out.radius = quantize(b.radius, 4);
  out.pos = pos;
  out.vel = vel;
  if (isNum(b.color)) out.color = quantize(b.color, 4);
  if (isNum(b.temperature)) out.temperature = quantize(b.temperature, 4);
  if (typeof b.rings === 'boolean') out.rings = b.rings;
  return out;
}

function decodeBody(raw) {
  if (!isPlainObject(raw)) return null;
  if (!(typeof raw.id === 'string' || isNum(raw.id))) return null;
  // Strict bounds (H1): mass/radius must be finite, positive and capped;
  // pos/vel must be finite and magnitude-bounded. Anything else is unsafe.
  if (!inRange(raw.mass, 1e-12, VALIDATION_LIMITS.massMax)) return null;
  if (!inRange(raw.radius, 1e-12, VALIDATION_LIMITS.radiusMax)) return null;
  const pos = boundedVec3(raw.pos, VALIDATION_LIMITS.positionMax);
  const vel = boundedVec3(raw.vel, VALIDATION_LIMITS.velocityMax);
  if (!pos || !vel) return null;
  const out = { id: raw.id };
  if (raw.name !== undefined) {
    if (typeof raw.name !== 'string') return null;
    out.name = raw.name;
  }
  if (raw.type !== undefined) {
    // Explicit allowlist via Object.hasOwn in the engine: prototype keys
    // ('constructor', '__proto__', 'toString', ...) are rejected cleanly.
    if (!isValidBodyType(raw.type)) return null;
    out.type = raw.type;
  }
  out.mass = raw.mass;
  out.radius = raw.radius;
  out.pos = pos;
  out.vel = vel;
  if (raw.color !== undefined) {
    if (!inRange(raw.color, 0, 0xffffff)) return null;
    out.color = raw.color;
  }
  if (raw.temperature !== undefined) {
    if (!inRange(raw.temperature, 0, VALIDATION_LIMITS.temperatureMax)) return null;
    out.temperature = raw.temperature;
  }
  if (raw.rings !== undefined) {
    if (typeof raw.rings !== 'boolean') return null;
    out.rings = raw.rings;
  }
  return out;
}

function bytesToBase64Url(bytes) {
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    out += B64URL[b0 >> 2];
    out += B64URL[((b0 & 3) << 4) | (b1 >> 4)];
    if (has1) out += B64URL[((b1 & 15) << 2) | (b2 >> 6)];
    if (has2) out += B64URL[b2 & 63];
  }
  return out;
}

function base64UrlToBytes(str) {
  if (typeof str !== 'string' || str.length === 0) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(str)) return null;
  const len = str.length;
  if (len % 4 === 1) return null;
  const out = [];
  for (let i = 0; i < len; i += 4) {
    const c0 = B64URL_LOOKUP.get(str[i]);
    const c1 = B64URL_LOOKUP.get(str[i + 1]);
    if (c0 === undefined || c1 === undefined) return null;
    const has2 = i + 2 < len;
    const has3 = i + 3 < len;
    if (!has2) {
      if ((c1 & 0x0f) !== 0) return null;
      out.push((c0 << 2) | (c1 >> 4));
    } else if (!has3) {
      const c2 = B64URL_LOOKUP.get(str[i + 2]);
      if (c2 === undefined) return null;
      if ((c2 & 0x03) !== 0) return null;
      out.push((c0 << 2) | (c1 >> 4));
      out.push(((c1 & 0x0f) << 4) | (c2 >> 2));
    } else {
      const c2 = B64URL_LOOKUP.get(str[i + 2]);
      const c3 = B64URL_LOOKUP.get(str[i + 3]);
      if (c2 === undefined || c3 === undefined) return null;
      out.push((c0 << 2) | (c1 >> 4));
      out.push(((c1 & 0x0f) << 4) | (c2 >> 2));
      out.push(((c2 & 0x03) << 6) | c3);
    }
  }
  return Uint8Array.from(out);
}

function utf8Encode(str) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
  if (typeof Buffer !== 'undefined') return Uint8Array.from(Buffer.from(str, 'utf8'));
  throw new Error('No UTF-8 encoder available');
}

function utf8Decode(bytes) {
  if (typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (_) {
      return null;
    }
  }
  if (typeof Buffer !== 'undefined') {
    try {
      return Buffer.from(bytes).toString('utf8');
    } catch (_) {
      return null;
    }
  }
  return null;
}

function extractEncoded(input) {
  if (typeof input !== 'string') return null;
  let s = input.trim();
  if (!s) return null;
  const idx = s.indexOf('#s=');
  if (idx >= 0) s = s.slice(idx + 3);
  else if (s.startsWith('s=')) s = s.slice(2);
  s = s.trim();
  return s || null;
}

function hasNonFinite(value, depth = 0) {
  if (depth > 64) return true;
  if (typeof value === 'number') return !Number.isFinite(value);
  if (Array.isArray(value)) {
    for (const item of value) if (hasNonFinite(item, depth + 1)) return true;
    return false;
  }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      if (hasNonFinite(value[key], depth + 1)) return true;
    }
  }
  return false;
}

/**
 * Encode an ExperimentState to "s=<base64url>". Allowlisted fields only ->
 * JSON with quantized numbers (pos/vel 3 decimals, mass/radius/G/etc 4
 * decimals) -> UTF-8 -> base64url (no padding). Bodies capped at 200;
 * RangeError if encoded length > 12000 chars.
 * @param {object} state ExperimentState
 * @returns {string}
 */
export function encodeExperiment(state) {
  if (!isPlainObject(state)) throw new TypeError('encodeExperiment expects an ExperimentState object');
  const payload = { v: 1 };
  if (typeof state.preset === 'string' && NAME_RE.test(state.preset)) payload.preset = state.preset;
  if (isNum(state.G)) payload.G = quantize(state.G, 4);
  if (isNum(state.softening)) payload.softening = quantize(state.softening, 4);
  if (isNum(state.theta)) payload.theta = quantize(state.theta, 4);
  if (isNum(state.timescaleSlider)) payload.timescaleSlider = quantize(state.timescaleSlider, 4);
  // M6: engine stepping knobs + lab session state round-trip with the share.
  if (typeof state.useBarnesHut === 'boolean') payload.useBarnesHut = state.useBarnesHut;
  if (isNum(state.substeps)) payload.substeps = quantize(state.substeps, 4);
  if (typeof state.running === 'boolean') payload.running = state.running;
  if (isNum(state.simTime)) payload.simTime = quantize(state.simTime, 4);
  if (Array.isArray(state.bodies)) {
    const bodies = [];
    for (const b of state.bodies.slice(0, 200)) {
      const eb = encodeBody(b);
      if (eb) bodies.push(eb);
    }
    payload.bodies = bodies;
  }
  if (state.selectedId !== undefined && validIdValue(state.selectedId)) {
    payload.selectedId = state.selectedId;
  }
  if (state.followId !== undefined && validIdValue(state.followId)) {
    payload.followId = state.followId;
  }
  if (isPlainObject(state.toggles)) {
    const toggles = {};
    for (const key of ['trails', 'labels', 'nebula', 'bloom', 'bh']) {
      if (typeof state.toggles[key] === 'boolean') toggles[key] = state.toggles[key];
    }
    if (Object.keys(toggles).length) payload.toggles = toggles;
  }
  if (state.mode === 'learn' || state.mode === 'sandbox') payload.mode = state.mode;
  if (isPlainObject(state.lab)
    && typeof state.lab.id === 'string' && NAME_RE.test(state.lab.id)) {
    const lab = { id: state.lab.id };
    if (isNum(state.lab.step)) lab.step = quantize(state.lab.step, 4);
    // M6: preserve the saved phase/step and locked prediction (if any) so a
    // shared lab resumes mid-flow instead of restarting at Predict.
    if (typeof state.lab.phase === 'string' && NAME_RE.test(state.lab.phase)) lab.phase = state.lab.phase;
    if (isPlainObject(state.lab.prediction)
      && typeof state.lab.prediction.choiceId === 'string' && NAME_RE.test(state.lab.prediction.choiceId)) {
      lab.prediction = {
        choiceId: state.lab.prediction.choiceId,
        correct: state.lab.prediction.correct === true,
      };
    }
    payload.lab = lab;
  }
  if (isPlainObject(state.camera)) {
    const pos = encodeVec3(state.camera.pos, 3);
    const target = encodeVec3(state.camera.target, 3);
    if (pos && target) payload.camera = { pos, target };
  }
  const bytes = utf8Encode(JSON.stringify(payload));
  const out = `s=${bytesToBase64Url(bytes)}`;
  if (out.length > 12000) {
    throw new RangeError(`encodeExperiment: encoded state exceeds 12000 chars (${out.length})`);
  }
  return out;
}

/**
 * Decode "#s=...", "s=...", raw base64url, or a full URL containing "#s=".
 * Returns null on ANY malformation: bad base64, JSON error, v!==1,
 * non-finite numbers, unknown preset/lab not matching
 * /^[a-zA-Z0-9_-]{1,32}$/, bodies > 200, payload > 20000 chars. Unknown
 * keys stripped. Pure: no location/history access.
 * @param {string} input
 * @returns {object|null} ExperimentState or null
 */
export function decodeExperiment(input) {
  const encoded = extractEncoded(input);
  if (!encoded) return null;
  const bytes = base64UrlToBytes(encoded);
  if (!bytes) return null;
  const json = utf8Decode(bytes);
  if (json === null) return null;
  if (json.length > 20000) return null;
  let raw;
  try {
    raw = JSON.parse(json);
  } catch (_) {
    return null;
  }
  if (!isPlainObject(raw)) return null;
  if (hasNonFinite(raw)) return null;
  if (raw.v !== 1) return null;

  const out = { v: 1 };
  if (raw.preset !== undefined) {
    if (typeof raw.preset !== 'string' || !NAME_RE.test(raw.preset)) return null;
    out.preset = raw.preset;
  }
  for (const key of ['G', 'softening', 'theta', 'timescaleSlider']) {
    if (raw[key] !== undefined) {
      if (!isNum(raw[key])) return null;
      out[key] = raw[key];
    }
  }
  // H1/M6: validate numeric ranges strictly; out-of-range = unsafe payload.
  if (raw.G !== undefined && !inRange(raw.G, 1e-9, VALIDATION_LIMITS.GMax)) return null;
  if (raw.softening !== undefined && !inRange(raw.softening, 0, VALIDATION_LIMITS.softeningMax)) return null;
  if (raw.theta !== undefined && !inRange(raw.theta, VALIDATION_LIMITS.thetaMin, VALIDATION_LIMITS.thetaMax)) return null;
  if (raw.timescaleSlider !== undefined && !inRange(raw.timescaleSlider, 0, VALIDATION_LIMITS.timescaleMax)) return null;
  if (raw.useBarnesHut !== undefined) {
    if (typeof raw.useBarnesHut !== 'boolean') return null;
    out.useBarnesHut = raw.useBarnesHut;
  }
  if (raw.substeps !== undefined) {
    if (!isNum(raw.substeps) || raw.substeps < 1 || raw.substeps > 16
      || Math.floor(raw.substeps) !== raw.substeps) return null;
    out.substeps = raw.substeps;
  }
  if (raw.running !== undefined) {
    if (typeof raw.running !== 'boolean') return null;
    out.running = raw.running;
  }
  if (raw.simTime !== undefined) {
    if (!inRange(raw.simTime, 0, VALIDATION_LIMITS.simTimeMax)) return null;
    out.simTime = raw.simTime;
  }
  if (raw.bodies !== undefined) {
    if (!Array.isArray(raw.bodies)) return null;
    if (raw.bodies.length > 200) return null;
    const bodies = [];
    for (const b of raw.bodies) {
      const db = decodeBody(b);
      if (!db) return null;
      bodies.push(db);
    }
    // Coincident pairs are only degenerate at zero softening (H1). An
    // omitted softening defaults to 0 when applied (applyExperiment /
    // restoreState), so the singularity check must run in that case too —
    // decode must never accept what apply would reject.
    const softForBodies = raw.softening !== undefined ? raw.softening : 0;
    if (softForBodies === 0 && bodiesCoincide(bodies)) return null;
    out.bodies = bodies;
  }
  if (raw.selectedId !== undefined) {
    if (!(raw.selectedId === null || typeof raw.selectedId === 'string' || isNum(raw.selectedId))) {
      return null;
    }
    out.selectedId = raw.selectedId;
  }
  if (raw.followId !== undefined) {
    if (!(raw.followId === null || typeof raw.followId === 'string' || isNum(raw.followId))) {
      return null;
    }
    out.followId = raw.followId;
  }
  if (raw.toggles !== undefined) {
    if (!isPlainObject(raw.toggles)) return null;
    const toggles = {};
    for (const key of ['trails', 'labels', 'nebula', 'bloom', 'bh']) {
      if (raw.toggles[key] !== undefined) {
        if (typeof raw.toggles[key] !== 'boolean') return null;
        toggles[key] = raw.toggles[key];
      }
    }
    out.toggles = toggles;
  }
  if (raw.mode !== undefined) {
    if (raw.mode !== 'learn' && raw.mode !== 'sandbox') return null;
    out.mode = raw.mode;
  }
  if (raw.lab !== undefined) {
    if (!isPlainObject(raw.lab)) return null;
    if (typeof raw.lab.id !== 'string' || !NAME_RE.test(raw.lab.id)) return null;
    const lab = { id: raw.lab.id };
    if (raw.lab.step !== undefined) {
      if (!isNum(raw.lab.step)) return null;
      lab.step = raw.lab.step;
    }
    if (raw.lab.phase !== undefined) {
      if (typeof raw.lab.phase !== 'string' || !NAME_RE.test(raw.lab.phase)) return null;
      lab.phase = raw.lab.phase;
    }
    if (raw.lab.prediction !== undefined) {
      if (!isPlainObject(raw.lab.prediction)) return null;
      if (typeof raw.lab.prediction.choiceId !== 'string' || !NAME_RE.test(raw.lab.prediction.choiceId)) return null;
      if (raw.lab.prediction.correct !== undefined && typeof raw.lab.prediction.correct !== 'boolean') return null;
      lab.prediction = {
        choiceId: raw.lab.prediction.choiceId,
        correct: raw.lab.prediction.correct === true,
      };
    }
    out.lab = lab;
  }
  if (raw.camera !== undefined) {
    if (!isPlainObject(raw.camera)) return null;
    const pos = boundedVec3(raw.camera.pos, VALIDATION_LIMITS.positionMax);
    const target = boundedVec3(raw.camera.target, VALIDATION_LIMITS.positionMax);
    if (!pos || !target) return null;
    out.camera = { pos, target };
  }
  return out;
}

/**
 * Build a share URL with the experiment fragment replaced.
 * @param {object} state ExperimentState
 * @param {string} baseUrl full URL or bare origin+path
 * @returns {string}
 */
export function buildShareURL(state, baseUrl) {
  const encoded = encodeExperiment(state);
  let base = typeof baseUrl === 'string' ? baseUrl : '';
  const hashIdx = base.indexOf('#');
  if (hashIdx >= 0) base = base.slice(0, hashIdx);
  return `${base}#${encoded}`;
}
