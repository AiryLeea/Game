/* User-initiated diagnostics. The service sees a signaling ping, not a room
   advertisement. Keep candidate addresses and session descriptions off the UI. */
'use strict';

(function () {
  const byId = id => document.getElementById(id);
  const dialog = byId('directDialog'), repeat = byId('directRepeat');
  const text = (id, value) => {
    const el = byId(id);
    if (el.textContent !== value) el.textContent = value;
  };
  let controller, timer;

  function checkSignal(signal) {
    return new Promise(resolve => {
      const url = roomResolveSignalUrl();
      if (!url) { resolve(null); return; }
      let socket, start;
      const timeout = setTimeout(() => finish(null), 6000);
      const cancel = () => finish(null);
      function finish(result) {
        clearTimeout(timeout);
        signal.removeEventListener('abort', cancel);
        if (socket) {
          socket.onmessage = socket.onerror = socket.onclose = null;
          socket.close();
        }
        resolve(result);
      }
      signal.addEventListener('abort', cancel, { once: true });
      try {
        socket = new WebSocket(url + (url.includes('?') ? '&' : '?') + 'room=DIAG_' + mqttNewEpoch().slice(1, 12));
        socket.onerror = socket.onclose = cancel;
        socket.onmessage = e => {
          let msg;
          try { msg = JSON.parse(e.data); } catch { return; }
          if (msg.k === 'ready') {
            start = performance.now();
            socket.send('{"k":"ping"}');
          } else if (msg.k === 'pong' && start !== undefined) finish(Math.round(performance.now() - start));
        };
      } catch { cancel(); }
    });
  }

  function checkStun(url, signal, families) {
    return new Promise(resolve => {
      let pc, ms = Infinity, finished = false;
      const start = performance.now(), timeout = setTimeout(finish, 5000);
      function finish() {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        signal.removeEventListener('abort', finish);
        pc?.close();
        if (!signal.aborted) roomStunResult(url, ms);
        resolve(ms);
      }
      signal.addEventListener('abort', finish, { once: true });
      try {
        pc = new RTCPeerConnection({ iceServers: [{ urls: url }] });
        pc.onicecandidate = e => {
          const c = e.candidate;
          if (!c) { finish(); return; }
          const family = roomCandidateFamily(c);
          if (family) families.add(family);
        if (c.type === 'srflx') {
          ms = Math.round(performance.now() - start);
          finish();
        }
        };
        pc.createDataChannel('check');
        pc.createOffer().then(desc => { if (!finished) return pc.setLocalDescription(desc); }).catch(finish);
      } catch { finish(); }
    });
  }

  function paintQuality() {
    const live = roomNet.quality;
    const stats = live || roomNet.lastQuality;
    for (const id of ['directSampleTitle', 'directSample', 'directLoadTitle', 'directLoad']) byId(id).hidden = !stats;
    if (!stats) return;
    const route = stats.local === stats.known && stats.known ? '局域网直连' : stats.local ? '含局域网直连' : '对局';
    text('directSampleTitle', live ? '本局延迟' : '上局延迟');
    let sampleLine = `${route} · 平均 ${Math.round(stats.total / stats.count)} ms，最高 ${stats.peak} ms` +
      (stats.routePeak == null ? '' : ` · 线路最高 ${stats.routePeak} ms`);
    if (Number.isFinite(stats.slow) && Number.isFinite(stats.count) && stats.count > 0) {
      sampleLine += ` · 高延迟 ${Math.round(stats.slow * 100 / stats.count)}%（${stats.slow}/${stats.count} 次）`;
    }
    if (Number.isFinite(stats.recentCount) && stats.recentCount > 0 &&
        Number.isFinite(stats.recentP95)) {
      sampleLine += ` · 最近 ${stats.recentCount} 个样本 P95 ${Math.round(stats.recentP95)} ms`;
    }
    text('directSample', sampleLine);
    text('directLoad', [
      stats.framePeak == null ? '' : `网络中心最慢一帧 ${stats.framePeak} ms`,
      stats.loss == null ? '' : `最高丢包 ${stats.loss}%`,
      `积压峰值 ${Math.ceil(stats.backlog / 1024)} KB`, `交接 ${stats.moves} 次`
    ].filter(Boolean).join(' · '));
  }

  function paint(result) {
    const role = roomNet.role, dial = roomNet.lastDial;
    const link = roomNet.links.get(roomNet.hostId);
    const open = role === 'player' && link?.open;
    const route = open ? [link.family, link.via==='player'?'玩家中继':link.localPair ? '局域网直连' : '直连', Number.isFinite(link.rtt) ? Math.round(link.rtt) + ' ms' : ''].filter(Boolean).join(' · ') : '';
    let room = !role ? '尚未加入房间' : roomStatus()?.title || '连接中';
    if (role === 'host') room = '本机是网络中心 · 已连接 ' + roomOpenLinks() + ' 人' +
      (netOwnerId() === net.id ? ' · 你是房主' : ' · 房主另有其人');
    else if (open) room = route + (netRemoteOwner() ? ' · 你是房主，另一台设备负责同步' : '');
    else if (dial?.answer) room = '主机已回应 · 本机 ' + dial.local + ' 条地址，收到 ' + dial.remote + ' 条';
    text('directRoom', room);
    const c=roomNet.control, info=roomNet.stream?.summary(link), recovery=c?.recovery();
    const group=(id,line)=>{
      byId(id+'Title').hidden=byId(id).hidden=!line;
      if (line) text(id,line);
    };
    const active=[...roomNet.links.values()].filter(l=>l.open);
    const rates=active.map(l=>roomNet.stream.summary(l).hz);
    group('directRate',role==='host' && active.length ?
      `发送 ${Math.min(...rates)}～${Math.max(...rates)} Hz · 中继 ${active.filter(l=>l.virtual).length} 人` :
      open ? `接收 ${info.hz} Hz · 目标 ${info.target} Hz · 缓冲 ${info.buffer} ms`+
        (info.ack==null?'':` · 输入确认 ${info.ack} ms，P95 ${info.ackP95} ms`) : '');
    group('directSave',c?.managed && c.uid ? `候选 ${c.order.length} 台 · `+
      (roomNet.save.pending?'云端备份延迟':c.rev?`备份 ${Math.max(0,Math.round((performance.now()-c.savedAt)/1000))} 秒前`:'等待首份备份')+
      ` · 诊断号 ${c.diagnostic()}`:'');
    group('directRecovery',c?.managed && recovery ?
      `${recovery.reason} · ${recovery.ms ? recovery.ms+' ms（建连 '+recovery.link+' ms）':'恢复中'}`:'');
    paintQuality();
    if (!result) return;
    let advice;
    if (typeof RTCPeerConnection !== 'function') advice = '浏览器不支持直连，请用系统浏览器打开游戏。';
    else if (!navigator.onLine && !open && result.signal === null && !roomSignalReady()) advice = '设备已离线，请先恢复网络。';
    else if (roomPaths.plan) advice = '正在测试其他玩家的直连质量，保持游戏在前台。';
    else if (open && link.repairAt) advice = '正在重新建立直连，请保持游戏在前台。';
    else if (open && link.via) advice = '同房玩家正在帮助转发。';
    else if (open && !link.repairAt) advice = link.rtt > 200
      ? '当前直连延迟较高。多人持续卡顿时，游戏会比较其他设备的连接质量。'
      : '对局数据直接在玩家设备之间传输。';
    else if (result.signal === null && !roomSignalReady()) advice = '联机服务没有回应。请切换网络再测，提醒建房的朋友保持游戏在前台。';
    else if (role === 'host') advice = roomPaths.last || '等待其他玩家加入。有朋友连不上时，游戏会尝试选择大家都能直连的设备。';
    else if (!result.total) advice = '已关闭 STUN 地址发现。';
    else if (!result.found) advice = '没有发现公网映射。可以切换运营商网络，或让大家连同一热点再试。';
    else if (dial?.answer && !dial.remote && dial.rejected) advice = '浏览器未能使用对方的地址，双方刷新游戏后重试。';
    else if (dial?.answer && !dial.remote) advice = '已收到主机回应，还没收到可用的直连地址。双方保持页面在前台后重试。';
    else if (dial?.answer) advice = '直连尚未打通。可换个网络，或让第三位朋友加入帮助转发。';
    else if (role) advice = '正在等对方回应。请核对房间码和版本，让房主保持游戏在前台。';
    else advice = '基础网络检测完成。加入房间后可在这里查看双方的实际直连结果。';
    text('directAdvice', advice);
  }

  function stop() {
    controller?.abort();
    clearInterval(timer);
  }
  async function run() {
    stop();
    controller = new AbortController();
    const signal = controller.signal, families = new Set(), urls = roomStunUrls();
    let result;
    repeat.disabled = true;
    text('directSignal', '检测中…');
    text('directFamily', '检测中…');
    text('directStun', urls.length ? '已检测 0 / ' + urls.length + ' 个节点' : '已关闭');
    text('directAdvice', '检测期间请保持游戏在前台。');
    paint();
    timer = setInterval(() => paint(result), 500);
    let next = 0, done = 0, found = 0;
    async function probe() {
      while (!signal.aborted && next < urls.length) {
        const ms = await checkStun(urls[next++], signal, families);
        if (signal.aborted) return;
        if (Number.isFinite(ms)) found++;
        text('directStun', '已检测 ' + (++done) + ' / ' + urls.length + ' 个节点');
      }
    }
    const [ping] = await Promise.all([checkSignal(signal), ...Array.from({length: Math.min(6, urls.length)}, probe)]);
    if (signal.aborted) return;
    result = { signal: ping, found, total: urls.length };
    text('directSignal', ping == null ? (roomSignalReady() ? '当前信令已连接' : '未收到回应') : '正常 · ' + ping + ' ms');
    if (urls.length) text('directStun', found + ' / ' + urls.length + ' 个节点返回公网地址');
    text('directFamily', [...families].sort().join('、') || '浏览器未显示地址类型');
    repeat.disabled = false;
    paint(result);
  }
  byId('directCheck').addEventListener('click', () => { dialog.showModal(); run(); });
  repeat.addEventListener('click', run);
  dialog.addEventListener('close', stop);
  BC.on('menuScreenChanged', screen => { if (screen !== 'online' && dialog.open) dialog.close(); });
})();
