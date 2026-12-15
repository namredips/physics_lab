// Physics Lab — WebGL learning overlays.
//
// Three.js visual pedagogy layer for the learning mode: vector arrows
// (velocity / acceleration / force), a deformable gravity-well potential
// surface, Kepler 2nd-law swept sectors, a drag-to-launch ghost trajectory,
// stability/scale guides (Hill sphere, Roche limit, habitable zone, binary
// barycentre, L1–L5) and Shadow-Twin ghost markers with a divergence tether.
//
// Never mutates the engine. Reads engine.bodies / simTime / G / softening and
// the engine.getAccelerations() / engine.getDominantBody() hooks when present.
// Pure geometry, colour and classification helpers are exported so they can
// be unit-tested without a browser or a WebGL context.
//
// Bloom discipline: every overlay colour passes through dim(hex) =
// new THREE.Color(hex).multiplyScalar(OVERLAY_DIM) (0.72), keeping overlay
// luminance below the PRD 0.82 bloom threshold. NormalBlending only;
// depthWrite false on transparent overlays.
// renderOrder bands: potential 2, sector 8, arrows 10, ellipse/ghost 12,
// twin ghosts 14, markers 20, barycentre crosshair 25. No text geometry.
//
// Sandbox default: every overlay OFF (pixel-identical to pre-feature).

import * as THREE from 'three';
import { pairwiseAccelerations } from './engine.js';
import {
  samplePotentialGrid,
  selectPrimary as analyticsSelectPrimary,
  predictTrajectory,
  computeOrbitalElements,
  orbitalEllipsePoints,
  hillRadius as analyticsHillRadius,
  rocheLimit as analyticsRocheLimit,
  habitableZone as analyticsHabitableZone,
  habitableZoneForStar as analyticsHabitableZoneForStar,
  lagrangePoints as analyticsLagrangePoints,
  barycenter as analyticsBarycenter,
} from './physics-analytics.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** PRD hex tokens used by the overlays. */
export const COLORS = Object.freeze({
  velocity: 0x2dd4bf,     // teal
  acceleration: 0x3b82f6, // jet-blue
  force: 0xf5a524,        // amber
  potentialLow: 0x131a24, // panel-2 (shallow)
  potentialMid: 0x0e7490, // teal-deep
  potentialHigh: 0x2dd4bf, // teal (deep well)
  sectorA: 0x2dd4bf,      // teal
  sectorB: 0xf5a524,      // amber
  bound: 0x2dd4bf,        // teal
  escape: 0xf5a524,       // amber
  impact: 0xef4444,       // danger
  timeout: 0x8b9bb4,      // ink-dim
  hill: 0x2dd4bf,
  roche: 0xff7a1a,        // amber-hot
  habitable: 0x2dd4bf,
  l1l2: 0xf5a524,
  l3: 0x8b9bb4,
  l4l5: 0x2dd4bf,
  barycenter: 0xdbe6f2,
  twinGhost: 0xa5f3fc,    // comet-ice
  tether: 0xf5a524,
  marker: 0xe6edf3,
});

/** Multiplier that keeps overlay colours below the 0.82 bloom threshold. */
export const OVERLAY_DIM = 0.72;

/** renderOrder bands (higher = drawn later). */
export const RENDER_ORDER = Object.freeze({
  potential: 2,
  sector: 8,
  arrows: 10,
  ellipse: 12,
  ghost: 12,
  twinGhost: 14,
  markers: 20,
  crosshair: 25,
});

export const MAX_ARROW_TARGETS = 200;
export const MAX_KEPLER_SAMPLES = 64;
export const MAX_GHOST_POINTS = 512;
export const MAX_GHOST_SEGMENTS = MAX_GHOST_POINTS * 3;
export const DEFAULT_ARROW_SCALE = Object.freeze({ velocity: 2.0, acceleration: 30, force: 30 });
export const DEFAULT_POTENTIAL = Object.freeze({ nx: 65, nz: 65, height: 30, opacity: 0.35 });

const ARROW_MIN = 4;
const ARROW_MAX = 120;
const ARROW_HEAD_LEN = 0.28;

const KEPLER_MIN_MOVE = 2;
const KEPLER_JUMP = 100;
const POTENTIAL_INTERVAL = 0.25; // 4 Hz
const INDICATORS_INTERVAL = 0.25; // 4 Hz
// M4: ghost recomputation during an active drag is animation-frame gated
// at >= 60 ms (not every pointermove), and never forced while idle.
const GHOST_RECOMPUTE_MIN = 0.06; // ~16 Hz max during drag
const GHOST_DRAG_MIN_PX = 8; // M3: plain clicks must not spawn a body

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Clamp x into [lo, hi]; non-finite x returns lo. */
export function clamp(x, lo, hi) {
  if (!Number.isFinite(x)) return lo;
  return x < lo ? lo : x > hi ? hi : x;
}

/**
 * PRD bloom-discipline dimming: multiply an sRGB hex (number or string) by
 * OVERLAY_DIM. Returns a THREE.Color. Non-finite / missing input returns
 * mid-grey at the same dimming so a bad token never blows out the frame.
 */
export function dim(hex, factor = OVERLAY_DIM) {
  const c = new THREE.Color();
  try {
    if (typeof hex === 'string') c.set(hex);
    else if (Number.isFinite(hex)) c.setHex(hex);
    else c.setHex(0x8b9bb4);
  } catch (_) {
    c.setHex(0x8b9bb4);
  }
  const f = Number.isFinite(factor) ? factor : OVERLAY_DIM;
  return c.multiplyScalar(f);
}

function parseHex(hex) {
  if (typeof hex === 'number' && Number.isFinite(hex)) return hex >>> 0;
  if (typeof hex === 'string') {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
    if (m) return parseInt(m[1], 16);
  }
  return 0x8b9bb4;
}

function srgbToLinearChannel(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Linear relative luminance (Rec. 709) of an sRGB hex, 0..1.
 * The bloom pass threshold (0.82) is evaluated in linear HDR space, so this
 * is the number that decides whether an overlay colour can bloom.
 */
export function hexLuminance(hex) {
  const h = parseHex(hex);
  const r = srgbToLinearChannel(((h >> 16) & 255) / 255);
  const g = srgbToLinearChannel(((h >> 8) & 255) / 255);
  const b = srgbToLinearChannel((h & 255) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * True when the dimmed colour sits under the PRD bloom threshold.
 * dim() multiplies in linear working space, so dimmed luminance is simply
 * hexLuminance(hex) * OVERLAY_DIM.
 */
export function withinBloomBudget(hex, threshold = 0.82) {
  return hexLuminance(hex) * OVERLAY_DIM < threshold;
}

/** Colour for the potential mesh at depthNorm (0 shallow .. 1 deep). */
export function potentialVertexColor(depthNorm) {
  const t = clamp(depthNorm, 0, 1);
  const low = new THREE.Color(COLORS.potentialLow);
  const mid = new THREE.Color(COLORS.potentialMid);
  const high = new THREE.Color(COLORS.potentialHigh);
  const out = t < 0.5
    ? low.clone().lerp(mid, t * 2)
    : mid.clone().lerp(high, (t - 0.5) * 2);
  return out.multiplyScalar(OVERLAY_DIM);
}

/**
 * Length of an arrow on screen for a vector magnitude: clamp(|x|*scale, 4, 120).
 * A zero / non-finite magnitude yields 0 (the arrow is hidden).
 */
export function arrowLength(magnitude, scale) {
  if (!Number.isFinite(magnitude) || magnitude <= 0) return 0;
  const s = Number.isFinite(scale) ? scale : 1;
  const raw = Math.abs(magnitude) * s;
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return clamp(raw, ARROW_MIN, ARROW_MAX);
}

/** Unit vector for a 3-component array, or null when degenerate. */
export function unitVec(v) {
  if (!Array.isArray(v) || v.length < 3) return null;
  const x = v[0], y = v[1], z = v[2];
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  const len = Math.hypot(x, y, z);
  if (!(len > 1e-12)) return null;
  return [x / len, y / len, z / len];
}

/**
 * Resolve the arrow target set from opts.
 * ids == null → the selected body only (default, uncluttered; none when
 * nothing is selected); ids is an array → that explicit set, capped at
 * MAX_ARROW_TARGETS, unknown ids dropped. Returns bodies in requested order.
 */
export function resolveArrowTargets(bodies, selectedId, ids) {
  const list = Array.isArray(bodies) ? bodies : [];
  const byId = new Map();
  for (const b of list) if (b && b.id != null) byId.set(String(b.id), b);
  let wanted;
  if (Array.isArray(ids)) {
    wanted = ids.slice(0, MAX_ARROW_TARGETS);
  } else if (selectedId != null && selectedId !== '') {
    wanted = [selectedId];
  } else {
    wanted = [];
  }
  const out = [];
  for (const id of wanted) {
    const b = byId.get(String(id));
    if (b) out.push(b);
  }
  return out;
}

/**
 * Ids of the "major" bodies worth showing arrows for by default: every body
 * except tiny asteroid shards, capped at MAX_ARROW_TARGETS. Pass the result
 * to setArrowTargets(ids) to display the arrows for the whole system.
 */
export function majorBodyIds(bodies) {
  return (Array.isArray(bodies) ? bodies : [])
    .filter((b) => b && b.id != null && b.type !== 'asteroid')
    .slice(0, MAX_ARROW_TARGETS)
    .map((b) => b.id);
}

/**
 * Velocity / acceleration / force arrow segments for the given targets.
 * Pure: returns array of { bodyId, kind, origin:[x,y,z], tip:[x,y,z], length }.
 * Force is F = m·a (so it differs from the acceleration arrow for masses ≠ 1)
 * and is offset perpendicular to acceleration by 1.2*radius so the two arrows
 * do not overlap. Zero vectors are omitted. Capped at MAX_ARROW_TARGETS.
 */
export function buildArrows(bodies, accelerations, opts = {}) {
  const list = Array.isArray(bodies) ? bodies : [];
  const targets = resolveArrowTargets(list, opts.selectedId, opts.targets).slice(0, MAX_ARROW_TARGETS);
  const scale = { ...DEFAULT_ARROW_SCALE, ...(opts.scale || {}) };
  const acc = accelerations;
  const index = new Map();
  for (let i = 0; i < list.length; i++) if (list[i] && list[i].id != null) index.set(list[i].id, i);
  const segments = [];
  for (const b of targets) {
    const i = index.get(b.id);
    if (i == null || !b.pos) continue;
    const pos = b.pos;
    const radius = Number.isFinite(b.radius) && b.radius > 0 ? b.radius : 3;
    const mass = Number.isFinite(b.mass) && b.mass > 0 ? b.mass : 1;
    const vel = b.vel || [0, 0, 0];
    const a = acc && acc.length >= (i + 1) * 3
      ? [acc[i * 3] || 0, acc[i * 3 + 1] || 0, acc[i * 3 + 2] || 0]
      : [0, 0, 0];

    const vLen = arrowLength(Math.hypot(vel[0], vel[1], vel[2]), scale.velocity);
    const uv = unitVec(vel);
    if (vLen > 0 && uv) {
      segments.push({ bodyId: b.id, kind: 'velocity', origin: pos.slice(), tip: [pos[0] + uv[0] * vLen, pos[1] + uv[1] * vLen, pos[2] + uv[2] * vLen], length: vLen });
    }

    const aMag = Math.hypot(a[0], a[1], a[2]);
    const u = unitVec(a);
    const aLen = arrowLength(aMag, scale.acceleration);
    if (aLen > 0 && u) {
      segments.push({ bodyId: b.id, kind: 'acceleration', origin: pos.slice(), tip: [pos[0] + u[0] * aLen, pos[1] + u[1] * aLen, pos[2] + u[2] * aLen], length: aLen });
    }

    const forceLen = arrowLength(aMag * mass, scale.force);
    if (forceLen > 0 && u) {
      // In-plane orthogonal offset from the acceleration direction: lies in
      // the XZ orbital plane unless acceleration is nearly vertical.
      let perp;
      if (Math.abs(u[1]) < 0.9) perp = [-u[2], 0, u[0]];
      else perp = [1, 0, 0];
      const pu = unitVec(perp) || [1, 0, 0];
      const off = 1.2 * radius;
      const org = [pos[0] + pu[0] * off, pos[1] + pu[1] * off, pos[2] + pu[2] * off];
      segments.push({ bodyId: b.id, kind: 'force', origin: org, tip: [org[0] + u[0] * forceLen, org[1] + u[1] * forceLen, org[2] + u[2] * forceLen], length: forceLen });
    }
  }
  return segments;
}

/**
 * Normalise raw potential samples into per-vertex {depthNorm, y} positions
 * for the deformable well. depthNorm = (phi - max) / (min - max) where the
 * most negative phi (deepest well) maps to 1 (deepest). Guard min==max.
 */
export function normalizePotential(values, opts = {}) {
  const height = Number.isFinite(opts.height) ? opts.height : DEFAULT_POTENTIAL.height;
  const planeY = Number.isFinite(opts.planeY) ? opts.planeY : 0;
  const n = values ? values.length : 0;
  const out = new Float32Array(n);
  if (!n) return { depth: out, y: new Float32Array(0), min: 0, max: 0 };
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) { min = 0; max = 0; }
  const span = max - min;
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = Number.isFinite(values[i]) ? values[i] : max;
    const dn = span > 1e-12 ? (v - max) / (min - max) : 0;
    out[i] = clamp(dn, 0, 1);
    y[i] = planeY - out[i] * height;
  }
  return { depth: out, y, min, max };
}

/**
 * Count the swept Kepler wedge for the ring of primary-relative samples.
 * Returns signed area of the fan about the origin (primary). Triangles are
 * (0, p_i, p_{i+1}) for i = 0..n-2.
 */
export function sectorSignedArea(samples) {
  const pts = Array.isArray(samples) ? samples : [];
  let area = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const p0 = pts[i], p1 = pts[i + 1];
    if (!p0 || !p1 || p0.length < 3 || p1.length < 3) continue;
    // 3D triangle area about origin: 0.5 * |p0 x p1| (signed via projection on
    // the mean orbit normal is unnecessary for colour alternation, so use the
    // magnitude and let callers use the sign of the polygon cross in XZ).
    const cx = p0[1] * p1[2] - p0[2] * p1[1];
    const cy = p0[2] * p1[0] - p0[0] * p1[2];
    const cz = p0[0] * p1[1] - p0[1] * p1[0];
    area += 0.5 * Math.hypot(cx, cy, cz);
  }
  return area;
}

/**
 * Return the number of vertices worth drawing for a Kepler fan from a
 * sample ring, plus a jump-reset predicate. Used by the overlay ring buffer
 * and testable in isolation.
 */
export function keplerStep(prev, current) {
  if (!prev || !current) return { moved: false, reset: false };
  const d = Math.hypot(current[0] - prev[0], current[1] - prev[1], current[2] - prev[2]);
  if (!Number.isFinite(d)) return { moved: false, reset: true };
  return { moved: d > KEPLER_MIN_MOVE, reset: d > KEPLER_JUMP };
}

/**
 * Classify a trajectory prediction outcome for ghost-arc colouring.
 * Returns one of "bound" | "escape" | "impact" | "timeout" | "none".
 *
 * M1: the N-body SIMULATED classification (pred.classification) wins over
 * the launch-time two-body analytic class. The analytic value is only a
 * fallback when the simulated one is missing/indeterminate, because a
 * launch that looks bound two-body can still impact/escape in the real
 * many-body scene (and vice versa).
 */
export function classifyGhostOutcome(pred) {
  if (!pred || typeof pred !== 'object') return 'none';
  const analytic = pred.analyticClassification;
  const cls = pred.classification;
  const mapOutcome = (c) => {
    if (c === 'impact') return 'impact';
    if (c === 'escape' || c === 'unbound' || c === 'hyperbolic') return 'escape';
    if (c === 'bound' || c === 'stable') return 'bound';
    if (c === 'timeout') return 'timeout';
    return null;
  };
  // An impact during integration outranks every other signal.
  if (pred.impactBodyId != null || cls === 'impact') return 'impact';
  const simulated = mapOutcome(cls);
  if (simulated) return simulated;
  const analyticOutcome = mapOutcome(analytic);
  if (analyticOutcome) return analyticOutcome;
  // Fall back to the final orbital elements / trajectory shape.
  const pts = pred.points;
  if (Array.isArray(pts) && pts.length >= 2) {
    const start = pred.startPos || pts[0];
    const end = pred.endPos || pts[pts.length - 1];
    const r0 = Math.hypot(start[0] || 0, start[1] || 0, start[2] || 0);
    const r1 = Math.hypot(end[0] || 0, end[1] || 0, end[2] || 0);
    if (Number.isFinite(r1) && r1 > r0 * 4) return 'escape';
    if (pred.finalElements && pred.finalElements.bound === false) return 'escape';
    if (pred.finalElements && pred.finalElements.bound === true) return 'bound';
    return 'bound';
  }
  return 'none';
}

/** Colour for a ghost outcome (PRD outcome tokens, dimmed). */
export function ghostOutcomeColor(outcome) {
  const map = {
    bound: COLORS.bound,
    escape: COLORS.escape,
    impact: COLORS.impact,
    timeout: COLORS.timeout,
    none: COLORS.timeout,
  };
  return dim(map[outcome] || COLORS.timeout);
}

/**
 * Find local extrema along a closed-ish polyline (periapsis = local minimum
 * centre distance, apoapsis = local maximum). Returns indices into points,
 * or null if degenerate.
 */
/**
 * Normalize a prediction point list to an array of [x, y, z] triples.
 * The real analytics predictor stores a FLAT xyz array (points[i*3+k]);
 * the overlays fallback predictor stores triples. Both must draw.
 */
export function normalizePredictionPoints(points) {
  if (!Array.isArray(points) || points.length < 2) return [];
  if (Array.isArray(points[0])) {
    return points.filter((p) => Array.isArray(p) && p.length >= 3
      && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]));
  }
  const out = [];
  for (let i = 0; i + 2 < points.length; i += 3) {
    const x = points[i], y = points[i + 1], z = points[i + 2];
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) out.push([x, y, z]);
  }
  return out;
}

export function findApsides(points, center = [0, 0, 0]) {
  const pts = normalizePredictionPoints(points);
  if (pts.length < 3) return null;
  let minI = -1, maxI = -1, minR = Infinity, maxR = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const r = Math.hypot((p[0] || 0) - (center[0] || 0), (p[1] || 0) - (center[1] || 0), (p[2] || 0) - (center[2] || 0));
    if (r < minR) { minR = r; minI = i; }
    if (r > maxR) { maxR = r; maxI = i; }
  }
  if (minI < 0 || maxI < 0) return null;
  return { periapsis: { index: minI, point: pts[minI].slice(), radius: minR }, apoapsis: { index: maxI, point: pts[maxI].slice(), radius: maxR } };
}

/** Sum 3-vectors. */
export function sub3(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
export function add3(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
export function scale3(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
export function cross3(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
export function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
export function len3(a) { return Math.hypot(a[0], a[1], a[2]); }

/**
 * Write a flat annulus (habitable-zone band) in the XZ plane into a
 * preallocated Float32Array of 6 vertices per segment. Returns vertices written.
 */
export function writeAnnulusPositions(positions, inner, outer, segments = 64) {
  if (!positions || positions.length < 18) return 0;
  if (!(inner > 0) || !(outer > inner)) return 0;
  const n = Math.min(Math.max(3, Math.floor(segments)), Math.floor(positions.length / 18));
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2;
    const a1 = ((i + 1) / n) * Math.PI * 2;
    const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
    const verts = [
      [c0 * inner, 0, s0 * inner], [c0 * outer, 0, s0 * outer], [c1 * outer, 0, s1 * outer],
      [c0 * inner, 0, s0 * inner], [c1 * outer, 0, s1 * outer], [c1 * inner, 0, s1 * inner],
    ];
    for (let v = 0; v < 6; v++) {
      const off = (i * 6 + v) * 3;
      positions[off] = verts[v][0];
      positions[off + 1] = verts[v][1];
      positions[off + 2] = verts[v][2];
    }
  }
  return n * 6;
}

/**
 * Write a dashed unit circle in the XZ plane into a preallocated Float32Array
 * (2 vertices per dash, every other arc segment). Used for the Roche limit
 * ring: the mesh is scaled by the limit radius. Returns vertices written.
 */
export function writeDashedRingPositions(positions, segments = 64) {
  if (!positions || positions.length < 18) return 0;
  const n = Math.max(6, Math.floor(segments));
  const dashes = Math.floor(n / 2);
  if (positions.length < dashes * 6) return 0;
  let vp = 0, count = 0;
  for (let i = 0; i < n; i += 2) {
    const a0 = (i / n) * Math.PI * 2;
    const a1 = ((i + 1) / n) * Math.PI * 2;
    positions[vp++] = Math.cos(a0); positions[vp++] = 0; positions[vp++] = Math.sin(a0);
    positions[vp++] = Math.cos(a1); positions[vp++] = 0; positions[vp++] = Math.sin(a1);
    count += 2;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Analytics fallbacks (graceful when physics-analytics is still a stub)
// ---------------------------------------------------------------------------

function safe(fn, ...args) {
  try {
    const r = fn(...args);
    return r === undefined ? undefined : r;
  } catch (_) {
    return undefined;
  }
}

function resolveDominant(engine) {
  if (engine && typeof engine.getDominantBody === 'function') {
    const b = safe(() => engine.getDominantBody());
    if (b) return b;
  }
  let best = null;
  for (const b of engineBodies(engine)) if (!best || (b.mass || 0) > (best.mass || 0)) best = b;
  return best;
}

function engineBodies(engine) {
  if (!engine) return [];
  if (Array.isArray(engine.bodies)) return engine.bodies;
  if (typeof engine.getBodies === 'function') {
    const b = safe(() => engine.getBodies());
    if (Array.isArray(b)) return b;
  }
  return [];
}

function engineG(engine) {
  return engine && Number.isFinite(engine.G) ? engine.G : 60;
}

function engineSoftening(engine) {
  return engine && Number.isFinite(engine.softening) ? engine.softening : 0;
}

function bodyRadiusOf(b) {
  if (b && Number.isFinite(b.radius) && b.radius > 0) return b.radius;
  const dflt = { star: 14, planet: 5, moon: 1.6, blackhole: 9, neutron: 2.5, comet: 1.2, asteroid: 1 };
  return b && dflt[b.type] ? dflt[b.type] : 3;
}

// Local mirror of ui.js orbitalStats (strongest m/d^2 pull) for when
// analytics.selectPrimary is not yet implemented.
export function fallbackSelectPrimary(body, bodies) {
  if (!body || !bodies) return null;
  const top = bodies.reduce((a, b) => (!a || (b.mass || 0) > (a.mass || 0) ? b : a), null);
  if (top && String(top.id) === String(body.id)) {
    // The dominant anchor still has no primary.
    return null;
  }
  let primary = null, bestPull = -1;
  for (const o of bodies) {
    if (!o || String(o.id) === String(body.id)) continue;
    const d = Math.max(1, Math.hypot((body.pos?.[0] || 0) - (o.pos?.[0] || 0), (body.pos?.[1] || 0) - (o.pos?.[1] || 0), (body.pos?.[2] || 0) - (o.pos?.[2] || 0)));
    const pull = (o.mass || 0) / (d * d);
    if (pull > bestPull) { bestPull = pull; primary = o; }
  }
  return primary;
}

function pickPrimary(body, bodies) {
  const a = safe(analyticsSelectPrimary, body, bodies);
  if (a !== undefined) return a;
  return fallbackSelectPrimary(body, bodies);
}

// Local potential sampler (mirrors physics-analytics samplePotentialGrid
// semantics) for when analytics is still a stub.
function fallbackPotentialGrid(bodies, opts) {
  const nx = clamp(Math.floor(opts.nx || DEFAULT_POTENTIAL.nx), 2, 129);
  const nz = clamp(Math.floor(opts.nz || DEFAULT_POTENTIAL.nz), 2, 129);
  if (nx * nz > 16384) throw new RangeError('potential grid too large');
  const G = Number.isFinite(opts.G) ? opts.G : 60;
  const soft = Number.isFinite(opts.softening) ? opts.softening : 0;
  const cx = opts.centerX || 0, cz = opts.centerZ || 0;
  const hx = Number.isFinite(opts.halfX) ? opts.halfX : 300;
  const hz = Number.isFinite(opts.halfDepth) ? opts.halfDepth : 300;
  const planeY = Number.isFinite(opts.planeY) ? opts.planeY : 0;
  const values = new Float32Array(nx * nz);
  let min = Infinity, max = -Infinity;
  const eps2 = soft * soft;
  const masses = (bodies || []).filter((b) => b && !(b.mass <= 0) && b.pos && String(b.id) !== String(opts.excludeId));
  for (let iz = 0; iz < nz; iz++) {
    const z = cz - hz + 2 * hz * iz / (nz - 1);
    for (let ix = 0; ix < nx; ix++) {
      const x = cx - hx + 2 * hx * ix / (nx - 1);
      let phi = 0;
      for (const b of masses) {
        const dx = x - b.pos[0], dy = planeY - (b.pos[1] || 0), dz = z - b.pos[2];
        phi -= (G * b.mass) / Math.sqrt(dx * dx + dy * dy + dz * dz + eps2);
      }
      if (phi < min) min = phi;
      if (phi > max) max = phi;
      values[iz * nx + ix] = phi;
    }
  }
  if (!Number.isFinite(min)) { min = 0; max = 0; }
  return { nx, nz, centerX: cx, centerZ: cz, halfX: hx, halfDepth: hz, planeY, values, min, max };
}

function pickPotentialGrid(bodies, opts) {
  const g = safe(samplePotentialGrid, bodies, opts);
  if (g && g.values && g.values.length) return g;
  return fallbackPotentialGrid(bodies, opts);
}

function pickHill(central, orbiter) {
  const r = safe(analyticsHillRadius, central, orbiter);
  if (Number.isFinite(r)) return r;
  if (!central || !orbiter) return 0;
  const d = Math.hypot((orbiter.pos?.[0] || 0) - (central.pos?.[0] || 0), (orbiter.pos?.[1] || 0) - (central.pos?.[1] || 0), (orbiter.pos?.[2] || 0) - (central.pos?.[2] || 0));
  const m = orbiter.mass || 0, M = central.mass || 0;
  if (!(d > 0) || !(m > 0) || !(M > 0)) return 0;
  return d * Math.cbrt(m / (3 * M));
}

function pickRoche(primary, secondary, mode = 'fluid') {
  const r = safe(analyticsRocheLimit, primary, secondary, mode);
  if (Number.isFinite(r)) return r;
  // Density-based fallback, mirrors physics-analytics contract.
  if (!primary || !secondary) return 0;
  const vol = (b) => (4 / 3) * Math.PI * Math.pow(b.radius || 0, 3);
  if (!(vol(primary) > 0) || !(vol(secondary) > 0)) return 0;
  const rhoP = (primary.mass || 0) / vol(primary);
  const rhoS = (secondary.mass || 0) / vol(secondary);
  if (!(rhoP > 0) || !(rhoS > 0)) return 0;
  const k = mode === 'rigid' ? 1.26 : 2.44;
  return k * (primary.radius || 0) * Math.cbrt(rhoP / rhoS);
}

function pickHabitable(star, earthDistance) {
  // L3: prefer the star-anchored annulus (depends only on the star's
  // luminosity scale); the caller-supplied earthDistance is only a legacy
  // fallback when no star-anchored helper is available.
  const anchored = safe(analyticsHabitableZoneForStar, star);
  if (anchored && Number.isFinite(anchored.inner) && Number.isFinite(anchored.outer)) return anchored;
  const r = safe(analyticsHabitableZone, star, earthDistance);
  if (r && Number.isFinite(r.inner) && Number.isFinite(r.outer)) return r;
  if (!star || !(earthDistance > 0)) return null;
  const R = star.radius || 0, T = star.temperature || 0;
  if (!(R > 0) || !(T > 0)) return null;
  const L = Math.pow(R / 12, 2) * Math.pow(T / 5800, 4);
  return { inner: 0.95 * earthDistance * Math.sqrt(L), outer: 1.37 * earthDistance * Math.sqrt(L), luminosityProxy: L };
}

/**
 * The dominant binary pair for Lagrange overlays (H2): the two most massive
 * bodies in the scene. Lab 5's explicit pair (lagrange-a / -b) is returned
 * when present, so the overlay never pairs the central star with the tiny
 * selected Trojan test mass (lagrange-l4) as if they were the binary.
 */
export function dominantBinaryPair(bodies) {
  const list = (Array.isArray(bodies) ? bodies : []).filter(
    (b) => b && b.pos && Number.isFinite(b.mass) && b.mass > 0,
  );
  const byId = new Map(list.map((b) => [String(b.id), b]));
  const explicitA = byId.get('lagrange-a');
  const explicitB = byId.get('lagrange-b');
  if (explicitA && explicitB) return [explicitA, explicitB];
  if (list.length < 2) return null;
  const sorted = list.slice().sort((x, y) => y.mass - x.mass);
  return [sorted[0], sorted[1]];
}

function pickLagrange(primary, secondary, G) {
  const r = safe(analyticsLagrangePoints, primary, secondary, G);
  if (r && r.L1) return r;
  if (!primary || !secondary) return null;
  const p1 = primary.pos || [0, 0, 0], p2 = secondary.pos || [0, 0, 0];
  const dx = p2[0] - p1[0], dy = p2[1] - p1[1], dz = p2[2] - p1[2];
  const d = Math.hypot(dx, dy, dz);
  const m1 = primary.mass || 0, m2 = secondary.mass || 0, M = m1 + m2;
  if (!(d > 1e-9) || !(M > 0)) return { L1: null, L2: null, L3: null, L4: null, L5: null, barycenter: null, separation: 0, massRatio: 0, omega: 0 };
  const u = [dx / d, dy / d, dz / d];
  const bx = p1[0] + u[0] * d * m2 / M, by = p1[1] + u[1] * d * m2 / M, bz = p1[2] + u[2] * d * m2 / M;
  const bary = [bx, by, bz];
  const omega = Math.sqrt(G * M / (d * d * d));

  // L4/L5 in the orbital plane: perpendicular to the separation axis. They
  // exist even for a massless secondary (equilateral geometry, m2 = 0).
  const rel = [p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]];
  let w = [0, 1, 0];
  // Orbit normal from primary/secondary velocities when available.
  if (primary.vel && secondary.vel) {
    const vrel = sub3(secondary.vel, primary.vel);
    const c = cross3(rel, vrel);
    if (len3(c) > 1e-9) w = unitVec(c);
  }
  const p = cross3(w, u);
  // True midpoint (pos1+pos2)/2 = B + u*d*(mu1-mu2)/2 (H3): |L4-pos1| ==
  // |L4-pos2| == d for every mass ratio. B + u*d/2 is only correct for
  // equal masses.
  const mid = [
    (p1[0] + p2[0]) / 2,
    (p1[1] + p2[1]) / 2,
    (p1[2] + p2[2]) / 2,
  ];
  const s3 = Math.sqrt(3) * d / 2;
  const L4 = [mid[0] + p[0] * s3, mid[1] + p[1] * s3, mid[2] + p[2] * s3];
  const L5 = [mid[0] - p[0] * s3, mid[1] - p[1] * s3, mid[2] - p[2] * s3];

  if (m2 <= 0) {
    return {
      L1: null, L2: null, L3: null, L4, L5,
      barycenter: bary, separation: d, massRatio: 0, omega,
    };
  }

  // Local collinear points (barycentre-relative x, along u) via bisection
  // on the effective-potential derivative with the standard CR3BP equation.
  const x1 = -d * m2 / M, x2 = d * m1 / M;
  const k1 = d * d * d * (m1 / M), k2 = d * d * d * (m2 / M);
  const f = (x) => {
    const r1 = Math.abs(x - x1), r2 = Math.abs(x - x2);
    if (r1 < 1e-9 || r2 < 1e-9) return NaN;
    return x - k1 * (x - x1) / (r1 ** 3) - k2 * (x - x2) / (r2 ** 3);
  };
  const bisect = (lo, hi) => {
    let a = lo, b = hi, fa = f(a);
    if (!Number.isFinite(fa)) { a += 1e-6; fa = f(a); }
    if (!Number.isFinite(f(b))) b -= 1e-6;
    for (let i = 0; i < 80 && Math.abs(b - a) > 1e-10 * d; i++) {
      const m = 0.5 * (a + b), fm = f(m);
      if (!Number.isFinite(fm)) break;
      if (fa * fm <= 0) { b = m; } else { a = m; fa = fm; }
    }
    return 0.5 * (a + b);
  };
  const xL1 = bisect(x1, x2);
  const xL2 = bisect(x2, x2 + 2 * d);
  const xL3 = bisect(x1 - 2 * d, x1);
  const fromX = (x) => [bx + u[0] * x, by + u[1] * x, bz + u[2] * x];
  return {
    L1: fromX(xL1), L2: fromX(xL2), L3: fromX(xL3), L4, L5,
    barycenter: bary,
    separation: d,
    massRatio: m2 / M,
    omega,
  };
}

// ---------------------------------------------------------------------------
// Overlay controller
// ---------------------------------------------------------------------------

/**
 * Create the overlay layer bound to a renderer + engine.
 * opts = { dragLaunchEnabled=false, onLaunch=null,
 *   arrowScale={velocity:2.0, acceleration:30, force:30},
 *   potential={nx:65, nz:65, height:30, opacity:0.35},
 *   potentialBounds="system"|"selected", reducedMotion? }.
 *
 * @param {object} renderer renderer.js api
 * @param {object} engine engine.js api
 * @param {HTMLCanvasElement} canvas
 * @param {object} [opts]
 * @returns overlaysApi
 */
export function createOverlays(renderer, engine, canvas, opts = {}) {
  const o = opts || {};
  const reducedMotion = typeof o.reducedMotion === 'boolean'
    ? o.reducedMotion
    : !!(renderer && renderer.reducedMotion);

  // ---- state ----
  let enabled = false;
  let selectedOverride = null; // null = track renderer.selectedId
  let arrowTargets = null;     // null = selected only; array = explicit
  const showArrows = { velocity: true, acceleration: true, force: true };
  let showPotential = false;
  let showKepler = false;
  const showIndicators = { hill: false, roche: false, lagrange: false, habitableZone: false, barycenter: false };
  let habitableReference = null;
  let ghostLaunch = null;      // { pos, vel, testRadius }
  let showGhostArc = false;
  let dragLaunch = !!o.dragLaunchEnabled;
  let ghostPrediction = null;
  let ghostPredDirty = false;
  let ghostLastCompute = -Infinity;
  let shadowTwin = null;
  let tetherBodyId = null;
  let disposed = false;

  const arrowScale = { ...DEFAULT_ARROW_SCALE, ...(o.arrowScale || {}) };
  const potentialOpts = { ...DEFAULT_POTENTIAL, ...(o.potential || {}) };
  const potentialBounds = o.potentialBounds === 'selected' ? 'selected' : 'system';

  let simClock = 0; // local real-clock accumulator for throttling
  let lastPotentialAt = -Infinity;
  let lastIndicatorsAt = -Infinity;
  let potentialSignature = '';
  let indicatorSignature = '';
  let lastKeplerKey = '';

  const group = new THREE.Group();
  group.name = 'physics-overlays';
  group.visible = false;

  if (renderer) {
    if (typeof renderer.registerOverlayGroup === 'function') renderer.registerOverlayGroup(group);
    else if (renderer.scene && typeof renderer.scene.add === 'function') renderer.scene.add(group);
  }

  // ---- shared materials ----
  const matVelocity = new THREE.LineBasicMaterial({ color: dim(COLORS.velocity), transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.NormalBlending });
  const matAccel = new THREE.LineBasicMaterial({ color: dim(COLORS.acceleration), transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.NormalBlending });
  const matForce = new THREE.LineBasicMaterial({ color: dim(COLORS.force), transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.NormalBlending });
  const matArrowMats = [matVelocity, matAccel, matForce];

  // ---------- 4.1 Arrows ----------
  // One LineSegments with a preallocated buffer: shaft + two head strokes
  // per arrow (3 segments = 6 vertices). Reused across frames.
  const ARROW_MAX_SEGMENTS = MAX_ARROW_TARGETS * 3 * 3; // 3 kinds × targets × shaft+2 heads
  const arrowGeo = new THREE.BufferGeometry();
  const arrowPos = new Float32Array(ARROW_MAX_SEGMENTS * 2 * 3);
  const arrowCol = new Float32Array(ARROW_MAX_SEGMENTS * 2 * 3);
  arrowGeo.setAttribute('position', new THREE.BufferAttribute(arrowPos, 3));
  arrowGeo.setAttribute('color', new THREE.BufferAttribute(arrowCol, 3));
  arrowGeo.setDrawRange(0, 0);
  const arrowLines = new THREE.LineSegments(arrowGeo, new THREE.LineBasicMaterial({
    vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.NormalBlending,
  }));
  arrowLines.renderOrder = RENDER_ORDER.arrows;
  arrowLines.frustumCulled = false;
  arrowLines.visible = false;
  group.add(arrowLines);

  const arrowColors = {
    velocity: dim(COLORS.velocity),
    acceleration: dim(COLORS.acceleration),
    force: dim(COLORS.force),
  };
  // Pre-dimmed potential gradient stops, interpolated per vertex in place.
  const potLowDim = dim(COLORS.potentialLow);
  const potMidDim = dim(COLORS.potentialMid);
  const potHighDim = dim(COLORS.potentialHigh);
  const boundDim = dim(COLORS.bound);
  const ghostOutcomeColors = {
    bound: dim(COLORS.bound),
    escape: dim(COLORS.escape),
    impact: dim(COLORS.impact),
    timeout: dim(COLORS.timeout),
    none: dim(COLORS.timeout),
  };

  // Reusable scratch vectors for arrow head construction.
  const _tmpA = new THREE.Vector3();
  const _tmpB = new THREE.Vector3();
  const _tmpC = new THREE.Vector3();

  function writeArrowSegment(segIndex, origin, tip, color) {
    // Arrow head fins lie in the plane perpendicular to the arrow: the head
    // reads from any camera angle and needs no billboarding.
    const ox = origin[0], oy = origin[1], oz = origin[2];
    const tx = tip[0], ty = tip[1], tz = tip[2];
    const dx = tx - ox, dy = ty - oy, dz = tz - oz;
    const dl = Math.hypot(dx, dy, dz);
    if (!(dl > 1e-9)) return segIndex;
    _tmpA.set(dx / dl, dy / dl, dz / dl);
    // Perpendicular in world space: cross(dir, cameraUp) fallback.
    const up = (renderer && renderer.camera && renderer.camera.up) || { x: 0, y: 1, z: 0 };
    _tmpB.set(up.x, up.y, up.z);
    _tmpC.crossVectors(_tmpA, _tmpB);
    if (_tmpC.lengthSq() < 1e-8) _tmpC.set(1, 0, 0);
    _tmpC.normalize();
    const headLen = Math.min(dl * ARROW_HEAD_LEN, dl);
    const headW = headLen * 0.5;
    const bx = tx - (_tmpA.x * headLen), by = ty - (_tmpA.y * headLen), bz = tz - (_tmpA.z * headLen);
    const p1 = [bx + _tmpC.x * headW, by + _tmpC.y * headW, bz + _tmpC.z * headW];
    const p2 = [bx - _tmpC.x * headW, by - _tmpC.y * headW, bz - _tmpC.z * headW];
    const verts = [
      [ox, oy, oz], [tx, ty, tz],
      [tx, ty, tz], p1,
      [tx, ty, tz], p2,
    ];
    const cr = color.r, cg = color.g, cb = color.b;
    for (let v = 0; v < 6; v++) {
      const base = (segIndex * 6 + v) * 3;
      arrowPos[base] = verts[v][0];
      arrowPos[base + 1] = verts[v][1];
      arrowPos[base + 2] = verts[v][2];
      arrowCol[base] = cr; arrowCol[base + 1] = cg; arrowCol[base + 2] = cb;
    }
    return segIndex + 1;
  }

  function updateArrows() {
    if (!enabled) { arrowLines.visible = false; return; }
    const bodies = engineBodies(engine);
    const anyOn = showArrows.velocity || showArrows.acceleration || showArrows.force;
    if (!anyOn || !bodies.length) {
      arrowLines.visible = false;
      arrowGeo.setDrawRange(0, 0);
      return;
    }
    let acc = null;
    try {
      if (engine && typeof engine.getAccelerations === 'function') acc = engine.getAccelerations();
    } catch (_) { acc = null; }
    if (!acc || acc.length < bodies.length * 3) acc = pairwiseAccelerations(bodies, engineG(engine), engineSoftening(engine));

    // Write straight into the preallocated arrow buffers (no per-arrow
    // intermediate objects) to keep the frame allocation-free.
    const targets = resolveArrowTargets(bodies, currentSelectedId(), arrowTargets).slice(0, MAX_ARROW_TARGETS);
    const bodyIndex = new Map();
    for (let i = 0; i < bodies.length; i++) if (bodies[i] && bodies[i].id != null) bodyIndex.set(String(bodies[i].id), i);

    let seg = 0;
    for (const b of targets) {
      if (seg >= ARROW_MAX_SEGMENTS) break;
      if (!b || !b.pos) continue;
      const i = bodyIndex.get(String(b.id));
      if (i == null) continue;
      const px = b.pos[0], py = b.pos[1], pz = b.pos[2];
      const radius = Number.isFinite(b.radius) && b.radius > 0 ? b.radius : 3;
      const mass = Number.isFinite(b.mass) && b.mass > 0 ? b.mass : 1;
      const vel = b.vel || [0, 0, 0];

      if (showArrows.velocity) {
        const vMag = Math.hypot(vel[0], vel[1], vel[2]);
        const vLen = arrowLength(vMag, arrowScale.velocity);
        if (vLen > 0 && vMag > 1e-12) {
          const s = vLen / vMag;
          seg = writeArrowSegment(seg, [px, py, pz], [px + vel[0] * s, py + vel[1] * s, pz + vel[2] * s], arrowColors.velocity);
        }
      }

      const ax = acc[i * 3] || 0, ay = acc[i * 3 + 1] || 0, az = acc[i * 3 + 2] || 0;
      const aMag = Math.hypot(ax, ay, az);
      if (!(aMag > 1e-12)) continue;
      const ux = ax / aMag, uy = ay / aMag, uz = az / aMag;

      if (showArrows.acceleration) {
        const aLen = arrowLength(aMag, arrowScale.acceleration);
        if (aLen > 0) {
          seg = writeArrowSegment(seg, [px, py, pz], [px + ux * aLen, py + uy * aLen, pz + uz * aLen], arrowColors.acceleration);
        }
      }

      if (showArrows.force) {
        const forceLen = arrowLength(aMag * mass, arrowScale.force);
        if (forceLen > 0) {
          // Perpendicular in the orbital plane (XZ) unless nearly vertical.
          let perpX, perpZ;
          if (Math.abs(uy) < 0.9) { perpX = -uz; perpZ = ux; }
          else { perpX = 1; perpZ = 0; }
          const pl = Math.hypot(perpX, perpZ) || 1;
          const off = 1.2 * radius;
          const ox = px + (perpX / pl) * off, oy = py, oz = pz + (perpZ / pl) * off;
          seg = writeArrowSegment(seg, [ox, oy, oz], [ox + ux * forceLen, oy + uy * forceLen, oz + uz * forceLen], arrowColors.force);
        }
      }
    }
    arrowGeo.setDrawRange(0, seg * 2 * 3);
    arrowGeo.attributes.position.needsUpdate = true;
    arrowGeo.attributes.color.needsUpdate = true;
    arrowGeo.computeBoundingSphere?.();
    arrowLines.visible = seg > 0;
  }

  // ---------- 4.2 Potential mesh ----------
  // Single reusable plane; vertices displaced each 4 Hz from potential samples.
  const potentialGroup = new THREE.Group();
  potentialGroup.name = 'overlay-potential';
  potentialGroup.visible = false;
  potentialGroup.renderOrder = RENDER_ORDER.potential;
  group.add(potentialGroup);

  const potentialGeo = new THREE.BufferGeometry();
  const initialVerts = potentialOpts.nx * potentialOpts.nz;
  potentialGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(initialVerts * 3), 3));
  potentialGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(initialVerts * 3), 3));

  const potMat = new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, opacity: potentialOpts.opacity,
    depthWrite: false, blending: THREE.NormalBlending, side: THREE.DoubleSide, wireframe: false,
  });
  const potMesh = new THREE.Mesh(potentialGeo, potMat);
  potMesh.renderOrder = RENDER_ORDER.potential;
  potMesh.frustumCulled = false;
  potentialGroup.add(potMesh);

  const potWireMat = new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, opacity: Math.min(0.5, potentialOpts.opacity * 1.15),
    depthWrite: false, blending: THREE.NormalBlending, side: THREE.DoubleSide, wireframe: true,
  });
  const potWire = new THREE.Mesh(potentialGeo, potWireMat);
  potWire.renderOrder = RENDER_ORDER.potential;
  potWire.frustumCulled = false;
  potentialGroup.add(potWire);

  function rebuildPotentialTopology(nx, nz) {
    // Rebuild only when the grid dimensions change (called at init and when
    // potential config changes); per-frame updates just write attributes.
    const count = nx * nz;
    if (potentialGeo.attributes.position.array.length !== count * 3) {
      potentialGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
      potentialGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    }
    const indices = new Uint32Array((nx - 1) * (nz - 1) * 6);
    let k = 0;
    for (let iz = 0; iz < nz - 1; iz++) {
      for (let ix = 0; ix < nx - 1; ix++) {
        const a = iz * nx + ix;
        const b = a + 1;
        const c = a + nx;
        const d = c + 1;
        indices[k++] = a; indices[k++] = c; indices[k++] = b;
        indices[k++] = b; indices[k++] = c; indices[k++] = d;
      }
    }
    potentialGeo.setIndex(new THREE.BufferAttribute(indices, 1));
  }

  function updatePotential(force = false) {
    if (!enabled || !showPotential) { potentialGroup.visible = false; return; }
    const bodies = engineBodies(engine);
    if (!bodies.length) { potentialGroup.visible = false; return; }
    // Body-id signature: a spawn/delete/merge rebuilds the well immediately
    // instead of waiting out the 4 Hz throttle.
    let signature = potentialBounds === 'selected' && currentSelectedId() != null
      ? `sel:${currentSelectedId()}|` : '';
    for (const b of bodies) signature += `${b && b.id}:`;
    if (!force && signature === potentialSignature && simClock - lastPotentialAt < POTENTIAL_INTERVAL) return;
    potentialSignature = signature;
    lastPotentialAt = simClock;

    // Determine bounds: system extents or selected body neighbourhood.
    let cx = 0, cz = 0, halfX = 300, halfDepth = 300;
    const sel = currentSelectedBody();
    if (potentialBounds === 'selected' && sel) {
      const r = Math.max(60, bodyRadiusOf(sel) * 14);
      cx = sel.pos[0]; cz = sel.pos[2]; halfX = r; halfDepth = r;
    } else {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const b of bodies) {
        if (!b || !b.pos) continue;
        if (b.pos[0] < minX) minX = b.pos[0];
        if (b.pos[0] > maxX) maxX = b.pos[0];
        if (b.pos[2] < minZ) minZ = b.pos[2];
        if (b.pos[2] > maxZ) maxZ = b.pos[2];
      }
      if (Number.isFinite(minX)) {
        cx = (minX + maxX) / 2; cz = (minZ + maxZ) / 2;
        halfX = Math.max(60, (maxX - minX) / 2 + 20);
        halfDepth = Math.max(60, (maxZ - minZ) / 2 + 20);
      }
    }

    const nx = clamp(Math.floor(potentialOpts.nx || DEFAULT_POTENTIAL.nx), 2, 129);
    const nz = clamp(Math.floor(potentialOpts.nz || DEFAULT_POTENTIAL.nz), 2, 129);

    let grid;
    try {
      grid = pickPotentialGrid(bodies, {
        G: engineG(engine), softening: engineSoftening(engine),
        centerX: cx, centerZ: cz, halfX, halfDepth, nx, nz, planeY: 0,
      });
    } catch (_) { potentialGroup.visible = false; return; }
    if (!grid || !grid.values || !grid.values.length) { potentialGroup.visible = false; return; }

    const nxG = grid.nx, nzG = grid.nz;
    const st = potentialGeo.attributes.position.array.length / 3;
    if (st !== nxG * nzG) rebuildPotentialTopology(nxG, nzG);

    const { depth, y } = normalizePotential(grid.values, { height: potentialOpts.height, planeY: grid.planeY });
    const posA = potentialGeo.attributes.position.array;
    const colA = potentialGeo.attributes.color.array;
    const lr = potLowDim.r, lg = potLowDim.g, lb = potLowDim.b;
    const mr = potMidDim.r, mg = potMidDim.g, mb = potMidDim.b;
    const hr = potHighDim.r, hg = potHighDim.g, hb = potHighDim.b;
    for (let iz = 0; iz < nzG; iz++) {
      const z = grid.centerZ - grid.halfDepth + 2 * grid.halfDepth * iz / (nzG - 1);
      for (let ix = 0; ix < nxG; ix++) {
        const i = iz * nxG + ix;
        const x = grid.centerX - grid.halfX + 2 * grid.halfX * ix / (nxG - 1);
        posA[i * 3] = x;
        posA[i * 3 + 1] = y[i];
        posA[i * 3 + 2] = z;
        const t = clamp(depth[i], 0, 1);
        let cr, cg, cb;
        if (t < 0.5) {
          const k = t * 2;
          cr = lr + (mr - lr) * k; cg = lg + (mg - lg) * k; cb = lb + (mb - lb) * k;
        } else {
          const k = (t - 0.5) * 2;
          cr = mr + (hr - mr) * k; cg = mg + (hg - mg) * k; cb = mb + (hb - mb) * k;
        }
        colA[i * 3] = cr; colA[i * 3 + 1] = cg; colA[i * 3 + 2] = cb;
      }
    }
    potentialGeo.attributes.position.needsUpdate = true;
    potentialGeo.attributes.color.needsUpdate = true;
    potentialGeo.computeBoundingSphere?.();
    potentialMatOpacity(potentialOpts.opacity);
    potMat.needsUpdate = true; potWireMat.needsUpdate = true;
    potentialGroup.visible = true;
  }

  function potentialMatOpacity(op) {
    if (Number.isFinite(op)) {
      potMat.opacity = clamp(op, 0.05, 0.6);
      potWireMat.opacity = clamp(op * 1.15, 0.05, 0.5);
    }
  }

  rebuildPotentialTopology(
    clamp(Math.floor(potentialOpts.nx || DEFAULT_POTENTIAL.nx), 2, 129),
    clamp(Math.floor(potentialOpts.nz || DEFAULT_POTENTIAL.nz), 2, 129),
  );

  // ---------- 4.3 Kepler sectors ----------
  const sectorGroup = new THREE.Group();
  sectorGroup.name = 'overlay-kepler';
  sectorGroup.visible = false;
  group.add(sectorGroup);

  const keplerSamples = []; // [{x,y,z}] relative to primary, last 64
  const sectorPositions = new Float32Array(MAX_KEPLER_SAMPLES * 3 * 3); // 3 verts per triangle
  const sectorColors = new Float32Array(MAX_KEPLER_SAMPLES * 3 * 3);
  const sectorGeo = new THREE.BufferGeometry();
  sectorGeo.setAttribute('position', new THREE.BufferAttribute(sectorPositions, 3));
  sectorGeo.setAttribute('color', new THREE.BufferAttribute(sectorColors, 3));
  sectorGeo.setDrawRange(0, 0);
  const sectorMesh = new THREE.Mesh(sectorGeo, new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, opacity: 0.28, depthWrite: false,
    blending: THREE.NormalBlending, side: THREE.DoubleSide,
  }));
  sectorMesh.renderOrder = RENDER_ORDER.sector;
  sectorMesh.frustumCulled = false;
  sectorGroup.add(sectorMesh);

  // Edge lines for the fan (keeps the wedges crisp without bloom).
  const sectorEdgePositions = new Float32Array(MAX_KEPLER_SAMPLES * 2 * 3);
  const sectorEdgeGeo = new THREE.BufferGeometry();
  sectorEdgeGeo.setAttribute('position', new THREE.BufferAttribute(sectorEdgePositions, 3));
  sectorEdgeGeo.setDrawRange(0, 0);
  const sectorEdge = new THREE.LineSegments(sectorEdgeGeo, new THREE.LineBasicMaterial({
    color: dim(COLORS.sectorA), transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.NormalBlending,
  }));
  sectorEdge.renderOrder = RENDER_ORDER.sector + 1;
  sectorEdge.frustumCulled = false;
  sectorGroup.add(sectorEdge);

  const sectorColorA = dim(COLORS.sectorA);
  const sectorColorB = dim(COLORS.sectorB);

  function resetKeplerTracking() {
    keplerSamples.length = 0;
    sectorGeo.setDrawRange(0, 0);
    sectorEdgeGeo.setDrawRange(0, 0);
    sectorGroup.visible = false;
  }

  function updateKepler() {
    if (!enabled || !showKepler) { sectorGroup.visible = false; return; }
    const body = currentSelectedBody();
    const bodies = engineBodies(engine);
    if (!body || !body.pos) { resetKeplerTracking(); return; }
    const primary = pickPrimary(body, bodies);
    if (!primary || !primary.pos || String(primary.id) === String(body.id)) { resetKeplerTracking(); return; }

    const key = `${body.id}|${primary.id}`;
    if (key !== lastKeplerKey) {
      lastKeplerKey = key;
      resetKeplerTracking();
    }

    const rel = [
      body.pos[0] - primary.pos[0],
      body.pos[1] - primary.pos[1],
      body.pos[2] - primary.pos[2],
    ];
    const prev = keplerSamples[keplerSamples.length - 1];
    const step = keplerStep(prev, rel);
    if (step.reset) {
      resetKeplerTracking();
    }
    if (!prev || step.moved) {
      keplerSamples.push(rel);
      if (keplerSamples.length > MAX_KEPLER_SAMPLES) keplerSamples.shift();
    }

    const n = keplerSamples.length;
    if (n < 2) { sectorGroup.visible = false; return; }
    const px = primary.pos[0], py = primary.pos[1], pz = primary.pos[2];
    let vp = 0;
    for (let i = 0; i + 1 < n; i++) {
      const p0 = keplerSamples[i], p1 = keplerSamples[i + 1];
      const c = (i % 2 === 0) ? sectorColorA : sectorColorB;
      // Triangle (primary, p_i, p_{i+1})
      const verts = [
        [px, py, pz], [px + p0[0], py + p0[1], pz + p0[2]], [px + p1[0], py + p1[1], pz + p1[2]],
      ];
      for (let v = 0; v < 3; v++) {
        sectorPositions[vp] = verts[v][0];
        sectorPositions[vp + 1] = verts[v][1];
        sectorPositions[vp + 2] = verts[v][2];
        sectorColors[vp] = c.r; sectorColors[vp + 1] = c.g; sectorColors[vp + 2] = c.b;
        vp += 3;
      }
    }
    const triVerts = (n - 1) * 3;
    sectorGeo.setDrawRange(0, triVerts);
    sectorGeo.attributes.position.needsUpdate = true;
    sectorGeo.attributes.color.needsUpdate = true;
    sectorGeo.computeBoundingSphere?.();

    // Fan edges from primary to each sample.
    let ep = 0;
    for (let i = 0; i < n; i++) {
      const p = keplerSamples[i];
      sectorEdgePositions[ep++] = px; sectorEdgePositions[ep++] = py; sectorEdgePositions[ep++] = pz;
      sectorEdgePositions[ep++] = px + p[0]; sectorEdgePositions[ep++] = py + p[1]; sectorEdgePositions[ep++] = pz + p[2];
    }
    sectorEdgeGeo.setDrawRange(0, n * 2);
    sectorEdgeGeo.attributes.position.needsUpdate = true;
    sectorEdgeGeo.computeBoundingSphere?.();
    sectorGroup.visible = true;
  }

  // ---------- 4.4 Ghost arc + drag-to-launch ----------
  const ghostGroup = new THREE.Group();
  ghostGroup.name = 'overlay-ghost';
  ghostGroup.visible = false;
  group.add(ghostGroup);

  // Dashed ghost trajectory made of line segments (pairs of vertices), same
  // preallocated buffer idea as a THREE.LineSegments so no per-frame allocs.
  const ghostPositions = new Float32Array(MAX_GHOST_SEGMENTS * 3);
  const ghostGeo = new THREE.BufferGeometry();
  ghostGeo.setAttribute('position', new THREE.BufferAttribute(ghostPositions, 3));
  ghostGeo.setDrawRange(0, 0);
  const ghostMat = new THREE.LineBasicMaterial({
    color: dim(COLORS.bound), transparent: true, opacity: 0.85, depthWrite: false,
    blending: THREE.NormalBlending,
  });
  const ghostLine = new THREE.LineSegments(ghostGeo, ghostMat);
  ghostLine.renderOrder = RENDER_ORDER.ghost;
  ghostLine.frustumCulled = false;
  ghostGroup.add(ghostLine);

  // Analytic orbit ellipse for the selected bound body (dashed-friendly
  // polyline) — separate buffer so the drag ghost never clobbers it.
  const ELLIPSE_MAX = 128;
  const ellipsePositions = new Float32Array(ELLIPSE_MAX * 3 * 2);
  const ellipseGeo = new THREE.BufferGeometry();
  ellipseGeo.setAttribute('position', new THREE.BufferAttribute(ellipsePositions, 3));
  ellipseGeo.setDrawRange(0, 0);
  const ellipseMat = new THREE.LineBasicMaterial({
    color: dim(COLORS.bound), transparent: true, opacity: 0.45, depthWrite: false,
    blending: THREE.NormalBlending,
  });
  const ellipseLine = new THREE.LineSegments(ellipseGeo, ellipseMat);
  ellipseLine.renderOrder = RENDER_ORDER.ellipse;
  ellipseLine.frustumCulled = false;
  ghostGroup.add(ellipseLine);

  // Periapsis / apoapsis markers (small diamonds made of two crossed short
  // line segments each, baked into a 1-buffer line segments mesh).
  const markerPositions = new Float32Array(4 * 2 * 3); // periapsis + apoapsis, 2 segs each
  const markerGeo = new THREE.BufferGeometry();
  markerGeo.setAttribute('position', new THREE.BufferAttribute(markerPositions, 3));
  const markerMat = new THREE.LineBasicMaterial({ color: dim(COLORS.marker), transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.NormalBlending });
  const apsisMarkers = new THREE.LineSegments(markerGeo, markerMat);
  apsisMarkers.renderOrder = RENDER_ORDER.markers;
  apsisMarkers.frustumCulled = false;
  apsisMarkers.visible = false;
  ghostGroup.add(apsisMarkers);

  // Drag preview line (world-space 2-point segment from start to cursor).
  const dragPreviewPositions = new Float32Array(2 * 3);
  const dragPreviewGeo = new THREE.BufferGeometry();
  dragPreviewGeo.setAttribute('position', new THREE.BufferAttribute(dragPreviewPositions, 3));
  const dragPreviewMat = new THREE.LineBasicMaterial({ color: dim(COLORS.velocity), transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.NormalBlending });
  const dragPreview = new THREE.Line(dragPreviewGeo, dragPreviewMat);
  dragPreview.renderOrder = RENDER_ORDER.ghost;
  dragPreview.frustumCulled = false;
  dragPreview.visible = false;
  group.add(dragPreview);

  // Track where the ghost prediction was computed for (body positions change
  // with time; throttle recompute to the 60 ms drag gate while dragging and
  // never force-recompute while idle — M4).
  let ghostDrawnOutcome = 'none';

  function ghostSourceBodies(bodies) {
    // M4: cap gravitating sources during interactive prediction. The
    // analytics predictor applies the same top-12 cap for >16 bodies; do
    // it here too so the fallback path and coincident checks stay cheap
    // on 61-body scenes.
    if (!Array.isArray(bodies) || bodies.length <= 16) return bodies;
    return bodies.slice()
      .sort((x, y) => ((y && y.mass) || 0) - ((x && x.mass) || 0))
      .slice(0, 12);
  }

  function computeGhostPrediction(force) {
    if (!ghostLaunch || !ghostLaunch.pos || !ghostLaunch.vel) return null;
    if (!force && ghostPrediction && !ghostPredDirty && (simClock - ghostLastCompute) < GHOST_RECOMPUTE_MIN) return ghostPrediction;
    ghostLastCompute = simClock;
    ghostPredDirty = false;
    const bodies = ghostSourceBodies(engineBodies(engine));
    // A launch point coincident with a live body (e.g. a place-mode drag
    // started on top of a planet, or a test launch from a star's centre)
    // cannot be represented by the real predictor: it registers an instant
    // impact with zero steps. Route those launches through the dominant-
    // body fallback, which classifies by specific energy and still draws a
    // trajectory arc.
    const lp = ghostLaunch.pos;
    const coincident = bodies.some(
      (b) => b && b.pos && b.pos[0] === lp[0] && b.pos[1] === lp[1] && b.pos[2] === lp[2],
    );
    const simBodies = bodies.filter(
      (b) => !(b && b.pos && b.pos[0] === lp[0] && b.pos[1] === lp[1] && b.pos[2] === lp[2]),
    );
    let pred = null;
    if (!coincident) {
      try {
        pred = predictTrajectory({
          bodies,
          launchPos: ghostLaunch.pos.slice(),
          launchVel: ghostLaunch.vel.slice(),
          G: engineG(engine),
          softening: engineSoftening(engine),
          testMass: 0,
          testRadius: ghostLaunch.testRadius || 0,
          maxPoints: MAX_GHOST_POINTS,
        });
      } catch (_) { pred = null; }
      if (!pred || !Array.isArray(pred.points) || pred.points.length < 2 || normalizePredictionPoints(pred.points).length < 2) {
        pred = null;
      }
    }
    if (!pred) {
      // Analytics stub fallback (or coincident launch): dominant-body arc.
      pred = fallbackGhostPrediction(simBodies, ghostLaunch.pos, ghostLaunch.vel);
    }
    ghostPrediction = pred;
    return pred;
  }

  function fallbackGhostPrediction(bodies, launchPos, launchVel) {
    // Simple two-body-ish ballistic sample along velocity; classification
    // uses specific energy vs the dominant body.
    const G = engineG(engine);
    const soft = engineSoftening(engine);
    const dom = resolveDominant(engine);
    const lp = launchPos;
    const simBodies = bodies.filter(
      (b) => !(b && b.pos && b.pos[0] === lp[0] && b.pos[1] === lp[1] && b.pos[2] === lp[2]),
    );
    const pts = [];
    const p = launchPos.slice();
    const v = launchVel.slice();
    let acc = [0, 0, 0];
    if (dom && dom.pos && dom.mass > 0) {
      const dx = dom.pos[0] - p[0], dy = dom.pos[1] - p[1], dz = dom.pos[2] - p[2];
      const r2 = dx * dx + dy * dy + dz * dz + soft * soft;
      const inv = 1 / Math.sqrt(r2);
      const s = G * dom.mass * inv * inv * inv;
      acc = [dx * s, dy * s, dz * s];
    }
    const dt = 0.25;
    for (let i = 0; i < 240; i++) {
      v[0] += acc[0] * dt; v[1] += acc[1] * dt; v[2] += acc[2] * dt;
      p[0] += v[0] * dt; p[1] += v[1] * dt; p[2] += v[2] * dt;
      if (dom && dom.pos) {
        const dx = dom.pos[0] - p[0], dy = dom.pos[1] - p[1], dz = dom.pos[2] - p[2];
        const r2 = dx * dx + dy * dy + dz * dz + soft * soft;
        const inv = 1 / Math.sqrt(r2);
        const s = G * dom.mass * inv * inv * inv;
        acc = [dx * s, dy * s, dz * s];
      }
      pts.push([p[0], p[1], p[2]]);
      const r = dom ? Math.hypot(p[0] - dom.pos[0], p[1] - dom.pos[1], p[2] - dom.pos[2]) : 0;
      if (dom && r > 5000) break;
      if (!simBodies.length) break;
    }
    // Energy classification against dominant body. If the launch point is
    // coincident with the dominant body the specific energy blows up, so
    // classify from a point just outside the dominant body instead.
    let cls = 'bound';
    if (dom && dom.pos) {
      const r0 = Math.hypot(launchPos[0] - dom.pos[0], launchPos[1] - dom.pos[1], launchPos[2] - dom.pos[2]);
      const r = r0 > 1e-6 ? r0 : Math.max((dom.radius || 1) * (dom.type === 'blackhole' ? 3 : 1.5), 1);
      const vrel = Math.hypot(launchVel[0] - (dom.vel?.[0] || 0), launchVel[1] - (dom.vel?.[1] || 0), launchVel[2] - (dom.vel?.[2] || 0));
      const eps = 0.5 * vrel * vrel - (G * dom.mass) / Math.max(1e-6, r);
      if (eps >= 0) cls = 'escape';
    }
    const last = pts[pts.length - 1];
    const elems = dom ? safe(computeOrbitalElements, { pos: launchPos, vel: launchVel, mass: 0 }, dom, G) : null;
    const e = elems || null;
    return {
      classification: cls, analyticClassification: cls,
      points: pts, endPos: last || launchPos.slice(), endVel: v.slice(),
      duration: pts.length * dt, steps: pts.length,
      impactBodyId: null,
      finalElements: e && typeof e === 'object' ? (e.bound === false ? null : e) : null,
      __fallback: true,
    };
  }

  function writeDashedPolyline(points, targetArray, strideBase, dashLen = 2) {
    // Emit alternating on/off segments so the line reads as dashed without
    // LineDashedMaterial's per-vertex distance dependency.
    let vp = strideBase;
    let count = 0;
    const stride = Math.max(1, Math.floor(dashLen) * 2);
    for (let i = 0; i + 1 < points.length; i++) {
      const p0 = points[i], p1 = points[i + 1];
      if ((i % (stride * 2)) < stride) {
        if (vp + 6 > targetArray.length) break;
        targetArray[vp++] = p0[0]; targetArray[vp++] = p0[1]; targetArray[vp++] = p0[2];
        targetArray[vp++] = p1[0]; targetArray[vp++] = p1[1]; targetArray[vp++] = p1[2];
        count++;
      }
    }
    return { next: vp, segments: count };
  }

  function drawGhost() {
    if (!enabled || !ghostLaunch || !showGhostArc) {
      ghostGroup.visible = false;
      ghostLine.visible = false;
      apsisMarkers.visible = false;
      ghostDrawnOutcome = 'none';
      return;
    }
    const pred = ghostPrediction;
    if (!pred || !Array.isArray(pred.points) || pred.points.length < 2) {
      ghostGroup.visible = false;
      ghostLine.visible = false;
      apsisMarkers.visible = false;
      ghostDrawnOutcome = 'none';
      return;
    }
    const outcome = classifyGhostOutcome(pred);
    ghostDrawnOutcome = outcome;
    ghostMat.color.copy(ghostOutcomeColors[outcome] || ghostOutcomeColors.none);
    // Analytics stores flat xyz points; the fallback stores triples.
    const allPts = normalizePredictionPoints(pred.points);
    const stride = Math.max(1, Math.ceil(allPts.length / MAX_GHOST_POINTS));
    const pts = [];
    for (let i = 0; i < allPts.length; i += stride) pts.push(allPts[i]);
    if (pts[pts.length - 1] !== allPts[allPts.length - 1]) pts.push(allPts[allPts.length - 1]);
    const { next, segments } = writeDashedPolyline(pts, ghostPositions, 0, 2);
    ghostGeo.setDrawRange(0, segments * 2);
    ghostGeo.attributes.position.needsUpdate = true;
    ghostGeo.computeBoundingSphere?.();
    ghostLine.visible = segments > 0;

    // Periapsis / apoapsis markers on the predicted path (centre = dominant
    // body position if any, else origin).
    const dom = resolveDominant(engine);
    const center = dom && dom.pos ? dom.pos : [0, 0, 0];
    const aps = findApsides(pred.points, center);
    if (aps) {
      writeMarker(aps.periapsis.point, 0, 2.5);
      writeMarker(aps.apoapsis.point, 1, 2.5);
      apsisMarkers.visible = true;
      markerMat.color.copy(ghostMat.color);
      markerGeo.attributes.position.needsUpdate = true;
      markerGeo.computeBoundingSphere?.();
    } else {
      apsisMarkers.visible = false;
    }
    ghostGroup.visible = true;
  }

  function writeMarker(center, slot, size) {
    // Two crossed segments forming a diamond in world space.
    const c = center;
    const segs = [
      [[c[0] - size, c[1], c[2]], [c[0] + size, c[1], c[2]]],
      [[c[0], c[1] - size, c[2]], [c[0], c[1] + size, c[2]]],
    ];
    // markerPositions holds 4 segments total: slot 0 uses segs 0..1, slot 1
    // uses segs 2..3. Each segment is 2 vertices × 3 floats = 6 floats.
    for (let s = 0; s < 2; s++) {
      const off = (slot * 2 + s) * 6;
      markerPositions[off] = segs[s][0][0]; markerPositions[off + 1] = segs[s][0][1]; markerPositions[off + 2] = segs[s][0][2];
      markerPositions[off + 3] = segs[s][1][0]; markerPositions[off + 4] = segs[s][1][1]; markerPositions[off + 5] = segs[s][1][2];
    }
  }

  function updateAnalyticEllipse() {
    // Only draw when ghost arc is on, no drag prediction exists, and a body
    // is selected with a bound orbit.
    if (!enabled || !showGhostArc || ghostPrediction) {
      ellipseGeo.setDrawRange(0, 0);
      ellipseLine.visible = false;
      return;
    }
    const body = currentSelectedBody();
    const bodies = engineBodies(engine);
    if (!body) { ellipseGeo.setDrawRange(0, 0); ellipseLine.visible = false; return; }
    const primary = pickPrimary(body, bodies);
    if (!primary) { ellipseGeo.setDrawRange(0, 0); ellipseLine.visible = false; return; }
    let flat = safe(orbitalEllipsePoints, body, primary, engineG(engine), ELLIPSE_MAX);
    if (!Array.isArray(flat) || !flat.length) {
      // Fallback: two-body ellipse from local element estimate.
      flat = fallbackEllipsePoints(body, primary, engineG(engine), ELLIPSE_MAX);
    }
    if (!flat || flat.length < 6) { ellipseGeo.setDrawRange(0, 0); ellipseLine.visible = false; return; }
    const n = Math.min(ELLIPSE_MAX, Math.floor(flat.length / 3));
    const pts = [];
    for (let i = 0; i < n; i++) pts.push([flat[i * 3], flat[i * 3 + 1], flat[i * 3 + 2]]);
    pts.push(pts[0]);
    const { segments } = writeDashedPolyline(pts, ellipsePositions, 0, 2);
    ellipseGeo.setDrawRange(0, segments * 2);
    ellipseGeo.attributes.position.needsUpdate = true;
    ellipseGeo.computeBoundingSphere?.();
    ellipseMat.color.copy(boundDim);
    ellipseLine.visible = segments > 0;
    // The ellipse lives in the ghost group: keep it visible even with no
    // drag prediction active.
    if (segments > 0) {
      if (!ghostLaunch) {
        ghostLine.visible = false;
        apsisMarkers.visible = false;
      }
      ghostGroup.visible = true;
    }
  }

  function fallbackEllipsePoints(body, primary, G, segments) {
    if (!body || !primary || !body.pos || !primary.pos) return [];
    const rx = body.pos[0] - primary.pos[0], ry = body.pos[1] - primary.pos[1], rz = body.pos[2] - primary.pos[2];
    const vx = (body.vel?.[0] || 0) - (primary.vel?.[0] || 0);
    const vy = (body.vel?.[1] || 0) - (primary.vel?.[1] || 0);
    const vz = (body.vel?.[2] || 0) - (primary.vel?.[2] || 0);
    const r = Math.hypot(rx, ry, rz);
    if (!(r > 1e-9) || !(primary.mass > 0)) return [];
    const v2 = vx * vx + vy * vy + vz * vz;
    const mu = G * (primary.mass + (body.mass || 0));
    const eps = 0.5 * v2 - mu / r;
    if (!(eps < 0)) return [];
    const a = -mu / (2 * eps);
    const hx = ry * vz - rz * vy, hy = rz * vx - rx * vz, hz = rx * vy - ry * vx;
    const h2 = hx * hx + hy * hy + hz * hz;
    const e2 = Math.max(0, 1 - h2 / (mu * a));
    const e = Math.sqrt(e2);
    if (!(a > 0) || !(e < 1)) return [];
    // Periapsis direction from the eccentricity vector.
    const ex = vy * hz - vz * hy, ey = vz * hx - vx * hz, ez = vx * hy - vy * hx;
    const evx = ex / mu - rx / r, evy = ey / mu - ry / r, evz = ez / mu - rz / r;
    const el = Math.hypot(evx, evy, evz);
    const P = el > 1e-9 ? [evx / el, evy / el, evz / el] : [rx / r, ry / r, rz / r];
    const hl = Math.sqrt(h2) || 1;
    const hhat = [hx / hl, hy / hl, hz / hl];
    const Q = cross3(hhat, P);
    const b = a * Math.sqrt(Math.max(0, 1 - e2));
    // L1: the ellipse centre is offset from the focus (primary) by -P*a*e;
    // anchoring the parametric ellipse AT the primary shifts the whole
    // drawn orbit by a*e along the periapsis axis.
    const cen = [
      primary.pos[0] - P[0] * a * e,
      primary.pos[1] - P[1] * a * e,
      primary.pos[2] - P[2] * a * e,
    ];
    const out = [];
    for (let i = 0; i <= segments; i++) {
      const th = (i / segments) * Math.PI * 2;
      const cx = Math.cos(th) * a, sy = Math.sin(th) * b;
      out.push(
        cen[0] + P[0] * cx + Q[0] * sy,
        cen[1] + P[1] * cx + Q[1] * sy,
        cen[2] + P[2] * cx + Q[2] * sy,
      );
    }
    return out;
  }

  // ---------- 4.5 Indicators ----------
  const indicatorsGroup = new THREE.Group();
  indicatorsGroup.name = 'overlay-indicators';
  indicatorsGroup.visible = false;
  group.add(indicatorsGroup);

  // Hill sphere: wireframe sphere (unit radius, scaled on update).
  const hillMesh = new THREE.Mesh(
    new THREE.SphereGeometry(1, 16, 12),
    new THREE.MeshBasicMaterial({ color: dim(COLORS.hill), transparent: true, opacity: 0.55, depthWrite: false, wireframe: true, blending: THREE.NormalBlending }),
  );
  hillMesh.renderOrder = RENDER_ORDER.markers;
  hillMesh.visible = false;
  indicatorsGroup.add(hillMesh);

  // Roche limit ring: dashed circle in the XZ plane (unit geometry scaled by
  // the limit radius on update).
  const rocheSegments = 64;
  const rochePositions = new Float32Array(rocheSegments * 2 * 3);
  writeDashedRingPositions(rochePositions, rocheSegments);
  const rocheGeo = new THREE.BufferGeometry();
  rocheGeo.setAttribute('position', new THREE.BufferAttribute(rochePositions, 3));
  rocheGeo.setDrawRange(0, Math.floor(rocheSegments / 2) * 2);
  const rocheMesh = new THREE.LineSegments(
    rocheGeo,
    new THREE.LineBasicMaterial({ color: dim(COLORS.roche), transparent: true, opacity: 0.7, depthWrite: false, blending: THREE.NormalBlending }),
  );
  rocheMesh.renderOrder = RENDER_ORDER.markers;
  rocheMesh.frustumCulled = false;
  rocheMesh.visible = false;
  indicatorsGroup.add(rocheMesh);

  // Habitable zone annulus: flat ring in XZ. Preallocated vertex buffer so
  // radius changes at 4 Hz never allocate a new geometry.
  const habitableSegments = 64;
  const habitablePositions = new Float32Array(habitableSegments * 6 * 3);
  const habitableGeo = new THREE.BufferGeometry();
  habitableGeo.setAttribute('position', new THREE.BufferAttribute(habitablePositions, 3));
  habitableGeo.setDrawRange(0, 0);
  const habitableMesh = new THREE.Mesh(
    habitableGeo,
    new THREE.MeshBasicMaterial({ color: dim(COLORS.habitable), transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide, blending: THREE.NormalBlending }),
  );
  habitableMesh.renderOrder = RENDER_ORDER.sector;
  habitableMesh.visible = false;
  indicatorsGroup.add(habitableMesh);

  // Lagrange point markers (7 small spheres: L1..L5, barycentre, tether).
  const lagrangeGroup = new THREE.Group();
  lagrangeGroup.name = 'overlay-lagrange';
  indicatorsGroup.add(lagrangeGroup);
  const LAGRANGE_KEYS = ['L1', 'L2', 'L3', 'L4', 'L5'];
  const lagrangeMeshes = {};
  const lagrangeGeo = new THREE.SphereGeometry(1, 8, 6);
  for (const key of LAGRANGE_KEYS) {
    const col = (key === 'L1' || key === 'L2') ? COLORS.l1l2 : key === 'L3' ? COLORS.l3 : COLORS.l4l5;
    const mat = new THREE.MeshBasicMaterial({ color: dim(col), transparent: true, opacity: 0.9, depthWrite: false, depthTest: false, blending: THREE.NormalBlending });
    const m = new THREE.Mesh(lagrangeGeo, mat);
    m.renderOrder = RENDER_ORDER.markers;
    m.visible = false;
    m.userData.label = key;
    lagrangeMeshes[key] = m;
    lagrangeGroup.add(m);
  }

  // Barycentre crosshair: 3 axis segments.
  const crossPositions = new Float32Array(3 * 2 * 3);
  const crossGeo = new THREE.BufferGeometry();
  crossGeo.setAttribute('position', new THREE.BufferAttribute(crossPositions, 3));
  const crosshair = new THREE.LineSegments(crossGeo, new THREE.LineBasicMaterial({
    color: dim(COLORS.barycenter), transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.NormalBlending,
  }));
  crosshair.renderOrder = RENDER_ORDER.crosshair;
  crosshair.frustumCulled = false;
  crosshair.visible = false;
  indicatorsGroup.add(crosshair);

  // Selected-body tether/divergence (used by 4.6 twin ghosts too).
  const tetherPositions = new Float32Array(2 * 3);
  const tetherGeo = new THREE.BufferGeometry();
  tetherGeo.setAttribute('position', new THREE.BufferAttribute(tetherPositions, 3));
  const tetherLine = new THREE.Line(tetherGeo, new THREE.LineBasicMaterial({
    color: dim(COLORS.tether), transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.NormalBlending,
  }));
  tetherLine.renderOrder = RENDER_ORDER.twinGhost;
  tetherLine.frustumCulled = false;
  tetherLine.visible = false;
  group.add(tetherLine);

  function updateIndicators(force = false) {
    const anyOn = showIndicators.hill || showIndicators.roche || showIndicators.lagrange
      || showIndicators.habitableZone || showIndicators.barycenter;
    if (!enabled || !anyOn) {
      indicatorsGroup.visible = false;
      return;
    }
    // Selection/primary/body-count signature: changes bypass the 4 Hz wait.
    const selNow = currentSelectedBody();
    const bodyListNow = engineBodies(engine);
    const flagSig = `${+!!showIndicators.hill}${+!!showIndicators.roche}${+!!showIndicators.lagrange}${+!!showIndicators.habitableZone}${+!!showIndicators.barycenter}`;
    const sig = `${selNow ? selNow.id : ''}|${bodyListNow.length}|${habitableReference || 0}|${bodyListNow[0] ? bodyListNow[0].id : ''}|${flagSig}`;
    if (!force && sig === indicatorSignature && simClock - lastIndicatorsAt < INDICATORS_INTERVAL) return;
    indicatorSignature = sig;
    lastIndicatorsAt = simClock;

    const bodies = bodyListNow;
    if (!bodies.length) { indicatorsGroup.visible = false; return; }
    const sel = selNow;
    const primary = sel ? pickPrimary(sel, bodies) : null;
    let anyVisible = false;

    // Hill sphere + Roche limit + habitable zone are anchored to the selected
    // body's primary (or to the dominant body when nothing is selected).
    const anchorCentral = primary || resolveDominant(engine);
    const anchorOrbiter = sel && primary ? sel : null;

    // Hill sphere
    if (showIndicators.hill && anchorCentral && anchorOrbiter) {
      const r = pickHill(anchorCentral, anchorOrbiter);
      if (r > 0) {
        hillMesh.position.set(anchorOrbiter.pos[0], anchorOrbiter.pos[1], anchorOrbiter.pos[2]);
        hillMesh.scale.setScalar(r);
        hillMesh.visible = true;
        anyVisible = true;
      } else hillMesh.visible = false;
    } else hillMesh.visible = false;

    // Roche limit
    if (showIndicators.roche && anchorCentral && anchorOrbiter) {
      const r = pickRoche(anchorCentral, anchorOrbiter, 'fluid');
      if (r > 0) {
        rocheMesh.position.set(anchorCentral.pos[0], anchorCentral.pos[1], anchorCentral.pos[2]);
        rocheMesh.scale.set(r, 1, r);
        rocheMesh.visible = true;
        anyVisible = true;
      } else rocheMesh.visible = false;
    } else rocheMesh.visible = false;

    // Habitable zone (only with a caller-supplied reference distance)
    if (showIndicators.habitableZone && habitableReference > 0) {
      // Anchor to the central primary if it is a star, else the selected
      // star, else the dominant body.
      const star = (primary && primary.type === 'star') ? primary
        : ((sel && sel.type === 'star') ? sel : resolveDominant(engine));
      const hz = star ? pickHabitable(star, habitableReference) : null;
      if (hz && hz.outer > hz.inner && hz.inner > 0) {
        const verts = writeAnnulusPositions(habitablePositions, hz.inner, hz.outer, habitableSegments);
        habitableGeo.setDrawRange(0, verts);
        habitableGeo.attributes.position.needsUpdate = true;
        habitableGeo.computeBoundingSphere?.();
        habitableMesh.position.set(star.pos[0], star.pos[1], star.pos[2]);
        habitableMesh.visible = verts > 0;
        anyVisible = anyVisible || verts > 0;
      } else habitableMesh.visible = false;
    } else habitableMesh.visible = false;

    // Lagrange points + binary barycentre (H2): compute for the DOMINANT
    // BINARY pair — the two most massive bodies (or Lab 5's explicit
    // lagrange-a/-b pair) — never for (central star, selected tiny Trojan).
    const binaryPair = dominantBinaryPair(bodies);
    let showLagrange = showIndicators.lagrange && !!binaryPair;
    let lag = null;
    if (showLagrange) {
      lag = pickLagrange(binaryPair[0], binaryPair[1], engineG(engine));
    }
    if (showLagrange && lag) {
      for (const key of LAGRANGE_KEYS) {
        const m = lagrangeMeshes[key];
        const p = lag[key];
        if (p && p.length === 3) {
          m.position.set(p[0], p[1], p[2]);
          m.scale.setScalar(3.2);
          m.visible = true;
          anyVisible = true;
        } else m.visible = false;
      }
    } else {
      for (const key of LAGRANGE_KEYS) lagrangeMeshes[key].visible = false;
    }

    if (showIndicators.barycenter) {
      const bary = lag && lag.barycenter
        ? lag.barycenter
        : (() => {
          const a = safe(analyticsBarycenter, bodies, null);
          if (Array.isArray(a) && a.length === 3) return a;
          let m = 0; const c = [0, 0, 0];
          for (const b of bodies) {
            if (!b || !b.pos || !(b.mass > 0)) continue;
            m += b.mass; c[0] += b.pos[0] * b.mass; c[1] += b.pos[1] * b.mass; c[2] += b.pos[2] * b.mass;
          }
          return m > 0 ? [c[0] / m, c[1] / m, c[2] / m] : null;
        })();
      if (bary) {
        const s = 6;
        const verts = [
          [bary[0] - s, bary[1], bary[2]], [bary[0] + s, bary[1], bary[2]],
          [bary[0], bary[1] - s, bary[2]], [bary[0], bary[1] + s, bary[2]],
          [bary[0], bary[1], bary[2] - s], [bary[0], bary[1], bary[2] + s],
        ];
        for (let i = 0; i < 6; i++) {
          crossPositions[i * 3] = verts[i][0];
          crossPositions[i * 3 + 1] = verts[i][1];
          crossPositions[i * 3 + 2] = verts[i][2];
        }
        crossGeo.attributes.position.needsUpdate = true;
        crossGeo.computeBoundingSphere?.();
        crosshair.visible = true;
        anyVisible = true;
      } else crosshair.visible = false;
    } else crosshair.visible = false;

    indicatorsGroup.visible = anyVisible;
  }

  // ---------- 4.6 Shadow-Twin ghosts + tether ----------
  const twinGroup = new THREE.Group();
  twinGroup.name = 'overlay-twin';
  twinGroup.visible = false;
  group.add(twinGroup);

  // One unit sphere + one shared material for every twin ghost (only the
  // per-body Mesh is allocated, keyed by body id).
  const twinEntries = new Map(); // bodyId -> mesh
  const twinGeoUnit = new THREE.SphereGeometry(1, 10, 8);
  const twinMat = new THREE.MeshBasicMaterial({
    color: dim(COLORS.twinGhost), transparent: true, opacity: 0.55,
    depthWrite: false, wireframe: true, blending: THREE.NormalBlending,
  });

  function clearTwinEntries() {
    for (const [, mesh] of twinEntries) twinGroup.remove(mesh);
    twinEntries.clear();
  }

  function updateTwin(force = false) {
    const twinActive = !!shadowTwin && typeof shadowTwin.engine === 'object' && !!shadowTwin.engine
      && (typeof shadowTwin.isActive !== 'function' || safe(() => shadowTwin.isActive(), true) !== false);
    if (!enabled || !twinActive) {
      twinGroup.visible = false;
      tetherLine.visible = false;
      clearTwinEntries();
      return;
    }
    const liveBodies = engineBodies(engine);
    const twinBodies = engineBodies(shadowTwin.engine);
    const seen = new Set();
    let any = false;
    const liveById = new Map();
    for (const b of liveBodies) if (b && b.id != null) liveById.set(String(b.id), b);

    for (const tb of twinBodies) {
      if (!tb || tb.id == null || !tb.pos) continue;
      seen.add(String(tb.id));
      let mesh = twinEntries.get(String(tb.id));
      if (!mesh) {
        mesh = new THREE.Mesh(twinGeoUnit, twinMat);
        mesh.renderOrder = RENDER_ORDER.twinGhost;
        mesh.frustumCulled = false;
        twinGroup.add(mesh);
        twinEntries.set(String(tb.id), mesh);
      }
      const r = bodyRadiusOf(tb);
      mesh.position.set(tb.pos[0], tb.pos[1], tb.pos[2]);
      mesh.scale.setScalar(r * 1.15);
      mesh.visible = true;
      any = true;
    }
    for (const [id, mesh] of [...twinEntries.entries()]) {
      if (!seen.has(id)) {
        twinGroup.remove(mesh);
        twinEntries.delete(id);
      }
    }
    twinGroup.visible = any;

    // Tether: explicit body or the most-diverged body by default.
    let tetherId = tetherBodyId;
    if (tetherId == null && typeof shadowTwin.divergence === 'function') {
      const div = safe(() => shadowTwin.divergence());
      if (div && Array.isArray(div.perBody) && div.perBody.length) {
        let best = div.perBody[0];
        for (const p of div.perBody) if ((p.dist || 0) > (best.dist || 0)) best = p;
        tetherId = best.id;
      }
    }
    if (tetherId != null) {
      const live = liveById.get(String(tetherId));
      const twinB = twinBodies.find((b) => b && String(b.id) === String(tetherId));
      if (live && live.pos && twinB && twinB.pos) {
        tetherPositions[0] = live.pos[0]; tetherPositions[1] = live.pos[1]; tetherPositions[2] = live.pos[2];
        tetherPositions[3] = twinB.pos[0]; tetherPositions[4] = twinB.pos[1]; tetherPositions[5] = twinB.pos[2];
        tetherGeo.attributes.position.needsUpdate = true;
        tetherGeo.computeBoundingSphere?.();
        tetherLine.visible = true;
      } else tetherLine.visible = false;
    } else tetherLine.visible = false;
    void force;
  }

  // ---------- selection helpers ----------
  function currentSelectedId() {
    if (selectedOverride != null) return selectedOverride;
    if (renderer && renderer.selectedId != null) return renderer.selectedId;
    return null;
  }

  function currentSelectedBody() {
    const id = currentSelectedId();
    if (id == null) return null;
    return engineBodies(engine).find((b) => b && String(b.id) === String(id)) || null;
  }

  // ---------- drag-to-launch ----------
    // M3: a launch drag only EXISTS once the pointer has moved >= 8 px
    // (client pixels). A plain click keeps normal selection semantics:
    // no drag preview, no control suspension, no spawn on release.
    const dragState = {
      active: false, pointerId: null, start: null, pointerDownPrev: null,
      startClient: null, launched: false,
    };

  function pointerToPlane(ev) {
    if (!renderer || typeof renderer.screenToWorldOnPlane !== 'function') return null;
    const p = renderer.screenToWorldOnPlane(ev.clientX, ev.clientY);
    return Array.isArray(p) && p.length >= 3 ? [p[0], p[1], p[2]] : null;
  }

  function onPointerDown(ev) {
    if (!enabled || !dragLaunch || disposed) return;
    if (ev.button !== undefined && ev.button !== 0) return;
    const start = pointerToPlane(ev);
    if (!start) return;
    // Pending gesture only (M3): do NOT preventDefault, suspend controls or
    // capture yet — a plain click must still select a body normally. The
    // drag "activates" (launched=true) on the first move >= 8 px.
    dragState.active = true;
    dragState.launched = false;
    dragState.pointerId = ev.pointerId;
    dragState.start = start;
    dragState.startClient = Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY)
      ? [ev.clientX, ev.clientY] : null;
    dragPreview.visible = false;
  }

  function maybeActivateDrag(ev) {
    if (!dragState.active || dragState.launched) return dragState.launched;
    const s = dragState.startClient;
    if (!s) return false;
    const dx = (ev.clientX || 0) - s[0];
    const dy = (ev.clientY || 0) - s[1];
    if (Math.hypot(dx, dy) < GHOST_DRAG_MIN_PX) return false;
    dragState.launched = true;
    const start = dragState.start;
    if (typeof ev.preventDefault === 'function') ev.preventDefault();
    if (renderer && typeof renderer.setControlsEnabled === 'function') renderer.setControlsEnabled(false);
    if (canvas && typeof canvas.setPointerCapture === 'function' && ev.pointerId != null) {
      try { canvas.setPointerCapture(ev.pointerId); } catch (_) { /* ignore */ }
    }
    dragPreviewPositions[0] = start[0]; dragPreviewPositions[1] = start[1]; dragPreviewPositions[2] = start[2];
    dragPreviewPositions[3] = start[0]; dragPreviewPositions[4] = start[1]; dragPreviewPositions[5] = start[2];
    dragPreviewGeo.attributes.position.needsUpdate = true;
    dragPreview.visible = true;
    ghostLastCompute = -Infinity; // first move recomputes immediately
    return true;
  }

  function dragVelocity(current) {
    const s = dragState.start;
    let vx = current[0] - s[0], vy = current[1] - s[1], vz = current[2] - s[2];
    const sp = Math.hypot(vx, vy, vz);
    const MAX_SPEED = 90;
    if (sp > MAX_SPEED) { const k = MAX_SPEED / sp; vx *= k; vy *= k; vz *= k; }
    return [vx, vy, vz];
  }

  function onPointerMove(ev) {
    if (!dragState.active || (ev.pointerId != null && ev.pointerId !== dragState.pointerId)) return;
    if (!maybeActivateDrag(ev)) return; // still a sub-8px click candidate (M3)
    const cur = pointerToPlane(ev);
    if (!cur) return;
    const vel = dragVelocity(cur);
    const s = dragState.start;
    const tip = [s[0] + vel[0], s[1] + vel[1], s[2] + vel[2]];
    dragPreviewPositions[3] = tip[0]; dragPreviewPositions[4] = tip[1]; dragPreviewPositions[5] = tip[2];
    dragPreviewGeo.attributes.position.needsUpdate = true;
    dragPreviewGeo.computeBoundingSphere?.();
    if (typeof ev.preventDefault === 'function') ev.preventDefault();
    // Live ghost preview while dragging, animation-frame gated at >= 60 ms
    // (M4): at most one recomputation per gate window; the pending launch
    // is picked up by update() (or the next gated move). Under
    // prefers-reduced-motion the trajectory is computed on release.
    if (showGhostArc && !reducedMotion) {
      ghostLaunch = { pos: s.slice(), vel, testRadius: 0 };
      ghostPredDirty = true;
      if (simClock - ghostLastCompute >= GHOST_RECOMPUTE_MIN) {
        computeGhostPrediction(true);
        drawGhost();
        ghostPredDirty = false;
      }
    }
  }

  let evPointer = null;

  function endDrag(cancelled) {
    if (!dragState.active) return;
    const start = dragState.start;
    const wasLaunched = dragState.launched === true;
    dragState.active = false;
    dragState.launched = false;
    dragState.pointerId = null;
    dragState.start = null;
    dragState.startClient = null;
    if (wasLaunched && renderer && typeof renderer.setControlsEnabled === 'function') renderer.setControlsEnabled(true);
    if (wasLaunched && canvas && typeof canvas.releasePointerCapture === 'function') {
      try { canvas.releasePointerCapture(evPointer); } catch (_) { /* ignore */ }
    }
    dragPreview.visible = false;
    // M3: a sub-8px gesture is a click, not a launch — never spawn.
    if (!cancelled && wasLaunched && start && typeof o.onLaunch === 'function') {
      const tip = [dragPreviewPositions[3], dragPreviewPositions[4], dragPreviewPositions[5]];
      const vel = [tip[0] - start[0], tip[1] - start[1], tip[2] - start[2]];
      const sp = Math.hypot(vel[0], vel[1], vel[2]);
      const MAX_SPEED = 90;
      if (sp > MAX_SPEED) { const k = MAX_SPEED / sp; vel[0] *= k; vel[1] *= k; vel[2] *= k; }
      // Keep the ghost arc visible at the release state for the operator.
      ghostLaunch = { pos: start.slice(), vel: vel.slice(), testRadius: 0 };
      ghostPrediction = null;
      ghostPredDirty = true;
      safe(o.onLaunch, start, vel);
    }
    dragPreviewPositions[3] = start ? start[0] : 0;
    dragPreviewPositions[4] = start ? start[1] : 0;
    dragPreviewPositions[5] = start ? start[2] : 0;
  }

  function onPointerUp(ev) {
    if (!dragState.active) return;
    if (ev.pointerId != null && ev.pointerId !== dragState.pointerId) return;
    evPointer = ev.pointerId;
    // A release >= 8 px from pointerdown, with no intervening move hot
    // enough to activate, still counts as a drag (test harnesses and
    // coarse pointers may deliver down+up only).
    maybeActivateDrag(ev);
    const cur = pointerToPlane(ev);
    if (cur) {
      const vel = dragVelocity(cur);
      const s = dragState.start;
      dragPreviewPositions[3] = s[0] + vel[0]; dragPreviewPositions[4] = s[1] + vel[1]; dragPreviewPositions[5] = s[2] + vel[2];
    }
    endDrag(false);
  }

  function onPointerCancel(ev) {
    if (!dragState.active) return;
    evPointer = ev && ev.pointerId;
    endDrag(true);
  }

  function attachCanvasListeners() {
    if (!canvas || typeof canvas.addEventListener !== 'function') return;
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerCancel);
  }
  function detachCanvasListeners() {
    if (!canvas || typeof canvas.removeEventListener !== 'function') return;
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointercancel', onPointerCancel);
  }
  attachCanvasListeners();

  // ---------- frame update ----------
  function update(dtRealSeconds) {
    if (disposed) return;
    const dt = Number.isFinite(dtRealSeconds) ? Math.max(0, dtRealSeconds) : 0;
    simClock += dt;
    if (!enabled) { group.visible = false; return; }
    group.visible = true;

    // Recompute the ghost prediction only when the launch actually changed
    // (drag move / programmatic setGhostLaunch). M4: never force the old
    // 2 Hz recomputation while idle — a settled ghost arc stays put and
    // costs nothing per frame.
    if (ghostLaunch && showGhostArc && (ghostPrediction == null || ghostPredDirty)) {
      computeGhostPrediction(true);
    }

    updateArrows();
    updatePotential();
    updateKepler();
    drawGhost();
    updateAnalyticEllipse();
    updateIndicators();
    updateTwin();
  }

  // ---------- public API ----------
  const api = {
    group,
    update,
    isReducedMotion() { return reducedMotion; },
    setEnabled(b) {
      if (disposed) return;
      const was = enabled;
      enabled = !!b;
      group.visible = enabled;
      if (enabled && !was) {
        // Fresh draw on enable regardless of throttle clocks.
        lastPotentialAt = -Infinity;
        lastIndicatorsAt = -Infinity;
        ghostLastCompute = -Infinity;
      }
      if (!enabled) {
        arrowLines.visible = false;
        potentialGroup.visible = false;
        sectorGroup.visible = false;
        ghostGroup.visible = false;
        indicatorsGroup.visible = false;
        twinGroup.visible = false;
        tetherLine.visible = false;
        sectorGeo.setDrawRange(0, 0);
        arrowGeo.setDrawRange(0, 0);
      }
    },
    isEnabled() { return enabled; },
    setSelectedBody(idOrNull) {
      const next = idOrNull != null && idOrNull !== '' ? idOrNull : null;
      if (next !== selectedOverride) {
        selectedOverride = next;
        lastKeplerKey = '';
        resetKeplerTracking();
      }
    },
    setArrowTargets(idsOrNull) {
      if (Array.isArray(idsOrNull)) arrowTargets = idsOrNull.slice(0, MAX_ARROW_TARGETS);
      else arrowTargets = null;
    },
    setShowArrows(flags = {}) {
      if (flags && typeof flags.velocity === 'boolean') showArrows.velocity = flags.velocity;
      if (flags && typeof flags.acceleration === 'boolean') showArrows.acceleration = flags.acceleration;
      if (flags && typeof flags.force === 'boolean') showArrows.force = flags.force;
    },
    setShowPotential(b) {
      showPotential = !!b;
      if (showPotential) lastPotentialAt = -Infinity;
    },
    setShowKeplerSector(b) {
      showKepler = !!b;
      if (!showKepler) resetKeplerTracking();
    },
    setShowIndicators(flags = {}) {
      for (const k of Object.keys(showIndicators)) {
        if (flags && typeof flags[k] === 'boolean') showIndicators[k] = flags[k];
      }
      lastIndicatorsAt = -Infinity;
    },
    setHabitableReference(distanceOrNull) {
      habitableReference = Number.isFinite(distanceOrNull) && distanceOrNull > 0 ? distanceOrNull : null;
      lastIndicatorsAt = -Infinity;
    },
    setGhostLaunch(pos, vel, testRadius = 0) {
      if (!Array.isArray(pos) || pos.length < 3 || !Array.isArray(vel) || vel.length < 3) {
        ghostLaunch = null;
        ghostPrediction = null;
        return;
      }
      ghostLaunch = {
        pos: [Number(pos[0]) || 0, Number(pos[1]) || 0, Number(pos[2]) || 0],
        vel: [Number(vel[0]) || 0, Number(vel[1]) || 0, Number(vel[2]) || 0],
        testRadius: Number.isFinite(testRadius) ? Math.max(0, testRadius) : 0,
      };
      ghostPrediction = null;
      ghostPredDirty = true;
    },
    clearGhostLaunch() {
      ghostLaunch = null;
      ghostPrediction = null;
      ghostPredDirty = false;
      ghostGroup.visible = false;
    },
    setShowGhostArc(b) {
      showGhostArc = !!b;
      if (!showGhostArc) ghostGroup.visible = false;
    },
    setDragLaunchEnabled(b) {
      dragLaunch = !!b;
      if (!dragLaunch && dragState.active) endDrag(true);
    },
    setShadowTwin(twinOrNull) {
      shadowTwin = twinOrNull && typeof twinOrNull === 'object' ? twinOrNull : null;
      if (!shadowTwin) {
        clearTwinEntries();
        twinGroup.visible = false;
        tetherLine.visible = false;
      }
    },
    setTetherBody(idOrNull) {
      tetherBodyId = idOrNull != null && idOrNull !== '' ? idOrNull : null;
    },
    /** Snapshot of state useful for tests + debugging. */
    getState() {
      return {
        enabled,
        selectedOverride,
        arrowTargets: arrowTargets ? arrowTargets.slice() : null,
        showArrows: { ...showArrows },
        showPotential,
        showKepler,
        showIndicators: { ...showIndicators },
        habitableReference,
        ghostLaunch: ghostLaunch ? { pos: ghostLaunch.pos.slice(), vel: ghostLaunch.vel.slice(), testRadius: ghostLaunch.testRadius } : null,
        showGhostArc,
        dragLaunch,
        hasShadowTwin: !!shadowTwin,
        tetherBodyId,
        ghostOutcome: ghostDrawnOutcome,
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      detachCanvasListeners();
      if (dragState.active) endDrag(true);
      clearTwinEntries();

      // Remove every child and dispose shared geometries/materials.
      const geos = new Set([
        arrowGeo, potentialGeo, sectorGeo, sectorEdgeGeo, ghostGeo, ellipseGeo,
        markerGeo, dragPreviewGeo, hillMesh.geometry, rocheMesh.geometry,
        habitableGeo, lagrangeGeo, crossGeo, tetherGeo, twinGeoUnit,
      ]);
      const mats = new Set([
        matVelocity, matAccel, matForce, arrowLines.material, potMat, potWireMat,
        sectorMesh.material, sectorEdge.material, ghostMat, ellipseMat, markerMat,
        dragPreviewMat, hillMesh.material, rocheMesh.material, habitableMesh.material,
        crosshair.material, tetherLine.material, twinMat,
      ]);
      for (const key of LAGRANGE_KEYS) mats.add(lagrangeMeshes[key].material);
      for (const g of geos) g && g.dispose && g.dispose();
      for (const m of mats) m && m.dispose && m.dispose();
      if (renderer && renderer.scene && typeof renderer.scene.remove === 'function') {
        renderer.scene.remove(group);
      } else if (group.parent && typeof group.parent.remove === 'function') {
        group.parent.remove(group);
      }
      while (group.children.length) group.remove(group.children[0]);
      enabled = false;
      shadowTwin = null;
      twinEntries.clear();
    },
  };

  return api;
}
