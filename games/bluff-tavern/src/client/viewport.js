const $ = (id) => document.getElementById(id);
const root = document.documentElement,
  board = document.querySelector("main"),
  vv = window.visualViewport;
function appleHomeScreen(nav, displayStandalone) {
  return (
    nav.standalone === true ||
    (displayStandalone &&
      (/iPhone|iPad|iPod/.test(nav.userAgent) ||
        (nav.platform === "MacIntel" && nav.maxTouchPoints > 1)))
  );
}
const fromHome = appleHomeScreen(
  navigator,
  matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches,
);
let wide = fromHome,
  nativeActive = false,
  revision = 0;
const nativeFull = () =>
  document.fullscreenElement || document.webkitFullscreenElement;
function fit() {
  const pad = getComputedStyle($("safe")),
    l = parseFloat(pad.paddingLeft),
    r = parseFloat(pad.paddingRight),
    t = parseFloat(pad.paddingTop),
    b = parseFloat(pad.paddingBottom);
  const width = root.clientWidth,
    layoutHeight = root.clientHeight;
  const visual = vv && Math.abs(vv.scale - 1) < 0.01 && vv.height > 0;
  const height = visual ? Math.min(layoutHeight, vv.height) : layoutHeight;
  const availableHeight = document.activeElement?.matches?.("input")
    ? layoutHeight
    : height;
  const W = Math.max(1, width - l - r),
    H = Math.max(1, availableHeight - t - b),
    side = wide && H > W;
  const w = side ? H : W,
    h = side ? W : H,
    portrait = !wide && matchMedia("(orientation:portrait)").matches;
  root.classList.toggle("side", side);
  root.classList.toggle("horizontal", !portrait);
  root.classList.toggle("upright", portrait);
  root.classList.toggle("compact", !portrait && h <= 540);
  root.classList.toggle("short", h <= 430);
  const background = $("scenery"),
    fullW = side ? layoutHeight : width,
    fullH = side ? width : layoutHeight;
  const cover = portrait
    ? Math.max(fullW / 728, fullH / 824)
    : Math.max(fullW / 1148, fullH / 700);
  background.style.cssText =
    "width:" +
    fullW +
    "px;height:" +
    fullH +
    "px;--screenH:" +
    fullH +
    "px;--cover:" +
    cover;
  const scale = portrait ? 1 : Math.min(w / 1152, h / 704);
  const bw = portrait ? w : w / scale,
    bh = portrait ? h / scale : 704;
  board.style.cssText =
    "--s:" +
    scale +
    ";width:" +
    bw +
    "px;height:" +
    bh +
    "px;left:" +
    (l + W / 2) +
    "px;top:" +
    (t + H / 2) +
    "px;--art:" +
    (portrait ? Math.max(0.78, bh / 1000) : bw / 1152) +
    ";--hands:" +
    Math.min(0.69, Math.max(0.51, (bh * 0.37 - 94) / 194)) +
    ";--tap:" +
    Math.max(1, Math.min(1.5, 0.68 / scale));
  if (!portrait)
    board.style.setProperty("--scene-top", 64 - (75 * bw) / 1152 + "px");
  if (portrait) {
    const buttons = Math.max(44, Math.min(56, h * 0.068));
    const hand = Math.min(1, w / 487, Math.max(0.43, (h - 360) / 260));
    const gap = Math.max(8, Math.min(30, (h - 480) * 0.065));
    const handTop = h - 50 - buttons - gap - 185 * hand;
    const table = handTop - 82 - 43 * hand - gap;
    const art = Math.max(0.52, w / 730, table / 421);
    const pile = Math.min(0.84, Math.max(0.48, (table * 0.61 - 92) / 86));
    const overlap = Math.min(-2, ((w * 0.85) / hand - 550) / 10);
    for (let [k, v] of Object.entries({
      "--button-height": buttons + "px",
      "--hands": hand,
      "--hand-top": handTop + "px",
      "--table": table + "px",
      "--art": art,
      "--art-top": 45 - 65 * art + "px",
      "--pile": pile,
      "--overlap": overlap + "px",
    }))
      board.style.setProperty(k, v);
  }
  background.tableView = {
    top: (side ? r : t) + (portrait ? 0 : (h - 704 * scale) / 2),
    height: portrait ? h : 704 * scale,
  };
  background.refreshTable?.();
  const hall = $("hall"),
    y = visual ? Math.max(0, Math.min(vv.offsetTop, layoutHeight - height)) : 0;
  if (side) {
    const available = Math.max(1, height - t - b);
    hall.style.cssText =
      "width:" +
      available +
      "px;height:" +
      h +
      "px;top:" +
      (y + t + available / 2) +
      "px;left:" +
      (l + W / 2) +
      "px";
  } else {
    hall.style.cssText =
      "width:" + width + "px;height:" + height + "px;top:" + y + "px";
    if (
      hall.contains(document.activeElement) &&
      document.activeElement.tagName === "INPUT"
    ) {
      const a = document.activeElement.getBoundingClientRect();
      if (a.bottom > y + height - 12 || a.top < y + 8)
        hall.scrollTop += a.top - y - height * 0.35;
    }
  }
  const full = nativeFull();
  document.querySelectorAll(".fs").forEach((el) => {
    el.textContent =
      (el.classList.contains("launch") ? "⛶　" : "") +
      (full ? "退出全屏" : wide ? "退出横屏" : fromHome ? "横屏" : "全屏");
    el.setAttribute("aria-pressed", String(wide));
  });
}
function resetOrientation() {
  revision++;
  wide = false;
  nativeActive = false;
  try {
    screen.orientation?.unlock?.();
  } catch {}
  fit();
}
export async function toggleFull() {
  if (wide || nativeFull()) {
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    resetOrientation();
    if (nativeFull() && exit)
      try {
        await exit.call(document);
      } catch {}
    fit();
    return;
  }
  const token = ++revision;
  wide = true;
  try {
    if (fromHome) {
      fit();
    } else if (root.requestFullscreen) await root.requestFullscreen();
    else if (root.webkitRequestFullscreen) await root.webkitRequestFullscreen();
  } catch {}
  if (token !== revision) return;
  nativeActive = !!nativeFull();
  fit();
  await lockWide();
}
async function lockWide() {
  if (!wide) return;
  try {
    await screen.orientation?.lock?.("landscape");
    if (!wide) screen.orientation?.unlock?.();
  } catch {}
  fit();
}
let reflow;
function settle() {
  fit();
  requestAnimationFrame(fit);
  clearTimeout(reflow);
  reflow = setTimeout(fit, 300);
}
for (const ev of ["resize", "orientationchange", "pageshow"])
  window.addEventListener(ev, settle);
if (typeof ResizeObserver !== "undefined")
  new ResizeObserver(fit).observe(root);
for (const ev of ["fullscreenchange", "webkitfullscreenchange"])
  document.addEventListener(ev, () => {
    if (nativeFull()) {
      nativeActive = true;
      wide = true;
    } else if (nativeActive) resetOrientation();
    requestAnimationFrame(fit);
  });
for (const ev of ["focusin", "focusout"])
  document.addEventListener(ev, () => requestAnimationFrame(fit));
screen.orientation?.addEventListener?.("change", fit);
vv?.addEventListener("resize", fit);
vv?.addEventListener("scroll", fit);
fit();
if (fromHome) {
  lockWide();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      settle();
      if (wide) lockWide();
    }
  });
}
