// Physics Lab — Learn-mode UI composition. CONTRACT STUB (Builder D owns
// implementation; sole DOM/CSS/bootstrap owner).
//
// Intended imports for the real module (design sec. 7):
//   import { ...analytics fns... } from './physics-analytics.js';
//   import { LABS, getLab, createLabSession } from './curriculum.js';
// DOM ids/classes/section structure live in index.html + style.css (also
// Builder D). This stub declares the frozen initLearnUI contract so the
// bootstrap wiring in index.html can be written against it verbatim.
// No three import here: all WebGL surfaces arrive via ctx.renderer /
// ctx.overlays. Never reimplements physics (numbers come from analytics
// and curriculum evaluate()/equationValues).
//
// Hard rules carried into this module (design sec. 0.3 / 7.1):
//  - Never rename existing DOM ids queried by ui.js; new ids are fresh
//    (#mode-toggle, #btn-share, #lab-sect, #equation-inspector,
//    #telemetry-panel, #rewind-bar, #learn-live, ...).
//  - Never write the legacy "physics-lab-universe" localStorage key.
//    New keys: "physics-lab-mastery-v1" (via mastery store) and
//    "physics-lab-mode-v1" only.
//  - Extensions NEVER call engine.step(); the bootstrap loop and the ui
//    Step button own stepping. Twin advancement happens ONLY through
//    engine.onStep(({dt}) => twin.advance(dt)) installed here.
//  - renderer.update is wrapped exactly once; destroy() restores it.

/**
 * Wire Learn mode around the existing sandbox.
 * ctx = { engine, renderer, ui, overlays, telemetry, twin, ring, mastery }
 *   — overlays/telemetry/twin may be null: the corresponding controls
 *     disable and nothing throws.
 *
 * Wiring installed by initLearnUI (single owner of wrappers):
 *  - renderer.update wrapped: baseUpdate(dt); overlays?.update(dt);
 *    frameTick(dt) (frameTick does only session.observe() when a lab is
 *    active). destroy() restores the base update.
 *  - engine.onStep(({dt}) => { if (twin?.isActive()) twin.advance(dt);
 *      ring?.captureIfDue(engine.simTime); }) — the ONLY twin-advance
 *    call site (covers both the bootstrap loop and the ui Step button).
 *  - 250 ms uiTick interval (cleared in destroy): lab evaluate, equation
 *    inspector refresh, telemetry.sample()+render(), rewind slider
 *    refills, mastery header. Selection polled each uiTick:
 *    renderer.selectedId ?? ui.state?.selectedId ?? null.
 *
 * Modes: setMode("learn"|"sandbox") persists "physics-lab-mode-v1",
 * toggles body.learn-mode + aria-pressed on #mode-learn/#mode-sandbox.
 * CSS hides .sandbox-only sections in learn mode. Default: "learn".
 *
 * Lab flow (openLab): ui.cancelTour(); session = createLabSession(...);
 * lab.setup(engine, {loadPreset}); select + frame camera (flyTo seconds
 * = REDUCED ? 0 : 1.1); apply lab.overlaysHint; set telemetry plot +
 * clear; ring.clear(); twin active only for the chaos lab (resync).
 * Prediction phase pauses running and gates Continue until a choice is
 * locked; uiTick drives the criteria checklist/progressbar; action
 * buttons call session.applyAction(id, {engine,session,twin,overlays,
 * ui,renderer}); completion shows the debrief, records mastery, toasts
 * "Lab complete: <title>" (4200 ms) and updates #learn-live. closeLab()
 * resets hints/twin and hides the drawer card.
 *
 * Rewind/checkpoints: shared restore path refuses while a challenge is
 * active (toast + abort); otherwise ring restore + renderer.clearTrails()
 * + twin.resync() (if active) + telemetry.clear() + session?.onRewind()
 * + ui.resetChallengeTracking?.(). Keyboard: m mode, r rewind-step,
 * c checkpoint, 1..7 open lab by order (learn mode only); same typing
 * guard as ui.js; no Escape/Space/+/-/F/Delete/L/G/H.
 *
 * Share/apply: shareExperiment builds ExperimentState from
 * engine.snapshotState({includeDust:false}) + sliders/toggles/mode/lab,
 * analytics.buildShareURL, history.replaceState, clipboard write (toast
 * on success/failure). applyExperiment handles preset vs bodies paths
 * exactly per design 7.1 (ui.loadPreset validation, explicit body ids,
 * DOM value+dispatch for sliders/toggles, openLab with {fromURL:true}
 * when both lab id and bodies are present). applyFromHash toasts once
 * on an invalid non-empty hash and keeps the bootstrap Solar scene.
 *
 * @param {{engine:object, renderer:object, ui:object,
 *   overlays:(object|null), telemetry:(object|null), twin:(object|null),
 *   ring:(object|null), mastery:object}} ctx
 * @returns learnApi:
 *   { setMode(mode:"learn"|"sandbox"):void, getMode():"learn"|"sandbox",
 *     openLab(id:string, opts?:object):void, closeLab():void,
 *     evaluateLab():object|null, setEquationBody(idOrNull):void,
 *     shareExperiment():string /* url *\/,
 *     applyExperiment(state:object):boolean, applyFromHash():boolean,
 *     frameTick(dtReal:number):void, destroy():void,
 *     lastSimDt:number }
 */
export function initLearnUI(ctx) {
  throw new Error('learn-ui stub: initLearnUI not implemented (Builder D)');
}
