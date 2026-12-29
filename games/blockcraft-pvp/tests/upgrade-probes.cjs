'use strict';

function outlineProbe() {
  const k = window.__bcTest, { b, check } = k;
  const add = k.api('addCharacterOutline');
  check(typeof k.api('updateCharacterOutlines') === 'function', 'Outline update is not integrated');
  return k.state(() => b.CHAR_KEYS.map((key) => {
    b.setCharacter(key);
    const root = b.localAvatar();
    const resources = () => {
      const nodes = [], geometry = new Set(), material = new Set();
      root.traverse((node) => {
        nodes.push(node.uuid);
        if (node.geometry) geometry.add(node.geometry.uuid);
        for (const m of node.material ? Array.isArray(node.material) ? node.material : [node.material] : []) material.add(m.uuid);
      });
      return { nodes, geometry: [...geometry], material: [...material] };
    };
    const before = resources();
    for (let i = 0; i < 8; i++) add(root);
    check(JSON.stringify(resources()) === JSON.stringify(before), 'Adding an outline repeatedly grew resources', key);
    const strokes = [];
    root.traverse((node) => {
      for (const material of node.material ? Array.isArray(node.material) ? node.material : [node.material] : []) {
        if (!node.isLineSegments && !(node.isMesh && material.side === b.THREE.BackSide)) continue;
        check(material.depthTest && material.opacity > 0 && node.visible, 'Outline is invisible or draws through foreground cover', { key, name: node.name });
        const color = material.color || Object.values(material.uniforms || {}).find((u) => u.value?.isColor)?.value;
        strokes.push({ name: node.name, type: node.type, material: material.type, depthTest: material.depthTest,
          opacity: material.opacity, color: color?.getHexString() || null });
      }
    });
    check(strokes.length > 0, 'Character factory produced no renderable outline', { key, userData: Object.keys(root.userData) });
    k.model(root);
    return { key, strokes, nodeCount: before.nodes.length, geometryCount: before.geometry.length, materialCount: before.material.length };
  }));
}

function destructionProbe() {
  const k = window.__bcTest, { b, check } = k;
  for (const name of ['damageVoxelFromShot', 'applyVoxelDamage', 'updateDestruction']) check(typeof k.api(name) === 'function', 'Missing destruction API ' + name);
  const damage = k.api('voxelDamageMap');
  return k.state(() => {
    const world = k.world(), savedDamage = new Map(damage);
    try {
      b.setCombatMode(true); b.thirdPerson = false; b.player.fly = true;
      b.selectWeapon(b.WEAPONS.findIndex((w) => w.id === 'pistol'));
      b.gun.trigger = b.gun.aiming = false;
      b.gun.reloading = 0;
      b.gun.ammo[b.gun.index] = b.WEAPONS[b.gun.index].mag;
      const y = b.HEIGHT - 8;
      const writes = [];
      for (let x = 124; x <= 132; x++) for (let z = 125; z <= 135; z++) for (let py = y - 3; py <= y + 3; py++) {
        b.setBlock(x, py, z, k.api('AIR')); writes.push({ x, y: py, z });
      }
      world.dirty(writes);
      b.player.pos.set(128.5, y + 0.5 - 1.62, 132.5);
      k.optional('resetPlayerMotion')?.();
      b.player.fly = true;
      const fireAt = (target) => {
        const w = b.WEAPONS[b.gun.index];
        if (b.gun.ammo[b.gun.index] === 0) {
          b.startReload();
          for (let i = 0; i < Math.ceil(w.reload * 120) + 2; i++) b.updateCombat(1 / 120, performance.now());
        }
        b.updateCamera(1 / 60);
        const direction = new b.THREE.Vector3(target.x + 0.5, target.y + 0.5, target.z + 0.5).sub(b.camera.position).normalize();
        b.player.yaw = Math.atan2(-direction.x, -direction.z); b.player.pitch = Math.asin(direction.y);
        b.updateCamera(1 / 60);
        const hit = k.api('raycastVoxel')(w.range, b.camera.position, b.camera.getWorldDirection(new b.THREE.Vector3()));
        check(hit, 'Destruction shot has no real voxel target');
        b.gun.cooldown = 0;
        const ammo = b.gun.ammo[b.gun.index];
        b.fireOnce();
        check(b.gun.ammo[b.gun.index] === ammo - 1, 'Destruction probe did not fire a real bullet');
        return hit;
      };
      const trials = [];
      for (const [name, type] of [['weak-planks', k.api('PLANKS')], ['strong-stone', k.api('STONE')]]) {
        const target = { x: 128, y, z: 128 };
        b.setBlock(target.x, target.y, target.z, type); k.api('markDirty')(target.x, target.z);
        let shots = 0, partial = false;
        while (shots < 32 && b.getBlock(target.x, target.y, target.z) !== k.api('AIR')) {
          const hit = fireAt(target); shots++;
          check(hit.x === target.x && hit.y === target.y && hit.z === target.z, 'Destruction shot hit a different block', hit);
          if (b.getBlock(target.x, target.y, target.z) !== k.api('AIR')) {
            partial = true;
            check(damage.size > savedDamage.size, 'Partial voxel damage was not tracked');
          }
        }
        check(b.getBlock(target.x, target.y, target.z) === k.api('AIR'), 'Repeated bullets never destroyed the voxel', { name, shots });
        trials.push({ name, type, shots, partial });
      }
      check(trials[1].partial && trials[1].shots > 1 && trials[1].shots > trials[0].shots, 'Weak/strong materials have no meaningful multi-hit resistance difference', trials);

      // Aim through an open corridor at the actual y=0 ray hit. Record that hit,
      // rather than claiming protection for a nearby block the bullet never reached.
      for (let x = 124; x <= 132; x++) for (let z = 125; z <= 135; z++) for (let py = 1; py <= 7; py++) b.setBlock(x, py, z, k.api('AIR'));
      b.player.pos.set(128.5, 2.2, 132.5); k.optional('resetPlayerMotion')?.(); b.player.fly = true;
      const protectedHits = [];
      for (let i = 0; i < 8; i++) {
        const hit = fireAt({ x: 128, y: 0, z: 128 });
        check(hit.y === 0 && b.getBlock(hit.x, hit.y, hit.z) !== k.api('AIR'), 'Bullet destroyed protected y=0 terrain', hit);
        protectedHits.push({ x: hit.x, y: hit.y, z: hit.z });
      }
      return { trials, protectedHits, trackedDamage: damage.size };
    } finally {
      world.restore();
      k.api('updateDestruction')(1, performance.now() + 120_000);
      damage.clear();
      for (const [key, value] of savedDamage) damage.set(key, value);
    }
  });
}

function graphicsTierProbe() {
  const b = window.__blockcraft, r = b.renderer, graphics = b.features.graphics;
  const original = graphics.quality, rows = [];
  const check = (ok, reason) => { if (!ok) throw new Error(reason); };
  const records = [...chunkMeshes.values()], solid = records.find((rec) => rec.solid).solid.geometry;
  function checkPacked(geo) {
    const a = geo.attributes;
    check(a.normal.array instanceof Int8Array && !a.normal.normalized, 'axis normals lost precision');
    check(a.uv.array instanceof Uint8Array && !a.uv.normalized, 'greedy UVs must remain integer block counts');
    check(a.aTileCell.itemSize === 2 && a.aTileCell.count === a.position.count &&
      a.aShade.itemSize === 1 && a.aShade.count === a.position.count, 'incomplete atlas or AO data');
  }
  try {
    checkPacked(solid);
    const fallback = buildChunkGeometryJS(0, 0, 0);
    checkPacked(fallback);
    fallback.dispose();
    for (const tier of graphics.tiers) {
      graphics.setQuality(tier);
      graphics.renderFrame();
      check(r.getRenderTarget() === null, 'a post-processing pass captured the next frame');
      const low = tier === 'low';
      if (low) {
        check(!r.getContext().getContextAttributes().antialias && !gfx.screenRT?.samples,
          'low tier paid for edge smoothing');
        check(!graphics.envMap, 'low tier still samples environment reflections');
      }
      for (const rec of records) {
        if (rec.solid) {
          const batched = rec.batch && rec.batch.getVisibleAt(rec.slot) ? 1 : 0;
          check(Number(rec.solid.visible) + batched === 1, 'terrain disappeared or rendered twice on ' + tier);
          if (!low) check(!batched, 'low terrain survived the tier change');
        }
        for (const layer of [rec.glass, rec.water]) if (layer) {
          check(layer.material.transparent && !!layer.material.isMeshLambertMaterial === low,
            'incorrect transparent layer after tier change');
        }
      }
      if (gfx.post) {
        check(gfx.post.sceneRT.width === r.domElement.width && gfx.post.sceneRT.height === r.domElement.height, 'stale scene target');
        check(gfx.post.bloomA.width === Math.max(2, r.domElement.width >> 2) &&
          gfx.post.bloomB.height === Math.max(2, r.domElement.height >> 2), 'stale bloom target');
      }
      check(!r.info.programs.some((p) => p.diagnostics?.runnable === false), 'shader failed: ' + tier);
      rows.push({ tier, shadows: graphics.shadows, post: !!gfx.post });
    }
    const oldTargets = gfx.post ? [gfx.post.sceneRT, gfx.post.bloomA, gfx.post.bloomB] : [];
    let released = 0;
    oldTargets.forEach((t) => t.addEventListener('dispose', () => released++));
    graphics.setQuality('low');
    check(!gfx.post && released === oldTargets.length && !sunLight.shadow.map, 'low tier retained unused GPU targets');
    check(records.find((rec) => rec.solid).solid.geometry === solid, 'tier switch rebuilt the terrain');
    graphics.renderFrame();
    const { batch, slot, solid: old } = chunkMeshes.get('0,0');
    rebuildChunk(0, 0);
    graphics.renderFrame();
    check(chunkMeshes.get('0,0').solid?.visible && !b.scene.children.includes(old) && !batch?.getVisibleAt(slot),
      'replacing a chunk left a stale surface');
    const max = graphics.pixelRatio();
    let now = performance.now();
    for (let i = 0; i < 240; i++) gfxDrsTick(1 / 30, now += 1000 / 30);
    check(graphics.pixelRatio() < max, 'sustained slow frames did not reduce render size');
    for (let i = 0; i < 2100; i++) gfxDrsTick(1 / 60, now += 1000 / 60);
    check(graphics.pixelRatio() === max, 'healthy 60 Hz frames did not recover clarity');
    return rows;
  } finally { graphics.setQuality(original); }
}

module.exports = { outlineProbe, destructionProbe, graphicsTierProbe };
