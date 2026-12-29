/* Blockcraft PvP — lighting, shadows, bloom and dynamic resolution.
   Query override: ?gfx=low|medium|high|ultra (persisted to localStorage). */
'use strict';

const GFX_TIERS = ['low', 'medium', 'high', 'ultra'];
const GFX_SUN_OFFSET = new THREE.Vector3(48, 96, 30);
const gfxShadowRight = new THREE.Vector3(GFX_SUN_OFFSET.z, 0, -GFX_SUN_OFFSET.x).normalize();
const gfxShadowUp = new THREE.Vector3().crossVectors(GFX_SUN_OFFSET, gfxShadowRight).normalize();
const gfxShadowFocus = new THREE.Vector3();

const GFX_PRESETS = {
  low: {
    label: '流畅',
    shadows: false, shadowMap: 0, shadowSpan: 44, shadowSkip: 4,
    pbr: false, pbrRelief: 0.0, waterWave: 0.0, clouds: 0.0,
    bloom: false, maxDpr: 0.85, minDpr: 0.65
  },
  medium: {
    label: '均衡',
    shadows: true, shadowMap: 1024, shadowSpan: 48, shadowSkip: 3,
    pbr: true, pbrRelief: 0.55, waterWave: 0.65, clouds: 0.5,
    bloom: false, maxDpr: 1.25, minDpr: 0.80
  },
  high: {
    label: '高清',
    shadows: true, shadowMap: 1536, shadowSpan: 56, shadowSkip: 2,
    pbr: true, pbrRelief: 0.90, waterWave: 1.0, clouds: 0.85,
    bloom: true, bloomStrength: 0.24, maxDpr: 1.75, minDpr: 1.0
  },
  ultra: {
    label: '极致',
    shadows: true, shadowMap: 2048, shadowSpan: 68, shadowSkip: 1,
    pbr: true, pbrRelief: 1.0, waterWave: 1.0, clouds: 1.0,
    bloom: true, bloomStrength: 0.34, maxDpr: 2.0, minDpr: 1.15
  }
};

const gfx = {
  quality: 'high',
  shadows: false,
  envMap: null,
  tagged: new WeakSet(),
  scanAt: 0,
  drsScale: 1.0,
  drsEmaMs: 16.6,
  drsDirection: 0,
  drsLastAdjust: 0,
  gpuInfo: '',
  samples: 0,
  screenRT: null,
  screenUnavailable: false,
  post: null
};
const gfxBufferSize = new THREE.Vector2();
const gfxContextAttrs = renderer.getContext().getContextAttributes();
// Multisampled canvases already resolve a full frame. WebGL2 also forbids
// copying into a multisampled destination with blitFramebuffer.
const gfxDirectCanvas = BC_IS_WEBGL2 && gfxContextAttrs?.desynchronized && !gfxContextAttrs.antialias;
const gfxScreenFog = new THREE.Color();
const gfxCanBloom = BC_IS_WEBGL2 && renderer.extensions.has('EXT_color_buffer_float');
// Three prefilters reflections for standard/physical materials into a half-float target.
const gfxCanFilterEnv = gfxCanBloom || (!BC_IS_WEBGL2 && renderer.extensions.has('EXT_color_buffer_half_float') &&
  renderer.extensions.has('OES_texture_half_float') && renderer.extensions.has('OES_texture_half_float_linear'));

function gfxDesktopSamples() {
  if (BC_COARSE || !BC_IS_WEBGL2) return 0;
  const caps = renderer.capabilities;
  // Some drivers report zero for the canvas but support multisampling for
  // offscreen targets. Check both attachment formats before asking Three.
  if (!caps.maxSamples) {
    const gl = renderer.getContext();
    const samples = format => gl.getInternalformatParameter(gl.RENDERBUFFER, format, gl.SAMPLES);
    const color = samples(gl.RGBA8), depth = samples(gl.DEPTH_COMPONENT24);
    caps.maxSamples = [4, 2].find(n => color?.includes(n) && depth?.includes(n)) || 0;
  }
  return Math.min(4, caps.maxSamples);
}

function gfxDetectGpuTier() {
  const coarse = (() => { try { return matchMedia('(pointer: coarse)').matches; } catch (e) { return false; } })();
  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 4;
  let gpu = '';
  try {
    const gl = renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) gpu = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
  } catch (e) { /* ignore */ }
  gfx.gpuInfo = gpu;
  const g = gpu.toLowerCase();

  // Explicit high-end desktop/mobile GPU hints
  const isDiscreteDesktop = /rtx|gtx|radeon rx|arc a|apple m[1-4]|geforce/.test(g) && !coarse;
  const isFlagshipMobile = coarse && /adreno.*(7[3-9]|8[0-9])|apple gpu|immortalis|mali-g7[1-9]|mali-g9|xclipse/.test(g) && mem >= 6;
  const isWeakGpu = /swiftshader|llvmpipe|softpipe|intel hd (4|5)|adreno[^0-9]*(?:[345]\d\d|610|612|618)\b|mali-4|mali-t|mali-g5|powervr/.test(g);

  if (isWeakGpu || mem <= 2 || cores <= 2) return 'low';
  if (isDiscreteDesktop) return 'ultra';
  if (isFlagshipMobile) return 'high';
  if (coarse) return mem >= 4 ? 'medium' : 'low';
  return cores >= 6 ? 'high' : 'medium';
}

function gfxPickQuality() {
  let q = null;
  try {
    const param = new URLSearchParams(location.search).get('gfx');
    if (GFX_TIERS.includes(param)) { q = param; localStorage.setItem('blockcraft.gfx', q); }
    else q = localStorage.getItem('blockcraft.gfx');
  } catch (e) { /* storage optional */ }
  if (GFX_TIERS.includes(q)) return q;
  return gfxDetectGpuTier();
}

function gfxBuildEnvMap() {
  const target = new THREE.WebGLCubeRenderTarget(128, {
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter
  });
  const cubeCamera = new THREE.CubeCamera(1, 1000, target);
  const skyScene = new THREE.Scene();
  const dome = new THREE.Mesh(sky.geometry, sky.material);
  skyScene.add(dome);
  cubeCamera.update(renderer, skyScene);
  skyScene.remove(dome);
  return target.texture;
}

function gfxConfigureLights() {
  hemiLight.color.set(0xd8ecff);
  hemiLight.groundColor.set(0x5b5346);
  hemiLight.intensity = 1.25;
  sunLight.color.set(0xfff0d2);
  sunLight.intensity = 2.1;
  if (!sunLight.target.parent) scene.add(sunLight.target);
}

/* ---------------- Lightweight WebGL2 Post-FX Pipeline (HDR Selective Bloom + Filmic Grade) ---------------- */
function gfxEnsurePostPipeline() {
  if (gfx.post || !gfxCanBloom) return gfx.post;
  renderer.getDrawingBufferSize(gfxBufferSize);
  const w = Math.max(2, gfxBufferSize.x), h = Math.max(2, gfxBufferSize.y);

  const rtOpts = {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false
  };
  const sceneRT = new THREE.WebGLRenderTarget(w, h, rtOpts);
  const bloomA = new THREE.WebGLRenderTarget(Math.max(2, w >> 2), Math.max(2, h >> 2), {
    type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false
  });
  const bloomB = bloomA.clone();

  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const quadVertex = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
  const blurMat = new THREE.ShaderMaterial({
    uniforms: { tInput: { value: null }, uTexel: { value: new THREE.Vector2() } },
    vertexShader: quadVertex,
    fragmentShader: `
      uniform sampler2D tInput; uniform vec2 uTexel; varying vec2 vUv;
      vec3 tap(vec2 uv) {
        vec3 c = texture2D(tInput, uv).rgb;
        #ifdef EXTRACT_HIGHLIGHTS
          c *= smoothstep(0.92, 1.37, dot(c, vec3(0.2126, 0.7152, 0.0722)));
        #endif
        return c;
      }
      void main() {
        vec3 sum = tap(vUv) * 0.227027;
        sum += (tap(vUv + uTexel * 1.384615) + tap(vUv - uTexel * 1.384615)) * 0.316216;
        sum += (tap(vUv + uTexel * 3.230769) + tap(vUv - uTexel * 3.230769)) * 0.070270;
        gl_FragColor = vec4(sum, 1.0);
      }`,
    depthTest: false, depthWrite: false
  });
  const extractMat = blurMat.clone();
  extractMat.defines = { EXTRACT_HIGHLIGHTS: 1 };
  extractMat.uniforms.tInput.value = sceneRT.texture;
  blurMat.uniforms.tInput.value = bloomA.texture;

  const compositeMat = new THREE.ShaderMaterial({
    uniforms: {
      tScene: { value: sceneRT.texture },
      tBloom: { value: bloomB.texture },
      uBloomStrength: { value: 0.28 }
    },
    vertexShader: quadVertex,
    fragmentShader: `
      uniform sampler2D tScene; uniform sampler2D tBloom;
      uniform float uBloomStrength;
      varying vec2 vUv;
      void main() {
        vec3 col = texture2D(tScene, vUv).rgb + texture2D(tBloom, vUv).rgb * uBloomStrength;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    depthTest: false, depthWrite: false
  });

  const quadScene = new THREE.Scene();
  const quadMesh = new THREE.Mesh(quadGeo, extractMat);
  quadMesh.frustumCulled = false;
  quadScene.add(quadMesh, gfxHurtOverlay);

  gfx.post = { sceneRT, bloomA, bloomB, quadScene, quadMesh, orthoCam, extractMat, blurMat, compositeMat };
  return gfx.post;
}

function gfxResizeTargets() {
  gfx.screenUnavailable = false;
  if (gfx.screenRT) {
    gfx.screenRT.dispose();
    gfx.screenRT = null;
  }
  if (!gfx.post) return;
  renderer.getDrawingBufferSize(gfxBufferSize);
  const w = Math.max(2, gfxBufferSize.x), h = Math.max(2, gfxBufferSize.y);
  gfx.post.sceneRT.setSize(w, h);
  gfx.post.bloomA.setSize(Math.max(2, w >> 2), Math.max(2, h >> 2));
  gfx.post.bloomB.setSize(Math.max(2, w >> 2), Math.max(2, h >> 2));
}

function gfxReleasePost() {
  const p = gfx.post;
  if (!p) return;
  scene.add(gfxHurtOverlay);
  for (const resource of [p.sceneRT, p.bloomA, p.bloomB, p.extractMat, p.blurMat, p.compositeMat, p.quadMesh.geometry]) resource.dispose();
  gfx.post = null;
}

// Start compiling new arena materials alongside terrain meshing. Match the
// scene's render target so the first draw can use the same shader variants.
function gfxWarmGroup(group) {
  const target = renderer.getRenderTarget();
  try {
    if (gfx.post) renderer.setRenderTarget(gfx.post.sceneRT);
    renderer.compileAsync(group, camera, scene).then(() => {
      // This Three.js version defers uniform lookup and the shader log check
      // to first use. Do both before the first terrain draw queues GPU work.
      for (const mesh of group.children) {
        renderer.properties.get(mesh.material).currentProgram?.getUniforms?.();
      }
    }).catch(() => { /* The regular render path also prepares materials. */ });
  } finally {
    if (gfx.post) renderer.setRenderTarget(target);
  }
}

// Keep the original rig for posing, outlines and collisions. Only the render
// submission changes: boxes with the same shader share one instance stream.
const gfxBoxes = (() => {
  const streams = [], tiles = new WeakMap(), distant = new WeakSet();
  const hidden = [], paused = [], actors = [];
  const transform = new THREE.Matrix4(), projection = new THREE.Matrix4();
  const frustum = new THREE.Frustum(), bounds = new THREE.Sphere();
  const grid = 8;
  let plain = null, round = null, unlit = null, page = null, reduced = false;

  function stream(geometry, material, capacity, mapped) {
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.name = 'low-boxes';
    mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = mesh.frustumCulled = false;
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0);
    mesh.raycast = () => {};
    mesh.visible = false;
    mesh.count = 0;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (mapped) {
      geometry.setAttribute('bcTile', new THREE.InstancedBufferAttribute(
        new Uint8Array(capacity * 2), 2).setUsage(THREE.DynamicDrawUsage));
    }
    streams.push(mesh);
    scene.add(mesh);
    return mesh;
  }

  function paintPage() {
    const canvas = document.createElement('canvas');
    canvas.width = grid * TEX_S * 3;
    canvas.height = grid * TEX_S * 2;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = texture.minFilter = THREE.NearestFilter;
    texture.generateMipmaps = false;
    const material = new THREE.MeshLambertMaterial({ map: texture });
    material.onBeforeCompile = shader => {
      shader.vertexShader = 'attribute vec2 bcTile;\n' + shader.vertexShader.replace(
        '#include <uv_vertex>', `#include <uv_vertex>
          vMapUv = (vMapUv + bcTile) / ${grid}.0;`);
    };
    return { ctx: canvas.getContext('2d'), material, count: 0, batches: {} };
  }

  function paintTile(map) {
    let tile = tiles.get(map);
    if (tile) return tile;
    if (!page || page.count === grid * grid) page = paintPage();
    const i = page.count++, x = i % grid, y = Math.floor(i / grid);
    page.ctx.drawImage(map.image, x * TEX_S * 3, y * TEX_S * 2);
    page.material.map.needsUpdate = true;
    tile = { page, x, y: grid - 1 - y };
    tiles.set(map, tile);
    return tile;
  }

  function collect(node) {
    if (!node.isMesh || node.children.length || node.renderOrder ||
        node.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender) return;
    const mat = node.material;
    if (reduced) {
      const p = node.geometry.parameters;
      const small = (mat.isMeshStandardMaterial || mat.isMeshBasicMaterial) && p &&
        (node.geometry.type === 'BoxGeometry' ? Math.max(p.width,p.height,p.depth) < 0.18 :
          node.geometry.type === 'CylinderGeometry' ? p.height < 0.18 : p.radius < 0.09);
      if (node.userData.fineDetail || small) {
        node.visible = false;
        hidden.push(node);
        return;
      }
    }
    if (!mat.visible || mat.transparent || mat.emissiveMap) return;
    let layout = charBoxLayouts.get(node.geometry);
    if (!layout && node.geometry.type === 'CylinderGeometry' && mat.isMeshStandardMaterial) {
      const p = node.geometry.parameters;
      if (p.radialSegments !== 8 || p.heightSegments !== 1 || p.radiusTop !== p.radiusBottom ||
          p.openEnded || p.thetaStart !== 0 || p.thetaLength !== Math.PI * 2) return;
      layout = { kind: 'cylinder', size: new THREE.Vector3(p.radiusTop, p.height, p.radiusTop) };
      charBoxLayouts.set(node.geometry, layout);
    }
    if (!layout) return;
    let mesh, tile;
    if (layout.kind === 'plain' || layout.kind === 'cylinder') {
      if (mat.map) return;
      if (layout.kind === 'cylinder') {
        mesh = round ??= stream(new THREE.CylinderGeometry(1,1,1,8), new THREE.MeshLambertMaterial(), 128);
      } else if (mat.isMeshLambertMaterial || mat.isMeshStandardMaterial) {
        mesh = plain ??= stream(charBox(1,1,1), new THREE.MeshLambertMaterial(), 512);
      } else if (mat.isMeshBasicMaterial && !mat.toneMapped) {
        mesh = unlit ??= stream(charBox(1,1,1), new THREE.MeshBasicMaterial({ toneMapped: false }), 128);
      } else return;
    } else {
      if (!mat.isMeshLambertMaterial || !mat.map?.isCanvasTexture) return;
      tile = paintTile(mat.map);
      const p = tile.page;
      mesh = p.batches[layout.kind];
      if (!mesh) {
        // The two leg segments sample different halves of their original tile.
        const geometry = layout.size ? atlasBox(1,1,1) : node.geometry;
        mesh = p.batches[layout.kind] = stream(geometry.clone(), p.material, layout.size ? 512 : 128, true);
      }
    }
    // Overflow is still drawn by Three through the original mesh.
    if (mesh.count >= mesh.instanceMatrix.count) return;
    const i = mesh.count++;
    transform.copy(node.matrixWorld);
    if (layout.size) transform.scale(layout.size);
    mesh.setMatrixAt(i, transform);
    if (tile) mesh.geometry.attributes.bcTile.setXY(i, tile.x, tile.y);
    else mesh.setColorAt(i, mat.color);
    node.visible = false;
    hidden.push(node);
  }

  function queueActor(root) {
    if (!root) return;
    if (root.visible) {
      // Both the scene and critterGroup have identity transforms. Test the
      // current feet, not the matrix cached on a previous frame or life.
      bounds.center.copy(root.position);
      bounds.radius = root.userData.parts ? 5 : 1.5;
      if (frustum.intersectsSphere(bounds)) {
        actors.push(root);
        return;
      }
      hidden.push(root);
      root.visible = false;
    }
    if (root.matrixWorldAutoUpdate) {
      paused.push(root);
      root.matrixWorldAutoUpdate = false;
    }
  }

  function actor(root) {
    // Use angular size, not just distance. Zoom brings detail back, and a
    // small dead band stops accessories blinking at the changeover point.
    const reach = (distant.has(root) ? 18 : 21) * camera.projectionMatrix.elements[5];
    reduced = !!root.userData.parts && root.position.distanceToSquared(camera.position) > reach * reach;
    if (reduced) distant.add(root);
    else distant.delete(root);
    root.traverseVisible(collect);
  }

  function upload(attr, count) {
    if (!attr) return;
    attr.clearUpdateRanges();
    attr.addUpdateRange(0, count * attr.itemSize);
    attr.needsUpdate = true;
  }

  function draw(warmup) {
    // The camera, walking poses and smoke visibility have all been applied.
    // Update once here, before copying the joint transforms, not again in render.
    const auto = scene.matrixWorldAutoUpdate;
    try {
      camera.updateWorldMatrix(false, false);
      frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      if (critterGroup.visible) for (const c of critters) queueActor(c.group);
      for (const r of net.players.values()) queueActor(r.group);
      queueActor(localAvatar);
      if (auto) scene.updateMatrixWorld();
      scene.matrixWorldAutoUpdate = false;
      for (const root of actors) actor(root);
      reduced = false;
      // The boot group is behind the camera, outside the normal actor list.
      // Run its skins through the same atlas and instance streams as a match.
      if (warmup) camera.traverseVisible(collect);
      else if (vmRoot.visible) vmRoot.traverseVisible(collect);
      for (const mesh of streams) {
        if (!mesh.count) continue;
        mesh.visible = true;
        upload(mesh.instanceMatrix, mesh.count);
        upload(mesh.instanceColor, mesh.count);
        upload(mesh.geometry.attributes.bcTile, mesh.count);
      }
      renderer.render(scene, camera);
    } finally {
      for (const node of hidden) node.visible = true;
      for (const node of paused) node.matrixWorldAutoUpdate = true;
      hidden.length = paused.length = actors.length = 0;
      for (const mesh of streams) { mesh.count = 0; mesh.visible = false; }
      scene.matrixWorldAutoUpdate = auto;
    }
  }
  return { draw };
})();

// Draw the damage tint last in the existing display pass. This keeps it at
// the game's resolution without a native-DPR overlay or a scene texture copy.
// In clip space the farthest corner of the original CSS ellipse is sqrt(2).
const gfxHurtOpacity = { value: 0 };
const gfxHurtOverlay = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
  uniforms: { strength: gfxHurtOpacity },
  vertexShader: `
    varying vec2 edge;
    void main() {
      edge = position.xy * 0.70710678;
      gl_Position = vec4(position.xy, 0.0, 1.0);
    }`,
  fragmentShader: `
    uniform float strength;
    varying vec2 edge;
    void main() {
      float fade = max(0.0, (length(edge) - 0.42) / 0.58);
      gl_FragColor = vec4(150.0 / 255.0, 0.0, 0.0, 0.78 * strength * fade);
    }`,
  transparent: true, depthTest: false, depthWrite: false, toneMapped: false
}));
gfxHurtOverlay.name = 'damage-tint';
gfxHurtOverlay.frustumCulled = gfxHurtOverlay.visible = false;
gfxHurtOverlay.renderOrder = 1000;
gfxHurtOverlay.raycast = () => {};
scene.add(gfxHurtOverlay);

function gfxDrawScene(warmup) {
  terrainDraws.flush();
  if (warmup) renderer.compile(scene, camera);
  if (gfx.quality === 'low' && BC_IS_WEBGL2) gfxBoxes.draw(warmup);
  else renderer.render(scene, camera);
}

// A low-latency canvas can be scanned out between any two draws. Keep the
// sky, glass and characters together and replace the old picture in one copy.
function gfxRenderBuffered(warmup, samples) {
  const gl = renderer.getContext();
  if (!gfx.screenRT) {
    const target = new THREE.WebGLRenderTarget(gl.drawingBufferWidth, gl.drawingBufferHeight, {
      internalFormat: 'RGBA8', colorSpace: renderer.outputColorSpace, generateMipmaps: false, samples
    });
    // This Three.js release uses this flag for a display-referred target:
    // same exposure and sRGB output as the canvas, no extra colour pass.
    target.isXRRenderTarget = true;
    renderer.setRenderTarget(target);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      renderer.setRenderTarget(null);
      target.dispose();
      gfx.screenUnavailable = true;
      return false;
    }
    gfx.screenRT = target;
  } else renderer.setRenderTarget(gfx.screenRT);

  const {width, height} = gfx.screenRT;
  const fog = scene.fog.color;
  // Three uploads linear fog for every offscreen target, even a display one.
  scene.fog.color = gfxScreenFog.copyLinearToSRGB(fog);
  try {
    gfxDrawScene(warmup);
    // For multisampling Three already resolved to the texture and unbound
    // the read framebuffer. Other targets are still bound for reading.
    if (samples) gl.bindFramebuffer(gl.READ_FRAMEBUFFER, renderer.properties.get(gfx.screenRT).__webglFramebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  } finally {
    scene.fog.color = fog;
    renderer.setRenderTarget(null);
  }
  return true;
}

function gfxRenderFrame(warmup = false) {
  const preset = GFX_PRESETS[gfx.quality] || GFX_PRESETS.high;
  if (gfx.shadows && renderer.shadowMap.needsUpdate) gfxFollowPlayer();
  const p = preset.bloom ? gfxEnsurePostPipeline() : null;
  const tint = warmup || gfxHurtOpacity.value > 0;
  gfxHurtOverlay.visible = !p && tint;
  if (!p && (gfxDirectCanvas || gfx.samples) && !gfx.screenUnavailable && gfxRenderBuffered(warmup, gfx.samples)) return;
  // Three renders to an offscreen target in linear light. Only the final
  // screen material applies the same exposure and colour conversion as low/medium.
  if (p) renderer.setRenderTarget(p.sceneRT);
  gfxDrawScene(warmup);
  if (!p) return;

  // Extract bright pixels and blur horizontally in one quarter-size pass.
  p.quadMesh.material = p.extractMat;
  p.extractMat.uniforms.uTexel.value.set(1 / p.bloomA.width, 0);
  renderer.setRenderTarget(p.bloomA);
  renderer.render(p.quadScene, p.orthoCam);

  p.quadMesh.material = p.blurMat;
  p.blurMat.uniforms.uTexel.value.set(0, 1 / p.bloomA.height);
  renderer.setRenderTarget(p.bloomB);
  renderer.render(p.quadScene, p.orthoCam);

  // Final ACES composite to screen
  p.quadMesh.material = p.compositeMat;
  gfxHurtOverlay.visible = tint;
  p.compositeMat.uniforms.uBloomStrength.value = preset.bloomStrength || 0.25;
  renderer.setRenderTarget(null);
  // This tier already holds a complete scene. Its opaque quad covers every
  // pixel, so never expose a cleared canvas just before it is drawn.
  const clear = renderer.autoClear;
  if (gfxDirectCanvas) renderer.autoClear = false;
  try { renderer.render(p.quadScene, p.orthoCam); }
  finally { renderer.autoClear = clear; }
}

function gfxConfigureShadows(preset) {
  const on = !!preset.shadows;
  gfx.shadows = on;
  renderer.shadowMap.enabled = on;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = on;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  sunLight.castShadow = on;
  if (on) {
    const cam = sunLight.shadow.camera;
    const span = preset.shadowSpan || 54;
    cam.left = cam.bottom = -span;
    cam.right = cam.top = span;
    cam.near = 1; cam.far = 260;
    cam.updateProjectionMatrix();
    const mapSize = preset.shadowMap || 1024;
    if (sunLight.shadow.mapSize.x !== mapSize) {
      sunLight.shadow.mapSize.set(mapSize, mapSize);
      if (sunLight.shadow.map) { sunLight.shadow.map.dispose(); sunLight.shadow.map = null; }
    }
    sunLight.shadow.bias = -0.0005;
    sunLight.shadow.normalBias = 0.04;
  } else if (sunLight.shadow.map) {
    sunLight.shadow.map.dispose();
    sunLight.shadow.map = null;
  }
}

function gfxTagCaster(o) {
  if (!o.isMesh || gfx.tagged.has(o)) return;
  gfx.tagged.add(o);
  const m = o.material;
  if (o.isInstancedMesh || o.userData.noShadow || !m || Array.isArray(m) || m.transparent ||
      m.isShaderMaterial || m === solidMaterialPbr || m === solidMaterialFast) return;
  o.castShadow = o.receiveShadow = true;
}

function gfxTagCasters(now) {
  if (!gfx.shadows || now < gfx.scanAt) return;
  gfx.scanAt = now + 1000;
  for (const root of scene.children) {
    // The camera's weapon is a view overlay, not a floating world shadow caster.
    if (root !== camera) root.traverseVisible(gfxTagCaster);
  }
}

function gfxFollowPlayer() {
  if (!gfx.shadows) return;
  const preset = GFX_PRESETS[gfx.quality] || GFX_PRESETS.high;
  const span = preset.shadowSpan || 54;
  const mapSize = preset.shadowMap || 1024;
  const texel = (span * 2) / mapSize;
  // Snap in the shadow camera's own image plane, including height changes.
  // Snapping world X/Z slides oblique edges between shadow texels when moving.
  gfxShadowFocus.copy(player.pos);
  gfxShadowFocus.y = Math.max(SEA, gfxShadowFocus.y);
  const x = gfxShadowFocus.dot(gfxShadowRight), y = gfxShadowFocus.dot(gfxShadowUp);
  gfxShadowFocus.addScaledVector(gfxShadowRight, Math.round(x / texel) * texel - x);
  gfxShadowFocus.addScaledVector(gfxShadowUp, Math.round(y / texel) * texel - y);
  sunLight.target.position.copy(gfxShadowFocus);
  sunLight.position.copy(gfxShadowFocus).add(GFX_SUN_OFFSET);
  sunLight.target.updateMatrixWorld();
}

function gfxApplyView() {
  camera.far = scene.fog.far + 32;
  camera.updateProjectionMatrix();
  sky.scale.setScalar((camera.far * 0.9) / 700);
}

function gfxPixelRatio() {
  const preset = GFX_PRESETS[gfx.quality] || GFX_PRESETS.high;
  const nativeDpr = window.devicePixelRatio || 1;
  const scaled = Math.min(nativeDpr, preset.maxDpr) * gfx.drsScale;
  return Math.max(preset.minDpr, Math.min(preset.maxDpr, scaled));
}

// Resize the canvas and its offscreen targets together. setPixelRatio followed
// by setSize reallocates the canvas twice; resize listeners used to size bloom
// against the old canvas on a phone rotation.
function gfxResize() {
  const rect = document.body.classList.contains('tc-ipad-app') ? canvasHost.getBoundingClientRect() : null;
  const w = Math.max(1, Math.round(rect ? rect.width : window.innerWidth));
  const h = Math.max(1, Math.round(rect ? rect.height : window.innerHeight));
  gameViewport.width = w;
  gameViewport.height = h;
  gameViewport.top = rect ? rect.top : 0;
  if (camera.aspect !== w / h) {
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const dpr = gfxPixelRatio();
  renderer.getSize(gfxBufferSize);
  if (gfxBufferSize.x === w && gfxBufferSize.y === h && renderer.getPixelRatio() === dpr) return;
  renderer.setDrawingBufferSize(w, h, dpr);
  renderer.domElement.style.width = w + 'px';
  renderer.domElement.style.height = h + 'px';
  gfxResizeTargets();
}

function gfxSetQuality(q) {
  const key = GFX_TIERS.includes(q) ? q : 'high';
  if (key !== gfx.quality && gfx.screenRT) gfxResizeTargets();
  gfx.quality = key;
  gfx.drsScale = 1.0;
  gfx.drsDirection = 0;
  gfx.drsEmaMs = 1000 / 60;
  gfx.drsLastAdjust = performance.now();
  const preset = GFX_PRESETS[key];
  gfx.samples = key === 'low' || (preset.bloom && gfxCanBloom) ? 0 : gfxDesktopSamples();
  gfxApplyView();
  try { localStorage.setItem('blockcraft.gfx', key); } catch (e) { /* optional */ }

  if (typeof setWorldSolidMaterial === 'function') {
    if (preset.pbr && !solidMaterialPbr.normalMap) {
      solidMaterialPbr.normalMap = getAtlasSurfaceTexture();
      solidMaterialPbr.needsUpdate = true;
    }
    setWorldSolidMaterial(preset.pbr ? solidMaterialPbr : solidMaterialFast);
  }
  if (typeof bcShaderUniforms !== 'undefined') {
    bcShaderUniforms.uPbrRelief.value = preset.pbrRelief;
    bcShaderUniforms.uWaterWave.value = preset.waterWave;
  }
  if (skyMat && skyMat.uniforms && skyMat.uniforms.uClouds) {
    skyMat.uniforms.uClouds.value = preset.clouds;
  }
  if (preset.pbr && gfxCanFilterEnv && !gfx.envMap) {
    try {
      gfx.envMap = gfxBuildEnvMap();
      waterMaterial.envMap = glassMaterial.envMap = gfx.envMap;
      solidMaterialPbr.envMap = gfx.envMap;
      solidMaterialPbr.envMapIntensity = 0.25;
    } catch (e) { /* reflections are optional */ }
  }

  gfxConfigureShadows(preset);
  if (!preset.bloom) gfxReleasePost();
  gfxResize();
  BC.emit('graphicsChanged', key);
  return gfx.quality;
}

function gfxCycleQuality() {
  const idx = GFX_TIERS.indexOf(gfx.quality);
  return gfxSetQuality(GFX_TIERS[(idx + 1) % GFX_TIERS.length]);
}

// Use real, foreground frame intervals, never the capped physics step. A
// healthy vsynced 60 Hz screen takes 16.67 ms and must be able to recover.
function gfxDrsTick(elapsed, now) {
  if (!(elapsed > 0) || document.hidden) {
    gfx.drsEmaMs = 1000 / 60;
    gfx.drsDirection = 0;
    gfx.drsLastAdjust = now;
    return;
  }
  // A single driver stall used to count as both an unusually slow frame and
  // a long run of slow frames, provoking a second hitch from a canvas resize.
  // Bound its influence, while sustained sub-30 FPS still drives recovery.
  const sample = Math.min(0.05, elapsed);
  gfx.drsEmaMs += (sample * 1000 - gfx.drsEmaMs) * (1 - Math.exp(-Math.min(sample, 1 / 30) * 2));
  const direction = gfx.drsEmaMs > 23.5 && gfx.drsScale > 0.72 ? -1
    : gfx.drsEmaMs < 17.5 && gfx.drsScale < 1 ? 1 : 0;
  if (direction !== gfx.drsDirection) {
    gfx.drsDirection = direction;
    gfx.drsLastAdjust = now;
  }
  if (!direction || now - gfx.drsLastAdjust < (direction < 0 ? 2200 : 4400)) return;
  const next = gfx.drsScale + (direction < 0 ? -0.1 : 0.05);
  gfx.drsScale = Math.max(0.72, Math.min(1, Math.round(next * 100) / 100));
  gfx.drsLastAdjust = now;
  gfxResize();
}

renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
gfxConfigureLights();
gfxSetQuality(gfxPickQuality());

let gfxShadowFrame = 0;
function gfxShadowTick(dt) {
  if (skyMat && skyMat.uniforms && skyMat.uniforms.uTime) {
    skyMat.uniforms.uTime.value += Math.min(0.05, dt || 0.016);
  }
  const preset = GFX_PRESETS[gfx.quality] || GFX_PRESETS.high;
  if (gfx.shadows && (++gfxShadowFrame % (preset.shadowSkip || 2)) === 0) {
    renderer.shadowMap.needsUpdate = true;
  }
}

window.addEventListener('resize', gfxResize);
BC.on('preRender', gfxShadowTick, 10);
BC.on('lateFrame', (dt, now, elapsed) => {
  const t = now || performance.now();
  if (!document.hidden) gfxTagCasters(t);
  gfxDrsTick(elapsed, t);
}, 200);

BC.api.graphics = {
  get quality() { return gfx.quality; },
  get label() { return (GFX_PRESETS[gfx.quality] || GFX_PRESETS.high).label; },
  get tiers() { return GFX_TIERS; },
  get shadows() { return gfx.shadows; },
  get envMap() { return gfx.quality === 'low' ? null : gfx.envMap; },
  get isWebGL2() { return BC_IS_WEBGL2; },
  get drsScale() { return gfx.drsScale; },
  get gpuInfo() { return gfx.gpuInfo; },
  setDamageOpacity(value) { gfxHurtOpacity.value = value; },
  pixelRatio: gfxPixelRatio,
  setQuality: gfxSetQuality,
  cycleQuality: gfxCycleQuality,
  warmGroup: gfxWarmGroup,
  renderFrame: gfxRenderFrame
};
