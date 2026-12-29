/* Direct host selection. Only the current authority can schedule measurements
   or commit a move. Trial links carry small echo messages, never game traffic.
   A stalled joiner can participate before it has a working link to the host. */
'use strict';

const roomPaths = {
  plan: null, waiting: new Map(), requestAt: 0, nextAt: 0, stableAt: 0,
  roster: '', measured: '', offset: 0, announce: '', announceUntil: 0, last: '', retestAt: 0
};
const ROOM_PATH_WINDOW = 6500;
let roomFrameCost = 0;
BC.on?.('lateFrame', (dt, now, elapsed) => {
  if (!net.online || net.mode !== 'mqtt' || !(elapsed > 0)) return;
  const ms = Math.min(120, elapsed * 1000);
  roomFrameCost += (ms - roomFrameCost) * (roomFrameCost ? .04 : 1);
}, 1050);

function roomPathCapacity() {
  let upload = 0, loss = 0, jitter = 0, backlog = 0;
  const at=performance.now();
  for (const link of roomNet.links.values()) {
    if (!link.open) continue;
    // Outgoing capacity is not exposed on every browser. Never interpret
    // measured traffic volume as a bandwidth ceiling.
    upload = Math.max(upload, link.uploadBps || 0);
    if (at-link.lossAt<2500) loss = Math.max(loss, link.loss || 0);
    jitter = Math.max(jitter, link.jitter || 0);
    backlog = Math.max(backlog, roomLinkBacklog(link));
  }
  return { upload, loss, jitter: Math.round(jitter), backlog, frame: Math.round(roomFrameCost),
    hidden: !!document.hidden };
}

function roomLinkBacklog(link) {
  return (link.pendingBytes||0)+(link.dc?.bufferedAmount||0)+(link.fast?.bufferedAmount||0);
}

// Route problems affecting one receiver belong to that receiver. A helper
// and its downstream seats do not count as independent congested uplinks.
function roomHostPressure(now,frame) {
  let active=0, impaired=0;
  for (const link of roomNet.links.values()) {
    if (!link.open || link.virtual || netIsQueued(link.id) || !net.authPlayers.has(link.id)) continue;
    active++;
    if (roomLinkBacklog(link)>48000 ||
        (link.sustainedLoss && link.loss>.12 && now-link.lossAt<2500)) impaired++;
  }
  return frame>36 || (impaired>=2 && impaired*2>active);
}

function roomPathPenalty(q, members) {
  if (!q) return 0;
  const bounded = (v, max) => Number.isFinite(v) ? Math.max(0, Math.min(v, max)) : 0;
  const actors = Math.min(NET_MAX_PEERS, Math.max(members + 1,
    (net.authPlayers?.size || 0) - (net.joinQueue?.length || 0)));
  const demand = members * (26 + 32 * actors) * (roomNet.stream ? 1000/roomNet.stream.interval : 30) * 8;
  const capacity = bounded(q.upload, 1e9);
  return (q.hidden ? 500 : 0) + (capacity ? Math.max(0, 1 - capacity / demand) * 160 : 0) +
    bounded(q.loss, 1) * 300 + bounded(q.jitter, 120) * .7 +
    Math.max(0, bounded(q.frame, 120) - 22) * 1.5 + bounded(q.backlog, 65536) / 1024;
}

// Retain only the measured star of the best successor. Parked channels
// carry no game packets and never forward another peer's data.
function roomStandbyClear() {
  for (const link of [...roomNet.standby.values()]) roomLinkClose(link);
  roomNet.standbyHost = '';
}

function roomStandbyPark(id) {
  const plan = roomPaths.plan;
  if (!id || !plan?.hubs.includes(id) || !net.authPlayers.has(id)) return;
  roomStandbyClear();
  roomNet.standbyHost = id;
  const now = performance.now();
  for (const link of [...roomNet.trials.values()]) {
    // Retain exactly the star centred on the standby host: it keeps a link to
    // every player, and every other player keeps its direct link to it.
    if ((net.id !== id && link.id !== id) || !net.authPlayers.has(link.id) || !roomPathUsable(link)) continue;
    roomNet.trials.delete(link.id);
    link.parked = true;
    link.parkTxAt = 0;
    link.parkFails = 0;
    link.rxAt = now;
    clearTimeout(link.candRepeat);
    roomNet.standby.set(link.id, link);
  }
}

function roomStandbyFollow(m) {
  if (!net.online || m.from !== roomNet.standbyHost || m.from === net.hostId ||
      m.realm !== roomEpochTag() || !Number.isSafeInteger(m.term) || m.term <= net.hostTerm) return false;
  const link = roomNet.standby.get(m.from);
  if (!roomStandbyUsable(link)) return false;
  if (roomNet.role === 'reconnecting') { roomPathFollow(m.from); return true; }
  if (roomNet.role !== 'player') return false;
  // A phone can still think the old host link is open for a moment after the
  // standby host has already promoted itself. Switching while that link is
  // silent is safe: only a higher host term from our elected standby qualifies.
  const active = roomNet.links.get(roomNet.hostId);
  if (active && active.open && performance.now() - (active.rxAt || 0) < ROOM_STANDBY_HOST_QUIET_MS) return false;
  roomPathFollow(m.from);
  return true;
}

function roomPathFinish() {
  for (const timer of roomPaths.plan?.dialTimers || []) clearTimeout(timer);
  roomPaths.plan = null;
  for (const link of [...roomNet.trials.values()]) roomLinkClose(link);
}

function roomPathReset() {
  roomPathFinish();
  roomPaths.waiting.clear();
  roomPaths.offset = 0;
  roomPaths.requestAt = roomPaths.nextAt = roomPaths.stableAt = roomPaths.announceUntil = 0;
  roomPaths.retestAt = 0;
  roomPaths.roster = roomPaths.measured = roomPaths.announce = roomPaths.last = '';
}

function roomPathSend(id, action, fields = {}) {
  const text = JSON.stringify({ t: 'roomPath', action, ticket: roomPaths.plan?.ticket,
    hostTerm:roomNet.control?.voting?net.hostTerm:undefined,...fields });
  return roomLinkSend(roomNet.links.get(id), text, false);
}

function roomPathAllowed(id, ticket, incoming = false) {
  const plan = roomPaths.plan;
  return !!(plan && !plan.members && plan.ticket === ticket && plan.peers.includes(id) && id !== net.id &&
    (plan.hubs.includes(id) || plan.hubs.includes(net.id)) && (!incoming || id < net.id));
}

function roomPathMeasure(link) {
  const ticket = roomPaths.plan.ticket;
  link.samples = [];
  link.sentAt = [];
  link.echoed = 0;
  for (let i = 0; i < 3; i++) {
    setTimeout(() => {
      if (!link.open || roomPaths.plan?.ticket !== ticket || !roomCurrent(link)) return;
      link.sentAt[i] = performance.now();
      if (link.trial) roomLinkSend(link, 'q' + i, false);
      else roomPathSend(link.id, 'echo', { i });
    }, 40 + i * 140);
  }
}

function roomPathEcho(link, data) {
  if (!link.open || typeof data !== 'string' || !/^[qr][012]$/.test(data)) return;
  const i = +data[1];
  if (data[0] === 'q') {
    if (link.echoed & (1 << i)) return;
    link.echoed |= 1 << i;
    roomLinkSend(link, 'r' + i, false);
    return;
  }
  if (!Number.isFinite(link.sentAt?.[i])) return;
  link.samples.push(Math.round(performance.now() - link.sentAt[i]));
  link.sentAt[i] = null;
  if (link.samples.length !== 3) return;
  const ms = link.samples.sort((a, b) => a - b)[1];
  if (link.trial && roomNet.role === 'player') {
    link.rtt = ms;
    roomPathSend(net.hostId, 'sample', { peer: link.id, ms, playing: !!BC.flags.hasPlayed });
  } else if (!link.trial && roomNet.role === 'host') roomPaths.plan?.baseline?.set(link.id, ms);
}

function roomPathAccept(msg) {
  if (!netToken(msg.ticket) || !Array.isArray(msg.peers) || !Array.isArray(msg.hubs) ||
      msg.peers.length >= NET_MAX_PEERS || msg.hubs.length > 8 || !msg.peers.includes(net.id) ||
      msg.peers.some(id => !netValidId(id) || netIsBotId(id) || id === roomNet.hostId) ||
      msg.hubs.some(id => !msg.peers.includes(id))) return;
  if (roomPaths.plan?.ticket === msg.ticket) return;
  roomPathFinish();
  const next = roomPaths.plan = { ticket: msg.ticket, peers: msg.peers, hubs: msg.hubs,
    start: performance.now(), dialTimers: [] };
  // Exactly one offerer per edge, independent of the order invitations arrive.
  for (const id of msg.peers) {
    if (net.id >= id || !roomPathAllowed(id, msg.ticket)) continue;
    if (msg.peers.length <= 3) roomConnect(id, msg.ticket);
    else {
      const delay = next.dialTimers.length * 55 + msg.peers.indexOf(net.id) * 13;
      next.dialTimers.push(setTimeout(() => {
        if (roomPaths.plan === next) roomConnect(id, msg.ticket);
      }, delay));
    }
  }
}

function roomPathSignal(m) {
  if (roomIndividualRouting()) return;
  if (m.k === 'needPath') {
    const link = roomNet.links.get(m.from);
    if (roomNet.role !== 'host' || !link || link.open || link.call !== m.call ||
        !link.answerSdp || netIsBotId(m.from)) return;
    roomPaths.waiting.set(m.from, performance.now());
  } else if (m.k === 'pathPlan' && m.from === roomNet.hostId &&
      (roomNet.role === 'finding' || roomNet.role === 'reconnecting') &&
      roomNet.links.get(m.from)?.call === m.call && roomNet.dialAt) {
    roomPathAccept(m);
  }
}

function roomPathInvite(plan) {
  for (const to of plan.waiting) {
    const link = roomNet.links.get(to);
    if (!link || link.open) continue;
    roomSignal({ k: 'pathPlan', v: ROOM_PROTOCOL, to, call: link.call, ticket: plan.ticket,
      peers: plan.peers, hubs: plan.hubs });
  }
}

function roomPathStart(members, waiting, now, rescue = false) {
  // Limit simultaneous checks in managed rooms, where individual players
  // also probe their own alternate routes.
  const peers = [...members, ...waiting];
  const eligible = members.filter(id => waiting.length || !netIsQueued(id))
    .sort((a, b) => Number(netIsQueued(a)) - Number(netIsQueued(b)) || roomPathRtt(a) - roomPathRtt(b));
  const offset = waiting.length && peers.length > 8 ? roomPaths.offset : 0;
  const hubs = eligible.slice(offset).concat(eligible.slice(0, offset)).slice(0,
    rescue || roomIndividualRouting() || peers.length>8 ? 3 : 8);
  if (!hubs.length || peers.length >= NET_MAX_PEERS) return;
  if (waiting.length) roomPaths.offset = (offset + hubs.length) % eligible.length;
  const ticket = mqttNewEpoch();
  const plan = roomPaths.plan = { ticket, members, waiting, peers, hubs, start: now, reports: new Map(), baseline: new Map(), capacity: new Map(),
    generation: net.generation, epoch: net.epoch, inviteAt: now, rescue };
  if (rescue) roomPaths.retestAt = now + 30000;
  roomPaths.last = '正在比较 ' + (peers.length + 1) + ' 台设备的直连质量';
  roomPathInvite(plan);
  for (const id of members) {
    roomPathSend(id, 'test', { peers, hubs, epoch: net.epoch, generation: net.generation });
    roomPathMeasure(roomNet.links.get(id));
  }
}

function roomPathRtt(id) {
  const link = roomNet.links.get(id);
  return Math.round(roomPaths.plan?.baseline?.get(id) ?? link?.rtt ?? link?.iceRtt ?? 250);
}

// Never strand an existing member. A second unreachable visitor must not
// prevent the first one joining: maximize new seats before comparing RTT.
function roomPathRanking(plan) {
  const result = [];
  for (const id of plan.hubs) {
    const row = plan.reports.get(id);
    if (!row || plan.members.some(other => other !== id &&
        (!row.has(other) || !plan.reports.get(other)?.has(id)))) continue;
    const reachable = plan.waiting.filter(peer => row.has(peer));
    if (plan.waiting.length && !reachable.length) continue;
    const delays = [roomPathRtt(id), ...row.values()];
    const mean = delays.reduce((a, b) => a + b, 0) / delays.length;
    const score = mean + roomPathPenalty(plan.capacity?.get(id), plan.members.length + reachable.length);
    result.push({ id, reachable, mean, score, worst: Math.max(...delays) });
  }
  return result.sort((a, b) => b.reachable.length - a.reachable.length ||
    a.score - b.score || a.worst - b.worst || a.id.localeCompare(b.id));
}

function roomPathStopRound(plan, note, standby) {
  for (const id of plan.members) roomPathSend(id, 'stop', { standby });
  roomPaths.last = note;
  roomPaths.nextAt = performance.now() + (plan.waiting.length ? 4500 : 1500);
  roomPathFinish();
}

// The same number of edits can describe different terrain. Late joiners
// may receive the cells in a different order from the current host.
function roomPathTerrain() {
  let stamp = 0;
  for (const [cell, edit] of net.editHistory) stamp ^= BC.hashSeed(cell + ':' + edit.b + ':' + edit.sid);
  return stamp;
}

// A poor single link must not move an entire match. Use fresh, consecutive
// game pongs (not the smoothed HUD reading) and ignore spectators.
function roomPathDegraded(members, now) {
  let active = 0, slow = 0;
  for (const id of members) {
    if (netIsQueued(id)) continue;
    active++;
    const link = roomNet.links.get(id);
    if (link?.open && link.slowCount >= 4 && now - link.slowAt >= 2700 && now - link.pongAt < 2400) slow++;
  }
  return slow >= 2 && slow * 2 >= active;
}

function roomPathRescueOK(plan, candidate, now) {
  if (!candidate || plan.baseline.size !== plan.members.length || !roomPathDegraded(plan.members, now) ||
      plan.capacity.get(candidate.id)?.hidden !== false || netIsQueued(candidate.id) ||
      roomNet.links.get(candidate.id)?.compactEvents === false) return false;
  let oldSum = 0, newSum = 0, oldWorst = 0, newWorst = 0, slow = 0, count = 0;
  for (const id of plan.members) {
    const before = plan.baseline.get(id);
    // The old center stays in the game over its existing link to the new
    // center. Verify both directions of every other edge.
    const after = id === candidate.id ? before : Math.max(plan.reports.get(candidate.id)?.get(id), plan.reports.get(id)?.get(candidate.id));
    if (!Number.isFinite(before) || !Number.isFinite(after) || after > Math.max(160, before + 60)) return false;
    if (netIsQueued(id)) continue;
    count++;
    if (before >= 200) slow++;
    oldSum += before;
    newSum += after;
    oldWorst = Math.max(oldWorst, before);
    newWorst = Math.max(newWorst, after);
  }
  return slow >= 2 && slow * 2 >= count && newWorst <= oldWorst + 30 &&
    newSum <= oldSum * .75 && oldSum - newSum >= count * 70 &&
    candidate.score + 40 < oldSum / count + roomPathPenalty(roomPathCapacity(), plan.members.length);
}

function roomPathChoose(plan, now) {
  const ranking = roomPathRanking(plan);
  const best = plan.rescue ? ranking.find(item => roomPathRescueOK(plan, item, now)) : ranking[0];
  // Wait for competing routes, not the slowest unreachable pair.
  if (now - plan.start < ROOM_PATH_WINDOW && (!best || best.reachable.length < plan.waiting.length ||
      ((ranking.length < plan.hubs.length || plan.baseline.size !== plan.members.length) && now - plan.start < 3500))) return;
  if (!best) {
    roomPathStopRound(plan, plan.rescue ? '未测到明显更快的网络中心，保留当前连接' : '暂时没有能直连所有人的设备');
    return;
  }
  net.successors = [best.id, ...ranking.filter(item => item !== best).map(item => item.id)];
  netMqttRoster();
  const current = plan.members.reduce((sum, id) => sum + roomPathRtt(id), 0) / plan.members.length +
    roomPathPenalty(roomPathCapacity(), plan.members.length);
  // Avoid churn on similar networks. Healthy matches only move in the lobby;
  // a verified path for a stranded player can also justify an in-match move.
  if (!plan.rescue && !plan.waiting.length && (BC.flags.hasPlayed || plan.playing || plan.baseline.size !== plan.members.length ||
      current < 65 || best.score + 20 >= current || best.score >= current * .8)) {
    roomPathStopRound(plan, '直连正常，已准备备用主机', best.id);
    return;
  }
  plan.next = best.id;
  plan.candidate = best;
  plan.prepareAt = now;
  roomPathSend(best.id, 'prepare', { keep: [...plan.members, ...best.reachable],
    edits: net.editHistory.size, terrain: roomPathTerrain(), generation: net.generation, epoch: net.epoch });
}

function roomPathUsable(link) {
  return link?.open && !link.virtual && link.dc?.readyState === 'open' && !link.repairAt &&
    !link.pending.length && link.dc.bufferedAmount < ROOM_MAX_BUFFER / 2;
}

function roomPathStable(plan) {
  return !netWorldBusy() && !net.configError && net.authorityReady && !BC.flags.matchOver &&
    net.generation === plan.generation && net.epoch === plan.epoch &&
    roomOpenLinks() === plan.members.length && plan.members.every(id => roomPathUsable(roomNet.links.get(id))) &&
    !plan.waiting.some(id => roomNet.links.get(id)?.open);
}

function roomPathCommit(plan) {
  if (!roomPathStable(plan) || mqtt.historyJobs.has(plan.next) ||
      (plan.rescue && !roomPathRescueOK(plan, plan.candidate, performance.now()))) {
    roomPathStopRound(plan, '房间状态有变化，稍后重新比较');
    return;
  }
  // Flush the final roster (including score, queue and item timers) ahead of
  // the grant on the same ordered channel as the map edits.
  if (roomNet.control?.managed) {
    if(!roomNet.control.propose(plan.next,'measured'))roomPathStopRound(plan,'保留当前连接',plan.next);
    return;
  }
  netMqttRoster(plan.next, true);
  if (!roomPathUsable(roomNet.links.get(plan.next)) || !roomPathSend(plan.next, 'lead')) {
    roomPathStopRound(plan, '主机暂忙，保留当前直连');
    return;
  }
  for (const id of plan.members) if (id !== plan.next) roomPathSend(id, 'follow', { next: plan.next });
  roomPathFollow(plan.next);
}

function roomPathAdopt(link) {
  if (roomNet.trials.get(link.id)===link) roomNet.trials.delete(link.id);
  if (roomNet.reserve.get(link.id)===link) roomNet.reserve.delete(link.id);
  if (link.parked) {
    roomNet.standby.delete(link.id);
    link.parked = false;
    link.resumed = true;
  }
  link.trial = undefined;
  link.rxAt = performance.now();
  roomNet.links.set(link.id, link);
  roomReadRoute(link);
}

function roomPathLead(plan) {
  for (const link of [...roomNet.trials.values()]) if (link.open && plan.keep.includes(link.id)) roomPathAdopt(link);
  roomPathReset();
  roomPaths.announce = plan.ticket;
  roomPaths.announceUntil = performance.now() + 15000;
  roomPaths.nextAt = performance.now() + 15000;
  roomPaths.retestAt = performance.now() + 60000;
  if (roomNet.quality) roomNet.quality.moves++;
  roomBecomeHost(true);
  for (const link of roomNet.links.values()) if (link.open) netHostLinkUp(link.id);
}

function roomPathTo(id) {
  const trial=roomNet.trials.get(id), spare=roomNet.reserve.get(id), standby=roomNet.standby.get(id);
  if(roomPathUsable(trial))return trial;
  if(roomPathUsable(spare) && performance.now()-spare.rxAt<=ROOM_STANDBY_SILENCE_MS)return spare;
  if(roomStandbyUsable(standby))return standby;
  return roomNet.links.get(id);
}

function roomPathFollow(id) {
  const link=roomPathTo(id);
  if (!link?.open) { roomYieldTo(id); return; }
  if (roomNet.quality) roomNet.quality.moves++;
  roomStopBeacon();
  mqttClearTimers();
  for (const old of [...roomNet.links.values()]) if (old !== link) roomLinkClose(old);
  if (link.trial) roomPathAdopt(link);
  roomStandbyClear();
  roomPathReset();
  roomNet.role = 'player';
  roomNet.hostId = id;
  roomNet.hostLeft = false;
  roomNet.failure = '';
  roomNet.beaconAt = performance.now();
  roomNet.dialAt = roomNet.attempts = roomNet.nextTryAt = 0;
  netSetAuthority(id, false);
  netPlayerLinkUp(id);
  // The new host's first config may have arrived while this was a trial link.
  roomPathSend(id, 'hello', {term:net.hostTerm});
  roomNotify('已切换网络中心');
}

function roomPathBeacon(m) {
  const plan = roomPaths.plan;
  if (!plan || m.handoff !== plan.ticket || !plan.hubs.includes(m.from) ||
      !['finding', 'reconnecting'].includes(roomNet.role) || !roomNet.trials.get(m.from)?.open) return false;
  roomPathFollow(m.from);
  return true;
}

function roomPathControl(from, msg) {
  const link = roomNet.links.get(from);
  if (!link?.open) return;
  const plan = roomPaths.plan;
  if (roomNet.role === 'host') {
    // The new host may have sent its match packet before a parked channel
    // was adopted. Repeat only on the current grant, at a bounded rate.
    if (msg.action==='hello' && roomNet.control?.managed) {
      if (msg.term===roomNet.control.term && net.authorityReady && net.hostId===net.id &&
          performance.now()-(link.helloAt??-Infinity)>=800) {
        link.helloAt=performance.now();
        netHostLinkUp(from,true);
      }
      return;
    }
    if (msg.action === 'hello' && (link.resumed || roomPaths.announceUntil > performance.now()) && !link.welcomed) {
      link.welcomed = true;
      netHostLinkUp(from);
      return;
    }
    if (!plan || msg.ticket !== plan.ticket || !plan.members.includes(from)) return;
    if (msg.action === 'echoed' && [0, 1, 2].includes(msg.i)) {
      if (msg.playing) plan.playing = true;
      if (msg.capacity && typeof msg.capacity === 'object') plan.capacity.set(from, msg.capacity);
      roomPathEcho(link, 'r' + msg.i);
    } else if (msg.action === 'sample' && plan.peers.includes(msg.peer) && msg.peer !== from &&
        Number.isFinite(msg.ms) && msg.ms >= 0 && msg.ms < 5000) {
      if (msg.playing) plan.playing = true;
      if (!plan.reports.has(from)) plan.reports.set(from, new Map());
      plan.reports.get(from).set(msg.peer, msg.ms);
    } else if (msg.action === 'ready' && plan.next === from) roomPathCommit(plan);
    return;
  }
  if (roomNet.role !== 'player' || from !== net.hostId) return;
  if (msg.action === 'test') {
    if (msg.epoch === net.epoch && msg.generation === net.generation) roomPathAccept(msg);
    return;
  }
  if (!plan || msg.ticket !== plan.ticket) return;
  if (msg.action === 'echo' && [0, 1, 2].includes(msg.i)) {
    roomPathSend(from, 'echoed', { i: msg.i, playing: !!BC.flags.hasPlayed,
      capacity: msg.i === 0 ? roomPathCapacity() : undefined });
  } else if (msg.action === 'stop') {
    if (msg.standby) roomStandbyPark(msg.standby);
    roomPathFinish();
  } else if (msg.action === 'prepare') {
    if (netWorldBusy() || net.configError || msg.generation !== net.generation || msg.epoch !== net.epoch ||
        net.pendingEdits.size || net.editHistory.size !== msg.edits || roomPathTerrain() !== msg.terrain || !plan.hubs.includes(net.id) ||
        !net.botSettings || document.hidden || !net.authorityReady || !Array.isArray(msg.keep) ||
        msg.keep.length > plan.peers.length || msg.keep.some(id => !plan.peers.includes(id) ||
          (id !== net.id && !roomPathUsable(roomNet.trials.get(id))))) return;
    plan.keep = msg.keep;
    roomPathSend(from, 'ready');
  } else if (msg.action === 'lead' && plan.keep && !roomNet.control?.managed) roomPathLead(plan);
  else if (msg.action === 'follow' && !roomNet.control?.managed && plan.hubs.includes(msg.next) && msg.next !== net.id) roomPathFollow(msg.next);
}

function roomPathTick(now) {
  const plan = roomPaths.plan;
  const individual=roomIndividualRouting();
  if (roomNet.role !== 'host') {
    if (plan && now - plan.start > ROOM_PATH_WINDOW + 5000) roomPathFinish();
    const link = roomNet.links.get(roomNet.hostId);
    if (!individual && link && !link.open && roomNet.dialAt && now - roomNet.dialAt > 3500 && now >= roomPaths.requestAt) {
      roomPaths.requestAt = now + 1500;
      roomSignalLink(link, { k: 'needPath' });
    }
    return;
  }
  if (individual) roomPaths.waiting.clear();
  if (plan) {
    if (!roomPathStable(plan) || (plan.next && now - plan.prepareAt > 3000)) {
      roomPathStopRound(plan, '本次比较已取消，保留当前直连');
    } else if (!plan.next) {
      if (now - plan.inviteAt > 900) { plan.inviteAt = now; roomPathInvite(plan); }
      roomPathChoose(plan, now);
    }
    return;
  }
  if (!roomSignalReady() || !net.authorityReady || netWorldBusy() || now < roomPaths.nextAt || BC.flags.matchOver) return;
  const members = [];
  for (const link of roomNet.links.values()) {
    if (!link.open) continue;
    if (!roomPathUsable(link) || !net.authPlayers.has(link.id) || mqtt.historyJobs.has(link.id)) return;
    members.push(link.id);
  }
  if (!members.length) return;
  const waiting = [];
  for (const [id, at] of roomPaths.waiting) {
    if (now - at > 9000 || roomNet.links.get(id)?.open) roomPaths.waiting.delete(id);
    else if (roomNet.links.has(id)) waiting.push(id);
  }
  const key = members.sort().join(',');
  if (key !== roomPaths.roster) {
    roomPaths.roster = key;
    roomPaths.offset = 0;
    roomPaths.stableAt = now;
  }
  const rescue = !waiting.length && now >= roomPaths.retestAt && roomPathDegraded(members, now);
  if (roomNet.control?.voting && !rescue && !waiting.length) return;
  if (!waiting.length) {
    if (members.length < 2 || now - roomPaths.stableAt < 3500 || (!rescue && key === roomPaths.measured)) return;
    roomPaths.measured = key;
  }
  roomPathStart(members, waiting, now, rescue);
}
