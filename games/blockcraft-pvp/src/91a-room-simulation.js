/* WebRTC room simulation. Inputs are fixed 60 Hz steps; a datagram can carry
   several unacknowledged steps. One immutable 30 Hz world frame serves all
   recipients, the host's renderer, and the short history used for shot tests. */
'use strict';
const ROOM_STEP = 1 / 60, ROOM_HISTORY_MS = 500;
// A full recovery packet is still just 689 bytes. Keep movement replay
// independent of the much shorter history used to adjudicate actions.
const ROOM_INPUT_LIMIT = 96, ROOM_NORMAL_BURST = 36, ROOM_POSE_LIMIT = 36;
const ROOM_INPUT_GRACE_MS = 220, ROOM_VIEW_GAP_MS = 180, ROOM_IDLE_FRAME_MS = 120;
// Network byte order. Inputs carry generation, stream, first sequence and
// realm, then flags + two signed 16-bit angles + weapon for each fixed step.
// World frames carry generation, frame number, host time and realm. A row
// contains actor/life, rounded pose, then the movement acknowledgement.
const ROOM_INPUT_HEADER = 17, ROOM_INPUT_BYTES = 7, ROOM_FRAME_HEADER = 21, ROOM_ROW_BYTES = 32;
const roomFrames = [], roomWireNames = new Map();
let roomWireSerial = 0, roomDriveSerial = 0, roomFrameSerial = 0;
let roomPrediction = null, roomRequestAt = -Infinity;
let roomHostCarry = 0;
let roomClockOffset = Infinity, roomFrameJitter = 0, roomFrameRx = 0, roomPlayback = null;
let roomFrameSpacing = NET_SEND_MS;
let roomTagEpoch,roomTagTerm,roomTag;
let roomKeyframe = null, roomLastUnchanged = false;

function roomEpochTag() {
  const term=roomNet.control?.voting?net.hostTerm:0;
  if (roomTagEpoch !== net.epoch || roomTagTerm!==term) {
    let hash = 2166136261;
    for (let i = 0; i < net.epoch.length; i++) hash = Math.imul(hash ^ net.epoch.charCodeAt(i), 16777619);
    if(term)hash=Math.imul(hash^term,16777619);
    roomTagTerm=term;
    roomTagEpoch = net.epoch; roomTag = hash >>> 0;
  }
  return roomTag;
}

function roomResetTimeline() {
  roomNet.stream?.reset();
  roomFrames.length = 0;
  roomWireNames.clear();
  roomClockOffset = Infinity;
  roomFrameSpacing = NET_SEND_MS;
  roomFrameJitter = roomFrameRx = roomFrameSerial = 0;
  roomPlayback = roomPrediction = null;
  roomHostCarry = 0;
  player.roomAimAt = null;
  roomResetCorrection();
  roomKeyframe = null; roomLastUnchanged = false;
  roomRequestAt = -Infinity;
  for (const link of roomNet.links.values()) {
    link.baseAck = 0; link.sentFrames = []; link.slowKey = '';
    link.frameBase = null; link.baseCycle = link.frameCredit = 0;
    link.lastRows = null;
    link.worldAt = link.frameTop = link.frameMask = link.lastFrameAt = link.loss = 0;
    link.recentGame = null;
    link.resumeLife = link.restoredLife = undefined;
    link.awaitingMatch = false;
    link.expectWorldAt = link.lastGameEvent = 0;
    link.lossTop = link.lossSample = link.pace = 0;
    link.lossAt = -Infinity;
    link.sustainedLoss = false;
  }
  for (const r of net.authPlayers.values()) {
    delete r.wire; delete r.drive; delete r.slowKey; delete r.roomGun;
  }
  roomResetCover();
}

function roomWireNumber(r) {
  if (!r.wire) {
    do { roomWireSerial = roomWireSerial % 65535 + 1; } while (roomWireNames.has(roomWireSerial));
    r.wire = roomWireSerial;
  }
  roomWireNames.set(r.wire, r.id);
  return r.wire;
}

function roomAngle(rad) {
  return Math.round(Math.atan2(Math.sin(rad), Math.cos(rad)) * 32767 / Math.PI);
}
function roomRadians(angle) { return angle * (Math.PI / 32767); }

function roomInputFlags(c) {
  return (c.ix + 1) | ((c.iz + 1) << 2) | (+c.space << 4) | (+c.jump << 5) |
    (+c.crouch << 6) | (+c.sprint << 7) | (+c.autoJump << 8) | (+c.reset << 9) |
    (+c.aim << 10) | (+c.firing << 11) | (+c.slide << 12) | ((c.spin||0)<<13);
}

// The 10 equipment indexes fit in four bits. Reserve the upper nibble
// for stance edges. A tile consumes the always-on step bit as its low bit.
function roomRoleInput(action, bits, weapon) {
  if(!action)return {bits,weapon};
  if(action>ROLE_TILE) {
    const tile=action-ROLE_TILE-1;
    return {bits:(bits&~256)|((tile&1)<<8),weapon:weapon|((4+(tile>>1))<<4)};
  }
  return {bits,weapon:weapon|(action<<4)};
}
function roomCommand(bits, yaw, pitch, packed) {
  const weapon=packed&15, edge=packed>>4;
  const action=edge<4?edge:ROLE_TILE+1+(edge-4)*2+((bits>>8)&1);
  const w = WEAPONS[weapon];
  return { action, ix: (bits & 3) - 1, iz: ((bits >> 2) & 3) - 1, space: !!(bits & 16),
    jump: !!(bits & 32), crouch: !!(bits & 64), sprint: !!(bits & 128), autoJump: edge>=4||!!(bits & 256),
    reset: !!(bits & 512), aim: !!(bits & 1024), firing: !!(bits & 2048), slide: !!(bits & 4096),
    yaw: roomRadians(yaw), pitch: roomRadians(pitch), weapon,
    moveScale: w.infinite ? w.moveScale - (bits>>>13)*.2/7 : w.moveScale || 1 };
}

const ROOM_BODY_FIELDS = ['bodyHeight', 'onGround', 'crouching', 'sliding', 'swimming', 'sprinting', 'groundSpeed',...ROLE_BODY_FIELDS];
const ROOM_MOTION_FIELDS = Object.keys(playerNewMotion()).filter(k => k !== 'swim');

function roomMotionValues(body, m) {
  return [body.pos.x, body.pos.y, body.pos.z, body.vel.x, body.vel.y, body.vel.z,
    ...ROOM_BODY_FIELDS.map(k => +body[k] || 0), ...ROOM_MOTION_FIELDS.map(k => +m[k]), m.swim.cool, +m.swim.wet];
}

function roomMotionHash(body, m) {
  let hash = 2166136261;
  const mix = value => { hash = Math.imul(hash ^ Math.round((+value || 0) * 1000), 16777619); };
  mix(body.pos.x); mix(body.pos.y); mix(body.pos.z); mix(body.vel.x); mix(body.vel.y); mix(body.vel.z);
  for (const key of ROOM_BODY_FIELDS) mix(body[key]);
  for (const key of ROOM_MOTION_FIELDS) mix(m[key]);
  mix(m.swim.cool); mix(m.swim.wet);
  return hash >>> 0;
}

function roomStepBody(body, m, cmd, effects) {
  if (cmd.reset) {
    const cool = m.slideCooldown;
    Object.assign(m, playerNewMotion());
    m.slideCooldown = cool;
    body.vel.set(0, 0, 0);
    body.groundSpeed = 0;
    body.onGround = body.sprinting = body.sliding = body.swimming = false;
  }
  playerStepMotion(body, m, cmd, ROOM_STEP, effects, null);
  // Keep aim timing in the same history as the shooter's feet.
  if (!cmd.aim || body.sliding || body.form || cmd.reset) body.roomAimAt = null;
  else if (body.roomAimAt == null || body.roomAimWeapon !== WEAPONS[cmd.weapon].id) {
    body.roomAimAt = performance.now();
    body.roomAimWeapon = WEAPONS[cmd.weapon].id;
  }
}

function roomPredictInput(dt, input) {
  if (net.mode !== 'mqtt' || !net.online) return false;
  const host = net.id === net.hostId, p = host ? null : roomPrediction;
  if (!net.authorityReady || !host && (!p || p.life !== net.localLife || p.generation !== net.generation)) return true;
  let carry = Math.min(0.1, (host ? roomHostCarry : p.carry) + dt);
  input.firing = gun.firePose > 0 || gun.trigger;
  const yaw = roomAngle(input.yaw), pitch = roomAngle(input.pitch);
  while (carry + 1e-9 >= ROOM_STEP) {
    input.reset = !host && p.reset;
    input.jump = jumpQueued;
    if (p) p.reset = false;
    jumpQueued = false;
    const {bits,weapon}=roomRoleInput(input.action,roomInputFlags(input),input.weapon);
    input.action=roleQueued=0;
    input.slide = slideQueued = false;
    const cmd = roomCommand(bits, yaw, pitch, weapon);
    roomStepBody(player, playerMotion, cmd, true);
    carry -= ROOM_STEP;
    if (host) continue;
    const hash = roomMotionHash(player, playerMotion);
    // Grounded and completely settled: another identical tick changes
    // neither endpoint. Still run local collision detection for floor edits.
    const last = p.lastCommand;
    if (player.onGround && !cmd.ix && !cmd.iz && !cmd.jump && !cmd.reset && !cmd.action && player.vel.length() < 0.00001 &&
        last && last.hash === hash && last.bits === bits && last.yaw === yaw &&
        last.pitch === pitch && last.weapon === weapon) continue;
    p.lastCommand = { seq: ++p.seq, bits, yaw, pitch, weapon, hash };
    p.commands.push(p.lastCommand);
    if (p.commands.length > ROOM_INPUT_LIMIT) p.commands.shift();
  }
  if (host) {
    roomHostCarry = carry;
    if (player.pos.y < -8) respawn();
  } else p.carry = carry;
  return true;
}

function roomInputPacket(p, commands = p.commands) {
  if (!commands.length) return null;
  const same=(a,b)=>a.bits===b.bits && a.weapon===b.weapon && a.yaw===b.yaw && a.pitch===b.pitch;
  let runs=0;
  if(roomNet.control?.voting && commands.length>1) {
    runs=1;
    for(let i=1;i<commands.length;i++)if(!same(commands[i-1],commands[i]))runs++;
  }
  const packed=runs && runs*8<commands.length*ROOM_INPUT_BYTES;
  const buf = new ArrayBuffer(ROOM_INPUT_HEADER + (packed?runs*8:commands.length*ROOM_INPUT_BYTES));
  const v = new DataView(buf);
  v.setUint8(0, packed?7:1); v.setUint32(1, p.generation); v.setUint32(5, p.stream); v.setUint32(9, commands[0].seq);
  v.setUint32(13, roomEpochTag());
  let at = ROOM_INPUT_HEADER;
  for (let i=0;i<commands.length;i++) {
    const c=commands[i];
    if(packed) {
      const start=i;
      while(i+1<commands.length && same(c,commands[i+1]))i++;
      v.setUint8(at++,i-start+1);
    }
    v.setUint16(at, c.bits); v.setInt16(at + 2, c.yaw); v.setInt16(at + 4, c.pitch); v.setUint8(at + 6, c.weapon);
    at += ROOM_INPUT_BYTES;
  }
  return buf;
}

// Expansion is synchronous and the authority consumes the view immediately.
// Reuse one bounded buffer for all players; keep normal input validation.
const roomInputScratch=new Uint8Array(ROOM_INPUT_HEADER+ROOM_INPUT_BYTES*ROOM_INPUT_LIMIT);
function roomExpandInputs(data) {
  if((data.byteLength-ROOM_INPUT_HEADER)%8 || data.byteLength>ROOM_INPUT_HEADER+8*ROOM_INPUT_LIMIT)return;
  const bytes=new Uint8Array(data);
  roomInputScratch.set(bytes.subarray(0,ROOM_INPUT_HEADER));roomInputScratch[0]=1;
  let at=ROOM_INPUT_HEADER;
  for(let i=ROOM_INPUT_HEADER;i<bytes.length;i+=8){
    const n=bytes[i];
    if(!n || at+n*ROOM_INPUT_BYTES>roomInputScratch.length)return;
    const row=bytes.subarray(i+1,i+8);
    for(let j=0;j<n;j++){roomInputScratch.set(row,at);at+=ROOM_INPUT_BYTES}
  }
  return new DataView(roomInputScratch.buffer,0,at);
}

function roomSendInputs(now) {
  const link = roomNet.links.get(net.hostId);
  roomNet.stream?.feedback(link,now);
  if (!net.authorityReady || netWorldBusy() || !net.localLife || !alive || netIsQueued()) return;
  const p = roomPrediction;
  if (!p || p.life !== net.localLife || p.generation !== net.generation) {
    if (now - roomRequestAt >= 250) {
      roomRequestAt = now;
      roomSend({ t: 'moveSync', epoch: net.epoch, generation: net.generation, life: net.localLife });
    }
    return;
  }
  // Start, stop, jump and direction changes go out on the first simulated
  // step. Steady movement and retries still share the normal 30 Hz budget.
  const last = p.commands[p.commands.length - 1];
  const interval = link?.targetHz===60 && !(link.fast?.bufferedAmount>2048) ? 16 : NET_SEND_MS;
  if (!last || (last.bits === p.sentBits && last.weapon===p.sentWeapon &&
      (last.weapon<16||last.seq===p.sentEdge) && now - p.sentAt < interval)) return;
  if (roomLinkSend(link, roomInputPacket(p), true)) {
    roomNet.stream?.input(link,last,now);
    p.sentAt = now;
    p.sentBits = last.bits;
    p.sentWeapon = last.weapon;
    p.sentEdge = last.seq;
  }
}

function roomSpawnDrive(r, chooseSpawn) {
  const modes = netAPI('modes');
  const spot = chooseSpawn ? modes.respawnPoint(modes.activeDef.teams ? r.team : null) : r;
  const body = { pos: new THREE.Vector3(spot.x, spot.y, spot.z), vel: new THREE.Vector3(),
    character:r.character, bodyHeight: PH, onGround: false, walkPhase: 0, groundSpeed: 0,
    ruleId: r.ruleId };
  roleReset(body);
  if (r.armor>0) exoArmor(body,r.armor,true);
  if(!chooseSpawn&&!r.awaitingSpawn){
    roleCopy(body,r);
    body.bodyHeight=r.bodyHeight||PH;
    body.onGround=!!r.onGround;body.crouching=!!r.crouch;
    if(Number.isFinite(r.roleVY))body.vel.y=r.roleVY;
    const warm=r.resumeVelocity;
    if(warm?.life===r.life && performance.now()-warm.at<1500)body.vel.set(...warm.velocity);
  }
  delete r.resumeVelocity;
  const now = performance.now();
  const d = r.drive = { stream: ++roomDriveSerial, generation: net.generation, life: r.life, seq: 0, body,
    motion: playerNewMotion(), credit: 3, at: now, inputAt: now, quietAt: now, inputs: [], hash: 0, syncAt: -Infinity,
    moving: false, recoveryUntil: -Infinity };
  if ((chooseSpawn || r.assignedSpawn) && Number.isFinite(spot.yaw)) d.spawnYaw = spot.yaw;
  r.x = spot.x; r.y = spot.y; r.z = spot.z;
  r.positionAt = performance.now();
  r.awaitingSpawn = false;
  r.assignedSpawn = false;
  d.hash = roomMotionHash(body, d.motion);
  d.inputs.push({ seq: 0, ...roomFiringPose(body), at: now });
  return d;
}

function roomDriveSync(r) {
  if (r.hp <= 0 || r.queued || netWorldBusy()) return;
  const d = r.drive && !r.awaitingSpawn && r.drive.life === r.life ? r.drive : roomSpawnDrive(r, !!r.awaitingSpawn && !r.assignedSpawn);
  const now = performance.now();
  if (now - d.syncAt < 100) return;
  d.syncAt = now;
  roomSend({ t: 'moveBase', to: r.id, epoch: net.epoch, generation: net.generation, life: r.life, stream: d.stream,
    seq: d.seq, spawnYaw: d.spawnYaw, values: roomMotionValues(d.body, d.motion) });
}

// Correct physics immediately. Ease only a short horizontal discrepancy in
// the rendered view, never the simulation, aim ray, or outgoing position.
const roomCorrection = { x: 0, z: 0, at: 0, saved: new THREE.Vector3(), applied: false };

function roomResetCorrection() {
  roomCorrection.x = roomCorrection.z = 0;
}

function roomCorrectionWeight(now) {
  return Math.max(0, 1 - (now - roomCorrection.at) / 150) ** 2;
}

function roomCorrectView(dx, dz) {
  const c = roomCorrection, now = performance.now(), remaining = roomCorrectionWeight(now);
  const x = dx + c.x * remaining, z = dz + c.z * remaining;
  const distance = Math.hypot(x, z);
  if (distance < 0.005 || distance > 4) { roomResetCorrection(); return; }
  const scale = Math.min(1, 1.5 / distance);
  c.x = x * scale; c.z = z * scale; c.at = now;
}

BC.on('inputReset', roomResetCorrection);
BC.on('death', roomResetCorrection);
BC.on('preRender', () => {
  const c = roomCorrection;
  if (!c.x && !c.z) return;
  const weight = roomCorrectionWeight(performance.now());
  if (!weight || !roomPrediction || !BC.flags.playing || !alive || isScopeActive() ||
      gun.trigger || BC.api.throwables?.held || playerReducedMotion?.matches) {
    roomResetCorrection();
    return;
  }
  const p = camera.position, x = c.x * weight, z = c.z * weight;
  const steps = Math.ceil(Math.hypot(x, z) / 0.1);
  for (let i = 1; i <= steps; i++) {
    if (cameraBlocked(p.x + x * i / steps, p.y, p.z + z * i / steps)) {
      roomResetCorrection();
      return;
    }
  }
  c.saved.copy(p);
  c.applied = true;
  p.x += x; p.z += z;
  camera.updateMatrixWorld(true);
}, -10);
BC.on('postRender', () => {
  const c = roomCorrection;
  if (!c.applied) return;
  c.applied = false;
  camera.position.copy(c.saved);
  camera.updateMatrixWorld(true);
}, 10);

function roomApplyBase(msg) {
  const a = msg.values, old = roomPrediction;
  if (!net.authorityReady || netWorldBusy() || msg.epoch !== net.epoch || msg.generation !== net.generation || msg.life !== net.localLife ||
      !Number.isSafeInteger(msg.stream) || !Number.isSafeInteger(msg.seq) || !Array.isArray(a) ||
      a.length !== 8 + ROOM_BODY_FIELDS.length + ROOM_MOTION_FIELDS.length || !a.every(Number.isFinite)) return;
  if (old && msg.stream < old.stream) return;
  const same = old && old.stream === msg.stream && old.life === msg.life && old.generation === msg.generation;
  // A delayed baseline from before the retained inputs would replay a hole
  // and pull the client back twice. A fresh acknowledgement supersedes it.
  if (same && (msg.seq < old.ack || (old.commands.length && msg.seq + 1 < old.commands[0].seq))) return;
  const beforeX = player.pos.x, beforeY = player.pos.y, beforeZ = player.pos.z;
  if (!same && !msg.seq && Number.isFinite(msg.spawnYaw)) { player.yaw = msg.spawnYaw; player.pitch = 0; }
  let i = 6;
  player.pos.set(a[0], a[1], a[2]); player.vel.set(a[3], a[4], a[5]);
  for (const k of ROOM_BODY_FIELDS) player[k] = a[i++];
  player.armor=Math.max(0,Math.min(exoMax(player),player.armor));
  for (const k of ROOM_MOTION_FIELDS) playerMotion[k] = a[i++];
  playerMotion.swim.cool = a[i++]; playerMotion.swim.wet = !!a[i];
  const commands = same ? old.commands.filter(c => c.seq > msg.seq) : [];
  const p = roomPrediction = { generation: msg.generation, life: msg.life, stream: msg.stream,
    ack: msg.seq, seq: same ? Math.max(old.seq, msg.seq) : msg.seq, carry: same ? old.carry : 0,
    ackHash: roomMotionHash(player, playerMotion), commands, reset: same && old.reset };
  for (const c of p.commands) {
    roomStepBody(player, playerMotion, roomCommand(c.bits, c.yaw, c.pitch, c.weapon), false);
    c.hash = roomMotionHash(player, playerMotion);
  }
  if (same && !p.reset && Math.abs(beforeY - player.pos.y) < 0.5) roomCorrectView(beforeX - player.pos.x, beforeZ - player.pos.z);
  else roomResetCorrection();
}

function roomCheckAck(pose, now) {
  const p = roomPrediction;
  if (!p) return;
  if (pose.stream !== p.stream) {
    if (pose.stream && pose.stream > p.stream) { roomPrediction = null; roomRequestAt = -Infinity; }
    return;
  }
  if (pose.seq < p.ack || (pose.seq === p.ack && pose.hash === p.ackHash)) return;
  const c = p.commands.find(cmd => cmd.seq === pose.seq);
  if (!c || c.hash !== pose.hash) {
    if (now - roomRequestAt >= 150) {
      roomRequestAt = now;
      roomSend({ t: 'moveSync', epoch: net.epoch, generation: net.generation, life: p.life });
    }
    return;
  }
  p.ack = c.seq;
  roomNet.stream?.confirm(roomNet.links.get(net.hostId),c.seq,now);
  p.ackHash = c.hash;
  p.commands.splice(0, p.commands.indexOf(c) + 1);
}

// Account for elapsed host time exactly once, including time spent simulating
// released controls. A pause can deliver many overlapping packets at once:
// keep the earned credit across that batch, not just its first packet.
function roomAccrueSteps(d, now) {
  const elapsed = Math.max(0, now - d.at);
  const hostPaused = elapsed > ROOM_INPUT_GRACE_MS && d.at - d.inputAt < ROOM_INPUT_GRACE_MS;
  const silent = now - d.inputAt;
  if (hostPaused || (d.moving && silent > ROOM_INPUT_GRACE_MS && silent <= ROOM_INPUT_LIMIT * ROOM_STEP * 1000)) {
    d.recoveryUntil = now + ROOM_INPUT_GRACE_MS;
  }
  const limit = now < d.recoveryUntil ? ROOM_INPUT_LIMIT : ROOM_NORMAL_BURST;
  d.credit = Math.min(limit, d.credit + elapsed / (1000 * ROOM_STEP));
  d.at = now;
  return hostPaused;
}

function roomAcceptInputs(r, v) {
  const count = (v.byteLength - ROOM_INPUT_HEADER) / ROOM_INPUT_BYTES, d = r.drive;
  if (!Number.isInteger(count) || count < 1 || count > ROOM_INPUT_LIMIT || !d || r.hp <= 0 || r.queued || BC.flags.matchOver ||
      r.awaitingSpawn || netWorldBusy() || d.life !== r.life || v.getUint32(5) !== d.stream) return;
  const first = v.getUint32(9), last = first + count - 1;
  if (last <= d.seq || !first || last > 0xffffffff || (first > d.seq + 1 && count < ROOM_INPUT_LIMIT)) return;
  const now = performance.now();
  roomAccrueSteps(d, now);
  const available = Math.floor(d.credit);
  if (!available) return;
  // If the backlog exceeds even the earned time, spend it on the newest
  // inputs. Spending it on the oldest leaves a running client behind forever.
  // Keep small timing differences in sequence so a jump edge isn't lost.
  let start = Math.max(first, d.seq + 1);
  if (last - start + 1 > available + 2) start = last - available + 1;
  const skipped = start > d.seq + 1;
  const end = Math.min(last, start + available - 1);
  for (let n = start; n <= end; n++) {
    const at = ROOM_INPUT_HEADER + (n - first) * ROOM_INPUT_BYTES;
    const bits = v.getUint16(at), packed=v.getUint8(at+6), weapon=packed&15;
    // An input batch can straddle a slot replacement. A stale step still
    // moves the character, but never grants ownership or authorizes a shot.
    if (packed>=240 || (bits & 3) === 3 || ((bits >> 2) & 3) === 3 || !WEAPONS[weapon] || (bits>=8192&&!WEAPONS[weapon].infinite) ||
        (!WEAPONS[weapon].relic && !netMqttWeaponAllowed(WEAPONS[weapon].id))) return;
    const cmd = roomCommand(bits, v.getInt16(at + 2), v.getInt16(at + 4), packed);
    const equipped = WEAPON_BY_ID[r.weapon];
    if (equipped && WEAPONS[weapon] !== equipped) {
      cmd.moveScale = Math.min(cmd.moveScale, equipped.moveScale || 1);
    }
    if(equipped?.infinite)cmd.moveScale=Math.min(cmd.moveScale,.7-Math.round(BC_WEAPON_RULES.power(r,now)*7)*.2/7);
    d.inputs[d.inputs.length - 1].until ??= now;
    roomStepBody(d.body, d.motion, cmd, false);
    d.credit--; d.seq = n;
    d.moving = !!(cmd.ix || cmd.iz || d.body.sliding || !d.body.onGround);
    roomCopyMovement(r, cmd, now);
    d.inputs.push({ seq: n, ...roomFiringPose(d.body), at: now });
    if (d.inputs.length > ROOM_POSE_LIMIT) d.inputs.shift();
    if (d.body.pos.y < -8) { roomSpawnDrive(r, true); roomDriveSync(r); return; }
  }
  d.inputAt = r.lastRx = now;
  d.hash = roomMotionHash(d.body, d.motion);
  if (skipped) roomDriveSync(r);
  netMqttQueueState({ id: r.id });
}

function roomCopyMovement(r, cmd, now) {
  const b = r.drive.body;
  roleCopy(r,b);
  Object.assign(r, { x: b.pos.x, y: b.pos.y, z: b.pos.z, yaw: cmd.yaw, pitch: cmd.pitch,
    onGround: +b.onGround, height: b.bodyHeight, bodyHeight: b.bodyHeight, crouch: +b.crouching,
    slide: +b.sliding, fly: 0, boost: 0, dash: 0, aim: +(cmd.aim && !b.sliding && !b.form), firing: +(!b.form&&cmd.firing), positionAt: now });
}

// A silent phone stops supplying inputs, not gravity. After the grace period
// consume the missing time once, with released controls, and acknowledge those
// steps. A late input cannot spend the same simulation time a second time.
function roomStepQuiet(r, now) {
  const d = r.drive;
  if (!d || r.queued || r.hp <= 0 || r.awaitingSpawn || netWorldBusy()) return;
  // On the first frame after a host stall, queued inputs may not have run
  // yet. Don't replace those real commands with a synthetic stop.
  if (roomAccrueSteps(d, now) || now - d.inputAt < ROOM_INPUT_GRACE_MS) return;
  const from = Math.max(d.quietAt, d.inputAt + ROOM_INPUT_GRACE_MS);
  const steps = Math.min(6, Math.floor((now - from) / (1000 * ROOM_STEP)));
  if (steps < 1) return;
  const body = d.body;
  const ticking=body.airWait||body.blockWait||body.form===FORM_AIR||body.gridStep||body.crawl!==body.prone;
  if (!ticking && body.onGround && !body.vel.length() && now - d.quietAt < 120) return;
  if (!ticking && body.onGround && body.vel.length() < 0.00001 &&
      Number.isFinite(playerSupportHeight(r.x, r.y, r.z, 0, body))) { d.quietAt = now; return; }
  const cmd = roomCommand(5, roomAngle(r.yaw), roomAngle(r.pitch), WEAPONS.indexOf(WEAPON_BY_ID[r.weapon]));
  d.inputs[d.inputs.length - 1].until ??= from;
  for (let i = 0; i < steps; i++) roomStepBody(body, d.motion, cmd, false);
  d.quietAt = Math.max(now - 100, from + steps * 1000 * ROOM_STEP);
  d.credit = Math.max(0, d.credit - steps);
  d.seq += steps;
  roomCopyMovement(r, cmd, now);
  d.hash = roomMotionHash(body, d.motion);
  if (body.pos.y < -8) { roomSpawnDrive(r, true); roomDriveSync(r); }
}

function roomStoreFrame(frame, now) {
  const prev = roomFrames[roomFrames.length - 1];
  if (prev && (frame.n <= prev.n || frame.at <= prev.at)) return false;
  const elapsed = prev ? Math.max(0, now - roomFrameRx) : 0;
  const transit = now - frame.at;
  roomClockOffset = Math.min(transit, roomClockOffset + elapsed * 0.015);
  if (prev) {
    const gap = frame.at - prev.at;
    roomFrameJitter += (Math.min(160, Math.abs(elapsed - gap)) - roomFrameJitter) * 0.15;
    // The host intentionally goes quiet in a stationary room. That silence
    // is not a slower link and must not delay the next movement.
    if (gap > 0 && gap < ROOM_IDLE_FRAME_MS) roomFrameSpacing += (gap - roomFrameSpacing) * .2;
  }
  roomFrameRx = now;
  roomFrames.push(frame);
  while (roomFrames.length > 2 && roomFrames[1].at < frame.at - ROOM_HISTORY_MS) roomFrames.shift();
  return true;
}

function roomChooseView(now, dt) {
  if (!roomFrames.length) return null;
  const first = roomFrames[0], last = roomFrames[roomFrames.length - 1];
  // Buffer one real snapshot plus a small scheduling margin. Only variation
  // in actual arrivals adds jitter protection, not a delayed ping reply.
  const delay = roomNet.stream?.hold(roomFrameSpacing,roomFrameJitter,roomNet.links.get(net.hostId),dt) ??
    Math.min(120, Math.max(NET_SEND_MS, roomFrameSpacing) + 6 + roomFrameJitter * 1.4);
  let at = Math.min(last.at, Math.max(first.at, now - roomClockOffset - delay));
  if (roomPlayback) {
    // Smooth ordinary jitter, but don't play a queued half-second of stale
    // frames after a tab or network stall. Never move the playback clock back.
    const previous = roomPlayback.at;
    if (at - previous <= ROOM_VIEW_GAP_MS) at = Math.min(at, previous + dt * 1800);
    at = Math.max(first.at, previous, at);
  }
  let i = roomFrames.length - 1;
  while (i > 0 && roomFrames[i - 1].at >= at) i--;
  const b = roomFrames[i], a = roomFrames[Math.max(0, i - 1)];
  const gap = b.at - a.at;
  if (gap > ROOM_VIEW_GAP_MS) return roomPlayback = { a: b, b, mix: 1, at: b.at };
  const mix = gap === 0 || at >= b.at ? 1 : Math.max(0, (at - a.at) / gap);
  return roomPlayback = { a, b, mix, at };
}

function roomPoseBetween(view, id, out) {
  const b = view?.b.poses.get(id);
  if (!b) return null;
  const a = view.a.poses.get(id);
  if (!a || a.form!==b.form || b.form===FORM_BLOCK || a.wire !== b.wire || a.life !== b.life || a.stream !== b.stream || a.dead !== b.dead ||
      Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.z - b.z) > 32 || view.mix >= 1) return b;
  const t = view.mix;
  const turn = b.yaw - a.yaw;
  const p = Object.assign(out || {}, b);
  p.x = a.x + (b.x - a.x) * t; p.y = a.y + (b.y - a.y) * t; p.z = a.z + (b.z - a.z) * t;
  p.height = a.height + (b.height - a.height) * t;
  p.yaw = a.yaw + Math.atan2(Math.sin(turn), Math.cos(turn)) * t;
  p.pitch = a.pitch + (b.pitch - a.pitch) * t;
  return p;
}

// Each delta is relative to a known complete frame, never to another delta.
// The four groups cover position, look, pose/weapon, and input acknowledgement.
const ROOM_DELTA_FIELDS = [[6, 6], [12, 4], [16, 4], [20, 8]];
const roomDeltaScratch=new Uint8Array(ROOM_FRAME_HEADER+8+(ROOM_ROW_BYTES+2)*NET_MAX_PEERS);
function roomPackDelta(full, base, observer = -1, held = 0) {
  if (base.byteLength !== full.byteLength) return null;
  const current = new Uint8Array(full.buffer), previous = new Uint8Array(base.buffer);
  const data=roomDeltaScratch;
  data.set(current.subarray(0, ROOM_FRAME_HEADER));
  data[0] = held ? 5 : 3;
  new DataView(data.buffer).setUint32(ROOM_FRAME_HEADER, base.getUint32(5));
  let out = ROOM_FRAME_HEADER + 4;
  if (held) { new DataView(data.buffer).setUint32(out, held); out += 4; }
  for (let i = ROOM_FRAME_HEADER, row = 0; i < current.length; i += ROOM_ROW_BYTES, row++) {
    if (full.getUint16(i) !== base.getUint16(i) || full.getUint32(i + 2) !== base.getUint32(i + 2) ||
        full.getUint32(i + 28) !== base.getUint32(i + 28)) return null; // roster, life or input stream changed
    if (held & (1 << row)) continue;
    const start = out;
    out += 2;
    let mask = 0;
    // Only the local player's simulation consumes input acknowledgements.
    const groups = observer < 0 || row === observer ? 4 : 3;
    for (let bit = 0; bit < groups; bit++) {
      const [offset, len] = ROOM_DELTA_FIELDS[bit], a = i + offset;
      for (let j = a; j < a + len; j++) {
        if (current[j] === previous[j]) continue;
        data.set(current.subarray(a, a + len), out);
        out += len;
        mask |= 1 << bit;
        break;
      }
    }
    if (!mask) { out = start; continue; }
    data[start] = row; data[start + 1] = mask;
  }
  return data.buffer.slice(0, out);
}

function roomUnpackDelta(delta, base) {
  if (!base || delta.byteLength < ROOM_FRAME_HEADER + 4 ||
      delta.getUint32(ROOM_FRAME_HEADER) !== base.getUint32(5)) return null;
  const bytes = new Uint8Array(base.buffer.slice(0)), src = new Uint8Array(delta.buffer);
  bytes.set(src.subarray(0, ROOM_FRAME_HEADER));
  let at = ROOM_FRAME_HEADER + 4, lastRow = -1;
  if (delta.getUint8(0) === 5) {
    if (at + 4 > src.length) return null;
    at += 4;
  }
  while (at < src.length) {
    if (at + 2 > src.length) return null;
    const row = src[at++], mask = src[at++], i = ROOM_FRAME_HEADER + row * ROOM_ROW_BYTES;
    if (row <= lastRow || !mask || mask > 15 || i + ROOM_ROW_BYTES > bytes.length) return null;
    lastRow = row;
    for (let bit = 0; bit < ROOM_DELTA_FIELDS.length; bit++) {
      if (!(mask & (1 << bit))) continue;
      const [offset, len] = ROOM_DELTA_FIELDS[bit];
      if (at + len > src.length) return null;
      bytes.set(src.subarray(at, at + len), i + offset);
      at += len;
    }
  }
  return new DataView(bytes.buffer);
}

// Only count losses among packets actually sent down this connection.
// Other peers' throttling, deliberate skips and the newest two packets
// (which can arrive out of order) aren't losses.
function roomFrameReceipt(link, n) {
  const diff = n - (link.frameTop || 0);
  if (diff > 0) {
    link.frameMask = (diff >= 32 ? 0 : link.frameMask << diff) | 1;
    link.frameTop = n;
  } else if (diff > -32) link.frameMask |= 1 << -diff;
}

function roomLinkLoss(link, top, mask) {
  if (!Number.isSafeInteger(top) || top <= (link.lossTop || 0) ||
      !Number.isInteger(mask) || !link.sentFrames?.includes(top)) return;
  let sent = 0, lost = 0;
  for (const n of link.sentFrames) {
    const age = top - n;
    if (age < 2 || age >= 32) continue;
    sent++;
    if (!(mask & (1 << age))) lost++;
  }
  if (sent < 6) return;
  const sample = lost / sent, now = performance.now(), recent = now - link.lossAt < 2500;
  link.sustainedLoss = recent && link.lossSample > .08 && sample > .08;
  link.loss = recent ? link.loss * .6 + sample * .4 : sample;
  link.lossSample = sample;
  link.lossTop = top;
  link.lossAt = now;
}

function roomFramePeriod(link, now, queued) {
  const fast = link.fast?.readyState === 'open' ? link.fast : link.dc;
  const backlog = (link.pendingBytes || 0) + (link.dc?.bufferedAmount || 0);
  // RTT includes scheduling pauses at both ends. One slow pong can keep
  // smoothed jitter high for seconds even when every snapshot gets through.
  const lossy = link.sustainedLoss && now - link.lossAt < 2500;
  const pressure = fast?.bufferedAmount >= 6144 || backlog > 65536 ? 2
    : fast?.bufferedAmount >= 2048 || backlog > 16384 || lossy ? 1 : 0;
  if (!link.pace || pressure >= link.pace) {
    link.pace = pressure;
    link.recoverAt = now + 450;
  } else if (now >= link.recoverAt) {
    link.pace--;
    link.recoverAt = now + 450;
  }
  if (queued) return 150;
  const scheduled = link.targetHz ? 1000 / link.targetHz - 1.2 : 0;
  return Math.max(scheduled, link.pace === 2 ? 80 : link.pace === 1 ? 48 : 0);
}

// Never defer the viewer, nearby actors, someone in the aiming cone or
// changes of life, team, stance or protection. Limit a far hold to ~100 ms.
function roomHeldRows(link, players, viewer, now) {
  const eye = players[viewer], rows = link.lastRows;
  if (!rows || players.length < 8) return 0;
  const sx = -Math.sin(eye.yaw), sz = -Math.cos(eye.yaw);
  let mask = 0;
  for (let i = 0; i < players.length; i++) {
    const p = players[i], old = rows[i];
    if (i === viewer || !old || old.wire !== p.wire || old.life !== p.life ||
        old.dead !== (p.hp <= 0) || old.team !== p.team || old.height !== p.bodyHeight || old.form!==p.form ||
        old.shield !== (p.shieldUntil > now)) continue;
    const dx = p.x - eye.x, dz = p.z - eye.z, d2 = dx*dx + dz*dz;
    const forward = dx*sx + dz*sz;
    if (p.firing || old.firing!==p.firing || p.aim!==old.aim || p.weapon!==old.weapon ||
        d2 < 36*36 || forward > Math.sqrt(d2) * (eye.aim ? .80 : .96)) continue;
    if (link.targetHz && (forward > .45*Math.sqrt(d2) || Math.abs(eye.yaw-(link.viewYaw??eye.yaw))>.35)) continue;
    if (Math.abs(old.x-p.x)+Math.abs(old.y-p.y)+Math.abs(old.z-p.z)>2) continue;
    const still=old.x===p.x && old.y===p.y && old.z===p.z && old.yaw===p.yaw && old.pitch===p.pitch;
    if (now - old.at < (still ? 105 : !link.targetHz ? 95 : d2 < 72*72 ? 32 : 60)) mask |= 1 << i;
  }
  return mask;
}

function roomRememberRows(link, players, held, now) {
  const rows = link.lastRows ||= [];
  for (let i = 0; i < players.length; i++) {
    if (held & (1 << i)) continue;
    const p = players[i], sample = rows[i] ||= {};
    sample.at = now; sample.wire = p.wire; sample.life = p.life;sample.form=p.form;
    sample.x = p.x; sample.y = p.y; sample.z = p.z;
    sample.yaw=p.yaw;sample.pitch=p.pitch;sample.firing=p.firing;sample.aim=p.aim;sample.weapon=p.weapon;
    sample.dead = p.hp <= 0; sample.team = p.team; sample.height = p.bodyHeight;
    sample.shield = p.shieldUntil > now;
  }
  rows.length = players.length;
}

// A base must survive its round trip. Otherwise a 500+ ms connection never
// gets to acknowledge any base before it is retired. This changes only the
// compression reference, not the world timeline or the send cadence.
function roomBaseUsable(now) {
  if (!roomKeyframe) return false;
  const age = now - roomKeyframe.getFloat64(9);
  if (age < 500) return true;
  if (age >= 2000) return false;
  for (const link of roomNet.links.values()) {
    if (link.open && link.slowCount >= 2 && now - link.pongAt < 2400 &&
        age < 200 + 2 * Math.max(link.rtt, link.lastRtt)) return true;
  }
  return false;
}

function roomPublishWorld(now) {
  const started = performance.now();
  roomNet.stream?.tune(roomNet.links.values(),now,typeof roomFrameCost==='number'?roomFrameCost:0,netIsQueued);
  roomTrimCover(now);
  const players = [], changed = [];
  for (const r of net.authPlayers.values()) {
    if (r.queued) continue; // identity and queue order use the reliable roster
    roomStepQuiet(r, now);
    netMqttAdvanceHealth(r, now);
    netMqttReload(r, now);
    if (!r.wire || roomWireNames.get(r.wire)!==r.id) roomWireNumber(r);
    if (!r.team) netAssignTeam(r);
    if (roomSlowChanged(r)) {
      const state=netMqttPublic(r, now);
      state.t='state';
      changed.push(state);
    }
    r.frameRow=players.length;
    players.push(r);
  }
  if (changed.length) netMqttAuthority({ t: 'states', players: changed });
  const buf = new ArrayBuffer(ROOM_FRAME_HEADER + players.length * ROOM_ROW_BYTES);
  const v = new DataView(buf), n = roomFrameSerial + 1;
  v.setUint8(0, 2); v.setUint32(1, net.generation); v.setUint32(5, n); v.setFloat64(9, now);
  v.setUint32(17, roomEpochTag());
  let i = ROOM_FRAME_HEADER;
  for (const p of players) {
    const d = p.drive;
    v.setUint16(i, p.wire); v.setUint32(i + 2, p.life);
    v.setUint16(i + 6, Math.round(p.x * 128)); v.setInt16(i + 8, Math.round(p.y * 128));
    v.setUint16(i + 10, Math.round(p.z * 128)); v.setInt16(i + 12, roomAngle(p.yaw));
    v.setInt16(i + 14, roomAngle(p.pitch));
    const ready=p.combat && p.hp>0 && p.dragon<0 && !(p.reload>=0);
    const flags = (roomPoseFlags(p) & (ready ? 1023 : 1020)) | ((p.form||0)<<14) | (p.hp <= 0 || p.queued ? 1024 : 0) |
      (p.shieldUntil > now ? 2048 : 0) | (p.team === 'red' ? 4096 : p.team === 'blue' ? 8192 : 0);
    v.setUint16(i + 16, flags);
    v.setUint8(i + 18, WEAPONS.indexOf(WEAPON_BY_ID[p.weapon]));
    v.setUint8(i + 19, Math.round(p.bodyHeight * 100));
    v.setUint32(i + 20, d?.seq || 0); v.setUint32(i + 24, d?.hash || 0); v.setUint32(i + 28, d?.stream || 0);
    i += ROOM_ROW_BYTES;
  }
  const delta = roomBaseUsable(now) ? roomPackDelta(v, roomKeyframe) : null;
  const unchanged = delta?.byteLength === ROOM_FRAME_HEADER + 4;
  if (unchanged && roomLastUnchanged && !changed.length && now - roomFrames[roomFrames.length - 1].at < ROOM_IDLE_FRAME_MS) return;
  roomLastUnchanged = unchanged;
  if (!delta) roomKeyframe = v;
  else v.setUint8(0, 4); // independent full frame for peers missing the current base
  roomFrameSerial = n;
  roomReadFrame(v, now);
  const current = roomFrames[roomFrames.length - 1];
  current.top=roomNet.save.top;
  const cycle=roomKeyframe.getUint32(5);
  const distribution=roomNet.routes?.fanout?.(now,players.length);
  let lateBase, published=false;
  for (const link of roomNet.links.values()) {
    if (!link.open) continue;
    const seat=net.authPlayers.get(link.id);
    const period = roomFramePeriod(link, now, seat?.queued);
    if (link.pace) link.frameCredit=0;
    if ((delta || link.targetHz) && period && link.lastFrameAt && now-link.lastFrameAt < period-(link.frameCredit||0)) {
      link.paced = (link.paced || 0) + 1;
      continue;
    }
    // A paced recipient may have skipped the shared base. Mark its next
    // scheduled full frame as a base without sending a second packet.
    const offer = link.baseCycle!==cycle;
    const useDelta = delta && !offer && link.frameBase && link.baseAck===link.frameBase.getUint32(5);
    const viewer = seat && players[seat.frameRow]===seat ? seat.frameRow : -1;
    let data = buf, held = 0;
    if (offer && delta) {
      if (!lateBase) { lateBase=buf.slice(0); new DataView(lateBase).setUint8(0,2); }
      data=lateBase;
    } else if (useDelta) {
      if (viewer>=0) {
        held = roomHeldRows(link, players, viewer, now);
        link.viewYaw = players[viewer].yaw;
      }
      data = viewer<0 && link.frameBase===roomKeyframe ? delta : roomPackDelta(v,link.frameBase,viewer,held);
      if (!data || data.byteLength >= buf.byteLength) { data = buf; held = 0; }
    }
    const wire = roomNet.stream?.pack(link,data) || data;
    function commit(mask) {
      roomNet.stream?.sent(link,wire,now);
      if (offer) {
        link.baseCycle=cycle;
        link.frameBase=v;
        link.baseAck=0;
      }
      // 20 Hz on a 30 Hz clock alternates two ticks and one. Retain up to
      // half a period of rounding error, never debt from a stall or backlog.
      const step=link.targetHz?1000/link.targetHz:0;
      link.frameCredit=step && !link.pace && link.lastFrameAt && now-link.lastFrameAt<step*1.75 ?
        Math.max(0,Math.min(step*.5,(link.frameCredit||0)+now-link.lastFrameAt-step)):0;
      link.lastFrameAt = now;
      if (viewer >= 0 && players.length >= 8) {
        // A grouped send can settle after the next simulation step. Never
        // label newer live records as the poses sent in that older frame.
        if(published)link.lastRows=null;
        else roomRememberRows(link,players,mask,now);
      }
      if (mask) (current.held ||= new Map()).set(link.id, mask);
      if (!link.sentFrames) link.sentFrames = [];
      link.sentFrames.push(n);
      if (link.sentFrames.length > 40) link.sentFrames.shift();
    }
    function direct(){
      if (roomLinkSend(link,wire,true)) commit(held);
      else link.frameCredit=0;
    }
    if(!distribution || !distribution.add({link,viewer,offer,base:useDelta?link.frameBase:null,wire,commit,direct}))direct();
  }
  distribution?.flush(v);
  published=true;
  roomNet.stream?.work(performance.now()-started);
}

function roomReadFrame(v, now, held = 0) {
  const count = (v.byteLength - ROOM_FRAME_HEADER) / ROOM_ROW_BYTES;
  if (!Number.isInteger(count) || count < 0 || count > NET_MAX_PEERS) return;
  const previous = roomFrames[roomFrames.length - 1];
  const frame = { n: v.getUint32(5), at: v.getFloat64(9), poses: new Map() };
  if (!Number.isFinite(frame.at) || frame.at < 0 || !roomStoreFrame(frame, now)) return;
  for (let i = ROOM_FRAME_HEADER; i < v.byteLength; i += ROOM_ROW_BYTES) {
    const id = roomWireNames.get(v.getUint16(i)), base = net.authPlayers.get(id);
    if (!base || base.life !== v.getUint32(i + 2)) continue;
    const row = (i - ROOM_FRAME_HEADER) / ROOM_ROW_BYTES;
    if (held & (1 << row)) {
      const last = previous?.poses.get(id);
      if (last && last.life === base.life && last.wire === base.wire &&
          last.stream === v.getUint32(i + 28) && frame.at - last.sampleAt <= ROOM_VIEW_GAP_MS) {
        frame.poses.set(id, last);
        (frame.samples ||= []).push(row, last.sample);
      }
      continue;
    }
    const flags = v.getUint16(i + 16);
    const p = { id, row, sample: frame.n, sampleAt: frame.at,
      wire: v.getUint16(i), life: base.life, x: v.getUint16(i + 6) / 128, y: v.getInt16(i + 8) / 128,
      z: v.getUint16(i + 10) / 128, yaw: roomRadians(v.getInt16(i + 12)), pitch: roomRadians(v.getInt16(i + 14)),
      flags, form:flags>>>14, dead: !!(flags & 1024), height: v.getUint8(i + 19) / 100, weapon: WEAPONS[v.getUint8(i + 18)]?.id,
      seq: v.getUint32(i + 20), hash: v.getUint32(i + 24), stream: v.getUint32(i + 28) };
    if (!netValidPosition(p) || !p.weapon) continue;
    frame.poses.set(id, p);
    if (id === net.id) {
      if (net.id !== net.hostId) roomCheckAck(p, now);
    } else {
      const r = net.players.get(id);
      if (r) { r.lastRx = r.recvAt = now; r.tx = p.x; r.ty = p.y; r.tz = p.z; }
    }
    if (net.hostId !== net.id) {
      Object.assign(base, { x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch, bodyHeight: p.height,form:p.form });
    }
  }
}

function roomReceiveBinary(link, data, personal) {
  if (roomNet.control?.paused) return;
  if (!net.online || !net.authorityReady || data.byteLength < ROOM_INPUT_HEADER || data.byteLength > ROOM_FAST_MAX) return;
  if (roomNet.stream && new Uint8Array(data)[0]===6) {
    if (link.id!==net.hostId || net.id===net.hostId || data.byteLength<ROOM_FRAME_HEADER+5 ||
        new DataView(data).getUint32(22)!==roomEpochTag() ||
        !roomNet.stream.receive(link,data,performance.now())) return;
    data=data.slice(5);
  }
  const v = new DataView(data), host = roomNet.role === 'host';
  if (v.getUint32(1) !== net.generation || !netMqttBudget(link.id, data.byteLength, false, !host)) return;
  const now = performance.now();
  if (host && (v.getUint8(0) === 1 || v.getUint8(0)===7 && roomNet.control?.voting)) {
    const r = net.authPlayers.get(link.id);
    if (!r || v.getUint32(13) !== roomEpochTag()) return;
    const inputs=v.getUint8(0)===7?roomExpandInputs(data):v;
    if(!inputs)return;
    roomAcceptInputs(r, inputs);
  } else if (!host && link.id === net.hostId && data.byteLength >= ROOM_FRAME_HEADER) {
    if (v.getUint32(17) !== roomEpochTag()) return;
    const kind = v.getUint8(0);
    if (kind === 3 || kind === 5) {
      const full = roomUnpackDelta(v, roomKeyframe);
      if (!full) return;
      if(personal){
        const offset=ROOM_FRAME_HEADER+personal[8]*ROOM_ROW_BYTES+20;
        if(offset+8>full.byteLength)return;
        new Uint8Array(full.buffer).set(personal.subarray(9),offset);
      }
      roomReadFrame(full, now, kind === 5 ? v.getUint32(ROOM_FRAME_HEADER + 4) : 0);
    } else if (kind === 2 || kind === 4) {
      if ((v.byteLength - ROOM_FRAME_HEADER) % ROOM_ROW_BYTES ||
          v.byteLength > ROOM_FRAME_HEADER + NET_MAX_PEERS * ROOM_ROW_BYTES) return;
      if (kind === 2 && (!roomKeyframe || v.getUint32(5) > roomKeyframe.getUint32(5))) {
        roomKeyframe = v;
        roomSend({ t: 'frameBase', n: v.getUint32(5), generation: net.generation, epoch: net.epoch, to: net.hostId });
      }
      roomReadFrame(v, now);
    } else return;
    // A pong or a duplicate snapshot does not advance the remote world.
    if (v.getUint32(5)>(link.frameTop||0) && roomFrames.at(-1)?.n===v.getUint32(5)) link.worldAt=now;
    roomFrameReceipt(link, v.getUint32(5));
  } else return;
  link.rxAt = net.lastRx = net.lastPacketAt = now;
  net.packetCount++;
}
