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
