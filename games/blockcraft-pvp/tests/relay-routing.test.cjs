'use strict';
// In-memory RTC endpoints: use the production channel handlers, encrypted
// envelopes and route negotiation. Only the clock, network and room grants
// are substitutes. No listener or public room is created.
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const {webcrypto,randomBytes}=require('node:crypto');
const source=name=>readFileSync(path.join(__dirname,'../src',name+'.js'),'utf8');
const transport=source('91-room').split('// Back online:')[0];
const routes=source('91i-routes');
const turn=()=>new Promise(resolve=>setImmediate(resolve));

function network(delays,hopMs=0) {
  let at=20000, serial=0;
  const promises=new Set(), transit=[], held=[], channels=[];
  const online=new Set(['H','G',...Object.keys(delays)]);
  const track=p=>{promises.add(p);p.then(()=>promises.delete(p),()=>promises.delete(p));return p;};
  const crypto={
    getRandomValues:arr=>webcrypto.getRandomValues(arr),
    subtle:Object.fromEntries(['importKey','encrypt','decrypt'].map(method=>[
      method,(...args)=>track(webcrypto.subtle[method](...args))
    ]))
  };
  function peer(id) {
    const input=[],signaling=[],changes=[],upAt=[],net={id,hostId:'H',pings:new Map(),authPlayers:new Map(),joinQueue:[]};
    const env={net,crypto,performance:{now:()=>at},document:{hidden:false},navigator:{connection:{type:'wifi'}},
      BC:{flags:{playing:true}},roomPrediction:null,roomEpochTag:()=>123,
      window:{BC_NET_CONFIG:{playerRelay:true,relayUrl:'auto'}},input,signaling,changes,online,NET_MAX_FRAME:32768,
      mqttNewEpoch:()=>`m${++serial}`,netValidId:Boolean,netToken:Boolean,
      netHostLinkUp(){upAt.push(at)},netPlayerLinkUp(){changes.push('join')},netSetAuthority(){changes.push('reset')},netPlayerLinkDown(){},
      netPlayerPathChanged(){changes.push('resume')},netWorldBusy:()=>false,netIsQueued:()=>false,
      netHostLinkDown(){},roomPathReset(){},
      roomInbound:(from,data)=>input.push(data),roomReceiveBinary:(l,data)=>input.push([...new Uint8Array(data)])};
    env.upAt=upAt;
    return Function(...Object.keys(env),`${transport}
      let roomFrameCost=16;
      roomNet.role=net.id==='H'?'host':'player';roomNet.hostId='H';
      roomNet.control={term:1,managed:true,host:'H',members:online,online,send:()=>true,begin(){}};
      roomSignalReady=()=>true;
      roomSignal=m=>signaling.push({...m,from:net.id});
      roomConnect=()=>{};
      ${routes}
      ${source('91k-distribution')}
      return {net,roomNet,input,signaling,changes,upAt,wire:roomWire,fast:roomWireFast,send:roomLinkSend,roomSend,
        predict:p=>{roomPrediction=p},
        tick:()=>roomNet.routes.tick(performance.now())};`)(...Object.values(env));
  }
  const nodes=Object.fromEntries([...online].map(id=>[id,peer(id)]));
  function connect(a,b,trial) {
    function endpoint(src,id) {
      const link={id,trial,open:true,rxAt:at,pending:[],pendingBytes:0,pc:{close(){}},timers:[],
        call:'c'+(++serial),rtt:35,loss:0,jitter:1,uploadBps:10000000};
      (trial?src.roomNet.routes.parallel:src.roomNet.links).set(id,link);
      return link;
    }
    const one=endpoint(nodes[a],b),two=endpoint(nodes[b],a);
    for(const [src,dst,l,to] of [[a,b,one,two],[b,a,two,one]]) {
      for(const lane of ['dc','fast']) {
        const channel={readyState:'open',bufferedAmount:0,close(){this.readyState='closed';},
          send(data) {
            const raw=data instanceof ArrayBuffer?new Uint8Array(data):null;
            const kind=typeof data==='string'?data.split(':')[4]:raw?.[0]===224?
              new TextDecoder().decode(raw.subarray(2,2+raw[1])).split(':')[4]:null;
            const deliver=()=>to[lane].onmessage({data});
            const item={src,dst,lane,kind,deliver,bytes:raw?.length,tag:raw?.[0]};
            channels.push(item);
            if(channel.hold) held.push(item);
            else if(hopMs) transit.push({at:at+hopMs,deliver});
            else if(kind==='6' && dst==='G') transit.push({at:at+delays[src],deliver});
            else deliver();
          }};
        nodes[src][lane==='dc'?'wire':'fast'](l,channel);
      }
    }
    return one;
  }
  const {G,H}=nodes;
  const direct=connect('G','H');
  for(const id of Object.keys(delays)) connect(id,'H');
  function grant(ask) {
    const via=ask.to, trial=ask.call, helper=nodes[via];
    helper.roomNet.routes.signal(ask);
    const ok=helper.signaling.pop();
    assert.equal(ok?.k,'routeOK');
    G.roomNet.routes.signal(ok);
    const link=connect('G',via,trial);
    const key=randomBytes(32).toString('hex');
    const frame={op:'via',trial,term:1,via,key};
    H.roomNet.routes.control({...frame,peer:'G'});
    G.roomNet.routes.control({...frame,peer:'H'});
    helper.roomNet.routes.control({op:'bridge',host:'H',peer:'G',trial,term:1});
    return link;
  }
  async function settle() {
    do { await turn(); await Promise.allSettled([...promises]); await turn(); } while(promises.size);
  }
  async function advance(ms=500,silent=false) {
    const end=at+ms;
    while(transit.length) {
      transit.sort((a,b)=>a.at-b.at);
      if(transit[0].at>end)break;
      const x=transit.shift();
      at=x.at;x.deliver();await settle();
    }
    at=end;
    for(const p of Object.values(nodes)) for(const l of p.roomNet.links.values()) {
      if(!silent || l!==direct) l.rxAt=at;
      if(l.virtual) l.worldAt=at;
    }
    G.tick();H.tick();
    await settle();
  }
  async function start() {
    G.tick();
    for (const ask of G.signaling.splice(0)) grant(ask);
    for(let n=0;n<4;n++)await advance();
  }
  return {G,H,nodes,direct,held,channels,start,advance,settle,grant,now:()=>at};
}

function forbidServer(n) {
  const calls=[];
  for (const p of [n.G,n.H]) {
    p.roomNet.control.aux=lane=>{calls.push(lane);return null};
    p.roomNet.control.send=op=>{if(op==='relay')calls.push(op)};
    p.roomNet.routes.control({op:'relay',term:1});
  }
  return calls;
}

test('two unreachable seats never open a server game channel, even with an old config',async()=>{
  for(const online of [false,true]){
    const n=network({}),calls=forbidServer(n);
    n.G.net.online=online;
    for(const p of [n.G,n.H])p.roomNet.links.clear();
    for(let i=0;i<90;i++)await n.advance();
    assert.deepEqual(calls,[]);
    assert.equal(n.G.roomNet.links.size,0);
  }
});

test('a live direct path going silent can use a measured spare within two seconds',async()=>{
  const n=network({A:45});
  await n.start();
  assert.equal(n.direct.open,true);
  n.G.net.online=true;
  for(let i=0;i<4;i++)await n.advance(500,true);
  assert.equal(n.G.roomNet.links.get('H')?.path?.via,'A');
  assert.equal(n.H.roomNet.links.get('G')?.path?.via,'A');
});

test('seven seats: control packets cross both hops before the switch is counted',async()=>{
  const n=network({A:44,B:44,C:44,D:44,E:44},11);
  await n.start();
  playing(n);
  const at=n.now();
  for(let i=0;i<4;i++)await n.advance(500,true);
  assert.equal(n.H.upAt[0]-at,566);
  assert.deepEqual(n.G.changes,['resume']);
  assert.equal(n.H.roomNet.links.get('G').path.via,n.G.roomNet.links.get('H').path.via);
  assert.equal([...n.H.roomNet.links.values()].filter(l=>l.open&&!l.virtual).length,5);
});

test('continued pings cannot mask a stalled stream of world frames in an active match',async()=>{
  const n=network({A:40});
  await n.start();
  Object.assign(n.G.net,{online:true,authorityReady:true});
  n.direct.worldAt=n.now();
  for(let i=0;i<4;i++)await n.advance();
  assert.equal(n.G.roomNet.links.get('H')?.path?.via,'A');
});

test('a stalled helper handshake yields to another player and a late reply is harmless',async()=>{
  const n=network({A:80,B:85,C:120}),calls=forbidServer(n);
  n.direct.rtt=95;
  await n.start();
  assert.ok(n.direct.open);
  n.G.net.online=true;
  n.H.roomNet.links.get('A').dc.hold=true;
  for(let i=0;i<6;i++)await n.advance(500,true);
  const ack=n.held.find(x=>x.kind==='3');
  assert.ok(ack);
  assert.deepEqual(calls,[]);
  assert.equal(n.G.roomNet.links.get('H')?.path?.via,'B');
  ack.deliver();await n.settle();
  assert.equal(n.G.roomNet.links.get('H')?.path?.via,'B');
  assert.equal(n.H.roomNet.links.get('G')?.path?.via,'B');
});

test('a silent direct path that recovers during helper selection remains in use',async()=>{
  const n=network({A:40});
  await n.start();
  n.G.net.online=true;
  n.H.roomNet.links.get('A').dc.hold=true;
  await n.advance(500,true);
  const ack=n.held.find(x=>x.kind==='3');
  assert.ok(ack);
  n.direct.rxAt=n.now();
  ack.deliver();await n.settle();
  assert.equal(n.G.roomNet.links.get('H'),n.direct);
  assert.ok(n.direct.open);
});

test('a hard disconnect can immediately use a premeasured player without signaling',async()=>{
  const n=network({A:45});
  await n.start();playing(n);
  const calls=forbidServer(n);
  n.G.roomNet.links.clear();n.H.roomNet.links.delete('G');
  n.G.tick();await n.settle();
  assert.deepEqual(calls,[]);
  assert.equal(n.G.roomNet.links.get('H')?.via,'player');
});

function playing(n){
  for(const p of [n.G,n.H]){
    Object.assign(p.net,{online:true,authorityReady:true,hostTerm:1,epoch:'room',generation:1});
    p.roomNet.control.uid='room';
    p.net.authPlayers.set('G',{id:'G',life:2});
  }
}

test('only an established route to the same authority can retain prediction and shot receipts',async()=>{
  for(const current of [true,false]){
    const n=network({A:30});
    playing(n);
    if(!current)n.G.net.hostTerm=n.H.net.hostTerm=0;
    const origin=n.H.roomNet.links.get('G');
    origin.sentFrames=[120,121];
    origin.compactEvents=true;
    n.direct.rtt=200;
    await n.start();
    assert.equal(n.G.roomNet.links.get('H').via,'player');
    assert.deepEqual(n.G.changes,current?['resume']:['reset','join']);
    assert.deepEqual(n.H.roomNet.links.get('G').sentFrames,current?[120,121]:undefined);
  }
});

test('a live switch carries recent ordered actions both ways, excluding expired, control and prior-term traffic',async()=>{
  for(const current of [true,false]){
    const n=network({A:32});
    await n.start();playing(n);
    const direct=n.H.roomNet.links.get('G');
    n.G.roomSend({t:'shot',seq:1});
    n.H.roomSend({t:'authority',wireSeq:1,packet:{t:'hit'}});
    for(let i=0;i<4;i++){n.direct.worldAt=n.now()+500;await n.advance()}
    n.G.input.length=n.H.input.length=0;
    n.direct.dc.bufferedAmount=direct.dc.bufferedAmount=70000;
    n.G.roomSend({t:'roomPath',action:'hello'});
    n.G.roomSend({t:'shot',seq:2});
    n.G.roomSend({t:'throwCast',seq:3});
    n.H.roomSend({t:'authority',wireSeq:2,packet:{t:'hit'}});
    n.H.roomSend({t:'authority',wireSeq:3,packet:{t:'matchEnd'}});
    n.direct.lastGameEvent=1;
    if(!current)n.G.net.hostTerm=n.H.net.hostTerm=0;
    n.direct.rxAt=n.now()-1700;
    n.G.tick();await n.settle();
    assert.equal(n.G.roomNet.links.get('H')?.via,'player');
    assert.deepEqual(n.H.input.map(s=>JSON.parse(s).seq),current?[2,3]:[]);
    assert.deepEqual(n.G.input.map(s=>JSON.parse(s).wireSeq),current?[2,3]:[]);
    assert.equal(n.G.roomNet.links.get('H').lastGameEvent,current?1:undefined);
  }
});

test('7 and 30 seats: one common world upload, two distinct receipts, primary input remains direct',async()=>{
  for(const size of [7,30]){
    const helpers=Object.fromEntries(Array.from({length:size-2},(_,i)=>['p'+i,35]));
    const n=network(helpers);
    await n.start();playing(n);
    for(const p of Object.values(n.nodes))p.net.generation=1;
    for(let i=0;i<10;i++){n.direct.worldAt=n.now()+500;await n.advance()}
    const via=n.channels.find(m=>m.kind==='8'&&m.src==='G')?.dst;
    assert.ok(via,'a measured helper agreed to distribute positions');
    const helper=n.H.roomNet.links.get(via),guest=n.H.roomNet.links.get('G');
    helper.uploadBps=150000;
    guest.deliveryAt=n.now();
    n.H.roomNet.stream={};
    const batch=n.H.roomNet.routes.fanout(n.now(),size);
    assert.ok(batch);
    const v=new DataView(new ArrayBuffer(21+32*size));
    v.setUint8(0,2);v.setUint32(1,1);v.setUint32(5,12);v.setUint32(17,123);
    let committed=0,direct=0;
    for(const [viewer,link] of [helper,guest].entries()){
      v.setUint32(21+32*viewer+20,100+viewer);
      const wire=new ArrayBuffer(26+32*size);new DataView(wire).setUint32(1,viewer+55);
      assert.ok(batch.add({link,wire,offer:true,viewer,base:null,commit(){committed++},direct(){direct++}}));
    }
    batch.flush(v);
    await n.settle();
    assert.deepEqual([committed,direct],[2,0]);
    assert.ok(helper.sharedBytes < 2*(26+32*size)*.7);
    assert.equal(n.channels.filter(x=>x.tag===225).length,1);
    assert.equal(n.channels.filter(x=>x.tag===226).length,1);
    for(const [viewer,p] of [n.nodes[via],n.G].entries()){
      const received=new DataView(Uint8Array.from(p.input.at(-1)).buffer);
      assert.equal(received.getUint32(1),viewer+55);
      assert.equal(received.getUint32(46+viewer*32),100+viewer);
      assert.equal(received.getUint32(46+(1-viewer)*32),0);
    }
    const before=n.G.input.length;
    n.channels.find(x=>x.tag===226).deliver();await n.settle();
    assert.equal(n.G.input.length,before,'duplicate sealed frame');
    assert.equal(n.G.roomNet.links.get('H'),n.direct);
    guest.deliveryAt-=600;
    assert.equal(n.H.roomNet.routes.fanout(n.now(),size),null);
  }
});

test('a quiet menu does not make a resumed player immediately abandon a responsive connection',async()=>{
  const n=network({A:35});
  await n.start();playing(n);
  n.direct.worldAt=n.now();
  n.G.net.authorityReady=false;
  await n.advance(3000);
  n.G.net.authorityReady=true;
  await n.advance();
  assert.equal(n.G.roomNet.links.get('H')?.via,undefined);
});

test('during an initial gap only a measured spare carries bounded extra inputs; a fresh frame stops them',async()=>{
  const n=network({A:35});
  await n.start();
  for(let i=0;i<8;i++)await n.advance();
  playing(n);
  const movement=Uint8Array.of(1,11).buffer;
  n.direct.worldAt=n.now();
  n.G.tick();await n.settle();
  const copies=()=>n.channels.filter(m=>m.src==='G'&&m.kind==='4').length;
  n.G.send(n.direct,movement,true);
  await n.settle();
  assert.equal(copies(),0);
  await n.advance(220);
  for(let i=0;i<5;i++)n.G.send(n.direct,movement,true);
  await n.settle();
  assert.equal(copies(),1);
  assert.ok(n.direct.open);
  n.direct.worldAt=n.now()+50;
  await n.advance(100);
  n.G.send(n.direct,movement,true);
  await n.settle();
  assert.equal(copies(),1);
});

test('only a distressed link duplicates ordered actions; early copies wait for preceding input and sequence',async()=>{
  const n=network({A:28});
  await n.start();
  for(let i=0;i<8;i++)await n.advance();
  playing(n);
  const r=n.H.net.authPlayers.get('G');
  Object.assign(r,{drive:{stream:3,seq:12},seqIn:4,weapon:'rifle'});
  n.G.predict({stream:3,seq:12,commands:[]});
  n.direct.dc.hold=true;
  const shot={t:'shot',seq:5,weapon:'rifle',ray:{stream:3,move:12},life:2,epoch:'room',generation:1};
  n.G.roomSend(shot);await n.settle();
  assert.equal(n.H.input.length,0);
  n.direct.repairAt=n.now();
  n.G.roomSend({...shot,seq:6});await n.settle();
  assert.equal(n.H.input.length,0);
  n.G.roomSend(shot);await n.settle();
  assert.deepEqual(n.H.input.map(JSON.parse),[shot]);
  r.seqIn=5;
  n.G.roomSend(shot);await n.settle();
  assert.equal(n.H.input.length,1);
  assert.ok(n.channels.some(x=>x.kind==='9'&&x.tag===224&&x.lane==='fast'));
});

test('concurrent measurements pick the fastest helper, then a spare takes over on loss of that helper',async()=>{
  const n=network({A:85,B:32,C:65});
  n.direct.rtt=195;
  await n.start();
  assert.equal(n.G.roomNet.routes.parallel.size,3);
  assert.equal(n.G.roomNet.links.get('H').path?.via,'B');
  assert.equal(n.H.roomNet.links.get('G').path?.via,'B');
  assert.equal(n.channels.filter(p=>p.src==='G' && p.kind==='2').length,1);
  n.G.roomNet.routes.parallel.get('B').open=false;
  await n.advance();
  assert.equal(n.G.roomNet.links.get('H').path?.via,'C');
  assert.equal(n.H.roomNet.links.get('G').path?.via,'C');
});

test('a degraded primary can move even when the clean route has a slightly higher RTT',async()=>{
  for(const reason of ['loss','backlog']){
    const n=network({A:70,B:116});
    n.direct.rtt=60;
    if(reason==='loss') n.direct.loss=.07;else n.direct.pendingBytes=21000;
    await n.start();
    assert.equal(n.G.roomNet.links.get('H').path?.via,'A',reason);
  }
});

test('a saturated first choice hands off to the next measured candidate without tearing down the primary',async()=>{
  const n=network({A:30,B:65});
  n.direct.rtt=170;
  n.nodes.A.roomNet.links.get('H').uploadBps=125000;
  await n.start();
  assert.equal(n.G.roomNet.links.get('H'),n.direct);
  assert.ok(n.direct.open);
  await n.advance();
  assert.equal(n.G.roomNet.links.get('H').path?.via,'B');
  assert.equal(n.H.roomNet.links.get('G').path?.via,'B');
});

test('a later comparison round can replace a working relay while its path stays available for game data',async()=>{
  const n=network({A:70,B:90,C:110,D:23});
  n.G.roomNet.control.online.delete('D');
  n.direct.rtt=210;
  await n.start();
  const active=n.G.roomNet.links.get('H');
  assert.equal(active.path?.via,'A');
  active.rtt=70;
  n.G.roomNet.control.online.add('D');
  for(let i=0;i<11;i++)await n.advance();
  const invite=n.G.signaling.find(m=>m.k==='routeAsk' && m.to==='D');
  assert.ok(invite);
  n.grant(invite);
  await n.advance();
  assert.equal(n.H.roomNet.links.get('G').path?.via,'A');
  n.H.send(n.H.roomNet.links.get('G'),'still playing',false);
  await n.settle();
  assert.deepEqual(n.G.input,['still playing']);
  for(let i=0;i<21;i++)await n.advance();
  assert.equal(n.G.roomNet.links.get('H').path?.via,'D');
  assert.equal(n.H.roomNet.links.get('G').path?.via,'D');
});

test('a late path acknowledgement cannot supersede a healthy direct replacement',async()=>{
  const n=network({A:40});
  n.direct.rtt=175;
  n.H.roomNet.links.get('A').dc.hold=true;
  await n.start();
  assert.equal(n.G.roomNet.links.get('H'),n.direct);
  assert.ok(!n.H.roomNet.links.get('G').virtual);
  const ack=n.held.find(x=>x.kind==='3');
  assert.ok(ack);
  const replacement={...n.direct,rtt:12};
  n.G.roomNet.links.set('H',replacement);
  ack.deliver();
  await n.settle();
  assert.equal(n.G.roomNet.links.get('H'),replacement);
  assert.ok(!n.H.roomNet.links.get('G').virtual);
  assert.ok(!n.channels.some(x=>x.kind==='7'));
});

test('held ordered events do not stall either fast hop; reordering and duplication preserve reliable delivery',async()=>{
  const n=network({A:28});
  n.direct.rtt=180;
  await n.start();
  const toGuest=n.H.roomNet.links.get('G'),toHost=n.G.roomNet.links.get('H');
  const first=n.H.roomNet.links.get('A'), second=n.nodes.A.roomNet.routes.parallel.get('G');
  assert.equal(toGuest.path?.via,'A');
  first.dc.hold=true;
  second.fast.hold=true;
  n.H.send(toGuest,'event1',false);
  n.H.send(toGuest,'event2',false);
  n.H.send(toGuest,Uint8Array.of(1).buffer,true);
  n.H.send(toGuest,Uint8Array.of(2).buffer,true);
  n.G.send(toHost,Uint8Array.of(3).buffer,true);
  await n.settle();
  assert.deepEqual(n.H.input,[[3]]);
  const poses=n.held.filter(x=>x.lane==='fast' && x.kind==='1');
  assert.equal(poses.length,2);
  poses[1].deliver(); await n.settle();
  poses[0].deliver();poses[0].deliver();await n.settle();
  assert.equal(n.G.input.length,2);
  assert.deepEqual(n.G.input.map(p=>p[0]).sort(),[1,2]);
  for(const e of n.held.filter(x=>x.lane==='dc')) {e.deliver();e.deliver();}
  await n.settle();
  assert.deepEqual(n.G.input.slice(2),['event1','event2']);
  second.fast.hold=false;first.fast.bufferedAmount=9500;
  n.H.send(toGuest,Uint8Array.of(4).buffer,true);
  await n.settle();
  assert.equal(n.G.input.length,4);
  assert.ok(toGuest.open && first.open);
  first.dc.hold=false;first.fast.readyState='closed';
  n.H.send(toGuest,Uint8Array.of(5).buffer,true);
  await n.settle();
  assert.deepEqual(n.G.input.at(-1),[5]);
});
