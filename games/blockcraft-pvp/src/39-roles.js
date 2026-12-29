/* Shared by the menu, the local simulation, authoritative seats and bots. */
'use strict';
const ROLE_GROUPS = [
  { id:'balanced', name:'均衡', color:'#dce7f4', keys:['cj','leon','seif','meedo'],
    hp:150, heal:14, speed:1, reload:1, slide:7.5, gap:.6, down:.3, up:.4, brief:'各项能力均衡' },
  { id:'heavy', name:'重装', color:'#ffc175', keys:['kratos','ashen','undead','tarnished'],
    hp:200, heal:24, speed:.8, reload:1, slide:5, gap:1, down:.6, up:.8, brief:'回血快 · 移动慢 · 跳得低' },
  { id:'fast', name:'疾速', color:'#79eabd', keys:['wolf','mario','mj','kestrel'],
    hp:110, heal:12, speed:1.25, reload:.85, slide:9, gap:.4, down:.2, up:.25, brief:'移动快 · 换弹快 · 回血慢' },
  { id:'mimic', name:'拟态', color:'#d1acff', keys:['steve','hokage','mko','oren'],
    hp:120, heal:14, speed:1, reload:1, slide:7.5, gap:.6, down:.3, up:.4, brief:'隐身滑翔 · 变成方块' }
];
const ROLE_BY_KEY = new Map(ROLE_GROUPS.flatMap(g=>g.keys.map(key=>[key,g])));
function roleOf(actor) {
  return ROLE_BY_KEY.get(typeof actor==='string'?actor:actor?.character) || ROLE_GROUPS[0];
}
if (typeof module==='object' && module.exports) module.exports={roleOf, ROLE_BY_KEY};
