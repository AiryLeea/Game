/* Array positions are the weapon codes in room input packets and snapshots. */
'use strict';
const BC_WEAPON_RULES = (() => {
  const baseFov = 74;
  // Perspective zoom scales the projected image, not the FOV in degrees.
  const sniperZoom = 8;
  const sniperHalfHeight = Math.tan(baseFov * Math.PI / 360) / sniperZoom;
  const sniperFov = Math.atan(sniperHalfHeight) * 360 / Math.PI;
  // Match the previous 18° view's screen travel near the centre.
  const sniperLookScale = sniperHalfHeight / Math.tan(18 * Math.PI / 360);
  const items = [
    { id: 'pistol', name: '手枪', damage: 30, rpm: 360, fireMs: 167, mag: 14, spread: 0.008, recoil: 0.026, range: 90, pellets: 1, head: 2.0, auto: false, reload: 1.15, sound: 0.55, scopeFov: 64, adsSpread: 0.42, kickBack: 0.065, recover: 20, report: [0.17, 1800, 158, 3.0] },
    { id: 'rifle', name: '突击步枪', damage: 23, rpm: 640, fireMs: 94, mag: 30, spread: 0.014, recoil: 0.013, range: 130, pellets: 1, head: 1.6, auto: true, reload: 1.85, sound: 0.42, scopeFov: 58, adsSpread: 0.36, kickBack: 0.048, recover: 25, report: [0.12, 2400, 176, 3.6] },
    { id: 'shotgun', name: '霰弹枪', damage: 26, voxelDamage: 14, rpm: 75, fireMs: 800, mag: 6, spread: 0.06, recoil: 0.070, range: 18, pellets: 9, head: 2, auto: false, reload: 2.35, sound: 0.80, scopeFov: 70, adsSpread: 0.72, kickBack: 0.120, recover: 13, report: [0.30, 850, 105, 2.0] },
    { id: 'smg', name: '冲锋枪', damage: 15, rpm: 880, fireMs: 68, mag: 32, spread: 0.023, recoil: 0.010, range: 70, pellets: 1, head: 1.4, auto: true, reload: 1.45, sound: 0.34, scopeFov: 66, adsSpread: 0.48, kickBack: 0.038, recover: 30, report: [0.09, 3200, 215, 4.2] },
    { id: 'sniper', name: '狙击枪', damage: 115, rpm: 42, fireMs: 1430, mag: 5, spread: 0.032, recoil: 0.095, range: 180, pellets: 1, head: 2.0, auto: false, reload: 2.80, sound: 0.95, scopeFov: sniperFov, adsLookScale: sniperLookScale, adsSpread: 0.025, kickBack: 0.135, recover: 10, report: [0.38, 1450, 84, 2.3] },
    { id: 'lmg', name: '轻机枪', damage: 28, voxelDamage: 21, rpm: 660, fireMs: 91, mag: 75, spread: 0.017, recoil: 0.016, range: 145, pellets: 1, head: 1.4, auto: true, reload: 3.20, sound: 0.62, scopeFov: 62, adsSpread: 0.50, kickBack: 0.075, recover: 18, moveScale: 0.78, report: [0.19, 1250, 118, 3.2] },
    { id: 'dmr', name: '精准步枪', damage: 44, rpm: 240, fireMs: 250, mag: 12, spread: 0.006, recoil: 0.030, range: 150, pellets: 1, head: 1.8, auto: false, reload: 2.20, sound: 0.70, scopeFov: 44, adsSpread: 0.20, kickBack: 0.090, recover: 16, report: [0.22, 1900, 140, 2.8] },
    { id: 'burst', name: '三连发步枪', damage: 30, rpm: 800, fireMs: 75, mag: 30, spread: 0.012, recoil: 0.012, range: 120, pellets: 1, head: 1.5, auto: false, burst: 3, burstGap: 0.34, reload: 2.00, sound: 0.46, scopeFov: 56, adsSpread: 0.38, kickBack: 0.046, recover: 26, report: [0.11, 2500, 170, 3.8] },
  ];
  // Full damage up to the first distance (blocks), then ease down to
  // the retained fraction at the end of the item's existing range.
  const falloff = {
    shotgun: [6, 0.40], smg: [12, 0.40], pistol: [15, 0.40],
    burst: [25, 0.65], rifle: [30, 0.65], lmg: [35, 0.65],
    dmr: [50, 0.80], sniper: [80, 0.80]
  };
  const byId = Object.create(null);
  for (const item of items) {
    item.voxelDamage ??= item.damage;
    [item.full, item.retain] = falloff[item.id];
    byId[item.id] = Object.freeze(item);
  }
  function damageAt(w, head, distance = 0) {
    if (!w) return 0;
    if (w.retain === 1) return Math.round(w.damage * (head ? w.head : 1));
    const t = Math.max(0, Math.min(1, (distance - w.full) / (w.range - w.full)));
    // The tight pellet ring still catches a torso past six blocks. Start
    // tapering immediately there instead of keeping a second damage plateau.
    const loss = w.id === 'shotgun' ? t * (2 - t) : t * t * (3 - 2 * t);
    const scale = 1 - (1 - w.retain) * loss;
    return Math.round(w.damage * (head ? w.head : 1) * scale);
  }
  // One pair of right/up offsets per pellet. Prediction and authority use
  // the same shot seed. A single bullet keeps its original uniform disk.
  function pelletOffsets(w, width, random) {
    if (w.pellets === 1) {
      const angle = random() * Math.PI * 2, radius = Math.sqrt(random()) * width;
      return [Math.cos(angle) * radius, Math.sin(angle) * radius];
    }
    // Pin the centre to the sight. Rotate the eight sectors together, then
    // jitter within each sector so the rim can never bunch up on one side.
    const offsets = [0, 0];
    const step = 2 * Math.PI / (w.pellets - 1), phase = random() * step;
    for (let i = 0; i < w.pellets - 1; i++) {
      const angle = phase + (i + (random() - .5) * .16) * step;
      const radius = width * (.74 + .16 * random());
      offsets.push(Math.cos(angle) * radius, Math.sin(angle) * radius);
    }
    return offsets;
  }
  const guns = Object.freeze(items.map(w => w.id));
  // Append-only room codes. These never enter the lottery, the ladder, the
  // sensitivity menu or the eight-entry live balance document.
  const relics = Object.freeze([
    Object.freeze({ ...byId.sniper, id:'tianfa', name:'天罚', relic:true, damage:180, head:1.66,
      mag:8, reload:1.8, adsSpread:.0125, full:180, retain:1, voxelDamage:300, moveScale:.9, radius:3, splash:90 }),
    Object.freeze({ ...byId.lmg, id:'jufeng', name:'飓风', relic:true, infinite:true, damage:20, head:1.4,
      mag:1, rpm:1200, fireMs:50, moveScale:.7, voxelDamage:20, full:145, retain:1 }),
    // v96 RPG buff: a direct hit kills any full-health target even through a
    // full suit (100 armor + 240 body), and the inner blast core does the same.
    // A 2-block miss still leaves a suited heavy at 60; 4 blocks deals 120.
    Object.freeze({id:'rpg',name:'破军',relic:true,projectile:true,damage:340,head:1,pellets:1,
      mag:1,rpm:75,fireMs:800,reload:2.0,auto:false,spread:0,adsSpread:1,moveScale:.85,
      speed:72,range:96,full:96,retain:1,splash:300,radius:6,core:1,closeRange:4,closeScale:.8,botStandOff:4.5,voxelDamage:0,
      recoil:.085,recover:7,kickBack:.15,sound:.90,report:[.48,1150,93,2.8],
      scopeFov:Math.atan(Math.tan(baseFov*Math.PI/360)/1.5)*360/Math.PI})
  ]);
  for (const w of relics) byId[w.id]=w;
  const relic = id => byId[id]?.relic===true;
  function power(actor, at) {
    return at - actor.spinAt > 350 || !Number.isFinite(actor.spinStart) ? 0 :
      Math.min(1,Math.max(0,(at-actor.spinStart)/1800));
  }
  function cadence(actor,w,at) {
    if (!w.infinite) return 60/w.rpm;
    if (!Number.isFinite(actor.spinStart) || at - actor.spinAt > 350) actor.spinStart=at;
    actor.spinAt=at;
    return 1/(10+10*power(actor,at));
  }
  const modes = Object.freeze({
    tdm: null, ffa: null,
    gungame: Object.freeze(['rifle', 'smg', 'shotgun', 'burst', 'lmg', 'dmr', 'sniper', 'pistol']),
    lockdown: Object.freeze(['rifle', 'smg', 'shotgun', 'burst']),
    moon: null
  });
  const teamModes = Object.freeze(['tdm', 'lockdown', 'moon']);

  // A revision is a complete set, never a patch over whatever the previous
  // room happened to use. Magazine contents, movement and terrain stay separate.
  const limits = {
    damage: [1, 300], head: [1, 4], range: [1, 256], full: [0, 255], retain: [0.01, 1],
    rpm: [10, 1500], reload: [0.25, 10], spread: [0, 0.5], adsSpread: [0, 2], recoil: [0, 0.5]
  };
  const fields = Object.keys(limits);
  function readBalance(data) {
    if (!data || data.schema !== 1 || !Number.isSafeInteger(data.revision) || data.revision < 0 ||
        !data.weapons || Object.keys(data.weapons).length !== items.length) return null;
    const weapons = Object.create(null);
    for (const id of guns) {
      const row = data.weapons[id];
      if (!row || Object.keys(row).length !== fields.length) return null;
      const next = {};
      for (const key of fields) {
        const value = row[key], [min, max] = limits[key];
        if (!Object.hasOwn(row, key) || !Number.isFinite(value) || value < min || value > max) return null;
        next[key] = value;
      }
      if (!Number.isInteger(next.damage) || next.damage * next.head > 300 || next.full >= next.range) return null;
      weapons[id] = Object.freeze(next);
    }
    return Object.freeze({ schema: 1, revision: data.revision, weapons: Object.freeze(weapons) });
  }
  const defaults = readBalance({ schema: 1, revision: 0, weapons: Object.fromEntries(items.map(w =>
    [w.id, Object.fromEntries(fields.map(key => [key, w[key]]))])) });

  // Replace only the approved numbers on live objects. Input, bots and room
  // snapshots keep the same references and weapon indices between shots.
  function applyBalance(targets, config) {
    for (const id of guns) {
      const w = targets[id];
      Object.assign(w, config.weapons[id]);
      w.fireMs = w.rpm === byId[id].rpm ? byId[id].fireMs : Math.round(60000 / w.rpm);
    }
  }

  function rung(kills) {
    return modes.gungame[Math.max(0, Math.min(modes.gungame.length - 1, Math.floor(kills || 0)))];
  }
  function allows(mode, id, kills, awards) {
    if (!Object.prototype.hasOwnProperty.call(modes, mode) || typeof id !== 'string' || !byId[id]) return false;
    if (relic(id)) return mode !== 'gungame' && !!awards?.includes(id);
    // Movement packets can still be in flight from the preceding rung.
    // Authority checks for equipment and shots include the player's kill count.
    if (mode === 'gungame' && kills !== undefined) return id === rung(kills);
    return !modes[mode] || modes[mode].includes(id);
  }
  function equipped(mode, id, kills) {
    if (mode === 'gungame') return rung(kills);
    return allows(mode, id) ? id : modes[mode]?.[0] || 'pistol';
  }
  return Object.freeze({ baseFov, items: Object.freeze(items), byId: Object.freeze(byId), guns, modes, teamModes, relics, relic, cadence, power,
    rung, allows, equipped, damageAt, pelletOffsets, defaults, readBalance, applyBalance });
})();
if (typeof module !== 'undefined' && module.exports) module.exports = BC_WEAPON_RULES;
