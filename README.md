# Physics Lab

An interactive cosmic-universe simulator that runs in the browser. Physics
Lab is an N-body gravity sandbox: build solar systems, collide galaxies,
slingshot comets around stars, and feed planets to a black hole with a
glowing accretion disk and polar jets. Everything is simulated live —
leapfrog integration with an optional Barnes–Hut octree, momentum-conserving
collisions, and up to 4,000 dust particles forming accretion disks and
galactic spirals.

It opens on a solar-system preset and offers seven preset scenes (solar
system, binary stars, black hole, galaxy collision, three-body chaos,
Earth–Moon, comet shower), a catalog of 32 real objects (from Mercury to
TON 618) that can be spawned into the scene, a gallery of real telescope
images, four guided camera tours, and four challenges (Stable Orbit,
Slingshot, Binary Maker, Black Hole Feast).

Rendering is three.js (0.160.0, loaded from a CDN via an import map) with
ACES tone mapping and bloom: a 125,000-star field, nebula backdrop,
procedurally textured planets, orbit trails, and HTML body labels. There is
no build step; the page is plain HTML plus ES modules in `src/`
(`engine.js` physics, `renderer.js` three.js scene, `catalog.js` data,
`ui.js` controls, `style.css` observatory chrome). An internet connection is
needed on first load for the three.js CDN (and for gallery images, which
fall back to procedural art if offline).

## Start

Requires Node.js (any recent version; no dependencies to install).

```sh
npm start
```

This runs `node server.mjs`, a zero-dependency static server. Then open
<http://localhost:8741/> in a browser.

Run the test suite (engine, analytics, overlays, curriculum, telemetry,
integration) with:

```sh
npm test
```

## Learning Mode

The page opens in **Learn mode** (the header switcher toggles
**Learn / Sandbox**, or press `M`). Sandbox is the original free-play
surface, unchanged; Learn adds four instruments around it:

- **Guided Labs** (left panel, collapsible) — seven labs in teaching order,
  each Predict → Experiment → Measure → Discover: Kepler's Laws, Escape
  Velocity, Gravity Assist (Slingshot), Tides & the Roche Limit, Binary
  Barycentre & Lagrange Points, Three-Body Chaos & the Shadow Twin, and
  Black Hole & the Photon Sphere. Opening a lab pauses the sim behind a
  prediction question; lock a choice, press **Continue**, then work the
  lab action buttons (relaunch / lower / nudge / tighten…) while the
  live checkmarks tick off. Finishing all checks shows the debrief
  takeaways and records mastery (`0 / 7 labs mastered` in the drawer
  header, persisted in the browser). Keys `1`–`7` open labs directly.
- **Live Equation Card** (inside the Inspector) — for the selected body,
  real numbers substituted into Newton's gravity, circular speed, orbital
  energy, Kepler's third law, and a speed-ratio check, each with units
  and a one-line intuition. While a lab is active, that lab's own
  equations append with live values.
- **Learning overlays** (View → Learning overlays) — **Vectors**
  (velocity teal / acceleration jet-blue / force amber arrows on the
  selected body), **Gravity Well** (deformable potential surface),
  **Kepler Areas** (swept equal-area sectors), **Stability Zones** (Hill
  sphere, Roche ring, habitable annulus, L1–L5, barycentre), **Launch
  Preview** (drag in the scene to aim: a dashed ghost arc shows
  bound/escape/impact live, release spawns the body; also drives the
  analytic orbit guide for the selected body), and **Shadow Twin**
  (wireframe ghosts of a perturbed twin universe plus a divergence
  tether). All overlays are dimmed below the bloom threshold and default
  off in Sandbox.
- **Telemetry Dock** (bottom-centre, collapsible) — four live plots,
  sampled at 4 Hz: Energy conservation (kinetic/potential/total),
  Orbit Speed × Radius (vs circular/escape references), Kepler's 3rd
  law (log T² vs a³ with fitted slope/R²), and Chaos divergence
  (log₁₀ of the Shadow Twin separation). **Download CSV / JSON** exports
  the current series.
- **Rewind & Checkpoints** (left panel) — the sim records a snapshot
  every sim-second; **Rewind** (`R`) or the timeline slider steps back,
  **Checkpoint** (`C`) saves a named restore point (click a chip to
  restore). Restoring refuses while a challenge is armed.
- **Share URL** (header) — encodes the whole experiment (bodies,
  sliders, toggles, mode, active lab, camera) into the URL hash
  (`#s=…`), copies the link, and toasts confirmation. Opening a shared
  link auto-loads the experiment; a malformed hash keeps the current
  universe with a toast.

Honest-model notes are stated in the labs themselves: the Roche lab
measures tidal gradients analytically but does not fragment bodies, and
the photon-sphere lab is Newtonian gravity with a geometric reference
radius — no relativistic integration is claimed.

## Controls

- **Camera** — drag to orbit, scroll to zoom, right-drag to pan. The camera
  slowly auto-rotates until you interact (disabled with reduced-motion).
- **Select a body** — click it in the scene. The inspector (right panel)
  shows its type, mass, radius, temperature, speed, distance to the dominant
  body, specific orbital energy (bound/unbound), and estimated period.
  **Follow** tracks it, **Focus** flies to it, **Delete** removes it.
- **Add bodies** — pick a type card (star, planet, moon, black hole, neutron
  star, comet, asteroid swarm), tune name / mass / radius / temperature,
  then **Place in scene** (move to preview, drag to set velocity, release to
  spawn; Esc cancels) or **Spawn on orbit**. **Auto-orbit** gives the new
  body a circular orbit around the heaviest body.
- **Presets** — left panel buttons load whole scenes: Solar, Binary, Black
  Hole, Galaxy Collision, Three Body, Earth Moon, Comet Shower.
- **Real objects** — right panel catalog; click an entry (e.g. Saturn,
  Sagittarius A\*, Andromeda Galaxy) to spawn it on an orbit.
- **Physics sliders** — gravity `G` (5–200), softening, Barnes–Hut θ, and
  simulation speed (0.25×–64×).
- **View toggles** — orbit trails, body labels, nebula backdrop, bloom glow,
  black-hole detail.
- **Header** — live stats (bodies, total mass, energy, FPS, sim time at
  1 sim-second = 10 days); **Pause** / **Step**, ambient **Audio** (off by
  default), **Gallery** of real space images (with “spawn related object”),
  **Save** / **Load** the universe in browser local storage, and **Help**.
- **Tours** — bottom bar: Solar System, Black Hole, Galaxy Collision, Deep
  Field. Scripted camera flights with captions; click the scene or the tour
  button again to stop.
- **Challenges** — left panel tracks Stable Orbit, Slingshot, Binary Maker,
  and Black Hole Feast with live progress.
- **Keyboard** — `Space` pause/resume, `+` / `-` speed, `F` follow selected,
  `Delete` remove selected, `L` labels, `G` gallery, `H` or `?` help, `Esc`
  close dialogs / cancel placement / stop tour.
- **Panels** — collapse arrows hide each side panel; on narrow screens the
  panels become bottom sheets. `prefers-reduced-motion` removes camera
  auto-rotation, star twinkle, and panel animation.
