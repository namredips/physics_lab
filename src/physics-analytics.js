// Physics Lab — physics analytics. CONTRACT STUB (Builder B owns implementation).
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
// This stub declares the frozen signatures from design-learning-architecture
// sec. 1 + sec. 3. Implementers replace bodies only; do not rename exports
// or change payload shapes without updating the design contract.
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

import { pairwiseAccelerations, stepBodiesLeapfrog, createEngine } from './engine.js';

// Re-exported for stub consumers; the implementation module may also use
// them internally. (Keeps the import surface explicit for Builder B.)
export const _engineHelpers = { pairwiseAccelerations, stepBodiesLeapfrog, createEngine };

/** Analytics contract version. Bump only on breaking payload changes. */
export const ANALYTICS_VERSION = 1;

/**
 * 3D Euclidean distance between two Vec3-like points.
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number} |a-b|, or 0 on non-finite input
 */
export function dist3(a, b) { throw new Error('physics-analytics stub: dist3 not implemented (Builder B)'); }

/**
 * Deep clone bodies (pos/vel sliced). Input never mutated.
 * @param {Array<object>} bodies
 * @returns {Array<object>} cloned BodyLike[]
 */
export function cloneBodies(bodies) { throw new Error('physics-analytics stub: cloneBodies not implemented (Builder B)'); }

/**
 * Strongest m/d^2 primary excluding self (mirrors ui orbitalStats);
 * ties broken by array order. Null if fewer than 2 bodies.
 * @param {object} body BodyLike
 * @param {Array<object>} bodies
 * @returns {object|null} primary BodyLike or null
 */
export function selectPrimary(body, bodies) { throw new Error('physics-analytics stub: selectPrimary not implemented (Builder B)'); }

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
export function computeOrbitalElements(body, primary, G) { throw new Error('physics-analytics stub: computeOrbitalElements not implemented (Builder B)'); }

/**
 * Flat xyz polyline of the bound-orbit ellipse (primary-centred).
 * [] unless bound. P = periapsisDir; Q = hHat x P; b = a*sqrt(1-e^2).
 * @param {object} body
 * @param {object} primary
 * @param {number} G
 * @param {number} [segments=128]
 * @returns {number[]} flat [x,y,z,...]
 */
export function orbitalEllipsePoints(body, primary, G, segments = 128) { throw new Error('physics-analytics stub: orbitalEllipsePoints not implemented (Builder B)'); }

/**
 * Per-body energy in the inertial frame. K = 0.5*m*v^2; U over all j!=body
 * with the engine softened pair potential -G*m*m_j/sqrt(d2+soft^2).
 * @returns {{kinetic:number, potential:number, total:number}}
 */
export function computeBodyEnergy(body, bodies, G, softening) { throw new Error('physics-analytics stub: computeBodyEnergy not implemented (Builder B)'); }

/**
 * Whole-system energy. MUST equal engine.energyBreakdown() on the same
 * state (test gate, rel 1e-9). Dust excluded.
 * @returns {{kinetic:number, potential:number, total:number}}
 */
export function computeSystemEnergy(bodies, G, softening) { throw new Error('physics-analytics stub: computeSystemEnergy not implemented (Builder B)'); }

/**
 * Instantaneous areal (Kepler 2nd-law) velocity |r x v|/2 in
 * primary-relative coordinates.
 * @returns {number}
 */
export function instantaneousArealVelocity(body, primary) { throw new Error('physics-analytics stub: instantaneousArealVelocity not implemented (Builder B)'); }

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
export function createKeplerSectorTracker(opts) { throw new Error('physics-analytics stub: createKeplerSectorTracker not implemented (Builder B)'); }

/**
 * Gravitational potential Phi = -sum_j G*m_j/sqrt(d2+soft^2) at (x,y,z).
 * Masses <= 0 skipped. excludeId skips one body.
 * @param {Array<object>} bodies
 * @returns {number}
 */
export function samplePotentialAt(bodies, x, y, z, G, softening, excludeId = null) { throw new Error('physics-analytics stub: samplePotentialAt not implemented (Builder B)'); }

/**
 * Analytic gradient of the potential Phi at (x,y,z).
 * @param {Array<object>} bodies
 * @returns {[number,number,number]} Vec3 gradient ([0,0,0] if degenerate)
 */
export function potentialGradientAt(bodies, x, y, z, G, softening, excludeId = null) { throw new Error('physics-analytics stub: potentialGradientAt not implemented (Builder B)'); }

/**
 * Sample Phi on a regular XZ grid (row-major [iz*nx+ix], z increases with
 * iz). opts = { G, softening, centerX, centerZ, halfX, halfDepth, nx, nz,
 * planeY=0, excludeId=null }. nx/nz clamped to [2,129]; total cells capped
 * at 16384 (RangeError beyond). Grid point x = centerX-halfX+2*halfX*ix/(nx-1).
 * @returns {{nx:number,nz:number,centerX:number,centerZ:number,halfX:number,
 *   halfDepth:number,planeY:number,values:Float32Array,min:number,max:number}}
 */
export function samplePotentialGrid(bodies, opts) { throw new Error('physics-analytics stub: samplePotentialGrid not implemented (Builder B)'); }

/**
 * Mass-weighted centre of mass of bodies (or the given id subset).
 * @param {Array<object>} bodies
 * @param {Array<string|number>|null} [ids=null]
 * @returns {[number,number,number]|null} Vec3 or null if no mass
 */
export function barycenter(bodies, ids = null) { throw new Error('physics-analytics stub: barycenter not implemented (Builder B)'); }

/**
 * Hill radius d * (m_orbiter/(3*M_central))^(1/3), d = separation.
 * @returns {number} 0 if invalid
 */
export function hillRadius(central, orbiter) { throw new Error('physics-analytics stub: hillRadius not implemented (Builder B)'); }

/**
 * Roche limit from sim mass+radius densities (rho = m/(4/3*pi*R^3)).
 * fluid: 2.44*R_p*(rho_p/rho_s)^(1/3); rigid: 1.26*R_p*(...)^(1/3).
 * @param {string} [mode="fluid"] "fluid"|"rigid"
 * @returns {number} 0 if invalid
 */
export function rocheLimit(primary, secondary, mode = 'fluid') { throw new Error('physics-analytics stub: rocheLimit not implemented (Builder B)'); }

/**
 * Tidal acceleration magnitudes: near = G*M_p*(1/(d-R_s)^2 - 1/d^2),
 * far = G*M_p*(1/d^2 - 1/(d+R_s)^2), centre = G*M_p/d^2,
 * selfSurfaceGravity = G*m_s/R_s^2.
 * @returns {{near:number, far:number, centre:number, selfSurfaceGravity:number}}
 */
export function tidalAccelerations(primary, secondary, G) { throw new Error('physics-analytics stub: tidalAccelerations not implemented (Builder B)'); }

/**
 * Habitable zone from a luminosity proxy L=(R/12)^2*(T/5800)^4.
 * Returns { inner:0.95*dE*sqrt(L), outer:1.37*dE*sqrt(L), luminosityProxy:L }
 * or null if T<=0, R<=0, or dE<=0. earthDistance is caller-supplied
 * (distance of a reference planet around the same star).
 * @returns {{inner:number, outer:number, luminosityProxy:number}|null}
 */
export function habitableZone(star, earthDistance) { throw new Error('physics-analytics stub: habitableZone not implemented (Builder B)'); }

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
 *   omega:number}|null}  (null-shaped fields when degenerate per contract)
 */
export function lagrangePoints(primary, secondary, G) { throw new Error('physics-analytics stub: lagrangePoints not implemented (Builder B)'); }

/** Frozen predictor defaults (design sec. 3.7). */
export const PREDICTOR_DEFAULTS = Object.freeze({
  dt: 1 / 30, substeps: 2, maxSteps: 6000, maxPoints: 2048,
  escapeRadius: 5000, stride: 1,
});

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
export function predictTrajectory(opts) { throw new Error('physics-analytics stub: predictTrajectory not implemented (Builder B)'); }

/**
 * Shadow-Universe twin: a second engine stepped in lockstep with a small
 * perturbation, for chaos labs. opts = { perturbation=0.005 (relative),
 * bodyId=null, mode="velocity"|"position" }. Internally created via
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
export function createShadowTwin(sourceEngine, opts) { throw new Error('physics-analytics stub: createShadowTwin not implemented (Builder B)'); }

/**
 * Rewind ring buffer of immutable snapshots (dust excluded via
 * snapshotState({includeDust:false})). opts = { capacity=90,
 * intervalSimSeconds=1.0, maxCheckpoints=8 }. FIFO eviction.
 * Returns { captureIfDue(simTime)->Snapshot|null, captureNow()->Snapshot,
 * restoreIndex(i)->boolean, restoreToTime(t)->boolean,
 * stepBack()->Snapshot|null, list()->{index,time,bodyCount}[],
 * setCheckpoint(name)->string, restoreCheckpoint(name)->boolean,
 * listCheckpoints()->{name,time}[], clear(), size, capacity }.
 * The ring performs the engine restore; learn-ui owns the post-restore
 * steps (renderer.clearTrails(), twin.resync(), telemetry.clear()).
 * @param {object} engine
 */
export function createSnapshotRing(engine, opts) { throw new Error('physics-analytics stub: createSnapshotRing not implemented (Builder B)'); }

/**
 * Encode an ExperimentState to "s=<base64url>". Allowlisted fields only ->
 * JSON with quantized numbers (pos/vel 3 decimals, mass/radius/G/etc 4
 * significant decimals) -> UTF-8 -> base64url (no padding). Bodies capped
 * at 200; RangeError if encoded length > 12000 chars (caller falls back
 * to preset-only share).
 * @param {object} state ExperimentState
 * @returns {string}
 */
export function encodeExperiment(state) { throw new Error('physics-analytics stub: encodeExperiment not implemented (Builder B)'); }

/**
 * Decode "#s=...", "s=...", raw base64url, or a full URL containing "#s=".
 * Returns null on ANY malformation: bad base64, JSON error, v!==1,
 * non-finite numbers, unknown preset/lab not matching
 * /^[a-zA-Z0-9_-]{1,32}$/, bodies > 200, payload > 20000 chars. Unknown
 * keys stripped. Pure: no location/history access.
 * @param {string} input
 * @returns {object|null} ExperimentState or null
 */
export function decodeExperiment(input) { throw new Error('physics-analytics stub: decodeExperiment not implemented (Builder B)'); }

/**
 * Build a share URL with the experiment fragment replaced.
 * @param {object} state ExperimentState
 * @param {string} baseUrl full URL or bare origin+path
 * @returns {string}
 */
export function buildShareURL(state, baseUrl) { throw new Error('physics-analytics stub: buildShareURL not implemented (Builder B)'); }
