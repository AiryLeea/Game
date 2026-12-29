/* Checkpoint data has its own socket. A slow disk or a long map transfer
   must not queue behind, or in front of, a leadership renewal. */
'use strict';

function roomTerrainIndex() {
  const parts = new Map(), log = new Map();
  let top = 0, digest = 0;
  const part = e => (e.x >> 4)*256+(e.z >> 4);
  const hash = e => {
    let h = 2166136261;
    for (const n of [e.x,e.y,e.z,e.b,e.sid]) h=Math.imul(h^n,16777619);
    return h>>>0;
  };
  function remember(e,old) {
    const delta = hash(e) ^ (old?hash(old):0), n=part(e);
    digest=(digest^delta)>>>0;
    parts.set(n,((parts.get(n)||0)^delta)>>>0);
    top=Math.max(top,e.sid||0);
    log.set(top,digest);
    if (log.size>6000) log.delete(log.keys().next().value);
  }
  function cursor() {
    return {epoch:net.epoch,generation:net.generation,top,digest,parts:Object.fromEntries(parts)};
  }
  function changes(c) {
    const same = c && c.epoch===net.epoch && c.generation===net.generation;
    const verified = same && log.has(c.top) && log.get(c.top)===c.digest;
    const data = [];
    for (const e of net.editHistory.values()) {
      if (!netEditMatches(e)) continue;
      if (verified ? e.sid<=c.top : same && c.parts?.[part(e)]===parts.get(part(e))) continue;
      data.push({x:e.x,y:e.y,z:e.z,b:e.b,sid:e.sid});
    }
    return data;
  }
  return {remember,cursor,changes,get top(){return top},resetMap(){parts.clear(); log.clear(); top=digest=0;}};
}

// Pure codec: also runs on the main thread on browsers that refuse blob workers.
async function roomArchiveCodec(op, value) {
  if (op==='encode') {
    const bytes=new TextEncoder().encode(JSON.stringify(value));
    if (bytes.length>3145728) throw Error('size');
    if (typeof CompressionStream!=='function') return bytes;
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  }
  const data=value[0]===123 ? value :
    await new Response(new Blob([value]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
  return JSON.parse(new TextDecoder().decode(data));
}

roomNet.save = (() => {
  const index=roomTerrainIndex();
  let worker, disabled=false, seq=0, socket, busy=false, upload, incoming, snapshot;
  let base=0, lastFull=-Infinity, next=0, top=0, pending=false, retry=0, changed=true;
  let lastPeople=new Map(), restoreRequest, delayedOwn, mapWaiting=false, attempt=0;
  const tasks=new Map();
  const control=()=>roomNet.control;
  const live=()=>control()?.managed && roomNet.role==='host' && net.authorityReady && !control().paused;
  const yieldNow=()=>globalThis.scheduler?.yield?.() || new Promise(done=>setTimeout(done,0));
  const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
  function stopWorker() {
    worker?.terminate(); worker=null;
    for (const task of tasks.values()) task.reject(Error('worker'));
    tasks.clear();
  }
  async function codec(op, value) {
    if (!disabled && typeof Worker==='function' && roomConfig().worker!==false) {
      try {
        if (!worker) {
          const code = `${roomArchiveCodec.toString()}
            onmessage=async({data:{id,op,value}})=>{
              try {const result=await roomArchiveCodec(op,value);
                postMessage({id,result},op==='encode'?[result.buffer]:[]);
              } catch {postMessage({id,error:true});}
            };`;
          const url=URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
          try { worker=new Worker(url); } finally { URL.revokeObjectURL(url); }
          worker.onmessage=({data})=>{
            const task=tasks.get(data.id);
            if (!task) return;
            tasks.delete(data.id);
            if (data.error) task.reject(Error('codec')); else task.resolve(data.result);
          };
          worker.onerror=()=>{disabled=true;stopWorker();};
        }
        const id=++seq;
        return await new Promise((resolve,reject)=>{
          tasks.set(id,{resolve,reject});
          worker.postMessage({id,op,value});
        });
      } catch { disabled=true; stopWorker(); }
    }
    await yieldNow();
    return roomArchiveCodec(op,value);
  }
  function validBag(b) {
    return b && Array.isArray(b.ammo) && b.ammo.length===WEAPONS.length &&
      b.ammo.every((n,i)=>Number.isInteger(n) && n>=0 && n<=WEAPONS[i].mag) &&
      Array.isArray(b.slots) && b.slots.length<=2 && b.slots.every(id=>Object.hasOwn(WEAPON_BY_ID,id)) &&
      (b.slots.length===2 && b.slots[0]===b.slots[1] ? Number.isInteger(b.twinAmmo) && b.twinAmmo>=0 &&
        b.twinAmmo<=WEAPON_BY_ID[b.slots[0]].mag : b.twinAmmo===undefined || b.twinAmmo===0) &&
      (b.rocketWait===undefined || Number.isFinite(b.rocketWait) && b.rocketWait>=0 && b.rocketWait<=.8) &&
      (b.left===undefined || Number.isFinite(b.left) && b.left>=0 && b.left<=ROOM_RELOAD_MAX) &&
      (b.total===undefined || Number.isFinite(b.total) && b.total>=.25 && b.total<=ROOM_RELOAD_MAX/1000) &&
      (b.slot===0 || b.slot===1) && Number.isInteger(b.index) && !!WEAPONS[b.index];
  }
  function own(r) {
    if (!r || r.id!==net.id || !netValidPosition(r) || r.life < net.localLife) return;
    if (netWorldBusy()) { delayedOwn=r; return; }
    if (net.id!==net.hostId && (!roomCombat.state(r,true) || r.sid<net.healthSid && r.life===net.localLife)) return;
    netApplyOwnState(r);
    if (r.queued || r.hp<=0) return;
    player.pos.set(r.x,r.y,r.z);
    player.vel.set(0,0,0);
    roleCopy(player,r);
    player.exoGrant=r.exoGrant||0;
    player.bodyHeight=r.bodyHeight||PH;
    player.crouching=!!r.crouch;player.onGround=!!r.onGround;
    player.vel.y=r.roleVY||0;
    if(Number.isFinite(r.healDelay))lastDamageAt=performance.now()-6000+r.healDelay;
    player.yaw=r.yaw; player.pitch=r.pitch;
    if (validBag(r.bag) && r.bag.life===r.life && (!BC.api.airdrop || BC.api.airdrop.bagAllowed(r,r.bag))) {
      gun.ammo=r.bag.ammo.slice(); gun.index=r.bag.index;
      gun.slots=r.bag.slots.slice(); gun.slotsMode=net.matchMode;
      BC.api.airdrop?.restoreBag(r);
      if(gun.reloading || currentWeapon().projectile || WEAPONS[gun.reloadIndex]?.projectile)cancelReload(false);
      if (typeof refreshGunModels==='function' && viewGunId!==currentWeapon().id)refreshGunModels();
      if (!BC.api.rules?.restoreGun?.(r,gun) && r.bag.left>0 && !currentWeapon().infinite) {
        gun.reloadTotal=r.bag.total||currentWeapon().reload*roleOf(r).reload; gun.reloadIndex=gun.index;
        gun.reloadRounds=Math.max(1,currentWeapon().mag-gun.ammo[gun.index]);
        gun.reloading=r.bag.left/1000;
        if(currentWeapon().projectile){
          gun.rocketLoaded=performance.now()+gun.reloading*1000;gun.reloadRounds=1;
        }
      }
      if (typeof updateGunVisual==='function') updateGunVisual(0);
    }
  }
  function restoreGuest(id,r,existed) {
    const link=roomNet.links.get(id);
    if (r.disconnected) { r.disconnected=false;netPeerLinkChange(id,true); }
    if (!existed || !link || link.restoredLife===r.life || r.awaitingSpawn || r.hp<=0) return;
    link.restoredLife=r.life;
    const at=performance.now();
    const row={...netMqttPublic(r,at),bag:roomAuthorityBag(r,at),roleVY:r.drive?.body.vel.y??r.roleVY??0};
    roleCopy(row,r.drive?.body||r);
    roomSend({t:'restoreSeat',to:id,epoch:net.epoch,generation:net.generation,row});
  }
  function people() {
    const now=performance.now(), rows=[];
    for (const r of net.authPlayers.values()) {
      const bot=BC.api.bots?.list?.get(r.id);
      const body=r.id===net.id?player:r.drive?.body||bot||r;
      const choice=bot?.lookoutChoice;
      rows.push({...netMqttPublic(r,now),autoName:!!r.autoName,bag:roomAuthorityBag(r,now),
        fatal:r.hp<=0?roomCombat.packDeath(r.deathEvent,true):undefined,
        botLookout:choice && choice.weapon===r.weapon && choice.stamp===r.gear?.stamp ? choice.go : undefined,
        roleVY:body.vel?.y||body.vy||0,healDelay:Math.max(0,(r.lastDamageAt||-Infinity)+6000-now),
        botHideMs:bot?.form===1?Math.max(0,bot.hideUntil-now):undefined,botGlideYaw:bot?.form===2?bot.glideYaw:undefined,
        botAmmo:bot?.ammo,shieldMs:Math.max(0,(r.shieldUntil||0)-now),
        teamWait:r.teamReadyAt>now ? Math.ceil(r.teamReadyAt-now) : undefined,
        sinceDeath:r.hp<=0?Math.min(netModeRespawnMs(),now-r.deathAt):0,
        charges:r.pouch?BC_THROW.snapshot(r,now):undefined});
      roleCopy(rows[rows.length-1],body);
      rows[rows.length-1].armor=r.armor||0;
    }
    return rows;
  }
  function effects() {
    const now=performance.now(), out=[], api=BC.api.throwables;
    if (!api) return out;
    for (const f of api.flights.values()) out.push({...f.event,replay:true,age:now-f.start});
    for (const z of api.zones.values()) if (['fire','smoke'].includes(z.kind)) out.push({...z,replay:true,age:now-z.start});
    return out.slice(-96);
  }
  function capture(full) {
    const start=full?0:top, cells=[];
    let high=start;
    if (index.top>start) for (const e of net.editHistory.values()) if (e.sid>start && netEditMatches(e)) {
      cells.push([e.x,e.y,e.z,e.b,e.sid]); high=Math.max(high,e.sid);
    }
    const rows=people(), signatures=new Map(), delta=[];
    for (const row of rows) {
      const sid=row.sid;
      row.sid=0;
      const sig=JSON.stringify(row);
      row.sid=sid;
      signatures.set(row.id,sig);
      if (lastPeople.get(row.id)!==sig) delta.push(row);
    }
    const doc={config:netConfig(),players:full?rows:delta.length?delta:[rows[0]],playersFull:full,
      combat:roomCombat.archive(),
      ids:rows.map(r=>r.id),base:full?0:base,rev:control().rev+1,
      cells,queue:net.joinQueue.slice(),bots:{...BC.api.bots?.config},effects:effects(),
      drop:BC.api.airdrop?.snapshot(),rockets:BC.api.rockets?.snapshot(),result:matchEndSnapshot(),serial:mqtt.wireSeq};
    return {doc,high,signatures};
  }
  function connect() {
    if (socket || performance.now()<retry || roomConfig().checkpoint===false) return;
    const ws=control().aux('store',onData,()=>{
      if (socket!==ws) return;
      socket=null; retry=performance.now()+1200; upload=incoming=null;
      busy=false; base=0;
    });
    socket=ws;
  }
  function send(data) {
    if (!socket?.bound || socket.readyState!==1) return false;
    socket.send(JSON.stringify({term:control().term,...data})); return true;
  }
  async function onData(m) {
    const ws=socket, term=control().term;
    if (m instanceof ArrayBuffer) {
      if (incoming && m.byteLength+incoming.at<=incoming.data.length) {
        incoming.data.set(new Uint8Array(m),incoming.at); incoming.at+=m.byteLength;
      }
      return;
    }
    if (m.term && m.term!==term) return;
    if (m.op==='bound') {
      if (restoreRequest || mapWaiting) send({op:'pull'});
      else tick(performance.now());
    } else if (m.op==='begin' && Number.isInteger(m.size) && m.size>0 && m.size<=524288) {
      incoming={data:new Uint8Array(m.size),at:0,hash:m.hash,rev:m.rev};
    } else if (m.op==='end' && incoming) {
      const item=incoming; incoming=null;
      try {
        if (item.at!==item.data.length || await digest(item.data)!==item.hash) throw Error('partial');
        const doc=await codec('decode',item.data);
        if (socket!==ws || term!==control().term) return;
        if (!valid(doc)) throw Error('invalid');
        if (restoreRequest) { const finish=restoreRequest;restoreRequest=null;finish(doc); }
        else { snapshot=doc; mapWaiting=false; catchUp(); }
      } catch { if (socket===ws) ws.close(); }
    } else if (m.op==='saved' && upload) {
      base=m.rev; top=upload.high; lastPeople=upload.signatures;
      if (upload.doc.playersFull) lastFull=performance.now();
      control().rev=m.rev; control().savedAt=performance.now();
      upload=null; busy=false; pending=false;
    } else if (m.op==='retry') {
      control().rev=m.rev; base=0; busy=false; upload=null; next=performance.now()+1000;
    } else if (m.op==='empty') { mapWaiting=false; ws.close(); }
  }
  async function flush(force=false) {
    if (!live() || netWorldBusy() || !net.epoch || !net.authPlayers.size || roomConfig().checkpoint===false) return;
    if (!socket?.bound) { connect(); return; }
    const now=performance.now(), ws=socket, term=control().term;
    if (busy) {
      if (now-attempt>12000) ws.close();
      return;
    }
    if (!force && now<next) return;
    if (ws.bufferedAmount>32768) return;
    busy=true; attempt=now;
    next=now+2000; changed=false;
    try {
      const full=!base || now-lastFull>=15000 || base!==control().rev;
      const job=capture(full), data=await codec('encode',job.doc), hash=await digest(data);
      if (ws!==socket || term!==control().term) return;
      if (!live() || job.doc.config.generation!==net.generation) { busy=false; return; }
      if (data.length>524288) throw Error('size');
      upload=job;
      send({op:'put',base:job.doc.base,size:data.length,hash});
      for (let at=0;at<data.length;at+=12000) {
        if (ws!==socket || term!==control().term || !upload) return;
        ws.send(data.subarray(at,at+12000));
        if (ws.bufferedAmount>32768) await yieldNow();
      }
      send({op:'commit'});
    } catch {
      if (ws===socket) { busy=false; upload=null; next=performance.now()+5000; pending=true; }
    }
  }
  function valid(doc) {
    const c=doc?.config;
    return c && netToken(c.epoch) && c.epoch===control().uid && netValidMode(c.mode) && netValidSeed(c.seed) &&
      Number.isSafeInteger(c.generation) && c.generation>=1 && Number.isSafeInteger(c.scoreSeq) && c.scoreSeq>=0 &&
      Number.isSafeInteger(c.scores?.red) && Number.isSafeInteger(c.scores?.blue) && c.scores.red>=0 && c.scores.blue>=0 &&
      c.scores.red+c.scores.blue<=c.scoreSeq &&
      Array.isArray(doc.players) && doc.players.length<=NET_MAX_ROSTER &&
      doc.players.every(r=>netValidId(r.id) && netValidPosition(r) && Number.isSafeInteger(r.life) &&
        Object.hasOwn(WEAPON_BY_ID,r.weapon) && Number.isFinite(r.hp)) &&
      Array.isArray(doc.cells) && doc.cells.length<=NET_MAP_CELLS &&
      doc.cells.every(c=>Array.isArray(c) && c.length===5 && c.every(Number.isSafeInteger)) &&
      Array.isArray(doc.queue);
  }
  async function terrain(doc) {
    const {epoch,generation}=doc.config;
    for (let i=0;i<doc.cells.length;i++) {
      if (net.epoch!==epoch || net.generation!==generation) return;
      const [x,y,z,b,sid]=doc.cells[i];
      applyNetEdit({x,y,z,b,sid,generation,epoch});
      if (i%512===511) await yieldNow();
    }
  }
  async function catchUp() {
    if (!snapshot || !net.online || net.configPending || !net.epoch) return;
    const doc=snapshot; snapshot=null;
    if (doc.config.generation===net.generation && net.hostId!==net.id) {
      await terrain(doc);
      if (net.epoch===doc.config.epoch && net.id!==net.hostId) {
        while (net.pendingEdits.size && !netWorldBusy() && net.epoch===doc.config.epoch) {
          netDrainEdits(); await yieldNow();
        }
        if (net.epoch===doc.config.epoch && net.id!==net.hostId) roomSend({t:'mapRequest',cursor:index.cursor()});
      }
    }
    if (!live() && !restoreRequest) socket?.close();
  }
  function pull(finish) {
    if (finish) restoreRequest=finish;
    else mapWaiting=true;
    if (!send({op:'pull'})) connect();
  }
  async function restore(doc,term) {
    if (!valid(doc)) return false;
    const c=doc.config, group=control();
    netRoomOnline();
    netSetAuthority(net.id,true);
    BC.api.balance?.receive(c.balance);
    BC.api.bots?.takeOver(doc.bots);
    if (!netReceiveConfig({...c,hostId:net.id,hostTerm:term,ownerId:group.owner},net.id)) return false;
    await net.configTask;
    if (net.configError || term!==group.term || net.epoch!==c.epoch) return false;
    await terrain(doc);
    while (net.pendingEdits.size && !netWorldBusy() && group.term===term) { netDrainEdits(); await yieldNow(); }
    if (term!==group.term || net.epoch!==c.epoch) return false;
    const now=performance.now(),seats=new Map(),down=new Set();
    const legacy=doc.combat===undefined && doc.players.every(r=>r.wounds===undefined && r.down===undefined && r.fatal==null);
    for (const r of doc.players) {
      if (!group.members.has(r.id) && !netIsBotId(r.id)) continue;
      if(seats.has(r.id) || !roomCombat.restoreSeat(r,c.scoreSeq,legacy))return false;
      if(!r.hp){if(down.has(r.down))return false;down.add(r.down);}
      r.shieldUntil=now+Math.min(10000,r.shieldMs||0);
      r.teamReadyAt=now+(Number.isInteger(r.teamWait)?Math.min(NET_TEAM_SWITCH_MS,Math.max(0,r.teamWait)):0);
      r.deathAt=r.hp>0?-Infinity:now-(r.sinceDeath||0); r.reloadAt=now;
      if(r.bag)roomAlignBag(r,r.bag,now);
      if(r.launcher){roomResumeRocketLoad(r,r.launcher,now);delete r.launcher}
      r.healthAt=now;r.lastDamageAt=now-6000+(r.healDelay||0);
      seats.set(r.id,r);
      if (r.charges) BC_THROW.restore(r,r.charges,now);
    }
    roomCombat.restore(doc.combat,c.scoreSeq);
    net.authPlayers.clear(); net.joinQueue=doc.queue.filter(i=>group.members.has(i));
    net.botSettings=doc.bots;
    for (const r of seats.values())net.authPlayers.set(r.id,r);
    for (const r of seats.values()) {
      if (r.id===net.id) own(r); else addRemote(r);
    }
    netSyncQueueFlag(); netReceiveScores(c); netApplyMatchScores();
    BC.api.airdrop?.receive(doc.drop,true);
    BC.api.rockets?.restore(doc.rockets,true);
    mqtt.wireSeq=doc.serial||0;
    if (Array.isArray(doc.effects)) for (const effect of doc.effects) BC.api.throwables?.receive(effect);
    if (doc.result && roomCombat.resultMatches(doc.result,net.matchScores,seats)) matchEndReceive(doc.result);
    return true;
  }
  function tick(now) {
    if ((restoreRequest || mapWaiting) && !socket) connect();
    if (snapshot) catchUp();
    if (restoreRequest) return;
    if (delayedOwn && net.online && net.authorityReady && !netWorldBusy()) {
      const row=delayedOwn; delayedOwn=null; own(row);
    }
    if (live()) flush(changed && now-attempt>=450);
  }
  function stop() {
    socket?.close(); socket=null; retry=0;
    incoming=upload=restoreRequest=snapshot=delayedOwn=null;
    mapWaiting=busy=pending=false; changed=true;
    base=top=next=attempt=0; lastPeople.clear();
    stopWorker();
  }
  return {...index,stop,tick,flush,pull,restore,restoreGuest,own,validBag,
    get top(){return index.top},
    dirty(){changed=true;},newRound(){index.resetMap(); base=top=0; changed=true; delayedOwn=null;},
    get pending(){return pending || busy && performance.now()-attempt>5000;},
    get waiting(){return mapWaiting || !!snapshot;}};
})();
