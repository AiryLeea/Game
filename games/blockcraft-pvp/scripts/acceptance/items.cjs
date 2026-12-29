'use strict';
const {run,pair,wait,stats}=require('./online.cjs');
const {place,award,setField,both}=require('./arena.cjs');
const A=require('node:assert/strict');
async function cast(p,kind,pitch,yaw){
  await wait(p,()=>!roomNet.control.paused&&isGameplayInputActive()&&!combatActionBlocked()&&!gun.cooldown);
  return p.evaluate(([kind,pitch,yaw])=>{
    const api=BC.api.throwables;
    api.choose(1,'fire');player.yaw=yaw;player.pitch=pitch;updateCamera(0);
    if(!api.equip(kind==='fire'?1:0)||api.held!==kind)throw Error('equip');
    if(mobileTest){touchPrimary(true);touchPrimary(false)}
    else{if(!api.press())throw Error('press rejected');api.release()}
  },[kind,pitch,yaw]);
}
async function test(browser){
  const [h,g]=await pair(browser),ps=[h,g];
  const [x,y,z]=await setField(h,g);
  await place(h,g,[x-12,y,z],[x,y,z]);await award(h,'guest',.92);
  await wait(g,()=>player.armor===100&&!spawnShieldActive());
  await cast(h,'frag',-.15,-Math.PI/2);
  await both(ps,p=>wait(p,()=>proof.hits.length&&proof.cells.length===9&&!net.pendingEdits.size));
  const gren=await both(ps,p=>p.evaluate(()=>[proof.hits.map(hit=>[hit.kind,hit.n,hit.hp,hit.armor]),proof.cells.length,roomNet.save.cursor().digest,health,player.armor]));
  console.log('grenade',JSON.stringify(gren));
  A.deepEqual(gren[0].slice(0,3),gren[1].slice(0,3));
  A.deepEqual(gren[1][0],[['frag',150,63,37]]);
  A.deepEqual(gren[1].slice(3),[63,37]);A.deepEqual(gren[0].slice(3),[150,0]);
  await place(h,g,[x-5.5,y,z+2],[x+1,y,z+2]);await award(h,'host',.96);
  await wait(h,()=>player.armor===100&&!spawnShieldActive());
  await cast(g,'fire',-.2,Math.PI/2);
  await both(ps,p=>wait(p,()=>proof.hits.filter(h=>h.kind==='fire').length>=3));
  const flames=await both(ps,p=>p.evaluate(()=>proof.hits.filter(h=>h.kind==='fire').slice(0,3).map(h=>[h.n,h.hp,h.armor])));
  console.log('flames',JSON.stringify(flames));
  for(const row of flames)A.deepEqual(row,[[20,130,100],[20,110,100],[20,90,100]]);
  await place(h,g,[x-12,y,z],[x+2,y,z+2]);
  await both(ps,p=>wait(p,()=>!BC.api.throwables.zones.size));
  await h.evaluate(([x,y,z])=>{
    const bots=BC.api.bots;
    bots.setRoomOption('roomTarget',4);
    const [bot,other]=bots.list.values();
    const r=net.authPlayers.get(bot.id);
    // Place a bot looking along the generated lane. The real sight, aiming,
    // attack, flight, player damage, and scoreboard callbacks do the rest.
    const init={x:x-3,y,z,weapon:'rpg',yaw:Math.PI/2,pitch:0,character:'cj',hp:150,
      ammo:1,shieldUntil:0,throwAt:1e9,jumpAt:1e9,grounded:true,onGround:true,cool:0,reactAt:0,thinkAt:0};
    Object.assign(bot,init);Object.assign(r,init);
    r.gear=bot.gear={pair:['rpg','rifle'],stamp:3};
    other.cool=other.throwAt=1e9;
    BC.on('frame',()=>{
      Object.assign(bot,{x:x-3,y,z,vy:0,grounded:true,strafe:0,strafeAt:1e9,jumpAt:1e9});
      other.thinkAt=other.cool=1e9;
    },-1);
    netMqttRoster();
  },[x,y,z]);
  await both(ps,p=>wait(p,()=>proof.hits.some(h=>h.kind==='rpg')&&proof.bursts.length>0,undefined,10000));
  const bot=await both(ps,p=>p.evaluate(()=>[proof.hits.filter(h=>h.kind==='rpg').map(h=>[h.n,h.hp,h.armor]),proof.bursts.length,proof.shots.length]));
  console.log('bot -> human',JSON.stringify(bot));
  for(const row of bot)A.deepEqual(row,[[[270,0,0]],1,1]);
  A.ok(await h.evaluate(()=>!alive&&deaths===1));
  await both(ps,stats);
}
run(test).catch(e=>{console.error(e.stack.slice(0,650));process.exitCode=1});
