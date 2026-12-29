/* Voice signalling stays on the established, ordered room links. Speech uses
   separate, unordered channels: a late audio packet never blocks a game input.
   The centre only forwards to the explicit subset without a working direct path. */
'use strict';
(function () {
  const CHANNEL = 42, HEADER = 13, MAX_PAYLOAD = 400;
  const people = new Map(), bySlot = new Map(), direct = new Map();
  let epoch = '', tag = 0, centre = '', serial = 0, outgoing = 0;
  let guestLink, lastHello = '', helloAt = 0, lastList = '', lastTry = 0;
  const host = () => roomNet.role === 'host' && net.id === net.hostId;
  const human = id => netValidId(id) && !netIsBotId(id) && net.authPlayers.has(id);
  const joined = () => net.mode === 'mqtt' && net.authorityReady && net.online && !!net.epoch &&
    human(net.id) && (host() || (roomNet.role === 'player' && roomNet.links.get(net.hostId)?.open));
  const online = () => joined() && centre === net.hostId && epoch === session();
  const session = () => [roomNet.session, net.epoch, net.generation, net.hostId, net.hostTerm].join(':');
  const capabilities = () => (BC.api.voice.listening ? 1 : 0) | (BC.api.voice.opus ? 2 : 0);

  function allows(from, to, team) {
    if (from === to || !human(from) || !human(to) || !(people.get(to)?.caps & 1)) return false;
    if (!team) return true;
    const side = netTeamFor(from);
    return !!side && !netIsQueued(from) && !netIsQueued(to) && side === netTeamFor(to);
  }

  // Never enter the game's reliable retry queue. Membership and offers are
  // retried independently; an unavailable route is allowed to drop speech.
  function signal(id, fields) {
    const link = roomNet.links.get(id);
    if (link?.open && link.virtual) return roomLinkSend(link,JSON.stringify({t:'voice',tag,...fields}),false);
    if (!link?.open || link.virtual || link.pending.length || link.dc.bufferedAmount > 16384) return false;
    try {
      link.dc.send(JSON.stringify({ t: 'voice', tag, ...fields }));
      return true;
    } catch { return false; }
  }
  function send(dc, data) {
    if (dc?.readyState !== 'open' || dc.bufferedAmount > 1600) return;
    try { dc.send(data); } catch { /* link changed */ }
  }
  function lane(link) {
    if (!link?.open || link.virtual || link.pending.length || link.dc.bufferedAmount > 8192 ||
        link.fast?.bufferedAmount > 4096 || link.repairAt) return null;
    return link.voice?.dc;
  }

  function channel(pc, id, edge) {
    // The negotiated stream is separate from 'game' and 'fast'. It can be
    // added to an existing SCTP connection without renegotiating the match.
    const dc = pc.createDataChannel('voice', { negotiated: true, id: CHANNEL, ordered: false, maxRetransmits: 0 });
    dc.binaryType = 'arraybuffer';
    dc.onmessage = e => {
      if (edge() && online() && e.data instanceof ArrayBuffer) receive(id, e.data);
    };
    return dc;
  }

  function connectHub(link) {
    if (link.virtual) {
      // Keep the member list and direct voice negotiation alive even when
      // the player's game packets need a relay. Never stream audio over WSS.
      return link.voice ||= {slot:++serial,caps:0};
    }
    if (link.voice?.dc && link.voice.dc.readyState !== 'closed') return link.voice;
    try {
      const dc = channel(link.pc, link.id, () => roomNet.links.get(link.id) === link && link.voice?.dc === dc);
      return link.voice = { dc, slot: ++serial, caps: 0 };
    } catch { return null; }
  }

  function retire(id) {
    const peer = direct.get(id);
    if (!peer) return;
    direct.delete(id);
    clearTimeout(peer.timer);
    peer.pc?.close();
  }

  function stop() {
    if (epoch) BC.api.voice?.reset();
    for (const id of direct.keys()) retire(id);
    for (const link of roomNet.links.values()) {
      link.voice?.dc?.close();
      delete link.voice;
      delete link.voiceRate;
    }
    people.clear();
    bySlot.clear();
    epoch = centre = lastHello = lastList = '';
    guestLink = null;
    serial = outgoing = tag = 0;
    lastTry = helloAt = -Infinity;
  }

  function install(rows) {
    const fresh = new Map(), slots = new Map();
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 3) return;
      const [id, slot, caps] = row;
      if (!netValidId(id) || netIsBotId(id) || fresh.has(id) || slots.has(slot) ||
          !Number.isInteger(slot) || slot < 0 || slot > 65535 || !Number.isInteger(caps) || caps < 0 || caps > 3) return;
      const old = people.get(id);
      const record = old?.slot === slot ? old : { id, slot, last: -1, rateAt: 0, count: 0 };
      record.caps = caps;
      fresh.set(id, record);
      slots.set(slot, record);
    }
    if (!fresh.has(net.id) || !fresh.has(centre)) return;
    for (const [id, p] of people) if (fresh.get(id) !== p) {
      retire(id);
      BC.api.voice.drop(id);
    }
    people.clear();
    bySlot.clear();
    fresh.forEach(p => { people.set(p.id, p); bySlot.set(p.slot, p); });
    BC.api.voice.refresh();
  }

  function publish() {
    const rows = [[net.id, 0, capabilities()]];
    for (const [id, link] of roomNet.links) {
      if (link.open && link.voice && human(id)) rows.push([id, link.voice.slot, link.voice.caps]);
    }
    const signature = JSON.stringify(rows);
    if (signature === lastList) return;
    lastList = signature;
    install(rows);
    for (const [id] of rows) {
      if (id !== net.id && !signal(id, { op: 'members', rows })) lastList = '';
    }
  }

  function tick(now = performance.now()) {
    if (!BC.api.voice || !joined()) {
      if (epoch) stop();
      BC.api.voice?.refresh();
      return;
    }
    const next = session(), link = roomNet.links.get(net.hostId);
    if (epoch !== next || (!host() && guestLink !== link)) {
      stop();
      epoch = next;
      centre = net.hostId;
      guestLink = link;
      // Session numbers are local; only on-wire identities enter this tag.
      tag = BC.hashSeed([net.epoch, net.generation, net.hostId, net.hostTerm].join(':'));
    }
    if (host()) publish();
    else {
      const caps = capabilities();
      if (lastHello !== caps || ((!people.size || link.voice?.dc?.readyState === 'closed') && now - helloAt >= 3500)) {
        if (signal(centre, { op: 'hello', caps })) { lastHello = caps; helloAt = now; }
      }
    }
    for (const [id, p] of direct) {
      if (now - p.used > 30000 || !human(id)) retire(id);
      else if (p.pc && (p.pc.connectionState === 'failed' || p.dc.readyState === 'closed' ||
          (p.dc.readyState !== 'open' && now - p.at > 7500))) fail(p);
    }
    BC.api.voice.refresh();
  }

  function fail(peer) {
    if (direct.get(peer.id) !== peer) return;
    retire(peer.id);
    // A failed NAT pair backs off; game links and other calls are untouched.
    direct.set(peer.id, { id: peer.id, at: performance.now(), used: performance.now() });
  }

  function request(id) {
    const now = performance.now(), old = direct.get(id);
    if (old) {
      old.used = now;
      if (old.pc || now - old.at < 20000) return old;
    }
    // Stagger the first offers in a large room instead of starting 30 ICE
    // searches in the same frame. The existing centre covers missing paths.
    if (now - lastTry < 120) return;
    lastTry = now;
    if (net.id < id) return dial(id);
    signal(centre, { op: 'want', to: id });
    direct.set(id, { id, used: now, at: now - 15000 });
  }

  function warm(team) {
    if (!online() || host()) return;
    for (const p of people.values()) {
      if (p.id !== centre && allows(net.id, p.id, team)) request(p.id);
    }
  }

  function dial(id, offer) {
    retire(id);
    const pc = roomNewPeer(1), now = performance.now();
    const peer = { id, at: now, used: now, call: offer?.call || mqttNewEpoch(), pc,
      incoming: [], outgoing: [], remote: false, sent: false };
    direct.set(id, peer);
    if (!pc) { fail(peer); return; }
    const current = () => direct.get(id) === peer;
    const tell = fields => current() && signal(centre, { to: id, call: peer.call, ...fields });
    function flush() {
      peer.timer = 0;
      if (peer.sent && peer.outgoing.length) tell({ op: 'ice', list: peer.outgoing.splice(0, 16) });
    }
    try {
      peer.dc = channel(pc, id, current);
      pc.onicecandidate = e => {
        if (!current() || !e.candidate || e.candidate.type === 'relay' || peer.outgoing.length >= 16) return;
        peer.outgoing.push(e.candidate.toJSON());
        if (peer.sent && !peer.timer) peer.timer = setTimeout(flush, 45);
      };
      (async () => {
        if (offer) await accept(peer, offer);
        if (!current()) return;
        await pc.setLocalDescription(offer ? await pc.createAnswer() : await pc.createOffer());
        if (!tell({ op: pc.localDescription.type, sdp: pc.localDescription.sdp })) { fail(peer); return; }
        peer.sent = true;
        flush();
      })().catch(() => fail(peer));
    } catch { fail(peer); }
    return peer;
  }

  function add(peer, candidate) {
    if (!candidate || typeof candidate.candidate !== 'string' || candidate.candidate.length > 1024 ||
        !/\btyp (host|srflx|prflx)\b/.test(candidate.candidate)) return;
    if (peer.remote) peer.pc.addIceCandidate(candidate).catch(() => {});
    else if (peer.incoming.length < 32) peer.incoming.push(candidate);
  }
  async function accept(peer, msg) {
    await peer.pc.setRemoteDescription({ type: msg.op, sdp: msg.sdp });
    peer.remote = true;
    for (const candidate of peer.incoming.splice(0)) add(peer, candidate);
  }

  function control(from, msg, bytes) {
    if (!online() || msg.tag !== tag || bytes > 16000) return;
    const link = roomNet.links.get(from);
    if (!link?.open || !human(from)) return;
    if (host()) {
      const now = performance.now();
      if (!link.voiceRate || now - link.voiceRate.at > 1000) link.voiceRate = { at: now, count: 0 };
      if (++link.voiceRate.count > 64) return;
      if (msg.op === 'hello') {
        if (!Number.isInteger(msg.caps) || msg.caps < 0 || msg.caps > 3) return;
        const member = connectHub(link);
        if (!member) return;
        member.caps = msg.caps;
        lastList = '';
        publish();
        return;
      }
      if (msg.to !== centre && msg.to !== from && people.has(from) && people.has(msg.to) && human(msg.to) &&
          ['want', 'offer', 'answer', 'ice'].includes(msg.op)) {
        signal(msg.to, { op: msg.op, from, call: msg.call, sdp: msg.sdp, list: msg.list });
      }
      return;
    }
    if (from !== centre) return;
    if (msg.op === 'members') {
      if (Array.isArray(msg.rows) && msg.rows.length <= NET_MAX_PEERS && connectHub(link)) install(msg.rows);
      return;
    }
    const id = msg.from;
    if (id === centre || id === net.id || !people.has(id) || !human(id)) return;
    const peer = direct.get(id);
    if (msg.op === 'want' && net.id < id) {
      if (!peer || performance.now() - peer.at > 3500) dial(id);
      return;
    }
    if (!netToken(msg.call)) return;
    const description = typeof msg.sdp === 'string' && msg.sdp.length < 9000 && !/^m=(?:audio|video)/m.test(msg.sdp);
    if (msg.op === 'offer' && id < net.id && description) {
      if (!peer?.pc || performance.now() - peer.at > 2500) dial(id, msg);
    } else if (peer?.pc && msg.call === peer.call) {
      if (msg.op === 'answer' && description && peer.pc.signalingState === 'have-local-offer') {
        accept(peer, msg).catch(() => fail(peer));
      } else if (msg.op === 'ice' && Array.isArray(msg.list)) {
        for (const c of msg.list.slice(0, 16)) add(peer, c);
      }
    }
  }

  // Network byte order: session tag, speaker slot, sequence, team flag, codec,
  // target count, optional list of uint16 slots, then one 20 ms speech frame.
  function transmit(payload, opus, team) {
    const me = people.get(net.id);
    if (!online() || !me || payload.length > MAX_PAYLOAD) return;
    const via = [], routes = [];
    for (const p of people.values()) {
      if (!allows(net.id, p.id, team) || (opus && !(p.caps & 2))) continue;
      if (host()) routes.push(lane(roomNet.links.get(p.id)));
      else {
        const peer = p.id !== centre && request(p.id);
        if (peer?.dc?.readyState === 'open' && peer.pc.iceConnectionState !== 'disconnected' &&
            peer.pc.iceConnectionState !== 'failed') routes.push(peer.dc);
        else via.push(p.slot);
      }
    }
    if (!routes.length && !via.length) return;
    const seq = ++outgoing;
    function pack(slots) {
      const data = new ArrayBuffer(HEADER + 2 * slots.length + payload.length), v = new DataView(data);
      v.setUint32(0, tag); v.setUint16(4, me.slot); v.setUint32(6, seq);
      v.setUint8(10, +team); v.setUint8(11, +opus); v.setUint8(12, slots.length);
      slots.forEach((slot, i) => v.setUint16(HEADER + 2 * i, slot));
      new Uint8Array(data, HEADER + 2 * slots.length).set(payload);
      return data;
    }
    if (routes.length) {
      const frame = pack([]);
      for (const dc of routes) send(dc, frame);
    }
    if (via.length) send(lane(guestLink), pack(via));
  }

  function receive(from, data) {
    if (data.byteLength < HEADER + 1 || data.byteLength > HEADER + NET_MAX_PEERS * 2 + MAX_PAYLOAD) return;
    const v = new DataView(data), p = bySlot.get(v.getUint16(4)), seq = v.getUint32(6);
    const team = v.getUint8(10), opus = v.getUint8(11), n = v.getUint8(12), start = HEADER + n * 2;
    if (v.getUint32(0) !== tag || !p || p.id === net.id || !human(p.id) || team > 1 || opus > 1 ||
        seq <= p.last || n >= NET_MAX_PEERS || start >= data.byteLength || data.byteLength - start > MAX_PAYLOAD ||
        (!opus && data.byteLength - start !== 160)) return;
    const now = performance.now();
    if (host() || from !== centre) {
      if (p.id !== from || (!host() && n)) return;
      const peer = direct.get(from);
      if (peer) peer.used = now;
    }
    if (now - p.rateAt > 1000) { p.rateAt = now; p.count = 0; }
    if (++p.count > 70) return;
    p.last = seq;
    if (n) {
      const targets = new Set();
      for (let i = 0; i < n; i++) {
        const id = bySlot.get(v.getUint16(HEADER + 2 * i))?.id;
        if (id && allows(p.id, id, team)) targets.add(id);
      }
      if (host()) {
        for (const id of targets) if (id !== net.id) send(lane(roomNet.links.get(id)), data);
      }
      if (!targets.has(net.id)) return;
    }
    if (!allows(p.id, net.id, team) || !BC.api.voice.listening) return;
    BC.api.voice.play(p.id, new Uint8Array(data, start), !!opus, seq, !!team);
  }

  BC.api.voiceNet = {
    tick, control, stop, warm, transmit,
    get ready() { return online() && people.has(net.id); },
    canHear(id, team) { return online() && allows(id, net.id, team); },
    useOpus(team) {
      for (const p of people.values()) if (!(p.caps & 2) && allows(net.id, p.id, team)) return false;
      return true;
    }
  };
  BC.on('netStatus', () => tick());
})();
