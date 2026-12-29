/* The service owns admission and the electorate. Peer-voting rooms grant
   simulation time over player channels, independently of service latency. */
'use strict';

// One fixed set of counters per browser. A summary rides an existing pulse;
// connection health and host selection continue to run at their own cadence.
function roomStatsWindow() {
  let since, frames, elapsed, slow, worst, rttMax, lossMax, recoveries, recovery;
  function reset(at) {
    since=at;
    frames=elapsed=slow=worst=recoveries=recovery=0;
    rttMax=lossMax=-1;
  }
  function frame(seconds) {
    if (!(seconds>0)) return;
    const ms=seconds*1000;
    frames++;
    elapsed+=ms;
    if (ms>worst) worst=ms;
    if (ms>100) slow++;
  }
  function network(ms,loss) {
    if (Number.isFinite(ms) && ms>rttMax) rttMax=ms;
    if (Number.isFinite(loss) && loss>=0 && loss<=1 && loss>lossMax) lossMax=loss;
  }
  function recovered(ms) {
    recoveries++;
    recovery=Math.max(recovery,ms);
  }
  function summary(at) {
    return {windowMs:Math.round(at-since),frames,activeMs:Math.round(elapsed),
      frameMaxMs:Math.round(worst),framesOver100:slow,
      rttMax:rttMax<0?undefined:Math.round(rttMax),lossMax:lossMax<0?undefined:Math.round(lossMax*1000),
      recoveries,recovery};
  }
  reset(0);
  return {reset,frame,network,recovered,summary,due:at=>at-since>=10000};
}

roomNet.control = (() => {
  let broker, endpoint, creating, lastPulse, connected, lease, started, departing, handoff;
  let activation, lastWarm, lastSwitch, stale, restoring, lastReport, highLoad, lastBackup;
  let recovery, failures, stage, lagSamples, proof, nextLoadCheck;
  const moveCooldown=180000;
  const c={managed:false,stopped:false,paused:false,uid:'',host:'',term:0,owner:'',order:[],
    members:new Set(),online:new Set(),rev:0,savedAt:0,lag:0,build:window.BC_ASSET_VER||''};
  const stats=roomStatsWindow();
  // An ordered channel may still be draining the last certified host's
  // commits when this device temporarily loses quorum. Do not apply them
  // while paused, or replay them into a different term or match.
  let held=[],heldBytes=0;
  function clearHeld(){held=[];heldBytes=0}
  function resumeHeld(){
    if(!held.length || c.paused)return;
    const queue=held;
    clearHeld();
    for(const item of queue){
      if(item.term!==c.term || item.host!==c.host || item.generation!==net.generation ||
          item.epoch!==net.epoch || c.stopped)break;
      roomInbound(item.host,item.text);
    }
  }
  let wasPlaying=false;
  BC.on('lateFrame',(_dt,_stamp,elapsed)=>{
    if (!c.managed || c.stopped) return;
    const f=BC.flags;
    const playing=net.online && f.playing && !document.hidden && !f.bossActive && !f.queued && !f.matchOver;
    // The first interval after a menu belongs to neither side of the transition.
    if (playing && wasPlaying) stats.frame(elapsed);
    wasPlaying=playing;
  });
  const now=()=>performance.now();
  let suspended=false;
  Object.defineProperty(c,'paused',{
    get:()=>suspended || !!(c.managed && c.host && !c.stopped &&
      (c.voting ? !c.voting.box.valid : c.host===net.id && now()>=lease)),
    set:value=>{suspended=value;}
  });
  const active=()=>c.managed && !c.stopped && roomNet.role;
  function start(url,create) {
    c.voting=null;
    c.managed=!!url && roomConfig().coordination!==false;
    c.stopped=false;
    creating=!!create; endpoint=url; started=now();
    stats.reset(started); wasPlaying=false;
    lease=connected=departing=activation=lastSwitch=highLoad=nextLoadCheck=stale=failures=stage=0;
    restoring=handoff=lastBackup=null; lagSamples=[];
    lastPulse=lastWarm=lastReport=-Infinity;
    recovery=proof=null;
  }
  function stop() {
    clearHeld();
    BC.api?.updates?.leave();
    if (c.managed) { roomNet.routes?.stop(); roomNet.save.stop(); }
    roomNet.stream?.reset();
    c.voting=null;
    broker=null; c.stopped=true; c.managed=c.paused=false;
    c.host=c.owner=c.uid=''; c.term=c.rev=c.savedAt=c.lag=0;
    c.order=[]; c.members.clear(); c.online.clear();
  }
  function register() {
    return JSON.stringify({k:'register',v:ROOM_PROTOCOL,from:net.id,ticket:net.ticket,
      build:c.build,uid:c.uid,roundResume:BC.api?.updates?.resume(),peerVoting:true,
      create:creating,cold:!connected && !net.online,echo:now()});
  }
  function send(op,data={}) {
    if (!active() || !broker?.ready || broker.ws.readyState!==1) return false;
    broker.ws.send(JSON.stringify({k:'control',op,term:c.term,...data}));
    return true;
  }
  function aux(lane,onData,closed) {
    if (lane!=='store' || !broker?.ready || broker.ws.readyState!==1) return null;
    const url=new URL(endpoint,location.href);
    url.searchParams.set('room',roomNet.code); url.searchParams.set('coord',ROOM_PROTOCOL);
    url.searchParams.set('lane',lane);
    const session=roomNet.session, ws=new WebSocket(url);
    ws.binaryType='arraybuffer';
    const timeout=setTimeout(()=>{if(!ws.bound)ws.close();},7000);
    ws.onmessage=e=>{
      if (roomNet.session!==session || !active() || ws.readyState!==1) return;
      if (e.data instanceof ArrayBuffer) { if (ws.bound) onData(e.data); return; }
      let m; try {m=JSON.parse(e.data);} catch {return;}
      if (m.k==='ready' && m.coord===ROOM_PROTOCOL) { ws.send(register()); return; }
      if (m.k!=='control') return;
      if (m.op==='bound') {ws.bound=true; clearTimeout(timeout);}
      onData(m);
    };
    ws.onclose=()=>{clearTimeout(timeout);closed();};
    return ws;
  }
  function sample(at) {
    let rtt=0,p95=0,jitter=0,loss=0,queue=0,syncHz=0,ack=0,route=0;
    for (const l of roomNet.links.values()) {
      if (!l.open) continue;
      const s=roomNet.stream.summary(l);
      rtt=Math.max(rtt,l.rtt||0);
      p95=Math.max(p95,s.p95||0);
      jitter=Math.max(jitter,l.jitter||0);
      if (at-l.lossAt<2500) loss=Math.max(loss,l.loss||0);
      queue=Math.max(queue,(l.pendingBytes||0)+(l.dc?.bufferedAmount||0));
      syncHz=Math.max(syncHz,s.hz||0);
      ack=Math.max(ack,s.ackP95||0);
      if (l.via==='player') route=1;
    }
    return {...stats.summary(at),rtt:Math.round(rtt),p95:Math.round(p95),jitter:Math.round(jitter),
      loss:Math.round(loss*1000),queue,syncHz,ack,failures,stage,route};
  }
  function heartbeat(at) {
    const capacity=roomPathCapacity();
    const ready=!!(net.online && net.epoch && !netWorldBusy() && !net.configError &&
      !net.pendingEdits.size && net.authPlayers.has(net.id) && roomNet.role!=='restoring');
    const report=stats.due(at) && !(broker?.ws?.bufferedAmount>16384) ? sample(at) : undefined;
    // Keep the original per-second ranking input even on pulses without a report.
    let p95=0;
    if (report) p95=report.p95;
    else for (const l of roomNet.links.values()) if (l.open) p95=Math.max(p95,roomNet.stream.rttP95(l)||0);
    const pulse={echo:at,ready,warm:roomStandbyReady(),hidden:document.hidden,
      lag:c.lag,queued:netIsQueued(),cost:Math.round(roomPathPenalty(capacity,c.online.size-1)+Math.round(p95)),
      order:net.successors.slice(0,3),stats:report,roundPending:BC.api?.updates?.resume()?.nonce};
    if(c.voting) {
      pulse.view=c.voting.box.view;
      if(c.voting.box.valid && c.voting.box.active())pulse.leader=c.host;
      if(net.id===c.host)pulse.linked=[...roomNet.links.values()].filter(l=>l.open &&
        net.authPlayers.has(l.id) && at-l.rxAt<4500).map(l=>l.id);
    }
    if (send('pulse',pulse)) {
      lastPulse=at;
      if (report) stats.reset(at);
    }
    if (!c.voting && roomNet.role==='host' && at-lastReport>1450) {
      const helper=[...roomNet.links.values()].find(l=>l.open && !l.virtual);
      if (helper) witness(helper,at);
    }
    if (roomNet.role!=='host' || !ready || c.paused || document.hidden || BC.flags.matchOver ||
        !roomHostPressure(at,capacity.frame)) {
      highLoad=0;
      return;
    }
    highLoad ||= at;
    if (at-highLoad<8000 || at-lastSwitch<moveCooldown || at<nextLoadCheck || roomPaths.plan) return;
    // Check a warm successor at most once per 10 seconds. A rejected check
    // must not keep flushing the entire roster and checkpoint every pulse.
    nextLoadCheck=at+10000;
    const id=c.order.find(i=>usableCandidate(i));
    if (id) propose(id,'load');
  }
  // A helper carries a one-use proof, never the host's private seat ticket.
  async function witness(link,at) {
    if (!crypto.subtle || !c.uid) return;
    const term=c.term, encoder=new TextEncoder(), ts=Date.now();
    const raw=await crypto.subtle.digest('SHA-256',encoder.encode(net.ticket));
    const key=await crypto.subtle.importKey('raw',raw,{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
    proof={ts,at,key};
    const sig=await crypto.subtle.sign('HMAC',key,encoder.encode(`${c.uid}:${term}:${ts}`));
    if (term===c.term && roomCurrent(link)) roomLinkSend(link,JSON.stringify({t:'renewVia',ts,term,echo:at,
      sig:Array.from(new Uint8Array(sig),b=>b.toString(16).padStart(2,'0')).join('')}),false);
  }
  async function receipt(m) {
    const p=proof;
    if (!p || p.ts!==m.ts || c.term!==m.term || typeof m.receipt!=='string' || !/^[0-9a-f]{64}$/.test(m.receipt)) return;
    const data=new TextEncoder().encode(`ack:${c.uid}:${c.term}:${p.ts}:${m.ms}`);
    const sig=Uint8Array.from(m.receipt.match(/../g),x=>parseInt(x,16));
    if (await crypto.subtle.verify('HMAC',p.key,sig,data) && proof===p) renew({...m,echo:p.at});
  }
  function staleSession(reason) {
    // An expired directory listing cannot tear down a running peer room.
    if(reason==='missing' && c.voting && net.online && c.uid && broker){
      broker.detached=true;broker.ready=false;
      if(broker.ws.readyState===1)broker.ws.close();
      return;
    }
    c.stopped=true; failures++;
    if (reason==='version') return roomVersionMismatch();
    const text={identity:'原座位已失效，请离开后重新加入',
      full:'房间已满',reserved:'正在等待原成员恢复对局',exists:'房码已使用，请重新建房',
      missing:'房间已结束或恢复期已过',replaced:'本设备的另一页面已接管该座位',busy:'联机服务繁忙'}[reason];
    c.paused=false;
    roomFail(text || '房间服务未能核验身份');
    if (broker?.ws.readyState===1) broker.ws.close();
  }
  function message(entry,m) {
    if (!active() || entry.ws.readyState!==1) return;
    broker=entry;
    if (m.k==='ready') {
      if (m.coord!==ROOM_PROTOCOL) {staleSession('version'); return;}
      entry.ws.send(register()); return;
    }
    if (m.op==='reject' || m.op==='replaced') { staleSession(m.reason||m.op); return; }
    if (m.op==='welcome') {
      if (c.uid && c.uid!==m.uid) {staleSession('identity');return;}
      BC.api?.updates?.welcome(m);
      c.uid=m.uid; creating=false;
      connected=now(); entry.ready=true; entry.fails=0;
      roomNet.signalUpAt=connected; lastPulse=-Infinity;
      roomNet.findAt ||= connected;
      roomNet.deadline=connected+ROOM_GIVE_UP_MS;
      return;
    }
    if (m.op==='state') {
      if (m.uid!==c.uid || !Array.isArray(m.members) || !Array.isArray(m.online) || !Array.isArray(m.order))return;
      if (m.voters && typeof roomPeerVoting==='function') {
        const voting=c.voting||roomPeerVoting(c,peerDecision);
        if(!voting.configure(m))return;
        c.voting=voting;
      } else if(c.voting)return;
      state(m);
      if(c.voting) {
        if(c.voting.box.fence)send('viewAck',{view:c.voting.box.view,id:c.voting.box.fence});
        c.voting.tick(now());
      }
      return;
    }
    if (m.term!==c.term) return;
    if (m.op==='roundPrepare' || m.op==='roundDecision') {
      BC.api?.updates?.message(m);
      return;
    }
    const at=now();
    if (m.op==='clock') {
      const lag=at-m.echo;
      if (lag>=0 && lag<10000) {
        lagSamples.push(lag);
        if(lagSamples.length>16) lagSamples.shift();
        c.lag=Math.round(lagSamples.slice().sort((a,b)=>a-b)[Math.ceil(lagSamples.length*.95)-1]);
      }
      if (m.rev>=c.rev) { c.rev=m.rev; c.savedAt=m.rev?at-m.age:0; }
      lastReport=at;
    } else if (m.op==='renewed') renew(m);
    else if (m.op==='witness') roomSend({t:'renewReceipt',to:c.host,term:c.term,ts:m.ts,receipt:m.receipt,ms:m.ms});
    else if (m.op==='declined') {departing=0; handoff=null; c.paused=false;}
    else roomNet.routes.control(m);
  }
  function renew(m) {
    if (c.voting || c.host!==net.id || m.term!==c.term || !Number.isFinite(m.echo) || m.echo>now()) return;
    lease=Math.max(lease,m.echo+Math.min(m.ms,12000)-80);
    if (lease<=now() || departing) return;
    c.paused=false;
    if (activation!==c.term) activate(c.term);
  }
  function peerDecision(host,term,changed) {
    if(!active() || !c.voting || term<c.term)return;
    if(changed) {
      state({uid:c.uid,term,host,owner:c.owner,members:[...c.members],online:[...c.online],
        order:c.order.filter(i=>i!==host),rev:c.rev,age:now()-c.savedAt,build:c.build});
      send('elected',{leader:host,view:c.voting.box.view});
    }
    c.paused=false;
    resumeHeld();
    if(host===net.id && activation!==term)activate(term);
  }
  function state(m) {
    if (m.uid!==c.uid || m.term<c.term || !Array.isArray(m.members)) return;
    BC.api?.updates?.state(m);
    const changed=m.term!==c.term || m.host!==c.host;
    const wasHost=roomNet.role==='host';
    c.host=m.host; c.owner=m.owner; c.term=m.term;
    c.members=new Set(m.members); c.online=new Set(m.online); c.order=m.order; c.rev=m.rev;
    if (c.voting) for(const id of c.voting.box.voters)if(c.members.has(id))c.online.add(id);
    c.savedAt=m.rev?now()-m.age:0;
    net.ownerId=c.owner;
    if (wasHost && c.host===net.id) {
      for (const id of [...net.authPlayers.keys()]) if (!netIsBotId(id) && id!==net.id && !c.members.has(id)) {
        const old=roomNet.links.get(id); if (old) roomLinkClose(old);
        mqttRemovePeer(id,'left');
      }
    }
    if (!changed) { if (wasHost) roomBeacon(); return; }
    clearHeld();
    const previous=net.hostId;
    c.paused=false; departing=0; handoff=null; lease=0; lastPulse=-Infinity;
    lastSwitch=now(); highLoad=nextLoadCheck=0;
    roomNet.routes.stop(!!c.voting); roomNet.save.stop();
    if(c.host!==net.id)lastBackup=null;
    if (previous && previous!==c.host) begin('切换主机');
    if (c.host===net.id) {
      c.paused=true;
      if(c.voting && !net.online && c.voting.box.voters.length>1)roomNet.role='host';
      heartbeat(now());
      return;
    }
    if (wasHost) {roomStopBeacon();mqttClearTimers();}
    if(c.voting && net.online)net.recoverTerm=c.term;
    net.hostTerm=c.term;
    if (!c.host) {roomNet.role='reconnecting';return;}
    const ready=roomPathTo(c.host);
    if (ready?.open && !ready.virtual && net.online) {roomPathFollow(c.host);return;}
    roomStandbyClear();roomPathReset();
    for (const l of [...roomNet.links.values()]) roomLinkClose(l);
    roomNet.hostId=c.host;
    roomNet.role=net.online?'reconnecting':'finding';
    roomNet.failure=''; roomNet.dialAt=roomNet.nextTryAt=roomNet.attempts=0;
    if (net.online) netPlayerLinkDown();
    if (!net.online && c.rev && roomConfig().checkpoint!==false) roomNet.save.pull();
    if (c.online.has(c.host)) roomTryConnect(c.host);
  }
  function activate(term) {
    activation=term;
    const session=roomNet.session;
    const complete=()=>{
      if (!active() || session!==roomNet.session || term!==c.term || c.host!==net.id) return;
      for (const id of [...net.authPlayers.keys()]) if (!netIsBotId(id) && !c.members.has(id)) {
        roomCombat.retire(id); net.authPlayers.delete(id); removeRemote(id);
      }
      net.joinQueue=net.joinQueue.filter(i=>c.members.has(i));
      if(lastBackup?.epoch===net.epoch && lastBackup.generation===net.generation &&
          lastBackup.term<term && now()-lastBackup.received<8000) {
        // Install private state before the first roster and bot reconciliation.
        // The position stream and reliable events already own pose and score.
        const at=now(),age=at-lastBackup.received;
        BC.api.rockets?.restore(lastBackup.rockets);
        for(const b of lastBackup.rows){
          const r=net.authPlayers.get(b.id);
          if(!r || r.life!==b.life || r.queued)continue;
          if (roomNet.save.validBag(b.bag) && (!BC.api.airdrop || BC.api.airdrop.bagAllowed(r,b.bag))){
            roomAlignBag(r,b.bag,at,at-(b.updated??lastBackup.received),b.sid);
          }
          if (Number.isInteger(b.botAmmo) && r.weapon===b.weapon)r.botAmmo=b.botAmmo;
          if (typeof b.lookout==='boolean' && r.weapon===b.weapon)r.botLookout=b.lookout;
          if (Number.isFinite(b.hide))r.botHideMs=Math.max(0,b.hide-age);
          if (Number.isFinite(b.glide))r.botGlideYaw=b.glide;
          if (Number.isFinite(b.shield))r.shieldUntil=at+Math.max(0,Math.min(10000,b.shield-age));
          if (r.hp<=0 && Number.isFinite(b.dead)){
            r.sinceDeath=Math.max(0,b.dead+age);r.deathAt=at-r.sinceDeath;
          }
          if(b.charges && !r.pouch)BC_THROW.restore(r,b.charges,lastBackup.received);
          if(Array.isArray(b.velocity) && b.velocity.length===3 &&
              b.velocity.every(x=>Number.isFinite(x) && Math.abs(x)<80)) {
            r.roleVY=b.velocity[1];
            if(!netIsBotId(r.id))r.resumeVelocity={life:r.life,at,velocity:b.velocity};
          }
        }
        if(Number.isSafeInteger(lastBackup.serial))mqtt.wireSeq=Math.max(mqtt.wireSeq,lastBackup.serial);
      }
      lastBackup=null;
      const plan=roomPaths.plan;
      if (plan?.keep && net.online) roomPathLead(plan);
      else if (roomNet.role==='host') {
        roomNet.hostId=net.id; netHostStart(true); roomStartBeacon();
      } else roomBecomeHost();
      restoring=null; roomNet.save.dirty(); roomNet.save.tick(now()); roomNet.failure='';
      roomNet.lastHostId=''; roomNet.beaconAt=now();
    };
    if (!net.online && c.rev) {
      roomNet.role='restoring';
      restoring=now();
      roomNet.save.pull(async doc=>{
        if (term!==c.term || session!==roomNet.session) return;
        try {
          if (!await roomNet.save.restore(doc,term)) throw Error();
          complete();
        } catch { if (term===c.term && active()) roomNet.failure='云端进度校验失败，请重试'; }
      });
    } else complete();
  }
  function begin(reason) {
    if (!active() || stale) return;
    stale=now(); stage=1; recovery={reason,ms:0,link:0};
  }
  function finishRecovery(at) {
    recovery.ms=Math.round(at-stale);
    if (!recovery.link) recovery.link=recovery.ms;
    stats.recovered(recovery.ms);
    stale=stage=0;
  }
  function backup(to) {
    if (!to) return;
    const at=now(),rows=[];
    for(const r of net.authPlayers.values()){
      if(r.queued)continue;
      const bot=BC.api.bots?.list?.get(r.id),vel=r.id===net.id && typeof player!=='undefined'?player.vel:r.drive?.body.vel;
      rows.push({id:r.id,life:r.life,weapon:r.weapon,bag:roomAuthorityBag(r,at),sid:bot?undefined:r.outSid,
        botAmmo:bot?.ammo,lookout:bot?.lookoutChoice?.go,glide:bot?.glideYaw,
        hide:bot?.hideUntil>at?bot.hideUntil-at:undefined,
        velocity:vel?[vel.x,vel.y,vel.z]:bot?[0,bot.vy||0,0]:undefined,
        dead:r.hp<=0?at-r.deathAt:undefined,shield:Math.max(0,(r.shieldUntil||0)-at),
        charges:r.pouch?BC_THROW.snapshot(r,at):undefined});
    }
    roomSend({t:'backup',to,rows,term:c.term,serial:mqtt.wireSeq,epoch:net.epoch,generation:net.generation,
      rockets:BC.api.rockets?.snapshot()});
  }
  // Only the warm candidate owns a backup. Fold subsequent accepted shots
  // into it without a separate inventory message or a room-wide ammo cache.
  function spent(r,weapon,slot,rounds,sid) {
    const b=lastBackup?.seats.get(r.id),bag=b?.bag;
    if(!bag || b.life!==r.life || sid!==undefined && sid<=b.sid || lastBackup.generation!==net.generation ||
       bag.grant!==(r.gear?.stamp||0) || !roomNet.save.validBag(bag))return;
    const w=WEAPON_BY_ID[weapon],index=WEAPONS.indexOf(w),at=now();
    if(!w || !Number.isInteger(rounds) || rounds<0 || rounds>w.mag ||
        (bag.slots.length?bag.slots[slot]!==weapon:weapon!==BC_WEAPON_RULES.rung(r.kills)))return;
    if(bag.rocketWait)bag.rocketWait=Math.max(0,bag.rocketWait-(at-(b.updated??lastBackup.received))/1000);
    if(w.projectile)bag.rocketWait=(BC.api.rules?.stats(r)?.rocketMs ?? w.fireMs)/1000;
    if(bag.slot!==slot && bag.slots[bag.slot]===weapon)bag.twinAmmo=bag.ammo[index];
    bag.index=index;bag.slot=slot;bag.ammo[index]=rounds;bag.left=bag.total=undefined;
    b.updated=at;b.sid=sid??Math.max(b.sid||0,r.sid||0);
  }
  function tick(at) {
    if (!active()) return;
    c.voting?.tick(at);
    if (at-lastPulse>=970 && connected) heartbeat(at);
    if (broker?.ready && at-Math.max(connected,lastReport)>5500) broker.ws.close();
    if (!connected || !c.term) {
      if (at-started>15000) roomNet.failure='无法连接房间服务，请检查网络';
      return;
    }
    if (c.host===net.id) {
      if (departing && at-departing>3200 && broker?.ready) {
        // Resolve an ambiguous transfer from the coordinator, never by self-promotion.
        broker.ws.close(); departing=0;
      }
      c.paused=(!c.voting && lease<=at) || !!departing;
      if (!c.paused && roomNet.role==='host' && at-lastWarm>=1000) {
        lastWarm=at;
        const eligible=id=>roomNet.links.get(id)?.open && !netIsQueued(id) && !mqtt.historyJobs.has(id);
        const to=c.order.find(id=>eligible(id) && !roomNet.links.get(id).virtual) || c.order.find(eligible);
        backup(to);
      }
    } else {
      const link=roomNet.links.get(c.host);
      c.paused=!c.voting && !!(link?.frozen && at-link.frozen<2500);
      if (!link?.open && c.online.has(c.host) && broker?.ready && !link) roomTryConnect(c.host);
      if (link?.open && (!net.authorityReady || link.awaitingMatch) && !c.paused && roomNet.role==='player') {
        link.askMatchAt??=at;
        if(at-link.askMatchAt>=1000){
          link.askMatchAt=at;
          roomPathSend(c.host,'hello',{term:c.term});
        }
      }
      if (link?.open && stale && !recovery.link) {recovery.link=Math.round(at-stale);stage=2;}
      if (link?.open && net.authorityReady && !netWorldBusy() && net.authPlayers.has(net.id)) {
        if (stale && (netIsQueued() || roomPrediction || !alive)) {
          finishRecovery(at);
        }
        roomNet.failure='';
      } else if (!link?.open && net.online) begin('连接中断');
    }
    if (restoring && at-restoring>15000) roomNet.failure='云端进度暂不可用，请重试';
    if (!net.online && !restoring && at>roomNet.deadline) roomNet.failure='暂时没有可用线路';
    if (stale && c.host===net.id && !c.paused && roomNet.role==='host') {
      finishRecovery(at);
    }
    if (stale && at-stale>ROOM_GIVE_UP_MS) roomNet.failure='重连超时';
    if (c.paused && !c.voting && roomNet.role==='host' && at-lastWarm>=1000) {
      lastWarm=at;roomSend({t:'freeze',term:c.term});
    }
    if (c.paused && c.voting)roomNet.routes.tick(at);
    if (!c.paused) {
      resumeHeld();
      roomNet.save.tick(at);
      roomNet.routes.tick(at);
      if (mqtt.historyJobs.size) mqttDrainHistory();
    }
  }
  function inbound(from,m,text) {
    const s=roomNet.save, l=roomNet.links.get(from);
    if (!c.members.has(from)) return true;
    if (m.t==='quorum') { c.voting?.receive(from,m);return true; }
    if (roomNet.routes.inbound(from,m)) return true;
    if(c.voting && m.generation!==undefined && m.hostTerm!==c.term)return true;
    if (from===c.host) {
      if(held.length && !c.paused)resumeHeld();
      if(c.voting && c.paused && m.t==='authority' && net.authorityReady &&
          m.epoch===net.epoch && m.generation===net.generation && typeof text==='string'){
        if(held.length>=256 || heldBytes+text.length>256*1024){
          clearHeld();
          if(l)l.awaitingMatch=true;
        }else{
          held.push({host:from,term:c.term,epoch:m.epoch,generation:m.generation,text});
          heldBytes+=text.length;
        }
        return true;
      }
      if (m.t==='match' && (m.hostTerm!==c.term || m.epoch!==c.uid)) return true;
      if (m.t==='freeze') {if (l) l.frozen=now();return true;}
      if (m.t==='renewVia') {send('witness',{ts:m.ts,sig:m.sig,echo:m.echo});return true;}
      if (m.t==='restoreSeat') {if (m.epoch===net.epoch && m.generation===net.generation) s.own(m.row);return true;}
      if (m.t==='backup') {
        if (m.term===c.term && m.epoch===net.epoch && m.generation===net.generation &&
            Array.isArray(m.rows) && m.rows.length<=NET_MAX_ROSTER && m.rows.every(r=>r && netValidId(r.id))) {
          lastBackup={...m,received:now(),seats:new Map(m.rows.map(r=>[r.id,r]))};
        }
        return true;
      }
      if (m.t==='readyCheck') {
        if (m.warm) {
          const capacity=roomPathCapacity();
          if (netIsQueued() || BC.flags.matchOver || !capacity.frame || capacity.frame>34 ||
              capacity.backlog>8192 || capacity.loss>=.08 || !l?.open || l.virtual || l.repairAt ||
              (c.online.size>2 && !roomStandbyReady())) return true;
        }
        if (!c.paused && !netWorldBusy() && !net.configError && net.authorityReady && !document.hidden && !net.pendingEdits.size &&
            m.digest===s.cursor().digest && m.generation===net.generation)
          roomSend({t:'prepared',nonce:m.nonce});
        return true;
      }
    } else if (net.id===c.host) {
      if (m.t==='renewReceipt') {receipt(m);return true;}
      if (m.t==='prepared') {
        if (handoff?.id!==from || handoff.nonce!==m.nonce) return true;
        const request=handoff;
        handoff=null;
        if (now()-request.at>=2200 || request.generation!==net.generation || request.link!==l ||
            !l?.open || c.paused || netWorldBusy() || mqtt.historyJobs.has(from) ||
            !c.online.has(from) || net.pendingEdits.size || s.cursor().digest!==request.digest)return true;
        if (request.reason==='load' && (!highLoad || !usableCandidate(from) ||
            !roomHostPressure(now(),roomPathCapacity().frame) || BC.flags.matchOver))return true;
        if (request.reason==='measured' && (roomPaths.plan!==request.plan ||
            !roomPathStable(request.plan) || request.plan.rescue &&
            !roomPathRescueOK(request.plan,request.plan.candidate,now())))return true;
        if (request.reason==='hidden' && !document.hidden)return true;
        transfer(from);
        return true;
      }
      if (m.t==='carry') return true; // retired: the simulation owns every magazine
      if (m.t==='mapRequest') {
        if (net.authPlayers.has(from) && (!l.mapAt || now()-l.mapAt>1500)) {
          l.mapAt=now();
          mqtt.historyJobs.set(from,{edits:s.changes(m.cursor),cursor:0,generation:net.generation,epoch:net.epoch});
        }
        return true;
      }
    }
    return c.paused && m.t!=='ping' && m.t!=='pong';
  }
  function usableCandidate(id) {
    const l=roomNet.links.get(id),at=now();
    return c.online.has(id) && net.authPlayers.has(id) && !netIsQueued(id) &&
      l?.open && !l.virtual && l.dc?.readyState==='open' && !l.repairAt && !mqtt.historyJobs.has(id) &&
      at-l.rxAt<2500 && roomLinkBacklog(l)<8192 && (l.rtt??l.iceRtt??0)<220 &&
      !(at-l.lossAt<2500 && (l.sustainedLoss || l.loss>=.08));
  }
  function propose(id,reason) {
    const at=now(),link=roomNet.links.get(id);
    if (!active() || c.host!==net.id || c.paused || departing || !link?.open || mqtt.historyJobs.has(id)) return false;
    if (reason!=='hidden' && (handoff && at-handoff.at<2200 ||
        (c.term>1 || BC.flags.hasPlayed || roomPaths.plan?.rescue) && at-lastSwitch<moveCooldown))return false;
    const digest=roomNet.save.cursor().digest;
    handoff={id,at,nonce:mqttNewEpoch(),generation:net.generation,link,reason,plan:roomPaths.plan,digest};
    netMqttRoster(id,true);
    const sent=roomSend({t:'readyCheck',to:id,nonce:handoff.nonce,warm:reason==='load',
      digest,generation:net.generation});
    if(!sent)handoff=null;
    return sent;
  }
  function transfer(id) {
    backup(id);
    netMqttRoster(id,true);
    if(c.voting){c.voting.yieldTo(id);return;}
    if (send('transfer',{next:id})) {departing=now(); c.paused=true;}
  }
  function prepareExit() {
    if (!active() || roomNet.role!=='host' || c.paused) return;
    roomNet.save.flush(true);
    const id=c.order.find(i=>roomNet.links.get(i)?.open && !mqtt.historyJobs.has(i));
    if (id) propose(id,'hidden');
  }
  function leave() {
    if (net.id===c.host) {
      const id=c.order.find(i=>roomNet.links.get(i)?.open && !mqtt.historyJobs.has(i));
      if (id) {backup(id);netMqttRoster(id,true);}
      send('leave',{next:id});
    } else send('leave');
    c.stopped=true;
  }
  function retry() {
    c.stopped=false; started=now();stale=0;
    if (roomNet.role==='restoring' && c.host===net.id) activation=0;
    for (const b of roomNet.brokers) b.connect();
  }
  return Object.assign(c,{start,stop,message,tick,send,aux,propose,prepareExit,leave,inbound,begin,retry,spent,
    observeNetwork:stats.network,recovery:()=>recovery,diagnostic:()=>c.uid.slice(0,10)});
})();
