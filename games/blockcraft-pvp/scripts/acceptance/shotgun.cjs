'use strict';
const A=require('node:assert/strict');
const {run,pair,wait,stats}=require('./online.cjs');
const {place,setField,award,both}=require('./arena.cjs');

run(async browser=>{
  const ps=await pair(browser,'ashen'),[host,guest]=ps;
  const [x,y,z]=await setField(host,guest);
  await both(ps,p=>wait(p,()=>BC.api.balance.snapshot.revision>=4&&MAX_HEALTH===200));
  await both(ps,p=>p.evaluate(()=>{
    window.pelletLog=[];
    BC.on('netPacket',m=>{
      if(m.t==='hit'&&m.weapon==='shotgun')pelletLog.push([m.dmg,m.head,m.health,m.armor??0,m.eventId]);
    });
  }));
  await host.evaluate(()=>{
    const spread=roomShotSpread;
    roomShotSpread=(gun,w,at,ads,pose)=>{
      const width=spread(gun,w,at,ads,pose);
      if(w.id==='shotgun'&&gun!==roomLocalGun)window.auditShot={speed:pose.speed,width};
      return width;
    };
  });
  // Assign a legal two-gun loadout; use actual drops, inputs, prediction,
  // host raycasts, damage messages, respawn protection and scoreboard.
  for(const [i,distance,height,armor,moving] of [
    [0,5,1.68,100],[1,5,1.68,100],[0,6,1.12,0],[1,6,1.62,0],
    [0,3,1.68,0,true],[1,3,1.68,0,true],[1,10,1.12,0]
  ]){
    const shooter=ps[i],target=ps[1-i];
    await both(ps,p=>wait(p,()=>BC.flags.playing&&alive&&health===200&&net.authorityReady&&
      !combatActionBlocked()&&roomReady()&&(net.id===net.hostId||!!roomPrediction)));
    await place(host,guest,[x-distance,y,z],[x,y,z]);
    await shooter.evaluate(()=>{
      gun.slots=['rifle','shotgun'];gun.slotsMode='ffa';
      selectWeapon(WEAPONS.indexOf(WEAPON_BY_ID.shotgun),true,1);
      netSend(combatNetState());
    });
    if(armor)await award(host,i?'host':'guest',.95);
    await wait(target,n=>player.armor===n&&!spawnShieldActive(),armor);
    await wait(host,i=>net.authPlayers.size===2&&[...net.authPlayers.values()].every(r=>
      !(r.shieldUntil>performance.now())&&r.hp===200&&((r.id===net.id)===!i?r.weapon==='shotgun':true)),i);
    // place() creates a new input stream even if the coordinates are the
    // same. Both players must see the new spawn before judging a shot.
    const stream=await host.evaluate(()=>[...net.authPlayers.values()].find(r=>r.id!==net.id).drive.stream);
    await wait(shooter,({pt,stream})=>{
      const r=[...net.players.values()][0];
      const poses=roomPlayback?.b.poses,self=poses?.get(net.id),other=poses?.get(r?.id);
      if(!self||!other||self.dead||other.dead||self.life!==net.localLife||(other.flags&2048)||
          (net.id===net.hostId?other:self).stream!==stream)return false;
      return roomReady()&&!gun.cooldown&&!gun.reloading&&player.onGround&&r?.group.visible&&
        r.group.position.distanceTo(new THREE.Vector3(...pt))<.02&&!spawnShieldPeerActive(r)&&combatPeerEligible(r,performance.now());
    },{pt:[i?x-distance:x,y,z],stream});
    const before=await both(ps,p=>p.evaluate(()=>{pelletLog.length=0;window.auditShot=null;return {kills,deaths}}));
    const shot=await shooter.evaluate(async({pt,moving})=>{
      const n=gun.ammo[gun.index],start=player.pos.clone();
      if(moving){
        player.yaw=Math.atan2(player.pos.x-pt[0],player.pos.z-pt[2]);
        const key=player.pos.x<pt[0]?'KeyD':'KeyA';
        keys[key]=true;
        try{
          for(let frame=0;frame<20&&player.pos.distanceTo(start)<.3;frame++)
            await new Promise(requestAnimationFrame);
        }finally{keys[key]=false}
      }
      triggerAt(pt);
      return {gun:[currentWeapon().id,n-gun.ammo[gun.index],gun.cooldown],width:gun.lastSpread,travel:player.pos.distanceTo(start)};
    },{pt:[i?x-distance:x,y+height,z],moving});
    A.deepEqual(shot.gun,['shotgun',1,.8]);
    const lethal=distance<=6;
    await both(ps,p=>wait(p,kill=>pelletLog.length>0&&(!kill||pelletLog.at(-1)[2]===0),lethal,6000));
    await both(ps,p=>p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())))));
    const results=await both(ps,p=>p.evaluate(()=>({hits:pelletLog,hp:health,armor:player.armor,kills,deaths})));
    const {hits}=results[i],victim=results[1-i];
    const decision=await host.evaluate(()=>auditShot);
    A.ok(Math.abs(decision.width-shot.width)<1e-6);
    if(moving)A.ok(shot.travel>=.3&&decision.speed>1&&decision.width>.048);
    A.deepEqual(hits,victim.hits);
    A.equal(new Set(hits.map(h=>h[4])).size,hits.length);
    A.ok(hits.length>0&&hits.length<=9);
    const damage=hits.reduce((n,h)=>n+h[0],0);
    A.equal(victim.hp,Math.max(0,200+armor-damage));
    A.equal(victim.armor,0);
    A.equal(victim.deaths-before[1-i].deaths,+lethal);
    A.equal(results[i].kills-before[i].kills,+lethal);
    if(armor)A.deepEqual(hits.map(h=>h[0]),[52,52,52,52,52,52]);
    if(height===1.62)A.deepEqual(hits[0].slice(0,2),[52,true]);
    if(distance===6&&height===1.12)A.deepEqual(hits.map(h=>h[0]),Array(8).fill(26));
    if(!lethal)A.ok(hits.every(([n,head])=>n<(head?52:26))&&victim.hp>0);
    console.log(i?'touch':'PC',{distance,height,armor,damage,hp:victim.hp,pellets:hits.length,speed:decision.speed});
  }
  await both(ps,stats);
}).catch(e=>{console.error(e.stack.slice(0,650));process.exitCode=1});
