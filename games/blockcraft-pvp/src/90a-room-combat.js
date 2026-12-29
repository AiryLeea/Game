/* Ordered room combat. One lethal hit owns one death and score transition.
   Receipts are game-rule evidence, not a signature from a trusted server.
   Fast poses are optional corroboration, never a source of health or kills. */
'use strict';
const roomCombat=(()=>{
  const page=netRandomHex(4), limit=16;
  // Reuse life/shot ordinals instead of retaining every wire ID in the old
  // 512-shot and 256-hit sets. Only gaps need a replay, never a second sim.
  const history=[], triggers=new Map(), wounds=[], missing=new Map();
  const sources=new Map(), conflicts=new Set(), departed=[], pendingSeats=new Set();
  const maxHits=96, pageSize=8, pageBytes=12000;
  let cursor=0,rebasing=false,rollback=false,prior=[],summary=null,unresolved=0;
  let lastAsk=-Infinity, waiting=null, review=null, serial=0, lastPulse='', pendingEnd=null;
  let warned=false;
  function notifyDispute() {
    if(warned)return;
    warned=true;
    toast('战绩记录不一致，未核实的击杀暂不计分');
  }
  const count=n=>Number.isSafeInteger(n) && n>=0 && n<=999999;
  const positive=n=>Number.isSafeInteger(n) && n>0;
  const team=t=>t==='blue' || t==='red';
  const killId=n=>net.epoch+':'+net.generation+':k:'+n;
  const guest=()=>net.mode==='mqtt' && net.id!==net.hostId;
  function reset(clear=true) {
    lastAsk=-Infinity;waiting=review=null;lastPulse='';pendingEnd=null;
    missing.clear();pendingSeats.clear();rebasing=rollback=false;
    if(clear){
      warned=false;
      history.length=wounds.length=cursor=prior.length=departed.length=unresolved=0;summary=null;
      triggers.clear();sources.clear();conflicts.clear();
    }
  }
  function rebase(seq) {
    reset(false);
    rollback=seq<net.scoreSeq;
    while(history.length && history.at(-1).scoreSeq>seq)net.seenKills.delete(history.pop().killId);
    prior=prior.filter(row=>row[0]<=seq);summary=null;
    rebasing=true;
    for(const r of net.authPlayers.values()) {
      r.trigger=r.impact=null;r.burnDue=0;r.woundAt=undefined;
      if(r.deathEvent?.scoreSeq>seq)r.deathEvent=null;
    }
    if(rollback)net.scoreSeq=-1;
  }
  // Rebuilding a divergent terrain prefix resets the entire room twice
  // (realm, then config). Preserve only local facts from this exact round.
  function keepEvidence() {
    const epoch=net.epoch,generation=net.generation,seed=net.seed,mode=net.matchMode;
    const denied=[...conflicts],local=[...triggers];
    return ()=>{
      if(epoch!==net.epoch || generation!==net.generation || seed!==net.seed || mode!==net.matchMode)return;
      for(const id of denied)conflicts.add(id);
      for(const [id,t] of local)triggers.set(id,t);
    };
  }
  // Keep only the facts needed to settle a late event. A departed participant
  // must never be reinserted in the roster or credited to its replacement.
  function retire(id,leaving=true) {
    const r=net.authPlayers.get(id);
    if(!r || net.mode!=='mqtt')return;
    const {life,name,character,ruleId,team,hp,armor,kills,deaths,queued,sid,down,burnDue,woundAt,woundHp}=r;
    departed.push({id,life,name,character,ruleId,team,hp,armor,kills,deaths,queued,sid,down,burnDue,woundAt,woundHp,
      wounds:r.wounds||0,retired:true});
    if(departed.length>NET_MAX_ROSTER)departed.shift();
    if(leaving)pendingSeats.delete(id);
  }
  function nextLife(id) {
    for(let i=departed.length-1;i>=0;i--)if(departed[i].id===id)return departed[i].life+1;
    return 1;
  }
  function seat(id,life) {
    const r=net.authPlayers.get(id);
    if(r?.life===life)return r;
    for(let i=departed.length-1;i>=0;i--)if(departed[i].id===id && departed[i].life===life)return departed[i];
    return r;
  }
  function record(v,k,weapon,head,source,proof,path=originFor(source,weapon)?.path) {
    const row=wounds[cursor] ||= [];
    row[0]=v.id;row[1]=v.life;row[2]=k.id;row[3]=weapon;row[4]=!!head;row[5]=source;row[6]=proof;
    row[7]=path;
    cursor=(cursor+1)%maxHits;
  }
  function recent(id,life,after,through) {
    const rows=[];
    for(let i=0;i<wounds.length;i++) {
      const row=wounds[(cursor+i)%wounds.length];
      if(row[0]===id && row[1]===life && row[6][0]>after && row[6][0]<=through)rows.push(row.slice(2));
    }
    return rows;
  }
  function fired(m) {
    if(m.t==='shot' && m.ray) {
      const ray=m.ray;
      triggers.set(m.shotId,{weapon:m.weapon,life:m.life,x:ray.dx,y:ray.dy,z:ray.dz,a:ray.a,b:ray.b,mix:ray.blend});
    } else if(m.t==='throwCast') {
      triggers.set(net.id+':'+m.life+':'+m.seq,{weapon:m.kind,life:m.life,yaw:m.yaw,pitch:m.pitch});
    } else if(m.t==='verdict' && m.phase==='cast') {
      triggers.set(m.uid,{weapon:'tianfa',life:m.life,slot:m.slot,target:m.target,targetLife:m.targetLife});
    } else return;
    if(triggers.size>64)triggers.delete(triggers.keys().next().value);
  }
  // Proof columns: per-life ordinal, HP and armor BEFORE the hit, raw damage,
  // flags (blast, verdict), authority time, distance, pellet, balance revision.
  // Only a lethal bullet needs the full ray and historical contact volume.
  function damageProof(v,n,o) {
    const seq=v.wounds=(v.wounds||0)+1;
    const zone=o.area;
    const a=[seq,v.hp,v.armor||0,n,(o.explosive===true?1:0)|(o.verdict===true?2:0),
      Math.round(performance.now()),zone?.travel??o.distance??-1,zone?.visible??o.pellet??0,BC.api.balance?.snapshot?.revision||0];
    if(zone)a.push(o.x,o.y,o.z,zone.p.x,zone.p.y,zone.p.z,zone.height,zone.form||0,zone.top??roomNet.save.top);
    return a;
  }
  // Nonlethal hits reuse the shot's origin and the receiver's frame history.
  // Three 17-bit components fit exactly in one JS integer.
  const axis = x => Math.round((x+1)*65535);
  function trace(proof,o,id) {
    const {contact:h,view}=o;
    const dir=(axis(h.dx)*131072+axis(h.dy))*131072+axis(h.dz);
    const b=view.b.poses.get(id).sample;
    const a=view.a.poses.get(id)?.sample ?? b;
    proof.push(dir,view.top,a,b,Math.round(view.mix*65535));
  }
  function verifyTrace(a,path,v,k,head,id) {
    const [,,,,,,distance,,,packed,top,first,last,mix]=a;
    if(!Number.isSafeInteger(packed) || packed<0 || packed>=2**51 ||
       !Number.isSafeInteger(top) || top<0 || !positive(first) || !positive(last) ||
       !count(mix) || mix>65535)return false;
    const dir={x:Math.floor(packed/2**34)/65535-1,y:(Math.floor(packed/131072)%131072)/65535-1,
      z:(packed%131072)/65535-1};
    if(Math.abs(Math.hypot(dir.x,dir.y,dir.z)-1)>.00002)return false;
    const origin={x:path[2],y:path[3],z:path[4]};
    // With a changed map or missing samples there is no independent observation.
    if(!netWorldBusy() && !net.pendingEdits.size && roomNet.save.top===top && !BC.api.airdrop?.box) {
      const block=raycastVoxel(distance,origin,dir);
      if(block && block.dist<distance-.01) {
        // A rounded direction grazing an edge is inconclusive.
        const {x,y,z}=block;
        const t=rayBox(origin.x,origin.y,origin.z,dir.x,dir.y,dir.z,x+.01,y+.01,z+.01,x+.99,y+.99,z+.99);
        if(t>=0 && t<distance-.01)return reject(id);
      }
    }
    const left=roomFrames.find(f=>f.n===first),right=roomFrames.find(f=>f.n===last);
    const x=left?.poses.get(v.id),y=right?.poses.get(v.id);
    if(x?.sample!==first || y?.sample!==last || x.life!==v.life || y.life!==v.life ||
       x.stream!==y.stream || x.wire!==y.wire || x.dead || y.dead || right.at>a[5]+1 ||
       a[5]-left.at>ROOM_HISTORY_MS+ROOM_VIEW_GAP_MS)return true;
    const p=roomPoseBetween({a:left,b:right,mix:mix/65535},v.id);
    const dx=Math.abs(origin.x+dir.x*distance-p.x),dz=Math.abs(origin.z+dir.z*distance-p.z);
    const dy=origin.y+dir.y*distance-p.y,limit=p.form===1 ? .5 : .3;
    if(dx>limit+.02 || dz>limit+.02 || dy<-.02 || dy>(p.form===1?1:p.height+.1)+.02)return reject(id);
    if(head && !BC.api.rules?.verifyHit?.(k.name,false) &&
       (p.form===1 || dy<Math.max(.4,p.height-.34)-.02 || dx>.26 || dz>.26))return reject(id);
    return true;
  }
  function contact(proof,o) {
    if(o.botContact) {
      const {dir,pose,height,form}=o.botContact;
      proof.push(o.x,o.y,o.z,dir.x,dir.y,dir.z,pose.x,pose.y,pose.z,height,form||0,roomNet.save.top);
      return;
    }
    const h=o.contact;
    if (!h) return;
    const p=h.pose;
    proof.push(o.x,o.y,o.z,h.dx,h.dy,h.dz,p.x,p.y,p.z,p.height,p.form||0,
      o.view.a.n,o.view.b.n,o.view.mix,o.base.x,o.base.y,o.base.z,o.width,o.view.top);
  }
  function crushProof(v,b,radius,height,tier,revision) {
    observe('drop:'+tier+':'+revision,'','airdrop',0,[tier,revision,b.x,b.y,b.z]);
    return [v.wounds||0,v.hp,v.armor||0,0,0,Math.round(performance.now()),b.x,b.y,b.z,radius,height,tier];
  }
  function decorate(e) {
    e.verdict=!!(e.proof?.[4]&2);
    e.explosive=!!(e.proof?.[4]&1);
    e.environment=e.weapon==='airdrop';
    return e;
  }
  // Keep the recovery format independent of the transport's presence masks.
  // A takeover keeps the original score ordinal and does not mint a new kill.
  function packDeath(e,replay=false) {
    if (!e || !e.scores || !e.proof) return null;
    const row=[e.scoreSeq,e.id,e.life,e.sid,e.victim,e.byId,e.by,e.weapon,+e.head,e.source,
      e.proof,e.kills,e.deaths,e.killerKills??0,e.killerTeam,e.victimTeam,e.scores.red,e.scores.blue,
      e.killerPos,e.victimPos,e.byLife||0];
    if(replay) {
      row.push(e.path);
      if(e.rule && e.proof[8]!==BC.api.balance.snapshot.revision)row.push(e.rule);
    }
    return row;
  }
  function unpackDeath(a) {
    if (!Array.isArray(a) || a.length<21 || a.length>23 || !positive(a[0]) || (a[8]!==0 && a[8]!==1))return null;
    return decorate({t:'died',authoritative:true,generation:net.generation,epoch:net.epoch,
      scoreSeq:a[0],killId:killId(a[0]),id:a[1],victimId:a[1],life:a[2],sid:a[3],victim:a[4],
      byId:a[5],killerId:a[5],by:a[6],weapon:a[7],head:!!a[8],source:a[9],proof:a[10],
      kills:a[11],deaths:a[12],killerKills:a[5]?a[13]:undefined,killerTeam:a[14],victimTeam:a[15],
      scores:{red:a[16],blue:a[17]},killerPos:a[18],victimPos:a[19],byLife:a[20],path:a[21],rule:a[22]});
  }
  function remember(e) {
    if (!e || e.scoreSeq<=(history.at(-1)?.scoreSeq||0))return;
    e.path??=originFor(e.source,e.weapon)?.path;
    e.rule=BC.api.balance.rule(e.proof[8],e.weapon);
    if(guest() && e.byId===net.id && e.proof.length===28)e.input=triggers.get(e.source);
    if(review && review.seq<=e.scoreSeq)review=null;
    history.push(e);
    summary=null;
    if(prior.length+history.length>limit)prior.shift();
    if(history.length>limit)history.shift();
  }
  // Compact historical receipts travel with the existing asynchronous save.
  // Dead seats carry their own receipt even after it leaves this short tail.
  function archive() {
    if(summary)return summary;
    if(!history.length)return prior.length?prior:undefined;
    // Active deaths already have a full receipt on their seat. Keep small
    // factual summaries after respawn without copying old vectors or names.
    return summary=prior.concat(history.map(e=>[e.scoreSeq,e.id,e.life,e.byId,e.weapon,e.source,+e.head,...e.proof.slice(0,6)]));
  }
  function restore(rows,seq) {
    reset();
    if(!Array.isArray(rows) || rows.length>limit)return;
    // Summary rows have no settlement authority. Only the per-seat fatal
    // receipt may restore a dead life. A cold start establishes a new base.
    for(const a of rows)if(Array.isArray(a) && a.length===13 && positive(a[0]) && a[0]<=seq &&
      netValidId(a[1]) && positive(a[2]) && (!a[3] || netValidId(a[3])) && netToken(a[4]) &&
      netToken(a[5]) && a.slice(6).every(Number.isFinite))prior.push(a);
  }
  function restoreSeat(r,seq,legacy) {
    r.ruleId=BC.api.rules?.resolve?.(r.name);
    if(!positive(r.life)||!count(r.kills)||!count(r.deaths)||!Number.isFinite(r.hp)||r.hp<0||r.hp>netMaxHp(r)||
       !count(r.armor??0)||(r.armor||0)>exoMax(r)||!count(r.wounds??0) ||
       r.gear && (!Array.isArray(r.gear.pair) || r.gear.pair.length!==2 || !positive(r.gear.stamp) ||
       !r.gear.pair.every(id=>Object.hasOwn(WEAPON_BY_ID,id))))return false;
    r.wounds??=0;
    if(r.bag && (!roomNet.save.validBag(r.bag) || !BC.api.airdrop.bagAllowed(r,r.bag)))r.bag=null;
    r.deathEvent=null;r.deathReported=false;
    if(r.hp===0 && legacy) {
      // v100 stored the settled score but no cause of death. Start a new
      // life at a spawn, never replay a fabricated death or award a point.
      if(r.queued)return false;
      const p=BC.api.modes.respawnPoint(NET_TEAM_MODES.has(net.matchMode)?r.team:null);
      if(!netValidPosition(p))return false;
      roleReset(r);
      r.life++;r.hp=netMaxHp(r);r.x=p.x;r.y=p.y;r.z=p.z;r.shieldMs=SPAWN_SHIELD_MS;
      r.gear=r.bag=r.launcher=r.charges=null;r.slot=r.roleVY=r.healDelay=0;r.reload=-1;
      r.weapon=roomKit(r)?.[0]||BC_WEAPON_RULES.equipped(net.matchMode,'rifle',r.kills);
      r.botAmmo=WEAPON_BY_ID[r.weapon].mag;
      BC.api.rules?.spawn?.(r);
    } else if(r.hp===0) {
      const e=unpackDeath(r.fatal);
      if(!fatalSeat(r,e,seq,'archive'))return false;
      r.deathEvent=e;r.deathReported=true;
    }
    delete r.fatal;
    return true;
  }

  function validCrush(e,historical) {
    const a=e.proof, p=e.victimPos;
    if(a.length!==12 || !a.every(Number.isFinite) || !count(a[0]) || a[1]<=0 || a[1]>1000 || !count(a[2]) || a[2]>500 ||
       a[3]!==0 || a[4]!==0 || e.byId!=='' || e.head || !Number.isSafeInteger(a[5]) || a[5]<0 ||
       ![a[6],a[7],a[8]].every(Number.isInteger) || a[11]>3 ||
       e.killerTeam!=null || e.killerKills!=null || e.by!=='空投箱' || net.matchMode==='gungame' ||
       !netValidPosition(p) || !positive(a[11]) || !e.source.startsWith('drop:'+a[11]+':') ||
       !(a[9]===1+PW || a[9]===1.5) || a[10]<.6 || a[10]>2.5 ||
       Math.abs(p.x-a[6])>=a[9] || Math.abs(p.z-a[8])>=a[9] || p.y>=a[7]+2 || p.y+a[10]<=a[7])return false;
    const drop=BC.api.airdrop,b=drop?.box,seen=sources.get(e.source)?.path;
    if(!historical && (!b || drop.tier!==a[11] || b.x!==a[6] || b.y!==a[7] || b.z!==a[8] ||
        b.phase!=='incoming' && b.phase!=='fall'))return false;
    const path=historical?e.path:[drop.tier,drop.revision,b.x,b.y,b.z];
    if(!Array.isArray(path) || path.length!==5 || path[0]!==a[11] || !positive(path[1]) ||
       e.source!=='drop:'+path[0]+':'+path[1] || path[2]!==a[6] || path[3]!==a[7] || path[4]!==a[8] ||
       seen && !equalPath(seen,path))return false;
    e.path=path;
    return true;
  }
  // A missing sample can be supplied later. A contradiction with our own
  // input or an exact historical frame cannot age into a missing sample.
  function reject(id) {
    conflicts.add(id);
    if(conflicts.size>maxHits)conflicts.delete(conflicts.values().next().value);
    return false;
  }
  function validSpread(a,e) {
    if(!positive(a[20]) || !positive(a[21]) || a[20]>a[21] || a[22]<0 || a[22]>1 ||
       a[26]<0 || a[26]>10 || Math.abs(Math.hypot(a[23],a[24],a[25])-1)>.00001)return false;
    const base=new THREE.Vector3(a[23],a[24],a[25]);
    const right=new THREE.Vector3().crossVectors(base,Math.abs(base.y)>.95?new THREE.Vector3(1,0,0):combatWorldUp).normalize();
    const up=new THREE.Vector3().crossVectors(right,base).normalize();
    const off=BC_WEAPON_RULES.pelletOffsets(WEAPON_BY_ID[e.weapon],a[26],roomShotRandom(e.source));
    const i=a[7]*2;
    const dir=base.clone().addScaledVector(right,off[i]).addScaledVector(up,off[i+1]).normalize();
    if(Math.hypot(dir.x-a[12],dir.y-a[13],dir.z-a[14])>.00001)return false;
    const sent=triggers.get(e.source);
    return e.byId!==net.id || !sent || sent.weapon===e.weapon && sent.life===e.byLife &&
       sent.a===a[20] && sent.b===a[21] && sent.mix===a[22] &&
       Math.hypot(sent.x-base.x,sent.y-base.y,sent.z-base.z)<=.0021 || reject(e.source);
  }
  function validRay(a,e,historical) {
    const bot=netIsBotId(e.byId);
    if(a.length!==(bot?21:28) || a[18]<.59 || a[18]>2.5 || !count(a[19]) || a[19]>2 ||
       Math.abs(Math.hypot(a[12],a[13],a[14])-1)>.00001 || !Number.isSafeInteger(a.at(-1)) || a.at(-1)<0 ||
       !netValidPosition({x:a[9],y:a[10],z:a[11]}) || !bot && !validSpread(a,e))return false;
    const pos={x:a[15],y:a[16],z:a[17],form:a[19]};
    if(!netValidPosition(pos))return false;
    const hit=combatRayBody(pos,a[18],a[9],a[10],a[11],a[12],a[13],a[14],a[6]+.00001);
    if(!hit || Math.abs(hit.t-a[6])>.00001 || (hit.head && !e.head))return false;
    if (e.head!==!!(bot ? hit.head : (BC.api.rules?.verifyHit?.(e.by,hit.head) ?? hit.head)))return false;
    if(historical==='archive')return true;
    if(!netWorldBusy() && !net.pendingEdits.size && roomNet.save.top===a.at(-1) && !BC.api.airdrop?.box) {
      const cover=raycastVoxel(a[6],{x:a[9],y:a[10],z:a[11]},{x:a[12],y:a[13],z:a[14]});
      if(cover && cover.dist<a[6]-.002)return reject(e.source);
    }
    if(bot)return true;
    // Only compare genuine samples of the same two frames. Grouped relays
    // and far holds may have displayed a different sample for this actor.
    const first=roomFrames.find(f=>f.n===a[20]),last=roomFrames.find(f=>f.n===a[21]);
    const x=first?.poses.get(e.id), y=last?.poses.get(e.id);
    if(x?.sample===a[20] && y?.sample===a[21] && last.at<=a[5]+1 && a[5]-first.at<=ROOM_HISTORY_MS+ROOM_VIEW_GAP_MS &&
       x.life===e.life && y.life===e.life &&
       x.stream===y.stream && !x.dead && !y.dead && x.form===y.form && a[19]===y.form) {
      const local=roomPoseBetween({a:first,b:last,mix:a[22]},e.id);
      if(local && Math.hypot(local.x-pos.x,local.y-pos.y,local.z-pos.z)>4)return reject(e.source);
    }
    return true;
  }
  // For area contacts [6,7] are travel and exposed samples, [9..17] the
  // impact, the actual tested body (possibly rewound), form and terrain top.
  function areaValid(a,weapon,historical,source,target) {
    if(a.length!==18 || a[7]>3 || a[15]<.59 || a[15]>2.5 || !count(a[16]) || a[16]>2 ||
       !Number.isSafeInteger(a[17]) || a[17]<0)return false;
    const pos=[a[9],a[10],a[11]],p={x:a[12],y:a[13],z:a[14]},h=a[16]===1?1:a[15];
    if(!netValidPosition(p) || !netValidPosition({x:a[9],y:a[10],z:a[11]}))return false;
    const rpg=weapon==='rpg',spec=WEAPON_BY_ID[weapon]||BC_THROW.items[weapon];
    if(rpg ? a[6]<0 || a[6]>spec.range+.00001 : a[6]!==-1)return false;
    const live=historical!=='archive' && !netWorldBusy() && !net.pendingEdits.size &&
      roomNet.save.top===a[17] && !BC.api.airdrop?.box;
    const key=source+'|'+target+'|'+a[0];
    if(conflicts.has(key))return false;
    if(weapon==='fire' || weapon==='frag') {
      if(weapon==='fire')return !a[7] && a[3]===spec.power && Math.hypot(p.x-pos[0],p.z-pos[2])<spec.radius &&
        Math.abs(p.y-pos[1])<=1.15 && (!live || blastClear(pos,p.x,p.y+Math.min(.85,h*.5),p.z) || reject(key));
      if(live && BC_THROW.fragDamage(pos,p,h,blastClear,a[16])!==a[3])return reject(key);
    }
    if(a[4]===2 || rpg && !a[7]) {
      if(a[7] || a[3]!== (rpg?spec.damage:combatVerdictDamage(a[1],a[2])))return false;
      // Match the same swept body boxes as combatRayBody, allowing for a
      // floating point position just outside the surface after ray travel.
      const y=pos[1]-p.y,side=Math.max(Math.abs(pos[0]-p.x),Math.abs(pos[2]-p.z));
      if(a[16]===1)return side<=.50001 && y>=-.00001 && y<=1.00001;
      const radius=y<=Math.max(.4,h-.34)+.00001 ? .30001 : .24001;
      return y>=.04999 && y<=h+.10001 && side<=radius;
    }
    if(!a[7])return false;
    const half=weapon==='tianfa'?0:a[16]===1 ? .5 : .3;
    const power=rpg ? spec.splash*(spec.closeScale+(1-spec.closeScale)*Math.min(1,a[6]/spec.closeRange)) :
      weapon==='frag' ? spec.power : spec.splash*(a[4]===3?spec.mag:1);
    if(BC_THROW.blastDamage(spec,power,pos,p,h,a[7],half)!==a[3])return false;
    const s=live && weapon!=='frag' && sources.get(source);
    if(!s)return true;
    const face=s.face;
    if(!face && !rpg)return true;
    const origin=blastOrigin({x:pos[0],y:pos[1],z:pos[2]},face,
      rpg?{x:s.path[8],y:s.path[9],z:s.path[10]}:null);
    const cover=a[4]===3 && face ? (x,y,z)=>x===face.x && y===face.y && z===face.z?AIR:getBlock(x,y,z) : getBlock;
    return BC_THROW.blastDamage(spec,power,pos,p,h,blastClear,half,origin,cover)===a[3] || reject(key);
  }
  function damageValid(a,weapon,head,source,owner,historical,target,savedRule) {
    if (!Array.isArray(a) || (a.length!==9 && a.length!==14 && a.length!==18 && a.length!==21 && a.length!==28) || !a.every(Number.isFinite) ||
        !positive(a[0]) || !(a[1]>0 && a[1]<=1000) || !count(a[2]) || a[2]>500 ||
        !positive(a[3]) || !count(a[4]) || a[4]>3 || !Number.isSafeInteger(a[5]) || a[5]<0 ||
        !count(a[7]) || !Number.isSafeInteger(a[8]) || a[8]<0 ||
        typeof weapon!=='string' || typeof head!=='boolean' || !netToken(source) || conflicts.has(source))return false;
    const n=a[3],flags=a[4];
    if(flags && (weapon!=='tianfa' || head))return false;
    if (weapon==='fire'||weapon==='frag')return !head && BC_THROW.enabled(net.matchMode) &&
      source.startsWith(owner+':') && areaValid(a,weapon,historical,source,target);
    if(weapon==='dragon')return a.length===9 && !window.BC_PURE_PVP && !head && n===55;
    if(!Object.hasOwn(WEAPON_BY_ID,weapon))return false;
    const w=WEAPON_BY_ID[weapon];
    if(w.relic && net.matchMode==='gungame')return false;
    if(flags)return source.startsWith((flags&1?'sun:':'v:')+owner+':') && areaValid(a,weapon,historical,source,target);
    if(netIsBotId(owner) ? !source.includes(':'+owner+':') : !source.startsWith(owner+':shot:'))return false;
    if(w.projectile)return !head && areaValid(a,weapon,historical,source,target);
    if(a.length===18 || a[7]>=w.pellets || a[6]<0 ||
       a.length===9 && !netIsBotId(owner) || a.length===14 && netIsBotId(owner))return false;
    const rule=w.relic || a[8]===BC.api.balance.snapshot.revision ? w : historical &&
      BC.api.balance.previous(a[8],weapon,historical==='archive' || historical==='baseline'?savedRule:null);
    return !!rule && a[6]<=rule.range+.00001 && n===combatShotDamage(rule,head,a[6]);
  }
  function validDeath(e,historical=false) {
    if(!e || e.t!=='died' || e.authoritative!==true || !netInboundOK(e) || e.id!==e.victimId || e.byId!==e.killerId ||
       e.epoch!==net.epoch || e.generation!==net.generation || conflicts.has(e.source) ||
       !netValidId(e.id) || !positive(e.life) || !positive(e.sid) || !positive(e.scoreSeq) ||
       e.killId!==killId(e.scoreSeq) || !netToken(e.source) || typeof e.victim!=='string' || e.victim.length>64 ||
       typeof e.by!=='string' || !e.by || e.by.length>64 || !count(e.kills) || !positive(e.deaths) ||
       e.kills+e.deaths>e.scoreSeq || e.killerKills>e.scoreSeq || e.seed!==undefined && e.seed!==net.seed ||
       !count(e.scores?.red) || !count(e.scores?.blue) || e.scores.red+e.scores.blue>e.scoreSeq ||
       !Array.isArray(e.proof) || !netValidPosition(e.victimPos))return false;
    if(e.weapon==='airdrop')return validCrush(e,historical);
    const a=e.proof;
    if(!netValidId(e.byId) || e.byId===e.id || !positive(e.byLife) || !positive(e.killerKills) ||
        !damageValid(a,e.weapon,e.head,e.source,e.byId,historical,e.id,e.rule))return false;
    if(NET_TEAM_MODES.has(net.matchMode) ? !team(e.killerTeam)||!team(e.victimTeam)||e.killerTeam===e.victimTeam :
       e.killerTeam!=null || e.victimTeam!=null)return false;
    if(a[1]>a[3]-exoAbsorbed(a[2],a[3],e.weapon,!!(a[4]&1)))return false;
    if(a.length===18 && a[4]!==1 && Math.hypot(a[12]-e.victimPos.x,a[13]-e.victimPos.y,a[14]-e.victimPos.z)>.001)return false;
    if(!a[4] && Object.hasOwn(WEAPON_BY_ID,e.weapon) && !WEAPON_BY_ID[e.weapon].projectile &&
        !validRay(a,e,historical))return false;
    return true;
  }
  function continuous(r,a) {
    // Healing can only increase HP between damage ordinals. Armor pickups,
    // name changes and team switches arrive on the reliable state lane.
    if(!r || !(r.hp>0) || r.queued || a[0]!== (r.wounds||0)+1 || a[1]<r.hp-1e-6 ||
       a[1]>netMaxHp(r) || a[2]!== (r.armor||0))return false;
    // These two stamps belong to the same simulation clock. The bound uses
    // the suit rate if it could have been picked up between the two hits.
    if(r.woundAt===undefined)return true;
    const dt=a[5]-r.woundAt;
    return dt>=-1 && a[1]<=r.woundHp+Math.max(0,dt-5998)*(roleOf(r).heal+(a[2]?EXO.heal:0))/1000+1e-6;
  }
  function transition(e,v=net.authPlayers.get(e.id),k=net.authPlayers.get(e.byId),seq=net.scoreSeq,scores=net.matchScores,held=unresolved) {
    if (e.scoreSeq!==seq+1) return false;
    if(held && v){
      e.kills=v.kills;e.deaths=v.deaths+1;
      if(k)e.killerKills=k.kills+1;
    }
    if(!v || v.life!==e.life || v.hp<=0 || v.queued || v.deaths+1!==e.deaths || v.kills!==e.kills ||
       e.weapon==='airdrop' && (e.proof[0]!== (v.wounds||0) || e.proof[1]<v.hp-1e-6 || e.proof[1]>netMaxHp(v) ||
           e.proof[2]!== (v.armor||0)))return false;
    if(e.byId && (!k || k.queued || k.life!==e.byLife || k.kills+1!==e.killerKills ||
       BC.api.rules?.resolve?.(e.by)!==BC.api.rules?.resolve?.(k.name) ||
       NET_TEAM_MODES.has(net.matchMode) && (k.team!==e.killerTeam || v.team!==e.victimTeam)))return false;
    // Derive totals from the accepted event, never from a proposed scoreboard.
    e.scores.red=scores.red+ +(!!e.byId && e.killerTeam==='red');
    e.scores.blue=scores.blue+ +(!!e.byId && e.killerTeam==='blue');
    return true;
  }
  function scoreAllowed(msg) {
    if (msg.scores.red+msg.scores.blue>msg.scoreSeq ||
        !NET_TEAM_MODES.has(net.matchMode) && (msg.scores.red || msg.scores.blue))return false;
    if (net.scoreSeq<0 || msg.scoreSeq===net.scoreSeq || msg===history.at(-1))return true;
    request(net.id);
    return false;
  }
  // Recovery paths are copied from the ordered launch/contact events, not
  // reconstructed from the claimed damage. Keep the same columns in saves.
  const xyz=a=>Array.isArray(a) && a.length===3 && a.every(Number.isFinite);
  const equalPath=(a,b)=>a.length===b.length && a.every((n,i)=>n===b[i]);
  function store(id,item) {
    sources.set(id,item);
    if(sources.size>maxHits)sources.delete(sources.keys().next().value);
    return item;
  }
  function observe(id,owner,weapon,flags,path) {
    const old=sources.get(id);
    if(old)return old.owner===owner && old.weapon===weapon && old.flags===flags && equalPath(old.path,path) ? old : null;
    return store(id,{id,owner,weapon,flags,path,used:0});
  }
  function originFor(id,weapon) {
    const item=sources.get(id);
    if(item || weapon!=='fire')return item;
    // A seven-second fire zone may outlive many volleys in a full room.
    const z=BC.api.throwables?.zones.get(id);
    if(z?.kind==='fire' && xyz(z.pos) && Array.isArray(z.launch) && z.launch.length===6)
      return observe(id,z.owner,'fire',0,[z.life,id,...z.pos,...z.launch]);
  }
  function shot(m) {
    const r=net.authPlayers.get(m.id), w=WEAPON_BY_ID[m.weapon];
    if(!r || !w || r.life!==m.life || !netToken(m.shotId) || !positive(m.sid) || !netValidPosition(m) ||
       m.sid<=(r.trigger?.path[1]||0) || r.hp<=0 || r.queued || sources.has(m.shotId))return false;
    if(guest() && !netIsBotId(r.id)) {
      const slot=m.stock&1,ammo=m.stock>>1;
      if(!m.shotId.startsWith(r.id+':shot:') || !count(m.stock) || ammo>w.mag ||
          !netMqttWeaponAllowed(m.weapon,r.kills,r,slot))return false;
      if(m.id===net.id) {
        const sent=triggers.get(m.shotId);
        if(!sent)return false;
        if(sent.weapon!==m.weapon || sent.life!==m.life)return reject(m.shotId);
      }
      if(m.sid>(r.sid||0)){
        r.slot=slot;r.weapon=m.weapon;r.reload=-1;
        roomNet.control?.spent(r,m.weapon,slot,ammo,m.sid);
      }
    }
    if(guest())netTeamCombat(r);
    if(w.projectile)return true; // the launch is kept in the live flight map
    r.trigger=observe(m.shotId,m.id,m.weapon,0,[m.life,m.sid,m.x,m.y,m.z]);
    return true;
  }
  function crate(data) {
    const b=data?.box;
    if(!b || !['incoming','fall'].includes(b.phase) || !positive(data.tier) || !positive(data.revision))return;
    observe('drop:'+data.tier+':'+data.revision,'','airdrop',0,[data.tier,data.revision,b.x,b.y,b.z]);
  }
  function surface(s,face) {
    if(!s || !Array.isArray(face) || face.length!==6 || !face.every(Number.isInteger))return;
    const [x,y,z,nx,ny,nz]=face;
    if(Math.abs(nx)+Math.abs(ny)+Math.abs(nz)>1 || Math.abs(s.path[2]-x-.5)>.50001 ||
       Math.abs(s.path[3]-y-.5)>.50001 || Math.abs(s.path[4]-z-.5)>.50001)return;
    s.face={x,y,z,nx,ny,nz};
  }
  function effect(m) {
    // Projectile contact immediately precedes its hits on the ordered lane.
    const r=net.authPlayers.get(m.owner);
    if (!r || !netToken(m.uid)) return;
    if(m.t==='verdictFx' && m.phase==='flight' && guest()) {
      const sent=m.owner===net.id && triggers.get(m.uid);
      if(sent && (sent.life!==m.life || sent.slot!==m.slot || sent.target!==m.target ||
          sent.targetLife!==m.targetLife))return reject(m.uid);
      if(m.life===r.life && r.gear?.pair[m.slot]==='tianfa' && BC.api.rules?.stats(r)?.ammoCost!==0)roomNet.control?.spent(r,'tianfa',m.slot,0);
    } else if(m.t==='throwZone' && (m.kind==='frag'||m.kind==='fire') && xyz(m.pos)) {
      const flight=BC.api.throwables.flights.get(m.uid),f=flight?.event;
      if(f && (f.kind!==m.kind || f.owner!==m.owner || f.life!==m.life))return;
      if(flight?.checked && !m.replay) {
        const p=flight.points.at(-1);
        // Fire may settle vertically after landing. Reuse the already drawn
        // trajectory, and only compare launches made against the same grid.
        if(Math.abs(p[0]-m.pos[0])>.001 || Math.abs(p[2]-m.pos[2])>.001 ||
           (m.kind==='fire'?m.pos[1]>p[1]+.001:Math.abs(p[1]-m.pos[1])>.001))return reject(m.uid);
      }
      const launch=f?[...f.origin,f.yaw,f.pitch,f.held]:m.replay && m.launch;
      if(!Array.isArray(launch) || launch.length!==6)return;
      observe(m.uid,r.id,m.kind,0,[m.life,m.uid,...m.pos,...launch]);
    } else if(m.t==='rocketEnd' && m.contact && xyz(m.point)) {
      const f=BC.api.rockets.flights.get(m.uid);
      if(!f?.confirmed || f.owner!==m.owner)return;
      const [x,y,z]=m.point,d=Math.hypot(x-f.from.x,y-f.from.y,z-f.from.z);
      if(d>WEAPON_BY_ID.rpg.range+.00001 || Math.hypot(x-f.from.x-f.dir.x*d,y-f.from.y-f.dir.y*d,z-f.from.z-f.dir.z*d)>.001)return reject(m.uid);
      r.impact=observe(m.uid,r.id,'rpg',0,[f.life,0,x,y,z,f.from.x,f.from.y,f.from.z,f.dir.x,f.dir.y,f.dir.z]);
      surface(r.impact,m.face);
    } else if(m.t==='sunburst' && netValidPosition(m.point)) {
      const p=m.point,origin=m.charged?r.impact:r.trigger;
      if(!origin || origin.weapon!=='tianfa' || origin.sun ||
          (m.charged ? origin.flags!==-1 || !samePoint(origin.path,p.x,p.y,p.z) : origin.used))return;
      origin.sun=m.uid;
      r.impact=observe(m.uid,r.id,'tianfa',m.charged?3:1,[origin.path[0],origin.id,p.x,p.y,p.z]);
      surface(r.impact,m.face);
    } else if(m.t==='verdictFx' && m.phase==='end' && xyz(m.at)) {
      const f=BC.api.verdict.flights.get(m.uid);
      if(f?.owner===r.id)r.impact=observe(m.uid,r.id,'tianfa',m.direct?2:-1,[f.life,m.uid,...m.at]);
    }
  }
  function samePoint(p,x,y,z) {return p?.[2]===x && p[3]===y && p[4]===z;}
  function pathValid(p,owner,weapon,id,a) {
    if(!Array.isArray(p) || !positive(p[0]) || !netValidPosition({x:p[2],y:p[3],z:p[4]}) ||
       a.length>=18 && !samePoint(p,a[9],a[10],a[11]))return false;
    if(weapon==='rpg') {
      if(p.length!==11 || p[1]!==0 || !p.every(Number.isFinite) || !netValidPosition({x:p[5],y:p[6],z:p[7]}) ||
         Math.abs(Math.hypot(p[8],p[9],p[10])-1)>.00001)return false;
      const sent=owner===net.id && triggers.get(id);
      if(sent && (sent.weapon!==weapon || sent.life!==p[0] || Math.hypot(sent.x-p[8],sent.y-p[9],sent.z-p[10])>.0021))return reject(id);
      return Math.hypot(p[2]-p[5]-p[8]*a[6],p[3]-p[6]-p[9]*a[6],p[4]-p[7]-p[10]*a[6])<.001;
    }
    if(weapon==='frag' || weapon==='fire') {
      const sent=owner===net.id && triggers.get(id.split(':',3).join(':'));
      if(sent && (sent.weapon!==weapon || sent.life!==p[0] || sent.yaw!==p[8] || sent.pitch!==p[9]))return reject(id);
      return p.length===11 && p[1]===id && id.startsWith(owner+':'+p[0]+':') &&
        netValidPosition({x:p[5],y:p[6],z:p[7]}) && Number.isFinite(p[8]) && Number.isFinite(p[9]) && Math.abs(p[9])<=Math.PI/2 &&
        Number.isFinite(p[10]) && p[10]>=0 && p[10]<=1800 && Math.hypot(p[2]-p[5],p[4]-p[7])<=57.001;
    }
    if(p.length!==5)return false;
    if(!a[4])return positive(p[1]);
    if(!netToken(p[1]) || conflicts.has(p[1]))return false;
    if(a[4]===2)return p[1]===id;
    const parent=sources.get(p[1]);
    if(parent && (parent.owner!==owner || parent.weapon!=='tianfa' || parent.path[0]!==p[0] ||
        parent.sun && parent.sun!==id || (a[4]===3 ? parent.flags!==-1 || !samePoint(parent.path,p[2],p[3],p[4]) : parent.used)))return false;
    return a[4]===3?p[1].startsWith('v:'+owner+':'):netIsBotId(owner)?p[1].includes(':'+owner+':'):p[1].startsWith(owner+':shot:');
  }
  // Called only after all other validations for this hit. Replay writes the
  // pellet mask and victim set to a private copy until the whole page passes.
  function linked(v,k,weapon,id,a,path,staged,head) {
    if(weapon==='dragon')return !window.BC_PURE_PVP;
    const known=staged?sources.get(id):originFor(id,weapon);
    let s=staged?.get(id)||known;
    if(!staged)path=s?.path;
    if(!pathValid(path,k.id,weapon,id,a))return false;
    if(a.length===14 && !verifyTrace(a,path,v,k,head,id))return false;
    if(s && (s.owner!==k.id || s.weapon!==weapon || s.flags!==a[4] || !equalPath(s.path,path)))return reject(id);
    if(staged && !s) {
      // Busy rooms may evict the trigger before its accepted contact. Do not
      // let a missing trigger mask turn the same pellet into a second hit.
      if(weapon!=='fire') {
        const used=(target,proof)=>a.length===18 ? target===v.id || !a[7] && !proof[7] : a[7]===proof[7];
        if(wounds.some(h=>h[5]===id && used(h[0],h[6])) || history.some(e=>e.source===id && used(e.id,e.proof)))return false;
      }
      if(!a[4] && a.length!==18 && !netIsBotId(k.id) &&
          (!BC_WEAPON_RULES.allows(net.matchMode,weapon,k.kills,k.gear?.pair) ||
           net.matchMode!=='gungame' && !(k.gear?.pair||roomLifeSlots(k.id,k.life)).includes(weapon)))return false;
    }
    if(staged && !staged.has(id)) {
      s=s?{...s,victims:s.victims && new Set(s.victims)}:{id,owner:k.id,weapon,flags:a[4],path,used:0};
      staged.set(id,s);
    }
    if(weapon==='fire') {
      const due=v.burnDue||0,tick=BC_THROW.items.fire.tick;
      if(a[5]+20<due)return false;
      v.burnDue=(due && a[5]-due<tick/2?due:a[5])+tick;
    } else if(a.length===18) {
      if(s.victims?.has(v.id) || !a[7] && s.direct)return false;
      if(!a[7])s.direct=true;
      (s.victims??=new Set()).add(v.id);
    } else {
      if(path[0]!==k.life || s.sun || s.used & (1<<a[7]))return false;
      if(!staged && (k.trigger?.id!==id || k.hp<=0))return false;
      s.used|=1<<a[7];
    }
    return true;
  }
  function hit(m) {
    const v=net.authPlayers.get(m.target), k=net.authPlayers.get(m.byId), e=m.kill, a=e?e.proof:m.proof;
    if(!v || !k || m.life!==v.life || m.sid<=(v.sid||0) || !positive(m.sid) || !netEnemies(k.id,v.id) ||
       m.target===net.id && (m.life<net.localLife || m.sid<net.healthSid) ||
       (e ? !validDeath(e) || e.id!==m.target || e.byId!==m.byId || e.source!==m.shotId || e.byLife!==k.life ||
          e.weapon!==m.weapon || e.head!==m.head || e.life!==m.life || e.sid+1!==m.sid || e.by!==k.name :
           !damageValid(a,m.weapon,m.head,m.shotId,m.byId,false,m.target) || a.length>18) ||
       !continuous(v,a) || m.dmg!==a[3])return false;
    const absorbed=exoAbsorbed(a[2],a[3],m.weapon,!!(a[4]&1));
    const hp=Math.max(0,a[1]-(a[3]-absorbed));
    if ((hp===0)!==!!e || e && !transition(e) || a.length<18 && m.weapon!=='dragon' &&
        !samePoint(k.trigger?.path,m.from?.x,m.from?.y,m.from?.z) || !linked(v,k,m.weapon,m.shotId,a,null,null,m.head))return false;
    m.health=hp;m.armor=a[2]-absorbed;m.verdict=!!(a[4]&2);m.explosive=!!(a[4]&1);
    m.by=k.name;
    if(a.length>=18)m.from={x:a[9],y:a[10],z:a[11]};
    v.wounds=a[0];v.woundAt=a[5];v.woundHp=hp;v.healDelay=6000;v.roleAt=performance.now();
    if(e){e.path=sources.get(e.source)?.path;e.by=k.name;e.victim=v.name;decorate(e);}
    else record(v,k,m.weapon,m.head,m.shotId,a);
    return true;
  }
  function accept(m) {
    if(m.t==='shot')return shot(m);
    if(m.t==='airdrop')crate(m.data);
    if(m.t==='throwZone'||m.t==='rocketEnd'||m.t==='verdictFx'||m.t==='sunburst')effect(m);
    if(!guest())return true;
    if(m.t==='hit') {
      const v=net.authPlayers.get(m.target);
      if(v && (m.life<v.life || m.life===v.life && m.sid<=v.sid))return false;
      if(hit(m))return true;
      if(netValidId(m.target))request(m.target);
      return false;
    }
    if(m.t==='died') {
      if(m.weapon==='airdrop' && validDeath(m) && transition(m)) {
        m.by='空投箱';decorate(m);return true;
      }
      request(m.id);return false;
    }
    return true;
  }

  // Reject a naked zero BEFORE netAcceptPose advances sid or Object.assign
  // overwrites the last verified life. An animation/state row cannot score.
  function shape(p) {
    if(!p || !netValidId(p.id) || !netValidPosition(p) || !positive(p.life) || !positive(p.sid) || !Number.isFinite(p.hp) ||
       typeof p.name!=='string' || p.name.length>64 || p.deathEvent!==undefined || p.trigger!==undefined ||
       p.impact!==undefined || p.roomGun!==undefined || p.drive!==undefined ||
       p.pair!==undefined || p.authoritySeat!==undefined || p.isBot!==undefined || p.deathReported!==undefined ||
       p.retired!==undefined || p.burnDue!==undefined || p.woundAt!==undefined || p.woundHp!==undefined ||
       p.player!==undefined || Object.hasOwn(p,'__proto__') || p.gear && p.queued ||
       p.generation!==undefined && p.generation!==net.generation)return false;
    p.ruleId=BC.api.rules?.resolve?.(p.name);
    if(p.gear && (!Array.isArray(p.gear.pair) || p.gear.pair.length!==2 ||
        !p.gear.pair.every(w=>Object.hasOwn(WEAPON_BY_ID,w)) || !positive(p.gear.stamp) || p.gear.stamp>3 ||
        net.matchMode==='gungame' || !p.gear.pair.some(BC_WEAPON_RULES.relic)))return false;
    if(p.hp<0 || p.hp>netMaxHp(p) || !count(p.armor??0) || (p.armor||0)>exoMax(p) || !count(p.wounds??0) ||
       !count(p.exoGrant??0) || p.exoGrant>3 || p.healDelay!==undefined &&
       (!Number.isFinite(p.healDelay) || p.healDelay<0 || p.healDelay>6001))return false;
    if(p.queued) {
      if(p.hp<=0 || p.kills || p.deaths || p.wounds)return false;
      p.kills=p.deaths=p.wounds=0;
      return true;
    }
    return count(p.kills) && count(p.deaths) && count(p.wounds) && (p.hp>0 || positive(p.down));
  }
  function roster(m) {
    if(!guest()){crate(m.drop);return true;}
    if(!Array.isArray(m.players) || !m.players.length || !count(m.scoreSeq) || !count(m.scores?.red) ||
       !count(m.scores?.blue) || m.scores.red+m.scores.blue>m.scoreSeq || !m.players.every(shape))return false;
    const ids=new Set(m.players.map(p=>p.id));
    if(!ids.has(net.id) || !ids.has(net.hostId) || ids.size!==m.players.length ||
       m.players.some(p=>p.kills+p.deaths>m.scoreSeq))return false;
    crate(m.drop);
    if(rebasing) {
      if(m.scoreSeq<net.scoreSeq)return false;
      for(const p of m.players)pendingSeats.add(p.id);
      rebasing=false;
    }
    return true;
  }
  function state(p,mode,old=net.authPlayers.get(p?.id),held=unresolved) {
    if(!guest())return true;
    if(mode!=='roster' && !shape(p))return false;
    const preview=mode==='replay',base=pendingSeats.has(p.id) && (mode==='roster'||preview);
    if(old && (p.life<old.life && !(base && rollback) || !base && p.life===old.life && p.sid<(old.sid||0)))return false;
    if(!base && !old && p.life<nextLife(p.id))return false;
    if(!preview && !old && p.kills+p.deaths>net.scoreSeq){request(p.id);return false;}
    if(p.gear && !netIsBotId(p.id)) {
      const previous=old?.life===p.life && old.gear;
      const pair=p.gear.pair;
      if(previous && previous.stamp===p.gear.stamp) {
        if(previous.pair[0]!==pair[0] || previous.pair[1]!==pair[1])return false;
      } else {
        const initial=roomLifeSlots(p.id,p.life);
        if(pair.some((w,i)=>!BC_WEAPON_RULES.relic(w) && initial[i]!==w) ||
            p.gear.stamp===1 && pair.every(BC_WEAPON_RULES.relic))return false;
      }
    }
    if(p.hp===0 && (!old?.deathEvent || old.life!==p.life || p.down!==old.deathEvent.scoreSeq)) {
      if(!preview)request(p.id);return false;
    }
    if(old && !old.queued && !(base && rollback)) {
      if(p.queued)return false;
      if (p.life===old.life) {
        if(p.hp>0 && old.hp===0)return false;
        if(p.wounds!==(old.wounds||0)){if(!preview && p.wounds>(old.wounds||0))request(p.id);return false;}
        if(p.hp>0 && !BC.flags.matchOver) {
          if(p.team!==old.team || p.ruleId!==old.ruleId) {
            p.hp=netMaxHp(p);p.armor=0;
            BC.api.rules?.transition?.(p,old);
          } else {
            if(p.hp<old.hp-1e-6 || p.healDelay>0 && old.woundAt!==undefined)p.hp=old.hp;
            if((p.armor||0)!==(old.armor||0))p.armor=p.exoGrant>(old.exoGrant||0)?exoMax(p):old.armor||0;
          }
        }
      } else if ((old.hp>0 || p.life!==old.life+1 || p.wounds || p.hp!==netMaxHp(p)) && !(preview && held && p.hp>0)) {
        if(!preview)request(p.id);return false;
      }
      if (p.kills!==old.kills || p.deaths!==old.deaths) {
        if(!preview && !unresolved)request(p.id);
        p.kills=old.kills;p.deaths=old.deaths;
      }
    }
    return true;
  }
  function beginSeat(p) {
    if(!pendingSeats.delete(p.id))return;
    const old=net.authPlayers.get(p.id);
    net.rxSeq.delete(p.id);
    if(!old)return;
    old.burnDue=0;
    if(old.life<p.life || old.life===p.life && (p.hp===0 || old.hp>0))return;
    net.authPlayers.delete(p.id);
    if(p.id===net.id){net.localLife=p.life-1;net.healthSid=-1;}
    else removeRemote(p.id);
  }

  // One request in flight. Move the selected seat to the tail, including
  // on timeout; a missing self row must not starve the rest of the room.
  function request(id) {
    if(!guest() || !netValidId(id))return;
    if(!missing.has(id) && missing.size<NET_MAX_ROSTER)missing.set(id,{tries:0,due:0});
    retry(performance.now());
  }
  function retry(now) {
    if(!missing.size || !guest() || !net.authorityReady || roomNet.control?.paused || net.scoreSeq<0 ||
       now-lastAsk<(waiting?Math.max(1200,(net.ping||0)*3):350))return;
    waiting=null;
    for(const [id,q] of missing) {
      if(now<q.due)continue;
      missing.delete(id);missing.set(id,q);
      const known=[];
      for(const v of net.authPlayers.values())if(v.hp>0 && v.wounds)known.push([v.id,v.life,v.wounds]);
      for(let i=departed.length-1;i>=0 && known.length<NET_MAX_ROSTER;i--){
        const v=departed[i];
        if(v.hp>0 && v.wounds)known.push([v.id,v.life,v.wounds]);
      }
      lastAsk=now;
      const after=net.scoreSeq,n=++serial;
      q.tries++;q.due=now+Math.min(12000,350*2**Math.min(6,q.tries-1));
      if(roomSend({t:'combatSync',target:id,after,known,n,single:q.tries>1||undefined,
          epoch:net.epoch,generation:net.generation}))waiting={id,n,after,q};
      break;
    }
  }
  function reply(to,r,m) {
    const l=roomNet.links.get(to),now=performance.now();
    if(!l?.open || !net.authPlayers.has(to) || now-(l.combatAt??-Infinity)<300 ||
       (m ? !count(m.after) || m.after>net.scoreSeq || !Array.isArray(m.known) || m.known.length>NET_MAX_ROSTER :
         !r || r.id!==to || !r.deathEvent))return;
    l.combatAt=now;
    const known=new Map(),after=m?.after??net.scoreSeq,groups=[];
    if(m)for(const a of m.known) {
      if(!Array.isArray(a) || a.length!==3 || !netValidId(a[0]) || !positive(a[1]) || !count(a[2]))return;
      known.set(a[0]+':'+a[1],a[2]);
    }
    let bytes=0,more=false;
    // A group is one victim/life, its nonlethal hits in order, then the
    // optional killing blow. Never send the same lethal proof twice.
    function append(id,life,through,e) {
      const start=known.get(id+':'+life)||0,hits=[];
      if(groups.length>=pageSize || m?.single && groups.length)return false;
      if(through>start)for(const h of recent(id,life,start,through)) {
        const size=JSON.stringify(h).length+1;
        if(bytes+size>pageBytes) {
          if(hits.length)groups.push([id,life,hits,null]);
          return false;
        }
        hits.push(h);bytes+=size;
      }
      const death=e?packDeath(e,true):null;
      if(death)bytes+=JSON.stringify(death).length;
      if(bytes>pageBytes){if(hits.length)groups.push([id,life,hits,null]);return false;}
      if(hits.length || death)groups.push([id,life,hits,death]);
      return true;
    }
    let floor=net.scoreSeq;
    for(let i=history.length-1;i>=0 && history[i].scoreSeq===floor;i--)floor--;
    for(const e of history)if(e.scoreSeq>Math.max(floor,after) && !append(e.id,e.life,e.proof[0]-(e.byId?1:0),e)) {
      more=true;break;
    }
    let row;
    if(!more && r) {
      if(m?.single && groups.length || r.hp>0 && !append(r.id,r.life,r.wounds||0,null))more=true;
      else {
        row=netMqttPublic(r,now);
        if(r.deathEvent && !groups.some(g=>g[3]?.[0]===r.deathEvent.scoreSeq))row.fatal=packDeath(r.deathEvent,true);
      }
    }
    netMqttAuthority({t:'combatBase',target:m?.target||r.id,n:m?.n,after,floor,groups,more,row,scoreSeq:net.scoreSeq},to);
  }
  function shadow(tx,id,life) {
    const base=seat(id,life);
    if(!base || base.queued)return null;
    let r=tx.seats.get(base);
    if(!r){r={...base};tx.seats.set(base,r);}
    if(r.life===life)return r;
    if(r.retired || life<r.life || !tx.held && (r.hp>0 || life!==r.life+1))return null;
    // The previous life ended in this same replay, or its entire history
    // has expired. Never import the new life's pre-hit HP from the sender.
    r.life=life;r.hp=netMaxHp(r);r.armor=BC.api.rules?.stats(r)?.spawnArmor ?? 0;
    r.wounds=r.burnDue=0;r.woundAt=undefined;r.deathEvent=null;r.down=undefined;r.gear=null;
    return r;
  }
  function backfill(tx,r,rows) {
    for(const row of rows) {
      if(!Array.isArray(row) || row.length!==6)return false;
      const [id,weapon,head,source,a,path]=row;
      if(!netValidId(id) || id===r.id || !damageValid(a,weapon,head,source,id,true,r.id) ||
          a.length>18 || !Array.isArray(path))return false;
      if(a[0]<=(r.wounds||0))continue;
      const base=seat(id,path[0]),k=tx.seats.get(base)||base;
      if(!k || k.queued || !continuous(r,a) || NET_TEAM_MODES.has(net.matchMode) && k.team===r.team ||
          !linked(r,k,weapon,source,a,path,tx.sources,head))return false;
      const used=exoAbsorbed(a[2],a[3],weapon,!!(a[4]&1));
      const hp=a[1]-(a[3]-used);
      if(hp<=0)return false; // only the ordered fatal receipt can commit zero
      r.hp=hp;r.armor=a[2]-used;r.wounds=a[0];r.woundAt=a[5];r.woundHp=hp;
      tx.hits.push([r.id,r.life,row]);
    }
    return true;
  }
  function stage(tx,g) {
    if(!Array.isArray(g) || g.length!==4 || !netValidId(g[0]) || !positive(g[1]) || !Array.isArray(g[2]) ||
        (tx.count+=g[2].length)>maxHits)return false;
    const [id,life,hits,death]=g,e=unpackDeath(death);
    if(death!==null && (!e || e.id!==id || e.life!==life || e.scoreSeq!==tx.seq+1))return false;
    const v=shadow(tx,id,life);
    if(!v || !backfill(tx,v,hits))return false;
    if(!e)return true;
    const k=e.byId?shadow(tx,e.byId,e.byLife):null;
    if(!validDeath(e,true) || !transition(e,v,k,tx.seq,tx.scores,tx.held) ||
        e.byId && (!continuous(v,e.proof) || !linked(v,k,e.weapon,e.source,e.proof,e.path,tx.sources)))return false;
    v.hp=v.armor=0;v.wounds=e.proof[0];v.deaths=e.deaths;v.down=e.scoreSeq;v.deathEvent=e;
    v.sid=Math.max(v.sid||0,e.sid);
    if(k)k.kills=e.killerKills;
    tx.seq=e.scoreSeq;tx.scores=e.scores;tx.deaths.push({e,v,k});
    return true;
  }
  function fatalSeat(p,e,seq,mode) {
    if(!e || e.id!==p.id || e.life!==p.life || e.scoreSeq!==p.down || e.scoreSeq>seq || e.deaths!==p.deaths ||
       e.proof?.[0]!==p.wounds || !validDeath(e,mode))return false;
    const priorDeath=history.find(d=>d.scoreSeq===e.scoreSeq);
    if(priorDeath && (priorDeath.id!==e.id || priorDeath.life!==e.life || priorDeath.source!==e.source))return false;
    if(!e.byId)return true;
    const s=sources.get(e.source);
    return pathValid(e.path,e.byId,e.weapon,e.source,e.proof) && (!s || s.owner===e.byId &&
      s.weapon===e.weapon && s.flags===e.proof[4] && equalPath(s.path,e.path));
  }
  function stageRow(tx,p) {
    if(!shape(p) || p.kills+p.deaths>tx.seq || !net.authPlayers.has(p.id) && p.life<nextLife(p.id))return false;
    const base=net.authPlayers.get(p.id),old=tx.seats.get(base)||base;
    let before=old;
    if(!p.hp) {
      const known=old?.life===p.life && old.deathEvent?.scoreSeq===p.down && old.deathEvent;
      const e=known || unpackDeath(p.fatal);
      if(!known && (old && !(rollback && pendingSeats.has(p.id)) || !fatalSeat(p,e,tx.seq,'baseline')))return false;
      if(!e || e.scoreSeq>tx.seq || e.proof[0]!==p.wounds || e.deaths!==p.deaths && !tx.held)return false;
      before=known?old:{...p,deathEvent:e};
      tx.fatal=e;
    }
    delete p.fatal;
    if(!state(p,'replay',before,tx.held) || !pendingSeats.has(p.id) && !netAcceptPose(p,true))return false;
    return true;
  }
  function commit(tx,p) {
    // Nothing above this point mutates a live seat, source mask or score.
    unresolved=tx.held;
    if(tx.floor>net.scoreSeq) {
      // The host no longer retains this prefix. Never import its points.
      notifyDispute();
      net.scoreSeq=tx.floor;
    }
    for(const [id,s] of tx.sources)store(id,s);
    for(const [id,life,[owner,weapon,head,source,a,path]] of tx.hits)record({id,life},{id:owner},weapon,head,source,a,path);
    for(const {e,v,k} of tx.deaths) {
      const past=v.retired || v.life>e.life || p?.id===e.id && p.life>e.life;
      handleNet(e,net.hostId,false,{past,departed:k?.retired});
    }
    for(const [r,v] of tx.seats) {
      if(r.retired){Object.assign(r,v);continue;}
      if(r.life<v.life && v.hp>0 && p?.id!==r.id) {
        // An intermediate page crossed a respawn. Keep its verified cursor
        // for the next page without inventing a spawn pose or replaying UI.
        retire(r.id,false);
        Object.assign(r,{life:v.life,kills:v.kills,deaths:v.deaths,hp:v.hp,armor:v.armor,wounds:v.wounds,
          woundAt:v.woundAt,woundHp:v.woundHp,burnDue:v.burnDue,trigger:null,deathEvent:null,
          deathReported:false,deathAt:-Infinity,down:undefined,gear:null,bag:null});
        request(r.id);continue;
      }
      if(r.life!==v.life || !v.hp || r.wounds===v.wounds)continue;
      r.hp=v.hp;r.wounds=v.wounds;r.burnDue=v.burnDue;r.woundAt=v.woundAt;r.woundHp=v.woundHp;
      r.healDelay=6000;r.roleAt=performance.now();
      exoArmor(r,v.armor);
      if(r.id===net.id && alive && net.localLife===v.life){setHealth(v.hp);exoArmor(player,v.armor);lastDamageAt=r.roleAt;}
      else {const remote=net.players.get(r.id);if(remote){remote.hp=v.hp;exoArmor(remote,v.armor);}}
    }
    if(p) {
      const verified=tx.seats.get(net.authPlayers.get(p.id));
      beginSeat(p);
      netAcceptPose(p);
      netRememberState(p);
      if(verified && verified.life===p.life && verified.hp>0 && verified.woundAt!==undefined) {
        const r=net.authPlayers.get(p.id);
        r.woundAt=verified.woundAt;r.woundHp=verified.woundHp;r.burnDue=verified.burnDue;
      }
      if(tx.fatal){
        const r=net.authPlayers.get(p.id);
        r.deathReported=true;r.deathEvent=tx.fatal;
        if(!Number.isFinite(r.deathAt))r.deathAt=performance.now();
      }
      if(p.id===net.id)netApplyOwnState(p);else addRemote(p);
    }
    finishEnd();
  }
  function transaction(floor) {
    return {floor,seq:floor,held:unresolved+floor-net.scoreSeq,scores:net.matchScores,
      seats:new Map(),sources:new Map(),count:0,hits:[],deaths:[]};
  }
  function recover(m) {
    const p=m.row,asked=m.n!==undefined;
    if(!guest() || !count(m.scoreSeq) || !count(m.after) || !count(m.floor) || m.floor>m.scoreSeq ||
       !Array.isArray(m.groups) || m.groups.length>pageSize || typeof m.more!=='boolean' ||
       p && (p.id!==m.target || m.more) || (asked ? !waiting || m.n!==waiting.n || m.target!==waiting.id ||
       m.after!==waiting.after : m.target!==net.id || p?.hp!==0 || m.more || m.groups.length))return;
    if(m.after!==net.scoreSeq || m.scoreSeq<net.scoreSeq){if(!asked)request(net.id);return;}
    // An expired prefix advances only the transport cursor. It never creates
    // deaths or imports unverified points from a later scoreboard.
    const floor=Math.max(net.scoreSeq,m.floor);
    const tx=transaction(floor);
    for(const g of m.groups) {
      if(!stage(tx,g)) {
        if(asked && g===m.groups[0] && floor<m.scoreSeq)dispute(g,floor);
        return;
      }
      if(!g[3] && (g!==m.groups.at(-1) || !m.more && g[0]!==m.target))return;
    }
    if(tx.seq>m.scoreSeq || (m.more ? tx.seq===net.scoreSeq && !tx.hits.length : tx.seq!==m.scoreSeq) ||
       p && !stageRow(tx,p) || !p && !m.more && net.authPlayers.has(m.target))return;
    const ticket=waiting;
    commit(tx,p);
    if(asked && waiting===ticket){
      const q=ticket.q;
      waiting=null;
      if(m.more){q.tries=q.due=0;}
      else missing.delete(m.target);
    }
  }
  function finishEnd() {
    if(pendingEnd && !net.configPending && winner(pendingEnd,false)) {
      const result=pendingEnd;pendingEnd=null;matchEndReceive(result);
    }
  }
  function resultMatches(m,scores,seats) {
    const def=MODES_BY_ID[net.matchMode];
    if(!def || m?.t!=='matchEnd')return false;
    if(def.teams) {
      if(!team(m.team) || !(scores[m.team]>=def.scoreToWin))return false;
    } else {
      const r=netValidId(m.winnerId) && seats.get(m.winnerId);
      if(m.team || !r || r.queued || !(r.kills>=def.scoreToWin))return false;
      m.name=r.name;
    }
    m.scores={...scores};
    return true;
  }
  function winner(m,ask=true) {
    if(!guest())return true;
    if(net.configPending){if(ask)pendingEnd=m;return false;}
    if(resultMatches(m,net.matchScores,net.authPlayers))return true;
    if(ask){pendingEnd=m;request(net.id);}
    return false;
  }
  // A second device can fill a hole, never originate a death. Pin the host's
  // exact fatal receipt; a different source or amount is not a replacement.
  // No new channels, timers, broadcasts or waits in the normal fire path.
  function dispute(g,floor) {
    if(!Array.isArray(g) || g.length!==4 || !Array.isArray(g[2]) || g[2].length>maxHits)return;
    const e=unpackDeath(g[3]);
    if(!e || e.scoreSeq!==floor+1 || e.id!==g[0] || e.life!==g[1] || !netValidId(e.id) ||
       !positive(e.life) || !netToken(e.source) || !Array.isArray(e.proof) || !count(e.proof[0]))return;
    const at=performance.now();
    if(!review || review.seq!==e.scoreSeq || review.id!==e.id || review.life!==e.life || review.source!==e.source) {
      review={seq:e.scoreSeq,id:e.id,life:e.life,source:e.source,first:at,attempts:0,asked:new Set()};
    }
    const d=review;
    if(d.request===waiting.n)return;
    d.attempts++;d.request=waiting.n;d.group=g;d.floor=floor;d.asked.clear();
    // Leave the cursor at the last verified kill while the receipt is available.
    // retry() backs off; normal movement, shooting and nonlethal hits continue.
    if(d.attempts>=3 && at-d.first>=2200) {
      notifyDispute();
      return;
    }
    if(conflicts.has(e.source))return;
    const v=seat(e.id,e.life),start=v?.life===e.life?v.wounds||0:0;
    const text='sq:'+JSON.stringify([roomEpochTag(),net.generation,d.request,d.seq,e.id,e.life,e.source,start]);
    function ask(id) {
      if(id===net.hostId || id===net.id || d.asked.has(id) || !roomNet.control?.members.has(id))return;
      const l=roomNet.control.voting?.channel(id)||roomNet.standby.get(id);
      if(l && !l.virtual && roomStandbySend(l,text))d.asked.add(id);
    }
    if(e.byId)ask(e.byId);
    for(const id of roomNet.control?.members||[]) {
      if(d.asked.size>=2)break;
      if(id!==e.id)ask(id);
    }
  }
  function consult(link,text) {
    if(!guest() || !net.authorityReady || link.id===net.hostId || !roomNet.control?.members.has(link.id) ||
       roomNet.control.paused || text.length>8192)return;
    const query=text.startsWith('sq:'),at=performance.now();
    if(query ? text.length>384 || at-(link.consultAt??-Infinity)<1000 : !review?.asked.has(link.id))return;
    let a;try{a=JSON.parse(text.slice(3));}catch{return;}
    if(!Array.isArray(a) || a.length!==(query?8:10) || a[0]!==roomEpochTag() || a[1]!==net.generation ||
        !positive(a[2]) || !positive(a[3]) || !netValidId(a[4]) || !positive(a[5]) || !netToken(a[6]) || !count(a[7]))return;
    if(query) {
      link.consultAt=at;
      const e=history.find(d=>d.scoreSeq===a[3]);
      if(!e || e.id!==a[4] || e.life!==a[5] || e.source!==a[6])return;
      const hits=recent(e.id,e.life,a[7],e.proof[0]-(e.byId?1:0));
      const s=e.input;
      a.push(hits,s?[s.life,s.x,s.y,s.z,s.a,s.b,s.mix]:null);
      const answer='sa:'+JSON.stringify(a);
      if(answer.length<=8192)roomStandbySend(link,answer);
      return;
    }
    const d=review;
    if(!waiting || d.request!==waiting.n || net.scoreSeq!==waiting.after || a[2]!==d.request ||
        a[3]!==d.seq || a[4]!==d.id || a[5]!==d.life || a[6]!==d.source || !Array.isArray(a[8]) || a[8].length>maxHits)return;
    d.asked.delete(link.id);
    const e=unpackDeath(d.group[3]),s=a[9],proof=e.proof;
    if(s && (link.id!==e.byId || !Array.isArray(s) || s.length!==7 || !s.every(Number.isFinite) ||
       proof.length!==28 || s[0]!==e.byLife || Math.hypot(s[1]-proof[23],s[2]-proof[24],s[3]-proof[25])>.0021 ||
       s[4]!==proof[20] || s[5]!==proof[21] || s[6]!==proof[22]))return;
    const merged=new Map();
    for(const h of d.group[2]) {
      if(!Array.isArray(h) || !positive(h[4]?.[0]) || merged.has(h[4][0]))return;
      merged.set(h[4][0],h);
    }
    for(const h of a[8]) {
      if(!Array.isArray(h) || h.length!==6 || !positive(h[4]?.[0]) || h[4][0]>proof[0]-(e.byId?1:0))return;
      if(merged.has(h[4][0]))continue;
      // The local ordered lane must have independently observed this cause.
      const seen=sources.get(h[3]);
      if(!seen || seen.owner!==h[0] || seen.weapon!==h[1] || !Array.isArray(h[5]) || !equalPath(h[5],seen.path))return;
      merged.set(h[4][0],h);
    }
    if(merged.size===d.group[2].length)return;
    const tx=transaction(d.floor),hits=[...merged.values()].sort((x,y)=>x[4][0]-y[4][0]);
    if(!stage(tx,[d.id,d.life,hits,d.group[3]]))return;
    commit(tx,null);
    if(waiting){waiting.q.tries=waiting.q.due=0;waiting=null;}
  }
  // Compare a compact receipt with a different device on an existing parked
  // channel. A disagreement can request evidence; it cannot award a kill,
  // modify a vote, reverse a death, or create a new channel or timer.
  function pulse(link) {
    const e=history.at(-1);
    if(!guest() || !e || roomNet.control?.paused || link.checkedKill===e.killId)return 'sp';
    link.checkedKill=e.killId;
    if(lastPulse.id!==e.killId)lastPulse={id:e.killId,text:'sp:'+JSON.stringify([roomEpochTag(),net.generation,
      e.scoreSeq,e.id,e.life,e.byId,e.weapon,e.source,e.proof[0],e.proof[3],e.scores.red,e.scores.blue])};
    return lastPulse.text;
  }
  function compare(link,data) {
    if(!guest() || !roomNet.control?.members.has(link.id) || link.id===net.hostId || roomNet.control.paused)return;
    let a;try{a=JSON.parse(data.slice(3))}catch{return}
    if(!Array.isArray(a) || a.length!==12 || a[0]!==roomEpochTag() || a[1]!==net.generation ||
        !positive(a[2]) || !netValidId(a[3]) || !netToken(a[7]))return;
    const e=history.find(d=>d.scoreSeq===a[2]);
    if (!e && a[2]<=net.scoreSeq)return;
    if(e && e.id===a[3] && e.life===a[4] && e.byId===a[5] && e.weapon===a[6] && e.source===a[7] &&
       e.proof[0]===a[8] && e.proof[3]===a[9] && e.scores.red===a[10] && e.scores.blue===a[11])return;
    if(performance.now()-(link.reviewAt??-Infinity)<3000)return;
    link.reviewAt=performance.now();
    // Replaying after our current cursor cannot replace an already seen kill.
    if(e)notifyDispute();
    else request(a[3]);
  }
  return {page,reset,rebase,keepEvidence,roster,beginSeat,nextLife,retire,record,retry,fired,killId,damageProof,crushProof,trace,contact,decorate,packDeath,unpackDeath,
    remember,archive,restore,restoreSeat,scoreAllowed,accept,state,request,reply,recover,resultMatches,winner,finishEnd,pulse,compare,consult};
})();
