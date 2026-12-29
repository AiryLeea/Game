/* Score drops. One authority, one dynamic collider, no pickup entities.
   All times on the wire are relative to the snapshot, never wall-clock dates. */
'use strict';
(function () {
  const rules=BC_WEAPON_RULES, isRelic=rules.relic;
  const hpMax=1000, warning=5000, lifetime=60000;
  const master=()=>!net.mode || (net.mode==='mqtt' && net.online && net.authorityReady &&
    net.hostId===net.id && !roomNet.control?.paused);
  const enabled=()=>BC.api.modes.active!=='gungame' &&
    (net.mode==='mqtt' && net.hostId!==net.id ? net.botSettings : BC.api.bots.config)?.airdrop!==false;
  const here=()=>net.mode?net.id:'local';
  const person=id=>net.mode ? net.authPlayers.get(id) : id==='local' ? BC.api.throwables.solo : BC.api.bots.list.get(id);
  const pos=r=>r.id===here()?player.pos:r;
  const living=r=>r && !r.queued && !r.disconnected && r.hp>0 && (r.id!==here() || alive);
  function enemy(owner,id) {
    if(owner===id)return false;
    if(net.mode)return netEnemies(owner,id);
    const m=BC.api.modes,team=key=>key===here()?m.localTeam:m.teamFor(key);
    return !m.activeDef.teams || team(owner)!==team(id);
  }
  function actors(fn) {
    if (!net.mode && alive) fn(person('local'),player.pos);
    for(const r of (net.mode ? net.authPlayers : BC.api.bots.list).values()) {
      if(living(r) && !r.awaitingSpawn)fn(r,pos(r));
    }
  }

  // Flood from occupied ground, never down from a roof. A node represents
  // feet on a dry, walkable cell, with two clear cells and a one-step route
  // back to the player. Work is spread across frames before each threshold.
  const dx=[1,-1,0,0], dz=[0,0,1,-1];
  let survey=null, box=null, tier=0, revision=0, pending=false, sentAt=0;
  let localGrant=0, retiredGrant=0, pausedAt=null, retryAt=0;
  const dry=b=>b!==AIR && b!==WATER && b!==LEAVES && b!==CACTUS;
  function stand(x,y,z) {
    return y>1 && y+1<HEIGHT && dry(getBlock(x,y-1,z)) && getBlock(x,y,z)===AIR && getBlock(x,y+1,z)===AIR;
  }
  function canLand(x,y,z) {
    const arena=BC.api.modes.arena;
    if (x<4 || z<4 || x>WORLD-4 || z>WORLD-4 || !arena.contains(x,z)) return false;
    if (arena.active && y!==arena.floor+1) {
      if (BC.api.modes.active!=='moon') return false;
      const ax=Math.abs(x-arena.cx), az=Math.abs(z-arena.cz);
      if (!(y===arena.floor+5 && ax<=29 && Math.abs(az-16)<=5) &&
          !(y===arena.floor+9 && ax<=4 && az<=20)) return false;
    }
    for(let i=x-1;i<=x;i++)for(let k=z-1;k<=z;k++) {
      const b=getBlock(i,y-1,k);
      if (!dry(b) || !arena.contains(i+.5,k+.5)) return false;
      if (!arena.active && !worldPaving.has(blockIndex(i,y-1,k)) &&
          (!VOXEL_GROUND.has(b) || y>terrainHeight(i,k)+1)) return false;
      for(let j=y;j<HEIGHT;j++) if(getBlock(i,j,k)!==AIR)return false;
    }
    return true;
  }
  function surveyStart() {
    const s={seen:new Uint8Array(WORLD*WORLD),queue:new Uint32Array(WORLD*WORLD),at:0,n:0,spots:[]};
    function seed(p) {
      const x=Math.floor(p.x), z=Math.floor(p.z), key=z*WORLD+x;
      if (x<2||z<2||x>=WORLD-2||z>=WORLD-2||s.seen[key])return;
      for(let y=Math.min(HEIGHT-2,Math.floor(p.y+.5));y>1;y--) if(stand(x,y,z)) {
        s.seen[key]=y;s.queue[s.n++]=key;break;
      }
    }
    actors((r,p)=>seed(p));
    if(!s.n) {
      const arena=BC.api.modes.arena;
      if(arena.active) {
        for(const spot of Object.values(MODES_pads))if(spot)seed(spot);
      } else for(const p of battleSpawnPoints)seed({...p,y:terrainHeight(Math.floor(p.x),Math.floor(p.z))+1});
    }
    survey=s;
  }
  function surveyStep() {
    const s=survey, arena=BC.api.modes.arena;
    const end=s.at+420;
    while(s.at<s.n && s.at<end && s.spots.length<180) {
      const key=s.queue[s.at++],x=key%WORLD,z=Math.floor(key/WORLD),y=s.seen[key];
      if((x%3===0 && z%3===0) && canLand(x,y,z))s.spots.push({x,y,z});
      for(let d=0;d<4;d++){
        const i=x+dx[d], k=z+dz[d], q=k*WORLD+i;
        if(i<2||k<2||i>=WORLD-2||k>=WORLD-2||s.seen[q]||!arena.contains(i+.5,k+.5))continue;
        const h=stand(i,y,k)?y:stand(i,y+1,k)&&getBlock(x,y+2,z)===AIR?y+1:
          stand(i,y-1,k)&&getBlock(i,y+1,k)===AIR?y-1:0;
        if(h){s.seen[q]=h;s.queue[s.n++]=q}
      }
    }
  }
  function location() {
    const people=[];
    actors((r,p)=>people.push(p));
    const distances=[];
    for(const p of survey.spots) {
      let d=Infinity;
      for(const r of people)d=Math.min(d,(p.x-r.x)**2+(p.z-r.z)**2);
      if(d>=36 && canLand(p.x,p.y,p.z)) distances.push({p,d});
    }
    distances.sort((a,b)=>b.d-a.d);
    const n=distances.filter(o=>o.d>=14*14).length;
    if(n<4 && survey.at<survey.n && survey.spots.length>=180) {
      // A crowded start ring: keep the best sites, then expand the frontier.
      survey.spots=distances.slice(0,10).map(o=>o.p);
      return null;
    }
    const take=n||Math.min(6,distances.length);
    return take?distances[Math.floor(Math.random()*take)].p:null;
  }
  function snapshot(now=performance.now()) {
    const b=box;
    return {tier,revision,verdict:BC.api.verdict?.snapshot(now),box:b && {x:b.x,y:b.y,z:b.z,hp:b.hp,phase:b.phase,
      from:b.from,span:b.span,until:b.at-now,ttl:b.expires?Math.max(0,b.expires-now):0}};
  }
  function receive(data,restore=false) {
    if(!data || !Number.isSafeInteger(data.revision) || !Number.isInteger(data.tier) ||
       data.tier<0 || data.tier>3 || (!restore && (data.revision<revision || data.tier<tier)))return;
    const b=data.box;
    if(b && (![b.x,b.y,b.z,b.hp].every(Number.isInteger) || b.x<1 || b.z<1 || b.x>=WORLD || b.z>=WORLD ||
      b.y<1 || b.y>=HEIGHT || b.hp<1 || b.hp>hpMax || !['incoming','ground','fall'].includes(b.phase) ||
      ![b.until,b.ttl,b.from,b.span].every(Number.isFinite) || b.span<=0 || b.span>warning || b.ttl>lifetime))return;
    const now=performance.now(),old=box;
    const lag=restore?0:Math.max(0,Math.min(200,(net.ping||0)/2));
    const same=tier===data.tier && old?.phase===b?.phase && old?.y===b?.y;
    tier=data.tier;revision=data.revision;
    box=b?{...b,at:same&&!restore?old.at:now+b.until-lag,
      expires:b.phase==='incoming'?0:now+b.ttl-lag}:null;
    bmSupply=box?.phase==='ground'?box:null;
    BC.api.verdict?.restore(data.verdict,restore);
    if(!restore && old && !box && data.broken) BC.emit('dropBreak',old);
  }
  function publish(broken=false) {
    revision++;
    pending=false;sentAt=performance.now();
    if(net.mode==='mqtt') {
      netMqttAuthority({t:'airdrop',data:{...snapshot(sentAt),broken}});
      roomNet.save?.dirty();
    }
  }
  function remove(broken) {
    const old=box;
    box=bmSupply=null;
    if(broken&&old)BC.emit('dropBreak',old);
    publish(broken);
  }
  function reset() {
    BC.api.rockets?.reset();
    tier=revision=localGrant=retiredGrant=retryAt=0;
    box=bmSupply=survey=pausedAt=null;pending=false;
    BC.emit('dropClear');
  }
  function localClear() {
    gun.rocketReady=gun.rocketLoaded=0;
    exoArmor(player,0);
    player.exoGrant=0;
    localGrant=0;
    if(!gun.slots.some(isRelic))return;
    combatReleaseGun(false);
    combatRollLifeSlots(true);
  }
  function clearActor(r) {
    if(!r)return;
    const bot=BC.api.bots.list.get(r.id);
    exoArmor(r,0);exoArmor(bot,0);exoArmor(r.drive?.body,0);
    if(r.gear||isRelic(r.weapon)) {
      delete r.rocketLoad;
      r.bag=null;r.roomGun=null;r.gear=null;r.slot=0;r.spinClock=null;r.spinStart=undefined;
      if(isRelic(r.weapon))r.weapon=BC.api.modes.activeDef.weapons?.[0]||'rifle';
      if(bot){bot.weapon=r.weapon;bot.ammo=WEAPON_BY_ID[bot.weapon].mag;bot.reloadUntil=0;bot.gear=null}
    }
  }
  function end() {
    reset();localClear();
    for(const r of net.authPlayers.values())clearActor(r);
    for(const r of BC.api.bots.list.values())clearActor(r);
  }
  function newRound() {
    combatReleaseGun(false);
    gun.ammo=WEAPONS.map(w=>w.mag);
    gun.slotsMode='';
    combatOnLoadoutChanged();
  }
  function restoreBag(r) {
    localGrant=r.gear?.stamp||0;
    gun.slot=r.bag.slot===1?1:0;
    gun.twinAmmo=r.bag.twinAmmo||0;
    gun.rocketReady=performance.now()+BC.clamp(r.bag.rocketWait||0,0,.8)*1000;
  }
  // Ammo is normally indexed by item. Two independent rolls can give the
  // same item, in which case the inactive slot needs its own reserve.
  function replaceSlot(b,slot,id) {
    const idx=WEAPONS.indexOf(WEAPON_BY_ID[id]),other=1-slot,duplicate=b.slots[0]===b.slots[1];
    if(b.slots[other]===id) {
      if(!duplicate || b.slot===other)b.twinAmmo=b.ammo[idx];
    } else {
      if(duplicate && b.slot===slot)b.ammo[b.index]=b.twinAmmo;
      b.twinAmmo=0;
    }
    b.slots[slot]=id;b.ammo[idx]=WEAPONS[idx].mag;b.slot=slot;
    return idx;
  }
  function grantLocal(msg) {
    if(!Number.isSafeInteger(msg.stamp) || msg.stamp<=retiredGrant)return;
    if(msg.weapon==='exo'){
      if(!alive||BC.flags.matchOver||combatIsLadderMode()||msg.id!==here()||
          (net.mode&&msg.life!==net.localLife)||msg.stamp<=(player.exoGrant||0))return;
      player.exoGrant=msg.stamp;
      exoArmor(player,exoMax(player),true);
      BC.emit('dropAward','exo');
      return;
    }
    if(!alive || BC.flags.matchOver || combatIsLadderMode() || msg.id!==here() ||
       (net.mode && msg.life!==net.localLife) || msg.stamp<=localGrant ||
       ![0,1].includes(msg.slot) || !isRelic(msg.weapon))return;
    combatEnsureLifeSlots();
    const slot=msg.slot,id=msg.weapon;
    if(gun.slots.length!==2)return;
    localGrant=msg.stamp;
    combatReleaseGun(false);
    const idx=replaceSlot(gun,slot,id);
    if(msg.pair)gun.slots=msg.pair.slice();
    const sameModel=gun.index===idx;
    selectWeapon(idx,true,slot);
    // replaceSlot has already moved the active slot. selectWeapon can reuse
    // the model, but the host still needs to know which tube will fire.
    if(sameModel && net.mode==='mqtt')netSend(combatNetState());
    updateCombatHud();
    BC.emit('dropAward',id);
  }
  // A restore must agree with the life lottery or an awarded replacement.
  function bagAllowed(r,bag) {
    if (!r || !bag || r.life!==bag.life || r.hp<=0 || r.queued) return false;
    if(!r.gear) {
      if(net.matchMode==='gungame')return !bag.slots.length && WEAPONS[bag.index]?.id===rules.rung(r.kills);
      const pair=roomKit(r);
      return !!pair && bag.slots.length===2 && pair[0]===bag.slots[0] && pair[1]===bag.slots[1] &&
        pair[bag.slot]===WEAPONS[bag.index]?.id;
    }
    return bag.slots.length===2 && r.gear.pair.every((id,i)=>id===bag.slots[i]) &&
      bag.slots[bag.slot]===WEAPONS[bag.index]?.id && bag.grant===r.gear.stamp;
  }
  function award(r) {
    if (!net.mode && BC.flags.solo31 && r.id === here()) return;
    const roll=Math.random();
    const bot=BC.api.bots.list.get(r.id), own=r.id===here();
    if(roll>=.8){
      const grant={id:r.id,life:r.life,weapon:'exo',stamp:tier};
      if(net.mode){
        netMqttAdvanceHealth(r);
        exoArmor(r,exoMax(r),true);r.exoGrant=tier;
      }
      if(bot)exoArmor(bot,EXO.armor,true);
      else if(own)grantLocal(grant);
      else if(net.mode){
        if(r.drive){
          const d=r.drive;
          exoArmor(d.body,r.armor,true);
          d.hash=roomMotionHash(d.body,d.motion);d.syncAt=-Infinity;
          roomDriveSync(r);
        }
        netMqttAuthority({t:'relic',...grant},r.id);
      }
      if(net.mode){netMqttQueueState(r);netMqttRoster();roomNet.save?.dirty()}
      return;
    }
    const weapon=roll<.3?'tianfa':roll<.6?'jufeng':'rpg';
    const pair=(net.mode&&!bot ? roomKit(r) : own ? gun.slots : r.gear?.pair || []).slice();
    let slot=own?gun.slot:r.slot===1?1:0;
    if(bot)slot=0;
    const equipped=own?WEAPONS[gun.index].id:r.weapon;
    if(!bot && pair[slot]!==equipped && pair.includes(equipped))slot=pair.indexOf(equipped);
    if(isRelic(pair[slot]) && !isRelic(pair[1-slot]))slot=1-slot;
    if(pair.length!==2){
      pair[1-slot]=combatModeAllowedFirearms().find(id=>id!==r.weapon)||'rifle';
    }
    pair[slot]=weapon;
    const grant={id:r.id,life:r.life,slot,weapon,stamp:tier,pair};
    if(net.mode) {
      r.gear={pair,stamp:tier};
      r.slot=slot;r.weapon=weapon;r.reload=-1;r.firing=r.aim=0;
      if(r.roomGun) {
        r.roomGun.reload=null;r.roomGun.equipped=weapon;
        r.roomGun.key=weapon+':'+slot;
        r.roomGun.ammo.set(weapon+':'+slot,WEAPON_BY_ID[weapon].mag);
      }
      r.bag=null;
    }
    if(bot) {
      bot.gear={pair,stamp:tier};bot.weapon=weapon;bot.ammo=WEAPON_BY_ID[weapon].mag;
      bot.cool=.18;bot.reloadUntil=bot.burstLeft=0;bot.spinStart=undefined;
    } else if(own)grantLocal(grant);
    else netMqttAuthority({t:'relic',...grant},r.id);
    if(net.mode){netMqttQueueState(r);netMqttRoster();roomNet.save?.dirty()}
  }
  function damage(amount,id,life) {
    if(!master() || !bmSupply || box!==bmSupply || BC.flags.matchOver || !(amount>0))return;
    box.hp=Math.max(0,box.hp-Math.round(amount));
    if(box.hp){pending=true;return}
    const r=person(id);
    remove(true);
    if(living(r) && (life===undefined || life===r.life))award(r);
  }
  function ray(o,d,max) {
    const b=bmSupply;
    if(!b)return null;
    const dist=rayBox(o.x,o.y,o.z,d.x,d.y,d.z,b.x-1,b.y,b.z-1,b.x+1,b.y+2,b.z+1);
    return dist>=0&&dist<=max?{x:b.x,y:b.y,z:b.z,dist,crate:b,nx:0,ny:0,nz:0}:null;
  }
  function hitActor(a,target,n,point,token,confirmed,charged=false,weapon='tianfa',explosive=false,area) {
    if(net.mode) {
      netMqttDamage(a,target,n,weapon,false,token+':'+target.id,{...point,id:token,verdict:charged,explosive,area});
    } else if(target.id===here()) {
      const taken=applyDamage(n,a.name,false,a.id,{weapon,pos:point,killerPos:a,
        authoritative:charged||explosive||weapon==='rpg',verdict:charged,explosive});
      if(taken&&!alive)a.kills++;
    } else {
      const before=target.hp,armor=target.armor||0;
      window.botTakeHit(target.id,n,false,weapon,a.id===here()?null:a,explosive);
      if(a.id===here() && (before>target.hp || armor>(target.armor||0))) {
        BC.emit('playerHit',{targetId:target.id,byId:net.id,generation:net.generation,life:target.life,
          authoritative:true,weapon,damage:n,health:target.hp,shotId:token});
        if(!confirmed) {
          flashHitmarker(false);
          if(target.hp>0)BC.api.combatFx?.hitFeedback?.(false,target.name);
        }
        return true;
      }
    }
    return confirmed;
  }
  function impact(r,w,hit,at,point,targets,charged=false,sample=getBlock,top) {
    if(hit.crate && !charged) {
      if(hit.crate===bmSupply && !w.relic && (at===undefined || at>=box.at))
        damage(w.damage,r?.id||here(),r?.life);
      return true;
    }
    if(w.id!=='tianfa' || !master() || !point)return false;
    const a=r||person(here());
    // The voxel address is for map edits only. The explosion belongs at the
    // precise contact on its face, including when the surface is protected.
    const token='sun:'+a.id+':'+net.generation+':'+(net.hostTerm||0)+':'+(++net.eventSeq);
    if (net.mode) netMqttAuthority({t:'sunburst',point,charged,uid:token,owner:a.id,face:blastFace(hit)});
    else BC.emit('sunburst',point,charged);
    const type=sample(hit.x,hit.y,hit.z);
    const pos=[point.x,point.y,point.z],from=blastOrigin(point,hit);
    // Verdict can lock through the single struck voxel. A second obstacle
    // still blocks the burst. Ordinary rounds use the original, intact wall.
    const cover=charged&&!hit.crate ?
      (x,y,z)=>x===hit.x&&y===hit.y&&z===hit.z?AIR:sample(x,y,z) : sample;
    const victims=[],trace=net.mode?{}:null;
    function splash(target,p) {
      const own=target.id===here();
      if(!enemy(a.id,target.id) || target.shieldUntil>performance.now() || (own&&spawnShieldActive()))return;
      const body=own&&!targets?player:p;
      const height=body.form===1?1:combatBodyHeight(body);
      // Keep Tianfa's three-block centre-line radius and round only once.
      const n=BC_THROW.blastDamage(w,w.splash*(charged?w.mag:1),pos,p,height,blastClear,0,from,cover,trace);
      if(n)victims.push([target,n,trace && {p,height,form:body.form,visible:trace.visible,top}]);
    }
    if(targets) {
      // Use exactly the validated life, team and position seen by this shot,
      // not the actor's newer position when the packet reaches the host.
      for(const {target,p} of targets)if(!(p.flags&2048) && living(target))splash(target,p);
    } else actors(splash);
    let confirmed=false;
    for(const [target,n,area] of victims)confirmed=hitActor(a,target,n,point,token,confirmed,charged,'tianfa',true,area);
    if(!hit.crate && type===getBlock(hit.x,hit.y,hit.z) && voxelCanBreak(hit.x,hit.y,hit.z,type)) {
      if(net.mode)netMqttAuthority(netMqttCommitCell({x:hit.x,y:hit.y,z:hit.z,b:AIR}));
      else damageVoxelFromShot(hit,w.id,w.voxelDamage);
    }
    return true;
  }
  function throwable(zone,now) {
    if(!bmSupply || !master() || (zone.kind!=='frag'&&zone.kind!=='fire'))return;
    const spec=BC_THROW.items[zone.kind],[x,y,z]=zone.pos,b=bmSupply;
    const px=BC.clamp(x,b.x-1,b.x+1),py=BC.clamp(y,b.y,b.y+2),pz=BC.clamp(z,b.z-1,b.z+1);
    const d=Math.hypot(px-x,py-y,pz-z);
    if(d>=spec.radius || (zone.hitBoxAt||0)>now)return;
    if(d>.04 && raycastVoxel(d-.025,{x,y,z},{x:(px-x)/d,y:(py-y)/d,z:(pz-z)/d}))return;
    zone.hitBoxAt=now+500;
    damage(zone.kind==='fire'?spec.power:Math.max(1,spec.power*(1-d/spec.radius)),zone.owner,zone.life);
  }
  function crush(b) {
    actors((r,p)=>{
      const radius=1+((r.id===here()?player.form:r.form)===1 ? .5 : PW);
      if(Math.abs(p.x-b.x)>=radius || Math.abs(p.z-b.z)>=radius ||
         p.y>=b.y+2 || p.y+combatBodyHeight(r)<=b.y)return;
      if(net.mode) {
        const proof=roomCombat.crushProof(r,b,radius,combatBodyHeight(r),tier,revision);
        const death=netMqttDeath(r,null,'airdrop',false,'drop:'+tier+':'+revision,proof);
        if (death) netMqttAuthority(death);
      } else if(r.id===here())die('空投箱','',{weapon:'airdrop',environment:true});
      else BC.api.bots.crush(r);
    });
  }
  function support(b) {
    for(let y=b.y-1;y>=0;y--)for(let x=b.x-1;x<=b.x;x++)for(let z=b.z-1;z<=b.z;z++){
      const type=getBlock(x,y,z);
      if(type!==AIR&&type!==WATER)return y+1;
    }
    return 1;
  }
  function start(p,now) {
    box={...p,phase:'incoming',hp:hpMax,from:36,span:warning,at:now+warning,expires:0};
    bmSupply=null;survey=null;publish();
  }
  function tick(dt,now,playing) {
    if(!master() || BC.flags.worldBusy || net.configPending || BC.flags.matchOver)return;
    if(!net.mode && !playing && alive) {
      pausedAt??=now;return;
    }
    if(pausedAt!==null) {
      if(box){box.at+=now-pausedAt;if(box.expires)box.expires+=now-pausedAt}
      pausedAt=null;
    }
    const modes=BC.api.modes,def=modes.activeDef;
    if(def.ladder || MODES_winnerId!=null)return;
    const interval=10*(modes.multiplier||1);
    const lead=Math.max(MODES_scores.red,MODES_scores.blue), next=(tier+1)*interval;
    if(!enabled()) {
      if(box)remove(false);
      if(lead>=next){tier=def.endless?Math.floor(lead/interval):Math.min(3,Math.floor(lead/interval));publish()}
      survey=null;return;
    }
    if(lead>=next-1 && next<def.scoreToWin && now>=retryAt) {
      if(!survey)surveyStart();
      surveyStep();
      if(lead>=next && (survey.spots.length>=180||survey.at===survey.n)) {
        const p=location();
        if(p){tier++;start(p,now)}
        else if(survey.at===survey.n){survey=null;retryAt=now+500}
      }
    }
    const b=box;
    if(!b)return;
    if(b.expires && now>=b.expires){remove(false);return}
    if(b.phase!=='ground' && now>=b.at) {
      b.phase='ground';b.at=now;b.expires||=now+lifetime;
      bmSupply=b;crush(b);publish();
    }
    if(b.phase==='ground') {
      const y=support(b);
      if(y<b.y){
        b.from=b.y-y;b.y=y;b.span=1000*Math.sqrt(b.from/14);
        b.phase='fall';b.at=now+b.span;bmSupply=null;publish();
      }
    }
    if(pending && now-sentAt>=90)publish();
  }
  BC.api.airdrop={snapshot,receive,reset,end,newRound,enabled,clearActor,localClear,grantLocal,restoreBag,bagAllowed,
    master,here,person,pos,living,actors,enemy,hitActor,
    ray,impact,throwable,canLand,get box(){return box},get tier(){return tier},get revision(){return revision},
    get grant(){return localGrant},get clock(){return pausedAt??performance.now()}};
  BC.on('frame',tick,-50);
  BC.on('death',localClear);
  BC.on('teamChanged',id=>{
    clearActor(net.authPlayers.get(id));
    if(id!==net.id)return;
    // Team switches clear gear but keep the seat's life number. A replay
    // of an earlier drop must not equip it again on the new team.
    retiredGrant=Math.max(retiredGrant,localGrant,player.exoGrant||0);
    localClear();
  });
})();
