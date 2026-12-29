/* Deterministic input edges and pose state. No DOM, network or wall clock in
   simulation: a replay consumes the same command exactly once. */
'use strict';
const FORM_BLOCK=1, FORM_AIR=2, ROLE_PRONE=1, ROLE_BLOCK=2, ROLE_RELEASE=3, ROLE_TILE=32;
const EXO=Object.freeze({armor:100,speed:1.2,heal:8,hold:.25,flight:3,rise:5.4});
const ROLE_BODY_FIELDS=['prone','crawl','form','tile','blockWait','airWait','glideLeft','gridStep','jumpBase',
  'armor','jetLeft','jetHold','jetActive'];
function exoStop(b){
  if(b.jetActive){
    if(b.vel)b.vel.y=Math.min(0,b.vel.y);
    if(Number.isFinite(b.vy))b.vy=Math.min(0,b.vy);
  }
  b.jetActive=b.jetHold=0;
}
function exoMax(b){
  return BC.api.rules?.stats(b)?.armor ?? EXO.armor;
}
function exoArmor(b,value,refill=false){
  if(!b||!Number.isFinite(value))return;
  const before=b.armor||0, equipped=before>0;
  b.armor=Math.max(0,Math.min(exoMax(b),value));
  if(!b.armor){
    if((equipped || b.jetActive) && !BC.api.rules?.stats(b)?.jet){exoStop(b);b.jetLeft=0;}
  }else if(!equipped||refill)b.jetLeft=EXO.flight;
}
// A suit can only absorb its remaining points. The rest, including any
// fractional-regeneration overflow, always goes to the current life.
function exoAbsorbed(armor,amount,weapon,blast=false){
  if(!(armor>0) || weapon==='fire')return 0;
  let share=1;
  if(weapon==='rpg')share=.40;
  else if(weapon==='frag' || (weapon==='tianfa' && blast))share=.42;
  return Math.min(armor,Math.round(amount*share));
}
function exoDamage(b,amount,weapon,blast=false){
  const used=exoAbsorbed(b.armor,amount,weapon,blast);
  if(used)exoArmor(b,b.armor-used);
  return amount-used;
}
function exoJet(b,held,h){
  const free=BC.api.rules?.stats(b)?.jet;
  if(!b.armor&&!free)return false;
  if(b.onGround||free)b.jetLeft=EXO.flight;
  if(!held||b.form||b.prone||b.crawl||b.swimming||b.sliding||b.jetLeft<=1e-7){
    exoStop(b);return false;
  }
  b.jetHold=Math.min(EXO.hold,(b.jetHold||0)+h);
  if(b.onGround||b.jetHold<EXO.hold-1e-7)return false;
  b.jetActive=1;
  b.jetLeft=free?EXO.flight:Math.max(0,b.jetLeft-h);
  return true;
}
let roleQueued=0;
function roleReset(b) {
  for(const k of ROLE_BODY_FIELDS)b[k]=0;
  b.exoGrant=0;
}
function roleCopy(b,source) {
  for(const k of ROLE_BODY_FIELDS)b[k]=Number.isFinite(source[k])?source[k]:0;
}
// Send relative times on reliable changes, not on every position frame.
function roleTimers(b) {
  return b.form||b.airWait||b.blockWait ?
    [b.blockWait||0,b.airWait||0,b.glideLeft||0,b.gridStep||0,b.jumpBase||0] : undefined;
}
function roleResumeTimers(b,elapsed){
  if(!Array.isArray(b.timers)||b.timers.length!==5||!b.timers.every(Number.isFinite))return;
  const [block,air,glide,grid,base]=b.timers;
  b.blockWait=Math.max(0,block-elapsed);b.airWait=Math.max(0,air-elapsed);
  b.glideLeft=b.form===FORM_AIR?Math.max(0,glide-elapsed):0;
  b.gridStep=Math.max(0,grid-elapsed);b.jumpBase=base;
}
function roleClearMotion(b,m) {
  exoStop(b);
  b.vel.set(0,0,0);
  b.groundSpeed=m.jumpHold=m.jumpBuffer=m.coyote=m.slideTime=m.airCarry=0;
  b.sliding=b.swimming=b.sprinting=false;
}
function roleRelease(b,m) {
  if(!b.form)return;
  const gap=BC.api.rules?.stats(b)?.formGap;
  if(b.form===FORM_AIR)b.airWait=gap ?? 10;
  else b.blockWait=gap ?? 15;
  b.form=b.tile=b.gridStep=b.glideLeft=0;
  roleClearMotion(b,m);
  b.prone=b.crawl=playerCanStand(0,b)?0:1;
  b.bodyHeight=b.prone ? .6 : PH;
  b.crouching=!!b.prone;
}
function roleTick(b,dt) {
  if(b.blockWait>0)b.blockWait=b.blockWait<=dt+1e-8?0:b.blockWait-dt;
  if(b.airWait>0)b.airWait=b.airWait<=dt+1e-8?0:b.airWait-dt;
}
function roleCrawl(b,role,dt){
  if(!b.prone&&!b.crawl)return;
  if(!b.prone&&!playerCanStand(0,b))b.prone=1;
  const next=(b.crawl||0)+(b.prone?dt/role.down:-dt/role.up);
  b.crawl=next<1e-7?0:next>1-1e-7?1:next;
  b.bodyHeight=b.crawl===1 ? .6 : Math.min(b.prone?b.bodyHeight:PH,PH-1.2*b.crawl);
  b.crouching=!!b.crawl;
}
function roleHint(text,effects){
  if(effects && typeof toast==='function')toast(text);
}
function roleTryBlock(b,m,effects){
  if(b.blockWait>0){roleHint('方块拟态还要等 '+Math.ceil(b.blockWait)+' 秒',effects);return false}
  if(!b.onGround || b.swimming || b.sliding || b.fly)return false;
  const p=b.pos,x=Math.floor(p.x)+.5,z=Math.floor(p.z)+.5,y=Math.round(p.y);
  if(Math.abs(p.y-y)>.08 || !roleGridFree(x,y,z) || !Number.isFinite(bmSupportAt(x,y,z,.5,.05))){
    roleHint('这里放不下方块',effects);return false;
  }
  p.set(x,y,z);
  roleClearMotion(b,m);
  b.form=FORM_BLOCK;b.bodyHeight=1;b.crouching=false;b.tile=GRASS;
  b.crawl=b.prone=b.gridStep=0;
  return true;
}
function roleGridFree(x,y,z){
  if(x<1.2||z<1.2||x>WORLD-1.2||z>WORLD-1.2)return false;
  const a=BC.api.modes?.arena;
  if(a?.active&&!a.contains(x,z))return false;
  return !bmOverlaps({x,y,z,w:.5,h:1});
}
function roleMoveForm(b,m,cmd,dt,wx,wz){
  const p=b.pos,v=b.vel;
  if(b.form===FORM_AIR){
    const h=Math.min(dt,b.glideLeft);
    if(!wx&&!wz){wx=-Math.sin(cmd.yaw);wz=-Math.cos(cmd.yaw)}
    moveAxis('x',wx*8*h,b);moveAxis('z',wz*8*h,b);
    clampPlayerArena(v,b);
    p.x=Math.max(1.2,Math.min(WORLD-1.2,p.x));p.z=Math.max(1.2,Math.min(WORLD-1.2,p.z));
    b.onGround=moveAxis('y',-2*h,b)||Number.isFinite(bmSupportAt(p.x,p.y,p.z,PW,.0001));
    b.glideLeft-=h;
    if(b.onGround||b.glideLeft<=1e-7||bmLiquidAt(p.x,p.y+.1,p.z))roleRelease(b,m);
    return;
  }
  if(cmd.action>ROLE_TILE&&cmd.action<=ROLE_TILE+22)b.tile=cmd.action-ROLE_TILE;
  b.gridStep=Math.max(-dt,b.gridStep-dt);
  if(cmd.jump&&b.onGround){
    b.jumpBase=p.y;v.y=Math.sqrt(2*BASE_GRAVITY);b.onGround=false;
  }
  const steps=Math.ceil(dt/PLAYER_STEP),h=dt/steps;
  for(let i=0;i<steps;i++){
    let dy=playerGravity(h,BASE_GRAVITY,56,b);
    if(v.y<=0 && v.y+BASE_GRAVITY*h>0)dy=b.jumpBase+1-p.y;
    b.onGround=false;
    if(moveAxis('y',dy,b)){b.onGround=dy<0;v.y=0}
    if((wx||wz)&&b.gridStep<=1e-8){
      const horizontal=Math.abs(wx)>Math.abs(wz);
      const x=p.x+(horizontal?Math.sign(wx):0),z=p.z+(horizontal?0:Math.sign(wz));
      if(roleGridFree(x,p.y,z)){
        p.x=x;p.z=z;b.gridStep+=BC.api.rules?.stats(b)?.gridInterval ?? 2/(WALK*(b.armor?EXO.speed:1));
        b.onGround=b.onGround&&Number.isFinite(bmSupportAt(x,p.y,z,.5,.05));
      }
    }
  }
  b.gridStep=Math.max(0,b.gridStep);
}
function roleBeginStep(b,m,c,dt,effects){
  roleTick(b,dt);
  if(b.form){
    if(c.action===ROLE_RELEASE){roleRelease(b,m);return true}
    return false;
  }
  if(c.action===ROLE_BLOCK&&roleOf(b).id==='mimic'&&roleTryBlock(b,m,effects))return false;
  if(c.action===ROLE_PRONE&&!b.sliding&&!m.slideTime&&!b.fly&&!b.swimming){
    if(b.prone){if(playerCanStand(0,b))b.prone=0}
    else if(b.onGround)b.prone=1;
  }
  if(b.prone||b.crawl){
    if(c.jump&&playerCanStand(0,b))b.prone=0;
    m.jumpBuffer=m.jumpHold=0;
    roleCrawl(b,roleOf(b),dt);
    return false;
  }
  if(roleOf(b).id!=='mimic')return false;
  if(c.jump&&!b.onGround&&!b.swimming&&!b.fly&&
      (!m.coyote||b.vel.y>0)&&!Number.isFinite(bmSupportAt(b.pos.x,b.pos.y,b.pos.z,PW,.045))){
    if(b.airWait>0)roleHint('空气滑翔还要等 '+Math.ceil(b.airWait)+' 秒',effects);
    else if(playerCanStand(0,b)){
      roleClearMotion(b,m);
      b.form=FORM_AIR;b.glideLeft=3;b.bodyHeight=PH;b.crouching=false;
    }
  }
  return false;
}
