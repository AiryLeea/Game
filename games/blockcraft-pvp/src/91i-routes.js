/* Players retain their logical seat on all paths. Only a server-confirmed
   pair may relay; the forwarding browser never receives the pair's key. */
'use strict';
// The RTT and delivery history belong to one end-to-end path, not to the
// current direct link. A late echo cannot count as a fresh successful probe.
function roomRelayHistory() {
  const pending=new Map(), samples=[];
  let last=0;
  function finish(at,ms) {
    samples.push({at,ms});
    if (samples.length>10) samples.shift();
    if (ms!==null) last=at;
  }
  function expire(at) {
    for (const [id,sent] of pending) {
      if (at-sent<1200) break;
      pending.delete(id);
      finish(at,null);
    }
    while (samples.length && at-samples[0].at>12000) samples.shift();
  }
  function sent(id,at) { expire(at); pending.set(id,at); }
  function received(id,at) {
    expire(at);
    const start=pending.get(id);
    if (start===undefined || at<start) return false;
    pending.delete(id);
    finish(at,at-start);
    return true;
  }
  function read(at) {
    expire(at);
    const times=samples.filter(s=>s.ms!==null).map(s=>s.ms).sort((a,b)=>a-b);
    if (!times.length || at-last>2800) return null;
    const ms=times[Math.floor(times.length/2)];
    const jitter=times[Math.ceil(times.length*.9)-1]-times[Math.floor(times.length*.1)];
    const loss=1-times.length/samples.length;
    const recent=samples.slice(-3);
    return {ms,jitter,loss,worst:Math.max(...recent.map(s=>s.ms)),stable:recent.length===3 && recent.every(s=>s.ms!==null) &&
      loss<.03 && jitter<=Math.max(35,ms*.5),score:ms+jitter*.6+loss*450};
  }
  return {sent,received,read};
}

function roomRelayChoice(current, candidates, distressed, urgent) {
  let winner=null;
  for (const route of candidates) {
    const q=route.quality;
    if (!q || route.busy || route===current?.path) continue;
    if (!urgent) {
      if (!q.stable || !Number.isFinite(current?.rtt)) continue;
      const gain=current.rtt-q.worst;
      const faster=gain>=30 && q.worst<=current.rtt*.8;
      // Congestion is a reason to consider a clean alternative, not a veto.
      // Bound the RTT premium so that a very slow detour cannot win on loss.
      const relief=distressed && q.loss<.03 && q.jitter<=25 && q.worst<=current.rtt+20;
      if (!faster && !relief) continue;
      if (!relief && q.score>=current.rtt) continue;
    }
    if (!winner || q.score<winner.quality.score ||
        (q.score===winner.quality.score && route.via<winner.via)) winner=route;
  }
  return winner;
}

// Only selected routes consume seats. The link to the host already carries
// our own input plus the guests' upstream packets. Count that uplink once,
// then add the forwarded traffic leaving through each guest's data channel.
function roomRelayCapacity() {
  const active=new Map();
  let last=0, nextAdd=0, nextDrop=0, strikes=0, upstream=0, toHost=0;
  const queue=l=>(l?.pendingBytes||0)+(l?.dc?.bufferedAmount||0)+(l?.fast?.bufferedAmount||0);
  const rtt=h=>h.rtt ?? h.iceRtt ?? 0;
  const rate=(previous,bytes,dt)=>Math.max(previous*.75,bytes*8000/dt);
  function reset() {
    active.clear();
    last=nextAdd=nextDrop=strikes=upstream=toHost=0;
  }
  function used(host) {
    let bps=Math.max(host.sentBps||0,128000+upstream);
    for (const row of active.values()) bps+=row.down;
    return bps;
  }
  function healthy(host,frame,at) {
    return frame<35 && !host.repairAt && !host.pending.length && queue(host)<8192 &&
      (host.loss||0)<.03 && (host.jitter||0)<30 && rtt(host)<180 &&
      (!host.pongAt || at-host.pongAt<3500);
  }
  function admit(id,host,frame,at,actors,others) {
    if (active.has(id)) return true;
    if (at<nextAdd || strikes || active.size>=others || !healthy(host,frame,at)) return false;
    if (active.size && (!(Number.isFinite(host.rtt) || Number.isFinite(host.iceRtt)) || !frame)) return false;
    // A new guest starts at 30 Hz. Include the authenticated envelope and
    // base64 expansion, and leave 30% free for bursts, voice and the player.
    const estimate=30*8*(144+Math.ceil((26+32*actors)*4/3));
    if (host.uploadBps && used(host)+estimate>host.uploadBps*.7) return false;
    active.set(id,{id,at,bytes:0,down:0,backlog:0});
    // No bitrate estimate on some browsers: observe a longer trial rather
    // than interpreting the last measured traffic rate as a speed limit.
    nextAdd=at+(host.uploadBps?2000:4000);
    return true;
  }
  function record(id,bytes,up) {
    const row=active.get(id);
    if (up) toHost+=bytes;
    else if (row) row.bytes+=bytes;
  }
  function sample(host,frame,links,at) {
    const dt=at-last;
    if (dt<450) return;
    last=at;
    upstream=rate(upstream,toHost,dt); toHost=0;
    let worst=null, maxQueue=0;
    for (const [id,row] of active) {
      const l=links.get(id);
      if (!l?.open || row.shareUntil && at>row.shareUntil) {active.delete(id); continue;}
      row.down=rate(row.down,row.bytes,dt); row.bytes=0;
      row.backlog=queue(l);
      if (!worst || row.backlog>worst.backlog || row.backlog===worst.backlog &&
          (row.down>worst.down || row.down===worst.down && row.at>worst.at)) {
        worst=row;
      }
      maxQueue=Math.max(maxQueue,row.backlog);
    }
    const load=host.uploadBps ? used(host)/host.uploadBps : 0;
    const pressure=frame>=35 || rtt(host)>=220 || (host.jitter||0)>=45 ||
      (host.loss||0)>=.05 || queue(host)>=16384 || maxQueue>=16384 || load>.85;
    strikes=pressure ? strikes+1 : 0;
    if (!healthy(host,frame,at) || load>.7 || maxQueue>=8192) nextAdd=Math.max(nextAdd,at+2000);
    if (worst && at>=nextDrop && (strikes>=3 || maxQueue>=65536 || queue(host)>=65536)) {
      nextAdd=at+5000; nextDrop=at+1500; strikes=0;
      active.delete(worst.id);
      return worst.id;
    }
  }
  return {active,reset,healthy,admit,record,sample};
}

// Only replaceable data, input duplicates and latency probes may bypass the
// ordered lane. Membership and switching messages stay on the ordered path.
function roomRelayFast(kind) {
  return kind===1 || kind===4 || kind===5 || kind===6 || kind===9;
}

// A small receive window allows an input or an echo to overtake another
// datagram. Record a number only after the authenticated payload is available.
function roomRelayAcceptFast(route,n) {
  if (n<=0 || !Number.isSafeInteger(n) || n<=route.fastTop-128 || route.recent[n%128]===n) return false;
  route.fastTop=Math.max(route.fastTop,n);
  route.recent[n%128]=n;
  return true;
}

roomNet.routes=(()=>{
  const c=roomNet.control, parallel=new Map(), bridges=new Map(), routes=new Map(), offers=new Map();
  const requests=new Map(), grants=new Map(), tried=new Map();
  const capacity=roomRelayCapacity();
  let selecting=null, pressureSince=0, rotateAt=0;
  const enc=new TextEncoder(), dec=new TextDecoder();
  let dial=0, check=-Infinity, next=0, rotate=0, dualUntil=0, retry=0;
  const now=()=>performance.now();
  const enabled=()=>c.managed && c.term && (!c.paused || c.voting) && !c.stopped;
  const isHost=()=>net.id===c.host;
  const fresh=t=>typeof t==='string' && /^(aux|race)_/.test(t);
  // One guest may reach the host through several helpers simultaneously.
  const pathKey=(guest,via)=>guest+'@'+via;
  const current=r=>r.term===c.term && routes.get(r.keyId)===r;
  const forward=()=>{
    const conn=navigator.connection;
    const mobile=navigator.maxTouchPoints>0 || /Android|iPhone|iPad/i.test(navigator.userAgent);
    return roomConfig().playerRelay!==false && !conn?.saveData && conn?.type!=='cellular' &&
      (!mobile || ['wifi','ethernet'].includes(conn?.type));
  };
  function canForward() {
    const host=roomNet.links.get(c.host);
    return !isHost() && forward() && !document.hidden && host?.open && !host.virtual &&
      !host.repairAt && host.dc?.readyState==='open';
  }
  function retire(id) {
    const link=parallel.get(id);
    if (link?.trial?.startsWith('aux_')) roomLinkClose(link);
    if (requests.delete(id)) next=0;
    if (selecting?.via===id) selecting=null;
    offers.delete(id); bridges.delete(id); routes.delete(pathKey(net.id,id)); capacity.active.delete(id);
  }
  function stop(handoff=false) {
    for (const link of [...parallel.values()]) {
      if(handoff && link.open && link.trial?.startsWith('aux_') && c.members.has(link.id) &&
          !roomNet.reserve.has(link.id) && (isHost() || link.id===c.host)) {
        parallel.delete(link.id);
        link.trial='warm_'+link.call;
        link.rxAt=now();
        roomNet.reserve.set(link.id,link);
      } else roomLinkClose(link);
    }
    dial=next=dualUntil=retry=rotate=0; check=-Infinity;
    parallel.clear();bridges.clear();routes.clear();offers.clear();requests.clear();
    grants.clear();tried.clear();capacity.reset();
    selecting=null; pressureSince=rotateAt=0;
  }
  function allowed(m) {
    if (!enabled() || !fresh(m.trial) || !c.members.has(m.from)) return false;
    if (m.trial.startsWith('race_')) return m.from===c.host || isHost();
    return parallel.get(m.from)?.trial===m.trial || offers.get(m.from)?.trial===m.trial ||
      requests.get(m.from)?.trial===m.trial;
  }
  function signal(m) {
    if (!enabled() || !['routeAsk','routeOK'].includes(m.k)) return false;
    if (!netToken(m.call) || !m.call.startsWith('aux_')) return true;
    if (!c.online.has(m.from) || m.from===c.host || m.from===net.id || parallel.has(m.from)) return true;
    const request=requests.get(m.from);
    if (m.k==='routeAsk' && canForward() && capacity.healthy(roomNet.links.get(c.host),roomFrameCost,now())) {
      // Two devices may ask one another during the same round. Prefer the
      // stranded player, then use the same tie break at both ends.
      if (request) {
        const keepRequest=request.needed!==!!m.needed ? request.needed : net.id<m.from;
        if (keepRequest) return true;
        requests.delete(m.from);
      }
      offers.set(m.from,{trial:m.call,at:now()});
      roomSignal({k:'routeOK',to:m.from,call:m.call});
    } else if (m.k==='routeOK' && request?.trial===m.call) {
      roomConnect(m.from,m.call);
    }
    return true;
  }
  function race() {
    if (!enabled() || isHost() || !c.host) return;
    dualUntil=now()+1000;
    if (!parallel.has(c.host) && roomSignalReady() && c.online.has(c.host)) {
      roomConnect(c.host,'race_'+mqttNewEpoch());retry=now()+6000;
    }
  }
  // Pings and roster updates can keep arriving while the fast lane is
  // stalled. Only expect continuous world frames during active gameplay.
  function silence(link,at) {
    if (!link?.open) return Infinity;
    const quiet=at-link.rxAt;
    if (!net.online || !net.authorityReady || document.hidden || !BC.flags.playing ||
        BC.flags.matchOver || BC.flags.queued || netWorldBusy()) {
      link.expectWorldAt=at;link.worldPaused=true;
      return quiet;
    }
    if (link.worldPaused) {link.expectWorldAt=at;link.worldPaused=false;}
    link.expectWorldAt ||= link.worldAt || at;
    return Math.max(quiet,at-Math.max(link.worldAt||0,link.expectWorldAt));
  }
  // Leave room for normal scheduling jitter and at least three real samples.
  // A steady long-haul path gets a larger grace period than a local one.
  const grace=l=>Math.max(150,Math.min(650,(l?.rtt??80)+2*(l?.jitter||0)+3000/(l?.targetHz||30)));
  const silenceLimit=l=>!net.online?2300:Math.max(350,Math.min(1200,grace(l)*2));
  function promote(l) {
    if (!roomCurrent(l)) return;
    const old=roomNet.links.get(l.id);
    if (!isHost()) {
      if (selecting?.route) retire(selecting.via);
      selecting=null;
      check=now(); pressureSince=0;
    } else grants.delete(l.id);
    if (old?.path && !isHost()) retire(old.path.via);
    const live=replaceLink(old,l);
    parallel.delete(l.id); roomPathAdopt(l);
    connected(l,live);
  }
  function probe(l,data) {
    if (l.trial.startsWith('aux_')) {
      if (data===undefined && requests.get(l.id)?.trial===l.trial) c.send('via',{peer:l.id,trial:l.trial});
      else if (selecting?.route?.channel===l && data==='busy:'+selecting.seq) {
        // Leave the current path in place and try another measured candidate.
        selecting.route.fullUntil=now()+4000;
        selecting=null;
      } else if (typeof data==='string' && data[0]==='!') hop(l.id,data);
      return;
    }
    if (data===undefined && !isHost()) {
      l.testAt=now();roomLinkSend(l,'time',false);
    } else if (data==='time' && isHost()) roomLinkSend(l,'timed',false);
    else if (data==='timed' && !isHost()) {
      const old=roomNet.links.get(c.host), elapsed=now()-l.testAt;
      const faster=!old?.open || old.repairAt || silence(old,now())>=silenceLimit(old) ||
        old.virtual && elapsed<=(old.rtt||500)+5;
      if (!faster) {roomLinkClose(l);return;}
      l.goodAt ||= now();
      if (old?.virtual && silence(old,now())<silenceLimit(old) && now()-l.goodAt<2950) {
        l.timers.push(setTimeout(()=>{if(roomCurrent(l)){l.testAt=now();roomLinkSend(l,'time',false);}},500));
      } else roomLinkSend(l,'use',false);
    } else if (data==='use' && isHost()) {
      roomLinkSend(l,'using',false); promote(l);
    } else if (data==='using' && !isHost()) promote(l);
  }
  function replaceLink(old,link) {
    if (!old) return false;
    const live=old.open && net.online && net.authorityReady && c.uid && net.epoch===c.uid &&
      net.hostId===c.host && net.hostTerm===c.term && !netWorldBusy() &&
      net.authPlayers.has(isHost()?link.id:net.id);
    if (live) {
      link.lastGameEvent=old.lastGameEvent;
      link.recentGame=old.recentGame;
    }
    if (live && isHost()) {
      // Keep only actual delivery history for this seat's current match.
      // The new transport must negotiate its own base and bandwidth.
      link.sentFrames=old.sentFrames;
      link.compactEvents=old.compactEvents;
      link.page=old.page;
      link.resumeLife=net.authPlayers.get(link.id).life;
    }
    roomLinkClose(old,live && !isHost() && link.virtual);
    return live;
  }
  function connected(link,live) {
    if (live && link.recentGame?.items.length) {
      const at=now();
      // Re-send the original sequence numbers before any newer actions.
      // The host deduplicates commands and the guest deduplicates events.
      if (!isHost() && roomPrediction?.commands.length) {
        roomLinkSend(link,roomInputPacket(roomPrediction),false);
      }
      for (const item of link.recentGame.items) {
        if (at-item.at<=1500 && !roomLinkSend(link,item.text,false)) break;
      }
      if (!roomCurrent(link)) return;
    }
    if (isHost()) netHostLinkUp(link.id,live);
    else {
      roomNet.role='player';roomNet.hostId=link.id; roomNet.failure='';
      if(live)netPlayerPathChanged(link);
      else {
        netSetAuthority(link.id,false);
        netPlayerLinkUp(link.id);
      }
      roomNotify(!link.virtual?'已恢复玩家直连':'已切换玩家中继');
      dial=0; retry=now()+4000;
    }
  }
  function install(id,via,route) {
    const old=roomNet.links.get(id);
    if (old?.virtual && old.path===route && old.via===via) return old;
    if (!isHost() && old?.path && old.path!==route) retire(old.path.via);
    const link={id,virtual:true,via,path:route,open:true,pending:[],pendingBytes:0,timers:[],
      route:via,rxAt:now(),targetHz:30,startedAt:now(),call:mqttNewEpoch()};
    const live=replaceLink(old,link);
    roomNet.links.set(id,link);
    connected(link,live);
    return link;
  }
  const b64=bytes=>{
    let s='';
    for (let i=0;i<bytes.length;i+=8192) s+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return btoa(s);
  };
  const decode=s=>Uint8Array.from(atob(s),x=>x.charCodeAt(0));
  function frame(data,type) {
    const text=typeof data==='string', body=text?enc.encode(data):new Uint8Array(data);
    const bytes=new Uint8Array(body.length+2);
    bytes[0]=type; bytes[1]=text?1:0; bytes.set(body,2);
    return bytes;
  }
  function exchange(id,route,nonce,kind) {
    const bytes=frame(nonce,kind);
    return route?.id===id && relay(route,bytes);
  }
  function select(route,at) {
    // One request wins. A candidate can reserve a slot, but the host keeps
    // its current link until the guest explicitly commits this exact attempt.
    if (!selecting) selecting={route,via:route?.via,at,last:-Infinity,nonce:mqttNewEpoch(),urgent:!!dial,
      base:roomNet.links.get(c.host),hadLink:!!roomNet.links.get(c.host)?.open};
    if (selecting.route!==route || at-selecting.last<450) return;
    selecting.last=at;
    if (exchange(c.host,route,selecting.nonce,2)) selecting.seq=route.sent;
  }
  function packet(id,bytes,via,route) {
    if (!enabled() || bytes.length<2 || !c.members.has(id) || !isHost() && id!==c.host) return;
    const kind=bytes[0], content=bytes[1]?dec.decode(bytes.subarray(2)):bytes.slice(2).buffer;
    const link=roomNet.links.get(id);
    if (kind===2 && isHost() && netToken(content)) {
      grants.set(id,{route,nonce:content,at:now(),base:link});
      exchange(id,route,content,3);
      return;
    }
    if (kind===3 && !isHost()) {
      if (!selecting || selecting.route!==route || selecting.nonce!==content ||
          now()-selecting.at>5000 || (link?.open && (!selecting.hadLink || link!==selecting.base))) return;
      if (selecting.urgent && silence(link,now())<silenceLimit(link)) {
        if (route) retire(route.via);
        selecting=null;
        return;
      }
      if (!exchange(id,route,content,7)) return;
      selecting=null; check=now(); pressureSince=0;
      install(id,via,route);return;
    }
    if (kind===7 && isHost()) {
      const grant=grants.get(id);
      if (!grant || grant.route!==route || grant.nonce!==content || now()-grant.at>5000 ||
          (link?.open && link!==grant.base)) return;
      grants.delete(id);
      install(id,via,route);return;
    }
    if (kind===4 && isHost() && link?.open && content instanceof ArrayBuffer && [1,7].includes(new Uint8Array(content)[0])) {
      roomReceiveBinary(link,content);return;
    }
    if(kind===9 && isHost() && link?.open && typeof content==='string' && content.length<=1024){
      // Fast copies may overtake the ordered shot/throw. If a preceding action
      // or its movement is missing, leave delivery to the ordered channel.
      const r=net.authPlayers.get(id);
      let copy;try{copy=JSON.parse(content)}catch{return}
      if(!r?.drive || !Array.isArray(copy) || copy.length!==3 || copy[0]!==r.drive.stream ||
          !Number.isSafeInteger(copy[1]) || copy[1]>r.drive.seq || typeof copy[2]!=='string')return;
      let action;try{action=JSON.parse(copy[2])}catch{return}
      if(action && ['shot','throwPrep','throwCast'].includes(action.t) && action.life===r.life &&
          action.seq===r.seqIn+1 && action.epoch===net.epoch && action.generation===net.generation &&
          (action.t!=='shot' || action.weapon===r.weapon && action.ray?.stream===r.drive.stream &&
           action.ray.move<=r.drive.seq))roomInbound(id,copy[2]);
      return;
    }
    if (kind===5 && isHost() && route) {
      route.answer=now();
      relay(route,frame(content,6));
      return;
    }
    if (kind===6 && route && !isHost()) {
      const at=now();
      if (route.history.received(content,at)) route.answer=at;
      return;
    }
    if (kind===8 && isHost() && route && link?.open && !link.virtual) {
      route.shareUntil=now()+3500;
      return;
    }
    if (!link?.virtual || link.via!==via || link.path!==route || kind>1) return;
    link.rxAt=now();
    if (typeof content==='string') roomInbound(id,content);
    else roomReceiveBinary(link,content);
  }
  function control(m) {
    if (m.op==='bridge' && canForward() && m.host===c.host && offers.has(m.peer) &&
        (!m.trial || offers.get(m.peer).trial===m.trial)) bridges.set(m.peer,m.host);
    if (m.op==='via' && crypto.subtle && typeof m.key==='string') {
      if (m.term!==c.term || !c.online.has(m.via) || !c.members.has(m.peer)) return;
      if (!isHost() && (m.peer!==c.host || !requests.has(m.via) || !parallel.get(m.via)?.open ||
          m.trial && requests.get(m.via).trial!==m.trial)) return;
      const keyId=pathKey(isHost()?m.peer:net.id,m.via);
      const existing=routes.get(keyId);
      if (existing && m.trial && existing.trial===m.trial && existing.channel===firstHop(existing)) return;
      const raw=Uint8Array.from(m.key.match(/../g),s=>parseInt(s,16));
      const key=crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
      const r={id:m.peer,via:m.via,keyId,key,trial:m.trial,term:c.term,tx:Promise.resolve(),rx:Promise.resolve(),
        sent:0,seen:0,queued:0,fastSent:0,fastTop:0,recent:new Float64Array(128),encoding:0,decoding:0,
        history:roomRelayHistory(),answer:now(),asked:-Infinity,created:now()};
      r.channel=firstHop(r);
      routes.set(keyId,r);
    }
  }
  function firstHop(r) {
    return isHost()?roomNet.links.get(r.via):parallel.get(r.via);
  }
  function relay(r,bytes) {
    const link=firstHop(r);
    const fast=roomRelayFast(bytes[0]);
    if (!link?.open || link.virtual || link!==r.channel || !current(r) || (fast ? r.encoding>=4 : r.queued>=96)) return false;
    if (fast && (link.fast?.readyState==='open' ? link.fast.bufferedAmount>8192 :
        link.pending?.length || link.dc?.bufferedAmount>8192)) return false;
    // Only the traffic class is visible to the helper. Authenticate it with
    // the payload so the helper cannot relabel an event as a lightweight probe.
    const header=`${net.id}:${r.id}:${r.term}:${fast?++r.fastSent:++r.sent}:${bytes[0]}`;
    const transmit=async()=>{
      const iv=crypto.getRandomValues(new Uint8Array(12));
      const aad=enc.encode(header);
      const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},await r.key,bytes);
      if (!roomCurrent(link) || !current(r) || (bytes[0]<=1 && roomNet.links.get(r.id)?.path!==r)) return;
      if(fast) {
        const buf=new Uint8Array(2+aad.length+12+data.byteLength);
        buf[0]=224;buf[1]=aad.length;buf.set(aad,2);buf.set(iv,2+aad.length);
        buf.set(new Uint8Array(data),14+aad.length);
        roomLinkSend(link,buf.buffer,true);
        return;
      }
      const text='!'+header+':'+b64(iv)+':'+b64(new Uint8Array(data));
      if (!roomLinkSend(link,text,fast) && !fast) failRoute(r);
    };
    if (fast) {
      r.encoding++;
      transmit().catch(()=>{}).finally(()=>r.encoding--);
    } else {
      r.queued++;
      r.tx=r.tx.then(transmit).catch(()=>failRoute(r)).finally(()=>r.queued--);
    }
    return true;
  }
  function failRoute(r) {
    if (!current(r)) return;
    // A forwarded seat failing must not close the helper's own host link.
    if (!isHost()) retire(r.via);
    else routes.delete(r.keyId);
    const l=roomNet.links.get(r.id);
    if (l?.path===r) roomLinkLost(l);
  }
  function binary(link,data) {
    const bytes=new Uint8Array(data);
    if (bytes[0]===225 || bytes[0]===226) {
      if(enabled() && bytes.length<=16000)receiveGroup(link,bytes);
      return true;
    }
    if (bytes[0]!==224)return false;
    const end=2+bytes[1];
    if(end<11 || end>150 || bytes.length<end+30 || bytes.length>16000)return true;
    const fields=dec.decode(bytes.subarray(2,end)).split(':');
    if(fields.length!==5 || !roomRelayFast(+fields[4]))return true;
    return hop(link.id,data,true,[...fields,bytes.subarray(end,end+12),bytes.subarray(end+12)]);
  }
  function receiveGroup(link,bytes) {
    if (isHost() || bytes.length<45 || c.paused)return;
    const header=new DataView(bytes.buffer);
    const end=7+header.getUint16(5);
    if(header.getUint32(1)!==c.term || end<28 || end>bytes.length ||
        header.getUint32(8)!==net.generation || header.getUint32(24)!==roomEpochTag())return;
    const body=bytes.subarray(0,end),host=roomNet.links.get(c.host);
    if(!host?.open)return;
    function consume(meta){
      const wire=roomUnshare(body,meta);
      if(wire)roomReceiveBinary(host,wire,meta);
    }
    if(bytes[0]===225){
      if(link!==host || link.virtual || end+17>bytes.length)return;
      consume(bytes.subarray(end,end+17));
      if(!canForward())return;
      const routed=new Set();
      for(let pos=end+17;pos<bytes.length;){
        const len=bytes[pos++],start=pos+len;
        if(!len || len>40 || start+45>bytes.length || routed.size>=8)return;
        const id=dec.decode(bytes.subarray(pos,start)),to=parallel.get(id);
        pos=start+45;
        if(routed.has(id) || bridges.get(id)!==c.host || !capacity.active.has(id) ||
            !to?.open || loaded(to))continue;
        routed.add(id);
        const copy=new Uint8Array(end+45);
        copy.set(body);copy[0]=226;copy.set(bytes.subarray(start,pos),end);
        if(roomLinkSend(to,copy.buffer,true))capacity.record(id,copy.length,false);
      }
      return;
    }
    const r=routes.get(pathKey(net.id,link.id));
    if(!r || r.channel!==link || !current(r) || end+45!==bytes.length || r.decoding>=8 ||
        (host.path!==r && !(r.requestUntil>now() && !host.virtual)))return;
    r.decoding++;
    r.key.then(key=>crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.subarray(end,end+12),
      additionalData:body.subarray(1)},key,bytes.subarray(end+12))).then(raw=>{
        if(raw.byteLength!==17 || !current(r) || !roomCurrent(host) || !roomCurrent(link) ||
            !roomRelayAcceptFast(r,new DataView(raw).getUint32(0)))return;
        consume(new Uint8Array(raw));
      }).catch(()=>{}).finally(()=>r.decoding--);
  }
  // Reuse the helper's own public view only for compatible, scheduled frames.
  // Keep the direct path for input, events, resync and every private reply.
  function fanout(at,count) {
    if(!enabled() || !isHost() || !routes.size || count<7 || !roomNet.stream)return null;
    const groups=new Map(),taken=new Set();
    for(const r of routes.values()){
      const l=roomNet.links.get(r.id),via=firstHop(r);
      if(!l?.open || !via?.open || via.virtual || via!==r.channel || via.groupBusy ||
          via.repairAt || loaded(via) || via.sustainedLoss || l.sustainedLoss ||
          !current(r) || r.encoding>=3 || taken.has(r.id) || taken.has(r.via) || groups.has(r.id))continue;
      if(l.path!==r){
        if(l.virtual || !(r.shareUntil>at) || l.repairAt || l.groupRetry>at || !l.deliveryAt ||
            at-l.deliveryAt>550 || (l.loss||0)>.02 || (via.rtt||0)>150)continue;
        const constrained=via.uploadBps && via.uploadBps*.7 < 8*(26+32*count)*30*(count-1);
        if(c.online.size<13 && !constrained && !loaded(l))continue;
      }
      if(!groups.has(r.via))groups.set(r.via,[]);
      const seats=groups.get(r.via);
      if(seats.length<8){seats.push(r);taken.add(r.id)}
    }
    if(!groups.size)return null;
    const jobs=new Map();
    return {
      add(job) {
        if(job.viewer<0 || !groups.has(job.link.id) && !taken.has(job.link.id))return false;
        jobs.set(job.link.id,job);return true;
      },
      flush(full) {
        for(const [id,routes] of groups) {
          const primary=jobs.get(id);
          if(!primary)continue;
          const selected=routes.filter(r=>{
            const j=jobs.get(r.id);
            return j && j.offer===primary.offer && j.base===primary.base;
          });
          if(!selected.length)continue;
          const body=roomCommonWorld(full,primary.base,primary.offer,c.term);
          const targets=selected.map(r=>jobs.get(r.id)),batch=[primary,...targets];
          const sentBytes=body.length+17+selected.reduce((s,r)=>s+46+r.id.length,0);
          if(sentBytes>=batch.reduce((s,j)=>s+j.wire.byteLength,0)*.9)continue;
          for(const j of batch)jobs.delete(j.link.id);
          const via=primary.link;
          via.groupBusy=true;
          const term=c.term,generation=net.generation;
          const valid=()=>enabled() && !c.paused && c.term===term && generation===net.generation &&
            batch.every(j=>roomCurrent(j.link) && j.link.open && !(j.link.lastFrameAt>=at));
          const rows=selected.map((r,i)=>({id:enc.encode(r.id),meta:roomGroupTail(full,targets[i],++r.fastSent)}));
          const own=roomGroupTail(full,primary,0);
          Promise.all(selected.map(r=>r.key)).then(keys=>{
            if(!valid())return;
            rows.forEach((row,i)=>row.key=keys[i]);
            return (roomNet.pump?.seal||roomSealGroup)({body,own,rows});
          }).then(buf=>{
            if(!buf || !valid())return;
            if(!selected.every(current) || loaded(via) || !roomLinkSend(via,buf,true)){
              for(const j of batch)j.direct();
              return;
            }
            via.sharedFrames=(via.sharedFrames||0)+1;
            via.sharedBytes=(via.sharedBytes||0)+buf.byteLength;
            for(const j of batch)j.commit(0);
          }).catch(()=>{
            if(valid())for(const j of batch)j.direct();
          }).finally(()=>{via.groupBusy=false});
        }
        for(const j of jobs.values())j.direct();
      }
    };
  }
  function hop(from,text,unordered=false,fields) {
    const size=fields?text.byteLength:text.length;
    if (!enabled() || size>65536) return true;
    if (!fields && text.startsWith('!shared')) {
      if (unordered) return true;
      try {const m=JSON.parse(text.slice(7)); if (m?.t==='common') inbound(from,m);} catch {}
      return true;
    }
    const [a,b,t,n,kind,iv,data]=fields||text.slice(1).split(':');
    const fast=roomRelayFast(+kind);
    if (Number(t)!==c.term || !data || !netValidId(a) || !netValidId(b) || unordered && !fast) return true;
    if (b!==net.id) {
      if (!canForward() || a!==from) return true;
      const up=b===c.host, id=up?a:b, host=roomNet.links.get(c.host);
      if (bridges.get(id)!==c.host || (!up && a!==c.host) || !parallel.get(id)?.open) return true;
      if (up && (kind==='2' || kind==='8')) {
          const actors=Math.max(1,net.authPlayers.size-net.joinQueue.length);
          const existing=capacity.active.get(id);
          if (!capacity.admit(id,host,roomFrameCost,now(),actors,c.online.size-2)) {
            if (Number.isSafeInteger(+n)) roomLinkSend(parallel.get(id),'busy:'+n,false);
            return true;
          }
          if (kind==='2')capacity.active.get(id).shareUntil=0;
          else if(!existing || existing.shareUntil)capacity.active.get(id).shareUntil=now()+4000;
      } else if (!capacity.active.has(id)) {
          const ping=up ? kind==='5' : kind==='6';
          const duplicate=up && (kind==='4'||kind==='9') && capacity.healthy(host,roomFrameCost,now());
          if (size>1200 || !(ping || duplicate)) return true;
      }
      if (roomLinkSend(up?host:parallel.get(id),text,fast)) capacity.record(id,size,up);
      else if (!fast) retire(id);
      return true;
    }
    const r=routes.get(pathKey(isHost()?a:net.id,from));
    if (!r || r.via!==from || r.id!==a || r.term!==c.term || r.channel!==firstHop(r)) return true;
    const receive=async()=>{
      if (!Number.isSafeInteger(+n) || +n<=0 || (!fast && +n<=r.seen)) return;
      const body=await crypto.subtle.decrypt({name:'AES-GCM',iv:fields?iv:decode(iv),
        additionalData:enc.encode(`${a}:${b}:${t}:${n}:${kind}`)},await r.key,fields?data:decode(data));
      if (!current(r) || r.channel!==firstHop(r) || String(new Uint8Array(body)[0])!==kind) return;
      if (fast) {if (!roomRelayAcceptFast(r,+n)) return;}
      else r.seen=+n;
      packet(a,new Uint8Array(body),'player',r);
    };
    if (!fast) r.rx=r.rx.then(receive).catch(()=>{});
    else if (r.decoding<8) {
      r.decoding++;
      receive().catch(()=>{}).finally(()=>r.decoding--);
    }
    return true;
  }
  function send(l,data,fast) {
    if (!l.open || !roomCurrent(l)) return false;
    const bytes=frame(data,fast?1:0);
    const ok=!!l.path && relay(l.path,bytes);
    if (!ok && !fast) roomLinkLost(l);
    return ok;
  }
  function duplicate(link,data) {
    if (!enabled() || isHost() || !routes.size || roomConfig().dualPath===false || link.pendingBytes ||
        !(data instanceof ArrayBuffer) || ![1,7].includes(new Uint8Array(data)[0])) return;
    const at=now(),early=at>dualUntil;
    // Bridge a short interruption before a full switch. The duplicate carries
    // unconfirmed steps only, and the host spends each step once.
    if (early && (!link.worldAt || at-Math.max(link.worldAt,link.expectWorldAt||0)<grace(link) ||
        at-(link.duplicateAt??-Infinity)<65 || document.hidden || !BC.flags.playing || BC.flags.matchOver)) return;
    let spare;
    for (const r of routes.values()) {
      if (r.answer<=at-2400 || !r.quality || r.busy || r.encoding>=2 || early && !r.quality.stable) continue;
      if (!spare || r.quality.score<spare.quality.score) spare=r;
    }
    if (spare && relay(spare,frame(data,4))) link.duplicateAt=at;
  }
  function duplicateAction(link,m,text) {
    if (!enabled() || isHost() || !routes.size || link.virtual || !roomPrediction ||
        roomConfig().dualPath===false || !['shot','throwCast','throwPrep'].includes(m.t))return;
    const at=now();
    if(at>dualUntil && !loaded(link) && !link.repairAt && !(link.loss>.03 && at-link.lossAt<2500) &&
        (!link.worldAt || at-link.worldAt<grace(link)))return;
    let spare;
    for(const r of routes.values())if(r.quality?.stable && at-r.answer<2400 && !r.busy && r.encoding<3 &&
        (!spare || r.quality.score<spare.quality.score))spare=r;
    if(!spare)return;
    const bytes=frame(JSON.stringify([roomPrediction.stream,roomPrediction.seq,text]),9);
    if(bytes.length<=1024)relay(spare,bytes);
  }
  // A common signed broadcast can travel once to a helper instead of once
  // per downstream peer. Private/targeted data never enters this lane.
  function share(msg) {
    if (!enabled() || !isHost() || !routes.size || !crypto.subtle || msg.t!=='authority' ||
        !['states','edits'].includes(msg.packet?.t)) return null;
    const text=JSON.stringify(msg);
    if (text.length<800 || text.length>14000) return null;
    const used=new Set();
    for (const r of routes.values()) {
      const l=roomNet.links.get(r.id), helper=firstHop(r);
      if (!l?.open || l.path!==r || !helper?.open || helper.virtual || helper.pendingBytes || r.queued>1 ||
          used.has(r.via) || (helper.rtt||0)>150) continue;
      const header=`${net.id}:${r.id}:${c.term}:${++r.sent}`;
      used.add(r.id);used.add(r.via);
      r.tx=r.tx.then(async()=>{
        const iv=crypto.getRandomValues(new Uint8Array(12));
        const tag=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(header+text)},
          await r.key,new Uint8Array());
        if (roomCurrent(helper) && current(r) && roomCurrent(l) &&
            roomLinkSend(helper,JSON.stringify({t:'common',header,body:text,iv:b64(iv),tag:b64(new Uint8Array(tag))}),false)) return;
        if (roomCurrent(helper)) roomLinkSend(helper,text,false);
        if (roomCurrent(l)) send(l,text,false);
      }).catch(()=>{
        if (roomCurrent(helper)) roomLinkSend(helper,text,false);
        if (roomCurrent(l)) send(l,text,false);
      });
    }
    return used;
  }
  function inbound(from,m) {
    if (m.t!=='common') return false;
    if (typeof m.header!=='string' || typeof m.body!=='string' || m.body.length>14000) return true;
    const [src,dest,term,n]=m.header.split(':');
    if (src!==c.host || Number(term)!==c.term) return true;
    if (from===c.host && !isHost() && dest!==net.id) {
      if (canForward() && bridges.has(dest) && capacity.active.has(dest)) {
        const text='!shared'+JSON.stringify(m);
        if (roomLinkSend(parallel.get(dest),text,false)) capacity.record(dest,enc.encode(text).length,false);
      }
      if (m.body.startsWith('{"t":"authority",')) roomInbound(c.host,m.body);
    } else if (dest===net.id) {
      const r=routes.get(pathKey(net.id,from));
      if (!r || roomNet.links.get(c.host)?.path!==r) return true;
      r.rx=r.rx.then(async()=>{
        if (!Number.isSafeInteger(+n) || +n<=r.seen) return;
        await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(m.iv),additionalData:enc.encode(m.header+m.body)},
          await r.key,decode(m.tag));
        if (current(r) && roomNet.links.get(c.host)?.path===r && m.body.startsWith('{"t":"authority",')) {
          r.seen=+n;roomInbound(src,m.body);
        }
      }).catch(()=>{});
    }
    return true;
  }
  function loaded(link) {
    return !!(link && (link.pendingBytes || link.pending?.length ||
      link.dc?.bufferedAmount>8192 || link.fast?.bufferedAmount>=4096));
  }
  function discover(at,link,poor,needed) {
    if (at<next || !crypto.subtle || roomConfig().playerRelay===false ||
        c.online.size<3 || capacity.active.size || !roomSignalReady()) return;
    const peers=[...c.online].filter(id=>id!==net.id && id!==c.host && !offers.has(id) &&
      !parallel.has(id) && !requests.has(id));
    if (!peers.length) return;
    // Limit probes, not forwarding capacity. Keep the winner, periodically
    // replace the weakest spare and try each unmeasured peer before reusing one.
    const limit=Math.min(c.online.size-2,poor ? 3 : c.online.size<7 ? 1 : 2);
    if (requests.size>=limit && at>=rotateAt) {
      const spare=[...routes.values()].filter(r=>r!==link?.path && r!==selecting?.route && at-r.created>=6000)
        .sort((a,b)=>(b.quality?.score??Infinity)-(a.quality?.score??Infinity) || a.created-b.created)[0];
      if (spare) retire(spare.via);
    }
    if (requests.size>=limit) return;
    const start=([...c.online].indexOf(net.id)+rotate++)%peers.length;
    const sorted=peers.slice(start).concat(peers.slice(0,start))
      .sort((a,b)=>(tried.get(a)||0)-(tried.get(b)||0));
    for (const peer of sorted.slice(0,limit-requests.size)) {
      const call='aux_'+mqttNewEpoch();
      requests.set(peer,{at,trial:call,needed}); tried.set(peer,at);
      roomSignal({k:'routeAsk',to:peer,call,needed});
    }
    next=at+(poor?1000:4000);
    rotateAt=at+(poor?6500:18000);
  }
  function compare(at,link,poor,urgent,distressed) {
    for (const r of routes.values()) {
      const hop=firstHop(r);
      if (r!==link?.path && at-r.answer>6000) {retire(r.via);continue;}
      r.busy=at<r.fullUntil || !hop?.open || hop.virtual || hop!==r.channel || loaded(hop) || r.queued>1 || r.encoding>=3;
      r.quality=r.history.read(at);
      if (at-r.asked>=(poor?450:1800)) {
        r.asked=at;
        const id=String(at);
        r.history.sent(id,at);
        relay(r,frame(id,5));
      }
    }
    if (!urgent && !distressed && link?.open && !link.virtual && net.online && c.online.size>=7 &&
        !capacity.active.size && Number.isFinite(link.rtt) && at-(link.shareAsk??-Infinity)>=2000) {
      let spare;
      for(const r of routes.values())if(!r.busy && r.quality?.stable && r.quality.worst<=link.rtt+12 &&
          (!spare || r.quality.score<spare.quality.score))spare=r;
      if(spare && relay(spare,frame('',8))) {
        link.shareAsk=at;spare.requestUntil=at+4000;
      }
    }
    if (selecting) {
      const picked=selecting.route;
      const replaced=link?.open && (!selecting.hadLink || link!==selecting.base);
      const wait=net.online && urgent && picked ? Math.max(550,Math.min(1500,3*(picked.quality?.ms||200))) : 5000;
      if (!replaced && (!selecting.urgent || urgent) && at-selecting.at<wait &&
          (!picked || current(picked) && !picked.busy)) {
        select(picked,at);return;
      }
      if (picked) retire(picked.via);
      selecting=null;
    }
    if (!urgent && !distressed && at-check<15000) return;
    if (!urgent && distressed && at-check<3000) return;
    const best=roomRelayChoice(link,routes.values(),distressed,urgent);
    if (best) select(best,at);
  }
  // Called by the network clock. Leave discovery, statistics and candidate
  // rotation on their slow cadence. A healthy path costs a timestamp check.
  function watch(at) {
    if (!enabled() || isHost() || !net.online || !c.host || !c.online.has(c.host)) return;
    const link=roomNet.links.get(c.host);
    if (!link?.open || document.hidden || at-(link.watchAt||0)<35) return;
    link.watchAt=at;
    const gap=silence(link,at);
    if (gap<silenceLimit(link)) return;
    dial ||= at;
    if (routes.size) compare(at,link,true,true,true);
    if (at>retry && gap>=Math.max(650,silenceLimit(link)+200)) race();
  }
  function tick(at) {
    if (!enabled()) return;
    for (const [id,l] of parallel) {
      if ((!l.open && at-l.startedAt>8000) || !c.online.has(id)) roomLinkClose(l);
    }
    const helper=canForward();
    for (const [id,v] of offers) if (!helper || !c.online.has(id) ||
        (!parallel.has(id) && (bridges.has(id) || at-v.at>4000)) ||
        (parallel.get(id)?.open && !bridges.has(id) && at-v.at>12000)) retire(id);
    for (const [id,req] of requests) {
      const granted=routes.has(pathKey(net.id,id));
      if (!c.online.has(id) || (!parallel.has(id) && (granted || at-req.at>4000)) ||
          (!granted && at-req.at>12000)) retire(id);
    }
    for (const id of tried.keys()) if (!c.online.has(id)) tried.delete(id);
    for (const [id,g] of grants) if (at-g.at>5000 || !c.online.has(id)) grants.delete(id);
    if (helper) {
      const drop=capacity.sample(roomNet.links.get(c.host),roomFrameCost,parallel,at);
      if (drop) retire(drop);
    }
    for (const l of [...roomNet.links.values()]) {
      if (!l.virtual) continue;
      const hop=l.path && firstHop(l.path);
      if (at-l.rxAt>5500 || l.path && (!current(l.path) || !hop?.open || hop.virtual || hop!==l.path.channel)) {
        if (l.path && !isHost()) retire(l.path.via);
        roomLinkLost(l);
      }
    }
    if (isHost()) {
      for (const [key,r] of routes) if (roomNet.links.get(r.id)?.path!==r &&
          (!c.online.has(r.id) || !c.online.has(r.via) || r.channel!==firstHop(r) ||
          !r.channel?.open || r.channel.virtual || at-r.answer>15000)) routes.delete(key);
      return;
    }
    if (!c.host || !c.online.has(c.host)) return;
    const link=roomNet.links.get(c.host), quiet=silence(link,at);
    // A live match normally supplies snapshots at least every 120 ms.
    // Retry a silent path while it is still open, retaining it until the
    // replacement is confirmed. Cold joins keep their direct-first window.
    const urgent=quiet>=silenceLimit(link);
    if (urgent) dial ||= at;
    else dial=0;
    if ((link?.virtual || link?.repairAt || (link?.open && quiet>=Math.max(650,silenceLimit(link)+200))) && at>retry) race();
    const congested=link?.open && (link.loss>=.03 || link.sustainedLoss || loaded(link) ||
      link.path && (loaded(firstHop(link.path)) || link.path.queued>1));
    pressureSince=congested ? pressureSince||at : 0;
    const distressed=!!pressureSince && at-pressureSince>=1000;
    const poor=!!(urgent || congested || link?.rtt>90 || link?.virtual);
    if (distressed && at>dualUntil+3000) dualUntil=at+800;
    discover(at,link,poor,urgent || !!link?.virtual);
    compare(at,link,poor,urgent,distressed);
  }
  return {stop,tick,watch,allowed,signal,control,parallel,fresh,probe,race,hop,binary,fanout,send,duplicate,duplicateAction,share,inbound};
})();
