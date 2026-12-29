'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const file=n=>fs.readFileSync(path.join(__dirname,'..','src',n+'.js'),'utf8');
const terrain=file('91g-checkpoint').split('roomNet.save =')[0];

test('an intact map gets only 12 changes, refresh gets all, and a mismatching partition repairs',()=>{
  const net={epoch:'caseA',generation:3,editHistory:new Map()};
  const index=Function('net','netEditMatches',terrain+';return roomTerrainIndex()')(net,()=>true);
  function edit(n,sid,b=1) {
    const e={x:n%128,y:12,z:Math.floor(n/128),b,sid};
    index.remember(e,net.editHistory.get(n)); net.editHistory.set(n,e);
  }
  for(let n=0;n<6500;n++) edit(n,n+1);
  const before=index.cursor();
  for(let n=0;n<12;n++) edit(n,6501+n,2);
  assert.equal(index.changes(before).length,12);
  assert.equal(index.changes({...before,epoch:'different'}).length,6500);
  assert.equal(index.changes(index.cursor()).length,0);
  const broken=index.cursor(); broken.digest++; broken.parts[0]++;
  assert.equal(index.changes(broken).length,256);
});

test('archive codec is interoperable with zlib and preserves Unicode',async()=>{
  const codec=Function(terrain+';return roomArchiveCodec')();
  const doc={players:[{name:'玩家 🏝️'}],cells:Array.from({length:6500},(_,n)=>[n,20,30,1,n+1])};
  const bytes=await codec('encode',doc);
  assert.deepEqual(JSON.parse(zlib.inflateSync(bytes)),doc);
  assert.deepEqual(await codec('decode',zlib.deflateSync(JSON.stringify(doc))),doc);
});

const {history,choose}=Function(file('91i-routes').split('roomNet.routes=')[0]+
  ';return {history:roomRelayHistory,choose:roomRelayChoice}')();
function sampled(via,delays) {
  const probes=history();
  delays.forEach((delay,i)=>{
    probes.sent(i,i*1500);
    if (delay!=null) probes.received(i,i*1500+delay);
  });
  return {via,quality:probes.read(delays.length*1500)};
}
test('relay ranking compares all fresh paths, not response order or one lucky echo',()=>{
  const direct={rtt:180},steady=sampled('A',[78,80,82]),quick=sampled('B',[32,30,29]);
  const uneven=sampled('C',[5,8,155]),lossy=sampled('D',[10,null,12]),stale=history();
  stale.sent(1,0);stale.received(1,35);
  assert.equal(stale.read(5000),null);
  assert.equal(stale.received(1,5090),false);
  for (const paths of [[steady,uneven,lossy,quick],[quick,steady,lossy,uneven]]) {
    assert.equal(choose(direct,paths,false,false),quick);
    assert.equal(choose({rtt:40},paths,false,false),null);
  }
  assert.equal(choose({rtt:400},[sampled('E',[350,352,351])],false,false),null);
  assert.equal(choose(null,[sampled('F',[60])],true,true).via,'F');
});
test('sustained loss or backlog may justify a small detour, but not a congested or very slow one',()=>{
  const candidate=sampled('B',[66,68,69]), direct={rtt:60,loss:.07,pendingBytes:34000};
  assert.equal(choose(direct,[candidate],false,false),null);
  assert.equal(choose(direct,[candidate],true,false),candidate);
  assert.equal(choose(direct,[{...candidate,busy:true}],true,false),null);
  assert.equal(choose(direct,[sampled('C',[119,120,120])],true,false),null);
  assert.equal(choose({...direct,path:candidate},[candidate],true,false),null);
});

// Exercise the real helper with ordered channel stubs. Envelopes are opaque
// to a relay, which has no endpoint keys. Observe only which packets it sends.
function helper(count=5,upload=50e6) {
  const guests=Array.from({length:count-2},(_,i)=>'p'+i);
  const online=new Set(['host','helper',...guests]), signals=[], packets=[];
  const control={managed:true,term:1,host:'host',online,members:online};
  const net={id:'helper',authPlayers:new Map([...online].map(id=>[id,{}])),joinQueue:[]};
  const channel=id=>({id,open:true,trial:'aux_'+id,pending:[],pendingBytes:0,
    dc:{readyState:'open',bufferedAmount:0},rtt:30,loss:0,jitter:3,uploadBps:upload});
  const host=channel('host'), roomNet={links:new Map([['host',host]]),control};
  let time=1000, counter=0;
  const env={roomNet,net,performance:{now:()=>time},crypto:require('node:crypto').webcrypto,
    document:{hidden:false},navigator:{connection:{type:'wifi'},userAgent:'test'},
    roomConfig:()=>({playerRelay:true}),netToken:Boolean,netValidId:Boolean,
    roomSignal:m=>signals.push(m),roomSignalReady:()=>true,mqttNewEpoch:()=>String(++counter),
    roomLinkSend:(l,text,fast)=>{packets.push({to:l.id,text,fast});return !l.blocked;},
    roomLinkClose:l=>{l.open=false;roomNet.routes.parallel.delete(l.id);}};
  const api=Function(...Object.keys(env),`let roomFrameCost=16;${file('91i-routes')}
    return {frame:ms=>roomFrameCost=ms,...roomNet.routes};`)(...Object.values(env));
  function step(ms=500) {
    time+=ms; host.rxAt=host.pongAt=time;
    api.tick(time);
  }
  function invite(id) {
    api.signal({k:'routeAsk',from:id,call:'aux_'+id,needed:true});
    return signals.at(-1)?.k==='routeOK' && signals.at(-1).to===id;
  }
  function connect(id) {
    assert.ok(invite(id));
    api.parallel.set(id,channel(id));
    api.control({op:'bridge',peer:id,host:'host'});
    return api.parallel.get(id);
  }
  function pass(id,kind=2,bytes=20,up=true) {
    const previous=packets.length;
    const [a,b]=up?[id,'host']:['host',id];
    api.hop(a,`!${a}:${b}:1:${++counter}:${kind}:iv:${'x'.repeat(bytes)}`);
    return packets.length>previous && packets.at(-1).to===b;
  }
  return {guests,env,host,api,step,pass,signals,packets,invite,connect};
}

test('both forwarding directions skip stale motion under pressure without losing the ordered path',()=>{
  const x=helper(), dest=x.connect('p0');
  assert.ok(x.pass('p0',2));
  assert.equal(x.packets.at(-1).fast,false);
  for (const up of [true,false]) {
    const channel=up?x.host:dest;
    channel.blocked=true;
    x.pass('p0',1,500,up);
    assert.equal(x.packets.at(-1).fast,true);
    assert.ok(dest.open && x.host.open);
    channel.blocked=false;
    assert.ok(x.pass('p0',0,300,up));
    assert.equal(x.packets.at(-1).fast,false);
    assert.ok(x.pass('p0',1,500,up));
    assert.equal(x.packets.at(-1).fast,true);
  }
});

test('self-discovery, unanswered offers and standby pings do not take forwarding slots',()=>{
  const x=helper(8);
  x.step();
  assert.equal(x.signals[0].k,'routeAsk');
  assert.ok(x.invite('p1'));
  for (const id of ['p2','p3','p4','p5']) {
    x.connect(id);
    assert.ok(x.pass(id,5));
    assert.equal(x.pass(id,0),false);
  }
  assert.ok(x.pass('p2'));
  assert.equal(x.pass('p3'),false);
  x.step(2100);assert.ok(x.pass('p3'));
  x.step(2100);assert.ok(x.pass('p4'));
  for (const id of ['p2','p3','p4']) assert.ok(x.pass(id,1,500,false));
});

test('a 32-human room can forward for all 30 other guests if load permits',()=>{
  const x=helper(32);
  for (const id of x.guests) {
    x.connect(id);
    assert.ok(x.pass(id));
    for (let n=0;n<4;n++) {
      for (const peer of x.api.parallel.keys()) assert.ok(x.pass(peer,1,12000,false));
      x.step();
    }
  }
  assert.equal(x.api.parallel.size,30);
  x.env.navigator.connection.type='cellular';
  x.step();
  assert.equal(x.api.parallel.size,0);
  assert.ok(x.host.open);
});

test('unknown bandwidth ramps conservatively; known uplink and measured guest traffic reserve headroom',()=>{
  const x=helper(6,0);
  for(const id of x.guests) x.connect(id);
  assert.ok(x.pass('p0'));
  x.step(2000);assert.equal(x.pass('p1'),false);
  x.step(2000);assert.ok(x.pass('p1'));
  x.host.uploadBps=1e6;
  x.host.sentBps=650000;
  x.step(4100);assert.equal(x.pass('p2'),false);
  x.host.sentBps=100000;
  x.step(2200);
  assert.ok(x.pass('p0',1,31000,false));
  x.step();
  assert.equal(x.pass('p2'),false);
  x.step();x.step();
  assert.ok(x.pass('p2'));
});

test('a burst leaves active routes intact; sustained congestion sheds just the slow guest first',()=>{
  const x=helper(6);
  const channels=x.guests.map(x.connect);
  for(const id of ['p0','p1','p2']) {assert.ok(x.pass(id));x.step(2000);}
  channels[1].dc.bufferedAmount=21000;
  x.step();
  assert.equal(x.pass('p3'),false);
  for(const id of ['p0','p1','p2']) assert.ok(x.pass(id,1));
  channels[1].dc.bufferedAmount=0; x.step();
  channels[1].dc.bufferedAmount=24000;
  x.step();x.step();x.step();
  assert.deepEqual(channels.map(l=>l.open),[true,false,true,true]);
  assert.equal(x.pass('p3'),false);
  x.step(5100); assert.ok(x.pass('p3'));
  x.env.document.hidden=true;
  x.step();
  assert.ok(x.host.open && !x.api.parallel.size);
});

test('latency, loss and frame time each protect the helper, then permit recovery',()=>{
  for(const reason of ['rtt','loss','frame']) {
    const x=helper(5);
    const [a,b]=x.guests.map(x.connect);
    assert.ok(x.pass('p0'));
    x.step(2100);assert.ok(x.pass('p1'));
    if(reason==='frame') x.api.frame(48);
    else x.host[reason]=reason==='rtt'?270:.07;
    assert.ok(x.pass('p0',1,4000,false));
    x.step();x.step();x.step();
    assert.ok(!a.open && b.open && x.host.open,reason);
    x.host.loss=0;x.host.rtt=30;x.api.frame(16);
    x.step(5100);assert.ok(x.pass('p2'));
  }
});

function simulation(count) {
  const net={authPlayers:new Map(Array.from({length:count},(_,i)=>[i,{}])),joinQueue:[]};
  let at=0;
  const streams=Function('net','roomLinkSend',file('91f-stream').split('roomNet.stream =')[0]+';return roomStreamPolicy')(net,(l,data)=>{
    l.report=JSON.parse(data);return true;
  })(()=>at,()=>({}));
  const rows=Array.from({length:count-1},(_,i)=>({id:i,open:true,uploadBps:50000000,fast:{bufferedAmount:0},dc:{bufferedAmount:0}}));
  function run(loss,steps=480,frame=16.7) {
    for(let i=0;i<steps;i++) {
      at+=1000/60;
      for(const l of rows) {
        const bytes=streams.pack(l,new ArrayBuffer(80));
        streams.sent(l,bytes,at);
        if (!loss(l,i)) streams.receive(l,bytes,at+30);
        streams.feedback(l,at);
        if(l.report?.t==='delivery') {streams.report(l,l.report,at); l.report=null;}
      }
      streams.tune(rows,at,frame,()=>false);
    }
  }
  return {rows,run,streams};
}
for(const count of [...Array.from({length:29},(_,i)=>i+2),32]) test(`${count} seats: adaptive scheduling and isolated burst loss`,()=>{
  const {rows,run}=simulation(count);
  run(()=>false);
  assert.ok(rows.every(l=>l.targetHz===60));
  run((l,n)=>l.id===0 && n%5===2);
  assert.equal(rows[0].targetHz,15);
  assert.ok(rows.slice(1).every(l=>l.targetHz===60 && l.loss===0));
  run(()=>false);
  assert.ok(rows[0].targetHz>=20);
});

test('recovered delivery returns to baseline despite lingering ping jitter; the other five links stay fast',()=>{
  const {rows,run}=simulation(7),weak=rows[0];
  run(()=>false);
  run((l,n)=>l===weak&&n%5===0);
  assert.equal(weak.targetHz,15);
  weak.jitter=106;
  run(()=>false,600);
  assert.equal(weak.targetHz,30);
  assert.ok(rows.slice(1).every(l=>l.targetHz===60));
  weak.jitter=4;
  run(()=>false);
  assert.equal(weak.targetHz,60);
});

test('persistent queue pressure still limits delivery, and a clean 30 FPS host avoids a permanent 15 Hz cap',()=>{
  const {rows,run}=simulation(7);
  rows[0].pendingBytes=70000;
  run(()=>false,600,33.3);
  assert.equal(rows[0].targetHz,15);
  assert.ok(rows.slice(1).every(l=>l.targetHz===30));
});

test('a temporary playback buffer drains in wall time at both 30 and 120 FPS',()=>{
  const delays=[30,120].map(fps=>{
    const {streams}=simulation(2);
    const link={targetHz:30};
    streams.hold(33,80,link,1/fps);
    for(let i=0;i<fps*2;i++)streams.hold(33,0,link,1/fps);
    return streams.summary(link).buffer;
  });
  assert.ok(Math.abs(delays[0]-delays[1])<=1,JSON.stringify(delays));
  assert.ok(delays[0]<60);
});

test('delivery reports separate delayed, deliberately skipped and lost frames at 30/100/250 ms',()=>{
  for (const rtt of [30,100,250]) for (const percent of [0,2,5]) {
    let at=0, due=[], messages=[];
    const sender={open:true}, receiver={open:true};
    const stream=Function('roomLinkSend',file('91f-stream').split('roomNet.stream =')[0]+';return roomStreamPolicy')(
      (_,json)=>{messages.push([at+rtt/2,JSON.parse(json)]);return true;}
    )(()=>at,()=>({}));
    let sent=0;
    for (let i=0;i<1800;i++) {
      at=i*1000/60;
      if (i%4) {
        const buf=stream.pack(sender,new ArrayBuffer(40));
        stream.sent(sender,buf,at);
        if ((sent++*31)%100>=percent) due.push([at+rtt/2,buf]);
      }
      while (due.length && due[0][0]<=at) stream.receive(receiver,due.shift()[1],at);
      stream.feedback(receiver,at);
      while (messages.length && messages[0][0]<=at) stream.report(sender,messages.shift()[1],at);
    }
    assert.ok(Math.abs(sender.loss-percent/100)<.015,`${rtt} ms / ${percent}% measured ${sender.loss}`);
  }
});

// Run the real coordination heartbeat with a browser frame clock and an in-memory
// signaling channel. No listener, desktop input or player accounts are involved.
function telemetryClient() {
  let at=1000,frame;
  const sent=[],flags={playing:true},document={hidden:false};
  const link={open:true,dc:{bufferedAmount:0},pendingBytes:0,rtt:25,jitter:3,loss:0};
  const roomNet={role:'player',links:new Map([['host',link]]),save:{tick(){},stop(){}},routes:{tick(){},stop(){}}};
  const net={id:'guest',hostId:'host',epoch:'testroom',online:true,authorityReady:true,
    pendingEdits:new Map(),authPlayers:new Map([['guest',{}]]),successors:[]};
  const env={roomNet,net,BC:{flags,on:(name,fn)=>{if(name==='lateFrame')frame=fn}},
    document,window:{},performance:{now:()=>at},roomConfig:()=>({}),roomPathCapacity:()=>({}),
    roomPathPenalty:()=>7,roomStandbyReady:()=>true,netWorldBusy:()=>false,netIsQueued:()=>false,
    roomPrediction:{},mqtt:{historyJobs:new Map()},ROOM_GIVE_UP_MS:30000};
  const control=Function(...Object.keys(env),file('91f-stream')+'\n'+file('91h-coordinator')+
    '\nreturn roomNet.control')(...Object.values(env));
  const broker={ws:{readyState:1,bufferedAmount:0,send:s=>sent.push(JSON.parse(s))}};
  function start() {
    control.start('test',false);
    control.message(broker,{op:'welcome',uid:'testroom',rev:0});
    Object.assign(control,{term:1,host:'host',online:new Set(['host','guest'])});
    frame(0,at,0);
  }
  function pulse(ms=1000) {
    at+=ms;
    control.tick(at);
    control.message(broker,{op:'clock',term:1,echo:at,rev:0,age:0});
  }
  start();
  return {flags,document,control,broker,roomNet,link,pulse,start,sent,
    frame(ms){frame(Math.min(50,ms)/1000,at,ms/1000)},
    reports:()=>sent.filter(p=>p.stats).map(p=>p.stats)};
}

test('room telemetry preserves an intervening 500ms frame and network peaks without changing heartbeat ranking',()=>{
  const t=telemetryClient(),s=t.roomNet.stream;
  s.sample(t.link,34.8);
  for(let sec=1;sec<=10;sec++){
    if(sec===4)t.frame(500);
    for(let j=0;j<(sec===4?25:50);j++)t.frame(20);
    t.control.observeNetwork(sec===3?453:20,sec===6?.09:0);
    for(let i=0;i<30;i++)s.sent(t.link,s.pack(t.link,new ArrayBuffer(8)),1000+(sec-1)*1000+i*1000/30);
    t.pulse();
  }
  assert.equal(t.sent.length,10);
  assert.ok(t.sent.every(p=>p.cost===42 && p.ready && p.warm));
  assert.equal(t.reports().length,1);
  const [a]=t.reports();
  assert.equal(a.windowMs,10000);
  assert.deepEqual([a.frames,a.activeMs,a.frameMaxMs,a.framesOver100],[476,10000,500,1]);
  assert.deepEqual([a.syncHz,a.rtt,a.rttMax,a.loss,a.lossMax],[30,25,453,0,90]);
  assert.ok(!('fps' in a));
  for(let i=0;i<10;i++)t.pulse();
  const b=t.reports()[1];
  assert.deepEqual([b.frames,b.framesOver100,b.lossMax,b.rttMax],[0,0,undefined,undefined]);
});

test('background and menu gaps are excluded, the recovery display survives but its report is not repeated',()=>{
  const t=telemetryClient();
  t.frame(100);
  for(const [obj,key,value] of [[t.flags,'playing',false],[t.flags,'bossActive',true],
    [t.flags,'queued',true],[t.flags,'matchOver',true],[t.document,'hidden',true]]){
    obj[key]=value;t.frame(800);
    obj[key]=!value;t.frame(900);
  }
  t.frame(20);
  t.control.begin('连接中断');t.pulse(450);
  t.control.begin('切换主机');t.pulse(1550);
  for(let i=0;i<18;i++)t.pulse();
  const [a,b]=t.reports();
  assert.deepEqual([a.frames,a.activeMs,a.framesOver100,a.frameMaxMs],[2,120,0,100]);
  assert.deepEqual([a.recoveries,a.recovery,b.recoveries,b.recovery],[2,1550,0,0]);
  assert.equal(t.control.recovery().ms,1550);
});

test('congested signaling defers a single summary; changing rooms discards old counters',()=>{
  const t=telemetryClient();
  t.frame(360);t.broker.ws.bufferedAmount=20000;
  for(let i=0;i<11;i++)t.pulse();
  assert.equal(t.sent.length,11);assert.equal(t.reports().length,0);
  t.broker.ws.bufferedAmount=0;t.pulse();
  assert.equal(t.reports()[0].windowMs,12000);
  assert.equal(t.reports()[0].frameMaxMs,360);
  t.frame(450);t.control.observeNetwork(990,.2);
  t.control.stop();t.start();t.frame(17);
  for(let i=0;i<10;i++)t.pulse();
  const next=t.reports()[1];
  assert.deepEqual([next.frames,next.frameMaxMs,next.rttMax,next.lossMax],[1,17,undefined,undefined]);
});

// Real heartbeat and handoff protocol, with deterministic foreground clocks.
function hostRoom() {
  let at=1000,sequence=0;
  const terrain={digest:22};
  const sent=[],messages=[],links=new Map(),seats=new Map(),flags={playing:true,hasPlayed:true};
  const document={hidden:false};
  for(let i=0;i<7;i++){
    const id='p'+i;seats.set(id,{id});
    if(i)links.set(id,{id,open:true,dc:{readyState:'open',bufferedAmount:0},fast:{bufferedAmount:0},
      pending:[],pendingBytes:0,loss:0,rxAt:at,pongAt:at,lossAt:at,rtt:23,jitter:2});
  }
  const net={mode:'mqtt',online:true,id:'p0',hostId:'p0',authorityReady:true,epoch:'demo',generation:5,
    successors:['p1'],authPlayers:seats,pendingEdits:new Map(),joinQueue:[]};
  const roomNet={links,role:'host',session:1,save:{inventory(){},cursor:()=>terrain,tick(){},flush(){},stop(){},dirty(){}},
    routes:{tick(){},stop(){},inbound:()=>false},stream:{interval:33,reset(){},rttP95:()=>20,summary:()=>({})}};
  const env={net,roomNet,document,roomAuthorityBag:()=>undefined,window:{},BC:{flags,api:{},on(){}},performance:{now:()=>at},NET_MAX_PEERS:32,
    roomConfig:()=>({}),roomStandbyReady:()=>false,netWorldBusy:()=>false,netIsQueued:id=>net.joinQueue.includes(id),
    netIsBotId:()=>false,roomBeacon(){},roomStartBeacon(){},netHostStart(){},netMqttRoster(){},roomCurrent:()=>false,
    roomSend:m=>{messages.push(m);return true},mqttNewEpoch:()=>String(++sequence),mqtt:{historyJobs:new Map()},
    ROOM_GIVE_UP_MS:45000,roomNetStart(){},ROOM_MAX_BUFFER:65536};
  const code=file('91d-direct').split('// Retain only')[0]+'\n'+file('91h-coordinator');
  const setFrame=Function(...Object.keys(env),code+'\nreturn x=>roomFrameCost=x')(...Object.values(env));
  setFrame(16);
  const c=roomNet.control,broker={ws:{readyState:1,bufferedAmount:0,send:s=>sent.push(JSON.parse(s))}};
  c.start('test',true);
  c.message(broker,{op:'welcome',uid:'demo',rev:0});
  c.message(broker,{op:'state',term:1,uid:'demo',host:'p0',owner:'p0',members:[...seats.keys()],
    online:[...seats.keys()],order:['p1','p2'],rev:0});
  const pulse=()=>{
    c.message(broker,{op:'renewed',term:1,echo:at,ms:3000});
    c.message(broker,{op:'clock',term:1,echo:at,rev:0});
  };
  pulse();
  function run(seconds,disturb=()=>{}){
    for(let i=0;i<seconds;i++){
      at+=1000;
      for(const l of links.values()){l.lossAt=l.pongAt=l.rxAt=at}
      disturb(links,at);
      c.tick(at);pulse();
    }
  }
  return {run,links,c,net,document,flags,terrain,setFrame,checks:()=>messages.filter(m=>m.t==='readyCheck'),
    ack:m=>c.inbound(m.to,{t:'prepared',nonce:m.nonce}),transfers:()=>sent.filter(m=>m.op==='transfer')};
}

test('7 peers: one impaired connection never requests a room-wide transfer, even after three minutes',()=>{
  const h=hostRoom();
  h.run(195,(links,at)=>{
    links.get('p3').loss=.17;
    links.get('p3').sustainedLoss=true;
    links.get('p4').loss=.35;links.get('p4').lossAt=at-6000;
  });
  assert.equal(h.checks().length,0);
  h.links.get('p3').dc.bufferedAmount=60000;
  h.run(10);
  assert.equal(h.checks().length,0);
});

test('sustained widespread congestion prepares a verified successor, never commits after recovery',()=>{
  const h=hostRoom();
  h.run(185);
  for(const l of h.links.values())if(!['p2','p6'].includes(l.id)){l.loss=.16;l.sustainedLoss=true}
  h.run(10);
  const check=h.checks().at(-1);
  assert.ok(check?.warm);
  assert.equal(check.to,'p2');
  for(const l of h.links.values()){l.loss=0;l.sustainedLoss=false}
  h.ack(check);
  assert.equal(h.transfers().length,0);
});

test('automatic handoff requires a healthy direct recipient and a still-current map and seat',()=>{
  const h=hostRoom();
  h.setFrame(43);
  h.links.get('p1').loss=.24;
  h.links.get('p2').virtual=true;
  h.run(191);
  assert.equal(h.checks().length,0);
  h.links.get('p1').loss=0;
  h.run(10);
  const check=h.checks().at(-1);
  assert.equal(check.to,'p1');
  h.terrain.digest++;
  h.ack(check);
  assert.equal(h.transfers().length,0);
  h.run(10);
  h.links.set('p1',{...h.links.get('p1')});
  h.ack(h.checks().at(-1));
  assert.equal(h.transfers().length,0);
  h.run(10);
  const last=h.checks().at(-1);
  h.ack(last);h.ack(last);
  assert.equal(h.transfers().length,1);
  assert.equal(h.checks().length,3);
});

test('half the direct links, spectators and downstream relay seats cannot manufacture a majority',()=>{
  const h=hostRoom();
  for(const l of h.links.values())if(!['p1','p2'].includes(l.id))l.fast.bufferedAmount=55000;
  h.net.joinQueue=['p5'];h.links.get('p6').virtual=true;
  h.run(195);
  assert.equal(h.checks().length,0);
  h.links.get('p6').virtual=false;
  h.run(8);
  assert.equal(h.checks().length,0);
  h.run(1);
  assert.equal(h.checks().length,1);
});

test('automatic move under host frame pressure waits for sustained load; a real departure can bypass cooldown',()=>{
  const h=hostRoom();
  h.setFrame(42);h.run(70);
  assert.equal(h.checks().length,0);
  h.run(112);
  const job=h.checks().at(-1);
  assert.ok(job?.warm);
  h.ack(job);
  assert.equal(h.transfers().length,1);
  const exit=hostRoom();
  exit.document.hidden=true;exit.c.prepareExit();
  const msg=exit.checks()[0];
  assert.ok(msg&&!msg.warm);
  exit.ack(msg);assert.equal(exit.transfers().length,1);
});
