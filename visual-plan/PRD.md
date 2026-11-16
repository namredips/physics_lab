# Physics Lab — Visual Target PRD

Status: visual source of truth for the browser build.
Stack: three.js 0.160.0 via importmap, ES modules, single WebGL canvas `#scene`.
Look references (targets only, never shipped as textures):

- `refs/blackhole-hero.jpg` — Gargantua-class black hole: pitch-black event
  horizon, thin white-hot photon ring, wide tilted orange accretion disk with
  lensed top/bottom arcs, vertical blue polar jets, teal + rust nebula frame,
  dense small stars.
- `refs/galaxies-vista.jpg` — colliding blue/gold spiral galaxies, purple-gold
  nebula, gold dust lanes, blue-white young-star knots, large ringed teal gas
  giant with moon in the near foreground, very dense multicolor starfield.

The app must read as those two images fused: the black-hole hero is the
centerpiece quality bar; the galaxies vista is the skybox, dust, and
foreground-planet quality bar. Neither reference is to be copied literally;
both define color, contrast, density, and glow.

## 1. Palette (authoritative hex)

All colors below are sRGB hex. Scene code uses these values directly; CSS
uses the same tokens.

| Token | Hex | Use |
| --- | --- | --- |
| `void` | `#020408` | Clear color, page background |
| `deep-space` | `#050a12` | Scene fog base, radial vignette center |
| `panel` | `#0d1117` | Left/right panel fill |
| `panel-2` | `#131a24` | Raised cards, inspector rows |
| `line` | `#223044` | Panel borders, dividers |
| `ink` | `#e6edf3` | Primary text |
| `ink-dim` | `#8b9bb4` | Secondary text, axis labels |
| `amber` | `#f5a524` | Primary accent: active controls, selection, trails head |
| `amber-hot` | `#ff7a1a` | Accretion disk outer, K-star tint, danger/warning |
| `disk-core` | `#fff3d6` | Accretion inner edge, stellar cores |
| `disk-mid` | `#ffb35c` | Accretion mid-band, G-star glow |
| `teal` | `#2dd4bf` | Secondary accent: links, nebula-1, orbit guides |
| `teal-deep` | `#0e7490` | Nebula shadow, gas-giant base |
| `jet-blue` | `#3b82f6` | Polar jets, O/B-star tint, ion tails |
| `jet-core` | `#bfdbfe` | Jet centerline, neutron-star hot spot |
| `neb-rust` | `#9a3b1f` | Nebula warm cloud (hero ref, right frame) |
| `neb-ember` | `#c2410c` | Nebula ember knots |
| `neb-teal` | `#155e75` | Nebula cool cloud (hero ref, left/bottom frame) |
| `neb-gold` | `#b45309` | Galaxy dust lane, vista nebula warm |
| `neb-violet` | `#4c1d95` | Vista nebula only — skybox dust, never UI fill |
| `star-white` | `#f8fafc` | Starfield peak |
| `planet-teal` | `#2a9d8f` | Default gas-giant base |
| `planet-rock` | `#8d6e63` | Rocky/asteroid base |
| `comet-ice` | `#a5f3fc` | Comet coma |
| `danger` | `#ef4444` | Delete, collision flash |

Rules:

- UI chrome uses only `panel`, `panel-2`, `line`, `ink`, `ink-dim`, `amber`,
  `teal`. Nebula violet and rust live only inside the 3D canvas.
- No purple-blue gradient hero anywhere. No `linear-gradient` on panels,
  headers, buttons, or modals. The only gradients allowed are radial glows
  inside shader materials and trail vertex-color fades in WebGL.
- Body `color` (hex number) defaults per type: star `#ffb35c`, planet
  `#2a9d8f`, moon `#cbd5e1`, blackhole `#000000`, neutron `#bfdbfe`,
  comet `#a5f3fc`, asteroid `#8d6e63`.

## 2. Renderer, tone mapping, bloom

| Setting | Value |
| --- | --- |
| `renderer.outputColorSpace` | `THREE.SRGBColorSpace` |
| `renderer.toneMapping` | `THREE.ACESFilmicToneMapping` |
| `renderer.toneMappingExposure` | `1.10` (slider-adjustable 0.6–1.6, default 1.10) |
| `renderer.setClearColor` | `#020408`, alpha 1 |
| Antialias | `true`; `powerPreference: 'high-performance'` |
| Pixel ratio | `min(devicePixelRatio, 2)` |
| Composer | `EffectComposer` → `RenderPass` → `UnrealBloomPass` → `OutputPass` |
| Bloom strength | `1.15` (toggle `#tg-bloom`; off = composer bypassed) |
| Bloom radius | `0.55` |
| Bloom threshold | `0.82` |
| Bloom resolution | `Vector2(w/2, h/2)` — half-res for perf |

Consequences the builders must hit:

- Only pixels above ~0.82 luminance bloom: photon ring (2.2), disk inner
  edge (1.8), stellar cores (1.6), jet core (1.4), galaxy cores (1.2).
  Planets, nebula sprites, and labels must stay below threshold and never
  halo. HDR values above are pre-tonemap emissive intensities.
- With bloom off the scene must still read: the disk inner edge and photon
  ring stay visibly brighter than every other surface by flat color alone.
- `prefers-reduced-motion: reduce` → bloom strength `0.6`, no camera shake,
  no collision flash above 1.0 luminance, twinkle frozen (see §3).

## 3. Starfield

Two nested `THREE.Points` shells plus a sparse hero-star layer. No skybox
image; the field is procedural so parallax works at every zoom.

| Layer | Count | Radius (units) | Point size | Size attenuation |
| --- | --- | --- | --- | --- |
| Far dust | 12,000 | 2,400–3,200 | 1.0–1.8 px | false |
| Mid field | 3,500 | 1,600–2,400 | 1.6–2.8 px | false |
| Hero stars | 220 | 1,600–2,600 | 3.0–4.5 px + sprite cross | false |

- Distribution: uniform on sphere, rejected inside a ±12° galactic-plane
  band replaced by the dust lane (§5) so the sky has structure, not noise.
- Vertex colors: 70% white `#f8fafc`, 12% warm `#fde68a`, 10% blue
  `#bfdbfe`, 5% amber `#f5a524`, 3% red `#fca5a5`. Luminance 0.35–1.0,
  power-law: 60% of stars below 0.55 so the field feels deep, not flat.
- Twinkle: per-star phase in a custom `ShaderMaterial`; amplitude ±18% of
  base alpha, frequency 0.4–1.6 Hz random per star, only on hero layer.
  Far/mid layers static (twinkling 15k points reads as shimmering noise).
  Under `prefers-reduced-motion`, twinkle amplitude = 0.
- Opacity: far 0.85, mid 0.95, hero 1.0. Blending `AdditiveBlending`,
  `depthWrite: false`, round soft sprite (radial falloff in fragment
  shader, no square points at any size).
- Target density in a 1920×1080 screenshot at default camera: ~900–1,400
  visible stars, matching both references (dense but with black sky still
  visible between stars). Never a white snow field.

## 4. Nebula

Technique: 90–130 camera-facing `THREE.Sprite` puffs with a single
procedural radial-noise canvas texture (256×256, value-noise fBm, 4
octaves), tinted per sprite. No loaded images. Toggle: `#tg-nebula`.

| Cluster | Color | Placement | Sprite size | Alpha |
| --- | --- | --- | --- | --- |
| Teal frame (hero ref) | `#155e75` → `#2dd4bf` rim | Left + bottom shell, r 1,900–2,600 | 500–1,100 | 0.05–0.14 |
| Rust frame (hero ref) | `#9a3b1f` → `#c2410c` knots | Right + top-right shell | 500–1,100 | 0.05–0.13 |
| Gold vista wash | `#b45309` | Behind galaxy pair (§5) | 700–1,300 | 0.04–0.09 |
| Violet vista wash | `#4c1d95` | Halo around galaxy pair only | 700–1,300 | 0.03–0.07 |

- Blending `NormalBlending` (additive nebula blows out against stars);
  `depthWrite: false`, render order behind all bodies.
- Each cluster layers 3 depths so cloud edges show bright rims like the
  hero ref's lit teal filaments: dark body sprite + smaller brighter
  offset sprite at 40% size, 60% alpha toward the nearest bright source.
- Nebula never covers the central 40% of the default frame; it frames the
  play area. Peak nebula luminance 0.45 — always darker than any body.
- Slow drift: whole nebula group rotates 0.002 rad/s about Y. Frozen under
  `prefers-reduced-motion`.

## 5. Galaxy dust (backdrop pair)

Two spiral `THREE.Points` galaxies fixed in the far background, echoing
the vista ref's collision. Decorative only — no physics, no labels.

| Galaxy | Points | Radius | Core color | Arm color | Tilt |
| --- | --- | --- | --- | --- | --- |
| Blue spiral | 9,000 | 420 | `#fff3d6` | `#93c5fd` → `#3b82f6` | 62° from face-on |
| Gold spiral | 9,000 | 380 | `#fff3d6` | `#fbbf24` → `#b45309` | 58°, mirrored spin |

- Both centered ~2,200 units behind the play volume, separated by 520
  units, joined by a 1,200-point tidal bridge of mixed blue/gold stars.
- Arms: logarithmic spiral, 2 arms, spin 1.15 rad over radius, arm spread
  0.28 rad Gaussian. Dust lanes: 1,800 darker points (`#1c0a00`, alpha
  0.5, `NormalBlending`) offset 0.12 rad behind each arm's inner edge so
  lanes read as absorption, exactly as in the vista ref.
- Young-star knots: 260 points at 2.5× arm brightness, `#bfdbfe` (blue
  galaxy) / `#fde68a` (gold galaxy), clustered on arms.
- Point size 1.2–3.2 px, soft round sprite, additive. Core emissive 1.2
  (blooms mildly); arms 0.5–0.85 (no bloom). Rotation 0.004 rad/s each,
  opposite directions.

## 6. Bodies — rendering per type

Sim units: positions in scene units, `G = 60`. Visual radius is
display-only and decoupled from mass so planets stay clickable. All bodies
cast no shadows; lighting is emissive + one `PointLight` per star/black
hole (max 4 dynamic lights, nearest win) + `AmbientLight #334155, 0.5`.

### 6.1 Star

- Geometry: `SphereGeometry(radius, 48, 32)`.
- Material: custom `ShaderMaterial` — fBm granulation (3 octaves,
  time-animated, 0.02 t/s) over temperature-tinted base. Temperature
  (K) → tint: 2,800 `#ff7a1a`, 4,500 `#ffb35c`, 5,800 `#fff3d6`, 7,500
  `#f8fafc`, 10,000+ `#bfdbfe`. Limb darkening 0.55 at edge.
- Corona: additive `Sprite`, 4.2× radius, radial falloff `pow(1-r, 2.2)`,
  alpha 0.55, tinted to star color; plus a 2.1× tighter glow at alpha 0.8.
- Emissive intensity 1.6 at core (blooms), surface luminance 0.9–1.3.
- `PointLight(color, 2.0, 0, 0)` — decay 0 in sim units so planets at
  600 units still light; intensity scaled by mass/1000 clamped 0.8–3.0.

### 6.2 Black hole (the hero — highest quality bar)

Toggle `#tg-bh` switches full treatment ↔ simple dark sphere + ring.

| Part | Technique | Numbers |
| --- | --- | --- |
| Event horizon | `SphereGeometry(r, 48, 32)`, `MeshBasicMaterial #000000` | Pure black, luminance 0. Occludes disk behind it |
| Photon ring | `TorusGeometry(1.42r, 0.045r)` billboarded to camera, or ring shader on a camera-facing disc | `#ffffff` emissive 2.2, thickness ~2–3 px on screen |
| Accretion disk | `RingGeometry(1.45r, 3.6r, 128, 1)` + custom shader | Inner `#fff3d6` 1.8 → mid `#ffb35c` 1.1 → outer `#ff7a1a` 0.6 → edge `#7c2d12` 0.25 |
| Disk flow | Shader: radial streak noise, angular speed ∝ r^-1.5, 0.35 rad/s at inner edge | Doppler: approaching side ×1.35 brightness, receding ×0.65 |
| Lensed arcs | Second ring mesh bent over/under the horizon (vertex curve), same shader at 80% brightness | Top arc + bottom arc visible at tilts 50–80°, as in hero ref |
| Polar jets | 2 additive `ConeGeometry` / shader cylinders along spin axis | Length 9r, base radius 0.18r → tip 0.55r, `#3b82f6` edge → `#bfdbfe` core 1.4, alpha 0.5→0 |
| Jet particles | 400 `Points` streaming outward per jet, recycled | Speed 40 u/s, size 1.5–3 px, `#93c5fd` |
| Infall glow | Additive sprite 8r, alpha 0.18, `#ff7a1a` | Soft halo that bloom catches at disk proximity |

- Default disk tilt: 68° from face-on (near edge-on, matching the hero
  ref's dramatic diagonal). Spin axis fixed per body at spawn; disk
  plane ⊥ spin axis. Group slowly precesses 0.01 rad/s for life.
- The horizon must be the darkest pixel cluster in frame and the photon
  ring the brightest thin feature. If bloom is off, ring `#ffffff` flat
  color still wins against disk inner `#fff3d6`.

### 6.3 Neutron star

- Small sphere (visual radius clamped ≥ 1.2 units so it stays visible),
  `ShaderMaterial` near-white `#f8fafc` with blue fringe `#93c5fd`,
  emissive 1.5, rapid rotation 2.5 rad/s.
- Twin lighthouse beams: 2 narrow additive cones (length 14r, half-angle
  7°, `#bfdbfe` core 1.3) from magnetic poles tilted 25° off spin axis,
  sweeping as the body rotates. Beams fade to 0 alpha at tip.
- Magnetosphere sprite 5r, alpha 0.3, `#3b82f6`.

### 6.4 Planet and moon

- Geometry: `SphereGeometry(radius, 40, 28)`; moons 28×20.
- Material: `MeshStandardMaterial`, roughness 0.85, metalness 0.0,
  procedural canvas texture 512×256 generated per body from its `color`:
  gas giants get horizontal bands (7–11 bands, ±12% luminance, slight
  turbulence warp) like the vista ref's teal giant; rocky bodies get
  fBm continents + polar caps below 260 K; ice bodies (temp < 200 K)
  get albedo 0.9 + crack lines.
- Atmosphere: fresnel `ShaderMaterial` shell at 1.04r, additive, alpha
  0.35 at limb → 0 at center, tinted `color` lightened 30%. Moons and
  asteroids: no atmosphere.
- Rings (`rings: true`): `RingGeometry(1.35r, 2.3r, 96)`,
  `MeshBasicMaterial` with radial stripe texture (alternating
  `#e7e5e4` / `#78716c` bands, Cassini gap at 1.85r transparent),
  `side: DoubleSide`, opacity 0.9, tilted 22° off equatorial plane.
  Ring brightness 0.55–0.75 — lit, never blooming, as in the vista ref.
- Terminator must read: night side luminance ≤ 0.06 (ambient 0.5 keeps a
  hint of the dark limb against space).

### 6.5 Comet

- Nucleus: icosahedron radius r, `#cbd5e1`, roughness 1. Coma: additive
  sprite 5r, `#a5f3fc`, alpha 0.5, luminance 0.9 (just above bloom
  threshold — soft halo, no hard glow).
- Dust tail: 300 `Points` trailing along -velocity + slight solar-wind
  curve, `#fde68a`, alpha 0.5→0 over 60–120 units, size 1–2.5 px.
- Ion tail: straight 150-unit additive quad strip anti-sunward,
  `#3b82f6` alpha 0.35, width 0.8r. Both tails length scale ∝ 1/d² to
  the nearest star, clamped, so comets flare near perihelion.

### 6.6 Asteroid

- `IcosahedronGeometry(r, 1)` with per-vertex noise displacement 0.25r,
  flat shading, `MeshStandardMaterial #8d6e63` roughness 1. Tumble:
  random axis, 0.3–1.0 rad/s. No glow, no atmosphere. Swarms of >40
  asteroids switch to `InstancedMesh` with the same material.

### Selection and hover (all types)

- Selected: amber `#f5a524` wireframe bounding ring (camera-facing
  circle, 1.6r, 2 px) + name label underlined in amber.
- Hover: teal `#2dd4bf` ring at 1.6r, 1 px, 60% alpha. Rings never
  scale with zoom below 14 px on screen (clamp) so small bodies stay
  identifiable.

## 7. Trails and orbit guides

Toggle `#tg-trails`. One `THREE.Line` per body, ring buffer in a
preallocated `Float32Array`.

| Property | Value |
| --- | --- |
| History length | 900 points per body (~15 s at 60 fps sampling every frame; sample every 3rd physics step at high timescale) |
| Material | `LineBasicMaterial` vertex colors, transparent, `AdditiveBlending` off — `NormalBlending` so trails read over nebula |
| Color | Head = body color lightened 25%, tail fades to `void` (alpha via vertex color toward black on additive-free line: use transparent + per-vertex alpha through custom shader if needed, else darken) |
| Width | 1 px (WebGL line limit accepted; do not fake ribbons) |
| Head marker | First 6% of trail at full brightness so direction is obvious |

- Predicted orbit guide (inspector/focus only): dashed teal `#2dd4bf`
  60% alpha ellipse from two-body elements vs the dominant attractor,
  128 segments. Shown only for the selected body; hidden when the orbit
  is hyperbolic (draw 120-unit dashed ray instead).
- Trails clear on body deletion, preset load, and teleport (focus jump
  must not draw a line across the scene — break the strip on any
  position discontinuity > 50 units/frame).

## 8. Labels

HTML overlay `#labels`, one absolutely-positioned div per visible body,
projected each frame. Toggle `#tg-labels`.

- Font: 11 px Inter / system-ui, weight 500, letter-spacing 0.02em.
  Color `#e6edf3` at 92% opacity; `text-shadow: 0 1px 4px rgba(0,0,0,.9)`
  so labels survive nebula without a pill background.
- Layout: name centered 10 px above the body center; below it, 9 px
  `#8b9bb4` line with type + mass (e.g. `planet · 3.0 M`). Selected
  body: name in `#f5a524`, 12 px, weight 600.
- Behavior: hide when behind camera or when projected size < 6 px and
  body is not selected/hovered (declutter at far zoom); fade alpha by
  distance (1.0 near → 0.35 at 1,500 units). Max 40 labels — nearest
  40 win; the rest appear on hover only.
- `pointer-events: none` always. Labels never bloom, never occlude UI
  (z-index below panels).

## 9. Panels and layout — dark observatory

A working instrument, not a landing page. Restrained, solid, flat.

- Layout: fixed header (48 px) + left panel 280 px + right panel 300 px
  + bottom tour bar (44 px) around a full-bleed canvas. Panels overlay
  the canvas edges; canvas stays full-window underneath so the universe
  is never letterboxed. Below 1100 px viewport width, panels become
  collapsible drawers; canvas always reachable.
- Surfaces: solid `#0d1117` at 96% opacity, 1 px `#223044` border,
  radius 10 px panels / 8 px cards / 6 px buttons. Flat — no backdrop
  blur as the default surface treatment. Exactly one exception: the
  `#toast` and `#tour-caption` may use `rgba(13,17,23,.85)` + 8 px blur
  because they float over moving 3D. No glassmorphism on panels,
  modals, cards, or buttons.
- Absolutely no purple-blue (or any) gradient hero, header wash, or
  panel tint. Depth comes from border + `#131a24` raised cards only.
- Accents: amber `#f5a524` = primary action, active toggle, selected
  card border (2 px), slider fill. Teal `#2dd4bf` = secondary action,
  links, focus rings, checkbox on-state. Danger `#ef4444` only on
  delete. Everything else `ink` / `ink-dim` on panel.
- Type: Inter / system-ui. Panel titles 11 px uppercase, letter-spacing
  0.08em, `#8b9bb4`. Body 13 px `#e6edf3`. Header stats: label 10 px
  uppercase dim + value 15 px tabular-nums. No display/serif fonts.
- Controls: 32 px min hit height; type cards (`#type-cards`) are flat
  `#131a24` tiles with a 10 px color dot in the type's body color, name,
  and one-line hint — no emoji, no gradient art. Sliders: 4 px track
  `#223044`, amber fill, 14 px solid thumb. Checkboxes: 16 px, teal
  check on `#131a24`.
- Modals (`#gallery-modal`, `#help-modal`): same solid panel surface,
  dim backdrop `rgba(2,4,8,.7)`, no blur. Gallery thumbs keep their own
  screenshot colors; frames are `line` borders.
- Focus visible: 2 px teal outline, 2 px offset, on every interactive
  element. Contrast: `ink` on `panel` = 13.4:1; `ink-dim` on `panel`
  = 5.9:1 — both pass WCAG AA. Amber on panel = 7.2:1.
- Motion: panel transitions 160 ms ease max; no parallax, no animated
  panel backgrounds. `prefers-reduced-motion` removes all CSS
  transitions and the loading spinner becomes static text.

## 10. Default opening scene

What the first screenshot (t = 0, default camera) must contain. `G = 60`,
circular speed `v = sqrt(G·M/r)`. Camera at `(0, 180, 420)` looking at
origin, FOV 55°.

| # | Name | Type | Mass | Radius | Position | Velocity | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Solace | star | 1000 | 14 | `(0,0,0)` | `(0,0,0)` | 5,800 K, `#ffb35c` — frame center-left, blooms |
| 2 | Vesper | planet | 3.0 | 4.5 | `(130,0,0)` | `(0,0,-21.5)` | `sqrt(60·1000/130)`; rocky teal-brown |
| 3 | Theros | planet (ringed) | 6.0 | 7.5 | `(-210,0,90)` | tangential 15.8 | Vista-ref gas giant: `#2a9d8f` bands + rings, lower-left foreground feel |
| 4 | Lumen (moon of Theros) | moon | 0.4 | 1.6 | Theros + 22 units | 4.0 rel. Theros | Visible against ring plane |
| 5 | Hale | comet | 0.05 | 1.2 | `(330,60,-140)` | eccentric inbound | Ion + dust tails readable top-right |
| 6 | Gargantua | blackhole | 6000 | 9 | `(-520,-40,-420)` | slow drift | Hero-ref treatment, background-left; disk + jets visible but not dominating |
| 7–40 | Belt shards | asteroid | 0.02–0.1 | 0.6–1.4 | Annulus r 240–290 around Solace | circular ±8% | Instanced; sparse, dim |

Backdrop at t = 0: full starfield, nebula framing all four edges
(teal left/bottom, rust right/top), galaxy pair upper-right quadrant
behind the play volume. Header reads 40 bodies; trails on; labels on;
simulation running (not paused). The composition must echo both refs at
once: glowing star center, ringed giant near-field, black hole present,
teal/rust frame, gold/blue galaxies behind.

## 11. Acceptance criteria (screenshot-checkable)

A reviewer with only screenshots (default view + black-hole close-up +
ringed-planet close-up, bloom on and off) must be able to verify:

1. **Black hole anatomy** — a pure-black circular horizon, a thin
   continuous bright photon ring hugging it, and a tilted glowing
   accretion disk crossing in front, with separate lensed arcs above
   and below the horizon. Not a black ball with a flat ring.
2. **Disk gradient + Doppler side** — disk is white-cream at the inner
   edge, orange mid, dark rust at the rim; one side is visibly brighter
   than the other.
3. **Polar jets** — two blue cones leave the black hole along one axis
   (perpendicular to the disk), pale core, fading tips, length clearly
   greater than the disk diameter.
4. **Star glow hierarchy** — the star shows a bright core, softer wide
   corona, and a darker limbed surface with visible granulation;
   it is the brightest extended object but does not wash out nearby
   planets. Planets show a day/night terminator.
5. **Ringed giant** — banded teal gas giant with a wide flat ring
   system: multiple tonal bands, a visible dark Cassini-style gap,
   ring passing behind the planet on the far side and in front on the
   near side. A moon sits near the ring plane.
6. **Starfield depth** — three perceptible star sizes/brightnesses,
   mostly white with scattered warm/blue tinted stars, black sky still
   visible between them; no square points, no uniform snow.
7. **Nebula framing** — teal clouds bottom/left and rust-orange clouds
   right/top frame the scene with soft filament edges; the central
   play area is clear of nebula; nebula is darker than every body.
8. **Galaxy pair** — two tilted spirals (one blue-armed, one
   gold-armed) with bright cores, dark dust lanes inside the arms, and
   a faint star bridge between them, sitting behind all sim bodies.
9. **Comet tails** — one curved pale-gold dust tail trailing the path
   and one straight blue ion tail pointing away from the star; the two
   tails are distinguishable, not a single smear.
10. **Trails** — each orbiting body draws a smooth tapering trail whose
    bright head sits at the body and whose tail fades out; trails of
    different bodies take their body's tint; no straight cross-scene
    streaks.
11. **Bloom discipline** — with bloom on, only the photon ring, disk
    inner edge, star core, jet cores, and galaxy cores halo; planets,
    rings, labels, and trails stay crisp. With bloom off (`#tg-bloom`
    unchecked) the same hierarchy holds by flat color and nothing
    turns grey or invisible.
12. **Labels** — every label is small white text with a soft dark
    shadow (no pills, no boxes), the selected body is amber, labels
    thin out when zoomed far instead of overlapping into clutter.
13. **Observatory chrome** — header and side panels are flat solid
    near-black with hairline borders, amber primary buttons and teal
    secondary states; there is no purple-blue gradient and no frosted
    glass panel anywhere in frame (toast/caption excepted).
14. **Performance of the look** — default scene at 1920×1080 holds
    ≥ 50 fps (`#stat-fps`) with bloom on; zooming to the black hole
    keeps the disk shader smooth (no banding steps visible in the
    gradient at 100% crop).
15. **Reduced motion** — with OS `prefers-reduced-motion` on, a
    5-second screen recording shows no camera shake, no flashing, and
    no twinkling stars, while orbits still animate.

## 12. Anti-targets (automatic fail)

- Flat colored spheres with a white `Sprite` blob standing in for any of
  §6's treatments; a black hole that is only a black sphere.
- Purple-blue gradient fills, glass panels, or neon-glass buttons in UI.
- Additive-blended nebula that whites out the starfield.
- Bloom threshold so low that planets/labels glow, or so high that the
  photon ring does not.
- Any reference image used as a texture, skybox, or backdrop.
- Square point sprites, aliased hard ring edges on the disk inner rim,
  or text rendered inside WebGL sprites instead of `#labels`.

