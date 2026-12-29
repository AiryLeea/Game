/* 天罚 · 裁决. Holding the skill selects a character; only the simulation host
   confirms a lock, spends the magazine and resolves the golden orb. */
'use strict';
(function () {
  const drop=BC.api.airdrop, w=WEAPON_BY_ID.tianfa;
  const chargeMs=800, cooldownMs=30000, speed=60;
  const locks=new Map(), cooldowns=new Map(), flights=new Map(), warnings=new Map();
  const {master,here,person,pos,living,enemy}=drop;
  const origin=new THREE.Vector3(), forward=new THREE.Vector3(), aim=new THREE.Vector3();
  const delta=new THREE.Vector3(), stepDir=new THREE.Vector3();
  let intent=null, pending=null, serial=0, pausedAt=null, lastHost='';
  const now=()=>performance.now();
  const tag=(id=here())=>`v:${id}:${++serial}:${Math.floor(now())}`;
  const height=r=>r.id===here()?playerBodyHeight():combatBodyHeight(r);
  const cool=r=>BC.api.rules?.stats(r)?.fireGap===0;
  const wait=(id=here(),at=now())=>cool(id===here()?person(id):null)?0:Math.max(0,(cooldowns.get(id)?.until||0)-at);
  const protectedNow=(r,at)=>r.id===here()?spawnShieldActive():r.shieldUntil>at;
  const active=()=>BC.api.modes.active!=='gungame' && !BC.flags.matchOver;
  function canHold() {
    return active() && alive && isGameplayInputActive() && !combatActionBlocked() &&
      isScopeActive() && !gun.trigger && !gun.switching && !gun.cooldown && !gun.reloading &&
      !BC.api.throwables.held && currentWeapon()===w && gun.ammo[gun.index]===w.mag && !wait();
  }

  // The same sight test drives the scope outline and the skill. A crate
  // always blocks sight; only the first occupied map cell may be ignored.
  function sight(o,p) {
    delta.copy(p).sub(o);
    const d=delta.length();
    if(d<.001 || d>w.range || BC.api.throwables.smokeBetween(o.x,o.y,o.z,p.x,p.y,p.z))return 0;
    delta.multiplyScalar(1/d);
    const first=raycastVoxel(d,o,delta);
    if(!first)return 1;
    if(first.crate)return 0;
    return raycastVoxel(d,o,delta,(x,y,z)=>x===first.x&&y===first.y&&z===first.z?AIR:getBlock(x,y,z))?0:2;
  }
  function setView(p,eye,yaw,pitch) {
    origin.set(p.x,p.y+eye,p.z);
    const c=Math.cos(pitch);
    forward.set(-Math.sin(yaw)*c,Math.sin(pitch),-Math.cos(yaw)*c);
  }
  // The lens diameter is 90% of the shorter viewport dimension. Acquisition,
  // the full 800 ms hold and release all use the same circular boundary.
  const scopeSpan=aspect=>.9*Math.min(1,aspect);
  function radius() {
    return scopeSpan(camera.aspect)*Math.tan(w.scopeFov*Math.PI/360);
  }
  function score(p,h,radius) {
    aim.set(p.x,p.y+h*.61,p.z);
    delta.copy(aim).sub(origin);
    const z=delta.dot(forward);
    if(z<=0 || z>w.range)return Infinity;
    const off=delta.addScaledVector(forward,-z).length()/(z*radius);
    if(off>1)return Infinity;
    // Distance from the centre only ranks candidates; it never narrows the lens.
    return sight(origin,aim) ? off + z*.00001 : Infinity;
  }
  function pick(held,at) {
    if(BC.api.throwables.blind>.3)return null;
    setView(player.pos,playerEyeHeight(),player.yaw,player.pitch);
    const rim=radius();
    let best=null, distance=Infinity;
    for(const peer of net.players.values()) {
      if(held.target && peer.id!==held.target || !combatPeerEligible(peer,at) || peer.queued ||
        spawnShieldPeerActive(peer) || (held.target && held.targetLife!==peer.life))continue;
      const n=score(peer.group.position,combatBodyHeight(peer),rim);
      if(n<distance){best=peer;distance=n}
    }
    return best;
  }

  function publish(event,to) {
    if(net.mode)netMqttAuthority({t:'verdictFx',...event},to);
    else if(!to || to===here())receive(event);
  }
  function notify(lock,phase) {
    if(!BC.api.bots.list.has(lock.target))
      publish({phase,uid:lock.uid,target:lock.target,targetLife:lock.targetLife},lock.target);
  }
  function forget(id,deny=false) {
    const lock=locks.get(id);
    if(!lock)return;
    locks.delete(id);
    notify(lock,'clear');
    if(deny && !lock.bot)publish({phase:'lost',uid:lock.uid},id);
  }
  function confirm(lock,at) {
    if(lock.ready || at-lock.since<(cool(person(lock.owner))?0:chargeMs))return;
    lock.ready=true;
    notify(lock,'danger');
    if(!lock.bot)publish({phase:'ready',uid:lock.uid},lock.owner);
  }
  function send(phase,held) {
    const cmd={t:'verdict',phase,uid:held.uid,slot:held.slot,target:held.target,targetLife:held.targetLife,
      life:held.life,stamp:now(),yaw:player.yaw,pitch:player.pitch,rim:radius(),scoped:isScopeActive()};
    if(!net.mode)return accept(person(here()),cmd);
    if(!net.online || !net.authorityReady || roomNet.control?.paused)return false;
    if(net.id!==net.hostId && phase!=='cancel')cmd.view=roomAttachView({});
    return netSend(cmd);
  }
  function lose(held,sendCancel) {
    if(!held?.uid)return;
    if(sendCancel)send('cancel',held);
    held.uid=held.target=null;
    held.ready=false;
  }
  function cancel() {
    const held=intent;
    intent=null;
    lose(held,true);
  }
  function scan(at) {
    const held=intent;
    if(!held)return;
    if(!canHold() || held.slot!==gun.slot || held.life!==person(here())?.life){cancel();return}
    const candidate=pick(held,at);
    if(!candidate){lose(held,true);return}
    if(!held.target) {
      if(held.retry>at)return;
      Object.assign(held,{uid:tag(),target:candidate.id,targetLife:candidate.life,since:at,ready:false,sent:-Infinity});
      BC.emit('verdictTone','seeking');
    }
    // Every frame checks the local sight, but a held key must not spend the
    // room's packet budget at the refresh rate of a 144/240 Hz display.
    if(at-held.sent>=120 || (!held.ready && at-held.since>=chargeMs && master())) {
      held.sent=at;
      if(!send('track',held))lose(held,false);
    }
  }
  function press(key) {
    if(intent || pending || currentWeapon()!==w || BC.api.throwables.held)return false;
    if(!canHold()) {
      if(wait())toast(`裁决冷却 · ${Math.ceil(wait()/1000)} 秒`);
      else if(gun.ammo[gun.index]!==w.mag)toast('裁决需要满 8 发');
      else if(!isScopeActive())toast('先开镜，再按住裁决');
      return false;
    }
    const me=person(here());
    if(!me)return false;
    intent={key,slot:gun.slot,life:me.life,ready:false};
    scan(now());
    return !!intent;
  }
  function release(key,aborted=false) {
    if(!intent || intent.key!==key)return;
    if(aborted){cancel();return}
    scan(now());
    if(!intent?.ready){cancel();return}
    const held=intent;
    intent=null;
    pending={uid:held.uid,until:now()+2500};
    if(!send('cast',held))pending=null;
  }

  // Guests name a displayed frame, never a world position. Check the scope
  // against that frame, and use live cover and the current life for the cast.
  function validView(owner,target,cmd,at) {
    if(owner.id===here()) {
      if(!isScopeActive() || BC.api.throwables.blind>.3 || currentWeapon()!==w ||
        gun.slot!==cmd.slot || gun.ammo[gun.index]!==w.mag || gun.reloading || gun.switching ||
        gun.cooldown || BC.api.throwables.held || gun.trigger)return false;
      const peer=net.players.get(target.id);
      if(!peer || !combatPeerEligible(peer,at))return false;
      setView(player.pos,playerEyeHeight(),player.yaw,player.pitch);
      return Number.isFinite(score(peer.group.position,combatBodyHeight(peer),radius()));
    }
    if(!cmd.view || !owner.aim || !owner.combat || owner.slide || owner.awaitingSpawn ||
      ![cmd.yaw,cmd.pitch,cmd.rim,cmd.stamp].every(Number.isFinite) ||
      Math.abs(cmd.pitch)>Math.PI/2 || cmd.rim<=0 || cmd.rim>.161)return false;
    const feet=roomShotFeet(owner,cmd.view,at);
    if(!feet)return false;
    const view=roomShotView(owner,cmd.view,at,feet.at);
    const pose=roomPoseBetween(view,target.id);
    if(!pose || pose.dead || pose.life!==target.life || pose.wire!==target.wire ||
      pose.stream!==(target.drive?.stream||0) || (pose.flags&2048))return false;
    setView(feet,Math.min(1.62,feet.height-.1),cmd.yaw,cmd.pitch);
    return Number.isFinite(score(pose,pose.height,cmd.rim));
  }
  function accept(owner,cmd) {
    if(!master() || !owner || !netToken(cmd.uid) || !cmd.uid.startsWith(`v:${owner.id}:`) ||
      !['track','cast','cancel'].includes(cmd.phase))return false;
    let lock=locks.get(owner.id);
    const same=lock?.uid===cmd.uid;
    if(cmd.phase==='cancel'){if(same)forget(owner.id);return true}
    const decline=()=>{
      if(same)forget(owner.id);
      publish({phase:'lost',uid:cmd.uid},owner.id);
      return false;
    };
    const at=now(), target=person(cmd.target);
    if(!active() || !cmd.scoped || !living(owner) || owner.life!==cmd.life || (!cool(owner) && wait(owner.id,at)) ||
      !living(target) || target.life!==cmd.targetLife || !enemy(owner.id,target.id) || protectedNow(target,at) ||
      (same && (lock.target!==target.id || lock.targetLife!==target.life || lock.slot!==cmd.slot ||
        lock.life!==owner.life || at-lock.last>650)) || (cmd.phase==='cast' && !same))return decline();
    if(net.mode) {
      if(![0,1].includes(cmd.slot) || owner.weapon!==w.id || owner.slot!==cmd.slot ||
        owner.gear?.pair?.[cmd.slot]!==w.id || !Number.isFinite(cmd.stamp))return decline();
      const g=roomGunFor(owner);
      if(g.reload || cmd.stamp<(g.equipReady||0) || (g.ammo.get(w.id+':'+cmd.slot)??w.mag)!==w.mag)return decline();
    }
    if(!validView(owner,target,cmd,at))return decline();
    if(!same) {
      forget(owner.id);
      lock={owner:owner.id,life:owner.life,slot:cmd.slot,target:target.id,targetLife:target.life,
        uid:cmd.uid,since:at,ready:false};
      locks.set(owner.id,lock);
      notify(lock,'warning');
    }
    lock.last=at;
    confirm(lock,at);
    if(cmd.phase==='cast') {
      if(!lock.ready)return decline();
      launch(owner,target,lock,at);
    }
    return true;
  }

  function botReady(b,at) {
    return active() && b.weapon===w.id && b.ammo===w.mag && !wait(b.id,at) &&
      !b.sliding && !b.sprinting && !b.throwing && b.cool<=0 && at>=b.reactAt &&
      at>=b.reloadUntil && at>=b.blindUntil;
  }
  function bot(b,targetId,at) {
    const owner=person(b.id),target=person(targetId);
    let lock=locks.get(b.id);
    if(!botReady(b,at) || !living(owner) || !living(target) || !enemy(b.id,target.id) ||
      protectedNow(target,at)){forget(b.id);return false}
    setView(b,Math.min(1.5,b.height-.15),b.yaw,b.pitch);
    if(!Number.isFinite(score(pos(target),height(target),scopeSpan(1)*Math.tan(BC_WEAPON_RULES.byId.tianfa.scopeFov*Math.PI/360)))) {
      forget(b.id);return false;
    }
    if(!lock || lock.target!==target.id || lock.targetLife!==target.life || lock.life!==owner.life) {
      forget(b.id);
      lock={owner:b.id,life:owner.life,slot:0,target:target.id,targetLife:target.life,
        uid:tag(b.id),since:at,bot:true};
      locks.set(b.id,lock);
      notify(lock,'warning');
    }
    lock.last=at;
    if(at-lock.since>=chargeMs)launch(owner,target,lock,at,b);
    return true;
  }

  function launch(owner,target,lock,at,b) {
    locks.delete(owner.id);
    const p=pos(owner), q=pos(target);
    const eye=b?Math.min(1.5,b.height-.15):owner.id===here()?playerEyeHeight():Math.min(1.62,height(owner)-.1);
    const event={phase:'flight',uid:lock.uid,owner:owner.id,life:owner.life,slot:lock.slot,
      target:target.id,targetLife:target.life,from:[p.x,p.y+eye,p.z],
      last:[q.x,q.y+height(target)*.61,q.z],remaining:w.range};
    owner.shieldUntil=0;
    if(b) {
      b.shieldUntil=0;b.firingAt=at;b.cool=60/w.rpm;
      b.ammo=w.mag;b.reloadUntil=at+w.reload*roleOf(b).reload*1000;
      owner.reload=0;owner.reloadAt=at;owner.reloadTotal=w.reload;owner.reloadRounds=w.mag;
    } else if(net.mode) {
      if(BC.api.rules?.stats(owner)?.ammoCost!==0){
        roomGunFor(owner).ammo.set(w.id+':'+lock.slot,0);
        const bag=owner.bag;
        if(bag?.life===owner.life)emptySlot(bag,lock.slot);
      }
    }
    publish(event);
    if(net.mode)roomNet.save?.dirty();
  }
  function emptySlot(b,slot) {
    if(b.slots[slot]!==w.id)return;
    if(b.slot!==slot && b.slots[b.slot]===w.id)b.twinAmmo=0;
    else b.ammo[WEAPONS.indexOf(w)]=0;
  }
  const point=v=>Array.isArray(v) && v.length===3 && v.every(n=>Number.isFinite(n)&&Math.abs(n)<1024);
  function addFlight(m,at) {
    if(!netToken(m.uid) || !netValidId(m.owner) || !netValidId(m.target) ||
      !Number.isSafeInteger(m.life) || !Number.isSafeInteger(m.targetLife) || ![0,1].includes(m.slot) ||
      !point(m.from) || !point(m.last) || !(m.remaining>0 && m.remaining<=w.range))return false;
    const p=new THREE.Vector3(...m.from),dest=new THREE.Vector3(...m.last);
    flights.set(m.uid,{uid:m.uid,owner:m.owner,life:m.life,slot:m.slot,target:m.target,targetLife:m.targetLife,
      lost:!!m.lost,remaining:m.remaining,p,dest,at});
    return true;
  }
  function receive(m) {
    if(!netToken(m.uid))return;
    if(m.phase==='ready') {
      if(intent?.uid===m.uid && !intent.ready){intent.ready=true;BC.emit('verdictTone','ready')}
    } else if(m.phase==='lost') {
      if(intent?.uid===m.uid){lose(intent,false);intent.retry=now()+180}
      if(pending?.uid===m.uid)pending=null;
    } else if(m.phase==='warning' || m.phase==='danger') {
      if(m.target!==here() || m.targetLife!==person(here())?.life || !alive)return;
      warnings.set(m.uid,{danger:m.phase==='danger',at:now()});
      BC.emit('verdictTone',m.phase);
    } else if(m.phase==='clear') {
      warnings.delete(m.uid);
    } else if(m.phase==='flight') {
      warnings.delete(m.uid);
      const at=now();
      if(flights.has(m.uid) || cooldowns.get(m.owner)?.uid===m.uid || !addFlight(m,at))return;
      if(!cool(person(m.owner)))cooldowns.set(m.owner,{life:m.life,until:at+cooldownMs,uid:m.uid});
      if(m.owner===here() && pending?.uid===m.uid)pending=null;
      if(m.owner===here() && alive && m.life===person(here())?.life && gun.slots[m.slot]===w.id) {
        spawnShieldUntil=0;
        const freeAmmo=BC.api.rules?.stats()?.ammoCost===0;
        const freeCool=BC.api.rules?.stats()?.fireGap===0;
        if(!freeAmmo)emptySlot(gun,m.slot);
        if(gun.slot===m.slot && currentWeapon()===w && !BC.api.throwables.held) {
          gun.trigger=false;
          if(!freeCool)gun.cooldown=Math.max(gun.cooldown,60/w.rpm);
          if(!freeAmmo)startReload();
        }
        updateCombatHud();
      }
      BC.emit('verdictLaunch',m);
    } else if(m.phase==='end') {
      flights.delete(m.uid);
      if(m.direct && point(m.at))BC.emit('verdictContact',m.at);
    }
  }
  function finish(f,hit,block,owner) {
    const p=f.p;
    publish({phase:'end',uid:f.uid,owner:f.owner,direct:!!hit,at:[p.x,p.y,p.z]});
    if(hit && !protectedNow(hit,now())){
      const local=hit.id===here(),body=local?player:hit;
      const area=net.mode?{p:pos(hit),height:height(hit),form:body.form,visible:0}:null;
      drop.hitActor(owner,hit,combatVerdictDamage(local?health:hit.hp,body.armor),p,f.uid,false,true,'tianfa',false,area);
    }
    else if(block)drop.impact(owner,w,block,now(),p,null,true);
    if(net.mode)roomNet.save?.dirty();
  }
  function advance(f,at,settle) {
    const elapsed=Math.max(0,at-f.at);
    f.at=at;
    const owner=person(f.owner),target=person(f.target);
    if(settle && !owner){finish(f);return}
    if(!f.lost && living(target) && target.life===f.targetLife && enemy(f.owner,f.target)) {
      const q=pos(target);
      f.dest.set(q.x,q.y+height(target)*.61,q.z);
    } else if(settle || (target && (target.hp<=0 || target.life!==f.targetLife)))f.lost=true;
    const p=f.p,d=stepDir.copy(f.dest).sub(p).length();
    const travel=Math.min(f.remaining,d,elapsed*speed/1000);
    if(d>.00001)stepDir.multiplyScalar(1/d);
    if(settle && (travel>0 || d<.00001)) {
      // Sweep the whole frame so a short wall or another character cannot
      // be skipped by a low frame rate. The first contact ends the flight.
      const block=travel>0 ? raycastVoxel(travel,p,stepDir) : null;
      let end=block?block.dist:travel,hit=null;
      drop.actors((r,q)=>{
        if(!enemy(f.owner,r.id) || protectedNow(r,at))return;
        const body=combatRayBody(q,height(r),p.x,p.y,p.z,stepDir.x,stepDir.y,stepDir.z,end,r.id===here()?player.form:r.form);
        if(body && (!block || body.t<block.dist-1e-5) && (!hit || body.t<end)){hit=r;end=body.t}
      });
      if(block || hit){p.addScaledVector(stepDir,end);finish(f,hit,hit?null:block,owner);return}
    }
    p.addScaledVector(stepDir,travel);
    f.remaining-=travel;
    if(f.remaining<.00001 || d-travel<.00001) {
      if(settle)finish(f);
      else if(at-(f.arrived??=at)>1500)flights.delete(f.uid);
    }
  }

  // Use relative time in both the live handoff and the saved room. Restoring
  // an in-flight orb must never replay a launch or spend another magazine.
  function snapshot(at=now()) {
    if(!cooldowns.size && !flights.size)return;
    return {
      waits:Array.from(cooldowns,([id,c])=>[id,c.life,Math.max(0,c.until-at),c.uid]),
      orbs:Array.from(flights.values(),f=>({uid:f.uid,owner:f.owner,life:f.life,slot:f.slot,
        target:f.target,targetLife:f.targetLife,remaining:f.remaining,lost:f.lost,
        from:[f.p.x,f.p.y,f.p.z],last:[f.dest.x,f.dest.y,f.dest.z]}))
    };
  }
  function restore(data,full) {
    if(full)reset();
    if(!data || !Array.isArray(data.waits) || !Array.isArray(data.orbs))return;
    const at=now();
    for(const [id,life,ms,uid] of data.waits.slice(0,32).filter(Array.isArray)) {
      if(netValidId(id) && netToken(uid) && Number.isSafeInteger(life) && Number.isFinite(ms) && ms>0 &&
        ms<=cooldownMs && cooldowns.get(id)?.uid!==uid)cooldowns.set(id,{life,until:at+ms,uid});
    }
    // The copy sent just before a handoff supersedes local visual prediction.
    for(const f of data.orbs.slice(0,32))if(f)addFlight(f,at);
  }
  function reset() {
    intent=pending=pausedAt=null;
    locks.clear();cooldowns.clear();warnings.clear();flights.clear();
  }
  function tick(dt,stamp,playing) {
    if(!active()){
      if(intent || pending || flights.size || cooldowns.size || locks.size || warnings.size)reset();
      return;
    }
    const at=now(), authority=master();
    if(net.mode && lastHost!==net.hostId) {
      if(lastHost){intent=pending=null;locks.clear();warnings.clear()}
      lastHost=net.hostId;
    }
    if(!net.mode && !playing && alive){pausedAt??=at;cancel();return}
    if(pausedAt!==null) {
      const gap=at-pausedAt;
      for(const c of cooldowns.values())c.until+=gap;
      for(const f of flights.values())f.at+=gap;
      for(const l of locks.values()){l.since+=gap;l.last+=gap}
      pausedAt=null;
    }
    if(pending && pending.until<at)pending=null;
    if(intent)scan(at);
    for(const [id,c] of cooldowns)if(c.until<=at || (person(id) && person(id).life!==c.life))cooldowns.delete(id);
    for(const [id,l] of locks) {
      const r=person(id), t=person(l.target);
      if(!authority || !living(r) || !living(t) || r.life!==l.life || t.life!==l.targetLife ||
        !enemy(id,l.target) || at-l.last>650 || (net.mode && (r.weapon!==w.id || (!l.bot && r.slot!==l.slot))))forget(id,true);
      else if(!l.bot)confirm(l,at);
    }
    for(const f of flights.values())advance(f,at,authority);
  }
  BC.api.verdict={press,release,cancel,accept,receive,bot,botReady,sight,scopeSpan,wait,reset,snapshot,restore,flights,warnings,
    chargeMs,get intent(){return intent},get busy(){return !!(intent||pending)}};
  BC.on('frame',tick,5);
  BC.on('dropClear',reset);
  for(const event of ['inputReset','aimReleased','death','respawn','worldWillReset'])BC.on(event,cancel);
  BC.on('death',()=>{warnings.clear();pending=null});
  BC.on('teamChanged',id=>{if(id===here()){cancel();warnings.clear()}});
  window.addEventListener('blur',cancel);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)cancel()});
})();
