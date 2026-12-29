/* 破军. One flight per shot, with host-only collision and damage.
   World and avatar positions are sampled at contact, never at launch. */
'use strict';
(function(){
  const w=WEAPON_BY_ID.rpg,drop=BC.api.airdrop;
  const flights=new Map(),ended=new Map();
  const vector=v=>Array.isArray(v)&&v.length===3&&v.every(n=>Number.isFinite(n)&&Math.abs(n)<1024);
  const xyz=p=>[p.x,p.y,p.z];
  const active=()=>BC.api.modes.active!=='gungame' && !BC.flags.matchOver;
  const now=()=>performance.now();
  const start=new THREE.Vector3();
  let serial=0,paused=null;
  function reset(){
    flights.clear();ended.clear();paused=null;
    BC.emit('rocketsClear');
  }
  function retire(uid,at){
    flights.delete(uid);
    ended.set(uid,at);
    while(ended.size>128)ended.delete(ended.keys().next().value);
  }
  function valid(m){
    return !!m && netToken(m.uid) && netValidId(m.owner) && Number.isSafeInteger(m.life) && m.life>0 &&
      vector(m.from) && vector(m.dir) && Math.abs(Math.hypot(...m.dir)-1)<.002 &&
      Number.isFinite(m.distance) && m.distance>=0 && m.distance<=w.range;
  }
  function add(m,confirmed,at){
    if(!active() || !valid(m) || ended.has(m.uid))return false;
    const old=flights.get(m.uid);
    if(old && (old.owner!==m.owner || old.life!==m.life || !confirmed))return false;
    if(old?.confirmed && old.checked>=m.distance)return true;
    if(!old && flights.size>=64)return false;
    const f=old||{uid:m.uid,owner:m.owner,life:m.life,p:new THREE.Vector3(),born:at};
    f.from=new THREE.Vector3(...m.from);
    f.dir=new THREE.Vector3(...m.dir).normalize();
    f.confirmed=confirmed;f.at=at;
    f.checked=m.distance;
    f.distance=Math.max(m.distance,old?.distance||0);
    f.p.copy(f.from).addScaledVector(f.dir,f.distance);
    // An acknowledgement can arrive after the predicted flight hit a wall.
    // Recheck the corrected line before showing its advanced position.
    f.hidden=f.distance>=w.range || (f.distance>m.distance && !!raycastVoxel(f.distance,f.from,f.dir));
    flights.set(f.uid,f);
    return true;
  }
  function launch(owner,uid,from,dir){
    if(!drop.master() || !owner || !active() || flights.has(uid) || ended.has(uid))return null;
    const m={uid,owner:owner.id,life:owner.life,from:xyz(from),dir:xyz(dir),distance:0};
    return add(m,true,now())?m:null;
  }
  function local(from,dir) {
    return launch(drop.person(drop.here()),'local:rpg:'+(++serial),from,dir);
  }
  function predict(uid,from,dir) {
    if(net.mode!=='mqtt' || net.id===net.hostId)return;
    add({uid,owner:net.id,life:net.localLife,from:xyz(from),dir:xyz(dir),distance:0},false,now());
  }
  function receive(m){
    if(!active() || !m || !netToken(m.uid) || ended.has(m.uid))return;
    if(m.t==='rocketEnd'){
      if(!vector(m.point))return;
      retire(m.uid,now());
      if(m.burst)BC.emit('rocketBurst',m.point);
    }else add(m,true,now());
  }
  function snapshot(){
    const at=now(),live=[],done=[];
    for(const f of flights.values())if(f.confirmed)live.push({uid:f.uid,owner:f.owner,life:f.life,
      from:xyz(f.from),dir:xyz(f.dir),distance:f.checked});
    for(const [id,t] of ended)if(at-t<4000)done.push(id);
    if(live.length || done.length)return {live,done};
  }
  function restore(data,full=false){
    if(full)reset();
    if(!data || !Array.isArray(data.live) || !Array.isArray(data.done) ||
        data.live.length>64 || data.done.length>128)return;
    const at=now();
    for(const uid of data.done)if(netToken(uid)&&!ended.has(uid))retire(uid,at);
    for(const m of data.live)add(m,true,at);
  }
  function sync(id){
    const data=snapshot();
    if(data)netMqttAuthority({t:'rocketSync',data},id);
  }
  function targetInfo(target,at){
    const own=target.id===drop.here();
    if((target.shieldUntil||0)>at || own && spawnShieldActive())return null;
    const b=own?player:target;
    return {height:b.form===1?1:combatBodyHeight(b),form:b.form};
  }
  function finish(f,at,owner,direct,block) {
    if(ended.has(f.uid))return;
    const contact=!!(direct||block),point=f.p,pos=xyz(point),damage=[];
    let cells=[];
    if(contact) {
      // Direct damage replaces splash. Reduce only collateral damage when
      // firing at one's own feet; even a point-blank hit always detonates.
      const trace=net.mode?{}:null;
      if(direct)damage.push([direct,w.damage,trace && {...targetInfo(direct,at),p:drop.pos(direct),visible:0,travel:f.distance}]);
      const power=w.splash*(w.closeScale+(1-w.closeScale)*Math.min(1,f.distance/w.closeRange));
      const from=blastOrigin(point,block,f.dir);
      drop.actors((r,p)=>{
        if(r.id===direct?.id || !drop.enemy(f.owner,r.id))return;
        const info=targetInfo(r,at);
        if(!info)return;
        const n=BC_THROW.blastDamage(w,power,pos,p,info.height,blastClear,info.form===1 ? .5 : .3,from,undefined,trace);
        if(n>0)damage.push([r,n,trace && {...info,p,visible:trace.visible,travel:f.distance}]);
      });
      cells=direct?rocketBlastCells(from):rocketTerrainCells(block,from);
    }
    const end={t:'rocketEnd',uid:f.uid,owner:f.owner,point:pos,contact,burst:contact,face:blastFace(block)};
    // The authority also consumes its own broadcast. Keep the flight until
    // the impact has been checked against the original launch vector.
    if(net.mode)netMqttAuthority(end);else receive(end);
    let confirmed=false;
    for(const [r,n,area] of damage)confirmed=drop.hitActor(owner,r,n,point,f.uid,confirmed,false,'rpg',false,area);
    if(cells.length)BC.api.throwables.breakCells(cells,f.uid);
    if(net.mode)roomNet.save?.dirty();
  }
  function advance(f,at,master){
    const delta=Math.max(0,at-f.at)*w.speed/1000;
    f.at=at;
    const next=Math.min(w.range,f.distance+delta);
    // Clients only animate. A promoted peer resumes the sweep at the latest
    // host-confirmed distance, regardless of how far the visual has advanced.
    if(!master || !f.confirmed){
      if(!f.hidden && next>f.distance && raycastVoxel(next-f.distance,f.p,f.dir))f.hidden=true;
      f.distance=next;
      f.p.copy(f.from).addScaledVector(f.dir,next);
      if(next>=w.range)f.hidden=true;
      if(at-f.born>4500)flights.delete(f.uid);
      return;
    }
    const owner=drop.person(f.owner);
    if(!owner){finish(f,at,null,null,null);return}
    const travel=next-f.checked;
    start.copy(f.from).addScaledVector(f.dir,f.checked);
    const block=raycastVoxel(travel,start,f.dir);
    let end=block?block.dist:travel,direct=null;
    drop.actors((r,p)=>{
      if(!drop.enemy(f.owner,r.id))return;
      if(Math.abs(start.x-p.x)>end+.6 || Math.abs(start.z-p.z)>end+.6)return;
      const info=targetInfo(r,at);
      if(!info)return;
      const body=combatRayBody(p,info.height,start.x,start.y,start.z,f.dir.x,f.dir.y,f.dir.z,end,info.form);
      if(body && (!block || body.t<block.dist-1e-5) && (!direct || body.t<end)){
        end=body.t;direct=r;
      }
    });
    f.distance=f.checked=Math.min(w.range,f.checked+end);
    f.p.copy(f.from).addScaledVector(f.dir,f.checked);f.hidden=false;
    if(direct || block || f.distance>=w.range-1e-6)finish(f,at,owner,direct,direct?null:block);
  }
  function tick(dt,stamp,playing){
    if(!active()){if(flights.size||ended.size)reset();return}
    if(!flights.size)return;
    const at=now();
    if((!net.mode && !playing && alive) || BC.flags.worldBusy || net.configPending){
      paused??=at;return;
    }
    if(paused!==null){
      for(const f of flights.values())f.at+=at-paused;
      paused=null;
    }
    const master=drop.master();
    for(const f of flights.values())advance(f,at,master);
  }
  BC.api.rockets={flights,launch,local,predict,receive,snapshot,restore,sync,reset,
    known:uid=>flights.has(uid)||ended.has(uid)};
  BC.on('frame',tick,4);
  BC.on('worldWillReset',reset);
  BC.on('teamChanged',id=>{
    for(const f of flights.values())if(f.owner===id)retire(f.uid,now());
  });
})();
