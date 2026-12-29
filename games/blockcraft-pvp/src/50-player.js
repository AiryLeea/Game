/* Blockcraft Battle Ground — Player physics, first/third-person camera, avatar, block picking and spawn.
   50-player.js
   Part of a split that loads as classic <script> tags (see index.html). */
'use strict';
/* ---------------- player physics ---------------- */
const PW = 0.3;      // half width
const PH = 1.8;      // height
const BASE_GRAVITY = 30;
const JUMP_V = 10.4; // ~1.80-2.00 m quick tap; ~2.90 m with the bounded hold below
const PLAYER_STEP_RISE = 0.10; // eye travel, independent of the physical step
const PLAYER_STEP_SETTLE = 0.20;
const PLAYER_VIEW_SWAY = 0.75; // walking, running and landing; independent of stair travel
const PLAYER_JUMP_HOLD_TIME = 0.20;
const PLAYER_JUMP_HOLD_DELAY = 0.02; // keep a short tap near its normal trajectory
const PLAYER_JUMP_HOLD_GRAVITY = 0.32;
const PLAYER_UPWARD_CAP = Math.min(17.5, JUMP_V * 1.15);
const PLAYER_WATER_JUMP_DEPTH = 0.3;
// Arena-shooter pacing: quick to top speed, fast sprint, strong slides and
// real air strafing. Jump apex is unchanged so ramps and builds still line up.
const WALK = 5.4;
const SPRINT = 8.7;
const SNEAK = 3.4;
const FLY = 14;
const REACH = 6.5;
const FLOATING_BLOCK_DISTANCE = 3.5;
const PLAYER_EPS = 0.00001;
const JUMP_BUFFER = 0.12;
const COYOTE_TIME = 0.09;
const PLAYER_STEP = 1 / 120;
const PLAYER_WATER_SPEED = WALK * 0.92;
const PLAYER_AIR_ACCEL = 6.5;
const PLAYER_FALL_GRAVITY = 1.45;
const PLAYER_CROUCH_HEIGHT = 1.2;
const PLAYER_STANCE_DROP = 0.5;
const PLAYER_JUMP_CLEARANCE = 0.06;
const PLAYER_SLIDE_TIME = 0.68;
const PLAYER_SLIDE_SPEED = 13.5;
const PLAYER_SLIDE_END_SPEED = 8.5;
const PLAYER_SLIDE_TURN = 2 * Math.PI / 3; // radians/sec, including stick and camera turns
const PLAYER_SLIDE_COOLDOWN = 0.60; // after the slide, including early exits
const PLAYER_MOMENTUM_CAP = 14;
const PLAYER_SLIDE_HOP = 1.08; // jumping out of a slide keeps and slightly boosts momentum
// Keep even a full-tank ascent (and the standing head) inside the relay's
// 120-block vertical envelope rather than triggering server corrections.
const PLAYER_FLIGHT_CEILING = HEIGHT + 38;

const player = {
  pos: new THREE.Vector3(WORLD / 2 + 0.5, 40, WORLD / 2 + 0.5),
  vel: new THREE.Vector3(),
  onGround: false,
  fly: false,
  yaw: Math.PI * 0.25,
  pitch: -0.15,
  groundSpeed: 0,
  walkPhase: 0,
  sprinting: false,
  crouching: false,
  sliding: false,
  bodyHeight: PH,
  boosting: false,
  dashing: false,
  swimming: false,
  cameraDistance: 0
};
roleReset(player);

let jumpQueued = false, slideQueued = false;
function playerNewMotion() {
  return {
    jumpBuffer: 0, coyote: 0, jumpHold: 0,
    crouchDown: false, crouchJumpLock: false, slideTime: 0, slideCooldown: 0,
    slideX: 0, slideZ: 0, airCarry: 0,
    waterJump: false, waterExitLock: false, wasInWater: false, wet: false,
    swim: { cool: 0, wet: false }
  };
}
const playerMotion = {
  ...playerNewMotion(),
  suspended: false,
  gait: 0,
  stance: 0,
  slidePose: 0,
  dashPose: 0,
  airPose: 0,
  bob: 0,
  eyeDrop: 0,
  stepFrom: 0, stepY: 0, stepAge: PLAYER_STEP_SETTLE,
  viewGait: 0, viewFall: 0, landDepth: 0, landAge: 1,
  cameraReady: false,
  cameraDistance: 0,
  cameraAnchor: new THREE.Vector3(),
  weaponPose: { pitch: 0, aim: false, firing: false, reload: -1, weapon: '', combat: false, alive: true, kick: 0 }
};
const playerReducedMotion = typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
const playerDt = (dt) => Number.isFinite(dt) ? Math.max(0, Math.min(0.05, dt)) : 0;
const playerAlpha = (rate, dt) => 1 - Math.exp(-rate * dt);
let playerSplashAt = -9999;

function playerResetJumpWaterState() {
  playerMotion.jumpHold = 0;
  playerMotion.waterJump = playerMotion.waterExitLock = playerMotion.wasInWater = false;
  playerMotion.wet = player.swimming = false;
  playerMotion.swim.cool = 0;
  playerMotion.swim.wet = false;
  const phys = BC.api && BC.api.physics;
  if (phys && typeof phys.resetPlayerWater === 'function') phys.resetPlayerWater();
}

// Input/respawn owners also call this on unlock, blur, death and teleport.
function resetPlayerMotion() {
  player.roomAimAt = null;
  if (typeof roomPrediction !== 'undefined' && roomPrediction) roomPrediction.reset = true;
  const jet = BC.api && BC.api.jetpack;
  if (jet && typeof jet.cancelInput === 'function') jet.cancelInput();
  player.fly = false;
  roleQueued=0;
  exoStop(player);
  jumpQueued = slideQueued = false;
  player.vel.set(0, 0, 0);
  player.onGround = false;
  player.groundSpeed = 0;
  player.walkPhase = 0;
  player.sprinting = player.sliding = player.swimming = player.boosting = player.dashing = false;
  // Input reset can happen inside a low tunnel. Never expand the collider just
  // because focus was lost; wait for real standing clearance.
  playerSetLowStance(!playerCanStand());
  player.cameraDistance = 0;
  playerResetJumpWaterState();
  playerMotion.jumpBuffer = playerMotion.coyote = 0;
  playerMotion.slideTime = 0;
  playerMotion.slideCooldown = Math.max(0, playerMotion.slideCooldown);
  playerMotion.slideX = playerMotion.slideZ = playerMotion.airCarry = 0;
  playerMotion.crouchJumpLock = false;
  playerMotion.crouchDown = playerCrouchHeld();
  playerMotion.gait = playerMotion.slidePose = playerMotion.dashPose = 0;
  playerMotion.stance = player.crouching ? 1 : 0;
  playerMotion.airPose = playerMotion.bob = playerMotion.eyeDrop = 0;
  playerResetViewMotion();
  playerMotion.cameraDistance = 0;
  playerMotion.cameraReady = false;
}

function playerWorldBusy() {
  const world = BC.api && BC.api.world;
  return !!((BC.flags && BC.flags.worldBusy) || (world && world.busy));
}

function playerReleaseMovementInputs() {
  for (const key in keys) keys[key] = false;
  // These later-script globals are deliberately read only when the game runs.
  if (typeof gun !== 'undefined' && gun) { gun.trigger = false; gun.aiming = false; }
  resetPlayerMotion();
}

function playerBeforeFrame(dt, now, playing) {
  const killcam = BC.api && BC.api.killcam;
  const dead = typeof alive !== 'undefined' && !alive;
  const suspended = playing === false || playerWorldBusy() || dead || !!(killcam && killcam.active);
  if (suspended && !playerMotion.suspended) playerReleaseMovementInputs();
  playerMotion.suspended = suspended;
}

/* ---------------- local avatar, character select & camera ---------------- */
let thirdPerson = false;
let charKey = 'cj';
let playerName = '';
let playerNameAuto = false;
let localAvatar = null;

try {
  const savedChar = localStorage.getItem('blockcraft.char');
  if (savedChar && CHARACTERS[savedChar] && CHAR_KEYS.includes(savedChar)) charKey = savedChar;
  playerName = safeName(localStorage.getItem('blockcraft.name'), '');
  playerNameAuto = !!playerName && localStorage.getItem('blockcraft.autoName') === playerName;
} catch (e) { /* ignore */ }
player.character = charKey;
if (!playerName || (playerNameAuto && !RANDOM_NAMES.includes(playerName))) {
  playerName = drawPlayerName();
  playerNameAuto = true;
  savePlayerName();
}

function savePlayerName() {
  try {
    localStorage.setItem('blockcraft.name', playerName);
    if (playerNameAuto) localStorage.setItem('blockcraft.autoName', playerName);
    else localStorage.removeItem('blockcraft.autoName');
  } catch (e) { /* keep the name for this session */ }
}

function buildAvatar() {
  if (localAvatar) scene.remove(localAvatar);
  localAvatar = makeHumanoid(charKey, null);
  scene.add(localAvatar);
  localAvatar.position.set(player.pos.x, player.pos.y, player.pos.z);
  localAvatar.rotation.y = player.yaw;
  const scoped = typeof isScopeActive === 'function' && isScopeActive();
  localAvatar.visible = playerAvatarCameraVisible(scoped);
  attachAvatarGun(localAvatar, currentWeapon().id);
  if (localAvatar.userData.gun) localAvatar.userData.gun.visible = thirdPerson;
  if (BC.api && BC.api.jetpack && typeof BC.api.jetpack.attachTo === 'function') {
    BC.api.jetpack.attachTo(localAvatar);
  }
  // A rebuilt rig starts standing. Apply its current stance without advancing
  // movement, fuel or pose clocks, so a character swap under a roof stays low.
  updateAvatar(0);
}

const charsEl = document.getElementById('chars');
const nameInput = document.getElementById('nameInput');
nameInput.value = playerName;
const charButtons = [];

for (const role of ROLE_GROUPS) {
  const group = document.createElement('div'), row = document.createElement('div');
  group.className = 'role-group';
  group.style.setProperty('--role-color',role.color);
  group.setAttribute('role','group');
  group.setAttribute('aria-label',role.name);
  const label=document.createElement('span');
  label.append(roleSymbol(role),role.name);
  group.append(row,label);
  charsEl.append(group);
  for (const key of role.keys) {
    const btn = document.createElement('button');
    btn.className = 'char';
    btn.type = 'button';
    btn.textContent = CHARACTERS[key].name;
    btn.addEventListener('click', () => { if (key !== charKey) setCharacter(key); });
    row.appendChild(btn);
    charButtons.push({ key, btn });
  }
}

function markCharButtons() {
  for (const cb of charButtons) cb.btn.classList.toggle('active', cb.key === charKey);
}

function roleSymbol(role){
  const paths={balanced:'M4 7h16M4 17h16M12 3v8m0 2v8',
    heavy:'M12 2 4 5v6c0 6 5 9 8 11 3-2 8-5 8-11V5ZM12 6v11',
    fast:'m4 5 7 7-7 7m9-14 7 7-7 7',mimic:'M12 2 3 7v10l9 5 9-5V7ZM3 7l9 5 9-5m-9 5v10'};
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  const path=document.createElementNS(svg.namespaceURI,'path');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
  path.setAttribute('d',paths[role.id]);svg.append(path);
  return svg;
}

let characterRound=-1;
function characterLocked() {
  if(BC.flags.matchOver)return false;
  if(BC.flags.queued)return false;
  return !!(characterRound===MODES_round || BC.flags.hasPlayed || (net.online && !BC.flags.queued));
}

function applyCharacter(key, restore) {
  if (!ROLE_BY_KEY.has(key) || key===charKey) return;
  player.character = charKey = key;
  MAX_HEALTH = combatMaxHealth();
  if (!restore) {
    roleReset(player);
    if(alive)setHealth(MAX_HEALTH);
  }
  markCharButtons();
  buildAvatar();
  if (restore) return;
  try { localStorage.setItem('blockcraft.char', key); } catch (e) { /* ignore */ }
  if (window.__netIdentity) window.__netIdentity(true);
  if (BC.flags.menuScreen !== 'play') toast('当前角色：' + CHARACTERS[key].name);
}

function setPlayerName(name, automatic) {
  if (!name || (name === playerName && automatic === playerNameAuto)) return;
  playerName = name;
  playerNameAuto = automatic;
  savePlayerName();
  if (automatic) nameInput.value = name;
  if (!net.mode) BC.api.bots?.reserveName(name);
  if (window.__netIdentity) window.__netIdentity(true);
  BC.emit('playerNameChanged', name);
}

function setCharacter(key) {
  if (!characterLocked()) applyCharacter(key,false);
}

function commitPlayerName(event) {
  if (event.isComposing) return;
  // An empty buffer while editing isn't a request to change identity.
  setPlayerName(safeName(nameInput.value, ''), false);
}
nameInput.addEventListener('input', commitPlayerName);
nameInput.addEventListener('compositionend', commitPlayerName);
function drawHumanName() {
  const roster = net.mode === 'mqtt' ? net.authPlayers : net.players;
  // When every name is taken, a bot can yield its name and take ours.
  return drawPlayerName(playerName, roster) ||
    drawPlayerName(playerName, [...roster.values()].filter(p => !netIsBotId(p.id)));
}

document.getElementById('randomName').addEventListener('click', () => {
  const name = drawHumanName();
  if (name) setPlayerName(name, true);
  else toast('没有空闲的随机昵称，可以手动输入');
});

// Custom names win. If two devices drew the same default, the earlier seat
// keeps it. Resolve after applying the roster, outside the host's join handler.
function resolveDefaultName(players) {
  if (!playerNameAuto || !players) return;
  const self = players.findIndex(p => p?.id === net.id && p.name === playerName);
  if (self < 0 || !players.some((p, i) => p?.name === playerName && i !== self &&
      !netIsBotId(p.id) && (!p.autoName || i < self))) return;
  const current = playerName, session = net.session;
  queueMicrotask(() => {
    if (playerNameAuto && playerName === current && net.online && net.session === session) {
      setPlayerName(drawHumanName(), true);
    }
  });
}

function cycleCharacter() {
  const i = CHAR_KEYS.indexOf(charKey);
  setCharacter(CHAR_KEYS[(i + 1) % CHAR_KEYS.length]);
}

markCharButtons();

const isSolidPoint = (x, y, z) => {
  return bmSolidAt(Math.floor(x), Math.floor(y), Math.floor(z));
};
const playerCameraCollisionBox = { x: 0, y: 0, z: 0, w: 0.18, h: 0.36, ignoreDragonIndex: -1 };
const playerCameraAimTarget = new THREE.Vector3();

function playerIgnoredDragonIndex() {
  const riding = BC.api && BC.api.riding;
  const dragon = riding && riding.active && riding.dragon;
  return dragon && Number.isInteger(dragon.index) ? dragon.index : -1;
}

function playerOverlapsSolidDragon(box) {
  const dragonBodies = BC.api && BC.api.dragons;
  return !!(dragonBodies && typeof dragonBodies.overlapsAabb === 'function' &&
    dragonBodies.overlapsAabb(box, box.ignoreDragonIndex));
}

const cameraBlocked = (x, y, z) => {
  // Check the whole near-camera volume, including corners and the floor.
  const r = 0.18;
  for (let bx = Math.floor(x - r + PLAYER_EPS); bx <= Math.floor(x + r - PLAYER_EPS); bx++)
    for (let by = Math.floor(y - r + PLAYER_EPS); by <= Math.floor(y + r - PLAYER_EPS); by++)
      for (let bz = Math.floor(z - r + PLAYER_EPS); bz <= Math.floor(z + r - PLAYER_EPS); bz++)
        if (isSolidPoint(bx, by, bz)) return true;
  const box = playerCameraCollisionBox;
  box.x = x; box.y = y - r; box.z = z;
  box.ignoreDragonIndex = playerIgnoredDragonIndex();
  return playerOverlapsSolidDragon(box);
};

const playerAvatarStancePose = { stance: 0, slide: 0, dash: 0, swing: 0, air: 0 };

function updateAvatar(dt) {
  if (!localAvatar) return;
  dt = playerDt(dt);
  const m = playerMotion;
  const k = playerAlpha(15, dt);
  const riding = BC.api && BC.api.riding;
  if (riding && riding.active) {
    // 46-riding owns root/hip/upper-body seated transforms. Clear a previous
    // crouch's child joints without undoing that pose or showing its hidden gun.
    if (typeof poseHumanoidStance === 'function') poseHumanoidStance(localAvatar, null, 0);
    m.gait = m.stance = m.slidePose = m.dashPose = m.airPose = m.bob = 0;
    return;
  }
  m.gait += ((alive ? Math.min(1.2, player.groundSpeed / WALK) : 0) - m.gait) * playerAlpha(12, dt);
  const stancePose = playerAvatarStancePose;
  stancePose.stance = alive && player.crouching && !player.swimming ? 1 : 0;
  stancePose.slide = alive && player.sliding ? 1 : 0;
  stancePose.dash = alive && player.dashing ? 1 : 0;
  stancePose.air = alive && !player.onGround && !player.swimming ? 1 : 0;
  stancePose.swing = alive ? Math.sin(player.walkPhase) * m.gait * 0.74 : 0;
  const articulated = typeof poseHumanoidStance === 'function' &&
    poseHumanoidStance(localAvatar, stancePose, alive ? dt : 0);
  if (articulated) {
    const state = localAvatar.userData.humanoidStance;
    m.stance = state.stance;
    m.slidePose = state.slide;
    m.dashPose = state.dash;
    m.airPose = state.air;
  } else if (!alive) {
    m.stance = m.slidePose = m.dashPose = m.airPose = 0;
  } else {
    m.stance += (stancePose.stance - m.stance) * k;
    m.slidePose += (stancePose.slide - m.slidePose) * k;
    m.dashPose += (stancePose.dash - m.dashPose) * k;
    m.airPose += (stancePose.air - m.airPose) * k;
  }
  const swing = stancePose.swing * (1 - m.slidePose);
  const bobTarget = playerReducedMotion && playerReducedMotion.matches ? 0
    : Math.abs(Math.sin(player.walkPhase)) * m.gait * 0.022 * (1 - m.airPose) * (1 - m.stance);
  m.bob += (bobTarget - m.bob) * playerAlpha(18, dt);
  localAvatar.position.set(player.pos.x, player.pos.y, player.pos.z);
  if (!articulated) localAvatar.position.y += m.bob;
  localAvatar.rotation.y = player.yaw;

  const parts = localAvatar.userData.parts;
  if (!articulated) {
    const tuck = m.airPose * 0.16 + m.stance * 1.04;
    const lowSwing = swing * (1 - m.stance * 0.6);
    parts.legL.rotation.x += (lowSwing + tuck + m.slidePose * 0.3 + m.dashPose * 0.12 - parts.legL.rotation.x) * k;
    parts.legR.rotation.x += (-lowSwing + tuck - m.slidePose * 0.12 + m.dashPose * 0.28 - parts.legR.rotation.x) * k;
    // Compatibility for a saved/third-party rig with the original rigid legs.
    const drop = Math.min(0.55, m.stance * PLAYER_STANCE_DROP + m.slidePose * 0.04 + m.dashPose * 0.025);
    parts.legL.position.y = parts.legR.position.y = 0.72 - drop * 0.65;
    parts.legL.position.z = parts.legR.position.z = m.stance * 0.12;
    parts.head.position.y = 1.34 - drop;
    parts.head.position.z = -m.stance * 0.07 - m.dashPose * 0.06;
    parts.armL.position.y = parts.armR.position.y = 1.3 - drop;
    if (parts.torso) {
      parts.torso.position.y = 0.72 - drop * 0.82;
      parts.torso.rotation.x += (-m.stance * 0.25 + m.slidePose * 0.5 - m.dashPose * 0.32 - parts.torso.rotation.x) * k;
    }
  }
  const hasWeaponPose = typeof updateAvatarWeaponPose === 'function';
  if (!hasWeaponPose || !combatMode || !alive || !localAvatar.userData.gun) {
    parts.armL.rotation.x += (-swing * 0.85 - parts.armL.rotation.x) * k;
    parts.armR.rotation.x += (swing * 0.85 - parts.armR.rotation.x) * k;
  }
  parts.head.rotation.x += (player.pitch * 0.55 - parts.head.rotation.x) * k;
  parts.head.rotation.y = 0;

  if (hasWeaponPose) {
    const pose = m.weaponPose;
    pose.pitch = player.pitch;
    pose.aim = gun.aiming;
    pose.firing = gun.trigger || gun.firePose > 0;
    pose.reload = gun.reloading > 0 ? Math.max(0, Math.min(1, 1 - gun.reloading / Math.max(0.001, gun.reloadTotal))) : -1;
    pose.weapon = currentWeapon().id;
    pose.combat = combatMode;
    pose.alive = alive;
    pose.kick = gun.kick;
    updateAvatarWeaponPose(localAvatar, pose, dt);
  }
  rolePoseCrawl(localAvatar,player.crawl,stancePose.swing);
}

function playerAvatarCameraVisible(scoped) {
  if (!(thirdPerson||player.form) || scoped || !(playerMotion.cameraDistance > 1.15)) return false;
  const near = Number.isFinite(camera.near) && camera.near > 0 ? camera.near : 0.08;
  const fov = Number.isFinite(camera.fov) ? Math.max(1, Math.min(150, camera.fov)) : 74;
  const aspect = Number.isFinite(camera.aspect) && camera.aspect > 0 ? camera.aspect : 1;
  const halfHeight = near * Math.tan(fov * Math.PI / 360);
  const radius = Math.max(0.18, Math.hypot(near, halfHeight, halfHeight * aspect));
  const p = player.pos, c = camera.position;
  const dx = Math.max(0, Math.abs(c.x - p.x) - PW);
  const dy = Math.max(0, p.y - c.y, c.y - p.y - playerBodyHeight());
  const dz = Math.max(0, Math.abs(c.z - p.z) - PW);
  // Boom length is measured from the eye, not the closest body point. Looking
  // up can put an otherwise long, floor-clipped boom beside the boots/body.
  return dx * dx + dy * dy + dz * dz > radius * radius;
}

// These offsets only belong to the local view. Replaying acknowledged input
// must never replay a footfall or put a grounded player into an airborne pose.
function playerResetViewMotion() {
  const m = playerMotion;
  m.stepFrom = m.stepY = m.viewGait = m.viewFall = m.landDepth = 0;
  m.stepAge = PLAYER_STEP_SETTLE;
  m.landAge = 1;
}

function playerViewMotion(dt, scoped, reduced) {
  const m = playerMotion;
  const walking = player.onGround && !player.sliding && !player.swimming && !player.fly;
  const first = !thirdPerson && !scoped && !reduced;
  const speed = walking ? Math.min(1, player.groundSpeed / SPRINT) : 0;
  const gait = speed * PLAYER_VIEW_SWAY * (player.crouching ? 0.38 : 1);
  m.viewGait = first ? m.viewGait + (gait - m.viewGait) * playerAlpha(gait ? 13 : 23, dt) : 0;
  if (m.viewGait < 0.001) m.viewGait = 0;

  // The rise is mandatory even with reduced motion. Only an unscoped first
  // person view arcs a few centimetres above the new eye level before settling.
  m.stepAge = Math.min(PLAYER_STEP_SETTLE, m.stepAge + dt);
  const t = Math.min(1, m.stepAge / PLAYER_STEP_RISE);
  m.stepY = m.stepFrom * (1 - t * t * (3 - 2 * t));
  if (first && m.stepFrom < 0 && m.stepAge < PLAYER_STEP_SETTLE) {
    m.stepY += 0.065 * Math.sin(Math.PI * m.stepAge / PLAYER_STEP_SETTLE) ** 2;
  }
  if (first && walking && m.viewFall > 4.5) {
    m.landDepth = PLAYER_VIEW_SWAY * Math.min(0.085, (m.viewFall - 4.5) * 0.009);
    m.landAge = 0;
  }
  m.viewFall = first && !player.swimming && !player.fly ? Math.max(0, -player.vel.y) : 0;
  m.landAge = first ? Math.min(1, m.landAge + dt / 0.16) : 1;
  const dip = m.landAge < 1 ? m.landDepth * Math.sin(Math.PI * m.landAge) ** 2 : 0;
  return m.stepY - dip - Math.cos(2 * player.walkPhase) * 0.033 * m.viewGait;
}

function updateCamera(dt = 1 / 60) {
  dt = playerDt(dt);
  const m = playerMotion;
  const playerQueued = typeof BC !== 'undefined' && BC.flags && BC.flags.queued;
  if (playerQueued) {
    playerResetViewMotion();
    // Give waiting players a clear gentle overhead view over an active combatant or map center.
    let focusX = WORLD / 2, focusY = 24, focusZ = WORLD / 2;
    let found = false;
    if (typeof net !== 'undefined' && net && net.players) {
      for (const r of net.players.values()) {
        if (r && r.hp > 0 && !r.queued && r.group && r.group.visible) {
          focusX = r.x; focusY = r.y + 1.5; focusZ = r.z;
          found = true;
          break;
        }
      }
    }
    if (!found) focusY = Math.max(16, (typeof terrainHeight === 'function' ? terrainHeight(Math.floor(focusX), Math.floor(focusZ)) : 16) + 2);
    const orbit = performance.now() * 0.00022;
    const dist = 16;
    camera.position.set(focusX + Math.sin(orbit) * dist, focusY + 11, focusZ + Math.cos(orbit) * dist);
    camera.lookAt(focusX, focusY, focusZ);
    camera.updateMatrixWorld(true);
    if (localAvatar) localAvatar.visible = false;
    return;
  }
  const reduced = playerReducedMotion && playerReducedMotion.matches;
  const scoped = typeof isScopeActive === 'function' && isScopeActive();
  const eyeDrop = player.crawl ? 1.12*player.crawl : playerBodyHeight() < PH ? PLAYER_STANCE_DROP : 0;
  m.eyeDrop += (eyeDrop - m.eyeDrop) * playerAlpha(reduced ? 24 : 16, dt);
  // Shrinking is immediate for clearance; rising can ease only after the
  // standing collider fits. A smoothed eye must never remain above a low roof.
  const teleported = m.cameraAnchor.distanceToSquared(player.pos) > 16;
  if (!m.cameraReady || teleported || !alive || m.suspended) playerResetViewMotion();
  const extra = alive && !m.suspended ? playerViewMotion(dt, scoped, reduced) : 0;
  let eyeY = player.pos.y + Math.max(0.35, Math.min(playerBodyHeight() - 0.1, playerEyeHeight() + extra));
  if (m.stepFrom > 0 && m.stepY > 0 && !scoped && !reduced) {
    const eased = player.pos.y + playerEyeHeight() + extra;
    if (eased > eyeY && !cameraBlocked(player.pos.x, eased, player.pos.z)) eyeY = eased;
  }
  const cp = Math.cos(player.pitch), sp = Math.sin(player.pitch);
  const fx = -Math.sin(player.yaw) * cp;
  const fy = sp;
  const fz = -Math.cos(player.yaw) * cp;

  // Normal third person is over the right shoulder. Sweep the entire offset,
  // including its lateral/vertical framing, rather than adding it after collision.
  // Mouse angles stay raw; steep downward viewing gets a parallax solve after the sweep.
  // Far enough right and high enough that the held weapon and right arm stay
  // in view instead of hiding behind the torso.
  const ox = -fx * 3.4 + Math.cos(player.yaw) * 1.15;
  const oy = -fy * 3.4 + 0.35;
  const oz = -fz * 3.4 - Math.sin(player.yaw) * 1.15;
  const length = Math.hypot(ox, oy, oz);
  const dx = ox / length, dy = oy / length, dz = oz / length;
  let clear = 0;
  // First-person turns have no shoulder boom to sweep. Keep checking the
  // return trip when switching back from third person.
  if (!scoped && (thirdPerson || player.form || m.cameraDistance > 0) && !cameraBlocked(player.pos.x, eyeY, player.pos.z)) {
    const steps = Math.ceil(length / 0.1);
    for (let i = 1; i <= steps; i++) {
      const t = length * i / steps;
      if (cameraBlocked(player.pos.x + dx * t, eyeY + dy * t, player.pos.z + dz * t)) {
        let hi = t;
        for (let j = 0; j < 7; j++) {
          const mid = (clear + hi) * 0.5;
          if (cameraBlocked(player.pos.x + dx * mid, eyeY + dy * mid, player.pos.z + dz * mid)) hi = mid;
          else clear = mid;
        }
        clear = Math.max(0, clear - 0.025);
        break;
      }
      clear = t;
    }
  }

  const target = (thirdPerson||player.form) && !scoped ? clear : 0;
  if (scoped || !m.cameraReady || teleported) {
    // The opaque optic masks this immediate eye transition, including dt=0 shot
    // syncs. Keep the V preference so releasing aim eases back to its prior view.
    m.cameraDistance = target;
    m.cameraReady = true;
  } else {
    m.cameraDistance += (target - m.cameraDistance) * playerAlpha(reduced ? 28 : (thirdPerson ? 11 : 18), dt);
    // Collision retracts immediately; opening space and view changes ease out/in.
    m.cameraDistance = Math.min(m.cameraDistance, clear);
    if (Math.abs(m.cameraDistance - target) < 0.003) m.cameraDistance = target;
  }
  m.cameraAnchor.copy(player.pos);
  player.cameraDistance = m.cameraDistance;
  // Side travel stays inside the standing body. Roll around the aim axis,
  // never feed a walking oscillation into the player's pitch or yaw.
  const sway = m.cameraDistance === 0 ? Math.sin(player.walkPhase) * m.viewGait : 0;
  camera.position.set(player.pos.x + dx * m.cameraDistance + Math.cos(player.yaw) * 0.037 * sway,
    eyeY + dy * m.cameraDistance, player.pos.z + dz * m.cameraDistance - Math.sin(player.yaw) * 0.037 * sway);
  camera.rotation.set(player.pitch, player.yaw, -0.0065 * sway);
  const groundMarker = BC.api && BC.api.groundMarker;
  if (thirdPerson && !scoped && player.pitch < -Math.PI / 4 && m.cameraDistance > 0.01 && groundMarker) {
    const ground = groundMarker.surfaceAt(player.pos.x, player.pos.y, player.pos.z, false);
    if (ground && ground.y < eyeY - 0.05) {
      // Keep the camera physically on the shoulder. Converge its centre ray
      // toward an eye-centred ground target instead of moving the camera or
      // painting a false crosshair. At ~83 degrees down the target is exactly
      // beneath the feet, despite the lateral shoulder offset. Shooting and
      // building already consume this same camera ray, so they stay aligned.
      const t = Math.max(0, Math.min(1, (-player.pitch - Math.PI / 4) / (Math.PI * 0.46 - Math.PI / 4)));
      const weight = t * t * (3 - 2 * t);
      const floorY = ground.y;
      const cameraReach = (camera.position.y - floorY) / -fy;
      const eyeReach = (eyeY - floorY) / -fy;
      const aimX = player.pos.x + fx * eyeReach * (1 - weight);
      const aimZ = player.pos.z + fz * eyeReach * (1 - weight);
      playerCameraAimTarget.set(camera.position.x + fx * cameraReach, floorY, camera.position.z + fz * cameraReach);
      playerCameraAimTarget.x += (aimX - playerCameraAimTarget.x) * weight;
      playerCameraAimTarget.z += (aimZ - playerCameraAimTarget.z) * weight;
      camera.lookAt(playerCameraAimTarget);
    }
  }
  camera.updateMatrixWorld(true);
  if (localAvatar) localAvatar.visible = playerAvatarCameraVisible(scoped);
}

const keys = Object.create(null);
const SOLID_AT = (x, y, z) => {
  const b = getBlock(x, y, z);
  return b !== AIR && b !== WATER;
};
const playerSweepBox = { x: 0, y: 0, z: 0, w: PW, h: PH, ignoreDragonIndex: -1 };

function playerBodyHeight(body = player) {
  return body && Number.isFinite(body.bodyHeight) ? Math.max(.6, Math.min(PH, body.bodyHeight)) : PH;
}

function playerEyeHeight() {
  return Math.min(1.62 - playerMotion.eyeDrop, playerBodyHeight() - 0.1);
}

function playerCanStand(extra = 0, body = player) {
  return !collides(body.pos.x, body.pos.y, body.pos.z, PH + Math.max(0, extra));
}

function playerSetLowStance(wanted, body = player) {
  if(body.form || body.crawl || body.prone)return;
  const low = !!wanted || !playerCanStand(0, body);
  body.bodyHeight = low ? PLAYER_CROUCH_HEIGHT : PH;
  body.crouching = low;
}

function playerCapHorizontal(limit, body = player) {
  const v = body.vel;
  const speed = Math.hypot(v.x, v.z);
  if (speed > limit) { v.x *= limit / speed; v.z *= limit / speed; }
}

function collides(px, py, pz, height = playerBodyHeight()) {
  const box = playerSweepBox;
  box.w = PW;
  box.x = px; box.y = py; box.z = pz; box.h = height;
  box.ignoreDragonIndex = playerIgnoredDragonIndex();
  const phys = BC.api && BC.api.physics;
  const voxelOverlap = phys && (typeof phys.overlapsVoxels === 'function' ? phys.overlapsVoxels : phys.overlaps);
  if (typeof voxelOverlap === 'function') {
    if (voxelOverlap.call(phys, box)) return true;
  } else {
    const minX = Math.floor(px - PW + PLAYER_EPS), maxX = Math.floor(px + PW - PLAYER_EPS);
    const minY = Math.floor(py + PLAYER_EPS), maxY = Math.floor(py + height - PLAYER_EPS);
    const minZ = Math.floor(pz - PW + PLAYER_EPS), maxZ = Math.floor(pz + PW - PLAYER_EPS);
    for (let x = minX; x <= maxX; x++)
      for (let y = minY; y <= maxY; y++)
        for (let z = minZ; z <= maxZ; z++)
          if (SOLID_AT(x, y, z)) return true;
  }
  return playerOverlapsSolidDragon(box);
}

const peerSweepBox = { ...playerSweepBox };
function moveAxis(axis, amount, body = player) {
  if (!Number.isFinite(amount) || amount === 0) return false;
  const p = body.pos;
  const height = playerBodyHeight(body);
  const phys = BC.api && BC.api.physics;
  if (phys && typeof phys.moveAxis === 'function') {
    const box = body === player ? playerSweepBox : peerSweepBox;
    box.w = body.form===FORM_BLOCK ? .5 : PW;
    box.x = p.x; box.y = p.y; box.z = p.z; box.h = height;
    box.ignoreDragonIndex = playerIgnoredDragonIndex();
    const hit = phys.moveAxis(box, axis, amount);
    p[axis] = box[axis];
    return hit;
  }
  const ex = p.x + (axis === 'x' ? amount : 0);
  const ey = p.y + (axis === 'y' ? amount : 0);
  const ez = p.z + (axis === 'z' ? amount : 0);
  const minX = Math.floor(Math.min(p.x, ex) - PW + PLAYER_EPS);
  const maxX = Math.floor(Math.max(p.x, ex) + PW - PLAYER_EPS);
  const minY = Math.floor(Math.min(p.y, ey) + PLAYER_EPS);
  const maxY = Math.floor(Math.max(p.y, ey) + height - PLAYER_EPS);
  const minZ = Math.floor(Math.min(p.z, ez) - PW + PLAYER_EPS);
  const maxZ = Math.floor(Math.max(p.z, ez) + PW - PLAYER_EPS);
  const edge = p[axis] + (axis === 'y' ? (amount > 0 ? height : 0) : (amount > 0 ? PW : -PW));
  let allowed = amount;
  // Sweep all crossed voxels and stop exactly at the first face, not a frame-sized gap.
  for (let x = minX; x <= maxX; x++)
    for (let y = minY; y <= maxY; y++)
      for (let z = minZ; z <= maxZ; z++) {
        if (!SOLID_AT(x, y, z)) continue;
        const face = axis === 'x' ? x : axis === 'y' ? y : z;
        const gap = face + (amount < 0 ? 1 : 0) - edge;
        if (amount > 0 && gap >= -PLAYER_EPS && gap < allowed) allowed = Math.max(0, gap);
        if (amount < 0 && gap <= PLAYER_EPS && gap > allowed) allowed = Math.min(0, gap);
      }
  p[axis] += allowed;
  return allowed !== amount;
}

function playerSupportHeight(px, py, pz, inset = 0, body = player, depth = 0.045) {
  const w = PW - inset;
  const phys = BC.api && BC.api.physics;
  if (phys && typeof phys.supportAt === 'function') {
    const floor = phys.supportAt(px, py, pz, w, depth);
    // Feet remain the origin for both heights. Validate the CURRENT body at
    // the candidate floor, not an imaginary 1.8 m standing box.
    return Number.isFinite(floor) && floor >= py - depth && !collides(px, floor, pz, playerBodyHeight(body)) ? floor : -Infinity;
  }
  let height = -Infinity;
  for (let x = Math.floor(px - w + PLAYER_EPS); x <= Math.floor(px + w - PLAYER_EPS); x++)
    for (let z = Math.floor(pz - w + PLAYER_EPS); z <= Math.floor(pz + w - PLAYER_EPS); z++)
      for (let y = Math.floor(py - depth); y <= Math.floor(py - PLAYER_EPS); y++) {
        if (y + 1 <= py + PLAYER_EPS && SOLID_AT(x, y, z)) height = Math.max(height, y + 1);
      }
  return Number.isFinite(height) && height >= py - depth && !collides(px, height, pz, playerBodyHeight(body)) ? height : -Infinity;
}

function playerSettleStep(body, m, floor, effects) {
  const drop = body.pos.y - floor;
  if (drop > 0.045 && effects && m === playerMotion) {
    m.stepFrom = Math.min(1.1, m.stepY + drop);
    m.stepAge = 0;
  }
  body.pos.y = floor;
  body.vel.y = 0;
}

function playerSteerSlide(m, wx, wz, dt) {
  if (!wx && !wz) return;
  const cross = m.slideX * wz - m.slideZ * wx;
  const dot = m.slideX * wx + m.slideZ * wz;
  const angle = Math.atan2(cross, dot);
  const max = PLAYER_SLIDE_TURN * dt;
  if (Math.abs(angle) <= max) {
    m.slideX = wx; m.slideZ = wz;
    return;
  }
  const turn = Math.sign(angle) * max, c = Math.cos(turn), s = Math.sin(turn);
  const x = m.slideX;
  m.slideX = x * c - m.slideZ * s;
  m.slideZ = x * s + m.slideZ * c;
}

// Sample the deceleration curve at the midpoint of this physics step.
function playerSlideSpeed(remaining, dt) {
  const t = Math.min(1, 1 - (remaining - dt / 2) / PLAYER_SLIDE_TIME);
  return PLAYER_SLIDE_SPEED + (PLAYER_SLIDE_END_SPEED - PLAYER_SLIDE_SPEED) * t * t * (3 - 2 * t);
}

function playerSupportedOffset(axis, amount, inset, body) {
  const p = body.pos;
  return Number.isFinite(playerSupportHeight(
    p.x + (axis === 'x' ? amount : 0), p.y, p.z + (axis === 'z' ? amount : 0), inset, body));
}

function sneakDisplacement(axis, amount, body = player) {
  if (!amount) return 0;
  const p = body.pos;
  // If sneak is pressed on the last sliver of an edge, still allow retreat.
  const inset = Number.isFinite(playerSupportHeight(p.x, p.y, p.z, 0.05, body)) ? 0.05 : 0;
  let safe = 0;
  const steps = Math.max(1, Math.ceil(Math.abs(amount) / 0.1));
  for (let i = 1; i <= steps; i++) {
    const next = amount * i / steps;
    if (playerSupportedOffset(axis, next, inset, body)) { safe = next; continue; }
    let unsafe = next;
    for (let j = 0; j < 9; j++) {
      const mid = (safe + unsafe) * 0.5;
      if (playerSupportedOffset(axis, mid, inset, body)) safe = mid;
      else unsafe = mid;
    }
    return safe;
  }
  return amount;
}

// C or Ctrl crouch on foot (either slides during sprint). In flight Ctrl descends and
// C dashes, so Ctrl never counts as crouch while flying.
function playerCrouchHeld() {
  return !!(keys['KeyC'] || (!player.fly && (keys['ControlLeft'] || keys['ControlRight'])));
}

function playerGravity(dt, gravity, terminal, body) {
  const start = Math.max(-terminal, body.vel.y);
  const fallTime = Math.min(dt, Math.max(0, (start + terminal) / gravity));
  body.vel.y = Math.max(-terminal, start - gravity * dt);
  return start * fallTime - 0.5 * gravity * fallTime * fallTime - terminal * (dt - fallTime);
}

// Match modes may scale gravity (Low Gravity). Jumps get higher and floatier.
function playerModeGravity() {
  try {
    const def = BC.api && BC.api.modes && BC.api.modes.activeDef;
    const g = def && Number(def.gravity);
    return g > 0.1 && g <= 2 ? g : 1;
  } catch (e) { return 1; }
}

function playerJumpGravity(dt, body, m, space) {
  const GRAVITY = BASE_GRAVITY * playerModeGravity();
  // Only a manual ground jump owns the hold-to-jump-higher window.
  if (!space || body.fly || body.swimming || body.vel.y <= 0) m.jumpHold = 0;
  const delay = Math.min(dt, Math.max(0, m.jumpHold - (PLAYER_JUMP_HOLD_TIME - PLAYER_JUMP_HOLD_DELAY)));
  let dy = delay > 0 ? playerGravity(delay, GRAVITY, 56, body) : 0;
  m.jumpHold = Math.max(0, m.jumpHold - delay);
  dt -= delay;
  const held = Math.min(dt, m.jumpHold);
  if (held > 0) dy += playerGravity(held, GRAVITY * PLAYER_JUMP_HOLD_GRAVITY, 56, body);
  m.jumpHold = Math.max(0, m.jumpHold - held);
  const rest = dt - held;
  if (rest > 0) dy += playerGravity(rest, GRAVITY * (body.vel.y < 0 ? PLAYER_FALL_GRAVITY : 1), 56, body);
  return dy;
}

function consumePlayerJump(player, playerMotion, space) {
  if (!playerCanStand(PLAYER_JUMP_CLEARANCE, player)) return false;
  const carry = player.sliding || playerMotion.slideTime > 0 || playerMotion.airCarry > WALK;
  if (player.sliding || playerMotion.slideTime > 0) { player.vel.x *= PLAYER_SLIDE_HOP; player.vel.z *= PLAYER_SLIDE_HOP; }
  playerCapHorizontal(PLAYER_MOMENTUM_CAP, player);
  playerMotion.airCarry = carry ? Math.hypot(player.vel.x, player.vel.z) : 0;
  playerMotion.waterJump = playerMotion.wet;
  const heavy=roleOf(player).id==='heavy';
  playerMotion.jumpHold = space && !heavy ? PLAYER_JUMP_HOLD_TIME : 0;
  // Latch the cancellation until C is released. Re-reading held C in
  // the next 1/120 slice must not undo the jump and shrink the body again.
  playerMotion.crouchJumpLock = true;
  player.bodyHeight = PH;
  player.crouching = player.sliding = false;
  playerMotion.jumpBuffer = playerMotion.coyote = playerMotion.slideTime = 0;
  player.vel.y = heavy ? Math.sqrt(2*BASE_GRAVITY*1.8) : JUMP_V;
  player.onGround = false;
  return true;
}

// Retry only the distance left at contact, before cancelling axis velocity.
// Both axes share one height limit; a diagonal corner cannot give two lifts.
function playerTryStep(body, axis, remaining, intent, limitY) {
  const phys = BC.api.physics, p = body.pos;
  if (!(limitY > p.y) || Math.sign(remaining) * intent < 0.1 || !phys?.tryStepUp ||
      !Number.isFinite(playerSupportHeight(p.x, p.y, p.z, 0, body))) return false;
  const box = body === player ? playerSweepBox : peerSweepBox;
  box.x = p.x; box.y = p.y; box.z = p.z; box.h = playerBodyHeight(body); box.w=PW;
  box.ignoreDragonIndex = playerIgnoredDragonIndex();
  if (!phys.tryStepUp(box, axis, remaining, limitY)) return false;
  p.set(box.x, box.y, box.z);
  return true;
}

function isInWater(body = player, m = playerMotion, effects = true) {
  const phys = BC.api && BC.api.physics;
  const head = Math.min(1.45, playerBodyHeight(body) - 0.15);
  const pos = body.pos;
  let wet;
  if (phys && typeof phys.isInWaterAt === 'function') {
    wet = phys.isInWaterAt(pos.x, pos.y + 0.15, pos.z) || phys.isInWaterAt(pos.x, pos.y + head, pos.z);
  } else {
    const b1 = getBlock(pos.x, pos.y + 0.15, pos.z);
    const b2 = getBlock(pos.x, pos.y + head, pos.z);
    wet = b1 === WATER || b2 === WATER;
  }
  if (effects && wet && !m.wet) {
    const now = BC.now();
    if (now - playerSplashAt > 320) {
      playerSplashAt = now;
      BC.emit('sfx', {
        kind: 'splash',
        position: { x: pos.x, y: pos.y + 0.15, z: pos.z },
        volume: 0.55
      });
    }
  }
  m.wet = wet;
  return wet;
}

/** Pull the player back inside the active mode arena and kill outward velocity. */
function clampPlayerArena(vel, body = player) {
  const modes = BC.api && BC.api.modes;
  const arena = modes && modes.arena;
  if (!arena || !arena.active || !(arena.radius > 0) || typeof arena.clamp !== 'function') return false;
  const beforeX = body.pos.x, beforeZ = body.pos.z;
  if (!arena.clamp(body.pos)) return false;
  const ox = beforeX - arena.cx, oz = beforeZ - arena.cz;
  const len = Math.hypot(ox, oz);
  if (len < 0.0001) return true;
  const nx = ox / len, nz = oz / len;
  const outward = vel.x * nx + vel.z * nz;
  if (outward > 0) {
    vel.x -= outward * nx;
    vel.z -= outward * nz;
  }
  return true;
}

function updatePlayer(dt) {
  if (playerWorldBusy()) {
    if (!playerMotion.suspended) playerReleaseMovementInputs();
    playerMotion.suspended = true;
    return;
  }
  const killcam = BC.api && BC.api.killcam;
  if (killcam && killcam.active) {
    // The kill cam owns the camera and the corpse; do not integrate gravity.
    player.vel.set(0, 0, 0);
    player.groundSpeed = 0;
    player.sprinting = player.sliding = player.swimming = false;
    player.crouching = playerBodyHeight() < PH;
    player.boosting = player.dashing = false;
    playerMotion.jumpBuffer = playerMotion.coyote = playerMotion.slideTime = 0;
    playerResetJumpWaterState();
    jumpQueued = slideQueued = false;
    return;
  }
  const riding = BC.api && BC.api.riding;
  if (riding && riding.active) {
    // 46-riding writes the saddle position every frame.
    player.fly = false;
    player.vel.set(0, 0, 0);
    player.onGround = false;
    player.groundSpeed = 0;
    player.sprinting = player.sliding = player.swimming = false;
    player.crouching = playerBodyHeight() < PH;
    player.boosting = player.dashing = false;
    playerMotion.jumpBuffer = playerMotion.coyote = playerMotion.slideTime = 0;
    playerResetJumpWaterState();
    jumpQueued = slideQueued = false;
    return;
  }
  if (!alive || (BC.flags && BC.flags.queued)) { resetPlayerMotion(); return; }
  dt = playerDt(dt);
  if (dt <= 0) return;
  const cmd = playerReadCommand();
  if (typeof roomPredictInput === 'function' && roomPredictInput(dt, cmd)) return;
  roleQueued=0;
  jumpQueued = slideQueued = false;
  playerStepMotion(player, playerMotion, cmd, dt, true, BC.api.jetpack);
  if (player.pos.y < -10) respawn();
}

function playerReadCommand() {
  const armed = combatMode && !combatQuickBuilding();
  const crouch = playerCrouchHeld();
  // A short touch is a crouch even with the stick fully forward. A long
  // press, like a quick Shift+C, is consumed by exactly one simulation tick.
  const sprint = !!(keys.ShiftLeft || keys.ShiftRight) && !(crouch && BC.api.touch?.playing);
  const spin = armed && currentWeapon().infinite ? Math.round(BC_WEAPON_RULES.power(gun,performance.now())*7) : 0;
  return { action:roleQueued, ix: Number(!!keys.KeyD) - Number(!!keys.KeyA), iz: Number(!!keys.KeyW) - Number(!!keys.KeyS),
    yaw: player.yaw, pitch: player.pitch, jump: jumpQueued, space: !!keys.Space, crouch, slide: slideQueued,
    sprint, descend: !!(keys.ControlLeft || keys.ControlRight),
    aim: armed && gun.aimRequested, weapon: gun.index,
    // Keep sending the step bit so room hosts and local prediction agree.
    autoJump: true, spin, moveScale: armed ? (currentWeapon().moveScale || 1) - spin*.2/7 : 1 };
}

// The same integrator drives local input, host-owned peers and reconciliation.
// Its caller owns input edges, life transitions and audiovisual side effects.
function playerStepMotion(player, m, cmd, dt, effects, jet) {
  const v = player.vel;
  const phys = BC.api && BC.api.physics;
  if (jet) player.fly = !!jet.active;
  player.boosting = !!(player.fly && jet && jet.boosting);
  player.dashing = !!(player.fly && jet && jet.dashing);
  if (!Number.isFinite(v.x)) v.x = 0;
  if (!Number.isFinite(v.y)) v.y = 0;
  if (!Number.isFinite(v.z)) v.z = 0;
  const role=roleOf(player),wasLow=player.prone||player.crawl;
  if(roleBeginStep(player,m,cmd,dt,effects))return;
  const crawling=wasLow||player.crawl||player.prone;
  if (cmd.jump && !crawling && !player.form) {
    m.jumpBuffer = JUMP_BUFFER;
    // A fresh keydown also covers release/re-press between physics frames.
    // It ends the old hold window; only consuming a legal jump opens a new one.
    m.jumpHold = 0;
    m.waterExitLock = false;
  }
  const crouch = !crawling && cmd.crouch;
  const space = !crawling && cmd.space;
  if (!space) { m.jumpHold = 0; m.waterExitLock = false; }
  const shift = cmd.sprint && !cmd.aim;
  const suitSpeed=player.armor>0?EXO.speed:1, pace=role.speed*suitSpeed;
  const aimSpeed = cmd.aim ? WALK * (WEAPONS[cmd.weapon].view === 'sniper-tube' ? 0.4 : 0.6) * cmd.moveScale * pace : Infinity;
  const crouchPressed = crouch && !m.crouchDown;
  const wantsSlide = !crawling && !cmd.aim && (cmd.slide || (crouchPressed && shift));
  m.crouchDown = crouch;
  if (!crouch) m.crouchJumpLock = false;

  const { ix, iz } = cmd;
  const sy = Math.sin(cmd.yaw), cy = Math.cos(cmd.yaw);
  const inputLength = Math.hypot(ix, iz);
  const wx = inputLength ? (-sy * iz + cy * ix) / inputLength : 0;
  const wz = inputLength ? (-cy * iz - sy * ix) / inputLength : 0;
  if(player.form){roleMoveForm(player,m,cmd,dt,wx,wz);return}
  const steps = Math.max(1, Math.ceil(dt / PLAYER_STEP));
  const h = dt / steps;
  let distance = 0;
  let stride = 0;
  let touchedWater = false;

  // Small bounded physics slices resolve contacts/input windows without delaying input.
  for (let i = 0; i < steps; i++) {
    player.boosting = !!(player.fly && jet && jet.boosting);
    player.dashing = !!(player.fly && jet && jet.dashing);
    playerSetLowStance((player.fly ? player.dashing : crouch && !m.crouchJumpLock) || m.slideTime > 0, player);
    const inWater = isInWater(player, m, effects);
    touchedWater = touchedWater || inWater;
    const startSlide = i === 0 && wantsSlide && inputLength > 0 && !player.fly && !inWater &&
      m.slideCooldown <= PLAYER_EPS && m.jumpBuffer <= 0 && !m.crouchJumpLock;
    const reach = startSlide && m.coyote > 0 && v.y <= 0 ? 1 + PLAYER_EPS : 0.045;
    const support = playerSupportHeight(player.pos.x, player.pos.y, player.pos.z, 0, player, reach);
    player.onGround = !player.fly && v.y <= 0 && Number.isFinite(support);
    if (player.onGround) {
      playerSettleStep(player, m, support, effects);
      m.airCarry = 0;
      m.waterJump = false;
      m.jumpHold = 0;
      if (!inWater) m.waterExitLock = false;
    }
    if (v.y <= 0) m.waterJump = false;
    if (!inWater) {
      m.waterJump = false;
      if (m.wasInWater) { m.swim.cool = 0; m.swim.wet = false; }
    }
    m.wasInWater = inWater;
    let surface = inWater && phys && typeof phys.waterSurfaceAt === 'function'
      ? phys.waterSurfaceAt(player.pos.x, player.pos.z, player.pos.y + 0.15) : -Infinity;
    if (inWater && !Number.isFinite(surface) && phys && typeof phys.waterSurfaceAt === 'function') {
      surface = phys.waterSurfaceAt(player.pos.x, player.pos.z, player.pos.y + playerBodyHeight(player) - 0.15);
    }
    const waterDepth = Number.isFinite(surface) ? surface - player.pos.y : 1.5;
    const wading = inWater && player.onGround && waterDepth < 0.9;
    if (player.fly) {
      m.jumpHold = 0;
      m.waterJump = m.waterExitLock = false;
    } else if (inWater && !player.onGround && !m.waterJump && !m.waterExitLock && space &&
        Number.isFinite(surface) && waterDepth <= PLAYER_WATER_JUMP_DEPTH && v.y >= -0.4) {
      // Space at the surface uses the SAME jump as land, including its bounded
      // hold window. It is not locked to a nearby bank. Holding swim-up from
      // depth may launch once on reaching the surface; release before repeating.
      if (consumePlayerJump(player, m, space)) m.waterExitLock = true;
    }
    player.swimming = inWater && !player.fly && !wading && !m.waterJump;

    if (player.fly || player.swimming) {
      m.jumpBuffer = m.coyote = m.slideTime = 0;
      m.jumpHold = 0;
    } else {
      m.coyote = player.onGround ? COYOTE_TIME : Math.max(0, m.coyote - h);
    }
    const moveScale = cmd.moveScale*pace;
    const heavyScale = Math.min(1,cmd.moveScale)*pace;
    if (startSlide && player.onGround) {
      m.slideX = wx; m.slideZ = wz;
      m.slideTime = PLAYER_SLIDE_TIME;
    }
    if (!player.onGround) {
      if (m.slideTime > 0) m.airCarry = Math.min(PLAYER_MOMENTUM_CAP, Math.hypot(v.x, v.z));
      m.slideTime = 0;
    }
    if (m.jumpBuffer > 0 && m.coyote > 0 && !player.fly && !player.swimming) consumePlayerJump(player, m, space);
    // Jump/knockback can never launch the player above a fair rocket jump.
    if (!player.fly && v.y > PLAYER_UPWARD_CAP) v.y = PLAYER_UPWARD_CAP;
    player.sliding = m.slideTime > 0;
    playerSetLowStance((player.fly ? player.dashing : crouch && !m.crouchJumpLock) || player.sliding, player);
    const flightCap = jet && Number.isFinite(jet.speedCap) ? jet.speedCap : FLY * 2;
    // Preserve the slide itself. On its first free step, cap both carried
    // momentum and the movement target, including diagonal and airborne input.
    const limit = player.sliding || player.fly ? Infinity : aimSpeed;
    playerCapHorizontal(Math.min(limit, player.fly ? flightCap : PLAYER_MOMENTUM_CAP), player);

    const sprinting = shift && inputLength > 0 && !player.crouching && !inWater && player.onGround;
    const flightSpeed = jet && Number.isFinite(jet.boostSpeed) ? jet.boostSpeed : FLY * 1.65;
    const baseAirWalk = WALK * heavyScale;
    const airSpeed = m.airCarry > baseAirWalk ? Math.min(PLAYER_MOMENTUM_CAP * heavyScale, m.airCarry) : baseAirWalk;
    const speed = player.fly ? ((jet ? player.boosting : shift) ? flightSpeed : FLY)
      : crawling ? 1.5*moveScale : inWater ? PLAYER_WATER_SPEED * heavyScale : player.onGround ? (player.crouching ? SNEAK : sprinting ? SPRINT : WALK) * moveScale
        : (player.crouching && !m.airCarry ? SNEAK * heavyScale : airSpeed);
    const targetSpeed = Math.min(speed, limit);
    let tx = wx * targetSpeed, tz = wz * targetSpeed;
    if (player.sliding) {
      playerSteerSlide(m, wx, wz, h);
      // Integrate the speed curve at the midpoint. A second layer of velocity
      // damping would lengthen the slide and make steering feel delayed.
      const slideSpeed = playerSlideSpeed(m.slideTime, h) * Math.min(1,cmd.moveScale)*role.slide/7.5*suitSpeed;
      tx = v.x = m.slideX * slideSpeed; tz = v.z = m.slideZ * slideSpeed;
    } else if (player.dashing && jet) {
      tx = jet.dashX * jet.dashSpeed; tz = jet.dashZ * jet.dashSpeed;
    }
    const reversing = v.x * wx + v.z * wz < -0.1;
    const rate = player.sliding ? 14 : player.fly ? (player.dashing ? 16 : 11) : inWater ? 18
      : player.onGround ? (!inputLength || reversing || crouch ? 40 : 34)
        : (inputLength ? PLAYER_AIR_ACCEL : m.airCarry > WALK ? 0.35 : 1.5);
    const k = playerAlpha(rate, h);
    // Integrate exponential damping analytically, including distance travelled.
    let mx = tx * h + (v.x - tx) * k / rate;
    let mz = tz * h + (v.z - tz) * k / rate;
    v.x += (tx - v.x) * k;
    v.z += (tz - v.z) * k;

    let my = 0;
    if (exoJet(player,space&&!inWater&&!player.fly,h)) {
      m.jumpHold=m.jumpBuffer=m.coyote=0;
      v.y=EXO.rise;
      my=v.y*h;
    } else if (player.fly) {
      // Shift is exclusively boost; C is exclusively dash/low pose. Space
      // wins even if all three are held. Only held Ctrl requests descent.
      const ascend = jet && Number.isFinite(jet.ascendSpeed) ? jet.ascendSpeed : FLY * (shift ? 1.25 : 1);
      const targetY = space ? ascend : cmd.descend ? -FLY : 0;
      v.y = Math.max(-FLY, Math.min(ascend, v.y));
      const ky = playerAlpha(11, h);
      my = targetY * h + (v.y - targetY) * ky / 11;
      v.y += (targetY - v.y) * ky;
    } else if (inWater && m.waterJump) {
      // A supported wading jump or normal surface jump is not a swim stroke.
      // Keep its finite rising impulse instead of capping it back to 4 m/s in
      // the next slice; descending/re-entering water restores normal buoyancy.
      my = playerJumpGravity(h, player, m, space);
    } else if (inWater) {
      if (phys && typeof phys.resolvePlayerWater === 'function') {
        my = phys.resolvePlayerWater(h, space, crouch && !space, player, m.swim);
      } else {
        const targetY = space ? 4.4 : crouch ? -3.4 : 0;
        const ky = playerAlpha(7, h);
        my = targetY * h + (v.y - targetY) * ky / 7;
        v.y += (targetY - v.y) * ky;
      }
    } else if (!player.onGround) {
      my = playerJumpGravity(h, player, m, space);
    }

    if (moveAxis('y', my, player)) {
      player.onGround = my < 0 && !player.fly;
      v.y = 0;
      m.jumpHold = 0;
      m.waterJump = false;
      if (player.onGround && m.jumpBuffer > 0 && !player.swimming) consumePlayerJump(player, m, space);
    } else if (my > 0) player.onGround = false;
    if ((player.fly||player.jetActive) && player.pos.y > PLAYER_FLIGHT_CEILING) {
      player.pos.y = PLAYER_FLIGHT_CEILING;
      v.y = Math.min(0, v.y);
    }

    const protectEdge = !crawling && player.crouching && player.onGround && !player.sliding && !inWater;
    const startX = player.pos.x, startZ = player.pos.z, startY = player.pos.y;
    const stepLimit = cmd.autoJump && player.onGround && (crawling || (!crouch && !player.crouching)) && !player.sliding &&
      !inWater && !player.fly && !space && inputLength ? startY + 1 : startY;
    if (protectEdge) {
      const safeX = sneakDisplacement('x', mx, player);
      if (Math.abs(safeX - mx) > PLAYER_EPS) { v.x = 0; m.slideTime = 0; }
      mx = safeX;
    }
    if (moveAxis('x', mx, player) && !playerTryStep(player, 'x', mx - (player.pos.x - startX), wx, stepLimit)) {
      v.x = 0; m.slideTime = 0;
      if (player.dashing && jet && typeof jet.cancelDash === 'function') jet.cancelDash();
    }
    if (protectEdge) {
      const safeZ = sneakDisplacement('z', mz, player);
      if (Math.abs(safeZ - mz) > PLAYER_EPS) { v.z = 0; m.slideTime = 0; }
      mz = safeZ;
    }
    if (moveAxis('z', mz, player) && !playerTryStep(player, 'z', mz - (player.pos.z - startZ), wz, stepLimit)) {
      v.z = 0; m.slideTime = 0;
      if (player.dashing && jet && typeof jet.cancelDash === 'function') jet.cancelDash();
    }
    if (effects && m === playerMotion && player.pos.y > startY) {
      m.stepFrom = Math.max(-1.15, m.stepY - (player.pos.y - startY));
      m.stepAge = 0;
    }
    const boundX = Math.max(1.2, Math.min(WORLD - 1.2, player.pos.x));
    const boundZ = Math.max(1.2, Math.min(WORLD - 1.2, player.pos.z));
    const worldHit = boundX !== player.pos.x || boundZ !== player.pos.z;
    if (boundX !== player.pos.x) { player.pos.x = boundX; v.x = 0; }
    if (boundZ !== player.pos.z) { player.pos.z = boundZ; v.z = 0; }
    const arenaHit = clampPlayerArena(v, player);
    if (arenaHit || worldHit) {
      m.slideTime = 0;
      if (player.dashing && jet && typeof jet.cancelDash === 'function') jet.cancelDash();
    }
    if (player.onGround) {
      // Follow one real stair at a time. A jump or a deeper ledge still uses
      // gravity, and the destination must fit the entire crouched body.
      const follow = m.slideTime > 0 && !inWater;
      const floor = playerSupportHeight(player.pos.x, player.pos.y, player.pos.z, 0, player, follow ? 1 + PLAYER_EPS : 0.045);
      if (!Number.isFinite(floor)) player.onGround = false;
      else if (follow && floor < player.pos.y) playerSettleStep(player, m, floor, effects);
    }
    if (!player.onGround && !player.fly && m.slideTime > 0) {
      m.airCarry = Math.min(PLAYER_MOMENTUM_CAP, Math.hypot(v.x, v.z));
      m.slideTime = 0;
    }
    if (!player.onGround && !player.fly && !player.swimming && m.airCarry > 0) {
      m.airCarry = Math.min(m.airCarry, Math.hypot(v.x, v.z)) * Math.exp(-0.35 * h);
    }
    const travelled = Math.hypot(player.pos.x - startX, player.pos.z - startZ);
    distance += travelled;
    stride += travelled * (player.onGround && !player.sliding ? 1 : 0.2);
    m.jumpBuffer = Math.max(0, m.jumpBuffer - h);
    m.slideCooldown = player.sliding ? (BC.api.rules?.stats(player)?.slideGap ?? role.gap) : Math.max(0, m.slideCooldown - h);
    m.slideTime = Math.max(0, m.slideTime - h);
  }
  if (!touchedWater) m.wet = false;
  if(player.armor&&player.onGround)player.jetLeft=EXO.flight;
  player.sliding = m.slideTime > 0;
  player.dashing = !!(player.fly && jet && jet.dashing);
  playerSetLowStance((player.fly ? player.dashing : crouch && !m.crouchJumpLock) || player.sliding, player);
  player.sprinting = shift && !player.crouching && !player.swimming && !player.fly && player.onGround && distance / dt > WALK * 0.75;
  player.groundSpeed = distance / dt * (player.onGround ? 1 : 0.35);
  player.walkPhase = (player.walkPhase + stride * 2.2) % (Math.PI * 2);
}

/* ---------------- block picking ---------------- */
function blockReachOrigin(dir) {
  // Keep the visible crosshair ray, measuring reach at the player's eye plane
  // rather than spending it on the third-person camera boom.
  const origin = camera.position.clone();
  const advance = Math.max(0, (player.pos.x - origin.x) * dir.x +
    (player.pos.y + playerEyeHeight() - origin.y) * dir.y + (player.pos.z - origin.z) * dir.z);
  return origin.addScaledVector(dir, advance);
}

function raycastVoxel(maxDist, originArg, dirArg, sampleBlock = getBlock) {
  let origin = originArg || camera.position;
  let dir = dirArg || camera.getWorldDirection(new THREE.Vector3());
  const dirLength = Math.hypot(dir.x, dir.y, dir.z);
  if (!Number.isFinite(maxDist) || maxDist < 0 || !Number.isFinite(dirLength) || dirLength < 1e-12 ||
      !Number.isFinite(origin.x) || !Number.isFinite(origin.y) || !Number.isFinite(origin.z)) return null;
  if (Math.abs(dirLength - 1) > 1e-12) dir = new THREE.Vector3(dir.x / dirLength, dir.y / dirLength, dir.z / dirLength);
  if (!originArg && !dirArg) origin = blockReachOrigin(dir);

  const crate = BC.api.airdrop?.ray(origin,dir,maxDist) || null;
  if (crate) maxDist=crate.dist;
  if (sampleBlock === getBlock && typeof BC_WASM !== 'undefined' && BC_WASM.ready) {
    const hit = BC_WASM.raycastVoxel(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, maxDist, true);
    return hit ? { x: hit.x, y: hit.y, z: hit.z, nx: hit.nx, ny: hit.ny, nz: hit.nz, dist: hit.dist } : crate;
  }

  let x = Math.floor(origin.x), y = Math.floor(origin.y), z = Math.floor(origin.z);
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || !Number.isSafeInteger(z)) return null;
  const stepX = Math.abs(dir.x) < 1e-12 ? 0 : dir.x > 0 ? 1 : -1;
  const stepY = Math.abs(dir.y) < 1e-12 ? 0 : dir.y > 0 ? 1 : -1;
  const stepZ = Math.abs(dir.z) < 1e-12 ? 0 : dir.z > 0 ? 1 : -1;

  const tdx = stepX === 0 ? Infinity : Math.abs(1 / dir.x);
  const tdy = stepY === 0 ? Infinity : Math.abs(1 / dir.y);
  const tdz = stepZ === 0 ? Infinity : Math.abs(1 / dir.z);

  let tmx = stepX === 0 ? Infinity : (stepX > 0 ? (x + 1 - origin.x) : (origin.x - x)) * tdx;
  let tmy = stepY === 0 ? Infinity : (stepY > 0 ? (y + 1 - origin.y) : (origin.y - y)) * tdy;
  let tmz = stepZ === 0 ? Infinity : (stepZ > 0 ? (z + 1 - origin.z) : (origin.z - z)) * tdz;

  let nx = 0, ny = 0, nz = 0, t = 0;

  // A unit ray can cross |dx| + |dy| + |dz| grid planes per world unit.
  // The generous finite cap only protects malformed, astronomically long calls.
  const maxSteps = Math.min(65536, Math.ceil(maxDist * (Math.abs(dir.x) + Math.abs(dir.y) + Math.abs(dir.z))) + 4);
  for (let i = 0; i < maxSteps; i++) {
    const b = sampleBlock(x, y, z);
    if (b !== AIR && b !== WATER) return { x, y, z, nx, ny, nz, dist: t };
    if (tmx < tmy && tmx < tmz) {
      x += stepX; t = tmx; tmx += tdx; nx = -stepX; ny = 0; nz = 0;
    } else if (tmy < tmz) {
      y += stepY; t = tmy; tmy += tdy; nx = 0; ny = -stepY; nz = 0;
    } else {
      z += stepZ; t = tmz; tmz += tdz; nx = 0; ny = 0; nz = -stepZ;
    }
    if (t > maxDist) return crate;
  }
  return crate;
}

const highlight = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.BoxGeometry(1.004, 1.004, 1.004)),
  new THREE.LineBasicMaterial({ color: 0x101010, transparent: true, opacity: 0.55 })
);
highlight.visible = false;
scene.add(highlight);

let hovered = null;

function updateHover() {
  hovered = raycastVoxel(REACH);
  const preview = hovered || (!combatMode && alive &&
    !(typeof quickBuild !== 'undefined' && quickBuild.active) ? floatingBlockTarget() : null);
  if (preview) {
    highlight.visible = true;
    highlight.position.set(preview.x + 0.5, preview.y + 0.5, preview.z + 0.5);
  } else {
    highlight.visible = false;
  }
}

function markDirty(x, z) {
  const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
  const set = new Set([cx + ',' + cz]);
  if (x % CHUNK === 0) set.add((cx - 1) + ',' + cz);
  if (x % CHUNK === CHUNK - 1) set.add((cx + 1) + ',' + cz);
  if (z % CHUNK === 0) set.add(cx + ',' + (cz - 1));
  if (z % CHUNK === CHUNK - 1) set.add(cx + ',' + (cz + 1));
  for (const key of set) {
    const parts = key.split(',');
    rebuildChunk(parseInt(parts[0], 10), parseInt(parts[1], 10));
  }
}

function blockIntersectsPlayer(bx, by, bz) {
  const p = player.pos;
  return !(bx + 1 <= p.x - PW || bx >= p.x + PW ||
           by + 1 <= p.y || by >= p.y + playerBodyHeight() ||
           bz + 1 <= p.z - PW || bz >= p.z + PW);
}

function canPlacePlayerBlock(x, y, z) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z) ||
      y < 1 || y >= HEIGHT || x < 0 || x >= WORLD || z < 0 || z >= WORLD) return false;
  const current = getBlock(x, y, z);
  return (current === AIR || current === WATER) && !blockIntersectsPlayer(x, y, z) &&
    !(typeof buildVoxelHitsLivingRemote === 'function' && buildVoxelHitsLivingRemote(x, y, z)) &&
    !(typeof buildVoxelHitsSolidDragon === 'function' && buildVoxelHitsSolidDragon(x, y, z));
}

function blockPlacementPathClear(origin, point) {
  const dx = point.x - origin.x, dy = point.y - origin.y, dz = point.z - origin.z;
  const distance = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(distance)) return false;
  if (distance <= PLAYER_EPS) return true;
  const building = BC.api && BC.api.building;
  if (building && typeof building.lineHitsSolidDragon === 'function' &&
      building.lineHitsSolidDragon(origin, point)) return false;
  return !raycastVoxel(distance - PLAYER_EPS, origin, new THREE.Vector3(dx / distance, dy / distance, dz / distance));
}

function blockHitPathClear(hit) {
  if (!hit) return false;
  const direction = camera.getWorldDirection(new THREE.Vector3());
  const origin = blockReachOrigin(direction);
  // Voxel hits expose `dist`. Trace to the contacted face, not the solid
  // block's centre, or the occlusion check rejects the target itself.
  const hitDist = Number.isFinite(hit.dist) ? hit.dist : hit.t;
  const point = Number.isFinite(hitDist) ? origin.clone().addScaledVector(direction, Math.max(0, hitDist))
    : new THREE.Vector3(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
  return blockPlacementPathClear(origin, point);
}

function floatingBlockTarget() {
  const dir = camera.getWorldDirection(new THREE.Vector3());
  const point = blockReachOrigin(dir).addScaledVector(dir, Math.min(FLOATING_BLOCK_DISTANCE, REACH));
  const target = { x: Math.floor(point.x), y: Math.floor(point.y), z: Math.floor(point.z) };
  if (!canPlacePlayerBlock(target.x, target.y, target.z)) return null;
  const eye = new THREE.Vector3(player.pos.x, player.pos.y + playerEyeHeight(), player.pos.z);
  if (Math.hypot(target.x + 0.5 - eye.x, target.y + 0.5 - eye.y, target.z + 0.5 - eye.z) > REACH) return null;
  // Shoulder peeking must not place through nearby cover. Check both the real
  // eye's reach path and the full camera ray, including its skipped boom section.
  if (!blockPlacementPathClear(eye, point) || !blockPlacementPathClear(camera.position, point)) return null;
  return target;
}

function breakBlock() {
  const hit = raycastVoxel(REACH);
  if (!hit || hit.y <= 0 || !blockHitPathClear(hit)) return;
  const broken = getBlock(hit.x, hit.y, hit.z);
  if (!voxelCanBreak(hit.x, hit.y, hit.z, broken)) return;
  setBlock(hit.x, hit.y, hit.z, AIR);
  markDirty(hit.x, hit.z);
  if (broken && broken !== WATER &&
      (typeof UNLIMITED_BUILDING === 'undefined' || !UNLIMITED_BUILDING) && typeof addItem === 'function') {
    addItem(broken, 1);
    toast('+' + (BLOCK_DEFS[broken] ? BLOCK_DEFS[broken].name : 'Block'));
  }
  if (window.__netEdit) window.__netEdit(hit.x, hit.y, hit.z, AIR);
}

function placeBlock() {
  const hit = raycastVoxel(REACH);
  if (hit && !blockHitPathClear(hit)) return;
  const target = hit ? { x: hit.x + hit.nx, y: hit.y + hit.ny, z: hit.z + hit.nz } : floatingBlockTarget();
  if (!target || !canPlacePlayerBlock(target.x, target.y, target.z)) return;
  const tx = target.x, ty = target.y, tz = target.z;
  const type = HOTBAR[selected];
  if (buildItemCount(type) <= 0 || !takeBuildItems(type, 1)) {
    toast('Choose a solid building material');
    return;
  }
  setBlock(tx, ty, tz, type);
  markDirty(tx, tz);
  if (window.__netEdit) window.__netEdit(tx, ty, tz, type);
}

function respawn(assigned) {
  roleReset(player);
  const modes = BC.api.modes;
  let spawn = assigned;
  if (!spawn || !modes?.canSpawnAt(spawn.x, spawn.y, spawn.z)) {
    spawn = modes?.arena.active ? modes.respawnPoint(modes.localTeam) : findSpawn();
  }
  player.pos.set(spawn.x, spawn.y, spawn.z);
  if (Number.isFinite(spawn.yaw)) { player.yaw = spawn.yaw; player.pitch = 0; }
  resetPlayerMotion();
  // Core hook: kill cam, jetpack and net all clear per-life state from this.
  BC.emit('respawn');
}

function findSpawn() {
  const cx = Math.floor(WORLD / 2), cz = Math.floor(WORLD / 2);
  const solidGround = (id) => id === GRASS || id === DIRT || id === SAND ||
    id === SNOW || id === GRAVEL || id === SANDSTONE || id === MUD;

  const isOpen = (x, z, h) => {
    if (!solidGround(getBlock(x, h, z))) return false;
    // headroom plus a little breathing room on all sides
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (let y = h + 1; y <= h + 4; y++) {
          if (isOpaque(x + dx, y, z + dz)) return false;
        }
      }
    }
    return true;
  };

  let best = null;
  for (let r = 0; r < 80 && !best; r++) {
    for (let a = 0; a < 40; a++) {
      const ang = (a / 40) * Math.PI * 2;
      const x = Math.round(cx + Math.cos(ang) * r);
      const z = Math.round(cz + Math.sin(ang) * r);
      if (x < 3 || z < 3 || x > WORLD - 3 || z > WORLD - 3) continue;
      const h = terrainHeight(x, z);
      if (h <= SEA + 1) continue;
      if (isOpen(x, z, h)) {
        best = { x: x + 0.5, y: h + 1.05, z: z + 0.5 };
        break;
      }
    }
  }

  // last resort: pick any dry column, clear whatever is above the head
  if (!best) {
    for (let r = 0; r < 80 && !best; r++) {
      for (let a = 0; a < 40; a++) {
        const ang = (a / 40) * Math.PI * 2;
        const x = Math.round(cx + Math.cos(ang) * r);
        const z = Math.round(cz + Math.sin(ang) * r);
        if (x < 3 || z < 3 || x > WORLD - 3 || z > WORLD - 3) continue;
        const h = terrainHeight(x, z);
        if (h <= SEA + 1) continue;
        for (let y = h + 1; y <= h + 4; y++) {
          for (let dx = -1; dx <= 1; dx++) {
            for (let dz = -1; dz <= 1; dz++) {
              if (isOpaque(x + dx, y, z + dz)) setBlock(x + dx, y, z + dz, AIR);
            }
          }
        }
        best = { x: x + 0.5, y: h + 1.05, z: z + 0.5 };
        break;
      }
    }
  }
  if (!best) best = { x: cx + 0.5, y: 45, z: cz + 0.5 };
  return best;
}

if (BC.api && BC.api.physics) {
  BC.api.physics.playerBodyHeight = playerBodyHeight;
  BC.api.physics.playerCanStand = playerCanStand;
  BC.api.physics.playerEyeHeight = playerEyeHeight;
}
function playerResetLifeState() {
  playerResetJumpWaterState();
  playerMotion.slideCooldown = 0;
  playerMotion.suspended = false;
}
BC.on('preFrame', playerBeforeFrame, -20);
// The hook may be emitted without 80-input's direct reset (world/life owners).
// Clear slide/coyote/velocity as well as the jetpack's held boost/dash keys.
BC.on('inputReset', playerReleaseMovementInputs, 0);
BC.on('death', playerReleaseMovementInputs, 0);
BC.on('respawn', playerResetLifeState, 0);
BC.on('worldReset', playerResetLifeState, 0);
BC.on('worldReady', playerResetLifeState, 0);
BC.on('worldWillReset', playerResetJumpWaterState, 0);
BC.on('modeChanged', playerResetJumpWaterState, 0);
BC.on('worldBusyChanged', (busy) => { if (busy) playerResetJumpWaterState(); }, 0);
BC.flags.playerPhysicsReady = true;
