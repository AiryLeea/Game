/* Blockcraft Battle Ground — Personal settings, match setup and crosshair.
   05-settings.js
   Loads after 00-core.js and before the gameplay systems. Every gameplay global
   is reached lazily through BC.api / hooks, so this file is safe in solo,
   file:// and reduced builds where later modules never register.
   The top-HUD IDs are scaffolded here; 86-hud.js alone owns their live data,
   layout and ping clock. 88-menu.js owns screen visibility, focus and capture;
   this file keeps the existing native controls and authority-safe store. */
'use strict';

(function () {
  var BC = window.BC;
  if (!BC || typeof BC.el !== 'function' || typeof BC.style !== 'function') return;

  /* ---------------- constants ---------------- */
  var STORAGE_KEY = 'blockcraft.settings.v2';
  var LEGACY_SEED_KEY = 'blockcraft.seed';
  var CROSSHAIRS = ['cross', 'dot', 'circle', 'brackets', 'chevron', 'tcross', 'none'];
  var THEMES = ['red', 'blue', 'auto'];
  var MODE_IDS = Object.keys(BC_WEAPON_RULES.modes);
  var DEFAULT_SENSITIVITY = 1;
  var FOV_MIN = 60, FOV_MAX = 110, FOV_DEFAULT = BC_WEAPON_RULES.baseFov;
  var DEFAULT_VOLUME = 0.8;
  var WEAPON_SENSITIVITY_DEFS = BC_WEAPON_RULES.items;

  var FALLBACK_MODES = [
    { id: 'tdm', name: '团队死斗', short: '死斗', desc: '红蓝对抗 · 先达 40 击杀获胜', teams: true },
    { id: 'ffa', name: '个人混战', short: '混战', desc: '各自为战 · 先达 20 击杀获胜', teams: false },
    { id: 'gungame', name: '军备竞赛', short: '军备', desc: '每次击杀换枪 · 通关 ' + BC_WEAPON_RULES.modes.gungame.length + ' 把获胜', teams: false },
    { id: 'lockdown', name: '禁区突围', short: '突围', desc: '红蓝近距交火 · 先达 25 击杀', teams: true },
    { id: 'moon', name: '低重力空战', short: '低重力', desc: '45% 重力 · 红蓝对抗先达 30 击杀', teams: true }
  ];
  var MODE_ZH_MAP = {};
  for (var mi = 0; mi < FALLBACK_MODES.length; mi++) MODE_ZH_MAP[FALLBACK_MODES[mi].id] = FALLBACK_MODES[mi];

  /* ---------------- injected stylesheet ---------------- */
  BC.style('bc-settings-v2', `
    :root {
      --bc-red: #ff3b4a; --bc-blue: #338bff;
      --bc-red-fill: #ce2038; --bc-red-hover: #db263f;
      --bc-blue-fill: #165bd8; --bc-blue-hover: #236bea;
      --bc-accent: var(--bc-blue); --bc-accent-fill: var(--bc-blue-fill);
      --bc-ink: #f7faff; --bc-dim: #bdceed;
      --bc-line: #36537b; --bc-line-strong: #6584b1;
      --bc-panel: #101e3a; --bc-surface: #162b4b; --bc-surface-hover: #1c385f;
      --bc-glass: #101e3a; --bc-glass-deep: #09152b; --bc-edge: #060e1e;
      --bc-radius: 2px;
      --bc-panel-bevel: inset 0 1px 0 rgba(201,225,255,.16), 0 3px 0 var(--bc-edge);
      --bc-control-bevel: inset 0 2px 0 rgba(255,255,255,.17), inset 0 -2px 0 rgba(4,12,27,.28), 0 2px 0 var(--bc-edge);
      --bc-display-font: "Arial Black", Impact, "Segoe UI", Arial, sans-serif;
      --bc-ui-font: "Segoe UI", system-ui, -apple-system, Arial, sans-serif;
      --bc-hud-font: "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace;
    }
    body[data-bc-accent="red"] { --bc-accent: var(--bc-red); --bc-accent-fill: var(--bc-red-fill); }
    body[data-bc-accent="blue"], body[data-bc-accent="auto"] { --bc-accent: var(--bc-blue); --bc-accent-fill: var(--bc-blue-fill); }

    /* Match information lives on Home. Mode/map controls live on Play setup;
       personal controls are mounted in their own settings tabs, not the lobby. */
    #bcLobby {
      display: flex; flex-direction: column; gap: 12px; min-width: 0;
      font-variant-numeric: tabular-nums; color: var(--bc-ink);
    }
    #bcLobby *, #bcLobby *::before, #bcLobby *::after { box-sizing: border-box; }
    #bcMatchMode { font-family: var(--bc-display-font); font-size: 26px; font-weight: 900; letter-spacing: -.025em; }
    #bcMatchRule { color: var(--bc-dim); font-size: 12px; line-height: 1.55; }
    #lobbyStatus { font-size: 12px; line-height: 1.5; color: var(--bc-dim); overflow-wrap: anywhere; }
    .bcs-section { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
    .bcs-label { margin: 0; font-size: 16px; font-weight: 800; color: var(--bc-ink); }
    .bcs-note { margin: 0; font-size: 12px; line-height: 1.55; color: var(--bc-dim); }
    .bcs-note b { color: var(--bc-ink); font-weight: 800; }
    .bcs-setup-layout { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(240px, 1fr); gap: 32px; }
    .bcs-map-section { padding-left: 24px; border-left: 1px solid var(--bc-line); }
    .bcs-modes { display: flex; flex-direction: column; gap: 8px; }
    /* Every selectable button in 05-settings uses the shared --mc-choice-* state
       tokens owned by 89a-ui-remaster.js (no local hardcoded blue/red active fills). */
    .bcs-mode {
      display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 12px;
      align-items: center; min-width: 0; min-height: 62px; padding: 10px 12px;
      font: inherit; color: var(--mc-choice-ink, var(--bc-ink)); text-align: left; cursor: pointer;
      background: var(--mc-choice-bg, var(--bc-surface)); border: 1px solid var(--mc-choice-border, var(--bc-line-strong));
      border-radius: var(--bc-radius);
      transition: background .12s ease, border-color .12s ease, color .12s ease;
    }
    .bcs-mode:disabled { cursor: not-allowed; }
    #bcConfigHint[data-locked="true"] { color: var(--bc-dim); }
    .bcs-mode-name { font-size: 14px; font-weight: 700; line-height: 1.25; color: var(--mc-choice-ink, var(--bc-ink)); overflow-wrap: anywhere; }
    .bcs-mode-rule { grid-column: 1 / -1; font-size: 12px; line-height: 1.4; color: var(--mc-choice-sub, var(--bc-dim)); overflow-wrap: anywhere; }
    .bcs-teams { display: flex; align-items: center; gap: 4px; grid-column: 2; grid-row: 1; }
    .bcs-dot { display: block; width: 7px; height: 7px; border-radius: 2px; }
    .bcs-dot.red { background: var(--bc-red); }
    .bcs-dot.blue { background: var(--bc-blue); }
    .bcs-dot.free { background: var(--mc-choice-ink, var(--bc-ink)); }
    .bcs-row { display: flex; align-items: center; gap: 16px; min-width: 0; }
    .bcs-row output {
      flex: none; min-width: 64px; text-align: right; font: 700 16px/1.5 var(--bc-hud-font);
      color: var(--bc-ink); font-variant-numeric: tabular-nums;
    }
    .bcs-row input[type="range"] {
      flex: 1; min-width: 0; height: 44px; margin: 0; padding: 0;
      background: transparent; accent-color: var(--bc-accent); cursor: pointer; color-scheme: dark;
    }
    .bcs-aim-section { max-width: 620px; }
    .bcs-aim-column { display: grid; align-content: start; gap: 22px; min-inline-size: 0; }
    .bcs-touch-sens { display: grid; gap: 0; }
    .bcs-touch-sens .bcs-row { display: grid; grid-template-columns: max-content minmax(0, 1fr) 3.3em; gap: 8px; }
    .bcs-touch-sens label { font-size: 14px; font-weight: 600; }
    .bcs-touch-sens .bcs-row input { inline-size: 100%; }
    .bcs-touch-sens .bcs-row output { min-inline-size: 0; font-size: 15px; }
    .bcs-weapon-section { padding-top: 20px; border-top: 1px solid var(--bc-line); }
    .bcs-weapon-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
    #bcWeaponSensReset, #bcFovReset { font-size: 12px; }
    #bcFovSection { gap: 4px; }
    #bcFovSection :is(input, button) { min-block-size: 48px; }
    #bcWeaponSelect { max-width: 320px; }
    #bcWeaponSensitivity .bc-field { display: flex; gap: 8px; align-items: center; }
    .bcs-weapon-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 28px; padding-top: 4px; }
    .bcs-weapon-name { grid-column: 1 / -1; font-size: 16px; font-weight: 800; color: var(--bc-ink); }
    .bcs-weapon-control { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
    .bcs-weapon-phase { font-size: 13px; color: var(--bc-dim); }
    .bcs-weapon-control .bcs-row { gap: 12px; }
    .bcs-effective { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 20px; color: var(--bc-dim); font-size: 12px; }
    .bcs-effective output { color: var(--bc-ink); font: 700 13px/1.5 var(--bc-hud-font); font-variant-numeric: tabular-nums; }
    .bcs-cross-layout { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 24px; }
    #bcCrosshairPreview { display: grid; place-items: center; width: 96px; height: 96px; border: 1px solid var(--bc-line-strong); border-radius: var(--bc-radius); background: var(--bc-surface); box-shadow: var(--bc-panel-bevel); }
    #bcCrosshairPreview svg { display: block; width: 40px; height: 40px; }
    .bcs-crosses { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
    .bcs-cross {
      display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px;
      min-width: 0; min-height: 64px; padding: 8px 6px;
      font: inherit; font-size: 12px; color: var(--mc-choice-ink, var(--bc-ink)); cursor: pointer;
      background: var(--mc-choice-bg, var(--bc-surface)); border: 1px solid var(--mc-choice-border, var(--bc-line-strong));
      border-radius: var(--bc-radius);
      transition: background .12s ease, border-color .12s ease, color .12s ease;
    }
    .bcs-cross svg { display: block; width: 24px; height: 24px; pointer-events: none; }
    .bcs-seg { display: flex; flex-wrap: wrap; gap: 8px; max-width: 480px; }
    .bcs-seg button {
      display: flex; align-items: center; justify-content: center; gap: 8px;
      flex: 1; min-height: 44px; padding: 9px 12px; font: inherit; font-size: 13px; font-weight: 700;
      color: var(--mc-choice-ink, var(--bc-ink)); cursor: pointer;
      background: var(--mc-choice-bg, var(--bc-surface)); border: 1px solid var(--mc-choice-border, var(--bc-line-strong));
      border-radius: var(--bc-radius);
      transition: background .12s ease, border-color .12s ease, color .12s ease;
    }
    .bcs-toggle {
      display: flex; align-items: center; justify-content: space-between; gap: 16px;
      min-height: 48px; padding: 10px 12px; width: 100%; max-width: 620px;
      font: inherit; font-size: 14px; font-weight: 700; color: var(--mc-choice-ink, var(--bc-ink)); cursor: pointer;
      background: var(--mc-choice-bg, var(--bc-surface)); border: 1px solid var(--mc-choice-border, var(--bc-line-strong));
      border-radius: var(--bc-radius);
      transition: background .12s ease, border-color .12s ease, color .12s ease;
    }
    .bcs-toggle .bcs-state { font-size: 12px; color: var(--mc-choice-sub, var(--bc-dim)); }
    .bcs-gestures { max-width: 620px; min-width: 0; margin: 0; padding: 0; border: 0; }
    .bcs-gestures legend { padding: 0; margin-bottom: 4px; }
    .bcs-gesture { position: relative; display: flex; align-items: center; gap: 16px; min-height: 52px; padding-block: 6px;
      cursor: pointer; border-bottom: 1px solid var(--mc-line); }
    .bcs-gesture-copy { flex: 1; display: flex; align-items: baseline; flex-wrap: wrap;
      column-gap: 14px; row-gap: 2px; font-size: 14px; font-weight: 600; line-height: 1.45; }
    .bcs-gesture-copy .bcs-note { font-weight: 400; }
    .bcs-gesture.is-disabled { cursor: not-allowed; color: var(--mc-ink-2); }
    /* Keep the focused checkbox inside its own row, including after scrolling. */
    .bcs-gesture input { position: absolute; inset-inline-end: 0; inline-size: 44px; block-size: 100%;
      margin: 0; opacity: 0; cursor: inherit; }
    .bcs-switch { flex: none; display: flex; align-items: center; width: 42px; height: 24px; padding: 3px;
      border-radius: 12px; background: #525861; }
    .bcs-switch::after { content: ''; width: 18px; height: 18px; border-radius: 50%; background: #fff; }
    .bcs-gesture input:checked + .bcs-switch { background: #fff; justify-content: flex-end; }
    .bcs-gesture input:checked + .bcs-switch::after { background: var(--mc-cta-ink, #111317); }
    .bcs-gesture input:disabled + .bcs-switch { opacity: .42; }
    .bcs-gesture input:focus-visible + .bcs-switch { outline: 2px solid #fff; outline-offset: 3px; }

    /* Give both groups a full slider track, even in a short landscape viewport. */
    @container settings (min-width: 530px) {
      body.touch-ui #settingsAim:not([hidden]) {
        display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: clamp(18px, 4cqi, 40px);
      }
      body.touch-ui #settingsAim .bcs-aim-column { margin: 0; gap: 16px; }
      #bcFovSection .bcs-weapon-head { flex-wrap: nowrap; }
      #settingsAim .bcs-weapon-head button { flex: none; }
      body.touch-ui .bcs-weapon-section { padding-block-start: 12px; gap: 8px; }
      body.touch-ui .bcs-weapon-row { grid-template-columns: minmax(0, 1fr); padding: 0; gap: 0; }
      body.touch-ui .bcs-weapon-name { display: none; }
      body.touch-ui .bcs-weapon-control {
        display: grid; grid-template-columns: 4.5em minmax(0, 1fr); align-items: center; gap: 8px; font-size: 13px;
      }
      body.touch-ui #bcWeaponSensitivity .bc-field { flex: 1 0 106px; }
      body.touch-ui #bcWeaponSensitivity .bc-field span { display: none; }
      body.touch-ui #bcWeaponSelect { inline-size: 100%; min-inline-size: 0; min-block-size: 44px; }
      body.touch-ui #settingsAim .bcs-row { gap: 8px; }
      body.touch-ui #settingsAim .bcs-row output { min-inline-size: 3.3em; font-size: 15px; }
      body.touch-ui .bcs-effective { gap: 2px 12px; }
      body.touch-ui .bcs-gesture { gap: 8px; }
      body.touch-ui .bcs-gesture-copy { column-gap: 8px; }
      @media (max-height: 520px) {
        body.touch-ui #settingsAim .bcs-aim-column { gap: 8px; }
        body.touch-ui #settingsAim .bcs-section { gap: 0; }
        body.touch-ui #settingsAim .bcs-label { font-size: 15px; }
        body.touch-ui #settingsAim .bcs-weapon-head button { padding-inline: 10px; min-block-size: 44px; }
        body.touch-ui #settingsAim .bcs-description { min-block-size: 44px; }
        body.touch-ui #bcWeaponSelect { padding-inline: 6px; }
        body.touch-ui .bcs-gestures legend { margin: 0; }
        body.touch-ui .bcs-gesture { min-block-size: 44px; padding-block: 3px; }
        body.touch-ui .bcs-weapon-section { padding-block-start: 4px; }
        body.touch-ui #settingsAim .bcs-weapon-row { padding-block: 2px; }
      }
    }
    .bcs-seedrow { display: flex; flex-direction: column; align-items: flex-start; gap: 12px; min-width: 0; }
    #bcSeedValue { font: 700 24px/1.5 var(--bc-hud-font); font-variant-numeric: tabular-nums; color: var(--bc-ink); overflow-wrap: anywhere; }
    #bcSeedRandom[aria-busy="true"] { cursor: progress; }
    .bcs-match { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px 12px; margin: 0; font-size: 12px; }
    .bcs-match dt { color: var(--bc-dim); }
    .bcs-match dd { margin: 0; min-width: 0; text-align: right; color: var(--bc-ink); font-variant-numeric: tabular-nums; }
    .bcs-match b { font-weight: 600; overflow-wrap: anywhere; }
    .bcs-mrow b.team-red { color: var(--bc-red); }
    .bcs-mrow b.team-blue { color: var(--bc-blue); }
    #bcMatchTeam.team-red { color: var(--bc-red); }
    #bcMatchTeam.team-blue { color: var(--bc-blue); }
    .bcs-scoreline { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    .bcs-scoreline progress { width: 100%; height: 4px; border: 0; background: var(--bc-line); accent-color: var(--bc-blue); }
    .bcs-scoreline progress.red { accent-color: var(--bc-red); }
    .bcs-scoreline progress::-webkit-progress-bar { background: var(--bc-line); }
    .bcs-scoreline progress::-webkit-progress-value { background: var(--bc-blue); }
    .bcs-scoreline progress.red::-webkit-progress-value { background: var(--bc-red); }

    /* Gameplay panels and the three top-HUD IDs are styled in 86-hud.js. */
    body:not(.bc-compact-hud) #teamScore,
    body:not(.bc-compact-hud) #matchChip,
    body:not(.bc-compact-hud) #pingChip { display: none; }

    /* ---------- crosshair layer ---------- */
    #crosshair::before, #crosshair::after { content: none !important; display: none !important; }
    #crosshair svg { position: absolute; inset: 0; display: block; width: 100%; height: 100%; pointer-events: none; }
    body.scoped #crosshair { visibility: hidden !important; opacity: 0 !important; }

    @media (max-width: 700px) {
      .bcs-setup-layout { grid-template-columns: minmax(0, 1fr); gap: 24px; }
      .bcs-map-section { padding: 20px 0 0; border-left: 0; border-top: 1px solid var(--bc-line); }
      #bcMatchMode { font-size: 23px; }
      #bcMatchRule { display: none; }
      #bcLobby { gap: 10px; }
      .bcs-match { grid-template-columns: auto minmax(0, 1fr) auto auto; gap: 6px 10px; }
      .bcs-match dd { text-align: left; }
    }
    @media (max-width: 560px) {
      .bcs-weapon-row { grid-template-columns: minmax(0, 1fr); gap: 16px; }
      .bcs-cross-layout { grid-template-columns: minmax(0, 1fr); gap: 16px; }
      #bcCrosshairPreview { width: 100%; height: 76px; }
      .bcs-crosses { gap: 6px; }
      .bcs-cross { font-size: 11px; }
      .bcs-row { gap: 12px; }
    }
    @media (prefers-reduced-motion: reduce) {
      .bcs-mode, .bcs-cross, .bcs-seg button { transition: none; }
    }
  `);

  /* ---------------- small helpers ---------------- */
  function bcNum(value, fallback) {
    var n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }
  function bcClamp(value, lo, hi) {
    return Math.max(lo, Math.min(hi, value));
  }
  function bcUint32(value, fallback) {
    if (value == null || String(value).trim() === '') return fallback;
    var n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.trunc(n) >>> 0;
  }
  function bcSensitivity(value) {
    var n = bcNum(value, DEFAULT_SENSITIVITY);
    return Math.round(bcClamp(n, 0.01, 2.5) * 100) / 100;
  }
  function bcFov(value) {
    if (typeof value === 'string' && value.trim()) value = Number(value);
    return Number.isFinite(value) ? Math.round(bcClamp(value, FOV_MIN, FOV_MAX)) : FOV_DEFAULT;
  }
  function bcWeaponMultiplier(value) {
    // Numeric strings from native range controls are valid; blank strings,
    // booleans, objects, NaN and infinities are not measured multipliers.
    if (typeof value !== 'number' && typeof value !== 'string') return 1;
    if (typeof value === 'string' && value.trim() === '') return 1;
    var n = Number(value);
    return Number.isFinite(n) ? bcClamp(n, 0.35, 2.5) : 1;
  }
  function bcSanitizeWeaponSensitivity(value) {
    var source = value && typeof value === 'object' && !Array.isArray(value) ? value : null;
    var result = {};
    for (var i = 0; i < WEAPON_SENSITIVITY_DEFS.length; i++) {
      var id = WEAPON_SENSITIVITY_DEFS[i].id;
      var entry = source && bcHas(source, id) ? source[id] : null;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) entry = null;
      result[id] = {
        hip: bcWeaponMultiplier(entry && bcHas(entry, 'hip') ? entry.hip : 1),
        ads: bcWeaponMultiplier(entry && bcHas(entry, 'ads') ? entry.ads : 1)
      };
    }
    return result;
  }
  function bcCopyWeaponSensitivity(value) {
    var copy = {};
    for (var i = 0; i < WEAPON_SENSITIVITY_DEFS.length; i++) {
      var id = WEAPON_SENSITIVITY_DEFS[i].id;
      copy[id] = { hip: value[id].hip, ads: value[id].ads };
    }
    return copy;
  }
  function bcSameWeaponSensitivity(a, b) {
    for (var i = 0; i < WEAPON_SENSITIVITY_DEFS.length; i++) {
      var id = WEAPON_SENSITIVITY_DEFS[i].id;
      if (a[id].hip !== b[id].hip || a[id].ads !== b[id].ads) return false;
    }
    return true;
  }
  function bcSettingCopy(key, value) {
    return key === 'weaponSensitivity' ? bcCopyWeaponSensitivity(value) : value;
  }
  function bcFormatWeaponMultiplier(value) {
    return value.toFixed(value < 0.01 ? 4 : 2) + '\u00d7';
  }
  function bcCrosshair(value) {
    var id = String(value == null ? '' : value).toLowerCase();
    return CROSSHAIRS.indexOf(id) >= 0 ? id : 'cross';
  }
  function bcTheme(value) {
    var id = String(value == null ? '' : value).toLowerCase();
    if (id === 'redblue' || id === 'red-blue') id = 'auto';
    return THEMES.indexOf(id) >= 0 ? id : 'auto';
  }
  function bcVolume(value) {
    return Math.round(bcClamp(bcNum(value, DEFAULT_VOLUME), 0, 1) * 100) / 100;
  }
  function bcMode(value) {
    var id = String(value == null ? '' : value).toLowerCase().trim().slice(0, 24);
    return MODE_IDS.indexOf(id) >= 0 ? id : 'tdm';
  }
  function bcHas(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
  }
  function bcValidTeam(value) {
    return value === 'red' || value === 'blue' ? value : null;
  }
  function bcFormatSensitivity(value) {
    return bcSensitivity(value).toFixed(2) + '\u00d7';
  }

  /* ---------------- persistence (never throws on file://) ---------------- */
  function bcReadStorage() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (err) {
      return {};
    }
  }
  function bcWriteStorage(data) {
    try {
      // Migrate the known fields without discarding unrelated saved choices.
      // A null-prototype target also keeps parsed "__proto__" keys inert.
      var saved = Object.assign(Object.create(null), stored, data);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      stored = saved;
      return true;
    } catch (err) { return false; /* private mode, file:// or quota — settings stay in memory */ }
  }
  function bcReadLegacySeed() {
    try {
      var raw = window.localStorage.getItem(LEGACY_SEED_KEY);
      if (raw == null || String(raw).trim() === '') return null;
      var n = Number(raw);
      return Number.isFinite(n) ? bcUint32(n, null) : null;
    } catch (err) {
      return null;
    }
  }
  function bcWriteLegacySeed(seed) {
    try {
      window.localStorage.setItem(LEGACY_SEED_KEY, String(seed >>> 0));
    } catch (err) { /* non-persistent file:// is fine */ }
  }

  function bcLiveSeed() {
    var world = BC.api && BC.api.world;
    if (world && typeof world.seed === 'function') {
      try {
        var fromWorld = Number(world.seed());
        if (Number.isFinite(fromWorld)) return bcUint32(fromWorld, 20261104);
      } catch (err) { /* world still booting */ }
    }
    try {
      if (typeof SEED !== 'undefined') {
        var fromCore = Number(SEED);
        if (Number.isFinite(fromCore)) return bcUint32(fromCore, 20261104);
      }
    } catch (err) { /* 00-core not loaded in a reduced build */ }
    var legacy = bcReadLegacySeed();
    return legacy == null ? 20261104 : legacy;
  }

  function bcActiveModeId() {
    var modes = BC.api && BC.api.modes;
    // The temporary challenge borrows FFA terrain, not the saved mode choice.
    if (modes?.activeDef?.endless) return null;
    if (modes && typeof modes.active === 'string' && MODE_IDS.indexOf(modes.active) >= 0) return modes.active;
    return null;
  }

  /* ---------------- settings state ---------------- */
  var stored = bcReadStorage();
  delete stored.autoJump; // One-block stepping is now part of movement on every device.
  var initialSeed = bcLiveSeed();
  var state = {
    fov: bcFov(stored.fov),
    sensitivity: bcSensitivity(bcHas(stored, 'sensitivity') ? stored.sensitivity : DEFAULT_SENSITIVITY),
    weaponSensitivity: bcSanitizeWeaponSensitivity(bcHas(stored, 'weaponSensitivity') ? stored.weaponSensitivity : null),
    crosshair: bcCrosshair(bcHas(stored, 'crosshair') ? stored.crosshair : 'cross'),
    theme: bcTheme(bcHas(stored, 'theme') ? stored.theme : 'auto'),
    volume: bcVolume(bcHas(stored, 'volume') ? stored.volume : DEFAULT_VOLUME),
    muted: stored.muted === true,
    holdAim: stored.holdAim === true,
    aimButtonLook: stored.aimButtonLook === true,
    fireButtonLook: stored.fireButtonLook !== false,
    mode: bcActiveModeId() || bcMode(bcHas(stored, 'mode') ? stored.mode : 'tdm'),
    seed: bcUint32(bcHas(stored, 'seed') ? stored.seed : initialSeed, initialSeed)
  };

  var listeners = [];
  var lobbyEl = null;
  var lobbyStatusEl = null;
  var seedValueEl = null;
  var seedButtonEl = null;
  var seedPending = false;
  var seedButtonBusy = null;
  var modePending = false;
  var configHintEl = null;
  var playOwnedLock = false;
  var playOwnedText = '';
  var roomHintBase = '';
  var roomHintOwned = false;
  var modeGridEl = null;
  var modeButtons = [];
  var modeWheel = null;
  var fovInputEl = null, fovValueEl = null;
  var sensInputEl = null;
  var sensValueEl = null;
  var sensPreviewEl = null;
  var touchSensControls = [];
  var weaponSensRowsEl = null;
  var weaponSensControls = [];
  var weaponSensSelectEl = null;
  var weaponSensSelected = 'rifle';
  var weaponHipEffectiveEl = null;
  var weaponAdsEffectiveEl = null;
  var crossGridEl = null;
  var crossButtons = [];
  var crossPreviewEl = null;
  var themeGroupEl = null;
  var themeButtons = [];
  var volumeInputEl = null;
  var volumeValueEl = null;
  var muteButtonEl = null;
  var gestureInputs = Object.create(null);
  var matchModeEl = null;
  var matchRuleEl = null;
  var matchTeamEl = null;
  var matchScoreEl = null;
  var lobbyScoreRedEl = null;
  var lobbyScoreBlueEl = null;
  var teamScoreEl = null;
  var teamScoreRedEl = null;
  var teamScoreBlueEl = null;
  var teamScoreModeEl = null;
  var teamScoreMeterEl = null;
  var matchChipEl = null;
  var matchChipModeEl = null;
  var matchChipTeamEl = null;
  var matchChipBarRedEl = null;
  var matchChipBarBlueEl = null;
  var pingChipEl = null;
  var pingMsEl = null;
  var pingNetEl = null;
  var pingBarsEl = null;
  var readyHandled = false;
  var lastStatus = '';
  var lastHudKey = '';

  function bcStatus(text) {
    if (!lobbyStatusEl) return;
    var next = String(text == null ? '' : text);
    if (next === lastStatus) return;
    lastStatus = next;
    lobbyStatusEl.textContent = next;
  }

  /* ---------------- public store ---------------- */
  var api = {
    get fov() { return state.fov; },
    get sensitivity() { return state.sensitivity; },
    get weaponSensitivity() { return bcCopyWeaponSensitivity(state.weaponSensitivity); },
    get crosshair() { return state.crosshair; },
    get theme() { return state.theme; },
    get volume() { return state.volume; },
    get muted() { return state.muted; },
    get holdAim() { return state.holdAim; },
    get aimButtonLook() { return state.aimButtonLook; },
    get fireButtonLook() { return state.fireButtonLook; },
    get mode() { return bcActiveModeId() || state.mode; },
    get seed() { return state.seed; },
    get busy() { return bcConfigBusy(); },
    read: function (key) {
      if (typeof key === 'string') return api.get(key);
      return {
        fov: state.fov, sensitivity: state.sensitivity, crosshair: state.crosshair, theme: state.theme,
        weaponSensitivity: bcCopyWeaponSensitivity(state.weaponSensitivity),
        holdAim: state.holdAim, aimButtonLook: state.aimButtonLook, fireButtonLook: state.fireButtonLook,
        volume: state.volume, muted: state.muted, mode: api.mode, seed: state.seed
      };
    },
    get: function (key) {
      if (key === 'mode') return api.mode;
      return typeof key === 'string' && bcHas(state, key) ? bcSettingCopy(key, state[key]) : undefined;
    },
    getWeaponSensitivity: function (id, aiming) {
      // Hot mouse-input path: direct scalar lookup, no snapshots / allocations.
      if (typeof id !== 'string' || !bcHas(state.weaponSensitivity, id)) return 1;
      return state.weaponSensitivity[id][aiming ? 'ads' : 'hip'];
    },
    setWeaponSensitivity: function (id, phase, value) {
      if (typeof id !== 'string' || !bcHas(state.weaponSensitivity, id) || (phase !== 'hip' && phase !== 'ads')) return undefined;
      var next = bcWeaponMultiplier(value);
      if (state.weaponSensitivity[id][phase] === next) return next;
      var map = bcCopyWeaponSensitivity(state.weaponSensitivity);
      map[id][phase] = next;
      // One store commit owns persistence, UI synchronization and one emission.
      api.set('weaponSensitivity', map);
      return next;
    },
    set: function (key, value) {
      if (typeof key !== 'string' || !bcHas(state, key)) return undefined;
      var next;
      if (key === 'fov') next = bcFov(value);
      else if (key === 'sensitivity') next = bcSensitivity(value);
      else if (key === 'weaponSensitivity') next = bcSanitizeWeaponSensitivity(value);
      else if (key === 'crosshair') next = bcCrosshair(value);
      else if (key === 'theme') next = bcTheme(value);
      else if (key === 'volume') next = bcVolume(value);
      else if (typeof state[key] === 'boolean') next = value === true || value === 1 || value === 'true';
      // Route public mode requests through the same authority-safe action.
      // Modes' post-commit writes already equal active and never recurse.
      else if (key === 'mode') {
        next = bcMode(value);
        var activeMode = bcActiveModeId();
        if (activeMode && next !== activeMode) {
          bcSelectMode(next);
          return bcActiveModeId() || state.mode;
        }
        if (activeMode) next = activeMode;
      }
      else next = bcUint32(value, state.seed);

      var changed = key === 'weaponSensitivity' ? !bcSameWeaponSensitivity(state[key], next) : state[key] !== next;
      state[key] = next;
      if (changed) {
        var saved = bcWriteStorage(state);
        if (key === 'seed') bcWriteLegacySeed(next);
        if (key !== 'seed' && key !== 'mode') {
          var saveStatus = document.getElementById('settingsSaveStatus');
          if (saveStatus) saveStatus.textContent = saved
            ? '设置已自动保存在本地，立即生效。'
            : '设置已在当前对局生效（浏览器禁用了本地存储）。';
        }
      }
      bcApplySetting(key);
      if (!changed) return bcSettingCopy(key, next);

      for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](key, bcSettingCopy(key, next)); } catch (err) { console.error('[BC] settings listener failed', err); }
      }
      try { BC.emit('settingsChanged', key, bcSettingCopy(key, next)); } catch (err) { console.error('[BC] settingsChanged failed', err); }
      return bcSettingCopy(key, next);
    },
    onChange: function (fn) {
      if (typeof fn !== 'function') return function () {};
      listeners.push(fn);
      return function () {
        var at = listeners.indexOf(fn);
        if (at >= 0) listeners.splice(at, 1);
      };
    },
    refresh: function () {
      var active = bcActiveModeId();
      if (active && active !== state.mode) api.set('mode', active);
      bcApplyAll();
      return api;
    },
    openLobby: function () {
      var menus = BC.api && BC.api.menus;
      if (menus) return BC.flags && BC.flags.hasPlayed ? menus.showPause() : menus.showHome();
      var hint = document.getElementById('hint');
      if (!hint) return false;
      if (document.pointerLockElement && typeof document.exitPointerLock === 'function') {
        try { document.exitPointerLock(); } catch (err) { /* already released */ }
      }
      hint.classList.remove('hidden');
      hint.hidden = false;
      hint.inert = false;
      hint.setAttribute('aria-hidden', 'false');
      var play = document.getElementById('play');
      if (play && !bcConfigBusy() && play.textContent !== '开始对战') {
        play.textContent = '点击继续';
      }
      bcSyncSeedButton();
      return true;
    },
    closeLobby: function () {
      var menus = BC.api && BC.api.menus;
      if (menus) return menus.hide();
      var hint = document.getElementById('hint');
      if (!hint) return false;
      hint.classList.add('hidden');
      hint.hidden = true;
      hint.inert = true;
      hint.setAttribute('aria-hidden', 'true');
      return true;
    }
  };

  BC.settings = api;
  BC.api.settings = api;

  /* ---------------- modes (read lazily; fallback keeps the lobby usable) ---------------- */
  function bcModeDefs() {
    var modes = BC.api && BC.api.modes;
    var list = modes && modes.MODES;
    if (Array.isArray(list) && list.length) return list;
    return FALLBACK_MODES;
  }
  function bcFindMode(id) {
    var list = bcModeDefs();
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === id) return list[i];
    }
    for (var j = 0; j < FALLBACK_MODES.length; j++) {
      if (FALLBACK_MODES[j].id === id) return FALLBACK_MODES[j];
    }
    return FALLBACK_MODES[0];
  }
  function bcModeName(id) {
    var zh = MODE_ZH_MAP[id];
    if (zh && zh.name) return zh.name;
    var def = bcFindMode(id);
    return (def && def.name) || '团队死斗';
  }
  function bcModeRule(def,desc){
    if(!def?.scoreToWin||def.ladder)return desc;
    return desc.replace(/先达 \d+/, '先达 '+def.scoreToWin);
  }
  function bcModeShort(id) {
    var def = bcFindMode(id);
    return (def && (def.short || def.name)) || 'TDM';
  }
  function bcCurrentModeId() {
    var active = bcActiveModeId();
    return active || state.mode;
  }
  function bcWorldBusy() {
    if (BC.flags && BC.flags.worldBusy) return true;
    var world = BC.api && BC.api.world;
    try { return !!(world && world.busy); } catch (err) { return false; }
  }
  function bcLoading() {
    // loading is declared in 99-boot.js, not in this earlier classic script.
    try { if (typeof loading !== 'undefined') return !!loading; } catch (err) { /* late binding */ }
    return !readyHandled && !(BC.flags && BC.flags.bootReady === true);
  }
  function bcConfigBusy() {
    return seedPending || modePending || bcWorldBusy() || bcLoading();
  }
  function bcCanConfigure() {
    var modes = BC.api && BC.api.modes;
    if (modes && typeof modes.canConfigure === 'function') {
      try { return !!modes.canConfigure(); } catch (err) { return false; }
    }
    // Reduced/older builds may configure solo, never a room of unknown authority.
    var connection = BC.api && BC.api.net;
    if (connection && (connection.online || connection.connected)) return false;
    try {
      if (typeof net !== 'undefined' && net && (net.online || net.mode === 'mqtt')) return false;
    } catch (err) { return false; }
    return true;
  }
  function bcModeTeams(id) {
    var def = bcFindMode(id);
    if (!def) return true;
    return def.teams !== false;
  }
  function bcScorePair() {
    var modes = BC.api && BC.api.modes;
    var match = null;
    if (modes && typeof modes.matchState === 'function') {
      try { match = modes.matchState(); } catch (err) { match = null; }
    }
    var red = match && Number.isFinite(Number(match.red)) ? Math.max(0, Math.floor(Number(match.red))) : 0;
    var blue = match && Number.isFinite(Number(match.blue)) ? Math.max(0, Math.floor(Number(match.blue))) : 0;
    var team = bcValidTeam(match && match.selfTeam);
    if (!team && modes) team = bcValidTeam(modes.localTeam);
    return { red: red, blue: blue, team: team, match: match };
  }
  function bcResolvedTeam() {
    var pair = bcScorePair();
    return pair.team;
  }

  /* ---------------- crosshair artwork ---------------- */
  var SVG_NS = 'http://www.w3.org/2000/svg';
  function bcSvg(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (var key in attrs) {
        if (bcHas(attrs, key) && attrs[key] != null) el.setAttribute(key, String(attrs[key]));
      }
    }
    return el;
  }
  function bcCrosshairSvg(design, preview) {
    var svg = bcSvg('svg', {
      viewBox: '0 0 20 20', xmlns: SVG_NS, 'aria-hidden': 'true',
      focusable: 'false', 'shape-rendering': 'geometricPrecision'
    });
    if (design === 'none') {
      if (!preview) return svg;
      var off = bcSvg('g', { stroke: '#7f929f', fill: 'none', 'stroke-width': '1.4', 'stroke-linecap': 'round' });
      var ring = bcSvg('circle', { cx: 10, cy: 10, r: 5.6, 'stroke-dasharray': '2 2.4' });
      var slash = bcSvg('path', { d: 'M6.4 6.4 13.6 13.6' });
      off.appendChild(ring);
      off.appendChild(slash);
      svg.appendChild(off);
      return svg;
    }

    /* Every selectable SVG stroke/fill inherits semantic variables inside preview thumbnails */
    var strokeColor = preview ? 'var(--mc-cross-fg, #f5fbff)' : '#f5fbff';
    var outlineColor = preview ? 'var(--mc-cross-outline, #050c12)' : '#050c12';
    var outline = bcSvg('g', { stroke: outlineColor, 'stroke-width': '3.2', 'stroke-linecap': 'butt', fill: 'none' });
    var white = bcSvg('g', { stroke: strokeColor, 'stroke-width': '1.6', 'stroke-linecap': 'butt', fill: 'none' });
    var fillOutline = bcSvg('g', { stroke: outlineColor, 'stroke-width': '1', 'stroke-linejoin': 'round' });
    var fillWhite = bcSvg('g', { stroke: outlineColor, 'stroke-width': '0.6', 'stroke-linejoin': 'round', fill: strokeColor });

    function linePath(d) {
      outline.appendChild(bcSvg('path', { d: d }));
      white.appendChild(bcSvg('path', { d: d }));
    }
    function block(x, y, w, h) {
      fillOutline.appendChild(bcSvg('rect', { x: x, y: y, width: w, height: h, rx: 0.35, fill: 'none' }));
      fillWhite.appendChild(bcSvg('rect', { x: x, y: y, width: w, height: h, rx: 0.35 }));
    }
    function dot(cx, cy, r) {
      fillOutline.appendChild(bcSvg('circle', { cx: cx, cy: cy, r: r, fill: 'none' }));
      fillWhite.appendChild(bcSvg('circle', { cx: cx, cy: cy, r: r }));
    }

    if (design === 'dot') {
      dot(10, 10, 1.75);
      svg.appendChild(fillOutline);
      svg.appendChild(fillWhite);
      return svg;
    }
    if (design === 'circle') {
      linePath('M10 4.3 A5.7 5.7 0 1 0 10 15.7 A5.7 5.7 0 1 0 10 4.3');
      dot(10, 10, 1.1);
      svg.appendChild(outline);
      svg.appendChild(white);
      svg.appendChild(fillOutline);
      svg.appendChild(fillWhite);
      return svg;
    }
    if (design === 'brackets') {
      linePath('M2.5 7 V2.5 H7 M13 2.5 H17.5 V7 M2.5 13 V17.5 H7 M13 17.5 H17.5 V13');
      dot(10, 10, 1.05);
      svg.appendChild(outline);
      svg.appendChild(white);
      svg.appendChild(fillOutline);
      svg.appendChild(fillWhite);
      return svg;
    }
    if (design === 'chevron') {
      linePath('M5 12.4 L10 7.8 L15 12.4');
      dot(10, 15.4, 1.1);
      svg.appendChild(outline);
      svg.appendChild(white);
      svg.appendChild(fillOutline);
      svg.appendChild(fillWhite);
      return svg;
    }
    if (design === 'tcross') {
      block(2, 6.6, 16, 2);
      block(9, 6.6, 2, 10.4);
      svg.appendChild(fillOutline);
      svg.appendChild(fillWhite);
      return svg;
    }

    // default: classic four-arm cross
    block(9, 2, 2, 5.4);
    block(9, 12.6, 2, 5.4);
    block(2, 9, 5.4, 2);
    block(12.6, 9, 5.4, 2);
    svg.appendChild(fillOutline);
    svg.appendChild(fillWhite);
    return svg;
  }
  function bcCrosshairLabel(id) {
    if (id === 'cross') return '十字';
    if (id === 'dot') return '圆点';
    if (id === 'circle') return '圆环';
    if (id === 'brackets') return '括号';
    if (id === 'chevron') return '折线';
    if (id === 'tcross') return 'T 形';
    if (id === 'none') return '关闭';
    return id;
  }

  /* ---------------- lobby DOM ---------------- */
  function bcWireModeWheel() {
    const grid = modeGridEl, page = document.getElementById('playSetupScreen');
    const compact = matchMedia('(orientation: landscape) and (min-width: 480px) and (max-height: 580px), ' +
      '(orientation: landscape) and (min-width: 480px) and (max-width: 800px)');
    let step = 0, active = '', locked = true, input = false, touched = false, timer = 0, raf = 0;
    const visible = () => compact.matches && !page.hidden && modeButtons.length > 0;
    const nearest = () => Math.max(0, Math.min(modeButtons.length - 1, Math.round(grid.scrollTop / step)));

    function pending(value) {
      if (!!BC.flags.choosingMode === value) return;
      BC.flags.choosingMode = value;
      BC.api.menus?.refresh();
    }
    // Only the label bends. Each snap target keeps a full, stationary hit area.
    function paint() {
      raf = 0;
      if (!visible() || !step) return;
      const position = grid.scrollTop / step;
      for (const [index, option] of modeButtons.entries()) {
        const distance = Math.min(1.5, Math.abs(index - position));
        option.el.style.setProperty('--wheel-distance', distance.toFixed(3));
      }
    }
    function align() {
      input = touched = false;
      clearTimeout(timer);
      pending(false);
      if (!visible()) return;
      step = modeButtons[0].el.offsetHeight;
      const index = modeButtons.findIndex(option => option.id === active);
      if (index >= 0 && step) grid.scrollTop = index * step;
      paint();
    }
    function settle() {
      if (!input || touched || !visible() || !step) return;
      const choice = modeButtons[nearest()];
      input = false;
      clearTimeout(timer);
      pending(false);
      if (locked || choice.id === active || !bcCanConfigure() || bcConfigBusy()) { align(); return; }
      bcSelectMode(choice.id);
    }
    function sync(id, disabled) {
      if (active === id && locked === disabled) return;
      active = id;
      locked = disabled;
      grid.dataset.locked = String(locked);
      align();
    }
    function layout() {
      page.classList.toggle('prep-compact', compact.matches);
      const name = page.querySelector('.prep-name');
      const options = document.getElementById('prepOptions');
      if (compact.matches) {
        if (options.firstElementChild !== name) options.prepend(name);
      } else if (options.contains(name)) {
        document.getElementById('characterChooser').appendChild(name);
      }
      for (const entry of modeButtons) entry.el.tabIndex = compact.matches && entry.id !== active ? -1 : 0;
      align();
    }
    function begin() { if (visible() && !locked) input = true; }
    grid.addEventListener('wheel', begin, { passive: true });
    grid.addEventListener('pointerdown', begin);
    grid.addEventListener('touchstart', () => { begin(); touched = input; clearTimeout(timer); }, { passive: true });
    grid.addEventListener('touchend', event => {
      if (event.touches.length) return;
      touched = false;
      if (input && !('onscrollend' in grid)) timer = setTimeout(settle, 160);
    }, { passive: true });
    grid.addEventListener('touchcancel', align, { passive: true });
    grid.addEventListener('scroll', () => {
      if (!visible()) return;
      if (!raf) raf = requestAnimationFrame(paint);
      if (!input || locked) return;
      pending(true);
      if (!('onscrollend' in grid) && !touched) {
        clearTimeout(timer);
        timer = setTimeout(settle, 160);
      }
    }, { passive: true });
    grid.addEventListener('scrollend', settle);
    grid.addEventListener('keydown', event => {
      if (!visible() || locked || !step) return;
      const index = nearest();
      const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: modeButtons.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      const choice = modeButtons[next];
      if (!choice || choice.id === active) return;
      choice.el.focus({ preventScroll: true });
      choice.el.click();
    });
    compact.addEventListener('change', layout);
    new ResizeObserver(align).observe(grid);
    BC.on('menuScreenChanged', layout);
    layout();
    return { sync, align };
  }

  function bcPickMode(id) {
    if (id === bcCurrentModeId()) { modeWheel?.align(); return; }
    bcSelectMode(id);
  }

  function bcBuildModeCards() {
    if (!modeGridEl) return;
    modeButtons = [];
    while (modeGridEl.firstChild) modeGridEl.removeChild(modeGridEl.firstChild);
    var defs = bcModeDefs();
    for (var i = 0; i < defs.length; i++) {
      var def = defs[i];
      if (!def || typeof def.id !== 'string') continue;
      var zh = MODE_ZH_MAP[def.id] || def;
      var teams = def.teams !== false;
      var teamRow = BC.el('span', { className: 'bcs-teams', 'aria-hidden': 'true' }, teams
        ? [BC.el('i', { className: 'bcs-dot red' }), BC.el('i', { className: 'bcs-dot blue' })]
        : [BC.el('i', { className: 'bcs-dot free' })]);
      var button = BC.el('button', {
        type: 'button', className: 'bcs-mode', 'aria-pressed': 'false',
        dataset: { mode: def.id }, title: zh.desc || zh.name || def.id,
        onclick: (function (id) { return function () { bcPickMode(id); }; })(def.id)
      }, [
        BC.el('span', { className: 'bcs-mode-name', text: zh.name || def.id }),
        BC.el('span', { className: 'bcs-mode-rule', text: zh.desc || '标准对战规则' }),
        teamRow
      ]);
      modeGridEl.appendChild(button);
      modeButtons.push({ id: def.id, el: button });
    }
    if (!modeButtons.length) {
      for (var f = 0; f < FALLBACK_MODES.length; f++) {
        var fb = FALLBACK_MODES[f];
        var fbutton = BC.el('button', {
          type: 'button', className: 'bcs-mode', 'aria-pressed': 'false',
          dataset: { mode: fb.id }, title: fb.desc,
          onclick: (function (id) { return function () { bcPickMode(id); }; })(fb.id)
        }, [
          BC.el('span', { className: 'bcs-mode-name', text: fb.name }),
          BC.el('span', { className: 'bcs-mode-rule', text: fb.desc }),
          BC.el('span', { className: 'bcs-teams', 'aria-hidden': 'true' }, fb.teams
            ? [BC.el('i', { className: 'bcs-dot red' }), BC.el('i', { className: 'bcs-dot blue' })]
            : [BC.el('i', { className: 'bcs-dot free' })])
        ]);
        modeGridEl.appendChild(fbutton);
        modeButtons.push({ id: fb.id, el: fbutton });
      }
    }
    bcSyncModeCards();
  }

  function bcBuildCrosshairButtons() {
    if (!crossGridEl) return;
    crossButtons = [];
    while (crossGridEl.firstChild) crossGridEl.removeChild(crossGridEl.firstChild);
    for (var i = 0; i < CROSSHAIRS.length; i++) {
      var id = CROSSHAIRS[i];
      var label = bcCrosshairLabel(id);
      var button = BC.el('button', {
        type: 'button', className: 'bcs-cross', 'aria-pressed': 'false',
        dataset: { crosshair: id }, 'aria-label': '准星：' + label,
        onclick: (function (design) { return function () { api.set('crosshair', design); }; })(id)
      }, [
        bcCrosshairSvg(id, true),
        BC.el('span', { text: label })
      ]);
      crossGridEl.appendChild(button);
      crossButtons.push({ id: id, el: button });
    }
    bcSyncCrosshairButtons();
  }

  function bcBuildThemeButtons() {
    if (!themeGroupEl) return;
    themeButtons = [];
    while (themeGroupEl.firstChild) themeGroupEl.removeChild(themeGroupEl.firstChild);
    for (var i = 0; i < THEMES.length; i++) {
      var theme = THEMES[i];
      var label = theme === 'auto' ? '跟随阵营' : (theme === 'red' ? '红队' : '蓝队');
      var button = BC.el('button', {
        type: 'button', 'aria-pressed': 'false', dataset: { theme: theme },
        'aria-label': label,
        onclick: (function (value) { return function () { api.set('theme', value); }; })(theme)
      }, [
        BC.el('i', { className: 'bcs-dot ' + (theme === 'red' ? 'red' : theme === 'blue' ? 'blue' : 'free') }),
        BC.el('span', { text: label })
      ]);
      themeGroupEl.appendChild(button);
      themeButtons.push({ id: theme, el: button });
    }
    bcSyncThemeButtons();
  }

  function bcBuildWeaponSensControl(def, phase) {
    var id = 'bcWeaponSens-' + def.id + '-' + phase;
    var phaseLabel = phase === 'ads' ? '开镜倍率' : '腰射倍率';
    var value = state.weaponSensitivity[def.id][phase];
    var input = BC.el('input', {
      id: id, type: 'range', min: '0.35', max: '2.5', step: '0.01', value: String(value),
      'aria-label': def.name + ' ' + phaseLabel, 'aria-describedby': 'bcWeaponSensHelp'
    });
    var output = BC.el('output', { id: id + 'Value', for: id, text: bcFormatWeaponMultiplier(value) });
    input.addEventListener('input', function () { api.setWeaponSensitivity(def.id, phase, input.value); });
    weaponSensControls.push({ id: def.id, phase: phase, input: input, output: output });
    return BC.el('div', { className: 'bcs-weapon-control' }, [
      BC.el('label', { htmlFor: id, className: 'bcs-weapon-phase', text: phaseLabel }),
      BC.el('div', { className: 'bcs-row' }, [input, output])
    ]);
  }

  function bcBuildWeaponSensRows() {
    if (!weaponSensRowsEl) return;
    weaponSensControls.length = 0;
    while (weaponSensRowsEl.firstChild) weaponSensRowsEl.removeChild(weaponSensRowsEl.firstChild);
    for (var i = 0; i < WEAPON_SENSITIVITY_DEFS.length; i++) {
      var def = WEAPON_SENSITIVITY_DEFS[i];
      var labelId = 'bcWeaponSens-' + def.id + '-label';
      weaponSensRowsEl.appendChild(BC.el('div', {
        className: 'bcs-weapon-row', role: 'group', 'aria-labelledby': labelId, dataset: { weapon: def.id }
      }, [
        BC.el('h3', { id: labelId, className: 'bcs-weapon-name', text: def.name }),
        bcBuildWeaponSensControl(def, 'hip'), bcBuildWeaponSensControl(def, 'ads')
      ]));
    }
    bcSelectWeaponSensRow();
    bcSyncWeaponSensControls();
  }

  function bcSelectWeaponSensRow() {
    if (weaponSensSelectEl) weaponSensSelected = weaponSensSelectEl.value;
    if (!bcHas(state.weaponSensitivity, weaponSensSelected)) weaponSensSelected = 'rifle';
    if (weaponSensRowsEl) {
      var rows = weaponSensRowsEl.querySelectorAll('.bcs-weapon-row');
      for (var i = 0; i < rows.length; i++) {
        rows[i].hidden = rows[i].dataset.weapon !== weaponSensSelected;
        rows[i].inert = rows[i].hidden;
      }
    }
    bcSyncWeaponPreview();
  }

  function bcSyncWeaponPreview() {
    const sensitivity = BC.api.touch?.enabled ? BC.api.touch.sensitivity : BC.mouseSensitivity;
    if (weaponHipEffectiveEl) weaponHipEffectiveEl.textContent = bcFormatWeaponMultiplier(sensitivity(weaponSensSelected, false));
    if (weaponAdsEffectiveEl) {
      var adjusted = BC_WEAPON_RULES.byId[weaponSensSelected]?.adsLookScale;
      weaponAdsEffectiveEl.textContent = bcFormatWeaponMultiplier(sensitivity(weaponSensSelected, true)) +
        (adjusted ? '（含倍镜转向补偿）' : '');
    }
  }

  function bcBuildTouchGestures() {
    var host = document.getElementById('settingsAim');
    if (!host || !BC.api.touch?.enabled || gestureInputs.holdAim) return;
    // Touch is detected after the initial settings markup is built. Replace
    // the mouse-only slider once, using the layout editor's range definitions.
    const touch = BC.api.touch;
    const section = sensInputEl.closest('.bcs-aim-section');
    section.className = 'bcs-touch-sens';
    section.replaceChildren();
    sensInputEl = sensValueEl = sensPreviewEl = null;
    for (const [key, editorId, name, min, max] of touch.sensitivitySliders) {
      const id = 'bcTouch' + editorId.slice(2);
      const input = BC.el('input', { id, type: 'range', min, max, step: '0.05', 'aria-label': name });
      const output = BC.el('output', { for: id });
      input.addEventListener('input', () => touch.setSensitivity(key, input.valueAsNumber));
      touchSensControls.push({ key, input, output });
      section.append(BC.el('div', { className: 'bcs-row' }, [BC.el('label', { htmlFor: id, text: name }), input, output]));
    }
    section.append(BC.el('p', { id: 'bcWeaponSensHelp', hidden: true,
      text: '腰射倍率和开镜倍率在触屏灵敏度的基础上生效。' }));
    weaponHipEffectiveEl.htmlFor.value = 'bcTouchLook bcWeaponSelect';
    weaponAdsEffectiveEl.htmlFor.value = 'bcTouchLook bcTouchAim bcWeaponSelect';
    BC.on('touchSensitivityChanged', bcSyncSensControls);
    var group = BC.el('fieldset', { className: 'bcs-gestures' }, [
      BC.el('legend', { className: 'bcs-label', text: '触屏操作' })
    ]);
    function add(key, label, hint) {
      var id = 'bc' + key[0].toUpperCase() + key.slice(1);
      var input = BC.el('input', {
        id: id, name: key, type: 'checkbox', switch: '', role: 'switch',
        'aria-labelledby': id + 'Label', 'aria-describedby': id + 'Hint',
        onchange: function () { api.set(key, input.checked); }
      });
      gestureInputs[key] = input;
      group.appendChild(BC.el('label', { htmlFor: id, className: 'bcs-gesture' }, [
        BC.el('span', { className: 'bcs-gesture-copy' }, [
          BC.el('span', { id: id + 'Label', text: label }),
          BC.el('span', { id: id + 'Hint', className: 'bcs-note', text: hint })
        ]),
        input, BC.el('span', { className: 'bcs-switch', 'aria-hidden': 'true' })
      ]));
    }
    add('holdAim', '长按开镜', '按下开镜，松手关镜');
    add('aimButtonLook', '开镜键滑动转向', '按住开镜键时可拖动视角');
    add('fireButtonLook', '右开火键滑动转向', '按住右开火键时可拖动视角');
    host.querySelector('#bcFovSection').after(group);
  }

  function bcSyncTouchGestures() {
    if (!gestureInputs.holdAim) return;
    for (var key of Object.keys(gestureInputs)) gestureInputs[key].checked = state[key];
    // Remember the drag preference while the parent mode is disabled.
    var drag = gestureInputs.aimButtonLook;
    drag.disabled = !state.holdAim;
    drag.checked = state.holdAim && state.aimButtonLook;
    drag.parentElement.classList.toggle('is-disabled', drag.disabled);
    document.getElementById('bcAimButtonLookHint').textContent =
      drag.disabled ? '需先开启长按开镜' : '按住开镜键时可拖动视角';
    document.getElementById('touchAimHelp').textContent = state.holdAim
      ? (drag.checked ? '按住开镜，可滑动转向，松手关镜' : '按住开镜，松手关镜')
      : '轻点开镜，再点关镜';
    document.getElementById('touchFireHelp').textContent = state.fireButtonLook
      ? '按住连射，右开火键可滑动转向' : '按住连续开火';
  }

  function bcBuildLobby() {
    var homeHost = document.getElementById('homeMatchHost');
    var setupHost = document.getElementById('prepModes');
    var aimHost = document.getElementById('settingsAim');
    var reticleHost = document.getElementById('settingsReticle');
    var audioHost = document.getElementById('settingsAudio');
    var statusHost = document.getElementById('playSetupStatusHost');
    if (!homeHost || !setupHost || !aimHost || !reticleHost || !audioHost || !statusHost || document.getElementById('bcLobby')) return;

    lobbyStatusEl = BC.el('span', {
      id: 'lobbyStatus', role: 'status', 'aria-live': 'polite', text: '正在生成地图…'
    });
    lastStatus = '正在生成地图…';
    statusHost.appendChild(lobbyStatusEl);

    modeGridEl = BC.el('div', {
      id: 'bcModeGrid', className: 'bcs-modes', role: 'group', 'aria-labelledby': 'bcModeLabel'
    });
    var modeSection = BC.el('section', { className: 'bcs-section' }, [
      BC.el('h2', { className: 'bcs-label', id: 'bcModeLabel', text: '对战模式' }),
      BC.el('div', { className: 'bcs-wheel' }, [modeGridEl]),
      configHintEl = BC.el('p', {
        id: 'bcConfigHint', className: 'bcs-note', role: 'status', 'aria-live': 'polite',
        text: ''
      })
    ]);

    fovInputEl = BC.el('input', {
      id: 'bcFov', name: 'fov', type: 'range', min: FOV_MIN, max: FOV_MAX, step: 1,
      value: state.fov, 'aria-describedby': 'bcFovHint',
      oninput: function () { api.set('fov', fovInputEl.valueAsNumber); }
    });
    fovValueEl = BC.el('output', { id: 'bcFovValue', for: 'bcFov' });
    var fovSection = BC.el('section', { id: 'bcFovSection', className: 'bcs-section bcs-aim-section' }, [
      BC.el('div', { className: 'bcs-weapon-head' }, [
        BC.el('div', { className: 'bcs-description' }, [
          BC.el('label', { className: 'bcs-label', htmlFor: 'bcFov', text: '视野角度（FOV）' }),
          BC.el('p', { className: 'bcs-note', id: 'bcFovHint', text: '角度越大，两侧看得越多，远处的人物越小。' })
        ]),
        BC.el('button', {
          id: 'bcFovReset', type: 'button', className: 'bc-button bc-button-quiet', text: '恢复 ' + FOV_DEFAULT + '°',
          onclick: function () { api.set('fov', FOV_DEFAULT); }
        })
      ]),
      BC.el('div', { className: 'bcs-row' }, [fovInputEl, fovValueEl])
    ]);

    sensInputEl = BC.el('input', {
      id: 'bcSens', type: 'range', min: '0.01', max: '2.5', step: '0.01',
      value: String(state.sensitivity), 'aria-label': '全局灵敏度'
    });
    sensValueEl = BC.el('output', { id: 'bcSensValue', for: 'bcSens', text: bcFormatSensitivity(state.sensitivity) });
    sensPreviewEl = BC.el('span', { id: 'bcSensPreview', text: bcFormatSensitivity(state.sensitivity) });
    sensInputEl.addEventListener('input', function () { api.set('sensitivity', sensInputEl.value); });

    crossGridEl = BC.el('div', {
      id: 'bcCrosshairGrid', className: 'bcs-crosses', role: 'group', 'aria-label': '准星样式'
    });
    themeGroupEl = BC.el('div', {
      id: 'bcThemeGroup', className: 'bcs-seg', role: 'group', 'aria-label': '阵营色'
    });

    var aimSection = BC.el('section', { className: 'bcs-section bcs-aim-section' }, [
      BC.el('div', { className: 'bcs-description' }, [
        BC.el('label', { className: 'bcs-label bcs-aim-label', htmlFor: 'bcSens', text: '全局灵敏度' }),
        BC.el('p', { id: 'bcWeaponSensHelp', className: 'bcs-note' }, [
          '基准 ', sensPreviewEl, '，可按枪械微调腰射与开镜倍率。'
        ])
      ]),
      BC.el('div', { className: 'bcs-row' }, [sensInputEl, sensValueEl])
    ]);

    volumeInputEl = BC.el('input', {
      id: 'bcVolume', type: 'range', min: '0', max: '100', step: '1',
      value: String(Math.round(state.volume * 100)), 'aria-label': '主音量'
    });
    volumeValueEl = BC.el('output', { id: 'bcVolumeValue', for: 'bcVolume', text: Math.round(state.volume * 100) + '%' });
    volumeInputEl.addEventListener('input', function () { api.set('volume', Number(volumeInputEl.value) / 100); });

    muteButtonEl = BC.el('button', {
      id: 'bcMute', type: 'button', className: 'bcs-toggle', 'aria-pressed': 'false',
      onclick: function () { api.set('muted', !state.muted); }
    }, [
      BC.el('span', { text: '静音' }),
      BC.el('span', { className: 'bcs-state', id: 'bcMuteState', text: '已关闭' })
    ]);

    seedValueEl = BC.el('code', { id: 'bcSeedValue', text: String(state.seed) });
    seedButtonEl = BC.el('button', {
      id: 'bcSeedRandom', type: 'button', className: 'bc-button', text: '换地图',
      onclick: bcRandomizeMap
    });

    matchModeEl = BC.el('h2', { id: 'bcMatchMode', text: bcModeName(bcCurrentModeId()) });
    matchRuleEl = BC.el('p', { id: 'bcMatchRule', text: bcFindMode(bcCurrentModeId()).desc || '' });
    matchTeamEl = BC.el('b', { id: 'bcMatchTeam', text: '红队' });
    matchScoreEl = BC.el('b', { id: 'bcMatchScore', text: '0 – 0' });
    var audioSection = BC.el('section', { className: 'bcs-section bcs-aim-section' }, [
      BC.el('label', { className: 'bcs-label', htmlFor: 'bcVolume', text: '主音量' }),
      BC.el('div', { className: 'bcs-row' }, [volumeInputEl, volumeValueEl]),
      muteButtonEl
    ]);

    var mapSection = BC.el('section', { className: 'bcs-section bcs-map-section' }, [
      BC.el('h2', { className: 'bcs-label', text: '地图种子' }),
      BC.el('div', { className: 'bcs-seedrow' }, [seedValueEl, seedButtonEl]),
      BC.el('p', { className: 'bcs-note', id: 'bcSeedHint', text: '联机房间仅房主可切换模式与地图。' })
    ]);

    weaponSensSelectEl = BC.el('select', { id: 'bcWeaponSelect', 'aria-label': '选择武器', 'aria-controls': 'bcWeaponSensRows' });
    for (var w = 0; w < WEAPON_SENSITIVITY_DEFS.length; w++) {
      var weaponDef = WEAPON_SENSITIVITY_DEFS[w];
      weaponSensSelectEl.appendChild(BC.el('option', { value: weaponDef.id, text: weaponDef.name }));
    }
    weaponSensSelectEl.value = weaponSensSelected;
    weaponSensSelectEl.addEventListener('change', bcSelectWeaponSensRow);
    weaponSensRowsEl = BC.el('div', { id: 'bcWeaponSensRows' });
    var weaponSection = BC.el('section', {
      id: 'bcWeaponSensitivity', className: 'bcs-section bcs-weapon-section', 'aria-labelledby': 'bcWeaponSensLabel'
    }, [
      BC.el('div', { className: 'bcs-weapon-head' }, [
        BC.el('h2', { id: 'bcWeaponSensLabel', className: 'bcs-label', text: '分枪械灵敏度' }),
        BC.el('label', { className: 'bc-field', htmlFor: 'bcWeaponSelect' }, [
          BC.el('span', { text: '选择武器' }), weaponSensSelectEl
        ]),
        BC.el('button', {
          id: 'bcWeaponSensReset', type: 'button', className: 'bc-button bc-button-quiet', text: '重置全部倍率',
          onclick: function () {
            api.set('weaponSensitivity', null);
            bcStatus('已重置所有枪械倍率');
          }
        })
      ]),
      weaponSensRowsEl,
      BC.el('div', { className: 'bcs-effective', 'aria-label': '实际生效灵敏度' }, [
        BC.el('span', { text: '实际生效：' }),
        BC.el('span', {}, ['腰射 ', weaponHipEffectiveEl = BC.el('output', { id: 'bcWeaponHipEffective', for: 'bcSens bcWeaponSelect', text: '1.00×' })]),
        BC.el('span', {}, ['开镜 ', weaponAdsEffectiveEl = BC.el('output', { id: 'bcWeaponAdsEffective', for: 'bcSens bcWeaponSelect', text: '1.00×' })])
      ])
    ]);

    lobbyEl = BC.el('section', {
      id: 'bcLobby', className: 'bcs-lobby', 'aria-label': '当前对局'
    }, [
      matchModeEl, matchRuleEl,
      BC.el('dl', { className: 'bcs-match' }, [
        BC.el('dt', { text: '阵营' }), BC.el('dd', {}, [matchTeamEl]),
        BC.el('dt', { text: '比分' }), BC.el('dd', {}, [matchScoreEl])
      ])
    ]);

    homeHost.appendChild(lobbyEl);
    setupHost.append(modeSection, mapSection);
    modeWheel = bcWireModeWheel();
    aimHost.append(
      BC.el('div', { className: 'bcs-aim-column' }, [fovSection]),
      BC.el('div', { className: 'bcs-aim-column' }, [aimSection, weaponSection])
    );
    crossPreviewEl = BC.el('div', { id: 'bcCrosshairPreview', role: 'img', 'aria-label': '准星预览' });
    reticleHost.appendChild(BC.el('section', { className: 'bcs-section' }, [
      BC.el('h2', { className: 'bcs-label', text: '准星样式' }),
      BC.el('div', { className: 'bcs-cross-layout' }, [crossGridEl, crossPreviewEl])
    ]));
    reticleHost.appendChild(BC.el('section', { className: 'bcs-section' }, [
      BC.el('h2', { className: 'bcs-label', text: 'HUD 阵营色' }), themeGroupEl
    ]));
    audioHost.prepend(audioSection);
    bcBuildModeCards();
    bcBuildCrosshairButtons();
    bcBuildThemeButtons();
    bcBuildWeaponSensRows();
    bcSyncSeedLabel();
    bcSyncSensControls();
    bcSyncVolumeControls();
    bcUpdateHud(true);
  }

  /* ---------------- control synchronisation ---------------- */
  function bcSyncModeCards() {
    var active = bcCurrentModeId();
    var canConfigure = bcCanConfigure();
    var busy = bcConfigBusy();
    var modes = BC.api && BC.api.modes;
    var available = !!(modes && typeof modes.setActive === 'function');
    for (var i = 0; i < modeButtons.length; i++) {
      var entry = modeButtons[i];
      if (!entry.el) continue;
      var on = entry.id === active;
      entry.el.tabIndex = modeGridEl.closest('.prep-compact') && !on ? -1 : 0;
      entry.el.setAttribute('aria-pressed', on ? 'true' : 'false');
      entry.el.classList.toggle('is-active', on);
      entry.el.disabled = busy || !canConfigure || !available;
      entry.el.setAttribute('aria-disabled', entry.el.disabled ? 'true' : 'false');
      entry.el.setAttribute('aria-busy', busy ? 'true' : 'false');
      entry.el.setAttribute('aria-describedby', 'bcConfigHint');
      var def = bcFindMode(entry.id);
      var zh = MODE_ZH_MAP[entry.id] || def;
      const rule=bcModeRule(def,zh.desc||zh.name||entry.id);
      const copy=entry.el.querySelector('.bcs-mode-rule');
      if(copy&&copy.textContent!==rule)copy.textContent=rule;
      entry.el.title = !canConfigure ? '当前由房主控制模式与地图'
        : busy ? '正在切换配置…' : rule;
    }
    modeWheel?.sync(active, busy || !canConfigure || !available);
    BC.api.scaleWheel?.sync(active,busy||!canConfigure||!available);
  }

  function bcSyncCrosshairButtons() {
    for (var i = 0; i < crossButtons.length; i++) {
      var entry = crossButtons[i];
      if (!entry.el) continue;
      var on = entry.id === state.crosshair;
      entry.el.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function bcSyncThemeButtons() {
    for (var i = 0; i < themeButtons.length; i++) {
      var entry = themeButtons[i];
      if (!entry.el) continue;
      entry.el.setAttribute('aria-pressed', entry.id === state.theme ? 'true' : 'false');
    }
  }

  function bcSyncFovControls() {
    if (!fovInputEl || !fovValueEl) return;
    if (fovInputEl.valueAsNumber !== state.fov) fovInputEl.valueAsNumber = state.fov;
    fovInputEl.setAttribute('aria-valuetext', state.fov + ' 度');
    fovValueEl.value = state.fov + '°';
  }

  function bcSyncSensControls() {
    for (const { key, input, output } of touchSensControls) {
      const value = BC.api.touch.prefs[key];
      const percent = Math.round(value * 100) + '%';
      if (input.valueAsNumber !== value) input.value = String(value);
      input.setAttribute('aria-valuetext', percent);
      output.textContent = percent;
    }
    var text = bcFormatSensitivity(state.sensitivity);
    if (sensInputEl) {
      if (sensInputEl.value !== String(state.sensitivity)) sensInputEl.value = String(state.sensitivity);
      sensInputEl.setAttribute('aria-valuetext', text);
    }
    if (sensValueEl) sensValueEl.textContent = text;
    if (sensPreviewEl) sensPreviewEl.textContent = text;
    bcSyncWeaponPreview();
  }

  function bcSyncWeaponSensControls() {
    // Only explicit store changes / refreshes call this. Read internal scalars,
    // not the defensive-copy API, and keep all fourteen native controls alive.
    for (var i = 0; i < weaponSensControls.length; i++) {
      var control = weaponSensControls[i];
      var value = state.weaponSensitivity[control.id][control.phase];
      var raw = String(value);
      var text = bcFormatWeaponMultiplier(value);
      if (control.input.value !== raw) control.input.value = raw;
      if (control.output.textContent !== text) control.output.textContent = text;
      if (control.input.getAttribute('aria-valuetext') !== text) control.input.setAttribute('aria-valuetext', text);
    }
    bcSyncWeaponPreview();
  }

  function bcSyncVolumeControls() {
    var pct = Math.round(state.volume * 100);
    if (volumeInputEl) {
      if (volumeInputEl.value !== String(pct)) volumeInputEl.value = String(pct);
      volumeInputEl.setAttribute('aria-valuetext', pct + ' percent');
    }
    if (volumeValueEl) volumeValueEl.textContent = pct + '%';
    if (muteButtonEl) {
      muteButtonEl.setAttribute('aria-pressed', state.muted ? 'true' : 'false');
      muteButtonEl.setAttribute('aria-label', state.muted ? '取消静音' : '静音');
    }
    var muteState = document.getElementById('bcMuteState');
    if (muteState) muteState.textContent = state.muted ? '已开启' : '已关闭';
  }

  function bcSyncSeedLabel() {
    if (!seedValueEl) return;
    var text = String(state.seed >>> 0);
    if (seedValueEl.textContent !== text) seedValueEl.textContent = text;
    seedValueEl.title = '地图种子 ' + text;
  }

  var seedButtonText = '';
  function bcSyncSeedButton() {
    var world = BC.api && BC.api.world;
    var busy = bcConfigBusy();
    var canConfigure = bcCanConfigure();
    var available = !!(world && typeof world.regenerate === 'function');
    var disabled = busy || !canConfigure || !available;
    if (seedButtonEl && seedButtonBusy !== disabled) {
      seedButtonBusy = disabled;
      seedButtonEl.disabled = disabled;
      seedButtonEl.setAttribute('aria-disabled', disabled ? 'true' : 'false');
    }
    if (seedButtonEl) {
      seedButtonEl.setAttribute('aria-busy', busy ? 'true' : 'false');
      seedButtonEl.setAttribute('aria-describedby', 'bcConfigHint');
      seedButtonEl.title = !canConfigure ? '当前由房主控制模式与地图'
        : !available ? '地图功能尚未就绪' : '随机生成一张新地图';
    }
    var text = seedPending ? '生成中…' : !canConfigure ? '房主控制' : '换地图';
    if (seedButtonEl && seedButtonText !== text) {
      seedButtonText = text;
      seedButtonEl.textContent = text;
    }
    bcSyncModeCards();

    var note = busy ? '正在切换配置…'
      : !canConfigure ? '当前模式与地图由房主控制。'
      : '';
    if (configHintEl) {
      if (configHintEl.textContent !== note) configHintEl.textContent = note;
      configHintEl.dataset.locked = canConfigure ? 'false' : 'true';
    }
    // Network owns roomHint's connection progress. Host locks have their own
    // labelled explanation on Play setup, so they never erase a join/error hint.

    var play = document.getElementById('play');
    if (!play) return;
    if (busy) {
      playOwnedLock = true;
      play.disabled = true;
      play.setAttribute('aria-busy', 'true');
      // Preserve boot's progress text; only a runtime rebuild belongs to us.
      if (!bcLoading()) {
        playOwnedText = seedPending || bcWorldBusy() ? '正在生成地图…' : '正在切换模式…';
        if (play.textContent !== playOwnedText) play.textContent = playOwnedText;
      }
    } else if (playOwnedLock) {
      playOwnedLock = false;
      play.disabled = false;
      play.setAttribute('aria-busy', 'false');
      if (playOwnedText && play.textContent === playOwnedText) {
        play.textContent = '开始对战';
      }
      playOwnedText = '';
    }
  }

  /* ---------------- visual application ---------------- */
  function bcApplyCrosshair() {
    var host = document.getElementById('crosshair');
    if (host) {
      while (host.firstChild) host.removeChild(host.firstChild);
      host.dataset.design = state.crosshair;
      if (state.crosshair !== 'none') host.appendChild(bcCrosshairSvg(state.crosshair, false));
    }
    if (crossPreviewEl) {
      while (crossPreviewEl.firstChild) crossPreviewEl.removeChild(crossPreviewEl.firstChild);
      crossPreviewEl.appendChild(bcCrosshairSvg(state.crosshair, true));
      crossPreviewEl.setAttribute('aria-label', bcCrosshairLabel(state.crosshair) + ' crosshair preview');
    }
    bcSyncCrosshairButtons();
  }

  function bcApplyTheme() {
    var accent = 'auto';
    if (state.theme === 'red' || state.theme === 'blue') accent = state.theme;
    else {
      var team = bcResolvedTeam();
      accent = team || 'auto';
    }
    var body = document.body;
    if (body.dataset.bcAccent !== accent) body.dataset.bcAccent = accent;
    if (body.dataset.bcTheme !== state.theme) body.dataset.bcTheme = state.theme;
    bcSyncThemeButtons();
  }

  function bcApplyAudio() {
    var audio = BC.api && BC.api.audio;
    if (!audio) return;
    try {
      if (typeof audio.setVolume === 'function') audio.setVolume(state.volume);
    } catch (err) { /* the audio module may still be booting */ }
    try {
      if (typeof audio.setMuted === 'function') audio.setMuted(state.muted);
    } catch (err) { /* the audio module may still be booting */ }
  }

  function bcApplySetting(key) {
    if (key === 'fov') bcSyncFovControls();
    else if (key === 'sensitivity') bcSyncSensControls();
    else if (key === 'weaponSensitivity') bcSyncWeaponSensControls();
    else if (key === 'crosshair') bcApplyCrosshair();
    else if (key === 'theme') bcApplyTheme();
    else if (key === 'volume' || key === 'muted') { bcSyncVolumeControls(); bcApplyAudio(); }
    else if (gestureInputs[key]) bcSyncTouchGestures();
    else if (key === 'mode') { bcSyncModeCards(); bcUpdateHud(true); }
    else if (key === 'seed') bcSyncSeedLabel();
  }

  function bcApplyAll() {
    bcApplyCrosshair();
    bcApplyTheme();
    bcApplyAudio();
    bcSyncFovControls();
    bcSyncSensControls();
    bcSyncWeaponSensControls();
    bcSyncVolumeControls();
    bcSyncTouchGestures();
    bcSyncModeCards();
    bcSyncSeedLabel();
    bcSyncSeedButton();
    bcUpdateHud(true);
  }

  /* ---------------- actions ---------------- */
  function bcSelectMode(id) {
    var next = bcMode(id);
    var modes = BC.api && BC.api.modes;
    if (!bcCanConfigure()) {
      bcStatus('当前由房主控制模式与地图');
      bcSyncSeedButton();
      return;
    }
    if (bcConfigBusy()) { bcStatus('正在加载配置…'); return; }
    if (!modes || typeof modes.setActive !== 'function') {
      bcStatus('模式暂不可用');
      return;
    }
    modePending = true;
    bcSyncSeedButton();
    function finish(error) {
      modePending = false;
      var active = bcActiveModeId();
      if (active) api.set('mode', active);
      bcSyncSeedButton();
      bcUpdateHud(true);
      if (error) bcStatus('模式未变更');
      else if (active === next) bcStatus('已切换：' + ((MODE_ZH_MAP[active] && MODE_ZH_MAP[active].name) || bcModeName(active)));
      else if (bcWorldBusy()) bcStatus('正在切换模式…');
      else bcStatus('模式未变更');
    }
    var task;
    try { task = modes.setActive(next); } catch (err) { finish(err); return; }
    if (task && typeof task.then === 'function') {
      task.then(function () { finish(null); }, function (err) { finish(err); });
    } else finish(null);
  }

  function bcRandomSeed() {
    var seed = 0;
    try {
      if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
        var buffer = new Uint32Array(1);
        window.crypto.getRandomValues(buffer);
        seed = buffer[0];
      }
    } catch (err) { seed = 0; }
    if (!seed) seed = (Math.random() * 4294967296) >>> 0;
    return (seed >>> 0) || 1;
  }

  function bcRandomizeMap() {
    if (!bcCanConfigure()) {
      bcStatus('当前由房主控制模式与地图');
      bcSyncSeedButton();
      return;
    }
    if (bcConfigBusy()) { bcStatus('正在加载配置…'); bcSyncSeedButton(); return; }
    var world = BC.api && BC.api.world;
    if (!world || typeof world.regenerate !== 'function') {
      bcStatus('地图功能暂不可用');
      return;
    }
    var seed = bcRandomSeed();
    var finished = false;
    seedPending = true;
    bcSyncSeedButton();
    bcStatus('正在生成新地图…');

    function finish(error) {
      if (finished) return;
      finished = true;
      seedPending = false;
      if (!error) {
        // A queued room change may have been denied or superseded. Persist
        // the world that actually committed, never the requested seed.
        api.set('seed', bcLiveSeed());
        bcSyncSeedLabel();
      }
      bcSyncSeedButton();
      if (error) {
        if (window.console && console.warn) console.warn('[BC] map regeneration failed', error);
        bcStatus('地图生成失败，保留当前地图');
      } else {
        bcStatus('地图已就绪 · 种子 ' + (state.seed >>> 0));
      }
    }

    var task;
    try { task = world.regenerate(seed); }
    catch (err) { finish(err); return; }
    if (task && typeof task.then === 'function') {
      task.then(function () { finish(null); }, function (err) { finish(err); });
    } else {
      finish(null);
    }
  }

  /* ---------------- one-time top-HUD ID scaffold ----------------
     86-hud.js reuses and nests these nodes. No live chrome writer or ping
     interval belongs to settings; the scaffold is hidden until 86 is loaded. */
  function bcBuildHud() {
    if (!document.getElementById('teamScore')) {
      teamScoreRedEl = BC.el('b', { id: 'teamScoreRed', text: '0' });
      teamScoreBlueEl = BC.el('b', { id: 'teamScoreBlue', text: '0' });
      teamScoreModeEl = BC.el('span', { id: 'teamScoreMode', text: 'TDM' });
      teamScoreMeterEl = BC.el('i', { className: 'ts-meter' });
      teamScoreEl = BC.el('div', {
        id: 'teamScore', role: 'status', 'aria-live': 'off', 'aria-label': '团队比分'
      }, [
        BC.el('div', { className: 'ts-side red' }, [
          BC.el('span', { className: 'ts-tag', text: '红队' }), teamScoreRedEl
        ]),
        BC.el('div', { className: 'ts-mid' }, [teamScoreModeEl]),
        BC.el('div', { className: 'ts-side blue' }, [
          teamScoreBlueEl, BC.el('span', { className: 'ts-tag', text: '蓝队' })
        ]),
        teamScoreMeterEl
      ]);
      document.body.appendChild(teamScoreEl);
    } else {
      teamScoreEl = document.getElementById('teamScore');
      teamScoreRedEl = document.getElementById('teamScoreRed');
      teamScoreBlueEl = document.getElementById('teamScoreBlue');
      teamScoreModeEl = document.getElementById('teamScoreMode');
      teamScoreMeterEl = document.querySelector('#teamScore .ts-meter');
    }

    if (!document.getElementById('matchChip')) {
      matchChipModeEl = BC.el('b', { id: 'matchMode', text: '死斗' });
      matchChipTeamEl = BC.el('span', { id: 'matchTeam', className: 'mc-team red', text: '红队' });
      matchChipBarRedEl = BC.el('i', { className: 'red' });
      matchChipBarBlueEl = BC.el('i', { className: 'blue' });
      matchChipEl = BC.el('div', {
        id: 'matchChip', role: 'status', 'aria-live': 'off', 'aria-label': '当前模式和队伍'
      }, [
        matchChipModeEl,
        BC.el('span', { className: 'mc-sep', text: '\u00b7' }),
        matchChipTeamEl,
        BC.el('span', { className: 'mc-bar', 'aria-hidden': 'true' }, [matchChipBarRedEl, matchChipBarBlueEl])
      ]);
      document.body.appendChild(matchChipEl);
    } else {
      matchChipEl = document.getElementById('matchChip');
      matchChipModeEl = document.getElementById('matchMode');
      matchChipTeamEl = document.getElementById('matchTeam');
      matchChipBarRedEl = document.querySelector('#matchChip .mc-bar .red');
      matchChipBarBlueEl = document.querySelector('#matchChip .mc-bar .blue');
    }

    if (!document.getElementById('pingChip')) {
      pingBarsEl = BC.el('span', { className: 'bc-bars', 'aria-hidden': 'true' }, [
        BC.el('i'), BC.el('i'), BC.el('i'), BC.el('i')
      ]);
      pingMsEl = BC.el('span', { id: 'pingMs', text: '--' });
      pingNetEl = BC.el('span', { id: 'pingNet', text: '单人' });
      pingChipEl = BC.el('div', {
        id: 'pingChip', role: 'status', 'aria-live': 'off', 'aria-label': '连接状态'
      }, [pingBarsEl, pingMsEl, pingNetEl]);
      document.body.appendChild(pingChipEl);
    } else {
      pingChipEl = document.getElementById('pingChip');
      pingBarsEl = pingChipEl.querySelector('.bc-bars');
      pingMsEl = document.getElementById('pingMs');
      pingNetEl = document.getElementById('pingNet');
    }
    bcUpdateHud(true);
  }

  // Kept private under its old name, but now updates only the lobby's Match
  // card. 86 owns teamScore / matchChip / pingChip and all gameplay readouts.
  function bcUpdateHud(force) {
    var modeId = bcCurrentModeId();
    var name = bcModeName(modeId);
    var pair = bcScorePair();
    var team = pair.team;
    var teamLabel = team === 'red' ? '红队' : team === 'blue' ? '蓝队'
      : bcModeTeams(modeId) ? '未分配' : '个人混战';
    var localKills = 0;
    try { if (typeof kills !== 'undefined') localKills = Math.max(0, Number(kills) || 0); } catch (err) { /* combat loads later */ }
    var key = modeId + '|' + pair.red + '|' + pair.blue + '|' + String(team) + '|' + name + '|' + localKills;
    if (!force && key === lastHudKey) return;
    lastHudKey = key;

    var total = pair.red + pair.blue;
    var redShare = total > 0 ? Math.round((pair.red / total) * 100) : 50;
    if (redShare < 4) redShare = 4;
    if (redShare > 96) redShare = 96;

    if (matchModeEl) matchModeEl.textContent = name;
    if (matchRuleEl) matchRuleEl.textContent = bcModeRule(bcFindMode(modeId),bcFindMode(modeId).desc||'');
    if (matchTeamEl) {
      matchTeamEl.textContent = teamLabel;
      matchTeamEl.className = team === 'red' ? 'team-red' : team === 'blue' ? 'team-blue' : '';
    }
    if (matchScoreEl) matchScoreEl.textContent = bcModeTeams(modeId) ? pair.red + ' : ' + pair.blue : localKills + ' 击杀';
    if (lobbyScoreRedEl) lobbyScoreRedEl.style.width = redShare + '%';
    if (lobbyScoreBlueEl) lobbyScoreBlueEl.style.width = (100 - redShare) + '%';

    if (state.theme === 'auto') bcApplyTheme();
    bcSyncSeedButton();
  }

  /* ---------------- hooks and lifecycle ---------------- */
  function bcOnWorldReady() {
    if (readyHandled) {
      bcApplyAudio();
      bcUpdateHud(true);
      return;
    }
    readyHandled = true;
    // The real mode table only exists once its module is live; rebuild one time.
    bcBuildModeCards();
    var active = bcActiveModeId();
    if (active) {
      if (state.mode !== active) api.set('mode', active);
      else bcSyncModeCards();
    }
    var live = bcLiveSeed();
    if (live !== state.seed) api.set('seed', live);
    else bcSyncSeedLabel();
    bcApplyAll();
    bcStatus('就绪 · ' + bcModeName(bcCurrentModeId()));
  }

  function bcOnWorldReset(seed) {
    var next = bcUint32(seed, null);
    if (next == null) next = bcLiveSeed();
    api.set('seed', next);
    bcSyncSeedLabel();
    // A local regeneration promise owns seedPending until it completes. A
    // worldReset emitted mid-commit must not unlock a second configuration.
    bcSyncSeedButton();
  }

  function bcOnModeChanged(id, def) {
    var next = bcActiveModeId() || bcMode(id);
    if (state.mode !== next && !def?.endless) api.set('mode', next);
    else { bcSyncModeCards(); bcUpdateHud(true); }
    var label = def && def.name ? def.name : bcModeName(next);
    if (!seedPending) bcStatus('当前模式：' + label);
    bcApplyTheme();
  }

  function bcBindHooks() {
    if (typeof BC.on !== 'function') return;
    BC.on('touchReady', function () {
      bcBuildTouchGestures();
      bcSyncTouchGestures();
      bcSyncSensControls();
    });
    BC.on('worldReady', bcOnWorldReady, 10);
    BC.on('worldReset', bcOnWorldReset, 10);
    BC.on('modeChanged', bcOnModeChanged, 10);
    BC.on('matchScale',()=>bcUpdateHud(true),10);
    BC.on('netStatus', function () { bcSyncSeedButton(); bcUpdateHud(true); }, 10);
    BC.on('worldBusyChanged', bcSyncSeedButton, 10);
  }

  var settingsTimer = 0;
  function bcStartSettingsTimer() {
    if (settingsTimer) return;
    settingsTimer = window.setInterval(function () {
      bcSyncSeedButton();
      var menu = document.getElementById('hint');
      if (menu && !menu.classList.contains('hidden')) bcUpdateHud(false);
    }, 500);
  }

  function bcInit() {
    try { bcBuildLobby(); } catch (err) { console.error('[BC] lobby build failed', err); }
    try { bcBuildHud(); } catch (err) { console.error('[BC] HUD chrome failed', err); }
    try { bcApplyAll(); } catch (err) { console.error('[BC] settings apply failed', err); }
    bcBindHooks();
    bcStartSettingsTimer();
    // Audio registers later than this file in the loader; catch it once the
    // world is up even if worldReady fired before the audio module existed.
    window.setTimeout(bcApplyAudio, 1000);
  }

  bcInit();
})();
