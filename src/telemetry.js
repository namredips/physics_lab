// Physics Lab — telemetry plots. Zero dependencies: imports analytics only,
// no three.js, no DOM bootstrap. Canvas 2D only; no timers of its own
// (learn-ui drives sample()/render() at 4 Hz).
//
// Colours read once from CSS custom properties with PRD hex fallbacks
// (--amber #f5a524, --teal #2dd4bf, --ink-dim #8b9bb4, --line #223044,
// --ink #e6edf3), re-read on resize(). Flat fills only: no gradients,
// no shadows. HiDPI: canvas.width = clientWidth*min(dpr,2), ctx scaled by
// setTransform(dpr,0,0,dpr,0,0); zero-size guarded. Reduced motion:
// static redraw (there is no animation loop in this module at all).

import * as analytics from './physics-analytics.js';

/** The four plot ids, in panel order. */
export const PLOT_IDS = Object.freeze(['energy', 'speed-radius', 'kepler', 'chaos']);

const SAMPLE_INTERVAL = 0.25; // sim-seconds between throttled samples
const DEFAULT_MAX_SAMPLES = 600;
const CHAOS_THRESHOLD = 1.0; // dr threshold line (log10 = 0)

const PANEL_BG = '#0d1117';
const PLOT_BG = '#131a24';

const DEFAULT_COLORS = Object.freeze({
  amber: '#f5a524',
  teal: '#2dd4bf',
  'ink-dim': '#8b9bb4',
  line: '#223044',
  ink: '#e6edf3',
  danger: '#ef4444',
  'jet-blue': '#3b82f6',
});

const CSS_COLOR_VARS = [
  ['--amber', 'amber'],
  ['--teal', 'teal'],
  ['--ink-dim', 'ink-dim'],
  ['--line', 'line'],
  ['--ink', 'ink'],
  ['--danger', 'danger'],
  ['--jet-blue', 'jet-blue'],
];

const CSV_HEADERS = Object.freeze({
  energy: 't,kinetic,potential,total',
  'speed-radius': 't,speed,radius,vCirc,vEsc',
  chaos: 't,dr,log10dr',
  kepler: 'bodyId,a,T,T2,a3',
});

const PLOT_TITLES = Object.freeze({
  energy: 'ENERGY CONSERVATION',
  'speed-radius': 'ORBIT SPEED & RADIUS',
  kepler: "KEPLER'S 3RD LAW",
  chaos: 'CHAOS DIVERGENCE',
});

const FONT_SANS = '10px "Inter", system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_TITLE = '600 10px "Inter", system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_NUM = '10px "SF Mono", ui-monospace, Menlo, Consolas, monospace';
const FONT_NUM_BOLD = '600 10px "SF Mono", ui-monospace, Menlo, Consolas, monospace';

// ---------------------------------------------------------------------------
// small guards / pure helpers
// ---------------------------------------------------------------------------

function finiteVec3(v) {
  return Array.isArray(v) && v.length >= 3
    && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

function cloneColors() {
  return {
    amber: DEFAULT_COLORS.amber,
    teal: DEFAULT_COLORS.teal,
    'ink-dim': DEFAULT_COLORS['ink-dim'],
    line: DEFAULT_COLORS.line,
    ink: DEFAULT_COLORS.ink,
    danger: DEFAULT_COLORS.danger,
    'jet-blue': DEFAULT_COLORS['jet-blue'],
  };
}

function readColors(el) {
  const out = cloneColors();
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return out;
  const sources = [];
  try {
    if (el) sources.push(getComputedStyle(el));
  } catch (_) { /* detached / unavailable */ }
  try {
    if (document && document.documentElement) {
      sources.push(getComputedStyle(document.documentElement));
    }
  } catch (_) { /* unavailable */ }
  if (!sources.length) return out;
  for (const [prop, key] of CSS_COLOR_VARS) {
    for (const style of sources) {
      let val = '';
      try {
        val = style && typeof style.getPropertyValue === 'function'
          ? String(style.getPropertyValue(prop) || '').trim()
          : '';
      } catch (_) {
        val = '';
      }
      if (val) {
        out[key] = val;
        break;
      }
    }
  }
  return out;
}

function currentDpr() {
  const raw = typeof globalThis !== 'undefined' && typeof globalThis.devicePixelRatio === 'number'
    ? globalThis.devicePixelRatio
    : 1;
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  return Math.min(raw, 2);
}

function createRing(capacity) {
  const cap = Math.max(1, Math.floor(capacity) || 1);
  const items = new Array(cap);
  let start = 0;
  let count = 0;
  return {
    capacity: cap,
    get length() { return count; },
    push(value) {
      if (count < cap) {
        items[(start + count) % cap] = value;
        count += 1;
      } else {
        items[start] = value;
        start = (start + 1) % cap;
      }
    },
    toArray() {
      const out = new Array(count);
      for (let i = 0; i < count; i++) out[i] = items[(start + i) % cap];
      return out;
    },
    clear() {
      start = 0;
      count = 0;
      for (let i = 0; i < cap; i++) items[i] = undefined;
    },
  };
}

// ---------------------------------------------------------------------------
// analytics call wrappers + local fallbacks (for contract-stub builds)
// ---------------------------------------------------------------------------

function fallbackSelectPrimary(body, bodies) {
  if (!body || !Array.isArray(bodies) || bodies.length < 2) return null;
  let best = null;
  let bestPull = -Infinity;
  for (const cand of bodies) {
    if (!cand || cand === body) continue;
    if (body.id !== undefined && cand.id === body.id) continue;
    if (!finiteVec3(body.pos) || !finiteVec3(cand.pos)) continue;
    const dx = cand.pos[0] - body.pos[0];
    const dy = cand.pos[1] - body.pos[1];
    const dz = cand.pos[2] - body.pos[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (!(d2 > 0)) continue;
    const mass = Number(cand.mass);
    if (!(mass > 0)) continue;
    const pull = mass / d2;
    if (pull > bestPull) {
      bestPull = pull;
      best = cand;
    }
  }
  return best;
}

function selectPrimarySafe(body, bodies) {
  try {
    if (typeof analytics.selectPrimary === 'function') {
      const res = analytics.selectPrimary(body, bodies);
      if (res !== undefined) return res;
    }
  } catch (_) { /* stub / unavailable */ }
  return fallbackSelectPrimary(body, bodies);
}

function fallbackSystemEnergy(bodies, G, softening) {
  const list = Array.isArray(bodies) ? bodies : [];
  const g = Number.isFinite(G) ? G : 0;
  const soft = Number.isFinite(softening) ? softening : 0;
  const eps2 = soft * soft;
  let kinetic = 0;
  for (const b of list) {
    if (!b || !finiteVec3(b.vel)) continue;
    const m = Number(b.mass);
    if (!Number.isFinite(m) || m === 0) continue;
    const v = b.vel;
    kinetic += 0.5 * m * (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
  }
  let potential = 0;
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (!a || !finiteVec3(a.pos)) continue;
    const ma = Number(a.mass);
    if (!Number.isFinite(ma) || ma === 0) continue;
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j];
      if (!b || !finiteVec3(b.pos)) continue;
      const mb = Number(b.mass);
      if (!Number.isFinite(mb) || mb === 0) continue;
      const dx = b.pos[0] - a.pos[0];
      const dy = b.pos[1] - a.pos[1];
      const dz = b.pos[2] - a.pos[2];
      const denom = dx * dx + dy * dy + dz * dz + eps2;
      if (denom > 0) potential -= (g * ma * mb) / Math.sqrt(denom);
    }
  }
  const total = kinetic + potential;
  return { kinetic, potential, total };
}

function computeSystemEnergySafe(engine) {
  const bodies = Array.isArray(engine && engine.bodies) ? engine.bodies : [];
  const Graw = Number(engine && engine.G);
  const Sraw = Number(engine && engine.softening);
  const G = Number.isFinite(Graw) ? Graw : 0;
  const softening = Number.isFinite(Sraw) ? Sraw : 0;
  try {
    if (typeof analytics.computeSystemEnergy === 'function') {
      const res = analytics.computeSystemEnergy(bodies, G, softening);
      if (res && Number.isFinite(res.kinetic) && Number.isFinite(res.potential)) {
        return {
          kinetic: res.kinetic,
          potential: res.potential,
          total: Number.isFinite(res.total) ? res.total : res.kinetic + res.potential,
        };
      }
    }
  } catch (_) { /* stub / unavailable */ }
  if (engine && typeof engine.energyBreakdown === 'function') {
    try {
      const res = engine.energyBreakdown();
      if (res && Number.isFinite(res.kinetic) && Number.isFinite(res.potential)) {
        return {
          kinetic: res.kinetic,
          potential: res.potential,
          total: Number.isFinite(res.total) ? res.total : res.kinetic + res.potential,
        };
      }
    } catch (_) { /* ignore */ }
  }
  return fallbackSystemEnergy(bodies, G, softening);
}

function fallbackOrbitalElements(body, primary, G) {
  if (!body || !primary || body === primary) return null;
  if (!finiteVec3(body.pos) || !finiteVec3(body.vel)) return null;
  if (!finiteVec3(primary.pos) || !finiteVec3(primary.vel)) return null;
  const mb = Number(body.mass);
  const mp = Number(primary.mass);
  const g = Number(G);
  if (!(mb > 0) || !(mp > 0) || !(g > 0)) return null;

  const rx = body.pos[0] - primary.pos[0];
  const ry = body.pos[1] - primary.pos[1];
  const rz = body.pos[2] - primary.pos[2];
  const vx = body.vel[0] - primary.vel[0];
  const vy = body.vel[1] - primary.vel[1];
  const vz = body.vel[2] - primary.vel[2];
  const r = Math.sqrt(rx * rx + ry * ry + rz * rz);
  if (!(r >= 1e-9)) return null;

  const mu = g * (mb + mp);
  const v2 = vx * vx + vy * vy + vz * vz;
  const speed = Math.sqrt(v2);
  const hx = ry * vz - rz * vy;
  const hy = rz * vx - rx * vz;
  const hz = rx * vy - ry * vx;
  const h2 = hx * hx + hy * hy + hz * hz;
  const eps = v2 / 2 - mu / r;
  const radialVel = (rx * vx + ry * vy + rz * vz) / r;
  let a = Infinity;
  if (Math.abs(eps) > 1e-12) a = -mu / (2 * eps);
  const e = Math.sqrt(Math.max(0, 1 + (2 * eps * h2) / (mu * mu)));
  const hMag = Math.sqrt(h2);
  const hSmall = hMag < 1e-9 * Math.sqrt(mu * r);
  let classification;
  if (hSmall) classification = 'radial';
  else if (Math.abs(eps) < 1e-12) classification = 'parabolic';
  else if (eps < 0 && e < 1) classification = 'bound';
  else classification = 'unbound';
  const bound = classification === 'bound' && Number.isFinite(a) && a > 0;
  const T = bound ? 2 * Math.PI * Math.sqrt((a * a * a) / mu) : Infinity;
  const vCirc = Math.sqrt(mu / r);
  const vEsc = Math.sqrt((2 * mu) / r);
  return {
    bound,
    classification,
    a,
    e,
    T,
    period: T,
    speed,
    r,
    radialVel,
    specificEnergy: eps,
    specificAngMom: hMag,
    vCirc,
    vEsc,
  };
}

function computeElementsSafe(body, primary, G) {
  try {
    if (typeof analytics.computeOrbitalElements === 'function') {
      const res = analytics.computeOrbitalElements(body, primary, G);
      if (res !== undefined) return res;
    }
  } catch (_) { /* stub / unavailable */ }
  return fallbackOrbitalElements(body, primary, G);
}

function isBoundElements(el) {
  if (!el || typeof el !== 'object') return false;
  if (el.bound === true) return true;
  return el.classification === 'bound';
}

// ---------------------------------------------------------------------------
// kepler fit (pure, exported for tests and plotting)
// ---------------------------------------------------------------------------

/**
 * Fit log10(T^2) = slope * log10(a^3) + intercept over Kepler pairs and
 * compare against the theoretical slope-1 relation T^2 = 4*pi^2*a^3/mu.
 * @param {Array<{bodyId?:any,a:number,T:number}>} entries
 * @param {number|null} [mu]
 * @returns {{n:number,slope:number|null,intercept:number|null,
 *   r2:number|null,ratio:number|null,mu:number|null,
 *   theoryIntercept:number|null,xMin:number|null,xMax:number|null,
 *   yMin:number|null,yMax:number|null,points:Array<object>}}
 */
export function computeKeplerFit(entries, mu = null) {
  const pts = [];
  const list = Array.isArray(entries) ? entries : [];
  for (const e of list) {
    if (!e) continue;
    const a = Number(e.a);
    const T = Number(e.T);
    if (!(Number.isFinite(a) && a > 0) || !(Number.isFinite(T) && T > 0)) continue;
    const a3 = a * a * a;
    const T2 = T * T;
    const x = 3 * Math.log10(a);
    const y = 2 * Math.log10(T);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    pts.push({ x, y, a, T, a3, T2 });
  }

  const n = pts.length;
  const validMu = Number.isFinite(Number(mu)) && Number(mu) > 0 ? Number(mu) : null;
  const fourPi2 = 4 * Math.PI * Math.PI;
  const res = {
    n,
    slope: null,
    intercept: null,
    r2: null,
    ratio: null,
    mu: validMu,
    theoryIntercept: validMu ? Math.log10(fourPi2 / validMu) : null,
    xMin: null,
    xMax: null,
    yMin: null,
    yMax: null,
    points: pts,
  };

  if (n > 0) {
    let xMin = Infinity;
    let xMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const p of pts) {
      if (p.x < xMin) xMin = p.x;
      if (p.x > xMax) xMax = p.x;
      if (p.y < yMin) yMin = p.y;
      if (p.y > yMax) yMax = p.y;
    }
    res.xMin = xMin;
    res.xMax = xMax;
    res.yMin = yMin;
    res.yMax = yMax;
  }

  if (n >= 2) {
    let sx = 0;
    let sy = 0;
    for (const p of pts) { sx += p.x; sy += p.y; }
    const meanX = sx / n;
    const meanY = sy / n;
    let sxx = 0;
    let sxy = 0;
    let syy = 0;
    for (const p of pts) {
      const dx = p.x - meanX;
      const dy = p.y - meanY;
      sxx += dx * dx;
      sxy += dx * dy;
      syy += dy * dy;
    }
    if (sxx > 1e-30) {
      const slope = sxy / sxx;
      const intercept = meanY - slope * meanX;
      let ssRes = 0;
      for (const p of pts) {
        const r = p.y - (slope * p.x + intercept);
        ssRes += r * r;
      }
      let r2 = syy > 1e-30 ? 1 - ssRes / syy : 1;
      if (r2 > 1 && r2 < 1 + 1e-9) r2 = 1;
      if (r2 < 0 && r2 > -1e-9) r2 = 0;
      res.slope = slope;
      res.intercept = intercept;
      res.r2 = r2;
    }
  }

  if (validMu && n >= 1) {
    let sum = 0;
    let count = 0;
    for (const p of pts) {
      if (!(p.a3 > 0)) continue;
      const theoryT2 = (fourPi2 * p.a3) / validMu;
      if (theoryT2 > 0) {
        sum += p.T2 / theoryT2;
        count += 1;
      }
    }
    if (count > 0) res.ratio = sum / count;
  }

  return res;
}

// ---------------------------------------------------------------------------
// formatting helpers
// ---------------------------------------------------------------------------

function fmtValue(v) {
  if (!Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  if (abs === 0) return '0';
  if (abs >= 10000 || abs < 0.001) return v.toExponential(2);
  if (abs >= 100) return v.toFixed(1);
  if (abs >= 1) return v.toFixed(2);
  return v.toFixed(3);
}

function csvEscape(value) {
  if (value === null || value === undefined) return '';
  const s = String(value);
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function csvNumber(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '';
  if (v === 0) return '0';
  return String(Number(v.toPrecision(12)));
}

function trimFixed(n, decimals) {
  let s = n.toFixed(decimals);
  if (s.indexOf('.') >= 0) s = s.replace(/\.?0+$/, '');
  return s;
}

function formatLinearTick(v, step) {
  if (!Number.isFinite(v)) return '';
  if (Math.abs(v) < Math.max(Math.abs(step || 0), 1) * 1e-9) return '0';
  const abs = Math.abs(v);
  if (abs >= 1e9) return trimFixed(v / 1e9, 1) + 'G';
  if (abs >= 1e6) return trimFixed(v / 1e6, 1) + 'M';
  if (abs >= 1e4) return trimFixed(v / 1e3, 1) + 'k';
  if (abs > 0 && abs < 1e-3) return v.toExponential(1);
  if (step > 0 && step < 1e-4) return v.toExponential(1);
  const decimals = step > 0
    ? Math.max(0, Math.min(4, Math.ceil(-Math.log10(step) - 1e-9)))
    : 2;
  return v.toFixed(decimals);
}

function formatDecadeTick(exp) {
  return '1e' + String(exp);
}

// ---------------------------------------------------------------------------
// scale / mapping helpers
// ---------------------------------------------------------------------------

function niceStep(raw) {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  let nice;
  if (norm <= 1) nice = 1;
  else if (norm <= 2) nice = 2;
  else if (norm <= 2.5) nice = 2.5;
  else if (norm <= 5) nice = 5;
  else nice = 10;
  return nice * mag;
}

function linearScale(minVal, maxVal, target = 4) {
  let lo = Number.isFinite(minVal) ? minVal : 0;
  let hi = Number.isFinite(maxVal) ? maxVal : 1;
  if (lo > hi) { const tmp = lo; lo = hi; hi = tmp; }
  if (lo === hi) {
    const d = Math.abs(lo) > 1e-9 ? Math.abs(lo) * 0.05 : 1;
    lo -= d;
    hi += d;
  }
  const step = niceStep((hi - lo) / Math.max(1, target - 1));
  const nlo = Math.floor(lo / step + 1e-9) * step;
  const nhi = Math.ceil(hi / step - 1e-9) * step;
  const ticks = [];
  const count = Math.max(1, Math.round((nhi - nlo) / step));
  for (let i = 0; i <= count; i++) {
    let v = nlo + i * step;
    if (Math.abs(v) < Math.abs(step) * 1e-9) v = 0;
    ticks.push(v);
    if (ticks.length > 60) break;
  }
  return { min: nlo, max: nhi, step, ticks };
}

// Decade-tick scale over already-log-transformed data (kepler both axes,
// chaos y). Domain stays in log space; ticks are integer exponents.
function logDecadeScale(minVal, maxVal) {
  let lo = Number.isFinite(minVal) ? minVal : 0;
  let hi = Number.isFinite(maxVal) ? maxVal : 1;
  if (lo > hi) { const tmp = lo; lo = hi; hi = tmp; }
  if (lo === hi) { lo -= 0.5; hi += 0.5; }
  const span = hi - lo;
  const pad = Math.max(span * 0.08, 1e-6);
  let dlo = lo - pad;
  let dhi = hi + pad;
  let first = Math.ceil(dlo - 1e-9);
  let last = Math.floor(dhi + 1e-9);
  if (last - first < 1) {
    dlo = Math.floor(dlo);
    dhi = Math.ceil(dhi);
    if (dhi - dlo < 1) dhi = dlo + 1;
    first = Math.ceil(dlo - 1e-9);
    last = Math.floor(dhi + 1e-9);
  }
  const intSpan = last - first;
  const stride = intSpan > 8 ? Math.ceil(intSpan / 5) : 1;
  const ticks = [];
  for (let e = first; e <= last; e += stride) ticks.push(e);
  if (ticks.length < 2) {
    const a = Math.floor(dlo);
    const b = a + 1;
    ticks.length = 0;
    ticks.push(a, b);
    dlo = Math.min(dlo, a);
    dhi = Math.max(dhi, b);
  }
  return { min: dlo, max: dhi, ticks, stride };
}

function timeDomain(series) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of series) {
    if (!s || !Number.isFinite(s.t)) continue;
    if (s.t < lo) lo = s.t;
    if (s.t > hi) hi = s.t;
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
  if (lo === hi) return [lo - 0.125, hi + 0.125];
  return [lo, hi];
}

function padRange(min, max, frac = 0.08) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  if (min > max) { const tmp = min; min = max; max = tmp; }
  if (min === max) {
    const d = Math.abs(min) > 1e-9 ? Math.abs(min) * 0.05 : 1;
    return [min - d, max + d];
  }
  const pad = (max - min) * frac;
  return [min - pad, max + pad];
}

// ---------------------------------------------------------------------------
// canvas 2D primitives (flat fills only)
// ---------------------------------------------------------------------------

function textWidth(ctx, text) {
  const s = String(text);
  if (ctx && typeof ctx.measureText === 'function') {
    try {
      const m = ctx.measureText(s);
      if (m && Number.isFinite(m.width)) return m.width;
    } catch (_) { /* fall through */ }
  }
  return s.length * 6;
}

function setDash(ctx, dash) {
  if (ctx && typeof ctx.setLineDash === 'function') ctx.setLineDash(dash || []);
}

function drawLabel(ctx, text, x, y, color, align = 'left', baseline = 'alphabetic', font = FONT_SANS) {
  if (!ctx || typeof ctx.fillText !== 'function') return;
  ctx.fillStyle = color;
  ctx.font = font;
  ctx.textAlign = align;
  ctx.textBaseline = baseline;
  ctx.fillText(String(text), x, y);
}

function drawRotatedLabel(ctx, text, x, y, rotation, color, font = FONT_SANS) {
  if (!ctx || typeof ctx.save !== 'function' || typeof ctx.translate !== 'function' || typeof ctx.rotate !== 'function') return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotation);
  drawLabel(ctx, text, 0, 0, color, 'center', 'middle', font);
  ctx.restore();
}

function strokeSegment(ctx, x1, y1, x2, y2, color, width = 1, dash = null) {
  if (!ctx) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  setDash(ctx, dash);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  setDash(ctx, null);
}

function drawDot(ctx, x, y, r, color) {
  if (!ctx) return;
  ctx.fillStyle = color;
  ctx.beginPath();
  if (typeof ctx.arc === 'function') {
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  } else if (typeof ctx.fillRect === 'function') {
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
}

function makeLayout(plotId, w, h) {
  const left = 54;
  const right = plotId === 'speed-radius' ? 50 : 16;
  const top = 36;
  const bottom = 30;
  return {
    w,
    h,
    px: left,
    py: top,
    pw: Math.max(0, w - left - right),
    ph: Math.max(0, h - top - bottom),
  };
}

function drawFrame(ctx, layout, colors) {
  ctx.fillStyle = PANEL_BG;
  ctx.fillRect(0, 0, layout.w, layout.h);
  if (layout.pw > 0 && layout.ph > 0) {
    ctx.fillStyle = PLOT_BG;
    ctx.fillRect(layout.px, layout.py, layout.pw, layout.ph);
    ctx.strokeStyle = colors.line;
    ctx.lineWidth = 1;
    const x = Math.round(layout.px) + 0.5;
    const y = Math.round(layout.py) + 0.5;
    const w = Math.max(0, Math.round(layout.pw) - 1);
    const h = Math.max(0, Math.round(layout.ph) - 1);
    ctx.strokeRect(x, y, w, h);
  }
}

function drawTitle(ctx, text, colors) {
  drawLabel(ctx, text, 12, 13, colors.ink, 'left', 'alphabetic', FONT_TITLE);
}

function drawLegend(ctx, items, colors, maxWidth) {
  let x = 12;
  const y = 28;
  for (const item of items) {
    ctx.font = FONT_SANS;
    const tw = textWidth(ctx, item.label);
    const needed = 12 + 5 + tw + 12;
    if (x + needed > maxWidth - 6) break;
    ctx.strokeStyle = item.color;
    ctx.lineWidth = item.width || 1.5;
    setDash(ctx, item.dash || null);
    ctx.beginPath();
    ctx.moveTo(x, y - 3.5);
    ctx.lineTo(x + 12, y - 3.5);
    ctx.stroke();
    setDash(ctx, null);
    drawLabel(ctx, item.label, x + 17, y, item.textColor || colors['ink-dim'], 'left', 'alphabetic', FONT_SANS);
    x += needed;
  }
}

function drawHint(ctx, text, layout, colors) {
  const x = layout.px + layout.pw / 2;
  const y = layout.py + layout.ph / 2;
  drawLabel(ctx, text, x, y, colors['ink-dim'], 'center', 'middle', FONT_SANS);
}

function drawXGrid(ctx, layout, scale, mapX, colors, formatter) {
  for (const v of scale.ticks) {
    const xv = mapX(v);
    if (!Number.isFinite(xv)) continue;
    const xx = Math.round(xv) + 0.5;
    strokeSegment(ctx, xx, layout.py, xx, layout.py + layout.ph, colors.line, 1);
  }
  for (const v of scale.ticks) {
    const xv = mapX(v);
    if (!Number.isFinite(xv)) continue;
    drawLabel(ctx, formatter(v), xv, layout.py + layout.ph + 12, colors['ink-dim'], 'center', 'alphabetic', FONT_NUM);
  }
}

function drawYGrid(ctx, layout, scale, mapY, colors, formatter, axisLabel) {
  for (const v of scale.ticks) {
    const yv = mapY(v);
    if (!Number.isFinite(yv)) continue;
    const yy = Math.round(yv) + 0.5;
    strokeSegment(ctx, layout.px, yy, layout.px + layout.pw, yy, colors.line, 1);
  }
  for (const v of scale.ticks) {
    const yv = mapY(v);
    if (!Number.isFinite(yv)) continue;
    drawLabel(ctx, formatter(v), layout.px - 5, yv, colors['ink-dim'], 'right', 'middle', FONT_NUM);
  }
  if (axisLabel) {
    drawRotatedLabel(ctx, axisLabel, 11, layout.py + layout.ph / 2, -Math.PI / 2, colors['ink-dim'], FONT_SANS);
  }
}

function drawRightYAxis(ctx, layout, scale, mapY, colors, formatter, axisLabel) {
  for (const v of scale.ticks) {
    const yv = mapY(v);
    if (!Number.isFinite(yv)) continue;
    drawLabel(ctx, formatter(v), layout.px + layout.pw + 5, yv, colors['ink-dim'], 'left', 'middle', FONT_NUM);
  }
  if (axisLabel) {
    drawRotatedLabel(ctx, axisLabel, layout.w - 8, layout.py + layout.ph / 2, Math.PI / 2, colors['ink-dim'], FONT_SANS);
  }
}

function drawXAxisLabel(ctx, layout, label, colors) {
  drawLabel(ctx, label, layout.px + layout.pw / 2, layout.h - 5, colors['ink-dim'], 'center', 'alphabetic', FONT_SANS);
}

function drawSeriesPath(ctx, layout, data, xValue, yValue, mapX, mapY, color, width, dash = null) {
  if (!Array.isArray(data) || !data.length) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  setDash(ctx, dash);
  if (typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
    ctx.beginPath();
    ctx.rect(layout.px, layout.py, layout.pw, layout.ph);
    ctx.clip();
  }
  ctx.beginPath();
  let started = false;
  let pointCount = 0;
  let onlyX = 0;
  let onlyY = 0;
  for (const d of data) {
    const xv = xValue(d);
    const yv = yValue(d);
    if (!Number.isFinite(xv) || !Number.isFinite(yv)) {
      started = false;
      continue;
    }
    const x = mapX(xv);
    const y = mapY(yv);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else {
      ctx.lineTo(x, y);
    }
    pointCount += 1;
    onlyX = x;
    onlyY = y;
  }
  if (pointCount > 0) ctx.stroke();
  setDash(ctx, null);
  ctx.restore();
  if (pointCount === 1) drawDot(ctx, onlyX, onlyY, 1.75, color);
}

function drawBadge(ctx, text, layout, colors) {
  ctx.font = FONT_NUM_BOLD;
  const tw = textWidth(ctx, text);
  const padX = 4;
  const bw = tw + padX * 2;
  const bh = 15;
  const x = layout.px + Math.max(0, layout.pw - bw - 4);
  const y = layout.py + 4;
  ctx.fillStyle = PLOT_BG;
  ctx.fillRect(x, y, bw, bh);
  drawLabel(ctx, text, x + padX, y + 11, colors.ink, 'left', 'alphabetic', FONT_NUM_BOLD);
}

// ---------------------------------------------------------------------------
// plot renderers
// ---------------------------------------------------------------------------

function drawEnergyPlot(ctx, w, h, colors, series) {
  const layout = makeLayout('energy', w, h);
  drawFrame(ctx, layout, colors);
  drawTitle(ctx, PLOT_TITLES.energy, colors);
  drawLegend(ctx, [
    { label: 'E total', color: colors.amber, width: 2 },
    { label: 'K', color: colors.teal, width: 1.5 },
    { label: 'U', color: colors['ink-dim'], width: 1.5, dash: [4, 3] },
  ], colors, w);
  if (layout.pw < 24 || layout.ph < 24) return;
  if (!series.length) {
    drawHint(ctx, 'Waiting for energy samples', layout, colors);
    return;
  }

  const [t0, t1] = timeDomain(series);
  const xScale = linearScale(t0, t1, 5);
  let min = Infinity;
  let max = -Infinity;
  for (const s of series) {
    for (const k of ['kinetic', 'potential', 'total']) {
      const v = s[k];
      if (!Number.isFinite(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  const yr = padRange(min, max, 0.08);
  if (!yr) {
    drawHint(ctx, 'Waiting for energy samples', layout, colors);
    return;
  }
  const yScale = linearScale(yr[0], yr[1], 4);
  const mapX = (v) => layout.px + ((v - xScale.min) / (xScale.max - xScale.min)) * layout.pw;
  const mapY = (v) => layout.py + layout.ph - ((v - yScale.min) / (yScale.max - yScale.min)) * layout.ph;

  drawXGrid(ctx, layout, xScale, mapX, colors, (v) => formatLinearTick(v, xScale.step));
  drawYGrid(ctx, layout, yScale, mapY, colors, (v) => formatLinearTick(v, yScale.step), 'energy');
  drawXAxisLabel(ctx, layout, 't (sim-s)', colors);

  drawSeriesPath(ctx, layout, series, (s) => s.t, (s) => s.potential, mapX, mapY, colors['ink-dim'], 1.5, [4, 3]);
  drawSeriesPath(ctx, layout, series, (s) => s.t, (s) => s.kinetic, mapX, mapY, colors.teal, 1.5, null);
  drawSeriesPath(ctx, layout, series, (s) => s.t, (s) => s.total, mapX, mapY, colors.amber, 1.75, null);
}

function drawSpeedRadiusPlot(ctx, w, h, colors, series, hasSelection) {
  const layout = makeLayout('speed-radius', w, h);
  drawFrame(ctx, layout, colors);
  drawTitle(ctx, PLOT_TITLES['speed-radius'], colors);
  drawLegend(ctx, [
    { label: 'v', color: colors.teal, width: 1.75 },
    { label: 'r', color: colors.amber, width: 1.75 },
    { label: 'v_circ', color: colors['jet-blue'], width: 1.35, dash: [4, 3] },
    { label: 'v_esc', color: colors['ink-dim'], width: 1.2, dash: [2, 3] },
  ], colors, w);
  if (layout.pw < 24 || layout.ph < 24) return;
  if (!hasSelection) {
    drawHint(ctx, 'Select a body to plot speed / radius', layout, colors);
    return;
  }
  if (!series.length) {
    drawHint(ctx, 'Waiting for orbit samples', layout, colors);
    return;
  }

  const [t0, t1] = timeDomain(series);
  const xScale = linearScale(t0, t1, 5);
  let sMin = Infinity;
  let sMax = -Infinity;
  let rMin = Infinity;
  let rMax = -Infinity;
  for (const s of series) {
    for (const k of ['speed', 'vCirc', 'vEsc']) {
      const v = s[k];
      if (!Number.isFinite(v)) continue;
      if (v < sMin) sMin = v;
      if (v > sMax) sMax = v;
    }
    if (Number.isFinite(s.radius)) {
      if (s.radius < rMin) rMin = s.radius;
      if (s.radius > rMax) rMax = s.radius;
    }
  }
  const sr = padRange(sMin, sMax, 0.08);
  const rr = padRange(rMin, rMax, 0.08);
  if (!sr || !rr) {
    drawHint(ctx, 'Waiting for orbit samples', layout, colors);
    return;
  }
  const vScale = linearScale(sr[0], sr[1], 4);
  const rScale = linearScale(rr[0], rr[1], 4);
  const mapX = (v) => layout.px + ((v - xScale.min) / (xScale.max - xScale.min)) * layout.pw;
  const mapV = (v) => layout.py + layout.ph - ((v - vScale.min) / (vScale.max - vScale.min)) * layout.ph;
  const mapR = (v) => layout.py + layout.ph - ((v - rScale.min) / (rScale.max - rScale.min)) * layout.ph;

  drawXGrid(ctx, layout, xScale, mapX, colors, (v) => formatLinearTick(v, xScale.step));
  drawYGrid(ctx, layout, vScale, mapV, colors, (v) => formatLinearTick(v, vScale.step), 'speed');
  drawRightYAxis(ctx, layout, rScale, mapR, colors, (v) => formatLinearTick(v, rScale.step), 'radius');
  drawXAxisLabel(ctx, layout, 't (sim-s)', colors);

  drawSeriesPath(ctx, layout, series, (s) => s.t, (s) => s.vEsc, mapX, mapV, colors['ink-dim'], 1.2, [2, 3]);
  drawSeriesPath(ctx, layout, series, (s) => s.t, (s) => s.vCirc, mapX, mapV, colors['jet-blue'], 1.35, [4, 3]);
  drawSeriesPath(ctx, layout, series, (s) => s.t, (s) => s.speed, mapX, mapV, colors.teal, 1.75, null);
  drawSeriesPath(ctx, layout, series, (s) => s.t, (s) => s.radius, mapX, mapR, colors.amber, 1.75, null);
}

function drawKeplerPlot(ctx, w, h, colors, entries, mu) {
  const layout = makeLayout('kepler', w, h);
  drawFrame(ctx, layout, colors);
  drawTitle(ctx, PLOT_TITLES.kepler, colors);
  drawLegend(ctx, [
    { label: 'observed', color: colors.amber, width: 1.5 },
    { label: 'slope 1 theory', color: colors.teal, width: 1.4 },
    { label: 'fit', color: colors['jet-blue'], width: 1.2, dash: [4, 3] },
  ], colors, w);
  if (layout.pw < 24 || layout.ph < 24) return;

  const fit = computeKeplerFit(entries, mu);
  if (!fit.n) {
    drawHint(ctx, 'No bound orbits yet', layout, colors);
    return;
  }

  let theoryIntercept = fit.theoryIntercept;
  if (theoryIntercept === null) {
    // No primary mu available: draw a slope-1 reference through the centroid.
    let sx = 0;
    let sy = 0;
    for (const p of fit.points) { sx += p.x; sy += p.y; }
    theoryIntercept = (sy - sx) / fit.n;
  }

  const xr = padRange(fit.xMin, fit.xMax, 0.06);
  const xScale = logDecadeScale(xr[0], xr[1]);

  let yMin = fit.yMin;
  let yMax = fit.yMax;
  for (const x of [xScale.min, xScale.max]) {
    const ty = x + theoryIntercept;
    if (ty < yMin) yMin = ty;
    if (ty > yMax) yMax = ty;
    if (fit.slope !== null && fit.intercept !== null) {
      const fy = fit.slope * x + fit.intercept;
      if (fy < yMin) yMin = fy;
      if (fy > yMax) yMax = fy;
    }
  }
  const yr = padRange(yMin, yMax, 0.08);
  const yScale = logDecadeScale(yr[0], yr[1]);
  const mapX = (v) => layout.px + ((v - xScale.min) / (xScale.max - xScale.min)) * layout.pw;
  const mapY = (v) => layout.py + layout.ph - ((v - yScale.min) / (yScale.max - yScale.min)) * layout.ph;

  drawXGrid(ctx, layout, xScale, mapX, colors, formatDecadeTick);
  drawYGrid(ctx, layout, yScale, mapY, colors, formatDecadeTick, 'log10 T^2');
  drawXAxisLabel(ctx, layout, 'log10 a^3', colors);

  const theoryLine = [
    { x: xScale.min, y: xScale.min + theoryIntercept },
    { x: xScale.max, y: xScale.max + theoryIntercept },
  ];
  drawSeriesPath(ctx, layout, theoryLine, (p) => p.x, (p) => p.y, mapX, mapY, colors.teal, 1.4, null);

  if (fit.slope !== null && fit.intercept !== null) {
    const fitLine = [
      { x: xScale.min, y: fit.slope * xScale.min + fit.intercept },
      { x: xScale.max, y: fit.slope * xScale.max + fit.intercept },
    ];
    drawSeriesPath(ctx, layout, fitLine, (p) => p.x, (p) => p.y, mapX, mapY, colors['jet-blue'], 1.2, [4, 3]);
  }

  for (const p of fit.points) {
    drawDot(ctx, mapX(p.x), mapY(p.y), 3, colors.amber);
  }

  const r2Text = fit.r2 !== null ? fit.r2.toFixed(4) : '—';
  const ratioText = fit.ratio !== null ? fit.ratio.toFixed(3) : '—';
  drawBadge(ctx, `R² ${r2Text} · ratio ${ratioText}`, layout, colors);
}

function drawChaosPlot(ctx, w, h, colors, series) {
  const layout = makeLayout('chaos', w, h);
  drawFrame(ctx, layout, colors);
  drawTitle(ctx, PLOT_TITLES.chaos, colors);
  drawLegend(ctx, [
    { label: 'log10 dr', color: colors.teal, width: 1.6 },
    { label: 'threshold dr=1', color: colors.danger, width: 1.25, dash: [4, 3] },
  ], colors, w);
  if (layout.pw < 24 || layout.ph < 24) return;
  if (!series.length) {
    drawHint(ctx, 'Enable Shadow Twin to plot divergence', layout, colors);
    return;
  }

  const [t0, t1] = timeDomain(series);
  const xScale = linearScale(t0, t1, 5);
  let yMin = 0;
  let yMax = 0;
  let any = false;
  for (const s of series) {
    const v = s.log10dr;
    if (!Number.isFinite(v)) continue;
    any = true;
    if (v < yMin) yMin = v;
    if (v > yMax) yMax = v;
  }
  if (!any) {
    drawHint(ctx, 'Enable Shadow Twin to plot divergence', layout, colors);
    return;
  }
  const yr = padRange(yMin, yMax, 0.08);
  const yScale = logDecadeScale(yr[0], yr[1]);
  const mapX = (v) => layout.px + ((v - xScale.min) / (xScale.max - xScale.min)) * layout.pw;
  const mapY = (v) => layout.py + layout.ph - ((v - yScale.min) / (yScale.max - yScale.min)) * layout.ph;

  drawXGrid(ctx, layout, xScale, mapX, colors, (v) => formatLinearTick(v, xScale.step));
  drawYGrid(ctx, layout, yScale, mapY, colors, formatDecadeTick, 'log10 dr');
  drawXAxisLabel(ctx, layout, 't (sim-s)', colors);

  const thresholdY = mapY(Math.log10(CHAOS_THRESHOLD));
  if (Number.isFinite(thresholdY) && thresholdY >= layout.py && thresholdY <= layout.py + layout.ph) {
    strokeSegment(ctx, layout.px, thresholdY, layout.px + layout.pw, thresholdY, colors.danger, 1.25, [4, 3]);
  }

  const clipped = series.map((s) => ({
    t: s.t,
    log10dr: Number.isFinite(s.log10dr)
      ? s.log10dr
      : (Number.isFinite(s.dr) && s.dr > 0 ? Math.log10(s.dr) : null),
  }));
  drawSeriesPath(ctx, layout, clipped, (s) => s.t, (s) => s.log10dr, mapX, mapY, colors.teal, 1.6, null);
}

// ---------------------------------------------------------------------------
// createTelemetry
// ---------------------------------------------------------------------------

/**
 * Create the telemetry sampler/renderer.
 * canvasMap = { energy:HTMLCanvasElement, "speed-radius":..., kepler:...,
 *               chaos:... } — any may be null (skipped silently).
 * opts = { getSelectedBody?:()=>BodyLike|null,
 *          getDivergence?:()=>number|null,   // twin rms
 *          maxSamples=600 }
 *
 * Sampling (internal sim-time throttle 0.25 sim-s unless forced; capped
 * rings): energy {t,kinetic,potential,total} via
 * analytics.computeSystemEnergy (dust excluded); speed-radius
 * {t,speed,radius,vCirc,vEsc} for the selected body vs selectPrimary
 * (skipped when no selection); kepler latest {bodyId,a,T} per bound body
 * (guide curve T^2=4pi^2*a^3/mu for the selected primary); chaos
 * {t,dr,log10dr} from getDivergence().
 *
 * Rendering: one active plot at a time (others keep sampling). Padded
 * plot area, 10px ink-dim labels, --line grid, --amber total, --teal
 * kinetic, ink-dim dashed potential, danger only for the chaos threshold
 * line. Log axes (kepler both, chaos y) with decade ticks. Empty
 * selection draws flat hint text ("Select a body to plot speed / radius").
 *
 * Exports: exportCSV headers — energy "t,kinetic,potential,total";
 * speed-radius "t,speed,radius,vCirc,vEsc"; chaos "t,dr,log10dr";
 * kepler "bodyId,a,T,T2,a3" (derived columns computed). exportJSON() ->
 * { version:1, exportedAt, simTime, plots:{...current series...} }.
 * downloadCSV/downloadJSON use Blob + temporary <a download> click and
 * return false (no throw) when document/Blob is unavailable.
 *
 * @param {object} engine
 * @param {{energy:?HTMLCanvasElement,"speed-radius":?HTMLCanvasElement,
 *   kepler:?HTMLCanvasElement,chaos:?HTMLCanvasElement}} canvasMap
 * @param {object} [opts]
 * @returns {{ sample(force?:boolean):void, render():void, resize():void,
 *   setActivePlot(id:string):void, getActivePlot():string,
 *   setVisible(visible:boolean):void, clear():void,
 *   getSeries(plotId:string):Array<object>,   // copies, never live refs
 *   describePlot(plotId:string):string,       // one-line latest summary
 *   exportCSV(plotId?:string):string, exportJSON():object,
 *   downloadCSV(plotId?:string):boolean, downloadJSON():boolean,
 *   dispose():void }}                           // drops refs; no timers
 */
export function createTelemetry(engine, canvasMap, opts) {
  const options = opts || {};
  const requestedMax = Number(options.maxSamples);
  const maxSamples = Number.isFinite(requestedMax) && requestedMax > 0
    ? Math.max(1, Math.floor(requestedMax))
    : DEFAULT_MAX_SAMPLES;

  let engineRef = engine || null;
  let disposed = false;
  let visible = true;
  let activePlot = options.activePlot && PLOT_IDS.includes(options.activePlot)
    ? options.activePlot
    : 'energy';
  let selectedGetter = typeof options.getSelectedBody === 'function' ? options.getSelectedBody : null;
  let divergenceGetter = typeof options.getDivergence === 'function' ? options.getDivergence : null;

  let canvasRefs = {};
  if (canvasMap && typeof canvasMap === 'object') {
    for (const id of PLOT_IDS) {
      const c = canvasMap[id];
      if (c) canvasRefs[id] = c;
    }
  }

  let colors = cloneColors();

  const energyRing = createRing(maxSamples);
  const speedRing = createRing(maxSamples);
  const chaosRing = createRing(maxSamples);
  let keplerEntries = [];
  let lastSampleTime = null;

  function getSelectedBody() {
    if (!selectedGetter) return null;
    try {
      return selectedGetter() || null;
    } catch (_) {
      return null;
    }
  }

  function getDivergence() {
    if (!divergenceGetter) return null;
    try {
      return divergenceGetter();
    } catch (_) {
      return null;
    }
  }

  function firstCanvas() {
    for (const id of PLOT_IDS) {
      if (canvasRefs[id]) return canvasRefs[id];
    }
    return null;
  }

  // ---- sampling ----------------------------------------------------------

  function sampleEnergy(t) {
    const e = computeSystemEnergySafe(engineRef);
    if (!e) return;
    const kinetic = Number(e.kinetic);
    const potential = Number(e.potential);
    if (!Number.isFinite(kinetic) || !Number.isFinite(potential)) return;
    const total = Number.isFinite(e.total) ? e.total : kinetic + potential;
    if (!Number.isFinite(total)) return;
    energyRing.push({ t, kinetic, potential, total });
  }

  function sampleSpeedRadius(t) {
    const selected = getSelectedBody();
    if (!selected) return;
    const bodies = Array.isArray(engineRef && engineRef.bodies) ? engineRef.bodies : [];
    if (bodies.length < 2) return;
    const G = Number(engineRef && engineRef.G);
    if (!(G > 0)) return;
    const primary = selectPrimarySafe(selected, bodies);
    if (!primary || primary === selected) return;
    const el = computeElementsSafe(selected, primary, G);
    let speed;
    let radius;
    let vCirc;
    let vEsc;
    if (el) {
      speed = Number(el.speed);
      radius = Number(el.r);
      vCirc = Number(el.vCirc);
      vEsc = Number(el.vEsc);
    }
    if (!Number.isFinite(speed) || !Number.isFinite(radius)
      || !Number.isFinite(vCirc) || !Number.isFinite(vEsc)) {
      const fb = fallbackOrbitalElements(selected, primary, G);
      if (!fb) return;
      speed = fb.speed;
      radius = fb.r;
      vCirc = fb.vCirc;
      vEsc = fb.vEsc;
    }
    if (!Number.isFinite(speed) || !Number.isFinite(radius)
      || !Number.isFinite(vCirc) || !Number.isFinite(vEsc)) return;
    speedRing.push({ t, speed, radius, vCirc, vEsc });
  }

  function sameBody(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    return a.id !== undefined && b.id !== undefined && a.id === b.id;
  }

  function sampleKepler() {
    const bodies = Array.isArray(engineRef && engineRef.bodies) ? engineRef.bodies : [];
    const G = Number(engineRef && engineRef.G);
    const next = [];
    if (bodies.length >= 2 && G > 0) {
      const primary = guidePrimary();
      if (primary) {
        const byId = new Map();
        for (let i = 0; i < bodies.length; i++) {
          const body = bodies[i];
          if (!body || sameBody(body, primary)) continue;
          const ownPrimary = selectPrimarySafe(body, bodies);
          if (!ownPrimary || !sameBody(ownPrimary, primary)) continue;
          const el = computeElementsSafe(body, primary, G);
          if (!isBoundElements(el)) continue;
          const a = Number(el.a);
          const T = Number(el.T);
          if (!(Number.isFinite(a) && a > 0)) continue;
          if (!(Number.isFinite(T) && T > 0)) continue;
          const id = body.id !== undefined ? body.id : i;
          byId.set(id, { bodyId: id, a, T });
        }
        for (const entry of byId.values()) {
          if (next.length >= maxSamples) break;
          next.push(entry);
        }
      }
    }
    keplerEntries = next;
  }

  function sampleChaos(t) {
    const raw = getDivergence();
    if (raw === null || raw === undefined) return;
    const rawNum = Number(raw);
    if (!Number.isFinite(rawNum)) return;
    const dr = rawNum < 0 ? 0 : rawNum;
    const log10dr = dr > 0 ? Math.log10(dr) : null;
    chaosRing.push({ t, dr, log10dr });
  }

  function sample(force = false) {
    if (disposed || !engineRef) return;
    const t = Number.isFinite(engineRef.simTime) ? engineRef.simTime : 0;
    if (!force && lastSampleTime !== null && t >= lastSampleTime
      && (t - lastSampleTime) < SAMPLE_INTERVAL - 1e-9) {
      return;
    }
    lastSampleTime = t;
    sampleEnergy(t);
    sampleSpeedRadius(t);
    sampleKepler();
    sampleChaos(t);
  }

  // ---- guide primary (kepler reference curve) ----------------------------

  function guidePrimary() {
    const bodies = Array.isArray(engineRef && engineRef.bodies) ? engineRef.bodies : [];
    if (!bodies.length) return null;
    let dominant = null;
    if (engineRef && typeof engineRef.getDominantBody === 'function') {
      try {
        dominant = engineRef.getDominantBody();
      } catch (_) {
        dominant = null;
      }
    }
    if (!dominant) {
      let bestMass = -Infinity;
      for (const b of bodies) {
        if (!b) continue;
        const m = Number(b.mass);
        if (Number.isFinite(m) && m > bestMass) {
          bestMass = m;
          dominant = b;
        }
      }
    }
    if (!dominant) return null;
    const selected = getSelectedBody();
    if (selected && !sameBody(selected, dominant)) {
      const primary = selectPrimarySafe(selected, bodies);
      if (primary && !sameBody(primary, selected)) return primary;
    }
    return dominant;
  }

  function guideMu() {
    const primary = guidePrimary();
    if (!primary) return null;
    const G = Number(engineRef && engineRef.G);
    const m = Number(primary.mass);
    if (!(G > 0) || !(m > 0)) return null;
    return G * m;
  }

  // ---- series / descriptions / exports -----------------------------------

  function getSeries(plotId) {
    if (disposed) return [];
    if (plotId === 'energy') {
      return energyRing.toArray().map((s) => ({
        t: s.t, kinetic: s.kinetic, potential: s.potential, total: s.total,
      }));
    }
    if (plotId === 'speed-radius') {
      return speedRing.toArray().map((s) => ({
        t: s.t, speed: s.speed, radius: s.radius, vCirc: s.vCirc, vEsc: s.vEsc,
      }));
    }
    if (plotId === 'chaos') {
      return chaosRing.toArray().map((s) => ({
        t: s.t, dr: s.dr, log10dr: s.log10dr,
      }));
    }
    if (plotId === 'kepler') {
      return keplerEntries.map((s) => ({ bodyId: s.bodyId, a: s.a, T: s.T }));
    }
    return [];
  }

  function describePlot(plotId) {
    if (disposed || !PLOT_IDS.includes(plotId)) return '';
    if (plotId === 'energy') {
      const series = energyRing.toArray();
      if (!series.length) return 'No energy samples yet';
      const last = series[series.length - 1];
      return `E ${fmtValue(last.total)} · K ${fmtValue(last.kinetic)} · U ${fmtValue(last.potential)}`;
    }
    if (plotId === 'speed-radius') {
      const selected = getSelectedBody();
      if (!selected) return 'Select a body to plot speed / radius';
      const series = speedRing.toArray();
      if (!series.length) return 'Waiting for orbit samples';
      const last = series[series.length - 1];
      const ratio = last.vCirc > 0 ? last.speed / last.vCirc : null;
      const ratioText = ratio !== null && Number.isFinite(ratio) ? ratio.toFixed(2) : '—';
      return `v ${fmtValue(last.speed)} · r ${fmtValue(last.radius)} · v/v_circ ${ratioText}`;
    }
    if (plotId === 'kepler') {
      if (!keplerEntries.length) return 'No bound orbits yet';
      const fit = computeKeplerFit(keplerEntries, guideMu());
      if (fit.n >= 2) {
        const bits = [`n=${fit.n}`];
        if (fit.slope !== null) bits.push(`slope ${fit.slope.toFixed(3)}`);
        if (fit.r2 !== null) bits.push(`R² ${fit.r2.toFixed(4)}`);
        if (fit.ratio !== null) bits.push(`ratio ${fit.ratio.toFixed(3)}`);
        return bits.join(' · ');
      }
      const only = keplerEntries[0];
      return `1 bound orbit · a ${fmtValue(only.a)} · T ${fmtValue(only.T)}`;
    }
    if (plotId === 'chaos') {
      const series = chaosRing.toArray();
      if (!series.length) return 'Waiting for Shadow Twin divergence';
      const last = series[series.length - 1];
      const logText = Number.isFinite(last.log10dr) ? last.log10dr.toFixed(3) : '—';
      return `dr ${fmtValue(last.dr)} · log10 dr ${logText}`;
    }
    return '';
  }

  function resolvePlotId(plotId) {
    if (plotId === undefined || plotId === null) return activePlot;
    return PLOT_IDS.includes(plotId) ? plotId : null;
  }

  function exportCSV(plotId) {
    const id = resolvePlotId(plotId);
    if (!id) return '';
    const header = CSV_HEADERS[id];
    if (!header) return '';
    const series = getSeries(id);
    const lines = [header];
    if (id === 'energy') {
      for (const s of series) {
        lines.push([
          csvNumber(s.t), csvNumber(s.kinetic), csvNumber(s.potential), csvNumber(s.total),
        ].join(','));
      }
    } else if (id === 'speed-radius') {
      for (const s of series) {
        lines.push([
          csvNumber(s.t), csvNumber(s.speed), csvNumber(s.radius),
          csvNumber(s.vCirc), csvNumber(s.vEsc),
        ].join(','));
      }
    } else if (id === 'chaos') {
      for (const s of series) {
        lines.push([csvNumber(s.t), csvNumber(s.dr), csvNumber(s.log10dr)].join(','));
      }
    } else if (id === 'kepler') {
      for (const s of series) {
        const a = Number(s.a);
        const T = Number(s.T);
        const T2 = Number.isFinite(T) ? T * T : NaN;
        const a3 = Number.isFinite(a) ? a * a * a : NaN;
        lines.push([
          csvEscape(s.bodyId), csvNumber(a), csvNumber(T), csvNumber(T2), csvNumber(a3),
        ].join(','));
      }
    }
    return lines.join('\n');
  }

  function exportJSON() {
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      simTime: engineRef && Number.isFinite(engineRef.simTime) ? engineRef.simTime : 0,
      plots: {
        energy: getSeries('energy'),
        'speed-radius': getSeries('speed-radius'),
        kepler: getSeries('kepler'),
        chaos: getSeries('chaos'),
      },
    };
  }

  function downloadBlob(filename, text, mime) {
    if (typeof document === 'undefined' || typeof Blob === 'undefined') return false;
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return false;
    if (!document || typeof document.createElement !== 'function') return false;
    let url = null;
    try {
      const blob = new Blob([text], { type: mime });
      url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      if (!a) {
        if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
        return false;
      }
      a.href = url;
      a.download = filename;
      if (a.style) a.style.display = 'none';
      let attached = false;
      if (document.body && typeof document.body.appendChild === 'function') {
        document.body.appendChild(a);
        attached = true;
      }
      if (typeof a.click === 'function') a.click();
      if (attached && typeof document.body.removeChild === 'function') document.body.removeChild(a);
      if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
      return true;
    } catch (_) {
      if (url && typeof URL.revokeObjectURL === 'function') {
        try { URL.revokeObjectURL(url); } catch (__) { /* ignore */ }
      }
      return false;
    }
  }

  function downloadCSV(plotId) {
    const id = resolvePlotId(plotId);
    if (!id) return false;
    try {
      return downloadBlob(`physics-lab-${id}.csv`, exportCSV(id), 'text/csv;charset=utf-8');
    } catch (_) {
      return false;
    }
  }

  function downloadJSON() {
    try {
      return downloadBlob(
        'physics-lab-telemetry.json',
        JSON.stringify(exportJSON(), null, 2),
        'application/json',
      );
    } catch (_) {
      return false;
    }
  }

  // ---- rendering ---------------------------------------------------------

  function render() {
    if (disposed || !visible) return;
    const canvas = canvasRefs[activePlot];
    if (!canvas) return;
    let ctx = null;
    try {
      ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    } catch (_) {
      ctx = null;
    }
    if (!ctx) return;
    const cw = Number(canvas.clientWidth) || 0;
    const ch = Number(canvas.clientHeight) || 0;
    if (!(cw > 0 && ch > 0)) return;
    const dpr = currentDpr();
    const bw = Math.max(1, Math.round(cw * dpr));
    const bh = Math.max(1, Math.round(ch * dpr));
    if (canvas.width !== bw) canvas.width = bw;
    if (canvas.height !== bh) canvas.height = bh;
    if (typeof ctx.setTransform === 'function') ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (typeof ctx.clearRect === 'function') ctx.clearRect(0, 0, cw, ch);

    if (activePlot === 'energy') {
      drawEnergyPlot(ctx, cw, ch, colors, energyRing.toArray());
    } else if (activePlot === 'speed-radius') {
      drawSpeedRadiusPlot(ctx, cw, ch, colors, speedRing.toArray(), !!getSelectedBody());
    } else if (activePlot === 'kepler') {
      drawKeplerPlot(ctx, cw, ch, colors, keplerEntries, guideMu());
    } else if (activePlot === 'chaos') {
      drawChaosPlot(ctx, cw, ch, colors, chaosRing.toArray());
    }
  }

  function resize() {
    if (disposed) return;
    colors = readColors(firstCanvas());
    const dpr = currentDpr();
    for (const id of PLOT_IDS) {
      const canvas = canvasRefs[id];
      if (!canvas) continue;
      const cw = Number(canvas.clientWidth) || 0;
      const ch = Number(canvas.clientHeight) || 0;
      if (!(cw > 0 && ch > 0)) continue;
      const w = Math.max(1, Math.round(cw * dpr));
      const h = Math.max(1, Math.round(ch * dpr));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
    }
  }

  // ---- control -----------------------------------------------------------

  function setActivePlot(id) {
    if (!disposed && PLOT_IDS.includes(id)) activePlot = id;
  }

  function getActivePlot() {
    return activePlot;
  }

  function setVisible(nextVisible) {
    visible = !!nextVisible;
  }

  function clear() {
    energyRing.clear();
    speedRing.clear();
    chaosRing.clear();
    keplerEntries = [];
    lastSampleTime = null;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    energyRing.clear();
    speedRing.clear();
    chaosRing.clear();
    keplerEntries = [];
    canvasRefs = {};
    engineRef = null;
    selectedGetter = null;
    divergenceGetter = null;
    lastSampleTime = null;
  }

  // Initial colour read + HiDPI sizing (read once; resize() re-reads).
  resize();

  return {
    sample,
    render,
    resize,
    setActivePlot,
    getActivePlot,
    setVisible,
    clear,
    getSeries,
    describePlot,
    exportCSV,
    exportJSON,
    downloadCSV,
    downloadJSON,
    dispose,
  };
}
