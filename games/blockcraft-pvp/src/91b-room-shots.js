/* Historical queries never move a live avatar or rewrite the voxel world. */
'use strict';
const roomCoverChanges = new Array(4096), ROOM_RELOAD_MAX=13001;
let roomCoverStart = 0, roomCoverCount = 0, roomCoverFloor = 0, roomLocalGun = null;
let roomFeedbackShot = '', lastFragFeedback = '';

function roomResetCover() {
  roomCoverChanges.fill(null);
  roomCoverStart = roomCoverCount = roomCoverFloor = 0;
  roomLocalGun = null;
  roomFeedbackShot = lastFragFeedback = '';
}
BC.on('playerHit', e => {
  // Solo and room play all confirm one or more victims with the same cast id.
  // Play just one cue, independently of any intervening firearm hits.
  if (e.weapon === 'frag') {
    if (e.authoritative !== true || e.byId !== net.id || e.generation !== net.generation ||
        !(e.damage > 0) || !e.shotId || e.shotId === lastFragFeedback) return;
    lastFragFeedback = e.shotId;
    flashHitmarker(false, true);
    return;
  }
  if (net.mode !== 'mqtt' || !e.authoritative || !e.shotId || e.shotId === roomFeedbackShot) return;
  roomFeedbackShot = e.shotId;
  flashHitmarker(e.head);
  BC.api.combatFx?.hitFeedback?.(e.head, netPeerName(e.targetId));
});
BC.on('voxelChanged', e => {
  if (net.mode !== 'mqtt' || !net.authorityReady || net.id !== net.hostId || netWorldBusy()) return;
  const at = performance.now();
  roomTrimCover(at);
  if (roomCoverCount === roomCoverChanges.length) {
    roomCoverFloor = roomCoverChanges[roomCoverStart].at;
    roomCoverStart = (roomCoverStart + 1) % roomCoverChanges.length;
    roomCoverCount--;
  }
  const end = (roomCoverStart + roomCoverCount++) % roomCoverChanges.length;
  roomCoverChanges[end] = { at, key: blockIndex(e.x, e.y, e.z), old: e.oldType };
});

function roomTrimCover(now) {
  while (roomCoverCount && roomCoverChanges[roomCoverStart].at < now - ROOM_HISTORY_MS) {
    roomCoverChanges[roomCoverStart] = null;
    roomCoverStart = (roomCoverStart + 1) % roomCoverChanges.length;
    roomCoverCount--;
  }
}
function roomBlocksAt(at) {
  const last = (roomCoverStart + roomCoverCount - 1) % roomCoverChanges.length;
  if (!roomCoverCount || roomCoverChanges[last].at <= at) return getBlock;
  const older = new Map();
  for (let i = roomCoverCount - 1; i >= 0; i--) {
    const e = roomCoverChanges[(roomCoverStart + i) % roomCoverChanges.length];
    if (e.at <= at) break;
    older.set(e.key, e.old);
  }
  return (x, y, z) => x >= 0 && x < WORLD && z >= 0 && z < WORLD && y >= 0 && y < HEIGHT
    ? older.get(blockIndex(x, y, z)) ?? getBlock(x, y, z) : getBlock(x, y, z);
}

function roomShotRandom(id) {
  let state = 2166136261;
  for (let i = 0; i < id.length; i++) state = Math.imul(state ^ id.charCodeAt(i), 16777619);
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
// Reconstruct the same lottery on every device. A guest predicts its next
// spawn without a round trip, but cannot reroll slots with a state packet.
function roomLifeSlots(id,life) {
  if (net.matchMode==='gungame') return [];
  return combatPickLifeSlots(NET_MODE_WEAPONS[net.matchMode],
    roomShotRandom(net.epoch+':'+net.generation+':'+id+':'+life));
}
function roomKit(r) {
  if (r.gear) return r.gear.pair;
  if (net.matchMode==='gungame' || netIsBotId(r.id)) return null;
  if (r.pairLife!==r.life || !r.pair) {
    r.pair=roomLifeSlots(r.id,r.life);
    r.pairLife=r.life;
  }
  return r.pair;
}
function roomSyncLifeKit(r) {
  if (!r || r.queued || r.hp<=0 || r.gear || net.matchMode==='gungame' || netWorldBusy() ||
      !net.id || !net.epoch || BC.api.modes.active!==net.matchMode) return;
  const slots=roomLifeSlots(net.id,r.life);
  if(gun.slotsMode===net.matchMode && gun.slots[0]===slots[0] && gun.slots[1]===slots[1])return;
  gun.ammo=WEAPONS.map(w=>w.mag);
  combatRollLifeSlots(true,r.life);
}
function roomNewGun(life) {
  return { life, last: -Infinity, weapon: '', burst: 0, bloom: new Map(), ammo: new Map(),
    reload: null };
}
function roomShotSpread(g, w, at, ads, pose) {
  const h = w.handling, prev = g.bloom.get(w.id);
  const bloom = prev ? Math.max(0, prev.value - h.bloomRecovery * Math.max(0, at - prev.at) / 1000) : 0;
  g.burst = g.weapon === w.id && at - g.last <= h.burstGapMs ? g.burst + 1 : 1;
  g.weapon = w.id; g.last = at;
  g.bloom.set(w.id, { at, value: Math.min(h.bloomMax, bloom + h.bloomPerShot) });
  // Bound the visual ADS transition by observed aim input. Allow one input
  // batch of jitter and the fastest supported accessibility transition.
  if (ads && w.id !== 'tianfa') {
    const held = pose.aimWeapon === w.id && pose.aimAt != null
      ? Math.max(0, pose.at - pose.aimAt + 50) : 0;
    const duration = h.adsInMs * .8 * .65;
    if (held < duration) ads = Math.min(ads, 1 - Math.pow(.001, held / duration));
  }
  return combatSpreadValue(w, ads, pose.speed, pose.air, pose.braced, g.burst, bloom, false);
}
function roomFiringPose(body) {
  return { x: body.pos.x, y: body.pos.y, z: body.pos.z, height: body.bodyHeight,form:body.form,
    aimAt:body.roomAimAt, aimWeapon:body.roomAimWeapon,
    speed: Math.max(body.groundSpeed || 0, Math.hypot(body.vel.x, body.vel.z)),
    air: !body.onGround && !body.swimming, braced: body.crouching && !body.sliding && !body.crawl };
}

function roomAttachView(ray) {
  const p = roomPrediction, view = roomPlayback;
  ray.move = p?.seq || 0; ray.stream = p?.stream || 0;
  ray.a = (view?.mix === 1 ? view.b.n : view?.a.n) || 0;
  ray.b = view?.b.n || 0; ray.blend = view?.mix || 0;
  if (view) {
    if (ray.a !== ray.b && view.a.samples) ray.samplesA = view.a.samples;
    if (view.b.samples) ray.samplesB = view.b.samples;
  }
  // Input and trigger can overtake each other on different channels. Send
  // the as-yet unconfirmed steps on the ordered channel ahead of the trigger.
  if (p && p.commands.length) {
    const link = roomNet.links.get(net.hostId);
    const tail = p.commands.filter(c => c.seq > (p.reliableSeq || 0));
    if (tail.length && roomLinkSend(link, roomInputPacket(p, tail), false)) p.reliableSeq = p.seq;
  }
  return ray;
}
function roomPrepareShot(w, from, dir, at) {
  const ray = roomAttachView({ dx: dir.x, dy: dir.y, dz: dir.z, ox: from.x - player.pos.x,
    oy: from.y - player.pos.y, oz: from.z - player.pos.z, ads: combatShotAim(w) });
  if (!roomLocalGun || roomLocalGun.life !== net.localLife) roomLocalGun = roomNewGun(net.localLife);
  return { ray, width: roomShotSpread(roomLocalGun, w, at, ray.ads, { ...roomFiringPose(player), at }) };
}

// The last ordered pose may be newer than the warm inventory. A swap must
// neither finish the old reload nor move its rounds to the other tube.
function roomAlignBag(r,bag,at,age=0,backupSid) {
  const slot=r.slot===1?1:0,slots=bag.slots;
  const equipped=slots[slot]||BC_WEAPON_RULES.rung(r.kills);
  const index=WEAPONS.indexOf(WEAPON_BY_ID[equipped]),w=WEAPONS[index];
  if(!w)return;
  const same=slot===bag.slot && index===bag.index;
  if(!same && slots.length===2 && slots[0]===slots[1]) [bag.ammo[index],bag.twinAmmo]=[bag.twinAmmo,bag.ammo[index]];
  bag.slot=slot;bag.index=index;r.weapon=equipped;
  const free=BC.api.rules?.stats(r)?.ammoCost===0;
  BC.api.rules?.restoreBag?.(r,bag);
  if(bag.rocketWait)bag.rocketWait=free?0:Math.max(0,bag.rocketWait-age/1000);
  if(!same || free || w.infinite)bag.left=undefined;
  const newer=r.sid>backupSid && Number.isFinite(r.roleAt);
  if(newer && !free && !w.infinite && r.reload>=0 && r.reload<1 && Number.isFinite(r.reloadTotal) &&
      r.reloadTotal>=.25 && r.reloadTotal<=ROOM_RELOAD_MAX/1000) {
    bag.total=r.reloadTotal;
    bag.left=(1-r.reload)*bag.total*1000;
    age=Math.max(0,at-r.roleAt);
  } else if(newer && r.reload<0 && bag.left>age+50) {
    bag.left=undefined;
  }
  if(bag.left>0) {
    bag.left=Math.max(0,bag.left-age);
    if(!bag.left)bag.ammo[index]=w.mag;
  }
  r.reloadTotal=bag.total && (same || bag.left)?bag.total:w.reload*roleOf(r).reload;
  r.reloadAt=at;r.reload=bag.left?Math.max(0,1-bag.left/(r.reloadTotal*1000)):-1;
  r.reloadRounds=Math.max(1,w.mag-bag.ammo[index]);
  r.bag=bag;
}
function roomGunFor(r) {
  if (!r.roomGun || r.roomGun.life !== r.life) {
    const g=r.roomGun = roomNewGun(r.life);
    if (r.bag?.life===r.life && BC.api.airdrop?.bagAllowed(r,r.bag)) {
      const bag=r.bag;
      if(bag.rocketWait>0 && BC.api.rules?.stats(r)?.rocketMs!==0)g.rocketReady=(r.reloadAt??performance.now())+Math.min(800,bag.rocketWait*1000);
      for (const [i,w] of WEAPONS.entries()) if (!w.relic && bag.ammo[i]!==w.mag) g.ammo.set(w.id,bag.ammo[i]);
      if (r.gear) r.gear.pair.forEach((id,slot)=>{
        const w=WEAPON_BY_ID[id];
        if(w?.relic) g.ammo.set(id+':'+slot, r.gear.pair[1-slot]===id && bag.slot!==slot ?
          bag.twinAmmo : bag.ammo[WEAPONS.indexOf(w)]);
      });
      if (bag.left>0 && bag.left<=ROOM_RELOAD_MAX && !WEAPONS[bag.index].infinite &&
          bag.slot===(r.slot||0) && WEAPONS[bag.index].id===r.weapon && BC.api.rules?.stats(r)?.ammoCost!==0) {
        const w=WEAPONS[bag.index], key=w.relic?w.id+':'+bag.slot:w.id;
        g.reload={key,weapon:w.id,total:bag.total||r.reloadTotal,until:null,finishAt:(r.reloadAt??performance.now())+bag.left};
      }
    }
    const saved=r.rocketLoad;
    if(saved && saved.life===r.life && r.gear?.stamp===saved.grant){
      for(let i=0;i<2;i++)if(r.gear.pair[i]==='rpg')g.ammo.set('rpg:'+i,saved.ammo[i]);
      g.rocketReady=saved.readyAt;
      if(saved.finishAt>0 && saved.slot===r.slot && r.weapon==='rpg' && BC.api.rules?.stats(r)?.ammoCost!==0){
        const key='rpg:'+saved.slot;
        if(saved.finishAt<=performance.now())g.ammo.set(key,1);
        else g.reload={weapon:'rpg',key,finishAt:saved.finishAt,until:null};
      }
    }
    delete r.rocketLoad;
  }
  return r.roomGun;
}
// The authority already counts every shot and reload. Build this only for a
// checkpoint or a private restore, never from a client's per-shot inventory.
function roomAuthorityBag(r,at) {
  if(r.isBot || netIsBotId(r.id) || r.queued || !(r.hp>0))return;
  const g=roomGunFor(r),slots=roomKit(r)||[],slot=r.slot===1?1:0;
  const equipped=slots[slot] || BC_WEAPON_RULES.rung(r.kills);
  const index=WEAPONS.indexOf(WEAPON_BY_ID[equipped]);
  const key=WEAPONS[index].relic?equipped+':'+slot:equipped, free=BC.api.rules?.stats(r)?.ammoCost===0;
  const reload=!free && g.reload?.key===key ? g.reload : null;
  const left=reload?Math.max(0,reload.finishAt-at):0;
  const count=(w,id)=>free || (!left && reload?.key===id) ? w.mag : g.ammo.get(id)??w.mag;
  const ammo=WEAPONS.map(w=>count(w,w.id));
  let twinAmmo=0;
  for(let i=0;i<slots.length;i++) {
    const w=WEAPON_BY_ID[slots[i]];
    if(!w.relic)continue;
    const n=count(w,w.id+':'+i);
    if(i!==slot && slots[slot]===w.id)twinAmmo=n;
    else ammo[WEAPONS.indexOf(w)]=n;
  }
  return {ammo,slots,index,slot,life:r.life,twinAmmo,grant:r.gear?.stamp||0,
    left:left||undefined,total:left?reload.total:undefined,rocketWait:!free && Math.max(0,(g.rocketReady||0)-at)/1000||undefined};
}
// Read the separate launcher snapshot used by pre-receipt checkpoints.
function roomResumeRocketLoad(r,m,at,age=0){
  if(!m || r.life!==m.life || !r.gear?.pair?.includes('rpg') || m.grant!==r.gear.stamp || ![0,1].includes(m.slot) ||
      (m.left>0 && r.gear.pair[m.slot]!=='rpg') ||
      !Array.isArray(m.ammo) || m.ammo.length!==2 || !m.ammo.every(v=>v===0||v===1) ||
      !Number.isFinite(m.left) || m.left<0 || m.left>2601 || !Number.isFinite(m.wait) || m.wait<0 || m.wait>801)return;
  const active=r.weapon==='rpg' && r.slot===m.slot && BC.api.rules?.stats(r)?.ammoCost!==0;
  const left=active?Math.max(0,m.left-age):0,ammo=m.ammo.slice();
  if(active && m.left>0&&!left)ammo[m.slot]=1;
  r.rocketLoad={life:r.life,grant:m.grant,slot:m.slot,ammo,finishAt:left?at+left:0,readyAt:at+Math.max(0,m.wait-age)};
  if(r.weapon==='rpg' && r.slot===m.slot){
    r.reloadTotal=WEAPON_BY_ID.rpg.reload*roleOf(r).reload;
    r.reloadAt=at;r.reload=left?Math.max(0,1-left/(r.reloadTotal*1000)):-1;
  }
  if(r.bag?.life===r.life && r.bag.grant===m.grant){
    const i=r.gear.pair.indexOf('rpg'),twin=r.gear.pair[1-i]==='rpg';
    const slot=r.slot===1?1:0;
    if(r.gear.pair[slot]===r.weapon){
      if(r.bag.slot!==slot)r.bag.left=undefined;
      r.bag.slot=slot;r.bag.index=WEAPONS.indexOf(WEAPON_BY_ID[r.weapon]);
      if(r.weapon==='rpg')r.bag.left=left||undefined;
    }
    r.bag.ammo[WEAPONS.indexOf(WEAPON_BY_ID.rpg)]=ammo[twin?slot:i];
    if(twin)r.bag.twinAmmo=ammo[1-slot];
    r.bag.rocketWait=Math.max(0,m.wait-age)/1000;
  }
}
function roomRejoinGun(r,msg){
  if(!Number.isFinite(msg.clockAt) || msg.clockAt<0)return;
  const g=roomGunFor(r),at=performance.now();
  r.fireClockOrigin=at-msg.clockAt;
  r.lastFireAt=-Infinity;
  g.equipReady=0;
  delete g.rocketAt;
  if(g.reload)g.reload.until=msg.clockAt+Math.max(0,g.reload.finishAt-at);
  g.actionAt=msg.clockAt;
  g.nextFire=0;
  g.last=-Infinity;
  g.bloom.clear();
}
function roomFinishReload(g, at, now=performance.now()) {
  if(g.reload?.until===null)g.reload.until=at+Math.max(0,g.reload.finishAt-now);
  if (!g.reload || at < g.reload.until || now+ROOM_HISTORY_MS<g.reload.finishAt) return;
  g.ammo.set(g.reload.key||g.reload.weapon, WEAPON_BY_ID[g.reload.weapon].mag);
  g.reload = null;
}
function roomGunState(r, msg) {
  if (r.hp<=0 || r.queued || !Number.isFinite(msg.actionAt) || msg.actionAt<0 ||
      !netMqttWeaponAllowed(msg.weapon, r.kills,r,msg.slot)) return;
  const g = roomGunFor(r), w = WEAPON_BY_ID[msg.weapon];
  const now=performance.now();
  if (msg.actionAt<(g.actionAt??0) || msg.actionAt<r.lastFireAt ||
      r.fireClockOrigin!=null && msg.actionAt+r.fireClockOrigin>now+ROOM_HISTORY_MS) return;
  g.actionAt=msg.actionAt;
  const key=w.relic?w.id+':'+(msg.slot===1?1:0):w.id;
  if (g.equipped && (g.equipped !== w.id || g.key && g.key!==key)) {
    g.equipReady = msg.actionAt + 1000 * ((BC.api.rules?.stats(r)?.equipGap ?? .18) - ROOM_STEP);
    g.fireKey=null;
  }
  g.key=key;
  g.equipped = w.id;
  roomFinishReload(g, msg.actionAt,now);
  if (g.reload && (g.reload.key||g.reload.weapon)!==key) g.reload = null;
  if (msg.t !== 'reload'||w.infinite||BC.api.rules?.stats(r)?.ammoCost===0) return;
  if (msg.reload >= 0 && !g.reload) {
    const duration = Math.max(.25, w.reload * roleOf(r).reload);
    g.reload = { weapon: w.id, key, total:duration, until: msg.actionAt + duration * 1000, finishAt:now+duration*1000 };
  } else if (msg.reload < 0 && g.reload) {
    // Normal client completion may be a frame early due to tick rounding.
    roomFinishReload(g, msg.actionAt + (w.projectile?0:50));
    g.reload = null;
  }
}

function roomShotFeet(r, ray, now, projectile=false) {
  if (r.id === net.id) return { ...roomFiringPose(player), at: now };
  const d = r.drive;
  if (!d || ray.stream !== d.stream || !Number.isSafeInteger(ray.move) || ray.move < 0) return null;
  if (ray.move === d.seq || (ray.move > d.seq && ray.move <= d.seq + 2)) return { ...roomFiringPose(d.body), at: now };
  // Use the input which produced the shot, not the shooter's newer fast pose.
  const pose = d.inputs.find(s => s.seq === ray.move);
  if (pose && now - (pose.until ?? pose.at) <= ROOM_HISTORY_MS) return { ...pose, at: pose.until ?? pose.at };
  // The ordered trigger may arrive after newer fast input has evicted its
  // sample. A rocket needs no target rewind: launch at the current validated
  // body and sweep the live grid. Never use a peer-supplied world position.
  if (projectile && ray.move < d.seq && d.seq-ray.move<=ROOM_INPUT_LIMIT &&
      d.life===r.life && d.generation===net.generation && !pose?.form && !r.awaitingSpawn) {
    return { ...roomFiringPose(d.body), at:now };
  }
  return null;
}

// A far actor may have been displayed from an earlier received sample.
// Only accept a reference for a row the host actually held, never a position
// supplied by the client, another life, or a sample beyond the rewind window.
function roomSampledView(frame, samples, link, now) {
  const held = frame.held?.get(link?.id);
  if (!held) return frame;
  const poses = new Map(frame.poses);
  const refs = new Map();
  if (Array.isArray(samples) && samples.length <= 2 * NET_MAX_PEERS) {
    for (let i = 0; i + 1 < samples.length; i += 2) refs.set(samples[i], samples[i + 1]);
  }
  for (const [id, p] of frame.poses) {
    if (!(held & (1 << p.row))) continue;
    const n = refs.get(p.row);
    const source = n < frame.n && link.sentFrames.includes(n) && roomFrames.find(f => f.n === n);
    const old = source && source.poses.get(id);
    if (!old || source.held?.get(link.id) & (1 << old.row) || now - source.at > ROOM_HISTORY_MS ||
        frame.at - source.at > ROOM_VIEW_GAP_MS || old.wire !== p.wire || old.life !== p.life ||
        old.stream !== p.stream || ((old.flags ^ p.flags) & 15360)) poses.delete(id);
    else poses.set(id, old);
  }
  return { n: frame.n, at: frame.at, poses };
}

function roomShotView(r, ray, now, firedAt) {
  const link = roomNet.links.get(r.id), frames = roomFrames;
  if (!frames.length) return null;
  const limit = Math.min(260, Math.max(120, 110 + (link?.rtt || 80) * 0.5 + (link?.jitter || 0)));
  const oldest = Math.max(roomCoverFloor, now - ROOM_HISTORY_MS, firedAt - limit);
  const a = frames.find(f => f.n === ray.a), b = frames.find(f => f.n === ray.b);
  if (!a || !b || a.n > b.n || !Number.isFinite(ray.blend) || ray.blend < 0 || ray.blend > 1) return null;
  if (r.id !== net.id && (!link?.sentFrames?.includes(a.n) || !link.sentFrames.includes(b.n))) return null;
  const at = a.at + (b.at - a.at) * ray.blend;
  if (at < roomCoverFloor || at < now - ROOM_HISTORY_MS || at > firedAt + 50 ||
      (b.at - a.at > ROOM_VIEW_GAP_MS && ray.blend > 0 && ray.blend < 1)) return null;
  const end = roomSampledView(b, ray.samplesB, link, now);
  return { a: a === b ? end : roomSampledView(a, ray.samplesA, link, now),
    b: end, mix: ray.blend, at, oldest, stationaryOnly: at < oldest,
    top:at===b.at?b.top:a.top };
}

function roomShotCover(view) {
  const original = roomBlocksAt(view.at);
  if (!view.stationaryOnly) return original;
  const recent = roomBlocksAt(view.oldest);
  if (recent === original) return original;
  return (x, y, z) => {
    const block = original(x, y, z);
    return block !== AIR && block !== WATER ? block : recent(x, y, z);
  };
}

function roomDamageBlock(r, w, hit, sample, shotId, pellet) {
  if (!hit || hit.y < 1) return;
  const block = sample(hit.x, hit.y, hit.z);
  if (!voxelDurability(block,hit.x,hit.y,hit.z) || getBlock(hit.x, hit.y, hit.z) !== block) return;
  netMqttAuthority({ t: 'voxelHit', x: hit.x, y: hit.y, z: hit.z, by: r.id, block,
    weapon: w.id, amount: w.voxelDamage, hitId: shotId + ':v' + pellet });
}

function roomTargetStayedAt(target, pose, since) {
  if (Math.hypot(pose.x - target.x, pose.y - target.y, pose.z - target.z) > 0.01 ||
      Math.abs(pose.height - target.bodyHeight) > 0.01) return false;
  for (const frame of roomFrames) {
    if (frame.at < since) continue;
    const s = frame.poses.get(target.id);
    if (!s || s.dead || s.wire !== pose.wire || s.stream !== pose.stream || s.life !== pose.life) return false;
    if (Math.hypot(pose.x - s.x, pose.y - s.y, pose.z - s.z) > 0.01 || Math.abs(pose.height - s.height) > 0.01) return false;
  }
  return true;
}

function roomResolveShot(r, msg) {
  const w = WEAPON_BY_ID[msg.weapon], q = msg.ray, now = performance.now();
  if (BC.flags.matchOver || msg.life !== r.life || !q || !w || !netMqttWeaponAllowed(w.id, r.kills,r,msg.slot) ||
      (net.matchMode!=='gungame' && r.slot!==msg.slot) || r.awaitingSpawn ||
      r.weapon !== w.id || r.hp <= 0 || r.queued || r.dragon >= 0 ||
      !r.combat || msg.build || !Number.isFinite(msg.shotAt) || !netToken(msg.shotId) || !msg.shotId.startsWith(r.id+':shot:') ||
      !Number.isFinite(msg.yaw) || !Number.isFinite(msg.pitch) || Math.abs(msg.pitch) > Math.PI / 2 ||
      ![q.dx, q.dy, q.dz, q.ox, q.oy, q.oz, q.ads].every(Number.isFinite) ||
      Math.abs(Math.hypot(q.dx, q.dy, q.dz) - 1) > 0.002 || Math.hypot(q.ox, q.oz) > .24 ||
      q.oy < .35 || q.ads < 0 || q.ads > 1 || q.ads>0 && !msg.aim) return;
  const facing = Math.cos(msg.pitch);
  if (q.dx * -Math.sin(msg.yaw) * facing + q.dy * Math.sin(msg.pitch) - q.dz * Math.cos(msg.yaw) * facing < 0.015) return;
  const feet = roomShotFeet(r, q, now, w.projectile);
  // Eye sway stays inside the standing/crouched collision body. A third-person
  // camera position or a long model offset is never a valid starting point.
  if (!feet || feet.form || r.form || q.oy > feet.height - .05) return;
  const g = roomGunFor(r);
  const stats = BC.api.rules?.stats(r);
  if (msg.shotAt<(g.actionAt??0) || msg.shotAt<r.lastFireAt ||
      r.fireClockOrigin!=null && msg.shotAt+r.fireClockOrigin>now+ROOM_HISTORY_MS) return;
  if(w.projectile && (!BC.api.rockets ||
      BC.api.rockets.known(msg.shotId) || msg.shotAt<(g.rocketAt??-Infinity)+(stats?.rocketMs ?? w.fireMs) ||
      (g.rocketAt===undefined && now<(g.rocketReady||0))))return;
  roomFinishReload(g, msg.shotAt,now);
  const key=w.relic?w.id+':'+r.slot:w.id;
  const ammo = g.ammo.get(key) ?? w.mag;
  const freeAmmo = w.infinite || stats?.ammoCost===0;
  if ((stats?.equipGap!==0 && (msg.shotAt < (g.equipReady || 0) || (g.equipped && g.key!==key))) ||
      (!freeAmmo && (g.reload?.weapon === w.id || ammo <= 0)) || !netMqttFireLock(r,msg,now)) return;
  const from = new THREE.Vector3(feet.x + q.ox, feet.y + q.oy, feet.z + q.oz);
  const base = new THREE.Vector3(q.dx, q.dy, q.dz).normalize();
  const rocket=w.projectile && BC.api.rockets.launch(r,msg.shotId,from,base);
  if(w.projectile && !rocket)return;
  if(!freeAmmo)g.ammo.set(key, ammo - 1);
  else if(w.infinite)BC_WEAPON_RULES.cadence(r,w,now);
  r.shieldUntil = 0;
  netTeamCombat(r, now);
  if(rocket){
    g.rocketAt=msg.shotAt;
    g.rocketReady=now+(stats?.rocketMs ?? w.fireMs);
    if(stats?.ammoCost!==0 && r.bag?.life===r.life){
      if(r.bag.slot===r.slot || r.gear.pair[1-r.slot]!==w.id)r.bag.ammo[WEAPONS.indexOf(w)]=0;
      else r.bag.twinAmmo=0;
    }
    netMqttAuthority({t:'shot',id:r.id,weapon:w.id,shotId:msg.shotId,rocket,stock:(freeAmmo?w.mag:ammo-1)*2+(r.slot||0),x:from.x,y:from.y,z:from.z,
      yaw:msg.yaw,pitch:msg.pitch,aim:+!!msg.aim,firing:1,combat:1,build:0,life:r.life,sid:++r.outSid});
    roomNet.save?.dirty();
    return;
  }
  const width = roomShotSpread(g, w, msg.shotAt, q.ads, feet);
  netMqttAuthority({ t: 'shot', id: r.id, x: from.x, y: from.y, z: from.z, weapon: w.id, shotId: msg.shotId,
    stock:(freeAmmo?w.mag:ammo-1)*2+(r.slot||0),
    yaw: msg.yaw, pitch: msg.pitch, aim: +!!msg.aim, firing: 1, combat: 1, build: 0, life: r.life, sid: ++r.outSid });
  const view = roomShotView(r, q, now, Math.min(feet.at, msg.shotAt + r.fireClockOrigin));
  const oldSelf = view?.b.poses.get(r.id);
  if (!oldSelf || oldSelf.dead || oldSelf.wire !== r.wire || oldSelf.life !== r.life || oldSelf.stream !== (r.drive?.stream || 0)) return;
  const sample = roomShotCover(view);
  const targets = [];
  const shooterTeam = oldSelf.flags & 12288;
  for (const target of net.authPlayers.values()) {
    if (target.hp <= 0 || !netEnemies(r.id, target.id)) continue;
    const p = roomPoseBetween(view, target.id);
    if (!p || p.dead || p.wire !== target.wire || p.life !== target.life || p.stream !== (target.drive?.stream || 0)) continue;
    if (NET_TEAM_MODES.has(net.matchMode) && shooterTeam && (p.flags & 12288) === shooterTeam) continue;
    // Outside the moving-target allowance, an unchanged target can still be
    // verified without giving the shooter a historical positional advantage.
    if (view.stationaryOnly && !roomTargetStayedAt(target, p, view.at)) continue;
    targets.push({ target, p });
  }
  const right = new THREE.Vector3().crossVectors(base, Math.abs(base.y) > 0.95
    ? new THREE.Vector3(1, 0, 0) : combatWorldUp).normalize();
  const up = new THREE.Vector3().crossVectors(right, base).normalize(), dir = new THREE.Vector3();
  const offsets = BC_WEAPON_RULES.pelletOffsets(w, width, roomShotRandom(msg.shotId));
  const origin = { x: from.x, y: from.y, z: from.z, id: msg.shotId, base, width };
  const impacts = [];
  for (let i = 0; i < w.pellets; i++) {
    dir.copy(base).addScaledVector(right, offsets[2*i]).addScaledVector(up, offsets[2*i+1]).normalize();
    const block = raycastVoxel(w.range, from, dir, sample);
    const range = block ? block.dist - COMBAT_SOLID_RAY_EPS : w.range;
    let best = null;
    for (const candidate of targets) {
      const { p, target } = candidate;
      const hit = combatRayBody(p, p.height, from.x, from.y, from.z, dir.x, dir.y, dir.z, range);
      if (hit && (!best || hit.t < best.t)) best = { target, p, ...hit };
    }
    if (!best) {
      if (block) impacts.push({block, pellet:i, point:w.id==='tianfa' ? from.clone().addScaledVector(dir,block.dist) : null});
      continue;
    }
    if (best.p.flags & 2048) continue;
    const head = BC.api.rules?.hit?.(best.head,r) ?? best.head;
    const damage = combatShotDamage(w, head, best.t);
    impacts.push({target:best.target,damage,head,pellet:i,distance:best.t,pose:best.p,dx:dir.x,dy:dir.y,dz:dir.z});
  }
  // Trace all pellets against the same scene before the first one can break a
  // wall or retire a bot. Applying the results still respects live health.
  for (const hit of impacts) {
    if (hit.block) {
      if (!BC.api.airdrop?.impact(r,w,hit.block,view.at,hit.point,targets,false,sample,view.top))roomDamageBlock(r, w, hit.block, sample, msg.shotId, hit.pellet);
    }
    else {
      origin.distance=hit.distance; origin.pellet=hit.pellet; origin.contact=hit; origin.view=view;
      netMqttDamage(r, hit.target, hit.damage, w.id, hit.head, msg.shotId + ':h' + hit.pellet, origin);
    }
  }
}
