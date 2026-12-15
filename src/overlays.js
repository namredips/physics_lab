// Physics Lab — WebGL learning overlays. CONTRACT STUB (Builder C owns
// implementation).
//
// Intended imports for the real module (design sec. 4):
//   import * as THREE from 'three';
//   import { ...analytics fns... } from './physics-analytics.js';
// Never mutates the engine; reads engine.bodies/dust/simTime/G/softening.
// This stub intentionally avoids the bare "three" import so the contract
// file stays loadable in Node tooling; Builder C adds it on implementation.
//
// Bloom discipline (hard): every material colour passes through
// dim(hex) = new THREE.Color(hex).multiplyScalar(0.72) (ColorManagement
// converts to linear; 0.72 keeps luminance under the PRD 0.82 threshold).
// NormalBlending only; depthWrite false on transparent overlays.
// renderOrder bands: potential 2, sector 8, arrows 10, ellipse/ghost 12,
// twin ghosts 14, markers 20, barycentre crosshair 25. No text geometry.
//
// Sandbox default: every overlay OFF (pixel-identical to pre-feature).

/**
 * Create the overlay layer bound to a renderer + engine.
 * opts = { dragLaunchEnabled=false, onLaunch=null,
 *   arrowScale={velocity:2.0, acceleration:30, force:30},
 *   potential={nx:65, nz:65, height:30, opacity:0.35},
 *   potentialBounds="system"|"selected" }.
 *
 * @param {object} renderer renderer.js api ({scene, camera, setControlsEnabled,
 *   screenToWorldOnPlane, projectToScreen?, reducedMotion})
 * @param {object} engine engine.js api ({bodies, dust, simTime, G, softening,
 *   theta, getAccelerations(), getDominantBody()})
 * @param {HTMLCanvasElement} canvas
 * @param {object} [opts]
 * @returns overlaysApi:
 *   { group,                                   // THREE.Group in renderer.scene
 *     update(dtRealSeconds),                   // called by learn-ui wrapper
 *     setEnabled(bool), isEnabled(),
 *     setSelectedBody(idOrNull),               // null = track renderer.selectedId
 *     setArrowTargets(idsOrNull),              // null = selected only (default,
 *                                              // uncluttered); array = explicit set
 *     setShowArrows({velocity?, acceleration?, force?}),
 *     setShowPotential(bool),
 *     setShowKeplerSector(bool),
 *     setShowIndicators({hill?, roche?, lagrange?, habitableZone?, barycenter?}),
 *     setHabitableReference(distanceOrNull),
 *     setGhostLaunch(pos, vel, testRadius=0), clearGhostLaunch(),
 *     setShowGhostArc(bool),
 *     setDragLaunchEnabled(bool),
 *     setShadowTwin(twinOrNull),               // duck-typed {engine, divergence()}
 *     setTetherBody(idOrNull),
 *     dispose() }                              // idempotent
 *
 * Feature notes (design sec. 4):
 *  4.1 Arrows: velocity teal #2dd4bf, accel jet-blue #3b82f6, force amber
 *      #f5a524; clamp(|x|*scale, 4, 120); force offset perpendicular to a
 *      by 1.2*radius; accelerations from engine.getAccelerations() aligned
 *      to engine.bodies order (fallback pairwiseAccelerations on clones);
 *      zero vectors hidden; cap 200 targets.
 *  4.2 Potential mesh: single reusable displaced plane from
 *      samplePotentialGrid; depthNorm=(phi-max)/(min-max) (guard min==max);
 *      y = planeY - depthNorm*height; vertex colours panel-2 -> teal-deep
 *      -> teal; wireframe twin sharing geometry. Rebuild sampler at 4 Hz
 *      or on body-id signature change.
 *  4.3 Kepler sector: ring buffer of last 64 primary-relative positions
 *      (moved > 2 units); triangle fan primary->p_i->p_{i+1}, teal 0.28;
 *      cleared on selection/primary change or jump > 100 units.
 *  4.4 Ghost arc + drag-to-launch: preallocated dashed line (maxPoints*3);
 *      prediction via analytics.predictTrajectory, recomputed on
 *      setGhostLaunch and throttled 2 Hz; colour bound teal / escape amber
 *      / impact danger #ef4444 / timeout by analyticClassification. Drag:
 *      pointerdown only when dragLaunchEnabled; calls
 *      renderer.setControlsEnabled(false); start = screenToWorldOnPlane;
 *      vel = (current-start)*1.0 clamped to speed 90; up calls
 *      opts.onLaunch(pos, vel) (learn-ui spawns; overlays never spawns).
 *      Also draws the analytic dashed ellipse for a selected bound body
 *      when ghost arc is on and no drag prediction exists.
 *  4.5 Indicators at 4 Hz / signature change: Hill ring (teal 0.55), Roche
 *      ring (amber-hot #ff7a1a dimmed, dashed), habitable rings (only with
 *      setHabitableReference), Lagrange spheres (L1/L2 amber, L3 ink-dim,
 *      L4/L5 teal, depthTest false, order 20), barycentre crosshair
 *      (#dbe6f2 dimmed, order 25). Primary from selectPrimary(selected).
 *  4.6 Shadow-twin ghosts: wireframe spheres keyed by body id (ice #a5f3fc,
 *      opacity 0.55, radius*1.15); dashed amber tether live<->twin for
 *      setTetherBody(id) or the most-diverged body by default.
 */
export function createOverlays(renderer, engine, canvas, opts) {
  throw new Error('overlays stub: createOverlays not implemented (Builder C)');
}
