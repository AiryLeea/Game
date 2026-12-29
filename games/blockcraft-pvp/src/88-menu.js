/* Blockcraft Battle Ground — Home, dedicated setup pages and in-game pause.
   88-menu.js
   Classic script: load after 87-minimap.js, before network and boot. Input owns
   trusted pointer/fullscreen capture; settings owns its store and native inputs.
   No navigation, background click or settings change starts gameplay. */
'use strict';

(function () {
  var BC = window.BC;
  if (!BC || !BC.api || !BC.flags) return;

  var roots = {
    home: document.getElementById('hint'),
    play: document.getElementById('playSetupScreen'),
    online: document.getElementById('onlineScreen'),
    settings: document.getElementById('settingsMenu'),
    pause: document.getElementById('pauseMenu')
  };
  var titles = {
    home: 'homeTitle', play: 'playSetupTitle',
    online: 'onlineTitle', settings: 'settingsTitle', pause: 'pauseTitle'
  };
  var play = document.getElementById('play');
  var resume = document.getElementById('pauseResume');
  if (!roots.home || !roots.pause || !roots.settings || !play || !resume) return;

  var screen = 'home';
  var settingsReturn = 'home';
  var settingsTab = 'aim';
  var pageOrigin = null;
  var settingsOrigin = null;
  var releaseDestination = null;
  var lastCharacter = '';
  var lastRefresh = 0;
  var captureDenied = false;
  var lastNetStatus = null;
  var enteredWorld = false;
  var copyBusy = false, copiedRoom = '', copiedUntil = 0;
  var tabButtons = Array.prototype.slice.call(document.querySelectorAll('[data-settings-tab]'));
  if (typeof BC.flags.hasPlayed !== 'boolean') BC.flags.hasPlayed = false;

  function text(id, value) {
    var el = document.getElementById(id);
    if (el && el.textContent !== String(value)) el.textContent = String(value);
  }

  function loadingWorld() {
    try { if (typeof loading !== 'undefined') return !!loading; } catch (err) { /* boot is a later script */ }
    return BC.flags.bootReady !== true;
  }

  function worldBusy() {
    if (BC.flags.worldBusy) return true;
    var world = BC.api.world;
    return !!(world && world.busy);
  }

  function captureStarting() {
    try { return typeof gameplayKeyboardCapture !== 'undefined' && !!gameplayKeyboardCapture.starting; }
    catch (err) { return false; }
  }

  function canPlay() {
    var settings = BC.api.settings;
    if (loadingWorld() || worldBusy() || BC.flags.choosingMode || BC.flags.choosingScale || (settings && settings.busy) || connectionPending(connectionStatus()) ||
        BC.flags.playerRepairBlocked || BC.flags.bossActive || document.hidden) return false;
    try { if (typeof alive !== 'undefined' && !alive) return false; } catch (err) { /* reduced build */ }
    return true;
  }

  function connectionPending(status) {
    return !!(status.configPending || status.configError ||
      (status.mode === 'mqtt' && (!status.online || !status.authorityReady)));
  }

  function visible(el, on) {
    if (!el) return;
    if (!on && el.contains(document.activeElement) && document.activeElement.blur) document.activeElement.blur();
    el.hidden = !on;
    el.inert = !on;
    el.classList.toggle('hidden', !on);
    el.setAttribute('aria-hidden', on ? 'false' : 'true');
  }

  function focus(el) {
    if (el && !el.disabled && !el.closest('[hidden], [inert]') && !document.hidden) el.focus({ preventScroll: true });
  }

  function activate(next, focusTarget) {
    if (next !== 'game' && !roots[next]) return false;
    var changed = screen !== next;
    screen = next;
    BC.flags.menuScreen = next;
    BC.flags.menuOpen = next !== 'game';
    Object.keys(roots).forEach(function (key) { visible(roots[key], key === next); });
    if (next !== 'game') document.body.classList.remove('started');
    if (changed) captureDenied = false;
    if (focusTarget !== false && next !== 'game') focus(focusTarget || document.getElementById(titles[next]));
    if (changed) BC.emit('menuScreenChanged', next);
    return true;
  }

  function releaseCapture(keepFullscreen) {
    var captured = !!document.pointerLockElement || (!keepFullscreen && !!document.fullscreenElement) || captureStarting();
    try {
      if (typeof gameplayKeyboardCapture !== 'undefined') captured = captured || gameplayKeyboardCapture.requested;
    } catch (err) { /* reduced build */ }
    if (captured) {
      // 80-input's asynchronous unlock callbacks must not replace the page we
      // just opened (particularly Settings) with a new Home/Pause surface.
      releaseDestination = screen;
      if (typeof resetGameplayInput === 'function') resetGameplayInput();
      else if (typeof BC.emit === 'function') BC.emit('inputReset');
      if (document.pointerLockElement && typeof document.exitPointerLock === 'function') {
        try { document.exitPointerLock(); } catch (err) { /* already released */ }
      }
      if (!keepFullscreen && typeof exitInputFullscreen === 'function') exitInputFullscreen();
    }
    document.body.classList.remove('started');
  }

  function showHome(force) {
    if (!force && releaseDestination === screen && screen !== 'home' && screen !== 'game' && screen !== 'pause') {
      refresh();
      return true;
    }
    BC.flags.hasPlayed = false;
    settingsReturn = 'home';
    releaseDestination = null;
    var changed = screen !== 'home';
    activate('home', false);
    if (BC.flags.solo31) BC.api.solo31.leave();
    releaseCapture(true);
    refresh();
    if (changed) focus(document.getElementById('homeTitle'));
    return true;
  }

  function showPause() {
    // Input also calls this after losing capture. Do not interrupt a player
    // editing Settings or a dedicated Home page with an unlock notification.
    if (screen === 'settings' || screen === 'online' || screen === 'play') {
      refresh();
      return true;
    }
    if (!BC.flags.hasPlayed) return showHome();
    var changed = screen !== 'pause';
    activate('pause', false);
    releaseCapture(true);
    refresh();
    if (changed) focus(resume.disabled ? document.getElementById('pauseTitle') : resume);
    return true;
  }

  function hide() {
    releaseDestination = null;
    return activate('game', false);
  }

  function openSettings() {
    if (screen !== 'settings') {
      settingsReturn = screen === 'play' || screen === 'online'
        ? screen : BC.flags.hasPlayed ? 'pause' : 'home';
      settingsOrigin = document.activeElement;
    }
    activate('settings');
    releaseCapture(true);
    refreshSettings();
    var label = settingsReturn === 'pause' ? document.getElementById('pauseTitle').textContent : settingsReturn === 'play' ? '角色与对局'
      : settingsReturn === 'online' ? '联机大厅' : '首页';
    document.getElementById('settingsBack').setAttribute('aria-label', '返回' + label);
    document.getElementById('settingsBack').dataset.menuScreen = settingsReturn;
    document.getElementById('settingsDone').dataset.menuScreen = settingsReturn;
    var weaponSelect = document.getElementById('bcWeaponSelect');
    if (settingsReturn === 'pause' && weaponSelect && typeof currentWeapon === 'function') {
      weaponSelect.value = currentWeapon().id;
      weaponSelect.dispatchEvent(new Event('change', { bubbles: true }));
    }
    refresh();
    return true;
  }

  function closeSettings() {
    if (screen !== 'settings') return false;
    releaseDestination = null;
    activate(settingsReturn, false);
    refresh();
    // Back only changes the screen; it never calls lockPointer().
    var fallback = document.getElementById(settingsReturn === 'pause' ? 'pauseSettings'
      : settingsReturn === 'home' ? 'menuSettings' : titles[settingsReturn]);
    focus(settingsOrigin && roots[settingsReturn].contains(settingsOrigin) ? settingsOrigin : fallback);
    return true;
  }

  function openPage(next, origin) {
    if (next === 'settings') return openSettings();
    if (next !== 'play' && next !== 'online') return false;
    pageOrigin = origin || document.activeElement;
    if (next === 'online') {
      const fromPause = roots.pause.contains(pageOrigin);
      const back = document.getElementById('onlineBack');
      back.dataset.menuScreen = fromPause ? 'pause' : 'home';
      back.setAttribute('aria-label', fromPause ? '返回对局菜单' : '返回首页');
    }
    activate(next);
    releaseCapture(true);
    refreshSettings();
    refresh();
    return true;
  }

  function pageBack() {
    var origin = pageOrigin;
    if (origin && roots.pause.contains(origin) && BC.flags.hasPlayed) {
      activate('pause', origin);
      refresh();
      return true;
    }
    showHome(true);
    if (origin && roots.home.contains(origin)) focus(origin);
    return true;
  }

  function resumeGame() {
    if (screen !== 'pause' || !canPlay() || captureStarting()) return false;
    captureDenied = false;
    // Keep this direct and synchronous in the trusted button/key gesture.
    // Do not await, dispatch a synthetic click, or request capture from a timer.
    var requested = typeof lockPointer === 'function' && lockPointer();
    if (requested === false) captureDenied = true;
    refresh();
    return requested !== false;
  }

  function handleEscape(event) {
    if (screen === 'game') return false;
    if (event && event.code && event.code !== 'Escape' && event.key !== 'Escape') return false;
    if (event && (event.isComposing || event.repeat)) return true;
    if (screen === 'settings') return closeSettings();
    if (screen === 'play' || screen === 'online') return pageBack();
    if (screen === 'pause') { resumeGame(); return true; }
    return true;
  }

  function notifyGameplayStarted() {
    BC.flags.hasPlayed = true;
    if(!BC.flags.queued)characterRound=MODES_round;
    enteredWorld = true;
    captureDenied = false;
    hide();
    return true;
  }

  function refreshSettings() {
    var settings = BC.api.settings;
    if (settings && typeof settings.refresh === 'function') settings.refresh();
  }

  function setSettingsTab(id, moveFocus) {
    var found = false;
    tabButtons.forEach(function (button) { if (button.dataset.settingsTab === id) found = true; });
    if (!found) return;
    settingsTab = id;
    tabButtons.forEach(function (button) {
      var selected = button.dataset.settingsTab === id;
      button.setAttribute('aria-selected', selected ? 'true' : 'false');
      button.tabIndex = selected ? 0 : -1;
      var panel = document.getElementById(button.getAttribute('aria-controls'));
      if (panel) { panel.hidden = !selected; panel.inert = !selected; }
      if (selected && moveFocus) focus(button);
      if (selected && screen === 'settings') button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    var scroller = roots.settings.querySelector('.ui-sheet-body');
    if (scroller) scroller.scrollTop = 0;
  }

  function paintPortrait(canvas, key) {
    if (!canvas || typeof paintHead !== 'function' || typeof CHARACTERS === 'undefined' || !CHARACTERS[key]) return;
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, 32, 32);
    ctx.imageSmoothingEnabled = false;
    paintHead(ctx, 'nz', CHARACTERS[key], key);
  }

  function buildPortraits() {
    if (typeof charButtons === 'undefined') return;
    charButtons.forEach(function (entry) {
      entry.btn.dataset.character = entry.key;
      entry.btn.title = CHARACTERS[entry.key].name;
      entry.btn.setAttribute('aria-label', entry.btn.title);
      entry.btn.setAttribute('aria-pressed', entry.btn.classList.contains('active') ? 'true' : 'false');
      if (entry.btn.querySelector('canvas')) return;
      var canvas = document.createElement('canvas');
      canvas.width = canvas.height = 32;
      canvas.setAttribute('aria-hidden', 'true');
      paintPortrait(canvas, entry.key);
      entry.btn.insertBefore(canvas, entry.btn.firstChild);
    });
  }

  // Draw each skin once with the existing renderer. The menu reuses the
  // transparent result; it never moves the player's rig or runs a second loop.
  const modelCanvas = document.getElementById('characterModel');
  const portrait = document.getElementById('characterPortrait');
  const modelImages = new Map();
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let modelFrame = 0, modelTarget;

  function renderSkin(key) {
    if (modelImages.has(key)) return modelImages.get(key);
    const { width, height } = modelCanvas;
    const image = new ImageData(width, height);
    const studio = new THREE.Scene();
    const rig = makeHumanoid(key, null);
    for (const mesh of rig.userData.outline?.meshes || []) mesh.visible = false;
    const parts = rig.userData.parts;
    rig.rotation.y = Math.PI - .38;
    parts.head.rotation.y = .2;
    parts.armL.rotation.z = -.12;
    parts.armR.rotation.z = .12;
    parts.legL.rotation.x = .13;
    parts.legR.rotation.x = -.13;
    const keyLight = new THREE.DirectionalLight(0xfff4db, 2.1);
    keyLight.position.set(-3, 5, 4);
    const rim = new THREE.DirectionalLight(0xcde2ff, 1.8);
    rim.position.set(4, 3, -3);
    studio.add(rig, new THREE.HemisphereLight(0xffffff, 0xd7deef, 1.85), keyLight, rim);
    const top = 1.14, side = top * width / height;
    const lens = new THREE.OrthographicCamera(-side, side, top, -top, .1, 12);
    lens.position.set(0, 1.65, 5);
    lens.lookAt(0, 1.01, 0);
    modelTarget ||= new THREE.WebGLRenderTarget(width, height, { colorSpace: THREE.SRGBColorSpace });
    const previous = renderer.getRenderTarget();
    const clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
    const shadows = renderer.shadowMap.enabled;
    try {
      renderer.shadowMap.enabled = false;
      renderer.setRenderTarget(modelTarget);
      renderer.setClearColor(0, 0);
      renderer.clear();
      renderer.render(studio, lens);
      renderer.readRenderTargetPixels(modelTarget, 0, 0, width, height, new Uint8Array(image.data.buffer));
    } finally {
      renderer.setRenderTarget(previous);
      renderer.setClearColor(clear, alpha);
      renderer.shadowMap.enabled = shadows;
    }
    modelImages.set(key, image);
    return image;
  }

  function revealPortrait() {
    const strip = document.getElementById('chars');
    const selected = strip.querySelector('.char.active');
    if (selected && strip.scrollWidth > strip.clientWidth) {
      const left = selected.offsetLeft - strip.scrollLeft;
      if (left < 0 || left + selected.offsetWidth > strip.clientWidth) {
        strip.scrollLeft = selected.offsetLeft - (strip.clientWidth - selected.offsetWidth) / 2;
      }
    }
  }

  function showCharacter(key) {
    revealPortrait();
    cancelAnimationFrame(modelFrame);
    if (modelCanvas.dataset.character === key && !modelCanvas.hidden) return;
    modelFrame = requestAnimationFrame(() => {
      if (screen !== 'play' || key !== charKey) return;
      try {
        modelCanvas.getContext('2d').putImageData(renderSkin(key), 0, 0);
        modelCanvas.dataset.character = key;
        modelCanvas.hidden = false;
        portrait.hidden = true;
        if (!reduceMotion.matches) modelCanvas.parentElement.animate?.([
          { opacity: .65, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }
        ], { duration: 140, easing: 'ease-out' });
      } catch (err) {
        modelCanvas.hidden = true;
        portrait.hidden = false;
        console.warn('[menu] Character preview unavailable', err);
      }
    });
  }

  function shiftCharacter(direction) {
    if (screen !== 'play') return;
    const index = (CHAR_KEYS.indexOf(charKey) + direction + CHAR_KEYS.length) % CHAR_KEYS.length;
    setCharacter(CHAR_KEYS[index]);
  }

  function wireCharacterChooser() {
    const stage = document.querySelector('.prep-stage');
    new ResizeObserver(() => {
      if (screen === 'play') revealPortrait();
    }).observe(document.getElementById('chars'));
    document.getElementById('characterPrev').addEventListener('click', () => shiftCharacter(-1));
    document.getElementById('characterNext').addEventListener('click', () => shiftCharacter(1));
    let drag = null;
    stage.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || event.target.closest('button')) { drag = null; return; }
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
      stage.setPointerCapture(event.pointerId);
    });
    // A horizontal swipe belongs to the model, not to the browser's fling
    // recognizer, which can otherwise consume the next tap on a portrait.
    stage.addEventListener('touchmove', event => {
      if (!drag || !event.cancelable || event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (Math.abs(touch.clientX - drag.x) > Math.abs(touch.clientY - drag.y)) event.preventDefault();
    }, { passive: false });
    stage.addEventListener('pointerup', event => {
      if (drag?.id !== event.pointerId) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      drag = null;
      if (Math.abs(dx) > Math.max(28, Math.abs(dy) * 1.4)) shiftCharacter(dx < 0 ? 1 : -1);
    });
    stage.addEventListener('lostpointercapture', () => { drag = null; });
    roots.play.addEventListener('keydown', event => {
      if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey ||
          event.target.closest('input, select, textarea, dialog, #bcModeGrid, [contenteditable]')) return;
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      event.preventDefault();
      shiftCharacter(event.key === 'ArrowRight' ? 1 : -1);
      if (event.target.closest('#chars')) focus(document.querySelector('#chars .char.active'));
    });
    BC.on('menuScreenChanged', next => {
      drag = null;
      if (next === 'play') showCharacter(charKey);
      else cancelAnimationFrame(modelFrame);
    });
  }

  function refreshProfile() {
    var key = typeof charKey !== 'undefined' ? charKey : 'cj';
    var name = typeof playerName !== 'undefined' ? playerName : '玩家';
    var character = typeof CHARACTERS !== 'undefined' && CHARACTERS[key];
    var label = character ? character.name : key;
    text('homePlayerName', name);
    text('homeCharacter', label);
    text('characterSelected', label);
    if (screen==='play') {
      const locked=characterLocked();
      for (const {btn} of charButtons) if (btn.disabled!==locked) btn.disabled=locked;
      for (const id of ['characterPrev','characterNext']) document.getElementById(id).disabled=locked;
    }
    if (key !== lastCharacter) {
      lastCharacter = key;
      const role=roleOf(key);
      const badge=document.getElementById('characterRole');
      badge.replaceChildren(roleSymbol(role),role.name);
      badge.style.color=role.color;
      text('characterBrief',`生命 ${role.hp} · ${role.brief}`);
      text('characterIndex', (CHAR_KEYS.indexOf(key) + 1) + ' / ' + CHAR_KEYS.length);
      paintPortrait(document.getElementById('homePortrait'), key);
      paintPortrait(portrait, key);
      if (screen === 'play') showCharacter(key);
    }
  }

  function connectionStatus() {
    // Network registers after this script; read it lazily and never create a
    // second session or a shadow copy of room authority.
    if (typeof netStatusPayload === 'function') return netStatusPayload();
    return lastNetStatus || { online: false, mode: null, room: '', players: 1 };
  }

  function roomCode() {
    var input = document.getElementById('roomInput');
    if (typeof normalizeRoom === 'function') return normalizeRoom(input && input.value);
    return String(input ? input.value : '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  }

  function launchLabel() {
    if (BC.flags.queued) return enteredWorld ? '继续观战' : '进入观战';
    return enteredWorld ? '继续对战' : '开始对战';
  }

  function refreshConnection() {
    var status = connectionStatus();
    var room = status.room || '';
    var solo = !!BC.flags.solo31;
    var online = !!status.online;
    var joining = status.mode === 'mqtt' && connectionPending(status);
    var authority = status.canConfigure ? '你可切换模式与地图' : '房主控制模式与地图';
    var label = room ? '在线房间' : '单人训练';
    var detail = status.configError ? '地图同步失败，请取消后重试。'
      : joining ? online ? '正在同步共享地图…' : '正在连接…'
      : status.desync && online ? '正在重新同步地图…'
      : online ? BC.api.ui.roomPopulation() + ' · ' + authority : '本地战场';
    text('homeConnectionLabel', label);
    text('homeConnectionDetail', detail);
    text('onlineSessionName', room ? '房间 ' + room : label);
    text('onlineSessionStatus', detail);
    text('onlineHomeNote', online || room
      ? '返回首页不会断开当前房间，对局仍会继续。'
      : '可以从公开列表加入房间，也可以输入房间码。');
    text('pauseTitle', online || room ? '对局菜单' : '已暂停');
    text('pauseSessionNote', solo ? '返回首页将退出挑战。再次输入 1V31 可重新开始。' : online || room
      ? '联机对局仍在进行，返回首页会保留房间。'
      : '返回首页将保留当前地图与个人设置。');

    var blocked = loadingWorld() || worldBusy();
    var join = document.getElementById('onlineBtn');
    var create = document.getElementById('createBtn');
    var copy = document.getElementById('menuCopyRoom');
    var leave = document.getElementById('menuLeaveRoom');
    var connect = document.getElementById('homeRoomConnect');
    var invite = document.getElementById('homeRoomInvite');
    var hadJoinFocus = connect && connect.contains(document.activeElement);
    visible(connect, !room && !solo);
    visible(invite, !!room || solo);
    text('homeRoomCode', room);
    if (join) {
      const code=roomCode();
      const mismatch=!!(code && !room && !BC.api.solo31?.matches(code) && BC.api.roomLobby?.incompatible(code));
      join.disabled = solo || blocked || joining || !!room || !code || mismatch || typeof startOnline !== 'function';
      join.classList.toggle('version-mismatch', mismatch);
      join.setAttribute('aria-busy', joining ? 'true' : 'false');
      text('onlineBtn', mismatch ? '版本不同' : joining ? '加入中…' : '加入');
    }
    if (create) create.disabled = solo || blocked || joining || !!room || typeof createRoom !== 'function';
    var lobbyPlay = document.getElementById('lobbyPlay');
    if (lobbyPlay) {
      lobbyPlay.disabled = (!room && !solo) || joining || !canPlay();
      text('lobbyPlay', solo && blocked ? '准备中…' : launchLabel());
    }
    var input = document.getElementById('roomInput');
    if (input) input.disabled = solo || joining || !!room;
    if (copy) {
      copy.disabled = !room || copyBusy || typeof copyRoom !== 'function';
      copy.setAttribute('aria-busy', copyBusy ? 'true' : 'false');
      text('menuCopyRoom', copyBusy ? '复制中…'
        : room === copiedRoom && performance.now() < copiedUntil ? '已复制' : '复制');
      copy.setAttribute('aria-label', '复制房间码 ' + room);
    }
    if (leave) {
      visible(leave, solo || !!status.mode);
      leave.disabled = !solo && (!status.mode || typeof leaveOnline !== 'function');
      text('menuLeaveRoom', solo ? '退出挑战' : joining ? '取消连接' : '离开房间');
    }
    visible(document.getElementById('pauseRoom'), !!room);
    if (room && hadJoinFocus && screen === 'online') focus(copy && !copy.disabled ? copy : leave);
  }

  function refreshMatch() {
    var modes = BC.api.modes;
    var settings = BC.api.settings;
    var def = modes && modes.activeDef;
    var match = modes && typeof modes.matchState === 'function' ? modes.matchState() : null;
    var world = BC.api.world;
    var seed = world && typeof world.seed === 'function' ? world.seed() : settings ? settings.seed : null;
    var name = def ? def.name : '团队死斗';
    var team = match ? match.selfTeam : modes ? modes.localTeam : null;
    text('homeMapSeed', seed == null ? '加载中…' : String(seed >>> 0));
    text('pauseContext', name + (seed == null ? '' : ' · 种子 ' + (seed >>> 0)));
    const side = team === 'red' ? '红队' : team === 'blue' ? '蓝队'
      : def && def.teams === false ? '个人混战' : '未分配阵营';
    text('pauseTeam', BC.flags.queued ? '排队观战' : side);
    var teamEl = document.getElementById('pauseTeam');
    if (teamEl) teamEl.style.color = team === 'red' ? 'var(--mc-red)' : team === 'blue' ? 'var(--mc-blue)' : '';
    var red = match ? Math.max(0, Number(match.red) || 0) : 0;
    var blue = match ? Math.max(0, Number(match.blue) || 0) : 0;
    var score = def && def.teams === false
      ? (typeof kills !== 'undefined' ? kills : 0) + ' 击杀'
      : '红 ' + red + ' : 蓝 ' + blue;
    text('pauseScore', score);
  }

  function refreshProgress() {
    var loading = loadingWorld();
    var status = connectionStatus();
    var linking = connectionPending(status);
    var settings = BC.api.settings;
    var busy = worldBusy() || !!(settings && settings.busy) || linking;
    var starting = captureStarting();
    var dead = typeof alive !== 'undefined' && !alive;
    var ready = canPlay() && !starting;
    const entering = BC.flags.queued ? '正在进入观战…' : '正在进入战斗…';
    var progress = document.getElementById('homeProgress');
    if (play.disabled === ready) play.disabled = !ready;
    play.setAttribute('aria-busy', loading || busy || starting ? 'true' : 'false');
    resume.disabled = !canPlay() || starting;
    resume.setAttribute('aria-busy', starting ? 'true' : 'false');
    text('pauseResume', starting ? '进入中…' : BC.flags.queued ? '继续观战' : '继续游戏');
    var setupStart = document.getElementById('playSetupStart');
    if (setupStart) {
      setupStart.disabled = !ready;
      setupStart.setAttribute('aria-busy', starting ? 'true' : 'false');
      text('playSetupStart', starting ? '进入中…' : busy ? '准备中…' : launchLabel());
    }
    if (progress) {
      progress.hidden = !loading && !busy;
      var percentage = /(?:Building|Rebuilding|构建地图)\s+(\d+)%/i.exec(play.textContent);
      if (percentage) progress.value = Math.min(100, Number(percentage[1]));
      else progress.removeAttribute('value');
    }
    if (!loading && !busy) text('play', starting ? '进入中…' : dead ? '复活中…'
      : BC.flags.playerRepairBlocked ? '等待空间'
      : launchLabel());
    else if (!loading && linking) text('play', status.configError ? '连接异常' : '连接中…');
    text('homeLoadHint', loading ? '正在生成战场…'
      : linking ? status.configError ? '房间连接失败，请取消后重试。'
        : '正在连接房间…'
      : busy ? '正在切换地图…'
      : starting ? entering
      : dead ? '等待复活…'
      : BC.flags.playerRepairBlocked ? '正在脱离障碍…'
      : captureDenied ? '未成功锁定鼠标，请再次点击「' + launchLabel() + '」。'
      : '');
    text('pauseInputHint', starting ? entering
      : !canPlay() ? '等待地图就绪或复活…'
      : captureDenied ? '未成功锁定鼠标，请再次点击「' + resume.textContent + '」。'
      : BC.api.touch && BC.api.touch.enabled ? ''
      : BC.flags.queued ? '按 Esc 也可继续观战。' : '按 Esc 也可直接返回战斗。');
  }

  function refresh() {
    refreshProfile();
    refreshConnection();
    refreshMatch();
    refreshProgress();
    return true;
  }

  BC.api.menus = {
    showHome: showHome, showPause: showPause, hide: hide, canPlay: canPlay,
    openSettings: openSettings, closeSettings: closeSettings, handleEscape: handleEscape,
    notifyGameplayStarted: notifyGameplayStarted, refresh: refresh, refreshConnection,
    get state() {
      return Object.freeze({
        screen: screen, hasPlayed: !!BC.flags.hasPlayed, settingsReturn: settingsReturn,
        settingsTab: settingsTab, open: screen !== 'game', ready: !loadingWorld(),
        busy: worldBusy() || play.disabled, capturePending: captureStarting()
      });
    }
  };

  document.addEventListener('click', function (event) {
    var button = event.target.closest && event.target.closest('button');
    if (!button || button.disabled || !button.closest('.bc-menu') || button.closest('[hidden], [inert]')) return;
    if (button.hasAttribute('data-menu-home')) showHome(true);
    else if (button.hasAttribute('data-settings-back')) closeSettings();
    else if (button.hasAttribute('data-menu-back')) pageBack();
    else if (button.hasAttribute('data-menu-play') && (screen === 'play' || screen === 'online') && canPlay() && !captureStarting()) {
      captureDenied = typeof lockPointer !== 'function' || lockPointer() === false;
      refresh();
    }
    else if (button.dataset.menuOpen) openPage(button.dataset.menuOpen, button);
    else if (button.dataset.settingsTab) setSettingsTab(button.dataset.settingsTab, false);
  });
  resume.addEventListener('click', resumeGame);
  play.addEventListener('click', function () { captureDenied = false; refresh(); });
  document.getElementById('menuCopyRoom').addEventListener('click', function () {
    if (typeof copyRoom !== 'function' || copyBusy) return;
    var code = connectionStatus().room;
    copyBusy = true;
    var task = copyRoom();
    refreshConnection();
    Promise.resolve(task).then(function (success) {
      copyBusy = false;
      if (success) { copiedRoom = code; copiedUntil = performance.now() + 1600; }
      refreshConnection();
    }, function () { copyBusy = false; refreshConnection(); });
  });
  document.getElementById('menuLeaveRoom').addEventListener('click', function () {
    if (BC.flags.solo31) BC.api.solo31.leave();
    else if (typeof leaveOnline === 'function') leaveOnline();
    refresh();
    focus(screen === 'online' ? document.getElementById('createBtn') : play);
  });
  var roomInput = document.getElementById('roomInput');
  if (roomInput) {
    roomInput.addEventListener('input', function () {
      roomInput.removeAttribute('aria-invalid');
      text('roomHint', '所有房间都公开，也可以凭房码直达。');
      refreshConnection();
    });
    roomInput.addEventListener('paste', function (event) {
      if (!event.clipboardData || typeof normalizeRoom !== 'function') return;
      event.preventDefault();
      roomInput.value = normalizeRoom(event.clipboardData.getData('text'));
      roomInput.dispatchEvent(new Event('input', { bubbles: true }));
      if (!roomInput.value) {
        roomInput.setAttribute('aria-invalid', 'true');
        text('roomHint', '请粘贴有效的房间码或包含 ?room= 的链接。');
      }
    });
    roomInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && (event.isComposing || event.repeat)) { event.preventDefault(); return; }
      if (event.key === 'Enter' && document.getElementById('onlineBtn').disabled) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!roomCode()) {
          roomInput.setAttribute('aria-invalid', 'true');
          text('roomHint', '请输入房间码，或点击创建房间。');
        }
      }
    });
  }
  var playerNameInput = document.getElementById('nameInput');
  if (playerNameInput) {
    BC.on('playerNameChanged', refreshProfile);
    playerNameInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) playerNameInput.blur();
    });
    playerNameInput.addEventListener('blur', function () {
      if (typeof playerName !== 'undefined') playerNameInput.value = playerName;
    });
  }

  document.addEventListener('keydown', function (event) {
    if (screen === 'game' || event.isComposing || event.target.closest?.('dialog[open]')) return;
    var tab = event.target.closest && event.target.closest('[data-settings-tab]');
    if (tab && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(event.key) >= 0) {
      var index = tabButtons.indexOf(tab);
      if (event.key === 'Home') index = 0;
      else if (event.key === 'End') index = tabButtons.length - 1;
      else index = (index + (event.key === 'ArrowRight' ? 1 : -1) + tabButtons.length) % tabButtons.length;
      event.preventDefault();
      setSettingsTab(tabButtons[index].dataset.settingsTab, true);
      return;
    }
    if (event.key !== 'Tab') return;
    var root = roots[screen];
    if (!root) return;
    var controls = Array.prototype.slice.call(root.querySelectorAll('button, input, select, textarea, summary, a[href], [tabindex]'))
      .filter(function (el) { return !el.disabled && el.tabIndex >= 0 && !el.closest('[hidden], [inert], dialog:not([open])') && el.getClientRects().length; });
    if (!controls.length) { event.preventDefault(); focus(document.getElementById(titles[screen])); return; }
    var first = controls[0], last = controls[controls.length - 1];
    var active = document.activeElement;
    if (controls.indexOf(active) < 0 || (!event.shiftKey && active === last) || (event.shiftKey && active === first)) {
      event.preventDefault();
      focus(event.shiftKey ? last : first);
    }
  }, true);

  function captureChanged() {
    if (!document.pointerLockElement && !document.fullscreenElement && !captureStarting()) releaseDestination = null;
    refresh();
  }
  document.addEventListener('pointerlockchange', captureChanged);
  document.addEventListener('fullscreenchange', captureChanged);
  document.addEventListener('pointerlockerror', function () { captureDenied = true; refresh(); });
  if (typeof MutationObserver === 'function') {
    new MutationObserver(function () { refreshProgress(); }).observe(play, {
      childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['disabled']
    });
    var roster = document.getElementById('chars');
    if (roster) new MutationObserver(refreshProfile).observe(roster, {
      subtree: true, attributes: true, attributeFilter: ['class']
    });
  }
  if (typeof BC.on === 'function') {
    BC.on('worldWillReset', function () { enteredWorld = false; });
    ['worldReady', 'worldReset', 'worldBusyChanged', 'modeChanged', 'settingsChanged', 'respawn', 'death'].forEach(function (name) {
      BC.on(name, refresh, 40);
    });
    BC.on('netStatus', function (status) {
      if (status.room && status.online && !connectionPending(status) &&
          (!lastNetStatus || lastNetStatus.room !== status.room || connectionPending(lastNetStatus))) {
        text('roomHint', '已连接房间 ' + status.room + '。');
      }
      lastNetStatus = status;
      refresh();
    }, 40);
    BC.on('frame', function (dt, now) {
      if (screen !== 'game' && now - lastRefresh >= 400) { lastRefresh = now; refresh(); }
    }, 40);
  }

  buildPortraits();
  wireCharacterChooser();
  setSettingsTab(settingsTab, false);
  activate('home', false);
  refresh();
})();
