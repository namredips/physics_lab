// Physics Lab — UI layer. Wires every DOM control in the contract to the
// engine (physics, no three import), the renderer (three.js scene) and the
// catalog (real-object data). Renderer/engine calls are feature-detected so
// minor naming differences in sibling modules never throw in the UI.

const $ = (id) => document.getElementById(id);
const on = (el, ev, fn, opt) => { if (el) el.addEventListener(ev, fn, opt); };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const isArr = Array.isArray;
const REDUCED = typeof window !== 'undefined' && window.matchMedia &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const DAYS_PER_SIM_SEC = 10; // display convention: 1 sim-second = 10 days
const STORE_KEY = 'physics-lab-universe';

function toVec(v) {
  if (!v) return null;
  if (isArr(v) && v.length >= 2) {
    const r = [+v[0] || 0, +v[1] || 0, +v[2] || 0];
    return r.every(Number.isFinite) ? r : null;
  }
  if (typeof v === 'object' && 'x' in v) {
    const r = [+v.x || 0, +v.y || 0, +v.z || 0];
    return r.every(Number.isFinite) ? r : null;
  }
  return null;
}
const vsub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vadd = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const vscale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const vlen = (a) => Math.hypot(a[0], a[1], a[2]);
const vcross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function vnorm(a) { const l = vlen(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
const posOf = (b) => toVec(b && (b.pos || b.position)) || [0, 0, 0];
const velOf = (b) => toVec(b && (b.vel || b.velocity)) || [0, 0, 0];

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtNum(v, digits = 2) {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e6 || a < 0.01)) return v.toExponential(2);
  return Number(v.toFixed(digits)).toLocaleString('en-US');
}
function fmtSimTime(t) {
  if (!Number.isFinite(t) || t < 0) t = 0;
  const totalDays = t * DAYS_PER_SIM_SEC;
  const years = Math.floor(totalDays / 365);
  const days = Math.floor(totalDays % 365);
  if (years >= 1000) return `${fmtNum(years, 0)} yr`;
  if (years > 0) return `${years} yr ${days} d`;
  return `${days} d`;
}
function fmtPeriod(simSeconds) {
  if (!Number.isFinite(simSeconds) || simSeconds <= 0) return '—';
  const days = simSeconds * DAYS_PER_SIM_SEC;
  if (days >= 730) return `${fmtNum(days / 365, 2)} yr`;
  return `${fmtNum(days, 0)} d`;
}
function prettify(name) {
  return String(name).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

let toastTimer = null;
export function showToast(msg, ms = 2800) {
  const el = $('toast');
  if (!el) return;
  el.textContent = String(msg);
  el.classList.add('show');
  el.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.remove('show'); }, ms);
}

const TYPE_DEFAULTS = {
  star:      { label: 'Star',          mass: 1000, radius: 12,  temperature: 5800,   color: 0xffb35c, hint: 'Fusion engine, lights the scene' },
  planet:    { label: 'Planet',        mass: 3,    radius: 4.5, temperature: 288,    color: 0x2a9d8f, hint: 'Rocky or gas giant world' },
  moon:      { label: 'Moon',          mass: 0.4,  radius: 1.6, temperature: 220,    color: 0xcbd5e1, hint: 'Small companion body' },
  blackhole: { label: 'Black Hole',    mass: 6000, radius: 9,   temperature: 0,      color: 0x000000, hint: 'Accretion disk and polar jets' },
  neutron:   { label: 'Neutron Star',  mass: 1500, radius: 2.2, temperature: 600000, color: 0xbfdbfe, hint: 'Pulsar beams, extreme gravity' },
  comet:     { label: 'Comet',         mass: 0.05, radius: 1.2, temperature: 120,    color: 0xa5f3fc, hint: 'Icy body with twin tails' },
  asteroid:  { label: 'Asteroid Swarm', mass: 0.08, radius: 1.0, temperature: 180,   color: 0x8d6e63, hint: 'Spawns a loose rock cluster', swarm: 24 },
};
const TYPE_ORDER = ['star', 'planet', 'moon', 'blackhole', 'neutron', 'comet', 'asteroid'];
export function initUI(engine, renderer, catalog) {
  // Accept either initUI(engine, renderer, catalog) or initUI(ctx).
  if (engine && typeof engine === 'object' && !renderer &&
      ('engine' in engine || 'renderer' in engine)) {
    catalog = engine.catalog; renderer = engine.renderer; engine = engine.engine;
  }
  engine = engine || {}; renderer = renderer || {}; catalog = catalog || {};

  const canvas = $('scene') || renderer.canvas || renderer.domElement || null;
  const catObjects = isArr(catalog) ? catalog :
    (catalog.objects || catalog.entries || catalog.items || catalog.list || []);
  const catGallery = catalog.gallery || catalog.images || [];
  const catFacts = catalog.facts || catalog.funFacts || [];

  const state = {
    selectedType: 'planet', placeMode: false, drag: null,
    selectedId: null, followId: null, running: true, timescale: 1,
    accumTime: 0, tourToken: 0, activeTour: null, idSeq: 1,
  };

  /* ---------------- engine adapters ---------------- */
  function bodies() {
    try {
      if (isArr(engine.bodies)) return engine.bodies;
      if (typeof engine.getBodies === 'function') return engine.getBodies() || [];
      if (isArr(engine.bodyList)) return engine.bodyList;
    } catch (e) { /* fall through */ }
    return [];
  }
  function bodyById(id) {
    if (id == null) return null;
    return bodies().find((b) => b && (b.id === id || String(b.id) === String(id))) || null;
  }
  function selectedBody() { return bodyById(state.selectedId); }
  function engineG() {
    const g = engine.G != null ? engine.G : engine.gravitationalConstant;
    return Number.isFinite(g) && g > 0 ? g : 60;
  }
  function setEngineNum(names, v) {
    for (const n of names) {
      try { engine[n] = v; return; } catch (e) { /* read-only prop */ }
    }
  }
  function getEngineNum(names, dflt) {
    for (const n of names) if (Number.isFinite(engine[n])) return engine[n];
    return dflt;
  }
  function addBody(spec) {
    if (spec.id == null) spec.id = `ui-${Date.now()}-${state.idSeq++}`;
    let made = null;
    for (const m of ['addBody', 'spawn', 'add', 'createBody']) {
      if (typeof engine[m] === 'function') {
        try { made = engine[m](spec); break; } catch (e) { /* try next */ }
      }
    }
    if (!made && !bodyById(spec.id) && isArr(engine.bodies)) {
      try { engine.bodies.push(spec); } catch (e) { /* ignore */ }
    }
    return bodyById(spec.id) || made || spec;
  }
  function removeBody(body) {
    if (!body) return;
    for (const m of ['removeBody', 'remove', 'deleteBody', 'destroyBody']) {
      if (typeof engine[m] === 'function') {
        try { engine[m](body.id); } catch (e) { try { engine[m](body); } catch (e2) { /* next */ } }
        if (!bodyById(body.id)) return;
      }
    }
    const arr = bodies();
    const i = arr.indexOf(body);
    if (i >= 0) arr.splice(i, 1);
  }
  function mostMassive(exclude) {
    let best = null;
    for (const b of bodies()) {
      if (!b || b === exclude || (exclude && b.id === exclude.id)) continue;
      if (!best || (b.mass || 0) > (best.mass || 0)) best = b;
    }
    return best;
  }
  function simTime() {
    const t = engine.time != null ? engine.time :
      (engine.simTime != null ? engine.simTime : engine.elapsed);
    return Number.isFinite(t) ? t : state.accumTime;
  }
  function totalEnergy() {
    for (const m of ['totalEnergy', 'getTotalEnergy', 'computeTotalEnergy', 'energy']) {
      try {
        const v = typeof engine[m] === 'function' ? engine[m]() : engine[m];
        if (Number.isFinite(v)) return v;
      } catch (e) { /* compute below */ }
    }
    const bs = bodies(); const G = engineG();
    let e = 0;
    for (const b of bs) { const v = velOf(b); e += 0.5 * (b.mass || 0) * (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]); }
    const heavy = [...bs].sort((x, y) => (y.mass || 0) - (x.mass || 0)).slice(0, bs.length > 400 ? 24 : bs.length);
    for (let i = 0; i < bs.length; i++) {
      for (const h of heavy) {
        if (h === bs[i]) continue;
        const d = Math.max(1, vlen(vsub(posOf(bs[i]), posOf(h))));
        e -= 0.5 * G * (bs[i].mass || 0) * (h.mass || 0) / d * (heavy.length === bs.length ? 1 : 2);
      }
    }
    return e;
  }
  function stepOnce() {
    // Advance half a sim-second in fixed substeps so one Step visibly moves the universe.
    for (const m of ['step', 'update', 'tick', 'advance']) {
      if (typeof engine[m] === 'function') {
        try { for (let i = 0; i < 30; i++) engine[m](1 / 60); } catch (e) { /* ignore */ }
        return;
      }
    }
  }
  /* ---------------- renderer adapters ---------------- */
  function callRenderer(names, argSets) {
    for (const n of names) {
      if (typeof renderer[n] !== 'function') continue;
      for (const args of argSets) {
        try { return { ok: true, val: renderer[n](...args) }; } catch (e) { /* try next form */ }
      }
    }
    return { ok: false, val: undefined };
  }
  function setRendererFlag(methods, props, v) {
    const r = callRenderer(methods, [[v]]);
    if (r.ok) return;
    for (const p of props) { try { renderer[p] = v; return; } catch (e) { /* next */ } }
  }
  let worldCombo = -1;
  function screenToWorld(cx, cy) {
    if (!canvas || !canvas.getBoundingClientRect) return null;
    const rect = canvas.getBoundingClientRect();
    const lx = cx - rect.left, ly = cy - rect.top;
    const ndcX = rect.width ? (lx / rect.width) * 2 - 1 : 0;
    const ndcY = rect.height ? -((ly / rect.height) * 2 - 1) : 0;
    const combos = [[cx, cy], [lx, ly], [ndcX, ndcY], [{ clientX: cx, clientY: cy }], [cx, cy, 0]];
    const names = ['screenToWorldOnPlane', 'screenToWorld', 'unprojectToPlane', 'groundPoint'];
    const order = worldCombo >= 0 ? [worldCombo, ...combos.keys()] : [...combos.keys()];
    for (const n of names) {
      if (typeof renderer[n] !== 'function') continue;
      for (const ci of order) {
        try {
          const v = toVec(renderer[n](...combos[ci]));
          if (v) { worldCombo = ci; return v; }
        } catch (e) { /* next combo */ }
      }
    }
    return null;
  }
  function pickBodyAt(cx, cy) {
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const lx = cx - rect.left, ly = cy - rect.top;
    const ndcX = rect.width ? (lx / rect.width) * 2 - 1 : 0;
    const ndcY = rect.height ? -((ly / rect.height) * 2 - 1) : 0;
    const r = callRenderer(['pick', 'pickBody', 'raycastBody', 'bodyAt'],
      [[cx, cy], [lx, ly], [ndcX, ndcY], [{ clientX: cx, clientY: cy }]]);
    if (!r.ok || r.val == null) return null;
    const v = r.val;
    if (typeof v === 'object') {
      if (v.body) return resolveBody(v.body);
      if (v.object && v.object.userData && v.object.userData.bodyId != null) return bodyById(v.object.userData.bodyId);
      return resolveBody(v);
    }
    return bodyById(v);
  }
  function resolveBody(v) {
    if (!v || typeof v !== 'object') return bodyById(v);
    if (v.id != null) return bodyById(v.id) || (v.pos || v.position ? v : null);
    return v.pos || v.position ? v : null;
  }
  function setGhost(pos, vel) {
    if (pos == null) {
      callRenderer(['clearGhost', 'hideGhost', 'setGhost'], [[null], []]);
      return;
    }
    callRenderer(['setGhost', 'showGhost', 'setPlacementGhost'],
      [[pos, vel || null], [{ pos, vel: vel || null }], [pos]]);
  }
  function setControlsEnabled(v) {
    const r = callRenderer(['setControlsEnabled', 'setOrbitEnabled'], [[v]]);
    if (r.ok) return;
    const c = renderer.controls || renderer.orbitControls;
    if (c) { try { c.enabled = v; } catch (e) { /* ignore */ } }
  }
  function cameraTarget() {
    const r = callRenderer(['getTarget', 'getCameraTarget', 'cameraTarget'], [[]]);
    const v = toVec(r.val) || toVec(renderer.target) ||
      toVec(renderer.controls && renderer.controls.target) ||
      toVec(renderer.orbitControls && renderer.orbitControls.target);
    return v || [0, 0, 0];
  }
  function cameraPos() {
    const r = callRenderer(['getCameraPosition', 'getCameraPos'], [[]]);
    return toVec(r.val) || toVec(renderer.camera && renderer.camera.position) || [0, 180, 420];
  }
  function flyTo(pos, target, dur = 2.4) {
    const d = REDUCED ? Math.min(dur, 0.7) : dur;
    const f = renderer.flyTo || renderer.flyCameraTo || renderer.moveCameraTo || renderer.tweenCamera;
    if (typeof f === 'function') {
      const sets = f.length <= 1
        ? [[{ position: pos, target, duration: d }], [{ pos, target, duration: d }], [pos, target, d]]
        : [[pos, target, d], [pos, target], [{ position: pos, target, duration: d }]];
      for (const s of sets) { try { f.call(renderer, ...s); return; } catch (e) { /* next */ } }
    }
    // Direct fallback: move the three camera + controls if exposed.
    try {
      if (renderer.camera && renderer.camera.position) renderer.camera.position.set(pos[0], pos[1], pos[2]);
      const c = renderer.controls || renderer.orbitControls;
      if (c && c.target) c.target.set(target[0], target[1], target[2]);
      if (c && typeof c.update === 'function') c.update();
    } catch (e) { /* ignore */ }
  }
  function focusBody(body) {
    if (!body) return;
    const r = callRenderer(['focusOn', 'focusBody', 'focus'], [[body], [body.id]]);
    if (r.ok) return;
    const p = posOf(body);
    const dir = vnorm(vsub(cameraPos(), p).some((x) => x !== 0) ? vsub(cameraPos(), p) : [0.4, 0.35, 1]);
    const dist = clamp(Math.max((body.radius || 3) * 11, (body.galaxyRadius || 0) * 1.5), 28, 1600);
    flyTo(vadd(p, vscale(dir, dist)), p, 2.0);
  }
  function setFollow(body) {
    state.followId = body ? body.id : null;
    const r = callRenderer(['setFollow', 'followBody', 'follow'],
      body ? [[body], [body.id], [body, true]] : [[null], [false], []]);
    if (!r.ok) setRendererFlag([], ['followTarget', 'following', 'followBody'], body || null);
    syncFollowBtn();
  }
  function setSelectedVis(body) {
    callRenderer(['setSelected', 'select', 'setSelection', 'highlight'],
      body ? [[body], [body.id]] : [[null], []]);
  }
  /* ---------------- type cards + spawn ---------------- */
  const elName = $('in-name'), elMass = $('in-mass'), elRadius = $('in-radius'), elTemp = $('in-temp');
  function readNum(el, dflt) {
    const v = el ? parseFloat(el.value) : NaN;
    return Number.isFinite(v) ? v : dflt;
  }
  function autoName(type) {
    const label = (TYPE_DEFAULTS[type] || {}).label || prettify(type);
    const n = bodies().filter((b) => b && b.type === type).length + 1;
    return `${label} ${n}`;
  }
  function selectType(type, fill = true) {
    if (!TYPE_DEFAULTS[type]) return;
    state.selectedType = type;
    const d = TYPE_DEFAULTS[type];
    if (fill) {
      if (elMass) elMass.value = d.mass;
      if (elRadius) elRadius.value = d.radius;
      if (elTemp) elTemp.value = d.temperature;
    }
    const wrap = $('type-cards');
    if (wrap) wrap.querySelectorAll('.type-card').forEach((c) => {
      const onCard = c.dataset.type === type;
      c.classList.toggle('active', onCard);
      c.setAttribute('aria-pressed', onCard ? 'true' : 'false');
    });
  }
  function buildTypeCards() {
    const wrap = $('type-cards');
    if (!wrap || wrap.querySelector('.type-card')) { selectType(state.selectedType, false); return; }
    wrap.innerHTML = TYPE_ORDER.map((t) => {
      const d = TYPE_DEFAULTS[t];
      const hex = '#' + d.color.toString(16).padStart(6, '0');
      return `<button type="button" class="type-card" data-type="${t}" aria-pressed="false">
        <span class="dot" style="background:${hex}"></span>
        <span class="tc-main"><span class="tc-name">${esc(d.label)}</span>
        <span class="tc-hint">${esc(d.hint)}</span></span></button>`;
    }).join('');
    wrap.querySelectorAll('.type-card').forEach((c) =>
      on(c, 'click', () => selectType(c.dataset.type)));
    selectType(state.selectedType, true);
  }
  function circularVel(pos, primary) {
    if (!primary) return [0, 0, 0];
    const r = vsub(pos, posOf(primary));
    const dist = vlen(r);
    if (dist < 1) return [...velOf(primary)];
    const speed = Math.sqrt((engineG() * (primary.mass || 0)) / dist);
    let tangent = vcross([0, 1, 0], r);
    if (vlen(tangent) < 1e-6) tangent = vcross([1, 0, 0], r);
    return vadd(velOf(primary), vscale(vnorm(tangent), speed));
  }
  function spawnFromUI(pos, vel) {
    const type = state.selectedType;
    const d = TYPE_DEFAULTS[type];
    const base = {
      type, mass: Math.max(0.001, readNum(elMass, d.mass)),
      radius: clamp(readNum(elRadius, d.radius), 0.2, 200),
      temperature: readNum(elTemp, d.temperature),
      color: d.color, rings: false,
    };
    const typedName = elName && elName.value ? elName.value.trim() : '';
    if (d.swarm) {
      let first = null;
      for (let i = 0; i < d.swarm; i++) {
        const off = [(Math.random() - 0.5) * 30, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 30];
        const jitter = [(Math.random() - 0.5) * 2.4, (Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 2.4];
        const b = addBody({ ...base, name: `${typedName || 'Shard'} ${i + 1}`,
          radius: clamp(base.radius * (0.6 + Math.random() * 0.9), 0.2, 10),
          pos: vadd(pos, off), vel: vadd(vel, jitter) });
        if (!first) first = b;
      }
      showToast(`Asteroid swarm placed (${d.swarm} rocks)`);
      return first;
    }
    const body = addBody({ ...base, name: typedName || autoName(type), pos: [...pos], vel: [...vel] });
    showToast(`${body.name || base.type} placed`);
    return body;
  }
  function spawnOnOrbit() {
    const primary = mostMassive(null);
    const center = primary ? posOf(primary) : cameraTarget();
    let dist = vlen(vsub(cameraTarget(), center));
    if (!Number.isFinite(dist) || dist < 50) dist = 180;
    dist = clamp(dist, 50, 500);
    if (!primary) dist = 0;
    const a = Math.random() * Math.PI * 2;
    const pos = dist === 0 ? [...center]
      : [center[0] + Math.cos(a) * dist, center[1], center[2] + Math.sin(a) * dist];
    const vel = primary && dist > 0 ? circularVel(pos, primary) : [0, 0, 0];
    const b = spawnFromUI(pos, vel);
    if (b && !TYPE_DEFAULTS[state.selectedType].swarm) select(b);
  }

  /* ---------------- placement mode ---------------- */
  const btnPlace = $('btn-place');
  function setPlaceMode(v) {
    state.placeMode = v;
    state.drag = null;
    document.body.classList.toggle('placing', v);
    if (canvas) canvas.classList.toggle('placing', v);
    if (btnPlace) { btnPlace.classList.toggle('active', v); btnPlace.setAttribute('aria-pressed', String(v)); }
    setControlsEnabled(!v);
    if (!v) setGhost(null);
    if (v) showToast('Place mode: move to preview, drag to set velocity, release to spawn. Esc cancels.');
  }
  on(btnPlace, 'click', () => setPlaceMode(!state.placeMode));
  on($('btn-spawn-orbit'), 'click', spawnOnOrbit);

  let downInfo = null; // for click-vs-drag selection outside place mode
  if (canvas) {
    on(canvas, 'pointermove', (e) => {
      if (!state.placeMode) return;
      const w = screenToWorld(e.clientX, e.clientY);
      if (!w) return;
      if (state.drag) {
        const auto = $('in-auto-orbit') && $('in-auto-orbit').checked;
        const vel = auto ? circularVel(state.drag.start, mostMassive(null))
          : clampVel(vscale(vsub(w, state.drag.start), 0.35));
        state.drag.vel = vel;
        setGhost(state.drag.start, vel);
      } else {
        setGhost(w, null);
      }
    });
    on(canvas, 'pointerdown', (e) => {
      cancelTour('input');
      downInfo = { x: e.clientX, y: e.clientY, t: performance.now() };
      if (!state.placeMode || e.button !== 0) return;
      const w = screenToWorld(e.clientX, e.clientY);
      if (w) { state.drag = { start: w, vel: [0, 0, 0] }; setGhost(w, null); }
    });
    on(canvas, 'pointerup', (e) => {
      if (state.placeMode) {
        // A real drag spawns; a plain click selects what is under the cursor
        // (players click bodies expecting selection, even while armed).
        const dragged = downInfo && Math.hypot(e.clientX - downInfo.x, e.clientY - downInfo.y) >= 6;
        if (state.drag && dragged) {
          const auto = $('in-auto-orbit') && $('in-auto-orbit').checked;
          const vel = auto ? circularVel(state.drag.start, mostMassive(null)) : state.drag.vel;
          const b = spawnFromUI(state.drag.start, vel);
          state.drag = null; setGhost(null);
          if (b && !TYPE_DEFAULTS[state.selectedType].swarm) select(b);
        } else {
          state.drag = null; setGhost(null);
          const hit = pickBodyAt(e.clientX, e.clientY);
          if (hit) select(hit);
        }
        downInfo = null;
        return;
      }
      // Plain click (not an orbit-drag) selects a body.
      if (downInfo && Math.hypot(e.clientX - downInfo.x, e.clientY - downInfo.y) < 6 &&
          performance.now() - downInfo.t < 600) {
        const hit = pickBodyAt(e.clientX, e.clientY);
        if (hit) select(hit);
      }
      downInfo = null;
    });
    on(canvas, 'pointerleave', () => { if (state.placeMode && !state.drag) setGhost(null); });
  }
  function clampVel(v) {
    const l = vlen(v);
    return l > 90 ? vscale(v, 90 / l) : v;
  }
  /* ---------------- selection + inspector ---------------- */
  function select(body) {
    state.selectedId = body ? body.id : null;
    setSelectedVis(body || null);
    renderInspector();
    syncFollowBtn();
  }
  function syncFollowBtn() {
    const b = $('btn-follow');
    const sel = selectedBody();
    const followingSel = !!(sel && state.followId != null && String(state.followId) === String(sel.id));
    if (b) {
      b.classList.toggle('active', followingSel);
      b.setAttribute('aria-pressed', String(followingSel));
      b.disabled = !sel;
    }
    const f = $('btn-focus'); if (f) f.disabled = !sel;
    const del = $('btn-delete'); if (del) del.disabled = !sel;
  }
  function orbitalStats(body) {
    // The system anchor (most massive body overall) has no primary; every
    // other body anchors to the strongest gravitational pull (m / d^2),
    // which is the body that actually dominates its motion.
    const top = mostMassive(null);
    if (top && String(top.id) === String(body.id)) {
      return { primary: null, dist: 0, eps: NaN, period: NaN, anchorless: true };
    }
    let primary = null, bestPull = -1;
    for (const o of bodies()) {
      if (!o || String(o.id) === String(body.id)) continue;
      const d = Math.max(1, vlen(vsub(posOf(body), posOf(o))));
      const pull = (o.mass || 0) / (d * d);
      if (pull > bestPull) { bestPull = pull; primary = o; }
    }
    if (!primary) return { primary: null, dist: 0, eps: NaN, period: NaN };
    const rVec = vsub(posOf(body), posOf(primary));
    const r = Math.max(1e-6, vlen(rVec));
    const vRel = vsub(velOf(body), velOf(primary));
    const eps = 0.5 * (vRel[0] ** 2 + vRel[1] ** 2 + vRel[2] ** 2) - (engineG() * (primary.mass || 0)) / r;
    let period = NaN;
    if (eps < 0) {
      const a = -(engineG() * (primary.mass || 0)) / (2 * eps);
      if (a > 0) period = 2 * Math.PI * Math.sqrt((a ** 3) / (engineG() * Math.max(1e-9, primary.mass || 0)));
    }
    return { primary, dist: r, eps, period };
  }
  function renderInspector() {
    const el = $('insp');
    if (!el) return;
    const b = selectedBody();
    if (!b) {
      if (state.selectedId != null) state.selectedId = null;
      el.innerHTML = '<p class="insp-empty">No body selected. Click a body in the scene (or place one) to inspect it.</p>';
      syncFollowBtn();
      return;
    }
    const speed = vlen(velOf(b));
    const o = orbitalStats(b);
    const temp = b.temperature != null ? b.temperature : b.temp;
    const boundTxt = !o.primary ? '—'
      : (o.eps < 0 ? `bound to ${esc(o.primary.name || 'primary')}` : `unbound (escaping ${esc(o.primary.name || 'primary')})`);
    const rows = [
      ['Type', prettify(b.type || 'body')],
      ['Mass', fmtNum(b.mass || 0)],
      ['Radius', fmtNum(b.radius || 0)],
      ['Temperature', Number.isFinite(temp) ? `${fmtNum(temp, 0)} K` : '—'],
      ['Speed', `${fmtNum(speed)} u/s`],
      ['Distance to ' + (o.primary ? esc(o.primary.name || 'primary') : 'primary'), o.primary ? `${fmtNum(o.dist)} u` : (o.anchorless ? '— (system anchor)' : '—')],
      ['Specific energy', o.primary ? `${fmtNum(o.eps)} (${boundTxt})` : '—'],
      ['Est. period', o.primary && o.eps < 0 ? fmtPeriod(o.period) : '—'],
    ];
    el.innerHTML = `<div class="insp-head"><span class="insp-name">${esc(b.name || 'Body')}</span>
      <span class="insp-type">${esc(prettify(b.type || ''))}</span></div>` +
      rows.map(([k, v]) => `<div class="insp-row"><span>${esc(k)}</span><strong>${v}</strong></div>`).join('');
  }
  on($('btn-follow'), 'click', () => {
    const b = selectedBody();
    if (!b) { showToast('Select a body first'); return; }
    const isF = state.followId != null && String(state.followId) === String(b.id);
    setFollow(isF ? null : b);
    showToast(isF ? 'Follow off' : `Following ${b.name || 'body'}`);
  });
  on($('btn-focus'), 'click', () => {
    const b = selectedBody();
    if (b) { focusBody(b); setFollow(b); showToast(`Focused on ${b.name || 'body'} (following)`); }
    else showToast('Select a body first');
  });
  on($('btn-reset-view'), 'click', () => {
    setFollow(null);
    frameAllBodies();
    showToast('View reset');
  });
  on($('btn-delete'), 'click', () => deleteSelected());
  function deleteSelected() {
    const b = selectedBody();
    if (!b) return;
    const name = b.name || 'Body';
    if (state.followId != null && String(state.followId) === String(b.id)) setFollow(null);
    removeBody(b);
    state.selectedId = null;
    setSelectedVis(null);
    renderInspector(); syncFollowBtn();
    showToast(`${name} deleted`);
  }

  /* ---------------- pause / step / sliders / toggles ---------------- */
  function setRunning(v) {
    state.running = !!v;
    try { engine.paused = !v; } catch (e) { /* ignore */ }
    try { engine.running = !!v; } catch (e) { /* ignore */ }
    callRenderer(['setPaused'], [[!v]]);
    const b = $('btn-pause');
    if (b) {
      b.classList.toggle('active', !v);
      b.setAttribute('aria-pressed', String(!v));
      const lbl = b.querySelector('.btn-label, span');
      const target = lbl || b;
      if (/pause|resume|play/i.test(target.textContent || '')) target.textContent = v ? 'Pause' : 'Resume';
      b.title = v ? 'Pause (Space)' : 'Resume (Space)';
    }
  }
  on($('btn-pause'), 'click', () => setRunning(!state.running));
  on($('btn-step'), 'click', () => {
    if (state.running) setRunning(false);
    stepOnce();
    renderInspector();
  });
  function sliderReadout(input, text) {
    if (!input) return;
    input.title = text;
    const sib = input.nextElementSibling;
    if (sib && (sib.tagName === 'OUTPUT' || sib.classList.contains('val'))) sib.textContent = text;
    const out = document.getElementById(`${input.id}-val`);
    if (out) out.textContent = text;
  }
  function ensureRange(input, min, max, step, dflt) {
    if (!input) return;
    if (!input.hasAttribute('min')) input.min = min;
    if (!input.hasAttribute('max')) input.max = max;
    if (!input.hasAttribute('step')) input.step = step;
    if (input.value === '' || input.value == null) input.value = dflt;
  }
  const inG = $('in-G'), inSoft = $('in-soft'), inTheta = $('in-theta'), inTime = $('in-timescale');
  function applyG() {
    const v = clamp(readNum(inG, engineG()), 5, 200);
    setEngineNum(['G', 'gravitationalConstant'], v);
    sliderReadout(inG, `G = ${fmtNum(v, 0)}`);
  }
  function applySoft() {
    const v = clamp(readNum(inSoft, getEngineNum(['softening', 'soft', 'eps'], 1.5)), 0, 10);
    setEngineNum(['softening', 'soft', 'eps'], v);
    sliderReadout(inSoft, `Softening ${fmtNum(v)}`);
  }
  function applyTheta() {
    const v = clamp(readNum(inTheta, getEngineNum(['theta'], 0.7)), 0.1, 1.5);
    setEngineNum(['theta'], v);
    sliderReadout(inTheta, `θ ${fmtNum(v)}`);
  }
  function sliderToScale(v) { return Math.pow(2, (clamp(v, 0, 4) - 1) * 2); } // 0→0.25×, 1→1×, 4→64×
  function applyTimescale() {
    const v = readNum(inTime, 1);
    state.timescale = sliderToScale(v);
    try { engine.timeScale = state.timescale; } catch (e) { /* ignore */ }
    try { engine.timescale = state.timescale; } catch (e) { /* ignore */ }
    sliderReadout(inTime, `Speed ${fmtNum(state.timescale)}×`);
  }
  function bumpTimescale(delta) {
    if (!inTime) return;
    inTime.value = clamp(readNum(inTime, 1) + delta, 0, 4);
    applyTimescale();
  }
  function applyToggles() {
    const t = (id) => { const e = $(id); return e ? !!e.checked : null; };
    const trails = t('tg-trails'), labels = t('tg-labels'), neb = t('tg-nebula'),
      bloom = t('tg-bloom'), bh = t('tg-bh');
    if (trails != null) {
      setRendererFlag(['setTrails', 'setShowTrails', 'setTrailsEnabled'], ['showTrails', 'trailsEnabled', 'trails'], trails);
      try { engine.trails = trails; } catch (e) { /* ignore */ }
    }
    if (labels != null) {
      setRendererFlag(['setLabels', 'setShowLabels', 'setLabelsEnabled'], ['showLabels', 'labelsEnabled', 'labels'], labels);
      const l = $('labels'); if (l) l.style.display = labels ? '' : 'none';
    }
    if (neb != null) setRendererFlag(['setNebula', 'setShowNebula'], ['showNebula', 'nebulaVisible', 'nebula'], neb);
    if (bloom != null) setRendererFlag(['setBloom', 'setBloomEnabled', 'setUseBloom'], ['bloomEnabled', 'useBloom', 'bloom'], bloom);
    if (bh != null) setRendererFlag(['setBlackHoleFx', 'setFancyBlackHoles', 'setBHQuality', 'setBhFx'],
      ['fancyBlackHoles', 'blackHoleFx', 'bhFx'], bh);
  }
  /* ---------------- stats + FPS loop ---------------- */
  let frames = 0, lastStatAt = performance.now(), lastTickAt = performance.now();
  function uiLoop(now) {
    frames++;
    const dtReal = Math.min(0.1, (now - lastTickAt) / 1000 || 0);
    lastTickAt = now;
    if (state.running) state.accumTime += dtReal * state.timescale;
    // Keep follow valid if the followed body vanished (merge/consume).
    if (state.followId != null && !bodyById(state.followId)) setFollow(null);
    if (now - lastStatAt >= 250) {
      const fps = Math.round(frames / Math.max(0.001, (now - lastStatAt) / 1000));
      frames = 0; lastStatAt = now;
      updateStats(fps);
    }
    requestAnimationFrame(uiLoop);
  }
  function setStat(id, text) { const e = $(id); if (e && e.textContent !== text) e.textContent = text; }
  function updateStats(fps) {
    const bs = bodies();
    setStat('stat-bodies', String(bs.length));
    let mass = 0; for (const b of bs) mass += b.mass || 0;
    setStat('stat-mass', fmtNum(mass, 0));
    try { setStat('stat-energy', fmtNum(totalEnergy(), 1)); } catch (e) { setStat('stat-energy', '—'); }
    setStat('stat-fps', String(fps));
    setStat('stat-time', fmtSimTime(simTime()));
    if (state.selectedId != null) renderInspector();
  }

  /* ---------------- presets ---------------- */
  function discoverPresets() {
    const out = [];
    const push = (key, label) => { if (key && !out.some((p) => p.key === key)) out.push({ key, label: label || prettify(key) }); };
    const src = engine.presets || engine.PRESETS || engine.scenes || null;
    if (isArr(src)) for (const p of src) {
      if (typeof p === 'string') push(p);
      else if (p) push(p.id || p.key || p.name, p.label || p.title || p.name);
    } else if (src && typeof src === 'object') for (const k of Object.keys(src)) push(k);
    if (isArr(engine.presetNames)) engine.presetNames.forEach((n) => push(n));
    if (!out.length) ['solar', 'binaryStars', 'blackHole', 'galaxyCollision', 'asteroidBelt', 'nebulaCluster', 'chaos']
      .forEach((n) => push(n));
    return out.slice(0, 12);
  }
  function frameAllBodies() {
    const bs = bodies();
    if (!bs.length) { flyTo([0, 180, 420], [0, 0, 0], 2.2); return; }
    let cx = 0, cy = 0, cz = 0;
    for (const b of bs) { const p = posOf(b); cx += p[0]; cy += p[1]; cz += p[2]; }
    const c = [cx / bs.length, cy / bs.length, cz / bs.length];
    let extent = 60;
    for (const b of bs) extent = Math.max(extent, vlen(vsub(posOf(b), c)));
    const d = clamp(extent * 2.25, 420, 2400);
    flyTo([c[0] + d * 0.35, c[1] + d * 0.42, c[2] + d * 0.85], c, 2.4);
  }
  function loadPreset(key) {
    cancelTour('preset');
    let ok = false;
    for (const m of ['loadPreset', 'applyPreset', 'preset', 'loadScene', 'setPreset']) {
      if (typeof engine[m] === 'function') {
        try { const r = engine[m](key); ok = r !== false; if (ok) break; } catch (e) { /* next */ }
      }
    }
    if (!ok) {
      const src = engine.presets || engine.PRESETS || {};
      const fn = src && src[key];
      if (typeof fn === 'function') { try { fn.call(engine, engine); ok = true; } catch (e) { /* fall */ } }
      else if (fn && isArr(fn.bodies || fn)) {
        try {
          clearUniverse();
          for (const spec of (fn.bodies || fn)) addBody({ ...spec });
          ok = true;
        } catch (e) { /* fall */ }
      }
    }
    if (!ok) { showToast(`Preset “${prettify(key)}” could not be loaded`); return false; }
    state.selectedId = null; setSelectedVis(null); setFollow(null);
    setGhost(null); renderInspector(); resetChallengeTracking();
    frameAllBodies();
    // Frame the headline subject: a black-hole preset should open on the
    // hole itself, not on the widest feeder orbit.
    const mm = mostMassive(null);
    if (mm && mm.type === 'blackhole' && !mm.galaxyCore) {
      const p = posOf(mm);
      const dist = clamp((mm.radius || 9) * 17, 130, 430);
      flyTo([p[0] + dist * 0.55, p[1] + dist * 0.5, p[2] + dist * 0.85], p, 2.4);
    }
    showToast(`Preset loaded: ${prettify(key)}`);
    return true;
  }
  function buildPresetList() {
    const wrap = $('preset-list');
    if (!wrap) return;
    wrap.innerHTML = discoverPresets().map((p) =>
      `<button type="button" class="preset-btn" data-preset="${esc(p.key)}">${esc(p.label)}</button>`).join('');
    wrap.querySelectorAll('.preset-btn').forEach((b) => on(b, 'click', () => loadPreset(b.dataset.preset)));
  }
  function clearUniverse() {
    for (const m of ['clear', 'reset', 'clearBodies', 'removeAll']) {
      if (typeof engine[m] === 'function') { try { engine[m](); return; } catch (e) { /* next */ } }
    }
    if (typeof engine.setBodies === 'function') { try { engine.setBodies([]); return; } catch (e) { /* next */ } }
    const arr = bodies(); arr.length = 0;
  }

  /* ---------------- catalog ---------------- */
  function catalogSpawnSpec(obj) {
    const o = obj || {};
    const s = o.spawn || o.spawnSpec || o.spec || o;
    const type = s.type || o.type || o.kind || 'planet';
    const d = TYPE_DEFAULTS[type] || TYPE_DEFAULTS.planet;
    return {
      name: s.name || o.name || 'Object', type: TYPE_DEFAULTS[type] ? type : 'planet',
      mass: Number.isFinite(s.mass) ? s.mass : d.mass,
      radius: Number.isFinite(s.radius) ? s.radius : d.radius,
      temperature: Number.isFinite(s.temperature) ? s.temperature : (Number.isFinite(s.temp) ? s.temp : d.temperature),
      color: Number.isFinite(s.color) ? s.color : d.color,
      rings: !!(s.rings || o.rings),
    };
  }
  function spawnCatalogObject(obj) {
    const spec = catalogSpawnSpec(obj);
    const kind = String(obj.kind || obj.type || '').toLowerCase();
    const isGalaxy = kind.includes('galaxy');
    const primary = mostMassive(null);
    let pos, vel;
    if (isGalaxy && typeof engine.spawnGalaxy === 'function') {
      try {
        const c = cameraTarget();
        const made = engine.spawnGalaxy(c, spec) || engine.spawnGalaxy(spec);
        const b = resolveBody(made) || mostMassive(null);
        if (b) { select(b); focusBody(b); }
        showToast(`${spec.name} added`);
        return b;
      } catch (e) { /* fall through to plain body spawn */ }
    }
    if (primary && !isGalaxy) {
      const c = posOf(primary);
      let dist = clamp(vlen(vsub(cameraTarget(), c)), 70, 520);
      if (dist < 70) dist = 200;
      const a = Math.random() * Math.PI * 2;
      pos = [c[0] + Math.cos(a) * dist, c[1], c[2] + Math.sin(a) * dist];
      vel = circularVel(pos, primary);
    } else {
      pos = cameraTarget(); vel = [0, 0, 0];
    }
    const b = addBody({ ...spec, pos, vel });
    select(b); focusBody(b);
    showToast(`${spec.name} added to the universe`);
    return b;
  }
  function buildCatalogList() {
    const wrap = $('catalog-list');
    if (!wrap) return;
    if (!catObjects.length) { wrap.innerHTML = '<p class="muted small">Catalog unavailable.</p>'; return; }
    wrap.innerHTML = catObjects.map((o, i) => {
      const dist = o.distance || o.distanceLy || o.dist || '';
      return `<button type="button" class="catalog-row" data-idx="${i}">
        <span class="cat-name">${esc(o.name || 'Object')}</span>
        <span class="cat-meta">${esc(prettify(o.kind || o.type || ''))}${dist ? ` · ${esc(dist)}` : ''}</span></button>`;
    }).join('');
    wrap.querySelectorAll('.catalog-row').forEach((r) =>
      on(r, 'click', () => spawnCatalogObject(catObjects[Number(r.dataset.idx)])));
  }
  /* ---------------- modals, gallery, help ---------------- */
  function openModal(el) { if (!el) return; el.classList.add('open'); el.hidden = false; el.setAttribute('aria-hidden', 'false'); }
  function closeModal(el) { if (!el) return; el.classList.remove('open'); el.setAttribute('aria-hidden', 'true'); }
  function modalOpen(el) { return !!el && el.classList.contains('open'); }
  function wireModal(el) {
    if (!el) return;
    on(el, 'click', (e) => {
      if (e.target === el) closeModal(el);
      const c = e.target.closest && e.target.closest('[data-close], .modal-close');
      if (c) closeModal(el);
    });
  }
  function galleryItemSrc(g) { return g && (g.src || g.image || g.url || g.img || g.thumb || ''); }
  function fallbackArt(div, seedText) {
    // Procedural stand-in so a failed image never looks broken.
    let h = 0; const s = String(seedText || 'space');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
    div.classList.add('gallery-fallback');
    div.style.background =
      `radial-gradient(circle at 32% 38%, hsl(${h},72%,62%) 0%, hsl(${(h + 40) % 360},60%,34%) 34%, ` +
      `hsl(${(h + 90) % 360},55%,14%) 68%, #050a12 100%)`;
    div.setAttribute('role', 'img');
  }
  function buildGallery() {
    const grid = $('gallery-grid');
    if (!grid) return;
    if (!catGallery.length) { grid.innerHTML = '<p class="muted">No gallery images in the catalog.</p>'; return; }
    grid.innerHTML = '';
    catGallery.forEach((g, i) => {
      const card = document.createElement('button');
      card.type = 'button'; card.className = 'gallery-card'; card.dataset.idx = i;
      const src = galleryItemSrc(g);
      if (src) {
        const img = document.createElement('img');
        img.loading = 'lazy'; img.alt = g.title || g.caption || 'Space image'; img.src = src;
        img.onerror = () => { const d = document.createElement('div'); d.className = 'gallery-thumb';
          fallbackArt(d, g.title || g.caption); img.replaceWith(d); };
        card.appendChild(img);
      } else {
        const d = document.createElement('div'); d.className = 'gallery-thumb';
        fallbackArt(d, g.title || g.caption); card.appendChild(d);
      }
      const cap = document.createElement('span');
      cap.className = 'gallery-cap';
      cap.textContent = g.title || g.caption || 'Untitled';
      card.appendChild(cap);
      on(card, 'click', () => showGalleryItem(i));
      grid.appendChild(card);
    });
  }
  function showGalleryItem(i) {
    const view = $('gallery-view');
    const g = catGallery[i];
    if (!view || !g) return;
    view.hidden = false; view.classList.add('show');
    const related = g.related != null ? catObjects.find((o) =>
      o && (o.id === g.related || o.name === g.related ||
        String(o.name || '').toLowerCase() === String(g.related).toLowerCase())) : null;
    view.innerHTML = '';
    const src = galleryItemSrc(g);
    if (src) {
      const img = document.createElement('img');
      img.alt = g.title || ''; img.src = src; img.className = 'gallery-full';
      img.onerror = () => { const d = document.createElement('div'); d.className = 'gallery-full';
        fallbackArt(d, g.title || g.caption); img.replaceWith(d); };
      view.appendChild(img);
    } else {
      const d = document.createElement('div'); d.className = 'gallery-full';
      fallbackArt(d, g.title || g.caption); view.appendChild(d);
    }
    const meta = document.createElement('div');
    meta.className = 'gallery-meta';
    meta.innerHTML = `<h3>${esc(g.title || g.caption || 'Untitled')}</h3>` +
      (g.credit ? `<p class="gallery-credit">${esc(g.credit)}</p>` : '') +
      (g.blurb || g.description || g.caption ? `<p>${esc(g.blurb || g.description || g.caption)}</p>` : '');
    view.appendChild(meta);
    if (related) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn primary'; b.textContent = `Spawn related object: ${related.name}`;
      on(b, 'click', () => { closeModal($('gallery-modal')); spawnCatalogObject(related); });
      view.appendChild(b);
    }
    if (view.scrollIntoView) view.scrollIntoView({ block: 'nearest' });
  }
  let galleryBuilt = false;
  function toggleGallery(force) {
    const m = $('gallery-modal');
    if (!m) return;
    const open = force != null ? force : !modalOpen(m);
    if (open && !galleryBuilt) { buildGallery(); galleryBuilt = true; }
    if (open) openModal(m); else closeModal(m);
  }
  on($('btn-gallery-open'), 'click', () => toggleGallery(true));
  function ensureHelp() {
    const m = $('help-modal');
    if (!m || m.dataset.filled === '1' || (m.textContent || '').trim().length > 60) return;
    m.dataset.filled = '1';
    m.innerHTML = `<div class="modal-card"><div class="modal-head"><h2>Physics Lab — Help</h2>
      <button type="button" class="modal-close" data-close aria-label="Close">×</button></div>
      <div class="help-cols">
      <section><h3>Build a universe</h3><ul>
      <li>Pick a body type card, tune mass / radius / temperature, then <strong>Place</strong>: move over the scene, drag to aim its velocity, release to spawn.</li>
      <li><strong>Auto-orbit</strong> gives the new body a circular orbit around the heaviest body. <strong>Spawn on orbit</strong> drops one in at the camera-target distance.</li>
      <li>Presets load whole scenes. The catalog spawns real objects (stars, planets, galaxies) on an orbit.</li></ul></section>
      <section><h3>Camera &amp; selection</h3><ul>
      <li>Drag to orbit, scroll to zoom, right-drag to pan. Click a body to select it.</li>
      <li><strong>Follow</strong> tracks the selected body, <strong>Focus</strong> flies to it, <strong>Delete</strong> removes it.</li>
      <li>Tours (bottom bar) fly scripted routes; click the scene or the tour button again to stop.</li></ul></section>
      <section><h3>Physics</h3><ul>
      <li>Sliders set gravity <em>G</em>, softening, Barnes–Hut θ and simulation speed.</li>
      <li>The inspector shows speed, distance to the dominant body, specific orbital energy (bound/unbound) and estimated period.</li></ul></section>
      <section><h3>Keyboard</h3><ul>
      <li><kbd>Space</kbd> pause · <kbd>+</kbd>/<kbd>−</kbd> speed · <kbd>F</kbd> follow · <kbd>Delete</kbd> remove selected</li>
      <li><kbd>L</kbd> labels · <kbd>G</kbd> gallery · <kbd>H</kbd> or <kbd>?</kbd> help · <kbd>Esc</kbd> close / cancel</li></ul></section>
      </div></div>`;
  }
  function toggleHelp(force) {
    ensureHelp();
    const m = $('help-modal');
    if (!m) return;
    const open = force != null ? force : !modalOpen(m);
    if (open) openModal(m); else closeModal(m);
  }
  on($('btn-help'), 'click', () => toggleHelp(true));

  /* ---------------- tours ---------------- */
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  function findBody(pred) { return bodies().find(pred) || null; }
  function byType(t) { return findBody((b) => b && b.type === t); }
  function legToBody(body, mult, caption, holdMs) {
    if (!body) return null;
    const p = posOf(body);
    const dir = vnorm(vsub(cameraPos(), p).some((x) => x !== 0) ? vsub(cameraPos(), p) : [0.4, 0.3, 1]);
    const dist = clamp((body.radius || 3) * mult, 30, 900);
    return { pos: vadd(p, vscale(dir, dist)), target: p, caption, holdMs, flyMs: 2600 };
  }
  function tourLegs(kind) {
    const legs = [];
    const add = (l) => { if (l) legs.push(l); };
    if (kind === 'solar') {
      add({ pos: [0, 200, 460], target: [0, 0, 0], caption: 'A solar system: one star dominates the gravity well and everything else falls around it.', holdMs: 2600, flyMs: 2800 });
      add(legToBody(byType('star'), 9, 'The star. Its mass sets every orbit here: circular speed falls off as 1/√r.', 2800));
      add(legToBody(findBody((b) => b && b.rings) || byType('planet'), 10, 'A giant planet. Rings are countless ice shards, each on its own orbit.', 3000));
      add(legToBody(byType('comet'), 16, 'A comet on a stretched ellipse — fast and bright near the star, slow and dark far away.', 2600));
      add({ pos: [0, 320, 720], target: [0, 0, 0], caption: 'Zoom out and the pattern is simple: near-circular lanes, sorted by gravity over time.', holdMs: 2600, flyMs: 3000 });
    } else if (kind === 'blackhole') {
      const bh = byType('blackhole');
      add(legToBody(bh, 60, 'Approaching a black hole. The glowing disk is gas heated to millions of degrees as it spirals in.', 2800));
      add(legToBody(bh, 16, 'The black circle is the event horizon. The thin bright ring hugging it is light orbiting the hole itself.', 3400));
      if (bh) { const p = posOf(bh); add({ pos: [p[0] + 150, p[1] + 120, p[2] + 40], target: p, caption: 'From the side: blue polar jets blast along the spin axis, far beyond the disk.', holdMs: 3000, flyMs: 3000 }); }
      add(legToBody(bh, 90, 'Pulling back. Anything that crosses the horizon is gone — its mass and momentum join the hole.', 2600));
    } else if (kind === 'galaxy') {
      add({ pos: [0, 420, 980], target: [0, 0, 0], caption: 'Two galaxies falling together. Stars almost never collide — gravity does all the sculpting.', holdMs: 3000, flyMs: 3200 });
      add(legToBody(byType('blackhole'), 42, 'Each galaxy hides a supermassive black hole at its core, anchoring the spiral.', 3000));
      add({ pos: [260, 140, 420], target: [0, 0, 0], caption: 'Tidal tails: stars flung into long bridges between the pair. Try the Slingshot challenge at this scale.', holdMs: 3000, flyMs: 3000 });
      add({ pos: [0, 640, 1400], target: [0, 0, 0], caption: 'Given enough time the pair merges into one bigger, calmer elliptical galaxy.', holdMs: 2800, flyMs: 3200 });
    } else { // deepfield
      const c = cameraTarget();
      add({ pos: [c[0] + 500, c[1] + 380, c[2] + 1100], target: c, caption: 'Deep field: stepping far back from your universe. Every point of light is a star or a galaxy.', holdMs: 3200, flyMs: 4200 });
      add({ pos: [c[0] - 900, c[1] + 520, c[2] + 1500], target: c, caption: 'Nebulae frame the view — cold gas lit from within by young, hot stars.', holdMs: 3200, flyMs: 4400 });
      add({ pos: [c[0], c[1] + 900, c[2] + 1900], target: c, caption: 'From up here your whole simulation is one bright knot in a much larger dark.', holdMs: 3400, flyMs: 4400 });
    }
    return legs;
  }
  function setCaption(text) {
    const cap = $('tour-caption');
    if (!cap) return;
    if (!text) { cap.classList.remove('show'); cap.textContent = ''; return; }
    cap.textContent = text; cap.classList.add('show'); cap.hidden = false;
  }
  function cancelTour(_why) {
    if (!state.activeTour) return;
    state.tourToken++; state.activeTour = null;
    document.querySelectorAll('.tour-btn').forEach((b) => b.classList.remove('active'));
    setCaption('');
  }
  async function runTour(kind, btn) {
    if (state.activeTour === kind) { cancelTour('toggle'); return; }
    cancelTour('switch');
    state.activeTour = kind;
    document.querySelectorAll('.tour-btn').forEach((b) => b.classList.toggle('active', b === btn));
    if (kind === 'solar') loadPresetSilent('solar');
    else if (kind === 'blackhole') loadPresetSilent('blackHole');
    else if (kind === 'galaxy') loadPresetSilent('galaxyCollision');
    // loadPreset cancels tours (bumps the token); claim a fresh token after it.
    const token = ++state.tourToken;
    state.activeTour = kind;
    document.querySelectorAll('.tour-btn').forEach((b) => b.classList.toggle('active', b === btn));
    await wait(REDUCED ? 60 : 450);
    const legs = tourLegs(kind);
    for (const leg of legs) {
      if (token !== state.tourToken) return;
      setCaption(leg.caption);
      flyTo(leg.pos, leg.target, (leg.flyMs || 2600) / 1000);
      await wait(REDUCED ? 700 : Math.max(leg.flyMs || 0, leg.holdMs || 2400));
    }
    if (token === state.tourToken) { setCaption(''); state.activeTour = null;
      document.querySelectorAll('.tour-btn').forEach((b) => b.classList.remove('active')); }
  }
  function loadPresetSilent(key) {
    // Like loadPreset but without tour cancellation fighting runTour.
    const real = discoverPresets().find((p) =>
      p.key.toLowerCase() === key.toLowerCase() ||
      p.key.toLowerCase().includes(key.toLowerCase().replace(/[^a-z]/g, '')));
    loadPreset(real ? real.key : key);
  }
  document.querySelectorAll('.tour-btn').forEach((b) =>
    on(b, 'click', () => runTour(b.dataset.tour || 'solar', b)));
  /* ---------------- engine events (audio + feast) ---------------- */
  let eventFeedSeen = false, eventPtr = 0;
  const feastCounts = new Map(); // blackhole id -> bodies consumed
  function handleEngineEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    eventFeedSeen = true;
    const kind = String(ev.type || ev.kind || ev.event || '').toLowerCase();
    if (/consum|accret|swallow|capture|devour|feast/.test(kind) || ev.consumer || ev.blackHoleId) {
      const bhId = ev.blackHoleId || ev.consumerId ||
        (ev.consumer && (ev.consumer.id || ev.consumer)) || ev.survivorId || ev.id;
      if (bhId != null) feastCounts.set(String(bhId), (feastCounts.get(String(bhId)) || 0) + 1);
      audio.blip(150, 90, 0.22);
    } else if (/merge|collid|impact|combine/.test(kind)) {
      audio.blip(420, 240, 0.14);
    }
  }
  function drainEngineEvents() {
    const q = engine.events || engine.eventQueue || null;
    if (isArr(q)) {
      if (q.length < eventPtr) eventPtr = 0;
      while (eventPtr < q.length) handleEngineEvent(q[eventPtr++]);
    }
    if (typeof engine.drainEvents === 'function') {
      try { for (const ev of engine.drainEvents() || []) handleEngineEvent(ev); } catch (e) { /* ignore */ }
    }
  }
  function subscribeEvents() {
    const tries = [
      () => engine.onEvent(handleEngineEvent),
      () => engine.addEventListener('event', (e) => handleEngineEvent(e.detail || e)),
      () => engine.on('event', handleEngineEvent),
      () => engine.on('merge', (e) => handleEngineEvent({ ...(e || {}), type: 'merge' })),
      () => engine.on('consume', (e) => handleEngineEvent({ ...(e || {}), type: 'consume' })),
    ];
    for (const t of tries) { try { t(); } catch (e) { /* not supported */ } }
  }

  /* ---------------- challenges ---------------- */
  const CHALLENGES = [
    { id: 'stable', name: 'Stable Orbit', desc: 'A planet or moon completes 3 orbits around its primary without merging or escaping beyond 3× its starting radius.' },
    { id: 'slingshot', name: 'Slingshot', desc: 'A comet or asteroid passes within 15 units of a star and leaves faster than it arrived.' },
    { id: 'binary', name: 'Binary Maker', desc: 'Two stars mutually bound (negative pairwise energy) for 10 sim-seconds.' },
    { id: 'feast', name: 'Black Hole Feast', desc: 'One black hole consumes 5 bodies.' },
  ];
  const doneChallenges = new Set();
  const armedChallenges = new Set();
  let orbitTrack = new Map();   // bodyId -> {primaryId, swept, lastAng, r0}
  let slingTrack = new Map();   // bodyId -> {starId, entrySpeed, minDist}
  let binaryTrack = new Map();  // pairKey -> sustained sim-seconds
  let prevBodies = new Map();   // id -> {pos, type}
  let lastChallengeTime = 0;
  function resetChallengeTracking() {
    orbitTrack = new Map(); slingTrack = new Map(); binaryTrack = new Map(); prevBodies = new Map();
  }
  function buildChallengeList() {
    const wrap = $('challenge-list');
    if (!wrap) return;
    wrap.innerHTML = CHALLENGES.map((c) =>
      `<div class="challenge" id="ch-${c.id}" role="button" tabindex="0" title="Click to set up this challenge"><div class="ch-head"><span class="ch-name">${esc(c.name)}</span>` +
      `<span class="ch-state">Click to start</span></div><p class="ch-desc">${esc(c.desc)}</p>` +
      `<div class="ch-progress" id="chp-${c.id}"></div></div>`).join('');
    wrap.querySelectorAll('.challenge').forEach((el) => {
      const id = el.id.replace('ch-', '');
      on(el, 'click', () => startChallenge(id));
      on(el, 'keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); startChallenge(id); } });
    });
    setChallengeStatus();
  }
  function startChallenge(id) {
    if (doneChallenges.has(id)) { showToast('That challenge is already complete'); return; }
    armedChallenges.add(id);
    const primary = mostMassive(null);
    if (!primary && id !== 'binary' && id !== 'feast') { showToast('Load a preset first, then start the challenge'); return; }
    document.querySelectorAll('.challenge').forEach((el) => el.classList.remove('active'));
    const box = $(`ch-${id}`); if (box) box.classList.add('active');
    // Offset from the camera target so a setup never spawns inside an
    // existing body sitting at the target.
    const ct = cameraTarget();
    const c = [ct[0] + 260, ct[1], ct[2] + 130];
    if (id === 'stable') {
      const p = posOf(primary);
      const pos = [p[0] + 170, p[1], p[2]];
      const b = addBody({ name: 'Challenge Planet', type: 'planet', mass: 3, radius: 4.5, temperature: 288, color: 0x2a9d8f, pos, vel: circularVel(pos, primary) });
      resetChallengeTracking(); select(b); focusBody(b);
      showToast('Stable Orbit started: keep the planet bound for 3 full orbits');
    } else if (id === 'slingshot') {
      const p = posOf(primary);
      const pos = [p[0] + 430, p[1] + 40, p[2]];
      const aim = [p[0], p[1], p[2] + 13];
      const d = vsub(aim, pos); const dist = vlen(d);
      const sp = Math.sqrt(Math.max(1, engineG()) * (primary.mass || 1000) / Math.max(20, dist)) * 1.5;
      const vel = vscale(vnorm(d), sp);
      const b = addBody({ name: 'Challenge Comet', type: 'comet', mass: 0.4, radius: 2.2, temperature: 120, color: 0xa5f3fc, pos, vel });
      resetChallengeTracking(); select(b); focusBody(b);
      showToast('Slingshot started: thread the comet past the star and leave faster');
    } else if (id === 'binary') {
      const sep = 150, m = 900, G = Math.max(1, engineG());
      const v = Math.sqrt(G * m / (2 * sep));
      const a = addBody({ name: 'Binary A', type: 'star', mass: m, radius: 11, temperature: 5600, color: 0xffb35c, pos: [c[0] - sep / 2, c[1], c[2]], vel: [0, 0, -v] });
      addBody({ name: 'Binary B', type: 'star', mass: m, radius: 11, temperature: 6100, color: 0xfff3d6, pos: [c[0] + sep / 2, c[1], c[2]], vel: [0, 0, v] });
      resetChallengeTracking(); select(a); focusBody(a);
      showToast('Binary Maker started: keep the pair bound for 10 sim-seconds');
    } else if (id === 'feast') {
      const bh = addBody({ name: 'Feast Hole', type: 'blackhole', mass: 6000, radius: 9, temperature: 0, color: 0x000000, pos: [c[0], c[1], c[2]], vel: [0, 0, 0] });
      for (let i = 0; i < 5; i++) {
        const dist = 60 + i * 22, a = (i / 5) * Math.PI * 2;
        const pos = [c[0] + Math.cos(a) * dist, c[1], c[2] + Math.sin(a) * dist];
        const vel = vscale(circularVel(pos, bh), 0.9);
        addBody({ name: `Feeder ${i + 1}`, type: 'planet', mass: 2, radius: 3.6, temperature: 300, color: 0xe07a3f, pos, vel });
      }
      resetChallengeTracking(); select(bh); focusBody(bh);
      showToast('Black Hole Feast started: consume all five feeders');
    }
  }
  function setChallengeStatus(extra) {
    const el = $('challenge-status');
    if (el) el.textContent = `${doneChallenges.size} / ${CHALLENGES.length} challenges complete` +
      (extra ? ` — ${extra}` : '');
  }
  function completeChallenge(id, detail) {
    if (doneChallenges.has(id)) return;
    doneChallenges.add(id);
    const c = CHALLENGES.find((x) => x.id === id);
    const box = $(`ch-${id}`);
    if (box) {
      box.classList.add('done');
      const st = box.querySelector('.ch-state'); if (st) st.textContent = 'Complete';
      const pr = $(`chp-${id}`); if (pr) pr.textContent = detail || 'Done.';
    }
    setChallengeStatus(detail || '');
    showToast(`Challenge complete: ${c ? c.name : id}${detail ? ' — ' + detail : ''}`, 4200);
    audio.blip(660, 880, 0.18);
  }
  function setProgress(id, text) {
    if (doneChallenges.has(id)) return;
    const el = $(`chp-${id}`); if (el && el.textContent !== text) el.textContent = text;
  }
  function detectDisappearances(bs) {
    const nowIds = new Set(bs.map((b) => String(b.id)));
    for (const [id, prev] of prevBodies) {
      if (nowIds.has(id)) continue;
      // A body vanished. Credit a nearby black hole when no event feed exists.
      if (!eventFeedSeen) {
        let best = null, bestD = Infinity;
        for (const b of bs) {
          if (!b || b.type !== 'blackhole') continue;
          const d = vlen(vsub(posOf(b), prev.pos));
          if (d < bestD) { bestD = d; best = b; }
        }
        if (best && bestD <= Math.max(40, (best.radius || 9) * 5)) {
          feastCounts.set(String(best.id), (feastCounts.get(String(best.id)) || 0) + 1);
          audio.blip(150, 90, 0.22);
        } else {
          audio.blip(420, 240, 0.12);
        }
      }
      orbitTrack.delete(id); slingTrack.delete(id);
    }
    prevBodies = new Map(bs.filter((b) => b && b.id != null)
      .map((b) => [String(b.id), { pos: posOf(b), type: b.type }]));
  }
  function checkChallenges() {
    drainEngineEvents();
    const bs = bodies().filter(Boolean);
    detectDisappearances(bs);
    const tNow = simTime();
    const dt = clamp(tNow - lastChallengeTime, 0, 5);
    lastChallengeTime = tNow;
    const G = engineG();

    // Stable Orbit: accumulate swept angle around the dominant body.
    if (!doneChallenges.has('stable') && armedChallenges.has('stable')) {
      let bestOrbits = 0;
      for (const b of bs) {
        if (b.type !== 'planet' && b.type !== 'moon') continue;
        const primary = mostMassive(b);
        if (!primary) continue;
        const rVec = vsub(posOf(b), posOf(primary));
        const r = vlen(rVec);
        const ang = Math.atan2(rVec[2], rVec[0]);
        const key = String(b.id);
        let tr = orbitTrack.get(key);
        if (!tr || String(tr.primaryId) !== String(primary.id)) {
          tr = { primaryId: primary.id, swept: 0, lastAng: ang, r0: r };
          orbitTrack.set(key, tr);
        } else {
          if (r > 3 * tr.r0) { tr.swept = 0; tr.r0 = r; } // escaped too far: restart
          let d = ang - tr.lastAng;
          d = Math.atan2(Math.sin(d), Math.cos(d));
          tr.swept += Math.abs(d) < 1.2 ? d : 0; // ignore teleports
          tr.lastAng = ang;
        }
        const orbits = Math.abs(tr.swept) / (2 * Math.PI);
        if (orbits > bestOrbits) bestOrbits = orbits;
        if (orbits >= 3) {
          completeChallenge('stable', `${b.name || 'A body'} held 3 full orbits around ${primary.name || 'its primary'}`);
          break;
        }
      }
      setProgress('stable', `Best so far: ${fmtNum(bestOrbits, 1)} / 3 orbits`);
    }

    // Slingshot: close pass by a star, exit faster (lab-frame speed).
    if (!doneChallenges.has('slingshot') && armedChallenges.has('slingshot')) {
      const stars = bs.filter((b) => b.type === 'star' || b.type === 'neutron');
      let hint = 'Fling a comet or asteroid close past a star.';
      for (const b of bs) {
        if (b.type !== 'comet' && b.type !== 'asteroid') continue;
        const key = String(b.id);
        let nearest = null, nd = Infinity;
        for (const s of stars) { const d = vlen(vsub(posOf(b), posOf(s))); if (d < nd) { nd = d; nearest = s; } }
        if (!nearest) continue;
        const speed = vlen(velOf(b));
        let tr = slingTrack.get(key);
        if (!tr && nd < 100) { tr = { starId: nearest.id, entrySpeed: speed, minDist: nd }; slingTrack.set(key, tr); }
        if (tr) {
          tr.minDist = Math.min(tr.minDist, nd);
          hint = `Closest pass so far: ${fmtNum(tr.minDist, 0)} u (need < 15 u, then exit faster)`;
          if (nd > 140) {
            if (tr.minDist < 15 && speed > tr.entrySpeed + 0.3) {
              completeChallenge('slingshot', `${b.name || 'A body'} gained ${fmtNum(speed - tr.entrySpeed)} u/s from its flyby`);
              slingTrack.delete(key);
              break;
            }
            slingTrack.delete(key); // pass over, did not qualify
          }
        }
      }
      setProgress('slingshot', hint);
    }

    // Binary Maker: pairwise-bound star pair sustained 10 sim-seconds.
    if (!doneChallenges.has('binary') && armedChallenges.has('binary')) {
      const stars = bs.filter((b) => b.type === 'star');
      let best = 0;
      const seen = new Set();
      for (let i = 0; i < stars.length; i++) for (let j = i + 1; j < stars.length; j++) {
        const a = stars[i], c = stars[j];
        const key = [String(a.id), String(c.id)].sort().join('|');
        seen.add(key);
        const r = Math.max(1e-6, vlen(vsub(posOf(a), posOf(c))));
        const vRel = vsub(velOf(a), velOf(c));
        const eps = 0.5 * (vRel[0] ** 2 + vRel[1] ** 2 + vRel[2] ** 2) - (G * ((a.mass || 0) + (c.mass || 0))) / r;
        if (eps < 0) {
          const held = (binaryTrack.get(key) || 0) + dt;
          binaryTrack.set(key, held);
          if (held > best) best = held;
          if (held >= 10) completeChallenge('binary', `${a.name || 'Star'} and ${c.name || 'Star'} are bound`);
        } else binaryTrack.set(key, 0);
      }
      for (const k of [...binaryTrack.keys()]) if (!seen.has(k)) binaryTrack.delete(k);
      setProgress('binary', stars.length < 2 ? 'Place a second star.' : `Longest bound pair: ${fmtNum(best, 1)} / 10 s`);
    }

    // Black Hole Feast.
    if (!doneChallenges.has('feast') && armedChallenges.has('feast')) {
      let best = 0, bestName = '';
      for (const [id, n] of feastCounts) {
        if (n > best) { best = n; const bh = bodyById(id); bestName = bh ? (bh.name || '') : ''; }
      }
      setProgress('feast', `Most consumed by one hole: ${best} / 5${bestName ? ` (${bestName})` : ''}`);
      if (best >= 5) completeChallenge('feast', `${bestName || 'A black hole'} consumed 5 bodies`);
    }
  }
  /* ---------------- ambient audio (default off) ---------------- */
  const audio = {
    ctx: null, master: null, on: false,
    ensure() {
      if (this.ctx) return true;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return false;
        const ctx = new AC();
        const master = ctx.createGain(); master.gain.value = 0;
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420; lp.Q.value = 0.4;
        const o1 = ctx.createOscillator(); o1.type = 'triangle'; o1.frequency.value = 110;
        const o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = 110; o2.detune.value = 7;
        const o3 = ctx.createOscillator(); o3.type = 'sine'; o3.frequency.value = 164.81;
        const g3 = ctx.createGain(); g3.gain.value = 0.35;
        const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07;
        const lfoGain = ctx.createGain(); lfoGain.gain.value = 0.012;
        const padGain = ctx.createGain(); padGain.gain.value = 0.035;
        o1.connect(padGain); o2.connect(padGain); o3.connect(g3); g3.connect(padGain);
        padGain.connect(lp); lp.connect(master); master.connect(ctx.destination);
        lfo.connect(lfoGain); lfoGain.connect(padGain.gain);
        o1.start(); o2.start(); o3.start(); lfo.start();
        this.ctx = ctx; this.master = master;
        return true;
      } catch (e) { return false; }
    },
    setOn(v) {
      const btn = $('btn-audio');
      if (v) {
        if (!this.ensure()) { showToast('Audio unavailable in this browser'); return; }
        try { this.ctx.resume(); this.master.gain.setTargetAtTime(0.9, this.ctx.currentTime, 0.6); } catch (e) { /* ignore */ }
        this.on = true; showToast('Ambient audio on');
      } else {
        if (this.ctx) { try { this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.25); } catch (e) { /* ignore */ } }
        this.on = false; showToast('Ambient audio off');
      }
      if (btn) {
        btn.classList.toggle('active', this.on);
        btn.setAttribute('aria-pressed', String(this.on));
        const lbl = btn.querySelector('.btn-label, span');
        if (lbl) lbl.textContent = this.on ? 'Audio on' : 'Audio';
        else btn.textContent = this.on ? 'Audio on' : 'Audio';
        btn.title = this.on ? 'Ambient audio is on — click to mute' : 'Ambient audio (off)';
      }
    },
    blip(f0, f1, dur = 0.15) {
      if (!this.on || !this.ctx || !this.master) return;
      try {
        const t = this.ctx.currentTime;
        const o = this.ctx.createOscillator(); o.type = 'sine';
        o.frequency.setValueAtTime(f0, t);
        o.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + dur);
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.12, t + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g); g.connect(this.master);
        o.start(t); o.stop(t + dur + 0.05);
      } catch (e) { /* ignore */ }
    },
  };
  on($('btn-audio'), 'click', () => audio.setOn(!audio.on));

  /* ---------------- save / load ---------------- */
  function dustCount() {
    try {
      if (isArr(engine.dust)) return engine.dust.length;
      if (isArr(engine.dustParticles)) return engine.dustParticles.length;
      if (Number.isFinite(engine.dustCount)) return engine.dustCount;
      if (typeof engine.getDustCount === 'function') return engine.getDustCount() || 0;
    } catch (e) { /* ignore */ }
    return 0;
  }
  function saveUniverse() {
    try {
      const data = {
        version: 1, savedAt: new Date().toISOString(),
        G: engineG(), softening: getEngineNum(['softening', 'soft', 'eps'], null),
        theta: getEngineNum(['theta'], null), time: simTime(), dust: dustCount(),
        bodies: bodies().filter(Boolean).map((b) => ({
          id: b.id, name: b.name, type: b.type, mass: b.mass, radius: b.radius,
          pos: posOf(b), vel: velOf(b), color: b.color,
          temperature: b.temperature != null ? b.temperature : b.temp, rings: !!b.rings,
        })),
      };
      localStorage.setItem(STORE_KEY, JSON.stringify(data));
      showToast(`Universe saved (${data.bodies.length} bodies)`);
    } catch (e) {
      showToast('Save failed: storage unavailable');
    }
  }
  function loadUniverse() {
    let raw = null;
    try { raw = localStorage.getItem(STORE_KEY); }
    catch (e) { showToast('Load failed: storage unavailable'); return; }
    if (!raw) { showToast('No saved universe found'); return; }
    try {
      const data = JSON.parse(raw);
      cancelTour('load');
      clearUniverse();
      if (Number.isFinite(data.G)) { setEngineNum(['G'], data.G); if (inG) inG.value = data.G; applyG(); }
      if (Number.isFinite(data.softening)) { if (inSoft) inSoft.value = data.softening; applySoft(); }
      if (Number.isFinite(data.theta)) { if (inTheta) inTheta.value = data.theta; applyTheta(); }
      for (const spec of data.bodies || []) addBody({ ...spec });
      if (data.dust > 0) {
        for (const m of ['spawnDust', 'addDust', 'setDustCount']) {
          if (typeof engine[m] === 'function') { try { engine[m](data.dust); break; } catch (e) { /* next */ } }
        }
      }
      state.selectedId = null; setSelectedVis(null); setFollow(null);
      renderInspector(); resetChallengeTracking(); frameAllBodies();
      showToast(`Universe loaded (${(data.bodies || []).length} bodies)`);
    } catch (e) {
      showToast('Load failed: saved data is corrupted');
    }
  }
  on($('btn-save'), 'click', saveUniverse);
  on($('btn-load'), 'click', loadUniverse);

  /* ---------------- facts rotator ---------------- */
  let factIdx = 0, factTimer = null;
  function factText(f) { return typeof f === 'string' ? f : (f && (f.text || f.fact || f.title)) || ''; }
  function showFact() {
    const box = $('fact-box');
    if (!box || !catFacts.length) return;
    const text = factText(catFacts[factIdx % catFacts.length]);
    factIdx++;
    if (REDUCED) { box.textContent = text; return; }
    box.classList.add('fade');
    setTimeout(() => { box.textContent = text; box.classList.remove('fade'); }, 320);
  }
  function startFacts() {
    const box = $('fact-box');
    if (!box) return;
    if (!catFacts.length) { box.textContent = 'Tip: drag while placing a body to give it velocity.'; return; }
    box.textContent = factText(catFacts[0]); factIdx = 1;
    factTimer = setInterval(showFact, 18000);
  }

  /* ---------------- collapsible panels ---------------- */
  function makeCollapsible(anchorEl, side) {
    if (!anchorEl) return;
    const panel = anchorEl.closest('aside, .panel, .panel-left, .panel-right, #panel-left, #panel-right, #left-panel, #right-panel, section');
    if (!panel || panel.querySelector('.panel-toggle') || panel.dataset.collapseBound) return;
    panel.dataset.collapseBound = '1';
    panel.classList.add(side === 'left' ? 'panel-left' : 'panel-right');
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = `panel-toggle ${side}`;
    btn.title = 'Collapse panel'; btn.setAttribute('aria-label', 'Collapse panel');
    btn.textContent = side === 'left' ? '‹' : '›';
    on(btn, 'click', () => {
      const collapsed = panel.classList.toggle('collapsed');
      btn.textContent = side === 'left' ? (collapsed ? '›' : '‹') : (collapsed ? '‹' : '›');
      btn.title = collapsed ? 'Expand panel' : 'Collapse panel';
    });
    panel.insertBefore(btn, panel.firstChild);
    // On phones the panels are bottom sheets: start collapsed so the scene stays visible.
    if (window.matchMedia && window.matchMedia('(max-width: 760px)').matches) {
      panel.classList.add('collapsed');
      btn.textContent = side === 'left' ? '›' : '‹';
      btn.title = 'Expand panel';
    }
  }

  /* ---------------- keyboard ---------------- */
  on(document, 'keydown', (e) => {
    const tag = e.target && e.target.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' ||
      (e.target && e.target.isContentEditable);
    if (e.key === 'Escape') {
      closeModal($('gallery-modal')); closeModal($('help-modal'));
      if (state.placeMode) setPlaceMode(false);
      cancelTour('esc');
      if (typing && e.target.blur) e.target.blur();
      return;
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault();
      if (tag === 'BUTTON' && e.target.blur) e.target.blur(); // avoid double-activating focused button on keyup
      setRunning(!state.running);
    }
    else if (e.key === '+' || e.key === '=') bumpTimescale(0.25);
    else if (e.key === '-' || e.key === '_') bumpTimescale(-0.25);
    else if (e.key === 'f' || e.key === 'F') { const b = selectedBody(); if (b) setFollow(state.followId === b.id ? null : b); }
    else if (e.key === 'Delete' || e.key === 'Backspace') deleteSelected();
    else if (e.key === 'l' || e.key === 'L') { const t = $('tg-labels'); if (t) { t.checked = !t.checked; applyToggles(); } }
    else if (e.key === 'g' || e.key === 'G') toggleGallery();
    else if (e.key === 'h' || e.key === 'H' || e.key === '?') toggleHelp();
  });

  /* ---------------- init wiring ---------------- */
  buildTypeCards();
  ensureRange(inG, 5, 200, 1, engineG());
  ensureRange(inSoft, 0, 5, 0.05, getEngineNum(['softening', 'soft', 'eps'], 1.5));
  ensureRange(inTheta, 0.1, 1.5, 0.05, getEngineNum(['theta'], 0.7));
  ensureRange(inTime, 0, 4, 0.05, 1);
  on(inG, 'input', applyG); on(inSoft, 'input', applySoft);
  on(inTheta, 'input', applyTheta); on(inTime, 'input', applyTimescale);
  applyG(); applySoft(); applyTheta(); applyTimescale();
  ['tg-trails', 'tg-labels', 'tg-nebula', 'tg-bloom', 'tg-bh'].forEach((id) => on($(id), 'change', applyToggles));
  applyToggles();
  setRunning(engine.paused ? false : true);
  buildPresetList();
  buildCatalogList();
  buildChallengeList();
  wireModal($('gallery-modal')); wireModal($('help-modal'));
  renderInspector(); syncFollowBtn();
  subscribeEvents();
  startFacts();
  makeCollapsible($('type-cards'), 'left');
  makeCollapsible($('insp'), 'right');
  const challengeTimer = setInterval(() => { try { checkChallenges(); } catch (e) { /* never break UI */ } }, 1000);
  requestAnimationFrame(uiLoop);
  requestAnimationFrame(() => {
    const l = $('loading');
    if (l) { l.classList.add('done'); setTimeout(() => { l.classList.add('hidden'); }, 450); }
  });
  on(window, 'error', (e) => {
    const box = $('errbox');
    if (box && e && e.message) { box.textContent = `Error: ${e.message}`; box.classList.add('show'); box.hidden = false; }
  });

  return {
    showToast, select, selectedBody,
    isRunning: () => state.running, setRunning,
    getTimescale: () => state.timescale,
    get selectedType() { return state.selectedType; },
    loadPreset, saveUniverse, loadUniverse, runTour, cancelTour,
    state,
    destroy() { clearInterval(challengeTimer); if (factTimer) clearInterval(factTimer); },
  };
}

export default initUI;

