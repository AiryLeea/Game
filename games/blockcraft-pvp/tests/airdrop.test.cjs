'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const rules=require('../src/03-weapon-rules.js');
const script=file=>fs.readFileSync(path.join(__dirname,'../src',file),'utf8');
function section(file,start,end){
  const text=script(file),a=text.indexOf(start),b=text.indexOf(end,a+1);
  assert.ok(a>=0&&b>a);
  return text.slice(a,b);
}
const blast=section('65-destruction.js','function blastOrigin','function fragTerrainCells')+
  section('50-player.js','function raycastVoxel','const highlight =');

function match(mode='tdm',online=false) {
  const events=[], hooks={}, cells=new Map(), people=new Map();
  const weapons=[...rules.items,...rules.relics];
  const gun={slots:['rifle','pistol'],slot:0,index:1,ammo:weapons.map(w=>w.mag),twinAmmo:0};
  const roomKit=r=>r.gear?.pair || r.pair || ['rifle','pistol'];
  const self={id:online?'host':'local',life:1,hp:150,team:'red'};
  if(online)people.set(self.id,self);
  const arena={active:false,contains:()=>true};
  const modes={active:mode,arena,activeDef:{teams:mode!=='ffa',ladder:mode==='gungame',scoreToWin:{tdm:40,ffa:20,moon:30,lockdown:25,gungame:8}[mode]}};
  const bots={list:new Map(),config:{airdrop:true}};
  const BC={api:{modes,bots,throwables:{solo:self}},flags:{},on:(name,fn)=>hooks[name]=fn,
    emit:(...args)=>events.push(args),clamp:(x,a,b)=>Math.min(b,Math.max(a,x))};
  const key=(x,y,z)=>(y*80+z)*80+x;
  const ctx={roomKit,BC,BC_WEAPON_RULES:rules,gun,WEAPONS:weapons,WEAPON_BY_ID:rules.byId,
    BC_THROW:require('../src/03-throw-rules.js'),WORLD:80,HEIGHT:32,PW:.3,MAX_HEALTH:150,
    AIR:0,WATER:4,LEAVES:7,CACTUS:22,VOXEL_GROUND:new Set([1,2]),worldPaving:new Set(),
    blockIndex:key,terrainHeight:()=>9,getBlock:(x,y,z)=>cells.get(key(x,y,z))??(y<=9?1:0),
    MODES_winnerId:null,MODES_scores:{red:0,blue:0},alive:true,player:{pos:{x:40,y:10,z:40}},
    net:{id:online?'host':null,hostId:'host',mode:online?'mqtt':null,authPlayers:people,
      online,authorityReady:online,matchMode:mode,localLife:1,eventSeq:0},
    roomNet:{},netMqttAuthority:(msg,to)=>events.push(['wire',msg,to]),netMqttQueueState(){},netMqttRoster(){},
    netSend:msg=>events.push(['send',msg]),combatNetState:()=>({t:'state',weapon:gun.slots[gun.slot],slot:gun.slot}),
    netMqttAdvanceHealth(){},
    netEnemies:(a,b)=>a!==b && people.get(a).team!==people.get(b).team,
    netMqttDamage:(a,b,damage)=>{b.hp-=damage},netMqttCommitCell:c=>c,
    voxelCanBreak:(x,y,z)=>!ctx.worldPaving.has(key(x,y,z)),
    performance:{now:()=>ctx.time},time:1000,bmSupply:null,
    combatIsLadderMode:()=>mode==='gungame',combatEnsureLifeSlots(){},combatReleaseGun(){},
    selectWeapon(i,silent,slot){gun.index=i;gun.slot=slot},updateCombatHud(){},combatBodyHeight:()=>1.8,
    combatModeAllowedFirearms:()=>rules.guns,combatRollLifeSlots(){gun.slots=['rifle','smg']},
    die:(name,id,info)=>{ctx.alive=false;events.push(['death',name,id,info]);hooks.death()},
    Math:Object.create(Math)};
  ctx.Math.random=()=>.18;
  vm.runInNewContext([script('49a-stance.js'),blast,script('95a-airdrop.js')].join('\n'),ctx,{filename:'95a-airdrop.js'});
  const api=BC.api.airdrop;
  const tick=(ms=0)=>{ctx.time+=ms;hooks.frame(.016,ctx.time,true)};
  const score=n=>{ctx.MODES_scores.red=n;for(let i=0;i<40;i++)tick()};
  const shoot=(id,count=1,r=null)=>{for(let i=0;i<count;i++)api.impact(r,rules.byId[id],{crate:ctx.bmSupply})};
  return {ctx,self,api,events,bots,tick,score,shoot,hooks,put:(x,y,z,type)=>cells.set(key(x,y,z),type)};
}

test('one drop per leading milestone, never on the winning point or in gun game',()=>{
  for(const [mode,expected] of Object.entries({tdm:3,ffa:1,lockdown:2,moon:2,gungame:0})){
    const {api,ctx,score,tick}=match(mode);
    const goal=ctx.BC.api.modes.activeDef.scoreToWin;
    for(let i=1;i<=goal;i++){
      score(i);
      const first=api.box;
      ctx.MODES_scores.blue=i;tick();
      assert.equal(api.box,first);
      assert.equal(api.tier,Math.min(expected,Math.floor(i/10)),mode+':'+i);
    }
  }
});

test('scaled rounds stretch the milestones, including when an earlier box was skipped',()=>{
  for(const [mode,base] of Object.entries({tdm:[10,20,30],ffa:[10],lockdown:[10,20],moon:[10,20],gungame:[]})){
    for(const scale of [2,3,4]){
      const {score,api,ctx,bots}=match(mode);
      const m=ctx.BC.api.modes;
      m.multiplier=scale;
      if(!m.activeDef.ladder)m.activeDef.scoreToWin*=scale;
      for(const [i,point] of base.entries()){
        score(point*scale-1);assert.equal(api.tier,i);
        score(point*scale);assert.equal(api.tier,i+1);
      }
      score(m.activeDef.scoreToWin);
      assert.equal(api.tier,base.length);
      if(mode==='moon'){
        api.reset();bots.config.airdrop=false;score(scale*10);
        bots.config.airdrop=true;score(scale*20-1);assert.equal(api.box,null);
        score(scale*20);assert.equal(api.tier,2);assert.ok(api.box);
      }
    }
  }
});
test('suit is a separate 20% drop, keeps both slots and repairs instead of stacking',()=>{
  for(const [roll,want] of [[0,'tianfa'],[.2999,'tianfa'],[.3,'jufeng'],[.5999,'jufeng'],[.6,'rpg'],[.7999,'rpg'],[.8,'exo'],[.999,'exo']]){
    const {ctx,self,api,score,tick,shoot,events}=match('tdm',true);
    score(10);tick(5000);ctx.Math.random=()=>roll;shoot('rifle',44,self);
    assert.equal(events.find(e=>e[0]==='dropAward')[1],want);
    if(want!=='exo')continue;
    assert.deepEqual(ctx.gun.slots,['rifle','pistol']);
    assert.deepEqual([self.armor,ctx.player.armor,ctx.player.jetLeft],[100,100,3]);
    ctx.player.armor=self.armor=21;
    api.grantLocal({id:self.id,life:1,stamp:1,weapon:'exo'});
    assert.equal(ctx.player.armor,21);
    score(20);tick(5000);shoot('rifle',44,self);
    assert.equal(ctx.player.armor,100);
    api.end();assert.equal(ctx.player.armor,0);assert.equal(self.armor,0);
  }
});
test('a suit can be worn with a relic and does not invalidate the saved gear grant',()=>{
  const {ctx,api,score,tick,shoot,self}=match('tdm',true);
  score(10);tick(5000);shoot('rifle',44,self);
  const old=api.grant;
  score(20);tick(5000);ctx.Math.random=()=>.9;shoot('rifle',44,self);
  assert.equal(ctx.gun.slots[0],'tianfa');assert.equal(api.grant,old);
  assert.equal(api.bagAllowed(self,{...ctx.gun,life:1,grant:old}),true);
  assert.equal(ctx.player.armor,100);
});

test('RPG: both sights sit over the centre of the barrel and the complete warhead comes off together',()=>{
  const art=require('../src/59-airdrop-art.js');
  const parts=art.parts('rpg'),{front,rear,height,mouth}=art.launcher;
  assert.equal(parts.length,4);
  const seated=art.parts('rpg',true);
  assert.equal(seated.length,2);
  for(const [name,attached] of [['shell','round'],['light','charge']]){
    const combined=seated.find(m=>m.name===name),body=parts.find(m=>m.name===name),piece=parts.find(m=>m.name===attached);
    for(const attr of ['position','color','normal'])assert.deepEqual(combined[attr],body[attr].concat(piece[attr]));
    assert.deepEqual(combined.index,body.index.concat(piece.index.map(i=>i+body.position.length/3)));
  }
  const points=name=>{
    const mesh=parts.find(m=>m.name===name),a=mesh.position;
    assert.ok(mesh.index.every(n=>n>=0&&n*3<a.length));
    assert.ok(a.every(Number.isFinite)&&mesh.normal.every(Number.isFinite));
    return Array.from({length:a.length/3},(_,i)=>a.slice(i*3,i*3+3));
  };
  const light=points('light'),shell=points('shell');
  // The tail sits inside the barrel; only its narrow shaft crosses the lip.
  const round=points('round'),shaft=round.filter(p=>p[0]>=mouth);
  assert.ok(shaft.length&&shaft.every(([,y,z])=>Math.hypot(y,z)<.2));
  assert.ok(round.some(([x,y,z])=>x<mouth && Math.hypot(y,z)>.5));
  assert.ok(Math.min(...points('charge').map(p=>p[0]))<mouth-2);
  for(const x of [front,rear]){
    const upper=shell.filter(p=>Math.abs(p[0]-x)<.06&&p[1]>height);
    assert.ok(upper.length>0);
    const z=upper.map(p=>p[2]);
    assert.ok(Math.abs(Math.min(...z)+Math.max(...z))<1e-6);
  }
  const colors=parts.find(m=>m.name==='light').color;
  const tip=light.filter((p,i)=>Math.abs(p[0]-front)<.06&&colors[i*3]===1);
  assert.ok(tip.length>0);
  for(const k of [1,2])assert.ok(Math.abs(tip.reduce((s,p)=>s+p[k],0)/tip.length-(k===1?height:0))<1e-6);
});

test('RPG: obtaining a second tube reports its slot even when the held model is already the same',()=>{
  const {ctx,api,events}=match('tdm',true);
  const award=(slot,stamp,life=1)=>api.grantLocal({id:'host',life,slot,stamp,weapon:'rpg',
    pair:slot?['rpg','rpg']:['rpg','pistol']});
  award(0,1);ctx.gun.ammo[10]=0;
  award(1,2);award(1,2);award(0,3,0);
  assert.deepEqual(events.filter(m=>m[0]==='send'),[['send',{t:'state',weapon:'rpg',slot:1}]]);
  assert.deepEqual([ctx.gun.slot,ctx.gun.ammo[10],ctx.gun.twinAmmo],[1,1,0]);
});

test('RPG: a team switch retires its drop, still allows a new box, and rejects a past life after respawn',()=>{
  const {api,ctx,hooks}=match('tdm',true);
  const grant={id:'host',life:1,slot:0,weapon:'rpg',stamp:1};
  api.grantLocal(grant);hooks.teamChanged('host');
  api.grantLocal(grant);assert.ok(!ctx.gun.slots.includes('rpg'));
  api.grantLocal({...grant,stamp:2});assert.ok(ctx.gun.slots.includes('rpg'));
  hooks.death();ctx.net.localLife++;
  api.grantLocal({...grant,stamp:3});assert.ok(!ctx.gun.slots.includes('rpg'));
  api.end();api.grantLocal({...grant,life:2});assert.ok(ctx.gun.slots.includes('rpg'));
});

test('RPG replaces the regular slot, cannot enter the ladder, and remains a separate drop from armor',()=>{
  assert.equal(rules.guns.includes('rpg'),false);
  assert.equal(rules.allows('gungame','rpg',0,['rpg']),false);
  assert.equal(rules.allows('lockdown','rpg',0),false);
  assert.equal(rules.allows('lockdown','rpg',0,['rpg']),true);
  const {ctx,api,score,tick,shoot,self}=match('tdm',true);
  score(10);tick(5000);shoot('rifle',44,self);
  const g=ctx.gun;
  assert.equal(g.slots[g.slot],'tianfa');
  g.ammo[8]=5;g.slot=self.slot=1;g.index=0;self.weapon='pistol';
  score(20);tick(5000);ctx.Math.random=()=>.7;shoot('pistol',34,self);
  assert.deepEqual(Array.from(g.slots),['tianfa','rpg']);
  assert.equal(g.ammo[8],5);
  assert.equal(g.ammo[10],1);
  assert.ok(api.bagAllowed(self,{...g,life:1,grant:2}));
  api.clearActor(self);api.localClear();
  assert.ok(!self.gear&&g.slots.every(id=>!rules.relic(id)));
});

test('unmarked crate has no collision or damage until the five-second impact; then falls and expires',()=>{
  const {api,ctx,score,tick,put,shoot}=match();
  score(10);const b=api.box;
  assert.ok(Math.hypot(b.x-40,b.z-40)>=14);
  assert.equal(b.hp,1000);
  tick(4999);assert.equal(ctx.bmSupply,null);
  tick(1);assert.equal(ctx.bmSupply,b);
  shoot('tianfa');shoot('jufeng');shoot('rpg');assert.equal(b.hp,1000);
  shoot('rifle',2);assert.equal(b.hp,954);
  for(let i=-1;i<=0;i++)for(let j=-1;j<=0;j++)put(b.x+i,b.y-1,b.z+j,0);
  tick(10);assert.equal(b.phase,'fall');assert.equal(ctx.bmSupply,null);
  tick(900);assert.equal(b.y,9);assert.equal(ctx.bmSupply.hp,954);
  tick(59090);assert.equal(api.box,null);assert.equal(ctx.bmSupply,null);
  tick(1000);assert.equal(api.box,null);
});

test('ground, accessible mountaintop and paving qualify; canopy, water and buildings do not',()=>{
  const {ctx,api,put}=match();
  assert.equal(api.canLand(8,10,8),true);
  for(const b of [4,7,22,6,12,0]){put(8,9,8,b);assert.equal(api.canLand(8,10,8),false)}
  put(8,9,8,6);ctx.worldPaving.add(ctx.blockIndex(8,9,8));assert.equal(api.canLand(8,10,8),true);
  put(7,23,7,7);assert.equal(api.canLand(8,10,8),false);
  ctx.terrainHeight=()=>18;
  for(let x=14;x<16;x++)for(let z=14;z<16;z++)put(x,18,z,1);
  assert.equal(api.canLand(15,19,15),true);
});

test('crush is an environment death, delayed damage from a past life gives nobody the reward',()=>{
  const {api,ctx,events,score,tick,self}=match();
  score(10);const b=api.box;
  Object.assign(ctx.player.pos,{x:b.x,y:b.y,z:b.z});
  tick(5000);assert.equal(ctx.alive,false);
  assert.equal(events[0][3].environment,true);assert.equal(ctx.MODES_scores.red,10);
  ctx.alive=true;self.life++;b.hp=10;
  api.throwable({kind:'frag',pos:[b.x,b.y+1,b.z+1],owner:self.id,life:self.life-1},ctx.time);
  assert.equal(api.box,null);assert.equal(events.some(e=>e[0]==='dropAward'),false);
});

test('repeated identical rolls preserve the first magazine; only an earned slot can be restored',()=>{
  const {ctx,api,score,tick,shoot,self}=match('tdm',true);
  assert.equal(rules.guns.length,8);
  assert.equal(rules.allows('tdm','tianfa',0),false);
  assert.equal(rules.allows('gungame','tianfa',0,['tianfa']),false);
  const g=ctx.gun;
  score(10);tick(5000);shoot('rifle',44,self);
  assert.equal(g.slots[0],'tianfa');
  g.ammo[g.index]=3;g.slot=self.slot=1;g.index=0;self.weapon='pistol';
  score(20);tick(5000);shoot('pistol',34,self);
  assert.deepEqual(Array.from(g.slots),['tianfa','tianfa']);assert.equal(g.ammo[g.index],8);assert.equal(g.twinAmmo,3);
  const bag={...g,life:1,grant:api.grant};assert.equal(api.bagAllowed(self,bag),true);
  assert.equal(api.bagAllowed({...self,gear:null},bag),false);
  assert.equal(api.bagAllowed(self,{...bag,life:2}),false);
  api.end();assert.ok(g.slots.every(id=>!rules.relic(id)));
});

test('snapshot resumes the remaining time and cracks; stale packets cannot resurrect a broken crate',()=>{
  const one=match('tdm',true),two=match('tdm',true);
  one.score(10);one.tick(3750);
  two.ctx.time=90000;two.api.receive(one.api.snapshot(),true);two.tick(1249);
  assert.equal(two.api.box.phase,'incoming');
  two.tick(1);assert.equal(two.api.box.phase,'ground');
  two.shoot('sniper',2,two.self);two.tick(400);const before=two.api.snapshot();
  assert.equal(before.box.hp,770);
  one.api.receive(before,true);one.shoot('sniper',7,one.self);assert.equal(one.api.box,null);
  one.api.receive(before);assert.equal(one.api.box,null);
  one.bots.config.airdrop=false;one.score(20);one.bots.config.airdrop=true;one.tick();
  assert.equal(one.api.box,null);one.score(30);assert.equal(one.api.tier,3);
});

test('sunburst preserves paving, self and allies, damages enemies inside three metres only',()=>{
  const {api,ctx,self,events}=match('tdm',true);
  const targets=[['near','blue',40],['far','blue',42],['out','blue',43],['ally','red',40]];
  for(const [id,team,x] of targets)ctx.net.authPlayers.set(id,{id,team,x,y:10,z:40,hp:150});
  ctx.worldPaving.add(ctx.blockIndex(40,9,40));
  api.impact(self,rules.byId.tianfa,{x:40,y:9,z:40,nx:0,ny:1,nz:0},ctx.time,{x:40,y:10,z:40});
  const hp=id=>ctx.net.authPlayers.get(id).hp;
  assert.equal(hp('near'),60);assert.equal(hp('far'),120);
  assert.equal(hp('out'),150);assert.equal(hp('ally'),150);assert.equal(self.hp,150);
  assert.equal(events.length,1);assert.equal(events[0][1].t,'sunburst');
});
