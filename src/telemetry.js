// Physics Lab — telemetry plots. CONTRACT STUB (Builder C owns
// implementation).
//
// Zero dependencies. Imports analytics only. No three. Canvas 2D only;
// no timers of its own (learn-ui drives sample()/render() at 4 Hz).
// Colours read once from CSS custom properties with PRD hex fallbacks
// (--amber #f5a524, --teal #2dd4bf, --ink-dim #8b9bb4, --line #223044,
// --ink #e6edf3), re-read on resize(). Flat fills only: no gradients,
// no shadows. HiDPI: canvas.width = clientWidth*min(dpr,2), ctx scaled
// by setTransform(dpr,0,0,dpr,0,0); zero-size guarded. Reduced motion:
// static redraw (no animation loop in this module at all).

/** The four plot ids, in panel order. */
export const PLOT_IDS = Object.freeze(['energy', 'speed-radius', 'kepler', 'chaos']);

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
  throw new Error('telemetry stub: createTelemetry not implemented (Builder C)');
}
