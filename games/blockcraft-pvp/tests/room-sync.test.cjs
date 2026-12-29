'use strict';
// Deterministic loss, independent clocks and channel backpressure. The game
// owns serialization, collision, interpolation, firing and damage; only time,
// the transport, the voxel fixture and the renderer are replaced here.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const src = name => fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8');
function section(source, start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i + start.length);
  assert.ok(i >= 0 && j > i, start);
  return source.slice(i, j);
}

class Vector3 {
  constructor(x=0,y=0,z=0) { this.set(x,y,z); }
  set(x,y,z) { Object.assign(this,{x,y,z}); return this; }
  clone() { return new Vector3(this.x,this.y,this.z); }
  copy(v) { return this.set(v.x,v.y,v.z); }
  sub(v) { return this.set(this.x-v.x,this.y-v.y,this.z-v.z); }
  multiplyScalar(n) { return this.set(this.x*n,this.y*n,this.z*n); }
  addScaledVector(v,n) { return this.set(this.x+v.x*n,this.y+v.y*n,this.z+v.z*n); }
  dot(v) { return this.x*v.x+this.y*v.y+this.z*v.z; }
  length() { return Math.hypot(this.x,this.y,this.z); }
  lengthSq() { return this.dot(this); }
  distanceToSquared(v) { return (this.x-v.x)**2+(this.y-v.y)**2+(this.z-v.z)**2; }
  normalize() { const n=this.length()||1;return this.set(this.x/n,this.y/n,this.z/n); }
  crossVectors(a,b) { return this.set(a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x); }
}
const noop = () => {};
const move = src('50-player.js'), combat = src('60-combat.js');
function localFireFixture(scenario, overrides={}) {
  const fn=name=>section(combat,`function ${name}(`,'\n}')+'\n}';
  const env={
    THREE:{Vector3},BC:{api:{},flags:{}},performance:{now:()=>1000},player:{pos:new Vector3(),yaw:1,pitch:.12},
    camera:{updateWorldMatrix:noop,getWorldPosition:v=>v,getWorldDirection:v=>v.set(0,0,-1)},
    roomCombat:{page:"00000000"},combatActionBlocked:()=>false,combatQuickBuilding:()=>false,combatWeaponAllowed:()=>true,
    isScopeActive:()=>false,combatInputIsTouch:()=>false,combatLookNeedsSync:false,
    combatGetMuzzle:v=>v,combatCameraTarget:()=>new Vector3(0,0,-4),combatMuzzleModel:()=>null,
    playerBodyHeight:()=>1.8,combatRaycastSolid:()=>({kind:'voxel',distance:4,block:{}}),
    combatSolidRayOut:{},raycastRemote:()=>null,combatImpactSurface:()=>'',combatSpreadForShot:()=>0,
    cancelReload:noop,refreshGunModels:noop,updateCombatHud:noop,combatRefreshLocalPose:noop,updateGunVisual:noop,
    playShot:noop,addTracer:noop,addImpact:noop,muzzleBurst:noop,combatEmit:noop,combatApi:()=>null,
    roomPrepareShot:()=>({width:0}),roomShotRandom:()=>Math.random,combatNetState:t=>({t}),...overrides
  };
  return Function(...Object.keys(env),[
    src('03-weapon-rules.js'),combat.split('const healthFillEl')[0],
    'const currentWeapon=()=>WEAPONS[gun.index];',
    ...['combatClearGeneratedRecoil','combatReleaseGun','selectWeapon','combatApplyShotRecoil','combatStepHandling',
      'combatSetLookPitch','combatSightRay','fireOnce'].map(fn),
    section(src('90-net.js'),'function netNewShotId(', 'function netSend('),
    `const net={id:'host',hostId:'host',eventSeq:0};let netSend;`,
    scenario
  ].join('\n'))(...Object.values(env));
}
test('a last shot that immediately equips a relic keeps the camera usable and cancels the old burst',()=>{
  const run=localFireFixture(`return (host,award)=>{
       combatReleaseGun(false);
       const equip=()=>{
         if(award){
           combatReleaseGun(false);
           gun.slots[0]=award;
           selectWeapon(WEAPONS.indexOf(WEAPON_BY_ID[award]),true,0);
         }
         return true;
       };
       BC.api.airdrop={impact:equip};
       net.mode=host?'mqtt':null;net.online=host;
       netSend=msg=>{if(host&&msg.t==='shot')equip()};
       gun.slots=['burst','rifle'];selectWeapon(WEAPONS.indexOf(WEAPON_BY_ID.burst),true,0);
       gun.trigger=true;gun.cooldown=0;gun.switching=false;
       player.yaw=1;player.pitch=.12;
       fireOnce();
       return [currentWeapon().id,player.yaw,player.pitch,gun.recoilSide,gun.trigger,gun.burstLeft,gun.cooldown];
     };`);
  for (const host of [false,true]) {
    for(const id of ['jufeng','tianfa'])assert.deepEqual(run(host,id),[id,1,.12,0,false,0,.18]);
    const normal=run(host,null);
    assert.ok(Number.isFinite(normal[1])&&normal[1]!==1&&normal[2]>.12);
    assert.equal(normal[5],2);
  }
});

test('Jufeng keeps climbing past the LMG limit; release and swap never undo a completed drag',()=>{
  for(const touch of [false,true])for(const ads of [false,true]){
    let now=1000;
    const g=localFireFixture(`
      netSend=()=>{};
      gun.slots=['jufeng','lmg'];
      return {player,gun,look:combatSetLookPitch,shoot:fireOnce,
        equip(id){ selectWeapon(WEAPONS.indexOf(WEAPON_BY_ID[id]),true);gun.viewAim=+isScopeActive();gun.cooldown=0; },
        step(dt){ gun.cooldown=Math.max(0,gun.cooldown-dt);combatStepHandling(dt,performance.now(),currentWeapon()); }};
    `,{performance:{now:()=>now},combatInputIsTouch:()=>touch,isScopeActive:()=>ads,combatClamp01:v=>v});
    const step=dt=>{now+=dt*1000;g.step(dt)};
    function shoot(){
      const before=g.player.pitch;
      g.shoot();step(g.gun.cooldown);
      return g.player.pitch-before;
    }
    g.equip('jufeng');
    const baseline=g.player.pitch;
    for(let i=0;i<50;i++)assert.ok(shoot()>0,`shot ${i+1}, touch=${touch}, ads=${ads}`);
    const high=g.player.pitch;
    step(2);
    assert.ok(g.player.pitch<high && g.player.pitch>baseline,'only a limited amount should settle');
    g.look(baseline);
    for(let i=0;i<160;i++){
      assert.ok(shoot()>0);
      g.look(baseline);
    }
    step(2);
    assert.equal(g.player.pitch,baseline);
    shoot();g.look(baseline);g.equip('lmg');
    assert.equal(g.player.pitch,baseline);
    for(let i=0;i<40;i++)shoot();
    assert.equal(shoot(),0,'regular LMG retains its original limit');
  }
});

test('host tracers stop at the final hit, even when resolving it removes the actor or block immediately',()=>{
  for(const direct of [false,true]) {
    const victim={id:'target',hp:150}, effects=[];
    let intact=true,seed,packetId;
    localFireFixture(`
      net.mode='mqtt';net.online=true;
      netSend=msg=>{if(msg.t==='shot')resolve(msg)};
      gun.slots=['tianfa','rifle'];selectWeapon(WEAPONS.indexOf(WEAPON_BY_ID.tianfa),true,0);
      gun.cooldown=0;gun.switching=false;
      fireOnce();
    `,{
      resolve:msg=>{packetId=msg.shotId;if(direct)victim.hp=0;else intact=false;},
      roomShotRandom:id=>{seed=id;return ()=>0;},
      combatRaycastSolid:()=>({kind:'voxel',distance:intact?6:10,block:{}}),
      raycastRemote:()=>direct && victim.hp>0?{r:victim,t:4,head:false}:null,
      combatPeerEligible:r=>r.hp>0,spawnShieldPeerActive:()=>false,
      combatEmit:(name,e)=>{if(name==='shot')effects.push([e.hit,e.to.z]);}
    });
    assert.deepEqual(effects,[[direct,direct?-4:-6]]);
    assert.equal(seed,packetId);assert.ok(seed);
    assert.equal(direct?victim.hp===0:!intact,true);
  }
});
const scripts = [
  src('39-roles.js'),
  src('49a-stance.js'),
  src('03-weapon-rules.js'),
  src('03-throw-rules.js'),
  section(src('65-destruction.js'),'function blastOrigin','function fragTerrainCells'),
  src('22-physics.js'),
  section(move,'const PW =','function playerBeforeFrame'),
  section(move,'function playerIgnoredDragonIndex','const cameraBlocked'),
  section(move,'const keys =','const highlight ='), combat.split('const healthFillEl')[0],
  section(combat,'const currentWeapon =','function combatWorldBusy'),
  section(combat,'function combatInputIsTouch','function combatIsLadderMode'),
  section(combat,'function combatModeAllowedFirearms','function combatRollLifeSlots'),
  section(combat,'function combatQuickBuilding','function combatUpdateScopeHud'),
  section(combat,'function combatBodyHeight','function combatSourcePosition'),
  section(combat,'function rayBox','function raycastRemote'),
  section(combat,'function combatSpreadValue','function combatApplyShotRecoil'),
  src('90-net.js').split('/* ---------------- room UI wiring')[0],
  src('90a-room-combat.js'), src('91-room.js').split('// Back online:')[0], src('91a-room-simulation.js'), src('91b-room-shots.js'),
  section(src('04-runtime.js'), 'BC.hashSeed =', 'BC.teamColor ='), src('91e-room-voice.js')
].join('\n');
function peer(id='host') {
  let now=1000;
  const events=[], callbacks=new Map(), blocks=new Map();
  const key=(x,y,z)=>(y*256+z)*256+x;
  const memory=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)};};
  const sessionStore=memory(), localStore=memory();
  const env={
    WORLD:256,HEIGHT:80,AIR:0,GRASS:1,WATER:10,THREE:{Vector3},MODES_BY_ID:{ffa:{respawnMs:3200}},window:{BC_PURE_PVP:true,addEventListener:noop},
    document:{getElementById:()=>null,addEventListener:noop},
    voxelCanBreak:()=>false,
    BC:{api:{modes:{arena:{active:false}, activeDef:{teams:false},respawnPoint:()=>({x:32,y:32,z:32})}},
      flags:{},on:(n,f)=>callbacks.set(n,f),emit:noop,now:()=>now},
    setInterval:noop,clearInterval:noop,clearTimeout:noop,performance:{now:()=>now},events,
    scene:{add:noop},attachAvatarGun:noop,CHARACTERS:{steve:{}},
    combatNetState:(t='state')=>({t,x:40,y:32,z:40}),
    makeHumanoid:()=>({position:new Vector3(),rotation:{},userData:{},visible:true}),
    combatWorldUp:new Vector3(0,1,0),blockIndex:key,voxelDurability:()=>60,safeName:s=>s,
    getBlock:(x,y,z)=>blocks.get(key(x,y,z))??(y<32?1:0),SPAWN_SHIELD_MS:3000,
    dragonLifeSnapshot:()=>null, resolveDefaultName:()=>{}, rawSet:(x,y,z,b)=>blocks.set(key(x,y,z),b),
    setBlock:(x,y,z,b)=>blocks.set(key(x,y,z),b),toast:noop,playTone:noop,setKd:noop,addKillFeed:noop,
    setHealth:noop,cancelReload:noop,
    playerCanStand:()=>true, playerSetLowStance:()=>{}, playerCrouchHeld:()=>false, playerResetViewMotion:()=>{},
    playerNameAuto:false, sessionStorage:sessionStore, localStorage:localStore, sessionStore, localStore,
  };
  const p=Function(...Object.keys(env),`${scripts}
    ${src('91g-checkpoint.js')}
    BC.whenReady=()=>{};
    ${src('92a-live-balance.js')}
    const publish=netMqttAuthority;
    const applyDamage=amount=>{health=Math.max(0,health-amount);alive=!!health;return true};
    netMqttAuthority = p=>{events.push(p);if(p.t==='rocketEnd') BC.api.rockets.receive(p);return true};
    netMqttQueueState = ()=>{};
    Object.assign(net,{online:true,authorityReady:true,scoreSeq:0,id:'${id}',hostId:'host',epoch:'testroom',generation:1,mode:'mqtt',matchMode:'ffa',localLife:1,seed:7});
    Object.assign(roomNet,{role:net.id==='host'?'host':'player',hostId:'host'});
    return {net,roomNet,player,keys,gun,frames:roomFrames, step(c){jumpQueued=!!c.jump;roomPredictInput(ROOM_STEP,c);},
      equip(id){gun.index=WEAPONS.findIndex(w=>w.id===id);}, tick(){updatePlayer(ROOM_STEP);},
      enableDrop(){
        BC.api.bots={list:new Map()};
        ${src('95a-airdrop.js')}
      },
      enableRockets(){
        this.enableDrop();
        const VOXEL_GROUND=new Set([1]),voxelCanBreak=(x,y,z,t)=>t===1||t===2;
        const spawnShieldActive=()=>false;
        ${section(src('65-destruction.js'),'function rocketTerrainCells','function DESTRUCTION_weapon')}
        BC.api.throwables={breakCells(cells){
          events.push({t:'edits',cells});
          for(const p of cells)rawSet(p.x,p.y,p.z,0);
        }};
        ${src('95g-rockets.js')}
        return BC.api.rockets;
      },
      rocketRoom(ids,preseeded=false){
        const rockets=this.enableRockets();

        ${section(src('61-throwables.js'),'function breakCells','function update(')}
        BC.api.throwables.breakCells=breakCells;
        BC.api.throwables.sync=()=>{};
        BC.api.bots.reserveName=()=>{};
        BC.emit=(e,v)=>{if(e==='rocketBurst')events.push({t:'burst',point:v})};
        Object.assign(net,{matchMode:'tdm',hostTerm:3});
        roomNet.control={managed:true,spent(){},term:3,members:new Set(ids),voting:{},inbound:()=>false};
        netMqttAuthority=(m,to)=>{
          events.push(m);
          if(preseeded && m.t==='states')return true;
          return publish(m,to);
        };
        netScheduleEdits=()=>{};
        netQueueDirty=()=>{};
        voxelCanBreak=(x,y,z,t)=>t===1||t===2;
        return rockets;
      },
      netDrainEdits,getBlock,roomRejoinGun,page:roomCombat.page,fired:roomCombat.fired,
      enableVerdict(){
        this.enableDrop();
        BC.api.throwables={smokeBetween:()=>false};
        ${src('95c-verdict.js')}
        const record=netMqttAuthority;
        netMqttAuthority=(m,to)=>{
          if(m.t==='verdictFx' && !to)BC.api.verdict.receive(m);
          return record(m,to);
        };
      },
      input(){return roomInputPacket(roomPrediction)}, prediction(){return roomPrediction},
      fireForward(){
        const from={x:player.pos.x,y:player.pos.y+1.12,z:player.pos.z};
        const {ray}=roomPrepareShot(currentWeapon(),from,{x:1,y:0,z:0},performance.now());
        netSend({t:'shot',weapon:currentWeapon().id,slot:0,shotId:netNewShotId(),...from,yaw:-Math.PI/2,pitch:0,combat:1,build:0,ray,shotAt:performance.now()});
      },
      fireRocket(){
        const from=player.pos.clone();from.y+=1.12;
        const dir=new THREE.Vector3(1,0,0),shotAt=performance.now(),shotId=netNewShotId();
        const {ray}=roomPrepareShot(currentWeapon(),from,dir,shotAt);
        BC.api.rockets.predict(shotId,from,dir);
        return netSend({t:'shot',weapon:'rpg',slot:0,...from,yaw:-Math.PI/2,pitch:0,combat:1,build:0,ray,shotAt,shotId});
      },
      roomApplyBase,roomSpawnDrive,roomDriveSync,roomReceiveBinary,roomPublishWorld,roomChooseView,roomPoseBetween,
      netHumanSeatsFull,netMqttRoster,netInboundOK,roomLinkLoss,roomShotView,
      roomMotionValues,roomMotionHash,roomCheckAck,roomEpochTag,roomReadFrame,roomLinkSend,roomDrainLink,sendNetState,
      roomAuthorityBag,roomAlignBag,roomGunState,roomGunFor,
      netMqttDamage,netMqttAdvanceHealth,combatRayBody,roleOf,roleReset,roleCopy,exoArmor,exoDamage,netMqttPublic,
      actions:{prone:ROLE_PRONE,block:ROLE_BLOCK,release:ROLE_RELEASE,tile:ROLE_TILE},
      roomSend,roomUnpackEvent,roomNotePong,api:BC.api,roomCombat,roomPredictInput,netMqttPosition,
      roomShotSpread,roomNewGun,WEAPON_BY_ID,MODES_BY_ID,
      roomResetTimeline,roomInbound,netMqttProcess,netMqttFireLock,netMqttResetMatch,netSend,roomWireNumber,roomShotRandom,handleNet,
      netPlayerPathChanged,roomInputPacket,roomSendInputs,
      groupCodec(){
        ${src('91k-distribution.js').split('roomNet.pump=')[0]}
        return {roomCommonWorld,roomGroupTail,roomUnshare};
      },
      enableStream(){ ${src('91f-stream.js')} },
      roomPackEvent,roomUnpackEvent,netJoinPacket,
      netNewSession,netReadSession,netWriteSession,netForgetSession,netSessionKey,
      stores:{sessionStore,localStore},
      bmBeforePlayerRepair,bmPlayerRepairState,bmOverlaps,bmReadPlayerRepairBox,rawBlock(x,y,z,b){rawSet(x,y,z,b);},
      applyBalance(data){
        const next=BC_WEAPON_RULES.readBalance(data);
        if(!next)return false;
        BC_WEAPON_RULES.applyBalance(WEAPON_BY_ID,next);
        return true;
      },
      add(id,x,y,z){return netMqttRecord(id,{x,y,z,generation:1,seed:7},true)}};
  `)(...Object.values(env));
  return Object.assign(p,{events, at(t){now=t;}, frame(t){now=t;callbacks.get('frame')(.016,t,true);},
    setGravity(g){env.BC.api.modes.activeDef.gravity=g;}, block(x,y,z,b){
    const old=env.getBlock(x,y,z);blocks.set(key(x,y,z),b);callbacks.get('voxelChanged')({x,y,z,oldType:old,b});
  }});
}
function link(p,id) {
  const data=[],fast=[];
  const l={id,open:true,pending:[],pendingBytes:0,
    dc:{readyState:'open',bufferedAmount:0,send:v=>data.push(v)},
    fast:{readyState:'open',bufferedAmount:0,send:v=>fast.push(v)}};
  p.roomNet.links.set(id,l);
  return Object.assign(l,{data,packets:fast});
}
const movement = {ix:1,iz:0,yaw:0,pitch:0,space:false,sprint:true,crouch:false,autoJump:true,weapon:0};

function roleMatch(character,y=32) {
  const h=peer(),g=peer('guest'),wire=link(h,'guest');
  const r=h.add('guest',40.5,y,40.5);
  r.character=g.player.character=character;r.hp=h.roleOf(r).hp;
  const d=h.roomSpawnDrive(r,false);
  h.roomDriveSync(r);g.roomApplyBase(JSON.parse(wire.data.pop()));
  let clock=1000;
  function step(extra={},count=1) {
    for(let i=0;i<count;i++){
      clock+=1000/60;
      h.at(clock);g.at(clock);
      g.step({...movement,ix:0,sprint:false,...extra});
      const packet=g.input();
      if(packet)h.roomReceiveBinary(wire,packet);
      assert.equal(d.hash,g.prediction().commands.at(-1)?.hash??g.prediction().ackHash,`${character} @ ${clock}`);
      if(g.prediction().commands.length>12)g.roomCheckAck({stream:d.stream,seq:d.seq,hash:d.hash},clock);
    }
  }
  step();
  return {h,g,d,r,step,wire};
}
test('roles: the same class controls speed, regen and jump on the host and predicted client',()=>{
  for(const [key,hp,rate,speed,jump] of [['cj',150,14,5.4,2.9],['ashen',200,24,4.32,1.8],['wolf',110,12,6.75,2.9],['oren',120,14,5.4,2.9]]){
    const {h,g,r,step}=roleMatch(key);
    step({ix:1},60);
    assert.ok(Math.abs(g.player.groundSpeed-speed)<.001);
    let max=32;
    for(let i=0;i<65;i++){step({jump:!i,space:true});max=Math.max(max,r.y)}
    assert.ok(Math.abs(max-32-jump)<.02,`${key}: ${max-32}`);
    r.hp=hp-50;r.lastDamageAt=r.healthAt=5000;
    h.at(11000);h.netMqttAdvanceHealth(r);assert.equal(r.hp,hp-50);
    h.at(12000);h.netMqttAdvanceHealth(r);assert.equal(r.hp,hp-50+rate);
    h.at(25000);h.netMqttAdvanceHealth(r);assert.equal(r.hp,hp);
  }
});
test('exo: guest and host agree on held jump, lift, release, 3s cap, landing and 20% movement boost',()=>{
  for(const gravity of [1,.45]){
    const {h,g,d,r,step}=roleMatch('cj');
    for(const p of [h,g])p.setGravity(gravity);
    h.exoArmor(d.body,100);g.exoArmor(g.player,100);
    step({ix:1},60);assert.ok(Math.abs(g.player.groundSpeed-6.48)<.001);
    step({jump:true,space:true});step({space:true},12);assert.equal(r.jetActive,0);
    step({space:true},20);assert.equal(r.jetActive,1);assert.ok(r.y>35);
    const supply=r.jetLeft,alt=r.y;
    step();assert.equal(r.jetActive,0);assert.ok(r.y<alt);assert.equal(r.jetLeft,supply);
    step({space:true},60);assert.ok(r.jetLeft<supply);assert.equal(r.jetActive,1);
    step({space:true},160);assert.equal(r.jetActive,0);assert.ok(r.jetLeft<.001);
    step({},180);assert.equal(r.jetLeft,3);assert.equal(r.onGround,1);
  }
});
test('exo: armor first, extra regen affects only body, breaking midair stops thrust and applies overflow',()=>{
  const {h,g,r,d,step}=roleMatch('wolf');
  h.exoArmor(d.body,100);g.exoArmor(g.player,100);
  step({jump:true,space:true});step({space:true},32);
  r.hp=70;r.lastDamageAt=1000;
  const source=h.add('host',38,32,40);
  const damage=n=>h.netMqttDamage(source,r,n,'tianfa',false,'test'+n,{id:'test'+n,x:38,y:32,z:40});
  h.at(2000);
  damage(70);
  assert.deepEqual([r.armor,r.hp,r.jetActive],[30,70,1]);
  const hitAt=r.lastDamageAt;
  h.at(hitAt+7000);h.netMqttAdvanceHealth(r);
  assert.deepEqual([r.armor,r.hp],[30,90]);
  const snap=JSON.parse(JSON.stringify(h.netMqttPublic(r)));
  h.roleCopy(g.player,snap);
  assert.deepEqual([g.player.armor,g.player.jetLeft],[30,r.jetLeft]);
  damage(40);
  assert.deepEqual([r.hp,r.armor,d.body.armor,d.body.vel.y,d.body.jetLeft,r.jetActive],[80,0,0,0,0,0]);
  h.at(r.lastDamageAt+7000);h.netMqttAdvanceHealth(r);assert.equal(r.hp,92);
});
test('prone: one-cell auto step, blocked rise is not deferred, jump only stands up',()=>{
  const {h,g,r,step}=roleMatch('cj');
  for(const p of [h,g]){
    for(let x=41;x<=55;x++)p.rawBlock(x,32,40,3);
    for(let x=42;x<=43;x++)p.rawBlock(x,34,40,3);
  }
  step({action:g.actions.prone});step({},17);
  assert.equal(r.bodyHeight,.6);
  step({ix:1},85);
  assert.equal(r.y,33);assert.equal(Math.floor(r.x),42);
  step({jump:true});assert.equal(r.prone,1);
  step({ix:1},85);assert.ok(r.x>44.3);assert.equal(r.bodyHeight,.6);
  step({jump:true});step({},23);assert.equal(r.bodyHeight,1.8);assert.equal(r.y,33);
  step({jump:true});assert.ok(r.y>33);
});
test('mimic: grid, every material, cube edges, forced low exit, independent timers and respawn',()=>{
  const {h,g,r,d,step}=roleMatch('oren');
  for(const p of [h,g])p.rawBlock(41,33,40,3);
  step({action:g.actions.block});
  assert.deepEqual([r.form,r.tile,r.bodyHeight],[1,1,1]);
  for(let tile=1;tile<=22;tile++){step({action:g.actions.tile+tile});assert.equal(r.tile,tile)}
  step({ix:1});assert.equal(r.x,41.5);
  const hit=h.combatRayBody(r,1,41.98,32.94,39,0,0,1,5);
  assert.equal(hit.head,false);
  h.netMqttDamage(h.add('host',40,32,38),r,10,'rifle',false,'hurt',{id:'hurt',x:40,y:32,z:38});
  assert.deepEqual([d.body.form,d.body.prone,r.bodyHeight,r.blockWait,r.airWait],[0,1,.6,15,0]);
  h.roleReset(d.body);
  assert.equal(d.body.blockWait,0);
});
test('mimic: glide is capped in either gravity, survives input reset, and lands as a human',()=>{
  for(const gravity of [1,.45]){
    const {h,g,r,step}=roleMatch('oren',50);
    h.setGravity(gravity);g.setGravity(gravity);
    step({jump:true});
    assert.equal(r.form,2);
    g.prediction().reset=true;
    step({jump:true},178);assert.equal(r.form,2);
    step();
    assert.equal(r.form,0);assert.equal(r.airWait,10);
    assert.ok(Math.abs(r.z-16.5)<.001);assert.ok(Math.abs(r.y-44)<.02);
    step({jump:true});assert.equal(r.form,0);
    step({},72);assert.ok(r.onGround);
    step({action:g.actions.block});assert.equal(r.form,1);
    step({action:g.actions.release});assert.ok(r.airWait>0&&r.blockWait===15);
  }
});
test('block movement stays on grid and can jump onto a single step, including in low gravity',()=>{
  for(const gravity of [1,.45]){
    const {h,g,r,step}=roleMatch('oren');
    for(const p of [h,g]){
      p.setGravity(gravity);
      p.rawBlock(41,32,40,3);
      p.rawBlock(42,33,40,3);p.rawBlock(42,34,40,3);
    }
    step({action:g.actions.block});step({ix:1},10);
    assert.equal(r.x,40.5);
    step({ix:1,jump:true});
    let peak=32;
    for(let i=0;i<48;i++){
      step({ix:1});
      peak=Math.max(peak,r.y);
      assert.equal(r.x%1,.5);
    }
    assert.equal(peak,33);assert.equal(r.x,41.5);assert.equal(r.y,33);
  }
});
test('roles: host locks an active seat on first join, including reconnects',()=>{
  const h=peer();link(h,'guest');
  h.netMqttProcess(joinPacket('guest',1,'t_ok',{character:'ashen'}),'guest',true);
  const r=h.net.authPlayers.get('guest');
  assert.equal(r.hp,200);
  h.netMqttProcess(joinPacket('guest',2,'t_ok',{t:'state',character:'wolf'}),'guest',true);
  h.netMqttProcess(joinPacket('guest',3,'t_ok',{character:'oren'}),'guest',true);
  assert.equal(r.character,'ashen');assert.equal(r.drive.body.character,'ashen');
});

// Model two phones that can both reach the centre but not one another.
// Use the real control, audio and team paths. Only the browser channels and
// audio output are stand-ins; no microphone or signalling service is needed.
function voiceRoom() {
  const h=peer(),b=peer('b'),c=peer('c'),peers=[h,b,c],packets=[];
  for(const p of peers){
    p.net.matchMode='tdm';
    for(const id of ['host','b','c'])p.add(id,40,32,40).team=id==='host'?'red':'blue';
    p.heard=[];
    p.api.voice={refresh:noop,reset:noop,drop:noop,listening:true,opus:true,play:id=>p.heard.push(id)};
  }
  function connect(a,b){
    const l=link(a,b.net.id);
    l.dc.send=text=>b.roomInbound(a.net.id,text);
    l.pc={createDataChannel(){return {readyState:'open',bufferedAmount:0,close:noop,
      send(data){
        const deliver=()=>b.roomNet.links.get(a.net.id).voice.dc.onmessage({data});
        packets.push(deliver);
        deliver();
      }}}};
  }
  for(const p of [b,c]){connect(h,p);connect(p,h)}
  for(const p of peers)p.api.voiceNet.tick();
  const talk=team=>b.api.voiceNet.transmit(new Uint8Array(64),true,team);
  return {h,b,c,packets,talk};
}

test('the centre can forward team speech without playing it; recipients and membership are checked anew',()=>{
  const {h,b,c,packets,talk}=voiceRoom();
  talk(true);
  assert.deepEqual(c.heard,['b']);
  assert.deepEqual(h.heard,[]);
  assert.deepEqual(b.heard,[]);
  packets[0]();packets[1]();
  assert.deepEqual(c.heard,['b'],'delayed duplicates never play twice');
  h.net.authPlayers.get('c').team='red'; // sender has not seen the change yet
  talk(true);
  assert.equal(c.heard.length,1);
  talk(false);
  assert.deepEqual(h.heard,['b']);
  assert.equal(c.heard.length,2);
  c.api.voice.listening=false;c.api.voiceNet.tick();
  talk(false);
  assert.equal(c.heard.length,2);
  assert.equal(h.heard.length,2);
});

test('speech yields to game traffic and never crosses a new room generation',()=>{
  const {h,b,c,packets,talk}=voiceRoom();
  const weak=h.roomNet.links.get('c');
  weak.fast.bufferedAmount=10000;
  talk(false);
  assert.equal(c.heard.length,0);
  assert.deepEqual(h.heard,['b']);
  assert.equal(weak.pending.length,0);
  weak.fast.bufferedAmount=0;
  talk(false);
  assert.equal(c.heard.length,1);
  const delayed=packets.at(-1);
  for(const p of [h,b,c]){p.net.generation++;p.api.voiceNet.tick()}
  delayed();
  assert.equal(c.heard.length,1);
  talk(false);
  assert.equal(c.heard.length,2);
});

test('switching a live mic discards partial, queued and late audio even on a round trip',async()=>{
  const listeners={},elements=new Map(),sent=[],encoders=[];
  let processor,port,requests=0,stops=0;
  const node=()=>({dataset:{},setAttribute:noop,addEventListener:noop,querySelector:()=>({})});
  const document={hidden:false,addEventListener:noop,getElementById(id){
    if(!elements.has(id))elements.set(id,node());
    return elements.get(id);
  }};
  const window={addEventListener:(name,fn)=>listeners[name]=fn};
  const BC={flags:{menuScreen:'game'},style:noop,on:noop,settings:{volume:1},api:{
    voiceNet:{ready:true,warm:noop,useOpus:()=>true,transmit:(_,opus,team)=>sent.push([opus,team])}
  }};
  class Encoder {
    static async isConfigSupported(){return {supported:true}}
    constructor({output}){encoders.push(()=>output({byteLength:1,copyTo:noop}))}
    configure(){} encode(){} close(){this.state='closed'}
  }
  class Data {close(){}}
  window.AudioEncoder=Encoder;window.AudioData=Data;
  const env={window,document,BC,touchUI:{buttons:{}},touchState:{enabled:false},touchIcon:()=>'',isInputEditable:()=>false,
    net:{mode:'mqtt',online:true,matchMode:'tdm'},NET_TEAM_MODES:new Set(['tdm']),netTeamFor:()=> 'red',netIsQueued:()=>false,
    navigator:{mediaDevices:{getUserMedia:async()=>{
      requests++;
      return {getAudioTracks:()=>[{}],getTracks:()=>[{stop:()=>stops++}]};
    }}},
    audio:()=>({currentTime:1,audioWorklet:{addModule:async()=>{}},createMediaStreamSource:()=>({connect:noop,disconnect:noop})}),
    AudioData:Data,AudioEncoder:Encoder,AudioWorkletNode:class{
      constructor(){this.port=port={postMessage:data=>processor.port.onmessage({data})}}
      disconnect(){}
    },toast:msg=>assert.fail(msg)};
  const code=src('94a-voice.js');
  const worklet=section(code,'function installProcessor()', 'const modules =');
  const frames=[];
  const Processor=class {constructor(){this.port={postMessage:data=>frames.push(data)}}};
  Function('AudioWorkletProcessor','registerProcessor','sampleRate','currentTime',worklet+';installProcessor()')(
    Processor,(_,Mic)=>processor=new Mic(),16000,1);
  Function(...Object.keys(env),code)(...Object.values(env));
  const key=code=>listeners.keydown({code,target:{},preventDefault:noop,stopImmediatePropagation:noop});
  const push=(n,value)=>processor.process([[new Float32Array(n).fill(value)]]);
  const send=frame=>port.onmessage({data:frame});
  key('KeyY');key('KeyY');assert.equal(requests,0);
  key('KeyT');await new Promise(resolve=>setImmediate(resolve));
  assert.equal(BC.api.voice.speaking,true);
  push(320,.25);send(frames.shift());encoders[0]();
  push(320,.25);const stale=frames.shift();
  push(160,.25);key('KeyY');
  send(stale);encoders[0]();
  push(160,.5);assert.equal(frames.length,0);
  push(160,.5);assert.ok(frames[0].samples.every(x=>x===.5));
  send(frames.shift());encoders[1]();
  key('KeyY');send(stale);encoders[0]();encoders[1]();
  push(320,.75);send(frames.shift());encoders[2]();
  assert.deepEqual(sent,[[true,true],[true,false],[true,true]]);
  assert.deepEqual([requests,stops,BC.api.voice.speaking],[1,0,true]);
  listeners.keyup({code:'KeyT'});
  assert.deepEqual([requests,stops,BC.api.voice.speaking],[1,1,false]);
});

test('aim limits diagonal movement on both peers and replay, then held sprint resumes',()=>{
  for (const [id,speed,run] of [['rifle',3.24,8.7],['sniper',2.16,8.7],['lmg',2.5272,6.786]]) {
    const h=peer(), g=peer('guest'), wire=link(h,'guest');
    const r=h.add('guest',40,32,40), d=h.roomSpawnDrive(r,false);
    r.weapon=id;
    h.roomDriveSync(r);g.roomApplyBase(JSON.parse(wire.data.pop()));
    for (const p of [h,g]) {
      p.equip(id);p.player.pos.set(40,32,40);p.player.yaw=0;
      p.keys.KeyD=p.keys.KeyW=p.keys.ShiftLeft=true;
    }
    let delayed;
    for (let i=1;i<=105;i++) {
      h.at(1000+i*1000/60);
      for (const p of [h,g]) {
        p.gun.aiming=i>30&&i<=70;
        p.keys.KeyC=i>=40&&i<45;
        p.tick();
        if (p.gun.aiming) {
          assert.ok(Math.abs(p.player.groundSpeed-speed)<1e-6,`${id} tick ${i}`);
          assert.equal(p.player.sprinting,false);
          assert.equal(p.player.sliding,false);
        }
      }
      if(i>=28&&i<=34)continue;
      h.roomReceiveBinary(wire,g.input());
      if(i===58){h.roomDriveSync(r);delayed=JSON.parse(wire.data.pop());}
      if(i===79)g.roomApplyBase(delayed);
      assert.ok(g.player.pos.distanceToSquared(d.body.pos)<1e-10);
      assert.ok(h.player.pos.distanceToSquared(d.body.pos)<1e-10);
      assert.equal(r.aim,+g.gun.aiming);
    }
    assert.equal(d.body.sprinting,true);
    assert.ok(Math.abs(d.body.groundSpeed-run)<1e-6);
  }
});

test('aim during a slide leaves slide speed intact; early release cancels the pending view',()=>{
  for(const release of [true,false]){
    const h=peer(),g=peer('guest'),wire=link(h,'guest'),unscoped=peer();
    const actor=h.add('guest',40,32,40),drive=h.roomSpawnDrive(actor,false);
    h.roomDriveSync(actor);g.roomApplyBase(JSON.parse(wire.data.pop()));
    unscoped.player.pos.copy(g.player.pos);
    for(const p of [g,unscoped]){p.player.yaw=0;p.keys.KeyD=p.keys.ShiftLeft=true;}
    let delayed;
    for(let i=1;i<=80;i++){
      h.at(1000+i*1000/60);
      g.keys.KeyC=unscoped.keys.KeyC=i===3;
      if(i===8)g.gun.aiming=true;
      if(release&&i===26)g.gun.aiming=false;
      g.tick();unscoped.tick();h.roomReceiveBinary(wire,g.input());
      if(i===18){h.roomDriveSync(actor);delayed=JSON.parse(wire.data.pop());}
      if(i===32)g.roomApplyBase(delayed);
      assert.ok(g.player.pos.distanceToSquared(drive.body.pos)<1e-10);
      assert.equal(g.player.sliding,i>=3&&i<43);
      if(g.player.sliding){
        assert.equal(g.player.groundSpeed,unscoped.player.groundSpeed);
        assert.ok(g.player.groundSpeed>=8.5);
      }
      assert.equal(g.gun.aiming,i>=8&&!release&&!g.player.sliding);
      assert.equal(actor.aim,+g.gun.aiming);
    }
    assert.ok(Math.abs(g.player.groundSpeed-(release?8.7:3.24))<0.0001);
  }
});

test('a single slide press survives packet loss, descends single steps and respects ledges and cooldown',()=>{
  for(const run of ['flat','stairs','drop','turn']){
    const h=peer(),g=peer('guest'),wire=link(h,'guest');
    const actor=h.add('guest',40.3,38,40.5),drive=h.roomSpawnDrive(actor,false);
    h.roomDriveSync(actor);g.roomApplyBase(JSON.parse(wire.data.pop()));
    for(const p of [h,g])for(let x=39;x<=58;x++)for(let z=32;z<=41;z++){
      const drop=run==='stairs'?Math.max(0,x-40):run==='drop'&&x>40?3:0;
      for(let y=32;y<38-drop;y++)p.block(x,y,z,1);
    }
    let delayed;
    for(let i=1;i<=78;i++){
      h.at(1000+i*1000/60);
      const turn=run==='turn'&&i>6;
      g.step({...movement,ix:turn?0:1,iz:turn?1:0,sprint:false,slide:[1,42,77,78].includes(i)});
      if(i<4)continue;
      h.roomReceiveBinary(wire,g.input());
      if(i===11){h.roomDriveSync(actor);delayed=JSON.parse(wire.data.pop());}
      if(i===29)g.roomApplyBase(delayed);
      assert.ok(g.player.pos.distanceToSquared(drive.body.pos)<1e-10,`${run} tick ${i}`);
      assert.equal(g.player.sliding,drive.body.sliding);
      if(run==='drop'&&i===8){
        assert.equal(g.player.sliding,false);
        assert.ok(!g.player.onGround&&g.player.pos.y>37);
        break;
      }
      if(run==='drop')continue;
      assert.equal(g.player.onGround,true);
      assert.equal(g.player.sliding,i<=40||i===78,`${run} tick ${i}`);
      if(i===41){
        assert.equal(g.player.pos.y,run==='stairs'?32:38);
        if(run==='turn')assert.ok(g.player.pos.z<37.5&&g.player.pos.x>46);
        else assert.ok(Math.abs(g.player.pos.x-40.3-7.5)<0.03);
      }
    }
  }
});

test('between movement and draw, a new life is only visible at its spawn',()=>{
  const g=peer('observer');
  for(const queued of [0,1]){
    const id=queued?'waiting':'bot_1';
    const old={t:'state',id,name:id,life:1,sid:1,x:28,y:32,z:20,hp:queued?150:0,queued,
      character:'cj',kills:0,deaths:0,wounds:0,down:queued?undefined:1};
    if (!queued) Object.assign(g.add(id,28,32,20),{hp:0,deathEvent:{scoreSeq:1}});
    g.handleNet(old,'host');
    assert.ok(g.net.players.has(id),id);
    const rig=g.net.players.get(id).group;
    assert.equal(rig.visible,false);
    // No frame update between the packet and these checks: the renderer is next.
    const spawn={...old,t:'respawn',life:2,sid:2,x:31,y:33,z:25,hp:150,queued:0};
    g.handleNet(spawn,'host');
    assert.equal(rig.visible,true);
    assert.deepEqual(rig.position,new Vector3(31,33,25));
    g.handleNet({...old,sid:3},'host');
    assert.deepEqual(rig.position,new Vector3(31,33,25));
    assert.equal(rig.visible,true);
  }
});

test('waiting humans fit in the reliable roster without bloating the 32-seat movement stream',()=>{
  const h=peer();
  h.add('host',10,32,40);
  for(let i=1;i<=31;i++)h.add('bot_'+i,10+i,32,40);
  assert.equal(h.netHumanSeatsFull(),false);
  for(let i=1;i<=31;i++){
    const id='wait'+i,entry=h.add(id,42,32,40);
    entry.queued=true;h.net.joinQueue.push(id);
  }
  assert.equal(h.netHumanSeatsFull(),true);
  assert.equal(h.add('extra',42,32,40),null);
  h.netMqttRoster();
  const roster=h.events.find(e=>e.t==='roster');
  assert.equal(roster.players.length,63);
  assert.equal(h.netInboundOK(roster),true);
  assert.equal(h.netInboundOK({...roster,t:'states'}),false);
  assert.ok(JSON.stringify(roster).length<32768);
  const l=link(h,'wait1');
  h.roomPublishWorld(1000);
  assert.equal(h.frames.at(-1).poses.size,32);
  assert.equal(h.frames.at(-1).poses.has('wait1'),false);
  assert.equal(l.packets[0].byteLength,21+32*32);
});

test('round and map resets preserve the waiting order and retire old movement streams',()=>{
  const h=peer(),v=h.add('waiting',30,32,30);
  h.roomSpawnDrive(v,false);v.queued=true;
  h.net.joinQueue.push('waiting');
  h.net.matchMode='lockdown';h.net.generation++;
  h.netMqttResetMatch();
  assert.deepEqual(h.net.joinQueue,['waiting']);
  assert.equal(v.queued,true);
  assert.equal(v.drive,null);
});

test('three peers: 500 ms reliable backlog on one recipient adds no wait to the other',()=>{
  const h=peer(),good=link(h,'good'),slow=link(h,'slow');
  slow.dc.bufferedAmount=70000;
  for(const t of ['shot','hit','died']) h.netSend({t:'authority',hostId:'host',packet:{t}});
  assert.deepEqual(good.data.map(s=>JSON.parse(s).packet.t),['shot','hit','died']);
  assert.equal(slow.data.length,0);
  h.at(1500);slow.dc.bufferedAmount=0;h.roomDrainLink(slow);
  assert.deepEqual(slow.data,good.data);
  assert.equal(slow.pendingBytes,0);
  slow.fast.bufferedAmount=9000;
  assert.equal(h.roomLinkSend(slow,new ArrayBuffer(64),true),false);
  assert.equal(slow.pending.length,0);
});

test('a far update can be lost without rolling back a near actor or losing the displayed pose',()=>{
  const h=peer(),g=peer('guest'),out=link(h,'guest'),back=link(g,'host');
  const actors=[];
  for(let i=0;i<32;i++){
    const id=i===0?'guest':'actor'+i,x=i===0?10:i===1?12:150+i;
    const r=h.add(id,x,32,50),copy=g.add(id,x,32,50);
    copy.wire=h.roomWireNumber(r);g.roomWireNumber(copy);actors.push(r);
  }
  const send=(t,drop=false)=>{
    h.at(t);g.at(t+50);h.roomPublishWorld(t);
    const packet=out.packets.pop();
    if(!drop)g.roomReceiveBinary(back,packet);
    for(const ack of back.data.splice(0))h.roomInbound('guest',ack);
    return new DataView(packet);
  };
  send(1000);
  for(let i=1;i<=4;i++){
    actors[1].x+=.125;actors[31].x+=.125;
    const packet=send(1000+33*i,i===3);
    if(i===1)assert.equal(packet.getUint8(0),5);
  }
  const display=g.frames.at(-1);
  assert.equal(display.poses.get('actor1').x,12.5);
  assert.equal(display.poses.get('actor31').x,181);
  const view=h.roomShotView(actors[0],{a:display.n,b:display.n,blend:1,samplesB:display.samples},1140,1132);
  assert.equal(view.b.poses.get('actor31').x,181);
  assert.equal(h.frames.at(-1).poses.get('actor31').x,181.5);
  actors[0].yaw=-Math.PI/2;
  send(1165);
  assert.equal(g.frames.at(-1).poses.get('actor31').x,181.5);
  actors[0].yaw=0;
  actors[31].shieldUntil=2000;actors[31].x=182;
  send(1198);
  assert.equal(g.frames.at(-1).poses.get('actor31').x,182);
  assert.ok(g.frames.at(-1).poses.get('actor31').flags & 2048);
});

test('only the overloaded peer slows down; recovery and receipt masks exclude deliberate skips',()=>{
  const h=peer(),good=link(h,'good'),weak=link(h,'weak');
  const a=h.add('good',20,32,25);h.add('weak',25,32,25);
  weak.fast.bufferedAmount=6800;
  for(let n=1;n<=31;n++){a.x+=.125;h.roomPublishWorld(1000+34*n)}
  assert.equal(good.packets.length,31);
  assert.ok(weak.packets.length>=10&&weak.packets.length<15);
  assert.equal(weak.pace,2);
  let bits=0;
  for(const n of weak.sentFrames)bits|=1<<(31-n);
  h.roomLinkLoss(weak,31,bits);
  assert.equal(weak.loss,0);
  weak.fast.bufferedAmount=0;
  for(let n=32;n<=61;n++){a.x+=.125;h.roomPublishWorld(1000+34*n)}
  assert.equal(weak.pace,0,'no more than one second of recovery after the channel clears');
  for(let n=62;n<=150;n++){a.x+=.125;h.roomPublishWorld(1000+34*n)}
  assert.equal(weak.pace,0);
  assert.equal(weak.sentFrames.at(-1),good.sentFrames.at(-1));
  h.roomLinkLoss(good,150,0b111111);
  assert.ok(good.loss>.5);
});

test('one late ping does not slow a healthy movement stream or inflate the playback buffer',()=>{
  const h=peer(),g=peer('guest'),out=link(h,'guest'),back=link(g,'host');
  const r=h.add('host',40,32,40),copy=g.add('host',40,32,40);
  copy.wire=h.roomWireNumber(r);g.roomWireNumber(copy);
  for(const [at,ms] of [[1000,40],[2000,500]]){
    h.at(at);h.netSend({t:'ping',to:'guest'});
    const ping=JSON.parse(out.packets.pop());
    h.at(at+ms);h.roomInbound('guest',JSON.stringify({...ping,t:'pong',to:'host'}));
  }
  assert.ok(out.jitter>90);
  for(let i=0;i<90;i++){
    const at=2500+i*1000/30;
    h.at(at);g.at(at+20);r.x+=.125;h.roomPublishWorld(at);
    assert.equal(out.packets.length,1,`missing moving frame ${i}`);
    g.roomReceiveBinary(back,out.packets.pop());
    for(const ack of back.data.splice(0))h.roomInbound('guest',ack);
    const view=g.roomChooseView(at+20,1/30);
    if(i>10)assert.ok(at+20-view.at<=65,'20 ms transit plus one frame and scheduling margin');
  }
});

test('loss pacing requires two fresh reports and clears when feedback goes stale',()=>{
  const h=peer(),out=link(h,'guest'),actor=h.add('guest',40,32,40);
  const advance=n=>{const t=1000+34*n;h.at(t);actor.x+=.125;h.roomPublishWorld(t)};
  for(let i=1;i<=30;i++)advance(i);
  const gaps=~((1<<5)|(1<<12)|(1<<19)|(1<<26));
  h.roomLinkLoss(out,30,gaps);
  h.roomLinkLoss(out,30,gaps);
  for(let i=31;i<=60;i++)advance(i);
  assert.equal(out.packets.length,60,'duplicate feedback is not persistent loss');
  h.roomLinkLoss(out,60,gaps);
  for(let i=61;i<=90;i++)advance(i);
  assert.ok(out.packets.length<85&&out.packets.length>=75);
  for(let i=91;i<=150;i++)advance(i);
  const count=out.packets.length;
  for(let i=151;i<=180;i++)advance(i);
  assert.equal(out.packets.length-count,30);
});

test('a live route replacement carries the actual pending motion through a fresh match and base',()=>{
  const h=peer(),g=peer('guest'),out=link(h,'guest'),back=link(g,'host');
  let restores=0;
  for(const side of [h,g]){
    side.net.hostTerm=3;
    side.api.world={seed:()=>7};
    side.roomNet.control={managed:true,host:'host',uid:'testroom',term:3,members:new Set(['host','guest']),inbound:()=>false};
    side.roomNet.save={...side.roomNet.save,cursor:()=>({}),changes:()=>[],restoreGuest:()=>{restores++}};
  }
  const actor=h.add('guest',40,32,40),copy=g.add('guest',40,32,40);
  copy.wire=h.roomWireNumber(actor);g.roomWireNumber(copy);
  const drive=h.roomSpawnDrive(actor,false);
  h.roomDriveSync(actor);g.roomApplyBase(JSON.parse(out.data.pop()));
  h.roomPublishWorld(1000);g.roomReceiveBinary(back,out.packets.pop());
  assert.equal(back.worldAt,1000);
  g.roomChooseView(1000,1/60);
  for(let i=0;i<12;i++)g.step(movement);
  const predicted=g.prediction();
  assert.ok(predicted.commands.length>0);
  const fresh=link(g,'host');
  actor.page=g.page;
  out.resumeLife=actor.life;
  g.at(1200);h.at(1200);g.netPlayerPathChanged(fresh);
  assert.ok(g.net.authorityReady);
  assert.equal(g.prediction(),predicted);
  assert.equal(g.frames.length,1);
  g.roomSendInputs(1200);
  h.roomReceiveBinary(out,fresh.packets.pop());
  assert.equal(drive.seq,predicted.seq);
  const match={t:'match',mode:'ffa',seed:7,epoch:'testroom',generation:1,hostTerm:3,hostId:'host',scores:{red:0,blue:0},scoreSeq:0};
  for(const stale of [{generation:0},{seed:8},{hostId:'other'}]){
    g.roomInbound('host',JSON.stringify({...match,...stale}));
    assert.equal(fresh.awaitingMatch,true);
  }
  g.roomInbound('host',JSON.stringify(match));
  g.roomInbound('host',JSON.stringify(match));
  assert.equal(fresh.data.length,1);
  const join=fresh.data.find(t=>typeof t==='string'&&JSON.parse(t).t==='join');
  assert.ok(join,'expected a targeted seat sync from the existing player');
  assert.equal(JSON.parse(join).seed,h.net.seed);
  assert.equal(JSON.parse(join).resumeStream,drive.stream);
  actor.hp=81;actor.lastDamageAt=1200;
  actor.stateIn=33;
  h.roomInbound('guest',join);
  h.roomInbound('guest',join);
  assert.equal(restores,0);
  assert.equal(actor.stateIn,33);
  assert.equal(actor.hp,81);
  assert.equal(actor.drive,drive);
  assert.equal(out.data.length,1);
  const base=out.data.map(s=>JSON.parse(s)).find(p=>p.t==='moveBase');
  assert.equal(base.seq,predicted.seq);
  g.player.yaw=1.07;g.player.pitch=-.45;g.gun.ammo[0]=4;
  for(let i=0;i<6;i++)g.step({...movement,iz:1});
  const before=g.player.pos.clone();
  g.roomApplyBase(base);
  assert.ok(g.player.pos.distanceToSquared(before)<1e-8);
  assert.deepEqual([g.player.yaw,g.player.pitch,g.gun.ammo[0]],[1.07,-.45,4]);
  assert.deepEqual(g.prediction().commands.map(c=>c.seq),[13,14,15,16,17,18]);
  h.at(1300);g.at(1300);
  h.roomReceiveBinary(out,g.input());
  h.roomDriveSync(actor);g.roomApplyBase(JSON.parse(out.data.pop()));
  assert.deepEqual(g.prediction().commands,[]);
  assert.ok(g.player.pos.distanceToSquared(drive.body.pos)<1e-8);
});

test('a missed gear grant, different movement stream or real disconnect requests full seat restoration',()=>{
  for(const scenario of ['gear','stream','disconnect','cold','life']){
    const h=peer(),l=link(h,'guest'),actor=h.add('guest',40,32,40);
    const d=h.roomSpawnDrive(actor,false);
    h.net.hostTerm=3;
    h.roomNet.control={managed:true,term:3,members:new Set(['guest'])};
    let restores=0;
    h.roomNet.save={...h.roomNet.save,changes:()=>[],restoreGuest:()=>{restores++}};
    if(scenario!=='cold')l.resumeLife=scenario==='life'?0:actor.life;
    if(scenario==='gear')actor.gear={stamp:1,pair:['tianfa','rifle']};
    if(scenario==='disconnect')actor.disconnected=true;
    actor.page='00000001';
    const msg=joinPacket('guest',1,'',{hostTerm:3,grant:0,resumeStream:d.stream+(scenario==='stream'?1:0)});
    h.netMqttProcess(msg,'guest',true);
    assert.equal(restores,1,scenario);
  }
});

test('a replayed ordered event is applied once; a fresh round may reuse its number',()=>{
  const g=peer('guest'),back=link(g,'host'),seen=[];
  g.roomNet.control={managed:true,inbound:()=>false};
  g.api.throwables={receive:m=>seen.push(m.t)};
  const send=(t,wireSeq)=>g.roomInbound('host',JSON.stringify({
    t:'authority',hostId:'host',wireSeq,epoch:g.net.epoch,generation:g.net.generation,
    packet:{t,epoch:g.net.epoch,generation:g.net.generation,authoritative:true}
  }));
  send('throwStart',10);send('throwZone',12);
  send('throwStart',10);send('throwZone',12);
  assert.deepEqual(seen,['throwStart','throwZone']);
  assert.equal(back.lastGameEvent,12);
  g.net.generation++;g.roomResetTimeline();
  send('throwStart',1);
  assert.deepEqual(seen,['throwStart','throwZone','throwStart']);
});

test('a grouped base and its delta reconstruct the same positions and only the viewer acknowledgement',()=>{
  const h=peer(),g=peer('guest'),l=link(h,'guest'),back=link(g,'host');
  const {roomCommonWorld,roomGroupTail,roomUnshare}=g.groupCodec();
  const records=[];
  for(let i=0;i<30;i++){
    const id=i===1?'guest':'p'+i,r=h.add(id,10+i,32,40),copy=g.add(id,r.x,r.y,r.z);
    copy.wire=h.roomWireNumber(r);g.roomWireNumber(copy);
    records.push(r);
  }
  g.enableStream();
  const drive=h.roomSpawnDrive(records[1],false);
  h.roomDriveSync(records[1]);g.roomApplyBase(JSON.parse(l.data.pop()));
  let base=null;
  for(let n=1;n<=4;n++){
    h.at(1000+34*n);g.at(1020+34*n);
    g.step(movement);h.roomReceiveBinary(l,g.input());
    records[3].x+=.125;
    h.roomPublishWorld(1000+34*n);
    const v=new DataView(l.packets.pop());
    const body=roomCommonWorld(v,base,!base,1);
    const wire=new ArrayBuffer(5);new DataView(wire).setUint32(1,n);
    const tail=roomGroupTail(v,{viewer:1,wire},n);
    const received=roomUnshare(body,tail);
    assert.equal(body[7],n===1?2:3);
    if(n!==3)g.roomReceiveBinary(back,received,tail);
    if(!base)base=v;
  }
  assert.equal(g.frames.at(-1).poses.get('p3').x,records[3].x);
  assert.equal(g.prediction().ack,drive.seq);
  assert.equal(g.prediction().commands.length,0);
});

test('repeated inputs compress without changing timing, aim, reversal or the 96-step bound',()=>{
  const h=peer(),g=peer('guest'),l=link(h,'guest'),r=h.add('guest',40,32,40);
  const d=h.roomSpawnDrive(r,false);
  h.roomDriveSync(r);g.roomApplyBase(JSON.parse(l.data.pop()));
  for(let i=0;i<24;i++)g.step({...movement,ix:i<12?1:-1,yaw:i<12?.5:-.2,aim:i>=12});
  const normal=g.input();
  g.roomNet.control=h.roomNet.control={voting:{}};
  const packet=g.input();
  assert.equal(normal.byteLength,185);
  assert.equal(packet.byteLength,33);
  assert.equal(new DataView(packet).getUint8(0),7);
  h.at(1420);
  for(const count of [0,97,255]){
    const damaged=packet.slice(0);new Uint8Array(damaged)[17]=count;
    h.roomReceiveBinary(l,damaged);assert.equal(d.seq,0);
  }
  h.roomReceiveBinary(l,packet);h.roomReceiveBinary(l,normal);
  assert.equal(d.seq,24);
  assert.ok(d.body.pos.distanceToSquared(g.player.pos)<1e-8);
  assert.equal(r.aim,1);
});

test('a promoted direct channel cannot reuse a previous host term’s frames or actions',()=>{
  const h=peer(),g=peer('guest'),l=link(h,'guest'),back=link(g,'host');
  for(const p of [h,g]){
    p.roomNet.control={managed:true,voting:{},term:8};
    p.net.hostTerm=8;
    p.enableStream();
  }
  const r=h.add('guest',35,32,38),copy=g.add('guest',35,32,38);
  copy.wire=h.roomWireNumber(r);g.roomWireNumber(copy);
  h.roomPublishWorld(1000);
  const old=l.packets.pop();
  const action=JSON.parse(h.roomPackEvent({epoch:h.net.epoch,generation:1,wireSeq:4,
    packet:{t:'hit',generation:1,epoch:h.net.epoch,authoritative:true,target:'guest',life:1,sid:30,dmg:10,proof:[1,150,0,10,0,1000,1,0,1]}}));
  assert.ok(g.roomUnpackEvent(action,'host'));
  for(const p of [h,g])p.net.hostTerm=p.roomNet.control.term=9;
  g.roomReceiveBinary(back,old);
  assert.equal(g.frames.length,0);
  assert.equal(g.roomUnpackEvent(action,'host'),null);
  h.roomResetTimeline();h.at(1200);
  h.roomPublishWorld(1200);
  g.roomReceiveBinary(back,l.packets.pop());
  assert.equal(g.frames.length,1);
});

test('a reversal and stop leave between pose ticks; steady input still batches and replays loss',()=>{
  const h=peer(),g=peer('guest'),out=link(h,'guest'),back=link(g,'host');
  const actor=h.add('guest',40,32,40),drive=h.roomSpawnDrive(actor,false);
  h.roomDriveSync(actor);g.roomApplyBase(JSON.parse(out.data.pop()));
  for(const [i,ix] of [1,-1,0,0,0].entries()){
    const at=1000+i*1000/60;
    h.at(at);g.at(at);g.step({...movement,ix});g.sendNetState(at);
    assert.equal(back.packets.length,i===3?0:1,`step ${i+1}`);
    const data=back.packets.pop();
    if(data&&i!==1)h.roomReceiveBinary(out,data);
    if(i===2)assert.equal(drive.seq,3);
  }
  assert.equal(drive.seq,5);
  assert.ok(g.player.pos.distanceToSquared(drive.body.pos)<1e-10);
});

test('compact and original recipients see the same ordered events, including 63 roster entries',()=>{
  const h=peer(),g=peer('new'),modern=link(h,'new'),legacy=link(h,'old');
  modern.compactEvents=true;
  h.add('host',20,32,40);
  for(let i=0;i<31;i++)h.add('bot_'+i,30+i,32,40);
  for(const id of ['new','old']){h.add(id,21,32,40).queued=true;h.net.joinQueue.push(id)}
  for(let i=0;i<29;i++){h.add('q'+i,32,32,40).queued=true;h.net.joinQueue.push('q'+i)}
  h.netMqttRoster();
  const roster=h.events.at(-1);
  assert.equal(roster.players.length,63);
  roster.players[0].name='测试玩家';
  roster.players[0].charges={left:0,active:false};
  const packets=[roster,{t:'states',players:roster.players.filter(p=>!p.queued).map(p=>({...p,t:'state'}))},
    {t:'shot',id:'new',x:20.01,y:31.25,z:33,aim:0,sid:5,build:0,combat:1,firing:1,shotId:'new:shot:1',life:2},
    {t:'hit',target:'old',dmg:10,proof:[1,150,0,10,0,1000,1,0,1],head:false,eventId:'event_1'}];
  for(const [i,p] of packets.entries()){
    const meta={generation:1,epoch:'testroom'};
    h.roomSend({t:'authority',hostId:'host',...meta,wireSeq:i+1,packet:{...p,...meta,authoritative:true}});
    const data=JSON.parse(modern.data[i]);
    assert.ok(Array.isArray(data));
    assert.deepEqual(g.roomUnpackEvent(data,'host'),JSON.parse(legacy.data[i]));
    assert.ok(modern.data[i].length<legacy.data[i].length);
    assert.equal(g.roomUnpackEvent([...data.slice(0,4),data[4].slice(0,-1)],'host'),null);
    data[2]='other';assert.equal(g.roomUnpackEvent(data,'host'),null);
  }
  h.roomSend({t:'authority',generation:1,epoch:'testroom',wireSeq:5,packet:{t:'states',generation:1,epoch:'testroom',
    authoritative:true,players:[{id:'x',futureField:true}]}});
  assert.equal(modern.data.at(-1),legacy.data.at(-1),'unknown fields use the original format');
});

test('a 650 ms round trip can acknowledge a base, keeping every pose and recovering after a new life',()=>{
  const h=peer(),g=peer('guest'),out=link(h,'guest'),back=link(g,'host'),acks=[];
  let runner,copy;
  for(const id of ['host','guest','bot_1','bot_2','bot_3','bot_4']){
    const a=h.add(id,42,32,50),b=g.add(id,42,32,50);
    b.wire=h.roomWireNumber(a);g.roomWireNumber(b);
    if(id==='host'){runner=a;copy=b}
  }
  let small=0,bytes=0;
  out.rtt=650;
  for(let i=0;i<240;i++){
    const at=1000+i*1000/30;
    h.at(at);g.at(at+325);
    if(i%30===0)h.roomNotePong(out,650,at);
    while(acks.length&&acks[0].at<=at)h.roomInbound('guest',acks.shift().data);
    if(i===130)runner.life=copy.life=2;
    runner.x+=.125;
    h.roomPublishWorld(at);
    assert.equal(out.packets.length,1);
    const buf=out.packets.pop();
    if(new DataView(buf).getUint8(0)===3)small++;
    if(i===130)assert.equal(new DataView(buf).getUint8(0),2);
    g.roomReceiveBinary(back,buf);
    bytes+=buf.byteLength;
    assert.equal(g.frames.at(-1).poses.get('host').x,runner.x);
    for(const data of back.data.splice(0))acks.push({at:at+650,data});
  }
  assert.ok(small>90&&bytes<240*(21+32*6)*.72);
});

test('a 1.23s host stall drains during continuous running and fresh actions still register',()=>{
  for(const delivery of ['queued','latest','host timer first']){
    const h=peer(),g=peer('guest'),out=link(h,'guest'),back=link(g,'host');
    const actor=h.add('guest',40,32,40),target=h.add('target',68,32,40);
    Object.assign(actor,{page:g.page,pairLife:actor.life,pair:['pistol','rifle'],slot:0});
    g.equip('pistol');
    const d=h.roomSpawnDrive(actor,false);
    for(const r of [actor,target]){
      const copy=g.add(r.id,r.x,r.y,r.z);
      copy.wire=h.roomWireNumber(r);g.roomWireNumber(copy);
    }
    h.roomDriveSync(actor);g.roomApplyBase(JSON.parse(out.data.pop()));
    const packets=[];
    for(let i=1;i<=178;i++){
      const t=1000+i*1000/60;
      g.at(t);g.step({...movement,ix:0,iz:1,yaw:-Math.PI/2});
      if(i%2)continue;
      packets.push(g.input());
      if(i>24&&i<98)continue;
      h.at(t);
      if(i===98&&delivery==='host timer first')h.roomPublishWorld(t);
      if(delivery==='latest')packets.splice(0,packets.length-1);
      for(const buf of packets.splice(0))h.roomReceiveBinary(out,buf);
      h.roomPublishWorld(t);
      for(const data of out.packets.splice(0))g.roomReceiveBinary(back,data);
      g.roomChooseView(t,1/60);
      assert.equal(d.seq,i,`${delivery}, tick ${i}`);
      assert.ok(g.player.pos.distanceToSquared(d.body.pos)<1e-10);
      if([102,132,162].includes(i))g.fireForward();
      for(const msg of back.data.splice(0)){
        if(typeof msg==='string')h.roomInbound('guest',msg);
        else h.roomReceiveBinary(out,msg);
      }
    }
    assert.equal(h.events.filter(e=>e.t==='hit'&&e.target===target.id).length,3,delivery);
    assert.equal(out.data.length,0,'matching positions should not cause repeated corrections');
  }
});

test('overlong stalls retire outdated input without extra movement or stale rewinds',()=>{
  const h=peer(),g=peer('guest'),wire=link(h,'guest');
  const r=h.add('guest',40,32,40),d=h.roomSpawnDrive(r,false);
  h.roomDriveSync(r);const initial=JSON.parse(wire.data.pop());g.roomApplyBase(initial);
  const packets=[];
  for(let i=1;i<=180;i++){g.step(movement);if(i%2===0)packets.push(g.input());}
  const before=g.player.pos.clone();
  g.roomApplyBase(initial);
  assert.deepEqual(g.player.pos,before,'the old base cannot reconstruct the missing interval');
  h.at(4000);
  for(const packet of packets)h.roomReceiveBinary(wire,packet);
  const x=r.x;
  assert.ok(x<=40+8.7*1.6+1e-6,'one burst must stay bounded');
  h.at(4034);g.step(movement);g.step(movement);
  const newest=g.input();
  h.roomReceiveBinary(wire,newest);
  assert.equal(d.seq,g.prediction().seq);
  assert.ok(r.x-x<=8.7*2/60+1e-6,'retiring old steps must not advance physics');
  const corrected=JSON.parse(wire.data.pop());
  g.roomApplyBase(corrected);
  assert.deepEqual(g.player.pos,d.body.pos);
  h.roomReceiveBinary(wire,newest);
  assert.deepEqual(g.player.pos,d.body.pos,'duplicates do not spend time twice');
});

test('the first fresh pose replaces a frozen frame and does not interpolate across the outage',()=>{
  const h=peer(),g=peer('guest'),out=link(h,'guest'),back=link(g,'host');
  const r=h.add('runner',40,32,40),copy=g.add('runner',40,32,40);
  copy.wire=h.roomWireNumber(r);g.roomWireNumber(copy);
  for(const ms of [0,33,66,1266,1299,1332,1365]){
    const t=1000+ms;
    r.x=ms>=1266?47:40;
    h.at(t);h.roomPublishWorld(t);
    g.at(t+80000);
    for(const packet of out.packets.splice(0))g.roomReceiveBinary(back,packet);
    const view=g.roomChooseView(t+80000,1/60);
    assert.equal(g.roomPoseBetween(view,'runner').x,r.x);
    if(ms===1266)assert.equal(view.a.n,view.b.n,'use one real frame for the first new action');
  }
});

test('older ping replies cannot undo a fresh result or suppress a different peer',()=>{
  const h=peer(),a=link(h,'a'),b=link(h,'b');
  function send(peer,t){
    h.at(t);h.netSend({t:'ping',to:peer.id});
    return JSON.parse(peer.packets.pop());
  }
  function reply(peer,m,t){
    h.at(t);h.roomInbound(peer.id,JSON.stringify({...m,t:'pong',to:'host'}));
  }
  reply(a,send(a,1000),1040);
  const old=send(a,2000),other=send(b,2600);
  reply(a,send(a,3000),3040);
  reply(a,old,3500);reply(b,other,3500);
  assert.deepEqual([h.net.ping,h.net.jitter,a.rtt,a.jitter,b.rtt],[40,0,40,0,900]);
  reply(a,send(a,4000),4900);
  assert.ok(h.net.ping>200&&a.rtt>200,'current congestion must still be measured');
});

test('lost, reordered and duplicate inputs replay the same jump, slide, collision and stance; divergence is repaired',()=>{
  const h=peer(),g=peer('guest'),out=link(h,'guest'),back=link(g,'host');
  const hr=h.add('guest',40,32,40),gr=g.add('guest',40,32,40);
  const d=h.roomSpawnDrive(hr,false);
  h.roomDriveSync(hr);g.roomApplyBase(JSON.parse(out.data.pop()));
  const wire=h.roomWireNumber(hr);gr.wire=wire;g.roomWireNumber(gr);
  for(const p of [h,g]) for(let y=32;y<38;y++) p.block(44,y,40,1);
  let old;
  for(let i=1;i<=110;i++) {
    const t=1000+i*1000/60;h.at(t);g.at(t+80000);
    g.step({...movement,jump:i===5,space:i>=5&&i<=10,crouch:i>=65&&i<=68});
    if(i===3)old=g.input();
    if(i<30 || i>57 || i===45) {
      const buf=g.input();h.roomReceiveBinary(out,buf);h.roomReceiveBinary(out,buf);
      if(i===58) h.roomReceiveBinary(out,old);
    }
    if(i===69)g.player.pos.z+=0.8;
    if(i%2===0) {
      h.roomPublishWorld(t);
      for (const data of out.packets.splice(0)) g.roomReceiveBinary(back,data);
      for (const msg of back.data.splice(0)) h.roomInbound('guest',msg);
      for (const msg of out.data.splice(0)) g.roomApplyBase(JSON.parse(msg));
    }
  }
  assert.equal(d.seq,110);
  assert.ok(g.prediction().ack>=108);
  assert.ok(Math.abs(d.body.pos.z-40)<1e-8);
  assert.ok(Math.abs(g.player.pos.z-d.body.pos.z)<1e-8);
  assert.equal(g.player.pos.x,d.body.pos.x);
  assert.ok(g.player.pos.x<=43.70001);
});

test('bunched snapshots cannot overshoot the sampled jump; old frames, generations and old lives do not interpolate',()=>{
  const h=peer(),g=peer('guest'),out=link(h,'guest'),back=link(g,'host');
  const r=h.add('runner',60,30,32),base=g.add('runner',60,30,32);
  base.wire=h.roomWireNumber(r);g.roomWireNumber(base);
  const events=[];
  for(let t=0;t<=990;t+=33) {
    h.at(1000+t);r.x=60+Math.min(t,198)*.0087;r.y=30+Math.max(0,10.4*t/1000-15*(t/1000)**2);
    h.roomPublishWorld(1000+t);
    const buf=out.packets.pop();
    if(t===0 || t>=660)events.push([t+40,buf]);
    else if(t===33 || t===198 || t===231)events.push([{33:493,198:494,231:691}[t],buf]);
  }
  let highest=-Infinity,index=0;
  for(let t=0;t<=1000;t+=1000/120) {
    while(index<events.length&&events[index][0]<=t){
      const [at,b]=events[index++];g.at(at+46000);g.roomReceiveBinary(back,b);
    }
    const view=g.roomChooseView(t+46000,1/120),p=g.roomPoseBetween(view,'runner');
    if(p)highest=Math.max(highest,p.y);
  }
  assert.ok(highest>=31&&highest<=31.805,`ghost apex ${highest}`);
  const last=g.frames.at(-1).n;g.roomReceiveBinary(back,events[0][1]);
  assert.equal(g.frames.at(-1).n,last);
  r.life=base.life=2;r.x=220;h.at(2100);h.roomPublishWorld(2100);
  g.at(47100);g.roomReceiveBinary(back,out.packets.pop());
  const [a,b]=g.frames.slice(-2);
  assert.equal(g.roomPoseBetween({a,b,mix:0.1},'runner').x,220);
  g.net.generation++;g.roomResetTimeline();g.roomReceiveBinary(back,events.at(-1)[1]);
  assert.equal(g.frames.length,0);
});

test('a 30 Hz host sends a 20 Hz peer twenty snapshots a second, without catching up in bursts',()=>{
  const h=peer(),out=link(h,'guest'),other=link(h,'fast'),actor=h.add('guest',40,32,40);
  out.targetHz=20;other.targetHz=30;
  for(let i=0;i<300;i++){
    const t=1000+i*1000/30;
    h.at(t);actor.x+=.125;h.roomPublishWorld(t);
  }
  assert.ok(Math.abs(out.packets.length-200)<=1,`received ${out.packets.length} in 10s`);
  assert.equal(other.packets.length,300);
  const count=out.packets.length;
  for(const t of [14000,14017,14034]){h.at(t);actor.x+=.125;h.roomPublishWorld(t)}
  assert.equal(out.packets.length,count+1);
});

test('a paced peer that skipped a base resumes compressed frames on its own schedule',()=>{
  const h=peer(), g=peer('guest'), out=link(h,'guest'), back=link(g,'host');
  out.targetHz=15;
  const r=h.add('guest',40,32,40),copy=g.add('guest',40,32,40);
  copy.wire=h.roomWireNumber(r);g.roomWireNumber(copy);
  const sizes=[];
  for(const t of [1000,1067,1134,1201,1268,1335,1402,1469,1502,1536,1603]){
    h.at(t);g.at(t+27);r.x+=.125;h.roomPublishWorld(t);
    if(t===1502){assert.equal(out.packets.length,0);continue}
    const data=out.packets.pop();
    sizes.push(data.byteLength);
    g.roomReceiveBinary(back,data);
    for(const ack of back.data.splice(0))h.roomInbound('guest',ack);
    assert.equal(g.frames.at(-1).poses.get('guest').x,r.x);
  }
  assert.ok(sizes.at(-1)<sizes[0],JSON.stringify(sizes));
});

test('an acknowledged binary base survives missing middle frames; a peer that lost the base keeps getting complete frames', () => {
  const h=peer(), g=peer('guest'), out=link(h,'guest'), missed=link(h,'other'), back=link(g,'host');
  const actors=[];
  for (let i=0;i<10;i++) {
    const id='p'+i, r=h.add(id,40+i,32,40), copy=g.add(id,40+i,32,40);
    copy.wire=h.roomWireNumber(r);g.roomWireNumber(copy);actors.push(r);
  }
  function publish(t) { h.at(t);g.at(t+2500);h.roomPublishWorld(t); }
  publish(1000);
  const full=out.packets.pop();
  assert.equal(full.byteLength,21+10*32);
  g.roomReceiveBinary(back,full);
  h.roomInbound('guest',back.data.pop());
  for (const [t,x] of [[1033,41],[1066,42],[1099,43]]) {
    actors[0].x=x;publish(t);
    const data=out.packets.pop(), independent=missed.packets.pop();
    assert.equal(new DataView(data).getUint8(0),3);
    assert.equal(data.byteLength,33); // 21 header, 4 base ID, 2 row/mask, 6 position
    assert.equal(new DataView(independent).getUint8(0),4);
    if (t!==1066) g.roomReceiveBinary(back,data);
  }
  assert.equal(g.frames.at(-1).poses.get('p0').x,43);
  publish(1550); // lose the next full base on the formerly healthy link
  actors[0].x=44;publish(1583);
  const recovery=out.packets.pop();
  assert.equal(new DataView(recovery).getUint8(0),4);
  g.roomReceiveBinary(back,recovery);
  assert.equal(g.frames.at(-1).poses.get('p0').x,44);
});

test('host and guest agree on all equipment codes across a full snapshot and weapon switches', () => {
  const h=peer(), g=peer('guest'), out=link(h,'guest'), back=link(g,'host');
  const ids=['pistol','rifle','shotgun','smg','sniper','lmg','dmr','burst'];
  const player=h.add('runner',40,32,40), copy=g.add('runner',40,32,40);
  copy.wire=h.roomWireNumber(player);g.roomWireNumber(copy);
  for (const [i,id] of ids.entries()) {
    const t=1000+33*i;
    player.weapon=id;
    h.at(t);g.at(t+30);h.roomPublishWorld(t);
    const packet=out.packets.pop();
    g.roomReceiveBinary(back,packet);
    assert.equal(g.frames.at(-1).poses.get('runner').weapon,id);
    if (i===0) h.roomInbound('guest',back.data.pop());
  }
});

test('no movement packets: an airborne peer lands once; the host does not take coordinates from a guest pose', () => {
  const h=peer(),r=h.add('guest',40,34,40);link(h,'guest');
  const d=h.roomSpawnDrive(r,false);
  for (let t=1000;t<=2500;t+=33) { h.at(t);h.roomPublishWorld(t); }
  assert.equal(d.body.pos.y,32);
  assert.equal(d.body.onGround,true);
  const seq=d.seq;
  h.netMqttProcess({t:'state',seq:1,life:1,epoch:'testroom',generation:1,x:90,y:80,z:80,weapon:'pistol'},'guest',true);
  assert.deepEqual([r.x,r.y,r.z],[40,32,40]);
  assert.equal(d.seq,seq);
});

test('auto-step clears one block only on both prediction and authority', () => {
  for (const wallHeight of [1,2]) {
    const h=peer(),g=peer('guest'),wire=link(h,'guest');
    const actor=h.add('guest',40,32,40.5),drive=h.roomSpawnDrive(actor,false);
    h.roomDriveSync(actor);g.roomApplyBase(JSON.parse(wire.data.pop()));
    for (const end of [h,g]) for (let x=42;x<=52;x++) for (let y=32;y<32+wallHeight;y++) end.block(x,y,40,1);
    let peak=32;
    for (let i=0;i<70;i++) {
      h.at(1020+i*1000/60);g.step(movement);
      h.roomReceiveBinary(wire,g.input());
      peak=Math.max(peak,drive.body.pos.y);
    }
    assert.ok(Math.abs(drive.body.pos.x-g.player.pos.x)<1e-8);
    if (wallHeight===1) {
      assert.equal(peak,33);
      assert.ok(drive.body.pos.x>43);
    } else {
      assert.equal(peak,32);
      assert.ok(drive.body.pos.x<42);
    }
  }
});

test('a flight of steps keeps flat-ground speed and direction through prediction and replay', () => {
  function run(heights, diagonal, gravity, options={}) {
    const h=peer(),g=peer('guest'),wire=link(h,'guest');
    const actor=h.add('guest',40,32,40.5),drive=h.roomSpawnDrive(actor,false);
    h.roomDriveSync(actor);g.roomApplyBase(JSON.parse(wire.data.pop()));
    for (const end of [h,g]) {
      end.setGravity(gravity);
      for (let x=43;x<=51;x++) for(let z=33;z<=41;z++) {
        const rise=heights[Math.min(heights.length-1,x-43)];
        for(let y=32;y<32+rise;y++) end.block(x,y,z,1);
        if(options.roof)end.block(x,34,z,1);
      }
    }
    let delayed;
    for (let i=1;i<=60;i++) {
      h.at(1000+i*1000/60);
      g.step({...movement,iz:+diagonal,...options});
      h.roomReceiveBinary(wire,g.input());
      if(i===19){h.roomDriveSync(actor);delayed=JSON.parse(wire.data.pop());}
      if(i===35)g.roomApplyBase(delayed);
      assert.ok(drive.body.onGround,`step became airborne at ${i}`);
      assert.ok(g.player.pos.distanceToSquared(drive.body.pos)<1e-10,`diverged at ${i}`);
    }
    return drive.body;
  }
  for (const diagonal of [false,true]) for(const gravity of [1,0.45]) {
    const flat=run([0],diagonal,gravity), stairs=run([1,2,3],diagonal,gravity);
    assert.equal(stairs.pos.y,35);
    for(const axis of ['x','z']) {
      assert.ok(Math.abs(flat.pos[axis]-stairs.pos[axis])<1e-8);
      assert.equal(stairs.vel[axis],flat.vel[axis]);
    }
  }
  for(const options of [{autoJump:false},{crouch:true},{crouch:true,sprint:false},{roof:true}]) {
    const b=run([1],false,1,options);
    assert.equal(b.pos.y,32);
    assert.ok(b.pos.x<=42.70001);
  }
});

function shooting({weapon='sniper',distance=130,head=false,mode='ffa',guest=false}={}) {
  const h=peer(), l=link(h,'guest'),id=guest?'guest':'host';
  const shooter=h.add(id,10,32,40),target=h.add('target',10+distance,32,40);
  // A shot now identifies its page, selected slot and authoritative life kit.
  Object.assign(shooter, {weapon, page:'00000001', slot:0, pairLife:shooter.life,
    pair:[weapon, weapon==='pistol' ? 'rifle' : 'pistol']});
  shooter.team='red';target.team='blue';
  h.net.matchMode=mode;
  h.player.pos.set(10,32,40);h.player.onGround=true;
  const d=guest?h.roomSpawnDrive(shooter,false):null;
  // These range fixtures start after the shooter has finished aiming.
  Object.assign(d?.body || h.player, {roomAimAt:500,roomAimWeapon:weapon});
  h.roomPublishWorld(1000);h.at(1033);h.roomPublishWorld(1033);
  const ray={dx:1,dy:0,dz:0,ox:0,oy:head?1.65:1.12,oz:0,ads:1,touch:false,a:1,b:2,blend:1,
    stream:d?.stream||0,move:0};
  const packet={t:'shot',shotId:id+':shot:1:'+shooter.page,slot:0,aim:1,shotAt:1073,x:10,y:32+ray.oy,z:40,yaw:-Math.PI/2,pitch:0,
    life:1,seq:1,weapon,generation:1,epoch:'testroom',combat:1,build:0,ray};
  const fire=(now=1073)=>{h.at(now);h.netMqttProcess(packet,id,true);};
  return {h,l,shooter,target,ray,packet,fire,d};
}

test('room movement: the host takes two fixed steps per 30 Hz frame and uses its simulated position',()=>{
  const h=peer(),g=peer('guest');
  const r=h.add('host',40,32,40);
  h.player.pos.set(40,32,40);h.player.onGround=true;
  g.player.pos.copy(h.player.pos);g.player.onGround=true;
  const remote=h.add('guest',40,32,40), wire=link(h,'guest');
  const d=h.roomSpawnDrive(remote,false);h.roomDriveSync(remote);
  g.roomApplyBase(JSON.parse(wire.data.pop()));
  for(let i=1;i<=30;i++) {
    h.at(1000+i*1000/30);
    h.roomPredictInput(1/30,{...movement});
    g.step({...movement}); g.step({...movement});
    h.roomReceiveBinary(wire,g.input());
  }
  assert.ok(h.player.pos.x>40);
  assert.ok(h.player.pos.distanceToSquared(d.body.pos)<1e-8);
  assert.ok(h.netMqttPosition(r,{x:41,y:32,z:40},false));
  assert.equal(r.x,h.player.pos.x);
  const last=r.x;
  h.player.pos.x+=100;
  h.netMqttPosition(r,h.player.pos,false);
  assert.equal(r.x,last);
  assert.equal(h.events.at(-1).t,'correction');
});

test('team switches respect combat and cooldown for players and the owner',()=>{
  const {h,shooter,target,fire}=shooting({weapon:'rifle',distance:6,mode:'tdm'});
  fire();
  assert.ok(target.hp>0 && target.hp<150);
  const change=(from,id,team,seq)=>h.netMqttProcess({t:'team',target:id,team,seq,epoch:h.net.epoch,generation:1},from,true);
  const hp=target.hp;
  change('target','target','red',1);
  change('host','host','blue',2);
  assert.deepEqual([shooter.team,target.team,target.hp],['red','blue',hp]);
  assert.equal(h.events.filter(e=>e.t==='teamWait').length,2);
  h.at(7073);change('target','target','red',2);
  assert.equal(target.team,'red');
  change('host','target','blue',3);
  assert.equal(target.team,'red');
  h.at(17073);change('host','target','blue',4);
  assert.equal(target.team,'blue');
  h.net.matchMode='ffa';h.at(28000);
  change('target','target','red',3);
  assert.equal(target.team,'blue');
});

test('room aim depends on observed input and reload duration is device independent',()=>{
  const {h,shooter}=shooting({weapon:'rifle',guest:true});
  const w=h.WEAPON_BY_ID.rifle;
  const spread=(ads,aimAt,aimWeapon='rifle')=>h.roomShotSpread(h.roomNewGun(1),w,1000,ads,
    {speed:0,air:false,braced:false,at:1000,aimAt,aimWeapon});
  assert.equal(spread(1,null),spread(0,null));
  assert.equal(spread(1,0,'sniper'),spread(0,null));
  assert.ok(spread(1,0)<spread(1,1000));
  h.roomGunState(shooter,{t:'reload',slot:0,actionAt:1000,weapon:'rifle',reload:0,touch:true});
  assert.equal(h.roomGunFor(shooter).reload.total,w.reload*h.roleOf(shooter).reload);
});

test('nonlethal hits reuse the original shot, check available frames and cover, and tolerate loss',t=>{
  const {h,fire,ray}=shooting({weapon:'rifle',distance:8});
  ray.oz=.12; // Aim through the voxel interior, away from the z=40 seam.
  fire();
  const shot=h.events.find(e=>e.t==='shot'),hit=h.events.find(e=>e.t==='hit');
  assert.equal(hit.proof.length,14);
  const pack=packet=>h.roomPackEvent({epoch:h.net.epoch,generation:1,wireSeq:2,
    packet:{...packet,epoch:h.net.epoch,generation:1,authoritative:true}});
  const compact=pack(hit);
  assert.ok(compact);
  const extra=Buffer.byteLength(compact)-Buffer.byteLength(pack({...hit,proof:hit.proof.slice(0,9)}));
  t.diagnostic('Nonlethal receipt: +'+extra+' bytes, no extra packet');
  assert.ok(extra>0 && extra<=55);
  function receive(change) {
    const g=peer('observer');
    const source=g.add('host',10,32,40),v=g.add('target',18,32,40);
    Object.assign(source,{weapon:'rifle',pairLife:1,pair:['rifle','pistol'],slot:0});
    g.frames.push(...structuredClone(h.frames));
    assert.ok(g.roomCombat.accept({...shot}));
    const m=g.roomUnpackEvent(JSON.parse(compact),'host').packet;
    change?.(g,m);
    const ok=g.roomCombat.accept(m);
    if(ok) {
      assert.equal(m.health,hit.health);
      assert.equal(g.roomCombat.accept(m),false);
    } else assert.equal(v.wounds||0,0);
    return ok;
  }
  assert.ok(receive());
  assert.ok(receive(g=>{g.frames.length=0;}));
  assert.equal(receive(g=>{for(const f of g.frames)f.poses.get('target').x+=5;}),false);
  assert.equal(receive(g=>{for(const z of [39,40])g.rawBlock(14,33,z,1);}),false);
  assert.equal(receive((g,m)=>{m.proof[9]=0;}),false);
  assert.equal(receive((g,m)=>{m.proof.length=9;}),false);
});

test('a disputed death does not advance the score cursor on repeated replies',()=>{
  const {h,fire}=shooting({weapon:'sniper',distance:6,head:true});
  fire();
  const kill=h.events.find(e=>e.t==='hit').kill;
  const p=peer('observer'),l=link(p,'host');
  p.add('host',10,32,40);
  const v=p.add('target',16,32,40);
  const receipt=h.roomCombat.packDeath(kill,true);
  // The score transition disagrees with the last settled life.
  receipt[12]=v.deaths+2;
  p.roomCombat.request(v.id);
  for(const now of [1000,2400,4000,6000]){
    p.at(now);p.roomCombat.retry(now);
    const req=JSON.parse(l.data.pop());
    assert.equal(req.after,0);
    p.roomCombat.recover({n:req.n,target:v.id,scoreSeq:1,after:0,floor:0,
      more:false,groups:[[v.id,v.life,[],receipt]]});
    assert.equal(p.net.scoreSeq,0);
    assert.equal(v.deaths,0);
    assert.equal(v.hp,150);
  }
});

test('only a confirmed winning team or active scoring player can settle a live or restored match',()=>{
  const g=peer('guest'),r=g.add('host',40,32,40);
  const result={t:'matchEnd',winnerId:'host',name:'stale'};
  g.MODES_BY_ID.ffa.scoreToWin=20;
  const valid=()=>g.roomCombat.resultMatches(result,g.net.matchScores,g.net.authPlayers);
  assert.equal(valid(),false);
  r.kills=20;r.name='Winner';assert.ok(valid());assert.equal(result.name,r.name);
  r.queued=true;assert.equal(valid(),false);
  g.MODES_BY_ID.tdm={teams:true,scoreToWin:40};g.net.matchMode='tdm';
  result.team='red';result.scores={red:40,blue:0};
  assert.equal(valid(),false);
  g.net.matchScores={red:40,blue:39};assert.ok(valid());
  assert.deepEqual(result.scores,g.net.matchScores);
});

function rocketShot(distance=30,head=false) {
  const a=shooting({weapon:'rpg',mode:'tdm',guest:true,distance,head});
  const rockets=a.h.enableRockets();
  a.shooter.gear={stamp:1,pair:['rpg','rifle']};
  a.shooter.slot=a.packet.slot=0;
  return {...a,rockets};
}

test('utility: a depleted suit cannot absorb more than the remaining armor; fire bypasses it',()=>{
  const h=peer();
  const frag={armor:100};
  assert.equal(h.exoDamage(frag,150,'frag'),87);
  assert.equal(frag.armor,37);
  const fire={armor:100};
  assert.equal(h.exoDamage(fire,20,'fire'),20);
  assert.equal(fire.armor,100);
  const rocket={armor:100};
  assert.equal(h.exoDamage(rocket,250,'rpg'),150);
  assert.equal(rocket.armor,0);
  const sunburst={armor:100};
  assert.equal(h.exoDamage(sunburst,90,'tianfa',true),52);
  assert.equal(sunburst.armor,62);
  const low={armor:5};
  assert.equal(h.exoDamage(low,100,'frag'),95);
  assert.equal(low.armor,0);
});

test('RPG: no hitscan or head multiplier; a delayed frame sweeps the first enemy exactly once',()=>{
  for(const head of [false,true])for(const distance of [3.9,4,30]){
    const {h,shooter,target,fire,rockets,packet}=rocketShot(distance+(head ? .24 : .3),head);
    target.hp=200;target.character='ashen';
    const farther=h.add('farther',10+distance+10,32,40);
    farther.team='blue';
    fire();assert.equal(target.hp,200);
    assert.equal(rockets.flights.size,1);
    assert.equal(shooter.roomGun.ammo.get('rpg:0'),0);
    packet.seq++;fire(1080);
    h.frame(1100);assert.equal(target.hp,200);
    h.frame(1900);
    assert.equal(target.hp,0);
    assert.equal(farther.hp,150);
    assert.equal(h.events.filter(m=>m.t==='hit').length,1);
    assert.equal(h.events.filter(m=>m.t==='rocketEnd').length,1);
    assert.equal(h.events.find(m=>m.t==='rocketEnd').burst,true);
    assert.equal(shooter.kills,1);
    assert.equal(rockets.flights.size,0);
  }
});

test('RPG: a direct player hit still breaks the nearest exposed layer',()=>{
  const a=rocketShot(10);
  a.fire();a.h.frame(1900);
  const edits=a.h.events.find(e=>e.t==='edits');
  assert.ok(edits);
  assert.equal(edits.cells.length,9);
  assert.ok(edits.cells.every(p=>p.y===31));
});

test('RPG: a foot shot kills a suited balanced enemy, direct beats splash, point blank still detonates',()=>{
  for(const range of [1.5,12]){
    for(const [character,hp] of [['cj',150],['ashen',200]]){
      const {h,ray,packet,fire,target,shooter}=rocketShot(range);
      const d=Math.hypot(range,ray.oy);
      ray.dx=range/d;ray.dy=-ray.oy/d;packet.pitch=Math.asin(ray.dy);
      Object.assign(target,{z:40.7,character,hp});
      h.exoArmor(target,100);
      fire();h.frame(1600);
      const hits=h.events.filter(m=>m.t==='hit');
      assert.equal(hits.length,1);
      assert.equal(hits[0].dmg,range===12?300:268);
      assert.equal(target.hp,Math.max(0,hp-(range===12?200:168)));
      assert.equal(target.armor,0);
      assert.equal(shooter.hp,150);
      assert.equal(h.events.filter(m=>m.t==='rocketEnd'&&m.burst).length,1);
      assert.equal(h.events.find(m=>m.t==='edits').cells.length,9);
    }
  }
});

test('RPG: a protected target and a teammate inside the actual blast radius are untouched',()=>{
  const {h,target,fire,shooter}=rocketShot(2);
  const ally=h.add('ally',11,32,40.5),spawn=h.add('spawn',11,32,40),enemy=h.add('enemy',12,32,41.4);
  ally.team='red';enemy.team=spawn.team='blue';spawn.shieldUntil=3000;
  fire();h.frame(1200);
  assert.deepEqual([ally.hp,spawn.hp,shooter.hp,target.hp],[150,150,150,0]);
  assert.deepEqual(h.events.filter(m=>m.t==='hit').map(h=>[h.target,h.dmg]),[['target',340],['enemy',260]]);
  assert.equal(h.events.filter(m=>m.t==='edits').length,1);
});

test('RPG: movement during flight, immunity, separate area damage and 100 armor',()=>{
  const {h,target,shooter,fire}=rocketShot(30);
  const ally=h.add('ally',16,32,40),shield=h.add('protected',18,32,40);
  ally.team='red';shield.team='blue';shield.shieldUntil=4000;
  const bystander=h.add('near',39.7,32,42.3),edge=h.add('edge',39.7,32,45.3);
  bystander.team=edge.team='blue';
  h.exoArmor(target,100,true);
  fire();h.frame(1400);assert.equal(target.hp,150);
  h.frame(1600);
  assert.deepEqual([target.hp,target.armor,bystander.hp,edge.hp,ally.hp,shield.hp,shooter.hp],[0,0,0,90,150,150,150]);
  assert.deepEqual(h.events.filter(m=>m.t==='hit').map(m=>[m.target,m.dmg]),[['target',340],['near',240],['edge',60]]);
  assert.equal(shooter.kills,2);
  assert.equal(h.events.filter(m=>m.t==='hit'&&m.target===target.id).length,1);
  const moving=rocketShot(30);
  moving.fire();moving.h.frame(1300);moving.target.z+=8;moving.h.frame(2800);
  assert.equal(moving.target.hp,150);
  const end=moving.h.events.find(m=>m.t==='rocketEnd');
  assert.ok(!end.contact&&!end.burst);
  assert.equal(end.point[0],106);
});

test('RPG: every role uses its current armor, including a one-block disguise and a prone target',()=>{
  for(const [character,hp] of [['cj',150],['ashen',200],['wolf',110],['steve',120]]){
    for(const armor of [0,100]){
      const {h,target,fire,ray}=rocketShot(25);
      Object.assign(target,{character,hp});
      if(character==='steve'){target.form=1;ray.oy=.85;target.z+=.45}
      if(armor)h.exoArmor(target,armor,true);
      fire();h.frame(1600);
      assert.equal(target.hp,0,character);
      assert.equal(target.armor||0,0);
      assert.deepEqual(h.events.filter(e=>e.t==='hit').map(e=>e.dmg),[340]);
    }
  }
  const {h,target,fire}=rocketShot(30);
  fire();target.bodyHeight=.6;target.prone=1;h.frame(1700);
  assert.equal(target.hp,150);
});

test('RPG: only the head is exposed behind a low wall; going prone takes away the last third',()=>{
  for(const height of [1.8,.6]){
    const {h,fire}=rocketShot(10);
    const near=h.add('near',19.7,32,42.3);
    near.team='blue';near.bodyHeight=height;
    h.rawBlock(19,32,41,2);
    fire();h.frame(1300);
    assert.equal(near.hp,height===1.8?70:150);
    assert.equal(h.getBlock(19,32,41),0);
    assert.deepEqual(h.events.filter(m=>m.t==='edits').map(m=>m.cells),[[{x:19,y:32,z:41}]]);
    assert.equal(h.getBlock(19,31,41),1);
  }
});

test('RPG: a wall protects for this impact, only the exposed plane breaks, protected blocks and crates survive',()=>{
  for(const material of [2,3,'crate','close']){
    const {h,target,fire}=rocketShot(material==='close'?5:12);
    const x=material==='close'?13:20;
    if(material==='crate')h.api.airdrop.receive({tier:1,revision:1,box:{x:x+1,y:32,z:40,hp:1000,phase:'ground',from:0,span:5000,ttl:5000,until:0}});
    else for(let j=0;j<2;j++)for(let y=32;y<=34;y++)for(let z=39;z<=41;z++)
      h.rawBlock(x+j,y,z,material==='close'?2:material);
    fire();h.frame(1510);
    assert.equal(target.hp,150);
    const edits=h.events.find(m=>m.t==='edits');
    if(material===2 || material==='close'){
      assert.equal(edits.cells.length,9);
      assert.ok(edits.cells.every(p=>p.x===x));
      for(let y=32;y<=34;y++)for(let z=39;z<=41;z++){
        assert.equal(h.getBlock(x,y,z),0);
        assert.equal(h.getBlock(x+1,y,z),2);
      }
    }else assert.equal(edits,undefined);
    if(material==='crate')assert.equal(h.api.airdrop.box.hp,1000);
    const end=h.events.find(m=>m.t==='rocketEnd');
    assert.equal(end.point[0],x);assert.equal(end.burst,true);
  }
});

test('RPG: launch and end survive duplicate delivery, switching host mid-flight and the shooter dying',()=>{
  const first=rocketShot(60);
  first.fire();first.h.frame(1473);
  const saved=JSON.parse(JSON.stringify(first.rockets.snapshot()));
  assert.equal(saved.live[0].distance,72*.4);
  const second=rocketShot(60);
  second.h.at(86000);
  second.rockets.restore(saved,true);
  second.rockets.restore(saved);
  second.shooter.hp=0;second.shooter.gear=null;
  second.h.frame(86300);assert.ok(second.target.hp>0);
  second.h.frame(86600);assert.equal(second.target.hp,0);
  second.rockets.restore(saved);
  second.h.frame(89000);
  assert.equal(second.h.events.filter(e=>e.t==='hit' && e.kill).length,1);
  assert.equal(second.shooter.kills,1);
  assert.equal(second.rockets.flights.size,0);
  const guest=peer('watcher'),client=guest.enableRockets();
  const shot=first.h.events.find(e=>e.t==='shot');
  Object.assign(guest.add(shot.id,10,32,40),{weapon:'rpg',gear:first.shooter.gear,slot:0});
  guest.handleNet({...shot,authoritative:true},'host');
  guest.handleNet({...shot,authoritative:true},'host');
  assert.equal(client.flights.size,1);
  guest.frame(1500);assert.equal(guest.events.length,0);
  const end=second.h.events.find(e=>e.t==='rocketEnd');
  guest.handleNet({...end,authoritative:true},'host');
  client.restore(saved);assert.equal(client.flights.size,0);
});

test('RPG: a late acknowledgement does not show the predicted rocket beyond a wall',()=>{
  const p=peer('guest'),api=p.enableRockets();
  const from=new Vector3(10,33,40),dir=new Vector3(1,0,0),uid='guest:shot:42';
  p.rawBlock(15,33,40,2);
  api.predict(uid,from,dir);p.frame(1200);
  assert.ok(api.flights.get(uid).hidden);
  api.receive({uid,owner:'guest',life:1,from:[10,33,40],dir:[1,0,0],distance:0});
  assert.ok(api.flights.get(uid).confirmed&&api.flights.get(uid).hidden);
  assert.equal(p.getBlock(15,33,40),2);
  api.receive({t:'rocketEnd',uid,point:[15,33,40],contact:true,burst:true});
  assert.equal(api.flights.size,0);
});

test('RPG: a delayed trigger overtaken by movement launches once from live authoritative feet, never a stale stream',()=>{
  for(const reason of ['expired','evicted','old stream','old life','too old','future','blocked']){
    const {h,d,ray,packet,fire,rockets,shooter}=rocketShot(30);
    d.body.pos.set(16,32,40);
    d.inputs[0].until=1073;
    d.seq=reason==='too old'?97:reason==='evicted'?63:10;
    if(reason==='evicted')d.inputs=[];
    if(reason==='old stream')ray.stream++;
    if(reason==='old life')packet.life++;
    if(reason==='future')ray.move=d.seq+3;
    if(reason==='blocked')d.body.form=1;
    shooter.fireClockOrigin=0;
    packet.shotAt=1073;
    packet.x=82; // A claimed origin on the other side of the target is never used.
    fire(2000);packet.seq++;fire(2010);
    const expected=['expired','evicted'].includes(reason);
    assert.equal(rockets.flights.size,+expected,reason);
    if(expected){
      assert.deepEqual(rockets.snapshot().live[0].from,[16,33.12,40]);
      h.frame(2500);
      assert.equal(shooter.kills,1);
      assert.equal(h.events.filter(e=>e.t==='rocketEnd').length,1);
    }
  }
});

test('RPG: mid-reload handoff preserves both tubes, cooldown and remaining time across clocks',()=>{
  const first=rocketShot();
  first.shooter.gear.pair=['rpg','rpg'];
  first.fire();
  first.h.roomGunState(first.shooter,{t:'reload',slot:0,weapon:'rpg',actionAt:1073,reload:0,reloadTotal:2});
  first.h.at(1373);
  const saved=first.h.roomAuthorityBag(first.shooter,1373);
  assert.deepEqual([saved.ammo[saved.index],saved.twinAmmo,saved.left,saved.rocketWait],[0,1,1700,.5]);
  const a=rocketShot();
  a.shooter.gear.pair=['rpg','rpg'];
  a.h.at(50000);a.h.roomAlignBag(a.shooter,saved,50000,200);
  a.h.roomGunState(a.shooter,{t:'state',slot:0,weapon:'rpg',actionAt:1573});
  const g=a.h.roomGunFor(a.shooter);
  assert.equal(g.rocketReady,50300);
  assert.equal(g.reload.until,3073);
  assert.equal(g.ammo.get('rpg:1'),1);
  a.packet.shotAt=3072;a.fire(51499);
  assert.equal(a.rockets.flights.size,0);
  a.packet.seq++;a.packet.shotAt=3073;a.fire(51500);
  assert.equal(a.rockets.flights.size,1);
  assert.equal(g.ammo.get('rpg:0'),0);
});

test('RPG: the room rejects an unearned launcher, wrong slot, an empty tube and firing the second tube before 800ms',()=>{
  const a=rocketShot();
  a.packet.slot=1;a.fire();
  a.shooter.gear=null;a.packet.slot=0;a.packet.seq++;a.fire();
  assert.equal(a.rockets.flights.size,0);
  a.shooter.gear={stamp:2,pair:['rpg','rpg']};a.packet.seq++;a.fire();
  const shoot=(slot,t)=>{
    a.packet.slot=a.shooter.slot=slot;a.packet.seq++;a.packet.shotAt=t;a.packet.shotId='guest:shot:'+t+':'+a.shooter.page;
    a.fire(t);
  };
  shoot(1,1872);assert.equal(a.rockets.flights.size,1);
  shoot(1,1873);assert.equal(a.rockets.flights.size,2);
  shoot(0,2700);assert.equal(a.rockets.flights.size,2);
  a.h.api.airdrop.end();assert.equal(a.rockets.flights.size,0);
});

test('RPG: a page refresh cannot refill an empty tube or lose the other tube, even with a new clock',()=>{
  const h=peer(),out=link(h,'guest'),ids=['host','guest'];
  h.rocketRoom(ids);
  const r=h.add('guest',10,32,40);
  const pair=['rpg','rpg'];
  Object.assign(r,{weapon:'rpg',slot:1,gear:{stamp:2,pair},bag:{...h.roomAuthorityBag(r,1000),index:10,
    grant:2,slots:pair,slot:1,twinAmmo:1}});
  const g=h.roomGunFor(r);
  g.ammo.set('rpg:1',0);g.rocketAt=130000;g.rocketReady=1800;
  h.roomGunState(r,{t:'reload',slot:1,weapon:'rpg',actionAt:130000,reload:0,reloadTotal:1});
  h.at(1250);
  h.netMqttProcess(joinPacket('guest',1,'',{clockAt:50,slot:0,reload:-1}),'guest',true);
  const {row}=out.data.map(s=>JSON.parse(s)).find(m=>m.t==='restoreSeat');
  assert.equal(row.slot,1);assert.equal(row.bag.slot,1);
  assert.deepEqual([row.bag.ammo[10],row.bag.twinAmmo,row.bag.rocketWait],[0,1,.55]);
  assert.equal(row.bag.left,1750);
  assert.equal(g.reload.until,1800);
  assert.equal(g.rocketReady,1800);
  assert.ok(!('rocketLoad' in row));
  const p=peer('guest'),back=link(p,'host');
  p.rocketRoom(ids);
  p.gun.rocketReady=1800;
  for(let t=1000;t<=2000;t+=16){p.at(t);p.roomNet.save.tick(t)}
  assert.equal(back.data.map(s=>JSON.parse(s)).filter(m=>m.t==='carry').length,0,'authority snapshots replace client inventory messages');
});

test('RPG: seven seats converge after a lost launch, replay on a new link and handoff during two flights',()=>{
  const ids=['host','guest','next','second','target','behind','watcher'];
  const peers=ids.map(id=>peer(id)),[h,shooter,next]=peers;
  const spawns=[[10,65],[10,40],[10,75],[10,50],[70,40],[72.5,50],[25,68]];
  for(const p of peers){
    p.rocketRoom(ids);
    ids.forEach((id,i)=>{
      const [x,z]=spawns[i],r=p.add(id,x,32,z);
      if(id===p.net.id)p.player.pos.set(x,32,z);
      r.team=i===4||i===5?'blue':'red';
      if(i===1||i===3)Object.assign(r,{weapon:'rpg',slot:0,gear:{stamp:1,pair:['rpg','rifle']}});
    });
    for(let x=70;x<=71;x++)for(let y=32;y<=34;y++)for(let z=49;z<=51;z++)p.rawBlock(x,y,z,2);
  }
  const connect=(a,p)=>{
    const out=link(a,p.net.id);
    out.compactEvents=true;
    link(p,a.net.id);
    return out;
  };
  const send=(a,p,out)=>{
    for(const record of out.data.splice(0)){
      p.roomInbound(a.net.id,record);p.roomInbound(a.net.id,record);
    }
  };
  const paths=peers.slice(1).map(p=>connect(h,p));
  const old=[];
  for(const index of [1,3]){
    const id=ids[index],r=h.net.authPlayers.get(id),d=h.roomSpawnDrive(r,false);
    r.page=peers[index].page;
    const shot={t:'shot',aim:1,life:1,epoch:h.net.epoch,generation:1,seq:1,shotAt:1000,weapon:'rpg',
      slot:0,shotId:id+':shot:1:'+r.page,yaw:-Math.PI/2,pitch:0,ray:{stream:d.stream,move:0,dx:1,dy:0,dz:0,ox:0,oy:1.12,oz:0,ads:1,touch:false}};
    peers[index].fired(shot);
    if(index===1)shooter.api.rockets.predict(shot.shotId,new Vector3(10,33.12,40),new Vector3(1,0,0));
    h.netMqttProcess(shot,id,true);h.netMqttProcess({...shot,seq:2},id,true);
    h.roomGunState(r,{t:'reload',weapon:'rpg',slot:0,reload:0,actionAt:1000});
    assert.equal(h.roomGunFor(r).ammo.get('rpg:0'),0);
  }
  assert.equal(h.api.rockets.flights.size,2);
  for(const [i,out] of paths.entries()){
    const p=peers[i+1];
    assert.equal(out.recentGame.items.length,2);
    old.push(...out.data);
    if(i===5)out.data.length=0; // ordered sends were queued when the old link failed
    send(h,p,out);
    if(i===5 || i===0){
      const fresh=connect(h,p);
      fresh.data.push(...out.recentGame.items.map(m=>m.text));
      send(h,p,fresh);
    }
    assert.equal(p.api.rockets.flights.size,2);
  }
  for(const p of peers)p.frame(1450);
  const live=structuredClone(h.api.rockets.snapshot());
  assert.deepEqual(live.live.map(m=>m.distance),[32.4,32.4]);
  const load=h.roomAuthorityBag(h.net.authPlayers.get('guest'),1450);
  const links=new Map();
  for(const p of peers){
    p.net.hostId=p.roomNet.hostId='next';p.net.hostTerm=p.roomNet.control.term=4;
    p.roomNet.role=p===next?'host':'player';
    p.roomNet.links.clear();p.roomResetTimeline();
  }
  for(const p of peers)if(p!==next)links.set(p,connect(next,p));
  next.api.rockets.restore(live);
  next.roomAlignBag(next.net.authPlayers.get('guest'),load,1450);
  const g=next.roomGunFor(next.net.authPlayers.get('guest'));
  assert.equal(g.ammo.get('rpg:0'),0);assert.equal(g.reload.finishAt,3000);
  next.frame(2100);
  for(const [p,path] of links){
    send(next,p,path);
    for(const raw of old)p.roomInbound('next',raw);
  }
  for(const p of peers){
    p.netDrainEdits();p.frame(2400);
    assert.equal(p.api.rockets.flights.size,0);
    assert.equal(p.net.matchScores.red,1);
    assert.equal(p.net.authPlayers.get('guest').kills,1);
    assert.equal(p.net.authPlayers.get('target').deaths,1);
    assert.equal(p.net.authPlayers.get('behind').hp,150);
    assert.deepEqual(p.events.filter(e=>e.t==='burst').map(e=>e.point[0]),[69.7,70]);
    for(let y=32;y<=34;y++)for(let z=49;z<=51;z++){
      assert.equal(p.getBlock(70,y,z),0);assert.equal(p.getBlock(71,y,z),2);
    }
  }
  assert.equal(next.events.filter(e=>e.t==='hit').length,1);
  assert.equal(next.events.filter(e=>e.t==='edits').length,2);
});

// A controlled burst above the normal three-box cap. Same seats, poses, input
// and simulated loss on both passes; only trigger presses differ. Each fast
// packet spends two 60 Hz ticks in flight in each direction.
test('RPG: 30 moving seats send launches and impacts only, with no extra position frames',t=>{
  const ids=Array.from({length:30},(_,i)=>i?'p'+i:'host');
  function run(fire){
    const all=ids.map(id=>peer(id)),[h,...guests]=all,paths=[];
    const ack=[],costs=[],stage=Array.from({length:190},()=>[]);
    let bytes=0,fast=0,drops=0,frames=0,events=0,peak=0,tails=0;
    for(const [i,p] of all.entries()){
      p.rocketRoom(ids,true);p.equip('rpg');p.gun.slot=0;p.gun.slots=['rpg','rifle'];
      p.player.pos.set(40,32,10+i*7);p.player.onGround=true;
      for(let z=0;z<224;z++)p.rawBlock(95,33,z,3);
      for(const [k,id] of ids.entries()){
        const r=p.add(id,40,32,10+k*7);
        Object.assign(r,{team:k%2?'red':'blue',weapon:'rpg',slot:0,gear:{stamp:1,pair:['rpg','rifle']}});
        r.page=all[k].page;r.wire=k+1;p.roomWireNumber(r);
      }
    }
    for(const p of guests){
      const id=p.net.id,r=h.net.authPlayers.get(id);
      const out=link(h,id),back=link(p,'host');
      out.compactEvents=true;
      h.roomSpawnDrive(r,false);h.roomDriveSync(r);p.roomApplyBase(JSON.parse(out.data.pop()));
      paths.push({p,id,out,back});
    }
    function queue(i,raw,deliver,reliable=false){
      const size=typeof raw==='string'?Buffer.byteLength(raw):raw.byteLength;
      bytes+=size;
      if(typeof raw!=='string'&&!reliable){
        fast+=size;frames++;
        if(frames%20===0){drops++;return}
      }
      stage[i+2].push(()=>deliver(raw));
    }
    const cmd={...movement,ix:0,iz:1,weapon:10,yaw:-Math.PI/2};
    for(let i=0;i<180;i++){
      const at=1000+i*1000/60;
      for(const p of all)p.at(at);
      const start=performance.now();
      for(const deliver of stage[i])deliver();
      for(const {p,id,out,back} of paths){
        p.step(cmd);
        if(i%2===0)queue(i,p.input(),buf=>h.roomReceiveBinary(out,buf));
        if(fire&&i===28)assert.ok(p.fireRocket());
        for(const data of back.data.splice(0)){
          // roomAttachView repeats unconfirmed steps on the ordered lane.
          if(typeof data!=='string')tails++;
          queue(i,data,d=>typeof d==='string'?h.roomInbound(id,d):h.roomReceiveBinary(out,d),true);
        }
      }
      if(fire&&i===28)assert.ok(h.fireRocket());
      h.frame(at);
      peak=Math.max(peak,h.api.rockets.flights.size);
      if(i%2===0)h.roomPublishWorld(at);
      for(const {out,p,back} of paths){
        for(const data of out.data.splice(0)){
          if(typeof data==='string'&&['shot','rocketEnd'].includes(JSON.parse(data)[0]))events++;
          queue(i,data,d=>p.roomInbound('host',d));
        }
        for(const buf of out.packets.splice(0))queue(i,buf,d=>{
          const before=p.prediction().ack;
          p.roomReceiveBinary(back,d);
          for(let n=before+1;n<=p.prediction().ack;n++)ack.push((i+2-(n-1))*1000/60);
        });
        p.frame(at);
      }
      costs.push(performance.now()-start);
    }
    for(const p of all){
      assert.equal(p.api.rockets.flights.size,0);
      assert.equal(p.events.filter(e=>e.t==='burst').length,fire?30:0);
    }
    assert.equal(peak,fire?30:0);
    assert.equal(events,fire?2*30*29:0);
    assert.equal(tails,fire?29:0);
    const pct=(xs,n)=>xs.sort((a,b)=>a-b)[Math.floor(xs.length*n)];
    const result={bytesPerSec:Math.round(bytes/3),fast,frames,drops,events,tails,
      ackMs95:Math.round(pct(ack,.95)),maxAckMs:Math.round(Math.max(...ack)),
      worstMs:+Math.max(...costs).toFixed(2),p95Ms:+pct(costs,.95).toFixed(2)};
    t.diagnostic(JSON.stringify({fire,...result}));
    return result;
  }
  const base=run(false),burst=run(true);
  for(const key of ['frames','drops','fast'])assert.equal(burst[key],base[key],key);
  assert.ok(burst.ackMs95<=base.ackMs95&&burst.ackMs95<150);
  assert.ok(burst.maxAckMs<=base.maxAckMs);
});

// The guest provides the viewed frame and intent only. The real host checks
// sight, owns the cast clock, advances the orb and publishes health.
function verdictMatch(distance=60) {
  const a=shooting({weapon:'tianfa',guest:true,mode:'tdm',distance});
  const {h,shooter,ray,target}=a;
  h.enableVerdict();
  shooter.gear={pair:['tianfa','tianfa'],stamp:2};
  shooter.slot=0;shooter.aim=1;
  a.d.body.onGround=true;
  let seq=0;
  function command(t,phase='track',extra={}) {
    h.at(t);h.roomPublishWorld(t);
    const n=h.frames.at(-1).n;
    const packet={...a.packet,t:'verdict',phase,uid:'v:guest:1',seq:++seq,stamp:t,slot:shooter.slot,
      scoped:true,target:target.id,targetLife:target.life,rim:.085,pitch:Math.atan2(-.522,distance),
      view:{...ray,a:n,b:n,move:a.d.seq},...extra};
    h.netMqttProcess(packet,shooter.id,true);
  }
  function charge() { for(let t=1300;t<=2100;t+=200)command(t); }
  const events=phase=>h.events.filter(e=>e.phase===phase);
  return {...a,command,charge,events,skill:h.api.verdict};
}

test('verdict: no release before 800ms; requires scope, one visible layer, ownership and full ammo',()=>{
  for(const reason of ['early','cancel','scope','two walls','smoke','ammo','gear','shield','out of scope','stale life']){
    const {h,shooter,target,charge,command,events,skill}=verdictMatch();
    if(reason==='scope')shooter.aim=0;
    if(reason==='two walls')for(const x of [40,41])h.rawBlock(x,33,40,1);
    if(reason==='smoke')h.api.throwables.smokeBetween=()=>true;
    if(reason==='gear')shooter.gear=null;
    if(reason==='shield')target.shieldUntil=5000;
    if(reason==='ammo')shooter.bag={life:1,grant:2,index:8,slots:shooter.gear.pair,slot:0,ammo:[0,0,0,0,0,0,0,0,7,1],twinAmmo:8};
    if(reason==='early') {
      command(1300);command(1700);command(2099,'cast');
    } else {
      charge();
      if(reason==='cancel')command(2110,'cancel');
      if(reason==='stale life')target.life++;
      command(2200,'cast',reason==='out of scope'?{yaw:0}:{});
    }
    assert.equal(events('flight').length,0,reason);
    assert.equal(skill.wait('guest'),0,reason);
    assert.equal(target.hp,150);
  }
});

test('verdict: the entire circular lens acquires and charges, including its outer edge',()=>{
  // Start and finish off the crosshair. The corner of the enclosing square
  // must not count even though both individual coordinates fit in the lens.
  for(const [x,y,inside] of [[.99,0,true],[-.99,0,true],[0,.99,true],[0,-.99,true],
    [.69,.69,true],[.78,.78,false],[1.01,0,false],[0,-1.01,false]]) {
    const {command,events}=verdictMatch();
    const view={yaw:-Math.PI/2+Math.atan(.085*x),pitch:Math.atan2(-.522,60)+Math.atan(.085*y)};
    for(let t=1300;t<=2100;t+=200)command(t,'track',view);
    assert.equal(events('ready').length,+inside,`at (${x},${y})`);
    command(2200,'cast',view);
    assert.equal(events('flight').length,+inside);
  }
  const a=verdictMatch();
  for(let t=1300;t<=2100;t+=200)a.command(t,'track',{yaw:-Math.PI/2+(t-1700)*.0002});
  assert.equal(a.events('warning').length,1);
  assert.equal(a.events('ready').length,1);
  a.command(2200,'cast',{yaw:-Math.PI/2+.09});
  assert.equal(a.events('flight').length,0);
  assert.equal(a.skill.wait('guest'),0);
});

test('verdict: locks in the scope, fires only on release and shares 30s across independent slots',()=>{
  const {h,charge,command,events,skill,shooter,target}=verdictMatch();
  charge();assert.equal(events('warning').length,1);assert.equal(events('ready').length,1);
  assert.equal(events('flight').length,0);
  command(2310,'cast',{yaw:-Math.PI/2+.06});
  assert.equal(events('flight').length,1);
  assert.equal(shooter.roomGun.ammo.get('tianfa:0'),0);
  assert.equal(shooter.roomGun.ammo.get('tianfa:1')??8,8);
  assert.equal(skill.wait('guest'),30000);
  shooter.slot=1;
  command(2400,'track',{uid:'v:guest:2'});
  command(2560,'cast',{uid:'v:guest:2'});
  assert.equal(events('flight').length,1);
  h.frame(2810);assert.equal(target.hp,150);
  assert.ok(Math.abs([...skill.flights.values()][0].p.x-40)<.01);
  target.z+=4;
  h.frame(3410);assert.equal(target.hp,0);assert.equal(shooter.kills,1);
  assert.equal(h.events.filter(e=>e.t==='sunburst').length,0);
  assert.equal(skill.wait('guest',32310),0);
});

test('heavy survives an ordinary body hit but not direct Verdict, even after fractional regeneration',()=>{
  const a=shooting({weapon:'tianfa',distance:8});
  a.h.enableDrop();
  a.shooter.gear={pair:['tianfa','smg']};a.shooter.slot=a.packet.slot=0;
  a.target.character='ashen';a.target.hp=200;a.fire();
  assert.equal(a.target.hp,20);
  const b=verdictMatch();
  b.target.character='ashen';b.target.hp=199.3;b.target.lastDamageAt=1000;
  b.h.exoArmor(b.target,100);
  b.charge();b.command(2310,'cast');b.h.frame(3420);
  assert.equal(b.target.hp,0);
});

test('verdict: first enemy intercepts, allies pass through, and a long frame still resolves one hit',()=>{
  const {h,charge,command,events,target,shooter}=verdictMatch();
  const friend=h.add('friend',15,32,40),enemy=h.add('enemy',32,32,40);
  friend.team='red';enemy.team='blue';
  charge();command(2101,'cast');h.frame(3400);h.frame(4600);
  assert.deepEqual([friend.hp,enemy.hp,target.hp,shooter.hp,shooter.kills],[150,0,150,150,1]);
  assert.equal(events('end').length,1);
  assert.equal(h.events.filter(e=>e.t==='hit').length,1);
});

test('verdict: one wall triggers eight stacked bursts as one event per enemy; paving and allies survive',()=>{
  const {h,charge,command,events,target,shooter}=verdictMatch(16);
  h.rawBlock(24,33,40,1);
  const ally=h.add('ally',24,32,40),edge=h.add('edge',24,32,42.5),out=h.add('out',24,32,43);
  ally.team='red';edge.team=out.team='blue';
  charge();command(2101,'cast');h.frame(2600);h.frame(2900);
  assert.equal(events('flight').length,1);
  assert.deepEqual(h.events.filter(e=>e.t==='hit').map(e=>[e.target,e.dmg]),[['target',240],['edge',120]]);
  assert.deepEqual([target.hp,edge.hp,out.hp,ally.hp,shooter.hp,shooter.kills],[0,30,150,150,150,1]);
  assert.equal(h.events.filter(e=>e.t==='sunburst'&&e.charged).length,1);
  assert.ok(!h.events.some(e=>e.t==='edit'));
});

test('Tianfa: normal and charged bursts split equal blast damage equally, respect cover before edits',()=>{
  for(const charged of [false,true]){
    const a=shooting({weapon:'tianfa',mode:'tdm',distance:10});
    const {h,shooter,target}=a;
    h.enableDrop();
    const block={x:20,y:31,z:40,nx:0,ny:1,nz:0,dist:10},point={x:20.5,y:32,z:40.5};
    Object.assign(target,{x:point.x+(charged?2.625:0),z:point.z});
    h.exoArmor(target,100);
    const hidden=h.add('hidden',20.5,32,42.5);hidden.team='blue';
    for(let y=32;y<35;y++)h.rawBlock(20,y,41,2);
    h.api.airdrop.impact(shooter,require('../src/03-weapon-rules.js').byId.tianfa,block,1000,point,null,charged);
    assert.deepEqual([target.hp,target.armor,hidden.hp],[98,62,150]);
    assert.deepEqual(h.events.filter(e=>e.t==='hit').map(e=>[e.target,e.dmg]),[['target',90]]);
  }
});

test('verdict: handoff restores remaining flight and cooldown, never follows a new life or replays a launch',()=>{
  const old=verdictMatch();
  old.charge();old.command(2101,'cast');old.h.frame(2501);
  const data=JSON.parse(JSON.stringify(old.h.api.airdrop.snapshot()));
  const {h,target,skill,events}=verdictMatch();
  h.at(20000);h.api.airdrop.receive(data,true);
  assert.equal(skill.wait('guest'),29600);
  assert.equal(events('flight').length,0);
  target.life++;target.z+=10;
  h.frame(20300);
  const f=[...skill.flights.values()][0];
  assert.ok(f.lost);assert.equal(f.dest.z,40);
  h.frame(20800);
  assert.equal(skill.flights.size,0);assert.equal(target.hp,150);
  assert.equal(events('end').length,1);
  assert.ok(!h.events.some(e=>e.t==='sunburst'));
});

test('host ray tests: declared sniper range, standard head damage and no client-authored damage',()=>{
  const a=shooting();a.fire();assert.equal(a.target.hp,46); // 130 blocks: midway through the taper
  a.fire();assert.equal(a.target.hp,46);
  const farHead=shooting({distance:179,head:true});farHead.fire();assert.equal(farHead.target.hp,0);
  const b=shooting({distance:185});b.fire();assert.equal(b.target.hp,150);
  const c=shooting({weapon:'rifle',distance:8,head:true,mode:'tdm'});c.fire();assert.equal(c.target.hp,113);
  c.h.netMqttProcess({...c.packet,seq:2,t:'hit',target:'target',dmg:23},'host',true);
  assert.equal(c.target.hp,113);
});

test('Tianfa uses the exact floor contact and the displayed enemy life for splash, never the later feet',()=>{
  function ground(distance) {
    const a=shooting({guest:true,distance,weapon:'tianfa'});
    a.h.enableDrop();
    a.shooter.gear={pair:['tianfa','smg']};a.shooter.slot=a.packet.slot=0;
    a.d.body.onGround=true;
    // Actual floor contact = (20.96,32,40). The centre of this voxel is
    // outside splash range for a player seen at x=23.86.
    const d=Math.hypot(10.96,1.12);
    a.ray.dx=10.96/d;a.ray.dy=-1.12/d;
    a.packet.pitch=Math.asin(a.ray.dy);
    return a;
  }
  const a=ground(13.86);
  a.target.x+=3;a.fire(1170);
  const impact=a.h.events.find(e=>e.t==='sunburst');
  assert.ok(Math.abs(impact.point.x-20.96)<1e-6);
  assert.equal(a.target.hp,147);
  const far=ground(14.5);far.target.x-=2;far.fire(1170);
  assert.equal(far.target.hp,150);
  const respawn=ground(12);respawn.target.life++;respawn.fire(1170);
  assert.equal(respawn.target.hp,150);
  const direct=ground(10);direct.ray.dx=1;direct.ray.dy=0;direct.packet.pitch=0;
  direct.fire();assert.equal(direct.target.hp,0);
  assert.ok(!direct.h.events.some(e=>e.t==='sunburst'));
});

test('a tower eye ray clears a low rim, still hits a full wall, and cannot start beyond it',()=>{
  for(const guest of [false,true])for(const wall of [false,true]){
    const a=shooting({weapon:'rifle',guest,distance:12});
    a.ray.oy=1.62;a.ray.dy=-.04;a.ray.dx=Math.sqrt(1-.04**2);
    for(const z of [39,40]) {
      a.h.rawBlock(11,32,z,1);
      if(wall)a.h.rawBlock(11,33,z,1);
    }
    a.fire();
    assert.equal(a.target.hp,wall?150:127);
  }
  const invalid=shooting({guest:true,distance:8});invalid.ray.ox=2;invalid.fire();
  assert.equal(invalid.target.hp,150);
});

function joinPacket(id, seq, ticket, extra = {}) {
  return { t: 'join', page:'00000001', id, name: id, character: 'steve', x: 40, y: 32, z: 40, yaw: 0, pitch: 0,
    weapon: 'pistol', hp: 100, kills: 0, deaths: 0, life: 1, combat: 1, build: 0, autoName: false,
    generation: 1, seed: 7, epoch: 'testroom', seq, sid: seq, ticket, ...extra };
}

test('seat credentials are random, local, tab-stable and removed only on explicit leave', () => {
  const p = peer('solo'), key = p.netSessionKey('ABCDE');
  assert.equal(p.netReadSession('ABCDE'), null);
  const first = p.netNewSession();
  assert.match(first.id, /^bc_[0-9a-f]{16}$/);
  assert.match(first.ticket, /^t_[0-9a-f]{32}$/);
  assert.notEqual(p.netNewSession().ticket, first.ticket);
  p.netWriteSession('ABCDE', first);
  assert.deepEqual(p.netReadSession('ABCDE'), first);
  assert.equal(p.stores.sessionStore.getItem(key), JSON.stringify(first));
  assert.equal(p.stores.localStore.getItem(key), JSON.stringify(first));
  // Another tab may overwrite the shared copy; this tab keeps its own through refresh.
  const other = p.netNewSession();
  p.stores.localStore.setItem(key, JSON.stringify(other));
  assert.deepEqual(p.netReadSession('ABCDE'), first);
  // A damaged tab copy falls back to the valid durable copy.
  p.stores.sessionStore.setItem(key, '{broken');
  assert.deepEqual(p.netReadSession('ABCDE'), other);
  p.stores.sessionStore.setItem(key, JSON.stringify({ id: 'bad id!', ticket: 'x' }));
  p.stores.localStore.setItem(key, JSON.stringify({ id: 'bc_1234', ticket: '' }));
  assert.equal(p.netReadSession('ABCDE'), null);
  p.netWriteSession('ABCDE', first);
  p.netForgetSession('ABCDE');
  assert.equal(p.netReadSession('ABCDE'), null);
  p.net.ticket = 't_join'; assert.equal(p.netJoinPacket().ticket, 't_join');
});

test('a returning player with the seat ticket keeps the same record, score, role and queue position', () => {
  const h = peer('host'), wire = link(h, 'guest');
  h.at(1000);
  h.netMqttProcess(joinPacket('guest', 1, 't_ok'), 'guest', true);
  const r = h.net.authPlayers.get('guest');
  assert.ok(r && r.ticket === 't_ok');
  Object.assign(r, { team: 'blue', kills: 4, deaths: 2, weapon: 'rifle', hp: 73, seqIn: 120, stateIn: 230 });
  r.queued = true; h.net.joinQueue = ['guest'];
  const size = h.net.authPlayers.size, before = h.events.length;
  h.at(2000);
  // A reloaded page restarts its own counters, so the authenticated join must
  // still be accepted and open a fresh sequence stream.
  const fresh=link(h,'guest');
  h.netMqttProcess(joinPacket('guest', 1, 't_ok', { page:'00000002', x: 90, y: 80, z: 80, weapon: 'rifle' }), 'guest', true);
  assert.equal(r.seqIn, 1);
  assert.equal(r.stateIn, -1);
  h.netMqttProcess({ t: 'state', seq: 1, sid: 1, life: 1, epoch: 'testroom', generation: 1,
    x: 40, y: 32, z: 40, weapon: 'rifle' }, 'guest', true);
  assert.equal(r.stateIn, 1);
  Object.assign(r, { kills: 4, deaths: 2, team: 'blue', weapon: 'rifle', hp: 73, queued: true });
  h.net.joinQueue = ['guest'];
  assert.equal(h.net.authPlayers.size, size, 'reattach must not add a second seat');
  assert.equal(h.net.authPlayers.get('guest'), r);
  assert.deepEqual([r.team, r.kills, r.deaths, r.weapon, r.queued], ['blue', 4, 2, 'rifle', true]);
  assert.deepEqual(h.net.joinQueue, ['guest']);
  assert.equal(h.events.slice(before).some(p => p.t === 'join'), false, 'reattach is not announced as a newcomer');
  assert.equal(h.netMqttProcess(joinPacket('guest', 3, 't_wrong'), 'guest', true), true);
  assert.equal(h.net.authPlayers.get('guest'), r, 'wrong ticket never changes the seat');
  const out = fresh.data.map(s => JSON.parse(s));
  assert.ok(out.some(m => m.t === 'sessionReject' && m.to === 'guest'));
  assert.equal(r.kills, 4);
});

test('handoff tickets go only to the successor and survive compact roster packing', () => {
  const h = peer('host'), g = peer('succ'), wire = link(h, 'succ');
  const guest = h.add('guest', 40, 32, 40), succ = h.add('succ', 42, 32, 40);
  h.add('host',40,32,41);
  guest.ticket = 't_guest'; succ.ticket = 't_succ';
  h.netMqttRoster();
  assert.equal('tickets' in h.events.at(-1), false, 'heartbeat roster never exposes tickets');
  h.netMqttRoster('succ', true);
  const handoff = h.events.at(-1);
  assert.deepEqual(handoff.tickets, { guest: 't_guest' }, 'successor receives other seats only');
  const envelope = { t: 'authority', hostId: 'host', generation: 1, epoch: 'testroom', wireSeq: 1,
    packet: { ...handoff, generation: 1, epoch: 'testroom', authoritative: true } };
  const packed = JSON.parse(h.roomPackEvent(envelope));
  assert.ok(Array.isArray(packed));
  const unpacked = h.roomUnpackEvent(packed, 'host');
  assert.deepEqual(unpacked.packet.tickets, { guest: 't_guest' });
  g.handleNet(unpacked.packet, 'host');
  assert.equal(g.net.seatTickets.get('guest'), 't_guest');
  assert.equal(g.net.seatTickets.get('succ'), undefined);
});

test('a body that becomes stuck during ordinary play is repaired even without a voxel edit event', () => {
  const p = peer('solo');
  p.rawBlock(40, 32, 40, 1); p.rawBlock(40, 33, 40, 1);
  p.player.pos.set(40.5, 32.5, 40.5);
  assert.equal(p.bmReadPlayerRepairBox() && p.bmOverlaps({ x: 40.5, y: 32.5, z: 40.5, w: 0.3, h: 1.8 }), true);
  p.bmBeforePlayerRepair(1 / 60, 5000, true);
  const state = p.bmPlayerRepairState();
  assert.equal(state.status, 'repaired');
  assert.equal(state.blocked, false);
  assert.ok(Math.hypot(p.player.pos.x - 40.5, p.player.pos.z - 40.5) + Math.abs(p.player.pos.y - 32.5) <= 2.001);
  assert.equal(p.bmReadPlayerRepairBox() && p.bmOverlaps({ x: p.player.pos.x, y: p.player.pos.y, z: p.player.pos.z, w: 0.3, h: 1.8 }), false);
});

test('room host applies the game roster to incoming equipment and shots, including ladder changes', () => {
  const {h,shooter,packet,target} = shooting({weapon:'pistol',distance:8});
  let seq=0;
  const send=(t,weapon)=>{
    const at=1100+(++seq)*1500;
    h.at(at);
    h.netMqttProcess({...packet,t,weapon,seq,actionAt:at,shotAt:at,shotId:`host:shot:${seq}:${shooter.page}`},'host',true);
  };
  for (const mode of ['tdm','ffa','gungame','lockdown','moon']) {
    h.net.matchMode=mode;
    for (const id of ['revolver','machinepistol','doublebarrel','crossbow','knife']) {
      send('state',id);
      assert.notEqual(shooter.weapon,id);
      send('shot',id);
    }
  }
  h.net.matchMode='lockdown';
  shooter.pair=['rifle','smg'];
  send('state','pistol'); send('shot','pistol');
  assert.equal(shooter.weapon,'rifle');
  h.net.matchMode='gungame';
  shooter.kills=6;
  send('state','pistol'); send('shot','pistol');
  assert.equal(shooter.weapon,'sniper');
  assert.equal(target.hp,150);
  assert.equal(h.events.some(e=>e.t==='shot'),false);
  shooter.kills=7;
  send('state','pistol');
  assert.equal(shooter.weapon,'pistol');
  send('shot','pistol');
  assert.equal(h.events.filter(e=>e.t==='shot').length,1);
});

test('500 ms RTT with a late reliable trigger: validate the recorded feet and target rather than newer poses',()=>{
  const a=shooting({distance:179,guest:true});
  a.d.seq=31;a.d.body.pos.x+=12;a.d.body.pos.y-=14;
  a.ray.move=7;a.d.inputs.push({seq:7,x:10,y:32,z:40,height:1.8,speed:0,air:false,braced:false,at:1073,aimAt:500,aimWeapon:'sniper'});
  a.target.x+=6;
  a.fire(1533);assert.equal(a.target.hp,58); // 460 ms outbound + 40 ms on the return route
  a.fire(1534);assert.equal(a.target.hp,58);
  const expired=shooting({guest:true});expired.fire(1620);assert.equal(expired.target.hp,150);
});

test('historical cover, respawn and shot group: same pellets, one damage decision per pellet',()=>{
  const a=shooting({weapon:'rifle',distance:8});
  for (const [t,material] of [[999,1],[1050,0]]) {
    a.h.at(t);
    for (const z of [39,40]) a.h.block(14,33,z,material);
  }
  a.fire();assert.equal(a.target.hp,150);
  const b=shooting();b.target.life++;b.fire();assert.equal(b.target.hp,150);
  const c=shooting({weapon:'shotgun',distance:2});
  for(const z of [39,40]) c.h.block(11,33,z,1);
  c.fire();
  const impacts=c.h.events.filter(e=>e.t==='voxelHit');
  assert.equal(impacts.length,9);assert.equal(new Set(impacts.map(e=>e.hitId)).size,9);
  assert.ok(impacts.every(e=>e.amount===14));
  assert.equal(c.target.hp,150);
});

test('shotgun: predicted pellets agree with the room while moving, aiming and firing from the hip',()=>{
  for(const touch of [false,true])for(const [speed,ads] of [[0,0],[0,1],[5.4,0],[5.4,1]]){
    const {h,d,ray,packet,target,fire}=shooting({weapon:'shotgun',distance:8,guest:true,head:true});
    Object.assign(d.body,{onGround:true,groundSpeed:speed});
    Object.assign(ray,{ads,touch});
    Object.assign(target,{character:'ashen',hp:200});
    h.exoArmor(target,100,true);
    const predicted=[];
    localFireFixture(`
      ${section(combat,'function combatSpreadForShot','function combatApplyShotRecoil')}
      net.mode='mqtt';net.online=true;net.id='guest';
      netSend=m=>{if(m.t==='shot')m.shotId=id};
      gun.slots=['rifle','shotgun'];selectWeapon(WEAPONS.indexOf(WEAPON_BY_ID.shotgun),true,1);
      gun.cooldown=0;gun.viewAim=ads;
      player.onGround=true;player.groundSpeed=speed;player.vel=new THREE.Vector3();
      roomPrepareShot=w=>({width:combatSpreadForShot(w)});
      fireOnce();
    `,{
      id:packet.shotId,ads,speed,roomShotRandom:h.roomShotRandom,
      combatInputIsTouch:()=>touch,isScopeActive:()=>!!ads,combatClamp01:a=>a,
      camera:{updateWorldMatrix:noop,getWorldPosition:v=>v,getWorldDirection:v=>v.set(1,0,0)},
      combatRaycastSolid:(_,dir,range)=>{
        predicted.push(h.combatRayBody(target,1.8,10,32+ray.oy,40,dir.x,dir.y,dir.z,range));
        return {kind:'none',distance:range};
      }
    });
    fire();
    assert.equal(predicted.length,9);
    assert.equal(predicted[0].head,true);
    const hits=h.events.filter(e=>e.t==='hit');
    assert.deepEqual(hits.map(e=>e.head),predicted.filter(Boolean).map(p=>p.head));
    assert.ok(hits.length<9&&hits.length>0);
  }
});

test('shotgun: half cover stops four pellets, six body hits eliminate once even on replay',()=>{
  const partial=shooting({weapon:'shotgun',distance:6,guest:true});
  partial.d.body.onGround=true;
  partial.h.rawBlock(13,33,39,1);
  partial.fire();
  assert.equal(partial.h.events.filter(e=>e.t==='voxelHit').length,4);
  assert.deepEqual(partial.h.events.filter(e=>e.t==='hit').map(e=>e.dmg),[26,26,26,26,26]);
  assert.equal(partial.target.hp,20);
  assert.equal(partial.shooter.kills,0);
  for(const guest of [false,true]){
    const c=shooting({weapon:'shotgun',distance:6,guest});
    if(guest)c.d.body.onGround=true;
    c.ray.ads=0;
    c.fire();c.packet.seq++;c.fire();
    const hits=c.h.events.filter(e=>e.t==='hit');
    assert.deepEqual(hits.map(e=>e.health),[124,98,72,46,20,0]);
    assert.equal(new Set(hits.map(e=>e.eventId)).size,6);
    assert.equal(hits.filter(e=>e.kill).length,1);
    assert.equal(c.target.deaths,1);assert.equal(c.shooter.kills,1);
    assert.equal(c.shooter.roomGun.ammo.get('shotgun'),5);
  }
});

test('shotgun: precise close hits beat a full heavy suit, torso hits do not; no damage past the muzzle range',()=>{
  for(const guest of [false,true])for(const aim of [1.68,1.12]){
    const {h,target,shooter,packet,ray,d,fire}=shooting({weapon:'shotgun',distance:5,guest});
    if(d)d.body.onGround=true;
    Object.assign(target,{character:'ashen',hp:200});
    h.exoArmor(target,100,true);
    packet.pitch=Math.atan2(aim-1.62,5);
    Object.assign(ray,{oy:1.62,dx:Math.cos(packet.pitch),dy:Math.sin(packet.pitch),ads:0,touch:guest});
    fire();
    const head=aim===1.68;
    const hits=h.events.filter(e=>e.t==='hit');
    assert.deepEqual(hits.map(e=>e.dmg),Array(head?6:9).fill(head?52:26));
    assert.deepEqual([target.hp,target.armor,shooter.kills,target.deaths],[head?0:66,0,+head,+head]);
  }
  for(const distance of [10,18,19]){
    const {target,ray,fire}=shooting({weapon:'shotgun',distance});
    ray.ads=0;fire();
    if(distance===19)assert.equal(target.hp,150);
    else assert.ok(target.hp>0&&target.hp<150);
  }
});

test('changing a nickname preserves health and respawning uses the role maximum',()=>{
  const c=shooting({weapon:'pistol',distance:5,guest:true});
  c.shooter.hp=87;c.shooter.lastDamageAt=1000;
  c.h.at(1073);
  c.h.netMqttProcess({...c.packet,t:'state',name:'Fixture',seq:2},'guest',true);
  assert.equal(c.shooter.hp,87);
  c.shooter.hp=0;c.shooter.deathReported=true;c.shooter.deathEvent={life:c.shooter.life};
  c.shooter.deathAt=1000;c.h.at(11000);
  c.h.netMqttProcess({...c.packet,t:'respawn',life:c.shooter.life,seq:3},'guest',true);
  assert.equal(c.shooter.hp,150);
  assert.equal(c.h.netMqttPublic(c.shooter).name,'Fixture');
});

test('a live revision applies to the next accepted shot without resetting the room, HP or ammo',()=>{
  const {h,shooter,target,packet,fire}=shooting({weapon:'rifle',distance:6});
  fire();assert.equal(target.hp,127);
  const data=JSON.parse(JSON.stringify(require('../src/03-weapon-rules.js').defaults));
  data.revision=2;data.weapons.rifle.damage=28;
  data.weapons.shotgun.full=34;
  assert.equal(h.applyBalance(data),false);
  delete data.weapons.shotgun.full;
  assert.equal(h.applyBalance(data),false);
  data.weapons.shotgun.full=6;
  assert.equal(h.applyBalance(data),true);
  h.at(1200);
  h.netMqttProcess({...packet,seq:2,shotId:'host:shot:2:'+shooter.page,shotAt:1200},'host',true);
  assert.equal(target.hp,99);assert.equal(shooter.roomGun.ammo.get('rifle'),28);
  assert.equal(h.net.generation,1);assert.equal(h.net.epoch,'testroom');
});

test('ordered reload, fire and weapon switch retain their original timing through delivery jitter', () => {
  const { h, shooter, packet, fire } = shooting({weapon:'rifle', distance:8});
  fire();
  assert.equal(shooter.roomGun.ammo.get('rifle'),29);
  function action(type, seq, at, weapon, reload) {
    h.at(at+40);
    h.netMqttProcess({...packet, t:type, seq, actionAt:at, weapon, slot:shooter.pair.indexOf(weapon), x:10, y:32, z:40,
      reload, reloadTotal:1.85, reloadRounds:1},'host',true);
  }
  function trigger(seq, at, delivered, weapon) {
    h.at(delivered);
    h.netMqttProcess({...packet, seq, shotId:'host:shot:'+seq+':'+shooter.page, shotAt:at, weapon, slot:shooter.pair.indexOf(weapon)},'host',true);
    return shooter.lastTrigger===seq;
  }
  action('reload',2,1100,'rifle',0);
  assert.equal(trigger(3,1400,1600,'rifle'),false);
  action('reload',4,2950,'rifle',-1);
  assert.equal(trigger(5,2951,3100,'rifle'),true);
  assert.equal(shooter.roomGun.ammo.get('rifle'),29);
  action('state',1,3200,'pistol',-1);
  assert.equal(trigger(6,3210,3300,'pistol'),false);
  assert.equal(trigger(7,3420,3490,'pistol'),true);
  assert.equal(shooter.roomGun.ammo.get('pistol'),13);
});
