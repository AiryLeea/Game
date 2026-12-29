/* Blockcraft PvP — Matte Carbon & Pure White UI Remaster (Option 2 · zh-CN).
   89a-ui-remaster.js (loads right after 89-ui-system.js)
   Committed design system:
   - Neutral matte carbon translucent chrome over open live 3D battlefield
   - Single pure-white primary action (#ffffff / #111317), zero neon clutter,
     zero thick colored border stripes, zero chamfered clip-paths, zero debug chips
   - Team red (#e04843) and team blue (#387ef0) reserved strictly for team identity/score
   - Minimal first screen: Start Play, Mode switcher, compact top-right Create/Join Room,
     Graphics tier and Fullscreen controls; the combined character and match setup
   - Full Simplified Chinese (zh-CN) localization for lobby, HUD, pause and sheets */
'use strict';

(function () {
  const MODE_ZH = {
    'Team Deathmatch': ['团队死斗', '红蓝对抗 · 先达 40 击杀获胜'],
    'Free For All': ['个人混战', '各自为战 · 先达 20 击杀获胜'],
    'Gun Game': ['军备竞赛', MODES_BY_ID.gungame.desc],
    'Lockdown': ['禁区突围', '红蓝近距交火 · 先达 25 击杀'],
    'Low Gravity': ['低重力空战', '45% 重力 · 红蓝对抗先达 30 击杀']
  };
  const MODE_SHORT_ZH = {
    TDM: '死斗', FFA: '混战', 'GUN GAME': '军备', LOCKDOWN: '突围', 'LOW-G': '低重力'
  };
  const WEAPON_ZH = {
    Pistol: '手枪', Rifle: '突击步枪', Shotgun: '霰弹枪', SMG: '冲锋枪',
    Sniper: '狙击枪', LMG: '轻机枪', Marksman: '精准步枪',
    'Burst Rifle': '三连发步枪'
  };

  BC.style('ui-remaster-matte-carbon', `
    :root {
      --mc-bg: rgba(20, 22, 26, 0.82);
      --mc-bg-hover: rgba(34, 38, 46, 0.92);
      --mc-bg-solid: #14161a;
      --mc-surface: #1c1f26;
      --mc-surface-hover: #262a33;
      --mc-ink: #f5f6f8;
      --mc-ink-2: rgba(245, 246, 248, 0.68);
      --mc-ink-3: rgba(245, 246, 248, 0.46);
      --mc-line: rgba(255, 255, 255, 0.13);
      --mc-line-strong: rgba(255, 255, 255, 0.24);
      --mc-cta-bg: #ffffff;
      --mc-cta-hover: #e7eaef;
      --mc-cta-ink: #111317;
      --mc-red: #e04843;
      --mc-blue: #387ef0;
      --mc-r: 8px;
      --mc-font: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", system-ui, sans-serif;
      --mc-mono: "JetBrains Mono", "Cascadia Mono", ui-monospace, Consolas, monospace;

      /* Single source of truth for EVERY selectable control (current & future).
         Components bind to --mc-choice-*; state selectors ONLY flip these tokens. */
      --mc-choice-bg: var(--mc-surface);
      --mc-choice-border: var(--mc-line);
      --mc-choice-ink: var(--mc-ink);
      --mc-choice-sub: var(--mc-ink-2);
      --mc-cross-fg: #f5f6f8;
      --mc-cross-outline: rgba(11, 13, 15, 0.72);

      /* Map legacy UI/settings tokens cleanly onto the matte carbon system */
      --ui-ink: var(--mc-ink);
      --ui-ink-2: var(--mc-ink-2);
      --ui-ink-3: var(--mc-ink-3);
      --ui-0: #0e1014;
      --ui-1: var(--mc-bg-solid);
      --ui-2: var(--mc-surface);
      --ui-3: var(--mc-surface-hover);
      --ui-edge: transparent;
      --ui-line: var(--mc-line);
      --ui-red: var(--mc-red);
      --ui-red-edge: transparent;
      --ui-blue: var(--mc-blue);
      --ui-blue-edge: transparent;
      --ui-accent: #ffffff;
      --ui-accent-edge: transparent;
      --ui-r: var(--mc-r);
      --ui-font: var(--mc-font);
      --ui-display: var(--mc-font);
      --ui-mono: var(--mc-mono);
      --bc-ink: var(--mc-ink);
      --bc-dim: var(--mc-ink-2);
      --bc-line: var(--mc-line);
      --bc-line-strong: var(--mc-line-strong);
      --bc-panel: var(--mc-bg-solid);
      --bc-surface: var(--mc-surface);
      --bc-surface-hover: var(--mc-surface-hover);
      --bc-radius: var(--mc-r);
      --bc-ui-font: var(--mc-font);
      --bc-display-font: var(--mc-font);
      --bc-red: var(--mc-red);
      --bc-blue: var(--mc-blue);
    }

    body {
      --bc-inset-top: env(safe-area-inset-top, 0px);
      --bc-safe-top: var(--bc-inset-top);
      --home-roster-width: clamp(270px, 42dvw, 388px);
    }
    /* WebKit can report zero while the iPad clock is still over the game.
       Reserve the system strip once, then leave a gap before the first row. */
    body.tc-ipad-inset {
      --bc-status-top: max(28px, var(--bc-inset-top));
      --bc-safe-top: calc(var(--bc-status-top) + 8px);
    }
    body.tc-ipad-inset .ui-sheet-head { padding-top: var(--bc-safe-top) !important; }
    body.tc-ipad-inset .ui-pause { padding-block-start: var(--bc-status-top); }
    body.tc-ipad-inset #scoreboard { padding-block-start: var(--bc-safe-top); }
    body.tc-ipad-inset .scoreboard-panel { max-block-size: min(620px, 100%); }
    /* On the Home Screen the body is the containing block for the WebGL
       canvas AND every fixed overlay. The root background fills the strip. */
    body.tc-ipad-app {
      --bc-app-top: max(36px, var(--bc-inset-top));
      --bc-play-height: calc(100dvh - var(--bc-app-top));
      --bc-status-top: 0px;
      --bc-safe-top: 0px;
      position: fixed; inset: var(--bc-app-top) 0 0;
      height: var(--bc-play-height);
      contain: layout paint;
    }
    body.tc-ipad-app #scopeOverlay[data-view="sniper-tube"] {
      --scope-size: min(90dvw, calc(var(--bc-play-height) * 0.9));
    }
    body.tc-ipad-app #touchEditor {
      max-block-size: calc(var(--bc-play-height) - var(--te-top) - max(8px, env(safe-area-inset-bottom)));
    }
    /* A modal dialog is in the browser's top layer, outside the body box. */
    body.tc-ipad-app :is(#teDialog, #roomSwitchDialog, #directDialog, #roomTargetDialog):modal {
      inset-block-start: var(--bc-app-top);
      max-block-size: calc(var(--bc-play-height) - 8px - max(8px, env(safe-area-inset-bottom)));
    }
    body.tc-ipad-inset :is(#teDialog, #roomSwitchDialog, #directDialog, #roomTargetDialog):modal {
      inset-block-start: var(--bc-status-top);
      max-block-size: calc(100dvh - var(--bc-safe-top) - max(8px, env(safe-area-inset-bottom)));
    }
    body[data-bc-accent="blue"] {
      --ui-accent: #ffffff;
      --ui-accent-edge: transparent;
    }

    ::selection { background: rgba(255, 255, 255, 0.24); color: #ffffff; }
    input, textarea { caret-color: #ffffff; }

    /* Pure PvP (5B): remove dragon / jetpack / build HUD & touch buttons */
    body.pure-pvp :is(#buildHud, #jetFuel, #dragonRideHud, #dragonRidePrompt, #hotbar,
      .tc-build, .tc-jetpack, .tc-ride, .tc-rotate, .tc-rise, .tc-dive) {
      display: none !important;
    }

    /* ================= Lobby: Viewport-First Matte Carbon ================= */
    .ui-home {
      display: block !important;
      background: linear-gradient(
        180deg,
        rgba(14, 16, 20, 0.44) 0%,
        rgba(14, 16, 20, 0.00) 28%,
        rgba(14, 16, 20, 0.00) 56%,
        rgba(14, 16, 20, 0.68) 100%
      ) !important;
      padding: 0 !important;
      overflow: hidden !important;
    }

    /* Top-left clean wordmark */
    .ui-wordmark {
      position: fixed;
      left: max(28px, env(safe-area-inset-left));
      top: max(22px, var(--bc-safe-top));
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      font: 700 20px/1.15 var(--mc-font) !important;
      letter-spacing: -0.01em !important;
      color: var(--mc-ink) !important;
      text-shadow: 0 2px 12px rgba(0, 0, 0, 0.5);
      pointer-events: none;
      z-index: 2;
    }
    .ui-wordmark span {
      display: none !important;
    }

    /* Top-right compact room & utility bar */
    .mc-topbar {
      --home-top: max(18px, var(--bc-safe-top));
      position: fixed;
      right: max(28px, env(safe-area-inset-right));
      top: var(--home-top);
      display: flex;
      align-items: center;
      gap: 8px;
      z-index: 4;
      flex-wrap: nowrap;
      max-width: calc(100vw - 220px);
    }

    .ui-squad {
      position: static !important;
      margin: 0 !important;
      padding: 0 !important;
      width: auto !important;
      max-height: none !important;
      background: transparent !important;
      border: 0 !important;
      box-shadow: none !important;
      overflow: visible !important;
      display: flex !important;
      flex-direction: column !important;
      align-items: flex-end !important;
      gap: 8px !important;
    }
    .ui-squad-head {
      display: none !important;
    }

    /* Single-row room connect pill */
    .ui-room-connect {
      display: flex !important;
      align-items: center !important;
      gap: 6px !important;
      padding: 4px !important;
      border-radius: 10px !important;
      background: var(--mc-bg) !important;
      border: 1px solid var(--mc-line) !important;
    }
    .ui-room-connect > .ui-btn {
      width: auto !important;
      min-height: 32px !important;
      height: 32px !important;
      padding: 0 12px !important;
      border-radius: 6px !important;
      border: 0 !important;
      background: rgba(255, 255, 255, 0.12) !important;
      color: var(--mc-ink) !important;
      font: 600 13px/1 var(--mc-font) !important;
      box-shadow: none !important;
    }
    .ui-room-connect > .ui-btn:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.20) !important;
    }
    .ui-join {
      display: flex !important;
      align-items: center !important;
      gap: 0 !important;
    }
    .ui-join .ui-label {
      display: none !important;
    }
    .ui-join-row {
      display: flex !important;
      align-items: center !important;
      gap: 6px !important;
    }
    .ui-join-row .ui-input {
      width: 92px !important;
      min-width: 92px !important;
      flex: 0 0 92px !important;
      min-height: 32px !important;
      height: 32px !important;
      padding: 0 10px !important;
      border: 0 !important;
      border-radius: 6px !important;
      background: rgba(255, 255, 255, 0.08) !important;
      color: #ffffff !important;
      font: 600 12px/1 var(--mc-mono) !important;
      letter-spacing: 0.12em !important;
      text-transform: uppercase;
    }
    .ui-join-row .ui-input::placeholder {
      color: rgba(245, 246, 248, 0.72) !important;
      font-family: var(--mc-font) !important;
      font-weight: 500 !important;
      letter-spacing: 0.02em !important;
    }
    .ui-join-row .ui-input:focus {
      background: rgba(255, 255, 255, 0.14) !important;
    }
    .ui-join-row .ui-btn {
      min-height: 32px !important;
      height: 32px !important;
      padding: 0 12px !important;
      border: 0 !important;
      border-radius: 6px !important;
      background: rgba(255, 255, 255, 0.14) !important;
      color: var(--mc-ink) !important;
      font: 600 13px/1 var(--mc-font) !important;
      box-shadow: none !important;
    }
    .ui-join-row .ui-btn:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.24) !important;
    }

    /* Active room invite bar (when hosting or joined) */
    .ui-invite {
      display: flex !important;
      align-items: center !important;
      gap: 8px !important;
      padding: 4px 6px 4px 12px !important;
      border-radius: 10px !important;
      background: var(--mc-bg) !important;
      border: 1px solid var(--mc-line-strong) !important;
    }
    .ui-invite .ui-label {
      font-size: 12px !important;
      color: var(--mc-ink-2) !important;
      margin: 0 !important;
    }
    #homeRoomCode {
      font: 700 15px/1 var(--mc-mono) !important;
      letter-spacing: 0.14em !important;
      color: #ffffff !important;
    }
    #menuCopyRoom, #menuLeaveRoom {
      min-height: 30px !important;
      height: 30px !important;
      padding: 0 10px !important;
      border-radius: 6px !important;
      font-size: 12px !important;
      box-shadow: none !important;
    }
    #menuLeaveRoom {
      background: var(--mc-bg) !important;
      border: 1px solid var(--mc-line) !important;
      color: var(--mc-ink-2) !important;
      align-self: flex-end;
    }
    #menuLeaveRoom:hover {
      color: #ffffff !important;
      background: var(--mc-bg-hover) !important;
    }

    /* Room code and utilities occupy one row. The roster follows the actual
       height of that row and leaves the launch dock available on short screens. */
    #mcTopBar #roomBadge {
      position: static; flex: none; height: 44px; padding-inline: 12px; gap: 8px;
    }
    #mcTopBar #roomBadge b { font: 700 14px/1 var(--mc-mono); letter-spacing: .08em; }
    #homeTeams:not([hidden]) {
      position: absolute;
      inset-inline-end: 0;
      inset-block-start: calc(100% + 8px);
      inline-size: var(--home-roster-width);
      max-block-size: calc(var(--bc-play-height, 100dvh) - var(--home-top) - 100% - 66px - max(28px, env(safe-area-inset-bottom)));
      overflow: auto;
      overscroll-behavior: contain;
      padding: 12px 14px;
      border-radius: 10px;
      background: rgba(20, 22, 26, .92);
      border: 1px solid var(--mc-line);
      z-index: 3;
    }
    @media (max-width: 740px) {
      #homeTeams:not([hidden]) {
        padding: 8px 10px;
        max-block-size: calc(var(--bc-play-height, 100dvh) - var(--home-top) - 100% - 124px - max(14px, env(safe-area-inset-bottom)));
      }
      .ui-teams-head .ui-count { font-size: 12px; }
    }
    @media (max-width: 520px) {
      #homeTeams:not([hidden]) { max-block-size: max(68px, calc(var(--bc-play-height, 100dvh) - var(--home-top) - 100% - 194px)); }
    }
    .ui-teams-head { border-top: 0 !important; padding-top: 0 !important; }
    .ui-team h4 { border-bottom-width: 1px !important; padding-bottom: 6px !important; }

    /* Top-right utility pills: Graphics + Fullscreen */
    .mc-pill {
      appearance: none;
      height: 42px;
      padding: 0 14px;
      border-radius: 10px;
      background: var(--mc-bg);
      border: 1px solid var(--mc-line);
      color: var(--mc-ink);
      font: 600 13px/1 var(--mc-font);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      white-space: nowrap;
      transition: background 0.15s, border-color 0.15s, color 0.15s;
    }
    .mc-pill:hover {
      background: var(--mc-bg-hover);
      border-color: var(--mc-line-strong);
    }
    .mc-pill.is-fs-active {
      border-color: rgba(255, 255, 255, 0.34);
    }
    .mc-pill svg {
      width: 15px;
      height: 15px;
      fill: none;
      stroke: currentColor;
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
      flex: none;
    }

    /* Bottom-left primary dock: Mode selector + Start, Character & Match, Settings */
    .ui-rail {
      position: fixed !important;
      left: max(28px, env(safe-area-inset-left)) !important;
      bottom: max(28px, env(safe-area-inset-bottom)) !important;
      right: auto !important;
      top: auto !important;
      width: auto !important;
      max-width: min(560px, calc(100vw - 56px)) !important;
      padding: 0 !important;
      margin: 0 !important;
      overflow: visible !important;
      display: flex !important;
      flex-direction: column !important;
      align-items: flex-start !important;
      gap: 12px !important;
      border: 0 !important;
      z-index: 3;
    }

    /* Hide cluttered lobby elements on first screen (bots/skill stay inside Modes & Map sheet) */
    #homeMatchHost,
    #homeLoadHint,
    .ui-publisher,
    .ui-keys {
      display: none !important;
    }

    /* Clean inline mode header */
    .ui-modepick-slot {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .ui-modepick {
      display: inline-flex !important;
      align-items: center !important;
      gap: 10px !important;
      margin: 0 !important;
    }
    .ui-arrow {
      width: 32px !important;
      height: 32px !important;
      min-height: 32px !important;
      padding: 0 !important;
      border-radius: 6px !important;
      border: 1px solid var(--mc-line) !important;
      background: var(--mc-bg) !important;
      color: var(--mc-ink) !important;
      font: 500 18px/1 var(--mc-font) !important;
      box-shadow: none !important;
      display: grid !important;
      place-items: center !important;
    }
    .ui-arrow:hover:not(:disabled) {
      background: var(--mc-bg-hover) !important;
      border-color: var(--mc-line-strong) !important;
    }
    .ui-modepick-body {
      padding: 0 !important;
      background: transparent !important;
      box-shadow: none !important;
      border: 0 !important;
      display: flex !important;
      flex-direction: column !important;
      gap: 3px !important;
    }
    .ui-modepick-name {
      font: 700 28px/1.15 var(--mc-font) !important;
      letter-spacing: -0.02em !important;
      color: #ffffff !important;
      text-shadow: 0 2px 14px rgba(0, 0, 0, 0.55);
    }
    .ui-modepick-rule {
      font: 500 13px/1.3 var(--mc-font) !important;
      color: rgba(245, 246, 248, 0.84) !important;
      text-shadow: 0 1px 8px rgba(0, 0, 0, 0.55);
    }
    .ui-mode-desc {
      font-size: 12px !important;
      color: rgba(245, 246, 248, 0.72) !important;
      text-shadow: 0 1px 6px rgba(0, 0, 0, 0.55);
    }

    /* Action row */
    .mc-action-row {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .ui-launch {
      display: flex !important;
      flex-direction: column !important;
      gap: 6px !important;
    }
    .ui-cta {
      width: auto !important;
      min-width: 156px !important;
      min-height: 48px !important;
      height: 48px !important;
      padding: 0 32px !important;
      border: 0 !important;
      border-radius: 8px !important;
      background: var(--mc-cta-bg) !important;
      color: var(--mc-cta-ink) !important;
      font: 700 15px/1 var(--mc-font) !important;
      letter-spacing: 0.02em !important;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28) !important;
      clip-path: none !important;
      transition: background 0.15s, transform 0.08s !important;
    }
    .ui-cta:hover:not(:disabled) {
      background: var(--mc-cta-hover) !important;
      filter: none !important;
      transform: none !important;
    }
    .ui-cta:active:not(:disabled) {
      transform: scale(0.985) !important;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.22) !important;
    }
    #homeProgress {
      height: 3px !important;
      border-radius: 99px !important;
      background: rgba(255, 255, 255, 0.18) !important;
    }
    #homeProgress::-webkit-progress-value { background: #ffffff !important; }
    #homeProgress::-moz-progress-bar { background: #ffffff !important; }

    .ui-menu {
      display: flex !important;
      align-items: center !important;
      gap: 6px !important;
      margin: 0 !important;
    }
    .ui-row, .ui-row-profile {
      min-height: 48px !important;
      height: 48px !important;
      padding: 0 16px !important;
      border-radius: 8px !important;
      background: var(--mc-bg) !important;
      border: 1px solid var(--mc-line) !important;
      color: var(--mc-ink) !important;
      font: 500 13px/1 var(--mc-font) !important;
      box-shadow: none !important;
      gap: 8px !important;
      white-space: nowrap;
    }
    .ui-row:hover, .ui-row-profile:hover {
      background: var(--mc-bg-hover) !important;
      border-color: var(--mc-line-strong) !important;
      box-shadow: none !important;
    }
    .ui-row > .ui-icon { display: none !important; }
    #menuPlaySetup .ui-portrait { width: 32px; height: 32px; border-radius: 6px; }
    #menuPlaySetup .ui-row-text { gap: 2px; min-inline-size: 0; }
    #menuPlaySetup strong { font-size: 14px; font-weight: 600; }
    #menuPlaySetup #homePlayerName {
      max-inline-size: 8em; overflow: hidden; text-overflow: ellipsis;
      color: var(--mc-ink-2); font-weight: 500; font-size: 12px;
    }
    #hint :is(.ui-cta, .ui-row) { min-height: 48px !important; border-radius: 12px !important; }
    #hint .ui-arrow { width: 44px !important; height: 44px !important; border-radius: 12px !important; }
    #homeModesSlot { align-self: stretch; }
    #hint .ui-modepick-body { flex: 1; min-inline-size: 0; align-items: center; text-align: center; }
    #homeModeDesc { text-align: center; }
    #hint .ui-arrow { flex: none; }
    #hint .mc-action-row, #hint .ui-menu { gap: 8px !important; }
    #hint .mc-pill { min-block-size: 44px; }
    @media (max-width: 520px) {
      #hint .ui-rail { inline-size: calc(100% - 32px) !important; max-width: none !important; }
      #hint .mc-action-row, #hint .ui-launch, #hint .ui-menu { width: 100%; }
      #hint #menuPlaySetup { flex: 1; }
      #hint .ui-cta { width: 100% !important; }
      #hint .mc-topbar { --home-top: calc(max(12px, var(--bc-safe-top)) + 32px); left: 16px; right: 16px; max-width: none; flex-wrap: wrap; }
      #hint .mc-pill { padding-inline: 8px; }
    }

    /* ================= Universal Selectable State Contract =================
       Single source of truth for ALL toggleable / tab / radio / option controls,
       including future components: just use [aria-pressed] or [aria-selected].
       Never override element colors with !important per-ID above this rule. */
    .bc-menu button[aria-pressed],
    .bc-menu [role="tab"][aria-selected],
    .bc-menu [role="radio"][aria-checked],
    .bc-menu .mc-choice {
      --mc-choice-bg: var(--mc-surface);
      --mc-choice-border: var(--mc-line);
      --mc-choice-ink: var(--mc-ink);
      --mc-choice-sub: var(--mc-ink-2);
      --mc-cross-fg: #f5f6f8;
      --mc-cross-outline: rgba(11, 13, 15, 0.72);
      background: var(--mc-choice-bg);
      border: 1px solid var(--mc-choice-border);
      color: var(--mc-choice-ink);
      box-shadow: none;
      transition: none;
    }
    .bc-menu :is(button[aria-pressed], [role="tab"][aria-selected], [role="radio"][aria-checked], .mc-choice):hover:not(:disabled) {
      --mc-choice-bg: var(--mc-surface-hover);
      --mc-choice-border: var(--mc-line-strong);
      --mc-choice-ink: var(--mc-ink);
      --mc-choice-sub: var(--mc-ink-2);
    }
    .bc-menu :is(
      button[aria-pressed="true"],
      button[aria-pressed="true"]:hover:not(:disabled),
      button[aria-pressed="true"]:disabled,
      [role="tab"][aria-selected="true"],
      [role="tab"][aria-selected="true"]:hover:not(:disabled),
      [role="radio"][aria-checked="true"],
      [role="radio"][aria-checked="true"]:hover:not(:disabled),
      .mc-choice[data-selected="true"]
    ) {
      --mc-choice-bg: #ffffff;
      --mc-choice-border: #ffffff;
      --mc-choice-ink: #111317;
      --mc-choice-sub: #3a404c;
      --mc-cross-fg: #111317;
      --mc-cross-outline: transparent;
      background: var(--mc-choice-bg);
      border-color: var(--mc-choice-border);
      color: var(--mc-choice-ink);
      box-shadow: none;
    }
    .bc-menu :is(button[aria-pressed], [role="tab"][aria-selected], [role="radio"][aria-checked], .mc-choice):disabled:not([aria-pressed="true"]):not([aria-selected="true"]):not([aria-checked="true"]) {
      opacity: 0.48;
      cursor: not-allowed;
    }
    .bc-menu :is(button[aria-pressed="true"], [role="tab"][aria-selected="true"], [role="radio"][aria-checked="true"], .mc-choice[data-selected="true"]):focus-visible {
      outline: 2px solid #ffffff;
      outline-offset: 2px;
    }
    /* Keep top-bar transparent fullscreen pill translucent instead of a solid white card */
    .mc-topbar #homeFullscreenBtn[aria-pressed] {
      --mc-choice-bg: var(--mc-bg);
      --mc-choice-border: var(--mc-line);
      --mc-choice-ink: var(--mc-ink);
    }
    .mc-topbar #homeFullscreenBtn[aria-pressed="true"] {
      --mc-choice-bg: var(--mc-bg-hover);
      --mc-choice-border: rgba(255, 255, 255, 0.36);
      --mc-choice-ink: var(--mc-ink);
    }

    /* Share the header and content edges across secondary screens. */
    .bc-menu {
      --page-gutter: 24px;
      --page-left: max(var(--page-gutter), env(safe-area-inset-left));
      --page-right: max(var(--page-gutter), env(safe-area-inset-right));
      --page-top: max(16px, var(--bc-safe-top));
      --page-title: 24px;
      --page-gap: 16px;
    }
    @media (max-width: 1080px), (max-height: 680px) {
      .bc-menu { --page-gutter: 16px; --page-top: max(12px,var(--bc-safe-top)); --page-title: 22px; --page-gap: 12px; }
    }
    @media (max-height: 520px), (max-width: 520px) {
      .bc-menu { --page-top: max(8px,var(--bc-safe-top)); --page-title: 19px; --page-gap: 8px; }
    }
    .bc-menu .ui-back { flex: none; min-height: 44px; padding-inline: 14px; gap: 8px; }
    .ui-back svg { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .bc-menu :is(.ui-sheet-head h2, #playSetupTitle, #pauseTitle) {
      font: 700 var(--page-title)/1.2 var(--mc-font);
      letter-spacing: -0.01em;
    }
    @media (max-height: 580px), (max-width: 520px), (orientation: landscape) and (max-width: 800px) {
      .bc-menu .ui-back { width: 44px; justify-content: center; padding: 0; gap: 0; font-size: 0 !important; border-radius: 50% !important; }
    }
    .ui-sheet-head, .prep-header { gap: var(--page-gap); }
    .prep-header .ui-back { align-self: flex-start; }
    .ui-page {
      background: rgba(10, 12, 16, 0.62) !important;
    }
    #tiny,
    #bcConfigHint:empty,
    #bcSeedHint {
      display: none !important;
    }
    .ui-sheet {
      width: min(860px, 100%) !important;
      background: var(--mc-bg-solid) !important;
      border-right: 1px solid var(--mc-line) !important;
      box-shadow: 18px 0 48px rgba(0, 0, 0, 0.48) !important;
    }
    .ui-sheet-head {
      padding: var(--page-top) var(--page-right) 16px var(--page-left);
      border-bottom: 1px solid var(--mc-line);
    }
    .ui-sheet-body {
      padding: 20px var(--page-right) 24px var(--page-left);
      gap: 20px !important;
    }
    .ui-sheet-foot {
      padding: 14px var(--page-right) max(14px,env(safe-area-inset-bottom)) var(--page-left);
      border-top: 1px solid var(--mc-line) !important;
    }
    #menuOnline { min-height: 44px; }
    #onlineScreen { color-scheme: dark; }
    .lobby-tools, .lobby-actions, #roomJoinForm, #roomSwitchDialog form {
      display: flex; align-items: center; flex-wrap: wrap; gap: 8px;
    }
    .lobby-tools { padding: 10px var(--page-right) 10px var(--page-left); border-bottom: 1px solid var(--mc-line); }
    .lobby-tools h3 { margin: 0 auto 0 0; font: 600 16px var(--mc-font); }
    .lobby-tools label, #roomJoinForm label, .lobby-help { color: var(--mc-ink-2); font-size: 13px; }
    #roomListMode, #roomInput {
      background: var(--mc-surface); color: var(--mc-ink); border: 1px solid var(--mc-line-strong);
      border-radius: 7px; padding: 0 10px; font: 500 14px var(--mc-font); min-height: 44px;
    }
    #roomInput { width: 8em; min-width: 0; flex: none; font-family: var(--mc-mono); }
    .lobby-scroll {
      padding-inline: var(--page-left) var(--page-right); flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain;
      container-type: inline-size; scrollbar-color: #555b65 var(--mc-bg-solid);
    }
    #roomListStatus { margin: 12px 0; color: var(--mc-ink-2); font-size: 13px; }
    #roomListStatus:empty { display: none; }
    #roomListTable { width: 100%; border-spacing: 0; color: var(--mc-ink); text-align: start; font: 500 14px/1.45 var(--mc-font); }
    #roomListTable thead { position: sticky; top: 0; background: var(--mc-bg-solid); z-index: 1; }
    #roomListTable th, #roomListTable td { padding: 10px 8px; border-bottom: 1px solid var(--mc-line); text-align: start; }
    #roomListTable thead th { font-size: 12px; color: var(--mc-ink-2); font-weight: 500; }
    #roomListTable :is(th, td):last-child { text-align: end; }
    #roomListTable tbody th { overflow-wrap: anywhere; }
    #roomListTable code, #roomListTable small { display: block; color: var(--mc-ink-2); font-size: 12px; font-weight: 500; }
    #roomListTable code { font-family: var(--mc-mono); letter-spacing: .08em; }
    #roomListTable td { font-variant-numeric: tabular-nums; }
    #roomListEmpty { padding: clamp(16px, 6vh, 56px) 0; }
    #roomListEmpty h3 { margin: 0 0 6px; font-size: 20px; }
    #roomListEmpty p, #roomSwitchText { color: var(--mc-ink-2); }
    #onlineScreen.solo31 :is(.lobby-tools, #directCheck, #homeRoomInvite > span, #menuCopyRoom),
    #onlineScreen.solo31 .lobby-scroll > :not(#solo31Info) { display: none !important; }
    #solo31Info { padding-block: clamp(12px, 5vh, 40px); }
    #solo31Info h3 { margin: 0 0 8px; font-size: 20px; }
    #solo31Info p { margin: 4px 0; color: var(--mc-ink-2); }
    .lobby-help { margin: 14px 0; }
    .lobby-help summary { width: fit-content; padding-block: 8px; cursor: pointer; }
    .lobby-help p { margin: 4px 0; }
    .lobby-foot { flex-wrap: wrap; justify-content: flex-start; }
    .lobby-actions { flex: 1; justify-content: space-between; }
    #onlineScreen .lobby-foot .ui-hint { flex-basis: 100%; margin: 0; color: var(--mc-ink-2); }
    #onlineScreen .ui-btn { min-height: 44px !important; width: auto; }
    #onlineScreen .ui-btn.version-mismatch:disabled {
      background: #303338 !important; color: #c1c5cd !important; border-color: transparent !important;
      opacity: 1; cursor: not-allowed; white-space: nowrap;
    }
    #onlineScreen :is(#createBtn, #lobbyPlay, button[value="join"]) {
      background: var(--mc-cta-bg) !important; color: var(--mc-cta-ink) !important; border-color: transparent !important;
    }
    #roomSwitchDialog, #directDialog, #roomTargetDialog {
      width: min(370px, calc(100% - 32px)); padding: 24px; border: 1px solid var(--mc-line-strong);
      border-radius: 10px; background: var(--mc-bg-solid); color: var(--mc-ink); box-sizing: border-box;
    }
    :is(#roomSwitchDialog, #directDialog, #roomTargetDialog):modal { overscroll-behavior: contain; margin: auto; }
    :is(#roomSwitchDialog, #directDialog, #roomTargetDialog)::backdrop { background: rgb(0 0 0 / 60%); overflow: hidden; overscroll-behavior: contain; }
    #roomTargetDialog { color-scheme: dark; max-block-size: calc(100dvh - 24px); font: 500 14px/1.5 var(--mc-font); }
    #roomTargetDialog :is(header, .count-limits, footer) { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    #roomTargetDialog h3 { margin: 0; font-size: 18px; }
    #roomTargetValue { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; }
    #roomTargetNote { margin: 6px 0 8px; color: var(--mc-ink-2); }
    #roomTargetRange { display: block; inline-size: 100%; block-size: 44px; margin: 0; accent-color: var(--mc-ink); cursor: pointer; }
    #roomTargetRange:focus-visible { outline: 2px solid var(--mc-ink); outline-offset: 2px; }
    #roomTargetDialog .count-limits { color: var(--mc-ink-2); font-size: 13px; }
    #roomTargetDialog footer { margin-block-start: 18px; }
    #roomTargetDialog button { flex: 1; min-block-size: 44px; }
    #roomTargetDialog button[value="apply"] { background: var(--mc-cta-bg) !important; color: var(--mc-cta-ink) !important; }
    #roomSwitchDialog h3 { font-size: 20px; margin: 0; }
    #roomSwitchText { margin: 8px 0 20px; }
    #roomSwitchDialog form { justify-content: flex-end; }
    #directCheck { margin-inline-start: auto; }
    #directDialog {
      inline-size: min(520px, 100% - 32px); max-block-size: calc(100dvh - 24px);
      overflow: auto; padding: 0 20px 16px; font: 500 14px/1.5 var(--mc-font);
    }
    #directDialog form {
      position: sticky; inset-block-start: 0; background: var(--mc-bg-solid);
      display: flex; align-items: center; gap: 8px; padding-block: 12px;
      border-block-end: 1px solid var(--mc-line);
    }
    #directDialog h3 { margin-inline-end: auto; font-size: 19px; }
    #directDialog button { padding-inline: 12px; min-block-size: 48px !important; }
    #directDialog dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 9px 18px; }
    #directDialog dt { color: var(--mc-ink-2); }
    #directDialog dd { margin: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
    #directAdvice { border-block-start: 1px solid var(--mc-line); padding-block-start: 12px; color: var(--mc-ink-2); }
    @container (max-width: 460px) {
      #roomListTable :is(th, td) { padding-inline: 3px; font-size: 12px; }
      #roomListTable tbody th { max-width: 7em; }
      #roomListTable td button { padding-inline: 8px; }
    }
    @media (max-width: 720px), (max-height: 520px) {
      .lobby-tools { padding-block: 6px; }
      .lobby-foot { gap: 4px 8px; }
    }
    #bcFovReset,
    #bcWeaponSensReset {
      min-height: 40px;
      padding: 0 14px;
      border-radius: 8px;
      font: 600 13px/1 var(--mc-font);
      color: var(--mc-ink);
      background: var(--mc-surface-hover);
      border: 1px solid var(--mc-line-strong);
      cursor: pointer;
    }
    #bcFovReset:hover:not(:disabled),
    #bcWeaponSensReset:hover:not(:disabled) {
      background: #313744;
    }
    @media (max-width: 720px), (max-height: 520px) {
      .ui-sheet-head { padding-bottom: 10px; }
      .ui-sheet-body { padding-block: 12px; gap: 12px !important; }
      .ui-sheet-foot { padding-block: 10px max(10px,env(safe-area-inset-bottom)); }
    }
    .ui-btn, .ui-back {
      border-radius: 8px !important;
      background: var(--mc-surface) !important;
      border: 1px solid var(--mc-line) !important;
      color: var(--mc-ink) !important;
      box-shadow: none !important;
      font: 600 13px/1 var(--mc-font) !important;
    }
    .ui-btn:hover:not(:disabled), .ui-back:hover {
      background: var(--mc-surface-hover) !important;
      border-color: var(--mc-line-strong) !important;
    }
    .ui-btn:active:not(:disabled), .ui-back:active {
      transform: scale(0.985) !important;
    }
    .ui-tabs {
      padding: 10px var(--page-right) 10px var(--page-left);
      border-bottom: 1px solid var(--mc-line);
    }
    .ui-tabs button[role="tab"] {
      border-radius: 6px;
      font: 600 14px/1 var(--mc-font);
      border-color: transparent;
      background: transparent;
    }
    .ui-tabs button[role="tab"][aria-selected="true"] {
      background: var(--mc-choice-bg);
      color: var(--mc-choice-ink);
      border-color: var(--mc-choice-border);
    }
    #settingsMenu { overflow: clip; }
    #settingsMenu .ui-sheet-body {
      container: settings / inline-size;
      grid-template-columns: minmax(0, 1fr);
    }
    #settingsMenu .bcs-aim-section { max-width: none; }
    #settingsSaveStatus { color: var(--mc-ink-2); }
    #settingsGraphics { margin-inline-start: auto; min-height: 44px; white-space: nowrap; }
    #settingsDone { min-width: 88px; min-height: 44px; }
    @media (orientation: landscape) and (min-width: 520px) and (max-height: 520px) {
      #settingsMenu .ui-sheet {
        display: grid; grid-template-columns: auto minmax(0, 1fr);
        grid-template-rows: auto minmax(0, 1fr) auto;
      }
      #settingsMenu .ui-sheet-head, #settingsTabs { padding-block: var(--page-top) 7px; }
      #settingsMenu .ui-sheet-head { padding-inline-end: 0; }
      #settingsMenu .ui-sheet-foot { padding-block-start: 6px; }
      #settingsTabs { justify-content: safe end; }
      #settingsGraphics { padding-inline: 10px; }
      @media (max-width: 580px) {
        #settingsTabs { padding-inline-start: 6px; }
        #settingsTabs button[role=tab] { padding-inline: 7px; }
      }
      #settingsMenu :is(.ui-sheet-head, .ui-tabs, .ui-sheet-foot) button { min-block-size: 44px; }
      #settingsMenu .ui-sheet-body, #settingsMenu .ui-sheet-foot { grid-column: 1 / -1; }
      #settingsMenu .ui-sheet-body { padding-block: 8px !important; }
      #settingsMenu .ui-sheet-foot { padding-block-end: max(5px, env(safe-area-inset-bottom)) !important; }
      #onlineScreen .ui-sheet-head { padding-bottom: 7px; }
    }
    /* Success notices can still be visible when the queue position arrives.
       Stack the two in the available lane rather than covering the roster. */
    #roomNotices {
      position: fixed; z-index: 30; pointer-events: none;
      display: flex; flex-direction: column; align-items: center; gap: 6px;
      top: calc(var(--bc-safe-top) + 52px); left: 50%; transform: translateX(-50%);
      inline-size: max-content; max-inline-size: calc(100% - 32px);
    }
    #hint:not([hidden]) ~ #roomNotices {
      top: calc(max(18px, var(--bc-safe-top)) + 52px); left: max(28px, env(safe-area-inset-left));
      transform: none; align-items: flex-start; max-inline-size: min(480px, 100% - var(--home-roster-width) - 76px);
    }
    body.started #roomNotices {
      top: calc(max(16px, var(--bc-safe-top)) + 48px); max-inline-size: min(520px, 50%);
    }
    body.started.touch-playing #roomNotices {
      top: calc(max(8px, var(--bc-safe-top)) + 42px); z-index: 41;
    }
    body.scoreboard-open #roomNotices { visibility: hidden; }
    .net-banner button:first-of-type {
      background: #ffffff !important;
      color: #111317 !important;
      border-bottom-color: transparent !important;
    }
    .ui-pause {
      background: linear-gradient(90deg, rgba(14, 16, 20, 0.90), rgba(14, 16, 20, 0.56) 400px, rgba(14, 16, 20, 0.22)) !important;
    }
    .ui-pause-card {
      border-right: 1px solid var(--mc-line) !important;
      padding-inline: var(--page-left) var(--page-right);
      gap: 16px;
    }
    .ui-pause-score { margin-top: 12px; }
    #pauseContext, .ui-pause .ui-hint { color: var(--mc-ink-2); }
    .ui-pause .ui-hint:empty { display: none; }
    .ui-pause .ui-hint:not(:empty) + .ui-hint { margin-top: -8px; }
    .ui-pause-actions .ui-btn { min-height: 44px; }
    @media (max-height: 520px) {
      .ui-pause-card { gap: 10px; }
      .ui-pause-actions { gap: 8px; }
      .ui-pause-score { margin-top: 6px; }
    }
    .ui-pause-actions .ui-cta {
      width: 100% !important;
    }

    /* ================= Combat HUD: Matte Carbon & Clean Tabular Numerals ================= */
    .ui-hud {
      font-family: var(--mc-font) !important;
      text-shadow: none !important;
    }
    .hud-score {
      top: max(16px, env(safe-area-inset-top)) !important;
      display: flex !important;
      align-items: center !important;
      gap: 14px !important;
      padding: 6px 16px !important;
      border-radius: 8px !important;
      background: var(--mc-bg) !important;
      border: 1px solid var(--mc-line) !important;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25) !important;
      clip-path: none !important;
    }
    .hud-side {
      background: transparent !important;
      padding: 0 !important;
      width: auto !important;
    }
    .hud-side.is-red b { color: var(--mc-red) !important; font: 700 22px/1 var(--mc-font) !important; }
    .hud-side.is-blue b { color: var(--mc-blue) !important; font: 700 22px/1 var(--mc-font) !important; }
    .hud-score.is-ffa .hud-side.is-red b { color: #ffffff !important; }
    .hud-score.is-ffa .hud-side.is-blue b { color: var(--mc-ink-2) !important; }
    .hud-mode {
      background: transparent !important;
      padding: 0 4px !important;
      gap: 2px !important;
    }
    #hudMode { font: 600 12px/1.1 var(--mc-font) !important; color: var(--mc-ink) !important; }
    #hudGoal { font: 500 10px/1.1 var(--mc-font) !important; color: var(--mc-ink-2) !important; }

    .hud-net {
      top: max(16px, env(safe-area-inset-top)) !important;
      right: max(20px, env(safe-area-inset-right)) !important;
      padding: 8px 12px !important;
      border-radius: 8px !important;
      background: var(--mc-bg) !important;
      border: 1px solid var(--mc-line) !important;
      font: 500 12px/1 var(--mc-mono) !important;
      color: var(--mc-ink) !important;
    }

    .hud-vitals {
      left: max(24px, env(safe-area-inset-left)) !important;
      bottom: max(22px, env(safe-area-inset-bottom)) !important;
      width: 224px !important;
      padding: 12px 14px !important;
      border-radius: 8px !important;
      background: var(--mc-bg) !important;
      border: 1px solid var(--mc-line) !important;
      gap: 8px !important;
    }
    #hudHp { font: 700 32px/1 var(--mc-font) !important; letter-spacing: -0.02em; }
    #hudKd { font: 500 12px/1 var(--mc-font) !important; color: var(--mc-ink-2) !important; }
    .hud-hpbar {
      height: 4px !important;
      border-radius: 2px !important;
      background: rgba(255, 255, 255, 0.14) !important;
      box-shadow: none !important;
    }
    .hud-hpbar span { background: #ffffff !important; }
    .hud-vitals.is-mid .hud-hpbar span { background: #e8b34a !important; }
    .hud-vitals.is-low .hud-hpbar span { background: var(--mc-red) !important; }
    .hud-vitals.is-low #hudHp { color: var(--mc-red) !important; }

    .hud-weapon {
      right: max(24px, env(safe-area-inset-right)) !important;
      bottom: max(22px, env(safe-area-inset-bottom)) !important;
      min-width: 184px !important;
      padding: 12px 14px !important;
      border-radius: 8px !important;
      background: var(--mc-bg) !important;
      border: 1px solid var(--mc-line) !important;
      gap: 6px !important;
    }
    #hudAmmo { font: 700 32px/1 var(--mc-font) !important; letter-spacing: -0.02em; }
    #hudMag { font: 500 14px/1 var(--mc-font) !important; color: var(--mc-ink-2) !important; }
    #hudGun { font: 600 12px/1 var(--mc-font) !important; color: var(--mc-ink-2) !important; }
    .hud-slots { display: none !important; }
    .hud-reload { height: 3px !important; background: rgba(255, 255, 255, 0.14) !important; }
    .hud-reload span { background: #ffffff !important; }

    body.ui3 #killfeed .kf {
      border-radius: 6px !important;
      background: var(--mc-bg) !important;
      border: 1px solid var(--mc-line) !important;
      box-shadow: none !important;
      padding: 5px 10px !important;
      font: 500 12px/1.3 var(--mc-font) !important;
    }
    body.ui3 #toast {
      border-radius: 8px !important;
      background: var(--mc-bg-solid) !important;
      border: 1px solid var(--mc-line-strong) !important;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35) !important;
      font: 500 13px/1.4 var(--mc-font) !important;
      padding: 8px 16px !important;
    }

    /* ================= Mobile Landscape Responsive (e.g. 844x390) ================= */
    @media (max-height: 520px), (max-width: 900px) {
      .ui-wordmark {
        left: max(16px, env(safe-area-inset-left));
        top: max(14px, var(--bc-safe-top));
        font-size: 16px !important;
      }
      .mc-topbar {
        --home-top: max(10px, var(--bc-safe-top));
        right: max(14px, env(safe-area-inset-right));
        gap: 6px;
        max-width: calc(100dvw - 140px - max(14px, env(safe-area-inset-right)) - max(16px, env(safe-area-inset-left)));
      }
      #hint:not([hidden]) ~ #roomNotices {
        top: calc(max(10px, var(--bc-safe-top)) + 52px); left: max(16px, env(safe-area-inset-left));
        max-inline-size: min(340px, 100% - var(--home-roster-width) - max(16px, env(safe-area-inset-left)) - max(14px, env(safe-area-inset-right)) - 12px);
      }
      #mcTopBar #roomBadge { min-width: auto !important; padding-inline: 8px; gap: 5px; }
      #mcTopBar .mc-pill { min-block-size: 44px; white-space: nowrap; }
      .mc-pill { height: 38px; padding: 0 11px; font-size: 12px; }
      .ui-room-connect { padding: 3px !important; gap: 4px !important; }
      .ui-room-connect > .ui-btn,
      .ui-join-row .ui-btn { height: 30px !important; min-height: 30px !important; padding: 0 9px !important; font-size: 12px !important; }
      .ui-join-row .ui-input { width: 74px !important; min-width: 74px !important; flex: 0 0 74px !important; height: 30px !important; min-height: 30px !important; font-size: 11px !important; }
      .ui-rail {
        left: max(16px, env(safe-area-inset-left)) !important;
        bottom: max(14px, env(safe-area-inset-bottom)) !important;
        gap: 8px !important;
      }
      .ui-modepick-name { font-size: 20px !important; }
      .ui-modepick-rule { font-size: 12px !important; }
      .ui-cta { height: 42px !important; min-height: 42px !important; padding: 0 24px !important; font-size: 14px !important; }
      .ui-row, .ui-row-profile { height: 42px !important; min-height: 42px !important; padding: 0 12px !important; font-size: 12px !important; }
    }

    /* Phone portrait & landscape HUD clearances (Saltline-inspired corner balance) */
    body.touch-playing .hud-score {
      top: max(8px, var(--bc-safe-top)) !important;
      bottom: auto !important;
      transform: translateX(-50%) scale(0.86) !important;
      transform-origin: center top !important;
      padding: 4px 12px !important;
    }
    @media (max-width: 720px) {
      /* The five 40px tools have four 6px gaps. Keep room for two-digit scores. */
      body.touch-playing .hud-score {
        left: min(50%, calc(100% - max(12px, env(safe-area-inset-right)) - 224px - 70px));
        gap: 8px !important; padding-inline: 8px !important;
      }
    }
    body.touch-playing .hud-vitals {
      left: max(12px, env(safe-area-inset-left)) !important;
      bottom: max(10px, env(safe-area-inset-bottom)) !important;
      top: auto !important;
      width: auto !important;
      min-width: 148px !important;
      padding: 7px 11px !important;
      gap: 4px !important;
      background: rgba(14, 16, 20, 0.58) !important;
    }
    body.touch-playing #hudHp { font-size: 22px !important; }
    body.touch-playing #hudKd { font-size: 11px !important; white-space: nowrap !important; }
    body.touch-playing .hud-weapon {
      right: max(12px, env(safe-area-inset-right)) !important;
      left: auto !important;
      bottom: auto !important;
      top: calc(max(8px, var(--bc-safe-top)) + 48px) !important;
      transform: none !important;
      min-width: 96px !important;
      padding: 5px 10px !important;
      gap: 2px !important;
      align-items: flex-end !important;
      justify-items: end !important;
      background: rgba(14, 16, 20, 0.56) !important;
    }
    body.touch-playing #hudAmmo { font-size: 24px !important; }
    body.touch-playing #hudMag { font-size: 11px !important; }
    body.touch-playing #hudGun { font-size: 10px !important; }
    body.touch-playing .hud-net {
      top: max(10px, var(--bc-safe-top)) !important;
      left: max(12px, env(safe-area-inset-left)) !important;
      right: auto !important;
      bottom: auto !important;
      height: auto !important;
      width: auto !important;
      transform: none !important;
      padding: 5px 9px !important;
      font-size: 11px !important;
      white-space: nowrap !important;
      background: rgba(14, 16, 20, 0.58) !important;
    }
    body.touch-playing #roomBadge {
      top: calc(max(10px, var(--bc-safe-top)) + 30px) !important;
      left: max(12px, env(safe-area-inset-left)) !important;
      right: auto !important;
      width: auto !important;
      max-width: 170px !important;
      height: 24px !important;
      padding: 0 8px !important;
      background: rgba(14, 16, 20, 0.68) !important;
      border: 1px solid rgba(255, 255, 255, 0.16) !important;
      border-radius: 7px !important;
      box-shadow: none !important;
      font-size: 0 !important;
    }
    body:is(.touch-playing, .touch-editing) #minimap {
      top: calc(max(10px, var(--bc-safe-top)) + 34px) !important;
      left: max(12px, env(safe-area-inset-left)) !important;
    }
    body:is(.touch-playing, .touch-editing):has(#roomBadge:not(.hidden)) #minimap {
      top: calc(max(10px, var(--bc-safe-top)) + 60px) !important;
    }
    /* Match compact Matte Carbon aesthetic on desktop as well; stays under top-right .hud-net, far from bottom-right .hud-weapon */
    body.ui3:not(.touch-playing) #roomBadge {
      top: calc(max(16px, var(--bc-safe-top)) + 40px) !important;
      right: max(20px, env(safe-area-inset-right)) !important;
      left: auto !important;
      width: auto !important;
      min-width: 136px !important;
      background: var(--mc-bg) !important;
      border: 1px solid var(--mc-line) !important;
      border-radius: 8px !important;
      box-shadow: none !important;
    }
    body.ui3 #roomBadge.hidden { display: none !important; }
    body.touch-playing #killfeed {
      top: calc(max(8px, var(--bc-safe-top)) + 106px) !important;
      right: max(12px, env(safe-area-inset-right)) !important;
    }
    body.ui3.touch-playing #killfeed .kf { padding: 2px 6px !important; }
    @media (max-height: 520px) {
      body.touch-playing #killfeed .kf:nth-last-child(n+3) { display: none; }
    }
  `);

  /* Role & match workbench. Keep the world visible between individual controls. */
  BC.style('ui-role-match', `
    body:has(#playSetupScreen:not([hidden])) #roomBadge { visibility: hidden; }
    #playSetupScreen {
      --prep-shade: rgb(9 13 19 / .60);
      --prep-edge: rgb(7 10 16 / .32);
      --prep-glass: rgb(20 24 31 / .70);
      --prep-hover: rgb(42 47 57 / .88);
      --prep-sub: rgb(245 246 248 / .82);
      --prep-shadow: 0 2px 8px rgb(0 0 0 / .44);
      --prep-gap: clamp(16px, 3dvh, 32px);
      --prep-gutter: var(--page-gutter);
      --prep-radius: 12px;
      --prep-control: 48px;
      color-scheme: dark;
      background: linear-gradient(90deg, var(--prep-edge), transparent 42% 58%, var(--prep-edge)), var(--prep-shade);
      font-variant-numeric: tabular-nums;
    }
    #playSetupScreen .prep-board {
      position: relative; display: grid; grid-template-rows: auto minmax(0, 1fr); gap: var(--prep-gap);
      inline-size: 100%; max-inline-size: 1504px; block-size: 100%; min-inline-size: 0;
      margin-inline: auto; padding-block: var(--page-top) max(24px, env(safe-area-inset-bottom));
      padding-inline: max(var(--prep-gutter), env(safe-area-inset-left)) max(var(--prep-gutter), env(safe-area-inset-right));
    }
    .prep-header { display: flex; align-items: center; }
    #playSetupTitle { text-shadow: var(--prep-shadow); white-space: nowrap; }
    #playSetupStatusHost { margin-inline-start: auto; min-inline-size: 0; text-align: end; }
    #playSetupStatusHost #lobbyStatus { color: var(--prep-sub); font-size: 13px; text-shadow: var(--prep-shadow); }
    #playSetupStart { border-radius: var(--prep-radius) !important; white-space: nowrap; }
    #playSetupScreen .prep-button, #playSetupScreen #bcSeedRandom, .prep-name, #prepOptions #throwKit select {
      min-block-size: var(--prep-control); border-radius: var(--prep-radius);
      border: 1px solid var(--mc-line-strong); background: var(--prep-glass); color: var(--mc-ink);
      font: 600 15px/1.25 var(--mc-font);
    }
    #playSetupScreen .prep-button, #playSetupScreen #bcSeedRandom {
      display: inline-flex; align-items: center; justify-content: center;
      gap: 8px; padding-inline: 16px; cursor: pointer; white-space: nowrap;
    }
    #playSetupScreen svg { stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; fill: none; }
    #playSetupScreen #bcSeedRandom:disabled { color: var(--prep-sub); cursor: not-allowed; }
    #playSetupContent {
      display: grid; min-inline-size: 0; min-block-size: 0;
      grid-template-areas: "modes model options" "strip strip strip";
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.32fr) minmax(0, 1fr);
      grid-template-rows: minmax(0, 1fr) auto;
      gap: var(--prep-gap) clamp(12px, 2dvw, 40px);
    }
    #prepModes { grid-area: modes; }
    #prepOptions { grid-area: options; }
    .bcs-wheel { display: contents; }
    .prep-item-label { display: none; }
    .prep-side {
      min-inline-size: 0; min-block-size: 0; max-block-size: 100%; padding: 4px;
      align-self: center; display: flex; flex-direction: column; gap: var(--prep-gap);
      overflow: auto; overscroll-behavior: contain;
    }
    .prep-side > * { flex: none; }
    @media (min-width: 801px) and (min-height: 581px) {
      /* Equal top edges, including when one column has fewer options. */
      .prep-side { block-size: min(100%, calc(484px + 2 * var(--prep-gap))); }
      #prepOptions #throwKit { border-block-start: 1px solid var(--mc-line-strong); padding-top: var(--prep-gap); }
      #prepOptions .ui-bots.is-off + #throwKit { padding-top: 0; border: 0; }
    }
    #playSetupContent .bcs-label, #prepOptions .prep-label, #throwTitle {
      font: 600 16px/1.35 var(--mc-font); color: var(--mc-ink); text-shadow: var(--prep-shadow);
    }
    #playSetupContent button[aria-pressed="false"] {
      --mc-choice-bg: var(--prep-glass); --mc-choice-border: var(--mc-line);
      --mc-choice-sub: var(--prep-sub);
    }
    #playSetupContent .bcs-modes { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
    #playSetupContent .bcs-mode {
      min-block-size: 60px; border-radius: var(--prep-radius); gap: 4px 8px; padding: 8px 16px;
    }
    #playSetupContent .bcs-mode-name { font-size: 16px; white-space: nowrap; }
    #bcModeGrid .bcs-mode[aria-pressed=false] .bcs-mode-rule { color: var(--mc-ink-2); }
    #playSetupContent .bcs-mode-rule, #playSetupContent .bcs-note { font-size: 13px; }
    #playSetupContent .bcs-map-section {
      display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center;
      padding: 0; border: 0; gap: 4px 8px;
    }
    #playSetupContent .bcs-seedrow { display: contents; }
    #bcSeedValue { grid-row: 2; font: 500 15px/1.25 var(--mc-mono); color: var(--prep-sub); overflow-wrap: anywhere; }
    #bcSeedRandom { grid-column: 2; grid-row: 1 / 3; }
    #prepOptions .ui-bots { margin: 0; grid-template-columns: minmax(0, 1fr); gap: 12px; }
    #prepOptions .prep-seats { display: contents; }
    #prepOptions .prep-label { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 8px; }
    #prepOptions .ui-bots > span:not(:first-child) { margin-block-start: calc(var(--prep-gap) - 12px); }
    #prepOptions .ui-bots-hint { margin: 0 0 0 auto; font: 500 13px/1.3 var(--mc-font); color: var(--prep-sub); }
    #prepOptions .ui-bots-row { gap: 4px; }
    #prepOptions .ui-bots-count { grid-template-columns: minmax(max-content, 1.3fr) repeat(4, minmax(0, 1fr)) minmax(max-content, 1fr); }
    #prepOptions .ui-bots-row button {
      min-inline-size: 0; min-block-size: var(--prep-control); border-radius: var(--mc-r);
      font-size: 14px; padding: 4px;
    }
    #prepOptions #throwKit {
      display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; gap: 12px;
    }
    #throwTitle, #throwNote { grid-column: 1 / -1; }
    #prepOptions #throwKit label { display: grid; gap: 8px; color: var(--prep-sub); font-size: 13px; min-inline-size: 0; }
    #prepOptions #throwKit select { inline-size: 100%; min-inline-size: 0; padding: 8px; }
    #prepOptions #throwNote, #playSetupContent #bcConfigHint { color: var(--prep-sub); text-shadow: var(--prep-shadow); }

    #characterChooser {
      grid-area: model; display: grid; grid-template-rows: minmax(0, 1fr) auto auto; align-self: center;
      block-size: min(100%, 680px); min-block-size: 0; min-inline-size: 0; gap: 16px;
    }
    .prep-stage {
      position: relative; min-block-size: 0; display: flex; justify-content: space-between; align-items: center;
      touch-action: none;
    }
    .prep-figure { position: absolute; inset: 0; pointer-events: none; }
    .prep-figure::before {
      content: ""; position: absolute; inset-block-end: 1%; inset-inline: 24%; block-size: 10%;
      background: radial-gradient(ellipse closest-side, rgb(0 0 0 / .76), transparent);
    }
    #characterModel { position: relative; display: block; inline-size: 100%; block-size: 100%; object-fit: contain; transform: scaleY(-1); }
    #characterPortrait { position: absolute; inset: 0; margin: auto; block-size: 50%; max-inline-size: 54%; object-fit: contain; image-rendering: pixelated; }
    #playSetupScreen .prep-stage button { z-index: 1; padding: 0; inline-size: var(--prep-control); border-radius: 50%; }
    .prep-caption { display: flex; align-items: baseline; justify-content: center; gap: 12px; text-shadow: var(--prep-shadow); }
    #characterSelected { font: 700 28px/1.2 var(--mc-font); }
    .prep-identity { text-align:center; min-inline-size:0; container-type:inline-size; }
    .prep-identity .prep-caption { margin:0; }
    #characterRole { font:650 clamp(13px,5cqw,17px)/1.2 var(--mc-font); }
    #characterRole,#chars .role-group>span { display:inline-flex; align-items:center; justify-content:center; gap:4px; }
    #characterRole svg,#chars .role-group svg { width:1.1em; height:1.1em; stroke:currentColor; stroke-width:1.9; fill:none; stroke-linejoin:round; stroke-linecap:round; }
    .prep-compact .prep-identity .prep-caption { align-items:center; }
    @media(max-width:630px) {
      .prep-compact #characterIndex{display:none}
      .prep-compact #characterBrief{font-size:clamp(9px,4.8cqw,12px)}
    }
    #characterBrief { margin:3px 0 0; font:500 clamp(10px,4.6cqw,15px)/1.35 var(--mc-font); text-shadow:var(--prep-shadow); }
    #chars .role-group { flex:none; display:grid; gap:4px; text-align:center; color:var(--role-color); font:600 14px/1.2 var(--mc-font); }
    #chars .role-group>div { display:flex; gap:5px; padding:5px; border:1px solid currentColor; border-radius:15px; background:#0e1015bc; }
    #chars .role-group:has(.active)>div { box-shadow:inset 0 0 0 1px currentColor; background:color-mix(in srgb,var(--role-color) 14%,#13171d); }
    .prep-compact #chars .role-group { font-size:12px; gap:2px; }
    .prep-compact #chars .role-group>div { padding:3px; gap:4px; }
    #characterIndex { color: var(--prep-sub); font: 500 15px/1 var(--mc-font); white-space: nowrap; }
    .prep-name {
      display: flex; align-items: center; justify-self: center; inline-size: min(100%, 320px);
      padding-inline-start: 16px; overflow: clip;
    }
    .prep-name:focus-within { border-color: var(--mc-cta-bg); }
    .prep-name label { font-size: 13px; color: var(--prep-sub); }
    .prep-name #nameInput {
      flex: 1; inline-size: 0; min-height: 44px; padding-inline: 8px; text-align: center;
      font: 600 16px/1.3 var(--mc-font); border: 0; background: transparent; user-select: text; -webkit-user-select: text;
    }
    .prep-name #randomName {
      cursor: pointer; background: transparent; display: grid; place-items: center; border: 0;
      min-inline-size: 44px; min-block-size: 44px; border-radius: var(--mc-r);
    }
    .prep-name #randomName:focus-visible { outline-offset: -4px; }
    #playSetupScreen #chars {
      position: relative; grid-area: strip; justify-self: center; min-inline-size: 0; max-inline-size: 100%;
      display: flex; gap: clamp(4px, .5dvw, 8px); padding: 4px; overflow: auto;
      scroll-snap-type: x proximity; scroll-padding-inline: 36px; overscroll-behavior-x: contain; scrollbar-width: none;
    }
    #playSetupScreen #chars::-webkit-scrollbar { display: none; }
    #playSetupScreen #chars .char {
      --size: clamp(44px, 4.5dvw, 64px);
      flex: 0 0 var(--size); inline-size: var(--size); block-size: var(--size); min-height: 0;
      display: grid; place-items: center; padding: 4px; gap: 0; font-size: 0;
      border: 1px solid var(--mc-choice-border); border-radius: var(--prep-radius);
      background: var(--mc-choice-bg); box-shadow: none; scroll-snap-align: center;
    }
    #playSetupScreen #chars .char canvas {
      width: calc(var(--size) - 10px); height: calc(var(--size) - 10px); border-radius: 7px;
    }
    #playSetupScreen #chars .char:focus-visible { outline-offset: 1px; }
    @media (hover: hover) {
      #playSetupContent button[aria-pressed="false"]:hover:not(:disabled) {
        --mc-choice-bg: var(--prep-hover); --mc-choice-border: var(--mc-line-strong);
      }
      #playSetupScreen :is(.prep-button, #bcSeedRandom, #randomName, #throwKit select):hover:not(:disabled) {
        background: var(--prep-hover);
      }
    }
    #playSetupScreen button:active:not(:disabled) { transform: scale(.97); }
    @media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
      #playSetupScreen { --prep-glass: var(--mc-bg-solid); --prep-shade: rgb(9 13 19 / .88); --prep-sub: var(--mc-ink); }
    }
    @media (max-width: 1080px), (max-height: 680px) {
      #playSetupScreen { --prep-control: 44px; --prep-gap: 16px; --prep-radius: 8px; }
      #playSetupScreen .prep-board { padding-block: var(--page-top) max(12px, env(safe-area-inset-bottom)); }
      #playSetupContent { grid-template-columns: minmax(0, 1fr) minmax(0, 1.06fr) minmax(0, 1fr); column-gap: 12px; }
      #playSetupContent .bcs-mode { min-height: 52px; padding: 8px; }
      #playSetupContent .bcs-mode-name { font-size: 14px; }
      #playSetupContent .bcs-mode-rule { font-size: 12px; }
      #prepOptions .ui-bots, #prepOptions #throwKit { gap: 8px; }
      #prepOptions .ui-bots-row button { padding-inline: 2px; font-size: 13px; }
      #prepOptions #throwKit select { font-size: 14px; padding: 4px; }
      #characterSelected { font-size: 22px; }
      #characterChooser { gap: 8px; }
    }
    /* Landscape phones: a wheel, a model and a short grouped list. The top
       segmented control has its own space even on a 568px screen. */
    #playSetupScreen.prep-compact {
      --prep-gap: 12px; --prep-gutter: var(--page-gutter); --prep-pad: 16px;
      --prep-top: var(--page-top); --prep-bottom: max(8px, env(safe-area-inset-bottom));
      --prep-left: max(var(--prep-gutter), env(safe-area-inset-left), env(safe-area-inset-right));
      --prep-right: var(--prep-left);
      --prep-panel: rgb(19 23 30 / .78); --prep-pick: rgb(255 255 255 / .14);
      --prep-seat-start: 176px; --prep-seat-end: 124px; --wheel-step: 44px; --map-row: 52px;
      --prep-face: 52px; --prep-caption: 15px; --prep-display: 20px;
    }
    #playSetupScreen.prep-compact .prep-board {
      padding: var(--prep-top) var(--prep-right) var(--prep-bottom) var(--prep-left); gap: var(--prep-gap);
    }
    .prep-compact .prep-header { gap: 8px; }
    .prep-compact #playSetupTitle, .prep-compact #characterSelected { font-size: var(--prep-display); }
    #playSetupScreen.prep-compact #playSetupStart {
      min-width: 0 !important; height: 44px !important; min-height: 44px !important;
      padding-inline: 20px !important; margin-inline-start: auto; border-radius: 24px !important;
    }
    .prep-compact #playSetupStatusHost {
      position: absolute; inline-size: 1px; block-size: 1px; overflow: clip; clip-path: inset(50%);
    }
    .prep-compact #playSetupContent {
      /* Both sides share the same content-sized track. The model uses all
         three rows, independent of how much space the controls need. */
      grid-template-areas: ". model ." "modes model options" ". model ." "strip strip strip";
      grid-template-rows: minmax(0, 1fr) auto minmax(0, 1fr) auto;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.16fr) minmax(0, 1fr);
      gap: 0 var(--prep-gap);
    }
    .prep-compact .prep-side {
      align-self: stretch; max-block-size: none;
      gap: 0; justify-content: space-between;
      background: var(--prep-panel); border: 1px solid var(--mc-line);
      border-radius: 20px; padding: 4px var(--prep-pad); scrollbar-width: none;
    }
    .prep-compact #characterChooser { grid-template-rows: minmax(0, 1fr) auto; gap: 0; }
    .prep-compact #characterIndex { font-size: 13px; }
    .prep-compact .prep-caption { gap: 8px; }
    .prep-compact #prepModes { justify-content: flex-start; }
    .prep-compact #prepModes .bcs-section { gap: 0; }
    .prep-compact #prepModes :is(.bcs-label, #bcSeedValue), .prep-compact #prepOptions .prep-label {
      font: 500 var(--prep-caption)/1.4 var(--mc-font); color: var(--prep-sub); text-shadow: none;
    }
    .prep-compact #prepModes #bcModeLabel { display: none; }
    .prep-compact .bcs-wheel { display: block; position: relative; }
    .prep-compact .bcs-wheel::before {
      content: ""; position: absolute; inset: var(--wheel-step) 0;
      background: var(--prep-pick); border-radius: 10px; pointer-events: none;
    }
    .prep-compact #bcModeGrid {
      position: relative; display: flex; flex-direction: column; gap: 0;
      block-size: calc(3 * var(--wheel-step)); overflow-y: auto; overscroll-behavior: contain;
      scroll-snap-type: y mandatory; scrollbar-width: none; touch-action: pan-y;
      mask-image: linear-gradient(transparent, black 23% 77%, transparent);
    }
    .prep-compact #bcModeGrid::-webkit-scrollbar { display: none; }
    .prep-compact #bcModeGrid[data-locked=true] { overflow-y: hidden; }
    .prep-compact #bcModeGrid::before, .prep-compact #bcModeGrid::after {
      content: ""; flex: 0 0 var(--wheel-step);
    }
    .prep-compact #bcModeGrid .bcs-mode[aria-pressed] {
      flex: 0 0 var(--wheel-step); min-height: 0; padding: 0; display: grid; place-items: center;
      grid-template-columns: minmax(0, 1fr); background: transparent; opacity: 1;
      border: 0; box-shadow: none; scroll-snap-align: center; outline-offset: -3px;
    }
    .prep-compact #bcModeGrid .bcs-mode-name {
      color: var(--mc-ink); font: 600 var(--prep-display)/1.2 var(--mc-font);
      opacity: calc(1 - .34 * var(--wheel-distance, 0));
      transform: scale(calc(1 - .16 * var(--wheel-distance, 0))) scaleY(calc(1 - .12 * var(--wheel-distance, 0)));
    }
    .prep-compact #bcModeGrid :is(.bcs-mode-rule, .bcs-teams), .prep-compact #prepModes #bcConfigHint { display: none; }
    .prep-compact #prepModes .bcs-map-section {
      grid-template-columns: auto minmax(0, 1fr) auto; column-gap: 8px;
      min-block-size: var(--map-row); border-block-start: 1px solid var(--mc-line);
    }
    .prep-compact #prepModes #bcSeedValue { grid-row: auto; white-space: nowrap; font-size: 13px; }
    .prep-compact #prepModes #bcSeedRandom {
      grid-area: auto; background: none; border: 0; padding: 0; min-inline-size: 44px; font-size: var(--prep-caption);
    }
    .prep-compact #prepOptions .prep-name {
      background: none; border: 0; border-radius: 0; padding: 0;
      border-block-end: 1px solid var(--mc-line); min-block-size: 48px;
    }
    .prep-compact #prepOptions .prep-name:focus-within { border-color: var(--mc-ink); }
    .prep-compact .prep-name label { font-size: var(--prep-caption); }
    .prep-compact #prepOptions #randomName { margin-inline-end: -8px; }
    .prep-compact #prepOptions .ui-bots { container-type: normal; gap: 4px; }
    .prep-compact #prepOptions:has(.ui-bots.is-off, .ui-bots-count button:first-child[aria-pressed=true]) .prep-name {
      flex: 1; border-block-end: 0;
    }
    .prep-compact #prepOptions:has(.ui-bots.is-off, .ui-bots-count button:first-child[aria-pressed=true]) #throwKit {
      flex: 2; align-items: stretch; grid-template-rows: repeat(2, minmax(44px, 1fr));
    }
    .prep-compact #prepOptions .ui-bots > .prep-label { margin: 0; }
    .prep-compact #prepOptions .prep-seats {
      position: absolute; inset-block-start: var(--prep-top);
      inset-inline: calc(var(--prep-left) + var(--prep-seat-start)) calc(var(--prep-right) + var(--prep-seat-end));
      display: flex; gap: 12px; align-items: center; justify-content: center;
    }
    .prep-compact #prepOptions .prep-seats .prep-label { white-space: nowrap; }
    .prep-compact #prepOptions .prep-seats .ui-bots-hint { display: none; }
    .prep-compact #prepOptions .ui-bots-row {
      border-radius: 12px; background: var(--prep-pick); gap: 0; padding: 3px;
    }
    .prep-compact #prepOptions .ui-bots-count { flex: 1; max-inline-size: 368px; background: var(--prep-panel); }
    .prep-compact #prepOptions .ui-bots-row button {
      border: 0; min-height: 38px; border-radius: 9px; font-size: var(--prep-caption); font-weight: 600;
    }
    .prep-compact #prepOptions .ui-bots-row button[aria-pressed=false] { background: none; color: var(--mc-ink); }
    .prep-compact #prepOptions .ui-bots-row button[aria-pressed=false] + button[aria-pressed=false] {
      position: relative;
    }
    .prep-compact #prepOptions .ui-bots-row button[aria-pressed=false] + button[aria-pressed=false]::before {
      content: ""; position: absolute; inset: 28% auto 28% 0; border-inline-start: 1px solid var(--mc-line-strong);
    }
    .prep-compact #prepOptions #throwKit { grid-template-columns: minmax(0, 1fr); gap: 0; }
    .prep-compact #prepOptions :is(#throwTitle, #throwNote) { display: none; }
    .prep-compact #prepOptions #throwKit label {
      display: flex; align-items: center; gap: 0; border-block-start: 1px solid var(--mc-line);
      font-size: var(--prep-caption); white-space: nowrap; font-weight: 500;
    }
    .prep-compact #prepOptions .prep-item-label { display: inline; }
    .prep-compact #prepOptions #throwKit select {
      inline-size: auto; margin-inline-start: auto; background: none; border: 0; text-align: end;
      padding: 0; font: 600 var(--prep-caption)/1.4 var(--mc-font);
    }
    .prep-compact #prepOptions #throwKit option { background: var(--mc-surface); }
    .prep-compact #prepOptions:has(.ui-bots:not(.is-off) .ui-bots-count button:first-child[aria-pressed=false]) #throwKit {
      grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 8px;
    }
    .prep-compact #prepOptions:has(.ui-bots:not(.is-off) .ui-bots-count button:first-child[aria-pressed=false]) #throwKit label {
      flex-direction: column; align-items: stretch; padding-block-start: 4px;
      font-size: 12px; line-height: 16px;
    }
    .prep-compact #prepOptions:has(.ui-bots:not(.is-off) .ui-bots-count button:first-child[aria-pressed=false]) #throwKit .prep-item-label {
      display: none;
    }
    .prep-compact #prepOptions:has(.ui-bots:not(.is-off) .ui-bots-count button:first-child[aria-pressed=false]) #throwKit select {
      margin-inline: 0; inline-size: 100%; text-align: start;
    }
    #playSetupScreen.prep-compact #chars {
      margin-block-start: var(--prep-gap);
      inline-size: min(100%, calc(9 * var(--prep-face) + 104px)); gap: 8px; padding: 4px 12px;
      mask-image: linear-gradient(90deg, transparent, black 12px calc(100% - 20px), transparent);
    }
    #playSetupScreen.prep-compact #chars .char {
      --size: var(--prep-face); border-radius: 14px; border: 0;
      background: var(--prep-panel); opacity: .8;
    }
    #playSetupScreen.prep-compact #chars .char[aria-pressed=true] { background: var(--mc-cta-bg); opacity: 1; }
    #playSetupScreen.prep-compact #chars .char canvas { border-radius: 9px; }
    @media (max-width: 740px), (max-height: 365px) {
      #playSetupScreen.prep-compact {
        --prep-face: 44px; --prep-gap: 8px; --prep-pad: 12px; --prep-gutter: 12px;
        --prep-caption: 13px; --prep-display: 17px;
        --prep-seat-start: 156px; --prep-seat-end: 96px;
        --prep-top: max(8px, var(--bc-safe-top));
      }
      .prep-compact #playSetupContent { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      #playSetupScreen.prep-compact #playSetupStart { padding-inline: 12px !important; }
      .prep-compact #prepOptions .prep-seats { gap: 8px; }
      .prep-compact #prepOptions .prep-item-label { display: none; }
      #playSetupScreen.prep-compact { --map-row: 48px; }
    }
    @media (max-width: 840px) {
      .prep-compact #prepModes .bcs-map-section { grid-template-columns: minmax(0, 1fr) auto; }
      .prep-compact #prepModes #bcSeedValue { grid-row: 2; }
      .prep-compact #prepModes #bcSeedRandom { grid-column: 2; grid-row: 1 / 3; }
    }
    @media (max-height: 375px) {
      #playSetupScreen.prep-compact { --wheel-step: 36px; --prep-gap: 4px; --prep-bottom: max(4px, env(safe-area-inset-bottom)); }
      .prep-compact #prepOptions .ui-bots > .prep-label { display: none; }
      .prep-compact #prepOptions .prep-name { min-block-size: 44px; }
    }
    @media (max-width: 630px) {
      #playSetupScreen.prep-compact { --prep-seat-start: 56px; --prep-pad: 8px; }
      .prep-compact:has(.ui-bots:not(.is-off)) #playSetupTitle {
        position: absolute; inline-size: 1px; block-size: 1px; overflow: clip; clip-path: inset(50%);
      }
      .prep-compact #prepOptions .prep-seats { gap: 6px; }
    }
    @media (max-width: 540px) {
      .prep-compact #prepOptions .prep-seats .prep-label { display: none; }
      .prep-compact #playSetupContent { grid-template-columns: minmax(0, 1fr) minmax(0, .96fr) minmax(0, 1.08fr); }
      #playSetupScreen.prep-compact #prepOptions .prep-rules { gap: 3px; }
      .prep-compact #prepOptions #throwKit select { font-size: 12px; }
      .prep-compact #prepOptions .prep-name #nameInput { padding-inline: 2px; }
    }
    @media (prefers-reduced-motion: reduce) {
      .prep-compact #bcModeGrid .bcs-mode-name { transform: none; }
    }
    @media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
      #playSetupScreen.prep-compact { --prep-panel: var(--mc-bg-solid); }
    }
    @media (max-width: 479px), (orientation: portrait) and (max-width: 860px) {
      #playSetupContent {
        grid-template-areas: "model" "strip" "modes" "options";
        grid-template-columns: minmax(0, 1fr); grid-template-rows: clamp(264px, 44dvh, 460px) repeat(3, max-content);
        gap: 16px; overflow: auto; padding-inline: 4px; overscroll-behavior: contain; align-content: start;
      }
      .prep-stage { touch-action: pan-y pinch-zoom; }
      #playSetupStatusHost { display: none; }
      #playSetupScreen #playSetupStart { min-width: 0 !important; margin-inline-start: auto; padding-inline: 12px !important; }
      .prep-header { gap: 8px; }
      .prep-side { block-size: auto; min-block-size: max-content; max-block-size: none; overflow: visible; gap: 16px; }
      #prepOptions .ui-bots-hint { display: block; }
      #prepOptions #throwKit select { font-size: 16px; }
    }
  `);

  /* ---------------- Restructure Home DOM into Option 2 (Matte Carbon) ---------------- */
  function buildTopBarAndDock() {
    const home = document.getElementById('hint');
    const rail = home && home.querySelector('.ui-rail');
    const squad = home && home.querySelector('.ui-squad');
    const wordmark = document.getElementById('homeTitle');
    if (!home || !rail || !squad || document.getElementById('mcTopBar')) return;

    // Move clean wordmark directly onto Home top-left
    if (wordmark) {
      wordmark.textContent = 'Blockcraft PvP';
      home.insertBefore(wordmark, home.firstChild);
    }

    // Create top-right bar containing Squad (room pill) + Graphics pill + Fullscreen pill
    const topbar = document.createElement('div');
    topbar.id = 'mcTopBar';
    topbar.className = 'mc-topbar';
    // Reuse the network-owned copy button, including its listener and current code.
    const badge = document.getElementById('roomBadge');
    const placeBadge = screen => {
      if (screen === 'home') topbar.prepend(badge);
      else if (badge.parentElement === topbar) home.before(badge);
    };
    placeBadge(BC.flags.menuScreen);
    BC.on('menuScreenChanged', placeBadge);
    topbar.appendChild(squad);

    const gfxBtn = document.createElement('button');
    gfxBtn.type = 'button';
    gfxBtn.id = 'homeGfxBtn';
    gfxBtn.className = 'mc-pill';
    BC.api.ui.bindQualityButton(gfxBtn);

    const fsBtn = document.createElement('button');
    fsBtn.type = 'button';
    fsBtn.id = 'homeFullscreenBtn';
    fsBtn.className = 'mc-pill';
    const fsIn = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
    const fsOut = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>';
    const rootEl = document.documentElement;
    const canApiFs = !!(rootEl && (typeof rootEl.requestFullscreen === 'function' || typeof rootEl.webkitRequestFullscreen === 'function'));
    const syncFs = () => {
      const on = touchIsFullscreen();
      fsBtn.classList.toggle('is-fs-active', on);
      fsBtn.style.display = touchUsesAppDisplay() ? 'none' : '';
      fsBtn.innerHTML = (on ? fsOut : fsIn) + (on ? '退出全屏' : canApiFs ? '全屏' : '怎么全屏');
      fsBtn.setAttribute('aria-pressed', String(on));
    };
    fsBtn.addEventListener('click', touchToggleFullscreen);
    document.addEventListener('fullscreenchange', syncFs);
    document.addEventListener('webkitfullscreenchange', syncFs);
    syncFs();

    topbar.append(gfxBtn, fsBtn);
    home.appendChild(topbar);

    // Launch and the two secondary actions share the bottom dock.
    const launch = rail.querySelector('.ui-launch');
    const menu = rail.querySelector('.ui-menu');
    if (launch && menu && !rail.querySelector('.mc-action-row')) {
      const row = document.createElement('div');
      row.className = 'mc-action-row';
      row.append(launch, menu);
      rail.appendChild(row);
    }
  }

  /* ---------------- Simplified Chinese (zh-CN) Copy Synchronization ---------------- */
  function setText(id, val) {
    const el = document.getElementById(id);
    if (el && el.textContent !== val) el.textContent = val;
  }

  function localizeStatic() {
    const input = document.getElementById('roomInput');
    if (input) input.placeholder = '房间码';
    setText('createBtn', '创建房间');
    setText('menuSettings', '设置');
    setText('playSetupTitle', '角色与对局');
    setText('settingsTitle', '设置');
    setText('pauseTouchLayout', '自定义触控布局');
    setText('settingsTabAim', '瞄准');
    setText('settingsTabReticle', '准星');
    setText('settingsTabAudio', '音频');
    setText('settingsTabControls', '按键');
    const inviteLabel = document.querySelector('.ui-invite .ui-label');
    if (inviteLabel) inviteLabel.textContent = '房间码';
    const deathH2 = document.querySelector('#death h2');
    if (deathH2) deathH2.textContent = '已被淘汰';
  }

  const dynamicButtons = ['play', 'onlineBtn', 'menuCopyRoom', 'menuLeaveRoom', 'pauseResume', 'playSetupStart'];
  function localizeDynamic() {
    const localizeEl = (el) => {
      if (!el) return;
      const t = (el.textContent || '').trim();
      let next = null;
      if (el.id === 'play') {
        if (t === 'Play solo' || t === 'Play online') next = '开始对战';
        else if (t === 'Return to match') next = '继续对战';
        else if (t === 'Starting…') next = '进入中…';
        else if (t === 'Connecting…') next = '连接中…';
        else if (t === 'Respawning…') next = '复活中…';
        else if (t === 'Generating world…') next = '生成战场…';
        else if (/^Building\s+(\d+)%/.test(t)) next = '构建地图 ' + RegExp.$1 + '%';
        else if (t === 'Connection problem') next = '连接异常';
      } else if (el.id === 'onlineBtn') {
        if (t === 'Join') next = '加入';
        else if (t === 'Joining…') next = '加入中…';
      } else if (el.id === 'menuCopyRoom') {
        if (t === 'Copy code' || t === 'Copy') next = '复制';
        else if (t === 'Copied!') next = '已复制';
      } else if (el.id === 'menuLeaveRoom') {
        if (t === 'Leave room') next = '离开房间';
        else if (t === 'Cancel connection') next = '取消连接';
      } else if (el.id === 'pauseResume') {
        if (t === 'Resume') next = '继续游戏';
        else if (t === 'Starting…') next = '进入中…';
      } else if (el.id === 'playSetupStart' && t === 'Play this match') {
        next = '开始对战';
      }
      if (next !== null && next !== t) el.textContent = next;
    };
    dynamicButtons.forEach((id) => {
      const node = document.getElementById(id);
      if (node) localizeEl(node);
    });

    const hudScoreRed = document.getElementById('hudScoreRed');
    if (hudScoreRed) {
      const mName = document.getElementById('homeModeName');
      const mRule = document.querySelector('.ui-modepick-rule');
      if (mName && MODE_ZH[mName.textContent.trim()]) {
        const pair = MODE_ZH[mName.textContent.trim()];
        mName.textContent = pair[0];
        if (mRule) mRule.textContent = pair[1];
      }
    }

    // HUD strings
    const hudMode = document.getElementById('hudMode');
    if (hudMode && MODE_SHORT_ZH[hudMode.textContent.trim()]) {
      hudMode.textContent = MODE_SHORT_ZH[hudMode.textContent.trim()];
    }
    const hudGoal = document.getElementById('hudGoal');
    if (hudGoal && /^to\s+(\d+)$/i.test(hudGoal.textContent.trim())) {
      hudGoal.textContent = '目标 ' + RegExp.$1;
    }
    const hudGun = document.getElementById('hudGun');
    if (hudGun && WEAPON_ZH[hudGun.textContent.trim()]) {
      hudGun.textContent = WEAPON_ZH[hudGun.textContent.trim()];
    }
    const hudKd = document.getElementById('hudKd');
    if (hudKd && /^(\d+)\s*K\s*·\s*(\d+)\s*D$/.test(hudKd.textContent.trim())) {
      hudKd.textContent = RegExp.$1 + ' 击杀 / ' + RegExp.$2 + ' 阵亡';
    }
  }

  const labelObserver = new MutationObserver(localizeDynamic);
  function watchDynamicLabels() {
    labelObserver.disconnect();
    for (const id of [...dynamicButtons, 'homeModeName', 'hudMode', 'hudGoal', 'hudGun', 'hudKd']) {
      const node = document.getElementById(id);
      if (node) labelObserver.observe(node, { childList: true, characterData: true, subtree: true });
    }
  }
  buildTopBarAndDock();
  localizeStatic();
  localizeDynamic();
  watchDynamicLabels();
  document.body.classList.add('ui-ready');

  BC.on('worldReady', () => {
    buildTopBarAndDock();
    localizeStatic();
    localizeDynamic();
    watchDynamicLabels();
    document.body.classList.add('ui-ready');
  }, 50);
})();
