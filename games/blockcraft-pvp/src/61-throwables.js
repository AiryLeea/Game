/* Shared third-slot actions and effects. The host alone settles contacts,
   health and edits. Peers animate the same flight and keep a takeover copy. */
'use strict';
(function () {
  const rules = BC_THROW, storage = 'blockcraft.throwables.v1';
  const flights = new Map(), zones = new Map(), burned = new Map(), spent = new Set();
  const soloEdits = new Map();
  const solo = {id:'local', life:1, get hp(){return health}};
  let picks = ['frag', 'smoke'], held = '', pressed = null, selected = 0, serial = 0;
  let blindAt = 0, blindFor = 0, pausedAt = null;
  try {
    const value = JSON.parse(localStorage.getItem(storage));
    if (rules.validPair(value)) picks = value;
  } catch (e) { /* Private browsing keeps the two defaults. */ }

  const mode = () => BC.api.modes.active;
  const active = () => rules.enabled(mode());
  const master = () => !net.mode || (net.online && net.authorityReady && net.id === net.hostId);
  const self = () => net.mode ? net.authPlayers.get(net.id) : solo;
  const ownKit = () => {
    const r = self();
    return r && r.pouch?.life === r.life ? r.pouch : null;
  };
  const pair = () => ownKit()?.pair || picks;
  function wait(slot, now = performance.now()) {
    return Math.max(0, (ownKit()?.ready[slot] || 0) - now);
  }
  function nextSlot() {
    const now = performance.now();
    return wait(1-selected,now) < wait(selected,now) ? 1-selected : selected;
  }
  function choose(index, kind) {
    if (!rules.valid(kind) || (index !== 0 && index !== 1)) return;
    if (picks[1-index] === kind) picks[1-index] = picks[index];
    picks[index] = kind;
    try { localStorage.setItem(storage, JSON.stringify(picks)); } catch (e) { /* keep for this visit */ }
    cancel();
  }
  function cancel() {
    held = '';
    pressed = null;
  }
  function equip(slot) {
    if (!active() || !alive || combatActionBlocked() || !combatMode || combatQuickBuilding()) return false;
    if (slot == null) {
      slot = held ? 1 - selected : nextSlot();
      if (held && wait(slot)) return false;
    }
    if (slot !== 0 && slot !== 1) return false;
    if (wait(slot)) {
      toast(rules.items[pair()[slot]].short + ' · ' + Math.ceil(wait(slot)/1000) + ' 秒后恢复');
      return false;
    }
    cancel();
    combatReleaseGun(true);
    selected = slot;
    held = pair()[slot];
    return true;
  }
  function solid(x, y, z) {
    return x < 0 || x >= WORLD || z < 0 || z >= WORLD || y < 1 || y >= HEIGHT ||
      !BC.api.modes.arena.contains(x, z) || bmSolidAt(Math.floor(x), Math.floor(y), Math.floor(z));
  }
  function trajectory(event, trace) { return rules.path(event, net.mode ? net.matchMode : mode(), solid, trace); }
  function landing(event) { return trajectory(event).at(-1); }
  function localPose() {
    return {x:player.pos.x, y:player.pos.y, z:player.pos.z, bodyHeight:playerBodyHeight(),
      yaw:player.yaw, pitch:player.pitch};
  }
  function command(t) {
    const cmd = { t, kind:held, pair:pair().slice(), yaw:player.yaw, pitch:player.pitch };
    if (net.mode) {
      if (!net.online || !net.authorityReady || !net.localLife) return false;
      if (t === 'throwCast' && net.mode === 'mqtt' && net.id !== net.hostId && roomPrediction?.commands.length) {
        roomLinkSend(roomNet.links.get(net.hostId), roomInputPacket(roomPrediction), false);
      }
      return netSend(cmd);
    }
    Object.assign(solo,localPose());
    return accept(solo,{...cmd, seq:++serial, life:solo.life});
  }
  function press() {
    if (!held || pressed !== null || combatActionBlocked() || wait(selected)) return false;
    if (!command('throwPrep')) return false;
    pressed = performance.now();
    return true;
  }
  function release() {
    if (!held || pressed === null) return;
    const repeat = BC.api.rules?.stats()?.repeatThrow;
    const canThrow = active() && alive && isGameplayInputActive() && !combatActionBlocked();
    if (canThrow) BC.api.throwView?.captureRelease(held, rules.origin(player.pos, playerBodyHeight()));
    let thrown = false;
    if (canThrow && command('throwCast')) {
      thrown = true;
      if (!repeat) gun.cooldown = Math.max(gun.cooldown, 0.18);
      gun.switching = true;
      gun.equip = 1;
      if (!repeat) selected = 1 - selected;
    }
    cancel();
    if (repeat && thrown && active() && alive && !combatActionBlocked()) {
      const kind = pair()[selected];
      if (kind) { held = kind; gun.switching = false; gun.equip = 1; }
    }
  }
  function preview(trace) {
    if (pressed === null) return null;
    return trajectory({kind:held, yaw:player.yaw, pitch:player.pitch,
      origin:rules.origin(player.pos, playerBodyHeight()),
      held:Math.min(1800, performance.now()-pressed)}, trace);
  }

  function publish(msg) {
    if (net.mode === 'mqtt') netMqttAuthority(msg);
    else receive(msg);
  }
  function accept(r, cmd) {
    if (!master() || BC.flags.matchOver || BC.flags.worldBusy || (net.mode && cmd.generation !== net.generation)) return false;
    if (r.id === net.id) Object.assign(r,localPose());
    BC.api.rules?.beforeThrow?.(r);
    const event = rules.accept(r, mode(), cmd, performance.now());
    if (event) BC.api.rules?.afterThrow?.(r);
    if (!event) return false;
    if (event !== true) {
      // A refreshed seat may restart its command sequence in the same life.
      if(net.mode==='mqtt') {
        event.uid+=':'+net.hostTerm+':'+(++net.eventSeq);
        if(event.kind==='frag'||event.kind==='fire')event.top=roomNet.save.top;
      }
      publish(event);
    }
    return true;
  }
  function obscured(x,y,z,bx,by,bz) {
    if (blindFor && performance.now() - blindAt < blindFor * 0.7) return true;
    return smokeBetween(x,y,z,bx,by,bz);
  }
  function smokeBetween(x,y,z,bx,by,bz) {
    for (const zt of zones.values()) {
      if (zt.kind === 'smoke' && rules.obscures(zt.pos,x,y,z,bx,by,bz)) return true;
    }
    return false;
  }
  function actor(id) {
    if (net.mode) return net.authPlayers.get(id);
    return id===solo.id ? solo : BC.api.bots.list.get(id);
  }
  function enemy(owner, id) {
    if (net.mode) return netEnemies(owner,id);
    if (owner===id) return false;
    const modes=BC.api.modes;
    if (!modes.activeDef.teams) return true;
    const team=key=>key===solo.id ? modes.localTeam : modes.teamFor(key);
    return !!team(owner) && !!team(id) && team(owner)!==team(id);
  }
  function clear(pos, x, y, z) {
    const dir = new THREE.Vector3(x-pos[0], y-pos[1], z-pos[2]), d = dir.length();
    return d < 0.05 || !raycastVoxel(d-0.02, new THREE.Vector3(...pos), dir.normalize());
  }
  function flash(zone, now) {
    const pos = zone.pos, spec = rules.items.flash;
    function duration(p, yaw, pitch, eye) {
      const dx=pos[0]-p.x, dy=pos[1]-p.y-eye, dz=pos[2]-p.z;
      const dist=Math.hypot(dx,dy,dz);
      if (dist >= spec.radius || !clear(pos,p.x,p.y+eye,p.z)) return 0;
      const facing = (-(dx*Math.sin(yaw)+dz*Math.cos(yaw))*Math.cos(pitch)+dy*Math.sin(pitch))/(dist||1);
      return spec.duration * (1-dist/spec.radius) * (0.14 + 0.86*Math.max(0,facing));
    }
    if (alive && !BC.flags.queued && enemy(zone.owner,net.mode?net.id:solo.id) && !spawnShieldActive()) {
      const time = duration(player.pos,player.yaw,player.pitch,playerEyeHeight());
      if (time > 0 && now + time > blindAt + blindFor) { blindAt=now; blindFor=time; }
    }
    if (master()) for (const bot of BC.api.bots.list.values()) {
      if (bot.hp <= 0 || !enemy(zone.owner,bot.id) || bot.shieldUntil > now) continue;
      const time = duration(bot,bot.yaw,bot.pitch,Math.min(1.5,bot.height-.15));
      if (time > 0) {
        bot.blindUntil = Math.max(bot.blindUntil || 0, now + time);
        bot.target = null;
      }
    }
  }
  function receive(msg) {
    if (!rules.valid(msg.kind) || typeof msg.uid !== 'string' ||
        !rules.enabled(net.mode ? net.matchMode : mode())) return;
    const now=performance.now(), age=Math.max(0, Number(msg.age) || 0);
    if (msg.t === 'throwStart') {
      if (flights.has(msg.uid) || spent.has(msg.uid) || zones.has(msg.uid) || !rules.validPair(msg.pair) || !msg.pair.includes(msg.kind) ||
          !Array.isArray(msg.origin) || msg.origin.length!==3 || !msg.origin.every(Number.isFinite) ||
          ![msg.yaw,msg.pitch,msg.held].every(Number.isFinite) || msg.held<0 || msg.held>1800) return;
      const flight = {event:msg, start:now-age};
      flight.checked=net.mode==='mqtt' && !msg.replay && !netWorldBusy() && !net.pendingEdits.size &&
        msg.top===roomNet.save.top && !BC.api.airdrop?.box;
      flight.points = trajectory(msg,flight);
      flight.end = flight.start + (flight.points.length-1)*25;
      flights.set(msg.uid,flight);
      const r = actor(msg.owner);
      if (r && r.life === msg.life && !msg.replay) {
        if (r.pouch?.life !== r.life) rules.restore(r,{pair:msg.pair,wait:[0,0]},now);
        r.pouch.ready[msg.pair.indexOf(msg.kind)] = now + (BC.api.rules?.stats(r)?.throwGap ?? rules.cooldown);
        r.shieldUntil=0;
      }
      if (!msg.replay && msg.owner === (net.mode ? net.id : solo.id)) {
        spawnShieldUntil=0;
        playTone(390,0.07,'sine',0.04);
      }
    } else if (msg.t === 'throwZone') {
      if (!Array.isArray(msg.pos) || msg.pos.length!==3 || !msg.pos.every(Number.isFinite)) return;
      const cast=flights.get(msg.uid)?.event;
      flights.delete(msg.uid);
      if (spent.has(msg.uid) || zones.has(msg.uid) || age >= rules.items[msg.kind].duration) return;
      spent.add(msg.uid);
      if(spent.size>256)spent.delete(spent.values().next().value);
      const zone = {...msg, start:now-age, end:now-age+rules.items[msg.kind].duration};
      if(cast && msg.kind==='fire')zone.launch=[...cast.origin,cast.yaw,cast.pitch,cast.held];
      zones.set(msg.uid,zone);
      if (msg.replay) return;
      if (msg.kind === 'flash') flash(zone,now);
      const dist = Math.hypot(player.pos.x-msg.pos[0],player.pos.z-msg.pos[2]);
      if (dist < 50) playTone(msg.kind==='frag'?83:210,0.13,'triangle',0.09*(1-dist/50));
    }
  }
  function sync(to) {
    const now=performance.now();
    for (const f of flights.values()) netMqttAuthority({...f.event, replay:true, age:now-f.start},to);
    for (const z of zones.values()) {
      if (z.kind==='smoke' || z.kind==='fire') netMqttAuthority({...z, replay:true, age:now-z.start},to);
    }
  }
  function hitZone(zone, now) {
    const spec=rules.items[zone.kind], pos=zone.pos;
    const trace=net.mode==='mqtt' ? {visible:0} : null;
    const owner=actor(zone.owner);
    if (!owner) return;
    const targets=net.mode ? net.authPlayers : BC.api.bots.list;
    function hit(r) {
      if (r.hp<=0 || r.queued || r.disconnected || r.awaitingSpawn || !enemy(owner.id,r.id) || r.shieldUntil>now) return;
      const local=net.mode ? r.id===net.id : r===solo, p=local ? player.pos : r;
      if (local && (!alive || spawnShieldActive())) return;
      const body=local?player:r;
      const height=body.form===1?1:local?playerBodyHeight():combatBodyHeight(r);
      let amount;
      if (zone.kind==='frag') {
        amount=rules.fragDamage(pos,p,height,blastClear,body.form,trace);
        if (!amount) return;
      } else {
        const burn=burned.get(r.id), due=burn?.life===r.life?burn.until:0;
        if (Math.hypot(p.x-pos[0],p.z-pos[2])>=spec.radius || Math.abs(p.y-pos[1])>1.15 ||
            now<due || !blastClear(pos,p.x,p.y+Math.min(.85,height*.5),p.z)) return;
        // Carry ordinary frame jitter forward, never catch up after a stall.
        // All flames share this per-life clock; overlapping bottles don't stack.
        const next=due && now-due<spec.tick/2?due:now;
        burned.set(r.id,{life:r.life,until:next+spec.tick});
        amount=spec.power;
      }
      const eventId=zone.uid+':'+(net.hostTerm||0)+':'+(++serial);
      if (net.mode==='mqtt') {
        netMqttDamage(owner,r,amount,zone.kind,false,eventId,{x:pos[0],y:pos[1],z:pos[2],id:zone.uid,
          area:{p,height,form:body.form,visible:trace.visible}});
      } else if (local) {
        applyDamage(amount,owner.name,false,owner.id,{weapon:zone.kind,pos:new THREE.Vector3(...pos),killerPos:owner});
        if (!alive) owner.kills++;
      } else if (owner!==solo) {
        window.botTakeHit(r.id,amount,false,zone.kind,owner);
      } else if (window.botTakeHit(r.id,amount,false,zone.kind)) {
        if (zone.kind!=='frag') flashHitmarker(false);
        BC.emit('playerHit',{targetId:r.id,byId:net.id,generation:net.generation,damage:amount,
          health:r.hp,weapon:zone.kind,authoritative:true,eventId,shotId:zone.kind==='frag'?zone.uid:undefined});
      }
    }
    for (const r of targets.values()) hit(r);
    if (!net.mode && owner!==solo) hit(solo);
  }
  function removeLocalCell(x,y,z) {
    soloEdits.set(blockIndex(x,y,z),{x,y,z,type:getBlock(x,y,z)});
    setBlock(x,y,z,AIR);
    DESTRUCTION_queueRemesh(x,z);
  }
  // Use the same round ledger and reliable terrain stream as other edits.
  function digDisguise(x,y,z,tile) {
    if (!master() || BC.flags.worldBusy || BC.flags.matchOver || net.mode && net.mode!=='mqtt' ||
        getBlock(x,y,z)!==tile || !VOXEL_GROUND.has(tile) || !voxelCanBreak(x,y,z,tile) ||
        getBlock(x,y+1,z)!==AIR || !bmSolidAt(x,y-1,z)) return false;
    if (net.mode) {
      if (roomNet.control?.paused || net.configPending) return false;
      netMqttAuthority(netMqttCommitCell({x,y,z,b:AIR}));
    } else removeLocalCell(x,y,z);
    return true;
  }
  function breakTerrain(zone) {
    breakCells(fragTerrainCells(zone.pos),zone.uid);
  }
  function breakCells(cells,uid) {
    if (!cells.length) return;
    if (net.mode==='mqtt') {
      // One reliable batch for this impact, also retained for late joiners.
      const edits = cells.map(({x,y,z}) => netMqttCommitCell({x,y,z,b:AIR}));
      netMqttAuthority({t:'edits',edits});
      // A second impact in this frame must see the first breach. Mesh work
      // stays batched by the ordinary chunk scheduler.
      netDrainEdits();
      return;
    }
    for (const {x,y,z} of cells) removeLocalCell(x,y,z);
  }
  function update(dt,stamp,playing) {
    const now=performance.now();
    if (BC.flags.matchOver || !active()) { if (held || flights.size || zones.size) reset(); return; }
    if(!net.mode && playing===false && alive){if(flights.size||zones.size)pausedAt??=now;return}
    if(pausedAt!==null){
      const gap=now-pausedAt;
      for(const f of flights.values()){f.start+=gap;f.end+=gap}
      for(const z of zones.values()){z.start+=gap;z.end+=gap;z.checkAt=0}
      for(const b of burned.values())b.until+=gap;
      pausedAt=null;
    }
    for (const [uid,f] of flights) {
      if (now<f.end) continue;
      if (!master()) { if (now>f.end+3000) flights.delete(uid); continue; }
      const {kind,owner}=f.event, pos=f.points.at(-1).slice();
      if (kind==='fire') {
        while (pos[1]>1 && !solid(pos[0],pos[1]-0.12,pos[2])) pos[1]-=0.1;
      }
      const zone={t:'throwZone',uid,kind,owner,pos,life:f.event.life};
      publish(zone);
      if (kind==='frag') { hitZone(zone,now); BC.api.airdrop?.throwable(zone,now); breakTerrain(zone); }
    }
    for (const [uid,z] of zones) {
      if (now>=z.end) zones.delete(uid);
      else if (z.kind==='fire' && master() && now >= (z.checkAt || 0)) {
        z.checkAt=now+75;
        hitZone(z,now);
        BC.api.airdrop?.throwable(z,now);
      }
    }
    for (const [id,b] of burned) if (now>=b.until+rules.items.fire.tick/2) burned.delete(id);
  }
  function reset() {
    cancel(); flights.clear(); zones.clear(); burned.clear(); spent.clear(); pausedAt=null; blindFor=0;
    for (const {x,y,z,type} of soloEdits.values()) {
      if (getBlock(x,y,z)!==AIR) continue;
      setBlock(x,y,z,type);
      // Mode switches suppress per-cell worker updates. Include restored
      // terrain in the next full-buffer refresh instead of remeshing stale data.
      if (BC.flags.worldBusy) MODES_markDirty(x,z);
      else DESTRUCTION_queueRemesh(x,z);
    }
    soloEdits.clear();
    selected=0; solo.life++; solo.pouch=null;
    BC.api.throwView?.clear();
  }
  BC.api.throwables = {active, choose, equip, cancel, press, release, preview, landing, accept, receive, sync, reset, solo, digDisguise,breakCells,
    obscured, smokeBetween, wait, pair, nextSlot, flights, zones, name:id=>rules.valid(id)?rules.items[id].name:'',
    get picks(){return picks.slice();}, get held(){return held;}, get pressed(){return pressed;},
    get blind(){return blindFor ? Math.max(0,1-(performance.now()-blindAt)/blindFor) : 0;} };
  BC.on('frame',update,-30);
  BC.on('netPacket',m=>{
    if(net.mode==='mqtt' && !master() && m.t==='hit' && m.authoritative && m.weapon==='fire' &&
        actor(m.target)?.life===m.life)burned.set(m.target,{life:m.life,until:performance.now()+rules.items.fire.tick});
  });
  BC.on('inputReset',cancel);
  BC.on('death',()=>{cancel();blindFor=0;});
  BC.on('respawn',()=>{cancel();selected=0;blindFor=0;solo.life++;solo.pouch=null;});
  BC.on('worldWillReset',()=>{if(!net.mode)reset();});
})();
