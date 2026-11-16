// Physics Lab gravity engine. Pure math: no three.js, no DOM.
// Positions/velocities are plain [x, y, z] arrays in scene units.

export function orbitalSpeed(G, M, r) {
  if (!(r > 0)) return 0;
  return Math.sqrt((G * M) / r);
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
    addBody, removeBody, getBody, clear,
    addDust, clearDust,
    step, computeAccelerations,
    totalEnergy, totalMomentum, centerOfMass,
    onEvent, loadPreset, spawnGalaxy,
  };

  function emit(ev) {
    for (const fn of listeners.slice()) {
      try { fn(ev); } catch (_) { /* listener errors never break physics */ }
    }
  }

  function onEvent(fn) {
    if (typeof fn === 'function') listeners.push(fn);
    return () => {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    };
  }

  function addBody(spec = {}) {
    const type = TYPE_COLORS[spec.type] !== undefined ? spec.type : 'planet';
    const body = {
      id: spec.id !== undefined ? spec.id : nextId++,
      name: spec.name || `${type}-${nextId}`,
      type,
      mass: spec.mass !== undefined ? spec.mass : TYPE_MASS[type],
      radius: spec.radius !== undefined ? spec.radius : TYPE_RADIUS[type],
      pos: vec3(spec.pos),
      vel: vec3(spec.vel),
      color: spec.color !== undefined ? spec.color : TYPE_COLORS[type],
      temperature: spec.temperature !== undefined ? spec.temperature : (TYPE_TEMPS[type] || 280),
      rings: !!spec.rings,
      galaxyCore: !!spec.galaxyCore,
      galaxyRadius: spec.galaxyRadius !== undefined ? spec.galaxyRadius : 0,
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

  function directAccelerations() {
    const bodies = engine.bodies;
    const n = bodies.length;
    const G = engine.G;
    const eps2 = engine.softening * engine.softening;
    for (let i = 0; i < n; i++) {
      const bi = bodies[i];
      let ax = 0, ay = 0, az = 0;
      const xi = bi.pos[0], yi = bi.pos[1], zi = bi.pos[2];
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const bj = bodies[j];
        const dx = bj.pos[0] - xi, dy = bj.pos[1] - yi, dz = bj.pos[2] - zi;
        const r2 = dx * dx + dy * dy + dz * dz + eps2;
        const inv = 1 / Math.sqrt(r2);
        const s = (G * bj.mass) * inv * inv * inv;
        ax += dx * s; ay += dy * s; az += dz * s;
      }
      acc[i * 3] = ax; acc[i * 3 + 1] = ay; acc[i * 3 + 2] = az;
    }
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
          const inv = 1 / Math.sqrt(rr);
          const s = G * node.mass * inv * inv * inv;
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
        const inv = 1 / Math.sqrt(r2);
        const s = G * bj.mass * inv * inv * inv;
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
    emit({ kind, a: survivor, b: other, pos: survivor.pos.slice() });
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
  }

  // ---- diagnostics --------------------------------------------------------

  function totalEnergy() {
    const bodies = engine.bodies;
    const eps2 = engine.softening * engine.softening;
    let e = 0;
    for (const b of bodies) {
      e += 0.5 * b.mass * (b.vel[0] ** 2 + b.vel[1] ** 2 + b.vel[2] ** 2);
    }
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i], b = bodies[j];
        const dx = b.pos[0] - a.pos[0], dy = b.pos[1] - a.pos[1], dz = b.pos[2] - a.pos[2];
        e -= (engine.G * a.mass * b.mass) / Math.sqrt(dx * dx + dy * dy + dz * dz + eps2);
      }
    }
    return e;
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
