/* The room browser subscribes to listings only. Opening it never joins a
   signaling room, changes the current session or opens a peer connection. */
'use strict';
(function () {
  const byId = id => document.getElementById(id);
  const table = byId('roomListTable'), body = byId('roomListRows'), filter = byId('roomListMode');
  const empty = byId('roomListEmpty'), status = byId('roomListStatus'), confirm = byId('roomSwitchDialog');
  const views = new Map();
  const ttl = 15000;
  const rejected = new Map();
  let lobby = null, switchTo = null;

  function text(el, value) {
    if (el.textContent !== value) el.textContent = value;
  }

  function directoryUrl() {
    const signal = roomResolveSignalUrl();
    if (!signal) return '';
    const url = new URL(signal, location.href);
    if (url.protocol === 'wss:') url.protocol = 'https:';
    if (url.protocol === 'ws:') url.protocol = 'http:';
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    url.pathname = url.pathname.replace(/\/$/, '') + '/rooms';
    url.search = url.hash = '';
    return url.href;
  }

  function readRow(raw, source) {
    if (!raw || typeof raw.code !== 'string' || !/^[A-Z0-9]{1,12}$/.test(raw.code) ||
        !Number.isInteger(raw.v) || raw.v < 1 || raw.v > 65535) return null;
    const row = { code: raw.code, v: raw.v, source, admit: raw.admit === 'full' ? 'full' : 'join' };
    if (typeof raw.build === 'string' && /^[\w.-]{1,40}$/.test(raw.build)) row.build = raw.build;
    if (typeof raw.name !== 'string' || typeof raw.mode !== 'string' ||
        !['join', 'queue', 'full'].includes(raw.admit) ||
        ![raw.humans, raw.bots, raw.queued].every(n => Number.isInteger(n) && n >= 0) ||
        raw.humans + raw.bots > NET_MAX_PEERS || raw.humans + raw.queued > NET_MAX_PEERS) return source === 'broker' ? null : row;
    return Object.assign(row, { name: safeName(raw.name, ''), mode: raw.mode.slice(0, 24),
      humans: raw.humans, bots: raw.bots, queued: raw.queued, admit: raw.admit });
  }

  function newView(code) {
    const tr = document.createElement('tr'), title = document.createElement('th');
    title.scope = 'row';
    const name = document.createElement('span'), roomCode = document.createElement('code');
    roomCode.textContent = code;
    title.append(name, roomCode);
    tr.append(title);
    const mode = tr.insertCell(), counts = tr.insertCell();
    const seats = document.createElement('span'), queue = document.createElement('small');
    counts.append(seats, queue);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-btn';
    button.dataset.room = code;
    tr.insertCell().append(button);
    return { tr, name, mode, seats, queue, button };
  }

  function mismatch(row, code = row?.code) {
    return !!(row && roomIncompatible(row.v, row.build)) || rejected.has(code);
  }

  BC.api.roomLobby = { incompatible: code => mismatch(lobby?.rows.get(code), code) };

  function rank(row) {
    if (mismatch(row)) return 3;
    return row.admit === 'full' ? 2 : row.admit === 'queue' ? 1 : 0;
  }

  function action(row) {
    if (row.code === net.room && net.mode === 'mqtt') return '当前房间';
    if (mismatch(row)) return '版本不同';
    if (netReadSession(row.code)) return '返回对局';
    return { join: '加入', queue: '排队', full: '已满' }[row.admit];
  }

  function canJoin(row) {
    return row && !mismatch(row) && (row.admit !== 'full' || netReadSession(row.code)) && row.code !== net.room &&
      !netWorldBusy() && BC.flags.bootReady && !(net.mode === 'mqtt' && !net.authorityReady);
  }

  function render(run) {
    if (run !== lobby) return;
    const now = performance.now();
    if (run.http === 'error' && now - run.lastGood >= ttl) run.direct.clear();
    for (const [code, row] of run.alternate) if (now - row.at >= ttl) run.alternate.delete(code);
    const stale = run.http === 'error' && run.direct.size > 0;
    run.rows = stale ? new Map([...run.direct, ...run.alternate]) : new Map([...run.alternate, ...run.direct]);
    for (const [code, until] of rejected) {
      if (now >= until && !run.rows.has(code)) rejected.delete(code);
    }
    BC.api.menus?.refreshConnection();
    const shown = [...run.rows.values()].filter(r => !filter.value || r.mode === filter.value)
      .sort((a, b) => rank(a) - rank(b) || a.code.localeCompare(b.code));
    text(byId('roomListCount'), (stale ? '上次查询 ' : '在线房间 ') +
      (run.http === 'error' && !run.rows.size ? '—' : run.rows.size));
    const found = new Set();
    const focused = document.activeElement;
    shown.forEach((row, index) => {
      const view = views.get(row.code) || newView(row.code);
      views.set(row.code, view);
      found.add(row.code);
      text(view.name, row.name ? row.name + '的房间' : '房间');
      text(view.mode, MODES_BY_ID[row.mode]?.name || '未上报');
      text(view.seats, row.humans == null ? '人数未上报' : `${row.humans} 真人 · ${row.bots} 人机`);
      text(view.queue, row.admit === 'queue' ? `${row.queued} 人排队 · 等人机阵亡` : row.queued == null ? '' : `${row.queued} 人排队`);
      const label = action(row);
      text(view.button, label);
      view.button.classList.toggle('version-mismatch', label === '版本不同');
      const spoken = `${label} · ${row.code}`, disabled = !canJoin(row) || !!run.checking;
      if (view.button.getAttribute('aria-label') !== spoken) view.button.setAttribute('aria-label', spoken);
      if (view.button.disabled !== disabled) view.button.disabled = disabled;
      if (body.children[index] !== view.tr) body.insertBefore(view.tr, body.children[index] || null);
    });
    for (const [code, view] of views) {
      if (!found.has(code)) { view.tr.remove(); views.delete(code); }
    }
    if (focused?.dataset.room && document.activeElement !== focused && !confirm.open) {
      (focused.isConnected && !focused.disabled ? focused : filter).focus({ preventScroll: true });
    }
    const brokerReady = run.listeners.some(b => b.ready);
    const waiting = run.http === 'loading' ||
      (!run.rows.size && now - (run.listeningAt || run.started) < 3000);
    const available = run.http === 'ok' || brokerReady;
    let note = run.notice;
    if (!note && run.checking) note = '正在确认房间…';
    if (!note && roomNet.joinSource && roomNet.role === 'finding') note = roomStatus()?.title || '正在加入房间…';
    const partial = run.http === 'error' && brokerReady;
    if (!note && stale) note = '名单刷新失败，保留最近的房间，正在重试…';
    if (!note && partial && run.rows.size) note = '主名单暂不可用，正在显示备用线路的房间。';
    text(status, note || '');
    table.hidden = !shown.length;
    empty.hidden = !!shown.length;
    if (!shown.length) {
      const title = run.rows.size ? '这个模式暂时没有房间' : waiting ? '正在查找房间…' :
        run.http === 'error' ? '房间名单加载失败，正在重试…' : available ? '还没有在线房间' : '暂时无法获取房间列表';
      const hint = run.rows.size ? '可以切到「全部模式」看看。' : waiting ? '' :
        run.http === 'error' ? '知道房间码的话，可以直接输入加入。' :
        available ? '创建一个房间，其他玩家就能在这里看到。' : '联网后会自动重试，也可以凭房码加入。';
      text(empty.querySelector('h3'), title);
      text(empty.querySelector('p'), hint);
    }
  }

  function scheduleRender(run) {
    if (lobby !== run || run.paint) return;
    run.paint = setTimeout(() => { run.paint = 0; render(run); }, 150);
  }

  async function fetchDirectory(run) {
    const controller = new AbortController();
    run.controller = controller;
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const url = new URL(run.url);
      if (run.revision) url.searchParams.set('since', run.revision);
      const response = await fetch(url, { cache: 'no-store', credentials: 'omit', signal: controller.signal });
      if (!response.ok) throw Error('Room directory unavailable');
      const data = await response.json();
      if (!Array.isArray(data?.rooms) || data.rooms.length > 256) throw Error('Invalid room directory');
      if (run !== lobby) return;
      const delta = data.delta === true;
      if (delta && (!run.revision || !Array.isArray(data.removed) || data.removed.length > 256 ||
          data.removed.some(code => typeof code !== 'string' || !/^[A-Z0-9]{1,12}$/.test(code)))) {
        throw Error('Invalid directory cursor');
      }
      const fresh = delta ? new Map(run.direct) : new Map();
      if (delta) for (const code of data.removed) fresh.delete(code);
      for (const item of data.rooms) {
        const row = readRow(item, 'directory');
        if (row) {
          fresh.set(row.code, row);
          if (row.build && !roomIncompatible(row.v, row.build)) rejected.delete(row.code);
        }
      }
      if (fresh.size > 256) throw Error('Invalid room count');
      run.revision = typeof data.revision === 'string' && /^[0-9]{1,20}$/.test(data.revision) ? data.revision : '';
      run.direct = fresh;
      run.http = 'ok';
      run.lastGood = performance.now();
      clearTimeout(run.retry);
    } catch {
      if (run !== lobby) return;
      run.revision = '';
      if (run.http !== 'error') run.retry = setTimeout(() => { if (lobby === run) refresh(run); }, 750);
      run.http = 'error';
    } finally {
      clearTimeout(timeout);
      run.controller = null;
      run.fetching = null;
      render(run);
    }
  }

  function refresh(run) {
    if (run !== lobby) return;
    if (!run.url || run.checking || run.http === 'loading') render(run);
    if (run.url && !run.fetching) run.fetching = fetchDirectory(run);
    return run.fetching;
  }

  function closeBrowser() {
    if (!lobby) return;
    const run = lobby;
    lobby = switchTo = null;
    if (confirm.open) confirm.close();
    clearInterval(run.timer);
    clearTimeout(run.paint);
    clearTimeout(run.retry);
    run.controller?.abort();
    for (const b of run.listeners) {
      clearTimeout(b.retry);
      clearInterval(b.ping);
      b.ws?.close();
    }
    views.clear();
    body.replaceChildren();
  }

  function syncBrowser() {
    if (BC.flags.solo31 || BC.flags.menuScreen !== 'online' || document.hidden) { closeBrowser(); return; }
    if (lobby) return;
    let url = '';
    try { url = directoryUrl(); } catch { /* use the room broker */ }
    const run = lobby = { direct: new Map(), alternate: new Map(), rows: new Map(), listeners: [],
      started: performance.now(), lastGood: -Infinity, http: url ? 'loading' : 'off', url, notice: '', checking: '', currentRoom: net.room };
    for (const broker of (url && roomConfig().coordination !== false ? [] : ROOM_BROKERS)) {
      run.listeners.push(roomMqttSubscribe(broker, ROOM_DIRECTORY_TOPIC, () => lobby === run, raw => {
        const row = readRow(raw, 'broker');
        if (!row) return;
        const known = run.alternate.has(row.code);
        if (!known && run.alternate.size >= 256) return;
        row.at = performance.now();
        if (!run.direct.has(row.code) && row.build && !roomIncompatible(row.v,row.build)) rejected.delete(row.code);
        run.alternate.set(row.code, row);
        if (!known) scheduleRender(run); // routine count changes are painted with the next list refresh
      }, () => { run.listeningAt = performance.now(); scheduleRender(run); }));
    }
    refresh(run);
    run.timer = setInterval(() => refresh(run), 3000);
  }

  async function joinListed(code, session) {
    const run = lobby;
    if (!run || run.checking || session !== net.session) return;
    run.notice = '';
    run.checking = code;
    if (run.rows.get(code)?.source === 'broker') render(run);
    else await refresh(run);
    if (lobby !== run) return;
    run.checking = '';
    if (session !== net.session) { render(run); return; }
    const row = run.rows.get(code);
    if (mismatch(row,code)) { render(run); return; }
    if (!canJoin(row) || (run.http === 'error' && row?.source !== 'broker')) {
      run.notice = run.http === 'error' && row?.source !== 'broker' ? '暂时无法确认这个房间，请重试。'
        : !row ? '房间 ' + code + ' 已结束。'
        : row.admit === 'full' ? '房间 ' + code + ' 刚刚满员。' : '暂时无法加入这个房间。';
      render(run);
      return;
    }
    startOnline(code, false, row.source);
    render(run);
  }

  for (const mode of MODES) filter.add(new Option(mode.name, mode.id));
  filter.addEventListener('change', () => { if (lobby) render(lobby); });
  body.addEventListener('click', event => {
    const button = event.target.closest('button[data-room]');
    if (!lobby || !button || button.disabled || !canJoin(lobby.rows.get(button.dataset.room))) return;
    const code = button.dataset.room;
    if (net.online && net.room) {
      switchTo = { code, session: net.session };
      text(byId('roomSwitchText'), '你将离开房间 ' + net.room + '，加入 ' + code + '。');
      confirm.showModal();
    } else joinListed(code, net.session);
  });
  confirm.addEventListener('close', () => {
    const choice = confirm.returnValue, pending = switchTo;
    confirm.returnValue = '';
    switchTo = null;
    if (choice === 'join' && pending) joinListed(pending.code, pending.session);
  });
  BC.on('menuScreenChanged', syncBrowser);
  BC.on('solo31Changed', syncBrowser);
  BC.on('netStatus', ({ room }) => {
    if (!lobby) return;
    if (lobby.currentRoom !== room) { lobby.currentRoom = room; lobby.notice = ''; }
    scheduleRender(lobby);
  });
  BC.on('worldReady', () => { if (lobby) scheduleRender(lobby); });
  BC.on('roomListJoinFailed', ({ reason }) => {
    if (lobby) { lobby.notice = reason; refresh(lobby); }
  });
  BC.on('roomVersionMismatch', ({code,listed}) => {
    rejected.set(code,performance.now()+ttl);
    byId('roomInput').value = listed ? '' : code;
    byId('roomInput').dispatchEvent(new Event('input', {bubbles:true}));
    if (lobby) { lobby.notice=''; render(lobby); }
  });
  document.addEventListener('visibilitychange', syncBrowser);
  window.addEventListener('online', () => { if (lobby) refresh(lobby); });
  window.addEventListener('pagehide', closeBrowser);
  window.addEventListener('pageshow', syncBrowser);
  syncBrowser();
})();
