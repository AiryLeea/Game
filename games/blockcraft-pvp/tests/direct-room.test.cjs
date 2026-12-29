'use strict';

// No sockets. Deliver the same signaling messages in different orders and
// exercise the actual ICE queue and host selection code with a deterministic clock.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = file => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
const scripts = source('91-room.js').split('// Back online:')[0] + '\n' + source('91d-direct.js');
function room(config = {}, location = {}) {
  const net = { id: 'A', epoch: 'test', generation: 3, authorityReady: true };
  const env = {
    net, NET_MAX_PEERS: 32, BC: { flags: {} }, netWorldBusy: () => false,
    window: { BC_NET_CONFIG: config }, location,
    performance: { now: () => 500 }, netValidId: Boolean, netToken: String,
    netIsBotId: id => id.startsWith('bot_'), netIsQueued: id => net.joinQueue?.includes(id),
    document: {hidden:false}
  };
  return Function(...Object.keys(env), scripts + `
    return { net, roomNet, roomPaths, roomOnCands, roomFlushCands, roomBeginCall,
      roomPathRanking, roomPathStable, roomStunUrls, roomIceServers, roomStunResult, roomPathDegraded, roomPathRescueOK, roomNotePong,
      signal: roomSignal, roomResolveSignalUrl, roomOnBeacon, roomPathTick, roomPathSignal,
      receive: m => roomSignalIn({ ...m, from:'B', to:'A', v:ROOM_PROTOCOL }) };`)(...Object.values(env));
}

test('the coordinator follows the site origin unless explicitly configured', () => {
  const resolve = (protocol, host, signalUrl = 'auto') =>
    room({ signalUrl }, { protocol, host, pathname: '/game/index.html' }).roomResolveSignalUrl();
  assert.equal(resolve('http:', '192.168.1.8:8080'), 'ws://192.168.1.8:8080/sig');
  assert.equal(resolve('https:', 'games.example.org'), 'wss://games.example.org/sig');
  assert.equal(resolve('file:', ''), '');
  assert.equal(resolve('http:', 'localhost', 'wss://rooms.example.org/sig'), 'wss://rooms.example.org/sig');
});

test('recent RTT window computes P95 across 60 samples and discards the oldest sample', () => {
  const r = room(), link = {};
  for (let i = 0; i < 60; i++) r.roomNotePong(link, i < 30 ? 80 : 320, 1000 + i * 1300);
  let q = r.roomNet.quality;
  assert.deepEqual([q.count, q.slow, q.recentCount, q.recentP95], [60, 30, 60, 320]);
  for (let i = 0; i < 60; i++) r.roomNotePong(link, 70 + (i % 3), 100000 + i * 1300);
  assert.equal(q.recentCount, 60);
  assert.equal(q.recentP95, 72);
  assert.equal(q.recentSorted.length, 60);
  assert.ok(q.recentSorted.every((v, i, a) => !i || a[i - 1] <= v));
  assert.ok(q.recentRtt.every(value => value >= 70 && value <= 72));
  // A cached quality summary from an older page version is rebuilt safely.
  r.roomNet.quality = { count: 1, total: 80, peak: 80, slow: 0, local: 0, known: 0, moves: 0,
    backlog: 0, loss: null, routePeak: null, framePeak: null };
  r.roomNotePong(link, 123, 200000);
  assert.equal(r.roomNet.quality.recentCount, 1);
  assert.equal(r.roomNet.quality.recentP95, 123);
});

test('early IPv6, mDNS and IPv4 candidates survive the offer; retries never mix ICE rounds', async () => {
  const r = room(), accepted = [];
  const list = ['2001:db8::1', 'device.local', '192.0.2.1'].map((address, i) => ({
    candidate: `candidate:${i} 1 udp 1 ${address} 2334 typ ${i === 2 ? 'srflx' : 'host'}`, sdpMid: '0'
  }));
  const send = (call, nonce) => r.receive({ k: 'cand', list, call, nonce });
  send('first', '1');
  const link = { id: 'B', pc: { addIceCandidate: async c => accepted.push(c.candidate) } };
  r.roomNet.links.set('B', link);
  r.roomBeginCall(link, 'first');
  send('first', '2');
  assert.equal(accepted.length, 0);
  link.remoteReady = true;
  r.roomFlushCands(link); send('first', '3');
  assert.deepEqual(accepted, list.map(c => c.candidate));
  send('second', '4');
  r.roomBeginCall(link, 'second');
  link.remoteReady = true;
  send('first', '5');
  assert.equal(r.roomNet.early.size, 0);
  let failed = false;
  link.pc.addIceCandidate = async c => {
    if (!failed) { failed = true; throw new Error('transient'); }
    accepted.push(c.candidate);
  };
  r.roomFlushCands(link);
  await Promise.resolve();
  send('second', '6');
  await Promise.resolve();
  for (const c of list) assert.equal(accepted.filter(v => v === c.candidate).length, 2);
});

test('custom STUN configuration replaces defaults and can disable discovery', () => {
  const config = {stun: ['turn:ignored.invalid', {urls: 'stun:test.invalid'}]};
  assert.deepEqual(room(config).roomIceServers(1), [{urls:'stun:test.invalid'}]);
  assert.deepEqual(room({stun:[]}).roomIceServers(1), []);
});

test('the shipped STUN list fits in discovery and retries reach every endpoint', () => {
  const window = {};
  Function('window', source('../net-config.js'))(window);
  const config = window.BC_NET_CONFIG;
  const r = room(config);
  assert.deepEqual(r.roomStunUrls(), config.stun);
  const seen = new Set();
  for (let i = 0; i < config.stun.length; i += 4) {
    const batch = r.roomIceServers(i / 4 + 1).map(s => s.urls);
    assert.equal(batch.length, Math.min(4, config.stun.length));
    assert.equal(new Set(batch).size, batch.length);
    for (const url of batch) seen.add(url);
  }
  assert.deepEqual([...seen], config.stun);
});

test('a fast backup gets picked first and recent failures stay out of retries', () => {
  const stun = Array.from({length: 25}, (_, i) => 'stun:node' + i + '.invalid');
  const r = room({stun});
  r.roomStunResult(stun[24], 20);
  assert.equal(r.roomIceServers()[0].urls, stun[24]);
  for (const url of stun.slice(0, 23)) r.roomStunResult(url, Infinity);
  for (const attempt of [1,2,3]) {
    assert.deepEqual(new Set(r.roomIceServers(attempt).map(s => s.urls)), new Set(stun.slice(23)));
  }
  for (const url of stun.slice(23)) r.roomStunResult(url, Infinity);
  assert.equal(r.roomIceServers().length, 4);
});

test('address discovery rotates away from failed STUN nodes and never configures a relay', () => {
  const r = room();
  const first = r.roomIceServers(1).map(s => s.urls);
  r.roomStunResult(first[0], Infinity);
  const retry = r.roomIceServers(2).map(s => s.urls);
  assert.ok(retry.length && !retry.includes(first[0]));
  assert.ok(retry.some(url => !first.includes(url)));
  assert.ok([...first,...retry].every(url => url.startsWith('stun:')));
});

test('never trade an existing player for a visitor; rank reachable visitors before latency', () => {
  const r = room();
  const plan = { members: ['B','C'], waiting: ['D','E'], hubs: ['B','C'], reports: new Map([
    ['B',new Map([['C',20],['D',10]])], ['C',new Map([['D',12],['E',20]])]
  ]) };
  r.roomNet.links.set('B',{ rtt: 11 });
  r.roomNet.links.set('C',{ rtt: 30 });
  assert.deepEqual(r.roomPathRanking(plan), []);
  plan.reports.get('C').set('B',20);
  assert.equal(r.roomPathRanking(plan)[0].id, 'C');
  plan.reports.get('B').set('E',10);
  assert.equal(r.roomPathRanking(plan)[0].id, 'B');
});

test('a stale generation, reconnect or unexpected new member aborts an in-flight handoff', () => {
  const r = room();
  const link = () => ({ open:true, pending:[], dc:{ readyState:'open', bufferedAmount:0 } });
  const plan = { generation:3, epoch:'test', members:['B'], waiting:['C'] };
  r.roomNet.links.set('B',link());
  assert.ok(r.roomPathStable(plan));
  assert.equal(r.roomPathStable({...plan,generation:2}),false);
  r.roomNet.links.get('B').repairAt=500;
  assert.equal(r.roomPathStable(plan),false);
  r.roomNet.links.set('B',link());
  r.roomNet.links.set('C',link());
  assert.equal(r.roomPathStable(plan),false);
});

test('a modest ping advantage does not outweigh upload pressure, loss or slow simulation',()=>{
  const r=room(),plan={members:['B','C'],waiting:[],hubs:['B','C'],capacity:new Map(),
    reports:new Map([['B',new Map([['C',22]])],['C',new Map([['B',22]])]])};
  r.roomNet.links.set('B',{rtt:10});r.roomNet.links.set('C',{rtt:28});
  assert.equal(r.roomPathRanking(plan)[0].id,'B');
  for(const q of [{frame:55},{loss:.15},{upload:10000},{backlog:32000},{jitter:65},{hidden:true}]){
    plan.capacity.set('B',q);
    assert.equal(r.roomPathRanking(plan)[0].id,'C',JSON.stringify(q));
  }
  plan.reports.get('B').clear();
  assert.deepEqual(r.roomPathRanking(plan),[]);
});

function standby(id = 'C', start = 10000) {
  const clock = { now: start };
  const net = { id, epoch: 'test', generation: 3, authorityReady: true, online: true,
    hostTerm: 2, hostId: 'H', lastHostId: 'H', successors: [], joinQueue: [],
    authPlayers: new Map(['H', 'A', 'B', 'C'].map(pid => [pid, { id: pid, queued: false }])) };
  const env = {
    net, clock, roomCombat: {pulse: () => "sp"}, NET_MAX_PEERS: 32, NET_MAX_ROSTER: 63, mqtt:{historyJobs:new Map()},
    mqttNewEpoch:()=> 'trial1',
    BC: { flags: {}, api: {} }, netWorldBusy: () => false,
    window: { BC_NET_CONFIG: { stun: [] } },
    performance: { now: () => clock.now }, navigator: { onLine: true },
    document: { hidden: false }, setTimeout: () => 0, clearTimeout: () => {},
    netValidId: Boolean, netToken: value => typeof value === 'string' ? value : '',
    netIsBotId: pid => pid.startsWith('bot_'), netIsQueued: pid => net.joinQueue.includes(pid),
    roomEpochTag: () => 0x51a7, netPlayerLinkDown: () => {}
  };
  return Function(...Object.keys(env), scripts + `
    const closed = [], sent = [], followed = [], became = [], signals = [], repaired = [];
    roomLinkClose = link => {
      if (link.closed) return; link.closed = true; closed.push(link.id);
      roomNet.standby.delete(link.id); roomNet.trials.delete(link.id); roomNet.links.delete(link.id);
    };
    roomLinkSend = (link, data) => { if (!link?.open) return false; sent.push([link.id, data]); return true; };
    roomPathFollow = id => { followed.push(id); };
    roomBecomeHost = planned => { became.push(!!planned); };
    roomRepair = link => { repaired.push(link.id); };
    roomNet.hostId = 'H'; roomNet.lastHostId = 'H';
    const fakeLink = (pid, extra = {}) => Object.assign({
      id: pid, parked: true, trial: 'tk', open: true, rxAt: clock.now, pending: [], pendingBytes: 0,
      timers: [], repairAt: 0,
      dc: { readyState: 'open', bufferedAmount: 0, send: text => { sent.push([pid, text]); return true; } },
      fast: { readyState: 'open', bufferedAmount: 0 },
      pc: { signalingState: 'stable', connectionState: 'connected' }
    }, extra);
    return { net, roomNet, roomPaths, clock, closed, sent, followed, became, signals, repaired, fakeLink,
      epochTag: roomEpochTag(), standbyPark: roomStandbyPark, standbyFollow: roomStandbyFollow,
      standbyReady: roomStandbyReady, standbyTick: roomStandbyTick, standbyPulse: roomStandbyPulse,
      pathFinish: roomPathFinish, tick: roomTick, networkChanged: roomNetworkChanged,
      choose: roomPathChoose, pathTick:roomPathTick, pathControl:roomPathControl,
      beacon:roomOnBeacon };
  `)(...Object.values(env));
}

test('warm standby keeps only the elected host star, pulses parked links and drops silent ones', () => {
  const c = standby('C'), a = standby('A');
  for (const r of [c, a]) r.roomPaths.plan = { hubs: ['A', 'B', 'C'], ticket: 'tk' };
  c.roomNet.trials.set('A', c.fakeLink('A', { parked: false }));
  c.roomNet.trials.set('B', c.fakeLink('B', { parked: false }));
  c.standbyPark('C');
  assert.equal(c.roomNet.standbyHost, 'C');
  assert.deepEqual([...c.roomNet.standby.keys()].sort(), ['A', 'B']);
  assert.equal(c.standbyReady(), true);
  c.roomNet.standby.delete('A');
  assert.equal(c.standbyReady(), false);
  c.roomNet.standby.set('A', c.fakeLink('A', { parked: false }));
  c.roomNet.standby.get('A').parked = true;
  c.roomNet.standby.get('A').rxAt = c.clock.now;
  assert.equal(c.standbyReady(), true);
  // Exactly the edges touching the standby host survive on ordinary players.
  a.roomNet.trials.set('B', a.fakeLink('B', { parked: false }));
  a.roomNet.trials.set('C', a.fakeLink('C', { parked: false }));
  a.standbyPark('C');
  a.pathFinish();
  assert.deepEqual([...a.roomNet.standby.keys()], ['C']);
  assert.ok(a.closed.includes('B') && !a.closed.includes('C'));
  assert.equal(a.standbyReady(), false);
  // Pulses and replies keep both ends fresh; a silent parked link expires.
  const linkA = c.roomNet.standby.get('A');
  c.clock.now = 11000; c.standbyTick(11000);
  assert.ok(c.sent.some(([id, data]) => id === 'A' && data === 'sp'));
  c.standbyPulse(linkA, 'sp');
  assert.ok(c.sent.some(([id, data]) => id === 'A' && data === 'sr'));
  linkA.rxAt = 18501; c.clock.now = 26502; c.standbyTick(26502);
  assert.ok(c.closed.includes('A'));
});

test('higher-term standby beacon switches a quiet player, but never steals a healthy link', () => {
  const a = standby('A');
  a.roomNet.role = 'player'; a.roomNet.hostId = 'H'; a.roomNet.standbyHost = 'C';
  const parked = a.fakeLink('C', { parked: true, rxAt: 10000 });
  a.roomNet.standby.set('C', parked);
  a.roomNet.links.set('H', a.fakeLink('H', { parked: false, trial: undefined, rxAt: 9500 }));
  const beacon = { from: 'C', realm: a.epochTag, term: 3 };
  assert.equal(a.standbyFollow(beacon), false, 'healthy host link must stay');
  a.roomNet.links.get('H').rxAt = 7500;
  assert.equal(a.standbyFollow(beacon), true);
  assert.deepEqual(a.followed, ['C']);
  a.roomNet.role = 'reconnecting';
  assert.equal(a.standbyFollow({ ...beacon, term: 2 }), false, 'never follow an equal or older term');
  assert.equal(a.standbyFollow({ ...beacon, from: 'B' }), false, 'only the elected standby host qualifies');
});

test('a full warm standby takes over after two unanswered asks; unready players keep the capped rank wait', () => {
  const c = standby('C', 10000);
  Object.assign(c.roomNet, { role: 'reconnecting', hostId: 'H', lastHostId: 'H', hostLeft: false,
    hostTerm: 2, signalUpAt: 0, whoAt: 0, whoCount: 0, goneAt: 0, downAt: 9000,
    beaconAt: -Infinity, tickAt: 0, standbyHost: 'C' });
  for (const id of ['A', 'B']) c.roomNet.standby.set(id, c.fakeLink(id, { parked: true, rxAt: 10000 }));
  c.roomNet.brokers.push({ ready: true, kind: 'ws-sig', ws: { send: payload => c.signals.push(payload) } });
  c.clock.now = 10000; c.tick();
  assert.equal(c.roomNet.whoCount, 1);
  assert.deepEqual(c.became, []);
  c.clock.now = 11000; c.tick();
  assert.equal(c.roomNet.whoCount, 2);
  assert.deepEqual(c.became, [false]);

  const fallback = standby('C', 10000);
  Object.assign(fallback.roomNet, { role: 'reconnecting', hostId: 'H', lastHostId: 'H', hostLeft: false,
    hostTerm: 2, signalUpAt: 0, whoAt: 0, whoCount: 5, goneAt: 0, downAt: 9000,
    beaconAt: -Infinity, tickAt: 0, standbyHost: '' });
  fallback.roomNet.brokers.push({ ready: true, kind: 'ws-sig', ws: { send: () => {} } });
  fallback.clock.now = 10000; fallback.tick();
  assert.equal(fallback.roomNet.goneAt, 10000);
  assert.deepEqual(fallback.became, []);
  fallback.clock.now = 12000; fallback.tick();
  assert.deepEqual(fallback.became, [], 'rank 2 must still wait 2.4s after the gone threshold');
  fallback.clock.now = 12500; fallback.tick();
  assert.deepEqual(fallback.became, [false]);
});

test('a warm standby candidate treats a few silent seconds as host loss and takes over', () => {
  const c = standby('C', 15000);
  Object.assign(c.roomNet, { role: 'player', hostId: 'H', lastHostId: 'H', hostLeft: false,
    hostTerm: 2, signalUpAt: 0, whoAt: 0, whoCount: 0, goneAt: 0, downAt: 0,
    beaconAt: -Infinity, tickAt: 14500, standbyHost: 'C' });
  for (const id of ['A', 'B']) c.roomNet.standby.set(id, c.fakeLink(id, { parked: true, rxAt: 15000 }));
  c.roomNet.links.set('H', c.fakeLink('H', { parked: false, trial: undefined, rxAt: 11000 }));
  const broker = { ready: true, kind: 'ws-sig', ws: { send: payload => { if (String(payload).includes('"ping"')) broker.probeAt = 0; } } };
  c.roomNet.brokers.push(broker);
  c.tick();
  assert.equal(c.roomNet.role, 'reconnecting');
  assert.ok(c.closed.includes('H'));
  assert.deepEqual(c.became, []);
  c.clock.now = 15500; c.tick();
  assert.equal(c.roomNet.whoCount, 1);
  c.clock.now = 16500; c.tick();
  assert.equal(c.roomNet.whoCount, 2);
  assert.deepEqual(c.became, [false]);
});

test('a network switch immediately restarts ICE on the active player link and ignores burst events', () => {
  const p = standby('A', 10000);
  p.roomNet.role = 'player'; p.roomNet.hostId = 'H';
  p.roomNet.links.set('H', p.fakeLink('H', { parked: false, trial: undefined, open: true }));
  p.roomNet.brokers.push({ ready: true, kind: 'ws-sig', fails: 0, connect() {}, ws: { send() {} } });
  p.networkChanged();
  assert.deepEqual(p.repaired, ['H']);
  p.clock.now = 10200; p.networkChanged();
  assert.deepEqual(p.repaired, ['H'], 'duplicate events from one interface change are coalesced');
});

test('a host network switch asks players to start ICE instead of sending an ignored offer', () => {
  const h = standby('H', 10000);
  h.roomNet.role = 'host'; h.roomNet.hostId = 'H';
  h.roomNet.links.set('A', h.fakeLink('A', { parked: false, trial: undefined, open: true }));
  h.roomNet.brokers.push({ ready: true, kind: 'ws-sig', fails: 0, connect() {}, ws: { send() {} } });
  h.networkChanged();
  assert.deepEqual(h.repaired, [], 'host must not send a non-trial ICE offer');
  assert.ok(h.sent.some(([id, data]) => id === 'A' && data === '{"t":"roomNetChanged"}'));
});

test('refreshed sessions use a new signaling nonce namespace for the same player id', () => {
  const r = room(), nonces = [];
  r.roomNet.brokers.push({ ready: true, kind: 'ws-sig', ws: { send: payload => nonces.push(JSON.parse(payload).nonce) } });
  r.roomNet.signalTag = 'page-one';
  r.signal({ k: 'who' }); r.signal({ k: 'who' });
  r.roomNet.signalTag = 'page-two';
  r.signal({ k: 'who' });
  assert.deepEqual(nonces, ['A:page-one:1', 'A:page-one:2', 'A:page-two:3']);
});

test('mid-match rescue requires multiple active slow lines and verified gains in both directions',()=>{
  const r=room(),members=['B','C','D'],now=7000;
  const plan={members,waiting:[],hubs:['B'],capacity:new Map([['B',{hidden:false}]]),
    baseline:new Map([['B',45],['C',590],['D',635]]),
    reports:new Map([['B',new Map([['C',20],['D',30]])],['C',new Map([['B',20]])],['D',new Map([['B',30]])]])};
  for(const id of members)r.roomNet.links.set(id,{open:true,slowCount:id==='B'?0:4,slowAt:3900,pongAt:6900,rtt:plan.baseline.get(id)});
  const best=r.roomPathRanking(plan)[0];
  const ok=()=>r.roomPathRescueOK(plan,best,now);
  assert.equal(ok(),true);
  r.net.joinQueue=['C'];assert.equal(ok(),false);r.net.joinQueue=[];
  const d=r.roomNet.links.get('D');
  d.slowCount=1;assert.equal(ok(),false);
  d.slowCount=4;d.pongAt=4000;assert.equal(ok(),false);
  d.pongAt=6900;plan.reports.get('D').set('B',790);assert.equal(ok(),false);
  plan.reports.get('D').set('B',30);plan.capacity.get('B').hidden=true;assert.equal(ok(),false);
  plan.capacity.get('B').hidden=false;plan.baseline.delete('C');assert.equal(ok(),false);
  plan.baseline.set('C',590);assert.equal(ok(),true);
  plan.reports.get('B').set('C',565);plan.reports.get('B').set('D',595);assert.equal(ok(),false);
});

test('managed join trouble stays on the joining seat, not a new host election',()=>{
  const c=standby('H');
  const {roomNet:r,roomPaths:p}=c;
  r.role='host';r.control={managed:true,term:2,host:'H'};r.routes={tick(){}};
  r.brokers.push({ready:true});
  r.links.set('A',c.fakeLink('A',{parked:false,trial:undefined}));
  r.links.set('B',c.fakeLink('B',{open:false,parked:false,trial:undefined}));
  p.waiting.set('B',9900);
  c.pathTick(10000);
  assert.equal(p.plan,null);
  assert.equal(p.waiting.size,0);
  assert.equal(c.closed.length,0);
});

test('a newly announced authority can answer the offer made before it was ready, without redialing',()=>{
  const c=standby('C'),r=c.roomNet;
  r.role='reconnecting';r.control={managed:true,term:3,host:'H',members:new Set(['C','H'])};
  r.brokers.push({ready:true,kind:'ws-sig',ws:{send:s=>c.signals.push(JSON.parse(s))}});
  const l=c.fakeLink('H',{parked:false,open:false,trial:undefined,offerSdp:'stub',round:1,call:'cold1'});
  l.pc.signalingState='have-local-offer';
  r.links.set('H',l);
  c.beacon({from:'H',term:2});
  c.beacon({from:'A',term:3});
  assert.equal(c.signals.length,0);
  c.beacon({from:'H',term:3});
  c.beacon({from:'H',term:3});
  assert.deepEqual(c.signals.map(m=>[m.k,m.to,m.call]),[['offer','H','cold1']]);
  assert.equal(r.links.get('H'),l);
});

test('a managed standby takeover preserves the incumbent direct channel and five warm guest channels',()=>{
  const net={id:'B',hostId:'A',online:true,authPlayers:new Map('ABCDEFG'.split('').map(id=>[id,{id}])),
    pings:new Map()};
  const env={net,BC:{flags:{}},window:{},document:{hidden:false},performance:{now:()=>5000},
    clearTimeout(){},setTimeout(){},netEmitStatus(){},netIsBotId:()=>false};
  const run=Function(...Object.keys(env),scripts+`
    const up=[];
    netStub();
    function netStub(){
      roomNet.hostId='A';roomNet.role='player';roomNet.standbyHost='B';
      roomNet.control={managed:true,host:'B',online:new Set(net.authPlayers.keys())};
      for(const id of net.authPlayers.keys())if(id!=='B'){
        const l={id,open:true,parked:id!=='A',rxAt:4900,timers:[],pending:[],pendingBytes:0,
          pc:{close(){}},dc:{readyState:'open',bufferedAmount:0,close(){}}};
        if(l.parked)l.trial='measured';
        (l.parked?roomNet.standby:roomNet.links).set(id,l);
      }
    }
    const netHostStart=()=>{},netHostLinkUp=id=>up.push(id);
    roomStartBeacon=()=>{};
    return (fault)=>{
      const old=roomNet.links.get('A');
      if(fault==='left')roomNet.control.online.delete('A');
      if(fault==='relay')old.virtual=true;
      if(fault==='stale')old.rxAt=0;
      roomBecomeHost();
      return [up.sort().join(''),roomNet.links.get('A')===old,roomNet.standby.size];
    };
  `);
  assert.deepEqual(run(...Object.values(env))(),['ACDEFG',true,0]);
  for(const fault of ['left','relay','stale'])assert.deepEqual(run(...Object.values(env))(fault),['CDEFG',false,0]);
});

test('the classic host-loss timer does not tear down a managed seat while a new route is being confirmed',()=>{
  const c=standby('C',15000),r=c.roomNet;
  Object.assign(r,{role:'player',tickAt:14500,standbyHost:'C',
    control:{managed:true,host:'H',tick(){},begin(){}},routes:{tick(){}}});
  for(const id of ['A','B'])r.standby.set(id,c.fakeLink(id));
  r.links.set('H',c.fakeLink('H',{parked:false,trial:undefined,rxAt:11000}));
  c.tick();
  assert.deepEqual(c.closed,[]);
  assert.equal(r.role,'player');
});
