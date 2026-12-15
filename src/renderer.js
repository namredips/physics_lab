// Physics Lab renderer — three.js scene for the cosmic-universe simulator.
// Owns all visuals: starfield, nebulae, bodies, trails, labels, camera.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const TRAIL_MAX = 240;
const DUST_CAP = 30000;
const REDUCED = typeof window !== 'undefined' && window.matchMedia
  ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : false;

function hashStr(s) {
  let h = 2166136261;
  const str = String(s);
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function easeInOutCubic(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }

// Approximate blackbody tint ramp: temperature K -> THREE.Color (sRGB hex stops).
const TEMP_STOPS = [
  [2400, 0xff5a1a], [2800, 0xff7a1a], [3700, 0xff9a3c], [4500, 0xffb35c],
  [5800, 0xfff3d6], [7500, 0xf8fafc], [10000, 0xbfdbfe], [16000, 0x93c5fd],
];
function tempColor(k) {
  const t = clamp(k || 5800, 2400, 16000);
  for (let i = 1; i < TEMP_STOPS.length; i++) {
    if (t <= TEMP_STOPS[i][0]) {
      const [t0, c0] = TEMP_STOPS[i - 1]; const [t1, c1] = TEMP_STOPS[i];
      return new THREE.Color(c0).lerp(new THREE.Color(c1), (t - t0) / (t1 - t0));
    }
  }
  return new THREE.Color(0x93c5fd);
}
function radialTexture(size, inner, outer, power) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const ci = new THREE.Color(inner); const co = new THREE.Color(outer);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = (x / size) * 2 - 1; const dy = (y / size) * 2 - 1;
    const r = Math.min(1, Math.sqrt(dx * dx + dy * dy));
    const a = Math.pow(1 - r, power);
    const col = ci.clone().lerp(co, r);
    const idx = (y * size + x) * 4;
    img.data[idx] = col.r * 255; img.data[idx + 1] = col.g * 255;
    img.data[idx + 2] = col.b * 255; img.data[idx + 3] = a * 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
function softDotTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.35, 'rgba(255,255,255,0.7)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}
const NOISE_GLSL = `
  float hash21(vec2 p){ p = fract(p*vec2(234.34,435.345)); p += dot(p,p+34.23); return fract(p.x*p.y); }
  float vnoise(vec2 p){
    vec2 i=floor(p); vec2 f=fract(p); f=f*f*(3.0-2.0*f);
    float a=hash21(i); float b=hash21(i+vec2(1.0,0.0));
    float c=hash21(i+vec2(0.0,1.0)); float d=hash21(i+vec2(1.0,1.0));
    return mix(mix(a,b,f.x), mix(c,d,f.x), f.y);
  }
  float fbm(vec2 p){
    float v=0.0; float amp=0.5;
    for(int i=0;i<5;i++){ v+=amp*vnoise(p); p*=2.03; amp*=0.5; }
    return v;
  }`;

// Procedural planet surface: banded gas giant or mottled rock/ice, seeded by body id.
function planetTexture(body) {
  const W = 512; const H = 256;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const rand = mulberry32(hashStr(body.id));
  const base = new THREE.Color(body.color != null ? body.color : 0x2a9d8f);
  const temp = body.temperature != null ? body.temperature : 280;
  const gas = body.type === 'planet' && ((body.radius || 0) >= 4.5 || body.rings);
  if (gas) {
    const bands = 7 + Math.floor(rand() * 5);
    for (let y = 0; y < H; y++) {
      const bi = Math.floor((y / H) * bands);
      const shade = 0.88 + ((bi * 37) % 10) / 40 + (rand() - 0.5) * 0.02;
      const col = base.clone().multiplyScalar(shade);
      if (bi % 3 === 0) col.lerp(new THREE.Color(0xe8dcc3), 0.25);
      if (bi % 4 === 1) col.lerp(new THREE.Color(0x8d6e63), 0.18);
      ctx.fillStyle = '#' + col.getHexString(); ctx.fillRect(0, y, W, 1);
    }
    for (let i = 0; i < 900; i++) { // turbulence streaks
      const y = rand() * H; const x = rand() * W; const w = 20 + rand() * 90;
      ctx.fillStyle = 'rgba(255,255,255,' + (rand() * 0.08).toFixed(3) + ')';
      ctx.fillRect(x, y, w, 1 + rand() * 2);
    }
    ctx.fillStyle = 'rgba(120,70,40,0.35)'; // storm spot
    ctx.beginPath(); ctx.ellipse(W * (0.3 + rand() * 0.4), H * 0.62, 26, 10, 0, 0, Math.PI * 2); ctx.fill();
  } else {
    ctx.fillStyle = '#' + base.getHexString(); ctx.fillRect(0, 0, W, H);
    const dark = base.clone().multiplyScalar(0.55); const lite = base.clone().multiplyScalar(1.35);
    for (let i = 0; i < 260; i++) { // mottled continents / craters
      const col = rand() > 0.5 ? dark : lite;
      ctx.fillStyle = 'rgba(' + Math.round(col.r * 255) + ',' + Math.round(col.g * 255) + ','
        + Math.round(col.b * 255) + ',' + (0.12 + rand() * 0.3).toFixed(3) + ')';
      ctx.beginPath();
      ctx.ellipse(rand() * W, rand() * H, 4 + rand() * 42, 3 + rand() * 18, rand() * 3, 0, Math.PI * 2);
      ctx.fill();
    }
    if (temp < 260) { // polar caps; full ice sheen when very cold
      ctx.fillStyle = 'rgba(240,248,255,0.9)';
      ctx.fillRect(0, 0, W, H * 0.12); ctx.fillRect(0, H * 0.88, W, H * 0.12);
      if (temp < 200) for (let i = 0; i < 40; i++) {
        ctx.strokeStyle = 'rgba(165,243,252,0.5)'; ctx.beginPath();
        const x = rand() * W; const y = rand() * H;
        ctx.moveTo(x, y); ctx.lineTo(x + 30 - rand() * 60, y + 10 - rand() * 20); ctx.stroke();
      }
    }
  }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
// Radial stripe texture for planetary rings (used as map + alpha via luminance).
function ringTexture(seed) {
  const W = 256; const H = 16;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const rand = mulberry32(seed);
  for (let x = 0; x < W; x++) {
    const t = x / W;
    const gap = Math.abs(t - 0.55) < 0.045; // Cassini-style gap
    const band = 0.55 + 0.45 * Math.sin(t * 90 + rand() * 0.4);
    const v = gap ? 0 : Math.round(120 + band * 110);
    ctx.fillStyle = 'rgb(' + v + ',' + Math.round(v * 0.95) + ',' + Math.round(v * 0.85) + ')';
    ctx.fillRect(x, 0, 1, H);
  }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
function makeRingGeometry(inner, outer, tex) {
  const geo = new THREE.RingGeometry(inner, outer, 96, 1);
  const pos = geo.attributes.position; const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) { // remap uv.x to radial fraction
    const r = Math.hypot(pos.getX(i), pos.getY(i));
    uv.setXY(i, (r - inner) / (outer - inner), 0.5);
  }
  const mat = new THREE.MeshBasicMaterial({
    map: tex, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false,
  });
  return new THREE.Mesh(geo, mat);
}

export function createRenderer(canvas, engine, labelsEl) {
  const renderer = new THREE.WebGLRenderer({
    canvas, antialias: true, powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.setClearColor(0x020408, 1);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 12000);
  camera.position.set(0, 180, 420);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true; controls.dampingFactor = 0.08;
  controls.minDistance = 8; controls.maxDistance = 4000;
  controls.target.set(0, 0, 0);
  controls.autoRotate = !REDUCED; controls.autoRotateSpeed = 0.35;

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  // PRD bloom defaults (were 0.55 / 0.45 / 0.72). Threshold 0.82 is the
  // budget every learning overlay colours against (dimmed x0.72).
  const bloom = new UnrealBloomPass(new THREE.Vector2(960, 540), REDUCED ? 0.6 : 1.15, 0.55, 0.82);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  let bloomEnabled = true;

  scene.add(new THREE.AmbientLight(0x334155, 0.55));
  const starLight = new THREE.PointLight(0xfff3d6, 2.0, 0, 0);
  scene.add(starLight);

  const time = { value: 0 };       // shader clock (seconds)
  const driftTime = { value: 0 };  // freezes under reduced motion
  let interacted = false;
  let followBody = null;
  let followPrev = null;
  let flight = null;
  let trailsEnabled = true;
  let labelsOn = true;
  let selectedId = null;

  // ---- starfield: 120k+ points, uniform shell + Milky Way band ----
  const STAR_COUNT = 125000;
  const starGeo = new THREE.BufferGeometry();
  {
    const pos = new Float32Array(STAR_COUNT * 3);
    const col = new Float32Array(STAR_COUNT * 3);
    const size = new Float32Array(STAR_COUNT);
    const phase = new Float32Array(STAR_COUNT);
    const freq = new Float32Array(STAR_COUNT);
    const rand = mulberry32(1234567);
    const tint = [new THREE.Color(0xf8fafc), new THREE.Color(0xfde68a),
      new THREE.Color(0xbfdbfe), new THREE.Color(0xf5a524), new THREE.Color(0xfca5a5)];
    const tiltN = new THREE.Vector3(0.35, 0.85, 0.39).normalize(); // galactic pole
    const tmp = new THREE.Vector3();
    for (let i = 0; i < STAR_COUNT; i++) {
      if (i % 4 === 0) { // 25% in the galactic band: near plane perpendicular to tiltN
        const ang = rand() * Math.PI * 2;
        const e1 = new THREE.Vector3(1, 0, 0).cross(tiltN).normalize();
        const e2 = tiltN.clone().cross(e1).normalize();
        tmp.copy(e1).multiplyScalar(Math.cos(ang)).addScaledVector(e2, Math.sin(ang));
        tmp.addScaledVector(tiltN, (rand() + rand() + rand() - 1.5) * 0.16).normalize();
      } else {
        const u = rand() * 2 - 1; const th = rand() * Math.PI * 2; const s = Math.sqrt(1 - u * u);
        tmp.set(s * Math.cos(th), u, s * Math.sin(th));
      }
      const r = 2200 + rand() * 1200;
      pos[i * 3] = tmp.x * r; pos[i * 3 + 1] = tmp.y * r; pos[i * 3 + 2] = tmp.z * r;
      const pickR = rand();
      const c = pickR < 0.7 ? tint[0] : pickR < 0.82 ? tint[1] : pickR < 0.92 ? tint[2]
        : pickR < 0.97 ? tint[3] : tint[4];
      const lum = 0.3 + Math.pow(rand(), 2.2) * 0.7;
      col[i * 3] = c.r * lum; col[i * 3 + 1] = c.g * lum; col[i * 3 + 2] = c.b * lum;
      size[i] = rand() < 0.002 ? 3.2 + rand() * 1.6 : 0.8 + Math.pow(rand(), 2) * 2.2;
      phase[i] = rand() * Math.PI * 2; freq[i] = 0.4 + rand() * 1.2;
    }
    starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    starGeo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    starGeo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    starGeo.setAttribute('aFreq', new THREE.BufferAttribute(freq, 1));
  }
  const starMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uTwinkle: { value: REDUCED ? 0 : 1 }, uPixelRatio: { value: 1 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `
      attribute vec3 aColor; attribute float aSize; attribute float aPhase; attribute float aFreq;
      uniform float uTime; uniform float uTwinkle; uniform float uPixelRatio;
      varying vec3 vColor; varying float vAlpha;
      void main(){
        vColor = aColor;
        vAlpha = 1.0 + uTwinkle * 0.18 * sin(uTime * 6.2831 * aFreq + aPhase);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * uPixelRatio * (900.0 / max(1.0, -mv.z)) * 3.0;
        gl_PointSize = clamp(gl_PointSize, 1.0 * uPixelRatio, 7.0 * uPixelRatio);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec3 vColor; varying float vAlpha;
      void main(){
        vec2 p = gl_PointCoord - 0.5;
        float d = length(p) * 2.0;
        float a = pow(max(0.0, 1.0 - d), 1.6);
        if (a < 0.01) discard;
        gl_FragColor = vec4(vColor, a * vAlpha);
      }`,
  });
  const starfield = new THREE.Points(starGeo, starMat);
  starfield.renderOrder = -10; starfield.frustumCulled = false;
  scene.add(starfield);

  // ---- nebula billboards: fbm shader planes, additive, teal/rust/gold/purple ----
  const nebulaGroup = new THREE.Group(); nebulaGroup.renderOrder = -9;
  scene.add(nebulaGroup);
  const nebulaMats = [];
  const nebulaDefs = [
    { pos: [-1900, -500, -1200], size: 1700, c1: 0x155e75, c2: 0x2dd4bf, seed: 1.7 },
    { pos: [-1400, 900, -1900], size: 1500, c1: 0x0e7490, c2: 0x2dd4bf, seed: 4.2 },
    { pos: [2000, 600, -1300], size: 1750, c1: 0x9a3b1f, c2: 0xc2410c, seed: 8.9 },
    { pos: [1500, -900, -1800], size: 1450, c1: 0x7c2d12, c2: 0xff7a1a, seed: 13.4 },
    { pos: [700, 1300, -2300], size: 2000, c1: 0xb45309, c2: 0xfbbf24, seed: 21.1 },
    { pos: [-500, 1500, -2400], size: 1900, c1: 0x4c1d95, c2: 0x7c3aed, seed: 27.6 },
  ];
  for (const d of nebulaDefs) {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 }, uSeed: { value: d.seed },
        uC1: { value: new THREE.Color(d.c1) }, uC2: { value: new THREE.Color(d.c2) },
      },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: `
        varying vec2 vUv;
        void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: NOISE_GLSL + `
        uniform float uTime; uniform float uSeed; uniform vec3 uC1; uniform vec3 uC2;
        varying vec2 vUv;
        void main(){
          vec2 p = vUv - 0.5;
          float r = length(p) * 2.0;
          float fall = smoothstep(1.0, 0.15, r);
          vec2 q = vUv * 5.0 + uSeed + vec2(uTime * 0.008, uTime * 0.005);
          float n = fbm(q + fbm(q * 1.7 - uTime * 0.01));
          float filaments = smoothstep(0.35, 0.85, n);
          vec3 col = mix(uC1, uC2, filaments);
          float a = fall * (0.10 + filaments * 0.22);
          gl_FragColor = vec4(col * (0.55 + filaments * 0.7), a);
        }`,
    });
    nebulaMats.push(mat);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(d.size, d.size), mat);
    m.position.set(d.pos[0], d.pos[1], d.pos[2]);
    m.renderOrder = -9; m.frustumCulled = false;
    nebulaGroup.add(m);
  }

  // ---- backdrop galaxy pair (vista ref): two spirals + tidal bridge ----
  const galaxyGroup = new THREE.Group();
  galaxyGroup.position.set(650, 520, -2300);
  nebulaGroup.add(galaxyGroup);
  const dotTex = softDotTexture();
  function spiralPoints(count, radius, coreHex, armHex, seed, spinDir) {
    const gp = new Float32Array(count * 3); const gc = new Float32Array(count * 3);
    const rand = mulberry32(seed);
    const core = new THREE.Color(coreHex); const arm = new THREE.Color(armHex);
    for (let i = 0; i < count; i++) {
      const fr = Math.pow(rand(), 0.62);
      const r = fr * radius;
      const armIdx = i % 2;
      const ang = armIdx * Math.PI + spinDir * fr * 3.4 + (rand() - 0.5) * 0.55 * (1 - fr * 0.5);
      const thick = (rand() - 0.5) * radius * 0.07 * (1 - fr);
      gp[i * 3] = Math.cos(ang) * r + (rand() - 0.5) * 12;
      gp[i * 3 + 1] = thick;
      gp[i * 3 + 2] = Math.sin(ang) * r + (rand() - 0.5) * 12;
      const c = core.clone().lerp(arm, clamp(fr * 1.25, 0, 1)).multiplyScalar(1.15 - fr * 0.55);
      if (rand() < 0.03) c.multiplyScalar(1.8); // young-star knots
      gc[i * 3] = c.r; gc[i * 3 + 1] = c.g; gc[i * 3 + 2] = c.b;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(gp, 3));
    g.setAttribute('color', new THREE.BufferAttribute(gc, 3));
    const m = new THREE.PointsMaterial({
      size: 4.5, map: dotTex, vertexColors: true, transparent: true, opacity: 0.85,
      depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true,
    });
    const pts = new THREE.Points(g, m); pts.frustumCulled = false;
    return pts;
  }
  const galBlue = spiralPoints(7000, 420, 0xfff3d6, 0x3b82f6, 991, 1);
  galBlue.position.set(-270, 40, 0); galBlue.rotation.set(1.05, 0.2, 0.4);
  const galGold = spiralPoints(7000, 380, 0xfff3d6, 0xb45309, 733, -1);
  galGold.position.set(270, -30, -60); galGold.rotation.set(1.0, -0.3, -0.35);
  galaxyGroup.add(galBlue); galaxyGroup.add(galGold);
  { // tidal bridge
    const n = 1200; const bp = new Float32Array(n * 3); const bc = new Float32Array(n * 3);
    const rand = mulberry32(4242);
    for (let i = 0; i < n; i++) {
      const t = rand();
      bp[i * 3] = lerp(-270, 270, t) + (rand() - 0.5) * 90;
      bp[i * 3 + 1] = lerp(40, -30, t) + Math.sin(t * Math.PI) * 60 + (rand() - 0.5) * 60;
      bp[i * 3 + 2] = lerp(0, -60, t) + (rand() - 0.5) * 90;
      const c = new THREE.Color(0x93c5fd).lerp(new THREE.Color(0xfbbf24), t).multiplyScalar(0.6);
      bc[i * 3] = c.r; bc[i * 3 + 1] = c.g; bc[i * 3 + 2] = c.b;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(bp, 3));
    g.setAttribute('color', new THREE.BufferAttribute(bc, 3));
    const bridge = new THREE.Points(g, new THREE.PointsMaterial({
      size: 4, map: dotTex, vertexColors: true, transparent: true, opacity: 0.7,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    bridge.frustumCulled = false; galaxyGroup.add(bridge);
  }

  // ---- shared glow textures + body visual builders ----
  const glowTexWarm = radialTexture(128, 0xfff3d6, 0xff7a1a, 2.2);
  const glowTexSoft = radialTexture(128, 0xffffff, 0x000000, 2.0);
  function glowSprite(tex, colorHex, scale, opacity) {
    const m = new THREE.SpriteMaterial({
      map: tex, color: colorHex, transparent: true, opacity,
      depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const s = new THREE.Sprite(m); s.scale.set(scale, scale, 1);
    return s;
  }
  function bodyRadius(body) {
    const dflt = { star: 14, planet: 5, moon: 1.6, blackhole: 9, neutron: 2.5, comet: 1.2, asteroid: 1 };
    return Math.max(0.4, body.radius || dflt[body.type] || 3);
  }
  function buildStarVisual(body, r) {
    const g = new THREE.Group();
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uColor: { value: tempColor(body.temperature) },
        uSeed: { value: (hashStr(body.id) % 100) / 10 },
      },
      vertexShader: `
        varying vec3 vNormal; varying vec3 vView; varying vec3 vPos;
        void main(){
          vNormal = normalize(normalMatrix * normal);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vView = normalize(-mv.xyz); vPos = position;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: NOISE_GLSL + `
        uniform float uTime; uniform vec3 uColor; uniform float uSeed;
        varying vec3 vNormal; varying vec3 vView; varying vec3 vPos;
        void main(){
          float gran = fbm(normalize(vPos).xy * 6.0 + uSeed + uTime * 0.02)
                     + 0.5 * fbm(normalize(vPos).xz * 11.0 - uTime * 0.015);
          float ndv = max(0.0, dot(normalize(vNormal), normalize(vView)));
          float limb = 0.55 + 0.45 * ndv;
          vec3 col = uColor * (0.60 + gran * 0.85) * limb * 1.02;
          col += uColor * pow(1.0 - ndv, 2.5) * 0.5;
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, 48, 32), mat);
    g.add(mesh);
    const corona = glowSprite(glowTexSoft, tempColor(body.temperature).getHex(), r * 4.2, 0.5);
    g.add(corona);
    const inner = glowSprite(glowTexSoft, tempColor(body.temperature).getHex(), r * 2.1, 0.5);
    g.add(inner);
    return { group: g, main: mesh, mats: [mat], spin: 0.05 };
  }
  function buildBlackHoleVisual(body, r) {
    const g = new THREE.Group();
    const rand = mulberry32(hashStr(body.id));
    g.rotation.set(0.5 + rand() * 0.3, rand() * Math.PI * 2, 0.9 + rand() * 0.3); // hero tilt
    const horizon = new THREE.Mesh(
      new THREE.SphereGeometry(r, 48, 32), new THREE.MeshBasicMaterial({ color: 0x000000 }));
    g.add(horizon);
    const photon = new THREE.Mesh(
      new THREE.TorusGeometry(r * 1.42, r * 0.05, 12, 96),
      new THREE.MeshBasicMaterial({ color: 0xffffff }));
    photon.material.color.multiplyScalar(1.35);
    g.add(photon);
    const diskMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      vertexShader: `
        varying vec2 vUv; varying vec3 vLocal;
        void main(){ vUv = uv; vLocal = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: NOISE_GLSL + `
        uniform float uTime; varying vec2 vUv; varying vec3 vLocal;
        void main(){
          float fr = vUv.x;
          float ang = atan(vLocal.y, vLocal.x);
          float rot = uTime * 0.35 / (0.35 + fr * 1.4);
          float streak = fbm(vec2(ang * 3.0 + rot * 6.0, fr * 14.0 - uTime * 0.15));
          vec3 cIn = vec3(1.0, 0.60, 0.22) * 1.05;
          vec3 cMid = vec3(0.97, 0.44, 0.11) * 0.9;
          vec3 cOut = vec3(1.0, 0.48, 0.10) * 0.6;
          vec3 cEdge = vec3(0.49, 0.18, 0.07) * 0.25;
          vec3 col = mix(cIn, cMid, smoothstep(0.0, 0.35, fr));
          col = mix(col, cOut, smoothstep(0.35, 0.75, fr));
          col = mix(col, cEdge, smoothstep(0.75, 1.0, fr));
          float doppler = 1.0 + 0.35 * cos(ang + 0.8);
          col *= (0.65 + streak * 0.7) * doppler;
          float a = smoothstep(0.0, 0.06, fr) * (1.0 - smoothstep(0.85, 1.0, fr)) * 0.95;
          gl_FragColor = vec4(col, a);
        }`,
    });
    // remap ring uv.x to radial fraction (same trick as planet rings)
    const diskGeo = new THREE.RingGeometry(r * 1.45, r * 3.6, 128, 1);
    { const dp = diskGeo.attributes.position; const duv = diskGeo.attributes.uv;
      for (let i = 0; i < dp.count; i++) {
        const rr = Math.hypot(dp.getX(i), dp.getY(i));
        duv.setXY(i, (rr - r * 1.45) / (r * 2.15), 0.5);
      } }
    const disk = new THREE.Mesh(diskGeo, diskMat);
    g.add(disk);
    // lensed arc hint: second tilted photon-bright torus above/below horizon
    const arc = new THREE.Mesh(
      new THREE.TorusGeometry(r * 1.75, r * 0.035, 8, 96),
      new THREE.MeshBasicMaterial({ color: 0xfff3d6, transparent: true, opacity: 0.45 }));
    arc.material.color.multiplyScalar(1.3);
    arc.rotation.x = Math.PI / 2.4;
    g.add(arc);
    const jetMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { uLen: { value: r * 5.5 } },
      vertexShader: `
        uniform float uLen;
        varying float vT;
        void main(){ vT = position.y / uLen + 0.5;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        varying float vT;
        void main(){
          float fade = pow(1.0 - vT, 1.5);
          gl_FragColor = vec4(vec3(0.35, 0.55, 1.0) * 0.9, fade * 0.5);
        }`,
    });
    for (const sgn of [1, -1]) {
      // Tapered beam: wide and bright at the hole, narrowing and fading out.
      // Local +Y (radiusTop end) points away from the hole after rotation.
      const jet = new THREE.Mesh(
        new THREE.CylinderGeometry(r * 0.03, r * 0.20, r * 5.5, 12, 1, true), jetMat);
      jet.position.z = sgn * r * 2.75;
      jet.rotation.x = sgn > 0 ? Math.PI / 2 : -Math.PI / 2;
      g.add(jet);
    }
    const halo = glowSprite(glowTexWarm, 0xff7a1a, r * 6, 0.08);
    g.add(halo);
    return { group: g, main: horizon, mats: [diskMat], spin: 0, photon, arc, disk };
  }
  function buildBodyVisual(body) {
    const r = bodyRadius(body);
    if (body.type === 'star') return buildStarVisual(body, r);
    if (body.type === 'blackhole' && body.galaxyCore) {
      // A galactic core is a bright nucleus inside its spiral dust, not a
      // lone black hole: no jets, no bare disk — the dust is the galaxy.
      const g = new THREE.Group();
      const coreMat = new THREE.MeshBasicMaterial({ color: 0xffd9a0 });
      coreMat.color.multiplyScalar(0.85);
      const core = new THREE.Mesh(new THREE.SphereGeometry(r * 0.55, 32, 24), coreMat);
      g.add(core);
      g.add(glowSprite(glowTexWarm, 0xffca7a, r * 7, 0.28));
      g.add(glowSprite(glowTexSoft, 0xfff3d6, r * 3.2, 0.35));
      return { group: g, main: core, mats: [], spin: 0 };
    }
    if (body.type === 'blackhole') return buildBlackHoleVisual(body, r);
    const g = new THREE.Group();
    const rand = mulberry32(hashStr(body.id));
    if (body.type === 'neutron') {
      const vr = Math.max(r, 1.2);
      const mat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
      mat.color.multiplyScalar(1.5);
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(vr, 32, 24), mat);
      g.add(mesh);
      const beamMat = new THREE.MeshBasicMaterial({
        color: 0xbfdbfe, transparent: true, opacity: 0.4,
        depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      });
      const beams = new THREE.Group(); beams.rotation.z = 0.44; // magnetic tilt ~25 deg
      for (const sgn of [1, -1]) {
        const cone = new THREE.Mesh(new THREE.ConeGeometry(vr * 1.7, vr * 14, 16, 1, true), beamMat);
        cone.position.y = sgn * vr * 7; if (sgn < 0) cone.rotation.x = Math.PI;
        beams.add(cone);
      }
      g.add(beams);
      g.add(glowSprite(glowTexSoft, 0x3b82f6, vr * 5, 0.3));
      return { group: g, main: mesh, mats: [], spin: 2.5, beams };
    }
    if (body.type === 'comet') {
      const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 1),
        new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 1, flatShading: true }));
      g.add(mesh);
      const coma = glowSprite(glowTexSoft, 0xa5f3fc, r * 5, 0.5);
      g.add(coma);
      // tail lives in scene space (added by caller) so it can stretch along -vel
      const tailMat = new THREE.SpriteMaterial({
        map: glowTexSoft, color: 0xa5f3fc, transparent: true, opacity: 0.45,
        depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const tail = new THREE.Sprite(tailMat);
      tail.center.set(1, 0.5); // anchor at head, extend along +x in sprite space
      return { group: g, main: mesh, mats: [], spin: 0.4, tail };
    }
    if (body.type === 'asteroid') {
      const geo = new THREE.IcosahedronGeometry(r, 1);
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const s = 1 + (rand() - 0.5) * 0.5;
        p.setXYZ(i, p.getX(i) * s, p.getY(i) * s, p.getZ(i) * s);
      }
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
        color: body.color != null ? body.color : 0x8d6e63, roughness: 1, flatShading: true,
      }));
      g.add(mesh);
      return { group: g, main: mesh, mats: [], spin: 0.3 + rand() * 0.7,
        tumble: new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize() };
    }
    // planet / moon (and fallback)
    const seg = body.type === 'moon' ? [28, 20] : [40, 28];
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, seg[0], seg[1]),
      new THREE.MeshStandardMaterial({ map: planetTexture(body), roughness: 0.85, metalness: 0 }));
    g.add(mesh);
    if (body.type === 'planet') { // atmosphere fresnel shell
      const atmoMat = new THREE.ShaderMaterial({
        uniforms: { uColor: { value: new THREE.Color(body.color != null ? body.color : 0x2a9d8f).lerp(new THREE.Color(0xffffff), 0.3) } },
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.BackSide,
        vertexShader: `
          varying vec3 vNormal; varying vec3 vView;
          void main(){ vNormal = normalize(normalMatrix * normal);
            vec4 mv = modelViewMatrix * vec4(position,1.0); vView = normalize(-mv.xyz);
            gl_Position = projectionMatrix * mv; }`,
        fragmentShader: `
          uniform vec3 uColor; varying vec3 vNormal; varying vec3 vView;
          void main(){ float f = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.2);
            gl_FragColor = vec4(uColor, f * 0.35); }`,
      });
      g.add(new THREE.Mesh(new THREE.SphereGeometry(r * 1.06, 32, 24), atmoMat));
    }
    if (body.rings) {
      const ring = makeRingGeometry(r * 1.35, r * 2.3, ringTexture(hashStr(body.id)));
      ring.rotation.x = -Math.PI / 2 + 0.38; // ~22 deg tilt
      g.add(ring);
    }
    return { group: g, main: mesh, mats: [], spin: 0.15 + rand() * 0.2 };
  }

  // ---- body registry: visuals + trails + labels, reconciled each frame ----
  const visuals = new Map(); // id -> {body, vis, hit, trail, trailPts, label}
  const pickMeshes = [];
  function trailColor(body) {
    const dflt = { star: 0xffb35c, planet: 0x2a9d8f, moon: 0xcbd5e1, blackhole: 0xff7a1a,
      neutron: 0xbfdbfe, comet: 0xa5f3fc, asteroid: 0x8d6e63 };
    return new THREE.Color(body.color != null ? body.color : (dflt[body.type] || 0xffffff))
      .lerp(new THREE.Color(0xffffff), 0.25);
  }
  function makeLabel(body) {
    const el = document.createElement('div');
    el.textContent = body.name || body.type || 'Body';
    el.style.cssText = 'position:absolute;left:0;top:0;transform:translate(-50%,-150%);'
      + 'pointer-events:none;font:500 11px Inter,system-ui,sans-serif;color:#e6edf3;'
      + 'text-shadow:0 1px 4px rgba(0,0,0,.9);white-space:nowrap;letter-spacing:.02em;';
    if (labelsEl) labelsEl.appendChild(el);
    return el;
  }
  function addVisual(body) {
    const vis = buildBodyVisual(body);
    const r = bodyRadius(body);
    vis.group.position.set(body.pos[0], body.pos[1], body.pos[2]);
    scene.add(vis.group);
    if (vis.tail) scene.add(vis.tail);
    const hit = new THREE.Mesh(new THREE.SphereGeometry(Math.max(r * 1.8, 3.5), 10, 8),
      new THREE.MeshBasicMaterial({ visible: false }));
    hit.userData.bodyId = body.id;
    vis.group.add(hit); pickMeshes.push(hit);
    vis.main.userData.bodyId = body.id; pickMeshes.push(vis.main);
    // trail: preallocated line, fading vertex colors (additive => black is invisible)
    const tGeo = new THREE.BufferGeometry();
    tGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL_MAX * 3), 3));
    tGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(TRAIL_MAX * 3), 3));
    const trail = new THREE.Line(tGeo, new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, opacity: 0.9,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    trail.frustumCulled = false; trail.visible = trailsEnabled;
    scene.add(trail);
    const entry = { body, vis, hit, trail, trailPts: [], label: makeLabel(body), baseRotY: vis.group.rotation.y };
    visuals.set(body.id, entry);
    return entry;
  }
  function removeVisual(id) {
    const e = visuals.get(id); if (!e) return;
    scene.remove(e.vis.group); scene.remove(e.trail);
    if (e.vis.tail) scene.remove(e.vis.tail);
    e.vis.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); }
    });
    e.trail.geometry.dispose(); e.trail.material.dispose();
    if (e.label && e.label.parentNode) e.label.parentNode.removeChild(e.label);
    for (let i = pickMeshes.length - 1; i >= 0; i--) {
      if (pickMeshes[i].userData.bodyId === id) pickMeshes.splice(i, 1);
    }
    visuals.delete(id);
    if (followBody && followBody.id === id) { followBody = null; followPrev = null; }
  }
  function getBodies() {
    if (engine && Array.isArray(engine.bodies)) return engine.bodies;
    if (engine && typeof engine.getBodies === 'function') return engine.getBodies();
    return [];
  }
  function syncBodies(dt) {
    const bodies = getBodies();
    const seen = new Set();
    for (const b of bodies) {
      if (!b || !b.pos) continue;
      seen.add(b.id);
      let e = visuals.get(b.id);
      if (!e) e = addVisual(b);
      e.body = b;
      const grp = e.vis.group;
      const px = b.pos[0]; const py = b.pos[1]; const pz = b.pos[2];
      // break trail on teleport / preset jumps
      if (grp.position.distanceToSquared(new THREE.Vector3(px, py, pz)) > 2500) e.trailPts.length = 0;
      grp.position.set(px, py, pz);
      if (e.vis.tumble) grp.rotateOnWorldAxis(e.vis.tumble, e.vis.spin * dt);
      else if (e.vis.spin) grp.rotation.y += e.vis.spin * dt;
      if (e.vis.beams) e.vis.beams.rotation.y += 2.5 * dt;
      for (const m of e.vis.mats) if (m.uniforms && m.uniforms.uTime) m.uniforms.uTime.value = time.value;
      if (e.label && e.label.textContent !== (b.name || '')) e.label.textContent = b.name || b.type || 'Body';
      // trail sampling
      const pts = e.trailPts;
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(px - last[0], py - last[1], pz - last[2]) > 0.35) {
        pts.push([px, py, pz]); if (pts.length > TRAIL_MAX) pts.shift();
        updateTrail(e);
      }
      e.trail.visible = trailsEnabled && pts.length > 1;
      // comet tail: stretch sprite opposite velocity in screen space
      if (e.vis.tail) updateCometTail(e, b);
    }
    for (const id of [...visuals.keys()]) if (!seen.has(id)) removeVisual(id);
    // star light follows the most massive star
    let best = null;
    for (const b of bodies) if (b && b.type === 'star' && (!best || (b.mass || 0) > (best.mass || 0))) best = b;
    if (best) {
      starLight.visible = true;
      starLight.position.set(best.pos[0], best.pos[1], best.pos[2]);
      starLight.color.copy(tempColor(best.temperature));
      starLight.intensity = clamp((best.mass || 1000) / 1000, 0.8, 3.0) * 1.6;
    } else starLight.visible = false;
  }
  function updateTrail(e) {
    const pts = e.trailPts; const n = pts.length;
    const posA = e.trail.geometry.attributes.position;
    const colA = e.trail.geometry.attributes.color;
    const base = trailColor(e.body);
    for (let i = 0; i < n; i++) {
      posA.setXYZ(i, pts[i][0], pts[i][1], pts[i][2]);
      const f = n <= 1 ? 1 : Math.pow(i / (n - 1), 1.6);
      colA.setXYZ(i, base.r * f, base.g * f, base.b * f);
    }
    posA.needsUpdate = true; colA.needsUpdate = true;
    e.trail.geometry.setDrawRange(0, n);
  }
  const tmpV1 = new THREE.Vector3(); const tmpV2 = new THREE.Vector3();
  function updateCometTail(e, b) {
    const tail = e.vis.tail; if (!tail) return;
    const vel = b.vel || [0, 0, 0];
    const speed = Math.hypot(vel[0], vel[1], vel[2]);
    tail.position.set(b.pos[0], b.pos[1], b.pos[2]);
    if (speed < 0.01) { tail.visible = false; return; }
    tail.visible = true;
    const len = clamp(speed * 4, 12, 130);
    tail.scale.set(len, Math.max(2.5, bodyRadius(b) * 2.2), 1);
    tmpV1.set(b.pos[0], b.pos[1], b.pos[2]).project(camera);
    tmpV2.set(b.pos[0] - vel[0], b.pos[1] - vel[1], b.pos[2] - vel[2]).project(camera);
    tail.material.rotation = Math.atan2(tmpV2.y - tmpV1.y, tmpV2.x - tmpV1.x);
  }

  // ---- galaxy dust from engine.dust (flat Float32Array or array of [x,y,z]) ----
  const dustGeo = new THREE.BufferGeometry();
  const dustPos = new Float32Array(DUST_CAP * 3);
  const dustCol = new Float32Array(DUST_CAP * 3);
  { const rand = mulberry32(31337);
    const warm = new THREE.Color(0xfbbf24); const cool = new THREE.Color(0x93c5fd);
    for (let i = 0; i < DUST_CAP; i++) {
      const c = (rand() < 0.55 ? warm : cool).clone().multiplyScalar(0.4 + rand() * 0.6);
      dustCol[i * 3] = c.r; dustCol[i * 3 + 1] = c.g; dustCol[i * 3 + 2] = c.b;
    } }
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  dustGeo.setAttribute('color', new THREE.BufferAttribute(dustCol, 3));
  dustGeo.setDrawRange(0, 0);
  const dustPoints = new THREE.Points(dustGeo, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, vertexColors: true,
    uniforms: { uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) } },
    vertexShader: `
      varying vec3 vColor;
      uniform float uPixelRatio;
      void main(){
        vColor = color;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float ps = 340.0 / max(1.0, -mv.z);
        gl_PointSize = clamp(ps, 2.0, 10.0) * uPixelRatio;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec3 vColor;
      void main(){
        vec2 d = gl_PointCoord - 0.5;
        float fall = smoothstep(0.5, 0.05, length(d));
        gl_FragColor = vec4(vColor * 1.5, fall * 0.95);
      }`,
  }));
  dustPoints.frustumCulled = false;
  scene.add(dustPoints);
  function syncDust() {
    const d = engine ? engine.dust : null;
    let n = 0;
    if (d && d.length) {
      if (typeof d[0] === 'number') { // flat xyz
        n = Math.min(DUST_CAP, Math.floor(d.length / 3));
        dustPos.set(d.subarray ? d.subarray(0, n * 3) : d.slice(0, n * 3));
      } else {
        n = Math.min(DUST_CAP, d.length);
        for (let i = 0; i < n; i++) {
          const p = d[i].pos || d[i];
          dustPos[i * 3] = p[0] || 0; dustPos[i * 3 + 1] = p[1] || 0; dustPos[i * 3 + 2] = p[2] || 0;
        }
      }
    }
    dustGeo.attributes.position.needsUpdate = true;
    dustGeo.setDrawRange(0, n);
    dustPoints.visible = n > 0;
  }

  // ---- selection ring + placement ghost ----
  const selRing = new THREE.Mesh(new THREE.RingGeometry(1.30, 1.40, 48),
    new THREE.MeshBasicMaterial({ color: 0xf5a524, transparent: true, opacity: 0.75,
      depthWrite: false, side: THREE.DoubleSide }));
  selRing.visible = false; selRing.renderOrder = 20;
  scene.add(selRing);
  const ghostGroup = new THREE.Group(); ghostGroup.visible = false;
  const ghostSphere = new THREE.Mesh(new THREE.SphereGeometry(3, 24, 16),
    new THREE.MeshBasicMaterial({ color: 0x2dd4bf, transparent: true, opacity: 0.4,
      depthWrite: false, wireframe: true }));
  ghostGroup.add(ghostSphere);
  const ghostArrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0),
    new THREE.Vector3(0, 0, 0), 30, 0xf5a524, 8, 4);
  ghostGroup.add(ghostArrow);
  scene.add(ghostGroup);

  // ---- labels projection ----
  function updateLabels() {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    for (const e of visuals.values()) {
      const el = e.label; if (!el) continue;
      if (!labelsOn) { el.style.display = 'none'; continue; }
      tmpV1.set(e.body.pos[0], e.body.pos[1], e.body.pos[2]).project(camera);
      if (tmpV1.z > 1 || tmpV1.x < -1.1 || tmpV1.x > 1.1 || tmpV1.y < -1.1 || tmpV1.y > 1.1) {
        el.style.display = 'none'; continue;
      }
      const dist = camera.position.distanceTo(tmpV2.set(e.body.pos[0], e.body.pos[1], e.body.pos[2]));
      const sel = e.body.id === selectedId;
      // declutter: tiny/far bodies hide unless selected
      const screenR = (bodyRadius(e.body) / Math.max(1, dist)) * h;
      if (screenR < 2.5 && !sel && dist > 1500) { el.style.display = 'none'; continue; }
      el.style.display = 'block';
      el.style.left = ((tmpV1.x * 0.5 + 0.5) * w).toFixed(1) + 'px';
      el.style.top = ((-tmpV1.y * 0.5 + 0.5) * h).toFixed(1) + 'px';
      el.style.opacity = String(clamp(1.1 - dist / 1800, 0.35, 1));
      el.style.color = sel ? '#f5a524' : '#e6edf3';
      el.style.fontWeight = sel ? '600' : '500';
      el.style.fontSize = sel ? '12px' : '11px';
    }
  }

  // ---- picking + plane projection ----
  const raycaster = new THREE.Raycaster();
  function ndcFromClient(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    return new THREE.Vector2(
      ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
      -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1);
  }
  function pick(clientX, clientY) {
    raycaster.setFromCamera(ndcFromClient(clientX, clientY), camera);
    const hits = raycaster.intersectObjects(pickMeshes, false);
    if (hits.length) {
      const id = hits[0].object.userData.bodyId;
      const e = visuals.get(id);
      if (e) return e.body;
    }
    // Forgiving fallback: nearest body within 30 screen px of the click.
    // Small or glow-wrapped bodies (a black hole inside its disk) are hard
    // to hit with a raw raycast; players click what they see.
    const rect = canvas.getBoundingClientRect();
    let best = null, bestD = 30;
    const v = new THREE.Vector3();
    for (const e of visuals.values()) {
      const b = e.body;
      if (!b || !b.pos) continue;
      v.set(b.pos[0], b.pos[1], b.pos[2]).project(camera);
      if (v.z > 1) continue;
      const sx = rect.left + (v.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (-v.y * 0.5 + 0.5) * rect.height;
      const d = Math.hypot(sx - clientX, sy - clientY);
      if (d < bestD) { bestD = d; best = b; }
    }
    return best;
  }
  function screenToWorldOnPlane(clientX, clientY) {
    raycaster.setFromCamera(ndcFromClient(clientX, clientY), camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const out = new THREE.Vector3();
    if (raycaster.ray.intersectPlane(plane, out)) return [out.x, 0, out.z];
    // ray parallel to plane: project at controls distance onto y=0 fallback
    return [controls.target.x, 0, controls.target.z];
  }

  // ---- camera flight / follow / interaction ----
  function cancelFlight() { flight = null; }
  function flyTo(posArr, targetArr, seconds) {
    if (!posArr) return;
    flight = {
      t: 0, dur: Math.max(0.1, seconds || 2.5),
      fromPos: camera.position.clone(), fromTg: controls.target.clone(),
      toPos: new THREE.Vector3(posArr[0], posArr[1], posArr[2]),
      toTg: targetArr ? new THREE.Vector3(targetArr[0], targetArr[1], targetArr[2])
        : controls.target.clone(),
    };
    controls.autoRotate = false;
  }
  function onUserInteract() {
    if (!interacted) { interacted = true; controls.autoRotate = false; }
    cancelFlight();
  }
  canvas.addEventListener('pointerdown', onUserInteract);
  canvas.addEventListener('wheel', onUserInteract, { passive: true });
  function updateFlight(dt) {
    if (!flight) return;
    flight.t += dt;
    const k = easeInOutCubic(clamp(flight.t / flight.dur, 0, 1));
    camera.position.lerpVectors(flight.fromPos, flight.toPos, k);
    controls.target.lerpVectors(flight.fromTg, flight.toTg, k);
    if (flight.t >= flight.dur) flight = null;
  }
  function updateFollow() {
    if (!followBody || !followBody.pos) return;
    const cur = new THREE.Vector3(followBody.pos[0], followBody.pos[1], followBody.pos[2]);
    if (followPrev) {
      const delta = cur.clone().sub(followPrev);
      camera.position.add(delta); controls.target.add(delta);
      if (flight) { flight.fromPos.add(delta); flight.toPos.add(delta); }
    } else controls.target.copy(cur);
    followPrev = cur;
  }

  function resize() {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    if (!w || !h) return;
    camera.aspect = w / h; camera.updateProjectionMatrix();
    const pr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(pr); renderer.setSize(w, h, false);
    composer.setPixelRatio(pr); composer.setSize(w, h);
    bloom.setSize(Math.max(1, Math.floor(w / 2)), Math.max(1, Math.floor(h / 2)));
    starMat.uniforms.uPixelRatio.value = pr;
  }
  window.addEventListener('resize', resize);
  resize();

  function renderOnce() {
    if (bloomEnabled) composer.render();
    else renderer.render(scene, camera);
  }
  function update(realDt) {
    const dt = clamp(Number.isFinite(realDt) ? realDt : 0.016, 0, 0.1);
    time.value += dt;
    if (!REDUCED) driftTime.value += dt;
    starMat.uniforms.uTime.value = time.value;
    for (const m of nebulaMats) m.uniforms.uTime.value = driftTime.value;
    // billboards face the camera; slow drift of the whole backdrop
    for (const child of nebulaGroup.children) {
      if (child !== galaxyGroup) child.quaternion.copy(camera.quaternion);
    }
    if (!REDUCED) {
      nebulaGroup.rotation.y += 0.002 * dt;
      galBlue.rotation.z += 0.004 * dt; galGold.rotation.z -= 0.004 * dt;
    }
    syncBodies(dt);
    syncDust();
    // black-hole photon ring stays camera-facing; disk precesses slowly
    for (const e of visuals.values()) {
      if (e.vis.photon) {
        e.vis.photon.quaternion.copy(e.vis.group.getWorldQuaternion(new THREE.Quaternion()).invert()
          .multiply(camera.quaternion));
        if (!REDUCED) e.vis.group.rotation.y += 0.01 * dt;
      }
    }
    // selection ring tracks the selected body, billboarded
    const sel = selectedId != null ? visuals.get(selectedId) : null;
    if (sel) {
      selRing.visible = true;
      const r = Math.max(bodyRadius(sel.body), 1);
      selRing.position.set(sel.body.pos[0], sel.body.pos[1], sel.body.pos[2]);
      selRing.scale.setScalar(r);
      selRing.quaternion.copy(camera.quaternion);
    } else selRing.visible = false;
    updateFollow();
    updateFlight(dt);
    controls.update();
    updateLabels();
    renderOnce();
  }

  const api = {
    scene, camera, update, renderOnce,
    /** true when the OS/browser requested reduced motion (frozen drift,
     *  no twinkle, gentler bloom). Learning layers read this instead of
     *  re-querying matchMedia so behaviour stays consistent. */
    reducedMotion: REDUCED,
    /** Clear every body's trail (rewind / lab resets teleport bodies past
     *  the automatic >50-unit jump break only sometimes; explicit clear
     *  is the honest reset). */
    clearTrails() {
      for (const e of visuals.values()) {
        e.trailPts.length = 0;
        e.trail.geometry.setDrawRange(0, 0);
        e.trail.visible = false;
        if (e.label) { /* label position refreshes next update */ }
      }
    },
    /** Apply partial bloom params; returns the applied copy it set. */
    setBloomParams(params) {
      const p = params || {};
      if (Number.isFinite(p.strength)) bloom.strength = p.strength;
      if (Number.isFinite(p.radius)) bloom.radius = p.radius;
      if (Number.isFinite(p.threshold)) bloom.threshold = p.threshold;
      return { strength: bloom.strength, radius: bloom.radius, threshold: bloom.threshold };
    },
    /** Read current bloom params plus the enabled flag. */
    getBloomParams() {
      return {
        strength: bloom.strength,
        radius: bloom.radius,
        threshold: bloom.threshold,
        enabled: bloomEnabled,
      };
    },
    /** Toggle OrbitControls. Returns the previous enabled value.
     *  Overlay drag-to-launch uses this so orbiting is suspended during
     *  a drag and restored on release. */
    setControlsEnabled(enabled) {
      const prev = !!controls.enabled;
      controls.enabled = !!enabled;
      return prev;
    },
    /** Register a persistent overlay group under this scene. Non-object
     *  or duplicate registration is a no-op returning the group (or
     *  null). Callers own deeper disposal; this only mounts. */
    registerOverlayGroup(group) {
      if (!group || typeof group !== 'object') return null;
      let already = false;
      scene.traverse((o) => { if (o === group) already = true; });
      if (!already) scene.add(group);
      return group;
    },
    /** Project a world [x,y,z] to canvas pixel coords {x,y,behind}.
     *  Uses canvas client size; behind=true when the point is outside
     *  the NDC frustum / behind the camera. Read-only helper for
     *  overlay labels and leader lines. */
    projectToScreen(worldPos) {
      if (!worldPos) return { x: 0, y: 0, behind: true };
      const w = canvas.clientWidth || window.innerWidth || 1;
      const h = canvas.clientHeight || window.innerHeight || 1;
      tmpV1.set(worldPos[0] || 0, worldPos[1] || 0, worldPos[2] || 0).project(camera);
      const behind = !(tmpV1.z < 1 && Math.abs(tmpV1.x) <= 1 && Math.abs(tmpV1.y) <= 1);
      return {
        x: (tmpV1.x * 0.5 + 0.5) * w,
        y: (-tmpV1.y * 0.5 + 0.5) * h,
        behind,
      };
    },
    setFollow(body) {
      followBody = body || null;
      followPrev = followBody && followBody.pos
        ? new THREE.Vector3(followBody.pos[0], followBody.pos[1], followBody.pos[2]) : null;
      if (followBody) controls.autoRotate = false;
    },
    getFollow() { return followBody; },
    flyTo, cancelFlight,
    setTrailsEnabled(b) {
      trailsEnabled = !!b;
      for (const e of visuals.values()) e.trail.visible = trailsEnabled && e.trailPts.length > 1;
    },
    setLabelsEnabled(b) {
      labelsOn = !!b;
      if (!labelsOn) for (const e of visuals.values()) if (e.label) e.label.style.display = 'none';
    },
    setNebulaEnabled(b) { nebulaGroup.visible = !!b; },
    setBloomEnabled(b) { bloomEnabled = !!b; },
    pick, screenToWorldOnPlane,
    setGhost(posArr, velArr) {
      if (!posArr) { ghostGroup.visible = false; return; }
      ghostGroup.visible = true;
      ghostGroup.position.set(posArr[0], posArr[1], posArr[2]);
      if (velArr) {
        const dir = new THREE.Vector3(velArr[0], velArr[1], velArr[2]);
        const len = dir.length();
        ghostArrow.visible = len > 0.001;
        if (len > 0.001) {
          ghostArrow.setDirection(dir.normalize());
          ghostArrow.setLength(clamp(len * 2.2, 10, 160), 8, 4);
        }
      } else ghostArrow.visible = false;
    },
    resize,
  };
  // selectedId highlight: settable property, integrator assigns a body id (or null).
  Object.defineProperty(api, 'selectedId', {
    get() { return selectedId; },
    set(v) { selectedId = v != null && v !== '' ? v : null; },
    enumerable: true,
  });
  return api;
}

