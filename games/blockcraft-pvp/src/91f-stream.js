/* Per-recipient scheduling. A receiver reports transport sequence numbers,
   not the global world frame counter (which includes intentionally skipped frames). */
'use strict';

function roomStreamPolicy(clock, config) {
  let samples = new WeakMap();
  const recent = [], work = [];
  let lastTune = -Infinity, rate = 30, delay = 39, ackMs = null;
  const append = (a, value, limit = 60) => {
    if (Number.isFinite(value)) a.push(value);
    if (a.length > limit) a.shift();
  };
  const p95 = a => a.length ? a.slice().sort((x,y)=>x-y)[Math.ceil(a.length*.95)-1] : null;
  function info(link) {
    if (!samples.has(link)) samples.set(link, { rtt: [], inputs: new Map(), sent: new Map(),
      received: new Set(), serial: 0, top: 0, report: 0, hz: 30, first: clock(),
      bytes: 0, second: clock(), count: 0, fps: 0, lossAt: -Infinity, clean: 0, pressure: 0,
      stable: 0, delivered: 0, ages: [], late: 0, reportTop: 0 });
    return samples.get(link);
  }
  function reset() {
    samples=new WeakMap();
    recent.length = work.length = 0;
    lastTune = -Infinity; rate = 30; delay = 39; ackMs = null;
  }
  function input(link, cmd, now) {
    if (!link || !cmd) return;
    const q = info(link), key = cmd.seq;
    if (!q.inputs.has(key)) q.inputs.set(key, now);
    if (q.inputs.size > 128) q.inputs.delete(q.inputs.keys().next().value);
  }
  function confirm(link, seq, now) {
    if (!link) return;
    const q = info(link);
    if (q.inputs.has(seq)) {
      ackMs = Math.round(now - q.inputs.get(seq));
      append(recent, ackMs);
    }
    for (const key of q.inputs.keys()) {
      if (key > seq) break;
      q.inputs.delete(key);
    }
  }
  function count(q, now) {
    q.count++;
    if (now - q.second >= 1000) {
      q.fps = Math.round(q.count * 1000 / (now - q.second));
      q.bps = Math.round(q.bytes * 8000 / (now - q.second));
      q.count = q.bytes = 0; q.second = now;
    }
  }
  function pack(link, data) {
    const q = info(link), bytes = new Uint8Array(5 + data.byteLength);
    bytes[0] = 6;
    new DataView(bytes.buffer).setUint32(1, ++q.serial);
    bytes.set(new Uint8Array(data),5);
    return bytes.buffer;
  }
  function sent(link, buf, now) {
    const q = info(link);
    q.sent.set(new DataView(buf).getUint32(1), now);
    if (q.sent.size > 256) q.sent.delete(q.sent.keys().next().value);
    q.bytes += buf.byteLength; count(q, now);
  }
  function receive(link, buf, now) {
    const q = info(link), n = new DataView(buf).getUint32(1);
    if (n <= q.top-192 || q.received.has(n)) return false;
    q.received.add(n); q.top = Math.max(q.top,n);
    for (const id of q.received) if (id <= q.top-192) q.received.delete(id);
    q.bytes += buf.byteLength; count(q,now);
    return true;
  }
  function feedback(link, now) {
    if (!link?.open) return;
    const q = info(link);
    if (!q.top || now-q.report < 245 || q.reported === q.top) return;
    const bits = [0,0,0,0,0,0];
    for (const id of q.received) {
      const d = q.top-id; bits[d >> 5] |= 1 << (d&31);
    }
    if (roomLinkSend(link, JSON.stringify({t:'delivery',top:q.top,bits}),true)) {
      q.reported = q.top; q.report = now;
    }
  }
  function report(link, msg, now) {
    if (!link) return;
    const q = info(link);
    if (!Number.isSafeInteger(msg.top) || msg.top <= q.reportTop || !q.sent.has(msg.top) ||
        !Array.isArray(msg.bits) || msg.bits.length!==6 || !msg.bits.every(Number.isInteger)) return;
    q.reportTop=msg.top;
    link.deliveryAt=now;
    // Check the newest acknowledged movement packet, not a single ping.
    // Use this route's own recent floor so a steady long path isn't penalized.
    const ageMs=now-q.sent.get(msg.top);
    if (now-q.lossAt>3000) { q.ages.length=0; q.late=q.delivered=0; }
    append(q.ages,ageMs,32);
    q.late=ageMs>Math.max(180,Math.min(...q.ages)+120)?q.late+1:0;
    q.outcomes ||= [];
    for (const [n, at] of q.sent) {
      const age = msg.top-n;
      if (age < 3 || now-at < 80) break;
      q.sent.delete(n);
      if (age < 192) {
        const lost=msg.bits[age>>5] & (1<<(age&31)) ? 0 : 1;
        append(q.outcomes,lost,128);
        q.delivered=lost?0:q.delivered+1;
      }
    }
    if (q.outcomes.length < 8) return;
    const loss = q.outcomes.reduce((a,b)=>a+b,0) / q.outcomes.length;
    link.sustainedLoss = loss > .08 && link.loss > .08 && q.delivered<32;
    link.loss = loss; q.lossAt = link.lossAt = now;
    return loss;
  }
  function tune(links, now, frame, queued) {
    if (now - lastTune < 990) return;
    lastTune = now;
    const rows = [...links].filter(l=>l.open), healthy = [], on = config().adaptive !== false;
    const cost = Math.max(0, frame || 0), payload = 8*(26+32*Math.max(1,net.authPlayers.size-net.joinQueue.length));
    const independent=typeof roomNet!=='undefined' && roomNet.pump?.rate && cost<=35 &&
      work.length>=60 && p95(work)<4;
    // Multiple WebRTC estimates can describe the very same uplink.
    const capacity = Math.max(0,...rows.map(l=>l.uploadBps || 0));
    let used = 0;
    for (const link of rows) {
      const q = info(link), backlog = (link.pendingBytes||0)+(link.dc?.bufferedAmount||0)+(link.fast?.bufferedAmount||0);
      const fresh = now-q.lossAt < 3000, loss = fresh ? link.loss || 0 : 0;
      const delayed=fresh && q.late>=3;
      const clearTail=q.delivered>=32;
      q.pressure = backlog > 16000 || (loss>.03 && !clearTail) || delayed ? q.pressure+1 : 0;
      const bad = backlog > 64000 || link.sustainedLoss && fresh || cost>42;
      // Recover 15 -> 20 -> 30 on fresh delivery evidence. A previous RTT
      // spike must not hold a recovered link to the stricter 60 Hz criteria.
      const stable = fresh && q.lossAt!==q.checked && !bad && !delayed && backlog<4096 &&
        (loss<.02 || clearTail) && cost>0 && cost<=35;
      q.checked=q.lossAt;
      q.stable=stable?q.stable+1:0;
      const clean = stable && loss<.01 && (link.jitter||0)<15 && (cost<22.5 || independent);
      q.clean = clean ? q.clean+1 : 0;
      if (queued(link.id)) q.hz = 5;
      else if (!on) q.hz = 30;
      else if (bad) q.hz = 15;
      else if (q.pressure>=2) q.hz = q.hz>=30 ? 20 : 15;
      else if (cost>35) q.hz = 20;
      else if (delayed && q.hz>30) q.hz=30;
      else if (q.hz<15 || (q.hz>=30 && (!independent && cost>=24 || !fresh))) q.hz = 30;
      else if (q.hz<30 && q.stable>=3) { q.hz = q.hz===15 ? 20 : 30; q.stable=q.clean=0; }
      if (on && q.hz>=30 && (q.clean>=5 || q.hz===60 && fresh && !q.pressure && (cost<24 || independent))) {
        healthy.push(q); q.hz=30;
      } else if (q.hz===60) q.hz=30;
      used += payload*q.hz;
    }
    // Reserve a minimum residence time; a constrained host then shares fast
    // slots with qualified peers instead of permanently favoring early joins.
    const rank=q=>q.high && now-q.promoted<15000 ? -Infinity : q.waiting || now;
    healthy.sort((a,b)=>rank(a)-rank(b) || a.first-b.first);
    let trials = 0;
    for (const q of healthy) {
      // With no estimate, try only one new recipient per second and watch backlog.
      if (capacity ? used+payload*30<=capacity*.7 : q.high || trials++===0 && !rows.some(l=>info(l).pressure)) {
        q.hz=60; used+=payload*30;
      }
    }
    for (const l of rows) {
      const q=info(l);
      if (q.hz===60 && !q.high) q.promoted=now;
      q.waiting=q.hz===30 && q.clean>=5 ? q.waiting||now : 0;
      q.high=q.hz===60;
      if (l.targetHz!==q.hz) {
        l.frameCredit=0;
        l.targetHz=q.hz;
        roomLinkSend(l, JSON.stringify({t:'pace',hz:q.hz}),false);
      }
    }
    rate = rows.some(l=>l.targetHz===60) ? 60 : 30;
  }
  function summary(link) {
    if (!link) return {};
    const q = info(link);
    return {hz:q.fps, target:link.targetHz||30, p95:p95(q.rtt), bps:q.bps||0,
      ack:ackMs, ackP95:p95(recent), buffer:Math.round(delay), workP95:p95(work)};
  }
  return {reset,input,confirm,pack,sent,receive,feedback,report,tune,summary,
    rttP95:link=>p95(info(link).rtt),
    sample:(l,v)=>append(info(l).rtt,v), work:v=>append(work,v,120),
    get interval(){return rate===60 ? 1000/60 : 33;},
    hold:(spacing,jitter,link,dt=1/60)=>{
      const next = Math.min(120,Math.max(link?.targetHz===60?1000/60:33,spacing)+6+jitter*1.4);
      // Drain by elapsed time, not render count. Cap a single catch-up step
      // after tab suspension; playback remains monotonic in roomChooseView.
      delay = next>delay ? next : Math.max(next,delay-36*Math.min(.05,Math.max(0,dt)));
      return delay;
    }};
}
roomNet.stream = roomStreamPolicy(()=>performance.now(),roomConfig);
