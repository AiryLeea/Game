/* Room microphone. Capture only follows an explicit gesture. Encode once per
   speaker, never once per recipient. The network centre never decodes transit audio. */
'use strict';
(function () {
  const transport = BC.api.voiceNet, byId = id => document.getElementById(id);
  const listen = byId('voiceListen'), hud = byId('voiceHud'), self = byId('voiceSelf');
  const buttons = [[touchUI.buttons.voice, true, '队伍'], [touchUI.buttons.voiceAll, false, '全房']];
  const holds = new Map();
  const storage = 'blockcraft.voice.v1';
  let hold = !touchState.enabled, team = true, current = null, label = '';
  let canEncode = false, canDecode = false, lastGrouped;
  const speakers = new Map();
  const encodeConfig = { codec: 'opus', sampleRate: 16000, numberOfChannels: 1, bitrate: 20000 };
  const decodeConfig = { codec: 'opus', sampleRate: 48000, numberOfChannels: 1 };
  const available = () => net.mode === 'mqtt' && net.online;
  const teams = () => NET_TEAM_MODES.has(available() ? net.matchMode : BC.api.modes?.active);
  const listening = () => listen.checked && !BC.flags.bossActive && !document.hidden &&
    !BC.settings.muted && BC.settings.volume > 0;
  try {
    const value = JSON.parse(localStorage.getItem(storage));
    if (typeof value?.hold === 'boolean') hold = value.hold;
    listen.checked = value?.listen !== false;
  } catch { /* use device defaults */ }

  BC.style('bc-room-voice', `
    #voiceSettings .bcs-note { margin-block-start: 8px; }
    #voiceSettings .bcs-gesture-copy .bcs-note { margin: 0; }
    #voiceSettings button:disabled { opacity: .46; cursor: default; }
    #voiceHud {
      position: fixed; z-index: 32; pointer-events: none; max-inline-size: 170px;
      top: calc(max(16px, var(--bc-safe-top)) + 228px); left: max(16px, env(safe-area-inset-left));
      color: var(--mc-ink); font: 600 13px/1.35 var(--mc-font);
    }
    #voiceSpeaker:not(:empty) {
      display: block; inline-size: fit-content; max-inline-size: 100%; margin-block-end: 4px;
      background: var(--mc-bg); border-radius: 8px; padding: 5px 9px;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    #voiceSelf {
      display: inline-flex; margin-block-end: 5px; border-radius: 9px; background: rgb(18 21 27 / 92%);
      box-shadow: 0 3px 9px #04070c29, inset 0 0 0 1px var(--mc-line);
    }
    #voiceSelf > span { display: flex; align-items: center; gap: 6px; padding-inline: 9px; height: 38px; border-radius: 9px; }
    #voiceSelf kbd { display: grid; place-items: center; width: 20px; height: 20px; font: 600 13px/1 var(--mc-font);
      border: 1px solid rgb(255 255 255 / 38%); border-radius: 5px; background: rgb(255 255 255 / 8%); }
    #voiceSelf svg { width: 17px; height: 17px; fill: currentColor; }
    #voiceHud[data-live=true] .voice-talk { color: var(--mc-cta-ink); background: var(--mc-cta-bg); }
    #voiceHud[data-live=true] .voice-talk kbd { border-color: #171a203b; background: #14151c0d; }
    #voiceHud[data-live=true] .tc-mic-off, #voiceHud[data-grouped=false] .voice-route :is(kbd,svg) { display: none; }
    #voiceHud[data-team=false] .voice-route { color: #ffda91; }
    body.touch-ui #voiceHud {
      top: calc(max(10px, var(--bc-safe-top)) + 36px + var(--mic-size,44px));
      left: calc(max(12px, env(safe-area-inset-left)) + 122px);
      max-inline-size: min(132px, 20dvw); font-size: 12px;
    }
    body.touch-ui #voiceSelf { display: none !important; }
    @container settings (min-width: 512px) {
      #settingsAudio:not([hidden]) {
        display: grid; grid-template-columns: minmax(180px, .85fr) minmax(296px, 1fr);
        column-gap: 24px; max-inline-size: 860px;
      }
      #voiceSettings { margin: 0; }
      #voiceSettings .bc-media-row { padding-block: 4px; }
      #voiceSettings .bcs-seg { gap: 4px; }
      #voiceSettings .bcs-seg button { min-inline-size: 84px; }
    }
  `);

  self.innerHTML = `<span class="voice-talk"><kbd>T</kbd>${touchIcon('voice')}</span>
    <span class="voice-route"><kbd>Y</kbd><b></b><svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 8h16l-4-4m4 12H4l4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg></span>`;
  function refresh() {
    const online = available(), grouped = teams(), selected = current?.team ?? (grouped && team);
    const route = selected ? '队伍' : '全房';
    const live = !!current?.live, waiting = !!current && !live;
    const key = [online, grouped, selected, live, waiting, hold, listen.checked, touchState.editing,
      BC.flags.menuScreen, transport.ready].join(':');
    if (label === key) return;
    label = key;
    byId('voiceToggle').setAttribute('aria-pressed', String(!hold));
    byId('voiceHold').setAttribute('aria-pressed', String(hold));
    byId('voiceHelp').textContent = touchState.enabled
      ? (hold ? '按住对应的麦克风说话，松开关麦。' : '点麦克风开麦，再点亮着的键关麦。') +
        (grouped ? '点另一个键直接换频道。' : '个人模式仅有全房麦。')
      : (hold ? '按住 T 说话，松开关麦。' : '按 T 开关麦克风。') +
        (grouped ? '按 Y 切换队伍和全房。' : '个人模式仅有全房麦。');
    hud.hidden = !online || BC.flags.menuScreen !== 'game' || touchState.editing;
    hud.dataset.live = String(live);
    hud.dataset.team = String(selected);
    hud.dataset.grouped = String(grouped);
    self.querySelector('b').textContent = waiting ? '连接中' : route;
    self.setAttribute('aria-label', `${route}，${waiting ? '正在开麦' : live ? '开麦中' : '已关麦'}${grouped ? '，Y 切换频道' : ''}`);
    for (const [button, isTeam, name] of buttons) {
      if (!button) continue;
      const active = live && selected === isTeam, pending = waiting && selected === isTeam;
      button.classList.toggle('on', active);
      button.setAttribute('aria-pressed', String(active));
      button.setAttribute('aria-busy', String(pending));
      button.setAttribute('aria-label', `${name}语音，${hold ? '按住说话' : active ? '点按关麦' : '点按说话'}`);
      button.querySelector('span').textContent = pending ? '连接中' : name;
    }
    if (touchState.enabled) {
      if (lastGrouped !== grouped) touchLayout();
      lastGrouped = grouped;
      if (BC.readyFired) touchRefreshButtons(true);
    }
  }

  // One worklet outputs 20 ms of mono PCM per message. The audio thread
  // advances the sample clock independently of the 3D render loop.
  function installProcessor() {
    class Mic extends AudioWorkletProcessor {
      constructor() {
        super();
        this.i = this.phase = this.sum = this.n = this.energy = this.tail = 0;
        this.frame = new Float32Array(320);
        this.route = 0;
        this.port.onmessage = ({data}) => {
          if (data === 'stop') { this.done = true; return; }
          // Discard a partially filled frame at the audience boundary.
          this.route = data;
          this.i = this.phase = this.sum = this.n = this.energy = this.tail = 0;
        };
      }
      process(inputs) {
        if (this.done) return false;
        const input = inputs[0][0];
        if (!input) return true;
        for (let i = 0; i < input.length; i++) {
          this.sum += input[i];
          this.n++;
          this.phase += 16000;
          if (this.phase < sampleRate) continue;
          this.phase -= sampleRate;
          const sample = this.sum / this.n;
          this.n = this.sum = 0;
          this.frame[this.i++] = sample;
          this.energy += sample * sample;
          if (this.i !== 320) continue;
          if (this.energy > .0013) this.tail = 14;
          if (this.tail > 0) {
            this.tail--;
            this.port.postMessage({ time: currentTime, route: this.route, samples: this.frame }, [this.frame.buffer]);
            this.frame = new Float32Array(320);
          }
          this.i = this.energy = 0;
        }
        return true;
      }
    }
    registerProcessor('bc-mic', Mic);
  }
  const modules = new WeakMap();
  function prepare(ctx) {
    if (modules.has(ctx)) return modules.get(ctx);
    const blob = new Blob(['(', installProcessor.toString(), ')()'], { type: 'text/javascript' });
    const url = URL.createObjectURL(blob);
    const task = ctx.audioWorklet.addModule(url).catch(error => { modules.delete(ctx); throw error; })
      .finally(() => URL.revokeObjectURL(url));
    modules.set(ctx, task);
    return task;
  }

  // G.711 µ-law is the shared fallback on browsers without WebCodecs Opus.
  function narrow(samples) {
    const buf = new Uint8Array(160);
    for (let i = 0; i < buf.length; i++) {
      const sample = (samples[i * 2] + samples[i * 2 + 1]) * 16384;
      const n = Math.min(32635, Math.abs(sample)) + 132;
      const power = 24 - Math.clz32(n);
      buf[i] = ~((sample < 0 ? 128 : 0) | (power << 4) | ((n >> (power + 3)) & 15));
    }
    return buf;
  }
  const expand = Float32Array.from({ length: 256 }, (_, i) => {
    const bits = ~i, n = (132 + ((bits & 15) << 3)) << ((bits >> 4) & 7);
    return (bits & 128 ? 132 - n : n - 132) / 32768;
  });

  function encode(mic, frame) {
    if (current !== mic || !mic.live || frame.route !== mic.route || BC.flags.bossActive || document.hidden ||
        mic.ctx.currentTime - frame.time > .16 || !transport.ready) return;
    if (canEncode && transport.useOpus(mic.team)) {
      try {
        if (!mic.encoder) {
          const route = mic.route, audience = mic.team;
          mic.encoder = new AudioEncoder({
            output(chunk) {
              if (current !== mic || route !== mic.route || !mic.live || !transport.ready || document.hidden || BC.flags.bossActive) return;
              const bytes = new Uint8Array(chunk.byteLength);
              chunk.copyTo(bytes);
              transport.transmit(bytes, true, audience);
            },
            error() { if (current === mic && route === mic.route) canEncode = false; }
          });
          mic.encoder.configure(encodeConfig);
        }
        if (mic.encoder.encodeQueueSize > 3) return;
        const data = new AudioData({ format: 'f32', numberOfFrames: 320, numberOfChannels: 1,
          sampleRate: 16000, timestamp: Math.round(frame.time * 1e6), data: frame.samples });
        try { mic.encoder.encode(data); } finally { data.close(); }
        return;
      } catch { canEncode = false; }
    }
    transport.transmit(narrow(frame.samples), false, mic.team);
  }

  function retireEncoder(mic) {
    if (mic.encoder && mic.encoder.state !== 'closed') mic.encoder.close();
    mic.encoder = null;
  }

  function closeMic() {
    const mic = current;
    current = null;
    holds.clear();
    if (!mic) return;
    mic.live = false;
    for (const track of mic.stream?.getTracks() || []) track.stop();
    mic.source?.disconnect();
    if (mic.node) {
      mic.node.port.onmessage = null;
      mic.node.port.postMessage('stop');
      mic.node.disconnect();
    }
    retireEncoder(mic);
    refresh();
  }

  function canUseTeam() {
    if (!teams()) return false;
    if (!netIsQueued() && netTeamFor(net.id)) return true;
    toast(touchState.enabled ? '还没有队伍，请点「全房」说话' : '还没有队伍，按 Y 切到全房');
    return false;
  }

  function switchChannel(isTeam) {
    if (teams()) team = isTeam;
    const mic = current;
    if (mic && mic.team !== isTeam) {
      // Keep the live capture and its permission. Neither queued PCM nor
      // delayed Opus output may cross a switch, even team -> room -> team.
      mic.team = isTeam;
      if (mic.node) mic.node.port.postMessage(++mic.route);
      retireEncoder(mic);
      transport.warm(isTeam);
    }
    refresh();
  }

  async function openMic(source) {
    if (!transport.ready) { toast('语音尚未接通，请确认网络中心已更新'); return; }
    const ctx = audio(true);
    if (!navigator.mediaDevices?.getUserMedia || !ctx?.audioWorklet) {
      toast('请用支持麦克风的浏览器打开 HTTPS 游戏网址');
      return;
    }
    const mic = current = { ctx, sourceId: source, team: team && teams(), route: 0, live: false };
    refresh();
    try {
      transport.warm(mic.team);
      const stream = await navigator.mediaDevices.getUserMedia({ video: false, audio: {
        echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1
      } });
      // A permission prompt may outlive the press, room or tab. Never attach
      // a late stream to the next request, even if the same key is held again.
      if (current !== mic) { stream.getTracks().forEach(track => track.stop()); return; }
      mic.stream = stream;
      stream.getAudioTracks()[0].onended = () => { if (current === mic) closeMic(); };
      await prepare(ctx);
      if (current !== mic) return;
      if (!transport.ready || document.hidden || BC.flags.bossActive || BC.flags.menuScreen !== 'game') {
        closeMic();
        return;
      }
      mic.node = new AudioWorkletNode(ctx, 'bc-mic', { numberOfInputs: 1, numberOfOutputs: 0,
        channelCount: 1, channelCountMode: 'explicit' });
      mic.node.port.onmessage = e => encode(mic, e.data);
      mic.source = ctx.createMediaStreamSource(stream);
      mic.source.connect(mic.node);
      mic.live = true;
      refresh();
    } catch (error) {
      if (current !== mic) return;
      closeMic();
      toast(error.name === 'NotAllowedError' ? '麦克风已被拒绝，请在浏览器的网站权限中允许' :
        error.name === 'NotFoundError' ? '没有找到麦克风' : '无法打开麦克风，请检查设备后重试');
    }
  }

  function press(down, source, direct) {
    if (!down) {
      if (!hold || !holds.delete(source) || current?.sourceId !== source) return;
      if (!holds.size) { closeMic(); return; }
      // With two fingers down the most recent one owns the live mic.
      const [last, previous] = Array.from(holds).at(-1);
      if (previous && !canUseTeam()) { closeMic(); return; }
      current.sourceId = last;
      switchChannel(previous);
      return;
    }
    if (!available() || BC.flags.bossActive || BC.flags.menuScreen !== 'game' || touchState.editing || document.hidden) return;
    const isTeam = direct ?? (team && teams());
    if (current && !hold && (direct === undefined || current.team === isTeam)) { closeMic(); return; }
    if (isTeam && !canUseTeam()) return;
    switchChannel(isTeam);
    if (!current) openMic(source);
    if (hold && current) {
      holds.set(source, isTeam);
      current.sourceId = source;
    }
  }

  let lastSpeaker = '', speakingAt = 0;
  function drop(id) {
    const p = speakers.get(id);
    if (!p) return;
    speakers.delete(id);
    if (p.decoder && p.decoder.state !== 'closed') p.decoder.close();
    p.gain.disconnect();
    if (lastSpeaker === id) {
      byId('voiceSpeaker').textContent = '';
      lastSpeaker = '';
    }
  }
  function quiet() {
    for (const id of speakers.keys()) drop(id);
  }
  function reset() {
    closeMic();
    quiet();
  }

  function queue(p, samples, rate) {
    if (speakers.get(p.id) !== p || !listening() || !transport.canHear(p.id, p.team)) return;
    const ctx = p.ctx, now = ctx.currentTime;
    if (ctx.state !== 'running' || p.until > now + .15) return;
    if (p.until < now) p.until = now + .045;
    const buf = ctx.createBuffer(1, samples.length, rate);
    buf.copyToChannel(samples, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(p.gain);
    src.start(p.until);
    p.until += buf.duration;
    p.at = speakingAt = performance.now();
    if (lastSpeaker !== p.id && (!lastSpeaker || p.at - (speakers.get(lastSpeaker)?.at || 0) > 250)) {
      lastSpeaker = p.id;
      byId('voiceSpeaker').textContent = (net.authPlayers.get(p.id)?.name || '玩家') + ' 正在说话';
    }
  }

  function play(id, bytes, opus, seq, isTeam) {
    const ctx = audio();
    if (!ctx || !listening()) return;
    let p = speakers.get(id);
    if (p && (p.team !== isTeam || p.opus !== opus)) { drop(id); p = null; }
    if (!p) {
      const gain = ctx.createGain();
      gain.gain.value = BC.settings.volume;
      gain.connect(gameSoundOutput(ctx));
      p = { id, ctx, gain, until: 0, team: isTeam, opus, at: performance.now() };
      speakers.set(id, p);
    }
    if (!opus) {
      queue(p, Float32Array.from(bytes, n => expand[n]), 8000);
      return;
    }
    if (!canDecode) return;
    try {
      if (!p.decoder) {
        p.decoder = new AudioDecoder({
          output(data) {
            try {
              if (data.numberOfFrames > data.sampleRate * .04) return;
              const samples = new Float32Array(data.numberOfFrames);
              data.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
              queue(p, samples, data.sampleRate);
            } finally { data.close(); }
          },
          error() { if (speakers.get(id) === p) { drop(id); canDecode = false; transport.tick(); } }
        });
        p.decoder.configure(decodeConfig);
      }
      if (p.decoder.decodeQueueSize < 4) {
        p.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: seq * 20000, data: bytes }));
      }
    } catch { drop(id); canDecode = false; transport.tick(); }
  }

  function preferences() {
    try { localStorage.setItem(storage, JSON.stringify({ hold, listen: listen.checked })); }
    catch { /* device-local defaults */ }
    if (!listening()) quiet();
    transport.tick();
    refresh();
  }

  for (const id of ['voiceHold', 'voiceToggle']) {
    byId(id).addEventListener('click', () => {
      closeMic();
      hold = id === 'voiceHold';
      preferences();
    });
  }
  listen.addEventListener('change', preferences);
  window.addEventListener('keydown', e => {
    if ((e.code !== 'KeyT' && e.code !== 'KeyY') || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.isComposing ||
        !available() || document.hidden || isInputEditable(e.target) || BC.flags.menuScreen !== 'game' || BC.flags.bossActive ||
        touchState.editing || e.target.closest?.('dialog[open]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.code === 'KeyY') {
      if (!teams() || (!team && !canUseTeam())) return;
      switchChannel(!team);
      if (holds.has('keyboard')) holds.set('keyboard', team);
    } else press(true, 'keyboard');
  }, true);
  window.addEventListener('keyup', e => { if (e.code === 'KeyT') press(false, 'keyboard'); }, true);
  window.addEventListener('blur', closeMic);
  window.addEventListener('pagehide', reset);
  document.addEventListener('visibilitychange', () => { if (document.hidden) reset(); transport.tick(); });
  BC.on('bossChange', active => { if (active) reset(); transport.tick(); });
  BC.on('netStatus', () => {
    if (!net.mode) team = true;
    refresh();
  });
  BC.on('menuScreenChanged', screen => { if (screen !== 'game') closeMic(); refresh(); });
  BC.on('modeChanged', () => { reset(); refresh(); });
  BC.on('inputReset', () => { if (hold) closeMic(); });
  BC.on('teamChanged', id => {
    if (id === net.id) { if (current?.team) closeMic(); quiet(); }
    else drop(id);
  });
  BC.on('settingsChanged', key => {
    if (key !== 'muted' && key !== 'volume') return;
    if (!listening()) quiet();
    for (const p of speakers.values()) p.gain.gain.value = BC.settings.volume;
    transport.tick();
  });
  BC.on('frame', (_dt, now) => {
    if (!speakers.size) return;
    if (lastSpeaker && now - speakingAt > 400) {
      byId('voiceSpeaker').textContent = '';
      lastSpeaker = '';
    }
    for (const p of speakers.values()) {
      if (now - p.at > 3500 || !transport.canHear(p.id, p.team)) drop(p.id);
    }
  });
  BC.api.voice = {
    press, refresh, play, drop, reset,
    get available() { return available(); },
    get grouped() { return teams(); },
    get held() { return hold ? current?.sourceId : null; },
    get speaking() { return !!current?.live; },
    get listening() { return listening(); },
    get opus() { return canDecode; }
  };
  if (window.AudioEncoder && window.AudioData) {
    AudioEncoder.isConfigSupported(encodeConfig).then(result => { canEncode = result.supported; }).catch(() => {});
  }
  if (window.AudioDecoder && window.EncodedAudioChunk) {
    AudioDecoder.isConfigSupported(decodeConfig).then(result => {
      canDecode = result.supported;
      if (available()) transport.tick();
    }).catch(() => {});
  }
  refresh();
})();
