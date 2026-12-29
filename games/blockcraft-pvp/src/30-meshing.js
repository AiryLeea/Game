/* Blockcraft PvP — WASM Greedy Meshing + WebGL2 Tiled PBR Materials.
   30-meshing.js
   Part of a split that loads as classic <script> tags (see index.html).
   - When BC_WASM is ready, builds greedy-merged chunks in Rust/WASM (5x–10x fewer
      triangles & vertices than per-face emission), packing per-vertex atlas cells
     so a custom WebGL2 shader patch wraps repeating UVs cleanly inside the 8x8 atlas.
   - Falls back seamlessly to classic JS per-face meshing if WASM is unavailable.
   - Materials scale cleanly from low-end MeshLambert/Standard to high-end WebGL2 PBR
     with procedural normal + roughness maps, animated water ripples & Fresnel sky glint. */
'use strict';

/* ---------------- meshing ---------------- */
const FACES = [
  { dir: [ 1, 0, 0], nAxis: 0, corners: [[1,0,0],[1,1,0],[1,1,1],[1,0,1]], uvs: [[0,0],[0,1],[1,1],[1,0]], shade: 0.88 },
  { dir: [-1, 0, 0], nAxis: 0, corners: [[0,0,1],[0,1,1],[0,1,0],[0,0,0]], uvs: [[0,0],[0,1],[1,1],[1,0]], shade: 0.88 },
  { dir: [ 0, 1, 0], nAxis: 1, corners: [[0,1,0],[0,1,1],[1,1,1],[1,1,0]], uvs: [[0,0],[0,1],[1,1],[1,0]], shade: 1.00 },
  { dir: [ 0,-1, 0], nAxis: 1, corners: [[0,0,0],[1,0,0],[1,0,1],[0,0,1]], uvs: [[0,0],[1,0],[1,1],[0,1]], shade: 0.72 },
  { dir: [ 0, 0, 1], nAxis: 2, corners: [[0,0,1],[1,0,1],[1,1,1],[0,1,1]], uvs: [[0,0],[1,0],[1,1],[0,1]], shade: 0.95 },
  { dir: [ 0, 0,-1], nAxis: 2, corners: [[1,0,0],[0,0,0],[0,1,0],[1,1,0]], uvs: [[0,0],[1,0],[1,1],[0,1]], shade: 0.95 }
];
const AO_LEVELS = [0.50, 0.67, 0.84, 1.0];
for (const face of FACES) {
  const a = (face.nAxis + 1) % 3, b = (face.nAxis + 2) % 3;
  face.aoOffsets = face.corners.map((corner) => {
    const sideA = [0, 0, 0], sideB = [0, 0, 0];
    sideA[a] = corner[a] ? 1 : -1;
    sideB[b] = corner[b] ? 1 : -1;
    return [sideA, sideB];
  });
}

function buildChunkGeometryJS(cx, cz, pass) {
  const positions = [], normals = [], uvs = [], tiles = [], colors = [], indices = [];
  let vc = 0;
  const X0 = cx * CHUNK, Z0 = cz * CHUNK;

  for (let x = X0; x < X0 + CHUNK; x++) {
    for (let z = Z0; z < Z0 + CHUNK; z++) {
      for (let y = 0; y < HEIGHT; y++) {
        const block = getBlock(x, y, z);
        if (block === AIR) continue;
        const isWater = block === WATER;
        const isGlass = block === GLASS;
        if (pass === 0 && (isWater || isGlass)) continue;
        if (pass === 1 && !isGlass) continue;
        if (pass === 2 && !isWater) continue;

        const def = BLOCK_DEFS[block];

        for (let fi = 0; fi < FACES.length; fi++) {
          const f = FACES[fi];
          const nb = getBlock(x + f.dir[0], y + f.dir[1], z + f.dir[2]);
          if (isWater) { if (nb !== AIR) continue; }
          else if (isGlass) { if (nb !== AIR && nb !== WATER) continue; }
          else if (nb !== AIR && nb !== WATER && nb !== GLASS) continue;

          const tile = isWater ? 21 : (f.dir[1] === 1 ? def.top : f.dir[1] === -1 ? def.bottom : def.side);
          const col = tile % ATLAS_COLS, row = Math.floor(tile / ATLAS_COLS);

          for (let c = 0; c < 4; c++) {
            const corner = f.corners[c];
            let py = y + corner[1];
            if (isWater && f.dir[1] !== -1 && corner[1] === 1) py = y + 0.88;
            positions.push(x + corner[0], py, z + corner[2]);
            normals.push(f.dir[0], f.dir[1], f.dir[2]);

            const suv = f.uvs[c];
            uvs.push(suv[0], suv[1]);
            tiles.push(col, ATLAS_ROWS - 1 - row);

            let ao = 1;
            if (!isWater && !isGlass) {
              const [o1, o2] = f.aoOffsets[c];
              const bx = x + f.dir[0], by = y + f.dir[1], bz = z + f.dir[2];
              const s1 = isOpaque(bx + o1[0], by + o1[1], bz + o1[2]) ? 1 : 0;
              const s2 = isOpaque(bx + o2[0], by + o2[1], bz + o2[2]) ? 1 : 0;
              const sc = isOpaque(bx + o1[0] + o2[0], by + o1[1] + o2[1], bz + o1[2] + o2[2]) ? 1 : 0;
              const lvl = (s1 && s2) ? 1 : 3 - (s1 + s2 + sc);
              ao = AO_LEVELS[lvl];
            }
            const sh = f.shade * ao;
            colors.push(sh);
          }
          indices.push(vc, vc + 1, vc + 2, vc, vc + 2, vc + 3);
          vc += 4;
        }
      }
    }
  }

  if (vc === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Int8BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Uint8BufferAttribute(uvs, 2));
  geo.setAttribute('aTileCell', new THREE.Uint8BufferAttribute(tiles, 2));
  geo.setAttribute('aShade', new THREE.Float32BufferAttribute(colors, 1));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

function buildChunkGeometry(cx, cz, pass) {
  if (typeof BC_WASM !== 'undefined' && BC_WASM.ready) {
    return BC_WASM.buildChunkGreedy(cx, cz, pass);
  }
  return buildChunkGeometryJS(cx, cz, pass);
}

/* ---------------- WebGL2 Greedy-Atlas Shader Patch ----------------
   Allows greedy-merged quads (UV in [0..W, 0..H]) to sample an 8x8 atlas
   tile cleanly without bleeding into neighboring tiles, while keeping full
   Three.js PBR lighting, shadows, normalMap, roughnessMap and envMap intact. */
const bcShaderUniforms = {
  uTime: { value: 0 },
  uSunDir: { value: new THREE.Vector3(0.42, 0.85, 0.27).normalize() },
  uWaterWave: { value: 1.0 },
  uPbrRelief: { value: 1.0 }
};

function patchGreedyAtlasMaterial(material, opts) {
  const isWater = !!(opts && opts.water);
  const tag = (opts && opts.tag) || 'solid';
  material.customProgramCacheKey = () => 'bc-greedy-' + tag;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = bcShaderUniforms.uTime;
    shader.uniforms.uSunDir = bcShaderUniforms.uSunDir;
    shader.uniforms.uWaterWave = bcShaderUniforms.uWaterWave;
    shader.uniforms.uPbrRelief = bcShaderUniforms.uPbrRelief;

    shader.vertexShader = shader.vertexShader
      // Chunk coordinates are already world coordinates. A batch needs no
      // per-vertex transform texture lookup, even on the multi-draw path.
      .replace('#include <batching_vertex>', `#ifdef USE_BATCHING
         mat4 batchingMatrix = mat4(1.0);
       #endif`)
      .replace(
        '#include <common>',
        `#include <common>
         attribute vec2 aTileCell;
         attribute float aShade;
         varying vec2 vTileOrigin;
         varying float vBcShade;
         varying vec2 vLocalUv;
         varying vec3 vBcWorldPos;
         uniform float uTime;
         uniform float uWaterWave;`
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
         vTileOrigin = aTileCell / vec2(${ATLAS_COLS}.0, ${ATLAS_ROWS}.0);
         vBcShade = aShade;
         vLocalUv = uv;`
      )
      .replace(
        '#include <begin_vertex>',
        isWater
          ? `#include <begin_vertex>
              if (uWaterWave > 0.0 && normal.y > 0.5) {
                vec4 wp = modelMatrix * vec4(transformed, 1.0);
                transformed.y += sin(wp.x * 1.15 + uTime * 2.2) * cos(wp.z * 0.95 + uTime * 1.7) * 0.035 * uWaterWave;
              }`
          : '#include <begin_vertex>'
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
         vBcWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );

    // Helper in fragment shader maps repeating vLocalUv into the exact tile rect with half-texel inset
    const atlasFn = `
      varying vec2 vTileOrigin;
      varying float vBcShade;
      varying vec2 vLocalUv;
      varying vec3 vBcWorldPos;
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform float uWaterWave;
      uniform float uPbrRelief;
      vec2 bcAtlasUv(vec2 localUv) {
        vec2 tileUv = clamp(fract(localUv), 0.5 / ${TILE_PX}.0, 1.0 - 0.5 / ${TILE_PX}.0);
        return vTileOrigin + tileUv / vec2(${ATLAS_COLS}.0, ${ATLAS_ROWS}.0);
      }
      float bcTileLod() {
        #if __VERSION__ >= 300
          // Differentiate the unwrapped coordinates. Crossing a voxel edge
          // must not look like an entire tile squeezed into one screen pixel.
          vec2 dx = dFdx(vLocalUv) * ${TILE_PX}.0, dy = dFdy(vLocalUv) * ${TILE_PX}.0;
          return min(${Math.log2(TILE_PX)}.0, 0.5 * log2(max(1.0, max(dot(dx, dx), dot(dy, dy)))));
        #else
          return 0.0;
        #endif
      }
      vec4 bcAtlasSample(sampler2D atlas, vec2 uv, float lod) {
        #if __VERSION__ >= 300
          return textureLod(atlas, uv, lod);
        #else
          return texture2D(atlas, uv);
        #endif
      }
    `;

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${atlasFn}`)
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
           vec2 bcMapUv = bcAtlasUv(vLocalUv${isWater ? ' + vec2(uTime * 0.06, uTime * 0.04) * uWaterWave' : ''});
           float bcLod = bcTileLod();
           vec4 sampledDiffuseColor = bcAtlasSample(map, bcMapUv, bcLod);
           diffuseColor *= sampledDiffuseColor;
           diffuseColor.rgb *= vBcShade;
         #endif`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
         #ifdef USE_NORMALMAP
           vec4 bcSurface = bcAtlasSample(normalMap, bcMapUv, bcLod);
           roughnessFactor *= mix(1.0, bcSurface.a, uPbrRelief);
         #endif`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_NORMALMAP_OBJECTSPACE
           normal = bcSurface.xyz * 2.0 - 1.0;
           #ifdef FLIP_SIDED
             normal = - normal;
           #endif
           #ifdef DOUBLE_SIDED
             normal = normal * faceDirection;
           #endif
           normal = normalize( normalMatrix * normal );
         #elif defined( USE_NORMALMAP_TANGENTSPACE )
           vec3 mapN = bcSurface.xyz * 2.0 - 1.0;
           mapN.xy *= normalScale * uPbrRelief;
           vec3 bcQ0 = dFdx( - vViewPosition );
           vec3 bcQ1 = dFdy( - vViewPosition );
           vec2 bcSt0 = dFdx( vLocalUv );
           vec2 bcSt1 = dFdy( vLocalUv );
           vec3 bcN = normalize( normal );
           vec3 bcQ1perp = cross( bcQ1, bcN );
           vec3 bcQ0perp = cross( bcN, bcQ0 );
           vec3 bcT = bcQ1perp * bcSt0.x + bcQ0perp * bcSt1.x;
           vec3 bcB = bcQ1perp * bcSt0.y + bcQ0perp * bcSt1.y;
           float bcDet = max( dot( bcT, bcT ), dot( bcB, bcB ) );
           float bcScale = ( bcDet == 0.0 ) ? 0.0 : faceDirection * inversesqrt( bcDet );
           normal = normalize( bcT * ( mapN.x * bcScale ) + bcB * ( mapN.y * bcScale ) + bcN * mapN.z );
         #endif`
      );

    if (isWater) {
      // Animated Fresnel specular & caustic shimmer on water surfaces
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `vec3 bcViewDir = normalize(cameraPosition - vBcWorldPos);
         float bcFresnel = pow(1.0 - max(dot(bcViewDir, vec3(0.0, 1.0, 0.0)), 0.0), 3.2);
         outgoingLight += vec3(0.14, 0.24, 0.34) * bcFresnel;
         if (uWaterWave > 0.0) {
           float ripple = sin(vBcWorldPos.x * 2.4 + uTime * 2.8) * sin(vBcWorldPos.z * 2.1 - uTime * 2.3);
           vec3 waveN = normalize(vec3(ripple * 0.08 * uWaterWave, 1.0, ripple * 0.06 * uWaterWave));
           float spec = pow(max(dot(reflect(-uSunDir, waveN), bcViewDir), 0.0), 48.0);
           outgoingLight += vec3(1.0, 0.96, 0.86) * spec * 0.55 * uWaterWave;
         }
         diffuseColor.a = 0.72 + bcFresnel * 0.22;
         #include <opaque_fragment>`
      );
    }
  };
  return material;
}

// High-tier WebGL2 PBR solid material + Low-tier fast Lambert solid material
const solidMaterialPbr = patchGreedyAtlasMaterial(new THREE.MeshStandardMaterial({
  map: atlasTexture,
  normalScale: new THREE.Vector2(0.45, 0.45),
  roughness: 0.92,
  metalness: 0.04
}), { tag: 'solid-pbr' });

const solidMaterialFast = patchGreedyAtlasMaterial(new THREE.MeshLambertMaterial({
  map: atlasTexture
}), { tag: 'solid-fast' });

// Default export symbol preserved for existing callers (`41-graphics.js` swaps active material per tier)
let solidMaterial = solidMaterialPbr;

const glassMaterial = patchGreedyAtlasMaterial(new THREE.MeshPhysicalMaterial({
  map: atlasTexture,
  transparent: true,
  opacity: 0.62,
  roughness: 0.08,
  metalness: 0.05,
  reflectivity: 0.85,
  side: THREE.DoubleSide,
  depthWrite: false,
  forceSinglePass: true
}), { tag: 'glass' });

const waterMaterial = patchGreedyAtlasMaterial(new THREE.MeshStandardMaterial({
  map: atlasTexture,
  transparent: true,
  opacity: 0.80,
  roughness: 0.14,
  metalness: 0.08,
  side: THREE.DoubleSide,
  depthWrite: false,
  forceSinglePass: true
}), { tag: 'water', water: true });

// Low keeps the tiled colours and translucency without sampling reflections
// or evaluating the wave and specular shaders.
function fastTranslucent(tag, opacity) {
  return patchGreedyAtlasMaterial(new THREE.MeshLambertMaterial({
    map: atlasTexture, transparent: true, opacity, side: THREE.DoubleSide,
    depthWrite: false, forceSinglePass: true
  }), { tag });
}
const glassMaterialFast = fastTranslucent('glass-fast', 0.62);
const waterMaterialFast = fastTranslucent('water-fast', 0.80);

const chunkMeshes = new Map();

// Keep per-chunk culling and the original geometry for tier switches. An edit
// retires just its old draw range; the new mesh can render immediately, without
// re-uploading the entire map. Bulk builds share a single draw submission.
const terrainDraws = (() => {
  const batches = new Set(), pending = new Set();
  function release(batch) {
    batches.delete(batch);
    scene.remove(batch);
    batch.dispose();
  }
  function remove(rec) {
    pending.delete(rec);
    if (!rec.batch) return;
    rec.batch.setVisibleAt(rec.slot, false);
    if (--rec.batch.userData.live === 0) release(rec.batch);
    rec.batch = null;
  }
  function add(rec) {
    if (BC_IS_WEBGL2 && solidMaterial === solidMaterialFast && rec.solid) pending.add(rec);
  }
  function reset() {
    for (const batch of batches) release(batch);
    pending.clear();
    for (const rec of chunkMeshes.values()) {
      rec.batch = null;
      if (rec.solid) rec.solid.visible = true;
      add(rec);
    }
  }
  function flush() {
    if (pending.size < 16) return;
    // Bound retained holes after long rounds with edits in many regions.
    if (batches.size >= 6) reset();
    let vertices = 0, indices = 0;
    for (const {solid} of pending) {
      vertices += solid.geometry.attributes.position.count;
      indices += solid.geometry.index.count;
    }
    // Index 65535 is reserved for primitive restart in WebGL2. Ensure Three
    // uses 32-bit indices if the last vertex lands on that exact value.
    const batch = new THREE.BatchedMesh(pending.size, vertices === 65536 ? 65537 : vertices, indices, solidMaterialFast);
    batch.name = 'low-terrain';
    batch.matrixAutoUpdate = batch.matrixWorldAutoUpdate = false;
    batch.userData.live = pending.size;
    for (const rec of pending) {
      rec.slot = batch.addGeometry(rec.solid.geometry);
      rec.batch = batch;
      rec.solid.visible = false;
    }
    batches.add(batch);
    scene.add(batch);
    pending.clear();
  }
  return { add, remove, reset, flush };
})();

function disposeChunk(rec) {
  if (!rec) return;
  terrainDraws.remove(rec);
  for (const key of ['solid', 'glass', 'water']) {
    const m = rec[key];
    if (m) { scene.remove(m); m.geometry.dispose(); }
  }
}

function setWorldSolidMaterial(mat) {
  if (solidMaterial === mat) return;
  solidMaterial = mat;
  terrainDraws.reset();
  const fast = mat === solidMaterialFast;
  chunkMeshes.forEach((rec) => {
    if (rec.solid) rec.solid.material = mat;
    if (rec.glass) rec.glass.material = fast ? glassMaterialFast : glassMaterial;
    if (rec.water) rec.water.material = fast ? waterMaterialFast : waterMaterial;
  });
}

// Each greedy pass sweeps the chunk in six directions. Check the live voxel
// bytes once so a chunk without glass or water never pays for those sweeps.
function chunkLayerMask(cx, cz, voxels=blocks, width=WORLD, height=HEIGHT, size=CHUNK, glass=GLASS, water=WATER) {
  const x0 = cx * size, z0 = cz * size;
  let mask = 1;
  for (let y = 0; y < height; y++) {
    for (let z = z0; z < z0 + size; z++) {
      const start = (y * width + z) * width + x0;
      for (let i = start; i < start + size; i++) {
        if (voxels[i] === glass) mask |= 2;
        else if (voxels[i] === water) mask |= 4;
      }
      if (mask === 7) return mask;
    }
  }
  return mask;
}

function rebuildChunk(cx, cz, packed) {
  if (cx < 0 || cx >= CHUNKS || cz < 0 || cz >= CHUNKS) return;
  if (!packed) BC.api.meshJobs?.invalidate(cz * CHUNKS + cx);
  const key = cx + ',' + cz;
  disposeChunk(chunkMeshes.get(key));

  const rec = { solid: null, glass: null, water: null };
  const mask = packed ? 7 : chunkLayerMask(cx, cz);
  const fast = solidMaterial === solidMaterialFast;
  const layers = [
    ['solid', 0, solidMaterial, 0],
    ['glass', 1, fast ? glassMaterialFast : glassMaterial, 1],
    ['water', 2, fast ? waterMaterialFast : waterMaterial, 2]
  ];
  for (const [slot, pass, material, order] of layers) {
    if (!(mask & (1 << pass))) continue;
    const geo = packed ? BC_WASM.meshGeometry(packed[pass]) : buildChunkGeometry(cx, cz, pass);
    if (geo) {
      const mesh = new THREE.Mesh(geo, material);
      mesh.renderOrder = order;
      // Chunk vertices are already in world space; both matrices stay identity.
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
      mesh.castShadow = mesh.receiveShadow = pass === 0;
      if (pass === 2) mesh.receiveShadow = true;
      scene.add(mesh);
      rec[slot] = mesh;
    }
  }
  chunkMeshes.set(key, rec);
  terrainDraws.add(rec);
}

BC.on('renderWarmup', group => {
  // Low draws the initial solids in batches, but an edited chunk goes
  // through the standalone shader until the next batch fills up.
  if (!BC_IS_WEBGL2 || solidMaterial !== solidMaterialFast) return;
  for (const { solid } of chunkMeshes.values()) {
    if (!solid) continue;
    group.add(new THREE.Mesh(solid.geometry, solid.material));
    break;
  }
});

BC.on('preRender', (dt) => {
  bcShaderUniforms.uTime.value += Math.min(0.05, dt || 0.016);
}, 5);
