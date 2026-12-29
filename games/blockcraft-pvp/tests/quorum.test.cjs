'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../src/91j-quorum.js'),'utf8');
const {box,pair}=Function('netValidId','netIsBotId',source+';return {box:roomVoteBox,pair:roomReservePair}')(
  id=>typeof id==='string'&&!!id,id=>id.startsWith('bot_'));

// Only links and clocks are simulated. No signaling server participates.
function game(size){
  const ids=Array.from({length:size},(_,n)=>'p'+n),all=new Map(),wire=[],decisions=[];
  const view={uid:'ABC',term:1,view:1,host:'p0',voters:ids};
  let now=1000,links=()=>true;
  for(const [i,id] of ids.entries()){
    const clock=()=>now+i*32001;
    const b=box(id,clock,(to,m)=>{if(links(id,to))wire.push({from:id,to,m,at:now+20})},
      (who,term)=>decisions.push({id,who,term}),()=>ids.filter(other=>other===id||links(id,other)).length*2>size);
    all.set(id,b);assert.ok(b.configure(view));
  }
  function leaders(){
    return ids.filter(id=>all.get(id).active()&&all.get(id).valid&&all.get(id).host===id);
  }
  function run(ms,duplicate=false){
    for(let dt=0;dt<ms;dt+=20){
      now+=20;
      for(const [id,b] of all)b.tick(ids.slice(1,4));
      while(wire.length&&wire[0].at<=now){
        const {to,from,m}=wire.shift();
        if(links(from,to)){
          all.get(to).receive(from,m);
          if(duplicate)all.get(to).receive(from,m);
        }
      }
      assert.ok(leaders().length<=1,`overlap at ${now}: ${leaders()}`);
    }
  }
  function partition(minority){
    links=(a,b)=>minority.includes(a)===minority.includes(b);
  }
  return {all,wire,ids,view,decisions,run,leaders,partition};
}

test('each size from one through thirty can renew without a server, framerate or shared clock',()=>{
  for(let count=1;count<=30;count++){
    const g=game(count);g.run(7000,true);
    assert.deepEqual(g.leaders(),['p0']);
    assert.ok([...g.all.values()].every(b=>b.valid&&b.host==='p0'));
  }
});

test('7 split 4+3: only the four continue, rejoining the old host converges to one term',()=>{
  for(const minority of [['p0','p1','p3'],['p0','p1','p2'],['p2','p4','p6']]){
    const g=game(7);g.run(3000);
    g.partition(minority);g.run(6500,true);
    assert.equal(g.leaders().length,1);
    const leader=g.leaders()[0];
    assert.ok(!minority.includes(leader));
    for(const [id,b] of g.all)assert.equal(b.valid,!minority.includes(id),id);
    g.partition([]);g.run(6000,true);
    assert.deepEqual(g.leaders(),[leader]);
    assert.deepEqual([...g.all.values()].map(b=>[b.valid,b.host,b.term]),g.ids.map(()=>[true,leader,g.all.get(leader).term]),minority.join(','));
  }
});

test('two-player split and exact ties cannot renew from duplicate, delayed, foreign or bot votes',()=>{
  for(const size of [2,4,6,30]){
    const g=game(size);g.run(1210);
    const old=g.wire.slice();
    g.partition(g.ids.slice(0,size/2));g.run(4500,true);
    for(const b of g.all.values())assert.equal(b.valid,false);
    for(const {to,from,m} of old){
      const b=g.all.get(to);
      b.receive(from,m);
      b.receive('bot_1',m);
      b.receive(from,{...m,uid:'other'});
      b.receive(from,{...m,view:5});
    }
    assert.deepEqual(g.leaders(),[]);
    g.partition([]);g.run(8000);
    assert.equal(g.leaders().length,1);
  }
});

test('a planned handoff uses a new term and refuses a stale view and old leadership',()=>{
  const g=game(5);g.run(2600);
  assert.ok(g.all.get('p0').yieldTo('p2'));
  g.run(4000,true);
  assert.deepEqual(g.leaders(),['p2']);
  for(const b of g.all.values()){
    assert.ok(b.term>1);
    assert.equal(b.configure(g.view),false);
    assert.equal(b.configure({...g.view,term:b.term,host:b.host,view:2,voters:['bot_1',b.host]}),false);
  }
});

test('an accepted roster fence cannot keep renewing the old minority during membership change',()=>{
  const g=game(3);g.run(2500);
  for(const id of ['p0','p1'])assert.ok(g.all.get(id).configure({...g.view,change:'pending'}));
  g.run(3000);assert.deepEqual(g.leaders(),[]);
  for(const b of g.all.values())assert.ok(b.configure({...g.view,view:2}));
  g.run(3000);assert.deepEqual(g.leaders(),['p0']);
});

test('large rooms keep a bounded reserve graph and small ones can elect any reachable majority',()=>{
  for(const size of [3,7,12,20,30]){
    const ids=Array.from({length:size},(_,i)=>'p'+i),hubs=ids.slice(1,4);
    const peers=ids.filter(id=>pair(ids,'p4',id,hubs));
    if(size>=12)assert.ok(peers.length<=7);
    if(size===7)assert.equal(peers.length,6);
    assert.ok(ids.slice(2).every(id=>pair(ids,id,'p1',hubs)));
  }
});

// Exercise the real channel demultiplexer, standby adoption and controller.
// Replace only the browser clock, physical links and the game simulation.
function connectedRoom(size) {
  const read=n=>fs.readFileSync(path.join(__dirname,'../src/'+n+'.js'),'utf8');
  const code=[read('91-room').split('// Back online:')[0],read('91d-direct'),read('91h-coordinator'),source].join('\n');
  const ids=Array.from({length:size},(_,i)=>'p'+i),peers=new Map(),packets=[];
  let at=10000,reachable=()=>true;
  for(const id of ids) {
    const net={id,hostId:'p0',mode:'mqtt',generation:3,hostTerm:1,online:true,authorityReady:true,
      epoch:'peerTest',ownerId:'p0',authPlayers:new Map(ids.map(i=>[i,{id:i,life:1}])),
      pings:new Map(),joinQueue:[],pendingEdits:new Map(),successors:[]};
    const received=[];
    const env={net,ids,roomAuthorityBag:()=>undefined,roomCombat:{pulse:()=>"sp"},performance:{now:()=>at},window:{},document:{hidden:false},navigator:{onLine:true},
      BC:{api:{},flags:{playing:true},on(){}},NET_MAX_PEERS:32,NET_MAX_ROSTER:63,NET_MAX_FRAME:32768,
      netValidId:Boolean,netIsBotId:()=>false,netWorldBusy:()=>false,netIsQueued:()=>false,
      netSetAuthority:host=>{net.hostId=host},netHostStart(){net.hostId=id;net.hostTerm=peers.get(id).c.term},
      netHostLinkUp(){},netPlayerLinkUp(){},netEmitStatus(){},mqttClearTimers(){},roomPrediction:{},
      mqtt:{historyJobs:new Map()},clearTimeout(){},setTimeout(){},clearInterval(){},setInterval(){},
      roomInbound(from,text){const m=JSON.parse(text);if(m.t==='authority')received.push([from,m.packet.t])},
      roomReceiveBinary(){},netPlayerLinkDown(){net.authorityReady=false},
      send:(dest,text)=>{if(reachable(id,dest))packets.push([id,dest,text])}};
    const p=Function(...Object.keys(env),code+`
      roomNet.role=net.id==='p0'?'host':'player';roomNet.hostId='p0';
      roomStartBeacon=roomStopBeacon=roomBeacon=()=>{};
      roomNet.routes={parallel:new Map(),stop(){},tick(){},fresh:()=>false,inbound:()=>false};
      roomNet.stream={rttP95(){},summary(){return {}},interval:33};
      roomNet.save={stop(){},tick(){},dirty(){},inventory(){}};
      const endpoints=new Map(),c=roomNet.control;
      for(const id of ids)if(id!==net.id){
        const reserve=net.id!=='p0'&&id!=='p0';
        const l={id,open:true,trial:reserve?'warm_test':undefined,rxAt:performance.now(),pending:[],
          timers:[],pendingBytes:0,pc:{close(){}}};
        endpoints.set(id,l);
        (reserve?roomNet.reserve:roomNet.links).set(id,l);
        roomWire(l,{readyState:'open',bufferedAmount:0,close(){},send:text=>send(id,text)});
      }
      const broker={ws:{readyState:1,bufferedAmount:0,send(){},close(){}}};
      return {c,net,roomNet,endpoints,broker,start(){
        c.start('test',false);c.message(broker,{op:'welcome',uid:net.epoch,rev:0});
        c.message(broker,{op:'state',uid:net.epoch,host:'p0',owner:'p0',term:1,view:4,rev:0,
          members:ids,online:ids,voters:ids,order:['p1','p2','p3']});
        broker.ready=false;broker.ws.readyState=3;
      }};
    `)(...Object.values(env));
    p.received=received;
    peers.set(id,p);
  }
  for(const p of peers.values())p.start();
  function run(ms){
    for(let step=0;step<ms;step+=50){
      at+=50;
      for(const [id,p] of peers){
        for(const [j,l] of p.endpoints)if(reachable(id,j)&&l.open)l.rxAt=at;
        if(at%500===0)p.c.tick(at);
        else p.c.voting.tick(at);
      }
      for(const [id,dest,text] of packets.splice(0))if(reachable(id,dest)){
        const l=peers.get(dest).endpoints.get(id);
        if(l.open)l.dc.onmessage({data:text});
      }
      assert.ok([...peers.values()].filter(p=>!p.c.paused&&p.roomNet.role==='host').length<=1);
    }
  }
  return {peers,run,cut(side){reachable=(a,b)=>side.includes(a)===side.includes(b)}};
}

test('a brief voting pause holds ordered commits only until the same term and generation resume',()=>{
  const game=connectedRoom(3),p=game.peers.get('p1');
  game.run(2700);
  const msg={t:'authority',hostTerm:p.c.term,epoch:p.net.epoch,generation:3};
  p.c.paused=true;
  const send=kind=>{const m={...msg,packet:{t:kind}};assert.ok(p.c.inbound('p0',m,JSON.stringify(m)))};
  for(const kind of ['rocketEnd','hit','edits'])send(kind);
  assert.deepEqual(p.received,[]);
  p.c.paused=false;game.run(800);
  assert.deepEqual(p.received,[['p0','rocketEnd'],['p0','hit'],['p0','edits']]);
  p.c.paused=true;
  send('late');
  p.net.generation++;
  p.c.paused=false;game.run(800);
  assert.equal(p.received.length,3);
});

test('seven real controllers, no service: four adopt their warm links and three stop scoring',()=>{
  const g=connectedRoom(7);
  g.run(4000);
  assert.ok([...g.peers.values()].every(p=>p.c.host==='p0'&&!p.c.paused));
  g.cut(['p0','p1','p2']);
  g.run(4500);
  for(const [id,p] of g.peers){
    assert.equal(p.c.owner,'p0');
    if(['p0','p1','p2'].includes(id)){assert.ok(p.c.paused);continue}
    assert.equal(p.c.host,'p3');
    assert.equal(p.net.hostId,'p3');
    assert.ok(!p.c.paused);
    if(id!=='p3')assert.equal(p.roomNet.links.get('p3'),p.endpoints.get('p3'));
  }
  g.cut([]);g.run(3500);
  assert.ok([...g.peers.values()].every(p=>p.c.host==='p3'&&!p.c.paused));
});

test('a stale backup cannot take over a newer score, even as the first candidate',()=>{
  const g=connectedRoom(7);
  for(const p of g.peers.values())p.net.scoreSeq=23;
  g.run(2500);
  g.peers.get('p1').net.scoreSeq=22;
  g.cut(['p0','p5','p6']);
  g.run(6000);
  assert.equal(g.peers.get('p2').c.host,'p2');
  assert.ok(!g.peers.get('p2').c.paused);
  assert.ok(g.peers.get('p0').c.paused);
});
