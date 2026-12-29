/* Optional local video shortcut. No file handles, URLs or video data leave the browser. */
'use strict';
(function () {
  const byId = id => document.getElementById(id);
  const panel = byId('settingsBoss'), screen = byId('bossScreen');
  const enabled = byId('bossEnabled'), picker = byId('bossFile'), bind = byId('bossBind');
  const info = byId('bossFileInfo'), hint = byId('bossBindHint');
  const touch = BC.api.touch.enabled;
  byId('bossShortcut').hidden = touch;
  byId('bossTouchHint').hidden = !touch;
  const storeKey = 'blockcraft.boss.v1';
  let prefs;
  try { prefs = JSON.parse(localStorage.getItem(storeKey)); } catch { /* private browsing */ }
  if (!prefs || typeof prefs !== 'object') prefs = {};
  const usableKey = code => /^(F[2-47-9]|F10|Key[A-Z]|Backquote|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Minus|Equal|Insert|Home|End|PageUp|PageDown|Pause)$/.test(code) &&
    !GAMEPLAY_KEYS.has(code);
  let key = usableKey(prefs.key) ? prefs.key : 'F8';
  let cover = prefs.cover === true, clip = null, pending = false, rebinding = false;
  let resumePlay = false, enteredFullscreen = false, title, favicon;
  enabled.checked = prefs.enabled === true;
  const ready = () => enabled.checked && !!clip && !clip.error && !pending;

  BC.style('bc-media-settings', `
    #settingsTabs button { flex: none; min-block-size: 44px; }
    #settingsTabs [aria-selected="true"] { position: relative; }
    #settingsTabs [aria-selected="true"]::after {
      content: ""; position: absolute; inset: auto 12px 4px; border-block-end: 2px solid currentColor;
    }
    @media (max-width: 680px) {
      #settingsTabs { gap: 2px; }
      #settingsTabs button { padding-inline: 9px; }
    }
    #settingsBoss, #settingsAudio { max-inline-size: 660px; min-inline-size: 0; }
    #settingsBoss #bossOptions { margin-block-start: 0; }
    #settingsBoss .bcs-gesture-copy { display: grid; }
    .bc-media-row:not([hidden]) {
      display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px;
      padding-block: 8px; border-block-end: 1px solid var(--mc-line);
      color: var(--mc-ink); font-size: 14px; font-weight: 600;
    }
    .bc-media-copy { flex: 1 1 150px; min-inline-size: 0; }
    .bc-media-copy h3 { font: inherit; }
    .bc-media-copy .bcs-note { font-weight: 400; overflow-wrap: anywhere; }
    .bc-media-row .bcs-seg { margin-inline-start: auto; }
    .bc-media-row .bcs-seg button { flex: none; min-inline-size: 92px; }
    .bc-media-row .ui-btn { min-block-size: 44px; padding-inline: 14px; }
    .bc-media-row + .bcs-note { margin-block-start: 12px; }
    #bossBind { min-inline-size: 92px; }
    #bossScreen {
      position: fixed; inset: 0; padding: 0; margin: 0; border: 0; background: black;
      inline-size: 100%; block-size: 100%; max-inline-size: none; max-block-size: none;
      touch-action: none; overscroll-behavior: contain; cursor: none; -webkit-touch-callout: none;
    }
    #bossScreen::backdrop { background: black; overflow: hidden; overscroll-behavior: contain; }
    #bossScreen :is(video, canvas) {
      position: absolute; inset: 0; display: block; width: 100%; height: 100%;
      object-fit: contain; pointer-events: none; background: black;
    }
    #bossScreen.cover :is(video, canvas) { object-fit: cover; }
    #bossScreen video::-webkit-media-controls { display: none !important; }
    @container settings (max-width: 440px) {
      #settingsBoss .bc-media-copy { flex-basis: 100%; }
      .bc-media-row .bcs-seg button { min-inline-size: 0; padding-inline: 10px; }
    }
    @media (orientation: landscape) and (max-height: 365px) {
      @container settings (min-width: 500px) {
        body:not(.touch-ui) #bossOptions:not([hidden]) {
          display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); column-gap: 20px;
        }
        #bossOptions > :is(:first-child, p) { grid-column: 1 / -1; }
        #bossOptions .bc-media-row { padding-block: 3px; gap: 6px; }
        #bossOptions .bcs-seg button { min-inline-size: 80px; }
        #bossOptions #bossBind { min-inline-size: 58px; }
        #bossOptions #bossBindHint { font-size: 11px; }
        #bossOptions > p { margin-block-start: 6px; }
      }
    }
  `);

  function save() {
    try { localStorage.setItem(storeKey, JSON.stringify({ enabled: enabled.checked, key, cover })); }
    catch { /* settings remain usable for this visit */ }
  }

  // Wait for the transaction, not just the request: storage quotas may abort
  // a write after the request succeeded. Keep only one copy per browser.
  function library(action, value) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(storeKey, 1);
      open.onupgradeneeded = () => open.result.createObjectStore('clips');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        try {
          const tx = db.transaction('clips', action === 'get' ? 'readonly' : 'readwrite');
          const clips = tx.objectStore('clips');
          const req = action === 'put' ? clips.put(value, 'video') : clips[action]('video');
          tx.oncomplete = () => resolve(req.result);
          tx.onabort = () => reject(tx.error);
        } catch (error) { reject(error); }
        finally { db.close(); }
      };
    });
  }

  function label() {
    bind.textContent = rebinding ? '按下新键…' : key.replace(/^Key/, '');
    hint.textContent = rebinding ? '按 Esc 取消' : '点击改键，播放和返回用同一个键';
  }

  function refresh() {
    byId('bossOptions').hidden = !enabled.checked;
    byId('bossImport').disabled = byId('bossRemove').disabled = pending;
    byId('bossImport').textContent = clip ? '更换视频' : '导入视频';
    byId('bossRemove').hidden = !clip;
    byId('bossCover').setAttribute('aria-pressed', String(cover));
    byId('bossContain').setAttribute('aria-pressed', String(!cover));
    screen.classList.toggle('cover', cover);
    if (!touch && ready()) window.addEventListener('keydown', shortcut, true);
    else window.removeEventListener('keydown', shortcut, true);
    if (BC.api.touch?.enabled && BC.readyFired) {
      if (touchState.editing) touchEditSet(touchUI.editSet);
      else touchRefreshButtons(true);
    }
  }

  function release(video) {
    if (!video) return;
    video.onerror = null;
    screen.replaceChildren();
    video.pause();
    URL.revokeObjectURL(video.src);
    video.removeAttribute('src');
    video.load();
    video.remove();
  }

  // Prepare a different starting frame *before* the next button press.
  function cue(video) {
    video.currentTime = Math.random() * video.duration / 2;
  }

  // Some GPU drivers decode NV12 correctly but composite a completely black
  // image. Only use a CPU-backed display if the very same frame has visible
  // pixels in system memory. A genuine dark scene is not evidence of failure.
  function checkDisplay(video) {
    if (!window.VideoFrame || !video.requestVideoFrameCallback) return;
    const canvas = document.createElement('canvas');
    const paint = canvas.getContext('2d', { willReadFrequently: true, alpha: false });
    canvas.width = 16;
    canvas.height = 10;
    const visible = () => paint.getImageData(0, 0, 16, 10).data.some((v, i) => i % 4 !== 3 && v > 12);
    let bytes, busy = false, tested = false, last = -Infinity, callback = 0;
    async function draw(now) {
      if (busy || tested || clip !== video || video.readyState < 2) return;
      if (!video.paused && now - last < 32) { schedule(); return; }
      busy = true;
      last = now;
      let frame, copy;
      try {
        frame = new VideoFrame(video);
        if (frame.format !== 'NV12') { canvas.remove(); tested = true; return; }
        if (!canvas.isConnected) {
          paint.drawImage(video, 0, 0, 16, 10);
          if (visible()) { tested = true; return; }
        }
        const length = frame.allocationSize();
        if (bytes?.length !== length) bytes = new Uint8Array(length);
        const layout = await frame.copyTo(bytes);
        if (clip !== video) return;
        // On affected drivers the interleaved colour plane itself contains
        // unrelated texture data. Use just luminance in the emergency path.
        bytes.fill(128, layout[1].offset);
        copy = new VideoFrame(bytes, { format: frame.format, layout, timestamp: frame.timestamp,
          codedWidth: frame.visibleRect.width, codedHeight: frame.visibleRect.height, colorSpace: frame.colorSpace });
        if (!canvas.isConnected) {
          paint.drawImage(copy, 0, 0, 16, 10);
          if (!visible()) return;
          const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
          canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
          canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
          screen.append(canvas);
        }
        paint.drawImage(copy, 0, 0, canvas.width, canvas.height);
      } catch { canvas.remove(); tested = true; }
      finally {
        frame?.close();
        copy?.close();
        busy = false;
        schedule();
      }
    }
    function schedule() {
      if (tested || callback || video.paused || clip !== video) return;
      callback = video.requestVideoFrameCallback(now => { callback = 0; draw(now); });
    }
    video.onseeked = () => draw(performance.now());
    video.onplaying = schedule;
    if (!video.seeking) draw(performance.now());
  }

  function prepare(file) {
    return new Promise((resolve, reject) => {
      const video = document.createElement('video');
      video.width = 1280;
      video.height = 720;
      video.loop = true;
      video.playsInline = true;
      video.disablePictureInPicture = true;
      video.disableRemotePlayback = true;
      video.preload = 'auto';
      video.setAttribute('playsinline', '');
      const timer = setTimeout(() => finish(false), 12000);
      function finish(valid) {
        clearTimeout(timer);
        video.onloadedmetadata = video.onerror = null;
        if (valid) { cue(video); resolve(video); }
        else { release(video); reject(new Error('video')); }
      }
      video.onerror = () => finish(false);
      video.onloadedmetadata = () => finish(Number.isFinite(video.duration) && video.duration > 0 && video.videoWidth > 0);
      video.src = URL.createObjectURL(file);
    });
  }

  const empty = '导入后仅保存在本机浏览器。';
  async function load(file) {
    pending = true;
    refresh();
    info.textContent = '正在读取视频…';
    try {
      const saved = file || await library('get');
      if (!saved) { info.textContent = empty; return; }
      const next = await prepare(saved);
      release(clip);
      clip = next;
      screen.append(clip);
      checkDisplay(clip);
      clip.onerror = () => {
        info.textContent = '视频无法播放，请更换为浏览器支持的文件。';
        if (!screen.open) refresh();
      };
      refresh();
      const name = saved.name || '本地视频';
      info.textContent = name + ' · ' + (file ? '正在保存' : '已保存');
      if (file) {
        try { await library('put', file); info.textContent = name + ' · 已保存'; }
        catch {
          info.textContent = name + ' · 仅本次有效，浏览器无法保存。';
          try { await library('delete'); } catch { /* storage unavailable */ }
        }
      }
    } catch {
      info.textContent = (clip ? '仍使用原视频。' : '') + '无法读取，请选择可播放的视频文件。';
    } finally {
      pending = false;
      refresh();
    }
  }

  function show() {
    if (!ready() || screen.open || touchState.editing) return;
    resumePlay = BC.flags.menuScreen === 'game';
    enteredFullscreen = !touchIsFullscreen() && !touchUsesAppDisplay();
    BC.flags.bossActive = true;
    BC.emit('bossChange', true);
    if (resumePlay) pauseGameplayInput();
    title = document.title;
    document.title = '视频';
    const icon = document.querySelector('link[rel="icon"]');
    if (icon) { favicon = icon.href; icon.href = 'data:,'; }
    screen.showModal();
    clip.muted = false;
    const playing = clip;
    playing.play().catch(() => {
      if (!screen.open || clip !== playing) return;
      playing.muted = true;
      playing.play().catch(() => { /* retain the opaque layer until explicit return */ });
    });
    if (enteredFullscreen) touchRequestFullscreen();
  }

  function hide() {
    if (!screen.open) return;
    clip.pause();
    screen.close();
    document.title = title;
    const icon = document.querySelector('link[rel="icon"]');
    if (icon && favicon) icon.href = favicon;
    BC.flags.bossActive = false;
    BC.emit('bossChange', false);
    if (!clip.error) cue(clip);
    refresh();
    BC.api.menus.refresh();
    if (resumePlay && BC.flags.menuScreen === 'pause') BC.api.menus.handleEscape({ code: 'Escape' });
    else if (enteredFullscreen && touchIsFullscreen()) touchToggleFullscreen();
  }

  function shortcut(e) {
    if (rebinding || e.isComposing || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.code !== key) {
      if (screen.open) e.stopImmediatePropagation();
      return;
    }
    if (!screen.open && (touchState.editing || isInputEditable(e.target) && !/^F\d+$/.test(key))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) screen.open ? hide() : show();
  }

  screen.addEventListener('cancel', e => e.preventDefault());
  screen.addEventListener('contextmenu', e => e.preventDefault());
  // Count chords, not individual finger lifts. Reject a fourth finger, a
  // pinch, two ordinary double taps, or another touch still held from play.
  let chord, firstAt = -Infinity;
  function resetChord() { chord = null; firstAt = -Infinity; }
  screen.addEventListener('close', resetChord);
  screen.addEventListener('touchcancel', resetChord);
  if (touch) for (const type of ['touchstart', 'touchmove', 'touchend']) {
    screen.addEventListener(type, e => {
      if (e.cancelable) e.preventDefault();
      const now = performance.now();
      if (type === 'touchstart' && !chord) chord = { at: now, starts: new Map(), max: 0, invalid: false };
      if (!chord) return;
      for (const t of e.changedTouches) {
        if (type === 'touchstart') chord.starts.set(t.identifier, [t.clientX, t.clientY]);
        const from = chord.starts.get(t.identifier);
        if (!from || Math.hypot(t.clientX - from[0], t.clientY - from[1]) > 32) chord.invalid = true;
      }
      chord.max = Math.max(chord.max, e.touches.length);
      if (e.touches.length) return;
      const valid = !chord.invalid && chord.max === 3 && chord.starts.size === 3 && now - chord.at <= 400;
      chord = null;
      if (valid && now - firstAt <= 650) { resetChord(); hide(); }
      else firstAt = valid ? now : -Infinity;
    }, { passive: false });
  }

  enabled.addEventListener('change', () => {
    save();
    refresh();
    if (enabled.checked && !clip && !pending) load();
  });
  byId('bossImport').addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => {
    const file = picker.files[0];
    picker.value = '';
    if (file && !pending) load(file);
  });
  byId('bossRemove').addEventListener('click', async () => {
    pending = true;
    release(clip);
    clip = null;
    refresh();
    try { await library('delete'); info.textContent = empty; }
    catch { info.textContent = '已移除本次视频，无法清除浏览器存储。'; }
    pending = false;
    refresh();
  });
  for (const id of ['bossContain', 'bossCover']) {
    byId(id).addEventListener('click', () => { cover = id === 'bossCover'; save(); refresh(); });
  }
  function endBind() {
    rebinding = false;
    window.removeEventListener('keydown', capture, true);
    label();
  }
  function capture(e) {
    if (!rebinding || panel.hidden || !enabled.checked || document.activeElement !== bind) { endBind(); return; }
    if (e.code === 'Tab') { endBind(); return; }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.code === 'Escape') { endBind(); return; }
    if (e.repeat || e.isComposing) return;
    if (!usableKey(e.code) || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) {
      hint.textContent = '按键冲突或不可用，请换一个单键。Esc 取消';
      return;
    }
    key = e.code;
    save();
    endBind();
  }
  if (!touch) {
    bind.addEventListener('click', () => {
      bind.focus();
      rebinding = true;
      label();
      window.addEventListener('keydown', capture, true);
    });
    bind.addEventListener('blur', endBind);
    label();
  }
  BC.api.boss = { show, get ready() { return ready(); } };
  refresh();
  if (enabled.checked) load();
})();
