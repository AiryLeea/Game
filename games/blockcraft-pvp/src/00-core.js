/* Blockcraft Battle Ground — World constants, renderer, scene, camera and the sky dome.
   00-core.js
   Part of a split that loads as classic <script> tags (see index.html). */
'use strict';
/* ---------------- world constants ---------------- */
const CHUNK = 16;
const CHUNKS = 16;
const WORLD = CHUNK * CHUNKS;          // 256 blocks across
const HEIGHT = 80;
const SEA = 22;

/* The world seed is runtime data now: ?seed= wins, then the last seed saved by
   the lobby, then the original hand-authored world. 20-world.js reads SEED for
   every noise lookup, so assigning SEED before generateTerrain() re-rolls the
   whole map deterministically (including villages and dragon routes). */
function resolveWorldSeed() {
  const fallback = 20261104;
  try {
    const params = new URLSearchParams(location.search);
    const raw = params.has('seed') ? params.get('seed') : localStorage.getItem('blockcraft.seed');
    if (raw == null || String(raw).trim() === '') return fallback;
    const text = String(raw).trim();
    if (/^-?\d+$/.test(text)) {
      const n = Number(text);
      if (Number.isSafeInteger(n)) return n >>> 0;
    }
    return BC.hashSeed(text) || fallback;
  } catch (e) {
    return fallback;
  }
}
let SEED = resolveWorldSeed();

function safeName(value, fallback = '???') {
  const name = String(value ?? '').replace(/[^\p{L}\p{M}\p{N}_ .'-]/gu, '').trim().slice(0, 14);
  return name.replace(/[\uD800-\uDBFF]$/, '') || fallback;
}

const RANDOM_NAMES = Object.freeze([
  '乌龟的黑头', '奶白的雪子', '酒精装瓶子', '变老的大二',
  '火鸡味锅巴', '乳红色粉头', '鸡哥坐大巴', '牛皮裹包子',
  '老牛的长子', '巨龟的大头', '做人要有爱', '女友是炮兵',
  '绝活是口技', '乳白的雪沟', '灵龟的光头', '阴冷的冰道',
  '鸡蛋的下巴', '好鸡的大巴', '打野爱团战', '好牛的黑子',
  '酸奶的甜头', '巨人的树根', '鸡精加蛋液', '好高的浪潮',
  '飞龙打火机', '牛肉味奶棒', '海龟咬鱼头', '开春就发车',
  '自然会欣慰', '口头搞外交', '金黄的鱼片', '精装的原液'
]);

// One uniform draw among the names available to this seat.
function drawPlayerName(current, ...rosters) {
  const used = new Set([current]);
  for (const roster of rosters) {
    for (const player of roster.values()) used.add(player.name);
  }
  const free = RANDOM_NAMES.filter(name => !used.has(name));
  return free.length ? free[Math.floor(Math.random() * free.length)] : '';
}

const AIR = 0, GRASS = 1, DIRT = 2, STONE = 3, SAND = 4, LOG = 5,
      LEAVES = 6, PLANKS = 7, COBBLE = 8, BRICK = 9, WATER = 10,
      GLASS = 11, STONEBRICK = 12, MOSSY = 13, SNOW = 14, GRAVEL = 15,
      SANDSTONE = 16, GOLD_ORE = 17, GOLD_BLOCK = 18, DIAMOND_ORE = 19, DIAMOND_BLOCK = 20,
      MUD = 21, CACTUS = 22;

/* ---------------- renderer / scene ---------------- */
const canvasHost = document.getElementById('app');
// CSS pixels relative to the playable area. Only the installed iPad app
// reserves a strip above the entire scene, including all its fixed overlays.
const gameViewport = { width: window.innerWidth, height: window.innerHeight, top: 0 };
const BC_COARSE = (() => { try { return matchMedia('(pointer: coarse)').matches; } catch (e) { return false; } })();

// Canvas antialiasing is fixed at creation. Keep the presentation surface
// single-sampled and let the selected tier request multisampling offscreen.
const bcCanvas = document.createElement('canvas');
const bcGl2 = bcCanvas.getContext('webgl2', {
  antialias: false,
  alpha: false,
  depth: true,
  stencil: false,
  powerPreference: 'high-performance',
  // Keep the last complete picture until the single-sample canvas is replaced.
  preserveDrawingBuffer: true,
  desynchronized: true
});
const renderer = new THREE.WebGLRenderer({
  canvas: bcCanvas,
  context: bcGl2 || undefined,
  antialias: false,
  powerPreference: 'high-performance'
});
const BC_IS_WEBGL2 = !!(renderer.capabilities && renderer.capabilities.isWebGL2);
renderer.setSize(gameViewport.width, gameViewport.height);
renderer.outputColorSpace = THREE.SRGBColorSpace;
canvasHost.appendChild(renderer.domElement);

const scene = new THREE.Scene();
// The world root never moves. Forcing its matrix dirty each frame makes Three
// update every joint even on distant actors whose matrix updates are disabled.
scene.matrixAutoUpdate = false;
// Keep the same sightlines across tiers; fade only the distant map boundary.
scene.fog = new THREE.Fog(0xb9d6ee, 160, WORLD);

const camera = new THREE.PerspectiveCamera(74, gameViewport.width / gameViewport.height, 0.08, 1600);
camera.rotation.order = 'YXZ';

/* Atmospheric scattering sky dome with sun disc, Mie halo and procedural cloud band */
// Store the noise lattice once. Each cloud octave now interpolates four
// corners with a single filtered texture read instead of four fragment hashes.
const skyNoiseSize = 64;
const skyNoiseBytes = new Uint8Array(skyNoiseSize * skyNoiseSize);
for (let z = 0; z < skyNoiseSize; z++) for (let x = 0; x < skyNoiseSize; x++) {
  const px = (x < skyNoiseSize / 2 ? x : x - skyNoiseSize) * 123.34;
  const pz = (z < skyNoiseSize / 2 ? z : z - skyNoiseSize) * 456.21;
  const u = px - Math.floor(px), v = pz - Math.floor(pz);
  const dot = u * (u + 45.32) + v * (v + 45.32);
  const hash = (u + dot) * (v + dot);
  skyNoiseBytes[z * skyNoiseSize + x] = Math.round((hash - Math.floor(hash)) * 255);
}
const skyNoise = new THREE.DataTexture(skyNoiseBytes, skyNoiseSize, skyNoiseSize,
  BC_IS_WEBGL2 ? THREE.RedFormat : THREE.LuminanceFormat);
skyNoise.wrapS = skyNoise.wrapT = THREE.RepeatWrapping;
skyNoise.minFilter = skyNoise.magFilter = THREE.LinearFilter;
skyNoise.needsUpdate = true;
const skyMat = new THREE.ShaderMaterial({
  uniforms: {
    top:     { value: new THREE.Color(0x1f5ca8) },
    mid:     { value: new THREE.Color(0x88bce8) },
    bottom:  { value: new THREE.Color(0xdbeaf7) },
    sunDir:  { value: new THREE.Vector3(0.42, 0.85, 0.27).normalize() },
    sunCol:  { value: new THREE.Color(0xfff4d8) },
    uTime:   { value: 0 },
    uClouds: { value: 1.0 },
    uCloudNoise: { value: skyNoise }
  },
  vertexShader: `
    varying vec3 vDir;
    void main() {
      vDir = normalize(position);
      vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      gl_Position = clip.xyww;
    }`,
  fragmentShader: `
    uniform vec3 top;
    uniform vec3 mid;
    uniform vec3 bottom;
    uniform vec3 sunDir;
    uniform vec3 sunCol;
    uniform float uTime;
    uniform float uClouds;
    uniform sampler2D uCloudNoise;
    varying vec3 vDir;

    float vnoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return texture2D(uCloudNoise, (i + f + 0.5) / ${skyNoiseSize}.0).r;
    }

    void main() {
      vec3 d = normalize(vDir);
      float h = clamp(d.y, -1.0, 1.0);
      vec3 col = h > 0.0
        ? mix(mid, top, pow(h, 0.58))
        : mix(mid, bottom, pow(min(-h * 2.2, 1.0), 0.72));

      // Warm horizon atmospheric scatter + Mie sun glow + sharp sun disc
      float sunCos = max(dot(d, normalize(sunDir)), 0.0);
      float horizon = pow(1.0 - abs(h), 4.0);
      col = mix(col, vec3(0.95, 0.90, 0.82), horizon * 0.24 * (0.35 + 0.65 * sunCos));
      col += sunCol * (pow(sunCos, 10.0) * 0.22 + pow(sunCos, 160.0) * 0.85 + smoothstep(0.9985, 0.9996, sunCos) * 2.2);

      // Lightweight procedural voxel-friendly cloud layer (disabled on low tier)
      if (uClouds > 0.05 && d.y > 0.04) {
        vec2 uv = d.xz / (d.y + 0.16) * 2.1 + vec2(uTime * 0.014, uTime * 0.007);
        float c1 = vnoise(uv);
        float c2 = vnoise(uv * 2.3 + vec2(17.1, 9.4));
        float cloud = smoothstep(0.56, 0.80, c1 * 0.68 + c2 * 0.32);
        float fade = smoothstep(0.04, 0.24, d.y);
        vec3 cloudCol = mix(vec3(0.84, 0.89, 0.96), vec3(1.0, 0.98, 0.93), 0.45 + 0.55 * sunCos);
        col = mix(col, cloudCol, cloud * fade * 0.58 * uClouds);
      }
      gl_FragColor = vec4(col, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
  side: THREE.BackSide,
  depthWrite: false,
  fog: false
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(700, 28, 16), skyMat);
sky.position.set(WORLD / 2, 0, WORLD / 2);
// Draw only uncovered sky pixels, before the depth-tested silhouette passes.
sky.renderOrder = 0.5;
sky.frustumCulled = false;
scene.add(sky);
