/* Blockcraft Battle Ground — internet rooms: finding the host and staying linked.
   91-room.js (after 90-net.js, which owns the game rules on the host)

   Managed rooms use private coordination and a fenced host term. 91f-stream
   schedules per-peer snapshots, 91g-checkpoint handles durable recovery,
   91h-coordinator owns election, and 91i-routes owns the optional relay paths.
   The original discovery/standby behavior below remains for local fallback.

   How a classic room works
   - The host's browser is the server. Every player holds one reliable, ordered
     WebRTC link to the host; all game traffic runs on it. The link has two
     channels: reliable and ordered for events (shots, deaths, edits), and
     unreliable for positions and ping, where a late packet is worthless and
     waiting for a lost one would stall everything behind it.
   - Bandwidth is ping. The host uploads every player to every player, so a home
     upload line fills quickly and everything queues behind it. Positions are
     short rows of numbers, a still player sends next to nothing, and the rest
     (name, weapon, health) goes only when it changes.
   - Public MQTT brokers are used only as a meeting point: the host beacons,
     players ask who hosts, the host answers, players send an offer. Every
     handshake message goes through ALL brokers at once and the first copy wins,
     so one slow or lossy broker does not matter,
     and a live room does not care if every broker disappears.
   - Direct only. Race local, IPv4 and IPv6 candidates. Each offer (including
     an ICE restart) has its own call id so late routes never cross attempts.
     91d-direct tests alternate hosts using short-lived, isolated data channels.
   - Staying alive: when the network changes under a link (Wi-Fi to mobile), the
     player first repairs it with an ICE restart, which keeps the channels and
     everything queued on them. A link that can't be repaired is rebuilt. If the host is gone, the
     highest ranked available peer takes over, keeping the world, and the others
     reconnect to its beacon. A player asks "who hosts?" several times first, so
     a live host is never replaced because a few broker messages went missing.
     If two hosts ever appear, the one with more players stays.
   - Silence alone never ends a link. A slow phone can freeze for many seconds
     building the world while its connection is fine, so a quiet link only
     counts as dead once WebRTC agrees, or after ROOM_STALL_MS.
   - Retries back off with jitter. A player only takes over while it can prove it
     is online (a broker answers), so losing your own Wi-Fi never splits the room.
     Offline time does not count. After ROOM_GIVE_UP_MS the player is offered
     Retry and Leave while retries carry on behind them. roomStatus() describes
     all of this for 93-connection.js. */
'use strict';

const ROOM_PROTOCOL = 20;          // session tickets, held seats, warm standby links and live balance
const ROOM_FEATURES_BOTS = 1;      // marks host builds that support online bot backfill + FIFO queue
const ROOM_BROKERS = typeof window !== 'undefined' && Array.isArray(window.BC_NET_CONFIG?.brokers)
  ? window.BC_NET_CONFIG.brokers : ['wss://broker-cn.emqx.io:8084/mqtt'];
const ROOM_DIRECTORY_TOPIC = 'bc3/public/rooms/v1';
// Address discovery only. Keep the extra endpoint in rotation for subsequent
// attempts rather than starting more lookups on every phone at once.
const ROOM_STUN = [{
  urls: [
    'stun:stun.miwifi.com:3478',
    'stun:stun.chat.bilibili.com:3478',
    'stun:stun.hitv.com:3478',
    'stun:stun.douyucdn.cn:18000',
    'stun:stun.cdnbye.com:3478'
  ]
}];
const ROOM_BEACON_MS = 2000;
const ROOM_WHO_MS = 1000;          // "who hosts?" while looking for one
const ROOM_WHO_EMPTY = 5;          // unanswered asks before a joiner hosts an empty room
const ROOM_WHO_GONE = 6;           // unanswered asks before a host counts as gone
const ROOM_BROKER_TIMEOUT_MS = 14000;
const ROOM_EMPTY_WAIT_MS = 12000;  // or every broker is up: only then can a room be called empty
const ROOM_CANDS_MS = 800;         // re-send known routes this often until the link opens
const ROOM_RESEND_MS = 2000;       // re-send an unanswered offer
const ROOM_LINK_TIMEOUT_MS = 7500;
const ROOM_LINK_SLOW_MS = 18000;   // a found route is finishing its handshake: give it longer
const ROOM_REPAIR_MS = 2500;       // quiet this long and WebRTC reports trouble: repair (player)
const ROOM_REPAIR_WAIT_MS = 6000;  // how long a repair gets before the link is rebuilt
const ROOM_SILENCE_MS = 5000;      // quiet this long and WebRTC reports trouble: dead
const ROOM_STALL_MS = 11000;       // quiet this long, whatever WebRTC reports: dead
const ROOM_STALL_NOTICE_MS = 3000; // quiet this long: tell the player
const ROOM_BROKER_PROBE_MS = 3000; // drop a silent signaling socket quickly after a link loss
const ROOM_TAKEOVER_STEP_MS = 1200;// once the host is gone, each player in line waits this much longer
const ROOM_TAKEOVER_MAX_STEPS = 6; // cap succession delay at 7.2s before the 45s retry deadline
const ROOM_STANDBY_WHO_GONE = 2;   // warm standby host needs this many unanswered asks before taking over
const ROOM_STANDBY_PULSE_MS = 1000; // keep parked direct links warm and verified
const ROOM_STANDBY_SILENCE_MS = 8000; // drop a parked link that stops answering pulses
const ROOM_STANDBY_HOST_QUIET_MS = 1800; // active host silent this long: accept a higher-term standby beacon
const ROOM_STANDBY_HOST_LOSS_MS = 3500; // warm standby candidate treats host silence this long as a loss
const ROOM_GIVE_UP_MS = 45000;      // stop retrying and ask the player
const ROOM_NO_BROKER_MS = 15000;   // no broker at all: say so
const ROOM_FAST_MAX = 16000;       // bigger than this: loss is too likely, use the reliable channel
const ROOM_POSE_FLAGS = ['aim', 'firing', 'combat', 'build', 'crouch', 'slide', 'fly', 'onGround', 'boost', 'dash'];
const ROOM_MAX_BUFFER = 64 * 1024; // cap queued reliable bytes tightly to avoid WebRTC bufferbloat ping spikes

const roomNet = {
  code: '', role: '', joinSource: '', // joinSource distinguishes a listed room from a manually entered code
  brokers: [], seen: new Set(),
  links: new Map(),              // peer id -> link
  trials: new Map(), standby: new Map(), reserve:new Map(), standbyHost: '', early: new Map(), retired: new Set(), lastDial: null,
  hostId: '', beaconAt: -Infinity, lastHostId: '',
  attempts: 0, nextTryAt: 0, downAt: 0, findAt: 0, tickAt: 0, deadline: 0, signalUpAt: 0, noSignalAt: 0,
  hostN: 0, whoAt: 0, whoCount: 0, goneAt: 0, whoReplyAt: 0, failure: '', notice: '', noticeUntil: 0, hostLeft: false, badPingSince: 0, timer: null, beaconTimer: null, session: 0, switchAt: 0, signalTag: ''
};

/* ---------------- handshake over public MQTT brokers ---------------- */
function roomVarint(n) {
  const out = [];
  do { let b = n & 0x7f; n >>>= 7; if (n > 0) b |= 0x80; out.push(b); } while (n > 0);
  return out;
}
function roomStr(s) { const b = new TextEncoder().encode(s); return [b.length >> 8, b.length & 255, ...b]; }
function roomPacket(type, body) { return new Uint8Array([type, ...roomVarint(body.length), ...body]); }
function roomTopic() { return 'bc3/' + roomNet.code + '/sig'; }

function roomBrokerOpen(url, session) {
  const entry = roomMqttSubscribe(url, roomTopic(), () => session === roomNet.session, roomSignalIn, () => {
    if (!roomNet.brokers.some(b => b !== entry && b.ready && !b.probeAt)) roomNet.signalUpAt = performance.now();
    if (!roomNet.findAt) { roomNet.findAt = performance.now(); roomNet.deadline = roomNet.findAt + ROOM_GIVE_UP_MS; }
    if (roomNet.role === 'host') roomBeacon();
    else if (!roomNet.hostId || roomNet.role === 'reconnecting') roomSignal({ k: 'who' });
  });
  roomNet.brokers.push(entry);
}

function roomEnsureBrokers(session) {
  if (roomNet.control?.managed) return;
  for (const url of ROOM_BROKERS) {
    if (!roomNet.brokers.some(b => b.url === url)) roomBrokerOpen(url, session);
  }
}

function roomMqttSubscribe(url, topic, active, receive, onReady) {
  const entry = { url, topic, receive, onReady, ws: null, ready: false, buffer: new Uint8Array(0), ping: null, fails: 0, probeAt: 0 };
  const retry = () => { entry.retry = setTimeout(connect, roomBackoff(entry.fails++, 8000)); };
  const connect = () => {
    clearTimeout(entry.retry);
    if (!active() || (entry.ws && entry.ws.readyState <= 1)) return;
    let ws;
    try { ws = new WebSocket(url, 'mqtt'); } catch (e) { retry(); return; }
    entry.ws = ws;
    ws.binaryType = 'arraybuffer';
    const stuck = setTimeout(() => { if (!entry.ready) try { ws.close(); } catch (e) { /* closed */ } }, ROOM_BROKER_TIMEOUT_MS);
    ws.onopen = () => {
      if (!active()) { ws.close(); return; }
      const id = 'bc' + Math.random().toString(36).slice(2, 14);
      ws.send(roomPacket(0x10, [...roomStr('MQTT'), 4, 2, 0, 60, ...roomStr(id)]));
      entry.ping = setInterval(() => { try { ws.send(new Uint8Array([0xc0, 0])); } catch (e) { /* closing */ } }, 25000);
    };
    ws.onmessage = (e) => { if (active()) roomBrokerData(entry, new Uint8Array(e.data)); };
    ws.onerror = () => {};
    ws.onclose = () => {
      entry.ready = false;
      entry.probeAt = 0;
      clearTimeout(stuck);
      clearInterval(entry.ping);
      entry.buffer = new Uint8Array(0);
      if (active()) retry();
    };
  };
  entry.connect = connect;
  connect();
  return entry;
}

function roomBackoff(tries, max) {
  return Math.min(max, 500 * 2 ** tries) * (0.8 + Math.random() * 0.4);
}

// A socket can look open long after the network behind it went away. Ping each
// broker; one that stays quiet is reconnected by roomTick.
function roomResolveSignalUrl() {
  const cfg = typeof roomConfig === 'function' ? roomConfig() : (window.BC_NET_CONFIG || {});
  const raw = cfg && typeof cfg.signalUrl === 'string' ? cfg.signalUrl.trim() : '';
  if (!raw || raw === 'off' || raw === 'none') return '';
  if (raw !== 'auto') return raw;
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return '';
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return proto + '//' + location.host + '/sig';
}

function roomDirectSignalOpen(baseUrl, session) {
  const sep = baseUrl.indexOf('?') >= 0 ? '&' : '?';
  const url = baseUrl + sep + 'room=' + encodeURIComponent(roomNet.code) + (roomNet.control?.managed?'&coord=20':'');
  const entry = { url, kind: 'ws-sig', ws: null, ready: false, buffer: new Uint8Array(0), ping: null, fails: 0, probeAt: 0 };
  roomNet.brokers.push(entry);
  const retry = () => { entry.retry = setTimeout(connect, roomBackoff(entry.fails++, 6000)); };
  const connect = () => {
    clearTimeout(entry.retry);
    if (session !== roomNet.session || entry.detached || roomNet.control?.stopped || (entry.ws && entry.ws.readyState <= 1)) return;
    let ws;
    try { ws = new WebSocket(url); } catch (e) { retry(); return; }
    entry.ws = ws;
    const stuck = setTimeout(() => { if (!entry.ready) try { ws.close(); } catch (e) { /* closed */ } }, ROOM_BROKER_TIMEOUT_MS);
    ws.onopen = () => {
      entry.ping = setInterval(() => {
        try { if (ws.readyState === 1) ws.send('{"k":"ping"}'); } catch (e) { /* closing */ }
      }, 22000);
    };
    ws.onmessage = (e) => {
      if (session !== roomNet.session || entry.ws!==ws || typeof e.data !== 'string') return;
      entry.probeAt = 0;
      let msg;
      try { msg = JSON.parse(e.data); } catch (err) { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.k === 'pong') return;
      if (roomNet.control?.managed && (msg.k==='ready' || msg.k==='control')) {
        roomNet.control.message(entry,msg);
        return;
      }
      if (msg.k === 'ready') {
        ws.send(JSON.stringify({ k: 'hello', from: net.id }));
        if (!roomSignalReady()) roomNet.signalUpAt = performance.now();
        entry.ready = true;
        entry.fails = 0;
        if (!roomNet.findAt) { roomNet.findAt = performance.now(); roomNet.deadline = roomNet.findAt + ROOM_GIVE_UP_MS; }
        if (roomNet.role === 'host') roomBeacon();
        else if (!roomNet.hostId || roomNet.role === 'reconnecting') roomSignal({ k: 'who' });
        return;
      }
      roomSignalIn(msg);
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      if (entry.ws!==ws) return;
      entry.ready = false;
      entry.probeAt = 0;
      clearTimeout(stuck);
      clearInterval(entry.ping);
      if (session === roomNet.session && !entry.detached && !roomNet.control?.stopped) {
        retry();
        roomEnsureBrokers(session);
      }
    };
  };
  entry.connect = connect;
  connect();
}

function roomProbeBrokers() {
  for (const b of roomNet.brokers) {
    if (!b.ready || b.probeAt) continue;
    b.probeAt = performance.now();
    try {
      if (b.kind === 'ws-sig') b.ws.send('{"k":"ping"}');
      else b.ws.send(new Uint8Array([0xc0, 0]));
    } catch (e) { /* roomTick closes it */ }
  }
}

function roomSignalReady() {
  return roomNet.brokers.some((b) => b.ready && !b.probeAt);
}

function roomBrokerData(entry, chunk) {
  entry.probeAt = 0;
  if (entry.buffer.length + chunk.length > 128 * 1024) { entry.ws.close(); return; }
  const buf = new Uint8Array(entry.buffer.length + chunk.length);
  buf.set(entry.buffer); buf.set(chunk, entry.buffer.length);
  let i = 0;
  while (i + 2 <= buf.length) {
    const first = buf[i];
    let p = i + 1, len = 0, mul = 1, done = false;
    while (p < buf.length) {
      const b = buf[p++];
      len += (b & 127) * mul; mul *= 128;
      if (!(b & 128)) { done = true; break; }
      if (mul > 2097152) { try { entry.ws.close(); } catch (e) { /* closing */ } return; }
    }
    if (!done || p + len > buf.length) break;
    const body = buf.subarray(p, p + len);
    i = p + len;
    const type = first >> 4;
    if (type === 2) { // CONNACK: subscribe
      if (body[1] === 0) entry.ws.send(roomPacket(0x82, [0, 1, ...roomStr(entry.topic), 0]));
    } else if (type === 9) { // SUBACK
      if (body.length < 3 || body[2] >= 128) { entry.ws.close(); return; }
      entry.ready = true;
      entry.fails = 0;
      entry.onReady();
    } else if (type === 3) { // PUBLISH, QoS 0
      const n = (body[0] << 8) | body[1];
      const decoder = new TextDecoder();
      if (decoder.decode(body.subarray(2, 2 + n)) === entry.topic && !(first & 1)) {
        try { entry.receive(JSON.parse(decoder.decode(body.subarray(2 + n)))); } catch (e) { /* ignore malformed packets */ }
      }
    }
  }
  entry.buffer = buf.slice(i);
}

let roomSignalSerial = 0;
function roomSignal(data) {
  // Keep the player id stable across refresh, but namespace each page/room
  // session so new offers never collide with peers' recent-message dedupe set.
  const grant = roomNet.control?.managed ? {v:ROOM_PROTOCOL,term:roomNet.control.term} : {};
  const payload = JSON.stringify({ ...data, ...grant, from: net.id,
    nonce: net.id + ':' + (roomNet.signalTag || '') + ':' + (++roomSignalSerial) });
  let mqttPkt = null;
  for (const b of roomNet.brokers) {
    if (!b.ready) continue;
    try {
      if (b.kind === 'ws-sig') {
        b.ws.send(payload);
      } else {
        if (!mqttPkt) mqttPkt = roomPacket(0x30, [...roomStr(roomTopic()), ...new TextEncoder().encode(payload)]);
        b.ws.send(mqttPkt);
      }
    } catch (e) { /* the other broker still carries it */ }
  }
}

function roomSignalIn(m) {
  if (!m || typeof m.from !== 'string' || m.from === net.id || !netValidId(m.from) || typeof m.nonce !== 'string') return;
  if (roomNet.control?.managed && (m.term!==roomNet.control.term || !roomNet.control.members.has(m.from))) return;
  if (roomNet.seen.has(m.nonce)) return;     // the same message via the other broker
  roomNet.seen.add(m.nonce);
  if (roomNet.seen.size > 300) roomNet.seen.delete(roomNet.seen.values().next().value);
  if (m.k === 'beacon') roomOnBeacon(m);
  else if (m.k === 'who') roomOnWho();
  else if (m.to !== net.id) return;
  else if (m.v === ROOM_PROTOCOL) {
    if (roomNet.routes?.signal(m)) return;
    if (m.k === 'pathPlan' || m.k === 'needPath') { roomPathSignal(m); return; }
    if (!netToken(m.call) || roomNet.retired.has(m.from + ':' + m.call)) return;
    if (m.trial && !roomNet.control?.voting?.allowed(m) && !roomNet.routes?.allowed(m) && !roomPathAllowed(m.from, m.trial)) return;
    if (m.k === 'offer' && typeof m.sdp === 'string') roomOnOffer(m);
    else if (m.k === 'answer' && typeof m.sdp === 'string') roomOnAnswer(m);
    else if (m.k === 'cand') roomOnCands(m);
    else if (m.k === 'full' && m.from === roomNet.hostId && roomNet.role === 'finding' &&
        roomNet.links.get(m.from)?.call === m.call) roomFail('房间 ' + roomNet.code + ' 已满');
  }
}

/* ---------------- ICE ---------------- */
function roomConfig() {
  const c = window.BC_NET_CONFIG;
  return c && typeof c === 'object' ? c : {};
}

function roomIndividualRouting() {
  return !!(roomNet.control?.managed && roomNet.routes && roomConfig().playerRelay!==false);
}

// Keep every address family the browser supplies (including privacy-protected
// .local names). Never request media access to discover local IPs.
const roomStunHealth = new Map();
function roomStunUrls() {
  const configured = roomConfig().stun;
  const urls = Array.isArray(configured) ? configured.flatMap(s => typeof s === 'string' ? s : s?.urls || []) : [];
  const valid = urls.filter(u => typeof u === 'string' && /^stun:(?:[\w.-]+|\[[\da-f:]+\])(?::\d{1,5})?$/i.test(u));
  return [...new Set(Array.isArray(configured) ? valid : ROOM_STUN[0].urls)].slice(0, 32);
}

function roomStunResult(url, ms) {
  if (url) roomStunHealth.set(url, { at: performance.now(), ms });
}

function roomIceServers(attempt = 1) {
  const now = performance.now();
  const cost = url => {
    const record = roomStunHealth.get(url);
    return record && now - record.at < 120000 ? record.ms : 800;
  };
  const urls = roomStunUrls().sort((a,b) => cost(a) - cost(b));
  // Try a fresh group on each retry. Keep a fallback if every probe failed.
  const good = urls.filter(url => cost(url) < Infinity);
  const pool = good.length ? good : urls;
  if (!pool.length) return [];
  const size = 4;
  const i = pool.length <= size ? (attempt - 1) % pool.length
    : ((attempt - 1) % Math.ceil(pool.length / size)) * size;
  return pool.slice(i).concat(pool.slice(0, i)).slice(0, size).map(urls => ({ urls }));
}

function roomNewPeer(attempt) {
  try {
    return new RTCPeerConnection({ iceServers: roomIceServers(attempt), iceCandidatePoolSize: 0 });
  } catch {
    // Browsers with partial ICE configuration support can still connect on LAN.
    try { return new RTCPeerConnection({ iceServers: [] }); } catch { return null; }
  }
}

function roomAddressFamily(address) {
  return address?.includes(':') ? 'IPv6' : /^\d+\./.test(address) ? 'IPv4' : '';
}

function roomCandidateFamily(c) {
  // Older mobile WebRTC implementations expose only the SDP candidate line.
  return roomAddressFamily(c.address || c.candidate?.split(/\s+/)[4]);
}

function roomLocalAddress(address) {
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|f[cd][\da-f]{2}:|fe[89ab][\da-f]:)/i.test(address || '');
}

// Keep the last session's aggregate on this page only. Never retain addresses,
// room codes, player names or individual identifiers in the summary.
function roomNotePong(link, sample, now) {
  roomNet.stream?.sample(link,sample);
  const continuous = now - link.pongAt < 2400;
  link.pongAt = now;
  link.lastRtt = sample;
  if (sample >= 220 && !document.hidden && !link.repairAt && !netWorldBusy()) {
    if (!continuous || !link.slowCount) link.slowAt = now;
    link.slowCount = continuous ? (link.slowCount || 0) + 1 : 1;
  } else link.slowCount = 0;
  if (document.hidden || netWorldBusy()) return;
  const q = roomNet.quality ||= { count: 0, total: 0, peak: 0, routePeak: null, framePeak: null,
    backlog: 0, loss: null, slow: 0, local: 0, known: 0, moves: 0,
    recentRtt: new Array(60), recentSorted: [], recentPos: 0, recentCount: 0, recentP95: null };
  if (!Array.isArray(q.recentRtt) || q.recentRtt.length !== 60 || !Array.isArray(q.recentSorted) ||
      !Number.isInteger(q.recentPos) || q.recentPos < 0 || q.recentPos >= 60 ||
      !Number.isInteger(q.recentCount) || q.recentCount < 0 || q.recentCount > 60 ||
      q.recentSorted.length !== q.recentCount) {
    q.recentRtt = new Array(60);
    q.recentSorted = [];
    q.recentPos = 0;
    q.recentCount = 0;
    q.recentP95 = null;
  }
  q.count++;
  q.total += sample;
  q.peak = Math.max(q.peak, Math.round(sample));
  if (sample >= 220) q.slow++;
  const ring = q.recentRtt, sorted = q.recentSorted;
  if (q.recentCount === 60) {
    const old = ring[q.recentPos];
    let lo = 0, hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] < old) lo = mid + 1; else hi = mid;
    }
    sorted.splice(lo, 1);
  } else q.recentCount++;
  ring[q.recentPos] = sample;
  q.recentPos = (q.recentPos + 1) % 60;
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= sample) lo = mid + 1; else hi = mid;
  }
  sorted.splice(lo, 0, sample);
  const rank = Math.ceil(95 * sorted.length / 100);
  q.recentP95 = Math.round(sorted[rank - 1]);
  if (link.route) { q.known++; if (link.localPair) q.local++; }
  if (Number.isFinite(link.iceRtt)) q.routePeak = Math.max(q.routePeak || 0, link.iceRtt);
  if (Number.isFinite(net.hostFramePeakMs)) q.framePeak = Math.max(q.framePeak || 0, net.hostFramePeakMs);
  q.backlog = Math.max(q.backlog, (link.pendingBytes || 0) + (link.dc?.bufferedAmount || 0) + (link.fast?.bufferedAmount || 0));
  if (Number.isFinite(link.loss)) q.loss = Math.max(q.loss || 0, Math.round(link.loss * 100));
}

function roomLinkMap(trial) {
  if (typeof trial==='string' && trial.startsWith('warm_')) return roomNet.reserve;
  if (trial && roomNet.routes?.fresh(trial)) return roomNet.routes.parallel;
  return trial ? roomNet.trials : roomNet.links;
}
function roomCurrent(link) {
  return (link.parked ? roomNet.standby : roomLinkMap(link.trial)).get(link.id) === link;
}
function roomRetireCall(link) {
  roomNet.retired.add(link.id + ':' + link.call);
  if (roomNet.retired.size > 128) roomNet.retired.delete(roomNet.retired.values().next().value);
}

function roomBeginCall(link, call) {
  if (link.call) roomRetireCall(link);
  clearTimeout(link.candTimer);
  clearTimeout(link.candRepeat);
  link.candTimer = link.candRepeat = null;
  link.call = call;
  link.startedAt = performance.now();
  link.remoteReady = link.settingAnswer = false;
  link.cands = [];
  link.added = new Set();
  const key = link.id + ':' + call;
  link.waiting = roomNet.early.get(key) || new Map();
  roomNet.early.delete(key);
  link.offerSdp = link.answerSdp = '';
  if (!link.trial && roomNet.role !== 'host') roomNet.lastDial = link.report = {
    answer: false, local: 0, remote: 0, rejected: 0, v6: false
  };
}

function roomSignalLink(link, packet) {
  if (roomCurrent(link)) roomSignal({ ...packet, to: link.id, v: ROOM_PROTOCOL, call: link.call, trial: link.trial || undefined });
}

/* ---------------- links ---------------- */
function roomLinkNew(id, pc, call, trial) {
  const link = { id, pc, trial, dc: null, fast: null, open: false, rxAt: performance.now(),
    route: '', timers: [], repairAt: 0,
    pending: [], pendingBytes: 0 };
  roomBeginCall(link, call);
  pc.onicecandidate = (e) => {
    if (!e.candidate || !roomCurrent(link) || e.candidate.type === 'relay' || link.cands.length >= 64) return;
    const c = e.candidate.toJSON();
    if (link.report) {
      link.report.local++;
      if (roomCandidateFamily(e.candidate) === 'IPv6') link.report.v6 = true;
    }
    if (e.candidate.type === 'srflx') roomStunResult(e.candidate.url, performance.now() - link.startedAt);
    // Give host routes the first connectivity check without waiting for the
    // public STUN lookups. Keep every fallback for peers on mobile data.
    if (e.candidate.type === 'host') link.cands.unshift(c);
    else link.cands.push(c);
    roomPushCands(link);
  };
  pc.onicecandidateerror = e => {
    if (e.errorCode === 701 && roomCurrent(link)) roomStunResult(e.url, Infinity);
  };
  pc.onconnectionstatechange = pc.oniceconnectionstatechange = () => {
    if (!roomCurrent(link)) return;
    const state = pc.connectionState || pc.iceConnectionState;
    if (state === 'closed') roomLinkLost(link);
    else if (state === 'failed' || pc.iceConnectionState === 'failed') {
      if (link.open && !link.trial) {
        if (roomNet.role !== 'host' && !link.repairAt) roomRepair(link);
        // Give the peer time to restart ICE before throwing its channels away.
      } else roomLinkLost(link);
    } else if (state === 'connected' || state === 'completed') {
      if (link.remoteReady && pc.signalingState === 'stable') link.repairAt = 0;
      roomReadRoute(link);
    }
  };
  roomLinkMap(trial).set(id, link);
  return link;
}

// Routes go out as found, and the whole list again until the link is up, so a
// lost message costs nothing and early ones can't arrive before the offer.
function roomPushCands(link) {
  if (link.candTimer || !roomCurrent(link)) return;
  const call = link.call;
  link.candTimer = setTimeout(() => {
    link.candTimer = null;
    if (!roomCurrent(link) || call !== link.call || !link.cands.length) return;
    roomSignalLink(link, { k: 'cand', list: link.cands });
    clearTimeout(link.candRepeat);
    if ((!link.open || link.repairAt) && performance.now() - link.startedAt < ROOM_LINK_SLOW_MS) {
      link.candRepeat = setTimeout(() => roomPushCands(link), ROOM_CANDS_MS);
    }
  }, 20);
}

function roomFlushCands(link) {
  if (!link.remoteReady || !roomCurrent(link)) return;
  const { added, waiting, call } = link;
  for (const [key, c] of waiting) {
    waiting.delete(key);
    if (added.has(key) || added.size >= 64) continue;
    added.add(key);
    link.pc.addIceCandidate(c).then(() => {
      if (link.report && link.call === call) link.report.remote++;
    }, () => {
      // Retried batches can re-offer a candidate after a transient failure.
      added.delete(key);
      if (link.report && link.call === call) link.report.rejected++;
    });
  }
}

function roomOnCands(m) {
  if (!Array.isArray(m.list)) return;
  const link = roomLinkMap(m.trial).get(m.from);
  const current = link && link.call === m.call && link.trial === m.trial;
  const key = m.from + ':' + m.call;
  const waiting = current ? link.waiting : roomNet.early.get(key) || new Map();
  for (const c of m.list.slice(0, 64)) {
    if (!c || typeof c.candidate !== 'string' || c.candidate.length > 1024 ||
        !/\btyp (host|srflx|prflx)\b/.test(c.candidate) || waiting.size >= 64) continue;
    waiting.set(c.candidate, c);
  }
  if (current) roomFlushCands(link);
  else if (waiting.size) {
    roomNet.early.set(key, waiting);
    if (roomNet.early.size > NET_MAX_PEERS * 2) roomNet.early.delete(roomNet.early.keys().next().value);
  }
}

/* ---------------- warm standby links ---------------- */
// A parked channel carries pulses, optionally with one score receipt. Both ends answer them, so a
// candidate that has just taken over still looks alive to a peer that has not
// switched yet. Any other game traffic is ignored until the link is adopted.
function roomStandbySend(link, text) {
  if (!link?.open || link.dc?.readyState !== 'open' || link.pending?.length || link.dc.bufferedAmount > 8192) return false;
  try { link.dc.send(text); return true; } catch (e) { return false; }
}

function roomStandbyPulse(link, data) {
  if (!link?.open || !roomCurrent(link) || link.dc?.readyState !== 'open') return;
  link.rxAt = performance.now();
  if (data !== 'sr') roomStandbySend(link, 'sr');
  if (data.length>2)roomCombat.compare(link,data);
}

function roomStandbyUsable(link) {
  return !!(link?.parked && link.open && link.dc?.readyState === 'open' && !link.repairAt &&
    !link.pending?.length && link.dc.bufferedAmount < ROOM_MAX_BUFFER / 2 &&
    performance.now() - (link.rxAt || 0) <= ROOM_STANDBY_SILENCE_MS);
}

// True only on the elected candidate while it holds a warm direct link to
// every other human seat in the room.
function roomStandbyReady() {
  if ((!roomNet.control?.voting && roomNet.standbyHost !== net.id) || !net.online || !net.authPlayers) return false;
  let peers = 0;
  for (const id of net.authPlayers.keys()) {
    if (id === net.id || netIsBotId(id) || id === roomNet.hostId) continue;
    peers++;
    const reserve=roomNet.reserve.get(id)||roomNet.control?.voting?.channel(id);
    if (!roomStandbyUsable(roomNet.standby.get(id)) &&
        !(roomPathUsable(reserve) && performance.now()-reserve.rxAt<=ROOM_STANDBY_SILENCE_MS)) return false;
  }
  return peers > 0;
}

function roomStandbyTick(now) {
  if (!roomNet.standby.size) return;
  for (const link of [...roomNet.standby.values()]) {
    if (roomNet.standby.get(link.id) !== link) continue;
    if (!link.open || link.dc?.readyState !== 'open') { roomLinkClose(link); continue; }
    if (now - (link.parkTxAt || 0) >= ROOM_STANDBY_PULSE_MS) {
      link.parkTxAt = now;
      if (!roomStandbySend(link, roomCombat.pulse(link))) link.parkFails = (link.parkFails || 0) + 1;
      else link.parkFails = 0;
    }
    if (now - (link.rxAt || 0) > ROOM_STANDBY_SILENCE_MS || (link.parkFails || 0) >= 3) roomLinkClose(link);
  }
}

function roomWire(link, dc) {
  link.dc = dc;
  dc.binaryType = 'arraybuffer';
  dc.bufferedAmountLowThreshold = ROOM_MAX_BUFFER >> 1;
  dc.onbufferedamountlow = () => roomDrainLink(link);
  dc.onopen = () => {
    if (!roomCurrent(link) || link.open) return;
    link.open = true;
    link.repairAt = 0;
    link.rxAt = performance.now();
    if (link.trial) {
      if (link.trial.startsWith('warm_')) return;
      if (roomNet.routes?.fresh(link.trial)) roomNet.routes.probe(link);
      else roomPathMeasure(link);
      return;
    }
    roomReadRoute(link);
    if (roomNet.role === 'host') {
      roomPaths.waiting.delete(link.id);
      netHostLinkUp(link.id);
    }
    else {
      roomNet.role = 'player';
      roomNet.dialAt = 0;
      roomNet.attempts = 0;
      roomNet.nextTryAt = 0;
      roomNet.hostLeft = false;
      roomNet.failure = '';
      netPlayerLinkUp(link.id);
    }
  };
  dc.onclose = () => roomLinkLost(link);
  dc.onmessage = (e) => {
    // Warm parked links answer even after the peer has promoted itself to host
    // but before this side switches over. Once adopted, neither side pulses.
    if (e.data === 'sp' || e.data === 'sr' || typeof e.data==='string' && e.data.length<384 && e.data.startsWith('sp:')) {
      roomStandbyPulse(link,e.data);return;
    }
    if (typeof e.data==='string' && (e.data.startsWith('sq:') || e.data.startsWith('sa:'))) {
      if(roomCurrent(link))roomCombat.consult(link,e.data);
      return;
    }
    if (roomCurrent(link) && roomNet.control?.voting && typeof e.data==='string' &&
        e.data.length<512 && e.data.startsWith('{"t":"quorum",')) {
      let vote;try{vote=JSON.parse(e.data)}catch{return}
      roomNet.control.voting.receive(link.id,vote);
      return;
    }
    if (!roomCurrent(link) || link.parked) return;
    if (e.data instanceof ArrayBuffer && (!link.trial || link.trial.startsWith('aux_')) &&
        roomNet.routes?.binary?.(link,e.data))return;
    if (link.trial) {
      if (roomNet.routes?.fresh(link.trial)) roomNet.routes.probe(link,e.data);
      else roomPathEcho(link, e.data);
      return;
    }
    if (typeof e.data==='string' && e.data[0]==='!' && roomNet.routes?.hop(link.id,e.data)) return;
    if (e.data instanceof ArrayBuffer) { roomReceiveBinary(link, e.data); return; }
    if (typeof e.data !== 'string' || e.data.length > NET_MAX_FRAME) return;
    link.rxAt = performance.now();
    roomInbound(link.id, e.data);
  };
  // Some engines deliver the datachannel event with readyState already open.
  if (dc.readyState === 'open') dc.onopen();
}

function roomWireFast(link, dc) {
  link.fast = dc;
  dc.binaryType = 'arraybuffer';
  dc.onmessage = (e) => {
    // Auxiliary connections aren't active world links. Only the relay
    // envelope can cross them, on either leg of a single-hop path.
    if (e.data instanceof ArrayBuffer && roomCurrent(link) && !link.parked &&
        (!link.trial || link.trial.startsWith('aux_')) && roomNet.routes?.binary?.(link,e.data))return;
    if (typeof e.data==='string' && e.data[0]==='!' && roomNet.routes) {
      if (roomCurrent(link) && !link.parked && (!link.trial || link.trial.startsWith('aux_')))
        roomNet.routes.hop(link.id,e.data,true);
      return;
    }
    if (roomNet.links.get(link.id) !== link) return;
    if (e.data instanceof ArrayBuffer) { roomReceiveBinary(link, e.data); return; }
    if (typeof e.data !== 'string' || e.data.length > NET_MAX_FRAME) return;
    link.rxAt = performance.now();
    roomInbound(link.id, e.data);
  };
}

function roomLinkClose(link, linger=false) {
  if (link.closed) return;
  link.closed = true;
  clearTimeout(link.drainTimer);
  if (roomNet.standby.get(link.id) === link) roomNet.standby.delete(link.id);
  if (roomNet.reserve.get(link.id)===link) roomNet.reserve.delete(link.id);
  roomRetireCall(link);
  if (roomNet.trials.get(link.id) === link) roomNet.trials.delete(link.id);
  if (roomNet.routes?.parallel.get(link.id)===link) roomNet.routes.parallel.delete(link.id);
  if (roomNet.links.get(link.id) === link) {
    roomNet.links.delete(link.id);
    for (const [seq, probe] of net.pings) if (probe.peer === link.id) net.pings.delete(seq);
    if (net.pingSource === link.id) {
      net.lastPong = net.ping = net.jitter = 0;
      net.pingSource = '';
      net.hostFramePeakMs = null;
    }
  }
  link.timers.forEach(clearTimeout);
  clearTimeout(link.candTimer);
  clearTimeout(link.candRepeat);
  clearTimeout(link.resend);
  link.open = false;
  link.pending.length = link.pendingBytes = 0;
  if (link.virtual) return;
  try { if (link.dc) { link.dc.onclose = null; if(!linger)link.dc.close(); } } catch (e) { /* closed */ }
  try { if (!linger && link.fast) link.fast.close(); } catch (e) { /* closed */ }
  link.pc.onconnectionstatechange = link.pc.oniceconnectionstatechange = link.pc.onicecandidate = link.pc.ondatachannel = null;
  // Detach immediately. On a live direct -> relay switch the host needs a
  // chance to receive the relay commit before it observes a disconnect.
  setTimeout(() => { try { link.pc.close(); } catch (e) { /* closed */ } }, linger?1500:100);
}

function roomLinkLost(link) {
  if (link.parked || link.trial) { roomLinkClose(link); return; }
  if (roomNet.links.get(link.id) !== link) return;
  const wasOpen = link.open;
  roomLinkClose(link);
  if (roomNet.role === 'host') { if (wasOpen) netHostLinkDown(link.id); return; }
  if (wasOpen) {
    roomNet.control?.begin('连接中断');
    roomPathReset();
    roomNet.role = 'reconnecting';
    roomNet.downAt = performance.now();
    roomNet.lastHostId = link.id;
    roomNet.attempts = 0;
    roomNet.nextTryAt = 0;
    roomNet.whoAt = 0;
    roomNet.deadline = roomNet.downAt + ROOM_GIVE_UP_MS;
    roomProbeBrokers();
    netPlayerLinkDown();
  }
}

async function roomReadRoute(link, silent = false) {
  if (link.readingRoute || typeof link.pc?.getStats !== 'function') return;
  link.readingRoute = true;
  link.statsAt = performance.now();
  try {
    const stats = await link.pc.getStats();
    let pair = null;
    stats.forEach((s) => { if (s.type === 'transport' && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId); });
    if (!pair) stats.forEach(s => {
      if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s;
    });
    const a = pair && stats.get(pair.localCandidateId), b = pair && stats.get(pair.remoteCandidateId);
    if (!roomCurrent(link)) return;
    link.route = a && b ? 'direct' : '';
    link.family = roomAddressFamily(a?.address || a?.ip) || roomAddressFamily(b?.address || b?.ip);
    link.localPair = a?.candidateType === 'host' && b?.candidateType === 'host' &&
      (roomLocalAddress(a.address || a.ip) || roomLocalAddress(b.address || b.ip));
    link.iceRtt = Number.isFinite(pair?.currentRoundTripTime) ? Math.round(pair.currentRoundTripTime * 1000) : undefined;
    link.uploadBps = Number.isFinite(pair?.availableOutgoingBitrate) && pair.availableOutgoingBitrate > 0
      ? Math.round(pair.availableOutgoingBitrate) : 0;
    // This is traffic already sent on the host link, not its capacity. Reset
    // the sample when ICE switches pairs or a browser resets its counters.
    const prev=link.txSample;
    if (Number.isFinite(pair?.bytesSent) && Number.isFinite(pair.timestamp)) {
      const elapsed=prev && pair.timestamp-prev.at;
      link.sentBps=prev && prev.id===pair.id && elapsed>0 && pair.bytesSent>=prev.bytes
        ? (pair.bytesSent-prev.bytes)*8000/elapsed : 0;
      link.txSample={id:pair.id,at:pair.timestamp,bytes:pair.bytesSent};
    } else { link.sentBps=0;link.txSample=null; }
  } catch (e) { if (!silent) link.route = ''; }
  finally { link.readingRoute = false; }
  if (!silent && !link.trial && roomCurrent(link)) netEmitStatus();
}

function roomTryConnect(id) {
  const now = performance.now();
  if (now < roomNet.nextTryAt) return;
  roomNet.nextTryAt = now + roomBackoff(roomNet.attempts, 8000);
  roomConnect(id);
}

async function roomSendOffer(link, repair = false) {
  const { pc, call } = link;
  try {
    await pc.setLocalDescription(await pc.createOffer({ iceRestart: repair }));
  } catch { roomLinkLost(link); return; }
  if (!roomCurrent(link) || call !== link.call) return;
  link.offerSdp = pc.localDescription.sdp;
  const send = () => {
    if (!roomCurrent(link) || link.call !== call || pc.signalingState !== 'have-local-offer') return;
    roomSignalLink(link, { k: 'offer', sdp: link.offerSdp, repair, round: link.round,
      seek: !link.trial && !link.open && roomNet.dialAt && performance.now() - roomNet.dialAt > 3500 && !roomIndividualRouting() });
    link.resend = setTimeout(send, link.trial ? 800 : ROOM_RESEND_MS);
  };
  send();
}

function roomConnect(hostId, trial) {
  if (roomLinkMap(trial).has(hostId)) return;
  if (!trial) {
    roomNet.hostId = hostId;
    roomNet.dialAt ||= performance.now();
    roomNet.attempts++;
  }
  const round = trial ? 1 : roomNet.attempts;
  const pc = roomNewPeer(round);
  if (!pc) {
    if (!trial) roomFail('此浏览器无法建立直连，请换用系统浏览器');
    return;
  }
  const link = roomLinkNew(hostId, pc, mqttNewEpoch(), trial);
  link.round = round;
  try {
    roomWire(link, pc.createDataChannel('game', { ordered: true }));
    roomWireFast(link, pc.createDataChannel('fast', { ordered: false, maxRetransmits: 0 }));
    roomSendOffer(link);
  } catch { roomLinkClose(link); }
}

async function roomOnOffer(m) {
  if (m.v !== ROOM_PROTOCOL || (m.trial ? !roomNet.control?.voting?.allowed(m) &&
      !roomNet.routes?.allowed(m) && !roomPathAllowed(m.from, m.trial, true) : roomNet.role !== 'host')) return;
  let link = roomLinkMap(m.trial).get(m.from);
  if (link && link.call === m.call) {
    if (link.answerSdp) roomSignalLink(link, { k: 'answer', sdp: link.answerSdp });
    return;
  }
  if (m.repair) {
    if (!link || link.virtual || m.trial || link.pc.signalingState !== 'stable') return;
    roomBeginCall(link, m.call);
    link.repairAt = link.rxAt = performance.now();
  } else {
    if (link) roomLinkLost(link);
    if (!m.trial && (roomNet.links.size >= NET_MAX_PEERS - 1 || (!net.authPlayers.has(m.from) &&
        (netHumanSeatsFull() || BC.api.bots?.admission?.() === 'full')))) {
      roomSignal({ k: 'full', to: m.from, call: m.call, v: ROOM_PROTOCOL }); return;
    }
    const pc = roomNewPeer(Number.isSafeInteger(m.round) && m.round > 0 ? m.round : 1);
    if (!pc) return;
    link = roomLinkNew(m.from, pc, m.call, m.trial);
    pc.ondatachannel = (e) => {
      if (!roomCurrent(link)) return;
      if (e.channel.label === 'game' && !link.dc) roomWire(link, e.channel);
      else if (e.channel.label === 'fast' && !link.fast) roomWireFast(link, e.channel);
    };
  }
  const { pc } = link;
  link.offerSdp = m.sdp;
  try {
    await pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
    if (!roomCurrent(link) || m.call !== link.call) return;
    link.remoteReady = true;
    roomFlushCands(link);
    await pc.setLocalDescription(await pc.createAnswer());
  } catch { roomLinkLost(link); return; }
  if (!roomCurrent(link) || m.call !== link.call) return;
  link.answerSdp = pc.localDescription.sdp;
  if (m.seek && !m.trial && !link.open && !netIsBotId(link.id) && !roomIndividualRouting()) roomPaths.waiting.set(link.id, performance.now());
  roomPushCands(link);
  const send = () => {
    if (m.call === link.call && (!link.open || m.repair)) roomSignalLink(link, { k: 'answer', sdp: link.answerSdp });
  };
  send();
  link.timers.push(setTimeout(send, 1000), setTimeout(send, 3000));
}

async function roomOnAnswer(m) {
  const link = roomLinkMap(m.trial).get(m.from);
  if (!link || link.call !== m.call || link.settingAnswer || link.pc.signalingState !== 'have-local-offer') return;
  link.settingAnswer = true;
  try { await link.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp }); }
  catch { roomLinkLost(link); return; }
  if (!roomCurrent(link) || link.call !== m.call) return;
  clearTimeout(link.resend);
  link.remoteReady = true;
  if (link.report) link.report.answer = true;
  roomFlushCands(link);
  roomPushCands(link);
}

function roomOnWho() {
  const now = performance.now();
  if (roomNet.role !== 'host' || now - roomNet.whoReplyAt < 300) return;
  roomNet.whoReplyAt = now;
  roomBeacon();
}

function roomOpenLinks() {
  let count = 0;
  for (const link of roomNet.links.values()) if (link.open) count++;
  return count;
}

function roomIncompatible(protocol, build) {
  return protocol !== ROOM_PROTOCOL || !!(build && roomNet.control?.build && build !== roomNet.control.build);
}

function roomOnBeacon(m) {
  if (roomNet.control?.managed) {
    if (m.from!==roomNet.control.host || m.term!==roomNet.control.term || roomNet.role==='host') return;
    roomNet.beaconAt=performance.now();
    const link=roomNet.links.get(m.from);
    if (link && !link.open && !link.remoteReady && !link.settingAnswer && link.offerSdp &&
        link.pc?.signalingState==='have-local-offer' && link.announcedCall!==link.call) {
      // An early offer may predate the new host's lease. Reuse the same
      // negotiation when the new host first advertises readiness.
      link.announcedCall=link.call;
      roomSignalLink(link,{k:'offer',sdp:link.offerSdp,round:link.round,repair:false});
      if(link.cands?.length)roomPushCands(link);
    }
    return;
  }
  if (roomIncompatible(m.v, m.listing?.build)) {
    if (roomNet.role === 'finding') roomVersionMismatch();
    return;
  }
  if (net.epoch && m.realm === roomEpochTag() && m.term < net.hostTerm) return;
  if (roomStandbyFollow(m)) return;
  if (roomPathBeacon(m)) return;
  roomNet.whoCount = roomNet.goneAt = 0;
  if (roomNet.role === 'host') {
    const mine = roomOpenLinks(), theirs = Number.isSafeInteger(m.rn) ? m.rn : (Number.isSafeInteger(m.n) ? m.n : 0);
    if ((m.realm === roomEpochTag() && m.term > net.hostTerm && net.authPlayers.has(m.from)) ||
        theirs > mine || (theirs === mine && m.from < net.id)) roomYieldTo(m.from);
    return;
  }
  // Stay with the host we have. If it loses a split it hands over by itself, so
  // a stray beacon must never pull a player away from a working link.
  const now = performance.now(), current = roomNet.links.get(roomNet.hostId), n = Number.isSafeInteger(m.n) ? m.n : 0;
  if (m.from !== roomNet.hostId) {
    if (current && current.open) return;
    const fresh = roomNet.hostId && now - roomNet.beaconAt < ROOM_BEACON_MS * 2;
    if (fresh && (n < roomNet.hostN || (n === roomNet.hostN && m.from > roomNet.hostId))) return;
    roomNet.attempts = 0;
    roomNet.dialAt = 0;
    roomNet.nextTryAt = 0;
  }
  roomNet.hostN = n;
  roomNet.hostId = m.from;
  roomNet.beaconAt = now;
  if (roomNet.role === 'failed') return;
  if (!roomNet.links.has(m.from)) {
    for (const link of [...roomNet.links.values()]) if (link.id !== m.from) roomLinkClose(link);
    roomTryConnect(m.from);
  }
}

// Keep the negotiated data channels through one ICE restart. A failed repair
// is followed by a fresh peer connection, not a loop on the same sockets.
function roomRepair(link) {
  if (link.virtual) { roomNet.routes?.race(); return; }
  if (link.trial || link.repairAt || link.pc.signalingState !== 'stable') return;
  roomBeginCall(link, mqttNewEpoch());
  link.repairAt = performance.now();
  try {
    link.pc.setConfiguration?.({ iceServers: roomIceServers(2) });
  } catch { /* use the existing STUN set */ }
  roomSendOffer(link, true);
}

function roomYieldTo(id) {
  roomPathReset();
  mqttClearTimers();
  roomStopBeacon();
  for (const link of [...roomNet.links.values()]) roomLinkClose(link);
  roomNet.role = 'reconnecting';
  roomNet.downAt = roomNet.beaconAt = performance.now();
  roomNet.deadline = roomNet.downAt + ROOM_GIVE_UP_MS;
  roomNet.hostId = id;
  roomNet.attempts = 0;
  roomNet.nextTryAt = 0;
  roomNet.whoAt = 0;
  netPlayerLinkDown();
  roomTryConnect(id);
}

/* ---------------- host role ---------------- */
function roomPublicInfo() {
  const slots = BC.api.bots?.onlineSlots?.();
  if (!slots || !net.authorityReady || !netValidMode(net.matchMode)) return undefined;
  const full = roomNet.links.size >= NET_MAX_PEERS - 1 || netHumanSeatsFull();
  return { name: safeName(net.authPlayers.get(netOwnerId())?.name || playerName), mode: net.matchMode, build: roomNet.control?.build,
    humans: slots.humans, bots: slots.bots, queued: slots.queued,
    admit: full ? 'full' : BC.api.bots.admission() };
}

function roomBeacon() {
  const realN = roomOpenLinks();
  const listing = roomPublicInfo();
  roomSignal({ k: 'beacon', v: ROOM_PROTOCOL, bots: ROOM_FEATURES_BOTS, n: realN, rn: realN, listing,
    realm: roomEpochTag(), term: net.hostTerm, handoff: roomPaths.announceUntil > performance.now() ? roomPaths.announce : undefined });
  // Fallback-only rooms have no socket at the main directory. Announce just
  // the listing on their existing broker connection, never SDP or candidates.
  const now = performance.now();
  if (!listing || now - (roomNet.lastPublicAt ?? -Infinity) < ROOM_BEACON_MS / 2) return;
  for (const b of roomNet.brokers) {
    if (b.kind === 'ws-sig' || !b.ready) continue;
    const row = JSON.stringify({ code: roomNet.code, v: ROOM_PROTOCOL, ...listing });
    try { b.ws.send(roomPacket(0x30, [...roomStr(ROOM_DIRECTORY_TOPIC), ...new TextEncoder().encode(row)])); }
    catch (e) { continue; }
    roomNet.lastPublicAt = now;
  }
}

function roomStartBeacon() {
  roomStopBeacon();
  roomBeacon();
  roomNet.beaconTimer = setInterval(roomBeacon, ROOM_BEACON_MS);
}
function roomStopBeacon() { clearInterval(roomNet.beaconTimer); roomNet.beaconTimer = null; }

function roomBecomeHost(planned = false) {
  roomNet.lastHostId = roomNet.hostId;
  const resume = !planned && net.online && roomNet.standbyHost === net.id;
  if (!planned) {
    const c=roomNet.control;
    const managed=c?.managed && c.host===net.id && net.online;
    for (const link of [...roomNet.links.values()]) {
      // The former host follows this same bidirectional link. Closing it on
      // promotion used to force a second ICE exchange for the old host.
      if (managed && link.id===roomNet.lastHostId && c.online.has(link.id) &&
          net.authPlayers.has(link.id) && roomPathUsable(link) &&
          performance.now()-link.rxAt<ROOM_STANDBY_HOST_LOSS_MS) {
        link.resumed=true;
      } else roomLinkClose(link);
    }
    if (managed && roomPaths.plan?.hubs.includes(net.id)) {
      for (const link of [...roomNet.trials.values()]) {
        if (c.online.has(link.id) && net.authPlayers.has(link.id) && roomPathUsable(link)) roomPathAdopt(link);
      }
    }
    roomPathReset();
    if (managed) for (const link of [...roomNet.reserve.values()]) {
      if (!roomNet.links.has(link.id) && c.members.has(link.id) && roomPathUsable(link) &&
          performance.now()-link.rxAt<=ROOM_STANDBY_SILENCE_MS) roomPathAdopt(link);
    }
    if (resume) {
      for (const link of [...roomNet.standby.values()]) {
        if (!roomNet.links.has(link.id) && net.authPlayers.has(link.id) &&
            (!managed || c.online.has(link.id)) && roomStandbyUsable(link)) roomPathAdopt(link);
      }
    }
  }
  roomStandbyClear();
  roomNet.role = 'host';
  roomNet.hostId = net.id;
  roomNet.dialAt = 0;
  roomNet.failure = '';
  netHostStart(planned);
  if (!planned) for (const link of roomNet.links.values()) if (link.open) netHostLinkUp(link.id);
  roomStartBeacon();
}

/* ---------------- sending and receiving game traffic ---------------- */
function roomDrainLink(link) {
  if (!link.open || !link.dc || link.dc.readyState !== 'open') return;
  let sent = 0;
  while (sent < link.pending.length && sent < 48 && link.dc.bufferedAmount <= ROOM_MAX_BUFFER) {
    const item = link.pending[sent];
    try { link.dc.send(item.data); } catch (e) { break; }
    sent++;
    link.pendingBytes -= item.bytes;
  }
  if (sent) link.pending.splice(0, sent);
  if (sent && link.pending.length && link.dc.bufferedAmount < ROOM_MAX_BUFFER / 2 && !link.drainTimer) {
    link.drainTimer = setTimeout(() => {
      link.drainTimer = null;
      if (roomCurrent(link)) roomDrainLink(link);
    }, 0);
  }
}

function roomLinkSend(link, data, fast) {
  if (link?.virtual) return roomNet.routes.send(link,data,fast);
  if (!link || !link.open || !link.dc || link.dc.readyState !== 'open') return false;
  const bytes = typeof data === 'string' ? data.length * 3 : data.byteLength;
  if (fast) {
    const dc = link.fast && link.fast.readyState === 'open' ? link.fast : link.dc;
    if (bytes > ROOM_FAST_MAX || dc.bufferedAmount > 8192 || (dc === link.dc && link.pending?.length)) {
      link.skipped = (link.skipped || 0) + 1;
      return false;
    }
    try { dc.send(data); roomNet.routes?.duplicate(link,data); return true; } catch (e) { return false; }
  }
  if (!link.pending?.length && link.dc.bufferedAmount <= ROOM_MAX_BUFFER) {
    try { link.dc.send(data); return true; } catch (e) { /* retry on the next drain */ }
  }
  // Only this recipient waits. Never evict an accepted kill/hit in order to
  // squeeze in a newer one. A persistently stalled link rejoins from a roster.
  if (link.pendingBytes + bytes > 512 * 1024 || link.pending.length >= 1024) {
    roomLinkLost(link);
    return false;
  }
  link.pending.push({ data, bytes });
  link.pendingBytes += bytes;
  return true;
}

// Only what the next packet replaces anyway may go unreliable.
function roomIsFast(msg) {
  return msg.t === 'ping' || msg.t === 'pong';
}

/* ---------------- compact positions ---------------- */
function roomPoseFlags(p) {
  let flags = 0;
  ROOM_POSE_FLAGS.forEach((name, bit) => { if (p[name]) flags |= 1 << bit; });
  return flags;
}

// Compare in place. Do not allocate a public player, role timer array and
// delimiter string for every active seat on every position frame.
function roomSlowChanged(r) {
  const s=r.slowKey, hp=Math.ceil(r.hp/5), fuel=Math.round(r.fuel/10), reloading=r.reload>=0;
  const timers=!!(r.form || r.blockWait || r.airWait);
  if (s && s.hp===hp && s.armor===r.armor && s.life===r.life && s.weapon===r.weapon &&
      s.slot===r.slot && s.kills===r.kills && s.deaths===r.deaths && s.name===r.name &&
      s.character===r.character && s.team===r.team && s.ruleId===r.ruleId && s.gear===r.gear &&
      s.reloading===reloading && s.total===r.reloadTotal && s.rounds===r.reloadRounds &&
      s.dragon===r.dragon && s.fuel===fuel && s.crouch===r.crouch && s.slide===r.slide &&
      s.prone===r.prone && s.form===r.form && s.tile===r.tile && s.timers===timers && s.jet===r.jetActive) return false;
  r.slowKey={hp,armor:r.armor,life:r.life,weapon:r.weapon,slot:r.slot,kills:r.kills,deaths:r.deaths,
    name:r.name,character:r.character,team:r.team,ruleId:r.ruleId,gear:r.gear,reloading,total:r.reloadTotal,
    rounds:r.reloadRounds,dragon:r.dragon,fuel,crouch:r.crouch,slide:r.slide,prone:r.prone,
    form:r.form,tile:r.tile,timers,jet:r.jetActive};
  return true;
}

// Reliable traffic uses fixed columns for the common events. Two presence
// masks preserve absent vs null fields, numeric precision and nested payloads.
// New fields fall back to the original object rather than disappearing.
const ROOM_EVENT_COLUMNS = {
  shot: 'id weapon life sid shotId x y z yaw pitch aim firing combat build reload tx ty tz rocket stock',
  rocketEnd: 'uid point contact burst owner face',
  hit: 'target dmg health weapon head byId by eventId life sid kill shotId from verdict armor proof',
  died: 'id victimId victim byId killerId by weapon head killId scores scoreSeq life sid kills deaths killerKills killerTeam victimTeam killerPos victimPos source proof verdict explosive environment byLife',
  states: 'players',
  roster: 'players hostId ownerId successors balance queue botSettings scores scoreSeq tickets drop scale scaleLocked',
  player: 'id name character team x y z hp life sid queued weapon autoName wire yaw pitch kills deaths aim firing combat build reload reloadTotal reloadRounds crouch slide sliding fly onGround boost dash fuel height bodyHeight dragon generation t charges gear slot form tile prone crawl timers healDelay armor jetActive jetLeft jetHold exoGrant ruleId wounds down'
};
for (const tag of Object.keys(ROOM_EVENT_COLUMNS)) {
  const keys = ROOM_EVENT_COLUMNS[tag].split(' ');
  ROOM_EVENT_COLUMNS[tag] = { keys, known: new Set(keys) };
}

function roomEventRow(schema, data) {
  const row = [0, 0];
  for (const key of Object.keys(data)) if (!schema.known.has(key)) return null;
  for (let i = 0; i < schema.keys.length; i++) {
    let value = data[schema.keys[i]];
    if (value === undefined) continue;
    if (schema.keys[i] === 'players') {
      value = value.map(p => roomEventRow(ROOM_EVENT_COLUMNS.player, p));
      if (value.includes(null)) return null;
    } else if (schema.keys[i] === 'kill' && value) {
      value = roomCombat.packDeath(value);
      if (!value) return null;
    }
    row[i >> 5] |= 1 << (i & 31);
    row.push(value);
  }
  return row;
}

function roomEventFields(schema, row) {
  if (!Array.isArray(row) || row.length < 2 || row.length > schema.keys.length + 2 ||
      (row[0] | 0) !== row[0] || (row[1] | 0) !== row[1]) return null;
  const width = schema.keys.length;
  if (width < 32 && (row[0] >>> width) || (width <= 32 ? row[1] : row[1] >>> (width - 32))) return null;
  const fields = {};
  let cursor = 2;
  for (let i = 0; i < schema.keys.length; i++) {
    if (!(row[i >> 5] & (1 << (i & 31)))) continue;
    if (cursor >= row.length) return null;
    const key = schema.keys[i];
    let value = row[cursor++];
    if (key === 'players') {
      if (!Array.isArray(value) || value.length > NET_MAX_ROSTER) return null;
      value = value.map(p => roomEventFields(ROOM_EVENT_COLUMNS.player, p));
      if (value.includes(null)) return null;
    } else if (key === 'kill' && value) {
      value = roomCombat.unpackDeath(value);
      if (!value) return null;
    }
    fields[key] = value;
  }
  return cursor === row.length ? fields : null;
}

function roomPackEvent(msg) {
  const { t, epoch, generation, authoritative, ...data } = msg.packet;
  if (!authoritative || epoch !== msg.epoch || generation !== msg.generation ||
      t === 'player' || !Object.hasOwn(ROOM_EVENT_COLUMNS, t)) return null;
  if(t==='hit') {
    // The receiver derives HP and armor. Keep one copy of the cause, even
    // on a fatal hit; the reliable replay queue stores this same encoding.
    const e=data.kill,a=e?e.proof:data.proof;
    if(!Array.isArray(a) || data.dmg!==a[3])return null;
    data.health=data.armor=data.dmg=data.verdict=data.by=undefined;
    if(a.length>9 || data.weapon!=='dragon')data.from=undefined;
    if(!netIsBotId(data.byId) && data.eventId===data.shotId+':h'+a[7])data.eventId=undefined;
    if(e){
      if(e.id!==data.target || e.byId!==data.byId || e.weapon!==data.weapon || e.head!==data.head ||
         e.sid+1!==data.sid || e.life!==data.life || e.source!==data.shotId)return null;
      data.target=data.byId=data.weapon=data.head=data.sid=data.life=data.shotId=undefined;
    }
  } else if(t==='shot' && data.firing===1 && data.combat===1 && data.build===0) {
    data.firing=data.combat=data.build=undefined;
  }
  const row = roomEventRow(ROOM_EVENT_COLUMNS[t], data);
  return row && JSON.stringify(roomNet.control?.voting ?
    [t,generation,epoch,msg.wireSeq,row,net.hostTerm] : [t,generation,epoch,msg.wireSeq,row]);
}

function roomUnpackEvent(data, from) {
  const [t, generation, epoch, wireSeq, row] = data;
  if ((roomNet.control?.voting ? data.length!==6 || data[5]!==net.hostTerm : data.length!==5) ||
      typeof t !== 'string' || t === 'player' || !Object.hasOwn(ROOM_EVENT_COLUMNS, t) ||
      generation !== net.generation || epoch !== net.epoch || !Number.isSafeInteger(wireSeq)) return null;
  const fields = roomEventFields(ROOM_EVENT_COLUMNS[t], row);
  if (!fields || ((t === 'roster' || t === 'states') && !fields.players?.length)) return null;
  if(t==='hit') {
    const e=fields.kill,a=e?e.proof:fields.proof;
    if(!Array.isArray(a))return null;
    fields.dmg=a[3];
    if(e)Object.assign(fields,{target:e.id,byId:e.byId,weapon:e.weapon,head:e.head,sid:e.sid+1,life:e.life,shotId:e.source});
    if(fields.eventId===undefined)fields.eventId=fields.shotId+':h'+a[7];
    if((a.length===9 || a.length===14) && fields.from===undefined) {
      const t=net.authPlayers.get(fields.byId)?.trigger;
      if(t && t.id===fields.shotId)fields.from={x:t.path[2],y:t.path[3],z:t.path[4]};
    }
  } else if(t==='shot' && fields.firing===undefined && fields.combat===undefined && fields.build===undefined) {
    fields.firing=fields.combat=1;fields.build=0;
  }
  return { t: 'authority', hostId: from, generation, epoch, wireSeq,...(data.length===6?{hostTerm:data[5]}:{}),
    packet: { ...fields, t, generation, epoch, authoritative: true } };
}

// Only keep short-lived actions on the ordered game channel. Roster, terrain
// and inventory have separate recovery; never replay transport controls.
const ROOM_ACTIONS_TO_HOST = new Set(['shot','reload','throwPrep','throwCast','verdict','respawn','team','roomSetting']);
const ROOM_EVENTS_TO_PLAYER = new Set(['hit','died','respawn','teamSet','throwStart','throwZone','relic','verdictFx','rocketEnd','matchEnd']);
function roomKeepPlayerEvent(packet) {
  return ROOM_EVENTS_TO_PLAYER.has(packet?.t) || (packet?.t==='shot' && packet.weapon==='rpg');
}
function roomKeepEvent(link,text) {
  const bytes=text.length*3;
  if (bytes>16384) return;
  const q=link.recentGame ||= {items:[],bytes:0};
  const at=performance.now();
  while (q.items.length && (at-q.items[0].at>1500 || q.items.length>=32 || q.bytes+bytes>16384)) {
    q.bytes-=q.items.shift().bytes;
  }
  q.items.push({at,text,bytes});
  q.bytes+=bytes;
}

// Host: to one player, or everyone. Player: always to the host.
function roomSend(msg) {
  if (roomNet.control?.voting && msg.generation!==undefined)msg={...msg,hostTerm:net.hostTerm};
  if (msg.t === 'state' && roomNet.role !== 'host') {
    const link = roomNet.links.get(roomNet.hostId);
    if (!link) return false;
    // Continuous movement and aim travel in the input stream. A change of
    // equipment, identity or reload state is infrequent and must arrive.
    const key = [msg.generation, msg.life, msg.name, msg.character, msg.weapon, msg.slot, msg.combat,msg.playing,
      msg.reload >= 0, msg.reloadRounds].join('|');
    if (link.slowKey === key && !msg.profileOnly) return true;
    const sent = roomLinkSend(link, JSON.stringify(msg), false);
    if (sent) link.slowKey = key;
    return sent;
  }
  const fast = roomIsFast(msg);
  if (roomNet.role !== 'host') {
    const link=roomNet.links.get(roomNet.hostId),data=JSON.stringify(msg);
    const sent=roomLinkSend(link,data,fast);
    if (sent && roomNet.control?.managed && ROOM_ACTIONS_TO_HOST.has(msg.t) &&
        Number.isSafeInteger(msg.seq)) {
      roomKeepEvent(link,data);
      roomNet.routes?.duplicateAction?.(link,msg,data);
    }
    return sent;
  }
  let text, packed;
  const keep=roomNet.control?.managed && msg.t==='authority' && Number.isSafeInteger(msg.wireSeq) &&
    roomKeepPlayerEvent(msg.packet);
  const shared = msg.to ? null : roomNet.routes?.share(msg);
  const send = link => {
    if (!link?.open || shared?.has(link.id)) return;
    if (link.compactEvents && msg.t === 'authority' && packed === undefined) packed = roomPackEvent(msg);
    const data=(link.compactEvents && packed) || (text ??= JSON.stringify(msg));
    if (roomLinkSend(link,data,fast) && keep) roomKeepEvent(link,data);
  };
  if (msg.to) send(roomNet.links.get(msg.to));
  else for (const link of roomNet.links.values()) send(link);
  return true;
}

function roomReady() {
  if (roomNet.control?.paused) return false;
  if (roomNet.role === 'host') return true;
  const link = roomNet.links.get(roomNet.hostId);
  return roomNet.role === 'player' && !!link && link.open;
}

/* ---------------- room lifecycle ---------------- */
function roomVersionMismatch() {
  // A code may have been reused between the directory refresh and admission.
  // End the pending connection without opening the retry banner or a toast.
  const code=roomNet.code, listed=!!roomNet.joinSource;
  try { sessionStorage.removeItem('blockcraft.activeRoom'); } catch (e) { /* optional storage */ }
  netDisconnect();
  BC.emit('roomVersionMismatch',{code,listed});
}

function roomFail(reason) {
  roomPathReset();
  if (roomNet.joinSource && roomNet.role === 'finding') {
    const code = roomNet.code;
    leaveOnline();
    BC.emit('roomListJoinFailed', { code, reason });
    toast(reason);
    return;
  }
  for (const link of [...roomNet.links.values()]) roomLinkClose(link);
  roomNet.role = 'failed';
  roomNet.failure = reason;
  netEmitStatus();
}

function roomRetry() {
  roomNet.control?.retry();
  const now = performance.now();
  if (roomNet.role === 'failed') roomNet.role = net.online ? 'reconnecting' : 'finding';
  roomNet.failure = '';
  roomNet.attempts = 0;
  roomNet.nextTryAt = 0;
  roomNet.dialAt = 0;
  const current = roomNet.links.get(roomNet.hostId);
  if (current && !current.open) roomLinkClose(current);
  roomNet.downAt = now;
  roomNet.deadline = now + ROOM_GIVE_UP_MS;
  roomNet.whoCount = roomNet.whoAt = roomNet.goneAt = 0;
  roomNet.hostLeft = false;
  roomNet.beaconAt = -Infinity;
  roomProbeBrokers();
}

// Wi-Fi <-> mobile handoff (or coming back online): don't wait for a stale ICE
// pair to time out. Keep the data channels, restart ICE on working links, and
// reset signaling backoff so the new network can carry candidates immediately.
function roomNetworkChanged() {
  if (!roomNet.role) return;
  const now = performance.now();
  if (now - (roomNet.switchAt || 0) < 600) return;
  roomNet.switchAt = now;
  roomNet.control?.begin('切换网络');
  roomNet.routes?.race();
  roomStunHealth.clear();
  roomNet.nextTryAt = 0;
  roomNet.whoAt = 0;
  roomNet.attempts = 0;
  roomNet.dialAt = 0;
  for (const b of roomNet.brokers) { b.fails = 0; b.connect(); }
  roomProbeBrokers();
  const role = roomNet.role;
  if (role === 'failed') { roomRetry(); return; }
  if (role === 'reconnecting' && roomNet.failure) {
    roomNet.failure = '';
    roomNet.downAt = now;
    roomNet.deadline = now + ROOM_GIVE_UP_MS;
  }
  for (const link of [...roomNet.links.values()]) {
    if (link.virtual) continue;
    if (!link.open) { roomLinkClose(link); continue; }
    if (role === 'host') {
      // Players always own the ICE-restart offer; a host offer would be
      // ignored by player links. Ask them to start the restart now; if this
      // hint cannot arrive, their own silence watchdog starts it shortly.
      if (link.open && link.pc.signalingState === 'stable') {
        try { link.dc.send(JSON.stringify({ t: 'roomNetChanged' })); } catch (e) { /* retry via player watchdog */ }
      }
    } else if (role === 'player' && link.id === roomNet.hostId) roomRepair(link);
  }
}

function roomNotify(text) {
  roomNet.notice = text;
  roomNet.noticeUntil = performance.now() + 2500;
}

// What the player should be told right now, or null when all is well.
function roomStatus() {
  const now = performance.now(), role = roomNet.role, tries = roomNet.attempts;
  if (!role) return null;
  if (roomNet.failure) return { tone: 'bad', title: roomNet.failure, detail: role === 'failed' ? '' : '仍在重试…', actions: true };
  if (roomNet.control?.managed && roomNet.control.paused) return {tone:'busy',title:'对局已暂停',detail:'正在确认网络中心…'};
  if (role==='restoring') return {tone:'busy',title:'正在恢复对局',detail:'正在核对云端进度和地图…'};
  if (navigator.onLine === false && role !== 'host' && !roomSignalReady()) return { tone: 'bad', title: '网络已断开', detail: '等待恢复联网…' };
  if (role === 'finding') {
    if (!roomNet.findAt) return { tone: 'busy', title: '正在连接', detail: '连接信令服务…' };
    if (!roomNet.hostId) return { tone: 'busy', title: '正在查找房间 ' + roomNet.code, detail: '' };
    if (roomPaths.plan) return { tone: 'busy', title: '正在比较直连线路', detail: '尝试其他玩家的设备' };
    const report = roomNet.lastDial;
    const detail = report?.answer ? (report.remote ? '正在测试直连' : '正在交换网络地址') : '等待主机回应';
    return { tone: 'busy', title: '正在连接主机', detail: detail + (tries > 1 ? ' · 第 ' + tries + ' 次' : '') };
  }
  if (role === 'reconnecting') {
    const secs = Math.round((now - roomNet.downAt) / 1000);
    if (roomNet.hostLeft || roomNet.whoCount >= ROOM_STANDBY_WHO_GONE) {
      return { tone: 'busy', title: '主机已离线', detail: '正在切换主机… ' + secs + '秒' };
    }
    return { tone: 'busy', title: '连接中断', detail: '正在重连… ' + secs + '秒' + (tries > 1 ? ' · 第 ' + tries + ' 次' : '') };
  }
  if (role === 'player' && !net.authorityReady) return { tone: 'busy', title: '正在同步对局', detail: '' };
  if (role === 'player') {
    const link = roomNet.links.get(roomNet.hostId), quiet = link ? now - link.rxAt : 0;
    if (link && link.repairAt) return { tone: 'busy', title: '网络已切换', detail: '正在恢复连接…' };
    if (quiet > ROOM_STALL_NOTICE_MS) return { tone: 'busy', title: '等待主机响应', detail: Math.round(quiet / 1000) + '秒' };
  }
  if (now < roomNet.noticeUntil) return { tone: 'good', title: roomNet.notice, detail: '' };
  if (role === 'host') {
    const open = [...roomNet.links.values()].some((l) => l.open);
    if (!open && roomNet.noSignalAt && now - roomNet.noSignalAt > ROOM_NO_BROKER_MS) {
      return { tone: 'bad', title: '好友暂无法加入', detail: '未连上信令服务，正在重试' };
    }
  }
  if (roomNet.badPingSince && now - roomNet.badPingSince > 4000) return { tone: 'bad', title: '网络延迟偏高', detail: '与主机连接不稳定' };
  return null;
}

function roomWatchQuality(now) {
  const ping = BC.api.net && BC.api.net.getPing ? BC.api.net.getPing() : NaN;
  const bad = roomNet.role === 'player' && Number.isFinite(ping) && ping > 200;
  if (!bad) roomNet.badPingSince = 0;
  else if (!roomNet.badPingSince) roomNet.badPingSince = now;
}

function roomTick() {
  const now = performance.now(), role = roomNet.role;
  if (!role) return;
  const managed=roomNet.control?.managed;
  if (managed) roomNet.control.tick(now);
  if (managed) roomNet.pump?.tune();
  if (role!==roomNet.role) return;
  if (managed && (roomNet.control.paused || role==='restoring')) return;
  // A warm standby host (or the only remaining human) does not wait for
  // WebRTC to declare the host link failed. Host pings arrive every second; a
  // few seconds of silence followed by unanswered "who hosts?" asks is enough
  // to take over.
  const resumed = now - roomNet.tickAt > 2000;
  if (!managed && role === 'player' && !resumed) {
    const active = roomNet.links.get(roomNet.hostId);
    if (active?.open && now - (active.rxAt || 0) > ROOM_STANDBY_HOST_LOSS_MS) {
      let fast = roomNet.standbyHost === net.id && roomStandbyReady();
      if (!fast) {
        fast = true;
        for (const id of net.authPlayers.keys()) {
          if (id !== net.id && id !== roomNet.hostId && !netIsBotId(id)) { fast = false; break; }
        }
      }
      if (fast) { roomLinkLost(active); return; }
    }
  }
  roomWatchQuality(now);
  if (roomSignalReady()) roomNet.noSignalAt = 0;
  else if (!roomNet.noSignalAt) roomNet.noSignalAt = now;
  for (const b of roomNet.brokers) {
    if (b.probeAt && now - b.probeAt > ROOM_BROKER_PROBE_MS) { b.probeAt = 0; try { b.ws.close(); } catch (e) { /* closed */ } }
  }
  if (role === 'failed') return;
  // Ask who hosts while there is no working link. A disconnected player asks
  // at once instead of waiting out another beacon interval; every live host
  // answers immediately and resets whoCount.
  const looking = role === 'finding' ? !roomNet.hostId :
    role === 'reconnecting' && !roomNet.hostLeft && now - roomNet.downAt >= 250;
  if (!managed && looking && roomSignalReady() && now - roomNet.whoAt >= ROOM_WHO_MS) {
    roomNet.whoAt = now;
    roomNet.whoCount++;
    roomSignal({ k: 'who' });
  }
  // The local coordinator may still be reachable without internet access.
  if (navigator.onLine === false && role !== 'host' && !roomSignalReady()) {
    roomNet.downAt = now;
    roomNet.deadline = now + ROOM_GIVE_UP_MS;
    return;
  }
  if (now - roomNet.tickAt > 2000) for (const link of roomNet.links.values()) link.rxAt = now;
  roomNet.tickAt = now;
  roomStandbyTick(now);
  roomPathTick(now);
  BC.api.voiceNet?.tick(now);
  // Stagger browser statistics calls, even with 31 other players.
  let oldest = null;
  for (const link of roomNet.links.values()) {
    if (link.open && now - (link.statsAt || 0) > 5000 &&
        (!oldest || (link.statsAt || 0) < (oldest.statsAt || 0))) oldest = link;
  }
  if (oldest) roomReadRoute(oldest, true);
  for (const link of [...roomNet.links.values()]) {
    if (link.virtual) continue;
    if (link.pending.length) roomDrainLink(link);
    const state = link.pc.connectionState || link.pc.iceConnectionState;
    const quiet = now - link.rxAt, trouble = state !== 'connected' && state !== 'completed';
    // A seamless network change can finish without a connectionstatechange.
    if (link.repairAt && link.open && !trouble && link.remoteReady &&
        link.pc.signalingState === 'stable' && link.rxAt > link.repairAt) {
      link.repairAt = 0;
      roomReadRoute(link);
    }
    if (link.open && role !== 'host' && !link.repairAt && roomSignalReady() &&
        quiet > (trouble ? ROOM_REPAIR_MS : ROOM_SILENCE_MS)) roomRepair(link);
    // The host gives a repair time to arrive before writing a link off.
    const limit = role === 'host' ? ROOM_SILENCE_MS + ROOM_REPAIR_WAIT_MS : ROOM_SILENCE_MS;
    const repairing = link.repairAt && now - link.repairAt < ROOM_REPAIR_WAIT_MS;
    if (link.open && (quiet > ROOM_STALL_MS || (quiet > limit && trouble && !repairing))) roomLinkLost(link);
    else if (!link.open) {
      const age = now - link.startedAt;
      if (role !== 'host' && link.remoteReady && !link.restarted && age > 5200 && state !== 'connected') {
        link.restarted = true;
        roomRepair(link);
      } else if (age > (state === 'connected' ? ROOM_LINK_SLOW_MS : ROOM_LINK_TIMEOUT_MS)) {
        roomLinkClose(link);
      }
    }
  }
  if (managed) return;
  if (role === 'finding') {
    if (roomNet.hostId && !roomNet.links.size && now - roomNet.beaconAt > ROOM_BEACON_MS * 3) {
      roomNet.hostId = '';            // that host went away before we linked
      roomNet.findAt = now;
    }
    if (!roomNet.hostId && roomNet.whoCount >= 3 && !roomNet.joinSource) roomEnsureBrokers(roomNet.session);
    const allAsked = roomNet.brokers.every((b) => b.ready) || now - roomNet.findAt > ROOM_EMPTY_WAIT_MS;
    if (!roomNet.hostId && roomNet.whoCount >= ROOM_WHO_EMPTY && allAsked) {
      if (roomNet.joinSource) roomFail('房间 ' + roomNet.code + ' 已结束或房主暂时离线');
      else { roomBecomeHost(); roomNotify('房间为空，已自动成为房主'); }
      return;
    }
    if (now > roomNet.deadline && !roomNet.failure) roomNet.failure = roomNet.lastDial?.answer
      ? '未找到可用直连线路，请打开联机诊断' : roomNet.findAt ? '房间主机未回应' : '无法连接信令服务';
  } else if (role === 'reconnecting') {
    const priority = id => net.successors.includes(id) ? net.successors.indexOf(id) : NET_MAX_PEERS;
    const ids = [...net.authPlayers.keys()].filter(id => id !== roomNet.lastHostId && !netIsBotId(id))
      .sort((a, b) => Number(netIsQueued(a)) - Number(netIsQueued(b)) ||
        (netIsQueued(a) ? net.joinQueue.indexOf(a) - net.joinQueue.indexOf(b) : priority(a) - priority(b) || a.localeCompare(b)));
    const standby = roomStandbyReady();
    const alone = !ids.some(id => id !== net.id);
    const threshold = (standby || alone) ? ROOM_STANDBY_WHO_GONE : ROOM_WHO_GONE;
    const recentBeacon = roomNet.hostId && now - roomNet.beaconAt < ROOM_BEACON_MS * 2;
    const gone = roomNet.hostLeft || roomNet.whoCount >= threshold;
    if (recentBeacon && !gone) {
      if (!roomNet.links.size) roomTryConnect(roomNet.hostId);
      if (now > roomNet.deadline && !roomNet.failure) roomNet.failure = '无法重连至主机';
      return;
    }
    if (!gone) roomNet.goneAt = 0;
    else if (!roomNet.goneAt) roomNet.goneAt = now;
    // Only with a working broker, and after long enough on it to have heard a
    // beacon. A warm standby candidate takes over first; the remaining rank
    // order stays as the fallback and is capped so large rooms cannot wait
    // past the retry deadline.
    const rank = ids.indexOf(net.id), heard = roomSignalReady() &&
      (roomNet.hostLeft || now - roomNet.signalUpAt > ROOM_BEACON_MS * 2);
    const steps = Math.min(rank < 0 ? ids.length : rank, ROOM_TAKEOVER_MAX_STEPS);
    if (gone && heard && (standby || alone || now - roomNet.goneAt >= steps * ROOM_TAKEOVER_STEP_MS)) roomBecomeHost();
    else if (now > roomNet.deadline && !roomNet.failure) roomNet.failure = '与房间的连接已断开';
  } else if (role === 'player' && !roomNet.links.has(roomNet.hostId)) {
    roomNet.role = 'reconnecting';
    roomNet.downAt = now;
    roomNet.lastHostId = roomNet.hostId;
  }
}

function roomStart(code, create, source) {
  roomStop();
  roomNet.code = code;
  roomNet.joinSource = source || '';
  roomNet.lastPublicAt = -Infinity;
  roomNet.session++;
  roomNet.attempts = 0;
  roomNet.findAt = 0;
  roomNet.hostId = '';
  roomNet.dialAt = 0;
  roomNet.lastDial = null;
  roomNet.role = 'finding';
  roomNet.failure = '';
  roomNet.nextTryAt = 0;
  roomNet.noticeUntil = 0;
  roomNet.signalUpAt = roomNet.noSignalAt = roomNet.badPingSince = 0;
  roomNet.signalTag = mqttNewEpoch();
  roomSignalSerial = 0;
  roomNet.hostLeft = false;
  roomNet.whoCount = roomNet.whoAt = roomNet.goneAt = 0;
  roomNet.deadline = performance.now() + ROOM_NO_BROKER_MS;
  roomNet.seen.clear();
  // On slow networks give self-hosted signaling a 1.8 s head start before dialing
  // the fallback MQTT broker, saving a second TLS handshake when the coordinator connects.
  const sigUrl = roomResolveSignalUrl();
  roomNet.control?.start(sigUrl,create,source);
  if (sigUrl) roomDirectSignalOpen(sigUrl, roomNet.session);
  const startBrokers = () => {
    if (session !== roomNet.session) return;
    if (source !== 'broker' && sigUrl && roomNet.brokers.some((b) => b.kind === 'ws-sig' && b.ready)) return;
    roomEnsureBrokers(session);
  };
  const session = roomNet.session;
  if (sigUrl && source !== 'broker') roomNet.fallbackTimer = setTimeout(startBrokers, 1800);
  else startBrokers();
  roomNet.timer = setInterval(roomTick, 500);
  if (create && !roomNet.control?.managed) roomBecomeHost();
}

function roomStop() {
  roomNet.pump?.stop();
  roomNet.control?.stop();
  BC.api.voiceNet?.stop();
  if (roomNet.quality?.count) roomNet.lastQuality = roomNet.quality;
  roomNet.quality = null;
  roomNet.badPingSince = 0;
  roomNet.session++;
  clearInterval(roomNet.timer);
  clearTimeout(roomNet.fallbackTimer);
  roomNet.fallbackTimer = 0;
  roomStopBeacon();
  roomPathReset();
  roomStandbyClear();
  for (const link of [...roomNet.reserve.values()]) roomLinkClose(link);
  for (const link of [...roomNet.links.values()]) roomLinkClose(link);
  roomNet.early.clear();
  roomNet.retired.clear();
  roomNet.lastDial = null;
  for (const b of roomNet.brokers) { b.ready = false; clearInterval(b.ping); clearTimeout(b.retry); try { b.ws.close(); } catch (e) { /* closed */ } }
  roomNet.brokers.length = 0;
  roomNet.role = '';
  roomNet.joinSource = '';
  roomNet.hostId = '';
}

function roomRouteName() {
  if (roomNet.role === 'host') {
    for (const link of roomNet.links.values()) if (link.open) return 'direct';
    return '';
  }
  const link = roomNet.links.get(roomNet.hostId);
  return link?.open ? link.via || 'direct' : '';
}

// Back online: don't wait out the backoff, and restart ICE on links that were
// opened on the old network.
window.addEventListener('online', () => roomNetworkChanged());
// Chrome/Android reports a Wi-Fi <-> cellular handoff even without going offline.
// Ignore normal effective-type fluctuations; only a real interface type change
// restarts ICE.
const roomConnection = typeof navigator !== 'undefined' ? navigator.connection : null;
let roomConnectionType = roomConnection?.type || '';
if (roomConnection?.addEventListener) {
  roomConnection.addEventListener('change', () => {
    const next = roomConnection.type || '';
    if (!next || next === roomConnectionType) return;
    roomConnectionType = next;
    roomNetworkChanged();
  });
}

// Returning to the tab (phones suspend pages): act now instead of on the next timer.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { roomNet.control?.prepareExit(); return; }
  if (!roomNet.role) return;
  const now = performance.now();
  roomNet.nextTryAt = 0;
  roomNet.whoAt = 0;
  for (const b of roomNet.brokers) b.connect();
  roomProbeBrokers();
  if (roomNet.role === 'player') {
    const link = roomNet.links.get(roomNet.hostId);
    if (link?.open) {
      const quiet = now - (link.rxAt || 0);
      if (quiet > ROOM_STALL_MS) roomLinkLost(link);
      else if (quiet > ROOM_SILENCE_MS && !link.repairAt) roomRepair(link);
    }
  } else if (roomNet.role === 'reconnecting' && roomNet.failure) {
    roomNet.failure = '';
    roomNet.downAt = now;
    roomNet.deadline = now + ROOM_GIVE_UP_MS;
  }
});

BC.api.rtc = {
  get route() { return roomRouteName(); },
  get links() { return [...roomNet.links.values()].filter((l) => l.open).length; },
  get role() { return roomNet.role; },
  get standbyLinks() { return roomNet.standby.size; },
  peerStats() {
    return [...roomNet.links.values()].map(l => ({ id: l.id, route: l.route || 'unknown', pending: l.pending.length,
      rttMs: l.rtt === undefined ? null : Math.round(l.rtt), iceRttMs: l.iceRtt ?? null,
      localPair: !!l.localPair, jitterMs: Math.round(l.jitter || 0),
      queuedBytes: l.pendingBytes + (l.dc?.bufferedAmount || 0), skippedFast: l.skipped || 0,
      pacedFrames: l.paced || 0, pressure: l.pace || 0, uploadBps: l.uploadBps || null,
      loss: l.loss ?? null, ...roomNet.stream?.summary(l) }));
  }
};
