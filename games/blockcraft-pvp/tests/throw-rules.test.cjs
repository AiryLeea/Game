'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const rules = require('../src/03-throw-rules.js');
const player = () => ({id:'p1', life:3, hp:150, x:40, y:32, z:40, bodyHeight:1.8});
let seq = 0;
function action(p,t,kind,at,mode='ffa',pair=['frag','smoke']) {
  return rules.accept(p,mode,{t,kind,pair,seq:++seq,life:p.life,yaw:0,pitch:0},at);
}

test('each charge recovers exactly 15s after release, survives takeover and refills on respawn',()=>{
  const r=player();
  assert.ok(action(r,'throwPrep','frag',100));
  assert.ok(action(r,'throwCast','frag',300));
  assert.equal(action(r,'throwPrep','frag',400),false);
  assert.ok(action(r,'throwPrep','smoke',400));
  assert.ok(action(r,'throwCast','smoke',600));
  const next=player();
  rules.restore(next,rules.snapshot(r,600),10000);
  assert.equal(action(next,'throwPrep','frag',24699),false);
  assert.ok(action(next,'throwPrep','frag',24700));
  assert.equal(action(next,'throwPrep','smoke',24700),false);
  next.life++;
  assert.ok(action(next,'throwPrep','smoke',24701));
  assert.ok(action(next,'throwCast','smoke',24702));
  assert.ok(action(next,'throwPrep','frag',24703));
});

test('queue, prior life, gun game, stale releases and third item cannot use a charge',()=>{
  const p=player();
  assert.equal(action(p,'throwPrep','frag',0,'gungame'),false);
  p.queued=true;
  assert.equal(action(p,'throwPrep','frag',10),false);
  p.queued=false;
  assert.equal(action(p,'throwPrep','flash',11,'ffa',['flash','flash']),false);
  assert.ok(action(p,'throwPrep','frag',20));
  assert.equal(action(p,'throwCast','smoke',30),false);
  assert.equal(action(p,'throwPrep','flash',35,'ffa',['flash','fire']),false);
  p.life++;
  assert.equal(action(p,'throwCast','frag',40),false);
  assert.ok(action(p,'throwPrep','frag',45));
  assert.ok(action(p,'throwCast','frag',50));
  assert.equal(action(p,'throwCast','frag',51),false);
});

test('one shared curve for guide and flight, with solid walls and low-gravity travel',()=>{
  const env=(x,y,z)=>y<32 || z<30;
  const f={origin:[40,33.5,40],yaw:0,pitch:0,held:0};
  const frag=rules.path({...f,kind:'frag'},'ffa',env);
  assert.ok(frag.every(([x,y,z])=>!env(x,y,z)));
  assert.ok(frag.at(-1)[2]>Math.min(...frag.map(p=>p[2])));
  const fire=rules.path({...f,kind:'fire'},'lockdown',env);
  assert.ok(fire.length<frag.length && fire.at(-1)[2]<30.5);
  const floor=(x,y,z)=>y<32;
  const smoke={...f,kind:'smoke'};
  assert.ok(rules.path(smoke,'moon',floor).length>rules.path(smoke,'tdm',floor).length);
  assert.deepEqual(rules.path(smoke,'ffa',floor),rules.path(smoke,'tdm',floor));
});

test('the hand animation rejoins before a close bounce without changing the landing point',()=>{
  const env=(x,y,z)=>y<32 || z<39;
  const event={kind:'frag',origin:[40,33.48,40],yaw:0,pitch:0,held:0};
  const original=rules.path(event,'ffa',env), trace={};
  const withGuide=rules.path(event,'ffa',env,trace);
  assert.deepEqual(withGuide,original);
  assert.equal(withGuide[trace.firstContact][2],Math.min(...original.map(p=>p[2])));
  assert.ok(trace.firstContact < 4);
  const air=rules.path({...event,held:1800},'ffa',()=>false,trace);
  assert.equal(trace.firstContact,air.length-1,'a new preview must forget the earlier wall');
});

test('a low wall gives partial cover to a standing opponent and full cover when crouched',()=>{
  const centre=[128.5,66.005,121.13], p={x:132.4,y:66,z:121.13};
  // One complete voxel from x=131 to 132; the standing body clears its far side.
  const exposedAbove=top=>(a,x,y)=>a[1]+(y-a[1])*(131-a[0])/(x-a[0])>top;
  const amount=(height,top)=>rules.fragDamage(centre,p,height,exposedAbove(top));
  assert.equal(amount(1.8,66),148);
  assert.equal(amount(1.8,67),49);
  assert.equal(amount(1.2,67),0);
  assert.equal(amount(1.8,68),0);
  p.y++;
  assert.equal(amount(1.8,67),94,'standing on the next step exposes two of three samples');
  p.x=135.4;
  assert.equal(amount(1.8,66),0);
});

test('frag: a grenade at the feet reaches full power; falloff respects actual height and clear samples',()=>{
  const target={x:20,y:40,z:20},pos=[20,40.01,20];
  const blast=(h=1.8,clear=()=>true)=>rules.fragDamage(pos,target,h,clear);
  assert.equal(blast(),280);
  target.x+=.75;
  assert.equal(blast(.6),280);
  assert.equal(blast(1.8,(_,x,y)=>y>41),93);
  assert.equal(blast(.6,(_,x,y)=>y>41),0);
  const values=Array.from({length:70},(_,i)=>{target.x=20+i/10;return blast()});
  assert.ok(values.every((n,i)=>!i||n<=values[i-1]));
  assert.equal(values[68],0);
  target.x=20;pos[1]=42;
  assert.ok(blast(.6)<blast(1.8));
});

test('smoke only hides segments crossing its volume, including an observer inside',()=>{
  const c=[5,0,5];
  assert.ok(rules.obscures(c,0,1,5,10,1,5));
  assert.ok(rules.obscures(c,5,1,5,10,1,5));
  assert.ok(!rules.obscures(c,0,1,5,-5,1,5));
  assert.ok(!rules.obscures(c,0,8,5,10,8,5));
});
