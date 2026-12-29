/* Browser-hosted WebRTC rooms, shared world state and remote players. */
'use strict';
const NET_SEND_MS = 33;     // ~30 Hz pose sync (down from 50 ms / 20 Hz to cut double-hop P2P latency)
const NET_MAX_EDITS = 6000;
const NET_MAP_CELLS = 65536; // distinct coordinates, independent of the short delta log
const NET_MAX_PEERS = 32;
// One host plus 31 bots can be playing while 31 other humans wait.
// The waiting list uses roster space, never an extra position in a world frame.
const NET_MAX_ROSTER = NET_MAX_PEERS * 2 - 1;
const NET_MODE_WEAPONS = BC_WEAPON_RULES.modes;
const NET_TEAM_MODES = new Set(BC_WEAPON_RULES.teamModes);
function netModeRespawnMs() { return (MODES_BY_ID[net.matchMode] || netAPI('modes')?.activeDef)?.respawnMs || 3200; }
const NET_MAX_FRAME = 32 * 1024;
const NET_INTERP_MS = 55;   // base remote render buffer; scales up dynamically with measured jitter (55-120 ms)
function netInterpDelay() {
  const j = Number.isFinite(net.jitter) ? net.jitter : 0;
  return Math.max(NET_INTERP_MS, Math.min(120, Math.round(NET_INTERP_MS + j * 1.4)));
}
const NET_PEER_TIMEOUT = 16000;
const NET_HOST_HOLD_MS = 60000;
const NET_BREATH_COS = Math.cos(32 * Math.PI / 180);
const NET_EDIT_RATE = 128;
const NET_EDIT_BURST = 192;
const NET_EDIT_BATCH = 64;
const NET_EDIT_FLIGHT_LIMIT = 16;
const NET_DRAGON_META = ['kind', 'type', 'role', 'routeFamily', 'size', 'rideable', 'ambient', 'indestructible', 'invulnerable'];
const NET_DRAGON_ROUTE_FIELDS = ['rx', 'rz', 'rotation', 'period', 'direction', 'tiltX', 'tiltZ', 'phase', 'flap', 'glide', 'swayPeriod', 'centerMode'];
const NET_DRAGON_CATALOG_BOUNDS = ['minCX', 'maxCX', 'minCZ', 'maxCZ', 'minAltitude', 'maxAltitude'];

const net = {
  mode: null,            // null | 'mqtt' (WebRTC room)
  id: null, ticket: '', seatTickets: new Map(), sessionRejectAt: 0, online: false, players: new Map(),
  lastSent: 0, warned: false,
  room: '',
  ping: 0, jitter: 0, lastPong: 0, lastRx: 0,
  seq: 0, stateSeq: 0, rxSeq: new Map(), pingTimer: null,
  desync: false, sendBlockedUntil: 0, flushTimer: null,
  packetCount: 0, lastPacketAt: 0, lastPingReplyAt: 0,
  hostId: null, ownerId: null, hostTerm: 0, successors: [],
  generation: 0, seed: null, matchMode: null, epoch: '',
  session: 0, onlineAt: 0,
  pingSeq: 0, pings: new Map(), eventSeq: 0, shotId: '',
  configTask: null, configPending: false, configVersion: 0, appliedVersion: 0,
  configError: false, localReset: false, applyingConfig: false,
  pendingEdits: new Map(), editHistory: new Map(), editSeq: new Map(),
  authPlayers: new Map(), rides: new Map(), dragonCatalog: new Map(), seenHits: new Set(), seenKills: new Set(),
  killContext: null, damageContext: null, forceRideable: false,
  localLife: 0, healthSid: -1, pingSource: '', authorityReady: false,
  localWorldReset: false, seenShots: new Set(),
  pendingConfig: null, editOut: new Map(), editTokens: NET_EDIT_BURST, editAt: 0,
  editInFlight: new Map(), matchScores: { red: 0, blue: 0 }, scoreSeq: -1,
  botSettings: null,
  joinQueue: []          // ordered list of human peer ids waiting for an active seat
};

// Host-side room state. The transport itself lives in 91-room.js.
const mqtt = {
  clientId: null, room: '', tick: null, lastRosterAt: 0, lastJoinAt: 0,
  pendingStates: new Map(), stateTimer: null, stateFlushAt: 0, historyJobs: new Map(),
  graceTimers: new Map(), limiters: new Map(), wireSeq: 0, editSerial: 0, scoreSerial: 0
};

function normalizeRoom(v) {
  let text = String(v == null ? '' : v).trim();
  const invite = /[?&]room=([^&#\s]+)/i.exec(text);
  if (invite) {
    try { text = decodeURIComponent(invite[1]); } catch (e) { return ''; }
  } else if (/[/:?]/.test(text)) return ''; // do not turn an unrelated URL into a bogus room
  return text.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}
function randomRoom() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 5; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

/* ---------------- status / seed / ping helpers ---------------- */
function netAPI(name) {
  return typeof BC !== 'undefined' && BC.api ? BC.api[name] : null;
}

function netValidId(id) { return typeof id === 'string' && /^[\w-]{1,40}$/.test(id); }
function netToken(value) { return typeof value === 'string' && /^[\w.:-]{1,96}$/.test(value) ? value : ''; }
function netValidSeed(seed) { return Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff; }
function netValidMode(mode) { return typeof mode === 'string' && Object.prototype.hasOwnProperty.call(NET_MODE_WEAPONS, mode); }
function netValidPosition(p) {
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z) &&
    p.x >= 0 && p.x <= WORLD && p.z >= 0 && p.z <= WORLD && p.y >= -8 && p.y <= HEIGHT + 48;
}
function netEpochNow() {
  return (Number.isFinite(performance.timeOrigin) ? performance.timeOrigin : Date.now() - performance.now()) + performance.now();
}
function netWorldBusy() {
  const world = netAPI('world');
  return net.configPending || net.localReset || !!(world && world.busy) ||
    !!(typeof BC !== 'undefined' && BC.flags && BC.flags.worldBusy);
}
function netCurrentMode() {
  const modes = netAPI('modes');
  return modes && netValidMode(modes.active) ? modes.active : 'ffa';
}

function netCurrentSeed() {
  try {
    if (BC.api && BC.api.world && typeof BC.api.world.seed === 'function') {
      const seed = BC.api.world.seed();
      if (Number.isFinite(seed)) return seed >>> 0;
    }
    if (typeof SEED !== 'undefined' && Number.isFinite(SEED)) return SEED >>> 0;
  } catch (e) { /* ignore */ }
  return null;
}

// Classic scripts may expose the rules after this file is evaluated. Resolve
// lazily, and fail closed rather than inventing a second count/eligibility RNG.
function netDragonRules() {
  const rules = typeof window !== 'undefined' ? window.BCDragonRules : null;
  return rules && typeof rules.count === 'function' && typeof rules.isRideable === 'function' &&
    typeof rules.descriptor === 'function' ? rules : null;
}

function netDragonCount(seed) {
  if (seed === undefined) seed = net.seed === null ? netCurrentSeed() : net.seed;
  const rules = netDragonRules();
  return rules && netValidSeed(seed) ? rules.count(seed) : 0;
}

function netDragonRideable(index, seed) {
  if (seed === undefined) seed = net.seed === null ? netCurrentSeed() : net.seed;
  const rules = netDragonRules();
  return !!(rules && netValidSeed(seed) && rules.isRideable(seed, index));
}

function netDragonIndex(msg, seed) {
  if (!msg || (msg.dragon !== undefined && msg.index !== undefined && msg.dragon !== msg.index)) return -1;
  const index = msg.dragon === undefined ? msg.index : msg.dragon;
  return Number.isInteger(index) && index >= 0 && index < netDragonCount(seed) ? index : -1;
}

function netDragonRoleMatches(entry, descriptor) {
  if (!entry || !descriptor || (entry.scale !== undefined && entry.scale !== descriptor.size) ||
      (entry.index !== undefined && entry.index !== descriptor.index) ||
      (entry.dragon !== undefined && entry.dragon !== descriptor.index)) return false;
  for (const key of NET_DRAGON_META) if (entry[key] !== undefined && entry[key] !== descriptor[key]) return false;
  for (const key of NET_DRAGON_ROUTE_FIELDS) if (entry[key] !== undefined && entry[key] !== descriptor[key]) return false;
  if (entry.catalog !== undefined) {
    if (!entry.catalog || typeof entry.catalog !== 'object' || Array.isArray(entry.catalog)) return false;
    for (const key of NET_DRAGON_CATALOG_BOUNDS) if (entry.catalog[key] !== descriptor.catalog[key]) return false;
  }
  return true;
}

function netDragonCatalogEntry(entry, seed, generation) {
  const rules = netDragonRules();
  const descriptor = rules && netValidSeed(seed) && entry && rules.descriptor(seed, entry.index);
  const bounds = descriptor && descriptor.catalog;
  if (!descriptor || !Number.isFinite(entry.cx) || !Number.isFinite(entry.cz) || !Number.isFinite(entry.altitude) ||
      entry.cx < bounds.minCX || entry.cx > bounds.maxCX || entry.cz < bounds.minCZ || entry.cz > bounds.maxCZ ||
      entry.altitude < bounds.minAltitude || entry.altitude > bounds.maxAltitude ||
      (entry.seed !== undefined && entry.seed !== seed) ||
      (entry.generation !== undefined && entry.generation !== generation) || !netDragonRoleMatches(entry, descriptor)) return null;
  const out = { index: descriptor.index, seed, generation, cx: entry.cx, cz: entry.cz, altitude: entry.altitude };
  for (const key of NET_DRAGON_META) out[key] = descriptor[key];
  return out;
}

function netValidateDragonCatalog(list, seed, generation, count, allowPending) {
  const expected = netDragonCount(seed);
  if (!expected || !Number.isSafeInteger(generation) || generation < 0 ||
      (count !== undefined && count !== expected) || !Array.isArray(list)) return null;
  if (allowPending && !list.length) return [];
  if (list.length !== expected) return null;
  const out = new Array(expected);
  for (const entry of list) {
    const item = netDragonCatalogEntry(entry, seed, generation);
    if (!item || out[item.index]) return null;
    out[item.index] = item;
  }
  return out;
}

function netDragonCatalogSnapshot() {
  const out = [];
  for (const entry of net.dragonCatalog.values()) {
    if (entry.seed === net.seed && entry.generation === net.generation) out.push(entry);
  }
  return netValidateDragonCatalog(out, net.seed, net.generation, undefined, true) || [];
}

function netApplyDragonCatalog() {
  const rules = netDragonRules(), count = netDragonCount(net.seed);
  if (netWorldBusy() || netCurrentSeed() !== net.seed || typeof dragons === 'undefined' ||
      !count || dragons.length !== count || net.dragonCatalog.size !== count) return false;
  // Never install a controller or client-defined scale. The spawner owns the
  // shared route/rig/collider; only its bounded terrain-dependent offsets sync.
  for (const entry of net.dragonCatalog.values()) {
    const descriptor = rules.descriptor(net.seed, entry.index);
    const dragon = dragons[entry.index];
    if (!descriptor || entry.seed !== net.seed || entry.generation !== net.generation ||
        !netDragonRoleMatches(entry, descriptor) || !dragon || dragon.index !== entry.index || !dragon.orbit ||
        !netDragonRoleMatches(dragon.orbit, descriptor) ||
        (dragon.seed !== undefined && dragon.seed !== net.seed)) return false;
  }
  for (const entry of net.dragonCatalog.values()) {
    const dragon = dragons[entry.index], orbit = dragon.orbit;
    orbit.cx = entry.cx; orbit.cz = entry.cz; orbit.altitude = entry.altitude;
    // The collision-owned swept return/perch uses the same bounded center.
    // Updating its destination never teleports or replaces a local/remote rig.
    const home = dragon.motion && dragon.motion.home;
    if (home && typeof home.set === 'function') home.set(entry.cx, entry.altitude, entry.cz);
  }
  return true;
}

function netReceiveDragonCatalog(msg, by) {
  if (!msg || msg.seed !== net.seed || msg.generation !== net.generation || net.generation < 1 ||
      (net.mode === 'mqtt' && by !== net.hostId)) return false;
  const list = netValidateDragonCatalog(msg.dragons, msg.seed, msg.generation, msg.dragonCount, false);
  if (!list) return false;
  net.dragonCatalog.clear();
  for (const entry of list) net.dragonCatalog.set(entry.index, entry);
  netApplyDragonCatalog();
  return true;
}

function netDragonPacket() {
  const seed = netCurrentSeed();
  return { t: 'dragons', seed, dragonCount: netDragonCount(seed), dragons: netDragonCatalog() };
}

function netRiderMounted(id) {
  const now = performance.now();
  for (const [index, lease] of net.rides) {
    if (lease.id === id && lease.until > now && lease.seed === net.seed && lease.generation === net.generation &&
        netDragonRideable(index)) return true;
  }
  return false;
}

function netLocalRiding() {
  const riding = netAPI('riding');
  return !!((riding && riding.active) || netRiderMounted(net.id));
}

function netEnsureSeed(seed) {
  const world = netAPI('world');
  if (!world || typeof world.ensureSeed !== 'function') return null;
  try {
    const result = world.ensureSeed(seed);
    return result && typeof result.then === 'function' ? result : Promise.resolve(result);
  } catch (err) {
    return Promise.reject(err);
  }
}

function netApplySeed(seed, by) {
  if (!netValidSeed(seed) || by !== net.hostId) return false;
  return netReceiveConfig({ mode: net.matchMode || netCurrentMode(), seed,
    generation: net.generation, hostId: net.hostId, epoch: net.epoch }, by);
}

function netConfig() {
  return { mode: net.matchMode, seed: net.seed, generation: net.generation,
    scale:BC.flags.roundScale||1,scaleLocked:!!BC.flags.scaleLocked,
    balance: BC.api.balance?.snapshot,
    hostId: net.hostId, ownerId: netOwnerId(), hostTerm: net.hostTerm, epoch: net.epoch, forceRideable: net.forceRideable,
    dragonCount: netDragonCount(net.seed), dragons: netDragonCatalogSnapshot(),
    scores: { ...net.matchScores }, scoreSeq: Math.max(0, net.scoreSeq) };
}

function netReceiveScores(msg) {
  const scores = msg && msg.scores, seq = msg && msg.scoreSeq;
  if (!scores || !Number.isSafeInteger(seq) || seq < 0 || seq < net.scoreSeq ||
      !Number.isInteger(scores.red) || !Number.isInteger(scores.blue) || scores.red < 0 || scores.blue < 0 ||
      scores.red > 999999 || scores.blue > 999999 ||
      (seq === net.scoreSeq && (scores.red !== net.matchScores.red || scores.blue !== net.matchScores.blue))) return;
  if (net.mode==='mqtt' && net.hostId!==net.id && !roomCombat.scoreAllowed(msg)) return;
  net.matchScores.red = scores.red;
  net.matchScores.blue = scores.blue;
  net.scoreSeq = seq;
  netApplyMatchScores();
}

function netApplyMatchScores() {
  const modes = netAPI('modes');
  if (!net.online || net.configPending || !modes || modes.active !== net.matchMode || !modes.scores) return;
  modes.syncRoomScores(net.matchScores, net.authPlayers);
}

// The room creator manages the match. The selected simulation host alone
// commits those choices and remains the authority for every game event.
function netOwnerId() {
  return net.mode === 'mqtt' && net.ownerId || net.hostId;
}

function netCanConfigure() {
  return !net.mode || !!(net.online && net.id && netOwnerId() === net.id &&
    net.authorityReady && !net.configPending && !net.configError);
}

function netRemoteOwner() {
  return net.mode === 'mqtt' && net.ownerId === net.id && net.id !== net.hostId;
}

function netRequestRoomSetting(key, value) {
  if (!netRemoteOwner() || !netCanConfigure() || !netSend({ t: 'roomSetting', key, value })) {
    return Promise.reject(new Error('房间暂时无法修改设置'));
  }
  const session = net.session, generation = net.generation;
  return new Promise((resolve, reject) => {
    const finish = ok => {
      off(); clearTimeout(timer);
      if (ok) resolve();
      else reject(new Error('房间设置未生效'));
    };
    const timer = setTimeout(() => finish(false), 20000);
    const off = BC.on('netStatus', () => {
      if (session !== net.session || !net.online || net.configError || netOwnerId() !== net.id) return finish(false);
      if (key === 'mode' || key === 'seed') {
        if (net.generation > generation && !net.configPending) finish((key === 'mode' ? net.matchMode : net.seed) === value);
      } else if(key==='scale'){
        if((BC.flags.roundScale||1)===value)finish(true);
        else if(BC.api.modes?.scaleLocked)finish(false);
      } else if(net.botSettings?.[key]===value)finish(true);
    });
  });
}

function netSetAuthority(id, ready) {
  const changed = net.hostId !== id;
  net.hostId = netValidId(id) ? id : null;
  net.authorityReady = !!(ready && net.hostId && net.online);
  if (changed) {
    if (net.configTask) {
      net.configVersion++;
      net.configPending = true;
    }
    mqtt.pendingStates.clear();
    mqtt.historyJobs.clear();
  }
  if (typeof BC !== 'undefined' && BC.flags) {
    BC.flags.roomHostId = net.hostId || '';
    BC.flags.roomAuthorityReady = net.authorityReady;
  }
}

function netReceiveConfig(config, by) {
  if (!config || !netValidMode(config.mode) || !netValidSeed(config.seed) ||
      !Number.isSafeInteger(config.generation) || config.generation < 1 ||
      !netValidId(config.hostId) || by !== config.hostId || by !== net.hostId ||
      (net.epoch && config.epoch && config.epoch !== net.epoch) || config.generation < net.generation) return false;
  if (config.generation === net.generation && net.seed !== null &&
      (config.seed !== net.seed || config.mode !== net.matchMode)) return false;
  if (config.dragonCount !== undefined && config.dragonCount !== netDragonCount(config.seed)) return false;
  const catalog = config.dragons === undefined ? null :
    netValidateDragonCatalog(config.dragons, config.seed, config.generation, config.dragonCount, true);
  if (config.dragons !== undefined && !catalog) return false;
  const changed = config.generation !== net.generation || config.seed !== net.seed || config.mode !== net.matchMode;
  net.epoch = netToken(config.epoch) || net.epoch;
  if (net.mode === 'mqtt' && by !== net.id) {
    BC.api.balance?.receive(config.balance);
    if (roomNet.control?.managed) net.ownerId=roomNet.control.owner;
    else if (netValidId(config.ownerId) && !netIsBotId(config.ownerId)) net.ownerId = config.ownerId;
    if (Number.isSafeInteger(config.hostTerm)) net.hostTerm = config.hostTerm;
  }
  net.forceRideable = config.forceRideable === true;
  net.generation = config.generation;
  net.seed = config.seed;
  net.matchMode = config.mode;
  if(changed || config.scaleLocked!==undefined) BC.flags.scaleLocked=!!config.scaleLocked;
  if(config.scale!==undefined)BC.api.modes?.syncScale?.(config.scale);
  if (changed) {
    net.configVersion++;
    roomResetTimeline();
    roomCombat.reset();
    net.seenKills.clear();
    if(net.mode==='mqtt')net.respawnSentAt=0;
    net.configPending = true;
    BC.api.airdrop?.end();
    BC.api.throwables?.reset();
    net.configError = false;
    net.scoreSeq = -1;
    net.matchScores.red = net.matchScores.blue = 0;
    net.rxSeq.clear();
    net.rides.clear();
    net.dragonCatalog.clear();
    for (const r of net.players.values()) r.dragon = -1;
    if (net.mode === 'mqtt' && net.id === net.hostId) netMqttResetMatch();
    else net.authPlayers.clear();
    net.shotId = '';
    net.seenHits.clear();
    net.seenShots.clear();
    net.healthSid = -1;
    mqtt.pendingStates.clear();
    mqtt.historyJobs.clear();
    netClearEdits(true);
    for (const [key, edit] of net.editOut) if (!netEditMatches(edit)) net.editOut.delete(key);
    for (const [key, batch] of net.editInFlight) if (!netEditMatches(batch.packet)) net.editInFlight.delete(key);
  }
  if (catalog && catalog.length) netReceiveDragonCatalog({ ...config, dragons: catalog }, by);
  netReceiveScores(config);
  if (net.mode === 'mqtt' && net.id === net.hostId) mqtt.scoreSerial = Math.max(0, net.scoreSeq);
  if (typeof BC !== 'undefined' && BC.flags && net.mode) BC.flags.forceRideable = net.forceRideable;
  netApplyConfig();
  return true;
}

function netApplyConfig() {
  if (!net.online || net.configTask || !net.configPending) return;
  const config = netConfig(), version = net.configVersion, session = net.session;
  const modes = netAPI('modes');
  let task;
  try {
    net.applyingConfig = true;
    // receiveConfig already ensures/rebuilds the world. Never start a second
    // regeneration alongside it; use ensureSeed only for legacy integrations.
    if (modes && typeof modes.receiveConfig === 'function') task = modes.receiveConfig(config, net.hostId);
    else if (netCurrentSeed() === config.seed && netCurrentMode() === config.mode) task = Promise.resolve();
    else task = netEnsureSeed(config.seed);
    net.applyingConfig = false;
    if (!task) { net.configError = true; net.desync = true; return; }
  } catch (err) {
    net.applyingConfig = false;
    net.configError = true;
    net.desync = true;
    return;
  }
  net.configTask = Promise.resolve(task).then(() => {
    if (session !== net.session || version !== net.configVersion) return;
    if (netCurrentSeed() !== config.seed || (modes && netCurrentMode() !== config.mode)) throw new Error('World/config not ready');
    net.appliedVersion = version;
    net.configPending = net.configError = net.localReset = net.localWorldReset = false;
    net.desync = false;
    netApplyDragonCatalog();
    netApplyMatchScores();
    netDrainEdits();
    if (net.mode==='mqtt') {roomSyncLifeKit(net.authPlayers.get(net.id));roomCombat.finishEnd();}
    net.lastSent = performance.now();
    netSend(combatNetState()); // announce the rebuilt spawn before gun/ride input resumes
    if (typeof window.__netIdentity === 'function') window.__netIdentity(); // current history + leases after world readiness
    if (net.id === net.hostId) netSend(netDragonPacket());
    netEmitStatus();
  }).catch((err) => {
    if (session === net.session && version === net.configVersion) {
      net.configError = net.desync = true;
      console.warn('[net] configuration sync failed', err);
      netEmitStatus();
    }
  }).then(() => {
    if (session !== net.session) return;
    net.configTask = null;
    if (version !== net.configVersion) netApplyConfig();
  });
}

function netDragonCatalog() {
  const out = [], seed = netCurrentSeed(), count = netDragonCount(seed), rules = netDragonRules();
  if (!count || typeof dragons === 'undefined' || dragons.length !== count) return out;
  for (const dragon of dragons) {
    if (!dragon || !dragon.orbit || !Number.isInteger(dragon.index) ||
        (dragon.seed !== undefined && dragon.seed !== seed)) return [];
    const descriptor = rules.descriptor(seed, dragon.index);
    if (!netDragonRoleMatches(dragon.orbit, descriptor)) return [];
    const entry = netDragonCatalogEntry({ index: dragon.index, cx: dragon.orbit.cx, cz: dragon.orbit.cz,
      altitude: dragon.orbit.altitude }, seed, net.generation);
    if (!entry) return [];
    out.push(entry);
  }
  return netValidateDragonCatalog(out, seed, net.generation, count, false) || [];
}

function netSeedValue() {
  const seed = netCurrentSeed();
  return seed === null ? undefined : seed;
}

function netJoinPacket() {
  const msg = combatNetState('join');
  msg.scale=BC.flags.roundScale||1;
  if (net.mode === 'mqtt') {
    msg.compactEvents = 1;
    msg.page=roomCombat.page;
    if (roomNet.control?.managed) {
      msg.terrain = roomNet.save.cursor();
      msg.fetchingMap=roomNet.save.waiting;
    }
    else msg.ticket = net.ticket;
  }
  msg.autoName = playerNameAuto;
  const seed = netSeedValue();
  if (seed !== undefined) msg.seed = seed;
  msg.mode = netCurrentMode();
  msg.at = netEpochNow();
  msg.clockAt = performance.now();
  msg.generation = net.generation;
  msg.dragonCount = netDragonCount(seed);
  msg.dragons = netDragonCatalog();
  return msg;
}

function netStatusPayload() {
  return {
    online: !!net.online,
    mode: net.mode,
    room: net.mode === 'mqtt' ? net.room : '',
    players: netPlayerCount(),
    ping: net.online && net.ping > 0 ? Math.round(net.ping) : null,
    jitter: net.lastPong ? Math.round(net.jitter) : null,
    connected: netConnectedTransport(), pingSource: net.pingSource,
    desync: !!net.desync,
    hostId: net.hostId, ownerId: netOwnerId(), generation: net.generation, seed: net.seed,
    matchMode: net.matchMode, canConfigure: netCanConfigure(),
    configPending: net.configPending, configError: !!net.configError, authorityReady: net.authorityReady,
    id: net.id, epoch: net.epoch,
    dragonCount: netDragonCount(net.seed), catalogCount: net.dragonCatalog.size
  };
}

function netEmitStatus() {
  if (typeof BC === 'undefined' || !BC.emit) return;
  BC.emit('netStatus', netStatusPayload());
}

function netEmitSfx(info) {
  if (typeof BC === 'undefined' || !BC.emit || !info) return;
  BC.emit('sfx', info);
}

function netPositionSfx(msg, fallbackY) {
  if (Number.isFinite(msg.x) && Number.isFinite(msg.y) && Number.isFinite(msg.z)) {
    return { x: msg.x, y: msg.y, z: msg.z };
  }
  return null;
}

function netConnectedTransport() {
  return net.mode === 'mqtt' && roomReady();
}

function netTransportBuffered() {
  if (net.mode !== 'mqtt') return false;
  const link = roomNet.links.get(roomNet.hostId);
  return roomNet.role !== 'host' && !!link && (link.pending.length > 0 || link.dc?.bufferedAmount > ROOM_MAX_BUFFER);
}

function netStopFlush() {
  if (net.flushTimer) {
    clearInterval(net.flushTimer);
    net.flushTimer = null;
  }
}

function netDropQueue() {
  net.editOut.clear();
  net.editInFlight.clear();
  net.editTokens = NET_EDIT_BURST;
  net.editAt = performance.now();
  net.sendBlockedUntil = 0;
  netStopFlush();
}

function netFlushOutbound() {
  if (!net.editOut.size && !net.editInFlight.size) { netStopFlush(); return; }
  const now = performance.now();
  if (now < net.sendBlockedUntil) return;
  if (!netConnectedTransport()) { netDropQueue(); return; }
  if (netTransportBuffered()) {
    net.sendBlockedUntil = now + 80;
    return;
  }
  netFlushLocalEdits(now);
  if (!net.editOut.size && !net.editInFlight.size) netStopFlush();
}

function netValidEditCell(msg) {
  return !!msg && Number.isInteger(msg.x) && Number.isInteger(msg.y) && Number.isInteger(msg.z) && Number.isInteger(msg.b) &&
    msg.x >= 0 && msg.z >= 0 && msg.x < WORLD && msg.z < WORLD && msg.y >= 0 && msg.y < HEIGHT && msg.b >= 0 && msg.b <= 255;
}

function netQueuedEditCells() {
  let count = net.editOut.size;
  for (const batch of net.editInFlight.values()) count += batch.packet.edits.length;
  return count;
}

function netQueueLocalEdit(msg) {
  if (!netValidEditCell(msg)) return false;
  const key = msg.x + ',' + msg.y + ',' + msg.z;
  if (!net.editOut.has(key) && netQueuedEditCells() >= NET_MAX_EDITS) {
    net.editOut.delete(net.editOut.keys().next().value);
  }
  net.editOut.delete(key);
  net.editOut.set(key, msg);
  if (!net.flushTimer) net.flushTimer = setInterval(netFlushOutbound, 50);
  return true;
}

function netFlushLocalEdits(now) {
  if (netWorldBusy() || (net.mode === 'mqtt' && !net.authorityReady) || netTransportBuffered()) return;
  net.editTokens = Math.min(NET_EDIT_BURST, net.editTokens + Math.max(0, now - net.editAt) * NET_EDIT_RATE / 1000);
  net.editAt = now;
  for (const [id, batch] of net.editInFlight) {
    if (!netEditMatches(batch.packet)) { net.editInFlight.delete(id); continue; }
    if (now < batch.retryAt) continue;
    if (batch.attempts >= 4) {
      net.editInFlight.delete(id);
      if (net.hostId !== net.id) netSend({ ...netJoinPacket(), id: net.id }); // joining again replays the host's edits
      continue;
    }
    if (net.editTokens < batch.packet.edits.length) continue;
    batch.packet.life = net.localLife || undefined;
    batch.attempts++;
    batch.retryAt = now + 5000;
    if (!netSendNow(batch.packet)) return;
    net.editTokens -= batch.packet.edits.length;
    if (netTransportBuffered()) return;
  }
  if (net.editInFlight.size >= NET_EDIT_FLIGHT_LIMIT || !net.editOut.size || net.editTokens < 1) return;
  const entries = [], edits = [];
  const limit = Math.min(NET_EDIT_BATCH, Math.floor(net.editTokens));
  for (const [key, edit] of net.editOut) {
    if (!netEditMatches(edit)) { net.editOut.delete(key); continue; }
    if (edits.length >= limit) break;
    entries.push([key, edit]);
    edits.push({ x: edit.x, y: edit.y, z: edit.z, b: edit.b });
  }
  if (!edits.length) return;
  const batchId = net.id + ':edits:' + (++net.eventSeq);
  const packet = { t: 'edits', edits, batchId, generation: net.generation, epoch: net.epoch, life: net.localLife || undefined };
  net.editInFlight.set(batchId, { packet, attempts: 1, retryAt: now + 5000 });
  if (!netSendNow(packet)) { net.editInFlight.delete(batchId); return; }
  net.editTokens -= edits.length;
  for (const [key, edit] of entries) if (net.editOut.get(key) === edit) net.editOut.delete(key);
}

function netEditResponse(msg) {
  const batch = net.editInFlight.get(netToken(msg.batchId));
  if (!batch || !netEditMatches(batch.packet)) return;
  if (msg.t === 'editAck') {
    if (Array.isArray(msg.edits) && msg.edits.length <= 128) {
      for (const cell of msg.edits) if (netValidEditCell(cell) && Number.isSafeInteger(cell.sid)) {
        applyNetEdit({ ...cell, generation: batch.packet.generation, epoch: batch.packet.epoch });
      }
    }
    net.editInFlight.delete(msg.batchId);
    return;
  }
  if (msg.retryable !== true) {
    // A refused build is a normal event in a live match: take the host's blocks back.
    net.editInFlight.delete(netToken(msg.batchId));
    for (const cell of Array.isArray(msg.cells) ? msg.cells.slice(0, 128) : []) {
      if (netValidEditCell(cell)) applyNetEdit({ ...cell, generation: batch.packet.generation, epoch: batch.packet.epoch });
    }
    return;
  }
  batch.retryAt = performance.now() + netPoseNumber(msg.retryMs, 250, 50, 2000);
}

function netRememberEditBatch(msg) {
  const id = netToken(msg.batchId), by = msg.by;
  if (!id || !netValidId(by)) return;
  const r = net.authPlayers.get(by);
  if (r) {
    if (!r.editBatches) r.editBatches = new Map();
    r.editBatches.set(id, true);
    while (r.editBatches.size > 512) r.editBatches.delete(r.editBatches.keys().next().value);
  }
  if (by === net.id) netEditResponse({ t: 'editAck', batchId: id });
}

function netSendNow(msg) {
  if (!netConnectedTransport()) return false;
  if (msg.generation !== undefined && msg.t !== 'join' && msg.t !== 'match' && msg.generation !== net.generation) return true;
  // State and action sequence spaces are independent.
  if (netMqttAction(msg.t)) msg = { ...msg, seq: msg.t === 'state' ? ++net.stateSeq : ++net.seq };
  if (msg.t === 'ping') {
    const to = msg.to || netPingPeer();
    if (!to) return true;
    msg = { ...msg, seq: ++net.pingSeq, at: performance.now(), to };
    net.pings.set(msg.seq, { at: msg.at, peer: to });
    while (net.pings.size > Math.max(8, net.players.size * 3)) net.pings.delete(net.pings.keys().next().value);
  }
  if (msg.t === 'authority' && msg.hostId !== net.hostId) return true;
  if (msg.t === 'match' || msg.t === 'seed') return netBroadcastConfig(msg);
  if (net.authorityReady && net.hostId === net.id && netMqttAction(msg.t)) return netMqttProcess(msg, net.id);
  const sent=roomSend(msg);
  if(sent && net.id!==net.hostId && (msg.t==='shot'||msg.t==='throwCast'||msg.t==='verdict'))roomCombat.fired(msg);
  return sent;
}

function netPoseFields(msg) {
  if(msg.t==='state')msg.playing=!!BC.flags.playing;
  msg.form=player.form||0;msg.tile=player.tile||0;msg.prone=+!!player.prone;msg.crawl=player.crawl||0;
  const jet = netAPI('jetpack');
  msg.fly = player.fly ? 1 : 0;
  msg.onGround = player.onGround ? 1 : 0;
  msg.sliding = msg.slide = player.sliding ? 1 : 0;
  msg.crouch = player.crouching ? 1 : 0;
  msg.boost = (player.boosting || player.boost || (jet && jet.boosting)) ? 1 : 0;
  msg.dash = (player.dashing || player.dash || (jet && jet.dashing)) ? 1 : 0;
  msg.fuel = jet && Number.isFinite(jet.fuel) ? netPoseNumber(jet.fuel, 100, 0, 100) : 100;
  const bodyHeight = typeof playerBodyHeight === 'function' ? playerBodyHeight() : player.bodyHeight;
  msg.height = msg.bodyHeight = netPoseNumber(bodyHeight,
    msg.crouch || msg.slide || msg.dash ? 1.2 : 1.8, .6, 1.9);
  const riding = netAPI('riding');
  const index = riding && riding.active && riding.dragon ? riding.dragon.index : -1;
  const own = net.authPlayers.get(net.id);
  msg.dragon = netDragonRideable(index) ? index : own && netRiderMounted(net.id) && netDragonRideable(own.dragon) ? own.dragon : -1;
  if (netLocalRiding()) msg.aim = msg.firing = 0;
  return msg;
}

function netNewShotId() {
  return net.id + ':shot:' + (++net.eventSeq) + (net.mode==='mqtt' ? ':' + roomCombat.page : '');
}

function netSend(msg) {
  if (!msg || typeof msg.t !== 'string' || !netConnectedTransport()) return false;
  msg = { ...msg };
  if (!['ping', 'pong', 'join', 'match', 'seed', 'leave'].includes(msg.t) &&
      ((msg.generation !== undefined && msg.generation !== net.generation) || (msg.epoch !== undefined && msg.epoch !== net.epoch))) return false;
  if (msg.t === 'state' || msg.t === 'join' || msg.t === 'reload' || msg.t === 'respawn') {
    if (!netValidPosition(msg)) return false;
    netPoseFields(msg);
    if (net.mode === 'mqtt') {
      msg.actionAt = performance.now();
    }
  }
  if (msg.t !== 'join' && netMqttAction(msg.t) && net.localLife > 0) msg.life = net.localLife;
  if (msg.t === 'respawn') net.respawnSentAt = performance.now();
  if (msg.t === 'shot') {
    if (netLocalRiding()) return false;
    net.shotId = msg.shotId || netNewShotId();
    msg.shotId = net.shotId;
    if (!Number.isFinite(msg.shotAt)) msg.shotAt = performance.now();
  }
  if (msg.t === 'hit' || msg.t === 'voxelHit' || msg.t === 'dragonHit') {
    if (netLocalRiding()) return false; // breath is NEVER a sniper hit
    msg.shotId = net.shotId || undefined;
    msg.eventId = net.id + ':event:' + (++net.eventSeq);
  }
  if (msg.t === 'dragons' || msg.t === 'ride' || msg.t === 'breath') {
    if ((msg.seed !== undefined && msg.seed !== net.seed) ||
        (msg.dragonCount !== undefined && msg.dragonCount !== netDragonCount(net.seed))) return false;
    msg.seed = net.seed;
    msg.dragonCount = netDragonCount(net.seed);
  }
  if (msg.t === 'dragons') {
    const catalog = netValidateDragonCatalog(msg.dragons, net.seed, net.generation, msg.dragonCount, false);
    if (!catalog) return false;
    msg.dragons = catalog;
  }
  if (msg.t === 'ride' || msg.t === 'breath') {
    const index = netDragonIndex(msg, net.seed), rules = netDragonRules();
    const descriptor = rules && rules.descriptor(net.seed, index);
    if (!netDragonRideable(index) || !netDragonRoleMatches(msg, descriptor) ||
        (msg.t === 'ride' && netPoseFlag(msg.active, -1) < 0)) return false;
    msg.dragon = index;
    const lease = net.rides.get(index);
    if (lease && lease.id === net.id) msg.lease = lease.lease;
  }
  if (msg.t === 'died' && net.damageContext && net.damageContext.kill) {
    msg.killId = net.damageContext.kill.killId;
    msg.weapon = net.damageContext.weapon;
    msg.head = net.damageContext.head;
  }
  if (msg.t !== 'ping' && msg.t !== 'pong' && msg.t !== 'leave') {
    msg.generation = net.generation;
    msg.epoch = net.epoch;
  }
  if (msg.t === 'voxelHit') {
    msg = netVoxelHitMessage(msg, net.id);
    if (!msg) return false;
  }
  if (netWorldBusy() && !['ping', 'pong', 'join', 'match', 'seed', 'dragons', 'leave', 'authority'].includes(msg.t)) return false;
  if (msg.t === 'edit') return netQueueLocalEdit(msg);
  if (msg.t === 'edits') {
    if (!Array.isArray(msg.edits) || !msg.edits.length || msg.edits.length > 128 || msg.edits.some((cell) => !netValidEditCell(cell))) return false;
    for (const cell of msg.edits) if (!netQueueLocalEdit({ ...cell, t: 'edit', generation: net.generation, epoch: net.epoch })) return false;
    return true;
  }
  return netSendNow(msg);
}

function netSendPing() {
  if (!netConnectedTransport()) return;
  if (net.mode === 'mqtt' && net.id === net.hostId) {
    for (const l of roomNet.links.values()) if (l.open) netSend({ t: 'ping', to: l.id });
    return;
  }
  netSend({ t: 'ping' });
}

function netPingPeer() {
  if (net.hostId && net.hostId !== net.id) return net.hostId;
  for (const link of roomNet.links.values()) if (link.open) return link.id;
  return null;
}

function netRecordPong(msg, from) {
  const pending = net.pings.get(msg.seq);
  if (!pending || pending.at !== msg.at || (net.mode === 'mqtt' &&
      (msg.to !== net.id || from === net.id || from !== pending.peer))) return;
  const now = performance.now(), sample = now - pending.at;
  net.pings.delete(msg.seq);
  if (!Number.isFinite(sample) || sample < 0 || sample > 10000) return;
  // Replies on the unordered channel can overtake each other. Once a newer
  // probe has returned, an older one must not re-inflate RTT or jitter.
  for (const [seq, probe] of net.pings) {
    if (seq < msg.seq && probe.peer === pending.peer) net.pings.delete(seq);
  }
  if (net.mode === 'mqtt' && from === net.hostId && Number.isFinite(msg.frameMs)) net.hostFramePeakMs = msg.frameMs;
  const link = net.mode === 'mqtt' && roomNet.links.get(from);
  if (link) {
    if (net.id === net.hostId) {
      if (!roomNet.stream) roomLinkLoss(link, msg.top, msg.received);
    } else if (Number.isFinite(msg.loss) && msg.loss >= 0 && msg.loss <= 1) {
      link.loss = msg.loss;
      link.lossAt = now;
    } else if (now-link.lossAt>=2500) link.loss=0;
    const change = link.rtt === undefined ? 0 : Math.abs(sample - link.rtt);
    link.jitter = (link.jitter || 0) * 0.75 + change * 0.25;
    link.rtt = link.rtt === undefined ? sample : link.rtt + (sample - link.rtt) * 0.25;
    if (!document.hidden && !netWorldBusy()) {
      roomNet.control?.observeNetwork?.(sample,from===net.hostId ? msg.loss : undefined);
    }
    roomNotePong(link, sample, now);
    if (net.id === net.hostId && from !== netPingPeer()) return; // HUD shows a consistent peer; stats expose every link
  }
  const source = from;
  const comparable = net.lastPong && now - net.lastPong <= 6000 && net.pingSource === source;
  const delta = comparable ? Math.abs(sample - net.ping) : 0;
  net.jitter = comparable ? net.jitter + (delta - net.jitter) * 0.25 : 0;
  net.ping = comparable ? net.ping + (sample - net.ping) * 0.25 : sample;
  net.lastPong = now;
  net.pingSource = source;
}

function netStartPing() {
  if (net.pingTimer) return;
  net.pingTimer = setInterval(netSendPing, 1000);
}

function netStopPing() {
  if (net.pingTimer) {
    clearInterval(net.pingTimer);
    net.pingTimer = null;
  }
  net.pings.clear();
}

function netHumanSeatsFull() {
  if (net.authPlayers.size < NET_MAX_PEERS) return false;
  let humans = 0;
  for (const id of net.authPlayers.keys()) if (!netIsBotId(id) && ++humans >= NET_MAX_PEERS) return true;
  return false;
}

function netPlayerCount() {
  const count = net.players.size + (net.online ? 1 : 0);
  return net.mode === 'mqtt' ? Math.max(0, count - net.joinQueue.length) : count;
}

/* ---------------- room badge / clipboard ---------------- */
function updateRoomBadge() {
  const el = document.getElementById('roomBadge');
  if (!el) return;
  if (net.mode !== 'mqtt' || !net.room) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  while (el.firstChild) el.removeChild(el.firstChild);
  const dot = document.createElement('span');
  dot.className = 'dot';
  const label = document.createTextNode('房间 ');
  const b = document.createElement('b');
  b.textContent = net.room;
  const count = netPlayerCount();
  const rest = document.createTextNode(
    ' · ' + (net.online ? count + ' 人' : '连接中') + ' · 复制'
  );
  el.append(dot, label, b, rest);
  el.title = '点击复制房间码';
}

function copyRoom() {
  const code = net.room || normalizeRoom((document.getElementById('roomInput') || {}).value);
  if (!code) return Promise.resolve(false);
  const done = () => {
    const hint = document.getElementById('roomHint');
    if (hint && net.room === code) hint.textContent = '已复制房间码 ' + code;
    toast('已复制房间码 ' + code);
    return true;
  };
  const failed = () => {
    const hint = document.getElementById('roomHint');
    if (hint) hint.textContent = '复制失败，请手动复制房间码：' + code;
    toast('复制失败，房间码：' + code);
    return false;
  };
  const fallback = () => {
    const previousFocus = document.activeElement;
    let ta;
    try {
      ta = document.createElement('textarea');
      ta.value = code;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      return document.execCommand('copy') ? done() : failed();
    } catch (e) { return failed(); }
    finally {
      if (ta) ta.remove();
      if (previousFocus && previousFocus.isConnected && !previousFocus.closest('[hidden], [inert]')) previousFocus.focus({ preventScroll: true });
    }
  };
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(code).then(done, fallback);
    }
    return Promise.resolve(fallback());
  } catch (e) { return Promise.resolve(fallback()); }
}

/* ---------------- shared world edits & remote avatars ---------------- */
const netDirtyChunks = new Set();
let netEditFlushHandle = null;
let netEditFlushIsFrame = false;
let netEditWorkAt = -Infinity;

function netClearEdits(history) {
  if (netEditFlushHandle !== null) {
    if (netEditFlushIsFrame) cancelAnimationFrame(netEditFlushHandle);
    else clearTimeout(netEditFlushHandle);
  }
  netEditFlushHandle = null;
  netDirtyChunks.clear();
  net.editSeq.clear();
  if (history) { net.editHistory.clear(); roomNet.save?.newRound(); }
  for (const [key, edit] of net.pendingEdits) {
    if (!netEditMatches(edit)) net.pendingEdits.delete(key);
  }
}

function netEditMatches(edit) {
  return edit.generation === net.generation && (!edit.epoch || edit.epoch === net.epoch);
}

function netScheduleEdits() {
  if (netEditFlushHandle !== null || netWorldBusy()) return;
  netEditFlushIsFrame = typeof requestAnimationFrame === 'function';
  const run = () => { netEditFlushHandle = null; flushNetEdits(); };
  netEditFlushHandle = netEditFlushIsFrame ? requestAnimationFrame(run) : setTimeout(run, 16);
}

function netDrainEdits() {
  if (netWorldBusy()) return;
  const start = performance.now();
  let count = 0;
  for (const [key, edit] of net.pendingEdits) {
    if (count++ >= 128 || performance.now() - start > 3) break;
    net.pendingEdits.delete(key);
    if (!netEditMatches(edit)) continue;
    const previous = getBlock(edit.x, edit.y, edit.z);
    if (previous !== edit.b) {
      // Late joins may queue edits before the map exists. Check the finished
      // map here, after the seed and arena have been applied.
      if (window.BC_PURE_PVP && previous !== AIR && previous !== WATER &&
          !voxelCanBreak(edit.x, edit.y, edit.z, previous)) continue;
      setBlock(edit.x, edit.y, edit.z, edit.b);
      netQueueDirty(edit.x, edit.z);
    }
    netStoreCell(edit);
  }
  if (net.pendingEdits.size || netDirtyChunks.size) netScheduleEdits();
}

function flushNetEdits() {
  if (netEditFlushHandle !== null) {
    if (netEditFlushIsFrame) cancelAnimationFrame(netEditFlushHandle);
    else clearTimeout(netEditFlushHandle);
    netEditFlushHandle = null;
  }
  if (netWorldBusy()) return;
  const start = performance.now();
  if (start - netEditWorkAt < 8) { netScheduleEdits(); return; }
  netEditWorkAt = start;
  netDrainEdits();
  // Voxel writes already happened. Deduplicate expensive terrain remeshes,
  // including the adjacent chunk whose boundary face changed.
  let count = 0;
  for (const key of netDirtyChunks) {
    if (count++ >= 4 || performance.now() - start > 4) break;
    netDirtyChunks.delete(key);
    BC.api.meshJobs.schedule(key);
  }
  if (netDirtyChunks.size || net.pendingEdits.size) netScheduleEdits();
}

function netQueueDirty(x, z) {
  // Corner edits also affect the diagonal chunk's vertex ambient occlusion.
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    const cx = Math.floor((x + dx) / CHUNK), cz = Math.floor((z + dz) / CHUNK);
    if (cx >= 0 && cz >= 0 && cx < CHUNKS && cz < CHUNKS) netDirtyChunks.add(cz * CHUNKS + cx);
  }
  netScheduleEdits();
}

function applyNetEdit(m) {
  if (!m || !Number.isInteger(m.x) || !Number.isInteger(m.y) || !Number.isInteger(m.z) || !Number.isInteger(m.b)) return;
  const x = m.x, y = m.y, z = m.z, b = m.b;
  if (x < 0 || z < 0 || x >= WORLD || z >= WORLD || y < 0 || y >= HEIGHT || b < 0 || b > 255) return;
  const generation = m.generation;
  if (!Number.isSafeInteger(generation) || generation < net.generation || (m.epoch && m.epoch !== net.epoch)) return;
  const key = (m.epoch || net.epoch) + ':' + generation + ':' + x + ',' + y + ',' + z;
  if (Number.isSafeInteger(m.sid)) {
    if (m.sid <= (net.editSeq.get(key) || -1)) return;
    net.editSeq.set(key, m.sid);
    if (net.editSeq.size > NET_MAP_CELLS) net.editSeq.delete(net.editSeq.keys().next().value);
  }
  net.pendingEdits.delete(key);
  net.pendingEdits.set(key, { ...m, x, y, z, b, generation });
  if (net.pendingEdits.size > NET_MAP_CELLS) net.pendingEdits.delete(net.pendingEdits.keys().next().value);
  netScheduleEdits();
}

function netPoseFlag(value, fallback) {
  return value === true || value === 1 ? 1 : value === false || value === 0 ? 0 : fallback;
}

function netPoseNumber(value, fallback, min, max) {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function netPoseYaw(value, fallback) {
  return Number.isFinite(value) ? Math.atan2(Math.sin(value), Math.cos(value)) : fallback;
}

function netPoseWeapon(value, fallback) {
  return typeof value === 'string' && WEAPON_BY_ID[value] ? value : WEAPON_BY_ID[fallback] ? fallback : WEAPONS[0].id;
}

function netPoseReload(value) {
  return Number.isFinite(value) && value >= 0 ? Math.min(1, value) : -1;
}

function netVoxelHitMessage(m, sender) {
  if (!m || !Number.isInteger(m.x) || !Number.isInteger(m.y) || !Number.isInteger(m.z) ||
      m.x < 0 || m.z < 0 || m.x >= WORLD || m.z >= WORLD || m.y < 1 || m.y >= HEIGHT ||
      !Number.isInteger(m.block) || m.block < 1 || m.block > 22 || m.block === WATER ||
      typeof m.weapon !== 'string' || !WEAPON_BY_ID[m.weapon] ||
      !Number.isFinite(m.amount) || m.amount <= 0 || m.amount > WEAPON_BY_ID[m.weapon].voxelDamage ||
      typeof m.hitId !== 'string' || !/^[\w.:-]{1,96}$/.test(m.hitId)) return null;
  const by = sender || m.by;
  if (typeof by !== 'string' || !/^[\w-]{1,40}$/.test(by)) return null;
  return {
    t: 'voxelHit', x: m.x, y: m.y, z: m.z, block: m.block, weapon: m.weapon,
    amount: Math.max(1, Math.floor(m.amount)), hitId: m.hitId, by,
    shotId: m.shotId, eventId: m.eventId, generation: m.generation, epoch: m.epoch
  };
}

function netRemoteReloadProgress(r, now) {
  if (!r.combat || r.hp <= 0 || r.reload < 0) return -1;
  const elapsed = Math.max(0, now - r.reloadAt) / 1000;
  const p = r.reload + elapsed / r.reloadTotal;
  if (p >= 1) { r.reload = -1; return -1; }
  return Math.max(0, p);
}

function netSetRemoteWeapon(r, id) {
  if (r.weapon === id) return;
  r.weapon = id;
  r.reload = -1;
  r.kick = r.firePose = 0;
  r.gun = attachAvatarGun(r.group, id);
}

function netMaxHp(r) {
  const base = roleOf(r).hp;
  return BC.api.rules?.health(r,base) ?? base;
}

function netApplyRemotePose(r, p) {
  const w = WEAPON_BY_ID[r.weapon];
  const authoritative = net.mode === 'mqtt' ? net.authPlayers.get(r.id) : p;
  const oldHp = r.hp;
  const life = authoritative && Number.isSafeInteger(authoritative.life) ? authoritative.life : r.life;
  if (life > r.life) { r.deadUntil = 0; r.deathNoted = false; }
  if (authoritative && !(oldHp <= 0 && life <= r.life && authoritative.hp > 0)) {
    r.hp = netPoseNumber(authoritative.hp, r.hp, 0, netMaxHp(authoritative || r));
    if (typeof authoritative.ruleId === 'string') r.ruleId = authoritative.ruleId;
    exoArmor(r,authoritative.armor);
    r.jetActive=+((r.armor>0 || BC.api.rules?.stats(authoritative)?.jet) && !!authoritative.jetActive);
  }
  r.life = Math.max(r.life, life || 0);
  if (oldHp <= 0 && r.hp > 0) r.deathNoted = false;
  // State scores are absolute, never added to event-side increments. In MQTT a
  // killer's state can beat another peer's died event; the next snapshot also
  // corrects that ordering instead of permanently keeping an extra kill.
  if (authoritative) {
    r.kills = Math.floor(netPoseNumber(authoritative.kills, r.kills, 0, 999999));
    r.deaths = Math.floor(netPoseNumber(authoritative.deaths, r.deaths, 0, 999999));
    r.queued = !!authoritative.queued;
  } else if (p.queued !== undefined) {
    r.queued = !!p.queued;
  }
  if (p.dragon !== undefined) r.dragon = netDragonRideable(p.dragon) ? p.dragon : -1;
  const fallbackCombat = p.build === undefined ? r.combat : 1 - netPoseFlag(p.build, 1 - r.combat);
  r.combat = netPoseFlag(p.combat, fallbackCombat);
  if (netPoseFlag(p.build, 0)) r.combat = 0;
  r.build = 1 - r.combat;
  if (p.reload !== undefined) {
    r.reload = netPoseReload(p.reload);
    r.reloadAt = performance.now();
    r.reloadTotal = netPoseNumber(p.reloadTotal, w.reload, 0.25, w.reload);
    r.reloadRounds = Math.round(netPoseNumber(p.reloadRounds, w.mag, 1, w.mag));
  }
  if (!r.combat || r.hp <= 0) { r.reload = -1; r.firePose = r.kick = 0; }
  const ready = r.combat && r.hp > 0 && r.dragon < 0 && !netRiderMounted(r.id) && netRemoteReloadProgress(r, performance.now()) < 0;
  r.aim = ready ? netPoseFlag(p.aim, r.aim) : 0;
  r.firing = ready ? netPoseFlag(p.firing, r.firing) : 0;
  if (r.dragon >= 0 || netRiderMounted(r.id)) r.firePose = r.kick = 0;
  r.crouch = netPoseFlag(p.crouch, r.crouch);
  if(p.form!==undefined)r.form=p.form;
  if(p.tile!==undefined)r.tile=p.tile;
  if(p.prone!==undefined)r.prone=p.prone;
  if(p.crawl!==undefined)r.crawl=p.crawl;
  r.slide = netPoseFlag(p.sliding === undefined ? p.slide : p.sliding, r.slide);
  r.fly = netPoseFlag(p.fly, r.fly);
  r.onGround = netPoseFlag(p.onGround, r.onGround);
  r.boost = r.fly ? netPoseFlag(p.boost, 0) : 0;
  r.dash = netPoseFlag(p.dash, 0);
  r.fuel = netPoseNumber(p.fuel, r.fuel, 0, 100);
  r.height = r.bodyHeight = netPoseNumber(p.bodyHeight === undefined ? p.height : p.bodyHeight,
    r.crouch || r.slide || r.dash ? 1.2 : 1.8, .6, 1.9);
  r.group.userData.colliderHeight = r.group.userData.bodyHeight = r.bodyHeight;
  r.team = netTeamFor(r.id);
}

function netRemoteAlive(r, now) {
  return r.hp > 0 && !(r.deadUntil > now) && !r.queued;
}

function netRemotePoseState(r, now) {
  return {
    pitch: r.pitch, aim: r.aim, firing: r.firing || r.firePose > 0,
    reload: netRemoteReloadProgress(r, now), reloadRounds: r.reloadRounds,
    weapon: r.weapon, combat: r.combat, alive: netRemoteAlive(r, now),
    kick: r.kick, crouch: r.crouch, slide: r.slide,
    boost: r.boost, fly: r.fly, fuel: r.fuel, dash: r.dash, height: r.height, bodyHeight: r.bodyHeight
  };
}

// One unused rig per skin. Build the texture sheets and outline geometry
// while the terrain worker runs, without creating players or advancing AI.
const netPreparedAvatars = new Map();
async function netPrepareAvatars(group) {
  for (const key of CHAR_KEYS) {
    const avatar = makeHumanoid(key, null);
    netPreparedAvatars.set(key, avatar);
    group.add(avatar);
    await MODES_worldYield();
  }
}

function removeRemote(id) {
  const r = net.players.get(id);
  if (!r) return;
  const jet = netAPI('jetpack');
  if (r.jetpackRig && jet && typeof jet.disposeRemoteRig === 'function') jet.disposeRemoteRig(r.jetpackRig);
  r.jetpackRig = null;
  scene.remove(r.group);
  net.players.delete(id);
  if (net.mode === 'mqtt') for (const [wire, name] of roomWireNames) if (name === id) roomWireNames.delete(wire);
  net.rxSeq.delete(id);
  updateRoomBadge();
}

function addRemote(p) {
  if (!p || typeof p.id !== 'string' || !/^[\w-]{1,40}$/.test(p.id) || p.id === net.id) return;
  if ((p.x !== undefined || p.y !== undefined || p.z !== undefined) && !netValidPosition(p)) return;
  const limit = net.mode === 'mqtt' ? NET_MAX_ROSTER : NET_MAX_PEERS;
  if (!net.players.has(p.id) && net.players.size >= limit - 1) return;
  const existing = net.players.get(p.id);
  const incomingChar = typeof p.character === 'string' && Object.prototype.hasOwnProperty.call(CHARACTERS, p.character)
    ? p.character : existing ? existing.character : 'steve';
  const incomingName = typeof p.name === 'string' ? safeName(p.name) : existing ? existing.name : 'Player';
  if (existing && (existing.character !== incomingChar || existing.name !== incomingName)) {
    const sequence = net.rxSeq.get(p.id);
    const authority = net.authPlayers.get(p.id);
    removeRemote(p.id);
    if (sequence !== undefined) net.rxSeq.set(p.id, sequence);
    if (authority) net.authPlayers.set(p.id, authority);
  }
  let r = net.players.get(p.id);
  let added = false;
  if (!r) {
    let group = netPreparedAvatars.get(incomingChar);
    if (group) {
      netPreparedAvatars.delete(incomingChar);
      if (incomingName) charAttachTag(group, incomingName);
    } else group = makeHumanoid(incomingChar, incomingName);
    const x = Number.isFinite(p.x) ? p.x : WORLD / 2;
    const y = Number.isFinite(p.y) ? p.y : 40;
    const z = Number.isFinite(p.z) ? p.z : WORLD / 2;
    group.visible = false;
    scene.add(group);
    r = {
      id: p.id, name: incomingName, character: incomingChar,
      group, x, y, z, tx: x, ty: y, tz: z,
      yaw: netPoseYaw(p.yaw, 0),
      tyaw: netPoseYaw(p.yaw, 0),
      pitch: 0, tpitch: 0,
      phase: 0, speed: 0, weapon: netPoseWeapon(p.weapon, 'pistol'), hp: roleOf(incomingChar).hp,
      aim: 0, deadUntil: 0, gun: null, jetpackRig: null, combat: 1, build: 0, firing: 0,
      firePose: 0, kick: 0, reload: -1, reloadAt: 0, reloadTotal: WEAPONS[0].reload,
      reloadRounds: WEAPONS[0].mag, crouch: 0, slide: 0, stance: 0, slidePose: 0,
      kills: existing ? existing.kills : 0, deaths: existing ? existing.deaths : 0,
      deathNoted: existing ? existing.deathNoted : false, life: existing ? existing.life : 0,
      boost: 0, fly: 0, onGround: 1, fuel: 100, dash: 0, dragon: -1, height: 1.8, bodyHeight: 1.8, poseDrop: 0, dashPose: 0, airPose: 0, team: null,
      stanceInput: { stance: 0, slide: 0, dash: 0, swing: 0, air: 0 },
      recvAt: performance.now(), lastRx: performance.now(), trail: [], renderPose: {}
    };
    net.players.set(p.id, r);
    if (existing) { r.hp = existing.hp; r.deadUntil = existing.deadUntil; }
    r.gun = attachAvatarGun(group, r.weapon);
    const jet = netAPI('jetpack');
    if (jet && typeof jet.createRemoteRig === 'function' && typeof jet.disposeRemoteRig === 'function') {
      r.jetpackRig = jet.createRemoteRig(group);
    }
    added = true;
  }
  const now = performance.now();
  if (net.mode === 'mqtt' && Number.isInteger(p.wire)) roomWireNames.set(p.wire, p.id);
  if (!r.trail) r.trail = [];
  const nx = Number.isFinite(p.x) ? p.x : r.tx;
  const ny = Number.isFinite(p.y) ? p.y : r.ty;
  const nz = Number.isFinite(p.z) ? p.z : r.tz;
  const jump = Math.abs(nx - r.x) + Math.abs(ny - r.y) + Math.abs(nz - r.z);
  const snap = added || jump > 32 || p.t === 'respawn' || (p.life !== undefined && p.life !== r.life);
  if (snap) {
    r.x = nx; r.y = ny; r.z = nz;
    r.trail.length = 0;
  }
  r.tx = nx; r.ty = ny; r.tz = nz;
  r.trail.push({ at: now, x: nx, y: ny, z: nz });
  if (r.trail.length > 12) r.trail.shift();
  r.recvAt = now;
  r.lastRx = now;
  r.tyaw = netPoseYaw(p.yaw, r.tyaw);
  r.tpitch = netPoseNumber(p.pitch, r.tpitch, -Math.PI / 2 + 0.02, Math.PI / 2 - 0.02);
  netSetRemoteWeapon(r, netPoseWeapon(p.weapon, r.weapon));
  netApplyRemotePose(r, p);
  if (snap) {
    // Bots and queue promotions can spawn AFTER updateNetPlayers, before this
    // frame is drawn. Move the whole rig (including shield) before showing it.
    r.group.position.set(r.x, r.y, r.z);
    r.group.rotation.y = r.yaw = r.tyaw;
    r.pitch = r.tpitch;
    r.group.visible = netRemoteAlive(r, now);
  }
  r.name = incomingName;
  const jet = netAPI('jetpack');
  if (r.jetpackRig && jet && typeof jet.updateRemoteRig === 'function') {
    let blocked = r.deadUntil > now;
    for (const lease of net.rides.values()) if (lease.id === r.id && lease.until > now) { blocked = true; break; }
    jet.updateRemoteRig(r.jetpackRig, r, 0, blocked);
  }
  if (added) updateRoomBadge();
}

function netInboundOK(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.t !== 'string' || msg.t.length > 24) return false;
  if (msg.room !== undefined && msg.room !== null && msg.room !== '') {
    const room = normalizeRoom(msg.room);
    if (room && net.room && room !== net.room) return false;
  }
  const idTypes = { join: 1, state: 1, leave: 1, reload: 1, shot: 1, died: 1, respawn: 1, ride: 1, rideGrant: 1, rideDenied: 1, breath: 1 };
  if (idTypes[msg.t] && msg.id != null &&
      (typeof msg.id !== 'string' || !/^[\w-]{1,40}$/.test(msg.id))) return false;
  if (typeof msg.name === 'string' && msg.name.length > 64) return false;
  if (msg.ruleId !== undefined && msg.ruleId !== '' && !BC.api.rules?.valid?.(msg.ruleId)) return false;
  if (typeof msg.victim === 'string' && msg.victim.length > 96) return false;
  if (typeof msg.by === 'string' && msg.by.length > 96) return false;
  if ((msg.t === 'respawn' || msg.x !== undefined || msg.y !== undefined || msg.z !== undefined) && !netValidPosition(msg)) return false;
  if (msg.player && (!netValidId(msg.player.id) || !netValidPosition(msg.player))) return false;
  if (msg.players !== undefined) {
    if (!Array.isArray(msg.players)) return false;
    if (msg.t === 'roster' && net.mode === 'mqtt') {
      if (msg.players.length > NET_MAX_ROSTER) return false;
      let humans = 0, seats = 0;
      for (const p of msg.players) {
        if (!p || !netValidId(p.id)) return false;
        if (p.ruleId !== undefined && p.ruleId !== '' && !BC.api.rules?.valid?.(p.ruleId)) return false;
        if (!netIsBotId(p.id) && ++humans > NET_MAX_PEERS) return false;
        if (!p.queued && ++seats > NET_MAX_PEERS) return false;
      }
    } else if (msg.players.length > NET_MAX_PEERS) return false;
  }
  if (msg.edits !== undefined && (!Array.isArray(msg.edits) || msg.edits.length > NET_MAX_EDITS)) return false;
  if (msg.seq !== undefined && (!Number.isSafeInteger(msg.seq) || msg.seq < 0)) return false;
  if (msg.sid !== undefined && (!Number.isSafeInteger(msg.sid) || msg.sid < 0)) return false;
  if (msg.generation !== undefined && (!Number.isSafeInteger(msg.generation) || msg.generation < 0)) return false;
  if (msg.epoch !== undefined && msg.epoch !== '' && !netToken(msg.epoch)) return false;
  if (msg.t === 'pong' && msg.at !== undefined && !Number.isFinite(msg.at)) return false;
  if (msg.seed !== undefined && !netValidSeed(msg.seed)) return false;
  return true;
}

function netAcceptPose(msg,preview=false) {
  const p = msg.player || msg;
  const id = p.id || (msg.t === 'health' ? net.id : '');
  if (!netValidId(id)) return false;
  const r = net.players.get(id);
  const life = id === net.id ? net.localLife : r ? r.life : 0;
  if (Number.isSafeInteger(p.life) && p.life < life) return false;
  const sid = net.mode==='mqtt' ? p.sid : Number.isSafeInteger(msg.sid) ? msg.sid : p.sid;
  if (Number.isSafeInteger(sid)) {
    const last = net.rxSeq.get(id);
    if (last !== undefined && sid <= last) return false;
    if(!preview)net.rxSeq.set(id, sid);
  }
  return true;
}

function netRememberState(p) {
  if (!p || !netValidId(p.id)) return;
  if (net.mode === 'mqtt' && Number.isInteger(p.wire)) roomWireNames.set(p.wire, p.id);
  const previous = net.authPlayers.get(p.id);
  if (previous && net.mode === 'mqtt' && net.id === net.hostId) return;
  if (previous) {
    const deadHp = previous.hp <= 0 && p.hp > 0 && (!Number.isSafeInteger(p.life) || p.life <= previous.life);
    const nextLife = Number.isSafeInteger(p.life) && p.life > previous.life;
    if(nextLife)roomCombat.retire(p.id,false);
    if(nextLife || p.ruleId!==previous.ruleId || p.team!==previous.team)previous.woundAt=undefined;
    Object.assign(previous, deadHp ? { ...p, hp: 0 } : p);
    if (nextLife) {
      previous.deathReported = false; previous.deathEvent = null; previous.deathAt = -Infinity;
      previous.trigger=previous.bag=null;previous.burnDue=0;
    }
    if (net.mode==='mqtt') {
      previous.gear=p.gear||null;
      previous.exoGrant=p.exoGrant||0;
    }
  }
  else net.authPlayers.set(p.id, { ...p });
  if(p.form!==undefined){
    const r=net.authPlayers.get(p.id);
    r.timers=p.timers;r.roleAt=performance.now();
    r.healDelay=p.healDelay||0;
  }
}

// Teams come from ONE place: the room authority's sticky per-player record.
// Every peer used to derive teams from its own sorted view of the roster, so
// the host and a victim could disagree and silently drop hits as "friendly".
function netTeamFor(id) {
  if (!NET_TEAM_MODES.has(net.matchMode)) return null;
  const record = net.authPlayers.get(id);
  if (record && (record.team === 'red' || record.team === 'blue')) return record.team;
  if (record && net.mode === 'mqtt' && net.hostId === net.id && net.authorityReady) return netAssignTeam(record);
  return null;
}

function netAssignTeam(record) {
  let red = 0, blue = 0;
  for (const r of net.authPlayers.values()) {
    if (r === record || r.queued) continue;
    if (r.team === 'red') red++;
    else if (r.team === 'blue') blue++;
  }
  record.team = blue < red ? 'blue' : 'red';
  return record.team;
}

const NET_TEAM_COMBAT_MS = 6000, NET_TEAM_SWITCH_MS = 10000;
function netTeamCombat(record, now = performance.now()) {
  if (record) record.teamReadyAt = Math.max(record.teamReadyAt || 0, now + NET_TEAM_COMBAT_MS);
}

// Anyone may switch their own team; the owner may move anyone.
function netRequestTeam(targetId, team) {
  if (team !== 'red' && team !== 'blue') return false;
  const target = netValidId(targetId) ? targetId : net.id;
  if (!net.online || !net.id) return false;
  if (target !== net.id && netOwnerId() !== net.id) { toast('仅房主可调整其他玩家阵营'); return false; }
  return netSend({ t: 'team', target, team });
}

function netOnTeamSet(msg) {
  if (!netValidId(msg.id) || (msg.team !== 'red' && msg.team !== 'blue')) return;
  const record = net.authPlayers.get(msg.id);
  if (record) {
    record.team = msg.team;
    record.teamReadyAt = performance.now() + NET_TEAM_SWITCH_MS;
  }
  if(record && net.mode==='mqtt' && record.hp>0) {
    record.hp=netMaxHp(record);record.healDelay=0;record.exoGrant=0;
    record.trigger=null;record.woundAt=undefined;
  }
  const remote = net.players.get(msg.id);
  if (remote) remote.team = netTeamFor(msg.id);
  const label = msg.team === 'red' ? '红队' : '蓝队';
  if (msg.id === net.id) {
    if (alive) {
      // Fresh life on the new side: full health at that team's spawn.
      let spawn = null;
      const modes = netAPI('modes');
      try { if (modes && typeof modes.respawnPoint === 'function') spawn = modes.respawnPoint(msg.team); } catch (e) { /* optional */ }
      if (!spawn || !Number.isFinite(spawn.x)) spawn = findSpawn();
      player.pos.set(spawn.x, spawn.y, spawn.z);
      player.vel.set(0, 0, 0);
      roleReset(player);
      if (typeof resetPlayerMotion === 'function') resetPlayerMotion();
      setHealth(MAX_HEALTH);
    }
    toast(msg.by && msg.by !== net.id ? '房主已将你移至' + label : '已加入' + label);
  } else {
    const name = remote ? remote.name : record && record.name ? record.name : '玩家';
    toast(safeName(name) + ' 加入了' + label);
  }
  if (typeof BC !== 'undefined' && BC.emit) BC.emit('teamChanged', msg.id, msg.team);
  if (net.mode === 'mqtt' && record?.hp > 0) BC.api.rules?.team?.(record);
  netEmitStatus();
}

// A zero in a snapshot is a recovery hint, not a second cause of death.
function netForceLocalDeath(p) {
  if (!alive || typeof die !== 'function') return;
  const event = net.mode==='mqtt' ? net.authPlayers.get(net.id)?.deathEvent : p.t==='died' ? p : p.deathEvent;
  if (net.mode==='mqtt' && (!event || event.id!==net.id || event.life!==p.life || !netToken(event.killId))) {
    roomCombat.request(net.id); return;
  }
  if (performance.now() - (net.respawnSentAt || -Infinity) < 2500) return;
  const info = event ? { ...event, authoritative: true } : { authoritative: true };
  die(event ? event.by : '', event ? event.byId || event.killerId : '', info);
}

function netIsBotId(id) { return typeof id === 'string' && id.startsWith('bot_'); }
function netIsQueued(id) {
  const target = id === undefined ? net.id : id;
  if (!target) return false;
  if (Array.isArray(net.joinQueue) && net.joinQueue.includes(target)) return true;
  const r = net.authPlayers && net.authPlayers.get(target);
  return !!(r && r.queued);
}
function netSyncQueueFlag() {
  if (typeof BC !== 'undefined' && BC.flags) BC.flags.queued = net.mode === 'mqtt' && netIsQueued(net.id);
}
function netBroadcastQueue() {
  if (net.mode !== 'mqtt' || net.hostId !== net.id || !net.authorityReady) return;
  net.joinQueue = net.joinQueue.filter((id) => {
    const r = net.authPlayers.get(id);
    return !!(r && r.queued && !netIsBotId(id));
  });
  let aliveBots = 0;
  for (const r of net.authPlayers.values()) if (netIsBotId(r.id) && r.hp > 0) aliveBots++;
  netMqttAuthority({ t: 'queue', queue: net.joinQueue.slice(), aliveBots });
  netSyncQueueFlag();
  if (typeof BC !== 'undefined' && BC.emit) BC.emit('queueChanged', net.joinQueue.slice(), aliveBots);
}

function netEnemies(a, b) {
  if (!a || !b || a === b) return false;
  if (netIsQueued(a) || netIsQueued(b)) return false;
  const team = netTeamFor(a);
  return !team || team !== netTeamFor(b);
}

function netEnterFromQueue(spawn) {
  respawn(spawn);
  setHealth(MAX_HEALTH);
  combatRollLifeSlots(false);
  toast('已有空位，你已加入对局！');
}

function netApplyOwnState(p) {
  if (!p || (p.id && p.id !== net.id) || (Number.isSafeInteger(p.life) && p.life < (net.localLife || 0))) return;
  const nextLife = Number.isSafeInteger(p.life) && p.life > (net.localLife || 0);
  if (!nextLife && Number.isSafeInteger(p.sid) && p.sid < net.healthSid) return;
  if (p.ruleId !== undefined) BC.api.rules?.adopt?.(p.ruleId);
  if (p.character && !p.queued && typeof applyCharacter==='function') applyCharacter(p.character,true);
  const wasQueued = !!(BC.flags && BC.flags.queued);
  const nowQueued = p.queued !== undefined ? !!p.queued : netIsQueued(net.id);
  const own = net.authPlayers.get(net.id);
  if (own && p.queued !== undefined) own.queued = nowQueued;
  if (own && p.ruleId !== undefined) own.ruleId = p.ruleId;
  if (nowQueued) {
    if (!net.joinQueue.includes(net.id)) net.joinQueue.push(net.id);
  } else if (p.queued !== undefined) {
    net.joinQueue = net.joinQueue.filter((id) => id !== net.id);
  }
  netSyncQueueFlag();
  const promoted = wasQueued && !nowQueued && p.hp > 0;
  if (nextLife) {
    roleReset(player);
    net.localLife = p.life;
    net.respawnSentAt = 0;
    net.healthSid = -1;
    if (p.hp > 0 && !alive && !nowQueued) {
      alive = true;
      if (typeof resetPlayerMotion === 'function') resetPlayerMotion();
      if (typeof deathEl !== 'undefined' && deathEl) deathEl.classList.remove('show');
      if (!promoted && typeof BC !== 'undefined' && BC.emit) BC.emit('respawn');
    }
  }
  if (promoted) netEnterFromQueue(p);
  else if (net.mode==='mqtt' && nextLife && p.hp>0 && !nowQueued) roomSyncLifeKit(p);
  if(!nowQueued&&p.hp>0)exoArmor(player,p.armor);
  if (Number.isSafeInteger(p.sid)) net.healthSid = p.sid;
  if (Number.isFinite(p.hp) && alive && p.hp > 0) setHealth(netPoseNumber(p.hp, health, 0, MAX_HEALTH));
  if (Number.isFinite(p.kills)) kills = Math.floor(netPoseNumber(p.kills, kills, 0, 999999));
  if (Number.isFinite(p.deaths)) deaths = Math.floor(netPoseNumber(p.deaths, deaths, 0, 999999));
  setKd();
  if (Number.isFinite(p.hp) && p.hp <= 0 && alive && !nowQueued &&
      (!Number.isSafeInteger(p.life) || p.life === (net.localLife || p.life))) netForceLocalDeath(p);
}

function netKillInfo(msg) {
  return {
    killerId: msg.killerId || msg.byId || '', victimId: msg.victimId || msg.id,
    byId: msg.byId || msg.killerId || '', weapon: msg.weapon, head: !!msg.head,
    verdict:msg.verdict===true, explosive:msg.explosive===true, environment:msg.weapon==='airdrop',
    killerPos: msg.killerPos || null, victimPos: msg.victimPos || null,
    pos: msg.killerPos || null, killId: msg.killId, authoritative: true,
    predicted: false, localKill: false, optimistic: false,
    personalKill: (msg.killerId || msg.byId) === net.id,
    killerTeam: msg.killerTeam, victimTeam: msg.victimTeam,
    mode: net.matchMode, seed: net.seed, generation: net.generation,
    life: msg.life, deaths: msg.deaths, kills: msg.kills,
    killerKills: msg.killerKills, scoreSeq: msg.scoreSeq, confirmed: true,
    localDeath: (msg.victimId || msg.id) === net.id
  };
}

function netAnnounceKill(msg) {
  if (!netToken(msg.killId) || net.seenKills.has(msg.killId)) return;
  const info = netKillInfo(msg);
  net.seenKills.add(msg.killId);
  while (net.seenKills.size > 512) net.seenKills.delete(net.seenKills.values().next().value);
  const previous = net.killContext;
  net.killContext = info;
  try {
    // Combat owns confirmed-only feed/banner/scoring and its return gate.
    // Never bypass it with an additional killfeed emit.
    return addKillFeed(msg.by, msg.victim, info) === true;
  } finally { net.killContext = previous; }
}

function netReceiveRide(msg) {
  const index = netDragonIndex(msg, net.seed);
  const id = msg.riderId || msg.id;
  const rules = netDragonRules(), descriptor = rules && rules.descriptor(net.seed, index);
  if (!descriptor || !netValidId(id) || msg.generation !== net.generation || msg.seed !== net.seed ||
      (msg.dragonCount !== undefined && msg.dragonCount !== netDragonCount(net.seed)) ||
      !netDragonRoleMatches(msg, descriptor)) return false;
  const previous = net.rides.get(index);
  if (msg.active === 0 || msg.active === false || msg.t === 'rideDenied') {
    if (previous && msg.lease && msg.lease !== previous.lease) return false;
    if (!previous || previous.id === id) net.rides.delete(index);
    return true;
  }
  if (netPoseFlag(msg.active, -1) !== 1 || !netDragonRideable(index) || !netValidPosition(msg) || !netToken(msg.lease) ||
      !Number.isFinite(msg.yaw) || !Number.isFinite(msg.pitch) || Math.abs(msg.pitch) > Math.PI / 2 ||
      !Number.isFinite(msg.remainingMs) || msg.remainingMs <= 0) return false;
  if (previous && previous.id !== id && previous.until > performance.now()) return false;
  for (const [other, lease] of net.rides) if (other !== index && lease.id === id && lease.until > performance.now()) return false;
  const until = performance.now() + Math.max(0, Math.min(30000, msg.remainingMs));
  net.rides.set(index, { ...previous, ...msg, id,
    until: previous && previous.lease === msg.lease ? Math.min(previous.until, until) : until });
  return true;
}

function netReceiveBreath(msg) {
  const index = netDragonIndex(msg, net.seed);
  const id = msg.riderId || msg.id, lease = net.rides.get(index);
  const rules = netDragonRules(), descriptor = rules && rules.descriptor(net.seed, index);
  if (!netDragonRideable(index) || msg.seed !== net.seed || msg.generation !== net.generation ||
      (msg.dragonCount !== undefined && msg.dragonCount !== netDragonCount(net.seed)) ||
      !netDragonRoleMatches(msg, descriptor) ||
      !lease || lease.id !== id || lease.until <= performance.now() || msg.lease !== lease.lease ||
      !netValidPosition(msg) || Math.hypot(msg.x - lease.x, msg.y - lease.y, msg.z - lease.z) > 10 ||
      !Number.isFinite(msg.dx) || !Number.isFinite(msg.dy) || !Number.isFinite(msg.dz)) return false;
  const length = Math.hypot(msg.dx, msg.dy, msg.dz);
  return length >= 0.5 && length <= 1.5 && (msg.targets === undefined ||
    (Array.isArray(msg.targets) && msg.targets.length <= NET_MAX_PEERS && msg.targets.every(netValidId)));
}

function handleNet(msg, from, nested, settled=false) {
  if (!netInboundOK(msg)) return;
  if (msg.t !== 'match' && msg.t !== 'seed' && msg.t !== 'edit' && msg.t !== 'edits' &&
      msg.generation !== undefined && msg.generation !== net.generation) return;
  if (msg.epoch && net.epoch && msg.epoch !== net.epoch) return;
  if (!['match', 'seed', 'join'].includes(msg.t) && msg.seed !== undefined && msg.seed !== net.seed) return;
  if (['state', 'join', 'reload', 'respawn', 'health', 'correction'].includes(msg.t)) {
    if (net.mode==='mqtt' && (msg.t!=='join' && msg.player || !roomCombat.state(msg.player||msg))) return;
    if (!netAcceptPose(msg))return;
  }
  if (msg.t === 'died' && (!netToken(msg.killId) || !netValidId(msg.victimId || msg.id))) return;
  if (msg.t === 'died' && !settled && net.seenKills.has(msg.killId)) {
    if(net.mode!=='mqtt')netReceiveScores(msg);
    return;
  }
  if ((msg.t === 'ride' || msg.t === 'rideGrant' || msg.t === 'rideDenied') && !netReceiveRide(msg)) return;
  if (msg.t === 'breath' && !netReceiveBreath(msg)) return;
  if (msg.t === 'dragons' && !netReceiveDragonCatalog(msg, from)) return;
  if (msg.t === 'hit' && net.mode!=='mqtt' && netToken(msg.eventId) && net.seenHits.has(msg.eventId)) return;
  if (net.mode==='mqtt' && !settled && msg.t!=='shot' && !roomCombat.accept(msg))return;
  if (msg.t === 'shot') {
    const key = netToken(msg.shotId) || (netValidId(msg.id) && Number.isSafeInteger(msg.sid) ? msg.id + ':shot:' + msg.sid : '');
    if (!key || net.mode!=='mqtt' && net.seenShots.has(key)) return;
    if (net.mode==='mqtt' && !roomCombat.accept(msg))return;
    if(net.mode!=='mqtt') {
      net.seenShots.add(key);
      while (net.seenShots.size > 512) net.seenShots.delete(net.seenShots.values().next().value);
    }
  }
  const rxNow = performance.now();
  if (!nested) {
    if (net.mode !== 'mqtt' || from !== net.id) net.lastRx = rxNow;
    net.lastPacketAt = rxNow;
    net.packetCount++;
    if (typeof BC !== 'undefined' && BC.emit) {
      // The riding owner authenticates MQTT's publishing host in id and reads
      // the actual actor from riderId. Dispatch still uses the actor's id.
      const hook = net.mode === 'mqtt' && from === net.hostId &&
        ['ride', 'rideGrant', 'rideDenied', 'breath', 'died', 'leave'].includes(msg.t)
        ? { ...msg, id: from, riderId: msg.riderId || msg.victimId || msg.id, authorityId: from } : msg;
      BC.emit('netPacket', hook);
    }
  }

  try {
    switch (msg.t) {
    case 'join':
      if (msg.player) netRememberState(msg.player);
      { // Tell the room about newcomers, but not about everyone already there as you arrive.
        const p = msg.player || msg, fresh = !net.players.has(p.id) && p.id !== net.id;
        addRemote(p);
        if (fresh && net.mode === 'mqtt' && performance.now() - net.onlineAt > 3000 && net.players.has(p.id) && !netIsBotId(p.id)) toast(netPeerName(p.id) + ' 加入房间');
      }
      if (!net.warned) toast('已连接 · 当前 ' + netPlayerCount() + ' 人在线');
      net.warned = true;
      netEmitStatus();
      break;
    case 'dragonLife':
      dragonLifeReceive(msg);
      break;
    case 'matchEnd':
      if(net.mode!=='mqtt' || roomCombat.winner(msg))matchEndReceive(msg);
      break;
    case 'combatBase':
      if(net.mode==='mqtt' && from===net.hostId && msg.authoritative===true)roomCombat.recover(msg);
      break;
    case 'queue': {
      const nextQueue = Array.isArray(msg.queue) ? msg.queue.filter(netValidId) : [];
      const wasQueued = !!(BC.flags && BC.flags.queued);
      net.joinQueue = nextQueue;
      for (const r of net.authPlayers.values()) r.queued = nextQueue.includes(r.id);
      for (const r of net.players.values()) r.queued = nextQueue.includes(r.id);
      netSyncQueueFlag();
      if (!wasQueued && BC.flags && BC.flags.queued) {
        const pos = nextQueue.indexOf(net.id) + 1;
        if (typeof toast === 'function') toast('房间已满，正在排队（第 ' + pos + ' 位），等待空位');
      } else if (wasQueued && BC.flags && !BC.flags.queued) {
        const selfRec = net.authPlayers.get(net.id);
        if (!selfRec || selfRec.hp > 0) {
          netEnterFromQueue();
        }
      }
      if (typeof BC !== 'undefined' && BC.emit) BC.emit('queueChanged', nextQueue.slice(), Number(msg.aliveBots) || 0);
      netEmitStatus();
      break;
    }
    case 'leave':
      if (roomNet.standby.has(msg.id)) roomLinkClose(roomNet.standby.get(msg.id));
      roomCombat.retire(msg.id);
      net.authPlayers.delete(msg.id);
      for (const [index, lease] of net.rides) if (lease.id === msg.id) net.rides.delete(index);
      if (net.mode === 'mqtt') {
        const queued = net.joinQueue.includes(msg.id);
        if (queued) {
          net.joinQueue = net.joinQueue.filter((q) => q !== msg.id);
          netSyncQueueFlag();
          if (typeof BC !== 'undefined' && BC.emit) BC.emit('queueChanged', net.joinQueue.slice(), 0);
        }
        if (net.players.has(msg.id) && !netIsBotId(msg.id)) toast(netPeerName(msg.id) + ' 离开房间');
      }
      removeRemote(msg.id);
      netEmitStatus();
      break;
    case 'state': {
      netRememberState(msg);
      if (msg.id === net.id) { netApplyOwnState(msg); break; }
      addRemote(msg);
      break;
    }
    case 'states':
      for (const p of (msg.players || [])) if (p && p.t === 'state') handleNet(p, from, true);
      break;
    case 'roster': {
      if(net.mode==='mqtt' && !roomCombat.roster(msg))break;
      if(from===net.hostId&&net.id!==net.hostId&&msg.scale!==undefined){
        BC.flags.scaleLocked=!!msg.scaleLocked;
        BC.api.modes?.syncScale?.(msg.scale);
      }
      if (net.mode === 'mqtt' && net.id !== net.hostId && from === net.hostId) {
        if (msg.balance) BC.api.balance?.receive(msg.balance);
        if (msg.botSettings) net.botSettings = msg.botSettings;
        if (msg.drop) BC.api.airdrop?.receive(msg.drop);
        if (Array.isArray(msg.queue)) net.joinQueue = msg.queue.filter(netValidId);
        if (roomNet.control?.managed) net.ownerId=roomNet.control.owner;
        else if (netValidId(msg.ownerId) && !netIsBotId(msg.ownerId)) net.ownerId = msg.ownerId;
        if (Array.isArray(msg.successors)) net.successors = msg.successors.filter(netValidId).slice(0, NET_MAX_PEERS);
        if (!roomNet.control?.managed && msg.tickets && typeof msg.tickets === 'object' && !Array.isArray(msg.tickets)) {
          net.seatTickets.clear();
          for (const [id, ticket] of Object.entries(msg.tickets)) {
            if (netValidId(id) && netToken(ticket)) net.seatTickets.set(id, ticket);
          }
        }
      }
      const ids = new Set();
      for (const p of (msg.players || [])) {
        if (!p || !netValidId(p.id) || !netValidPosition(p)) continue;
        ids.add(p.id);
        if (net.mode==='mqtt') {
          if(!roomCombat.state(p,'roster'))continue;
          roomCombat.beginSeat(p);
        }
        if (!netAcceptPose(p)) continue;
        netRememberState(p);
        if (net.id !== net.hostId && p.charges) BC_THROW.restore(net.authPlayers.get(p.id), p.charges, rxNow);
        if (p.id === net.id) netApplyOwnState(p);
        else addRemote(p);
      }
      for (const id of [...net.players.keys()]) if (!ids.has(id)) { roomCombat.retire(id); net.authPlayers.delete(id); removeRemote(id); }
      resolveDefaultName(msg.players);
      netReceiveScores(msg);
      netEmitStatus();
      break;
    }
    case 'balance':
      if (net.mode === 'mqtt' && from === net.hostId && from !== net.id) BC.api.balance?.receive(msg.balance);
      break;
    case 'health':
      if(net.mode==='mqtt')netRememberState(msg);
      netApplyOwnState(msg);
      break;
    case 'teamSet':
      netOnTeamSet(msg);
      break;
    case 'teamWait':
      if (Number.isInteger(msg.seconds) && msg.seconds > 0 && msg.seconds <= NET_TEAM_SWITCH_MS / 1000)
        toast(msg.seconds + ' 秒后可换队');
      break;
    case 'correction':
      if (msg.id === net.id && netValidPosition(msg)) {
        if(net.mode==='mqtt')netRememberState(msg);
        player.pos.set(msg.x, msg.y, msg.z);
        player.vel.set(0, 0, 0);
        netApplyOwnState(msg);
      }
      break;
    case 'edit':
      applyNetEdit(msg);
      break;
    case 'edits':
      netRememberEditBatch(msg);
      for (const e of (msg.edits || [])) applyNetEdit({ ...e, generation: msg.generation, epoch: msg.epoch });
      break;
    case 'editAck':
    case 'editReject':
      netEditResponse(msg);
      break;
    case 'throwStart': case 'throwZone':
      BC.api.throwables?.receive(msg);
      break;
    case 'rocketEnd': case 'rocketSync':
      if(net.mode==='mqtt' && from===net.hostId && msg.authoritative){
        if(msg.t==='rocketEnd')BC.api.rockets?.receive(msg);
        else BC.api.rockets?.restore(msg.data);
      }
      break;
    case 'airdrop': case 'relic': case 'sunburst': case 'verdictFx':
      if (net.mode!=='mqtt' || from!==net.hostId || !msg.authoritative) break;
      if(msg.t==='airdrop') {
        if(from!==net.id) BC.api.airdrop?.receive(msg.data);
      } else if(msg.t==='relic') BC.api.airdrop?.grantLocal(msg);
      else if(msg.t==='verdictFx') BC.api.verdict?.receive(msg);
      else if(netValidPosition(msg.point)) BC.emit('sunburst',msg.point,msg.charged===true);
      break;
    case 'voxelHit': {
      const hit = netVoxelHitMessage(msg, msg.id || msg.by);
      if (hit && (net.mode === 'mqtt' || hit.by !== net.id) && typeof applyVoxelDamage === 'function') applyVoxelDamage(hit);
      break;
    }
    case 'hit':
      if (!Number.isFinite(msg.dmg) || msg.dmg <= 0 || !netValidId(msg.target) || !netValidId(msg.byId)) break;
      if (net.mode!=='mqtt' && netToken(msg.eventId)) net.seenHits.add(msg.eventId);
      while (net.seenHits.size > 256) net.seenHits.delete(net.seenHits.values().next().value);
      if (msg.target !== net.id && Number.isFinite(msg.health) && netEnemies(msg.byId, msg.target)) {
        const targetRecord = net.authPlayers.get(msg.target);
        if (targetRecord && (!Number.isSafeInteger(msg.life) || msg.life >= targetRecord.life) &&
            (!Number.isSafeInteger(msg.sid) || !Number.isSafeInteger(targetRecord.sid) || msg.sid >= targetRecord.sid)) {
          targetRecord.hp = netPoseNumber(msg.health, targetRecord.hp, 0, netMaxHp(targetRecord));
          if (!msg.kill)exoArmor(targetRecord,msg.armor);
          if (Number.isSafeInteger(msg.sid)) targetRecord.sid = msg.sid;
          const remote = net.players.get(msg.target);
          if (remote) {remote.hp = targetRecord.hp;exoArmor(remote,msg.kill?0:msg.armor)}
          if (msg.kill && netToken(msg.kill.killId)) {
            targetRecord.deathReported = true;
            targetRecord.deathEvent = msg.kill;
            if (!Number.isFinite(targetRecord.deathAt)) targetRecord.deathAt = rxNow;
          }
          if ((remote || msg.weapon === 'frag') && msg.byId === net.id && msg.authoritative === true) {
            BC.emit('playerHit', {
              targetId: msg.target, byId: msg.byId, damage: msg.dmg, health: targetRecord.hp,
              head: !!netPoseFlag(msg.head, 0), weapon: msg.weapon, life: msg.life,
              shotId: msg.shotId, eventId: msg.eventId, generation: net.generation, authoritative: true
            });
          }
        }
      }
      if (msg.target === net.id) {
        if (!Number.isFinite(msg.dmg) || msg.dmg <= 0 || !netValidId(msg.byId)) break;
        const verdict=msg.verdict===true && msg.authoritative===true && from===net.hostId;
        if (net.mode!=='mqtt' && msg.dmg > netDamageLimit(msg.weapon,msg.head,verdict,msg.authoritative===true)) break;
        if (Number.isSafeInteger(msg.life) && msg.life < (net.localLife || 0)) break;
        if (Number.isSafeInteger(msg.sid) && msg.sid < net.healthSid && net.mode!=='mqtt') break;
        const previousDamage = net.damageContext, previousKill = net.killContext;
        net.damageContext = msg;
        if (msg.kill && netToken(msg.kill.killId)) net.killContext = netKillInfo(msg.kill);
        try {
          const amount = net.mode==='mqtt' || Number.isFinite(msg.armor) ? msg.dmg :
            Number.isFinite(msg.health) ? Math.max(0, health - Math.max(0, msg.health)) : msg.dmg;
          const accepted = amount > 0
            ? applyDamage(amount, msg.by, !!netPoseFlag(msg.head, 0), msg.byId, { ...msg, authoritative: true })
            : alive && netEnemies(msg.byId, net.id);
          if (accepted !== false) {
            if (alive && Number.isFinite(msg.health) && msg.health > 0) setHealth(netPoseNumber(msg.health, health, 0, MAX_HEALTH));
            if (Number.isSafeInteger(msg.sid)) net.healthSid = msg.sid;
            const own = net.authPlayers.get(net.id);
            if (own && Number.isFinite(msg.health)) {
              own.hp = msg.health;
              exoArmor(own,msg.kill?0:msg.armor);
              if (Number.isSafeInteger(msg.sid)) own.sid = msg.sid;
              if (msg.kill && netToken(msg.kill.killId)) {
                own.deathReported = true; own.deathEvent = msg.kill;
                if (!Number.isFinite(own.deathAt)) own.deathAt = rxNow;
              }
            }
          }
        } finally { net.damageContext = previousDamage; net.killContext = previousKill; }
        // applyDamage owns local hit/death sounds and hooks; do not voice twice.
      }
      // Delivery and deduplication are atomic. The local death hook may have
      // already drawn the feed; still commit both records and the team score.
      if(net.mode==='mqtt' && msg.kill)handleNet(msg.kill,from,false,true);
      break;
    case 'reload': {
      if (msg.id === net.id) break;
      netRememberState(msg);
      addRemote(msg);
      const r = net.players.get(msg.id);
      if (r) updateAvatarWeaponPose(r.group, netRemotePoseState(r, performance.now()), 0);
      break;
    }
    case 'shot': {
      if(msg.weapon==='rpg' && msg.rocket && msg.rocket.uid===msg.shotId && msg.rocket.owner===msg.id &&
          msg.rocket.life===msg.life && msg.authoritative && net.mode==='mqtt' && from===net.hostId)
        BC.api.rockets?.receive(msg.rocket);
      if (msg.id === net.id) break;
      const r = net.players.get(msg.id);
      if (!r || r.hp <= 0 || r.deadUntil > performance.now() || r.dragon >= 0 || netRiderMounted(r.id)) break;
      if (netPoseFlag(msg.build, r.build) || !netPoseFlag(msg.combat, r.combat)) break;
      r.lastRx = rxNow;
      r.shieldUntil = 0;
      netSetRemoteWeapon(r, netPoseWeapon(msg.weapon, r.weapon));
      r.combat = 1;
      r.build = 0;
      r.pitch = r.tpitch = netPoseNumber(msg.pitch, r.tpitch, -Math.PI / 2 + 0.02, Math.PI / 2 - 0.02);
      r.yaw = r.tyaw = netPoseYaw(msg.yaw, r.tyaw);
      r.group.rotation.y = r.yaw;
      r.aim = netPoseFlag(msg.aim, r.aim);
      r.reload = -1;
      r.firePose = r.kick = 1;
      updateAvatarWeaponPose(r.group, netRemotePoseState(r, performance.now()), 0);
      // getWorldPosition updates just the muzzle and its ancestors. The draw
      // updates the rest of the character once, even for several shots.
      const pos = remoteFlashPosition;
      if (r.group.userData.gun) r.group.userData.gun.userData.muzzle.getWorldPosition(pos);
      else pos.set(r.x, r.y + 1.4, r.z);
      remoteMuzzle(pos);
      const dist = pos.distanceTo(camera.position);
      const spatialAudio = netAPI('audio');
      if (dist < 75 && !(spatialAudio && spatialAudio.available)) {
        const w = WEAPON_BY_ID[r.weapon];
        playShot(w, Math.max(0.05, 1 - dist / 75) * 0.95);
      }
      if (msg.weapon!=='rpg' && typeof addTracer === 'function' && Number.isFinite(msg.tx) && Number.isFinite(msg.ty) && Number.isFinite(msg.tz)) {
        addTracer(pos, new THREE.Vector3(msg.tx, msg.ty, msg.tz));
      }
      netEmitSfx({
        kind: 'shot', weapon: r.weapon, byId: r.id,
        position: netPositionSfx(msg) || { x: pos.x, y: pos.y, z: pos.z },
        volume: Math.max(0.05, 1 - dist / 90)
      });
      break;
    }
    case 'died': {
      if (net.mode==='mqtt')roomCombat.remember(msg);
      const knownLife = msg.id === net.id ? net.localLife : (net.players.get(msg.id) || {}).life;
      const past=settled?.past || Number.isSafeInteger(msg.life) && msg.life<(knownLife||0);
      const victim = !past && net.players.get(msg.id);
      const firstDeath = !net.seenKills.has(msg.killId);
      const record = !past && net.authPlayers.get(msg.id);
      if (record) {
        BC.api.airdrop?.clearActor(record);
        record.hp = 0; record.deaths = msg.deaths; record.kills = msg.kills;
        record.life = msg.life; record.deathReported = true;
        record.deathEvent = msg;
        if(net.mode==='mqtt'){
          record.wounds=msg.proof[0];record.trigger=null;
          record.down=msg.scoreSeq;
        }
        if (!Number.isFinite(record.deathAt)) record.deathAt = rxNow;
        if (Number.isSafeInteger(msg.sid)) record.sid = Math.max(record.sid || 0, msg.sid);
      }
      if (victim) {
        victim.lastRx = rxNow;
        victim.deaths = Math.floor(netPoseNumber(msg.deaths, victim.deaths, 0, 999999));
        victim.kills = Math.floor(netPoseNumber(msg.kills, victim.kills, 0, 999999));
        victim.deathNoted = true;
      }
      if (!past && msg.id === net.id) netApplyOwnState(net.mode==='mqtt' ?
        {id:msg.id,life:msg.life,sid:msg.sid,hp:0,kills:msg.kills,deaths:msg.deaths} : {...msg,hp:0});
      if (!settled?.departed && msg.byId && msg.byId === net.id) {
        kills = Math.floor(netPoseNumber(msg.killerKills, kills, 0, 999999));
        setKd();
        if (firstDeath) {
          toast('已淘汰 ' + safeName(msg.victim));
          playTone(880, 0.08, 'triangle', 0.08);
        }
      } else if (!settled?.departed && msg.byId && msg.byId !== msg.id) {
        const killer = net.players.get(msg.byId);
        if (killer) killer.kills = Math.floor(netPoseNumber(msg.killerKills, killer.kills, 0, 999999));
      }
      const killerRecord = !settled?.departed && net.authPlayers.get(msg.byId);
      if (killerRecord && Number.isFinite(msg.killerKills)) killerRecord.kills = msg.killerKills;
      if (victim && firstDeath) netEmitSfx({ kind: 'death', weapon: msg.weapon,
        position: { x: victim.x, y: victim.y + victim.bodyHeight * 2 / 3, z: victim.z }, volume: 1, killId: msg.killId });
      if(!past && !settled?.departed)netAnnounceKill(msg);
      netReceiveScores(msg);
      if(past && msg.byId===net.id && net.matchMode==='gungame')BC.api.modes?.applyLoadout();
      if(net.mode==='mqtt')roomCombat.finishEnd();
      {
        const r = victim;
        if (r) {
          r.deadUntil = performance.now() + netModeRespawnMs() + 100;
          r.hp = 0;
          r.trail.length = 0;
          r.reload = -1;
          r.firePose = r.kick = r.firing = 0;
          updateAvatarWeaponPose(r.group, netRemotePoseState(r, performance.now()), 0);
          r.group.visible = false;
        }
      }
      break;
    }
    case 'respawn': {
      netRememberState(msg);
      if (msg.id === net.id) { netApplyOwnState(msg); break; }
      const r = net.players.get(msg.id);
      if (r) {
        r.deadUntil = 0;
        r.deathNoted = false;
        r.shieldUntil = performance.now() + SPAWN_SHIELD_MS;
        r.hp = netPoseNumber(msg.hp, netMaxHp(r), 1, netMaxHp(r));
        r.reload = -1;
        r.firePose = r.kick = r.firing = r.aim = 0;
      }
      addRemote(msg);
      break;
    }
    case 'pong': {
      netRecordPong(msg, from);
      break;
    }
    case 'ping': {
      if (net.mode !== 'mqtt' || !Number.isFinite(msg.at) || from === net.id || msg.to !== net.id || !Number.isSafeInteger(msg.seq)) break;
      {
        const link = roomNet.links.get(from);
        netSend({ t: 'pong', at: msg.at, seq: msg.seq, to: from,
          top: link?.frameTop, received: link?.frameMask,
          loss: net.id===net.hostId && rxNow-link?.lossAt<2500 ? link.loss : undefined,
          frameMs: net.id === net.hostId ? net.hostFramePeakMs : undefined });
      }
      break;
    }
    case 'seed':
    case 'match': {
      if (net.mode === 'mqtt' && from !== net.hostId) break;
      netReceiveConfig(msg, net.hostId);
      netEmitStatus();
      break;
    }
    case 'rideGrant':
    case 'rideDenied':
    case 'ride':
    case 'dragons':
      break;
    case 'breath':
      // 46-riding.js owns remote flame particles/voice through netPacket.
      if (!netAPI('riding')) netEmitSfx({ kind: 'breath', position: netPositionSfx(msg), volume: 0.7 });
      break;
  }
  } catch (err) {
    // A malformed peer packet must never break the receive path.
    console.warn('[net] ignored packet', err);
  }
}

/* ---------------- session cleanup ---------------- */
function netCancelSession(clearHistory, keepAuthority) {
  net.session++;
  roomCombat.reset(!keepAuthority);
  if (net.mode === 'mqtt') roomResetTimeline();
  netStopPing();
  netDropQueue();
  net.configTask = null;
  net.configVersion++;
  net.rxSeq.clear();
  net.rides.clear();
  net.dragonCatalog.clear();
  net.seenHits.clear();
  net.seenShots.clear();
  net.pendingEdits.clear();
  netClearEdits(clearHistory);
  net.healthSid = -1;
  net.ping = net.jitter = net.lastPong = net.lastRx = net.onlineAt = 0;
  net.pingSource = '';
  net.hostFramePeakMs = null;
  for (const id of [...net.players.keys()]) removeRemote(id);
  for (const flash of remoteFlashes) recycleRemoteFlash(flash);
  remoteFlashes.length = 0;
  net.seatTickets.clear();
  net.ticket = '';
  if (!keepAuthority) {
    if(net.mode){
      BC.flags.scaleLocked=false;
      if(net.id!==net.hostId)BC.api.modes?.syncScale?.(1);
    }
    BC.api.balance?.leave();
    BC.api.airdrop?.end();
    BC.api.bots?.leaveRoom?.();
    BC.api.throwables?.reset();
    net.botSettings = null;
    net.authPlayers.clear();
    net.seenKills.clear();
    net.localLife = 0;
    net.hostId = null;
    net.ownerId = null;
    net.hostTerm = 0;
    net.recoverTerm=0;
    net.successors = [];
    net.seed = net.matchMode = null;
    net.generation = 0;
    net.epoch = '';
    net.forceRideable = false;
    net.configPending = net.configError = net.localReset = net.localWorldReset = false;
    net.matchScores.red = net.matchScores.blue = 0;
    net.scoreSeq = -1;
    net.joinQueue = [];
    netSyncQueueFlag();
  }
  net.authorityReady = false;
  if (typeof BC !== 'undefined' && BC.flags) {
    BC.flags.roomAuthorityReady = false;
    BC.flags.roomHostId = net.hostId || '';
  }
}

function netDisconnect(reason) {
  const active = !!net.mode;
  mqttClearTimers();
  roomStop();
  net.online = false;
  netCancelSession(true, false);
  mqtt.limiters.clear();
  net.mode = null;
  net.id = null;
  net.room = '';
  net.desync = false;
  updateRoomBadge();
  if (active) netEmitStatus();
  if (active && reason && typeof toast === 'function') toast(reason);
  return active;
}

/* ---------------- internet room authority (historical mode name "mqtt") ---------------- */
function netMqttAction(type) {
  switch (type) {
    case 'join': case 'roomSetting': case 'state': case 'reload': case 'shot': case 'hit':
    case 'verdict': case 'throwPrep': case 'throwCast': case 'throwZone':
    case 'voxelHit': case 'edit': case 'edits': case 'died': case 'respawn':
    case 'ride': case 'breath': case 'dragons': case 'team': case 'dragonHit': return true;
    default: return false;
  }
}

function netMqttBudget(id, bytes, control, authority) {
  const now = performance.now(), lane = control ? 'c' : authority ? 'a' : 'r';
  const key = id + ':' + lane, rate = control ? 8 : authority ? 1000 : 100;
  const burst = control ? 12 : authority ? 256 : 140;
  const byteRate = authority ? 1200 * 1024 : 180000;
  let bucket = mqtt.limiters.get(key);
  if (!bucket) {
    if (mqtt.limiters.size >= NET_MAX_PEERS * 3) return false;
    bucket = { at: now, messages: burst, bytes: byteRate, drops: 0, blockedUntil: 0 };
    mqtt.limiters.set(key, bucket);
  }
  const dt = Math.max(0, now - bucket.at) / 1000;
  bucket.messages = Math.min(burst, bucket.messages + dt * rate);
  bucket.bytes = Math.min(byteRate, bucket.bytes + dt * byteRate);
  bucket.at = now;
  if (now < bucket.blockedUntil || bucket.messages < 1 || bucket.bytes < bytes) {
    if (++bucket.drops > 400) { bucket.blockedUntil = now + NET_PEER_TIMEOUT; bucket.drops = 0; }
    return false;
  }
  bucket.messages--;
  bucket.bytes -= bytes;
  bucket.drops = Math.max(0, bucket.drops - 1);
  return true;
}

function netMqttRecord(id, msg, create) {
  let r = net.authPlayers.get(id);
  if (!r) {
    if (!create || !netValidPosition(msg) || net.authPlayers.size >= NET_MAX_ROSTER ||
        (!netIsBotId(id) && netHumanSeatsFull())) return null;
    const character=ROLE_BY_KEY.has(msg.character)?msg.character:'cj';
    r = { id, name: 'Player', character, x: msg.x, y: msg.y, z: msg.z,
      yaw: 0, pitch: 0, weapon: 'pistol', hp: roleOf(character).hp, kills: 0, deaths: 0,
      life: roomCombat.nextLife(id), aim: 0, firing: 0, combat: 1, build: 0, reload: -1,
      reloadTotal: WEAPON_BY_ID.pistol.reload, reloadRounds: WEAPON_BY_ID.pistol.mag,
      crouch: 0, slide: 0, fly: 0, onGround: 1, boost: 0, dash: 0, fuel: 100, height: 1.8,
      bodyHeight: 1.8, dragon: -1, deathReported: false, deathEvent: null, team: null, queued: false,
        ticket: roomNet.control?.managed ? '' : netToken(msg.ticket) || '' };
    net.authPlayers.set(id, r);
    netAssignTeam(r);
  }
  if (!r.authoritySeat) {
    const now = performance.now();
    r.authoritySeat=true;
    r.seqIn = r.stateIn = -1;
    r.outSid = Math.max(Number.isSafeInteger(r.sid) ? r.sid : 0, net.rxSeq.get(id) || 0,
      id === net.id ? net.healthSid : 0);
    r.positionAt = r.healthAt = now;
    r.lastDamageAt = r.hp < netMaxHp(r) ? now-6000+(r.healDelay??6000) : -Infinity;
    delete r.healDelay;
    r.lastFireAt = -Infinity;
    r.fireClockOrigin = Number.isFinite(msg.clockAt) && msg.clockAt >= 0 ? now - msg.clockAt : null;
    r.editAt = now;
    r.editTokens = NET_EDIT_BURST;
    if (!r.editBatches) r.editBatches = new Map();
    r.awaitingSpawn = msg.generation !== net.generation || msg.seed !== net.seed;
    if (!Number.isFinite(r.deathAt)) r.deathAt = r.hp <= 0 ? now - netModeRespawnMs() : -Infinity;
  }
  if (r.hp <= 0) r.deathReported = true;
  else if (r.deathReported) { r.deathReported = false; r.deathEvent = null; r.deathAt = -Infinity; }
  r.lastRx = performance.now();
  return r;
}

function netMqttAdvanceHealth(r, now=performance.now()) {
  if (r.healthAt>=now) return;
  const maxHp=netMaxHp(r);
  if (r.hp > 0 && r.hp < maxHp) {
    const from = Math.max(r.healthAt || now, r.lastDamageAt + 6000);
    if (now > from) r.hp = Math.min(maxHp, r.hp + (now - from) * (roleOf(r).heal+(r.armor?EXO.heal:0))/1000);
  }
  r.healthAt = now;
}

function netMqttReload(r, now=performance.now()) {
  if (!r.combat || r.hp <= 0 || !(r.reload >= 0)) return -1;
  const value = r.reload + Math.max(0, now - r.reloadAt) / (r.reloadTotal * 1000);
  if (value >= 1) { r.reload = -1; return -1; }
  return value;
}

function netMqttPose(r, msg) {
  if(r.id===net.id) {
    const armor=r.armor||0;
    roleCopy(r,player);
    r.armor=armor;
  }
  netMqttAdvanceHealth(r);
  const slot=msg.slot===1?1:0, requested=netPoseWeapon(msg.weapon,r.weapon);
  const pair=roomKit(r);
  if (!pair || pair[slot]===requested) r.slot=slot;
  else if (pair[r.slot]!==r.weapon) r.slot=0;
  const weapon = pair ? pair[r.slot] : BC_WEAPON_RULES.equipped(net.matchMode,requested,r.kills);
  if (weapon !== r.weapon) { r.reload = -1; r.firing = 0; }
  r.weapon = weapon;
  const w = WEAPON_BY_ID[weapon];
  r.yaw = netPoseYaw(msg.yaw, r.yaw);
  r.pitch = netPoseNumber(msg.pitch, r.pitch, -Math.PI / 2 + 0.02, Math.PI / 2 - 0.02);
  r.combat = netPoseFlag(msg.combat, msg.build === undefined ? r.combat : 1 - netPoseFlag(msg.build, r.build));
  if (netPoseFlag(msg.build, 0)) r.combat = 0;
  r.build = 1 - r.combat;
  if (msg.reload !== undefined) {
    // The private bag and the public animation must describe the same slot.
    // A cosmetic pose cannot start or complete an authority-side reload.
    const g=r.roomGun,key=w.relic?w.id+':'+r.slot:w.id;
    const load=g?.life===r.life && g.reload?.key===key && BC.api.rules?.stats(r)?.ammoCost!==0 ? g.reload:null;
    r.reloadAt=performance.now();
    r.reloadTotal=load?.total||Math.max(.25,w.reload*roleOf(r).reload);
    const left=load?load.finishAt-r.reloadAt:0;
    r.reload=left>0?Math.max(0,1-left/(1000*r.reloadTotal)):-1;
    r.reloadRounds=load?Math.max(1,w.mag-(g.ammo.get(key)??w.mag)):w.mag;
  }
  const ready = r.combat && r.hp > 0 && r.dragon < 0 && netMqttReload(r) < 0;
  r.aim = ready ? netPoseFlag(msg.aim, r.aim) : 0;
  r.firing = ready ? netPoseFlag(msg.firing, r.firing) : 0;
  r.crouch = netPoseFlag(msg.crouch, r.crouch);
  r.slide = netPoseFlag(msg.sliding === undefined ? msg.slide : msg.sliding, r.slide);
  r.fly = r.hp > 0 ? netPoseFlag(msg.fly, r.fly) : 0;
  r.onGround = netPoseFlag(msg.onGround, r.onGround);
  r.boost = r.fly ? netPoseFlag(msg.boost, 0) : 0;
  r.dash = r.hp > 0 ? netPoseFlag(msg.dash, 0) : 0;
  r.fuel = netPoseNumber(msg.fuel, r.fuel, 0, 100);
  r.height = r.bodyHeight = netPoseNumber(msg.bodyHeight === undefined ? msg.height : msg.bodyHeight,
    r.crouch || r.slide || r.dash ? 1.2 : 1.8, .6, 1.9);
  if (!ready) r.reload = r.hp <= 0 || !r.combat ? -1 : r.reload;
}

function netMqttPublic(r, now=performance.now()) {
  netMqttAdvanceHealth(r,now);
  const dragon = netDragonRideable(r.dragon) ? r.dragon : -1;
  const reload = netMqttReload(r,now), ready = r.combat && r.hp > 0 && dragon < 0 && reload < 0;
  return { id: r.id, wire: roomWireNumber(r), name: r.name, character: r.character, x: r.x, y: r.y, z: r.z,
    form:r.form||0,tile:r.tile||0,prone:r.prone||0,crawl:r.crawl||0,timers:roleTimers(r),
    armor:r.armor||0,jetActive:r.jetActive||0,jetLeft:r.armor||r.jetHold?r.jetLeft:undefined,
    jetHold:r.armor||r.jetHold?r.jetHold:undefined,exoGrant:r.exoGrant||undefined,
    healDelay:r.lastDamageAt+6000>now?r.lastDamageAt+6000-now:undefined,
    wounds:r.wounds||0,down:r.hp<=0?r.deathEvent?.scoreSeq:undefined,
    yaw: r.yaw, pitch: r.pitch, weapon: r.weapon, hp: r.hp, kills: r.kills, deaths: r.deaths,
    life: r.life, aim: ready ? r.aim : 0, firing: ready ? r.firing : 0, combat: r.combat, build: r.build,
    reload, reloadTotal: r.reloadTotal, reloadRounds: r.reloadRounds,
    crouch: r.crouch, slide: r.slide, sliding: r.slide, fly: r.fly, onGround: r.onGround, boost: r.boost,
    dash: r.dash, fuel: r.fuel, height: r.height, bodyHeight: r.bodyHeight,
    queued: r.queued ? 1 : 0,
    gear:r.gear||undefined,slot:r.slot,
    ruleId: BC.api.rules?.id?.(r),
    dragon, team: r.team || netAssignTeam(r), generation: net.generation, sid: ++r.outSid };
}

function netMqttResetMatch() {
  net.matchScores.red = net.matchScores.blue = 0;
  net.scoreSeq = mqtt.scoreSerial = 0;
  for (const r of net.authPlayers.values()) {
    roleReset(r);
    r.kills = r.deaths = 0;
    r.wounds=0;
    r.gear=r.bag=r.pair=null;r.slot=0;
    r.weapon = BC_WEAPON_RULES.equipped(net.matchMode, r.weapon, 0);
    r.life = (Number.isSafeInteger(r.life) ? r.life : 0) + 1;
    BC.api.rules?.spawn?.(r);
    r.hp = netMaxHp(r);
    r.deathReported = false;
    r.deathEvent = null;
    r.dragon = -1;
    r.trigger=r.impact=null;
    r.aim = r.firing = r.fly = r.boost = r.dash = 0;
    r.reload = -1;
    r.queued = net.joinQueue.includes(r.id);
    r.pouch = null;
    r.drive = null;
    r.assignedSpawn = false;
    r.awaitingSpawn = true;
    r.healthAt = performance.now();
    r.lastDamageAt = -Infinity;
    r.teamReadyAt = 0;
  }
  net.joinQueue = net.joinQueue.filter(id => net.authPlayers.has(id));
  netSyncQueueFlag();
}

function netMqttAuthority(packet, to) {
  if (!net.online || !net.authorityReady || net.hostId !== net.id) return false;
  if (roomNet.control?.paused) return false;
  if (!to && (packet.kill || ['teamSet','queue','leave','died','respawn','balance','matchEnd','join'].includes(packet.t))) roomNet.save?.dirty();
  packet = { ...packet, generation: net.generation, epoch: net.epoch, authoritative: true };
  const envelope = { t: 'authority', hostId: net.id, generation: net.generation,
    epoch: net.epoch, wireSeq: ++mqtt.wireSeq, packet };
  if (to) envelope.to = to;
  // Publish before applying locally: breaking cover or ending a match can
  // produce another reliable event synchronously. Peers must see the cause first.
  const sent = netSend(envelope);
  if (!to || to === net.id) handleNet(packet, net.id);
  return sent;
}

// Relays run on arrival, with the timer set to the remaining interval so packets
// never wait a full extra NET_SEND_MS tick before leaving the host.
function netMqttQueueState(packet) {
  mqtt.pendingStates.set(packet.id, true);
  const remain = (roomNet.stream?.interval ?? NET_SEND_MS) - (performance.now() - mqtt.stateFlushAt) - .9;
  if (remain <= 0) netMqttFlushStates();
  else if (!mqtt.stateTimer) mqtt.stateTimer = setTimeout(netMqttFlushStates, remain);
}

function netMqttFlushStates() {
  if (mqtt.stateTimer) { clearTimeout(mqtt.stateTimer); mqtt.stateTimer = null; }
  if (!net.online || net.hostId !== net.id || !net.authorityReady || !mqtt.pendingStates.size) return;
  const now = performance.now(), remain = (roomNet.stream?.interval ?? NET_SEND_MS) - (now - mqtt.stateFlushAt) - .9;
  if (remain > 0) { mqtt.stateTimer = setTimeout(netMqttFlushStates, remain); return; }
  mqtt.stateFlushAt = now;
  mqtt.pendingStates.clear();
  roomPublishWorld(now);
}

function netMqttRoster(to, handoff = false) {
  if (net.hostId !== net.id || !net.authorityReady) return;
  const config = BC.api.bots?.config;
  const now = performance.now();
  // Waiters only need identity and a valid position for takeover. They get a
  // fresh pose, movement stream and loadout on promotion.
  const players = [];
  for (const r of net.authPlayers.values()) {
    if (r.queued) {
      players.push({ id:r.id, name:r.name, autoName:!!r.autoName, character:r.character, team:r.team,
        x:r.x, y:r.y, z:r.z, hp:r.hp, life:r.life, sid:++r.outSid, queued:1, weapon:r.weapon,
        ruleId: BC.api.rules?.id?.(r) });
    } else {
      players.push({ ...netMqttPublic(r), autoName: !!r.autoName, charges: r.pouch ? BC_THROW.snapshot(r,now) : undefined });
    }
  }
  const packet = { t: 'roster', hostId: net.id, players,
    scale:BC.flags.roundScale||1,scaleLocked:!!BC.flags.scaleLocked,
    ownerId: netOwnerId(), successors: net.successors,
    balance: to ? BC.api.balance?.snapshot : undefined, // final handoff or resync, not every heartbeat
    queue: net.joinQueue.slice(), botSettings: config && { roomTarget: config.roomTarget, skill: config.skill, airdrop:config.airdrop },
    drop:BC.api.airdrop?.snapshot(now),
    scores: { ...net.matchScores }, scoreSeq: Math.max(0, net.scoreSeq) };
  // Seat credentials go only to the device about to take over, never to the
  // whole room. Other clients never need another player's reconnect ticket.
  if (handoff && to && !roomNet.control?.managed) {
    const tickets = {};
    for (const r of net.authPlayers.values()) {
      if (netIsBotId(r.id) || r.id === net.id || r.id === to) continue;
      const ticket = netToken(r.ticket) || netToken(net.seatTickets.get(r.id));
      if (ticket) tickets[r.id] = ticket;
    }
    packet.tickets = tickets;
  }
  netMqttAuthority(packet, to);
}

function netMqttPosition(r, msg, spawn) {
  if (!netValidPosition(msg)) return false;
  if (r.hp <= 0 && !spawn) return true;
  if (r.id !== net.id && !r.isBot) {
    if (!netWorldBusy() && !r.queued && (spawn || r.awaitingSpawn || !r.drive)) {
      roomSpawnDrive(r, (spawn || r.awaitingSpawn) && !r.assignedSpawn);
    }
    // Guest poses describe equipment; feet come only from validated inputs.
    return true;
  }
  // The local player has already run the same fixed steps as a remote drive.
  const pos = r.id === net.id ? player.pos : msg;
  if (!netValidPosition(pos)) return false;
  const now = performance.now(), elapsed = Math.max(0, now - r.positionAt) / 1000;
  // 64 is an L1 travel envelope, NOT a 28m/s total-vector cap: legal 28m/s
  // horizontal boost plus 17.5m/s ascent (also diagonal) fits comfortably.
  const limit = Math.max(24, Math.min(96, elapsed * 64 + 4));
  if (!spawn && !r.awaitingSpawn && Math.abs(pos.x - r.x) + Math.abs(pos.y - r.y) + Math.abs(pos.z - r.z) > limit) {
    netMqttAuthority({ t: 'correction', ...netMqttPublic(r) }, r.id);
    return true;
  }
  r.x = pos.x; r.y = pos.y; r.z = pos.z;
  r.positionAt = now;
  r.awaitingSpawn = false;
  return true;
}

function netMqttWeaponAllowed(id, kills, r, slot) {
  const pair=r && roomKit(r);
  if (pair && ((slot!==0 && slot!==1) || pair[slot]!==id)) return false;
  return BC_WEAPON_RULES.allows(net.matchMode, id, kills,r?.gear?.pair);
}

function netStoreCell(edit) {
  const key = edit.x + ',' + edit.y + ',' + edit.z;
  const old = net.editHistory.get(key);
  if (old && old.sid >= edit.sid) return;
  net.editHistory.set(key,edit);
  roomNet.save?.remember(edit,old);
}

function netMqttCommitCell(cell) {
  const edit = { t: 'edit', x: cell.x, y: cell.y, z: cell.z, b: cell.b, sid: ++mqtt.editSerial,
    generation: net.generation, epoch: net.epoch };
  netStoreCell(edit);
  return edit;
}

function netMqttFireLock(r, msg, now=performance.now()) {
  const w = WEAPON_BY_ID[msg.weapon];
  if (!w) return false;
  // Launchers share a separate 800 ms lock across both tubes. A player can
  // switch to a rifle after a breach without inheriting that launcher lock.
  const fireGap = BC.api.rules?.stats(r)?.fireGap;
  const g=roomGunFor(r);
  const id = netToken(msg.shotId), stamp = msg.shotAt;
  if (!id || !Number.isFinite(stamp) || stamp < 0 || stamp > Number.MAX_SAFE_INTEGER) return false;
  const ordinal=Number(id.slice(r.id.length+6,id.lastIndexOf(':')));
  if (!Number.isSafeInteger(ordinal) || ordinal<1 || ordinal<=(r.lastTrigger||0) ||
      id!==r.id+':shot:'+ordinal+':'+r.page) return false;
  const origin = Math.min(now - stamp, r.fireClockOrigin ?? Infinity);
  // A frame can cross a deadline. Carry that debt into the next interval
  // instead of discounting every shot. Also spend time on the host clock.
  const same=g.fireKey===g.key && g.fireWeapon===w.id;
  const due=same ? g.nextFire||0 : 0;
  const arrived=same ? r.fireArrival : -Infinity;
  if (stamp+origin<now-1500 || (fireGap !== 0 && (stamp+50<due || arrived>now))) return false;
  if (!w.infinite || !same) r.spinClock=null;
  let interval=fireGap !== undefined ? 1000*fireGap : w.infinite ? 1000*BC_WEAPON_RULES.cadence(r.spinClock??={},w,stamp) : 60000/w.rpm;
  if (w.burst && fireGap === undefined) {
    g.rounds=same && stamp-r.lastFireAt<w.burstGap*1000-50 ? (g.rounds||0)+1 : 1;
    if (g.rounds===w.burst) { g.rounds=0; interval=w.burstGap*1000; }
  }
  g.nextFire=Math.max(stamp,due)+interval;
  g.fireKey=g.key;g.fireWeapon=w.id;
  r.fireClockOrigin = origin;
  r.lastFireAt = stamp;
  r.lastTrigger=ordinal;
  r.fireArrival = Math.max(now-ROOM_HISTORY_MS,arrived??-Infinity)+interval;
  return true;
}

function netMqttLeasePacket(lease, active, reason) {
  return { t: active ? 'rideGrant' : 'ride', id: lease.id, riderId: lease.id,
    active: active ? 1 : 0, dragon: lease.dragon, index: lease.dragon, lease: lease.lease,
    x: lease.x, y: lease.y, z: lease.z, yaw: lease.yaw, pitch: lease.pitch,
    remainingMs: active ? Math.max(0, lease.until - performance.now()) : 0,
    seed: net.seed, dragonCount: netDragonCount(net.seed), reason };
}

function netMqttReleaseRide(r, reason) {
  const lease = net.rides.get(r.dragon);
  r.dragon = -1;
  if (!lease || lease.id !== r.id) return;
  net.rides.delete(lease.dragon);
  netMqttAuthority(netMqttLeasePacket(lease, false, reason));
}

function netMqttRide(r, msg) {
  const index = netDragonIndex(msg, net.seed), now = performance.now();
  const rules = netDragonRules(), descriptor = rules && rules.descriptor(net.seed, index);
  const deny = (reason) => netMqttAuthority({ t: 'rideDenied', id: r.id, riderId: r.id,
    dragon: index, index, seed: net.seed,
    dragonCount: netDragonCount(net.seed), reason }, r.id);
  if (msg.active === false || msg.active === 0) {
    const current = net.rides.get(r.dragon);
    if (current && (current.dragon !== index || msg.lease !== current.lease || !netDragonRoleMatches(msg, descriptor))) { deny('stale lease'); return; }
    netMqttReleaseRide(r, 'manual'); return;
  }
  if (msg.active !== true && msg.active !== 1 || !netDragonRoleMatches(msg, descriptor) ||
      !netValidPosition(msg) || !Number.isFinite(msg.yaw) || !Number.isFinite(msg.pitch) || r.hp <= 0 || NET_MODE_WEAPONS[net.matchMode]) {
    deny('invalid'); return;
  }
  if (!netDragonRideable(index) || (typeof dragons !== 'undefined' && dragons[index] && dragons[index].down)) { deny('not rideable'); return; }
  let lease = net.rides.get(index);
  if (lease && lease.until <= now) {
    const rider = net.authPlayers.get(lease.id);
    if (rider) netMqttReleaseRide(rider, 'time');
    else net.rides.delete(index);
    lease = null;
  }
  if (lease && lease.id !== r.id) { deny('occupied'); return; }
  if (r.dragon >= 0 && r.dragon !== index) { deny('already riding'); return; }
  if (!lease) {
    const dragon = typeof dragons !== 'undefined' ? dragons[index] : null;
    const catalog = net.dragonCatalog.get(index);
    if (netWorldBusy() || netCurrentSeed() !== net.seed || !catalog || catalog.seed !== net.seed ||
        catalog.generation !== net.generation || !dragon || dragon.index !== index || !dragon.group ||
        (dragon.seed !== undefined && dragon.seed !== net.seed)) { deny('world pending'); return; }
    const p = dragon.group.position;
    if (Math.hypot(msg.x - p.x, msg.y - p.y, msg.z - p.z) > 10 ||
        Math.hypot(msg.x - r.x, msg.y - r.y, msg.z - r.z) > 10) { deny('out of range'); return; }
    lease = { id: r.id, dragon: index, lease: net.epoch + ':' + net.id + ':ride:' + (++net.eventSeq),
      until: now + 30000, at: now, breathAt: -Infinity, x: msg.x, y: msg.y, z: msg.z,
      yaw: netPoseYaw(msg.yaw, 0), pitch: netPoseNumber(msg.pitch, 0, -1.5, 1.5),
      seed: net.seed, generation: net.generation, epoch: net.epoch };
    r.dragon = index;
    r.aim = r.firing = 0;
    r.trigger=null;
    net.rides.set(index, lease);
    netMqttAuthority(netMqttLeasePacket(lease, true, 'granted'));
    return;
  }
  if (msg.lease !== lease.lease) { deny('stale lease'); return; }
  const limit = Math.max(8, Math.min(96, (now - lease.at) * 0.048 + 3));
  if (Math.hypot(msg.x - lease.x, msg.y - lease.y, msg.z - lease.z) > limit) {
    netMqttAuthority(netMqttLeasePacket(lease, true, 'correction'), r.id); return;
  }
  lease.x = msg.x; lease.y = msg.y; lease.z = msg.z;
  r.x = msg.x; r.y = msg.y; r.z = msg.z;   // shots at the rider are judged from here
  r.positionAt = performance.now();
  lease.yaw = netPoseYaw(msg.yaw, lease.yaw);
  lease.pitch = netPoseNumber(msg.pitch, lease.pitch, -1.5, 1.5);
  lease.at = now;
  netMqttAuthority({ ...netMqttLeasePacket(lease, true, 'pose'), t: 'ride' });
}

function netMqttDeath(victim, killer, weapon, head, source, proof) {
  if (victim.deathReported || victim.queued || !proof || !netToken(source) ||
      (killer ? victim.hp!==0 || !netEnemies(killer.id,victim.id) : weapon!=='airdrop')) return null;
  victim.hp = 0;
  BC.api.airdrop?.clearActor(victim);
  victim.deathReported = true;
  victim.deathAt = performance.now();
  victim.deaths++;
  victim.aim = victim.firing = victim.fly = victim.boost = victim.dash = 0;
  victim.reload = -1;
  victim.trigger=null;
  netMqttReleaseRide(victim, 'death');
  if (killer) {
    killer.kills++;
    const team = netTeamFor(killer.id);
    if (team) net.matchScores[team]++;
  }
  const scoreSeq=++mqtt.scoreSerial;
  const event = { t: 'died', id: victim.id, victimId: victim.id, victim: victim.name,
    byId: killer ? killer.id : '', killerId: killer ? killer.id : '', by: killer ? killer.name : '空投箱',
    weapon, head: !!head, killId: roomCombat.killId(scoreSeq), source, proof, byLife:killer?.life||0,
    scores: { ...net.matchScores }, scoreSeq,
    authoritative: true, generation:net.generation, epoch:net.epoch, life: victim.life, sid: ++victim.outSid,
    kills: victim.kills, deaths: victim.deaths, killerKills: killer ? killer.kills : undefined,
    killerTeam: killer ? netTeamFor(killer.id) : null, victimTeam: netTeamFor(victim.id),
    killerPos: killer ? { x: killer.x, y: killer.y, z: killer.z } : null,
    victimPos: victim.id===net.id ? {x:player.pos.x,y:player.pos.y,z:player.pos.z} : { x: victim.x, y: victim.y, z: victim.z } };
  roomCombat.decorate(event);
  victim.deathEvent = event;
  net.scoreSeq = event.scoreSeq;
  if (typeof window.__bcOnAuthDeath === 'function') {
    try { window.__bcOnAuthDeath(victim, killer, weapon, head, event); } catch (e) { /* bots hook optional */ }
  }
  return event;
}

function netDamageLimit(weapon,head,verdict,authority) {
  if(weapon==='dragon')return 55;
  if(!Object.hasOwn(WEAPON_BY_ID,weapon))return authority && BC_THROW.valid(weapon)?BC_THROW.items[weapon].power:0;
  const w=WEAPON_BY_ID[weapon];
  if(weapon==='tianfa' && verdict)return w.splash*w.mag;
  return combatShotDamage(w,head);
}

function netMqttDamage(attacker, target, amount, weapon, head, eventId, origin) {
  netMqttAdvanceHealth(target);
  if (target.hp <= 0 || target.queued || attacker.queued || !netEnemies(attacker.id, target.id) || performance.now() < (target.shieldUntil || 0)) return;
  const verdict = weapon==='tianfa' && origin?.verdict===true;
  // Resolve a direct orb only after advancing regen on the authority clock.
  if(verdict && !origin.explosive)amount=combatVerdictDamage(target.hp,target.armor);
  else amount=Math.round(Math.min(netDamageLimit(weapon,head,verdict,true),amount));
  if (!Number.isFinite(amount) || amount <= 0) return;
  const absorbed=target.armor>0, before=target.hp, suit=target.armor||0;
  const source=weapon==='dragon'?eventId:origin?.id;
  if (!netToken(source) || target.deathReported) return;
  const proof=roomCombat.damageProof(target,amount,origin);
  target.hp = Math.max(0, before - exoDamage(target,amount,weapon,origin?.explosive===true));
  const armor=target.armor||0;
  if(target.hp<=0)roomCombat.contact(proof,origin);
  else {
    if (origin.contact) roomCombat.trace(proof,origin,target.id);
    roomCombat.record(target,attacker,weapon,head,source,proof);
  }
  if((target.form||absorbed && weapon!=='fire') && target.drive){
    const d=target.drive;
    exoArmor(d.body,target.armor);
    if(target.form)roleRelease(d.body,d.motion);
    roomCopyMovement(target,{yaw:target.yaw,pitch:target.pitch,aim:false,firing:false},performance.now());
    d.hash=roomMotionHash(d.body,d.motion);d.syncAt=-Infinity;
    roomDriveSync(target);
  }
  target.lastDamageAt = target.healthAt = performance.now();
  if (typeof window.__bcOnAuthHit === 'function' && target.isBot && target.hp > 0) {
    try { window.__bcOnAuthHit(target.id, attacker ? attacker.id : '', origin); } catch (e) { /* bots hook optional */ }
  }
  const kill = target.hp <= 0 ? netMqttDeath(target, attacker, weapon, head, source, proof) : null;
  netMqttAuthority({ t: 'hit', target: target.id, dmg: amount, health: target.hp, weapon, head: !!head,
    armor:suit?armor:undefined, proof:kill?undefined:proof,
    byId: attacker.id, by: attacker.name, eventId, life: target.life, sid: ++target.outSid, kill:kill||undefined,
    shotId:source, verdict: verdict || undefined,
    from: { x: origin.x, y: origin.y, z: origin.z } });
  netMqttQueueState({ id: target.id });
}

function netMqttBreath(r, msg) {
  const index = netDragonIndex(msg, net.seed);
  const lease = net.rides.get(index), now = performance.now();
  const rules = netDragonRules(), descriptor = rules && rules.descriptor(net.seed, index);
  if (!netDragonRideable(index) || !lease || lease.id !== r.id || lease.until <= now || r.hp <= 0 || msg.lease !== lease.lease ||
      !netDragonRoleMatches(msg, descriptor) ||
      !netValidPosition(msg) || Math.hypot(msg.x - lease.x, msg.y - lease.y, msg.z - lease.z) > 10 ||
      !Number.isFinite(msg.dx) || !Number.isFinite(msg.dy) || !Number.isFinite(msg.dz)) return;
  const length = Math.hypot(msg.dx, msg.dy, msg.dz);
  if (length < 0.5 || length > 1.5 || now - lease.breathAt < 180 ||
      (msg.targets !== undefined && (!Array.isArray(msg.targets) || msg.targets.length > NET_MAX_PEERS || msg.targets.some((id) => !netValidId(id))))) return;
  lease.breathAt = now;
  const dx = msg.dx / length, dy = msg.dy / length, dz = msg.dz / length, targets = [];
  for (const target of net.authPlayers.values()) {
    if (target.hp <= 0 || !netEnemies(r.id, target.id) || (msg.targets && !msg.targets.includes(target.id))) continue;
    const x = target.x - msg.x, y = target.y + target.bodyHeight * 0.55 - msg.y, z = target.z - msg.z;
    const distance = Math.hypot(x, y, z);
    if (distance > 18 || (distance > 0.001 && (x * dx + y * dy + z * dz) / distance < NET_BREATH_COS)) continue;
    targets.push(target.id);
    netMqttDamage(r, target, 55, 'dragon', false, lease.lease + ':breath:' + (++net.eventSeq), msg);
  }
  netMqttAuthority({ t: 'breath', id: r.id, riderId: r.id, dragon: index, lease: lease.lease,
    x: msg.x, y: msg.y, z: msg.z, dx, dy, dz, targets, seed: net.seed, dragonCount: netDragonCount(net.seed) });
}

function netMqttProcess(msg, from, budgeted) {
  if (roomNet.control?.paused) return false;
  if (roomNet.control?.managed && from!==net.id && !netIsBotId(from) && !roomNet.control.members.has(from)) return false;
  if (!net.online || !net.authorityReady || net.hostId !== net.id || !netMqttAction(msg.t)) return false;
  if (!netInboundOK(msg) || !netValidId(from) || netIsBotId(from)) return true;
  if (from!==net.id && !budgeted && !netMqttBudget(from, JSON.stringify(msg).length, false, false)) return true;
  if (msg.t==='join' && (typeof msg.page!=='string' || !/^[a-f0-9]{8}$/.test(msg.page))) return true;
  const existed = net.authPlayers.has(from);
  if (existed && msg.t === 'join' && !roomNet.control?.managed) {
    const known = net.authPlayers.get(from);
    const ticket = netToken(msg.ticket), expected = netToken(known.ticket) || netToken(net.seatTickets.get(from));
    // Reusing a held seat requires the credential issued at first join. A
    // device taking over without a planned handoff learns it on this first
    // authenticated return, then keeps enforcing it.
    if (expected && ticket !== expected) {
      roomSend({ t: 'sessionReject', to: from });
      return true;
    }
  }
  if (!existed && msg.t === 'join' && from !== net.id &&
      (netHumanSeatsFull() || BC.api.bots?.admission?.() === 'full')) {
    roomSend({ t: 'roomFull', to: from });
    return true;
  }
  // A delayed resync from the previous host or round must not reset this
  // seat's sequence counters, even if the same player is still connected.
  const resuming=msg.t==='join' && msg.resumeStream!==undefined && roomNet.control?.managed;
  if (resuming && (msg.hostTerm!==net.hostTerm || msg.epoch!==net.epoch ||
      msg.generation!==net.generation || msg.seed!==net.seed)) return true;
  const r = netMqttRecord(from, msg, msg.t === 'join');
  if (!r) return true;
  if (msg.t === 'join') {
    const ticket = roomNet.control?.managed ? '' : netToken(msg.ticket);
    if (ticket && !r.ticket) r.ticket = ticket;
    net.seatTickets.delete(from);
    // A refreshed or reopened page starts its sequence numbers again. An
    // authenticated join opens a fresh ordered stream for this held seat.
    const link=roomNet.links.get(from);
    if (link?.page && link.page!==msg.page || resuming && r.page!==msg.page) return true;
    if(link)link.page=msg.page;
    if (r.page!==msg.page) {
      r.seqIn=r.stateIn=-1;
      r.lastTrigger=0;
      r.page=msg.page;
      if (existed) roomRejoinGun(r,msg);
    }
  }
  if (msg.t !== 'join' && (msg.generation !== net.generation || msg.epoch !== net.epoch ||
      (msg.life !== undefined && msg.life !== r.life) ||
      (['dragons', 'ride', 'breath'].includes(msg.t) && (msg.seed !== net.seed ||
        (msg.dragonCount !== undefined && msg.dragonCount !== netDragonCount(net.seed)))))) {
    const now = performance.now();
    if (now - (r.lastResyncAt ?? -Infinity) >= 400) {
      r.lastResyncAt = now;
      netMqttRoster(from);
    }
    return true;
  }
  const lane = msg.t === 'state' ? 'stateIn' : 'seqIn';
  if (!Number.isSafeInteger(msg.seq) || msg.seq <= r[lane]) return true;
  r[lane] = msg.seq;
  if (msg.t === 'join') {
    const current = msg.generation === net.generation && msg.seed === net.seed;
    const peer = roomNet.links.get(from);
    if (peer) peer.compactEvents = msg.compactEvents === 1;
    if ((!existed || current) && !netMqttPosition(r, msg, !existed)) return true;
    if (!existed || current) {
      // A fresh page must receive the held kit before changing the active slot.
      if(!existed || resuming || from===net.id || peer?.restoredLife===r.life ||
          !roomNet.control?.managed) netMqttPose(r, msg);
      if(r.drive)roomCopyMovement(r,{yaw:r.yaw,pitch:r.pitch,aim:r.aim,firing:r.firing},performance.now());
    }
    if (!existed && !current) r.awaitingSpawn = true;
    r.name = typeof msg.name === 'string' ? safeName(msg.name).slice(0, 14) : r.name;
    BC.api.rules?.identify?.(r);
    r.autoName = msg.autoName === true;
    // The first join owns this seat's character through reconnect and respawn.
    if (!existed && from !== net.id && !netIsBotId(from) && typeof window.__bcOnPeerJoin === 'function') {
      try { window.__bcOnPeerJoin(r); } catch (e) { /* bots hook optional */ }
    }
    BC.api.bots?.reserveName(r.name);
    if (!existed) netMqttAuthority({ t: 'join', player: netMqttPublic(r) });
    if (net.joinQueue.length && !resuming) netBroadcastQueue();
    const dragonState = dragonLifeSnapshot();
    if (dragonState) netMqttAuthority(dragonState, r.id);
    if (current && from === net.hostId) netReceiveDragonCatalog(msg, from);
    if (from === net.id) mqttAdvertiseConfig();
    else if (!current) roomSend({ t: 'match', ...netConfig(), at: netEpochNow(), to: from });
    if (from!==net.id) {
      const edits = roomNet.save?.changes(msg.terrain) ?? [...net.editHistory.values()].filter(netEditMatches);
      if (edits.length) mqtt.historyJobs.set(from, { edits, cursor:0,generation:net.generation,epoch:net.epoch,
        waitUntil:msg.fetchingMap && edits.length>192 ? performance.now()+2500 : 0 });
      else mqtt.historyJobs.delete(from);
      if (roomNet.control?.managed) {
        // Same seat and movement stream: the following moveBase reconciles
        // unacknowledged input. Don't overwrite current aim with a saved pose.
        const continuing=resuming && current && !r.disconnected && peer?.resumeLife===r.life &&
          r.drive && msg.resumeStream===r.drive.stream && msg.grant===(r.gear?.stamp||0);
        if(continuing)peer.restoredLife=r.life;
        else roomNet.save.restoreGuest(from,r,existed);
        if(peer)delete peer.resumeLife;
      }
    }
    for (const lease of net.rides.values()) netMqttAuthority({ ...netMqttLeasePacket(lease, true, 'snapshot'), t: 'ride' }, from);
    if (r.deathReported && r.deathEvent && from!==net.id) roomCombat.reply(from,r);
    // A returning peer needs the full recovery state, not every incumbent.
    netMqttRoster(existed && from !== net.id ? from : undefined);
    if (from !== net.id) BC.api.throwables?.sync(from);
    if (from !== net.id) BC.api.rockets?.sync(from);
    if (from !== net.id && current && r.drive) {
      r.drive.syncAt = -Infinity; // reconnected clients cleared prediction: send the base at once
      roomDriveSync(r);
    }
    if (from !== net.id && typeof matchEndSnapshot === 'function') {
      const result = matchEndSnapshot();
      if (result) netMqttAuthority(result, from);
    }
    return true;
  }
  // New-generation poses and validated edit transactions can be staged while
  // meshes rebuild. Dropping them here would lose legal fast-client building.
  if (netWorldBusy() && !['state', 'reload', 'edit', 'edits', 'dragons'].includes(msg.t)) return true;
  if (r.queued && ['shot', 'hit', 'dragonHit', 'voxelHit', 'edit', 'edits', 'ride', 'breath', 'respawn'].includes(msg.t)) return true;
  if (window.BC_PURE_PVP && (msg.t === 'ride' || msg.t === 'breath')) return true;
  switch (msg.t) {
    case 'state': case 'reload':
      if (!netMqttPosition(r, msg, false)) break;
      if(msg.playing&&!r.queued&&!BC.flags.scaleLocked)netLockScale();
      roomGunState(r, msg);
      netMqttPose(r, msg);
      if (r.drive) {
        roleCopy(r,r.drive.body);
        r.height = r.bodyHeight = r.drive.body.bodyHeight;
        r.onGround = +r.drive.body.onGround;
        r.crouch = +!!r.drive.body.crouching;
        r.slide = +!!r.drive.body.sliding;
        r.fly = r.boost = r.dash = 0;
      }
      if (typeof msg.name === 'string' && msg.name !== r.name) {
        r.name = safeName(msg.name).slice(0, 14);
        BC.api.bots?.reserveName(r.name);
      }
      BC.api.rules?.identify?.(r);
      if (typeof msg.autoName === 'boolean') r.autoName = msg.autoName;
      if ((r.queued || (BC.flags.matchOver&&msg.profileOnly)) && ROLE_BY_KEY.has(msg.character)) {
        r.character=msg.character;
        if(r.queued)r.hp=netMaxHp(r);
      }
      if (msg.profileOnly === true && r.queued) {
        netMqttAuthority({ t: 'state', ...netMqttPublic(r), autoName: r.autoName });
        break;
      }
      netMqttQueueState({ id: r.id });
      break;
    case 'verdict':
      if (msg.phase === 'cast') netTeamCombat(r);
      if(!r.form)BC.api.verdict?.accept(r,msg);
      break;
    case 'throwPrep': case 'throwCast':
      if (!r.form && !r.queued && r.hp > 0 && !r.awaitingSpawn && !netWorldBusy() && !BC.flags.matchOver) {
        if (msg.t === 'throwCast') netTeamCombat(r);
        BC.api.throwables?.accept(r,msg);
      }
      break;
    case 'shot':
      roomResolveShot(r, msg);
      break;
    case 'hit': case 'voxelHit': case 'dragonHit': break; // outcomes originate at the host
    case 'edit': case 'edits': {
      if (from !== net.id && window.BC_PURE_PVP) break;
      const list = msg.t === 'edit' ? [msg] : msg.edits, batchId = netToken(msg.batchId);
      if (batchId && r.editBatches.has(batchId)) {
        const current = Array.isArray(list) && list.length <= 128
          ? list.map((cell) => cell && net.editHistory.get(cell.x + ',' + cell.y + ',' + cell.z)).filter(Boolean) : [];
        netMqttAuthority({ t: 'editAck', batchId, edits: current }, r.id);
        break;
      }
      // Generous range: the host sees positions late, and jetpacks are fast.
      if (!Array.isArray(list) || !list.length || list.length > 128 || list.some((cell) => !netValidEditCell(cell) ||
          Math.hypot(cell.x + 0.5 - r.x, cell.y + 0.5 - r.y, cell.z + 0.5 - r.z) > 80)) {
        const cells = Array.isArray(list) ? list.slice(0, 128).filter(netValidEditCell).map((c) => ({ x: c.x, y: c.y, z: c.z, b: getBlock(c.x, c.y, c.z) })) : [];
        if (batchId) netMqttAuthority({ t: 'editReject', batchId, reason: 'shape/range', retryable: false, cells }, r.id);
        break;
      }
      const now = performance.now();
      r.editTokens = Math.min(NET_EDIT_BURST, r.editTokens + Math.max(0, now - r.editAt) * NET_EDIT_RATE / 1000);
      r.editAt = now;
      if (r.editTokens < list.length) {
        if (batchId) netMqttAuthority({ t: 'editReject', batchId, reason: 'rate', retryable: true,
          retryMs: Math.ceil((list.length - r.editTokens) * 1000 / NET_EDIT_RATE) + 25 }, r.id);
        break;
      }
      r.editTokens -= list.length;
      const accepted = list.map(netMqttCommitCell);
      netMqttAuthority(msg.t === 'edit' ? accepted[0] : { t: 'edits', edits: accepted, batchId, by: r.id });
      if (batchId) {
        r.editBatches.set(batchId, true);
        while (r.editBatches.size > 512) r.editBatches.delete(r.editBatches.keys().next().value);
        netMqttAuthority({ t: 'editAck', batchId, edits: accepted }, r.id);
      }
      break;
    }
    case 'roomSetting': {
      if (from !== netOwnerId() || from === net.id || netWorldBusy()) break;
      if (msg.key==='scale'){
        if(!netSetScale(msg.value))netMqttRoster(from);
      }
      else if (msg.key === 'mode' && netValidMode(msg.value)) BC.api.modes.setActive(msg.value);
      else if (msg.key === 'seed' && netValidSeed(msg.value)) BC.api.world.regenerate(msg.value).catch(() => {});
      else BC.api.bots?.setRoomOption(msg.key, msg.value);
      break;
    }
    case 'team': {
      const target = net.authPlayers.get(netValidId(msg.target) ? msg.target : r.id);
      if (!NET_TEAM_MODES.has(net.matchMode) || BC.flags.matchOver || !target || (msg.team !== 'red' && msg.team !== 'blue') ||
          (target !== r && r.id !== netOwnerId()) || target.team === msg.team) break;
      const now = performance.now();
      const wait = Math.max(target.teamReadyAt || 0, (target.lastDamageAt ?? -Infinity) + NET_TEAM_COMBAT_MS) - now;
      if (wait > 0) {
        netMqttAuthority({ t: 'teamWait', seconds: Math.ceil(wait / 1000) }, from);
        break;
      }
      target.teamReadyAt = now + NET_TEAM_SWITCH_MS;
      target.team = msg.team;
      roleReset(target);
      netMqttReleaseRide(target, 'team');
      if (target.hp > 0) { target.hp = netMaxHp(target); target.lastDamageAt = -Infinity; target.healthAt = performance.now(); }
      target.awaitingSpawn = true; // the switched player teleports to their new spawn
      netMqttAuthority({ t: 'teamSet', id: target.id, team: msg.team, by: r.id });
      if (target.id !== net.id && !target.isBot && target.hp > 0 && !target.queued) roomDriveSync(target);
      netMqttRoster();
      break;
    }
    case 'ride': netMqttRide(r, msg); break;
    case 'breath': netMqttBreath(r, msg); break;
    case 'died':
      // Legacy reports are resync requests only. Even environmental deaths
      // originate in the simulation (e.g. the supply crate's collision).
      if (from!==net.id && msg.life===r.life) roomCombat.reply(from,r);
      break;
    case 'respawn':
      if (!r.deathReported || !r.deathEvent || msg.life!==r.life || performance.now() - r.deathAt < netModeRespawnMs()-50 || !netValidPosition(msg)) {
        netMqttAuthority({ t: 'health', ...netMqttPublic(r) }, r.id); break;
      }
      roleReset(r);
      r.spinClock=null;r.spinStart=undefined;
      r.life++;
      r.wounds=0;
      BC.api.rules?.spawn?.(r);
      r.hp = netMaxHp(r);
      r.shieldUntil = performance.now() + SPAWN_SHIELD_MS;
      r.lastDamageAt = -Infinity;
      r.healthAt = performance.now();
      r.deathReported = false;
      r.deathEvent = null;
      r.trigger=null;
      netMqttPosition(r, msg, true);
      netMqttPose(r, msg);
      r.reload = -1;
      r.aim = r.firing = 0;
      netMqttAuthority({ t: 'respawn', ...netMqttPublic(r) });
      if (r.id !== net.id) roomDriveSync(r);
      break;
    case 'dragons':
      // Only the agreed host supplies bounded offsets. Retain the canonical
      // family/count with match config and echo it through the authority lane.
      if (from === net.hostId && netReceiveDragonCatalog(msg, from)) {
        mqttAdvertiseConfig();
        netMqttAuthority({ t: 'dragons', seed: net.seed, dragonCount: netDragonCount(net.seed),
          dragons: netDragonCatalogSnapshot() });
      }
      break;
  }
  return true;
}

function mqttNewEpoch() {
  try {
    const values = new Uint32Array(2);
    crypto.getRandomValues(values);
    return 'm' + values[0].toString(16).padStart(8, '0') + values[1].toString(16).padStart(8, '0');
  } catch (e) { return 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }
}

function netLockScale(){
  if(BC.flags.scaleLocked)return;
  BC.flags.scaleLocked=true;
  if(net.mode==='mqtt'&&net.online&&net.id===net.hostId){
    roomNet.save?.dirty();netMqttRoster();
  }
}

function netSetScale(value){
  const modes=BC.api.modes;
  if(!Number.isInteger(value)||value<1||value>4||modes.scaleLocked||modes.activeDef.ladder||netWorldBusy())return false;
  if(net.mode==='mqtt'&&net.id!==net.hostId)return false;
  modes.syncScale(value);
  if(net.mode==='mqtt'){roomNet.save?.dirty();netMqttRoster();mqttAdvertiseConfig()}
  return true;
}
function mqttAdvertiseConfig() {
  if (!net.online || !net.authorityReady || net.hostId !== net.id || !netValidSeed(net.seed) || !netValidMode(net.matchMode)) return;
  roomSend({ t: 'match', ...netConfig(), at: netEpochNow() });
}

/* ---------------- room events from 91-room.js ---------------- */
function netRoomOnline() {
  net.online = true;
  net.desync = false;
  net.onlineAt = net.lastRx = performance.now();
  net.lastSent = 0;
  mqttStartTimers();
  netStartPing();
  updateRoomBadge();
}

// This browser hosts: a new room, or a takeover that keeps world and scores.
function netHostStart(planned = false) {
  const first = !net.online;
  const inherited = !first && netValidSeed(net.seed) && netValidMode(net.matchMode) && net.generation > 0 ? netConfig() : null;
  if (inherited) BC.api.bots?.takeOver?.(net.botSettings);
  if (roomNet.control?.managed) net.ownerId=roomNet.control.owner;
  else if (!inherited || !net.ownerId || (!planned && net.ownerId === roomNet.lastHostId) ||
      !net.authPlayers.has(net.ownerId)) net.ownerId = net.id;
  net.hostTerm = roomNet.control?.managed ? roomNet.control.term : inherited ? net.hostTerm + 1 : 1;
  net.successors = [];
  netRoomOnline();
  roomResetTimeline();
  net.rides.clear();
  for (const r of net.authPlayers.values()) {
    r.dragon = -1;
    r.authoritySeat=false;
    r.ruleId=BC.api.rules?.resolve?.(r.name);
    r.page='';r.lastTrigger=0;r.trigger=r.impact=null;r.burnDue=0;r.woundAt=undefined;
    r.fireArrival = -Infinity;
    if(Number.isFinite(r.roleAt)){
      const elapsed=Math.max(0,performance.now()-r.roleAt);
      roleResumeTimers(r,elapsed/1000);
      r.healDelay=Math.max(0,(r.healDelay||0)-elapsed);
      delete r.roleAt;
    }
    netMqttRecord(r.id, { seed: net.seed, generation: net.generation }, false);
  }
  for (const edit of net.editHistory.values()) if (Number.isSafeInteger(edit.sid)) mqtt.editSerial = Math.max(mqtt.editSerial, edit.sid);
  for (const edit of net.pendingEdits.values()) if (netEditMatches(edit) && Number.isSafeInteger(edit.sid)) mqtt.editSerial = Math.max(mqtt.editSerial, edit.sid);
  for (const sid of net.editSeq.values()) if (Number.isSafeInteger(sid)) mqtt.editSerial = Math.max(mqtt.editSerial, sid);
  mqtt.scoreSerial = inherited && Number.isSafeInteger(inherited.scoreSeq) ? inherited.scoreSeq : Math.max(0, net.scoreSeq);
  const config = { mode: inherited ? inherited.mode : netCurrentMode(), seed: inherited ? inherited.seed : netCurrentSeed(),
    generation: inherited ? inherited.generation : 1, epoch: inherited ? inherited.epoch : roomNet.control?.uid || mqttNewEpoch(),
    hostId: net.id, forceRideable: false, scores: inherited ? inherited.scores : { red: 0, blue: 0 },
    dragonCount: netDragonCount(inherited ? inherited.seed : netCurrentSeed()), dragons: inherited ? inherited.dragons : [],
    scoreSeq: mqtt.scoreSerial };
  if (!netValidSeed(config.seed)) { net.desync = true; netEmitStatus(); return; }
  netSetAuthority(net.id, true);
  BC.api.balance?.host(!!inherited);
  netReceiveConfig(config, net.id);
  netSend({ ...netJoinPacket(), id: net.id });
  if (!planned && !roomNet.control?.managed) mqttRemovePeer(roomNet.lastHostId, 'timeout');
  for (const id of [...net.authPlayers.keys()]) {
    if (id !== net.id && !netIsBotId(id) && !roomNet.links.get(id)?.open) netHostHold(id);
  }
  netMqttRoster();
  if (typeof BC !== 'undefined' && BC.api && BC.api.bots && typeof BC.api.bots.reconcileOnlineSlots === 'function') {
    BC.api.bots.reconcileOnlineSlots();
  }
  netEmitStatus();
  if (first) { toast('房间已创建 · ' + net.room); playTone(660, 0.09, 'sine', 0.08); }
  else { roomNotify(net.ownerId === net.id ? '你已成为房主' : '你的设备已接管对局，房主仍可管理房间'); playTone(660, 0.09, 'sine', 0.08); }
}

function netPeerName(id) {
  const p = net.players.get(id);
  return p && p.name ? p.name : '玩家';
}

function netHostLinkUp(id, existing=false) {
  if (mqtt.graceTimers.has(id)) netPeerLinkChange(id, true);
  clearTimeout(mqtt.graceTimers.get(id));
  mqtt.graceTimers.delete(id);
  if (!existing) mqtt.lastRosterAt = 0;
  roomSend({ t: 'match', ...netConfig(), at: netEpochNow(), to: id, terrainTop:roomNet.save?.top });
  netEmitStatus();
}

// Everyone hears when a player drops or comes back.
function netPeerLinkChange(id, up) {
  toast(netPeerName(id) + (up ? ' 已重连' : ' 掉线'));
  roomSend({ t: 'peerLink', id, up });
}

function netHostLinkDown(id) {
  if (roomNet.control?.managed) {
    const r=net.authPlayers.get(id);
    if (r) r.disconnected=true;
  }
  netPeerLinkChange(id, false);
  netHostHold(id);
}

// A player's link dropped: keep their seat through the full client retry window.
function netHostHold(id) {
  if (roomNet.control?.managed) return; // coordinator owns reservations and expiry
  clearTimeout(mqtt.graceTimers.get(id));
  mqtt.graceTimers.set(id, setTimeout(() => {
    mqtt.graceTimers.delete(id);
    if (!roomNet.links.get(id)?.open) mqttRemovePeer(id, 'timeout');
  }, NET_HOST_HOLD_MS));
}

// Same authority, new physical route. Keep prediction, held inputs, actor
// mappings and the visible frame until the first newer snapshot arrives.
function netPlayerPathChanged(link) {
  link.awaitingMatch=true;
  link.askMatchAt=performance.now();
  roomClockOffset=Infinity;
  roomFrameRx=link.askMatchAt;
  roomFrameJitter=0;
  roomKeyframe=null;
  if(roomPrediction){
    roomPrediction.sentAt=-Infinity;
    roomPrediction.reliableSeq=roomPrediction.ack;
  }
}

function netPlayerLinkUp(hostId) {
  const first = !net.online;
  if (roomNet.joinSource) {
    try { sessionStorage.setItem('blockcraft.activeRoom', net.room); } catch (e) { /* optional storage */ }
  }
  netRoomOnline();
  roomResetTimeline();
  netEmitStatus();
  roomNotify(first ? '已加入房间 ' + net.room : '已重新连接');
  net.warned = true;
  playTone(660, 0.09, 'sine', 0.08);
}

function netPlayerLinkDown() {
  net.authorityReady = false;
  netDropQueue();
  netEmitStatus();
  playTone(220, 0.12, 'square', 0.05);
}

// Everything that arrives on a data channel. `from` is the peer this link was
// negotiated with, never a field inside the message.
function roomInbound(from, text) {
  let msg;
  try { msg = JSON.parse(text); } catch (e) { return; }
  if (Array.isArray(msg) && roomNet.role === 'player' && from === roomNet.hostId) {
    msg = roomUnpackEvent(msg, from);
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
  if (roomNet.control?.managed && roomNet.control.inbound(from,msg,text)) return;
  if (roomNet.control?.managed && BC.api?.updates?.defer(from,msg,text)) return;
  if (msg.t==='delivery') {
    if (roomNet.role==='host') {
      const loss=roomNet.stream?.report(roomNet.links.get(from),msg,performance.now());
      if (loss!==undefined) roomNet.control?.observeNetwork?.(undefined,loss);
    }
    return;
  }
  if (msg.t==='pace') {
    const l = roomNet.links.get(from);
    if (l && roomNet.role==='player' && from===net.hostId && [5,6,15,20,30,60].includes(msg.hz)) l.targetHz=msg.hz;
    return;
  }
  if (msg.t === 'roomPath') { roomPathControl(from, msg); return; }
  if (msg.t === 'voice') { BC.api.voiceNet?.control(from, msg, text.length); return; }
  if (msg.t === 'ping' || msg.t === 'pong') { handleNet(msg, from); return; }
  if (roomNet.role === 'host') {
    const link = roomNet.links.get(from);
    if (!link || !netMqttBudget(from, text.length, false, false) || !netInboundOK(msg)) return;
    if (msg.t==='combatSync') {
      if(msg.generation===net.generation && msg.epoch===net.epoch && netValidId(msg.target) &&
         Number.isSafeInteger(msg.n) && msg.n>0)roomCombat.reply(from,net.authPlayers.get(msg.target),msg);
      return;
    }
    if (msg.t === 'frameBase') {
      if (msg.generation === net.generation && msg.epoch === net.epoch && link.frameBase &&
          msg.n === link.frameBase.getUint32(5) && link.sentFrames?.includes(msg.n)) link.baseAck = msg.n;
      return;
    }
    if (msg.t === 'moveSync') {
      const r = net.authPlayers.get(from);
      if (r && r.life === msg.life && msg.generation === net.generation && msg.epoch === net.epoch) roomDriveSync(r);
      return;
    }
    msg.id = from;
    if (msg.t === 'join' && msg.player && typeof msg.player === 'object') msg.player.id = from;
    if (msg.t === 'hit') msg.byId = from;
    if (msg.t === 'voxelHit') msg.by = from;
    if (msg.t === 'leave') {
      if (!roomNet.control?.managed) { roomLinkLost(roomNet.links.get(from)); mqttRemovePeer(from, 'left'); }
      return;
    }
    netMqttProcess(msg, from, true);
    return;
  }
  if (from !== roomNet.hostId) return;
  if (msg.t === 'roomNetChanged') {
    const link = roomNet.links.get(from);
    if (roomNet.role === 'player' && link?.open && !link.repairAt && link.pc?.signalingState === 'stable') roomRepair(link);
    return;
  }
  if (msg.t === 'sessionReject') {
    // The host no longer recognises this seat credential (for example a new
    // room reused the saved code). Drop it and return once as a fresh player.
    const room = net.room, now = performance.now();
    if (!room || net.mode !== 'mqtt' || (net.sessionRejectAt && now - net.sessionRejectAt < 2000)) return;
    net.sessionRejectAt = now;
    netForgetSession(room);
    setTimeout(() => {
      if (net.mode !== 'mqtt' || net.room !== room) return;
      netDisconnect();
      startOnline(room);
    }, 0);
    return;
  }
  if (msg.t === 'roomFull') {
    leaveOnline();
    toast('房间已满，请选择其他房间');
    return;
  }
  if (msg.t === 'hostLeft') {
    // Skip the wait: the host said goodbye, so go straight to picking a new one.
    roomNet.hostLeft = true;
    roomNet.beaconAt = -Infinity;
    roomLinkLost(roomNet.links.get(from));
    return;
  }
  if (msg.t === 'moveBase') { roomApplyBase(msg); return; }
  if (msg.t === 'peerLink') {
    if (netValidId(msg.id) && msg.id !== net.id) toast(netPeerName(msg.id) + (msg.up === true ? ' 已重连' : ' 掉线'));
    return;
  }
  if (msg.t === 'match') {
    if (msg.hostId!==from || !netValidMode(msg.mode) || !netValidSeed(msg.seed) ||
        !Number.isSafeInteger(msg.generation) || msg.generation<1 || !netToken(msg.epoch) ||
        !Number.isSafeInteger(msg.scoreSeq) || msg.scoreSeq<0 || msg.scoreSeq>999999 ||
        !Number.isInteger(msg.scores?.red) || !Number.isInteger(msg.scores?.blue) || msg.scores.red<0 || msg.scores.blue<0 ||
        msg.scores.red+msg.scores.blue>msg.scoreSeq || !NET_TEAM_MODES.has(msg.mode) && (msg.scores.red||msg.scores.blue))return;
    let restoreEvidence;
    if(roomNet.control?.voting && net.recoverTerm===roomNet.control.term && msg.hostTerm===net.recoverTerm &&
        msg.epoch===roomNet.control.uid && !net.authorityReady){
      // A returning minority can have a few newer local packets from its old
      // host. Only the first authenticated match of the elected term may rebase.
      net.recoverTerm=0;
      if(msg.generation<net.generation || msg.generation===net.generation &&
          (msg.seed!==net.seed || msg.mode!==net.matchMode || msg.terrainTop<roomNet.save.top)) {
        restoreEvidence=roomCombat.keepEvidence();
        mqttResetRealm();
      }
      roomCombat.rebase(msg.scoreSeq);
      net.healthSid=-1;
      net.rxSeq.clear();
    }
    if (msg.epoch===net.epoch && (msg.generation<net.generation || msg.generation===net.generation &&
        net.seed!==null && (msg.seed!==net.seed || msg.mode!==net.matchMode))) return;
    if (net.epoch && net.epoch !== msg.epoch) mqttResetRealm();
    const wasReady = net.authorityReady, link=roomNet.links.get(from), pending=link?.awaitingMatch;
    const resumeStream=wasReady && pending && msg.epoch===net.epoch &&
      msg.generation===net.generation && msg.hostTerm===net.hostTerm && roomPrediction?.stream;
    netSetAuthority(from, true);
    handleNet(msg, from);
    restoreEvidence?.();
    if (!wasReady || pending) {
      mqtt.lastJoinAt = performance.now();
      const join=netJoinPacket();
      if(resumeStream && join.seed===net.seed){
        join.resumeStream=resumeStream;join.hostTerm=net.hostTerm;join.grant=BC.api.airdrop?.grant||0;
      }
      const sent=netSend({...join,id:net.id});
      if(link)link.awaitingMatch=!sent;
    }
    netEmitStatus();
  } else if (msg.t === 'authority') {
    const packet = msg.packet;
    if (!net.authorityReady || msg.hostId!==from || (msg.to && msg.to!==net.id) || packet?.authoritative!==true ||
        msg.epoch !== net.epoch || msg.generation !== net.generation || !netInboundOK(packet)) return;
    if (!['join', 'state', 'states', 'roster', 'health', 'correction', 'shot', 'hit', 'voxelHit', 'edit', 'edits', 'editAck', 'editReject',
      'died', 'respawn', 'ride', 'rideGrant', 'rideDenied', 'breath', 'dragons', 'dragonLife', 'matchEnd', 'leave', 'teamSet', 'teamWait', 'queue',
      'throwStart', 'throwZone', 'balance','airdrop','relic','sunburst','verdictFx','rocketEnd','rocketSync','combatBase'].includes(packet.t) ||
       packet.generation !== net.generation || packet.epoch !== net.epoch) return;
    if (roomNet.control?.managed && roomKeepPlayerEvent(packet)) {
      // These events always share one ordered lane. The same route change
      // can deliver the final old event twice, including in compact form.
      const link=roomNet.links.get(from);
      if (!link || !Number.isSafeInteger(msg.wireSeq) || msg.wireSeq<=(link.lastGameEvent||0)) return;
      link.lastGameEvent=msg.wireSeq;
    }
    handleNet(packet, from);
  }
}

function netBroadcastConfig(config) {
  if (!config || !net.online || !net.authorityReady || net.id !== net.hostId ||
      !netValidMode(config.mode || net.matchMode) || !netValidSeed(config.seed === undefined ? net.seed : config.seed)) return false;
  const mode = config.mode || net.matchMode, seed = config.seed === undefined ? net.seed : config.seed;
  const reset = config.reset === true || net.localWorldReset;
  if (net.mode !== 'mqtt') return false;
  const changed = mode !== net.matchMode || seed !== net.seed || reset;
  const next = { mode, seed, hostId: net.id, epoch: net.epoch,
    generation: net.generation + (changed ? 1 : 0), forceRideable: false,
    dragonCount: netDragonCount(seed), dragons: changed ? [] : netDragonCatalogSnapshot() };
  if (!netReceiveConfig(next, net.id)) return false;
  mqttAdvertiseConfig();
  netMqttRoster();
  return true;
}

function mqttRemovePeer(id, reason) {
  if (!netValidId(id) || id === net.id) return;
  const record = net.authPlayers.get(id);
  if (!record && !net.players.has(id)) return;
  if (net.hostId === net.id && record) netMqttReleaseRide(record, reason || 'left');
  const wasInQueue = net.joinQueue.includes(id);
  if (wasInQueue) net.joinQueue = net.joinQueue.filter((q) => q !== id);
  mqtt.historyJobs.delete(id);
  mqtt.pendingStates.delete(id);
  net.seatTickets?.delete(id);
  if (net.hostId === net.id) {
    const ownerLeft = id === net.ownerId;
    if (ownerLeft) net.ownerId = roomNet.control?.owner || net.id;
    netMqttAuthority({ t: 'leave', id });
    if (wasInQueue) netBroadcastQueue();
    if (ownerLeft) { netMqttRoster(); roomBeacon(); }
  }
  else { roomCombat.retire(id); net.authPlayers.delete(id); removeRemote(id); }
  netEmitStatus();
}

function mqttDrainHistory() {
  if (net.hostId !== net.id) return;
  let count = 0;
  for (const [id, job] of mqtt.historyJobs) {
    if (job.generation !== net.generation || job.epoch !== net.epoch || !roomNet.links.has(id)) { mqtt.historyJobs.delete(id); continue; }
    if (job.cursor >= job.edits.length) { mqtt.historyJobs.delete(id); continue; }
    const link = roomNet.links.get(id);
    if (job.waitUntil>performance.now()) continue;
    if (link.pending.length || link.dc?.bufferedAmount > ROOM_MAX_BUFFER / 2) continue;
    if (count++ >= 4) break;
    const edits = job.edits.slice(job.cursor, job.cursor + 96);
    if (!netMqttAuthority({ t: 'edits', edits }, id)) break;
    job.cursor += edits.length;
    mqtt.historyJobs.delete(id);
    if (job.cursor < job.edits.length) mqtt.historyJobs.set(id,job);
  }
}

function mqttClearTimers() {
  if (mqtt.tick) { clearInterval(mqtt.tick); mqtt.tick = null; }
  if (mqtt.stateTimer) { clearTimeout(mqtt.stateTimer); mqtt.stateTimer = null; }
  for (const timer of mqtt.graceTimers.values()) clearTimeout(timer);
  mqtt.graceTimers.clear();
  mqtt.pendingStates.clear();
  mqtt.historyJobs.clear();
}

function mqttResetRealm() {
  roomCombat.reset();
  BC.api.balance?.leave();
  BC.api.airdrop?.end();
  net.ownerId = null;
  net.hostTerm = 0;
  net.recoverTerm=0;
  net.successors = [];
  net.botSettings = null;
  net.configVersion++;
  net.seed = net.matchMode = null;
  net.generation = 0;
  net.epoch = '';
  net.configPending = net.configError = false;
  net.localLife = 0;
  net.scoreSeq = -1;
  net.matchScores.red = net.matchScores.blue = 0;
  net.healthSid = -1;
  net.authPlayers.clear();
  net.joinQueue = [];
  netSyncQueueFlag();
  net.rides.clear();
  net.dragonCatalog.clear();
  net.rxSeq.clear();
  net.pendingEdits.clear();
  netClearEdits(true);
  netDropQueue();
  mqtt.editSerial = 0;
  mqtt.pendingStates.clear();
  mqtt.historyJobs.clear();
}

function mqttStartTimers() {
  if (mqtt.tick) clearInterval(mqtt.tick);
  mqtt.tick = setInterval(() => {
    if (!net.online) return;
    const now = performance.now();
    if (net.hostId === net.id) net.lastRx = now; // a host is never out of date, even alone
    else if (net.authorityReady)roomCombat.retry(now);
    for (const [key, bucket] of mqtt.limiters) if (now - bucket.at > NET_PEER_TIMEOUT * 2) mqtt.limiters.delete(key);
    if (net.hostId === net.id && net.authorityReady) {
      for (const lease of net.rides.values()) {
        if (lease.until <= now) {
          const rider = net.authPlayers.get(lease.id);
          if (rider) netMqttReleaseRide(rider, 'time');
          else net.rides.delete(lease.dragon);
        }
      }
      netMqttFlushStates();
      if (now - mqtt.lastRosterAt >= 6000 && !netTransportBuffered()) {
        mqtt.lastRosterAt = now;
        netMqttRoster();
        for (const lease of net.rides.values()) netMqttAuthority({ ...netMqttLeasePacket(lease, true, 'heartbeat'), t: 'ride' });
      }
      mqttDrainHistory();
    } else if (net.authorityReady && !net.authPlayers.has(net.id) && now - mqtt.lastJoinAt >= 3000) {
      mqtt.lastJoinAt = now;
      netSend({ ...netJoinPacket(), id: net.id });
    }
    updateRoomBadge();
  }, 250);
}

/* ---------------- local seat credentials ----------------
   A ticket proves this device owns its player id in one room. It stays on
   this device only and survives refresh, tab sleep and network switches. The
   host keeps the matching seat, so returning with the same id + ticket is a
   reconnect, not a new player. */
const NET_SESSION_PREFIX = 'blockcraft.session.v1.';
function netSessionKey(room) { return NET_SESSION_PREFIX + room; }
function netValidSession(value) {
  return !!value && typeof value.id === 'string' && netValidId(value.id) &&
    typeof value.ticket === 'string' && !!netToken(value.ticket);
}
function netRandomHex(bytes) {
  const data = new Uint8Array(bytes);
  try { crypto.getRandomValues(data); }
  catch (e) { for (let i = 0; i < data.length; i++) data[i] = Math.floor(Math.random() * 256); }
  let out = '';
  for (const byte of data) out += byte.toString(16).padStart(2, '0');
  return out;
}
function netNewSession() {
  return { id: 'bc_' + netRandomHex(8), ticket: 't_' + netRandomHex(16) };
}
function netReadSession(room) {
  if (!room) return null;
  const key = netSessionKey(room), stores = [];
  try { stores.push(sessionStorage); } catch (e) { /* optional storage */ }
  try { stores.push(localStorage); } catch (e) { /* optional storage */ }
  for (const store of stores) {
    try {
      const raw = store.getItem(key);
      if (!raw) continue;
      const value = JSON.parse(raw);
      if (netValidSession(value)) return { id: value.id, ticket: value.ticket };
    } catch (e) { /* optional storage */ }
  }
  return null;
}
function netWriteSession(room, value) {
  if (!room || !netValidSession(value)) return;
  const key = netSessionKey(room), text = JSON.stringify({ id: value.id, ticket: value.ticket });
  try { sessionStorage.setItem(key, text); } catch (e) { /* optional storage */ }
  try { localStorage.setItem(key, text); } catch (e) { /* optional storage */ }
}
function netForgetSession(room) {
  if (!room) return;
  const key = netSessionKey(room);
  try { sessionStorage.removeItem(key); } catch (e) { /* optional storage */ }
  try { localStorage.removeItem(key); } catch (e) { /* optional storage */ }
}

function startOnline(roomArg, create, source) {
  if(BC.flags.solo31)return;
  const typed = normalizeRoom(roomArg || (document.getElementById('roomInput') || {}).value);
  if (BC.api.solo31?.matches(typed)) return;
  if (!typed) {
    toast('请输入房间码，或点击创建房间');
    return;
  }
  const room = typed;
  if (net.mode === 'mqtt' && net.room === room && net.online) {
    toast('已在房间 ' + room + ' 中');
    return;
  }

  if (net.mode === 'mqtt' && net.room !== room) {
    roomSayGoodbye();
    netForgetSession(net.room);
  }
  netDisconnect();

  const input = document.getElementById('roomInput');
  if (input) input.value = room;
  try { localStorage.setItem('blockcraft.room', room); } catch (e) { /* ignore */ }

  net.mode = 'mqtt';
  net.room = room;
  net.online = false;
  net.warned = false;
  net.desync = false;
  mqtt.room = room;
  try {
    // Refreshing an unconfirmed list join must not create a missing room.
    if (source) sessionStorage.removeItem('blockcraft.activeRoom');
    else sessionStorage.setItem('blockcraft.activeRoom', room);
    const url = new URL(location.href);
    if (url.searchParams.has('room') && (source || normalizeRoom(url.searchParams.get('room')) !== room)) {
      url.searchParams.delete('room');
      history.replaceState(history.state, '', url);
    }
  } catch (e) { /* optional storage */ }
  const saved = create === true ? null : netReadSession(room);
  const identity = saved || netNewSession();
  if (!saved) netWriteSession(room, identity);
  mqtt.clientId = identity.id;
  net.id = identity.id;
  net.ticket = identity.ticket;
  net.seq = net.stateSeq = 0;
  mqtt.wireSeq = 0;
  mqtt.editSerial = 0;
  mqtt.lastRosterAt = 0;

  updateRoomBadge();
  netEmitStatus();
  const hint = document.getElementById('roomHint');
  if (hint) hint.textContent = '正在加入房间 ' + room + '…';
  toast('正在加入房间 ' + room + '…');
  // Transport only: Home/Pause stays open until an explicit Play/Resume.
  roomStart(room, create === true, source);
}

function createRoom() {
  const room = randomRoom();
  const input = document.getElementById('roomInput');
  if (input) input.value = room;
  startOnline(room, true);
  copyRoom();
}

function roomSayGoodbye() {
  if (roomNet.control?.managed) { roomNet.control.leave(); return; }
  if (net.mode !== 'mqtt' || !net.online) return;
  if (net.hostId === net.id) roomSend({ t: 'hostLeft' });
  else netSend({ t: 'leave', id: net.id });
}

function leaveOnline() {
  const room = net.mode === 'mqtt' ? net.room : '';
  try { sessionStorage.removeItem('blockcraft.activeRoom'); } catch (e) { /* ignore */ }
  roomSayGoodbye();
  netForgetSession(room);
  netDisconnect();
  if (roomInputEl) roomInputEl.value = '';
  try { localStorage.removeItem('blockcraft.room'); } catch (e) { /* optional storage */ }
  try {
    const url = new URL(location.href); url.searchParams.delete('room');
    history.replaceState(history.state, '', url.href);
  } catch (e) { /* file:// may restrict history */ }
  const hint = document.getElementById('roomHint');
  if (hint) hint.textContent = '已离开房间，可以选择其他房间。';
}

/* ---------------- remote muzzle flashes ---------------- */
const remoteFlashes = [];
const remoteFlashPool = [];
const remoteFlashPosition = new THREE.Vector3();
function makeRemoteFlash() {
  const mat = new THREE.SpriteMaterial({
    map: flashTex, color: 0xffcf84, transparent: true,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false
  });
  return { s: new THREE.Sprite(mat), life: 0, max: 0.06 };
}
function recycleRemoteFlash(flash) {
  scene.remove(flash.s);
  if (remoteFlashPool.length < 8) remoteFlashPool.push(flash);
  else flash.s.material.dispose();
}
function remoteMuzzle(pos) {
  const flash = remoteFlashPool.pop() || makeRemoteFlash();
  const s = flash.s;
  flash.life = flash.max;
  s.material.opacity = 1;
  s.position.copy(pos);
  s.scale.setScalar(0.62 + Math.random() * 0.3);
  scene.add(s);
  remoteFlashes.push(flash);
}

/* ---------------- per-frame network ---------------- */
function sendNetState(now) {
  if (!net.online) return;
  if (!netConnectedTransport()) return;
  // Movement edges have their own clock; don't wait for the next pose tick.
  if (net.mode === 'mqtt' && net.id !== net.hostId) roomSendInputs(now);
  if (now - net.lastSent < (net.mode==='mqtt' && net.id===net.hostId ? (roomNet.stream?.interval ?? NET_SEND_MS)-.9 : NET_SEND_MS)) return;
  net.lastSent = now;
  const msg = combatNetState();
  netSend(msg);
}

function updateNetPlayers(dt) {
  flushNetEdits();
  dt = Math.max(0, Number.isFinite(dt) ? dt : 0);
  const now = performance.now();
  const jet = netAPI('jetpack');
  const view = net.mode === 'mqtt' && net.online ? roomChooseView(now, dt) : null;
  for (const r of net.players.values()) {
    const dead = !netRemoteAlive(r, now);
    if (r.deadUntil && r.deadUntil <= now) r.deadUntil = 0;
    r.group.visible = !dead;
    if (r.queued) continue;

    // Stop at a real sample if no newer one exists. Display and hit boxes
    // share the same room-frame pair, including its quantised blend.
    const age = Math.max(0, now - (r.lastRx || 0));
    let tx = r.tx, ty = r.ty, tz = r.tz;
    const sample = roomPoseBetween(view, r.id, r.renderPose);
    const timed = sample && sample.life === r.life && !sample.dead && !dead;
    if (dead || age > 2500) {
      if (!dead && age > 2500) { tx = r.x; ty = r.y; tz = r.z; }
    } else if (timed) {
      tx = sample.x; ty = sample.y; tz = sample.z;
      r.tyaw = sample.yaw; r.tpitch = sample.pitch;
      r.form=sample.form;
      r.crawl=sample.form||!(sample.flags&16)?0:Math.max(0,Math.min(1,(1.8-sample.height)/1.2));
      if(!r.prone && sample.height>=1.2)r.crawl=0;
      r.height = r.bodyHeight = r.group.userData.bodyHeight = r.group.userData.colliderHeight = sample.height;
      ROOM_POSE_FLAGS.forEach((flag, bit) => { r[flag] = (sample.flags >> bit) & 1; });
      netSetRemoteWeapon(r, sample.weapon);
    } else if(r.form===FORM_BLOCK){
      tx=r.tx;ty=r.ty;tz=r.tz;
    } else {
      const interpMs = netInterpDelay();
      const trail = r.trail || [], at = now - interpMs;
      let i = trail.length - 1;
      while (i > 0 && trail[i - 1].at > at) i--;
      const a = trail[i - 1], b = trail[i];
      if (a && b && b.at > at) {
        const f = Math.max(0, Math.min(1, (at - a.at) / Math.max(1, b.at - a.at)));
        tx = a.x + (b.x - a.x) * f;
        ty = a.y + (b.y - a.y) * f;
        tz = a.z + (b.z - a.z) * f;
      } else if (b && at < b.at) {
        tx = b.x; ty = b.y; tz = b.z;
      }
    }

    if (!dead && net.mode === 'mqtt') {
      const k = timed || (r.form===FORM_BLOCK && r.onGround) ? 1 : combatDamp(40, dt);
      const dx = tx - r.x, dz = tz - r.z;
      const dist = Math.hypot(dx, dz);
      r.x += dx * k;
      r.z += dz * k;
      r.y += (ty - r.y) * k;
      const dy = Math.atan2(Math.sin(r.tyaw - r.yaw), Math.cos(r.tyaw - r.yaw));
      r.yaw += dy * (timed ? 1 : combatDamp(22, dt));
      r.pitch += (r.tpitch - r.pitch) * (timed ? 1 : combatDamp(24, dt));
      r.firePose = Math.max(0, r.firePose - dt * 3.5);
      r.kick *= Math.exp(-WEAPON_BY_ID[r.weapon].recover * dt);
      r.speed = dist / Math.max(dt, 0.0001);
      if (dist > 0.02) r.phase += dt * 9;
    } else {
      const k = r.form===FORM_BLOCK?1:combatDamp(28, dt);
      const dx = tx - r.x, dz = tz - r.z;
      const dist = Math.hypot(dx, dz);
      r.x += dx * k;
      r.z += dz * k;
      // Grounded disguises must be flush with the voxel grid on the first
      // visible frame, including a bot replacing its former floor block.
      r.y += (ty - r.y) * (r.form===FORM_BLOCK && r.onGround ? 1 : combatDamp(28, dt));
      const dy = Math.atan2(Math.sin(r.tyaw - r.yaw), Math.cos(r.tyaw - r.yaw));
      r.yaw += dy * combatDamp(16, dt);
      r.pitch += (r.tpitch - r.pitch) * combatDamp(18, dt);
      r.firePose = Math.max(0, r.firePose - dt * 3.5);
      r.kick *= Math.exp(-WEAPON_BY_ID[r.weapon].recover * dt);
      r.speed = dist / Math.max(dt, 0.0001);
      if (dist > 0.02) r.phase += dt * 9;
    }

    if (!dead) {
      r.group.position.set(r.x, r.y, r.z);
      r.group.rotation.y = r.yaw;
    }

    let riding = false;
    for (const lease of net.rides.values()) if (lease.id === r.id && lease.until > now) { riding = true; break; }
    if (r.jetpackRig && jet && typeof jet.updateRemoteRig === 'function') {
      jet.updateRemoteRig(r.jetpackRig, r, dt, dead || riding);
    }
    const parts = r.group.userData.parts;
    if (riding) {
      if (typeof poseHumanoidStance === 'function') poseHumanoidStance(r.group, null, 0);
      // 46-riding.js is the sole seated/root/upper-body controller. Clear only
      // lower-joint residues; do not install a competing walking or gun pose.
    } else if (parts) {
      const moving = r.speed > 0.6;
      const low = r.crouch || r.slide || r.dash ? 1 : 0;
      r.stance += (low - r.stance) * combatDamp(15, dt);
      r.slidePose += (r.slide - r.slidePose) * combatDamp(15, dt);
      r.dashPose += (r.dash - r.dashPose) * combatDamp(18, dt);
      r.airPose += ((!r.onGround && !r.fly && !dead ? 1 : 0) - r.airPose) * combatDamp(12, dt);
      const rawSwing = Math.sin(r.phase) * (moving ? 0.75 : 0);
      const swing = rawSwing * (1 - r.slidePose);
      const hk = combatDamp(12, dt);
      const pose = r.stanceInput;
      // The shared helper eases these raw targets itself (rate 15).
      pose.stance = low; pose.slide = r.slide; pose.dash = r.dash;
      pose.swing = rawSwing; pose.air = !r.onGround && !r.fly && !dead ? 1 : 0;
      const sharedPose = typeof poseHumanoidStance === 'function' && poseHumanoidStance(r.group, pose, dt) === true;
      if (!sharedPose) {
        parts.legL.rotation.x += (swing + r.stance * 0.16 - r.slidePose * 0.72 - parts.legL.rotation.x) * hk;
        parts.legR.rotation.x += (-swing + r.stance * 0.16 + r.slidePose * 0.42 - parts.legR.rotation.x) * hk;
        // Legacy, unsplit-leg fallback ONLY. Never overwrite articulated hips,
        // knees/ankles or offsets after the shared helper has posed them.
        const drop = Math.min(0.55, r.stance * 0.48 + r.slidePose * 0.04 + r.dashPose * 0.025);
        parts.legL.position.y = parts.legR.position.y = 0.72 - drop * 0.65;
        parts.legL.position.z = parts.legR.position.z = r.stance * 0.12;
        parts.head.position.y = 1.34 - drop;
        parts.head.position.z = -r.stance * 0.07 - r.dashPose * 0.06;
        parts.armL.position.y = parts.armR.position.y = 1.3 - drop;
        if (parts.torso) {
          parts.torso.position.y = 0.72 - drop * 0.82;
          parts.torso.rotation.x += (-r.stance * 0.25 + r.slidePose * 0.5 - r.dashPose * 0.32 - parts.torso.rotation.x) * hk;
        }
      }
      parts.armL.rotation.x += (-swing * 0.8 - parts.armL.rotation.x) * hk;
      parts.armR.rotation.x += (swing * 0.8 - parts.armR.rotation.x) * hk;
      const pitchTarget = Math.max(-0.75, Math.min(0.75, r.pitch * 0.6));
      parts.head.rotation.x += (pitchTarget - parts.head.rotation.x) * combatDamp(14, dt);
    }
    if (!riding) updateAvatarWeaponPose(r.group, netRemotePoseState(r, now), dt);
    if(!riding)rolePoseCrawl(r.group,r.crawl,Math.sin(r.phase)*Math.min(1,r.speed/1.5));
    if (r.group.userData.tag) {
      const dxp = r.x - player.pos.x, dzp = r.z - player.pos.z;
      r.group.userData.tag.visible = !dead && (dxp * dxp + dzp * dzp) < 36 * 36;
      r.group.userData.tag.position.y=r.bodyHeight+.38;
    }
  }

  for (let i = remoteFlashes.length - 1; i >= 0; i--) {
    const f = remoteFlashes[i];
    f.life -= dt;
    f.s.material.opacity = Math.max(0, f.life / f.max);
    if (f.life <= 0) {
      recycleRemoteFlash(f);
      remoteFlashes.splice(i, 1);
    }
  }
}

/* ---------------- room UI wiring ---------------- */
const roomInputEl = document.getElementById('roomInput');
const onlineBtnEl = document.getElementById('onlineBtn');
const createBtnEl = document.getElementById('createBtn');
const roomJoinFormEl = document.getElementById('roomJoinForm');
try {
  const urlRoom = normalizeRoom(new URLSearchParams(location.search).get('room') || '');
  const savedRoom = normalizeRoom(localStorage.getItem('blockcraft.room') || '');
  if (roomInputEl) roomInputEl.value = urlRoom || savedRoom;
} catch (e) { /* ignore */ }
if (roomInputEl && !roomJoinFormEl) {
  roomInputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); startOnline(); }
  });
}
if (roomJoinFormEl) roomJoinFormEl.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!onlineBtnEl || onlineBtnEl.disabled) return;
  if (BC.api.solo31?.matches(roomInputEl.value)) {
    BC.api.solo31.enter();
    return;
  }
  startOnline();
});
else if (onlineBtnEl) onlineBtnEl.addEventListener('click', () => startOnline());
if (createBtnEl) createBtnEl.addEventListener('click', createRoom);
const roomBadgeEl = document.getElementById('roomBadge');
if (roomBadgeEl) roomBadgeEl.addEventListener('click', copyRoom);
let netResumeRoom = '';
window.addEventListener('pagehide', (e) => {
  if(BC.flags.solo31)return;
  netResumeRoom = e.persisted && net.mode === 'mqtt' && (net.online || !roomNet.joinSource) ? net.room : '';
  // Refresh, tab suspension and back-forward cache keep the seat and its
  // ticket: the host holds it while this page is gone. Explicit Leave still
  // says goodbye through leaveOnline().
  netDisconnect();
});
// Restored from the back/forward cache: go straight back to the room.
window.addEventListener('pageshow', (e) => {
  if (e.persisted && netResumeRoom) startOnline(netResumeRoom);
  netResumeRoom = '';
});

window.__netEdit = (x, y, z, b) => netSend({ t: 'edit', x, y, z, b });
window.__netIdentity = (profileOnly = false) => {
  if (!net.online || !net.id) return;
  // Cosmetic changes do not require history replay, map sync or a new roster.
  if (profileOnly && net.mode === 'mqtt' && net.authorityReady && net.authPlayers.has(net.id) && !netWorldBusy()) {
    netSend({ ...combatNetState(), profileOnly: true, autoName: playerNameAuto });
    return;
  }
  netSend({ ...netJoinPacket(), id: net.id });
};
if (window.__netRoom === undefined) window.__netRoom = startOnline;

if (typeof BC !== 'undefined' && typeof BC.on === 'function') {
  BC.on('worldReady', () => {
    if (!remoteFlashPool.length) remoteFlashPool.push(makeRemoteFlash());
  });
  BC.on('killfeed', (killer, victim, info) => {
    if (!info || info.authoritative !== true || !netToken(info.killId)) return;
    net.seenKills.add(info.killId);
    while (net.seenKills.size > 512) net.seenKills.delete(net.seenKills.values().next().value);
  }, -100);
  BC.on('worldWillReset', () => {
    if (!net.mode) return;
    const receiving = net.applyingConfig || !!net.configTask || net.configPending;
    net.localReset = true;
    if (!receiving && net.hostId === net.id) net.localWorldReset = true;
    if (!receiving) net.pendingEdits.clear();
    if (!receiving) {
      net.rides.clear();
      net.dragonCatalog.clear();
      for (const r of net.players.values()) r.dragon = -1;
      for (const r of net.authPlayers.values()) r.dragon = -1;
    }
    netClearEdits(!receiving);
    if (receiving) for (const edit of net.editHistory.values()) if (netEditMatches(edit)) applyNetEdit(edit);
    for (const [key, edit] of net.editOut) if (!receiving || !netEditMatches(edit)) net.editOut.delete(key);
    for (const [key, batch] of net.editInFlight) if (!receiving || !netEditMatches(batch.packet)) net.editInFlight.delete(key);
    mqtt.pendingStates.clear();
    for (const [key, job] of mqtt.historyJobs) if (!receiving || job.generation !== net.generation || job.epoch !== net.epoch) mqtt.historyJobs.delete(key);
    net.shotId = '';
  }, -100);
  BC.on('worldReset', () => {
    if (!net.mode) { net.localReset = false; return; }
    if (net.configPending) return; // the receiveConfig Promise owns readiness
    if (net.localWorldReset && net.hostId === net.id) return; // await host config event
    net.localReset = false;
    netApplyDragonCatalog();
    netDrainEdits();
  });
  BC.on('matchConfigChanged', (config) => {
    if (!config || !netValidMode(config.mode) || !netValidSeed(config.seed)) return;
    if (net.applyingConfig || net.configTask || !net.online || net.id !== net.hostId || !net.authorityReady) return;
    netBroadcastConfig({ ...config, reset: true }); // same-seed round resets also advance the room generation
  });
}
