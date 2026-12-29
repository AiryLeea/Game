'use strict';
const {run,pair,wait,linked,boot,stats,out,release}=require('./online.cjs');
const path=require('node:path');
const A=require('node:assert/strict');
const old=release.build.endsWith('-91');
const both=(ps,fn,...args)=>Promise.all(ps.map(p=>fn(p,...args)));
async function setField(h,g){
  const spot=await h.evaluate(()=>{
    // Flat, unmodified generated grass with two layers below it and a clear firing lane.
    for(let x=25;x<WORLD-12;x++)for(let z=15;z<WORLD-10;z++){
      const y=terrainHeight(x,z)+1;
      if(getBlock(x,y-1,z)!==GRASS||getBlock(x,y,z)!==AIR)continue;
      let good=true;
      for(let dx=-13;dx<=3&&good;dx++)for(let dz=-1;dz<=3&&good;dz++){
        const xx=x+dx,zz=z+dz;
        if(!VOXEL_GROUND.has(getBlock(xx,y-1,zz))||!voxelCanBreak(xx,y-1,zz,getBlock(xx,y-1,zz))||
          !getBlock(xx,y-2,zz)||getBlock(xx,y,zz)||getBlock(xx,y+1,zz)||getBlock(xx,y+2,zz))good=false;
      }
      if(good)return [x+.5,y,z+.5];
    }
  });
  A.ok(spot,'open lane');
  await both([h,g],p=>p.evaluate(s=>{window.spot=s},spot));
  return spot;
}
async function place(h,g,owner,guest){
  await h.evaluate(([a,b])=>{
    if(roomNet.control.members.size!==2||net.id!==net.hostId)throw Error('room size/authority');
    const [me,other]=[net.authPlayers.get(net.id),[...net.authPlayers.values()].find(r=>!netIsBotId(r.id)&&r.id!==net.id)];
    player.pos.set(...a);resetPlayerMotion();player.onGround=true;
    Object.assign(me,{x:a[0],y:a[1],z:a[2],positionAt:performance.now()});
    Object.assign(other,{x:b[0],y:b[1],z:b[2],onGround:1,positionAt:performance.now()});
    roomSpawnDrive(other,false);roomDriveSync(other);netMqttRoster();
  },[owner,guest]);
  await Promise.all([h,g].map((p,i)=>wait(p,s=>player.pos.distanceTo(new THREE.Vector3(...s))<.1&&!!roomPlayback&&alive&&BC.flags.playing,i?guest:owner)));
}
async function award(h,who,roll){
  await wait(h,()=>!roomNet.control.paused&&BC.api.airdrop.master());
  await h.evaluate(({who,roll})=>{
    const drop=BC.api.airdrop;
    const r=who==='host'?net.authPlayers.get(net.id):[...net.authPlayers.values()].find(r=>r.id!==net.id&&!netIsBotId(r.id));
    const tier=drop.tier+1;
    if(tier>3)throw Error('out of drops');
    const [x,y,z]=spot;
    drop.receive({tier,revision:drop.snapshot().revision+1,box:{phase:'ground',hp:1,from:0,span:5000,until:0,ttl:60000,x:Math.floor(x),y,z:Math.floor(z+8)}});
    const before=Math.random;
    try{Math.random=()=>roll;drop.impact(r,WEAPON_BY_ID.rifle,{crate:drop.box})}
    finally{Math.random=before}
    if(drop.box)throw Error('award failed');
  },{who,roll});
}
const ready=p=>wait(p,()=>!roomNet.control.paused&&BC.flags.playing&&alive&&!combatActionBlocked()&&currentWeapon().id==='rpg'&&gun.ammo[gun.index]===1&&!gun.cooldown&&!gun.reloading);
const report=p=>p.evaluate(()=>({
  shots:proof.shots.length,flight:proof.flight,impacts:proof.bursts.map(pt=>pt.map(v=>+v.toFixed(3))),
  hits:proof.hits.map(h=>[h.kind,h.n,h.hp,h.armor,h.own]),deaths:new Set(proof.kills).size,
  packets:proof.edits.length,changes:proof.cells.map(c=>c.join()).sort(),
  remaining:proof.edits.flat().filter(([x,y,z])=>getBlock(x,y,z)!==AIR).length,
  life:net.localLife,hp:health,armor:player.armor,kills,deathsLocal:deaths,active:BC.api.rockets.flights.size,
  clear:!net.pendingEdits.size,terrain:roomNet.save.cursor().digest
}));
async function shoot(ps,p,point,expected,edit=true){
  await ready(p);
  await p.evaluate(pt=>triggerAt(pt),point);
  await both(ps,q=>wait(q,([n,edit])=>proof.bursts.length>=n&&(!edit||proof.cells.length>=n*9)&&!net.pendingEdits.size,[expected,edit],11000));
  const rows=await both(ps,report);
  console.log('impact',JSON.stringify(rows.map(r=>({...r,changes:r.changes.length}))));
  for(const r of rows){
    A.equal(r.impacts.length,expected);A.equal(r.shots,expected);A.equal(r.active,0);A.equal(r.remaining,0);
    A.equal(r.changes.length,new Set(r.changes).size);
    A.deepEqual(r.impacts,rows[0].impacts);A.deepEqual(r.changes,rows[0].changes);A.equal(r.terrain,rows[0].terrain);
  }
  return rows;
}
// Delay the existing reliable wire itself. Repeat a real datagram, never
// manufacture an outcome or deliver it through a local game callback.
async function impair(sender,delay,duplicate){
  await sender.evaluate(({delay,duplicate})=>{
    const dc=[...roomNet.links.values()].find(l=>l.open).dc;
    const send=dc.send.bind(dc);
    window.traffic={copies:0,lag:0,pending:0};
    dc.send=function(data){
      const copy=typeof data==='string' && (/^\["(?:shot|rocketEnd|hit)"/.test(data)||
        /^\{"t":"shot"/.test(data)||data.startsWith('{"t":"authority"')&&/"t":"(?:edits|died|hit|rocketEnd|shot)"/.test(data));
      const sent=performance.now();
      const dispatch=()=>{
        if(dc.readyState!=='open')return;
        send(data);
        if(copy){
          traffic.lag=Math.max(traffic.lag,performance.now()-sent);
          if(duplicate){send(data);traffic.copies++}
        }
      };
      if(!delay){dispatch();return}
      traffic.pending++;
      setTimeout(()=>{traffic.pending--;dispatch()},delay);
    };
    window.unshape=()=>{dc.send=send};
  },{delay,duplicate});
}
async function snapshot(p,n){
  await p.screenshot({path:path.join(out,n+'.png')});
}
async function trial(browser){
  const [h,g]=await pair(browser),ps=[h,g];
  const [x,y,z]=await setField(h,g);
  console.log('lane',x,y,z);
  await place(h,g,[x-12,y,z],[x,y,z]);
  await award(h,'host',.7);await award(h,'guest',.93);
  await wait(g,()=>player.armor===100);
  await wait(h,()=>[...net.authPlayers.values()].every(r=>!(r.shieldUntil>performance.now())));
  const first=await shoot(ps,h,[x,y+1,z],1);
  A.equal(first[0].hits.length,1);A.equal(first[1].hits.length,1);
  A.equal(first[1].hp,old?30:0);A.equal(first[1].armor,old?20:0);
  A.equal(first[0].changes.length,9);
  if(old)return;
  A.equal(first[0].kills,1);A.ok(first[0].flight>0);
  A.deepEqual(first[0].hits.map(hit=>hit[1]),[270]);
  await snapshot(h,'desktop');
  await wait(g,()=>net.localLife===2&&alive&&!!roomPrediction&&!combatActionBlocked());
  await place(h,g,[x-12,y,z],[x-4,y,z]);
  await award(h,'guest',.72);
  await ready(g);
  await wait(h,()=>[...net.authPlayers.values()].find(r=>r.id!==net.id).weapon==='rpg');
  await snapshot(g,'mobile');
  await impair(g,125,true);await impair(h,0,true);
  const floor=await shoot(ps,g,[x-6,y-.01,z],2);
  for(const row of floor){
    A.equal(row.hits.length,1);A.equal(row.changes.length,18);A.equal(row.hp,150);
    A.ok(Math.abs(row.impacts[1][1]-y)<.01);
  }
  const traffic=await both(ps,p=>p.evaluate(()=>{unshape();return traffic}));
  await wait(g,()=>!traffic.pending);
  console.log('real data channel copies',traffic);
  A.ok(traffic[0].copies>=3&&traffic[1].copies>=1&&traffic[1].lag>=120);
  await ready(g);
  await h.evaluate(([x,y,z])=>{
    BC.api.bots.setRoomOption('roomTarget',4);
    const bots=[...BC.api.bots.list.values()];
    if(bots.length!==2)throw Error('bots');
    // Hold two actual bots stationary in the splash area. Damage, deaths,
    // weapon logic, network ownership, map and collision are all live.
    const pin=()=>bots.forEach((b,i)=>{
      if(!b.hp)return;
      Object.assign(b,{x:x-12,z:z+1.25+i*1.7,y,cool:1000,thinkAt:1e9,throwAt:1e9,jumpAt:1e9,vy:0,
        grounded:true,onGround:true,plan:null,target:null,goal:null,form:0,prone:0});
      Object.assign(net.authPlayers.get(b.id),{x:b.x,y,z:b.z});
    });
    pin();
    const off=BC.on('frame',pin,2);
    window.releaseBots=()=>{off();BC.api.bots.setRoomOption('roomTarget',0)};
  },[x,y,z]);
  await wait(h,()=>[...net.authPlayers.values()].every(r=>!(r.shieldUntil>performance.now())));
  await wait(g,()=>net.authPlayers.size===4);
  await impair(h,0,true);
  const crowd=await shoot(ps,g,[x-12,y+1,z],3);
  for(const r of crowd){
    A.equal(r.hits.length,4);
    A.deepEqual(r.hits.slice(-3).map(hit=>hit[1]),[270,225,131]);
    A.equal(r.hits.filter(hit=>hit[1]===270).length,2);
    A.equal(r.hits.filter(hit=>hit[1]<270&&hit[1]>0).length,2);
    A.equal(r.changes.length,27);A.equal(r.deaths,r.hits.filter(hit=>hit[2]===0).length);
  }
  A.equal(crowd[0].hp,0);A.equal(crowd[1].kills,crowd[1].deaths-1);
  A.deepEqual(crowd[0].hits.map(hit=>hit.slice(0,4)),crowd[1].hits.map(hit=>hit.slice(0,4)));
  await h.evaluate(()=>{unshape();releaseBots()});
  await wait(h,()=>net.localLife===2&&alive&&!combatActionBlocked());
  const before=await g.evaluate(()=>({life:net.localLife,kills,room:net.room,me:net.id,map:roomNet.save.cursor().digest,slots:gun.slots,
    cells:proof.cells}));
  await g.reload({waitUntil:'domcontentloaded',timeout:45000});
  await boot(g,true);
  await linked(h,g);
  await wait(g,v=>net.localLife===v.life&&net.id===v.me&&net.room===v.room&&kills===v.kills&&
    v.cells.every(c=>getBlock(...c)===AIR)&&roomNet.save.cursor().digest===v.map&&gun.slots.join()===v.slots.join(),before);
  console.log('refresh: same room, seat, life, kills, equipment and',before.cells.length,'cells');
  await ready(g);
  await place(h,g,[x-12,y-1,z],[x-4,y,z]);
  await handoff(h,g);
  await linked(g,h);
  A.ok(await h.evaluate(()=>netOwnerId()===net.id&&net.id!==net.hostId));
  A.ok(await g.evaluate(v=>net.hostTerm>1&&netOwnerId()!==net.id&&kills===v.kills&&
    v.cells.every(c=>getBlock(...c)===AIR)&&roomNet.save.cursor().digest===v.map&&gun.slots.join()===v.slots.join(),before));
  console.log('handoff: mobile authority, original owner retained');
  await both(ps,p=>p.evaluate(()=>{proof.shots=[];proof.bursts=[];proof.edits=[];proof.hits=[];proof.kills=[];proof.cells=[]}));
  await place(g,h,[x-4,y,z],[x+2,y,z+2]);
  const second=await shoot(ps,g,[x-9,y-.01,z],1);
  A.equal(second[0].changes.length,9);
  await both(ps,stats);
}
async function handoff(h,g,aim){
  await wait(h,()=>roomNet.control.order.some(id=>roomNet.links.get(id)?.open)&&!mqtt.historyJobs.size&&
    !net.pendingEdits.size&&!roomNet.control.paused&&roomNet.control.voting.box.valid);
  const term=await h.evaluate(point=>{
    if(point)triggerAt(point);
    // Use the game's real readiness handshake, vote and takeover. Only
    // the background-tab signal is emulated; never change OS focus.
    Object.defineProperty(document,'hidden',{configurable:true,value:true});
    roomNet.control.prepareExit();
    return net.hostTerm;
  },aim);
  try{
    await wait(g,t=>net.hostTerm>t&&net.hostId===net.id&&roomNet.role==='host'&&net.authorityReady&&!roomNet.control.paused,term,18000);
  }finally{await h.evaluate(()=>{delete document.hidden})}
}
module.exports={trial,place,award,setField,ready,report,shoot,both,handoff,impair};
if(require.main===module)run(trial).catch(e=>{console.error(e.stack?.slice(0,700));process.exitCode=1});
