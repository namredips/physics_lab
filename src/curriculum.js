// Physics Lab — guided-lab curriculum. CONTRACT STUB (Builder B owns
// implementation).
//
// Pure data + session logic. Intended imports for the real module:
//   import { ...analytics fns... } from './physics-analytics.js';
//   import { orbitalSpeed } from './engine.js';
// No three, no DOM (mastery store abstracts storage).
// This stub declares the frozen exports from design sec. 5; Builder B
// fills lab data + session logic without renaming the surface below.

/**
 * The 7 guided labs, in teaching order 1..7. Lab object schema:
 *   { id, title, concept, minutes, order,
 *     setup(engine, helpers) -> { ids:Record<string,id>, selectedId },
 *       // helpers = { loadPreset(key) } (learn-ui injects ui.loadPreset)
 *     prediction: { question, choices:[{id,label}], correctChoiceId },
 *     criteria: [ { id, label, evaluate(sessionCtx)->{met,value,detail} } ],
 *     equations: [ { id, heading, expression ("{T}" placeholders),
 *                    units:{T:"sim-s",...},
 *                    values(sessionCtx)->Record<string,number|string> } ],
 *     actions: [ { id, label, apply(ctx) } ],
 *       // ctx = { engine, session, twin, overlays, ui, renderer }
 *     overlaysHint: { arrows, potential, sector, indicators, twin },
 *     telemetryPlot: "energy"|"speed-radius"|"kepler"|"chaos"|null,
 *     debrief: { heading, paragraphs:string[2..3], takeaway } }
 *
 * Lab ids/order (design sec. 5.1-5.7):
 *   1 keplers-laws      "Kepler's Laws: Areas and Periods"      plot kepler
 *   2 escape-velocity   "Escape Velocity & Orbital Energy"      plot energy
 *   3 slingshot         "Gravity Assist: Stealing Momentum"     plot speed-radius
 *   4 roche-limit       "Tides & the Roche Limit" (honest-model) plot speed-radius
 *   5 lagrange          "Binary Barycentre & Lagrange Points"   plot speed-radius
 *   6 chaos             "Three-Body Chaos & the Shadow Twin"    plot chaos
 *   7 photon-sphere     "Black Hole & the Photon Sphere" (honest) plot energy
 * Debriefs for labs 4 and 7 MUST state the honest-model limits plainly
 * (no tidal fragmentation / no relativistic integration is claimed).
 */
export const LABS = [];

/** @type {Record<string, object>} id -> lab (rebuilt when LABS is filled) */
export const LAB_MAP = {};

/**
 * Look up a lab by id.
 * @param {string} id
 * @returns {object|null}
 */
export function getLab(id) { throw new Error('curriculum stub: getLab not implemented (Builder B)'); }

/**
 * Create a lab session bound to a live engine.
 * session = { lab, phase, prediction:null|{choiceId, correct},
 *   choosePrediction(choiceId), observe(), evaluate()->LabEval,
 *   handleEngineEvent(ev), applyAction(id, ctx), onRewind(),
 *   getState()->{phase, prediction, latched:string[]} }
 * LabEval = { phase:"predict"|"experiment"|"measure"|"discover"|"complete",
 *   criteria:{id,label,met,value,detail}[], progress:0..1 (met/total),
 *   complete:boolean, equationValues:Record<string,number|string> }
 * sessionCtx passed to criteria/equation fns =
 *   { engine, bodies, simTime, getBody(id), tracker (kepler),
 *     latched:Set<string>, samples:{t,logDr}[] }
 * Criteria may latch one-way facts via markDone(ctx,id); latches clear
 * only on onRewind()/reset.
 * @param {string} labId
 * @param {object} engine
 */
export function createLabSession(labId, engine) { throw new Error('curriculum stub: createLabSession not implemented (Builder B)'); }

/**
 * Mastery persistence. Storage key "physics-lab-mastery-v1", schema
 *   { version:1, updatedAt:ISO, labs:{ [id]:{ completedAt, bestProgress,
 *     predictionCorrect:boolean|null } } }
 * Storage failures (private mode) fall back to in-memory silently.
 * Returns { getState(), isComplete(id), record(id,{predictionCorrect}),
 * markComplete(id), completionFraction(), reset() }.
 * @param {Storage|null} [storage=globalThis.localStorage]
 */
export function createMasteryStore(storage) { throw new Error('curriculum stub: createMasteryStore not implemented (Builder B)'); }
