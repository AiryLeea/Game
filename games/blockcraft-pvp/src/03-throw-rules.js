/* Third-slot rules. These items never enter the gun index or movement packets. */
'use strict';
const BC_THROW = (() => {
  const cooldown = 15000;
  // One 3x3 surface layer plus a separate allowance for loose cover.
  const terrain = Object.freeze({ halfWidth:1, radius:2, coverLimit:5 });
  const items = Object.freeze({
    // v96 buff: full 280 inside 1 block, 229 at 2 blocks, 178 at 3, gone at 6.5.
    frag:  { name: '破片手雷', short: '破片', color: 0xedaa47, radius: 6.5, core: 1, duration: 320, power: 280 },
    flash: { name: '闪光弹', short: '闪光', color: 0xfff3c5, radius: 12, duration: 2200, power: 0 },
    smoke: { name: '烟雾弹', short: '烟雾', color: 0xa4b9c6, radius: 4.2, duration: 8000, power: 0 },
    fire:  { name: '燃烧瓶', short: '燃烧', color: 0xff6533, radius: 4, duration: 7000, tick: 500, power: 20 }
  });
  const valid = id => typeof id === 'string' && Object.hasOwn(items, id);
  const validPair = pair => Array.isArray(pair) && pair.length === 2 && pair[0] !== pair[1] && pair.every(valid);
  const enabled = mode => ['tdm', 'ffa', 'lockdown', 'moon'].includes(mode);
  const origin = (p, height) => [p.x, p.y + Math.min(1.48, height - 0.2), p.z];

  // A charge belongs to one life and one of the two distinct picks. Changing
  // a preference in a menu cannot replenish either charge mid-life.
  function accept(r, mode, cmd, now) {
    if (!enabled(mode) || r.hp <= 0 || r.queued || r.life !== cmd.life || !validPair(cmd.pair) ||
        !cmd.pair.includes(cmd.kind) || !Number.isSafeInteger(cmd.seq)) return false;
    if (!r.pouch || r.pouch.life !== r.life) {
      r.pouch = { life:r.life, pair:cmd.pair.slice(), ready:[0, 0], press:null };
    }
    const kit = r.pouch, slot = kit.pair.indexOf(cmd.kind);
    if (slot < 0 || kit.ready[slot] > now || kit.pair.some((v,i) => cmd.pair[i] !== v)) return false;
    if (cmd.t === 'throwPrep') {
      kit.press = { kind:cmd.kind, at:now };
      return true;
    }
    if (cmd.t !== 'throwCast' || kit.press?.kind !== cmd.kind ||
        !Number.isFinite(cmd.yaw) || !Number.isFinite(cmd.pitch) || Math.abs(cmd.pitch) > Math.PI / 2) return false;
    const held = Math.max(0, Math.min(1800, now - kit.press.at));
    kit.press = null;
    kit.ready[slot] = now + cooldown;
    r.shieldUntil = 0;
    return { t:'throwStart', uid:`${r.id}:${r.life}:${cmd.seq}`, owner:r.id, life:r.life,
      kind:cmd.kind, pair:kit.pair.slice(), held, yaw:cmd.yaw, pitch:cmd.pitch,
      origin:origin(r, r.bodyHeight || r.height || 1.8) };
  }
  function snapshot(r, now) {
    const k = r.pouch;
    return k?.life === r.life ? { pair:k.pair, wait:k.ready.map(t => Math.max(0, t - now)) } : null;
  }
  function restore(r, data, now) {
    if (!validPair(data?.pair) || !Array.isArray(data.wait) || data.wait.length !== 2 ||
        !data.wait.every(v => Number.isFinite(v) && v >= 0 && v <= cooldown)) return;
    r.pouch = { life:r.life, pair:data.pair.slice(), ready:data.wait.map(t => now + t), press:null };
  }

  // Fixed game ticks make the guide and the flight use exactly the same
  // voxel contacts, regardless of the display refresh rate.
  function path(event, mode, solid, trace) {
    const dt = 0.025, {kind, yaw, pitch} = event;
    const ticks = kind === 'frag' ? Math.ceil((2200 - event.held) / 25) : 120;
    const p = event.origin.slice(), dir = Math.cos(pitch) * 19;
    const v = [-Math.sin(yaw)*dir, 5 + Math.sin(pitch)*19, -Math.cos(yaw)*dir];
    const points = [p.slice()];
    if (trace) trace.firstContact = ticks;
    let i = 0;
    for (; i < ticks; i++) {
      v[1] -= (mode === 'moon' ? 13.5 : 30) * dt;
      let floor = false, hit = false;
      for (const axis of [1, 0, 2]) {
        const old = p[axis];
        p[axis] += v[axis] * dt;
        if (!solid(p[0], p[1], p[2])) continue;
        p[axis] = old;
        if (axis === 1 && v[axis] < 0) floor = true;
        v[axis] *= -0.40;
        hit = true;
      }
      if (floor) { v[0] *= 0.58; v[2] *= 0.58; }
      points.push(p.slice());
      if (hit && trace) { trace.firstContact = i + 1; trace = null; }
      if ((kind === 'fire' && hit) || (kind !== 'frag' && floor)) break;
    }
    return points;
  }

  // Distance to the body, including its feet. A fixed torso-height offset
  // penalises a perfectly placed ground grenade and misses prone characters.
  const sampleHeights = [0.1, 0.5, 0.9];
  function blastDamage(spec, power, pos, target, height, clear, half=.3, origin=pos, sample, trace) {
    const {x,y,z}=target, {radius,core=0}=spec;
    const d=Math.hypot(Math.max(0,Math.abs(x-pos[0])-half),Math.max(0,y-pos[1],pos[1]-y-height),
      Math.max(0,Math.abs(z-pos[2])-half));
    if(d>=radius)return 0;
    const falloff=1-Math.max(0,d-core)/(radius-core);
    // A replay can use the recorded exposure when the original wall is gone.
    if(Number.isInteger(clear))return Math.round(power*falloff*clear/sampleHeights.length);
    // The floor or ledge under the victim's feet is not cover from a blast
    // landing there: cells entirely below the feet count as air, so a rocket
    // or grenade at the base of a step still hurts the person standing on it.
    const base=typeof sample==='function'?sample:typeof getBlock==='function'?getBlock:null;
    const foot=y+0.001;
    const floorSafe=base?(sx,sy,sz)=>sy+1<=foot?0:base(sx,sy,sz):sample;
    let visible = 0;
    for(const h of sampleHeights)if(clear(origin,x,y+height*h,z,floorSafe))visible++;
    if(trace)trace.visible=visible;
    return Math.round(power*falloff*visible/sampleHeights.length);
  }
  function fragDamage(pos, target, height, clear, form=target.form,trace) {
    return blastDamage(items.frag,items.frag.power,pos,target,form===1?1:height,clear,form===1 ? .5 : .3,pos,undefined,trace);
  }

  function obscures(pos, x, y, z, bx, by, bz) {
    const dx=bx-x, dy=by-y, dz=bz-z, px=pos[0]-x, py=pos[1]+1.25-y, pz=pos[2]-z;
    const t = Math.max(0, Math.min(1, (px*dx + py*dy + pz*dz) / (dx*dx + dy*dy + dz*dz || 1)));
    return (px-t*dx)**2 + (py-t*dy)**2 + (pz-t*dz)**2 < items.smoke.radius**2;
  }
  return { items, enabled, valid, validPair, origin, accept, snapshot, restore, path, blastDamage, fragDamage, obscures, cooldown, terrain };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = BC_THROW;
