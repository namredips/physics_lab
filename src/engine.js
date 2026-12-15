// Physics Lab gravity engine. Pure math: no three.js, no DOM.
// Positions/velocities are plain [x, y, z] arrays in scene units.

export function orbitalSpeed(G, M, r) {
  if (!(r > 0)) return 0;
  return Math.sqrt((G * M) / r);
}

// Canonical preset keys, in PRESETS order. createEngine() exposes a mutable
// copy as engine.presetNames; this frozen module export is read-only.
export const PRESET_NAMES = Object.freeze([
  'solar', 'binary', 'galaxyCollision', 'blackHole', 'threeBody', 'earthMoon', 'cometShower',
]);

/**
 * Direct pairwise accelerations for duck-typed bodies ({ mass, pos }).
 * a_i = sum_j G m_j (r_j - r_i) / (|r_j - r_i|^2 + softening^2)^(3/2)
 * This is the single source of truth for direct gravity: the engine's
 * internal direct path delegates here, so ghost predictors / shadow twins
 * integrate identically to the live engine on small systems.
 *
 * @param {Array<{mass:number, pos:[number,number,number]}>} bodies
 * @param {number} G gravitational constant
 * @param {number} [softening=0] softening length (same units as pos)
 * @returns {Float64Array} accelerations, length 3*bodies.length, body order
 */
export function pairwiseAccelerations(bodies, G, softening = 0) {
  const list = Array.isArray(bodies) ? bodies : [];
  const n = list.length;
  const out = new Float64Array(n * 3);
  const eps2 = softening * softening;
  for (let i = 0; i < n; i++) {
    const bi = list[i];
    let ax = 0, ay = 0, az = 0;
    const xi = bi.pos[0], yi = bi.pos[1], zi = bi.pos[2];
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const bj = list[j];
      const dx = bj.pos[0] - xi, dy = bj.pos[1] - yi, dz = bj.pos[2] - zi;
      const r2 = dx * dx + dy * dy + dz * dz + eps2;
      // Coincident pair with zero softening: no direction exists, so the
      // pair contributes nothing instead of leaking NaN/Infinity.
      if (!(r2 > 0)) continue;
      const inv = 1 / Math.sqrt(r2);
      if (!Number.isFinite(inv)) continue;
      const s = (G * bj.mass) * inv * inv * inv;
      if (!Number.isFinite(s)) continue;
      ax += dx * s; ay += dy * s; az += dz * s;
    }
    out[i * 3] = Number.isFinite(ax) ? ax : 0;
    out[i * 3 + 1] = Number.isFinite(ay) ? ay : 0;
    out[i * 3 + 2] = Number.isFinite(az) ? az : 0;
  }
  return out;
}

/**
 * Deterministic leapfrog (kick-drift-kick) step for a plain body array.
 * Mutates pos/vel in place and returns the same array reference.
 * NO collisions, NO merging, NO simTime bookkeeping — callers pass clones
 * when they must not disturb live state (predictors, shadow twins).
 * Arithmetic matches engine.step() body integration substep-for-substep.
 *
 * @param {Array<{mass:number, pos:number[], vel:number[]}>} bodies cloned bodies
 * @param {number} dt total step; non-positive dt is a no-op
 * @param {{G?:number, softening?:number, substeps?:number}} [opts]
 *        G defaults to 60 (engine default), softening to 0, substeps to 1
 * @returns {Array} the same bodies array, mutated
 */
export function stepBodiesLeapfrog(bodies, dt, opts = {}) {
  if (!Array.isArray(bodies) || !(dt > 0)) return bodies;
  const o = opts || {};
  const G = Number.isFinite(o.G) ? o.G : 60;
  const softening = Number.isFinite(o.softening) ? o.softening : 0;
  const substeps = Math.max(1, Math.floor(Number.isFinite(o.substeps) ? o.substeps : 1) || 1);
  const h = dt / substeps;
  const hh = h / 2;
  for (let s = 0; s < substeps; s++) {
    let acc = pairwiseAccelerations(bodies, G, softening);
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      b.vel[0] += acc[i * 3] * hh; b.vel[1] += acc[i * 3 + 1] * hh; b.vel[2] += acc[i * 3 + 2] * hh;
    }
    for (const b of bodies) {
      b.pos[0] += b.vel[0] * h; b.pos[1] += b.vel[1] * h; b.pos[2] += b.vel[2] * h;
    }
    acc = pairwiseAccelerations(bodies, G, softening);
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      b.vel[0] += acc[i * 3] * hh; b.vel[1] += acc[i * 3 + 1] * hh; b.vel[2] += acc[i * 3 + 2] * hh;
    }
  }
  return bodies;
}

function isFiniteVec3(v) {
  return Array.isArray(v) && v.length >= 3
    && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

// Share-URL safety bounds (H1): payloads crossing these limits are rejected
// by decode/restore validators instead of reaching the integrator.
export const BODY_TYPE_ALLOWLIST = Object.freeze([
  'star', 'planet', 'moon', 'blackhole', 'neutron', 'comet', 'asteroid',
]);

export const VALIDATION_LIMITS = Object.freeze({
  massMax: 1e9,
  radiusMax: 1e4,
  positionMax: 1e6,
  velocityMax: 1e5,
  GMax: 500,
  softeningMax: 20,
  thetaMin: 0.05,
  thetaMax: 2.0,
  timescaleMax: 10,
  simTimeMax: 1e9,
  temperatureMax: 1e7,
});

export function isValidBodyType(type) {
  // Object.hasOwn (not the `in` operator / truthy lookup) so prototype keys
  // such as 'constructor' or '__proto__' are rejected cleanly.
  return typeof type === 'string' && Object.hasOwn(TYPE_COLORS, type);
}

export function boundedVec3(v, maxComponent, opts = {}) {
  const max = Number.isFinite(maxComponent) && maxComponent > 0 ? maxComponent : 1e6;
  const o = opts && typeof opts === 'object' ? opts : {};
  if (!Array.isArray(v) || v.length !== 3) return null;
  if (!(Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]))) return null;
  if (Math.abs(v[0]) > max || Math.abs(v[1]) > max || Math.abs(v[2]) > max) return null;
  if (o.minSeparation !== undefined) {
    const ms = Number(o.minSeparation);
    if (Number.isFinite(ms) && ms > 0 && Math.hypot(v[0], v[1], v[2]) < ms) return null;
  }
  return [v[0], v[1], v[2]];
}

const TYPE_COLORS = {
  star: 0xffb35c,
  planet: 0x2a9d8f,
  moon: 0xcbd5e1,
  blackhole: 0x000000,
  neutron: 0xbfdbfe,
  comet: 0xa5f3fc,
  asteroid: 0x8d6e63,
};

const TYPE_TEMPS = {
  star: 5800,
  planet: 280,
  moon: 220,
  blackhole: 0,
  neutron: 600000,
  comet: 120,
  asteroid: 180,
};

const TYPE_MASS = {
  star: 1000, planet: 3, moon: 0.4, blackhole: 6000,
  neutron: 1400, comet: 0.05, asteroid: 0.05,
};

const TYPE_RADIUS = {
  star: 12, planet: 4, moon: 1.6, blackhole: 9,
  neutron: 2.5, comet: 1.2, asteroid: 1.0,
};

const DUST_CAP = 4000;
const BH_THRESHOLD = 80;

function vec3(v, fallback) {
  if (Array.isArray(v)) return [v[0] || 0, v[1] || 0, v[2] || 0];
  if (v && typeof v === 'object') return [v.x || 0, v.y || 0, v.z || 0];
  return fallback ? fallback.slice() : [0, 0, 0];
}

// Tangential unit vector in the XZ plane for a radial offset [x, y, z].
// For pos (r, 0, 0) this yields (0, 0, -1).
function tangential(dx, dz) {
  const len = Math.hypot(dx, dz) || 1;
  return [dz / len, 0, -dx / len];
}

function rand(a, b) { return a + Math.random() * (b - a); }

export function createEngine() {
  let nextId = 1;
  const listeners = [];
  const stepListeners = [];
  let acc = new Float64Array(0);
  let dustAcc = new Float64Array(0);

  const engine = {
    bodies: [],
    dust: [],
    G: 60,
    softening: 2.0,
    theta: 0.7,
    useBarnesHut: true,
    substeps: 2,
    simTime: 0,
    /** The 7 internal PRESETS keys, in order. Mutable copy; index.html
     *  historically assigned the same value — now set here at creation. */
    presetNames: PRESET_NAMES.slice(),
    addBody, removeBody, getBody, clear,
    addDust, clearDust,
    step, computeAccelerations,
    totalEnergy, totalMomentum, centerOfMass,
    onEvent, loadPreset, spawnGalaxy,
    // ---- learning-foundation hooks (additive, backwards compatible) ----
    onStep, energyBreakdown, getAccelerations,
    snapshotState, restoreState, getDominantBody,
  };

  function emit(ev) {
    for (const fn of listeners.slice()) {
      try { fn(ev); } catch (_) { /* listener errors never break physics */ }
    }
  }

  function emitStep(info) {
    for (const fn of stepListeners.slice()) {
      try { fn(info); } catch (_) { /* listener errors never break physics */ }
    }
  }

  /**
   * Subscribe to successful integrations. fn receives
   * { dt, simTime, substeps } after each step(dt > 0); dt is the total dt
   * passed to step(), simTime the post-step sim clock. Returns an
   * unsubscribe function. Listener errors are swallowed (as in emit()).
   * step() never gates on a paused flag, so the ui Step button (pause +
   * step 30x) still fires this hook on every call.
   */
  function onStep(fn) {
    if (typeof fn === 'function') stepListeners.push(fn);
    return () => {
      const i = stepListeners.indexOf(fn);
      if (i >= 0) stepListeners.splice(i, 1);
    };
  }

  function onEvent(fn) {
    if (typeof fn === 'function') listeners.push(fn);
    return () => {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    };
  }

  function addBody(spec = {}) {
    // TYPE_* lookups must not resolve prototype keys ('constructor',
    // '__proto__', ...): allowlist via Object.hasOwn so hostile share
    // payloads fall back to a plain planet instead of inheriting Object
    // members as mass/radius/color defaults.
    const type = isValidBodyType(spec.type) ? spec.type : 'planet';
    const pos = boundedVec3(spec.pos, VALIDATION_LIMITS.positionMax) || [0, 0, 0];
    const vel = boundedVec3(spec.vel, VALIDATION_LIMITS.velocityMax) || [0, 0, 0];
    const mass = Number.isFinite(spec.mass) && spec.mass > 0 && spec.mass <= VALIDATION_LIMITS.massMax
      ? spec.mass : TYPE_MASS[type];
    const radius = Number.isFinite(spec.radius) && spec.radius > 0 && spec.radius <= VALIDATION_LIMITS.radiusMax
      ? spec.radius : TYPE_RADIUS[type];
    const body = {
      id: spec.id !== undefined ? spec.id : nextId++,
      name: typeof spec.name === 'string' && spec.name ? spec.name : `${type}-${nextId}`,
      type,
      mass,
      radius,
      pos,
      vel,
      color: Number.isFinite(spec.color) && spec.color >= 0 && spec.color <= 0xffffff
        ? spec.color : TYPE_COLORS[type],
      temperature: Number.isFinite(spec.temperature) && spec.temperature >= 0 && spec.temperature <= VALIDATION_LIMITS.temperatureMax
        ? spec.temperature : (TYPE_TEMPS[type] || 280),
      rings: !!spec.rings,
      galaxyCore: !!spec.galaxyCore,
      galaxyRadius: Number.isFinite(spec.galaxyRadius) && spec.galaxyRadius >= 0 && spec.galaxyRadius <= VALIDATION_LIMITS.positionMax
        ? spec.galaxyRadius : 0,
    };
    if (typeof body.id === 'number' && body.id >= nextId) nextId = body.id + 1;
    engine.bodies.push(body);
    return body;
  }

  function getBody(id) {
    return engine.bodies.find((b) => b.id === id);
  }

  function removeBody(id) {
    const i = engine.bodies.findIndex((b) => b.id === id);
    if (i < 0) return false;
    engine.bodies.splice(i, 1);
    return true;
  }

  function clear() {
    engine.bodies.length = 0;
    engine.dust.length = 0;
    engine.simTime = 0;
  }

  function clearDust() { engine.dust.length = 0; }

  function addDust(pos, vel) {
    if (engine.dust.length >= DUST_CAP) return null;
    const p = { pos: vec3(pos), vel: vec3(vel) };
    engine.dust.push(p);
    return p;
  }

  // ---- gravity -----------------------------------------------------------

  // Direct O(n^2) path: delegates to the exported pairwiseAccelerations so
  // analytics/twin code and the live engine share one formula. Writes into
  // the reusable internal buffer `acc` (same values, same order).
  function directAccelerations() {
    const out = pairwiseAccelerations(engine.bodies, engine.G, engine.softening);
    acc.set(out);
  }

  function makeNode(cx, cy, cz, half) {
    return {
      cx, cy, cz, half, mass: 0, mx: 0, my: 0, mz: 0,
      body: -1, children: null,
    };
  }

  function octant(node, p) {
    return (p[0] >= node.cx ? 1 : 0) | (p[1] >= node.cy ? 2 : 0) | (p[2] >= node.cz ? 4 : 0);
  }

  function childNode(node, oct) {
    const h = node.half / 2;
    return makeNode(
      node.cx + (oct & 1 ? h : -h),
      node.cy + (oct & 2 ? h : -h),
      node.cz + (oct & 4 ? h : -h),
      h,
    );
  }

  function insertBody(node, idx, depth) {
    const bodies = engine.bodies;
    const b = bodies[idx];
    node.mass += b.mass;
    node.mx += b.pos[0] * b.mass;
    node.my += b.pos[1] * b.mass;
    node.mz += b.pos[2] * b.mass;
    if (node.children) {
      insertBody(node.children[octant(node, b.pos)], idx, depth + 1);
      return;
    }
    if (node.body === -1 || depth > 40) { node.body = idx; return; }
    // Occupied leaf: subdivide and reinsert both occupants.
    const old = node.body;
    node.body = -1;
    node.children = [];
    for (let o = 0; o < 8; o++) node.children.push(childNode(node, o));
    insertIntoChild(node, old, depth);
    insertBody(node.children[octant(node, b.pos)], idx, depth + 1);
  }

  function insertIntoChild(node, idx, depth) {
    const b = engine.bodies[idx];
    const child = node.children[octant(node, b.pos)];
    child.mass += b.mass;
    child.mx += b.pos[0] * b.mass;
    child.my += b.pos[1] * b.mass;
    child.mz += b.pos[2] * b.mass;
    if (child.body === -1 && !child.children) { child.body = idx; return; }
    // Child already counted this body once above; recurse without double count.
    child.mass -= b.mass;
    child.mx -= b.pos[0] * b.mass;
    child.my -= b.pos[1] * b.mass;
    child.mz -= b.pos[2] * b.mass;
    insertBody(child, idx, depth + 1);
  }

  function barnesHutAccelerations() {
    const bodies = engine.bodies;
    const n = bodies.length;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const b of bodies) {
      if (b.pos[0] < minX) minX = b.pos[0];
      if (b.pos[0] > maxX) maxX = b.pos[0];
      if (b.pos[1] < minY) minY = b.pos[1];
      if (b.pos[1] > maxY) maxY = b.pos[1];
      if (b.pos[2] < minZ) minZ = b.pos[2];
      if (b.pos[2] > maxZ) maxZ = b.pos[2];
    }
    const half = Math.max(maxX - minX, maxY - minY, maxZ - minZ) / 2 + 1;
    const root = makeNode((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2, half);
    for (let i = 0; i < n; i++) insertBody(root, i, 0);

    const G = engine.G;
    const eps2 = engine.softening * engine.softening;
    const theta2 = engine.theta * engine.theta;
    const stack = [];
    for (let i = 0; i < n; i++) {
      const bi = bodies[i];
      const xi = bi.pos[0], yi = bi.pos[1], zi = bi.pos[2];
      let ax = 0, ay = 0, az = 0;
      stack.length = 0;
      stack.push(root);
      while (stack.length) {
        const node = stack.pop();
        if (node.mass === 0 || node.body === i) continue;
        const dx = node.mx / node.mass - xi;
        const dy = node.my / node.mass - yi;
        const dz = node.mz / node.mass - zi;
        const r2 = dx * dx + dy * dy + dz * dz;
        const size = node.half * 2;
        if (!node.children || (size * size) / (r2 + 1e-12) < theta2) {
          const rr = r2 + eps2;
          if (!(rr > 0)) continue; // coincident node with zero softening: no direction
          const inv = 1 / Math.sqrt(rr);
          if (!Number.isFinite(inv)) continue;
          const s = G * node.mass * inv * inv * inv;
          if (!Number.isFinite(s)) continue;
          ax += dx * s; ay += dy * s; az += dz * s;
        } else {
          for (let o = 0; o < 8; o++) stack.push(node.children[o]);
        }
      }
      acc[i * 3] = ax; acc[i * 3 + 1] = ay; acc[i * 3 + 2] = az;
    }
  }

  function computeAccelerations() {
    const n = engine.bodies.length;
    if (acc.length < n * 3) acc = new Float64Array(n * 3);
    if (n === 0) return acc;
    if (engine.useBarnesHut && n > BH_THRESHOLD) barnesHutAccelerations();
    else directAccelerations();
    return acc;
  }

  function computeDustAccelerations() {
    const dust = engine.dust;
    const bodies = engine.bodies;
    if (dustAcc.length < dust.length * 3) dustAcc = new Float64Array(dust.length * 3);
    const G = engine.G;
    const eps2 = engine.softening * engine.softening;
    for (let i = 0; i < dust.length; i++) {
      const p = dust[i];
      let ax = 0, ay = 0, az = 0;
      for (let j = 0; j < bodies.length; j++) {
        const bj = bodies[j];
        const dx = bj.pos[0] - p.pos[0], dy = bj.pos[1] - p.pos[1], dz = bj.pos[2] - p.pos[2];
        const r2 = dx * dx + dy * dy + dz * dz + eps2;
        if (!(r2 > 0)) { dustAcc[i * 3] = 0; dustAcc[i * 3 + 1] = 0; dustAcc[i * 3 + 2] = 0; continue; }
        const inv = 1 / Math.sqrt(r2);
        if (!Number.isFinite(inv)) continue;
        const s = G * bj.mass * inv * inv * inv;
        if (!Number.isFinite(s)) continue;
        ax += dx * s; ay += dy * s; az += dz * s;
      }
      dustAcc[i * 3] = ax; dustAcc[i * 3 + 1] = ay; dustAcc[i * 3 + 2] = az;
    }
    return dustAcc;
  }

  // ---- collisions --------------------------------------------------------

  function absorb(survivor, other, kind) {
    const m1 = survivor.mass, m2 = other.mass, mt = m1 + m2;
    for (let k = 0; k < 3; k++) {
      survivor.pos[k] = (survivor.pos[k] * m1 + other.pos[k] * m2) / mt;
      survivor.vel[k] = (survivor.vel[k] * m1 + other.vel[k] * m2) / mt;
    }
    survivor.temperature = (survivor.temperature * m1 + other.temperature * m2) / mt;
    survivor.mass = mt;
    survivor.radius = Math.cbrt(
      survivor.radius ** 3 + other.radius ** 3,
    );
    if (survivor.type === 'blackhole') {
      // Horizon grows at least with added volume; keep it visibly growing.
      survivor.radius = Math.max(survivor.radius, Math.cbrt(mt) * 0.55);
    }
    survivor.rings = survivor.rings || other.rings;
    removeBody(other.id);
    // Enriched payload (additive): existing `kind`/`a`/`b`/`pos` unchanged;
    // `blackHoleId` is the survivor id for black-hole absorbers else null.
    // This fixes ui.js feast counting with zero ui.js changes.
    emit({
      kind, type: kind,
      a: survivor, b: other,
      survivor, consumed: other,
      absorberId: survivor.id, absorbedId: other.id,
      survivorId: survivor.id, consumerId: survivor.id,
      blackHoleId: survivor.type === 'blackhole' ? survivor.id : null,
      pos: survivor.pos.slice(),
    });
  }

  function handleCollisions() {
    const bodies = engine.bodies;
    let merged = true;
    let guard = 0;
    while (merged && guard++ < 50) {
      merged = false;
      outer:
      for (let i = 0; i < bodies.length; i++) {
        for (let j = i + 1; j < bodies.length; j++) {
          const a = bodies[i], b = bodies[j];
          const dx = b.pos[0] - a.pos[0], dy = b.pos[1] - a.pos[1], dz = b.pos[2] - a.pos[2];
          const d2 = dx * dx + dy * dy + dz * dz;
          const aBH = a.type === 'blackhole', bBH = b.type === 'blackhole';
          if (aBH || bBH) {
            const bh = aBH && bBH ? (a.mass >= b.mass ? a : b) : (aBH ? a : b);
            const other = bh === a ? b : a;
            const reach = bh.radius * 2;
            if (d2 < reach * reach) { absorb(bh, other, 'consume'); merged = true; break outer; }
          }
          const rr = a.radius + b.radius;
          if (d2 < rr * rr) {
            const survivor = a.mass >= b.mass ? a : b;
            absorb(survivor, survivor === a ? b : a, 'merge');
            merged = true; break outer;
          }
        }
      }
    }
    // Dust that crosses a horizon is gone.
    const holes = bodies.filter((b) => b.type === 'blackhole');
    if (holes.length && engine.dust.length) {
      engine.dust = engine.dust.filter((p) => {
        for (const h of holes) {
          const dx = p.pos[0] - h.pos[0], dy = p.pos[1] - h.pos[1], dz = p.pos[2] - h.pos[2];
          const lim = h.radius * 1.15;
          if (dx * dx + dy * dy + dz * dz < lim * lim) return false;
        }
        return true;
      });
    }
  }

  // ---- integration: leapfrog kick-drift-kick ------------------------------

  function step(dt) {
    if (!(dt > 0)) return;
    const subs = Math.max(1, Math.floor(engine.substeps) || 1);
    const h = dt / subs;
    const bodies = engine.bodies;
    for (let s = 0; s < subs; s++) {
      if (!bodies.length && !engine.dust.length) break;
      computeAccelerations();
      computeDustAccelerations();
      const hh = h / 2;
      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i];
        b.vel[0] += acc[i * 3] * hh; b.vel[1] += acc[i * 3 + 1] * hh; b.vel[2] += acc[i * 3 + 2] * hh;
      }
      for (let i = 0; i < engine.dust.length; i++) {
        const p = engine.dust[i];
        p.vel[0] += dustAcc[i * 3] * hh; p.vel[1] += dustAcc[i * 3 + 1] * hh; p.vel[2] += dustAcc[i * 3 + 2] * hh;
      }
      for (const b of bodies) {
        b.pos[0] += b.vel[0] * h; b.pos[1] += b.vel[1] * h; b.pos[2] += b.vel[2] * h;
      }
      for (const p of engine.dust) {
        p.pos[0] += p.vel[0] * h; p.pos[1] += p.vel[1] * h; p.pos[2] += p.vel[2] * h;
      }
      computeAccelerations();
      computeDustAccelerations();
      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i];
        b.vel[0] += acc[i * 3] * hh; b.vel[1] += acc[i * 3 + 1] * hh; b.vel[2] += acc[i * 3 + 2] * hh;
      }
      for (let i = 0; i < engine.dust.length; i++) {
        const p = engine.dust[i];
        p.vel[0] += dustAcc[i * 3] * hh; p.vel[1] += dustAcc[i * 3 + 1] * hh; p.vel[2] += dustAcc[i * 3 + 2] * hh;
      }
      engine.simTime += h;
      handleCollisions();
    }
    emitStep({ dt, simTime: engine.simTime, substeps: subs });
  }

  // ---- diagnostics --------------------------------------------------------

  /**
   * Kinetic/potential/total energy split. totalEnergy() delegates here so
   * telemetry and the headline energy can never diverge.
   * KE = sum 0.5 m v^2; PE = sum_{i<j} -G m_i m_j / sqrt(d2 + softening^2).
   * @returns {{kinetic:number, potential:number, total:number}}
   */
  function energyBreakdown() {
    const bodies = engine.bodies;
    const eps2 = engine.softening * engine.softening;
    let kinetic = 0;
    for (const b of bodies) {
      kinetic += 0.5 * b.mass * (b.vel[0] ** 2 + b.vel[1] ** 2 + b.vel[2] ** 2);
    }
    let potential = 0;
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i], b = bodies[j];
        const dx = b.pos[0] - a.pos[0], dy = b.pos[1] - a.pos[1], dz = b.pos[2] - a.pos[2];
        const denom = Math.sqrt(dx * dx + dy * dy + dz * dz + eps2);
        if (!(denom > 0) || !Number.isFinite(denom)) continue; // coincident pair at zero softening
        potential -= (engine.G * a.mass * b.mass) / denom;
      }
    }
    return { kinetic, potential, total: kinetic + potential };
  }

  function totalEnergy() {
    return energyBreakdown().total;
  }

  /**
   * Copy of the current accelerations (body order, Float64Array(3n)).
   * Computes fresh via computeAccelerations() (Barnes-Hut aware) and
   * returns a .slice() copy — callers may hold it safely, unlike the
   * live internal buffer returned by computeAccelerations().
   */
  function getAccelerations() {
    return computeAccelerations().slice();
  }

  /**
   * Most massive body (the usual dominant primary), or null when empty.
   * Ties resolve to the first body in array order. Read-only helper for
   * overlays/analytics that need a default primary.
   */
  function getDominantBody() {
    let best = null;
    for (const b of engine.bodies) {
      if (!best || b.mass > best.mass) best = b;
    }
    return best;
  }

  /**
   * Immutable deep-clone snapshot of engine state (version 1).
   * Bodies are full clones (pos/vel sliced). Dust clones are included
   * unless opts.includeDust === false; opts.maxDust (default 4000) caps
   * how many dust particles are captured.
   * @returns {{version:1, simTime:number, G:number, softening:number,
   *   theta:number, useBarnesHut:boolean, substeps:number,
   *   bodies:Array, dust?:Array}}
   */
  function snapshotState(opts = {}) {
    const o = opts || {};
    const includeDust = o.includeDust !== false;
    const maxDust = Number.isFinite(o.maxDust) ? Math.max(0, Math.floor(o.maxDust)) : 4000;
    const snap = {
      version: 1,
      simTime: engine.simTime,
      G: engine.G,
      softening: engine.softening,
      theta: engine.theta,
      useBarnesHut: engine.useBarnesHut,
      substeps: engine.substeps,
      bodies: engine.bodies.map((b) => ({
        ...b,
        pos: Array.isArray(b.pos) ? b.pos.slice() : [0, 0, 0],
        vel: Array.isArray(b.vel) ? b.vel.slice() : [0, 0, 0],
      })),
    };
    if (includeDust) {
      snap.dust = engine.dust.slice(0, maxDust).map((p) => ({
        pos: Array.isArray(p.pos) ? p.pos.slice() : [0, 0, 0],
        vel: Array.isArray(p.vel) ? p.vel.slice() : [0, 0, 0],
      }));
    }
    return snap;
  }

  /**
   * Restore a snapshotState() payload. Returns false (no throw, no state
   * change) when snap.version !== 1 or the shape is invalid. On success:
   * restores G/softening/theta/useBarnesHut/substeps/simTime, clears
   * bodies and re-adds clones with explicit ids preserved (nextId advanced
   * past the max numeric id), restores dust only when snap.dust is present
   * (omitted dust leaves live dust untouched). Listeners survive. The
   * input is cloned again so the caller's snapshot stays immutable.
   * @returns {boolean}
   */
  function validateSnapshotBodies(snap) {
    // H1: enforce the same finite, bounded ranges as the share decoder, and
    // reject (when softening is 0) any coincident pair — such a pair has no
    // defined mutual acceleration and would poison the integrator with NaN.
    const softening = Number.isFinite(snap.softening) ? snap.softening : 0;
    for (let i = 0; i < snap.bodies.length; i++) {
      const b = snap.bodies[i];
      if (!b || typeof b !== 'object') return false;
      if (!Number.isFinite(b.mass) || !(b.mass > 0) || b.mass > VALIDATION_LIMITS.massMax) return false;
      if (!Number.isFinite(b.radius) || !(b.radius > 0) || b.radius > VALIDATION_LIMITS.radiusMax) return false;
      if (!boundedVec3(b.pos, VALIDATION_LIMITS.positionMax)) return false;
      if (!boundedVec3(b.vel, VALIDATION_LIMITS.velocityMax)) return false;
      if (b.type !== undefined && !isValidBodyType(b.type)) return false;
      if (b.temperature !== undefined
        && (!Number.isFinite(b.temperature) || b.temperature < 0 || b.temperature > VALIDATION_LIMITS.temperatureMax)) return false;
      if (b.color !== undefined
        && (!Number.isFinite(b.color) || b.color < 0 || b.color > 0xffffff)) return false;
      if (softening === 0) {
        for (let j = i + 1; j < snap.bodies.length; j++) {
          const o = snap.bodies[j];
          if (!o || !isFiniteVec3(o.pos)) continue;
          const dx = o.pos[0] - b.pos[0];
          const dy = o.pos[1] - b.pos[1];
          const dz = o.pos[2] - b.pos[2];
          if (dx * dx + dy * dy + dz * dz < 1e-12) return false;
        }
      }
    }
    return true;
  }

  function restoreState(snap) {
    if (!snap || typeof snap !== 'object' || snap.version !== 1) return false;
    if (!Array.isArray(snap.bodies)) return false;
    if (!Number.isFinite(snap.simTime) || snap.simTime < 0 || snap.simTime > VALIDATION_LIMITS.simTimeMax) return false;
    if (!Number.isFinite(snap.G) || !(snap.G > 0) || snap.G > VALIDATION_LIMITS.GMax) return false;
    if (!Number.isFinite(snap.softening) || snap.softening < 0 || snap.softening > VALIDATION_LIMITS.softeningMax) return false;
    if (!Number.isFinite(snap.theta) || snap.theta < VALIDATION_LIMITS.thetaMin || snap.theta > VALIDATION_LIMITS.thetaMax) return false;
    if (!validateSnapshotBodies(snap)) return false;
    const hasDust = snap.dust !== undefined && snap.dust !== null;
    if (hasDust) {
      if (!Array.isArray(snap.dust)) return false;
      for (const p of snap.dust) {
        if (!p || !boundedVec3(p.pos, VALIDATION_LIMITS.positionMax)
          || !boundedVec3(p.vel, VALIDATION_LIMITS.velocityMax)) return false;
      }
    }
    const bodiesClone = snap.bodies.map((b) => ({
      ...b,
      pos: b.pos.slice(),
      vel: b.vel.slice(),
    }));
    const dustClone = hasDust
      ? snap.dust.map((p) => ({ pos: p.pos.slice(), vel: p.vel.slice() }))
      : null;
    engine.G = snap.G;
    engine.softening = snap.softening;
    engine.theta = snap.theta;
    engine.useBarnesHut = snap.useBarnesHut !== false;
    engine.substeps = Number.isFinite(snap.substeps) && snap.substeps >= 1
      ? Math.floor(snap.substeps) : 1;
    engine.simTime = snap.simTime;
    engine.bodies.length = 0;
    let maxNumericId = 0;
    for (const b of bodiesClone) {
      const body = addBody(b);
      if (typeof body.id === 'number' && body.id > maxNumericId) maxNumericId = body.id;
    }
    if (maxNumericId >= nextId) nextId = maxNumericId + 1;
    if (dustClone) {
      engine.dust.length = 0;
      for (const p of dustClone) engine.dust.push(p);
    }
    return true;
  }

  function totalMomentum() {
    const p = [0, 0, 0];
    for (const b of engine.bodies) {
      p[0] += b.mass * b.vel[0]; p[1] += b.mass * b.vel[1]; p[2] += b.mass * b.vel[2];
    }
    return p;
  }

  function centerOfMass() {
    let m = 0;
    const c = [0, 0, 0];
    for (const b of engine.bodies) {
      m += b.mass;
      c[0] += b.pos[0] * b.mass; c[1] += b.pos[1] * b.mass; c[2] += b.pos[2] * b.mass;
    }
    if (m === 0) return c;
    return [c[0] / m, c[1] / m, c[2] / m];
  }

  // ---- galaxy spawning ------------------------------------------------------

  function rotateTilt(v, tiltX, tiltZ) {
    const cx = Math.cos(tiltX), sx = Math.sin(tiltX);
    const y1 = v[1] * cx - v[2] * sx;
    const z1 = v[1] * sx + v[2] * cx;
    const cz = Math.cos(tiltZ), sz = Math.sin(tiltZ);
    return [v[0] * cz - y1 * sz, v[0] * sz + y1 * cz, z1];
  }

  function spawnGalaxy(cx, cy, cz, opts = {}) {
    const mass = opts.mass !== undefined ? opts.mass : 5000;
    const radius = opts.radius !== undefined ? opts.radius : 180;
    const n = Math.max(0, Math.floor(opts.n !== undefined ? opts.n : 800));
    const tilt = opts.tilt !== undefined ? opts.tilt : 0.6;
    const vel = vec3(opts.vel);
    const center = addBody({
      name: opts.name || 'Galactic Core',
      type: 'blackhole',
      mass,
      radius: Math.max(6, Math.cbrt(mass) * 0.55),
      pos: [cx, cy, cz],
      vel: vel.slice(),
      color: 0x000000,
      temperature: 0,
      galaxyCore: true,
      galaxyRadius: radius,
    });
    const tiltZ = tilt * 0.45;
    for (let i = 0; i < n; i++) {
      if (engine.dust.length >= DUST_CAP) break;
      const r = 16 + radius * Math.pow(Math.random(), 0.65);
      // Two-arm logarithmic spiral: base angle on an arm, twisted by radius,
      // with a small random scatter so the arms read as star streams.
      const arm = (i % 2) * Math.PI;
      const a = arm + 2.4 * Math.log(r / 16) + rand(-0.14, 0.14);
      const local = [Math.cos(a) * r, rand(-1, 1) * radius * 0.025, Math.sin(a) * r];
      const speed = orbitalSpeed(engine.G, mass, r) * rand(0.94, 1.04);
      const localVel = [-Math.sin(a) * speed, 0, Math.cos(a) * speed];
      const rp = rotateTilt(local, tilt, tiltZ);
      const rv = rotateTilt(localVel, tilt, tiltZ);
      addDust(
        [cx + rp[0], cy + rp[1], cz + rp[2]],
        [vel[0] + rv[0], vel[1] + rv[1], vel[2] + rv[2]],
      );
    }
    return center;
  }

  // Circular-orbit body around a center point in the XZ plane.
  function orbiter(centerPos, centerMass, dist, angle, spec, speedFactor = 1, centerVel = [0, 0, 0]) {
    const pos = [
      centerPos[0] + Math.cos(angle) * dist,
      centerPos[1] + (spec._dy || 0),
      centerPos[2] + Math.sin(angle) * dist,
    ];
    const t = tangential(pos[0] - centerPos[0], pos[2] - centerPos[2]);
    const sp = orbitalSpeed(engine.G, centerMass, dist) * speedFactor;
    const { _dy, ...clean } = spec;
    return addBody({
      ...clean,
      pos,
      vel: [centerVel[0] + t[0] * sp, centerVel[1], centerVel[2] + t[2] * sp],
    });
  }

  // Give the central body the counter-velocity that zeros total momentum.
  function settleCenter(central) {
    const p = totalMomentum();
    central.vel[0] -= p[0] / central.mass;
    central.vel[1] -= p[1] / central.mass;
    central.vel[2] -= p[2] / central.mass;
  }

  // ---- presets --------------------------------------------------------------

  function presetSolar() {
    const sun = addBody({
      name: 'Sun', type: 'star', mass: 1000, radius: 14,
      pos: [0, 0, 0], vel: [0, 0, 0], color: 0xffb35c, temperature: 5800,
    });
    const planets = [
      // name, dist, mass, radius, color, temp, rings, start angle
      ['Mercury', 55, 0.5, 1.8, 0xb8a898, 440, false, 0.4],
      ['Venus', 82, 1.8, 3.2, 0xe8c07a, 737, false, 2.1],
      ['Earth', 112, 2.0, 3.3, 0x3b82f6, 288, false, 4.0],
      ['Mars', 145, 1.2, 2.6, 0xc2410c, 210, false, 1.2],
      ['Jupiter', 205, 8.0, 8.5, 0xd6a86a, 165, false, 5.3],
      ['Saturn', 272, 6.5, 7.5, 0xe3cf9e, 134, true, 3.1],
      ['Uranus', 340, 3.5, 5.2, 0x7dd3d8, 76, false, 0.9],
      ['Neptune', 408, 3.8, 5.0, 0x3b6fe0, 72, false, 5.9],
    ];
    for (const [name, dist, mass, radius, color, temperature, rings, ang] of planets) {
      orbiter(sun.pos, sun.mass, dist, ang, {
        name, type: 'planet', mass, radius, color, temperature, rings,
      });
    }
    // Halley's comet: start near aphelion in an inclined plane, slow
    // tangential speed so it falls into a long, thin ellipse.
    const hp = [470, 150, -160];
    const hr = Math.hypot(hp[0], hp[1], hp[2]);
    // Velocity perpendicular to the radius vector: cross(tiltedNormal, pos).
    const hn = [0.35, 1, 0.25];
    let hv = [
      hn[1] * hp[2] - hn[2] * hp[1],
      hn[2] * hp[0] - hn[0] * hp[2],
      hn[0] * hp[1] - hn[1] * hp[0],
    ];
    const hl = Math.hypot(hv[0], hv[1], hv[2]) || 1;
    const hSpeed = orbitalSpeed(engine.G, sun.mass, hr) * 0.38;
    hv = [hv[0] / hl * hSpeed, hv[1] / hl * hSpeed, hv[2] / hl * hSpeed];
    addBody({
      name: 'Halley', type: 'comet', mass: 0.05, radius: 1.2,
      pos: hp, vel: hv, color: 0xa5f3fc, temperature: 110,
    });
    settleCenter(sun);
  }

  function presetBinary() {
    const m1 = 900, m2 = 720, d = 170;
    const mt = m1 + m2;
    const x1 = -(m2 / mt) * d, x2 = (m1 / mt) * d;
    const vRel = orbitalSpeed(engine.G, mt, d);
    const v1 = vRel * (m2 / mt), v2 = vRel * (m1 / mt);
    addBody({
      name: 'Aurelia', type: 'star', mass: m1, radius: 12,
      pos: [x1, 0, 0], vel: [0, 0, -v1], color: 0xfff3d6, temperature: 6400,
    });
    addBody({
      name: 'Borealis', type: 'star', mass: m2, radius: 10,
      pos: [x2, 0, 0], vel: [0, 0, v2], color: 0xffb35c, temperature: 4900,
    });
    orbiter([0, 0, 0], mt, 400, 0.8, {
      name: 'Circumbinary', type: 'planet', mass: 4, radius: 5.5,
      color: 0x2a9d8f, temperature: 260, rings: true,
    });
  }

  function presetGalaxyCollision() {
    spawnGalaxy(-280, 0, -90, {
      name: 'Andromeda Core', mass: 5200, radius: 175, n: 1500,
      tilt: 0.62, vel: [5.2, 0.4, 1.7],
    });
    spawnGalaxy(280, 35, 90, {
      name: 'Triangulum Core', mass: 4600, radius: 160, n: 1500,
      tilt: -0.85, vel: [-5.2, -0.3, -1.7],
    });
  }

  function presetBlackHole() {
    const bh = addBody({
      name: 'Gargantua', type: 'blackhole', mass: 6000, radius: 9,
      pos: [0, 0, 0], vel: [0, 0, 0], color: 0x000000, temperature: 0,
    });
    // Accretion dust ring on near-circular orbits, slightly tilted disk.
    const tilt = 0.28;
    for (let i = 0; i < 1100; i++) {
      const r = rand(28, 115);
      const a = Math.random() * Math.PI * 2;
      const local = [Math.cos(a) * r, rand(-1.5, 1.5), Math.sin(a) * r];
      const speed = orbitalSpeed(engine.G, bh.mass, r) * rand(0.97, 1.02);
      const localVel = [-Math.sin(a) * speed, 0, Math.cos(a) * speed];
      const rp = rotateTilt(local, tilt, 0);
      const rv = rotateTilt(localVel, tilt, 0);
      addDust(rp, rv);
    }
    // Feeders on sub-circular (decaying) orbits.
    orbiter(bh.pos, bh.mass, 175, 0.5, {
      name: 'Feeder I', type: 'planet', mass: 3, radius: 4,
      color: 0x2a9d8f, temperature: 240,
    }, 0.78);
    orbiter(bh.pos, bh.mass, 255, 2.6, {
      name: 'Doomed Star', type: 'star', mass: 700, radius: 10,
      color: 0xffb35c, temperature: 5200,
    }, 0.84);
    orbiter(bh.pos, bh.mass, 345, 4.4, {
      name: 'Feeder II', type: 'planet', mass: 5, radius: 5.5,
      color: 0xd6a86a, temperature: 190,
    }, 0.72);
    settleCenter(bh);
  }

  function presetThreeBody() {
    const m = 800, R = 135;
    const names = ['Alpha', 'Beta', 'Gamma'];
    const colors = [0xfff3d6, 0xffb35c, 0xbfdbfe];
    const temps = [6200, 5100, 8200];
    // Symmetric triangle below the bound circular speed: the trio falls
    // together and interacts chaotically. Small per-star jitter breaks
    // the perfect symmetry so no run repeats.
    const vCirc = orbitalSpeed(engine.G, m * Math.sqrt(3), R);
    for (let i = 0; i < 3; i++) {
      const a = (i * 2 * Math.PI) / 3;
      const pos = [Math.cos(a) * R, rand(-4, 4), Math.sin(a) * R];
      const t = tangential(pos[0], pos[2]);
      const sp = vCirc * rand(0.5, 0.62);
      addBody({
        name: names[i], type: 'star', mass: m, radius: 11,
        pos, color: colors[i], temperature: temps[i],
        vel: [t[0] * sp, rand(-0.4, 0.4), t[2] * sp],
      });
    }
    // Zero the net momentum so the chaos stays centered.
    const p = totalMomentum();
    const mt = m * 3;
    for (const b of engine.bodies) {
      b.vel[0] -= p[0] / mt; b.vel[1] -= p[1] / mt; b.vel[2] -= p[2] / mt;
    }
  }

  function presetEarthMoon() {
    const sun = addBody({
      name: 'Solace', type: 'star', mass: 1000, radius: 13,
      pos: [0, 0, 0], vel: [0, 0, 0], color: 0xffb35c, temperature: 5800,
    });
    const earth = orbiter(sun.pos, sun.mass, 165, 0.7, {
      name: 'Earth', type: 'planet', mass: 4, radius: 4.2,
      color: 0x3b82f6, temperature: 288,
    });
    // Moon sits along Earth's heliocentric radial line (inside the Hill
    // sphere, ~19 units for this Earth) so the shared tangential
    // direction is exactly perpendicular to the Earth-Moon line.
    const moonDist = 9;
    const er = Math.hypot(earth.pos[0], earth.pos[2]) || 1;
    const radial = [earth.pos[0] / er, 0, earth.pos[2] / er];
    const mt2 = tangential(earth.pos[0] - sun.pos[0], earth.pos[2] - sun.pos[2]);
    const moonPos = [
      earth.pos[0] + radial[0] * moonDist,
      earth.pos[1],
      earth.pos[2] + radial[2] * moonDist,
    ];
    // Moon velocity: Earth's heliocentric velocity plus a circular orbit
    // around Earth in the same rotational sense.
    const mSpeed = orbitalSpeed(engine.G, earth.mass, moonDist);
    addBody({
      name: 'Moon', type: 'moon', mass: 0.35, radius: 1.6,
      pos: moonPos, color: 0xcbd5e1, temperature: 220,
      vel: [
        earth.vel[0] + mt2[0] * mSpeed,
        earth.vel[1],
        earth.vel[2] + mt2[2] * mSpeed,
      ],
    });
    orbiter(sun.pos, sun.mass, 265, 3.4, {
      name: 'Theros', type: 'planet', mass: 6, radius: 7,
      color: 0x2a9d8f, temperature: 170, rings: true,
    });
    settleCenter(sun);
  }

  function presetCometShower() {
    const sun = addBody({
      name: 'Helios', type: 'star', mass: 1100, radius: 13,
      pos: [0, 0, 0], vel: [0, 0, 0], color: 0xffb35c, temperature: 5900,
    });
    for (let i = 0; i < 60; i++) {
      const dist = rand(140, 560);
      const ang = Math.random() * Math.PI * 2;
      const incl = rand(-0.55, 0.55);
      const pos = [Math.cos(ang) * dist, Math.sin(incl) * dist * 0.35, Math.sin(ang) * dist];
      const r = Math.hypot(pos[0], pos[1], pos[2]);
      // Orbital-plane normal tilted by incl about the radial direction:
      // velocity = normalize(cross(normal, pos)) * fraction of circular.
      const nrm = [Math.sin(incl) * Math.cos(ang), Math.cos(incl), Math.sin(incl) * Math.sin(ang)];
      let vx = nrm[1] * pos[2] - nrm[2] * pos[1];
      let vy = nrm[2] * pos[0] - nrm[0] * pos[2];
      let vz = nrm[0] * pos[1] - nrm[1] * pos[0];
      const vl = Math.hypot(vx, vy, vz) || 1;
      const sp = orbitalSpeed(engine.G, sun.mass, r) * rand(0.3, 0.92);
      const isComet = i % 2 === 0;
      addBody({
        name: isComet ? `Comet ${i + 1}` : `Shard ${i + 1}`,
        type: isComet ? 'comet' : 'asteroid',
        mass: isComet ? 0.05 : rand(0.02, 0.1),
        radius: isComet ? 1.2 : rand(0.7, 1.4),
        pos,
        vel: [(vx / vl) * sp, (vy / vl) * sp, (vz / vl) * sp],
        temperature: rand(90, 220),
      });
    }
    settleCenter(sun);
  }

  const PRESETS = {
    solar: presetSolar,
    binary: presetBinary,
    galaxyCollision: presetGalaxyCollision,
    blackHole: presetBlackHole,
    threeBody: presetThreeBody,
    earthMoon: presetEarthMoon,
    cometShower: presetCometShower,
  };

  function loadPreset(name) {
    const fn = PRESETS[name];
    if (!fn) {
      throw new Error(
        `Unknown preset: ${name}. Valid presets: ${Object.keys(PRESETS).join(', ')}`,
      );
    }
    clear();
    fn();
    return engine.bodies;
  }

  return engine;
}
