/* Blockcraft Battle Ground — phone and tablet controls.
   82-touch.js (after 80-input.js, whose lockPointer/pause paths it plugs into)
   Landscape play built on what mobile shooters settled on:
   - a movement stick that appears wherever the left thumb lands, and a
     drag-to-look right side, never a second stick for the camera
    - independently configurable drags on aim and right fire, plus optional left fire
   - big, thumb-sized buttons with icons; only the ones that matter right now
     are shown (building, riding and carried items change the set)
   - every button can be moved, resized and faded in the layout editor, and
     sensitivity is set there too, apart from the mouse setting
   Actions go through the same functions as the keyboard and mouse, so the
   gameplay rules stay in one place. */
'use strict';

const TOUCH_LOOK_GAIN = 0.0085;     // radians per pixel at sensitivity 1
const TOUCH_LOOK_BOOST = 0.6;       // extra turn for fast flicks
const TOUCH_STICK_RADIUS = 56;
const TOUCH_KNOB_RADIUS = 23;
const TOUCH_LEFT_FIRE_PADDING = 12;    // CSS pixels outside the visible circle
const TOUCH_MAP_SCALE = 0.7;
const TOUCH_SPRINT_AT = 0.92;
const TOUCH_SPRINT_LOCK = 1.6;      // drag this far past the rim (in radii) to keep sprinting
const TOUCH_SLIDE_HOLD_MS = 200;
const TOUCH_STORE = 'blockcraft.touch.v4';
const TOUCH_REF_W = 844, TOUCH_REF_H = 390;   // a typical phone held sideways

/* Right-thumb ergonomic arc inspired by Saltline Online (saltline mobile.css):
   - Primary Fire button anchors comfortably inside the right-lower thumb zone
     (shifted inward & upward away from screen edges/bezel so the palm never cramps)
   - Crouch, Aim, Fire and Jump follow a single arc, with about 21px between
     their edges at reference size. Reload sits separately in the bottom right.
   - Right screen drag-to-look stays completely open across the upper/inner right zone
   - The weapon switcher alone is centred; the item button sits to its right
   - Optional left fire button defaults OFF for clean 2-thumb ergonomics (toggleable
     in the layout editor for 3-finger claw players) */
const TOUCH_CONTROLS = [
  { id: 'fire',     label: '开火',   size: 76, x: -124, y: 122, side: 'r', when: 'always', main: true },
  { id: 'jump',     label: '跳跃',   size: 54, x: -96,  y: 204, side: 'r', when: 'onfoot' },
  { id: 'reload',   label: '换弹',   size: 52, x: -56,  y: 54,  side: 'r', when: 'gun' },
  { id: 'boss',     label: '老板键', size: 44, x: -142, y: 30,  side: 'r', when: 'always' },
  { id: 'voice',    label: '队伍',   size: 44, x: 156,  y: 30,  side: 'l', when: 'always' },
  { id: 'voiceAll', label: '全房',   size: 44, x: 213,  y: 30,  side: 'l', when: 'always' },
  { id: 'aim',      label: '开镜',   size: 56, x: -195, y: 70,  side: 'r', when: 'gun' },
  { id: 'verdict',  label: '裁决',   size: 54, x: -201, y: 155, side: 'r', when: 'gun' },
  { id: 'crouch',   label: '蹲/趴/铲',  size: 48, x: -268, y: 66,  side: 'r', when: 'onfoot' },
  { id: 'morph',    label: '拟态', size:54, x:-195, y:146, side:'r', when:'onfoot' },
  { id: 'build',    label: '建造',   size: 52, x: -232, y: 96,  side: 'r', when: 'onfoot' },
  { id: 'rotate',   label: '旋转',   size: 54, x: -154, y: 86,  side: 'r', when: 'building' },
  { id: 'jetpack',  label: '背包',   size: 48, x: -42,  y: 232, side: 'r', when: 'onfoot' },
  { id: 'ride',     label: '骑乘',   size: 56, x: -260, y: 180, side: 'r', when: 'mount' },
  { id: 'rise',     label: '上升',   size: 54, x: -72,  y: 194, side: 'r', when: 'riding' },
  { id: 'dive',     label: '下降',   size: 48, x: -222, y: 58,  side: 'r', when: 'riding' },
  { id: 'fireLeft', label: '左开火', size: 60, x: 140,  y: 217, side: 'l', when: 'gun' },
  { id: 'swap',     label: '切枪',   size: 44, w: 136, x: 0,   y: 30, side: 'c', when: 'gun', pill: true },
  { id: 'throw',    label: '投掷',   size: 48, x: 102,  y: 33,  side: 'c', when: 'gun' }
];
const TOUCH_TOP = [['fullscreen', '全屏'], ['pause', '暂停'], ['score', '计分板'], ['view', '视角'], ['edit', '调布局']];

/* Solid 24x24 glyphs, readable at a glance under a thumb. */
const TOUCH_ICONS = {
  morph:'<path fill="none" stroke="currentColor" stroke-width="2" d="M12 2 3 7v10l9 5 9-5V7ZM3 7l9 5 9-5m-9 5v10"/>',
  fire: '<path d="M9 21h6v-2.2H9z"/><path d="M9 17.6h6V9c0-3-1.4-5.6-3-7.2C10.4 3.4 9 6 9 9z"/>',
  fireLeft: '<path d="M9 21h6v-2.2H9z"/><path d="M9 17.6h6V9c0-3-1.4-5.6-3-7.2C10.4 3.4 9 6 9 9z"/>',
  aim: '<path fill-rule="evenodd" d="M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zm0 2.3a6.7 6.7 0 1 0 0 13.4 6.7 6.7 0 0 0 0-13.4z"/><path d="M11 1h2v6h-2zM11 17h2v6h-2zM1 11h6v2H1zM17 11h6v2h-6z"/><circle cx="12" cy="12" r="1.7"/>',
  verdict: '<path d="m12 2 2.7 7.2L22 12l-7.3 2.8L12 22l-2.7-7.2L2 12l7.3-2.8z"/><path fill="none" stroke="currentColor" stroke-width="1.7" d="M7 3H3v4m14-4h4v4M3 17v4h4m10 0h4v-4"/>',
  jump: '<path d="M12 2.5l7.5 8.5H15v5.5H9V11H4.5z"/><path d="M4 19h16v2.5H4z"/>',
  crouch: '<path d="M12 18.5L4.5 10H9V3h6v7h4.5z"/><path d="M4 19.5h16V22H4z"/>',
  reload: '<path d="M17.8 6.2A8.2 8.2 0 1 0 20.2 12h-2.4a5.8 5.8 0 1 1-1.7-4.1L13 11h8.2V2.8z"/>',
  boss: '<rect x="2" y="4" width="20" height="16" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="m10 8 6 4-6 4z"/>',
  voice: '<rect x="9" y="2" width="6" height="13" rx="3"/><path stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" d="M5 10a7 7 0 0 0 14 0M12 17v5m-3 0h6"/><path class="tc-mic-off" stroke="currentColor" stroke-width="2.3" d="M3 3l18 18"/>',
  swap: '<path d="M2.5 7h17v4.5h-6.4l-1.1 2h-2.4l-.7 2.5-1.9 5H3.6l2.5-7.6L2.5 11.5z"/><path d="M19.5 8h2v2.5h-2z"/>',
  throw: '<path d="M4 15h7v7H4zM2 10h3v3H2zM5 5h3v3H5zM10 2h3v3h-3zM15 3h3v3h-3zM19 7h3v3h-3zM21 12h2v3h-2z"/>',
  frag: '<path d="M12 1l2.6 6.9 7-2.2-4.2 6.1 5.1 5.1-7.1-1.1L12 23l-2.6-7.2-7.5 1.3 4.8-5.5L2 5.4l7.2 2.5Z"/>',
  smoke: '<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M3 20h18M6 15c5-5-5-6 0-11M12 15c5-5-5-6 0-12M18 15c5-5-5-6 0-10"/>',
  flash: '<path d="M13 1L4 14h7l-1 9L21 9h-8l2-8Z"/>',
  fireZone: '<path d="M11 1c0 6-7 9-7 14a8 8 0 0 0 16 0c0-3-1.6-6-4-8 0 2-.7 3.5-1.6 4.2C15 7 14 4 11 1Zm1 12c1 2 3 3.6 3 5a3 3 0 0 1-6 0c0-1.5 2-3.3 3-5Z" fill-rule="evenodd"/>',
  stow: '<path d="M10 4 2 11l8 7v-5h5c3 0 5 2 6 6h1c0-7-2.5-10-8-10h-4Z"/>',
  build: '<path d="M2.5 4.5h9v4.5h-9zM12.5 4.5h9v4.5h-9zM2.5 10h4.5v4.5H2.5zM8 10h8v4.5H8zM17 10h4.5v4.5H17zM2.5 15.5h9V20h-9zM12.5 15.5h9V20h-9z"/>',
  rotate: '<path d="M6.2 6.2A8.2 8.2 0 1 1 3.8 12h2.4a5.8 5.8 0 1 0 1.7-4.1L11 11H2.8V2.8z"/>',
  ride: '<path d="M1.5 15c4.5-1 7-4.5 8-10 1 3.2 2.3 5.4 4.4 6.6C15 8.4 17.4 6 21 5c-.5 3.4-1.6 6-3.4 7.7 2.2 0 4.2.6 5.9 2-3.3 1.4-6.8 1.4-10.3.3-3.6 1.3-7.8 1.3-11.7 0z"/>',
  rise: '<path d="M12 4.5l9.5 9.5-2.7 2.7L12 9.9l-6.8 6.8L2.5 14z"/>',
  dive: '<path d="M12 19.5L2.5 10l2.7-2.7 6.8 6.8 6.8-6.8 2.7 2.7z"/>',
  jetpack: '<rect x="4.5" y="2.5" width="6.5" height="12.5" rx="3"/><rect x="13" y="2.5" width="6.5" height="12.5" rx="3"/><path d="M5.5 16h4.5l-2.25 6zM14 16h4.5l-2.25 6z"/>',
  pause: '<path d="M6 4h4.2v16H6zM13.8 4H18v16h-4.2z"/>',
  score: '<path d="M4 4.5h16v3.2H4zM4 10.4h16v3.2H4zM4 16.3h10.5v3.2H4z"/>',
  view: '<path fill-rule="evenodd" d="M4 7h3l1.6-2.2h6.8L17 7h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1zm8 2.6a3.9 3.9 0 1 0 0 7.8 3.9 3.9 0 0 0 0-7.8z"/>',
  edit: '<path d="M3 17.3V21h3.7L17.8 9.9l-3.7-3.7zM20.7 7.1c.4-.4.4-1 0-1.4l-2.4-2.4a1 1 0 0 0-1.4 0l-1.8 1.8 3.8 3.8z"/>',
  fullscreen: '<path d="M3 3h6.5v2.4H5.4v4.1H3V3zm11.5 0H21v6.5h-2.4V5.4h-4.1V3zM3 14.5h2.4v4.1h4.1V21H3v-6.5zm15.6 4.1v-4.1H21V21h-6.5v-2.4h4.1z"/>',
  fullscreenExit: '<path d="M7.1 3H9.5v6.5H3V7.1h4.1V3zm7.4 0h2.4v4.1H21v2.4h-6.5V3zM3 14.5h6.5V21H7.1v-4.1H3v-2.4zm11.5 0H21v2.4h-4.1V21h-2.4v-6.5z"/>',
  breath: '<path d="M12 1.5c1.2 4.2 5.5 6.4 5.5 11.7a5.5 5.5 0 0 1-11 0c0-2.8 1.6-4.4 2.7-5.5.3 2.2 1.4 3.3 2.5 3.6-.7-3.4-.6-6.6.3-9.8z"/>'
};

const touchState = {
  enabled: false,     // touch UI installed (coarse pointer / touch device)
  playing: false,     // gameplay owns the screen (the touch "pointer lock")
  editing: false,     // the layout editor is open
  stick: null,        // { id, x, y }
  look: null,         // { id, x, y, t }
  fireId: null,
  fireLook: null,     // independent drag-to-look tracker bound to right fire finger
  verdictHold: null,
  aimHold: null,
  crouchHold: null,
  sprintLocked: false,
  moveKeys: { KeyW: false, KeyA: false, KeyS: false, KeyD: false, ShiftLeft: false }
};

/* ---------------- saved layout and sensitivity ---------------- */
const touchPrefs = { look: 1, aim: 0.65, opacity: 0.88, scale: 1, leftFire: false, haptics: true, controls: {} };
const TOUCH_SLIDERS = [
  ['look', 'teLook', '转向灵敏度', 0.3, 3],
  ['aim', 'teAim', '开镜灵敏度', 0.2, 1.5],
  ['opacity', 'teOpacity', '按钮透明度', 0.25, 1],
  ['scale', 'teScale', '整体缩放', 0.7, 1.4]
];
const TOUCH_SENSITIVITY = TOUCH_SLIDERS.filter(([key]) => key === 'look' || key === 'aim');
const TOUCH_GESTURES = ['holdAim', 'aimButtonLook', 'fireButtonLook'];

function touchLoadPrefs() {
  try {
    let saved = JSON.parse(localStorage.getItem(TOUCH_STORE) || 'null');
    if (!saved) {
      // Carry forward sensitivity/opacity/scale/leftFire/haptics from v3 while adopting the shifted v4 button arc.
      const prev = JSON.parse(localStorage.getItem('blockcraft.touch.v3') || 'null');
      if (prev && typeof prev === 'object') saved = { ...prev, controls: {} };
    }
    if (saved && typeof saved === 'object') {
      for (const [key,,, min, max] of TOUCH_SLIDERS) {
        if (Number.isFinite(saved[key])) touchPrefs[key] = BC.clamp(saved[key], min, max);
      }
      for (const key of ['leftFire', 'haptics']) if (typeof saved[key] === 'boolean') touchPrefs[key] = saved[key];
      if (saved.controls && typeof saved.controls === 'object') touchPrefs.controls = saved.controls;
      const controls = touchPrefs.controls;
      if (!controls.throw && controls.knife) controls.throw = controls.knife;
      delete controls.knife;
    }
  } catch (e) { /* private mode: defaults */ }
}
function touchSavePrefs() {
  try { localStorage.setItem(TOUCH_STORE, JSON.stringify(touchPrefs)); } catch (e) { /* not saved */ }
}

function touchSetSensitivity(key, value) {
  const def = TOUCH_SENSITIVITY.find(row => row[0] === key);
  if (!def || !Number.isFinite(value)) return;
  const [, id, , min, max] = def;
  const next = touchPrefs[key] = BC.clamp(value, min, max);
  touchUI.editor.querySelector('#' + id).value = String(next);
  touchUI.editor.querySelector('#' + id + 'Out').textContent = Math.round(next * 100) + '%';
  touchSavePrefs();
  BC.emit('touchSensitivityChanged');
}

// BC1 stores only touch and sensitivity settings. Missing control positions
// keep the responsive defaults, including left fire's anchor on the minimap.
function touchLayoutCode() {
  const controls = {}, tuning = {};
  for (const { id } of TOUCH_CONTROLS) {
    const c = touchPrefs.controls[id];
    if (!c) continue;
    const pinned = Number.isFinite(c.fx) && Number.isFinite(c.fy);
    controls[id] = [pinned ? BC.clamp(c.fx, 0, 1) : null, pinned ? BC.clamp(c.fy, 0, 1) : null,
      Number.isFinite(c.scale) ? BC.clamp(c.scale, 0.6, 1.6) : 1, !!c.deleted];
  }
  for (const [id, { hip, ads }] of Object.entries(BC.settings.weaponSensitivity)) {
    if (hip !== 1 || ads !== 1) tuning[id] = [hip, ads];
  }
  const { look, aim, opacity, scale, leftFire, haptics } = touchPrefs;
  const { holdAim, aimButtonLook, fireButtonLook, sensitivity } = BC.settings;
  return 'BC1-' + btoa(JSON.stringify({ look, aim, opacity, scale, leftFire, haptics, controls,
    holdAim, aimButtonLook, fireButtonLook, sensitivity, tuning }));
}

function touchParseLayout(text) {
  if (text.length > 4096) return null;
  const code = text.replace(/\s/g, '');
  if (!code.startsWith('BC1-')) return null;
  let data;
  try { data = JSON.parse(atob(code.slice(4))); } catch { return null; }
  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const valid = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
  if (!object(data) || !object(data.controls) || !object(data.tuning) || !valid(data.sensitivity, 0.01, 2.5)) return null;
  for (const key of ['leftFire', 'haptics', ...TOUCH_GESTURES]) if (typeof data[key] !== 'boolean') return null;
  const prefs = { leftFire: data.leftFire, haptics: data.haptics, controls: {} };
  for (const [key,,, min, max] of TOUCH_SLIDERS) {
    if (!valid(data[key], min, max)) return null;
    prefs[key] = data[key];
  }
  for (const [id, row] of Object.entries(data.controls)) {
    if (!TOUCH_CONTROLS.some(d => d.id === id) || !Array.isArray(row) || row.length !== 4) return null;
    const [fx, fy, scale, deleted] = row;
    if (!valid(scale, 0.6, 1.6) || typeof deleted !== 'boolean') return null;
    const c = prefs.controls[id] = { scale };
    if (deleted) c.deleted = true;
    if (fx === null && fy === null) continue;
    if (!valid(fx, 0, 1) || !valid(fy, 0, 1)) return null;
    c.fx = fx; c.fy = fy;
  }
  const settings = { sensitivity: data.sensitivity, weaponSensitivity: {} };
  for (const key of TOUCH_GESTURES) settings[key] = data[key];
  // The settings store fills absent multipliers with 1, replacing any previous tuning.
  for (const [id, pair] of Object.entries(data.tuning)) {
    if (!BC_WEAPON_RULES.guns.includes(id) || !Array.isArray(pair) || pair.length !== 2 ||
        !pair.every(v => valid(v, 0.35, 2.5))) return null;
    settings.weaponSensitivity[id] = { hip: pair[0], ads: pair[1] };
  }
  return { prefs, settings };
}

function touchDetected() {
  try {
    if (new URLSearchParams(location.search).get('touch') === '1') return true;
    return touchIsIPad() || (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
      ('ontouchstart' in window && navigator.maxTouchPoints > 0);
  } catch (e) { return false; }
}

function touchGameplayActive() {
  return touchState.playing && !touchState.editing && typeof loading !== 'undefined' && !loading && alive &&
    !document.hidden && !BC.flags.worldBusy && !BC.flags.playerRepairBlocked && !BC.flags.queued && !BC.flags.bossActive;
}

function touchBuzz(ms) {
  if (!BC.flags.bossActive && touchPrefs.haptics && navigator.vibrate) { try { navigator.vibrate(ms); } catch (e) { /* unsupported */ } }
}

function touchIsStandalone() {
  return !!(window.navigator && window.navigator.standalone === true) ||
    !!(window.matchMedia && (window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches));
}

function touchIsIPad() {
  const ua = navigator.userAgent;
  if (/iPhone|iPod/i.test(ua)) return false;
  return /iPad/i.test(ua) || ((/^Mac/i.test(navigator.platform) || /Macintosh/i.test(ua)) &&
    (navigator.maxTouchPoints > 0 || navigator.standalone === true));
}

function touchIsIOS() {
  return /iP(hone|od)/i.test(navigator.userAgent) || touchIsIPad();
}

let touchIosGuideEl = null;
function touchShowInstallGuide() {
  const isStandalone = touchIsStandalone();
  if (isStandalone) {
    if (typeof toast === 'function') toast('系统未允许网页进入全屏，顶部已为状态栏留出空间');
    return;
  }
  const ua = (navigator && navigator.userAgent) || '';
  const isCriOS = /CriOS/i.test(ua);
  const isEdgiOS = /EdgiOS/i.test(ua);
  const isInApp = /MicroMessenger|QQ\/|Weibo|ByteLocale|Aweme|Douyin/i.test(ua);
  const isIPhone = /iP(hone|od)/i.test(ua);
  const shareSvg = '<svg viewBox="0 0 24 24" width="16" height="16" style="vertical-align:-3px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round"><path d="M12 16V3"/><path d="M7 8l5-5 5 5"/><path d="M4 13v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7"/></svg>';
  const title = '从主屏幕打开游戏';
  const note = '当前浏览器未进入全屏。从主屏幕打开可隐藏浏览器工具栏，时间和电量由系统控制。';
  let steps;
  if (isInApp) {
    steps = [
      '点当前页面右上角菜单「···」，选择「在默认浏览器 / Safari 中打开」。',
      '打开后先<strong>竖屏</strong>，点屏幕底部「分享」图标 ' + shareSvg + '。',
      '向上滑动弹出菜单，点「添加到主屏幕」→ 右上角「添加」。',
      '回到手机桌面，点新建的 <strong>Blockcraft</strong> 图标打开游戏。'
    ];
  } else if (isCriOS) {
    steps = [
      '在 iOS Chrome 中，「分享」图标 ' + shareSvg + ' 在<strong>地址栏最右侧</strong>（横屏隐藏时先竖屏或轻滑顶部露出地址栏）。',
      '点分享图标 ' + shareSvg + '，在弹出菜单里<strong>向上滑动</strong>找到「添加到主屏幕」。',
      '点右上角「添加」，然后回到桌面点 <strong>Blockcraft</strong> 图标启动。',
      '若菜单里仍没有该项（旧版 iOS Chrome 或无痕模式），请复制到 <strong>Safari</strong> 中操作。'
    ];
  } else if (isEdgiOS) {
    steps = [
      '点底部菜单「···」或地址栏分享图标 ' + shareSvg + '，向上滑动找「添加到主屏幕」。',
      '若没有该项，请改用苹果自带 <strong>Safari</strong> 打开本页再添加。',
      '从桌面 <strong>Blockcraft</strong> 图标打开游戏。'
    ];
  } else if (isIPhone) {
    steps = [
      '先将手机<strong>竖屏</strong>（横屏时 Safari 会收起底栏），若没看到按钮请轻点屏幕底部或顶部地址栏。',
      '点工具栏中的「分享」图标 ' + shareSvg + '（方框带向上箭头）。',
      '在底部弹窗里<strong>往下/往上翻找</strong>（在复制、书签下方，必要时点「更多 ···」），选「添加到主屏幕」。',
      '点右上角「添加」，回到手机桌面点 <strong>Blockcraft</strong> 图标启动。'
    ];
  } else {
    steps = [
      '点浏览器地址栏旁的「分享」图标 ' + shareSvg + '（方框带向上箭头）。',
      '在弹出菜单里向上滑动，选择「添加到主屏幕」→「添加」。',
      '回到主屏幕点 <strong>Blockcraft</strong> 图标打开游戏。'
    ];
  }
  if (!touchIosGuideEl) {
    const el = document.createElement('div');
    el.id = 'bcInstallGuide';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.style.cssText = 'position:fixed;inset:0;z-index:9600;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(10,12,16,.78);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);';
    el.innerHTML =
      '<div class="ig-card" style="width:min(440px,100%);max-height:calc(100dvh - 32px);overflow:auto;background:#16191f;border:1px solid rgba(255,255,255,.16);border-radius:14px;padding:18px 20px;color:#f5f6f8;font:400 13.5px/1.55 \'PingFang SC\',system-ui,sans-serif;box-shadow:0 20px 50px rgba(0,0,0,.55)">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px">' +
          '<strong class="ig-title" style="font-size:16px;font-weight:700"></strong>' +
          '<button type="button" class="ig-x" aria-label="关闭" style="width:32px;height:32px;border-radius:8px;border:1px solid rgba(255,255,255,.16);background:#22262f;color:#f5f6f8;font-size:16px;cursor:pointer">×</button>' +
        '</div>' +
        '<p class="ig-note" style="margin:0 0 12px;color:rgba(245,246,248,.72);font-size:12.5px"></p>' +
        '<ol class="ig-steps" style="margin:0 0 14px;padding-left:20px;display:flex;flex-direction:column;gap:8px"></ol>' +
        '<div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">' +
          '<button type="button" class="ig-copy" style="min-height:38px;padding:0 14px;border-radius:8px;border:1px solid rgba(255,255,255,.18);background:#22262f;color:#f5f6f8;font:600 13px \'PingFang SC\',system-ui,sans-serif;cursor:pointer">复制网址（去 Safari 打开）</button>' +
          '<button type="button" class="ig-ok" style="min-height:38px;padding:0 18px;border-radius:8px;border:0;background:#ffffff;color:#111317;font:700 13px \'PingFang SC\',system-ui,sans-serif;cursor:pointer">知道了</button>' +
        '</div>' +
      '</div>';
    const close = () => { el.style.display = 'none'; };
    el.addEventListener('click', (e) => { if (e.target === el) close(); });
    el.querySelector('.ig-x').addEventListener('click', close);
    el.querySelector('.ig-ok').addEventListener('click', close);
    el.querySelector('.ig-copy').addEventListener('click', async () => {
      const note = el.querySelector('.ig-note');
      note.setAttribute('role','status');
      try {
        await navigator.clipboard.writeText(bcGameUrl);
        note.textContent = '已复制网址，可粘贴到 Safari 打开。';
      } catch (e) {
        note.textContent = '复制失败。请长按地址栏复制网址，再粘贴到 Safari 打开。';
      }
    });
    document.body.appendChild(el);
    touchIosGuideEl = el;
  }
  touchIosGuideEl.querySelector('.ig-title').textContent = title;
  touchIosGuideEl.querySelector('.ig-note').textContent = note;
  touchIosGuideEl.querySelector('.ig-steps').innerHTML = steps.map((s) => '<li>' + s + '</li>').join('');
  touchIosGuideEl.querySelector('.ig-copy').style.display = (isCriOS || isEdgiOS || isInApp) ? '' : 'none';
  touchIosGuideEl.style.display = 'flex';
}
window.bcShowInstallGuide = touchShowInstallGuide;

function touchIsFullscreen() {
  return !!(document.fullscreenElement || document.webkitFullscreenElement);
}

// Some iPad Home Screen apps lack the request API. Don't offer an install
// guide inside an already installed app. Safari can still enter and exit.
function touchUsesAppDisplay() {
  if (touchIsFullscreen() || !touchIsStandalone()) return false;
  if (!touchIsIPad()) return true;
  const root = document.documentElement;
  return !(typeof root.requestFullscreen === 'function' && document.fullscreenEnabled !== false ||
    typeof root.webkitRequestFullscreen === 'function' && document.webkitFullscreenEnabled !== false);
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window.__bcInstallPrompt = e;
});

function touchRequestFullscreen(onFailure) {
  const root = document.documentElement;
  const req = root.requestFullscreen || root.webkitRequestFullscreen;
  if (typeof req !== 'function') return false;
  try {
    const p = req.call(root, { navigationUI: 'hide' });
    if (p && typeof p.then === 'function') {
      p.then(() => {
        if (screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(() => {});
        touchSyncFullscreenBtn();
      }, () => { if (onFailure) onFailure(); });
    }
    return true;
  } catch (e) {
    try {
      Promise.resolve(req.call(root)).then(touchSyncFullscreenBtn, () => { if (onFailure) onFailure(); });
      return true;
    } catch (e2) { return false; }
  }
}

function touchToggleFullscreen() {
  if (touchUsesAppDisplay()) return;
  if (touchIsFullscreen()) {
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (typeof exit === 'function') {
      try { Promise.resolve(exit.call(document)).then(touchSyncFullscreenBtn, () => {}); } catch (e) { /* ignore */ }
    }
    return;
  }
  const guide = () => {
    // Support Android/Desktop PWA install prompt when available, otherwise open the clear iOS step sheet.
    if (touchIsIOS()) { touchShowInstallGuide(); return; }
    if (window.__bcInstallPrompt) {
      const ev = window.__bcInstallPrompt;
      window.__bcInstallPrompt = null;
      ev.prompt().catch(() => toast('未能打开安装提示，请使用浏览器菜单'));
      return;
    }
    toast('浏览器未进入全屏，请检查全屏权限或使用浏览器菜单');
  };
  if (!touchRequestFullscreen(guide)) guide();
}

function touchSyncFullscreenBtn() {
  const active = touchIsFullscreen();
  // A Safari tab also matches display-mode:fullscreen after an explicit
  // request. Keep the launch mode separate when entering/exiting fullscreen.
  const ipad = touchIsIPad();
  const app = ipad && (navigator.standalone === true ||
    (active ? document.body.classList.contains('tc-ipad-app') : touchIsStandalone()));
  document.body.classList.toggle('tc-ipad-app', app);
  document.body.classList.toggle('tc-ipad-inset', ipad && active && !app);
  const appDisplay = touchUsesAppDisplay();
  if (touchUI.rotateButton) touchUI.rotateButton.hidden = app && appDisplay;
  const iosWeb = !active && touchIsIOS() && !(document.documentElement && (document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen));
  const btn = touchUI.topButtons && touchUI.topButtons.fullscreen;
  if (btn) {
    btn.style.display = appDisplay ? 'none' : '';
    btn.classList.toggle('is-fs-active', active);
    btn.classList.toggle('is-fs-cta', !active);
    const label = active ? '退出全屏' : iosWeb ? '全屏帮助' : '全屏';
    btn.innerHTML = touchIcon(active ? 'fullscreenExit' : 'fullscreen') + '<span>' + label + '</span>';
    btn.setAttribute('aria-label', label);
  }
}

/* ---------------- start / pause ---------------- */
function touchStartPlay() {
  if (typeof loading === 'undefined' || loading || BC.flags.worldBusy || !alive) return false;
  const menus = BC.api && BC.api.menus;
  if (menus && typeof menus.canPlay === 'function' && !menus.canPlay()) return false;
  touchState.playing = true;
  BC.flags.lastInputKind = 'touch';
  document.body.classList.add('touch-playing', 'started');
  // Fullscreen + landscape lock where the browser allows it (Android Chrome / WebKit).
  if (!touchIsFullscreen() && !touchUsesAppDisplay()) touchRequestFullscreen();
  touchSyncFullscreenBtn();
  BC.flags.hasPlayed = true;
  if (menus) {
    if (typeof menus.notifyGameplayStarted === 'function') menus.notifyGameplayStarted();
    if (typeof menus.hide === 'function') menus.hide();
  }
  if (typeof hintEl !== 'undefined') hintEl.classList.add('hidden');
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  inputWindowFocused = true;
  inputWasActive = true;
  touchLayout();
  return true;
}

function touchPause() {
  if (!touchState.playing) return;
  touchReleaseAll();
  pauseGameplayInput(); // also clears touchState.playing and shows Pause
}

function touchRiding() { const r = BC.api && BC.api.riding; return r && r.active ? r : null; }

function touchReleaseAll() {
  clearTimeout(touchState.jumpTimer);
  touchState.jumpId=null;
  keys.Space=false;
  BC.api.throwables?.cancel();
  BC.api.verdict?.cancel();
  touchState.verdictHold = null;
  touchState.stick = touchState.look = null;
  touchState.fireId = null;
  touchState.leftFireId = null;
  if (touchState.fireIds) touchState.fireIds.clear();
  touchState.fireLook = null;
  touchState.aimHold = null;
  touchState.crouchHold = null;
  touchState.lastCrouch=-Infinity;
  slideQueued = keys.KeyC = false;
  touchState.sprintLocked = false;
  for (const code in touchState.moveKeys) { touchState.moveKeys[code] = false; keys[code] = false; }
  gun.trigger = gun.aiming = false;
  const riding = BC.api && BC.api.riding;
  if (riding && typeof riding.setHeld === 'function') {
    for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ShiftLeft']) riding.setHeld(code, false);
    if (typeof riding.stopFire === 'function') riding.stopFire();
  }
  if (typeof setBuildingHeld === 'function') { setBuildingHeld(0, false); setBuildingHeld(2, false); }
  if (touchUI.stickKnob) touchUI.stickKnob.style.transform = '';
  if (touchUI.stickBase) touchUI.stickBase.classList.remove('on', 'locked');
  if (touchUI.buttons) for (const id in touchUI.buttons) touchUI.buttons[id].classList.remove('held');
}

/* ---------------- actions (mirror 80-input.js) ---------------- */
function touchPrimary(down) {
  if (!touchGameplayActive()) return;
  if (typeof BC !== 'undefined' && BC.flags) BC.flags.lastInputKind = 'touch';
  const riding = touchRiding();
  if (riding) {
    if (down && typeof riding.startFire === 'function') riding.startFire();
    if (!down && typeof riding.stopFire === 'function') riding.stopFire();
    return;
  }
  if (!down) {
    gun.trigger = false;
    BC.api.throwables?.release();
    setBuildingHeld(0, false);
    return;
  }
  if (quickBuild.active) { setBuildingHeld(0, true); return; }
  if (!combatMode) { setBuildingHeld(0, true); return; }
  return combatPressTrigger();
}

// Don't briefly crouch on the way into a slide. Decide at the hold threshold
// or on release (including a release between two slow frames), never both.
function touchCheckSlide(now) {
  const hold = touchState.crouchHold;
  if (!hold || hold.consumed || now < hold.due || !touchGameplayActive()) return;
  if (!(keys.KeyW || keys.KeyA || keys.KeyS || keys.KeyD)) return;
  hold.consumed = true;
  if (playerMotion.slideCooldown > PLAYER_EPS || player.sliding || gun.aimRequested ||
      player.fly || player.swimming || touchRiding()) return;
  keys.KeyC = false;
  touchState.lastCrouch=-Infinity;
  slideQueued = true;
}

function touchEndCrouch(cancelled) {
  const hold = touchState.crouchHold;
  if (!hold) return;
  if (!cancelled && touchGameplayActive()) {
    touchCheckSlide(performance.now());
    if (!hold.consumed && !player.sliding) {
      keys.KeyC = !keys.KeyC;
      touchState.lastCrouch=keys.KeyC?hold.since:-Infinity;
    }
  }
  touchState.crouchHold = null;
  touchUI.buttons.crouch.classList.remove('held');
  touchRefreshButtons();
}

function touchAction(name, down, finger) {
  if (name === 'boss') { BC.api.boss?.show(); return; }
  if (name === 'voice' || name === 'voiceAll') {
    BC.api.voice?.press(down !== false, finger?.identifier ?? 'touch', name === 'voice');
    return;
  }
  if (name === 'fullscreen') { touchToggleFullscreen(); return; }
  if (name === 'pause') { touchPause(); return; }
  if (name === 'edit') { touchOpenEditor(); return; }
  // Spectators can read the roster too. Use the actual panel state so a
  // keyboard release or an automatic close can't invert the next tap.
  if (name === 'score') {
    keys.Tab = setScoreboardVisible(!scoreboard.visible);
    return;
  }
  if (name === 'crouch' && down === false) { touchEndCrouch(false); return; }
  if (name === 'aim' && down === false) {
    if (BC.settings.holdAim) gun.aiming = false;
    touchRefreshButtons();
    return;
  }
  if (!touchGameplayActive()) return;
  if(player.form && name!=='morph' && name!=='swap' &&
      !(name==='jump'&&player.form===FORM_BLOCK))return;
  const riding = touchRiding();
  switch (name) {
    case 'morph':
      if(roleOf(player).id==='mimic')roleQueued=player.form?ROLE_RELEASE:ROLE_BLOCK;
      break;
    case 'verdict':
      if (finger && !touchState.verdictHold && BC.api.verdict?.press(finger.identifier)) {
        touchState.verdictHold = {id:finger.identifier,x:finger.clientX,y:finger.clientY,t:performance.now()};
      }
      break;
    case 'aim':
      if (quickBuild.active) { cancelQuickBuild(); break; }
      if (!combatMode) { setBuildingHeld(2, true); setTimeout(() => setBuildingHeld(2, false), 120); break; }
      if (BC.api.throwables.held) BC.api.throwables.cancel();
      else if (!combatActionBlocked()) {
        if (!BC.settings.holdAim) gun.aiming = !gun.aimRequested;
        else if (!touchState.aimHold) {
          if (finger) touchState.aimHold = { id: finger.identifier, x: finger.clientX, y: finger.clientY, t: performance.now() };
          gun.aiming = true;
        }
      }
      break;
    case 'jump':
      if(player.prone||player.crawl){keys.KeyC=false;touchState.lastCrouch=-Infinity}
      jumpQueued=true;keys.Space=true;
      clearTimeout(touchState.jumpTimer);
      touchState.jumpId=finger?.identifier??null;
      touchState.jumpTimer=setTimeout(()=>{
        touchState.jumpTimer=0;
        const hold=!!player.armor||!!BC.api.rules?.stats()?.jet;
        if(!hold||touchState.jumpId===null)keys.Space=false;
      },220);
      break;
    case 'crouch': {
      if(touchState.crouchHold)break;
      const since=performance.now();
      const change=!player.sliding && (player.prone||player.crawl||
        (keys.KeyC&&since-touchState.lastCrouch<=300));
      if(change){roleQueued=ROLE_PRONE;keys.KeyC=false;touchState.lastCrouch=-Infinity}
      touchState.crouchHold={id:finger?.identifier,since,due:since+TOUCH_SLIDE_HOLD_MS,consumed:!!(change||player.sliding)};
      if (down === undefined) touchEndCrouch(false);
      break;
    }
    case 'reload': if (combatMode && !quickBuild.active) startReload(); break;
    case 'swap':
      if (BC.api.throwables.held) { BC.api.throwables.cancel(); break; }
      resetBuildingInput();
      if (!combatMode) setCombatMode(true);
      cycleWeapon(1);
      break;
    case 'throw':
      BC.api.throwables.equip();
      break;
    case 'build': inputToggleQuickBuild(); break;
    case 'rotate': if (quickBuild.active) rotateBuildPiece(); break;
    case 'jetpack': if (BC.api.jetpack) BC.api.jetpack.toggle(); break;
    case 'ride': {
      const api = BC.api.riding;
      if (!api) break;
      if (api.active) api.dismount('key');
      else api.mountNearest();
      break;
    }
    case 'rise': case 'dive':
      if (riding && typeof riding.setHeld === 'function') riding.setHeld(name === 'rise' ? 'Space' : 'ShiftLeft', down !== false);
      break;
    case 'view':
      thirdPerson = !thirdPerson;
      if (typeof resetCamera === 'function') resetCamera();
      if (typeof toast === 'function') toast(thirdPerson ? '第三人称越肩' : '第一人称');
      break;
  }
  touchRefreshButtons(true);
}

/* ---------------- layout ---------------- */
const touchUI = { buttons: {}, topButtons: {}, statusTop: 0 };

function touchIcon(id) {
  return '<svg viewBox="0 0 24 24" aria-hidden="true">' + (TOUCH_ICONS[id === 'voiceAll' ? 'voice' : id] || '') + '</svg>';
}

function touchButton(parent, id, label, cls) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'tc-btn ' + (cls || '');
  b.dataset.action = id;
  b.setAttribute('aria-label', label);
  b.innerHTML = touchIcon(id) + '<span>' + label + '</span>';
  parent.appendChild(b);
  return b;
}

// Saved positions are fractions of the screen, so a layout made on one phone
// still fits another; sizes are pixels times the overall scale.
function touchSafeInsets() {
  const s = touchUI.root ? getComputedStyle(touchUI.root) : null;
  const px = (prop) => s ? Math.max(0, parseFloat(s.getPropertyValue(prop)) || 0) : 0;
  // Read the resolved length: the custom property may still contain max(...).
  return { l: px('--sal'), r: px('--sar'), b: px('--sab'), t: px('padding-top') };
}

function touchPlacement(def, inset = touchSafeInsets(), useSavedPosition = true) {
  const saved = touchPrefs.controls[def.id] || {};
  const w = gameViewport.width, h = gameViewport.height;
  const fit = Math.min(1.18, Math.max(0.76, Math.min(w / TOUCH_REF_W, h / TOUCH_REF_H)));
  const scale = touchPrefs.scale * (Number.isFinite(saved.scale) ? saved.scale : 1);
  const minSize = 44 * Math.min(1, scale);
  const size = Math.round(Math.max(minSize, def.size * fit * scale));
  const mic = def.id === 'voice' || def.id === 'voiceAll';
  const width = mic ? Math.round(size * 52 / 44) : def.w ? Math.round(def.w * fit * scale) : size;
  const pinned = useSavedPosition && Number.isFinite(saved.fx) && Number.isFinite(saved.fy);
  const map = !pinned && def.id === 'fireLeft' && document.getElementById('minimap');
  let cx, cy;
  if (pinned) { cx = saved.fx * w; cy = saved.fy * h; }
  else if (mic) {
    cx = Math.max(12, inset.l) + 122 + width / 2;
    // Start at the room-code row, below variable-width ping and route text.
    cy = Math.max(10, inset.t) + 30 + size / 2;
  }
  else if (map) {
    // The map can still be hidden on entry or in the editor. Its CSS box
    // includes the safe area and room badge; the scale pivots at top left.
    const css = getComputedStyle(map);
    const radius = parseFloat(css.width) * TOUCH_MAP_SCALE / 2;
    const diagonal = (radius + size / 2 + TOUCH_LEFT_FIRE_PADDING + 8) * Math.SQRT1_2;
    cx = parseFloat(css.left) + radius + diagonal;
    cy = parseFloat(css.top) + radius + diagonal;
  }
  else {
    cx = def.side === 'r' ? w - inset.r + def.x * fit
      : def.side === 'c' ? w / 2 + def.x * fit
      : inset.l + def.x * fit;
    cy = h - inset.b - def.y * fit;
  }
  cx = Math.max(inset.l + width / 2 + 8, Math.min(w - inset.r - width / 2 - 8, cx));
  cy = Math.max(inset.t + size / 2 + 8, Math.min(h - inset.b - size / 2 - 8, cy));
  return { cx, cy, size, width, pinned };
}

function touchLayout() {
  if (!touchUI.root) return;
  const positions = {}, inset = touchSafeInsets();
  touchUI.originY = gameViewport.top;
  touchUI.statusTop = document.body.classList.contains('tc-ipad-inset') ? inset.t : 0;
  for (const def of TOUCH_CONTROLS) positions[def.id] = touchPlacement(def, inset);
  // Keep the existing mic's saved position. The new key follows it until
  // dragged separately. One full-room key suffices in individual modes.
  const {voice, voiceAll} = positions;
  const both = (touchState.editing || BC.api.voice?.grouped) && !touchPrefs.controls.voice?.deleted;
  if (!voiceAll.pinned && both) {
    const gap = (voice.width + voiceAll.width) / 2 + 5;
    const right = gameViewport.width - inset.r - voiceAll.width / 2 - 8;
    voiceAll.cx = voice.cx + gap <= right ? voice.cx + gap : voice.cx - gap;
    voiceAll.cy = BC.clamp(voice.cy, inset.t + voiceAll.size/2 + 8, gameViewport.height - inset.b - voiceAll.size/2 - 8);
  }
  const rowEnd = Math.max(voice.pinned ? 0 : voice.size, voiceAll.pinned ? 0 : voiceAll.size);
  document.getElementById('voiceHud')?.style.setProperty('--mic-size', Math.max(44,rowEnd)+'px');
  if (touchState.editing) {
    const edge = Math.max(12,inset.l) + 122 + voice.width + voiceAll.width + 14;
    touchUI.editor.style.setProperty('--te-mics', Math.min(edge,gameViewport.width-inset.r-296)+'px');
  }
  const { jump, fire, aim, crouch, reload, swap, throw: item } = positions;
  // Fan enlarged controls out from Fire instead of shifting the aim pad or
  // pulling Reload back up to Jump. Saved drag positions always take priority.
  function separate(a, b) {
    if (a.pinned || b.pinned) return;
    const dx = b.cx - a.cx, dy = b.cy - a.cy, distance = Math.hypot(dx, dy);
    const min = (a.size + b.size) / 2 + 4;
    if (!distance || distance >= min) return;
    b.cx = Math.max(inset.l + b.size / 2 + 8, Math.min(gameViewport.width - inset.r - b.size / 2 - 8, a.cx + dx * min / distance));
    b.cy = Math.max(inset.t + b.size / 2 + 8, Math.min(gameViewport.height - inset.b - b.size / 2 - 8, a.cy + dy * min / distance));
  }
  separate(fire, jump);
  separate(fire, aim);
  separate(aim, crouch);
  separate(fire, reload);
  separate(fire, positions.verdict);
  separate(aim, positions.verdict);
  separate(jump, positions.verdict);
  const morph=positions.morph;
  if(!morph.pinned){
    const pad=morph.size/2+6;
    const others=[fire,aim,jump,crouch,reload,positions.verdict];
    const open=(x,y)=>others.every(p=>Math.hypot(p.cx-x,p.cy-y)>=pad+p.size/2-2);
    // Leave the legacy touch layout untouched, including a custom Verdict key.
    if(!open(morph.cx,morph.cy)){
      let best=Infinity,chosen=null;
      for(let y=inset.t+pad+48;y<gameViewport.height-inset.b-pad;y+=8)
        for(let x=gameViewport.width*.52;x<gameViewport.width-inset.r-pad;x+=8){
          const d=Math.hypot(x-morph.cx,y-morph.cy);
          if(d<best&&open(x,y)){best=d;chosen={cx:x,cy:y}}
        }
      if(chosen)Object.assign(morph,chosen);
    }
  }
  // Keep the shortcut on its own bottom anchor. On small screens the 44px
  // touch minimum and enlarged keys can squeeze the gap below Fire.
  const boss = positions.boss;
  if (!boss.pinned) {
    if (!fire.pinned) {
      const bottom = gameViewport.height - inset.b - boss.size / 2 - 2;
      boss.cy = Math.min(bottom, Math.max(boss.cy, fire.cy + (fire.size + boss.size) / 2 + 4));
    }
    if (!aim.pinned) {
      // Keep the same clearance calculation while Reload is being dragged.
      const anchor = reload.pinned ? touchPlacement(TOUCH_CONTROLS.find(d => d.id === 'reload'), inset, false) : reload;
      if (reload.pinned) separate(fire, anchor);
      const clearance = (key, gap) => Math.sqrt(Math.max(0,
        ((key.size + boss.size) / 2 + gap) ** 2 - (key.cy - boss.cy) ** 2));
      const left = aim.cx + clearance(aim, 10), right = anchor.cx - clearance(anchor, 14);
      boss.cx = left <= right ? BC.clamp(boss.cx, left, right) : (left + right) / 2;
    }
  }
  // Reserve space to the right of the centreline, never centre the pair.
  if (!swap.pinned && !item.pinned) {
    const gap = (a,b,delta) => Math.sqrt(Math.max(0, ((a.size+b.size)/2+4)**2 - delta**2));
    const limit = aim.pinned ? Infinity : aim.cx - gap(aim,item,aim.cy-item.cy);
    const pad = item.width/2 + 4;
    swap.width = Math.min(swap.width, Math.max(84, 2*(limit-swap.cx-pad)));
    item.cx = Math.max(swap.cx + swap.width/2 + pad, Math.min(item.cx,limit));
    if (!crouch.pinned) {
      const side = item.cx + gap(item,crouch,item.cy-crouch.cy);
      const end = aim.pinned ? crouch.cx : aim.cx - gap(aim,crouch,aim.cy-crouch.cy);
      crouch.cx = Math.max(crouch.cx, Math.min(side,end));
      crouch.cy = Math.min(crouch.cy, item.cy - gap(item,crouch,item.cx-crouch.cx));
    }
  }
  touchUI.buttons.swap.classList.toggle('compact', swap.width < 116);
  for (const def of TOUCH_CONTROLS) {
    const btn = touchUI.buttons[def.id], p = positions[def.id];
    if (touchUI.statusTop) p.cy = Math.max(p.cy, touchUI.statusTop + 8 + p.size / 2);
    if (def.id === 'fireLeft') touchUI.leftFirePlacement = p;
    btn.style.left = (p.cx - p.width / 2) + 'px';
    btn.style.top = (p.cy - p.size / 2) + 'px';
    btn.style.width = p.width + 'px';
    btn.style.height = p.size + 'px';
  }
  touchUI.root.style.setProperty('--tc-opacity', String(touchPrefs.opacity));
  BC.api.forms?.placePicker();
}

function touchBuildUI() {
  const root = document.createElement('div');
  root.id = 'touchControls';
  root.innerHTML = '<div class="tc-zone tc-move"></div><div class="tc-zone tc-look"></div>' +
    '<div class="tc-stick"><i></i></div><div class="tc-top"></div>';
  document.body.appendChild(root);
  touchUI.root = root;
  touchUI.moveZone = root.querySelector('.tc-move');
  touchUI.lookZone = root.querySelector('.tc-look');
  touchUI.stickBase = root.querySelector('.tc-stick');
  touchUI.stickKnob = touchUI.stickBase.querySelector('i');
  for (const def of TOUCH_CONTROLS) {
    touchUI.buttons[def.id] = touchButton(root, def.id, def.label, 'tc-' + def.id + (def.main ? ' tc-main' : '') + (def.pill ? ' tc-pill' : ''));
  }
  touchUI.fire = touchUI.buttons.fire;
  const top = root.querySelector('.tc-top');
  for (const [id, label] of TOUCH_TOP) {
    touchUI.topButtons[id] = touchButton(top, id, label, 'tc-small' + (id === 'fullscreen' ? ' tc-fs-btn is-fs-cta' : ''));
  }
  const syncScreen = () => { touchSyncFullscreenBtn(); gfxResize(); touchLayout(); };
  document.addEventListener('fullscreenchange', syncScreen);
  document.addEventListener('webkitfullscreenchange', syncScreen);
  if (touchIsIPad()) {
    window.addEventListener('pageshow', syncScreen);
    BC.whenReady(syncScreen);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => {
      gfxResize();
      touchLayout();
    }).observe(canvasHost);
  }

  const rotate = document.createElement('div');
  rotate.id = 'touchRotate';
  rotate.innerHTML = '<div><b>请横屏游玩</b><span>Blockcraft PvP 适配横屏战斗视角</span><button type="button" id="touchRotateFsBtn">进入全屏横屏</button></div>';
  document.body.appendChild(rotate);
  touchUI.rotateButton = rotate.querySelector('#touchRotateFsBtn');
  touchUI.rotateButton.addEventListener('click', touchToggleFullscreen);
  touchSyncFullscreenBtn();

  BC.style('bc-touch-controls', `
    #touchControls { position: fixed; inset: 0; z-index: 40; pointer-events: none; display: none;
      touch-action: none; user-select: none; -webkit-user-select: none; --tc-opacity: .88;
      padding-block-start: var(--bc-status-top, env(safe-area-inset-top, 0px)); --sab: env(safe-area-inset-bottom, 0px);
      --sal: env(safe-area-inset-left, 0px); --sar: env(safe-area-inset-right, 0px); }
    body.touch-playing #touchControls { display: block; }
    body.touch-playing.scoreboard-open #touchControls { display: none; }
    body.touch-playing #scoreboard.show {
      pointer-events: auto; z-index: 41; padding: max(8px, var(--bc-safe-top)) max(12px, env(safe-area-inset-right))
        max(8px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
    }
    body.touch-playing .scoreboard-panel { max-block-size: min(620px, 100%); }
    body.touch-playing .scoreboard-table-wrap { touch-action: pan-y; }
    body.touch-playing .scoreboard-head { padding: 5px 10px 5px 14px; gap: 12px; }
    body.touch-playing :is(.scoreboard-eyebrow, .scoreboard-keys) { display: none; }
    body.touch-playing #scoreboardCount { margin-inline-start: auto; font-size: 12px; }
    body.touch-playing #scoreboardClose { display: inline-flex; min-block-size: 44px; }
    body.touch-playing .scoreboard-foot { padding: 6px 14px; font-size: 11px; }
    body.touch-playing .scoreboard-swipe { display: inline; }
    body.touch-playing #scoreboard :is(th, td) { font-size: 12px; padding-block: 6px; }
    body.touch-playing #scoreboard .col-player { width: 33%; }
    body.touch-playing #scoreboard .col-character { width: 17%; }
    #touchControls .tc-zone { position: absolute; top: 0; bottom: 0; pointer-events: auto; touch-action: none; }
    #touchControls .tc-move { left: 0; width: 45%; }
    #touchControls .tc-look { right: 0; width: 55%; }
    #touchControls .tc-stick { position: absolute; left: 0; top: 0; width: ${TOUCH_STICK_RADIUS * 2}px;
      height: ${TOUCH_STICK_RADIUS * 2}px; margin: -${TOUCH_STICK_RADIUS}px 0 0 -${TOUCH_STICK_RADIUS}px;
      border-radius: 50%; border: 1.5px solid rgba(245, 246, 248, .44); background: rgba(14, 16, 20, .20);
      opacity: 0; transition: opacity .12s; pointer-events: none; }
    #touchControls .tc-stick.on { opacity: 1; }
    #touchControls .tc-stick.locked { border-color: #ffffff; }
    #touchControls .tc-stick i { position: absolute; left: 50%; top: 50%;
      width: ${TOUCH_KNOB_RADIUS * 2}px; height: ${TOUCH_KNOB_RADIUS * 2}px; margin: -${TOUCH_KNOB_RADIUS}px;
      border-radius: 50%; background: rgba(245, 246, 248, .36); border: 1.5px solid rgba(245, 246, 248, .78); }
    /* Low-profile Saltline-inspired translucent circles so the live battlefield breathes */
    #touchControls .tc-btn { pointer-events: auto; touch-action: none; position: absolute; display: none;
      flex-direction: column; align-items: center; justify-content: center; gap: 2px;
      border-radius: 50%; border: 1px solid rgba(245, 246, 248, .38); padding: 0;
      background: rgba(14, 16, 20, .30); color: #f5f6f8; opacity: var(--tc-opacity);
      font: 600 10px/1 "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
      transition: transform .07s ease, background .1s ease, border-color .1s ease, color .1s ease; }
    #touchControls .tc-btn.show { display: flex; }
    #touchControls .tc-btn svg { width: 40%; height: 40%; fill: currentColor; pointer-events: none; }
    #touchControls .tc-main svg { width: 38%; height: 38%; }
    #touchControls .tc-btn span { pointer-events: none; white-space: nowrap; font-size: 9.5px; line-height: 1; letter-spacing: .02em; opacity: .9; }
    #touchControls .tc-pill { border-radius: 999px; flex-direction: row; gap: 7px; padding: 0 14px;
      background: rgba(14, 16, 20, .44); border-color: rgba(245, 246, 248, .28); }
    #touchControls .tc-pill svg { width: 18px; height: 18px; }
    #touchControls .tc-btn.tc-pill span { font-size: 12px; font-weight: 600; opacity: 1; }
    #touchControls .tc-pill.compact { padding: 0 4px; }
    #touchControls .tc-pill.compact svg { display: none; }
    #touchControls .tc-pill.compact span { font-size: 11px; }
    #touchControls .tc-throw { background: rgba(16,20,25,.6); }
    #touchControls :is(.tc-voice,.tc-voiceAll) {
      border-radius: 10px; background: rgba(18,21,27,.93); border-color: rgba(255,255,255,.19);
      box-shadow: 0 3px 9px rgba(4,7,12,.16);
    }
    #touchControls :is(.tc-voice,.tc-voiceAll) span { font-size: 11px; opacity: 1; }
    #touchControls :is(.tc-voice,.tc-voiceAll).on .tc-mic-off { display: none; }
    #touchControls .tc-voiceAll { color: #ffda91; }
    #touchControls .tc-btn.tc-voiceAll.on { background: #ffda91; color: #251c10; border-color: #ffda91; }
    /* No backdrop-filter: avoid GPU re-compositing hit on mobile frames. */
    #touchControls .tc-btn.held { background: rgba(255, 255, 255, .28); border-color: rgba(255, 255, 255, .82); transform: scale(0.94); }
    #touchControls .tc-btn.on { background: #ffffff; color: #111317; border-color: #ffffff; }
    #touchControls .tc-main { background: rgba(224, 72, 67, .42); border: 1.5px solid rgba(255, 224, 220, .72); }
    #touchControls .tc-main span { font-size: 11px; font-weight: 700; }
    #touchControls .tc-main.held { background: rgba(224, 72, 67, .82); border-color: #ffffff; transform: scale(0.94); }
    #touchControls .tc-top { position: absolute; right: max(12px, var(--sar)); top: max(8px, var(--bc-safe-top));
      display: flex; gap: 6px; }
    #touchControls .tc-top .tc-btn { position: static; display: flex; width: 40px; height: 40px; border-radius: 8px;
      background: rgba(20, 22, 26, .76); border: 1px solid rgba(255, 255, 255, .14); color: #f5f6f8; opacity: 1; }
    #touchControls .tc-top .tc-btn svg { width: 46%; height: 46%; }
    #touchControls .tc-top .tc-btn span { display: none; }
    #touchControls .tc-top .tc-fs-btn.is-fs-cta { background: #ffffff; border-color: #ffffff; color: #111317; opacity: 1; }
    #touchControls .tc-top .tc-fs-btn.is-fs-active { background: rgba(20, 22, 26, .76); border-color: rgba(255, 255, 255, .28); color: #f5f6f8; }
    /* Desktop & general HUD polish (moved ammo/net on touch live in 89a-ui-remaster.js) */
    #touchRotate { display: none; }
    @media (orientation: portrait) {
      body.touch-ui #touchRotate { display: grid; place-items: center; position: fixed; inset: 0; z-index: 9000;
        background: #14161a; color: #f5f6f8; text-align: center; font: 700 20px/1.4 "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; padding: 24px; }
      body.touch-ui #touchRotate span { display: block; font-weight: 400; color: rgba(245, 246, 248, .66); font-size: 14px; margin-top: 6px; }
      body.touch-ui #touchRotate button { margin-top: 20px; min-height: 48px; padding: 0 28px; border: 0; border-radius: 8px;
        background: #ffffff; color: #111317; font: 700 15px/1 inherit; cursor: pointer; }
    }
    body.touch-ui #crosshair { transform: scale(1.15); }
    body.touch-playing #hotbar { display: none !important; }
    body:is(.touch-playing, .touch-editing) #minimap { transform: scale(${TOUCH_MAP_SCALE}); transform-origin: left top; }
    body.touch-playing #buildHud { top: 120px !important; bottom: auto !important; transform: scale(.8); }
    body.touch-playing #killfeed { top: 60px !important; transform: scale(.8); transform-origin: right top; }
    /* Keyboard hints mean nothing on a phone; the buttons say it instead. */
    body.touch-ui #dragonRideHud .dr-foot, body.touch-ui #dragonRidePrompt { display: none !important; }
    body.touch-playing #dragonRideHud { --bc-ride-bottom: calc(100vh - 190px); }

    /* Layout editor */
    body.touch-editing #touchControls { display: block; background: rgba(10, 12, 16, .62); }
    body.touch-editing #touchControls .tc-zone, body.touch-editing #touchControls .tc-top { display: none; }
    body.touch-editing #touchControls .tc-btn { display: none; outline: 1.5px dashed rgba(245, 246, 248, .55); outline-offset: 3px; }
    body.touch-editing #touchControls .tc-btn.edit-show { display: flex; }
    #touchEditor .te-sets { display: flex; gap: 6px; margin-bottom: 4px; }
    #touchEditor .te-sets button { min-width: 0; flex: 1; min-height: 36px; }
    #touchEditor .te-sets button.on { background: #ffffff; color: #111317; }
    body.touch-editing #touchControls .tc-btn.picked { outline: 2.5px solid #ffffff; background: rgba(255, 255, 255, .24); }
    #touchEditor, #teDialog {
      --te-top: max(8px, var(--bc-safe-top));
      width: min(438px, calc(100vw - 24px)); max-height: calc(100dvh - var(--te-top) - max(8px, env(safe-area-inset-bottom)));
      border: 1px solid var(--mc-line-strong); border-radius: 10px; padding: 10px;
      background: var(--mc-bg-solid); color: var(--mc-ink); color-scheme: dark;
      font: 500 13px/1.45 var(--mc-font); overscroll-behavior: contain; }
    #touchEditor { position: fixed; left: 50%; top: var(--te-top); transform: translateX(-50%); z-index: 60;
      display: none; flex-direction: column; gap: 8px; touch-action: manipulation; }
    body.touch-editing #touchEditor { display: flex; }
    @media (orientation: landscape) {
      body.touch-editing #touchEditor {
        left: max(calc(50% - 219px),var(--te-mics,12px)); transform: none;
        width: min(438px,calc(100% - var(--te-mics,12px) - max(12px,env(safe-area-inset-right))));
      }
    }
    #touchEditor .te-more { display: none; overflow: auto; overscroll-behavior: contain;
      padding: 4px 6px; border-block: 1px solid var(--mc-line); }
    #touchEditor.open .te-more { display: block; }
    #touchEditor :is(.te-current, .te-row) { display: flex; align-items: center; gap: 10px; }
    #touchEditor .te-row { min-width: 0; min-height: 42px; flex: 1; }
    #touchEditor label { color: var(--mc-ink-2); }
    #touchEditor .te-more label { flex-basis: 92px; }
    #touchEditor .te-check label { flex: 1; line-height: 42px; }
    #touchEditor input { margin: 0; accent-color: white; }
    #touchEditor input[type=range] { flex: 1; min-width: 0; height: 42px; }
    #touchEditor input[type=checkbox] { width: 22px; height: 22px; }
    #touchEditor output { flex: 0 0 40px; text-align: right; font-variant-numeric: tabular-nums; }
    :is(#touchEditor, #teDialog) .te-actions { display: flex; gap: 6px; justify-content: flex-end; flex-wrap: wrap; }
    :is(#touchEditor, #teDialog) button { min-height: 42px; border: 1px solid var(--mc-line); border-radius: 8px;
      padding: 0 10px; background: var(--mc-surface); color: var(--mc-ink); font: 600 13px var(--mc-font); cursor: pointer; }
    #touchEditor .te-actions button { flex: auto; white-space: nowrap; padding-inline: 7px; }
    :is(#touchEditor, #teDialog) button:disabled { color: var(--mc-ink-3); cursor: default; }
    :is(#touchEditor, #teDialog) button:active:not(:disabled), #teMore[aria-expanded=true] { background: var(--mc-surface-hover); }
    :is(#touchEditor, #teDialog) button.te-done { background: var(--mc-cta-bg); color: var(--mc-cta-ink); }
    #touchEditor .te-picked { margin-inline: 4px; color: var(--mc-ink-2); }
    #touchEditor .te-picked.selected { font-weight: 700; color: var(--mc-ink); }
    #teDialog { padding: 18px; margin: auto; overflow: auto; }
    #teDialog::backdrop { background: rgba(8,10,14,.72); }
    #teDialog h2 { margin: 0; font: 700 17px/1.4 var(--mc-font); }
    #teDialog p { margin: 6px 0 12px; color: var(--mc-ink-2); }
    #teDialog textarea { display: block; width: 100%; min-height: 64px; height: min(24dvh, 120px); resize: none;
      padding: 10px; background: var(--ui-0); color: var(--mc-ink); border: 1px solid var(--mc-line-strong);
      border-radius: 8px; font: 400 16px/1.4 var(--mc-mono); user-select: text; -webkit-user-select: text; }
    #teDialog textarea:focus { outline: 2px solid var(--mc-ink); outline-offset: 1px; }
    #teDialog .te-actions { margin-top: 14px; }
    #teDialog .te-actions button { min-width: 76px; }
    #teDialog .te-restore { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  `);
  touchBuildEditor();
}

// Shows only what can be used right now, so the screen stays clear.
let touchButtonsKey = '';
function touchRefreshButtons(force) {
  if (!touchUI.root) return;
  const riding = touchRiding();
  const building = !riding && (quickBuild.active || !combatMode);
  const gunOut = !riding && !building;
  const api = BC.api.riding;
  const canMount = !riding && api && typeof api.canMount === 'function' && api.canMount();
  const aimOn = gunOut && gun.aiming;
  const itemOut = gunOut && !!BC.api.throwables.held;
  const hasSwitch = gun.slots.length > 1;
  const canThrow = BC.api.throwables.active();
  const key = [!!riding, building, quickBuild.active, quickBuild.kind, combatMode, aimOn, !!keys.KeyC, canMount, itemOut, gun.index,
    gun.slots.join(','), canThrow, touchPrefs.leftFire, touchState.editing, !!player.sliding,player.form,player.prone,player.character,
    BC.api.boss?.ready, BC.api.voice?.available, BC.api.voice?.grouped].join('|');
  if (key === touchButtonsKey && !force) return;
  touchButtonsKey = key;
  document.body.classList.toggle('touch-building', building);
  const visible = {
    always: true, gun: gunOut, onfoot: !riding, building: !riding && quickBuild.active, mount: !!canMount || !!riding, riding: !!riding
  };
  for (const def of TOUCH_CONTROLS) {
    let show = visible[def.when];
    if (def.id === 'boss' && !BC.api.boss?.ready) show = false;
    if (def.id === 'voice' && !(BC.api.voice?.available && BC.api.voice.grouped)) show = false;
    if (def.id === 'voiceAll' && !BC.api.voice?.available) show = false;
    if (def.id === 'swap' && !hasSwitch && !touchState.editing) show = false;
    if (def.id === 'throw' && !canThrow && !touchState.editing) show = false;
    if (def.id === 'reload' && (itemOut || currentWeapon().infinite)) show = false;
    if (def.id === 'verdict') show = gunOut && !itemOut && currentWeapon().id==='tianfa';
    if (def.id === 'fireLeft' && !touchPrefs.leftFire && !aimOn && !itemOut) show = false;
    if(def.id==='morph')show=roleOf(player).id==='mimic';
    if(player.form&&['aim','reload','throw','verdict','crouch','fireLeft'].includes(def.id))show=false;
    if(player.form===FORM_AIR&&(def.id==='jump'||def.id==='fire'))show=false;
    touchUI.buttons[def.id].classList.toggle('show', !!show && (!touchPrefs.controls[def.id]?.deleted || (def.id==='morph'&&!!player.form)));
  }
  const morph=touchUI.buttons.morph,caption=player.form?'解除':'拟态';
  morph.querySelector('span').textContent=caption;
  morph.setAttribute('aria-label',caption);
  touchUI.topButtons.view.hidden=!!player.form;
  if(player.form===FORM_BLOCK)BC.api.forms?.placePicker();
  const fire = touchUI.fire, fireIcon = riding ? 'breath' : building ? 'build' : itemOut ? 'throw' : 'fire';
  if (fire.dataset.icon !== fireIcon) { fire.dataset.icon = fireIcon; fire.querySelector('svg').innerHTML = TOUCH_ICONS[fireIcon]; }
  touchUI.buttons.aim.classList.toggle('on', !!aimOn);
  const crouch = touchUI.buttons.crouch;
  crouch.classList.toggle('on', !!keys.KeyC || !!player.sliding || !!player.prone);
  crouch.setAttribute('aria-label', keys.KeyC||player.prone ? '蹲/趴/铲：轻点起身' : '蹲/趴/铲：轻点蹲下，双击趴下，移动时长按滑铲');
  touchUI.buttons.throw.classList.toggle('on', itemOut);
  touchUI.buttons.throw.setAttribute('aria-pressed',String(itemOut));
  const aimButton = touchUI.buttons.aim, aimIcon = itemOut ? 'stow' : 'aim';
  if (aimButton.dataset.icon !== aimIcon) {
    aimButton.dataset.icon = aimIcon;
    aimButton.querySelector('svg').innerHTML = TOUCH_ICONS[aimIcon];
    aimButton.querySelector('span').textContent = itemOut ? '收回' : '开镜';
    aimButton.setAttribute('aria-label',itemOut ? '收回投掷物' : '开镜');
  }
  fire.setAttribute('aria-label',itemOut ? '按住预览，松开投掷' : '开火');
  touchUI.buttons.build.classList.toggle('on', !!quickBuild.active);
  touchUI.buttons.ride.classList.toggle('on', !!riding);
  const name = touchUI.buttons.swap.querySelector('span');
  let gunLabel = currentWeapon().name;
  if (typeof combatIsLadderMode === 'function' && !combatIsLadderMode() && Array.isArray(gun.slots) && gun.slots.length === 2) {
    const otherId = gun.slots[0] === currentWeapon().id ? gun.slots[1] : gun.slots[0];
    const otherName = (WEAPON_BY_ID[otherId] && WEAPON_BY_ID[otherId].name) || otherId;
    gunLabel = '⇄ ' + otherName;
  }
  if (itemOut) gunLabel = '切回原枪';
  if (name.textContent !== gunLabel) name.textContent = gunLabel;
  touchUI.buttons.swap.setAttribute('aria-label',itemOut ? gunLabel : '切枪');
}

/* ---------------- touch input ---------------- */
function touchFind(list, id) {
  for (let i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i];
  return null;
}

function touchSetMove(dx, dy) {
  const len = Math.hypot(dx, dy);
  const r = TOUCH_STICK_RADIUS;
  const clamped = Math.min(len, r);
  const nx = len > 0 ? dx / len : 0, ny = len > 0 ? dy / len : 0;
  if (touchUI.stickKnob) {
    // Only constrain the drawing. The thumb's full travel still controls sprint.
    const knobY = Math.max(ny * clamped, touchState.stick?.minKnobY ?? -r);
    touchUI.stickKnob.style.transform = 'translate(' + (nx * clamped) + 'px,' + knobY + 'px)';
  }
  const mag = clamped / r;
  const dead = mag < 0.22;
  // Pull well past the top of the stick and sprint stays on until you pull back.
  if (len > r * TOUCH_SPRINT_LOCK && ny < -0.7) touchState.sprintLocked = true;
  else if (dead || ny > -0.3) touchState.sprintLocked = false;
  if (touchUI.stickBase) touchUI.stickBase.classList.toggle('locked', touchState.sprintLocked);
  const m = touchState.moveKeys;
  m.KeyW = !dead && ny < -0.38;
  m.KeyS = !dead && ny > 0.38;
  m.KeyA = !dead && nx < -0.38;
  m.KeyD = !dead && nx > 0.38;
  m.ShiftLeft = !dead && (touchState.sprintLocked || (mag >= TOUCH_SPRINT_AT && ny < -0.5));
  for (const code in m) keys[code] = m[code];
  const riding = BC.api && BC.api.riding;
  if (riding && typeof riding.setHeld === 'function') {
    for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD']) riding.setHeld(code, m[code]);
  }
}

const TOUCH_SLOW_CONE = 6.5 * Math.PI / 180;
const TOUCH_SLOW_DOT = Math.cos(TOUCH_SLOW_CONE);
const TOUCH_SLOW_MIN = 0.55;
const TOUCH_SLOW_RANGE = 55;
const touchAimOrig = new THREE.Vector3();
const touchAimDir = new THREE.Vector3();
const touchAimCand = new THREE.Vector3();

// Only scale the current drag. No camera movement or retained target between inputs.
function touchAimSlowdown(now) {
  if (BC.api.throwables?.held || !net.players.size) return 1;
  camera.getWorldPosition(touchAimOrig);
  camera.getWorldDirection(touchAimDir);
  let closest = TOUCH_SLOW_DOT;
  for (const peer of net.players.values()) {
    if (peer.form || !combatPeerEligible(peer, now) || peer.queued) continue;
    const p = peer.group?.position || peer;
    const y = p.y + combatBodyHeight(peer) * 0.62;
    touchAimCand.set(p.x - touchAimOrig.x, y - touchAimOrig.y, p.z - touchAimOrig.z);
    const dist = touchAimCand.length();
    if (!(dist >= 1.2 && dist <= TOUCH_SLOW_RANGE)) continue;
    touchAimCand.multiplyScalar(1 / dist);
    const dot = touchAimDir.dot(touchAimCand);
    if (dot <= closest || BC.api.throwables?.obscured(touchAimOrig.x, touchAimOrig.y, touchAimOrig.z, p.x, y, p.z)) continue;
    if (raycastVoxel(dist - 0.35, touchAimOrig, touchAimCand)) continue;
    closest = dot;
  }
  if (closest === TOUCH_SLOW_DOT) return 1;
  const t = 1 - Math.acos(Math.min(1, closest)) / TOUCH_SLOW_CONE;
  return 1 - (1 - TOUCH_SLOW_MIN) * t * t * (3 - 2 * t);
}

function touchSensitivity(weaponId, aiming) {
  // Keep the shared weapon and scope multipliers, not the mouse base.
  const weapon = BC.mouseSensitivity ? BC.mouseSensitivity(weaponId, aiming) / BC.mouseSensitivity(null, false) : 1;
  return touchPrefs.look * (aiming ? touchPrefs.aim : 1) * weapon;
}

function touchLook(t, l) {
  if (typeof BC !== 'undefined' && BC.flags) BC.flags.lastInputKind = 'touch';
  const riding = touchRiding();
  const useWeapon = combatMode && !quickBuild.active && !riding;
  const weaponId = useWeapon && typeof currentWeapon === 'function' ? currentWeapon().id : null;
  const aiming = useWeapon && gun.aiming;
  const now = performance.now(), dx = t.clientX - l.x, dy = t.clientY - l.y;
  const speed = Math.hypot(dx, dy) / Math.max(4, now - l.t) * 1000;     // pixels per second
  const boost = 1 + TOUCH_LOOK_BOOST * Math.min(1, speed / 1800);
  const slowdown = useWeapon && speed > 0 ? touchAimSlowdown(now) : 1;
  const gain = TOUCH_LOOK_GAIN * touchSensitivity(weaponId, aiming) * boost * slowdown;
  player.yaw -= dx * gain;
  combatSetLookPitch(player.pitch - dy * gain);
  l.x = t.clientX; l.y = t.clientY; l.t = now;
}

function touchHoldable(id) { return id === 'rise' || id === 'dive'; }

function touchBeginFire(btn, t) {
  if(player.form){
    if(player.form===FORM_BLOCK)roleQueued=ROLE_RELEASE;
    return;
  }
  if (!touchState.fireIds) touchState.fireIds = new Set();
  if (combatMode && !quickBuild.active && !touchRiding() && !gun.trigger &&
      !(typeof BC !== 'undefined' && BC.api.throwables?.pressed != null)) touchState.fireIds.clear();
  if (touchPrimary(true) !== false) {
    touchState.fireIds.add(t.identifier);
    touchState.fireId = t.identifier;
  }
  if (btn === touchUI.fire) {
    touchState.fireLook = { id: t.identifier, x: t.clientX, y: t.clientY, t: performance.now() };
  } else {
    touchState.leftFireId = t.identifier;
  }
  btn.classList.add('held');
}

function touchZoneStart(e) {
  if (!touchGameplayActive()) return;
  e.preventDefault();
  const zone = e.currentTarget, leftFire = touchUI.buttons.fireLeft;
  const p = touchUI.leftFirePlacement;
  for (let i = 0; i < e.changedTouches.length; i++) {
    const t = e.changedTouches[i];
    // Consume the tap, including the padded left-fire hit area, without
    // letting it become a synthetic mouse click on the canvas underneath.
    const localY = t.clientY - (touchUI.originY || 0);
    if (t.target !== zone || localY < touchUI.statusTop) continue;
    // Only claim starts on otherwise empty space. Real buttons keep priority,
    // and the press animation never shrinks the layout's touch radius.
    if (leftFire.classList.contains('show') &&
        Math.hypot(t.clientX - p.cx, localY - p.cy) <= p.size / 2 + TOUCH_LEFT_FIRE_PADDING) {
      touchBeginFire(leftFire, t);
    } else if (zone === touchUI.moveZone) {
      if (touchState.stick) continue;
      const top = touchUI.statusTop || touchUI.originY ? touchUI.statusTop + 8 : 0;
      const y = top ? Math.max(localY, top + TOUCH_STICK_RADIUS) : localY;
      touchState.stick = { id: t.identifier, x: t.clientX, y: t.clientY,
        minKnobY: top ? top + TOUCH_KNOB_RADIUS - y : -TOUCH_STICK_RADIUS };
      touchUI.stickBase.style.left = t.clientX + 'px';
      touchUI.stickBase.style.top = y + 'px';
      touchUI.stickBase.classList.add('on');
      touchSetMove(0, 0);
    } else if (!touchState.look) {
      touchState.look = { id: t.identifier, x: t.clientX, y: t.clientY, t: performance.now() };
    }
  }
}

function touchInstall() {
  touchState.enabled = true;
  touchLoadPrefs();
  touchBuildUI();
  document.body.classList.add('touch-ui');
  touchUI.root.addEventListener('touchstart', () => { BC.flags.lastInputKind = 'touch'; }, {capture:true,passive:true});

  touchUI.moveZone.addEventListener('touchstart', touchZoneStart, { passive: false });
  touchUI.lookZone.addEventListener('touchstart', touchZoneStart, { passive: false });

  const board = document.getElementById('scoreboard');
  // A tap also generates mouse events. Keep them out of the document-level
  // gameplay handlers without cancelling the table's native vertical scrolling.
  for (const type of ['mousedown', 'mouseup']) board.addEventListener(type, e => e.stopPropagation());
  document.getElementById('scoreboardClose').addEventListener('click', () => {
    keys.Tab = false;
    setScoreboardVisible(false);
  });
  window.addEventListener('touchmove', (e) => {
    if (!touchState.playing || touchState.editing || board.contains(e.target)) return;
    const s = touchState.stick, l = touchState.look, a = touchState.aimHold;
    if (s) {
      const t = touchFind(e.changedTouches, s.id);
      if (t) touchSetMove(t.clientX - s.x, t.clientY - s.y);
    }
    if (l) {
      const t = touchFind(e.changedTouches, l.id);
      if (t && touchGameplayActive()) touchLook(t, l);
    }
    if (a && BC.settings.holdAim && BC.settings.aimButtonLook) {
      const t = touchFind(e.changedTouches, a.id);
      if (t && touchGameplayActive()) touchLook(t, a);
    }
    const v=touchState.verdictHold;
    if (v && BC.api.verdict?.intent?.key===v.id) {
      const t=touchFind(e.changedTouches,v.id);
      if(t && touchGameplayActive())touchLook(t,v);
    }
    if (s || l || a || v) e.preventDefault();
  }, { passive: false });

  const end = (e) => {
    if (BC.api.voice?.held != null) {
      for (let i=0; i<e.changedTouches.length; i++) BC.api.voice.press(false,e.changedTouches[i].identifier);
    }
    const s = touchState.stick, l = touchState.look;
    if (s && touchFind(e.changedTouches, s.id)) {
      touchState.stick = null;
      touchState.sprintLocked = false;
      touchSetMove(0, 0);
      touchUI.stickBase.classList.remove('on', 'locked');
    }
    if (l && touchFind(e.changedTouches, l.id)) touchState.look = null;
    if(touchState.jumpId!=null&&touchFind(e.changedTouches,touchState.jumpId)){
      touchState.jumpId=null;
      if(!touchState.jumpTimer||e.type==='touchcancel')keys.Space=false;
    }
    const v=touchState.verdictHold;
    if(v && touchFind(e.changedTouches,v.id)) {
      touchState.verdictHold=null;
      touchUI.buttons.verdict.classList.remove('held');
      BC.api.verdict?.release(v.id,e.type==='touchcancel' || !touchGameplayActive());
    }
    if (touchState.crouchHold && touchFind(e.changedTouches, touchState.crouchHold.id)) {
      touchEndCrouch(e.type === 'touchcancel');
    }
    if (touchState.aimHold && touchFind(e.changedTouches, touchState.aimHold.id)) {
      gun.aiming = false;
      touchRefreshButtons();
    }
    // A finger disarmed by a swap can still drag the view until it lifts.
    if (touchState.fireLook && touchFind(e.changedTouches, touchState.fireLook.id)) {
      touchState.fireLook = null;
      touchUI.fire.classList.remove('held');
    }
    if (touchState.leftFireId != null && touchFind(e.changedTouches, touchState.leftFireId)) {
      touchState.leftFireId = null;
      touchUI.buttons.fireLeft.classList.remove('held');
    }
    if (touchState.fireIds && touchState.fireIds.size) {
      for (let i = 0; i < e.changedTouches.length; i++) touchState.fireIds.delete(e.changedTouches[i].identifier);
      if (!touchState.fireIds.size) {
        touchState.fireId = null;
        if (e.type === 'touchcancel') BC.api.throwables?.cancel();
        touchPrimary(false);
      }
    }
  };
  window.addEventListener('touchend', end);
  window.addEventListener('touchcancel', end);

  // Track releases even when steering is off; left fire never owns the camera.
  for (const btn of [touchUI.fire, touchUI.buttons.fireLeft]) {
    btn.addEventListener('touchstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (touchState.editing) { touchPick(btn, e.changedTouches[0]); return; }
      if (!touchGameplayActive()) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (btn.contains(t.target)) touchBeginFire(btn, t);
      }
    }, { passive: false });
    if (btn === touchUI.fire) {
      btn.addEventListener('touchmove', (e) => {
        if (!touchState.fireLook || touchState.editing || !BC.settings.fireButtonLook) return;
        const t = touchFind(e.changedTouches, touchState.fireLook.id);
        if (t && touchGameplayActive()) {
          e.preventDefault();
          touchLook(t, touchState.fireLook);
        }
      }, { passive: false });
    }
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  for (const btn of touchUI.root.querySelectorAll('.tc-btn')) {
    if (btn === touchUI.fire || btn === touchUI.buttons.fireLeft) continue;
    const id = btn.dataset.action;
    // A completed tap grants activation for fullscreen and for video sound.
    if (id === 'boss') {
      let press = null;
      btn.addEventListener('touchstart', e => {
        e.preventDefault();
        if (touchState.editing) { touchPick(btn, e.changedTouches[0]); return; }
        if (touchState.playing) press = e.changedTouches[0].identifier;
      }, { passive: false });
      btn.addEventListener('touchend', e => {
        if (press == null || !touchFind(e.changedTouches, press)) return;
        press = null;
        if (touchState.playing && !touchState.editing) touchAction(id);
      });
      btn.addEventListener('touchcancel', () => { press = null; });
      btn.addEventListener('mousedown', e => e.stopPropagation());
      btn.addEventListener('click', () => { if (!touchState.editing && touchState.playing) touchAction(id); });
      continue;
    }
    // Fullscreen requires the activation from a completed tap on iPadOS.
    if (id === 'fullscreen') {
      btn.addEventListener('mousedown', e => e.stopPropagation());
      btn.addEventListener('click', touchToggleFullscreen);
      continue;
    }
    btn.addEventListener('touchstart', (e) => {
      e.preventDefault();
      const finger = Array.from(e.changedTouches).find(t => btn.contains(t.target));
      if (!finger) return;
      if (touchState.editing) { touchPick(btn, finger); return; }
      btn.classList.add('held');
      touchAction(id, true, finger);
    }, { passive: false });
    btn.addEventListener('touchend', () => {
      if ((id === 'aim' && touchState.aimHold) || (id === 'crouch' && touchState.crouchHold)) return;
      btn.classList.remove('held');
      if (touchHoldable(id) && !touchState.editing) touchAction(id, false);
    });
    btn.addEventListener('touchcancel', () => {
      if (id === 'crouch' && touchState.crouchHold) return;
      if (id !== 'aim' || !touchState.aimHold) btn.classList.remove('held');
    });
    btn.addEventListener('click', (e) => { e.preventDefault(); }); // desktop emulation
  }

  // A short buzz on Android when a shot lands or you are hit.
  BC.on('damage', info => { if (info?.pulse !== false) touchBuzz(25); }, 50);
  BC.on('shot', (info) => { if (info && info.hit) touchBuzz(8); }, 50);

  window.addEventListener('resize', touchLayout);
  window.addEventListener('orientationchange', touchLayout);
  BC.whenReady(() => {
    const map = document.getElementById('minimap'), badge = document.getElementById('roomBadge');
    const reposition = () => {
      if ((touchState.playing || touchState.editing) && !touchUI.leftFirePlacement.pinned) touchLayout();
    };
    if (map && typeof ResizeObserver !== 'undefined') new ResizeObserver(reposition).observe(map);
    // A changed status inset changes the content box even without a window resize.
    if (touchIsIPad() && typeof ResizeObserver !== 'undefined') new ResizeObserver(touchLayout).observe(touchUI.root);
    if (badge) new MutationObserver(reposition).observe(badge, { attributes: true, attributeFilter: ['class'] });
  });
  BC.on('aimReleased', () => {
    touchState.aimHold = null;
    touchUI.buttons.aim.classList.remove('held');
  });
  BC.on('settingsChanged', (key) => { if (key === 'holdAim') gun.aiming = false; });
  BC.on('inputReset', touchReleaseAll, -50);
  BC.on('death', () => touchReleaseAll(), -50);
  BC.on('worldWillReset', () => touchReleaseAll(), -50);
  BC.on('preFrame', (_dt, now) => touchCheckSlide(now));
  let touchRefreshAt = 0, lastItem = '', lastSprint = false, lastSlide = false;
  BC.on('frame', () => {
    const now = performance.now(), held = BC.api.throwables.held;
    if (!touchState.playing || (now < touchRefreshAt && lastItem === held &&
        lastSprint === player.sprinting && lastSlide === player.sliding)) return;
    lastSprint = player.sprinting;
    lastSlide = player.sliding;
    lastItem = held;
    touchRefreshAt = now + 120;
    touchRefreshButtons();
  }, 90);
  touchLayout();
}

/* ---------------- layout editor ---------------- */
let touchPicked = null, touchDrag = null;

function touchDeletedButtons() {
  return TOUCH_CONTROLS.filter(def => touchPrefs.controls[def.id]?.deleted &&
    (def.id !== 'boss' || BC.api.boss?.ready) &&
    !(window.BC_PURE_PVP && TOUCH_PURE_PVP_HIDE.has(def.id)));
}

function touchUpdateLayout() {
  touchDrag = null;
  touchSavePrefs();
  touchEditSet(touchUI.editSet);
  touchLayout();
}

function touchLayoutDialog(mode) {
  touchDrag = null;
  const dialog = touchUI.dialog, exporting = mode === 'export', restoring = mode === 'restore';
  const title = BC.el('h2', { id: 'teDialogTitle', text: restoring ? '已删除的按键' : exporting ? '导出布局码' : '导入布局码' });
  const note = BC.el('p', { id: 'teDialogNote', role: 'status' });
  const close = BC.el('button', { type: 'button', text: exporting ? '完成' : '取消', onclick: () => dialog.close() });
  const actions = BC.el('div', { className: 'te-actions' }, [close]);
  dialog.replaceChildren(title, note);
  if (restoring) {
    note.textContent = '点按按键，恢复原来的位置和大小。';
    const list = BC.el('div', { className: 'te-restore' });
    for (const { id, label } of touchDeletedButtons()) {
      list.append(BC.el('button', { type: 'button', text: label, 'aria-label': '恢复' + label, onclick() {
        delete touchPrefs.controls[id].deleted;
        dialog.close();
        touchUpdateLayout();
        touchSelect(id);
      } }));
    }
    dialog.append(list, actions);
    dialog.showModal();
    return;
  }

  const field = BC.el('textarea', { id: 'teCode', name: 'layout', 'aria-label': '布局码',
    'aria-describedby': 'teDialogNote', autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off',
    spellcheck: 'false', placeholder: '在这里粘贴布局码' });
  field.readOnly = exporting;
  const apply = BC.el('button', { type: 'button', className: 'te-done', text: exporting ? '复制布局码' : '应用布局' });
  actions.append(apply);
  dialog.append(field, actions);
  if (exporting) {
    field.value = touchLayoutCode();
    note.textContent = '包含按键布局、触屏操作和全部灵敏度。';
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(field.value);
        note.textContent = '已复制。可在另一台设备的「调布局 → 导入」中粘贴。';
      } catch {
        if (!field.isConnected || !dialog.open) return;
        field.focus();
        field.select();
        note.textContent = '未能自动复制，请长按下方布局码，选择「全选 → 复制」。';
      }
    };
    apply.addEventListener('click', copy);
    dialog.showModal();
    copy();
    return;
  }
  note.textContent = '应用后会替换当前按键布局、触屏操作和全部灵敏度。';
  apply.addEventListener('click', () => {
    const layout = touchParseLayout(field.value);
    if (!layout) {
      field.setAttribute('aria-invalid', 'true');
      note.textContent = '布局码无效，请重新复制完整的 BC1- 布局码。';
      field.focus();
      field.select();
      return;
    }
    Object.assign(touchPrefs, layout.prefs);
    for (const [key, value] of Object.entries(layout.settings)) BC.settings.set(key, value);
    BC.emit('touchSensitivityChanged');
    dialog.close();
    touchUpdateLayout();
    toast('已导入布局、触屏操作和灵敏度');
  });
  dialog.showModal();
  field.focus();
}

function touchBuildEditor() {
  const panel = document.createElement('div');
  panel.id = 'touchEditor';
  const slider = (id, label, min, max, step, value, fmt) =>
    '<div class="te-row"><label for="' + id + '">' + label + '</label><input id="' + id + '" type="range" min="' + min +
    '" max="' + max + '" step="' + step + '" value="' + value + '"><output id="' + id + 'Out">' + fmt(value) + '</output></div>';
  const pct = (v) => Math.round(v * 100) + '%';
  panel.innerHTML =
    (window.BC_PURE_PVP ? '' : '<div class="te-sets"><button type="button" data-set="foot" class="on">步战</button><button type="button" data-set="build">建造</button><button type="button" data-set="dragon">骑龙</button></div>') +
    '<div class="te-current"><span class="te-picked" id="tePicked" role="status"></span>' +
    slider('teSize', '大小', 0.6, 1.6, 0.05, 1, pct) +
    '<button type="button" id="teDelete">删除</button></div>' +
    '<div class="te-more" id="teParams">' +
    TOUCH_SLIDERS.map(([key, id, label, min, max]) => slider(id, label, min, max, 0.05, touchPrefs[key], pct)).join('') +
    '<div class="te-row te-check"><label for="teLeft"></label><input id="teLeft" type="checkbox"></div>' +
    '<div class="te-row te-check"><label for="teHaptic">命中震动</label><input id="teHaptic" type="checkbox"></div>' +
    '</div>' +
    '<div class="te-actions"><button type="button" id="teMore" aria-expanded="false" aria-controls="teParams">参数</button>' +
    '<button type="button" id="teExport">导出</button><button type="button" id="teImport">导入</button>' +
    '<button type="button" id="teDeleted">已删除</button><button type="button" id="teReset">恢复默认</button>' +
    '<button type="button" class="te-done" id="teDone">完成</button></div>';
  touchUI.dialog = BC.el('dialog', { id: 'teDialog', 'aria-labelledby': 'teDialogTitle' });
  document.body.append(panel, touchUI.dialog);
  touchUI.editor = panel;
  const bind = (id, apply) => {
    const input = panel.querySelector('#' + id), out = panel.querySelector('#' + id + 'Out');
    input.addEventListener('input', () => { const v = Number(input.value); if (out) out.textContent = pct(v); apply(v); touchLayout(); touchSavePrefs(); });
  };
  bind('teSize', (v) => {
    if (!touchPicked) return;
    const c = touchPrefs.controls[touchPicked] = touchPrefs.controls[touchPicked] || {};
    c.scale = v;
  });
  for (const [key, id] of TOUCH_SLIDERS) {
    if (key === 'look' || key === 'aim') {
      const input = panel.querySelector('#' + id);
      input.addEventListener('input', () => touchSetSensitivity(key, input.valueAsNumber));
    } else bind(id, v => { touchPrefs[key] = v; });
  }
  panel.querySelector('#teLeft').addEventListener('change', (e) => { touchPrefs.leftFire = e.target.checked; touchSavePrefs(); });
  panel.querySelector('#teHaptic').addEventListener('change', (e) => { touchPrefs.haptics = e.target.checked; touchSavePrefs(); });
  panel.querySelector('#teDelete').addEventListener('click', () => {
    if (!touchPicked) return;
    (touchPrefs.controls[touchPicked] ??= {}).deleted = true;
    touchUpdateLayout();
  });
  panel.querySelector('#teDeleted').addEventListener('click', () => touchLayoutDialog('restore'));
  panel.querySelector('#teExport').addEventListener('click', () => touchLayoutDialog('export'));
  panel.querySelector('#teImport').addEventListener('click', () => touchLayoutDialog('import'));
  panel.querySelector('#teReset').addEventListener('click', () => { touchPrefs.controls = {}; touchUpdateLayout(); });
  panel.querySelector('#teDone').addEventListener('click', touchCloseEditor);
  panel.querySelector('#teMore').addEventListener('click', e => {
    e.currentTarget.setAttribute('aria-expanded', String(panel.classList.toggle('open')));
  });
  for (const b of panel.querySelectorAll('[data-set]')) b.addEventListener('click', () => touchEditSet(b.dataset.set));

  window.addEventListener('touchmove', (e) => {
    if (!touchDrag) return;
    const t = touchFind(e.changedTouches, touchDrag.id);
    if (!t) return;
    e.preventDefault();
    const c = touchPrefs.controls[touchDrag.control] = touchPrefs.controls[touchDrag.control] || {};
    c.fx = BC.clamp((t.clientX - touchDrag.ox) / gameViewport.width, 0, 1);
    c.fy = BC.clamp((t.clientY - gameViewport.top - touchDrag.oy) / gameViewport.height, 0, 1);
    touchLayout();
  }, { passive: false });
  const stop = (e) => { if (touchDrag && touchFind(e.changedTouches, touchDrag.id)) { touchDrag = null; touchSavePrefs(); } };
  window.addEventListener('touchend', stop);
  window.addEventListener('touchcancel', stop);
}

const TOUCH_EDIT_SETS = {
  foot: ['always', 'gun', 'onfoot', 'mount'],
  build: ['always', 'onfoot', 'building'],
  dragon: ['always', 'riding', 'mount']
};
const TOUCH_PURE_PVP_HIDE = new Set(['build', 'rotate', 'jetpack', 'ride', 'rise', 'dive']);
function touchEditSet(set) {
  touchUI.editSet = set;
  touchSelect(null);
  const panel = touchUI.editor, deleted = panel.querySelector('#teDeleted');
  const count = touchDeletedButtons().length;
  deleted.disabled = !count;
  deleted.textContent = count ? '已删除 ' + count : '已删除';
  for (const [key, id] of TOUCH_SLIDERS) {
    panel.querySelector('#' + id).value = touchPrefs[key];
    panel.querySelector('#' + id + 'Out').textContent = Math.round(touchPrefs[key] * 100) + '%';
  }
  const left = panel.querySelector('#teLeft');
  left.disabled = !!touchPrefs.controls.fireLeft?.deleted;
  left.checked = !left.disabled && touchPrefs.leftFire;
  left.labels[0].textContent = left.disabled ? '左开火已删除，可在「已删除」恢复' : '常驻左开火键（关闭时开镜或投掷才显示）';
  panel.querySelector('#teHaptic').checked = touchPrefs.haptics;
  for (const b of panel.querySelectorAll('[data-set]')) b.classList.toggle('on', b.dataset.set === set);
  touchRefreshButtons(true);
  for (const def of TOUCH_CONTROLS) {
    let show = TOUCH_EDIT_SETS[set].indexOf(def.when) >= 0;
    if(def.id==='morph'&&roleOf(player).id!=='mimic')show=false;
    if (def.id === 'boss' && !BC.api.boss?.ready) show = false;
    if (window.BC_PURE_PVP && TOUCH_PURE_PVP_HIDE.has(def.id)) show = false;
    if (set === 'build' && (def.id === 'swap' || def.id === 'fireLeft')) show = false;
    touchUI.buttons[def.id].classList.toggle('edit-show', show && !touchPrefs.controls[def.id]?.deleted);
  }
}

function touchSelect(id) {
  touchPicked = id;
  for (const key in touchUI.buttons) touchUI.buttons[key].classList.toggle('picked', key === id);
  const def = TOUCH_CONTROLS.find((d) => d.id === id);
  const saved = id && touchPrefs.controls[id];
  const picked = touchUI.editor.querySelector('#tePicked');
  picked.textContent = def ? def.label : '拖动调整位置，点选按键可缩放或删除。';
  picked.classList.toggle('selected', !!def);
  touchUI.editor.querySelector('#teDelete').hidden = !def;
  const size = touchUI.editor.querySelector('#teSize');
  size.disabled = !def;
  size.value = saved && Number.isFinite(saved.scale) ? saved.scale : 1;
  touchUI.editor.querySelector('#teSizeOut').textContent = Math.round(size.value * 100) + '%';
  size.closest('.te-row').style.display = def ? '' : 'none';
}

function touchPick(btn, t) {
  const id = btn.dataset.action;
  if (!btn.classList.contains('edit-show')) return;
  touchSelect(id);
  const rect = btn.getBoundingClientRect();
  touchDrag = { id: t.identifier, control: id, ox: t.clientX - (rect.left + rect.width / 2), oy: t.clientY - (rect.top + rect.height / 2) };
}

let touchEditorFromPause = false;
function touchOpenEditor() {
  if (!touchUI.root) return;
  touchReleaseAll();
  BC.api.voice?.reset();
  const menus = BC.api.menus;
  touchEditorFromPause = !!(menus && menus.state && menus.state.screen === 'pause');
  if (touchEditorFromPause && typeof menus.hide === 'function') menus.hide();
  touchState.editing = true;
  BC.api.voice?.refresh();
  document.body.classList.add('touch-editing');
  touchUI.editor.classList.remove('open');
  touchUI.editor.querySelector('#teMore').setAttribute('aria-expanded', 'false');
  touchEditSet('foot');
  touchLayout();
}

function touchCloseEditor() {
  if (touchUI.dialog.open) touchUI.dialog.close();
  touchState.editing = false;
  BC.api.voice?.refresh();
  touchDrag = null;
  document.body.classList.remove('touch-editing');
  touchSelect(null);
  touchSavePrefs();
  touchLayout();
  touchRefreshButtons(true);
  const menus = BC.api.menus;
  if (touchEditorFromPause && menus && typeof menus.showPause === 'function') menus.showPause();
  touchEditorFromPause = false;
}

touchState.enabled = touchDetected();
if (touchState.enabled) touchInstall();
document.addEventListener('click', (e) => {
  if (e.target && e.target.closest && e.target.closest('#pauseTouchLayout')) touchOpenEditor();
});

BC.api.touch = {
  get enabled() { return touchState.enabled; },
  get playing() { return touchState.playing; },
  get editing() { return touchState.editing; },
  prefs: touchPrefs,
  sensitivity: touchSensitivity,
  sensitivitySliders: TOUCH_SENSITIVITY,
  setSensitivity: touchSetSensitivity,
  start: touchStartPlay,
  pause: touchPause,
  action: touchAction,
  edit: touchOpenEditor,
  closeEditor: touchCloseEditor,
  layout: touchLayout
};
if (touchState.enabled) BC.emit('touchReady');
