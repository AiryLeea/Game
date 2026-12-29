import { tick, rustle, soundToggle } from "./audio.ts";
import { toggleFull } from "./viewport.js";
import { connect } from "./network.ts";
import { createTavern } from "./scene.js";
import { advice } from "./assistant.ts";

const $ = (id) => document.getElementById(id),
  modal = $("modal");
const root = document.documentElement;
let selected = [];
function popup(title, body, ...buttons) {
  modal.innerHTML = "<h2>" + title + "</h2>" + body;
  for (let [label, fn] of buttons) {
    let b = document.createElement("button");
    b.textContent = label;
    b.onclick = () => {
      modal.close();
      tick();
      fn?.();
    };
    modal.append(b);
  }
  if (!modal.open) modal.showModal();
}
modal.oncancel = (e) => e.preventDefault();
function rules() {
  popup(
    "玩法说明",
    "<article>每轮从 A、K、Q 中选一张目标牌。牌堆中每种各 6 张，另有 2 张万能王牌，每人发 5 张。<br><br>点「一键选牌」获取内置助手的建议，再点「查看分析」查看记牌和质疑依据。助手只看你的牌和公开记录。出牌或质疑由你确认。<br><br>选 1～3 张暗扣，声称都是目标牌。可以掺假，也可以全说真话。下家跟牌，或点「质疑」翻开上家的牌。只要有一张假牌，出牌者受罚，否则质疑者受罚。<br><br>出完牌暂时跳过。只剩一人有牌时必须质疑。每人有 6 格轮盘，随机一格会出局。受罚后若安全，下一次风险就会增加。重新发牌，最后留下的人获胜。每回合 60 秒，超时自动质疑，首家超时自动出一张。</article>",
    ["知道了"],
  );
}
const art = {
  A: '<path d="M50 7C45 28 7 39 7 65A22 22 0 0 0 46 79Q45 95 31 104H69Q55 95 54 79A22 22 0 0 0 93 65C93 39 55 28 50 7"/><path fill="#edce99" d="M50 33L61 60L50 76L39 60Z"/>',
  K: '<path d="M8 33L33 53L50 14L67 53L92 33L80 82H20Z M20 87H80V96H20Z"/><g fill="#c7913e"><circle cx="8" cy="28" r="6"/><circle cx="92" cy="28" r="6"/><circle cx="50" cy="10" r="7"/><path d="M50 44L60 62L50 76L40 62Z"/></g>',
  Q: '<path d="M50 103Q47 77 26 62C-9 39 22 4 50 36C78 4 109 39 74 62Q53 77 50 103Z"/><path fill="#c58a38" d="M30 4L43 13L50 1L57 13L70 4L64 22H36Z"/><path fill="#f4d9a1" d="M50 39L57 56L50 74L43 56Z"/>',
  "★": '<path d="M7 53Q5 3 41 38Q51 0 80 14L65 39Q98 18 94 58Q79 42 74 72H26Q21 38 7 53M27 77H73V86H27Z"/><g fill="#c48829"><circle cx="7" cy="59" r="6"/><circle cx="94" cy="63" r="6"/><circle cx="82" cy="11" r="6"/></g>',
};
function face(c, i = -1, d = 0) {
  let corner =
    "<em>" +
    c +
    "<small>" +
    { A: "♠", K: "♣", Q: "♥", "★": "王" }[c] +
    "</small></em>";
  return (
    '<button class="card ' +
    ("Q★".includes(c) ? "red " : "") +
    (i >= 0 && selected?.includes(i) ? "chosen" : "") +
    '" style="--r:' +
    d * 4 +
    "deg;--d:" +
    d * d * 4 +
    'px" ' +
    (i < 0 || !mine() || g.forced
      ? "disabled"
      : 'onclick="choose(' + i + ')"') +
    ">" +
    corner +
    '<svg viewBox="0 0 100 110" fill="currentColor">' +
    art[c] +
    "</svg>" +
    corner +
    "</button>"
  );
}
function choose(i) {
  if (connection.busy || !g || !mine() || g.forced || !g.ps[g.me].hand[i])
    return;
  recommendation = null;
  if (selected.includes(i)) selected = selected.filter((j) => i !== j);
  else if (selected.length < 3) selected.push(i);
  else return;
  tick(600);
  render();
}
function risk(p) {
  return (
    '<span class="risk">' +
    (p.dead
      ? "已出局"
      : Array.from(
          { length: 6 },
          (_, j) => '<i class="pip ' + (j < p.hits ? "used" : "") + '"></i>',
        ).join("") +
        " " +
        p.hits +
        "/6") +
    "</span>"
  );
}
let g = null,
  expires = 0,
  toastTimer,
  key =
    localStorage.tavKey ||
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("");
localStorage.tavKey = key;
const main = document.querySelector("main"),
  code = location.hash.slice(1);
function toast(t) {
  $("toast").textContent = t;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").textContent = ""), 3000);
}
function safariTab(ua, platform, touches, installed) {
  const ios =
    /iPhone|iPad|iPod/.test(ua) || (platform === "MacIntel" && touches > 1);
  return (
    ios &&
    !installed &&
    /Safari\//.test(ua) &&
    !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|MicroMessenger|GSA\//i.test(ua)
  );
}
function showInstallTip() {
  const installed =
    navigator.standalone === true ||
    matchMedia("(display-mode: standalone), (display-mode: fullscreen)")
      .matches;
  $("iosTip").hidden =
    !!g ||
    !safariTab(
      navigator.userAgent,
      navigator.platform,
      navigator.maxTouchPoints,
      installed,
    );
}
function installHelp() {
  popup(
    "添加到主屏幕",
    "<article>1. 在 Safari 工具栏轻点“分享”。如果没看到，先轻点“…”再选“分享”。<br><br>2. 向下滑动，选择“添加到主屏幕”。如果有“作为网页 App 打开”，请开启，然后轻点“添加”。<br><br>3. 从主屏幕打开“骗子酒馆”，游戏会自动进入横屏布局。需要竖屏时，轻点“退出横屏”。</article>",
    ["知道了"],
  );
}
window.addEventListener("pageshow", showInstallTip);
function home() {
  stopCut();
  connection.close();
  rendered = null;
  scenery.classList.remove("match");
  world3d?.enter(null, "hall", performance.now(), reduceMotion.matches);
  g = null;
  localStorage.removeItem("tavRoom");
  main.className = "";
  $("hall").hidden = false;
  modal.close();
  $("box").innerHTML =
    '<h1>骗子酒馆</h1><p>♠　联机版　♠</p><input id="nick" placeholder="输入你的昵称" maxlength="8"><button class="action" onclick="send(\'create\')">创建房间</button><div class="row"><input id="code" inputmode="numeric" maxlength="6" placeholder="六位房间码"><button class="action wine" onclick="send(\'join\')">加入</button></div><button class="link" onclick="rules()">玩法说明</button> · <button class="link sample" onclick="previewCut()">3D 动作预览</button> · 2～4 人';
  showInstallTip();
  $("nick").value = localStorage.tavNick || "";
  if (/^\d{6}$/.test(code)) $("code").value = code;
}
function copyRoom() {
  let url = location.href.split("#")[0] + "#" + g.id;
  if (navigator.clipboard)
    navigator.clipboard
      .writeText(url)
      .then(() => toast("邀请链接已复制"))
      .catch(() => prompt("复制邀请链接", url));
  else prompt("复制邀请链接", url);
}
function roomInfo() {
  popup(
    "房间 " + g.id,
    "<p>联机版<br>第 " +
      g.round +
      " 轮 · 60 秒限时<br>中途离开可用同一浏览器返回，超时自动行动。</p>",
    ["返回"],
    ["回首页", home],
  );
}
function logs() {
  popup(
    "牌局记录",
    "<article>" + g.log.slice(-20).reverse().join("<br>") + "</article>",
    ["返回"],
  );
}
function mine() {
  return g.phase === "play" && g.me === g.turn;
}
function clock() {
  if ($("clock"))
    $("clock").textContent =
      Math.max(0, Math.ceil((expires - Date.now()) / 1000)) + "s";
}
function render() {
  if (!g) return;
  stopCut();
  let lobby = g.phase === "lobby",
    me = g.ps[g.me];
  $("iosTip").hidden = true;
  $("hall").hidden = !lobby;
  main.className = lobby ? "" : "playing";
  if (lobby) {
    rendered = null;
    scenery.classList.remove("match");
    world3d?.enter(null, "hall", performance.now(), reduceMotion.matches);
    $("box").innerHTML =
      "<div>房 间 码</div><h2>" +
      g.id +
      "</h2><p>等待入座 · " +
      g.ps.length +
      ' / 4</p><div id="list">' +
      Array.from(
        { length: 4 },
        (_, j) =>
          '<div class="seat">' +
          (g.ps[j]
            ? g.ps[j].name + (j === 0 ? " ♛" : "") + (j === g.me ? " (我)" : "")
            : "空位") +
          "</div>",
      ).join("") +
      '</div><button class="action" onclick="send(\'start\')" ' +
      (g.me || g.ps.length < 2 ? "disabled" : "") +
      ">" +
      (g.me ? "等待房主开局" : g.ps.length < 2 ? "等待同学加入" : "开始游戏") +
      '</button><button class="link" onclick="copyRoom()">复制邀请链接</button><button class="link" onclick="send(\'leave\')">退出房间</button>';
    return;
  }
  $("round").textContent = "第 " + g.round + " 轮";
  $("rank").textContent = g.target;
  document.querySelector(".target b").textContent =
    "第 " + g.round + " 轮 · 目标";
  $("seats").innerHTML = g.ps
    .map((p, i) => {
      if (i === g.me) return "";
      let j = (i - g.me + g.ps.length) % g.ps.length;
      if (g.ps.length === 2) j = 2;
      if (g.ps.length === 3 && j === 2) j = 3;
      return (
        '<div class="person p' +
        j +
        (p.dead ? " out" : i === g.turn ? " active" : "") +
        '"><div><b>' +
        p.name +
        '</b><span class="num">' +
        p.count +
        " 张</span></div>" +
        risk(p) +
        "</div>"
      );
    })
    .join("");
  $("mine").classList.toggle("lost", !!me.dead);
  $("mine").innerHTML = "<b>" + me.name + "</b>" + risk(me);
  const hand = $("hand");
  if (rendered !== g) {
    hand.innerHTML = me.dead
      ? '<div class="watch">已出局 · 观战中</div>'
      : me.hand.map((c, i) => face(c, i, i - (me.count - 1) / 2)).join("");
  } else if (!me.dead)
    Array.from(hand.children).forEach((c, i) => {
      if (selected.includes(i)) c.classList.remove("dealt");
      c.classList.toggle("chosen", selected.includes(i));
    });
  $("assist").textContent =
    recommendation?.turn === g ? "查看分析" : "一键选牌";
  $("assist").disabled = !mine();
  $("call").classList.remove("suggest");
  world3d?.choose(selected.length);
  if (rendered !== g) {
    rendered = g;
    let j = seat(g.last?.i ?? g.me);
    $("pile").innerHTML = Array.from(
      { length: g.last?.n || 0 },
      (_, i) =>
        '<span class="back" style="--angle:' +
        (i * 9 - 6) +
        "deg;--lag:" +
        i * 0.065 +
        "s;--dx:" +
        [0, -340, 0, 340][j] +
        "px;--dy:" +
        [218, -62, -174, -62][j] +
        'px">♠</span>',
    ).join("");
    animateTurn();
  }
  $("message").innerHTML =
    (g.last
      ? g.ps[g.last.i].name + " 报 " + g.last.n + " 张 " + g.target + " · "
      : "") +
    (mine()
      ? g.forced
        ? "必须质疑"
        : "轮到你"
      : g.ps[g.turn].name + " 行动") +
    '　<span id="clock"></span>';
  clock();
  $("tip").textContent =
    "房间 " +
    g.id +
    "　·　" +
    (mine() ? "选 1～3 张牌出牌，或质疑上家" : "等待玩家行动");
  $("play").innerHTML = "出牌 <small>" + selected.length + "/3</small>";
  $("play").disabled = !mine() || !selected.length || g.forced;
  $("call").disabled = !mine() || !g.last;
  if (g.phase === "show" || g.phase === "end") {
    cutscene(g);
  }
}

const connection = connect(
  (data) => {
    if (data.error) {
      if (/过期|离开/.test(data.error)) home();
      toast(data.error);
      return;
    }
    if (data.left) {
      home();
      return;
    }
    localStorage.tavRoom = data.id;
    expires = Date.now() + data.remain;
    if (!g || g.id !== data.id || data.v !== g.v) {
      modal.close();
      g = data;
      selected = [];
      render();
      if (mine()) tick(750);
    }
  },
  (retry) => toast(retry ? "网络暂时中断，正在重连" : "连接失败，请重试"),
);
function send(op, id) {
  const name = $("nick")?.value.trim();
  if (op !== "poll") tick();
  if (name) localStorage.tavNick = name;
  connection.send({
    key,
    op,
    id: id || g?.id || $("code")?.value.trim(),
    name,
    v: g?.v,
    ids: [...(selected || [])].sort((a, b) => a - b),
  });
}
const scenery = $("scenery"),
  reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
let rendered = null,
  world3d;
try {
  world3d = createTavern(scenery);
} catch (error) {
  console.error(error);
  scenery.classList.add("unavailable");
  const tip = document.createElement("div");
  tip.textContent = "未能启动 WebGL · 已切换到简洁牌桌";
  scenery.append(tip);
}

// Drag the uncovered table to shift the viewpoint without moving the HUD.
let dragging;
document.addEventListener("pointerdown", (e) => {
  if (g?.phase === "play" && !e.target.closest("button,dialog,input"))
    dragging = [e.clientX, e.clientY];
});
document.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  const side = root.classList.contains("side"),
    x = (e.clientX - dragging[0]) / 160,
    y = (e.clientY - dragging[1]) / 160;
  const limit = (v) => Math.max(-1, Math.min(1, v));
  world3d?.look(limit(side ? y : x), limit(side ? -x : y));
});
for (const ev of ["pointerup", "pointercancel", "blur"])
  window.addEventListener(ev, () => {
    dragging = null;
    world3d?.look(0, 0);
  });
function seat(i) {
  let n = g.ps.length,
    j = (i - g.me + n) % n;
  return j === 0 ? 0 : n === 2 ? 2 : n === 3 && j === 2 ? 3 : j;
}
function animateTurn() {
  scenery.classList.add("match");
  if (g.phase !== "play") return;
  world3d?.enter(g, "play", performance.now(), reduceMotion.matches);
  const hand = $("hand"),
    pile = $("pile"),
    src = seat(g.last?.i ?? g.me),
    first = !g.last;
  for (let [id, cl, enable] of [
    ["message", "notice", true],
    ["rank", "new", first],
    ["pile", "drop", !first],
  ]) {
    const node = $(id);
    node.classList.remove(cl);
    void node.offsetWidth;
    if (enable) node.classList.add(cl);
  }
  if (first) {
    document
      .querySelectorAll(".person")
      .forEach((node) => node.classList.add("taking"));
    Array.from(hand.children).forEach((card, i) => {
      if (!card.classList.contains("card")) return;
      card.style.setProperty("--deal-x", 100 - i * 104 + "px");
      card.style.setProperty("--lag", i * 0.09 + "s");
      rustle(i * 0.09);
      if (reduceMotion.matches) return;
      card.classList.add("dealt");
      const ready = () => card.classList.remove("dealt");
      card.addEventListener("animationend", (e) => {
        if (e.animationName === "distribute") ready();
      });
      setTimeout(ready, 1050);
    });
  } else {
    const compact = root.classList.contains("upright");
    Array.from(pile.children).forEach((card, k) => {
      const delay = (src ? 0.36 : 0) + k * 0.066;
      card.style.setProperty("--lag", delay + "s");
      if (compact)
        card.style.setProperty("--dx", [0, -158, 0, 158][src] + "px");
      rustle(delay, 0.2, 1850);
      rustle(delay + 0.45, 0.17, 315);
    });
    pile.style.setProperty("--impact", src ? ".8s" : ".44s");
  }
}
// Initial 5-card draw distribution, conditioned on the player's own deal.
// Earlier claims and challenge outcomes are evidence, not confirmed cards.
let recommendation = null;
function suggest() {
  if (!mine() || connection.busy) return;
  if (recommendation?.turn === g) {
    const { title, why, details } = recommendation;
    popup(
      title,
      '<article class="analysis"><b>' +
        why +
        "</b><br>" +
        details.join("<br>") +
        "</article>",
      ["返回牌桌"],
    );
    return;
  }
  const answer = advice(g);
  recommendation = { turn: g, ...answer };
  selected = answer.ids;
  render();
  $("call").classList.toggle("suggest", !selected.length);
  toast(
    selected.length
      ? "已选 " + selected.length + " 张 · " + answer.why
      : "建议质疑 · " + answer.why,
  );
  rustle(0);
}
/* The server has already resolved the call. Only render the public result here. */
let stopCut = () => {};
function previewCut(index = 0) {
  // These examples feed the same scene and pose controller used by live rooms.
  const names = ["赤狐", "红熊猫", "岩牛", "夜猫"];
  const i = (index >> 1) % 4,
    dead = index % 2 === 0,
    next = (i + 1) % 4;
  const caller = dead ? next : i,
    who = dead ? i : (i + 3) % 4,
    cards = dead ? ["K", "Q", "★"] : ["K", "★"];
  const sample = {
    phase: "show",
    me: (i + 2) % 4,
    turn: next,
    ps: names.map((name, n) => ({
      name,
      hits: 3,
      count: n === who ? 5 - cards.length : 5,
      dead: dead && n === i,
    })),
    target: "K",
    penalty: { i, dead, caller },
    last: { cards, n: cards.length, i: who },
  };
  tick();
  cutscene(sample, index);
}
function cutscene(state, demo = -1, repeat = false) {
  stopCut();
  const preview = demo >= 0,
    end = !preview && state.phase === "end";
  const { dead, i } = state.penalty,
    p = state.ps[i],
    who = state.last.i,
    caller = state.penalty.caller ?? (who === i ? state.turn : i);
  const cards = state.last.cards,
    fake = cards.some((c) => c !== state.target && c !== "★");
  const label = state.ps[who].name,
    accuser = state.ps[caller]?.name || "对手";
  const layer = document.createElement("section"),
    timers = [];
  layer.id = "cut";
  layer.setAttribute("role", "dialog");
  layer.setAttribute("aria-label", "质疑判定");
  document.body.append(layer);
  main.inert = true;
  $("hall").inert = true;
  root.classList.add("cinematic");
  stopCut = () => {
    timers.forEach(clearTimeout);
    layer.remove();
    root.classList.remove("cinematic");
    main.inert = false;
    $("hall").inert = false;
    stopCut = () => {};
    if (preview)
      world3d?.enter(null, "hall", performance.now(), reduceMotion.matches);
  };
  const stop = stopCut;
  function el(cl, text = "", parent = layer, tag = "div") {
    const obj = document.createElement(tag);
    obj.className = cl;
    obj.textContent = text;
    parent.append(obj);
    return obj;
  }
  const button = (parent, title, fn, cl = "") => {
    el(cl, title, parent, "button").onclick = fn;
  };
  if (preview) button(layer, "退出预览", stop, "quit");
  const description = el("subtitle");
  const result = () => {
    description.remove();
    const panel = el("conclusion");
    panel.setAttribute("aria-live", "polite");
    el("rule", p.name + " · 第 " + p.hits + " 次", panel);
    el("stamp", dead ? "出局" : "空响 · 安全", panel);
    el(
      "summary",
      label +
        "　" +
        cards.join("　") +
        "　·　" +
        (fake ? "抓到假牌" : "全是真牌") +
        "（目标 " +
        state.target +
        "）",
      panel,
    );
    if (end) el("champ", "♛　" + state.ps[state.turn].name + " 获胜", panel);
    const bar = el("btns", "", panel);
    if (preview) {
      button(bar, dead ? "看空响" : "下个角色", () =>
        previewCut((demo + 1) % 8),
      );
      button(bar, "再看一次", () => previewCut(demo));
    } else if (end) {
      if (!state.me) button(bar, "再来一局", () => send("start"));
      else el("summary", "等待房主再开一局", panel);
      button(bar, "回看判定", () => cutscene(state, -1, true));
      button(bar, "退出房间", () => send("leave"));
    } else el("summary", "下一轮即将发牌", panel);
  };
  if (dead) layer.classList.add("dead");
  const skip =
    (reduceMotion.matches && !preview && !repeat) ||
    document.hidden ||
    !world3d;
  const elapsed = skip
    ? 6000
    : preview || repeat
      ? 0
      : Math.max(0, Math.min(6000, 6500 - state.remain - 350));
  const prelude = preview ? 2600 : 0;
  const start = performance.now() - elapsed + prelude;
  const judging = { ...state, penalty: { ...state.penalty, caller } };
  if (preview && world3d && !skip) {
    const open = {
      ...state,
      phase: "play",
      turn: who,
      last: null,
      penalty: null,
      ps: state.ps.map((seat) => ({ ...seat, dead: false, count: 5 })),
    };
    description.textContent = "发牌　·　目标 " + state.target;
    world3d.enter(open, "demo", start - prelude);
    for (let k = 0; k < 5; k++) rustle(0.172 * k, 0.13, 2100);
    timers.push(
      setTimeout(() => {
        const play = {
          ...open,
          turn: caller,
          last: { i: who, n: cards.length, cards: null },
          ps: open.ps.map((seat, k) => ({
            ...seat,
            count: k === who ? 5 - cards.length : 5,
          })),
        };
        description.textContent = label + " 出了 " + cards.length + " 张牌";
        world3d.enter(play, "demo", start - 1430);
        rustle(0.25, 0.26, 1900);
        rustle(0.82, 0.22, 320);
      }, 1170),
    );
    timers.push(
      setTimeout(() => world3d.enter(judging, "judge", start), prelude),
    );
  } else world3d?.enter(judging, "judge", start, skip);
  const resultAt = dead ? 5630 : 5130;
  if (elapsed >= resultAt) {
    result();
    return;
  }
  function at(ms, fn, audioOnly = false) {
    if (ms < elapsed) {
      if (!audioOnly) fn();
      return;
    }
    timers.push(
      setTimeout(
        () => {
          if (layer.isConnected) fn();
        },
        Math.max(0, ms + start - performance.now()),
      ),
    );
  }
  at(0, () => (description.textContent = accuser + " 质疑 " + label));
  at(
    0,
    () => {
      rustle(0, 0.3, 370);
      tick(145);
    },
    true,
  );
  at(
    770,
    () =>
      (description.textContent =
        label + " 报 " + cards.length + " 张 " + state.target),
  );
  at(835, () => cards.forEach((c, k) => rustle(0.084 * k, 0.16, 2100)), true);
  at(
    1320,
    () =>
      (description.textContent =
        cards.join("　") + "　·　" + (fake ? "抓到假牌" : "全是真牌")),
  );
  at(1350, () => tick(fake ? 176 : 534), true);
  at(
    2040,
    () => (description.textContent = p.name + "　·　第 " + p.hits + " 次 / 6"),
  );
  for (let k = 0; k < 14; k++)
    at(
      2080 + 21 * k + 3.4 * k * k,
      () => {
        rustle(0, 0.06, 1850 + k * 66);
        tick(330 + k * 14);
      },
      true,
    );
  at(
    3370,
    () => {
      rustle(0, 0.15, 950);
      tick(270);
    },
    true,
  );
  at(
    3840,
    () => {
      if (dead) {
        layer.classList.add("impact");
        rustle(0, 0.5, 155);
        rustle(0, 0.22, 1230);
        rustle(0.05, 0.42, 320);
        tick(92);
      } else {
        rustle(0, 0.14, 1390);
        tick(450);
        rustle(0.09, 0.12, 730);
      }
    },
    true,
  );
  if (dead) {
    at(3870, () => (description.textContent = ""));
    if (p.count) at(4375, () => rustle(0, 0.24, 2100), true);
    at(
      4390,
      () => {
        rustle(0, 0.18, 510);
        tick(179);
      },
      true,
    );
    at(
      4880,
      () => {
        rustle(0, 0.35, 175);
        tick(98);
      },
      true,
    );
  } else {
    at(3990, () => (description.textContent = p.name + "　空响 · 安全"));
    at(
      4640,
      () => {
        rustle(0, 0.28, 540);
        tick(330);
      },
      true,
    );
  }
  at(resultAt, () => {
    result();
    if (end) tick(683);
  });
}
reduceMotion.addEventListener?.("change", () => {
  if (!$("cut"))
    world3d?.enter(
      g?.phase === "play" ? g : null,
      g?.phase === "play" ? "play" : "hall",
      performance.now(),
      reduceMotion.matches,
    );
});
let prev = localStorage.tavRoom;
home();
if (prev && (!code || prev === code)) {
  localStorage.tavRoom = prev;
  send("poll", prev);
}

setInterval(clock, 250);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && g) send("poll");
});
Object.assign(window, {
  toggleFull,
  soundToggle,
  rules,
  roomInfo,
  send,
  suggest,
  logs,
  installHelp,
  choose,
  previewCut,
  copyRoom,
});
