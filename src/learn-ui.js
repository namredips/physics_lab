// Physics Lab — Learn-mode UI composition (integrator).
//
// Owns the elements declared in index.html: header mode switcher, the
// collapsible Guided Lab drawer (7 Predict → Experiment → Measure →
// Discover labs), the collapsible Telemetry Dock (4 plots + CSV/JSON
// download), the Live Equation Card inside the Inspector, the Rewind /
// Checkpoint bar, the View overlay toggles, and Share-URL encode/decode.
//
// Hard rules (design sec. 0.3 / 7.1):
//  - Never renames existing DOM ids queried by ui.js; new ids are fresh
//    (#mode-learn, #mode-sandbox, #btn-share, #btn-rewind, #btn-checkpoint,
//    #rewind-slider, #lab-sect, #equation-inspector, #telemetry-panel,
//    #tg-vectors, #tg-gravity-well, #tg-kepler-areas, #tg-stability,
//    #tg-launch-preview, #tg-shadow-twin, #learn-live, #mastery-count).
//  - Never writes the legacy "physics-lab-universe" localStorage key; only
//    the mastery store ("physics-lab-mastery-v1") and "physics-lab-mode-v1".
//  - NEVER calls engine.step(); the bootstrap loop and the ui Step button own
//    stepping. Twin advancement happens ONLY through the engine.onStep hook
//    installed here. renderer.update is wrapped exactly once; destroy()
//    restores it and clears the 250 ms uiTick interval.
//
// numbers here never reimplement physics: lab numbers come from curriculum
// evaluate()/formatEquations(), telemetry numbers from the telemetry
// module, and share-state encoding from physics-analytics. The only local
// arithmetic is display formatting.

import {
  LABS, getLab, createLabSession, createMasteryStore, formatEquations,
} from './curriculum.js';
import {
  buildShareURL, decodeExperiment, selectPrimary, computeOrbitalElements,
} from './physics-analytics.js';
import { PLOT_IDS } from './telemetry.js';

const $ = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);

const MODE_STORAGE_KEY = 'physics-lab-mode-v1';
const REDUCED = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
  : false;

const OVERLAY_TOGGLE_IDS = {
  vectors: 'tg-vectors',
  potential: 'tg-gravity-well',
  sector: 'tg-kepler-areas',
  stability: 'tg-stability',
  ghost: 'tg-launch-preview',
  twin: 'tg-shadow-twin',
};

const PLOT_LABELS = {
  energy: 'Energy',
  'speed-radius': 'Speed × Radius',
  kepler: 'Kepler 3rd',
  chaos: 'Chaos',
};

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmt(v) {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e6 || a < 1e-3)) return v.toExponential(2);
  if (a >= 1000) return v.toFixed(0);
  if (a >= 100) return v.toFixed(1);
  if (a >= 1) return v.toFixed(2);
  return v.toFixed(3);
}

function bodyById(bodies, id) {
  if (id == null || !Array.isArray(bodies)) return null;
  return bodies.find((b) => b && String(b.id) === String(id)) || null;
}

function vec3(v, fallback = [0, 0, 0]) {
  return Array.isArray(v) && v.length >= 3 && v.every(Number.isFinite)
    ? [v[0], v[1], v[2]] : fallback.slice();
}

function isTypingTarget(t) {
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA'
    || t.tagName === 'SELECT' || t.isContentEditable);
}

/**
 * Wire Learn mode around the existing sandbox.
 * ctx = { engine, renderer, ui, overlays, telemetry, twin, ring, mastery }
 *   — overlays/telemetry/twin may be null: the corresponding controls
 *     disable and nothing throws.
 * @returns learnApi (see the module contract in the design doc)
 */
export function initLearnUI(ctx) {
  const c = ctx || {};
  const engine = c.engine || {};
  const renderer = c.renderer || {};
  const ui = c.ui || {};
  const overlays = c.overlays || null;
  const telemetry = c.telemetry || null;
  const twin = c.twin || null;
  const ring = c.ring || null;
  const mastery = c.mastery || createMasteryStore();

  const bodies = () => (Array.isArray(engine.bodies) ? engine.bodies : []);

  function toast(msg, ms = 2800) {
    if (ui && typeof ui.showToast === 'function') { ui.showToast(msg, ms); return; }
    const el = $('toast');
    if (!el) return;
    el.textContent = String(msg);
    el.classList.add('show');
    el.hidden = false;
    setTimeout(() => el.classList.remove('show'), ms);
  }

  // ------------------------------------------------------------------
  // Mode (Learn / Sandbox)
  // ------------------------------------------------------------------
  let mode = 'learn';
  try {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(MODE_STORAGE_KEY) : null;
    if (saved === 'sandbox' || saved === 'learn') mode = saved;
  } catch (_) { /* private mode: default to learn */ }

  // ------------------------------------------------------------------
  // Selected body (polled each uiTick)
  // ------------------------------------------------------------------
  function selectedIdNow() {
    try {
      if (renderer && renderer.selectedId != null && renderer.selectedId !== '') return renderer.selectedId;
    } catch (_) { /* fall through */ }
    try {
      if (ui.state && ui.state.selectedId != null) return ui.state.selectedId;
    } catch (_) { /* fall through */ }
    return null;
  }
  function selectedBodyNow() {
    return bodyById(bodies(), selectedIdNow());
  }

  // ------------------------------------------------------------------
  // Live Equation Card (inside the Inspector)
  // Position-independent equations for ANY selected body, computed from
  // analytics two-body elements + published curriculum formatters. A lab's
  // own equations are appended while that lab is active.
  // ------------------------------------------------------------------
  const equationEl = $('equation-inspector');
  let equationBodyOverride = undefined; // undefined = track selection
  let equationCacheKey = '';

  function genericEquations(body) {
    const G = Number.isFinite(engine.G) && engine.G > 0 ? engine.G : 60;
    const primary = body ? selectPrimary(body, bodies()) : null;
    const el = body && primary ? computeOrbitalElements(body, primary, G) : null;
    const r = el && Number.isFinite(el.r) ? el.r : null;
    const speed = el && Number.isFinite(el.speed) ? el.speed
      : (body && Array.isArray(body.vel) ? Math.hypot(body.vel[0], body.vel[1], body.vel[2]) : null);
    const M = primary ? primary.mass : null;
    const mu = Number.isFinite(M) && r ? G * M : null;
    const vCirc = mu && r ? Math.sqrt(mu / r) : null;
    const vRatio = vCirc && speed != null ? speed / vCirc : null;
    const row = (heading, rendered, intuition, units) => ({
      id: heading, heading, rendered, intuition, units: units || {}, values: {},
    });
    return [
      row(
        "Newton's law of gravity",
        `g = G·M / r² = ${fmt(G)} × ${fmt(M)} / ${fmt(r)}² = ${fmt(mu && r ? mu / (r * r) : null)} sim-u/s²`,
        'Gravity weakens with the square of distance: double the separation and the pull drops to a quarter.',
        { g: 'sim-u/s²', r: 'sim-u' },
      ),
      row(
        'Circular orbital speed',
        `v_circ = √(G·M / r) = √(${fmt(G)} × ${fmt(M)} / ${fmt(r)}) = ${fmt(vCirc)} sim-u/s`,
        'A circular orbit is a permanent fall: sideways speed exactly bent by gravity.',
        { vCirc: 'sim-u/s' },
      ),
      row(
        'Orbital energy',
        `ε = v²/2 − G·M/r = ${fmt(speed != null ? speed * speed / 2 : null)} − ${fmt(mu && r ? mu / r : null)} = ${fmt(el && Number.isFinite(el.specificEnergy) ? el.specificEnergy : null)}${el ? ` (${el.classification})` : ''}`,
        'Negative ε stays bound; zero is the escape knife-edge; positive coasts away forever.',
        { ε: 'sim-u²/s²' },
      ),
      row(
        "Kepler's third law",
        `T = 2π√(a³ / (G·M)) = ${fmt(el && Number.isFinite(el.T) ? 2 * Math.PI * Math.sqrt(Math.max(0, (el.a || 0) ** 3) / Math.max(mu || 1, 1e-12)) : null)} sim-s (a = ${fmt(el && Number.isFinite(el.a) ? el.a : null)} sim-u)`,
        'Period² grows with a³ — measure the orbit size and you know its clock.',
        { T: 'sim-s', a: 'sim-u' },
      ),
      row(
        'Speed check',
        `v / v_circ = ${fmt(vRatio)}${vRatio != null ? (vRatio > 1.35 ? ' — above circular, heading outward' : vRatio < 0.65 ? ' — well below circular, falling inward' : ' — near-circular orbit') : ''}`,
        '1.00 is circular, ~1.41 is escape speed for this distance.',
        {},
      ),
    ];
  }

  function liveEquationRows(body) {
    const rows = genericEquations(body);
    if (session && session.lab) {
      const eqs = formatEquations(session.lab.equations || [], {
        engine,
        bodies: bodies(),
        simTime: engine.simTime,
        getBody: (id) => (typeof engine.getBody === 'function'
          ? engine.getBody(id) : bodyById(bodies(), id)),
        latched: new Set(),
        samples: [],
        metrics: {},
        lab: session.lab,
        session,
      });
      for (const eq of eqs) rows.push(eq);
    }
    return rows;
  }

  function refreshEquationCard(force = false) {
    if (!equationEl) return;
    const body = equationBodyOverride !== undefined
      ? bodyById(bodies(), equationBodyOverride)
      : selectedBodyNow();
    const rows = body ? liveEquationRows(body) : [];
    const key = `${body ? String(body.id) : 'none'}|${rows.map((r) => r.rendered).join('|')}`;
    if (!force && key === equationCacheKey) return;
    equationCacheKey = key;
    if (!body) {
      equationEl.innerHTML = '<p class="hint">Select a body to see live numbers substituted into its physics.</p>';
      return;
    }
    const primary = selectPrimary(body, bodies());
    const head = `<div class="eq-head"><span class="eq-title">${esc(body.name || 'Body')}</span>`
      + `<span class="eq-sub">${esc(body.type || '')}${primary ? ` around ${esc(primary.name || 'primary')}` : ''}</span></div>`;
    const cards = rows.map((eq) => {
      const units = eq.units && Object.keys(eq.units).length
        ? `<div class="eq-units">${Object.entries(eq.units).map(([k, u]) => `${esc(k)}: ${esc(u)}`).join(' · ')}</div>`
        : '';
      return `<div class="eq-card"><h4>${esc(eq.heading)}</h4>`
        + `<div class="eq-rendered">${esc(eq.rendered)}</div>`
        + (eq.intuition ? `<p class="eq-intuition">${esc(eq.intuition)}</p>` : '')
        + units + '</div>';
    }).join('');
    equationEl.innerHTML = head + cards;
  }

  // ------------------------------------------------------------------
  // Overlay toggles (View section) + lab hints
  // ------------------------------------------------------------------
  const VIEW_DEFAULTS = {
    vectors: false, potential: false, sector: false,
    stability: false, ghost: false, twin: false,
  };
  const viewState = { ...VIEW_DEFAULTS };

  function ensureOverlaysEnabled() {
    if (!overlays) return false;
    try { overlays.setEnabled(true); } catch (_) { /* ignore */ }
    return true;
  }

  function applyViewState(state) {
    if (!overlays) return;
    const anyOn = Object.values(state).some(Boolean);
    ensureOverlaysEnabled();
    try { overlays.setEnabled(anyOn); } catch (_) { /* ignore */ }
    try {
      overlays.setShowArrows({
        velocity: !!state.vectors,
        acceleration: !!state.vectors,
        force: !!state.vectors,
      });
    } catch (_) { /* ignore */ }
    try { overlays.setShowPotential(!!state.potential); } catch (_) { /* ignore */ }
    try { overlays.setShowKeplerSector(!!state.sector); } catch (_) { /* ignore */ }
    try {
      overlays.setShowIndicators({
        hill: !!state.stability,
        roche: !!state.stability,
        lagrange: !!state.stability,
        habitableZone: !!state.stability,
        barycenter: !!state.stability,
      });
    } catch (_) { /* ignore */ }
    try { overlays.setShowGhostArc(!!state.ghost); } catch (_) { /* ignore */ }
    try { overlays.setShadowTwin(state.twin ? twin : null); } catch (_) { /* ignore */ }
    try { overlays.setDragLaunchEnabled(!!state.ghost && ui.state?.placeMode !== true); } catch (_) { /* ignore */ }
    // Habitable-zone annulus needs a reference distance; use the selected
    // body's orbital radius (or the innermost orbiting body) when available.
    try {
      const sel = selectedBodyNow();
      const ref = sel ? selectPrimary(sel, bodies()) : null;
      const dist = sel && ref ? Math.hypot(sel.pos[0] - ref.pos[0], sel.pos[1] - ref.pos[1], sel.pos[2] - ref.pos[2]) : null;
      overlays.setHabitableReference(state.stability && dist ? dist : null);
    } catch (_) { /* ignore */ }
  }

  function syncViewCheckboxes() {
    for (const [key, id] of Object.entries(OVERLAY_TOGGLE_IDS)) {
      const el = $(id);
      if (el) el.checked = !!viewState[key];
    }
  }

  function applyOverlaysHint(hint) {
    if (!hint || !overlays) return;
    const arrows = hint.arrows || {};
    viewState.vectors = !!(arrows.velocity || arrows.acceleration || arrows.force);
    viewState.potential = !!hint.potential;
    viewState.sector = !!hint.sector;
    const ind = hint.indicators || {};
    viewState.stability = !!(ind.hill || ind.roche || ind.lagrange || ind.habitableZone || ind.barycenter);
    viewState.twin = !!hint.twin;
    // ghost (launch preview) is user-controlled; hints never force it on.
    syncViewCheckboxes();
    applyViewState(viewState);
  }

  function refreshHabitableReference() {
    if (!overlays || !viewState.stability) return;
    try {
      const sel = selectedBodyNow();
      const ref = sel ? selectPrimary(sel, bodies()) : null;
      const dist = sel && ref
        ? Math.hypot(sel.pos[0] - ref.pos[0], sel.pos[1] - ref.pos[1], sel.pos[2] - ref.pos[2]) : null;
      overlays.setHabitableReference(dist || null);
    } catch (_) { /* ignore */ }
  }

  // ------------------------------------------------------------------
  // Guided labs
  // ------------------------------------------------------------------
  let session = null;
  let activeLabId = null;
  let lastEval = null;
  let completedThisOpen = false;
  let currentPredictionChoice = null;

  const labSectEl = $('lab-sect');
  const labListEl = $('lab-list');
  const labCardEl = $('lab-card');
  const labTitleEl = $('lab-title');
  const labConceptEl = $('lab-concept');
  const labPhaseEl = $('lab-phase');
  const labPredictEl = $('lab-predict');
  const labCriteriaEl = $('lab-criteria');
  const labProgressEl = $('lab-progress');
  const labActionsEl = $('lab-actions');
  const labDebriefEl = $('lab-debrief');
  const labCloseBtn = $('btn-lab-close');
  const masteryEl = $('mastery-count');
  const liveEl = $('learn-live');

  function announce(text) {
    if (liveEl) liveEl.textContent = String(text || '');
  }

  function refreshMasteryHeader() {
    const done = LABS.filter((lab) => {
      try { return mastery.isComplete(lab.id); } catch (_) { return false; }
    }).length;
    if (masteryEl) masteryEl.textContent = `${done} / ${LABS.length} labs mastered`;
    // Per-lab state chips in the drawer list.
    if (labListEl) {
      labListEl.querySelectorAll('.lab-row').forEach((row) => {
        const id = row.dataset.labId;
        const chip = row.querySelector('.lab-state');
        if (!chip || !id) return;
        let st = 'Not started';
        try {
          if (mastery.isComplete(id)) st = 'Mastered ✓';
          else if (mastery.getState().labs[id] && mastery.getState().labs[id].bestProgress > 0) st = 'In progress';
        } catch (_) { /* ignore */ }
        chip.textContent = st;
        row.classList.toggle('done', st.startsWith('Mastered'));
        row.classList.toggle('active', id === activeLabId);
      });
    }
  }

  function buildLabList() {
    if (!labListEl) return;
    labListEl.innerHTML = LABS.map((lab, i) => (
      `<button type="button" class="lab-row" data-lab-id="${esc(lab.id)}" `
      + `aria-label="Open lab ${lab.order}: ${esc(lab.title)} (shortcut ${i + 1})">`
      + `<span class="lab-order">${lab.order}</span>`
      + `<span class="lab-row-main"><span class="lab-row-title">${esc(lab.title)}</span>`
      + `<span class="lab-row-meta">${esc(lab.concept)} · ~${lab.minutes} min</span></span>`
      + `<span class="lab-state">Not started</span></button>`
    )).join('');
    labListEl.querySelectorAll('.lab-row').forEach((row) => {
      row.addEventListener('click', () => openLab(row.dataset.labId));
    });
    refreshMasteryHeader();
  }

  function setLabCardVisible(visible) {
    if (labCardEl) labCardEl.hidden = !visible;
    if (labSectEl) labSectEl.open = true;
    if (visible && labSectEl) labSectEl.classList.add('lab-open');
  }

  function renderPrediction(lab) {
    if (!labPredictEl) return;
    const chosen = session && session.getState ? session.getState().prediction : null;
    const q = lab.prediction.question;
    const choices = lab.prediction.choices.map((ch) => {
      const locked = !!chosen;
      const marked = chosen && chosen.choiceId === ch.id;
      const correct = locked && lab.prediction.correctChoiceId === ch.id;
      const cls = ['pred-choice', marked ? 'chosen' : '', correct ? 'correct' : ''].filter(Boolean).join(' ');
      return `<button type="button" class="${cls}" data-choice="${esc(ch.id)}" `
        + `${locked ? 'disabled' : ''} aria-pressed="${marked ? 'true' : 'false'}">${esc(ch.label)}</button>`;
    }).join('');
    labPredictEl.innerHTML = `<h4>Predict</h4><p class="lab-q">${esc(q)}</p>`
      + `<div class="pred-choices" role="group" aria-label="Prediction choices">${choices}</div>`
      + (chosen
        ? `<p class="hint">${chosen.correct ? 'Prediction locked — correct. Now run the experiment.' : 'Prediction locked. Run the experiment and see what the universe says.'}</p>`
        : '<p class="hint">Pick one, then press Continue. The simulation is paused until you commit.</p>');
    labPredictEl.querySelectorAll('.pred-choice').forEach((btn) => {
      btn.addEventListener('click', () => {
        currentPredictionChoice = btn.dataset.choice;
        labPredictEl.querySelectorAll('.pred-choice').forEach((b) => {
          b.classList.toggle('chosen', b === btn);
          b.setAttribute('aria-pressed', String(b === btn));
        });
        const cont = $('btn-lab-continue');
        if (cont) cont.disabled = false;
      });
    });
  }

  function renderCriteria(ev) {
    if (!labCriteriaEl || !ev) return;
    const phaseLabel = {
      predict: 'Predict', experiment: 'Experiment', measure: 'Measure',
      discover: 'Discover', complete: 'Complete',
    }[ev.phase] || ev.phase;
    if (labPhaseEl) {
      labPhaseEl.textContent = `Phase: ${phaseLabel}`;
      labPhaseEl.className = `lab-phase phase-${ev.phase}`;
    }
    labCriteriaEl.innerHTML = (ev.criteria || []).map((crit) => (
      `<div class="crit-row ${crit.met ? 'met' : ''}">`
      + `<span class="crit-check" aria-hidden="true">${crit.met ? '✓' : '○'}</span>`
      + `<span class="crit-body"><span class="crit-label">${esc(crit.label)}</span>`
      + (crit.detail ? `<span class="crit-detail">${esc(crit.detail)}</span>` : '')
      + '</span></div>'
    )).join('');
    if (labProgressEl) {
      const pct = Math.round((ev.progress || 0) * 100);
      labProgressEl.innerHTML = `<div class="progress-track" role="progressbar" aria-valuenow="${pct}" `
        + `aria-valuemin="0" aria-valuemax="100" aria-label="Lab progress"><div class="progress-fill" style="width:${pct}%"></div></div>`
        + `<span class="progress-text">${pct}% — ${(ev.criteria || []).filter((x) => x.met).length} / ${(ev.criteria || []).length} checks</span>`;
    }
  }

  function renderDebrief(lab) {
    if (!labDebriefEl) return;
    const d = lab.debrief || {};
    const paras = (d.paragraphs || []).map((p) => `<p>${esc(p)}</p>`).join('');
    labDebriefEl.innerHTML = `<h4>${esc(d.heading || 'What you just discovered')}</h4>${paras}`
      + (d.takeaway ? `<p class="takeaway">${esc(d.takeaway)}</p>` : '')
      + (d.nextExperiment ? `<p class="hint">Next: ${esc(d.nextExperiment)}</p>` : '');
    labDebriefEl.hidden = false;
  }

  function renderLabActions(lab) {
    if (!labActionsEl) return;
    labActionsEl.innerHTML = (lab.actions || []).map((a) => (
      `<button type="button" class="btn lab-action" data-action="${esc(a.id)}">${esc(a.label)}</button>`
    )).join('');
    labActionsEl.querySelectorAll('.lab-action').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!session) return;
        const ok = session.applyAction(btn.dataset.action, {
          engine, session, twin, overlays, ui, renderer,
        });
        if (ok !== false) {
          // Lab actions teleport / relaunch bodies: drop stale trails and
          // ghost arcs so the new setup reads cleanly.
          try { renderer.clearTrails?.(); } catch (_) { /* ignore */ }
          try { overlays?.clearGhostLaunch?.(); } catch (_) { /* ignore */ }
          frameLabCamera(session.lab, true);
          refreshLab();
        }
      });
    });
  }

  function frameLabCamera(lab, instant = false) {
    if (!lab || !lab.camera) return;
    const focusKey = lab.camera.focusKey;
    // setup() returns { ids, selectedId }; camera.focusKey names a key in
    // that ids map. Fall back to the selected body, then the lab probe.
    let body = null;
    if (session && session.ids && focusKey && session.ids[focusKey] != null) {
      body = bodyById(bodies(), session.ids[focusKey]);
    }
    if (!body) body = selectedBodyNow();
    if (!body) return;
    const target = vec3(body.pos);
    const dist = Number.isFinite(lab.camera.distance) && lab.camera.distance > 0
      ? lab.camera.distance : 380;
    let dir;
    try {
      const camPos = renderer.camera && renderer.camera.position
        ? [renderer.camera.position.x, renderer.camera.position.y, renderer.camera.position.z] : null;
      dir = camPos
        ? [camPos[0] - target[0], camPos[1] - target[1], camPos[2] - target[2]]
        : [0.35, 0.45, 0.85];
    } catch (_) { dir = [0.35, 0.45, 0.85]; }
    const len = Math.hypot(dir[0], dir[1], dir[2]) || 1;
    dir = [dir[0] / len, dir[1] / len, dir[2] / len];
    if (Math.abs(dir[1]) > 0.95) dir = [0.35, 0.45, 0.85];
    const pos = [target[0] + dir[0] * dist, target[1] + dir[1] * dist, target[2] + dir[2] * dist];
    const seconds = instant || REDUCED ? 0 : 1.1;
    try {
      if (typeof renderer.flyTo === 'function') renderer.flyTo(pos, target, seconds);
      else if (typeof renderer.cancelFlight === 'function') renderer.cancelFlight();
    } catch (_) { /* ignore */ }
  }

  function refreshLab() {
    if (!session) return;
    const ev = session.evaluate();
    lastEval = ev;
    const lab = session.lab;
    renderPrediction(lab);
    renderCriteria(ev);
    if (ev.complete && !completedThisOpen) {
      completedThisOpen = true;
      const st = session.getState ? session.getState() : {};
      const correct = st.prediction ? !!st.prediction.correct : null;
      try { mastery.record(lab.id, { predictionCorrect: correct }); } catch (_) { /* ignore */ }
      toast(`Lab complete: ${lab.title}`, 4200);
      announce(`Lab complete: ${lab.title}`);
      renderDebrief(lab);
      refreshMasteryHeader();
    } else if (ev.phase === 'discover' || ev.phase === 'complete') {
      renderDebrief(lab);
    }
    const contWrap = $('lab-continue-row');
    if (contWrap) {
      const locked = !!(session.getState && session.getState().prediction);
      contWrap.hidden = locked;
      const cont = $('btn-lab-continue');
      if (cont) cont.disabled = !currentPredictionChoice && !locked;
    }
  }

  function openLab(id, opts = {}) {
    const lab = getLab(id);
    if (!lab) { toast(`Unknown lab: ${id}`); return; }
    try { ui.cancelTour?.('lab'); } catch (_) { /* ignore */ }
    setMode('learn', { silent: true });
    session = createLabSession(lab.id, engine, { twin: lab.id === 'chaos' ? twin : null });
    activeLabId = lab.id;
    completedThisOpen = false;
    currentPredictionChoice = null;
    const setupResult = lab.setup(engine, {
      loadPreset: (key) => {
        try { engine.loadPreset(key); } catch (_) { /* ignore */ }
        return engine.bodies;
      },
    }) || {};
    session.ids = setupResult.ids || {};
    const selId = setupResult.selectedId != null ? setupResult.selectedId : null;
    if (selId != null) {
      try { if (typeof ui.select === 'function') ui.select(bodyById(bodies(), selId)); } catch (_) { /* ignore */ }
      try { renderer.selectedId = selId; } catch (_) { /* ignore */ }
    }
    try { renderer.clearTrails?.(); } catch (_) { /* ignore */ }
    if (lab.overlaysHint) applyOverlaysHint(lab.overlaysHint);
    if (telemetry && lab.telemetryPlot && PLOT_IDS.includes(lab.telemetryPlot)) {
      try { telemetry.setActivePlot(lab.telemetryPlot); } catch (_) { /* ignore */ }
      try { telemetry.clear(); } catch (_) { /* ignore */ }
      syncTelemetryTabs();
    }
    try { ring?.clear(); } catch (_) { /* ignore */ }
    if (lab.id === 'chaos' && twin) {
      try { twin.resync(); } catch (_) { /* ignore */ }
      try { session.setTwin(twin); } catch (_) { /* ignore */ }
      try { overlays?.setShadowTwin(twin); } catch (_) { /* ignore */ }
    }
    if (labTitleEl) labTitleEl.textContent = `Lab ${lab.order} — ${lab.title}`;
    if (labConceptEl) labConceptEl.textContent = `${lab.concept} · ~${lab.minutes} min`;
    if (labDebriefEl) { labDebriefEl.innerHTML = ''; labDebriefEl.hidden = true; }
    renderLabActions(lab);
    setLabCardVisible(true);
    // Prediction phase pauses the sim; the learner studies the setup, then
    // locks a prediction and presses Continue to resume measuring.
    try { ui.setRunning?.(false); } catch (_) { /* ignore */ }
    refreshLab();
    frameLabCamera(lab, Boolean(opts && opts.fromURL));
    announce(`Lab ${lab.order} opened: ${lab.title}. Make a prediction to begin.`);
    refreshMasteryHeader();
    equationCacheKey = '';
    refreshEquationCard(true);
  }

  function closeLab() {
    if (session && activeLabId === 'chaos' && twin) {
      try { twin.setActive?.(false); } catch (_) { /* ignore */ }
    }
    session = null;
    activeLabId = null;
    lastEval = null;
    completedThisOpen = false;
    currentPredictionChoice = null;
    setLabCardVisible(false);
    if (labDebriefEl) { labDebriefEl.innerHTML = ''; labDebriefEl.hidden = true; }
    // Reset lab-forced overlay hints back to the user's View toggles.
    applyViewState(viewState);
    syncViewCheckboxes();
    refreshMasteryHeader();
  }

  function evaluateLab() {
    if (!session) return null;
    refreshLab();
    return lastEval;
  }

  // Continue button: lock the chosen prediction and resume the sim.
  const continueBtn = $('btn-lab-continue');
  if (continueBtn) {
    continueBtn.addEventListener('click', () => {
      if (!session) return;
      if (currentPredictionChoice) {
        session.choosePrediction(currentPredictionChoice);
        currentPredictionChoice = null;
      }
      try { ui.setRunning?.(true); } catch (_) { /* ignore */ }
      refreshLab();
      const st = session.getState ? session.getState() : {};
      announce(st.prediction && st.prediction.correct
        ? 'Prediction locked — correct. Experiment running.'
        : 'Prediction locked. Experiment running.');
    });
  }
  if (labCloseBtn) labCloseBtn.addEventListener('click', () => closeLab());

  // ------------------------------------------------------------------
  // Telemetry Dock
  // ------------------------------------------------------------------
  const telemetrySectEl = $('telemetry-panel');
  const telemetryTabsEl = $('telemetry-tabs');
  const telemetryStatusEl = $('telemetry-status');
  const telemetryCanvases = {
    energy: $('plot-energy'),
    'speed-radius': $('plot-speed-radius'),
    kepler: $('plot-kepler'),
    chaos: $('plot-chaos'),
  };

  function syncTelemetryTabs() {
    if (!telemetryTabsEl) return;
    const active = telemetry && typeof telemetry.getActivePlot === 'function'
      ? telemetry.getActivePlot() : 'energy';
    telemetryTabsEl.querySelectorAll('.telemetry-tab').forEach((tab) => {
      const on = tab.dataset.plot === active;
      tab.classList.toggle('active', on);
      tab.setAttribute('aria-selected', String(on));
    });
    for (const [id, cv] of Object.entries(telemetryCanvases)) {
      if (cv) cv.hidden = id !== active;
    }
  }

  function buildTelemetryTabs() {
    if (!telemetryTabsEl) return;
    telemetryTabsEl.innerHTML = PLOT_IDS.map((id) => (
      `<button type="button" class="telemetry-tab" data-plot="${esc(id)}" role="tab" `
      + `aria-selected="false">${esc(PLOT_LABELS[id] || id)}</button>`
    )).join('');
    telemetryTabsEl.querySelectorAll('.telemetry-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        if (!telemetry) return;
        try { telemetry.setActivePlot(tab.dataset.plot); } catch (_) { /* ignore */ }
        syncTelemetryTabs();
        if (telemetryStatusEl) telemetryStatusEl.textContent = telemetry.describePlot(tab.dataset.plot);
      });
    });
    syncTelemetryTabs();
  }

  function refreshTelemetry() {
    if (!telemetry) return;
    try { telemetry.sample(); } catch (_) { /* ignore */ }
    try { telemetry.render(); } catch (_) { /* ignore */ }
    if (telemetryStatusEl && typeof telemetry.getActivePlot === 'function') {
      const text = telemetry.describePlot(telemetry.getActivePlot());
      if (text && telemetryStatusEl.textContent !== text) telemetryStatusEl.textContent = text;
    }
  }

  buildLabList();
  buildTelemetryTabs();

  const btnCsv = $('btn-telemetry-csv');
  if (btnCsv) {
    btnCsv.addEventListener('click', () => {
      if (!telemetry) { toast('Telemetry unavailable'); return; }
      const ok = telemetry.downloadCSV();
      toast(ok ? 'Telemetry CSV downloaded' : 'CSV export unavailable', 2200);
    });
  }
  const btnJson = $('btn-telemetry-json');
  if (btnJson) {
    btnJson.addEventListener('click', () => {
      if (!telemetry) { toast('Telemetry unavailable'); return; }
      const ok = telemetry.downloadJSON();
      toast(ok ? 'Telemetry JSON downloaded' : 'JSON export unavailable', 2200);
    });
  }
  if (!telemetry) {
    if (btnCsv) btnCsv.disabled = true;
    if (btnJson) btnJson.disabled = true;
  }

  // ------------------------------------------------------------------
  // Rewind / checkpoints
  // ------------------------------------------------------------------
  const rewindSlider = $('rewind-slider');
  const rewindLabel = $('rewind-label');
  const checkpointListEl = $('checkpoint-list');

  function challengeIsActive() {
    try {
      const wrap = $('challenge-list');
      return !!(wrap && wrap.querySelector('.challenge.active'));
    } catch (_) { return false; }
  }

  function afterRestore() {
    try { renderer.clearTrails?.(); } catch (_) { /* ignore */ }
    try { overlays?.clearGhostLaunch?.(); } catch (_) { /* ignore */ }
    if (twin && twin.isActive && twin.isActive()) {
      try { twin.resync(); } catch (_) { /* ignore */ }
    }
    try { telemetry?.clear(); } catch (_) { /* ignore */ }
    try { session?.onRewind?.(); } catch (_) { /* ignore */ }
    try { ui.resetChallengeTracking?.(); } catch (_) { /* ignore */ }
    equationCacheKey = '';
    refreshEquationCard(true);
    refreshLab();
    refreshRewindUI();
  }

  function rewindStep() {
    if (!ring) { toast('Rewind unavailable'); return false; }
    if (challengeIsActive()) { toast('Finish or reset the active challenge before rewinding'); return false; }
    const snap = ring.stepBack();
    if (!snap) { toast('No earlier snapshot to rewind to'); return false; }
    afterRestore();
    toast(`Rewound to t = ${fmt(snap.simTime)} sim-s`);
    return true;
  }

  function makeCheckpoint() {
    if (!ring) { toast('Checkpoints unavailable'); return null; }
    const name = ring.setCheckpoint();
    refreshRewindUI();
    toast(`Checkpoint saved: ${name} (t = ${fmt(engine.simTime)} sim-s)`);
    return name;
  }

  function restoreCheckpoint(name) {
    if (!ring) return false;
    if (challengeIsActive()) { toast('Finish or reset the active challenge before restoring'); return false; }
    if (!ring.restoreCheckpoint(name)) { toast(`Checkpoint not found: ${name}`); return false; }
    afterRestore();
    toast(`Restored checkpoint: ${name}`);
    return true;
  }

  function refreshRewindUI() {
    const list = ring && typeof ring.list === 'function' ? ring.list() : [];
    if (rewindSlider) {
      rewindSlider.max = String(Math.max(0, list.length - 1));
      if (rewindLabel) {
        const cur = list.length ? list[list.length - 1] : null;
        rewindLabel.textContent = cur
          ? `${list.length} snapshots · latest t = ${fmt(cur.time)} sim-s`
          : 'No snapshots yet — checkpoints capture on demand';
      }
    }
    if (checkpointListEl) {
      const cps = ring && typeof ring.listCheckpoints === 'function' ? ring.listCheckpoints() : [];
      checkpointListEl.innerHTML = cps.length
        ? cps.map((cp) => (
          `<button type="button" class="btn checkpoint-chip" data-checkpoint="${esc(cp.name)}">`
          + `${esc(cp.name)} · t = ${fmt(cp.time)}</button>`
        )).join('')
        : '<span class="hint">No checkpoints yet.</span>';
      checkpointListEl.querySelectorAll('.checkpoint-chip').forEach((chip) => {
        chip.addEventListener('click', () => restoreCheckpoint(chip.dataset.checkpoint));
      });
    }
  }

  const btnRewind = $('btn-rewind');
  if (btnRewind) btnRewind.addEventListener('click', () => rewindStep());
  const btnCheckpoint = $('btn-checkpoint');
  if (btnCheckpoint) btnCheckpoint.addEventListener('click', () => makeCheckpoint());
  if (rewindSlider) {
    rewindSlider.addEventListener('change', () => {
      if (!ring) return;
      if (challengeIsActive()) { toast('Finish or reset the active challenge before rewinding'); refreshRewindUI(); return; }
      const idx = Number(rewindSlider.value);
      if (ring.restoreIndex(idx)) {
        afterRestore();
        toast(`Restored snapshot ${idx + 1} of ${ring.list().length}`);
      }
    });
  }
  if (!ring) {
    if (btnRewind) btnRewind.disabled = true;
    if (btnCheckpoint) btnCheckpoint.disabled = true;
    if (rewindSlider) rewindSlider.disabled = true;
  }

  // ------------------------------------------------------------------
  // Share URL (encode / decode / apply)
  // ------------------------------------------------------------------
  function currentToggleValues() {
    const read = (id) => { const el = $(id); return el ? !!el.checked : null; };
    const out = {};
    const map = {
      trails: 'tg-trails', labels: 'tg-labels', nebula: 'tg-nebula', bloom: 'tg-bloom', bh: 'tg-bh',
    };
    for (const [key, id] of Object.entries(map)) {
      const v = read(id);
      if (v != null) out[key] = v;
    }
    return out;
  }

  function buildExperimentState() {
    let snap = null;
    try { snap = engine.snapshotState({ includeDust: false }); } catch (_) { snap = null; }
    const snapBodies = snap && Array.isArray(snap.bodies) ? snap.bodies : bodies().slice(0, 200);
    const state = {
      v: 1,
      G: Number.isFinite(engine.G) ? engine.G : (snap ? snap.G : undefined),
      softening: Number.isFinite(engine.softening) ? engine.softening : (snap ? snap.softening : undefined),
      theta: Number.isFinite(engine.theta) ? engine.theta : (snap ? snap.theta : undefined),
      simTime: Number.isFinite(engine.simTime) ? engine.simTime : (snap ? snap.simTime : undefined),
      bodies: snapBodies.map((b) => ({
        id: b.id, name: b.name, type: b.type, mass: b.mass, radius: b.radius,
        pos: vec3(b.pos), vel: vec3(b.vel),
        ...(Number.isFinite(b.color) ? { color: b.color } : {}),
        ...(Number.isFinite(b.temperature) ? { temperature: b.temperature } : {}),
        ...(typeof b.rings === 'boolean' ? { rings: b.rings } : {}),
      })),
      selectedId: selectedIdNow(),
      followId: ui.state && ui.state.followId != null ? ui.state.followId : null,
      toggles: currentToggleValues(),
      mode,
      running: ui.isRunning ? ui.isRunning() : undefined,
    };
    const tsEl = $('in-timescale');
    if (tsEl && Number.isFinite(Number(tsEl.value))) state.timescaleSlider = Number(tsEl.value);
    if (activeLabId) {
      const st = session && session.getState ? session.getState() : null;
      state.lab = { id: activeLabId, step: st ? st.latched.length : 0 };
    }
    try {
      const camPos = renderer.camera && renderer.camera.position
        ? [renderer.camera.position.x, renderer.camera.position.y, renderer.camera.position.z] : null;
      const camTg = renderer.controls && renderer.controls.target
        ? [renderer.controls.target.x, renderer.controls.target.y, renderer.controls.target.z] : null;
      if (camPos && camTg) state.camera = { pos: vec3(camPos), target: vec3(camTg) };
    } catch (_) { /* camera optional */ }
    return state;
  }

  function setSliderAndDispatch(id, value) {
    const el = $(id);
    if (!el || !Number.isFinite(value)) return;
    el.value = String(value);
    try { el.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) { /* ignore */ }
    try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) { /* ignore */ }
  }

  function setToggleAndDispatch(id, checked) {
    const el = $(id);
    if (!el || typeof checked !== 'boolean') return;
    if (!!el.checked === checked) return;
    el.checked = checked;
    try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) { /* ignore */ }
  }

  function applyExperiment(state) {
    if (!state || typeof state !== 'object') return false;
    const hasBodies = Array.isArray(state.bodies) && state.bodies.length > 0;
    const wantsLab = state.lab && typeof state.lab.id === 'string' && getLab(state.lab.id);

    if (hasBodies) {
      // Explicit bodies win: restore the exact snapshot (dust omitted, so
      // live dust is untouched).
      const snap = {
        version: 1,
        simTime: Number.isFinite(state.simTime) ? state.simTime : 0,
        G: Number.isFinite(state.G) ? state.G : 60,
        softening: Number.isFinite(state.softening) ? state.softening : 0,
        theta: Number.isFinite(state.theta) ? state.theta : 0.7,
        useBarnesHut: true,
        substeps: 1,
        bodies: state.bodies.map((b) => ({ ...b, pos: vec3(b.pos), vel: vec3(b.vel) })),
      };
      let ok = false;
      try { ok = typeof engine.restoreState === 'function' ? engine.restoreState(snap) : false; } catch (_) { ok = false; }
      if (!ok) return false;
      try { renderer.clearTrails?.(); } catch (_) { /* ignore */ }
    } else if (typeof state.preset === 'string') {
      let ok = false;
      try { ok = typeof ui.loadPreset === 'function' ? ui.loadPreset(state.preset) !== false : false; } catch (_) { ok = false; }
      if (!ok) {
        try { engine.loadPreset?.(state.preset); ok = true; } catch (_) { ok = false; }
      }
      if (!ok) return false;
    }

    if (Number.isFinite(state.G)) setSliderAndDispatch('in-G', state.G);
    if (Number.isFinite(state.softening)) setSliderAndDispatch('in-soft', state.softening);
    if (Number.isFinite(state.theta)) setSliderAndDispatch('in-theta', state.theta);
    if (Number.isFinite(state.timescaleSlider)) setSliderAndDispatch('in-timescale', state.timescaleSlider);
    // Engine-level values (when sliders were absent) still apply.
    if (Number.isFinite(state.G)) { try { engine.G = state.G; } catch (_) { /* ignore */ } }
    if (Number.isFinite(state.softening)) { try { engine.softening = state.softening; } catch (_) { /* ignore */ } }
    if (Number.isFinite(state.theta)) { try { engine.theta = state.theta; } catch (_) { /* ignore */ } }

    if (state.toggles && typeof state.toggles === 'object') {
      setToggleAndDispatch('tg-trails', state.toggles.trails);
      setToggleAndDispatch('tg-labels', state.toggles.labels);
      setToggleAndDispatch('tg-nebula', state.toggles.nebula);
      setToggleAndDispatch('tg-bloom', state.toggles.bloom);
      setToggleAndDispatch('tg-bh', state.toggles.bh);
    }

    if (state.mode === 'learn' || state.mode === 'sandbox') setMode(state.mode, { silent: true });

    if (wantsLab) openLab(state.lab.id, { fromURL: true });

    const selId = state.selectedId != null ? state.selectedId : null;
    if (selId != null) {
      const body = bodyById(bodies(), selId);
      if (body) {
        try { if (typeof ui.select === 'function') ui.select(body); } catch (_) { /* ignore */ }
        try { renderer.selectedId = selId; } catch (_) { /* ignore */ }
      }
    }
    if (state.running === false) { try { ui.setRunning?.(false); } catch (_) { /* ignore */ } }
    if (state.running === true && !session) { try { ui.setRunning?.(True); } catch (_) { /* ignore */ } }

    if (state.camera && typeof renderer.flyTo === 'function') {
      try { renderer.flyTo(vec3(state.camera.pos), vec3(state.camera.target), REDUCED ? 0 : 0.6); } catch (_) { /* ignore */ }
    }
    equationCacheKey = '';
    refreshEquationCard(true);
    refreshRewindUI();
    return true;
  }

  function shareExperiment() {
    let url = '';
    try {
      const base = typeof location !== 'undefined' ? location.href : '';
      url = buildShareURL(buildExperimentState(), base);
    } catch (err) {
      toast(`Share failed: ${err && err.message ? err.message : 'state too large'}`, 3600);
      return '';
    }
    try {
      if (typeof history !== 'undefined' && history.replaceState) {
        history.replaceState(null, '', url);
      }
    } catch (_) { /* ignore */ }
    const done = () => toast('Share link copied — experiment state is in the URL', 3200);
    const fallback = () => toast('Share link is in the address bar', 3200);
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done, fallback);
      } else fallback();
    } catch (_) { fallback(); }
    return url;
  }

  function applyFromHash() {
    let hash = '';
    try { hash = typeof location !== 'undefined' ? (location.hash || '') : ''; } catch (_) { hash = ''; }
    if (!hash || !hash.includes('s=')) return false;
    const state = decodeExperiment(hash);
    if (!state) {
      toast('Shared link could not be read — keeping the current universe', 3600);
      return false;
    }
    const ok = applyExperiment(state);
    if (ok) toast('Shared experiment loaded from the link', 3200);
    else toast('Shared link could not be applied — keeping the current universe', 3600);
    return ok;
  }

  const btnShare = $('btn-share');
  if (btnShare) btnShare.addEventListener('click', () => shareExperiment());

  // ------------------------------------------------------------------
  // Mode switcher
  // ------------------------------------------------------------------
  function setMode(next, opts = {}) {
    mode = next === 'sandbox' ? 'sandbox' : 'learn';
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(MODE_STORAGE_KEY, mode);
    } catch (_) { /* private mode */ }
    const body = typeof document !== 'undefined' ? document.body : null;
    if (body && body.classList) body.classList.toggle('learn-mode', mode === 'learn');
    const bLearn = $('mode-learn');
    const bSandbox = $('mode-sandbox');
    if (bLearn) {
      bLearn.classList.toggle('active', mode === 'learn');
      bLearn.setAttribute('aria-pressed', String(mode === 'learn'));
    }
    if (bSandbox) {
      bSandbox.classList.toggle('active', mode === 'sandbox');
      bSandbox.setAttribute('aria-pressed', String(mode === 'sandbox'));
    }
    if (mode === 'sandbox') {
      // Sandbox is the uncluttered free-play surface: park the lab drawer
      // contents but keep the session resumable; telemetry dock collapses.
      if (labSectEl) labSectEl.open = false;
      if (telemetrySectEl) telemetrySectEl.open = false;
      try { overlays?.setEnabled(false); } catch (_) { /* ignore */ }
    } else {
      if (labSectEl) labSectEl.open = true;
      if (telemetrySectEl) telemetrySectEl.open = true;
      try { overlays?.setEnabled(Object.values(viewState).some(Boolean)); } catch (_) { /* ignore */ }
    }
    if (!opts.silent) {
      toast(mode === 'learn' ? 'Learn mode — guided labs, live equations, telemetry' : 'Sandbox mode — free play', 2200);
    }
  }
  function getMode() { return mode; }

  const btnLearn = $('mode-learn');
  if (btnLearn) btnLearn.addEventListener('click', () => setMode('learn'));
  const btnSandbox = $('mode-sandbox');
  if (btnSandbox) btnSandbox.addEventListener('click', () => setMode('sandbox'));

  // ------------------------------------------------------------------
  // View overlay toggles
  // ------------------------------------------------------------------
  for (const [key, id] of Object.entries(OVERLAY_TOGGLE_IDS)) {
    const el = $(id);
    if (!el) continue;
    if (!overlays) el.disabled = true;
    el.addEventListener('change', () => {
      viewState[key] = !!el.checked;
      if (mode === 'sandbox' && viewState[key]) setMode('learn', { silent: true });
      applyViewState(viewState);
    });
  }
  if (!overlays) {
    for (const id of Object.values(OVERLAY_TOGGLE_IDS)) { const el = $(id); if (el) el.disabled = true; }
  }

  // Drag-to-launch is driven by the overlays module (canvas pointer events,
  // OrbitControls suspended during drag, velocity clamped to 90). When
  // Launch Preview is on, a finished drag spawns the dragged body through
  // the existing ui place-mode path by mirroring into renderer/ui ghosts.
  // The overlays controller reports the launch via its onLaunch option,
  // configured at construction in index.html.

  // ------------------------------------------------------------------
  // Frame loop integration (single owner of wrappers)
  // ------------------------------------------------------------------
  const baseUpdate = typeof renderer.update === 'function' ? renderer.update.bind(renderer) : null;
  let lastSimDt = 0;

  function frameTick(dtReal) {
    lastSimDt = Number.isFinite(dtReal) ? dtReal : 0;
    if (session) {
      try { session.observe(); } catch (_) { /* ignore */ }
    }
  }

  if (baseUpdate) {
    renderer.update = function wrappedUpdate(dt) {
      baseUpdate(dt);
      try { overlays?.update(dt); } catch (_) { /* ignore */ }
      try { frameTick(dt); } catch (_) { /* ignore */ }
    };
  }

  let unsubscribeStep = null;
  if (typeof engine.onStep === 'function') {
    unsubscribeStep = engine.onStep(({ dt }) => {
      try { if (twin && twin.isActive && twin.isActive()) twin.advance(dt); } catch (_) { /* ignore */ }
      try { ring?.captureIfDue(engine.simTime); } catch (_) { /* ignore */ }
    });
  }

  // ------------------------------------------------------------------
  // 250 ms uiTick
  // ------------------------------------------------------------------
  let lastSelectedKey = '__init__';
  let destroyed = false;

  function uiTick() {
    if (destroyed) return;
    // Selection changes: retarget overlays + equation card.
    const selId = selectedIdNow();
    const selKey = selId == null ? 'null' : String(selId);
    if (selKey !== lastSelectedKey) {
      lastSelectedKey = selKey;
      if (overlays) {
        try { overlays.setSelectedBody(selId); } catch (_) { /* ignore */ }
      }
      equationBodyOverride = undefined;
      equationCacheKey = '';
      refreshHabitableReference();
    }
    if (session) {
      try { refreshLab(); } catch (_) { /* never break the tick */ }
    }
    try { refreshEquationCard(); } catch (_) { /* ignore */ }
    try { refreshTelemetry(); } catch (_) { /* ignore */ }
  }

  const uiTickTimer = typeof setInterval === 'function' ? setInterval(uiTick, 250) : null;

  // ------------------------------------------------------------------
  // Keyboard (learn-only additions; same typing guard as ui.js)
  // ------------------------------------------------------------------
  function onKeyDown(e) {
    if (!e || isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    const key = e.key;
    if (key === 'm' || key === 'M') {
      setMode(mode === 'learn' ? 'sandbox' : 'learn');
    } else if (key === 'r' || key === 'R') {
      rewindStep();
    } else if (key === 'c' || key === 'C') {
      makeCheckpoint();
    } else if (/^[1-7]$/.test(key) && mode === 'learn') {
      const lab = LABS[Number(key) - 1];
      if (lab) openLab(lab.id);
    }
  }
  if (typeof document !== 'undefined') document.addEventListener('keydown', onKeyDown);

  // ------------------------------------------------------------------
  // Telemetry resize (dock open/close changes canvas client size)
  // ------------------------------------------------------------------
  function onDetailsToggle() {
    try { telemetry?.resize(); } catch (_) { /* ignore */ }
    try { refreshTelemetry(); } catch (_) { /* ignore */ }
  }
  if (telemetrySectEl) telemetrySectEl.addEventListener('toggle', onDetailsToggle);
  if (labSectEl) labSectEl.addEventListener('toggle', onDetailsToggle);

  // ------------------------------------------------------------------
  // Init: mode, equation card, rewind UI, hash auto-load
  // ------------------------------------------------------------------
  setMode(mode, { silent: true });
  refreshEquationCard(true);
  refreshRewindUI();
  refreshMasteryHeader();
  const hadHash = typeof location !== 'undefined' && location.hash && location.hash.includes('s=');
  if (hadHash) applyFromHash();
  else uiTick();

  function destroy() {
    destroyed = true;
    if (uiTickTimer) clearInterval(uiTickTimer);
    if (typeof document !== 'undefined') document.removeEventListener('keydown', onKeyDown);
    if (typeof unsubscribeStep === 'function') { try { unsubscribeStep(); } catch (_) { /* ignore */ } }
    if (baseUpdate) renderer.update = baseUpdate;
    if (telemetrySectEl) telemetrySectEl.removeEventListener('toggle', onDetailsToggle);
    if (labSectEl) labSectEl.removeEventListener('toggle', onDetailsToggle);
  }

  return {
    setMode,
    getMode,
    openLab,
    closeLab,
    evaluateLab,
    setEquationBody(idOrNull) {
      equationBodyOverride = idOrNull == null ? null : idOrNull;
      equationCacheKey = '';
      refreshEquationCard(true);
    },
    shareExperiment,
    applyExperiment,
    applyFromHash,
    frameTick,
    destroy,
    get lastSimDt() { return lastSimDt; },
  };
}

export default initLearnUI;
