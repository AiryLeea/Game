/* Blockcraft Battle Ground — bots for offline play and host-authoritative online rooms.
   95-bots.js (after 90-net.js and 60-combat.js)

   Offline: bots live directly in net.players via handleNet() packets.
   Online WebRTC rooms (net.mode === 'mqtt'): the agreed room host fills empty slots up
   to config.roomTarget (default 6, up to 32 including humans) across every mode by registering
   bots in net.authPlayers and rebroadcasting them through the standard authority lane.
   Late-joining humans enter net.joinQueue whenever an online room is already at capacity
   with at least one bot present; as soon as any bot dies, that bot is retired instead of
   respawning and the front queued player inherits its slot immediately. */
'use strict';

(function () {
  const SKILLS = {
    easy:   { reaction: 720, turn: 2.8, error: 1.74, speed: 4.5, sight: 55, maxRps: 3.4, burstPause: 0.48, huntMs: 4000, think: 200, decision: 0.40 },
    normal: { reaction: 480, turn: 4.2, error: 1.34, speed: 5.2, sight: 72, maxRps: 4.6, burstPause: 0.36, huntMs: 5500, think: 150, decision: 0.68 },
    hard:   { reaction: 280, turn: 5.6, error: 1.00, speed: 5.9, sight: 95, maxRps: 6.2, burstPause: 0.22, huntMs: 7500, think: 110, decision: 0.9 }
  };
  const POSE_MS = 50, ONLINE_POSE_MS = 66, GRAVITY = 24, MAX_BOTS = 31;
  const STYLES = [
    { name: 'push', range: 0.8, retreat: 0.25, side: 4, run: 0.85, pair: ['frag','flash'] },
    { name: 'guard', range: 1.16, retreat: 0.5, side: 6, run: 0.38, pair: ['smoke','fire'] },
    { name: 'roam', range: 1, retreat: 0.36, side: 9, run: 0.68, pair: ['smoke','frag'] }
  ];
  const VIEW_COS = Math.cos(Math.PI / 3);
  const QUICK_TARGETS = [0, 2, 4, 6, 8];
  const validTarget = n => QUICK_TARGETS.includes(n) || (Number.isInteger(n) && n >= 10 && n <= MAX_BOTS + 1);
  const SPAWN_MIN_DIST = 14;
  const CLOSE_WEAPONS = new Set(['shotgun', 'smg']);
  const LONG_WEAPONS = new Set(['sniper', 'dmr']);

  const bots = new Map();
  const strides = new Map();
  let nextThrow = 0;
  // Zero disables backfill. A positive target counts both humans and bots.
  // Offline spawns (roomTarget - 1) bots; online host fills (roomTarget - activeHumans) bots.
  const config = { count: 5, roomTarget: 6, skill: 'normal', airdrop:true };
  let personalSettings = null;
  function takeOver(rules) {
    if (!rules || !validTarget(rules.roomTarget) || !Object.hasOwn(SKILLS, rules.skill)) return;
    if (!personalSettings) personalSettings = { ...config };
    applyTotalTarget(rules.roomTarget);
    config.skill = rules.skill;
    config.airdrop = rules.airdrop!==false;
  }
  function leaveRoom() {
    if (personalSettings) Object.assign(config, personalSettings);
    personalSettings = null;
  }
  let serial = 0, poseAt = 0, activeKey = '', lastScore = 0;

  function applyTotalTarget(target) {
    const t = Math.max(0, Math.min(MAX_BOTS + 1, Number(target) || 0));
    config.roomTarget = t;
    config.count = t > 0 ? Math.min(MAX_BOTS, Math.max(0, t - 1)) : 0;
  }

  try {
    const saved = JSON.parse(localStorage.getItem('blockcraft.bots') || 'null');
    if (saved && validTarget(saved.roomTarget)) applyTotalTarget(saved.roomTarget);
    else if (saved && Number.isInteger(saved.count)) applyTotalTarget(saved.count > 0 ? saved.count + 1 : 0);
    if (saved && SKILLS[saved.skill]) config.skill = saved.skill;
    if (saved?.airdrop===false) config.airdrop=false;
  } catch (e) { /* defaults */ }
  const param = new URLSearchParams(location.search).get('bots');
  if (param !== null && Number.isInteger(Number(param))) {
    const n = Math.max(0, Math.min(MAX_BOTS, Number(param)));
    config.count = n;
    if (!n || validTarget(n + 1)) config.roomTarget = n ? n + 1 : 0;
  }
  const targetParam = new URLSearchParams(location.search).get('roomTarget');
  if (targetParam !== null && validTarget(Number(targetParam))) {
    applyTotalTarget(Number(targetParam));
  }

  const skill = () => SKILLS[config.skill];
  const modes = () => BC.api.modes;
  const modeDef = () => (modes() && modes().activeDef) || {};
  const offlineCount = () => !net.mode && modeDef().endless ? MAX_BOTS : config.count;
  const worldBusy = () => !!(BC.api.world && BC.api.world.busy);
  const solid = (x, y, z) => bmSolidAt(Math.floor(x), Math.floor(y), Math.floor(z));
  const isBotId = (id) => typeof id === 'string' && id.startsWith('bot_');
  const isOnlineHost = () => typeof net !== 'undefined' && net.mode === 'mqtt' && !!net.online &&
    !!net.authorityReady && !!net.id && net.hostId === net.id;

  function activeHumans() {
    const list = [];
    if (!isOnlineHost()) return list;
    for (const r of net.authPlayers.values()) {
      if (!r || isBotId(r.id) || r.queued) continue;
      list.push(r);
    }
    if (!list.some((r) => r.id === net.id)) {
      const self = net.authPlayers.get(net.id);
      if (self && !self.queued) list.push(self);
    }
    return list;
  }

  function desiredOnlineBots() {
    if (!isOnlineHost() || config.roomTarget <= 0) return 0;
    return Math.max(0, Math.min(MAX_BOTS, config.roomTarget - activeHumans().length));
  }

  function weaponFor(bot) {
    const def = modeDef();
    if (def.ladder) return BC_WEAPON_RULES.rung(bot.kills);
    const pool = def.weapons || BC_WEAPON_RULES.guns;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function teamOf(bot) {
    if (!modeDef().teams) return '';
    if (isOnlineHost()) {
      const rec = net.authPlayers.get(bot.id);
      if (rec && (rec.team === 'red' || rec.team === 'blue')) return rec.team;
      return (typeof netTeamFor === 'function' && netTeamFor(bot.id)) || '';
    }
    return (modes() && modes().teamFor(bot.id)) || '';
  }

  function pickSpawnNearSafe(bot) {
    const rules = modes(), arena = rules?.arena;
    const radius = arena?.active ? arena.radius - 3 : 46;
    const cx = arena?.active ? arena.cx : WORLD / 2;
    const cz = arena?.active ? arena.cz : WORLD / 2;
    const humans = isOnlineHost() ? activeHumans() : [{ x: player.pos.x, z: player.pos.z }];
    for (let i = 0; i < 40; i++) {
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * radius;
      const x = Math.floor(cx + Math.cos(a) * r) + 0.5, z = Math.floor(cz + Math.sin(a) * r) + 0.5;
      if (x < 2 || z < 2 || x > WORLD - 2 || z > WORLD - 2) continue;
      let tooClose = false;
      for (const h of humans) {
        if (Math.hypot(x - h.x, z - h.z) < SPAWN_MIN_DIST) { tooClose = true; break; }
      }
      if (tooClose) continue;
      let near = false;
      for (const other of bots.values()) if (other !== bot && other.hp > 0 && Math.hypot(other.x - x, other.z - z) < 6) near = true;
      if (near) continue;
      // Start near the ground, not on the first roof or treetop seen from the sky.
      const bx = Math.floor(x), bz = Math.floor(z);
      const y = arena?.active ? arena.floor + 1 : navFloor(bx, terrainHeight(bx, bz) + 1, bz);
      if (!y || !rules.canSpawnAt(x, y, z)) continue;
      if (!arena?.active && !navHasExit(bx, y, bz)) continue;
      return { x, y, z };
    }
    return null;
  }

  function botTargetId(t) {
    if (!t) return '';
    if (t === 'player') return typeof net !== 'undefined' && net.id ? net.id : 'player';
    return t.id || '';
  }

  function resetMind(bot, now) {
    const index = Number(bot.id.slice(4)) || 1;
    bot.style = STYLES[(index-1) % STYLES.length];
    bot.pitch = 0;
    bot.target = bot.cue = bot.lastSeenPos = bot.plan = bot.throwing = null;
    bot.seenAt = bot.lastSeenAt = bot.reactAt = bot.alertUntil = 0;
    bot.alertId = '';
    bot.coverAt = bot.shareAt = bot.runUntil = bot.slideTime = bot.slideAt = 0;
    bot.firingAt = bot.crouchUntil = bot.jumpAt = 0;
    bot.strafeAt = 0;
    bot.strafe = bot.flankSign = index % 2 ? 1 : -1;
    bot.blindUntil = 0;
    bot.damagedAt = -Infinity;
    bot.throwAt = now + 2800 + (index % 7) * 490;
    bot.dropTarget=bot.rocketAim=null;bot.spinStart=undefined;
    bot.speed = 0;
    bot.height = bot.bodyHeight = PH;
    roleReset(bot);
    bot.observations=new Map();
    bot.emptyCells=bot.checkedCells=bot.decoy=null;bot.nextScan=0;
    bot.jetUntil=0;
    bot.nextHide=now+2200;bot.proneUntil=bot.hideUntil=bot.glideAt=0;
    bot.lookUntil=bot.patrolUntil=bot.perchUntil=0;
    bot.nextLookout=0;
    bot.lastLookout=null;
    bot.lookoutChoice=null;
    bot.hideSpot=null;
    bot.sliding = bot.sprinting = false;
    const count=offlineCount();
    bot.thinkAt = now + (count > 7
      ? (index % count) * skill().think / count : (index % 7) * 21);
    strides.delete(bot.id);
  }

  function spawnAt(bot) {
    let point = pickSpawnNearSafe(bot);
    if (!point) { try { point = modes().respawnPoint(teamOf(bot) || null); } catch (e) { /* use the default */ } }
    if (!point || !Number.isFinite(point.x)) point = findSpawn();
    bot.x = point.x; bot.y = point.y; bot.z = point.z;
    bot.vy = 0;
    bot.grounded = false;
    bot.nav = null;
    bot.stuck = 0;
    bot.steer = null;
    bot.hp = roleOf(bot).hp;
    resetMind(bot, performance.now());
    bot.yaw = Number.isFinite(point.yaw) ? point.yaw : Math.atan2(bot.x-WORLD/2,bot.z-WORLD/2);
    bot.goal = null;
    bot.pouch = null;
    bot.burstLeft = 0;
    bot.weapon = weaponFor(bot);
    bot.gear=null;
    bot.ammo = (WEAPON_BY_ID[bot.weapon] || {}).mag || 10;
    bot.reloadUntil = 0;
    bot.cool = 0.25;
    if (isOnlineHost()) syncAuthRecord(bot, true);
    else bot.life = (bot.life || 0) + 1;
  }

  function botPose(bot, now, out) {
    const w = WEAPON_BY_ID[bot.weapon] || WEAPONS[0];
    roleCopy(out,bot);
    out.yaw = bot.yaw; out.pitch = bot.pitch;
    out.crouch = +(!bot.form&&bot.height < PH); out.slide = +bot.sliding;
    out.height = out.bodyHeight = bot.height;
    out.onGround = +!!bot.grounded;
    out.aim = +(!bot.form && !!bot.target && !bot.sliding && !bot.sprinting && !bot.throwing &&
      now >= bot.reactAt && now >= bot.reloadUntil);
    out.firing = +(!bot.form && !!bot.firingAt && now - bot.firingAt < 160);
    out.reloadTotal=w.reload*roleOf(bot).reload;
    out.reload = now < bot.reloadUntil ? Math.max(0, Math.min(0.99, 1 - (bot.reloadUntil-now)/(out.reloadTotal*1000))) : -1;
    out.reloadAt = now; out.reloadRounds = w.mag;
    return out;
  }

  function syncAuthRecord(bot, resetLife) {
    if (!isOnlineHost()) return null;
    const now = performance.now();
    let r = net.authPlayers.get(bot.id);
    const created = !r;
    if (!r) {
      r = {
        id: bot.id, name: bot.name, character: bot.character,
        x: bot.x, y: bot.y, z: bot.z, yaw: bot.yaw, pitch: 0,
        weapon: bot.weapon, hp: bot.hp, kills: bot.kills, deaths: bot.deaths,
        life: roomCombat.nextLife(bot.id), aim: 0, firing: 0, combat: 1, build: 0, reload: -1,
        reloadTotal: (WEAPON_BY_ID[bot.weapon] || WEAPONS[0]).reload,
        reloadRounds: (WEAPON_BY_ID[bot.weapon] || WEAPONS[0]).mag,
        crouch: 0, slide: 0, fly: 0, onGround: 1, boost: 0, dash: 0, fuel: 100,
        height: 1.8, bodyHeight: 1.8, dragon: -1, deathReported: false, deathEvent: null,
        team: null, queued: false, isBot: true,
        authoritySeat:true, seqIn: 0, stateIn: 0, outSid: 0,
        positionAt: now, healthAt: now, lastDamageAt: -Infinity,
        lastFireAt: -Infinity, lastFireInterval: 0, fireClockOrigin: null,
        editAt: now, editTokens: 0, editBatches: new Map(),
        awaitingSpawn: false, deathAt: -Infinity, shieldUntil: bot.shieldUntil || 0, lastRx: now
      };
      net.authPlayers.set(bot.id, r);
      if (typeof netAssignTeam === 'function') netAssignTeam(r);
    } else if (resetLife) {
      r.gear=null;
      r.wounds=0;
      r.life = (Number.isSafeInteger(r.life) ? r.life : 0) + 1;
      r.hp = roleOf(bot).hp;
      r.deathReported = false;
      r.deathEvent = null;
      r.deathAt = -Infinity;
      r.lastDamageAt = -Infinity;
      r.healthAt = now;
      r.shieldUntil = bot.shieldUntil || 0;
    }
    r.x = bot.x; r.y = bot.y; r.z = bot.z;
    botPose(bot, now, r);
    r.weapon = bot.weapon;
    // A pose may be published in the very frame another bot scores. The
    // simulation record already owns damage, healing and delayed blast kills.
    bot.hp=r.hp; bot.kills=r.kills; bot.deaths=r.deaths;
    bot.life = r.life;
    r.combat = 1; r.build = 0; r.queued = false; r.isBot = true;
    r.positionAt = now; r.lastRx = now;
    if (created && typeof netMqttAuthority === 'function') {
      netMqttAuthority({ t: 'join', player: netMqttPublic(r) });
    }
    return r;
  }

  function pose(bot) {
    if (isOnlineHost()) {
      const r = syncAuthRecord(bot, false);
      if (r && typeof netMqttQueueState === 'function') {
        netMqttQueueState({ id: r.id });
      }
      return;
    }
    addRemote(botPose(bot, performance.now(), {
      id: bot.id, name: bot.name, character: bot.character, life: bot.life, x: bot.x, y: bot.y, z: bot.z, yaw: bot.yaw,
      weapon: bot.weapon, hp: bot.hp, kills: bot.kills, deaths: bot.deaths, combat: 1, build: 0
    }));
  }

  function drawBotName(replacing) {
    const roster = new Map([...net.authPlayers, ...bots]);
    if (replacing) roster.delete(replacing);
    const unused = drawPlayerName(playerName, roster);
    if (unused) return unused;
    // With waiters the roster can exceed 32. Keep the active seats distinct.
    const active = [...roster.values()].filter(p => !p.queued);
    const local = net.authPlayers.get(net.id)?.queued ? '' : playerName;
    return drawPlayerName(local, active) || drawPlayerName(playerName);
  }

  // A human can join or rename after the room filled. Only the conflicting
  // bot changes its display name; keep its id, team, score and life intact.
  function reserveName(name) {
    for (const bot of bots.values()) {
      if (bot.name !== name) continue;
      bot.name = drawBotName(bot.id);
      const record = net.authPlayers.get(bot.id);
      if (record) record.name = bot.name;
      if (!net.mode) pose(bot);
    }
  }

  function addBot(index) {
    const style=STYLES[(index-1)%STYLES.length].name;
    const preferred=style==='push'?['fast','heavy']:style==='guard'?['heavy','mimic']:['balanced','mimic'];
    const use=new Map([...ROLE_BY_KEY.keys()].map(k=>[k,+(player.character===k)]));
    for(const actor of [...bots.values(),...net.authPlayers.values()]){
      if(!actor.queued&&use.has(actor.character)&&actor.id!==net.id&&
          (bots.get(actor.id)===actor||!bots.has(actor.id)))use.set(actor.character,use.get(actor.character)+1);
    }
    const least=Math.min(...use.values()),fresh=[...use.keys()].filter(k=>use.get(k)===least);
    const matching=fresh.filter(k=>preferred.includes(roleOf(k).id));
    const pool=matching.length?matching:fresh;
    const character=pool[Math.floor(Math.random()*pool.length)];
    const bot = {
      id: 'bot_' + index, name: drawBotName(), character,
      x: 0, y: 0, z: 0, vy: 0, yaw: 0, hp: roleOf(character).hp, kills: 0, deaths: 0, grounded: false,
      thinkAt: performance.now() + index * 31, strafe: 1, strafeAt: 0, stuck: 0, respawnAt: 0,
      shieldUntil: 0, weapon: 'rifle', ammo: WEAPON_BY_ID.rifle.mag, reloadUntil: 0, cool: 0.25, firingAt: 0,
      target: null, seenAt: 0, lastSeenPos: null, lastSeenAt: 0, alertId: '', alertUntil: 0,
      goal: null, jumpAt: 0, crouchUntil: 0, flankSign: index % 2 ? 1 : -1, burstLeft: 0,
      nav: null, steer: null
    };
    bots.set(bot.id, bot);
    return bot;
  }

  function retireOnlineBot(id) {
    bots.delete(id);
    if (typeof netMqttAuthority === 'function') {
      if (typeof mqtt !== 'undefined' && mqtt.pendingStates) mqtt.pendingStates.delete(id);
      netMqttAuthority({ t: 'leave', id });
    } else {
      net.authPlayers.delete(id);
      removeRemote(id);
    }
  }

  function spawnOneBot(online) {
    let index = 1;
    while (bots.has('bot_' + index) || (online && net.authPlayers.has('bot_' + index))) index++;
    const bot = addBot(index);
    if (online) bot.shieldUntil = performance.now() + SPAWN_SHIELD_MS;
    spawnAt(bot);
    pose(bot);
    return bot;
  }

  function adoptOrResetOnlineBots() {
    // On host takeover, adopt any surviving bot_* records from net.authPlayers seamlessly.
    for (const [id, r] of net.authPlayers.entries()) {
      if (!isBotId(id) || bots.has(id)) continue;
      const arena = modes()?.arena;
      const pos = arena?.active && (r.awaitingSpawn || !arena.contains(r.x, r.z))
        ? modes().respawnPoint(modeDef().teams ? r.team : null) : r;
      const weapon = BC_WEAPON_RULES.allows(modeDef().id, r.weapon, r.kills,r.gear?.pair)
        ? r.weapon : weaponFor(r);
      const savedChoice=weapon===r.weapon?r.botLookout:undefined;
      r.weapon = weapon;
      r.isBot = true;
      if (!RANDOM_NAMES.includes(r.name)) r.name = drawBotName(id);
      bots.set(id, {
        id, name: r.name, character: r.character || Object.keys(CHARACTERS)[0],
        x: pos.x, y: pos.y, z: pos.z, vy: 0, yaw: r.yaw || 0, hp: r.hp, kills: r.kills || 0, deaths: r.deaths || 0,
        grounded: !!r.onGround, thinkAt: performance.now() + 80, strafe: 1, strafeAt: 0, stuck: 0,
        respawnAt: r.hp <= 0 ? performance.now() + (modeDef().respawnMs || 3200) : 0,
        shieldUntil: r.shieldUntil || 0, weapon,gear:r.gear,
        ammo: WEAPON_BY_ID[weapon].mag, reloadUntil: 0, cool: 0.25, firingAt: 0,
        target: null, seenAt: 0, lastSeenPos: null, lastSeenAt: 0, alertId: '', alertUntil: 0,
        goal: null, jumpAt: 0, crouchUntil: 0, flankSign: Math.random() < 0.5 ? -1 : 1, burstLeft: 0,
        nav: null, steer: null
      });
      const bot = bots.get(id);
      resetMind(bot, performance.now());
      if (Number.isInteger(r.botAmmo)) bot.ammo=Math.min(WEAPON_BY_ID[weapon].mag,Math.max(0,r.botAmmo));
      if (r.hp<=0 && Number.isFinite(r.sinceDeath)) bot.respawnAt-=Math.min(modeDef().respawnMs||3200,r.sinceDeath);
      bot.life = r.life;
      if(typeof savedChoice==='boolean'){
        bot.lookoutChoice={weapon,stamp:bot.gear?.stamp,go:savedChoice};
      }
      bot.pitch = r.pitch || 0;
      bot.height = bot.bodyHeight = r.bodyHeight || PH;
      roleCopy(bot,r);
      bot.halfW=bot.form===FORM_BLOCK ? .5 : NAV_WIDTH;
      if(bot.form===FORM_BLOCK)bot.hideUntil=performance.now()+(r.botHideMs??1800);
      if(bot.form===FORM_AIR)bot.glideYaw=r.botGlideYaw??bot.yaw;
      bot.vy=r.roleVY||0;
      if (r.reload >= 0) bot.reloadUntil = performance.now() + (1-r.reload)*WEAPON_BY_ID[weapon].reload*roleOf(bot).reload*1000;
    }
  }

  function promoteNextQueued(preferredTeam, replacedBotName) {
    if (!isOnlineHost() || !Array.isArray(net.joinQueue) || !net.joinQueue.length) return false;
    while (net.joinQueue.length) {
      const at = roomNet.control?.managed ? net.joinQueue.findIndex(id=>id===net.id || roomNet.links.get(id)?.open) : 0;
      if (at<0) return false;
      const [peerId] = net.joinQueue.splice(at,1);
      const rec = net.authPlayers.get(peerId);
      if (!rec || isBotId(peerId) || !rec.queued) continue;
      rec.queued = false;
      reserveName(rec.name);
      if (modeDef().teams && (preferredTeam === 'red' || preferredTeam === 'blue')) {
        rec.team = preferredTeam;
      } else if (modeDef().teams && !rec.team && typeof netAssignTeam === 'function') {
        netAssignTeam(rec);
      }
      rec.hp = roleOf(rec).hp;
      rec.wounds=0;
      rec.life = (Number.isSafeInteger(rec.life) ? rec.life : 0) + 1;
      BC.api.rules?.spawn?.(rec);
      rec.deathReported = false;
      rec.deathEvent = null;
      rec.deathAt = -Infinity;
      rec.lastDamageAt = -Infinity;
      rec.healthAt = performance.now();
      rec.shieldUntil = performance.now() + SPAWN_SHIELD_MS;
      rec.awaitingSpawn = true;
      let point = null;
      try { point = modes() && typeof modes().respawnPoint === 'function' ? modes().respawnPoint(rec.team || null) : null; } catch (e) { point = null; }
      if (!point || !Number.isFinite(point.x)) point = findSpawn();
      rec.x = point.x; rec.y = point.y; rec.z = point.z;
      if (Number.isFinite(point.yaw)) rec.yaw = point.yaw;
      rec.assignedSpawn = true;
      netMqttAuthority({ t: 'respawn', ...netMqttPublic(rec) });
      netMqttQueueState({ t: 'state', ...netMqttPublic(rec) });
      if (typeof netBroadcastQueue === 'function') netBroadcastQueue();
      if (typeof netMqttRoster === 'function') netMqttRoster();
      toast(safeName(rec.name || '玩家') + (replacedBotName ? ' 顶替已阵亡的 ' + replacedBotName + ' 加入对局' : ' 已从排队加入对局'));
      return true;
    }
    if (typeof netBroadcastQueue === 'function') netBroadcastQueue();
    return false;
  }

  function reconcileOnlineSlots() {
    if (!isOnlineHost()) return;
    adoptOrResetOnlineBots();
    // If host turned room bots completely off, release all queued players and clear bots.
    if (config.roomTarget <= 0) {
      for (const id of [...bots.keys()]) retireOnlineBot(id);
      while (net.joinQueue.length && promoteNextQueued(null,'')) { /* offline seats wait */ }
      return;
    }
    // Never kick a LIVING bot when over target; queued humans wait until a bot actually dies.
    // Free slots (when activeHumans + bots.size < roomTarget) promote queued players first, then spawn bots.
    while (net.joinQueue.length && activeHumans().length + bots.size < config.roomTarget) {
      if (!promoteNextQueued(null, '')) break;
    }
    // Remove any already-dead excess bots immediately and hand their slots to queued players.
    for (const [id, bot] of [...bots.entries()]) {
      const rec = net.authPlayers.get(id);
      const hp = rec ? rec.hp : bot.hp;
      if (hp <= 0 && (net.joinQueue.length > 0 || activeHumans().length + bots.size > config.roomTarget)) {
        const team = rec ? rec.team : null;
        const name = bot.name;
        retireOnlineBot(id);
        if (net.joinQueue.length && activeHumans().length + bots.size < config.roomTarget) promoteNextQueued(team, name);
      }
    }
    const want = desiredOnlineBots();
    while (bots.size < want) spawnOneBot(true);
  }

  function fillOffline() {
    const count=offlineCount();
    while (bots.size < count) {
      let index = 1;
      while (bots.has('bot_' + index)) index++;
      addBot(index);
    }
    for (const id of [...bots.keys()].reverse()) {
      if (bots.size <= count) break;
      bots.delete(id);
      removeRemote(id);
    }
    for (const bot of bots.values()) { spawnAt(bot); pose(bot); }
    if (modes()) modes().assignTeams();
    for (const bot of bots.values()) { spawnAt(bot); pose(bot); }
  }

  function clear(keepAuth) {
    if (!keepAuth) {
      for (const id of bots.keys()) removeRemote(id);
    }
    bots.clear();
    strides.clear();
    nextThrow = 0;
    activeKey = '';
    survey = null;
    if (!keepAuth && modes()) modes().assignTeams();
  }

  function onlineSlots(excludeId) {
    let active = 0, humans = 0, botCount = 0, queued = 0;
    let deadBot = null;
    for (const r of net.authPlayers.values()) {
      if (!r || r.id === excludeId) continue;
      const connected = r.id === net.id || roomNet.links.get(r.id)?.open;
      if (r.queued) { if (connected) queued++; continue; }
      active++;
      if (isBotId(r.id)) {
        botCount++;
        if (r.hp <= 0 && !deadBot) deadBot = r;
      } else if (connected) humans++;
    }
    const atTarget = config.roomTarget > 0 && active >= config.roomTarget;
    return { humans, bots: botCount, queued, deadBot, atTarget };
  }

  // Count reconnect reservations when admitting, but never display them as
  // connected players. A vacant seat always belongs to the queue head first.
  function admission(excludeId) {
    if (!config.roomTarget) return 'join';
    const s = onlineSlots(excludeId);
    const humans = activeHumans().filter(p => p.id !== excludeId).length;
    if (humans >= config.roomTarget || (!s.bots && humans + net.joinQueue.length >= config.roomTarget)) return 'full';
    if (net.joinQueue.length || (s.atTarget && (!s.deadBot || humans + s.bots > config.roomTarget))) return 'queue';
    return 'join';
  }

  // Use the same admission rule for the public listing and the actual join.
  window.__bcOnPeerJoin = function (record) {
    if (!isOnlineHost() || !record || isBotId(record.id) || record.id === net.id || config.roomTarget <= 0) return;
    adoptOrResetOnlineBots();
    if (admission(record.id) === 'full') return false;
    const { atTarget, deadBot } = onlineSlots(record.id);
    if (!atTarget && !net.joinQueue.length) return;
    // If a bot is already dead awaiting respawn, immediately claim its slot without making the player wait.
    if (deadBot && admission(record.id) === 'join') {
      const team = deadBot.team;
      const bName = deadBot.name;
      retireOnlineBot(deadBot.id);
      if (modeDef().teams && (team === 'red' || team === 'blue')) record.team = team;
      toast(safeName(record.name || '玩家') + ' 顶替已阵亡的 ' + safeName(bName) + ' 加入对局');
      return;
    }
    // Every bot is currently alive and room is at target capacity -> place newcomer into FIFO wait queue.
    record.queued = true;
    record.hp = roleOf(record).hp;
    record.aim = record.firing = 0;
    record.reload = -1;
    if (!net.joinQueue.includes(record.id)) net.joinQueue.push(record.id);
    toast(safeName(record.name || '玩家') + ' 进入排队，等待空位');
  };

  // Damage supplies an approximate direction, never an instant target lock.
  window.__bcOnAuthHit = function (botId, attackerId, origin) {
    if (!isOnlineHost() || !botId || !attackerId || botId === attackerId) return;
    const bot = bots.get(botId);
    if (!bot || bot.hp <= 0) return;
    bot.hp = net.authPlayers.get(botId)?.hp ?? bot.hp;
    exoArmor(bot,net.authPlayers.get(botId)?.armor);
    if(bot.form){endBotForm(bot);syncAuthRecord(bot,false)}
    alert(bot, attackerId, origin);
  };

  // Host hook called synchronously inside netMqttDeath whenever an authoritative player or bot dies.
  window.__bcOnAuthDeath = function (victim) {
    if (!isOnlineHost() || !victim || !isBotId(victim.id)) return;
    const bot = bots.get(victim.id);
    const botName = (bot && bot.name) || victim.name || '人机';
    const team = victim.team || null;
    if (bot) {
      bot.hp = 0;
      bot.deaths = victim.deaths || bot.deaths + 1;
      bot.target = null;
      bot.respawnAt = performance.now() + (modeDef().respawnMs || 3200);
    }
    // Defer the leave/respawn packet by one microtask so the authoritative 'died' packet broadcasts first.
    Promise.resolve().then(() => {
      if (!isOnlineHost() || net.authPlayers.get(victim.id) !== victim || victim.hp > 0) return;
      if (net.joinQueue.length || activeHumans().length + bots.size > config.roomTarget) {
        retireOnlineBot(victim.id);
        if (net.joinQueue.length && activeHumans().length + bots.size < config.roomTarget) promoteNextQueued(team, botName);
      }
    });
  };

  /* ---------------- senses ---------------- */
  function targetPos(t) {
    if (t === 'player') return player.pos;
    if (t && t.kind === 'human') {
      if (t.id === net.id) return player.pos;
      const rec = net.authPlayers.get(t.id);
      return rec || t;
    }
    return t;
  }

  function targetAlive(t, includeShield = false) {
    if (t === 'player') return alive && (includeShield || !spawnShieldActive());
    if (!t) return false;
    if (t.kind === 'human') {
      const rec = net.authPlayers.get(t.id);
      if (!rec || rec.queued || rec.hp <= 0) return false;
      if (t.id === net.id) return alive && (includeShield || !spawnShieldActive());
      if (rec.awaitingSpawn || !roomNet.links.get(t.id)?.open) return false;
      return includeShield || performance.now() >= (rec.shieldUntil || 0);
    }
    return t.hp > 0 && bots.get(t.id) === t && (includeShield || performance.now() >= (t.shieldUntil || 0));
  }

  function targetHeight(p) {
    return p === player.pos ? player.bodyHeight : p.bodyHeight || p.height || PH;
  }

  const eye = bot => bot.y + Math.min(1.5, bot.height-0.15);
  const sightOrigin = {}, sightDir = {};
  function clearLine(a, ay, b, by) {
    const dx=b.x-a.x, dy=by-ay, dz=b.z-a.z, d=Math.hypot(dx,dy,dz);
    if (d < 0.001) return true;
    sightOrigin.x=a.x; sightOrigin.y=ay; sightOrigin.z=a.z;
    sightDir.x=dx/d; sightDir.y=dy/d; sightDir.z=dz/d;
    return !raycastVoxel(d,sightOrigin,sightDir);
  }

  // Return the height of a visible point on the actual stance. A remembered
  // position, a sound or a teammate report can never pass this check.
  const samples = [0.60, 0.90, 0.29];
  function visiblePoint(b, p, height, now, allowVerdict=false) {
    if (now < b.blindUntil) return null;
    const x=p.x-b.x, z=p.z-b.z, flat=Math.hypot(x,z), y=eye(b);
    if (Math.hypot(flat,p.y-b.y)>skill().sight ||
        -Math.sin(b.yaw)*x-Math.cos(b.yaw)*z < VIEW_COS*flat ||
        Math.abs(Math.atan2(p.y+height*.6-y,flat)-b.pitch)>1.02) return null;
    for (const f of samples) {
      const h=p.y+height*f;
      if (!BC.api.throwables?.smokeBetween(b.x,y,b.z,p.x,h,p.z) && clearLine(b,y,p,h)) return h;
    }
    if (allowVerdict && BC.api.verdict?.botReady(b,now)) {
      const h=p.y+height*.61;
      if (BC.api.verdict.sight({x:b.x,y,z:b.z},{x:p.x,y:h,z:p.z}))return h;
    }
    return null;
  }

  function enemy(bot, other) {
    if (!modeDef().teams) return true;
    const mine = teamOf(bot);
    let theirs = '';
    if (other === 'player') theirs = modes().localTeam;
    else if (other && other.kind === 'human') theirs = (typeof netTeamFor === 'function' && netTeamFor(other.id)) || '';
    else theirs = teamOf(other);
    return !mine || !theirs || mine !== theirs;
  }

  function cue(bot, p, now, type, duration) {
    if (bot.cue && now < bot.cue.until && type === 'step' && bot.cue.type !== 'step') return;
    if (type==='shot' && bot.cue?.type==='team' && now<bot.cue.until &&
        Math.hypot(bot.cue.x-p.x,bot.cue.z-p.z)<8) return;
    const jitter = type === 'team' ? 2 : 4;
    bot.cue = { x:Math.floor(p.x/2)*2+1+(Math.random()-.5)*jitter,
      y:Math.round(p.y), z:Math.floor(p.z/2)*2+1+(Math.random()-.5)*jitter,
      type, at:now, until:now+duration };
  }

  function alert(bot, id, origin) {
    const now = performance.now();
    bot.hideSpot=null;
    if(bot.plan?.type==='hide')bot.plan=bot.nav=null;
    bot.alertId = id;
    bot.alertUntil = now + 2500;
    bot.strafe = -bot.strafe || bot.flankSign;
    bot.strafeAt = now + 520 + Math.random()*400;
    if (origin && !bot.target) cue(bot,origin,now,'hit',2100);
  }

  function noise(source, p, range, type, now) {
    if (!p || !Number.isFinite(p.x+p.y+p.z)) return;
    for (const bot of bots.values()) {
      if (bot===source || bot.hp<=0 || bot.target || !enemy(bot,source)) continue;
      const distance = Math.hypot(p.x-bot.x,p.y-bot.y,p.z-bot.z);
      if (distance>range || (distance>range*.53 && !clearLine(bot,eye(bot),p,p.y+.4))) continue;
      cue(bot,p,now,type,type==='step'?1250:2450);
    }
  }

  BC.on('shot', info => {
    if (!net.mode) noise('player',info.from,52,'shot',performance.now());
  });
  BC.on('netPacket', msg => {
    if (msg.t !== 'shot' || (net.mode && !isOnlineHost())) return;
    const source = isBotId(msg.id) ? bots.get(msg.id) : {kind:'human',id:msg.id};
    if (source) noise(source,msg,52,'shot',performance.now());
  });

  // Derive footsteps from distance travelled on the host, even when muted.
  // Discard teleports, new lives, silent crouching and airborne movement.
  function footstep(t, p, body, now) {
    const id=botTargetId(t), old=strides.get(id);
    if (!old || old.life!==body.life) {
      strides.set(id,{x:p.x,z:p.z,life:body.life,walked:0,at:now});
      return;
    }
    const dist=Math.hypot(p.x-old.x,p.z-old.z), elapsed=now-old.at;
    old.x=p.x; old.z=p.z; old.at=now;
    const slide=body.sliding || body.slide;
    if (body.form || !body.onGround || !targetAlive(t) || (!slide && (body.crouching || body.crouch)) ||
        dist>2.5 || elapsed>250) { old.walked=0; return; }
    old.walked+=dist;
    if (old.walked>=2.3) {
      old.walked-=2.3;
      noise(t,p,slide || body.sprinting || body.drive?.body.sprinting ? 19 : 12,'step',now);
    }
  }

  function listen(now,online) {
    if (!online) footstep('player',player.pos,player,now);
    else for (const h of net.authPlayers.values()) {
      if (h.queued || isBotId(h.id)) continue;
      const self=h.id===net.id;
      footstep({kind:'human',id:h.id},self?player.pos:h,self?player:h,now);
    }
    // In 1V31 every bot is on the same team; none can hear an enemy bot.
    if(!modeDef().endless)for (const b of bots.values()) footstep(b,b,b,now);
  }
  BC.on('respawn',()=>strides.delete(botTargetId('player')));
  BC.on('netStatus',()=>{
    for (const id of strides.keys()) {
      if (id!==botTargetId('player') && !bots.has(id) && !net.authPlayers.has(id)) strides.delete(id);
    }
  });

  // Share a frozen area, never a live target. Multiple witnesses count the
  // same volunteers, so a sighting doesn't pull the whole map off patrol.
  function share(bot, now) {
    if (!modeDef().teams || now<bot.shareAt || bot.form) return;
    bot.shareAt=now+2200;
    const p=bot.lastSeenPos, available=[];
    let assigned=0;
    for (const mate of bots.values()) {
      if (mate===bot || mate.hp<=0 || enemy(bot,mate)) continue;
      if (mate.cue?.type==='team' && mate.cue.until>now && Math.hypot(mate.cue.x-p.x,mate.cue.z-p.z)<12) {
        assigned|=1<<mate.cue.slot;
        continue;
      }
      if (mate.target || mate.plan || mate.cue?.until>now || mate.throwing || mate.form ||
          mate.lastSeenPos || mate.hp<roleOf(mate).hp*mate.style.retreat) continue;
      const distance=Math.hypot(mate.x-bot.x,mate.z-bot.z);
      if (distance<=[28,44,56][botLevel()]) available.push({mate,distance});
    }
    available.sort((a,b)=>a.distance-b.distance);
    const limit=botLevel()+2;
    let slot=0;
    for (const {mate} of available) {
      while(assigned & (1<<slot))slot++;
      if (slot>=limit) break;
      cue(mate,p,now,'team',Math.min(11000,3200+Math.hypot(mate.x-p.x,mate.z-p.z)*170));
      mate.cue.slot=slot++;
      mate.cue.heading=Math.atan2(p.z-bot.z,p.x-bot.x);
      mate.lookUntil=0;
    }
  }

  // Observation memory belongs to the viewer. No polling lottery over a
  // stationary disguise: a new roll requires a new visible event.
  const suspicion={
    mismatch:[.1,.3,.5],newCell:[.15,.4,.65],move:[.4,.75,.95],
    jump:[.6,.9,1],change:[.6,.9,1],transform:[.8,1,1]
  };
  const botLevel=()=>config.skill==='easy'?0:config.skill==='hard'?2:1;
  // Count the visible neighbouring faces first; a diagonal tuft of grass
  // shouldn't outweigh a stone wall or the rim of a hole.
  const materials=new Uint8Array(CACTUS+1);
  function nearbyMaterial(x,y,z){
    materials.fill(0);
    let best=AIR;
    for(let i=0;i<NAV_DIRS.length;i++){
      const [dx,dz]=NAV_DIRS[i];
      const tile=getBlock(x+dx,y,z+dz);
      if(!tile || tile===WATER || tile===CACTUS || tile>CACTUS)continue;
      materials[tile]+=i<4?3:1;
      if(materials[tile]>materials[best])best=tile;
    }
    return best || getBlock(x,y-1,z);
  }
  function botRecognizes(b,p,id,now){
    const body=p===player.pos?player:p;
    const insight=b.weapon==='tianfa' && !b.sprinting && !b.sliding && !b.form &&
      now>=b.reloadUntil && now>=b.blindUntil;
    if(body.form===FORM_AIR&&!insight)return false;
    let old=b.observations.get(id);
    if(!old){
      if(b.observations.size>=64)b.observations.delete(b.observations.keys().next().value);
      b.observations.set(id,old={at:-Infinity});
    }
    const x=Math.floor(p.x),y=Math.floor(p.y),z=Math.floor(p.z),tile=body.tile;
    const recent=now-old.at<520,same=old.x===x&&old.z===z;
    if(body.form===FORM_BLOCK&&!insight){
      let event;
      if(old.block){
        if(tile!==old.tile)event='change';
        else if(old.y!==y||Math.abs(p.y-old.fy)>.15&&!old.air)event='jump';
        else if(!same)event='move';
      }else if(recent&&Math.hypot(x-old.x,z-old.z)<3)event='transform';
      else if(b.emptyCells?.has(blockIndex(x,y,z)))event='newCell';
      else if(tile!==nearbyMaterial(x,y,z))event='mismatch';
      if(event&&!(old.left>0))old.left=Math.random()<suspicion[event][botLevel()]?1+Math.floor(Math.random()*2):0;
    }else old.left=0;
    old.at=now;old.x=x;old.y=y;old.z=z;old.fy=p.y;old.tile=tile;old.air=!body.onGround;
    old.block=body.form===FORM_BLOCK;
    return !old.block||insight||old.left>0;
  }
  function rememberLane(b,now){
    // Three actually visible floor cells, bounded per bot even on long maps.
    if(b.blindUntil>now||b.form||b.dropTarget||b.decoy)return;
    const memory=b.emptyCells||=new Set();
    const checked=b.checkedCells||=new Set();
    const y=Math.round(b.y),dx=-Math.sin(b.yaw),dz=-Math.cos(b.yaw);
    for(let d=3;d<=9;d+=3){
      const x=Math.floor(b.x+dx*d),z=Math.floor(b.z+dz*d);
      const tile=getBlock(x,y,z);
      if(!getBlock(x,y-1,z))continue;
      const p={x:x+.5,y,z:z+.5};
      const k=blockIndex(x,y,z);
      if(tile){
        // Real isolated, mismatched terrain is fallible evidence too. Stop
        // at its exposed face so that the cell doesn't occlude itself.
        if(tile===WATER||checked.has(k)||getBlock(x,y+1,z)||tile===nearbyMaterial(x,y,z))continue;
        const front={x:p.x-dx*.76,y,z:p.z-dz*.76};
        if(visiblePoint(b,front,1,now)===null)continue;
        if(checked.size>=48)checked.delete(checked.values().next().value);
        checked.add(k);
        if(Math.random()<suspicion.mismatch[botLevel()]){
          b.decoy={...p,aimY:y+.5,left:1+Math.floor(Math.random()*2),until:now+1600};
          break;
        }
        continue;
      }
      if(visiblePoint(b,p,1,now)===null)continue;
      if(memory.size>=48)memory.delete(memory.values().next().value);
      memory.add(k);
    }
  }
  function endBotForm(b){
    if(b.form===FORM_AIR)b.airWait=10;
    else if(b.form===FORM_BLOCK)b.blockWait=15;
    b.form=b.tile=b.glideLeft=b.glideAt=0;
    b.vy=0;b.halfW=NAV_WIDTH;
    const low=bmOverlapsVoxels({x:b.x,y:b.y,z:b.z,w:NAV_WIDTH,h:PH});
    b.crawl=b.prone=+low;
    b.height=b.bodyHeight=low ? .6 : PH;
    b.reactAt=performance.now()+skill().reaction;
  }

  function hidingCell(b,x,y,z) {
    if(!navStand(x,y,z) || !roleGridFree(x+.5,y,z+.5))return null;
    const tile=nearbyMaterial(x,y,z);
    if(!tile || tile===WATER || tile===CACTUS)return null;
    let sides=0;
    for(let i=0;i<4;i++){
      const [dx,dz]=NAV_DIRS[i];
      if(getBlock(x+dx,y,z+dz)===tile)sides++;
    }
    if(sides<2)return null;
    const p={x:x+.5,y,z:z+.5,tile};
    return burning(p)||reserved(b,p)?null:p;
  }

  function freeToHide(b,x,y,z) {
    // Collision only: don't use other characters' positions as search hints.
    const overlaps=p=>Math.abs(p.x-x)<.99&&Math.abs(p.z-z)<.99&&p.y<y+2&&p.y+PH>y;
    if(!net.mode && alive && overlaps(player.pos))return false;
    for(const other of (net.mode?net.authPlayers:bots).values()){
      if(other.id!==b.id && !other.queued && other.hp>0 && overlaps(other))return false;
    }
    return true;
  }

  function hideAs(b,p,now) {
    b.form=FORM_BLOCK;b.tile=p.tile;b.height=b.bodyHeight=1;
    b.x=p.x;b.y=p.y;b.z=p.z;b.speed=b.vy=0;b.halfW=.5;
    b.sprinting=false;b.prone=b.crawl=b.runUntil=b.lookUntil=0;
    b.nav=b.plan=b.goal=b.steer=b.decoy=null;
    b.hideUntil=now+(b.hp<roleOf(b).hp*.65?9200:3200+900*botLevel());
  }

  // A real one-cell edit, with one shared allowance per chunk and a round
  // ceiling. Never deepen an old hole or excavate a building, bridge or road.
  let digs;
  function digCover(b,x,y,z,now) {
    const tile=getBlock(x,y-1,z);
    if(!BC.api.throwables?.digDisguise || modes().arena.active || y<=2 ||
        !VOXEL_GROUND.has(tile) || !VOXEL_GROUND.has(getBlock(x,y-2,z)) ||
        !voxelCanBreak(x,y-1,z,tile) || !roleGridFree(x+.5,y,z+.5) ||
        !freeToHide(b,x+.5,y-1,z+.5) || underRoof(b))return false;
    const key=net.mode?net.generation:MODES_round;
    if(!digs || digs.key!==key || digs.epoch!==net.epoch || digs.world!==WORLD_generation)
      digs={key,epoch:net.epoch,world:WORLD_generation,used:new Set(),next:0};
    const chunk=Math.floor(z/CHUNK)*CHUNKS+Math.floor(x/CHUNK);
    if(now<digs.next || digs.used.size>=24 || digs.used.has(chunk))return false;
    let same=0;
    for(const [dx,dz] of NAV_DIRS){
      if(getBlock(x+dx,y-1,z+dz)===tile && getBlock(x+dx,y,z+dz)===AIR)same++;
    }
    if(same<6 || !BC.api.throwables.digDisguise(x,y-1,z,tile))return false;
    digs.next=now+8000;
    digs.used.add(chunk);
    // Online edits reach the grid on the next terrain flush. Stay above
    // solid ground until that exact edit lands.
    if(getBlock(x,y-1,z)===AIR)hideAs(b,{x:x+.5,y:y-1,z:z+.5,tile},now);
    else b.hideSpot={x:x+.5,y:y-1,z:z+.5,tile,until:now+800};
    return true;
  }

  function findDisguise(b,now) {
    const x=Math.floor(b.x),z=Math.floor(b.z),y=Math.round(b.y);
    if(Math.abs(b.y-y)>.08)return;
    const here=hidingCell(b,x,y,z);
    if(here && freeToHide(b,here.x,y,here.z)){hideAs(b,here,now);return}
    // Walk to a recess rather than snapping across a gap or through a wall.
    for(const distance of [1,2,3])for(const [dx,dz] of NAV_DIRS){
      const nx=x+dx*distance,nz=z+dz*distance;
      const p=hidingCell(b,nx,y-1,nz)||hidingCell(b,nx,y,nz);
      if(!p || !freeToHide(b,p.x,p.y,p.z) || !clearLine(b,eye(b),p,p.y+1.25))continue;
      plan(b,'hide',p,now+2400);
      return;
    }
    if(botLevel()>0)digCover(b,x,y,z,now);
  }

  function lowCover(b,threat){
    if(!threat || Math.hypot(threat.x-b.x,threat.z-b.z)<2)return false;
    const top=threat.y+Math.min(1.5,(threat.height||PH)-.15);
    const t=Math.min(1,3/Math.hypot(threat.x-b.x,threat.z-b.z));
    const near={x:b.x+(threat.x-b.x)*t,z:b.z+(threat.z-b.z)*t};
    return clearLine(threat,top,b,b.y+1.5) && !clearLine(b,b.y+.55,near,b.y+.55+(top-b.y-.55)*t);
  }

  function botStanceDecision(b,now){
    if(b.form||b.jetActive||b.throwing||b.sliding||!b.grounded||b.vy>0||burning(b))return;
    if(b.plan?.type==='lookout'){
      b.proneUntil=b.plan.settled?b.plan.until:0;
      return;
    }
    const role=roleOf(b),hurt=b.hp<role.hp*.65;
    const threat=b.lastSeenPos||b.cue;
    const sheltering=hurt && b.plan?.type==='cover' && atGoal(b,b.plan.point) && lowCover(b,threat);
    if(!sheltering)b.proneUntil=0;
    else if(!b.crawl && b.plan.until-now>role.down*1000+350)b.proneUntil=b.plan.until;
    if(b.plan?.type==='hide'){
      const p=b.plan.point;
      if(b.target||b.dropTarget||b.blockWait||now>=b.plan.until)b.plan=b.nav=null;
      else if(Math.hypot(b.x-p.x,b.z-p.z)<.45 && Math.abs(b.y-p.y)<.08){
        const cell=hidingCell(b,Math.floor(p.x),p.y,Math.floor(p.z));
        if(cell&&freeToHide(b,p.x,p.y,p.z))hideAs(b,cell,now);
        else b.plan=b.nav=null;
      }
      return;
    }
    if(role.id==='mimic'&&!b.crawl&&now>=b.nextHide&&now>=b.reloadUntil){
      b.nextHide=now+1300;
      const dest=b.plan?.point;
      if(!b.airWait && dest && ['cover','flank','escape'].includes(b.plan.type) &&
          Math.hypot(b.x-dest.x,b.z-dest.z)>5 && !underRoof(b) &&
          clearLine(b,b.y+2.5,dest,dest.y+2.5) && Math.random()<skill().decision){
        b.vy=11.8;b.glideAt=now+430;
        b.glideYaw=Math.atan2(b.x-dest.x,b.z-dest.z);
        return;
      }
      if(!b.blockWait&&!b.target&&!b.dropTarget&&!b.plan&&!b.hideSpot&&
          (hurt||b.style.name==='guard'&&now<b.lookUntil)&&Math.random()<skill().decision)findDisguise(b,now);
    }
  }
  function moveDisguised(b,dt,now){
    if(b.hideSpot){
      const p=b.hideSpot;
      if(now>p.until || b.target || b.hp<=0 || burning(b) || b.blockWait ||
          Math.hypot(b.x-p.x,b.z-p.z)>.75)b.hideSpot=null;
      else if(getBlock(p.x,p.y,p.z)!==AIR)return true;
      else{
        b.hideSpot=null;
        if(roleGridFree(p.x,p.y,p.z)&&bmSolidAt(p.x,p.y-1,p.z)&&freeToHide(b,p.x,p.y,p.z))hideAs(b,p,now);
      }
    }
    if(b.glideAt&&now>=b.glideAt){
      b.glideAt=0;
      if(!b.grounded&&!b.throwing&&!b.airWait){
        b.form=FORM_AIR;b.glideLeft=3;b.vy=0;b.sprinting=false;b.height=b.bodyHeight=PH;
      }
    }
    if(!b.form)return false;
    if(b.form===FORM_BLOCK){
      b.vy-=GRAVITY*dt;
      bmMoveCritter(b,0,b.vy*dt,0,dt);
      if(b.target||burning(b)||now>=b.hideUntil||b.cue&&now>b.cue.at+400)endBotForm(b);
    }else{
      const h=Math.min(dt,b.glideLeft);
      b.vy=-2;b.glideLeft-=h;b.hitWall=false;
      bmMoveCritter(b,-Math.sin(b.glideYaw)*8*h,-2*h,-Math.cos(b.glideYaw)*8*h,h);
      modes()?.arena?.clamp(b);
      if(b.onGround||b.hitWall||b.glideLeft<=0||bmLiquidAt(b.x,b.y+.1,b.z)||
          b.plan && Math.hypot(b.x-b.plan.point.x,b.z-b.plan.point.z)<1.2)endBotForm(b);
    }
    b.grounded=b.onGround;
    if(b.y< -6)spawnAt(b);
    return true;
  }
  function think(bot, now) {
    updateLookoutChoice(bot);
    const s = skill();
    const curId = botTargetId(bot.target);
    const alertId = now < (bot.alertUntil || 0) ? bot.alertId : '';
    let best = null, bestScore = Infinity, point = null;
    const sightings=bot.weapon==='rpg'?[]:null;
    const consider = (t) => {
      if (!targetAlive(t) || !enemy(bot, t)) return;
      const p = targetPos(t);
      if (!p || !Number.isFinite(p.x)) return;
      const d = Math.hypot(p.x - bot.x, p.y - bot.y, p.z - bot.z);
      if (d > s.sight) return;
      const tid = botTargetId(t);
      let score = d;
      if (tid === curId) score -= 7;
      if (tid === alertId) score -= 18;
      if (!sightings && score>=bestScore) return;
      const height=targetHeight(p), aimY=visiblePoint(bot,p,height,now,true);
      if (aimY===null||!botRecognizes(bot,p,tid,now)) return;
      const observed={x:p.x,y:p.y,z:p.z,aimY,height};
      if(sightings)sightings.push(observed);
      if(score>=bestScore)return;
      best=t; bestScore=score;
      point=observed;
    };
    if (isOnlineHost()) {
      for (const h of activeHumans()) consider({kind:'human',id:h.id});
    } else {
      consider('player');
    }
    if(!modeDef().endless)for (const other of bots.values()) if (other !== bot) consider(other);
    if(best||bot.decoy?.until<=now)bot.decoy=null;
    if(!best&&now>=(bot.nextScan||0)){rememberLane(bot,now);bot.nextScan=now+650}
    const nextId = botTargetId(best);
    bot.target=best;
    if (best) {
      bot.lookUntil=0;
      if (bot.plan?.type==='hide') bot.plan=bot.nav=null;
      if (nextId!==curId) {
        bot.seenAt=now;
        bot.reactAt=now+s.reaction*(.82+Math.random()*.36)*(nextId===alertId ? .82 : 1);
        bot.burstLeft=0;
        bot.runUntil=0;
        bot.goal=null;
        if (bot.plan?.type==='search') bot.plan=bot.nav=null;
        // Don't abandon a balcony or window immediately on noticing someone.
        if (bot.grounded && (bot.y-point.y>=2 || underRoof(bot))) bot.perchUntil=now+2600;
      }
      const prev=bot.lastSeenPos;
      point.motion=prev && curId===nextId ? Math.min(1,Math.hypot(point.x-prev.x,point.z-prev.z) /
        Math.max(.1,(now-bot.lastSeenAt)*.005)) : 0;
      if(sightings && prev && curId===nextId && now>bot.lastSeenAt && now-bot.lastSeenAt<500){
        const seconds=(now-bot.lastSeenAt)/1000;
        point.vx=(point.x-prev.x)/seconds;point.vz=(point.z-prev.z)/seconds;
      }
      bot.lastSeenPos=point;
      bot.lastSeenAt=now;
      bot.cue=null;
      share(bot,now);
      if (now > bot.strafeAt) {
        bot.strafe = Math.random() < 0.14 ? 0 : (bot.strafe ? -bot.strafe : (Math.random() < 0.5 ? -1 : 1));
        bot.strafeAt = now + 420 + Math.random() * 880;
        // Occasional quick tactical crouch-dip when trading shots at mid/long range.
        if (bestScore>12 && bot.grounded && !bot.sliding && Math.random()<.20) bot.crouchUntil=now+380+Math.random()*380;
      }
    }
    if (bot.cue && now>=bot.cue.until) bot.cue=null;
    bot.rocketAim=sightings?botRocketAim(bot,point,sightings,now):null;
    if (bot.lastSeenPos && now-bot.lastSeenAt>=s.huntMs) bot.lastSeenPos=null;
    // Reload proactively while out of sight when mag is below 45%.
    const w = WEAPON_BY_ID[bot.weapon];
    if(bot.form||bot.hideSpot)return;
    if (!bot.target && !bot.throwing && w && now >= bot.reloadUntil && bot.ammo < Math.ceil(w.mag * 0.45)) {
      bot.reloadUntil = now + (w.reload || 2) * roleOf(bot).reload*1000;
      bot.ammo = w.mag;
    }
    if(bot.plan?.type==='lookout'||!contest(bot,now)) {
      choosePlan(bot,now);
      if(bot.plan?.type!=='lookout')considerThrow(bot,now);
    }
  }

  // One decision per landed box, not one lottery per AI tick. The approach
  // point is beside the box; actual hits still have to clear intervening cover.
  const contestChance={push:.85,guard:.35,roam:.60};
  function contest(b,now) {
    const crate=BC.api.airdrop?.box;
    b.dropTarget=null;
    const close=crate?.phase==='ground' && Math.hypot(b.x-crate.x,b.z-crate.z,b.y-crate.y)<=40;
    if(close && b.dropBox!==crate) {
      b.dropBox=crate;b.contests=Math.random()<contestChance[b.style.name];
    }
    if(!close || !b.contests || WEAPON_BY_ID[b.weapon].relic || b.throwing || now<b.blindUntil ||
       burning(b) || b.hp<roleOf(b).hp*b.style.retreat ||
       (b.target && b.lastSeenPos && Math.hypot(b.lastSeenPos.x-b.x,b.lastSeenPos.z-b.z)<10)) {
      if(b.plan?.type==='drop')b.plan=b.nav=null;
      return false;
    }
    const x=crate.x-b.x,z=crate.z-b.z,y=crate.y+1-eye(b),d=Math.hypot(x,y,z);
    if(d<WEAPON_BY_ID[b.weapon].range && d>.1 &&
       raycastVoxel(d,{x:b.x,y:eye(b),z:b.z},{x:x/d,y:y/d,z:z/d})?.crate===crate &&
       !BC.api.throwables.smokeBetween(b.x,eye(b),b.z,crate.x,crate.y+1,crate.z)){
      if(b.plan?.type!=='drop'||!atGoal(b,b.plan.point))plan(b,'drop',{x:b.x,y:b.y,z:b.z},now+500);
      b.dropTarget=crate;b.runUntil=0;
    } else if(b.plan?.type!=='drop'||b.plan.until<=now) {
      const scale=2.5/Math.max(.1,Math.hypot(x,z));
      plan(b,'drop',{x:crate.x-x*scale,y:crate.y,z:crate.z-z*scale},now+2200);
    }
    return true;
  }

  // One map survey per round. Only static landmarks are shared between rival
  // teams. Each team (or individual in FFA) owns its own exploration history.
  let survey;
  function patrolMap() {
    if (survey?.key===activeKey) return survey;
    const arena=modes()?.arena, enclosed=arena?.active;
    const n=enclosed?6:8, span=enclosed?arena.radius-3:WORLD/2-2;
    const cx=enclosed?arena.cx:WORLD/2, cz=enclosed?arena.cz:WORLD/2;
    const width=2*span/n, cells=[], heights=[];
    for(let row=0;row<n;row++)for(let col=0;col<n;col++){
      const x=cx-span+(col+.5)*width,z=cz-span+(row+.5)*width;
      if(enclosed&&Math.hypot(x-cx,z-cz)>span)continue;
      cells.push({x,z,places:[]});
    }
    function add(x,y,z,kind){
      if(kind==='high')heights.push({x:Math.floor(x),y,z:Math.floor(z)});
      const cell=cells.find(c=>Math.abs(c.x-x)<=width/2&&Math.abs(c.z-z)<=width/2);
      if(cell)cell.places.push({x:Math.floor(x)+.5,y,z:Math.floor(z)+.5,kind});
    }
    if(!enclosed){
      for(const site of battleSites){
        const {x,y,z,kind}=site;
        if(kind==='watchtower'||kind==='citadel'){
          add(x,y+9,z,'high');
          add(x,y+5,z-2,'room');
        }else add(x,y,z+2,'room');
      }
      for(const site of villageSites)for(const room of site.rooms||[])add(room.x,room.y,room.z,'room');
    }else{
      const floor=arena.floor+1;
      for(const a of [-1,1]){
        if(modeDef().id==='gungame'){
          add(cx+27*a,floor,cz,'room');add(cx,floor,cz+27*a,'room');
        }
        for(const b of [-1,1]){
          if(modeDef().id==='moon'){
            add(cx+24*a,floor+4,cz+16*b,'high');
            add(cx+a,floor+8,cz+10*b,'high');
          }else if(modeDef().id==='lockdown')add(cx+16*a,floor,cz+16*b,'room');
        }
      }
    }
    return survey={key:activeKey,cells,width,heights,books:new Map()};
  }

  // One roll per acquisition. A missed roll remains a miss even after
  // repeated patrols; a new drop can give the same item with a new stamp.
  const lookoutChance={guard:.75,roam:.45,push:.20};
  function updateLookoutChoice(b) {
    const choice=b.lookoutChoice, stamp=b.gear?.stamp;
    if(!choice && b.weapon!=='sniper' && b.weapon!=='tianfa')return;
    if(choice && choice.weapon===b.weapon && choice.stamp===stamp)return;
    if(b.plan?.type==='lookout'){
      b.plan=b.nav=null;
      b.proneUntil=0;
    }
    b.lookoutChoice=null;
    if(b.weapon!=='sniper'&&b.weapon!=='tianfa')return;
    b.nextLookout=0;
    b.lastLookout=null;
    b.lookoutChoice={weapon:b.weapon,stamp,go:Math.random()<lookoutChance[b.style.name]};
  }

  // Lookouts are ordinary walkable cells. Only use an elevation if the
  // landscape below is visible from the *lowered* model's eye height.
  function lookoutView(p,dir) {
    const [dx,dz]=dir, x=Math.floor(p.x)+dx*10,z=Math.floor(p.z)+dz*10;
    const arena=modes()?.arena;
    if(!navInside(x,z,arena))return null;
    const y=navFloor(x,arena?.active?arena.floor+1:terrainHeight(x,z)+1,z);
    if(!y||p.y-y<3)return null;
    const view={x:x+.5,y,z:z+.5,aimY:y+1};
    return clearLine(p,p.y+.45,view,view.aimY)?view:null;
  }

  function findLookout(b,now) {
    b.nextLookout=now+5200;
    const arena=modes()?.arena;
    let best=null,cost=Infinity;
    function check(x,y,z,dir) {
      if(!navInside(x,z,arena)||!navStand(x,y,z))return;
      const p={x:x+.5,y,z:z+.5,kind:'lookout',dir};
      const d=Math.hypot(p.x-b.x,p.z-b.z);
      if(d>80||burning(p)||b.lastLookout&&Math.hypot(p.x-b.lastLookout.x,p.z-b.lastLookout.z)<5)return;
      const view=lookoutView(p,dir);
      if(!view)return;
      const score=d-2*Math.min(10,y-view.y);
      if(score>=cost||reserved(b,p))return;
      cost=score;best=p;p.view=view;
    }
    // Test the walkable perimeter of a generated platform, not its centre
    // where the floor or parapet often blocks the entire view.
    for(const h of patrolMap().heights){
      if(Math.hypot(h.x-b.x,h.z-b.z)>84)continue;
      for(let i=0;i<4;i++){
        const dir=NAV_DIRS[i],[dx,dz]=dir;
        for(const side of [0,-1,1]){
          const x=h.x+dx*3-dz*side,z=h.z+dz*3+dx*side;
          check(x,h.y,z,dir);
        }
      }
    }
    if(!arena?.active){
      for(const dir of NAV_DIRS){
        const [dx,dz]=dir;
        for(const r of [0,6,14,24]){
          const x=Math.floor(b.x+dx*r),z=Math.floor(b.z+dz*r);
          if(!navInside(x,z,arena))continue;
          const y=navFloor(x,terrainHeight(x,z)+1,z);
          if(y)check(x,y,z,dir);
        }
      }
    }
    if(!best)return false;
    plan(b,'lookout',best,now+12500+Math.hypot(b.x-best.x,b.z-best.z)*350);
    b.lookUntil=0;
    b.lastLookout=best;
    return true;
  }

  function holdLookout(b,now) {
    const job=b.plan, p=job.point;
    if(now>=job.until||now<b.alertUntil||burning(b)||burning(p)||
        !navStand(Math.floor(p.x),p.y,Math.floor(p.z))||
        (job.settled && !atGoal(b,p)))return false;
    if(!atGoal(b,p))return !b.target;
    if(!b.grounded || b.sliding)return true;
    if(!job.settled || now>=job.review){
      const view=lookoutView(p,p.dir);
      if(!view)return false;
      p.view=view;
      job.review=now+750;
    }
    if(!job.settled){
      job.settled=true;
      job.until=now+9000+Math.random()*5000;
      b.runUntil=b.crouchUntil=0;
      b.nav=b.steer=null;
    }
    return true;
  }

  function patrolPoint(b,cell,width,pass) {
    const arena=modes()?.arena, places=cell.places;
    // Revisit a sector on different floors, then check its surrounding land.
    if(places.length){
      const offset=roleOf(b).id==='fast' || b.style.name==='guard'?0:1;
      const place=places[(pass+offset)%(places.length+1)];
      if(place && navStand(Math.floor(place.x),place.y,Math.floor(place.z)) && !burning(place))return {...place};
    }
    let best=null, top=-Infinity;
    for(let i=0;i<=8;i++){
      const dir=NAV_DIRS[(i+pass)%8];
      const x=Math.floor(cell.x+(i?dir[0]*width*.32:0)), z=Math.floor(cell.z+(i?dir[1]*width*.32:0));
      if(!navInside(x,z,arena))continue;
      const base=arena?.active?arena.floor+1:terrainHeight(x,z)+1;
      const y=navFloor(x,base,z);
      if(!y || burning({x,y,z}))continue;
      const score=y+(underRoof({x,y,z})?2:0);
      if(score>top){best={x:x+.5,y,z:z+.5};top=score}
      if(pass%2 && best)break;
    }
    return best;
  }

  function finishPatrol(b,now) {
    b.lookUntil=now+(b.goal.kind==='high'?3400:b.goal.kind==='room'?2250:1250);
    b.goal=b.nav=null;
  }

  function pickGoal(bot,now) {
    const map=patrolMap(), owner=teamOf(bot)||bot.id;
    let book=map.books.get(owner);
    if(!book)map.books.set(owner,book=new Uint32Array(map.cells.length));
    const id=Number(bot.id.slice(4))||1;
    const angle=id*2.39996;
    // Start in different directions. Once assigned, prefer the closest
    // under-visited sector. A blocked destination cannot monopolize a bot.
    const radius=bot.style.name==='roam'||roleOf(bot).id==='fast'?3:1;
    const tx=bot.x+Math.cos(angle)*map.width*radius,tz=bot.z+Math.sin(angle)*map.width*radius;
    bot.stuck=0;bot.nav=bot.goal=null;
    for(let attempt=0;attempt<3;attempt++){
      let best=Infinity,index=0;
      for(let i=0;i<map.cells.length;i++){
        const c=map.cells[i];
        const score=book[i]*WORLD*8+Math.hypot(c.x-bot.x,c.z-bot.z)*.5+
          Math.hypot(c.x-tx,c.z-tz)-(c.places.length?map.width*.6:0);
        if(score<best){best=score;index=i}
      }
      const goal=patrolPoint(bot,map.cells[index],map.width,book[index]++);
      if(!goal || atGoal(bot,goal))continue;
      bot.goal=goal;
      bot.patrolUntil=now+8000+Math.hypot(goal.x-bot.x,goal.z-bot.z)*350;
      return;
    }
  }

  /* ---------------- navigation on the live voxel grid ---------------- */
  // Nodes are feet positions. A bridge, the room beneath it and its roof must
  // remain distinct even though they share an x/z column.
  const NAV_DIRS = [[1,0], [0,1], [-1,0], [0,-1], [1,1], [-1,1], [-1,-1], [1,-1]];
  const NAV_LIMIT = 1800, NAV_SLICE = 36;
  // One shared budget, including routes started in the middle of this frame.
  // Reserve a slice for every outstanding search before spending the surplus.
  let navRemaining = Infinity, navShare = NAV_SLICE;
  const dueMinds = [], deferredMinds = new Set(), reservedRoutes = new Set();

  function planBotWork(now, dt) {
    deferredMinds.clear();
    reservedRoutes.clear();
    dueMinds.length = 0;
    if (bots.size <= 7) {
      navRemaining = Infinity;
      navShare = NAV_SLICE;
      return;
    }
    for (const bot of bots.values()) {
      if (bot.hp <= 0) continue;
      if (bot.nav?.search) reservedRoutes.add(bot.nav.search);
      if (bot.thinkAt <= now) dueMinds.push(bot);
    }
    navRemaining = NAV_SLICE * 7;
    navShare = Math.min(NAV_SLICE, Math.floor(navRemaining / Math.max(1, reservedRoutes.size)));
    // Oldest due first. A long frame cannot cause a burst of 31 visibility
    // searches. Movement, shot checks and collision still run each tick.
    const budget = Math.ceil(bots.size * Math.max(dt, 1 / 60) * 1000 / skill().think) + 1;
    if (dueMinds.length > budget) {
      dueMinds.sort((a,b) => a.thinkAt - b.thinkAt);
      for (let i = budget; i < dueMinds.length; i++) deferredMinds.add(dueMinds[i]);
    }
  }
  const NAV_WIDTH = 0.30;

  function underRoof(p) {
    for (let y = 2; y <= 6; y++) if (solid(p.x,p.y+y,p.z)) return true;
    return false;
  }

  function atGoal(bot, goal) {
    if(goal.kind==='lookout')return Math.abs(goal.y-bot.y)<.12 &&
      (bot.x-goal.x)**2+(bot.z-goal.z)**2 < .04;
    return Math.abs((goal.y ?? bot.y) - bot.y) < 1.1 &&
      (bot.x-goal.x)**2 + (bot.z-goal.z)**2 < 0.81;
  }

  function navInside(x, z, arena) {
    return x >= 1 && z >= 1 && x < WORLD-1 && z < WORLD-1 &&
      (!arena?.active || arena.contains(x+0.5,z+0.5));
  }

  function navStand(x, y, z, swim = false) {
    if (BC.api.airdrop?.box?.phase==='ground' && (bmSolidAt(x,y,z)||bmSolidAt(x,y+1,z)))return false;
    if (y < 1 || y >= HEIGHT || getBlock(x,y,z) !== AIR || getBlock(x,y+1,z) !== AIR) return false;
    const floor = getBlock(x,y-1,z);
    return floor !== AIR && (swim || floor !== WATER) && floor !== CACTUS && floor !== LEAVES;
  }

  function navFloor(x, y, z) {
    for (let d = 0; d <= 3; d++) {
      if (navStand(x,y-d,z)) return y-d;
      if (d && navStand(x,y+d,z)) return y+d;
    }
    return 0;
  }

  // Check the swept headroom on both sides of a step. Do not treat a window,
  // a body of water or a deep crater as a shortcut.
  function navLanding(x, y, z, canRise, arena, swim = false) {
    if (!navInside(x,z,arena) || getBlock(x,y+1,z) !== AIR) return 0;
    const foot = getBlock(x,y,z);
    if (foot !== AIR) return canRise && navStand(x,y+1,z,swim) ? y+1 : 0;
    for (let d = 0; d <= 3 && y-d > 0; d++) {
      const floor = getBlock(x,y-d-1,z);
      if (floor === AIR) continue;
      return (!swim && floor === WATER) || floor === CACTUS || floor === LEAVES ? 0 : y-d;
    }
    return 0;
  }

  function navHasExit(x, y, z) {
    const queue = [{x,y,z}], seen = new Set([blockIndex(x,y,z)]);
    for (let i = 0; i < queue.length && i < 100; i++) {
      const p = queue[i], rise = getBlock(p.x,p.y+2,p.z) === AIR;
      for (let j = 0; j < 4; j++) {
        const nx = p.x+NAV_DIRS[j][0], nz = p.z+NAV_DIRS[j][1];
        const ny = navLanding(nx,p.y,nz,rise,null);
        if (!ny) continue;
        if (Math.max(Math.abs(nx-x),Math.abs(nz-z)) >= 6) return true;
        const key = blockIndex(nx,ny,nz);
        if (!seen.has(key)) { seen.add(key); queue.push({x:nx,y:ny,z:nz}); }
      }
    }
    return false;
  }

  function navDestination(goal, arena) {
    const gx = Math.floor(goal.x), gz = Math.floor(goal.z);
    const gy = Number.isFinite(goal.y) ? Math.round(goal.y) :
      arena?.active ? arena.floor+1 : terrainHeight(gx,gz)+1;
    // Random patrol points sometimes land in a wall. Prefer a nearby side
    // on the requested storey to the top of that wall.
    let best = null, score = Infinity;
    for (let r = 0; r <= 4 && r*r < score; r++) {
      for (let x = gx-r; x <= gx+r; x++) for (let z = gz-r; z <= gz+r; z++) {
        if (Math.max(Math.abs(x-gx),Math.abs(z-gz)) !== r || !navInside(x,z,arena)) continue;
        let y = navFloor(x,gy,z);
        if (!y) y = navFloor(x,arena?.active ? arena.floor+1 : terrainHeight(x,z)+1,z);
        if (!y) continue;
        const cost = (x-gx)**2 + (z-gz)**2 + 2*Math.abs(y-gy);
        if (cost < score) { best = {x,y,z}; score = cost; }
      }
    }
    return best;
  }

  // On a stair lip the centre can be over empty air while a foot is still
  // supported. Start on the actual supporting tile, not in mid-air.
  function navStart(bot, water, arena) {
    const x = Math.floor(bot.x), z = Math.floor(bot.z);
    const y = water || Math.round(bot.y);
    if (navStand(x,y,z,!!water)) return {x,y,z};
    for (let i = 0; i < 8; i++) {
      const nx = x+NAV_DIRS[i][0], nz = z+NAV_DIRS[i][1];
      if (Math.abs(nx+0.5-bot.x) > 0.81 || Math.abs(nz+0.5-bot.z) > 0.81) continue;
      if (navInside(nx,nz,arena) && navStand(nx,y,nz)) return {x:nx,y,z:nz};
    }
    // A broken floor or foliage can still have a walkable neighbour.
    return {x,y,z};
  }

  // A small priority queue for incremental A*. Superseded entries are
  // discarded when popped, so no linear scans for decrease-key are needed.
  function navPush(q, node) {
    let i = q.length;
    while (i) {
      const p = (i-1) >> 1;
      if (q[p].f <= node.f) break;
      q[i] = q[p]; i = p;
    }
    q[i] = node;
  }

  function navPop(q) {
    const first = q[0], last = q.pop();
    if (q.length) {
      let i = 0;
      while (i*2+1 < q.length) {
        let child = i*2+1;
        if (child+1 < q.length && q[child+1].f < q[child].f) child++;
        if (last.f <= q[child].f) break;
        q[i] = q[child]; i = child;
      }
      q[i] = last;
    }
    return first;
  }

  function navVisit(search, x, y, z, g, parent) {
    const key = blockIndex(x,y,z);
    if (parent && search.occupied.has(key)) g += 18;
    const old = search.cost.get(key);
    if (old !== undefined && old <= g) return;
    const dx = Math.abs(search.end.x-x), dz = Math.abs(search.end.z-z);
    const h = 10*Math.max(dx,dz) + 4*Math.min(dx,dz) + 8*Math.abs(search.end.y-y);
    const node = {x,y,z,key,g,h,f:g+1.15*h,parent};
    if (!search.best || h < search.best.h) search.best = node;
    search.cost.set(key,g);
    navPush(search.open,node);
  }

  function navExpand(search, arena) {
    // Bound work per actor per frame, including unsuccessful searches.
    const side = search.side;
    reservedRoutes.delete(search);
    const allowance = Math.min(navShare, navRemaining - reservedRoutes.size * navShare);
    for (let n = 0; n < allowance && search.open.length && search.left > 0; n++) {
      navRemaining--;
      const p = navPop(search.open);
      search.left--;
      if (search.cost.get(p.key) !== p.g) continue;
      if (!p.h) return p;
      const rise = getBlock(p.x,p.y+2,p.z) === AIR;
      const swim = search.swim && getBlock(p.x,p.y-1,p.z) === WATER;
      if (search.swim && !swim) return p;
      for (let i = 0; i < 8; i++) {
        // A diagonal must fit between BOTH corners at standing height.
        if (i >= 4 && (side[i-4] !== p.y || side[(i-3)%4] !== p.y)) continue;
        const x = p.x+NAV_DIRS[i][0], z = p.z+NAV_DIRS[i][1];
        const y = navLanding(x,p.y,z,rise,arena,swim);
        if (i < 4) side[i] = y;
        if (!y || (i >= 4 && y !== p.y)) continue;
        let g = p.g + (i < 4 ? 10 : 14) + 3*Math.abs(y-p.y);
        // Prefer the middle of a lane, without ruling out one-wide doors.
        if (solid(x+1,y+1,z) || solid(x-1,y+1,z) || solid(x,y+1,z+1) || solid(x,y+1,z-1)) g += 4;
        navVisit(search,x,y,z,g,p);
      }
    }
    // For a long route, start walking a useful prefix instead of standing
    // still to solve the far end. A dead end still gets its full search.
    if (search.left <= NAV_LIMIT-8*NAV_SLICE && search.best.h+60 < search.startH) return search.best;
    return !search.open.length || !search.left ? search.best : null;
  }

  // Pull a straight segment across open ground. Keep the original centres
  // through doors, on stairs, near edges and around inside corners.
  function navShortcut(bot, nav) {
    const route = nav.route, start = nav.index;
    const y = route[start].y;
    if (nav.swim || Math.abs(bot.y-y) > 0.05) return;
    for (let i = start+1; i < route.length && i <= start+6; i++) {
      const p = route[i];
      if (p.y !== y) break;
      const dx = p.x-bot.x, dz = p.z-bot.z, n = Math.ceil(Math.hypot(dx,dz)*3);
      for (let j = 1; j <= n; j++) {
        const x = bot.x+dx*j/n, z = bot.z+dz*j/n;
        for (let bx = Math.floor(x-0.55); bx <= x+0.55; bx++)
          for (let bz = Math.floor(z-0.55); bz <= z+0.55; bz++)
            if (!navStand(bx,y,bz)) return;
      }
      nav.index = i;
    }
  }

  function navRoute(bot, goal, now, water) {
    const arena = modes()?.arena;
    const gx = Math.floor(goal.x), gz = Math.floor(goal.z), gy = Math.round(goal.y ?? 0);
    let nav = bot.nav;
    if (nav && ((!nav.search && !nav.swim && now >= nav.retry &&
        (Math.abs(nav.gx-gx)+Math.abs(nav.gz-gz) > 2 || Math.abs(nav.gy-gy) > 1)) ||
        (nav.dirty && now >= nav.retry) || (water && !nav.swim))) nav = bot.nav = null;
    if (!nav) {
      if (!bot.grounded && !water) return null;
      const {x,y,z} = navStart(bot,water,arena);
      const end = water ? {x:gx,y:water,z:gz} : navDestination(goal,arena);
      // A sighting may be on an unreachable roof. Navigation must not erase
      // the visual observation while the actor is still in view.
      if (!end) {
        bot.goal=bot.plan=null;
        return null;
      }
      const occupied = new Set();
      for (const other of bots.values()) if (other !== bot && other.hp > 0 &&
          (!enemy(bot,other) || Math.hypot(bot.x-other.x,bot.z-other.z)<1.5)) {
        occupied.add(blockIndex(Math.floor(other.x),Math.round(other.y),Math.floor(other.z)));
      }
      const search = { end, swim:!!water, occupied, open: [], cost: new Map(), side: [0,0,0,0], left: NAV_LIMIT, best: null };
      navVisit(search,x,y,z,0,null);
      search.startH = search.best.h;
      nav = bot.nav = { gx,gy,gz,search,swim:!!water,retry:now+450,route:[],index:0,pulled:-1,dirty:false };
      bot.stuck = 0;
    }
    if (nav.search) {
      const finish = navExpand(nav.search,arena);
      if (!finish) return null;
      nav.partial = nav.swim || finish.h+60 < nav.search.startH && finish.h > 0;
      for (let p = finish; p; p = p.parent) nav.route.push({x:p.x+0.5,y:p.y,z:p.z+0.5});
      nav.route.reverse();
      nav.search = null;
      // Align a wall-bound start with its cell before rounding a corner.
      const start = nav.route[0];
      if (Math.hypot(start.x-bot.x,start.z-bot.z) < 0.20 ||
          !navStand(Math.floor(start.x),start.y,Math.floor(start.z),nav.swim)) nav.index++;
    }
    while (nav.index < nav.route.length) {
      if (nav.index !== nav.pulled) {
        navShortcut(bot,nav);
        nav.pulled = nav.index;
      }
      const p = nav.route[nav.index];
      if (Math.hypot(p.x-bot.x,p.z-bot.z) < 0.12 && (water === p.y || Math.abs(p.y-bot.y) < 0.2)) {
        nav.index++;
        continue;
      }
      if (!navStand(Math.floor(p.x),p.y,Math.floor(p.z),nav.swim)) { bot.nav = null; return null; }
      return p;
    }
    // A sealed destination must not make the bot run into the same wall again.
    bot.nav = null;
    if (!nav.partial) {
      if (goal===bot.goal) {
        if(atGoal(bot,goal))finishPatrol(bot,now);
        else bot.goal=null;
      }
      if (bot.plan && goal===bot.plan.point && !atGoal(bot,goal)) bot.plan=null;
    }
    return null;
  }

  BC.on('voxelChanged', cell => {
    if (!cell) return;
    for (const b of bots.values()) {
      if (b.nav && (cell.x-b.x)**2 + (cell.z-b.z)**2 < 100) b.nav.dirty = true;
    }
  });

  // A local movement intention (e.g. sidestepping) needs a short clear lane,
  // not a route to a constantly changing distant point.
  function steer(bot, dx, dz, now) {
    const arena = modes()?.arena, y = Math.round(bot.y);
    const length = Math.hypot(dx,dz);
    if (!length) return null;
    dx /= length; dz /= length;
    const prior = bot.steer;
    if (prior && now < prior.until && prior.x*dx + prior.z*dz > -0.1) return prior;
    let best = null, score = -Infinity;
    for (const angle of [0,0.65,-0.65,1.25,-1.25,1.9,-1.9,Math.PI]) {
      const c = Math.cos(angle), s = Math.sin(angle)*bot.flankSign;
      const ux = dx*c-dz*s, uz = dx*s+dz*c;
      let reach = 0, h = y, rise = !solid(bot.x,y+2,bot.z);
      for (let d = 0.4; d <= 2.01; d += 0.4) {
        const x = bot.x+ux*d, z = bot.z+uz*d;
        const ny = navLanding(Math.floor(x),h,Math.floor(z),rise,arena);
        if (!ny || Math.abs(ny-h)>1) break;
        const sideX = uz*0.36, sideZ = -ux*0.36;
        if (solid(x+sideX,ny+1,z+sideZ) || solid(x-sideX,ny+1,z-sideZ)) break;
        reach = d; h = ny; rise = !solid(x,ny+2,z);
      }
      if (reach < 0.8) continue;
      const value = reach + c*0.85 + (prior ? (prior.x*ux + prior.z*uz)*0.25 : 0);
      if (value > score) { best = {x:ux,z:uz,until:now+180}; score = value; }
      if (!angle && reach >= 2) break;
    }
    return bot.steer = best;
  }

  function desiredRange(weaponId, w) {
    if (weaponId==='rpg')return 25;
    if (weaponId === 'shotgun') return 11;
    if (weaponId === 'smg') return 15;
    if (LONG_WEAPONS.has(weaponId)) return Math.min(w ? w.range * 0.52 : 44, 48);
    if (weaponId === 'lmg') return 26;
    return Math.min(w ? w.range * 0.35 : 22, 26);
  }

  /* ---------------- short, interruptible intentions ---------------- */
  function burning(p) {
    const zones=BC.api.throwables?.zones;
    if (!zones?.size) return false;
    for (const z of zones.values()) {
      if (z.kind==='fire' && Math.abs(z.pos[1]-p.y)<=1.15 &&
          (p.x-z.pos[0])**2+(p.z-z.pos[2])**2<BC_THROW.items.fire.radius**2) return true;
    }
    return false;
  }

  function reserved(b, p) {
    for (const other of bots.values()) {
      if (other===b || other.hp<=0 || enemy(b,other)) continue;
      const q=other.plan?.point || other;
      if (Math.abs(p.y-q.y)<1.5 && (p.x-q.x)**2+(p.z-q.z)**2<3) return true;
    }
    return false;
  }

  // A handful of local candidates, then the existing incremental route finder
  // handles doors, storeys and broken terrain. No whole-map cover scan.
  function shelter(b, threat) {
    const arena=modes()?.arena;
    const top=threat.y+Math.min(1.5,(threat.height||PH)-.15);
    const hurt=b.hp<roleOf(b).hp*.65;
    let best=null, score=Infinity;
    for (const radius of [3,6]) for (const [dx,dz] of NAV_DIRS) {
      const x=Math.floor(b.x)+dx*radius,z=Math.floor(b.z)+dz*radius;
      if (!navInside(x,z,arena)) continue;
      const y=navFloor(x,Math.round(b.y),z);
      if (!y || Math.abs(y-b.y)>3) continue;
      const p={x:x+.5,y,z:z+.5};
      let cost=radius*Math.hypot(dx,dz)+Math.abs(y-b.y);
      if (cost>=score || reserved(b,p) || burning(p)) continue;
      if (clearLine(threat,top,p,y+.55)) continue;
      if(clearLine(threat,top,p,y+1.1)){
        if(!hurt)continue;
        cost+=3;
        if(cost>=score)continue;
      }
      score=cost; best=p;
    }
    return best;
  }

  function plan(b,type,p,until) {
    b.plan={type,point:p,until};
    b.goal=b.nav=b.steer=null;
  }

  function sideGoal(b,p) {
    const dx=p.x-b.x,dz=p.z-b.z,d=Math.hypot(dx,dz)||1;
    const side=b.flankSign*b.style.side;
    return {x:p.x-dz/d*side,y:p.y,z:p.z+dx/d*side};
  }

  function reportGoal(b,report) {
    // A shared heading keeps the assignments distinct even when responders
    // approach from different directions. Stay on the reported storey.
    const angle=report.heading+[Math.PI/2,-Math.PI/2,Math.PI,0][report.slot];
    const radius=roleOf(b).id==='heavy'?5:8;
    const dest={x:report.x+Math.cos(angle)*radius,y:report.y,z:report.z+Math.sin(angle)*radius};
    const arena=modes()?.arena;
    if(arena?.active)arena.clamp(dest,2);
    const cell=navDestination(dest,arena);
    if(!cell || Math.abs(cell.y-report.y)>3)return sideGoal(b,report);
    return {x:cell.x+.5,y:cell.y,z:cell.z+.5};
  }

  // Prefer a clear edge of the current hiding place. Returning to the same
  // hidden tile immediately makes wounded actors oscillate in a doorway.
  function peek(b, threat, now) {
    b.coverAt=now+2400;
    if (!threat || now<b.reloadUntil || now<b.blindUntil) return;
    const arena=modes()?.arena;
    for (const r of [1,2]) for (const [dx,dz] of NAV_DIRS) {
      const x=Math.floor(b.x)+dx*r,z=Math.floor(b.z)+dz*r,y=Math.round(b.y);
      if (!navInside(x,z,arena) || !navStand(x,y,z)) continue;
      const p={x:x+.5,y,z:z+.5};
      if (reserved(b,p) || burning(p) || !clearLine(b,b.y+1,p,y+1) ||
          !clearLine(p,y+1.5,threat,threat.aimY ?? threat.y+1)) continue;
      plan(b,'peek',p,now+840);
      return;
    }
  }

  function choosePlan(b,now) {
    const p=b.lastSeenPos;
    const cue=b.cue && (!p || b.cue.at>b.lastSeenAt) ? b.cue : null;
    const memory=cue || p;
    if(b.plan?.type==='lookout'){
      if(holdLookout(b,now))return;
      b.plan=b.nav=null;
      b.proneUntil=0;
      b.nextLookout=now+5500;
    }
    if (b.plan?.type==='cover' && b.plan.until<=now) {
      b.plan=b.nav=null;
      peek(b,memory,now);
    }
    if (b.plan && (b.plan.until<=now || burning(b.plan.point) ||
        (b.plan.type==='search' && !memory))) b.plan=b.nav=null;
    if(b.plan?.type==='hide'){
      if(!memory&&!burning(b))return;
      b.plan=b.nav=null;
    }
    if (burning(b) && b.plan?.type!=='escape') {
      const arena=modes()?.arena;
      for (const [dx,dz] of NAV_DIRS) {
        const x=Math.floor(b.x)+dx*5,z=Math.floor(b.z)+dz*5;
        const y=navInside(x,z,arena) && navFloor(x,Math.round(b.y),z);
        if (!y) continue;
        const dest={x:x+.5,y,z:z+.5};
        if (burning(dest) || !clearLine(b,b.y+1,dest,y+1)) continue;
        plan(b,'escape',dest,now+1200);
        b.runUntil=now+850;
        break;
      }
    }
    if (b.plan?.type==='escape') return;
    if (b.plan?.type==='observe') {
      if (b.target && now>=b.alertUntil && now>=b.reloadUntil && !burning(b))return;
      b.plan=b.nav=null;
    }
    if (b.plan && atGoal(b,b.plan.point)) {
      if (b.plan.type==='cover') {
        b.crouchUntil=Math.max(b.crouchUntil,Math.min(b.plan.until,now+350));
        b.runUntil=0;
        return;
      }
      if (b.plan.type==='search' && memory) {
        const side=sideGoal(b,memory);
        b.flankSign*=-1;
        plan(b,'sweep',side,now+1450);
      } else b.plan=b.nav=null;
    }
    const defensive=now<b.reloadUntil || b.hp<roleOf(b).hp*b.style.retreat || now<b.alertUntil;
    if (memory && defensive && b.grounded && !b.sliding && now>=b.coverAt && b.plan?.type!=='cover') {
      b.coverAt=now+1850;
      if (now<b.reloadUntil || Math.random()<skill().decision) {
        const spot=shelter(b,memory);
        if (spot) {
          plan(b,'cover',spot,Math.max(now+1900,b.reloadUntil+350));
          b.runUntil=now+1000;
        }
      }
    }
    if (b.plan?.type==='cover' || b.throwing) return;
    if (b.target) {
      if(!b.plan && now<b.perchUntil && !defensive && b.grounded && !burning(b)){
        plan(b,'observe',{x:b.x,y:b.y,z:b.z},b.perchUntil);
        return;
      }
      if (now<b.alertUntil && !b.plan && now>b.jumpAt && !b.sliding && b.grounded &&
          now>=b.reloadUntil && !underRoof(b) && b.height===PH) {
        b.jumpAt=now+2800;
        if (Math.random()<skill().decision*.32) b.vy=8.4;
      }
      if (b.plan?.type==='sweep') b.plan=b.nav=null;
      if (!b.plan && b.style.name==='roam' && now>=b.coverAt && now-b.seenAt>600) {
        b.coverAt=now+3700;
        const offset=sideGoal(b,p);
        const dest={x:(offset.x+b.x)*.5,y:p.y,z:(offset.z+b.z)*.5};
        if (!reserved(b,dest) && !burning(dest)) plan(b,'flank',dest,now+1350);
      }
      return;
    }
    if (memory && (!b.plan || (b.plan.type==='search' && b.plan.reportAt!==memory.at &&
        Math.hypot(memory.x-b.plan.point.x,memory.z-b.plan.point.z)>4))) {
      const teamReport=cue?.type==='team';
      const dest=teamReport ? reportGoal(b,cue) : {...memory};
      plan(b,'search',dest,teamReport?cue.until:now+skill().huntMs);
      b.plan.reportAt=memory.at;
    } else if (!b.plan && !memory) {
      if(b.lookoutChoice?.go && now>=b.nextLookout && b.grounded && !defensive &&
          !b.sliding && !b.glideAt && !burning(b) && findLookout(b,now))return;
      if (b.goal && atGoal(b,b.goal)) finishPatrol(b,now);
      if (now<b.lookUntil) return;
      if (!b.goal || now>=b.patrolUntil) pickGoal(b,now);
    }
    const dest=b.plan?.point || b.goal;
    if (dest && now>b.runUntil+800 && Math.hypot(dest.x-b.x,dest.z-b.z)>9 &&
        Math.random()<b.style.run*.4) b.runUntil=now+720+Math.random()*680;
  }

  function turn(b,dx,dz,dt,now) {
    const lookout=b.plan?.type==='lookout' && b.plan.settled;
    const look=b.throwing?.point || b.dropTarget || (b.weapon==='rpg'&&b.rocketAim) || b.decoy || (b.target ? b.lastSeenPos : b.cue ||
      (lookout ? b.plan.point.view : b.lastSeenPos));
    const limit=skill().turn*dt;
    if(!look&&!b.plan&&now<b.lookUntil){
      b.yaw+=b.flankSign*Math.min(limit,2.6*dt);
      if(Math.abs(b.yaw)>Math.PI)b.yaw-=Math.sign(b.yaw)*Math.PI*2;
      b.pitch+=Math.max(-limit,Math.min(limit,-.15-b.pitch));
      return;
    }
    let pitch=0;
    if (look && now>=b.blindUntil) {
      dx=look.x-b.x; dz=look.z-b.z;
      pitch=b.throwing ? b.throwing.pitch : Math.atan2((look.aimY ?? look.y+1)-eye(b),Math.hypot(dx,dz));
    }
    if (dx || dz) {
      const diff=Math.atan2(-dx,-dz)-b.yaw;
      b.yaw+=Math.max(-limit,Math.min(limit,Math.atan2(Math.sin(diff),Math.cos(diff))));
      if (Math.abs(b.yaw)>Math.PI) b.yaw-=Math.sign(b.yaw)*Math.PI*2;
    }
    b.pitch+=Math.max(-limit,Math.min(limit,Math.max(-1.45,Math.min(1.45,pitch))-b.pitch));
  }

  function startSlide(b,ux,uz,now) {
    if (now<b.slideAt || b.crawl || !b.grounded || b.sliding || b.throwing || b.crouchUntil>now ||
        !b.sprinting || b.speed<5 || !b.plan || underRoof(b)) return;
    const dest=b.plan.point;
    if (Math.hypot(dest.x-b.x,dest.z-b.z)<4 || (b.plan.type!=='cover' && now>=b.alertUntil)) return;
    b.slideAt=now+2600;
    if (Math.random()>skill().decision) return;
    const arena=modes()?.arena;
    let h=Math.round(b.y);
    for (let d=.5;d<=6;d+=.5) {
      const x=b.x+ux*d,z=b.z+uz*d;
      const next=navLanding(Math.floor(x),h,Math.floor(z),false,arena);
      if (!next || h-next>1 || burning({x,y:next,z})) return;
      h=next;
    }
    b.slideTime=PLAYER_SLIDE_TIME;
    b.slideAt=now+1000*(PLAYER_SLIDE_TIME+roleOf(b).gap);
    b.slideX=ux; b.slideZ=uz;
    b.runUntil=0;
  }

  function move(bot, dt, now) {
    const s = skill();
    let dx = 0, dz = 0;
    let goal = bot.plan?.point || bot.goal;
    const water = bmLiquidAt(bot.x,bot.y-0.45,bot.z) ? bmWaterSurfaceAt(bot.x,bot.z,bot.y-0.45) : 0;
    const reloading = now < (bot.reloadUntil || 0);
    const role=roleOf(bot);
    const lowHp = bot.hp <= role.hp * bot.style.retreat;
    const retreat=bot.weapon==='rpg' && bot.target && bot.lastSeenPos &&
      Math.hypot(bot.x-bot.lastSeenPos.x,bot.z-bot.lastSeenPos.z)<7 && bot.plan?.type!=='escape';
    if (bot.target && (!bot.plan || retreat)) {
      // Locomotion can read a sighting, never the live hidden actor.
      const p = bot.lastSeenPos, w = WEAPON_BY_ID[bot.weapon];
      const tx = p.x - bot.x, tz = p.z - bot.z, d = Math.hypot(tx, tz) || 1;
      const want = desiredRange(bot.weapon, w)*bot.style.range;
      let push = d > want + 4 ? 1 : d < want - 5 ? -1 : 0;
      if(retreat)push=-1;
      if ((reloading || lowHp) && !CLOSE_WEAPONS.has(bot.weapon) && d < 32) push = -1;
      const strafeWeight = CLOSE_WEAPONS.has(bot.weapon) ? 0.95 : 0.85;
      dx = tx / d * push - tz / d * bot.strafe * strafeWeight;
      dz = tz / d * push + tx / d * bot.strafe * strafeWeight;
      for (const other of bots.values()) {
        if (other===bot || other.hp<=0 || Math.abs(bot.y-other.y)>1.2) continue;
        const ax=bot.x-other.x,az=bot.z-other.z,sep=ax*ax+az*az;
        if (sep<1.6) { dx+=ax/(sep+.1); dz+=az/(sep+.1); }
      }
      goal = null;
      // A visible actor in the air or on another floor is not a walkable
      // destination. Keep moving locally instead of repeatedly solving it.
      if (water || bot.nav?.swim || (d>3 && push>0 && underRoof(bot) && !underRoof(p))) {
        goal = p;
      } else if (bot.grounded) {
        const lane = steer(bot,dx,dz,now);
        if (lane) { dx = lane.x; dz = lane.z; }
        else if (push || bot.strafe) goal = p;
        else dx = dz = 0;
      } else if (bot.steer) {
        dx = bot.steer.x; dz = bot.steer.z;
      }
    }
    const resting=bot.plan && atGoal(bot,bot.plan.point) &&
      (bot.plan.type!=='hide' || Math.abs(bot.y-goal.y)<.08 && Math.hypot(bot.x-goal.x,bot.z-goal.z)<.45);
    const waypoint = goal && !resting && navRoute(bot,goal,now,water);
    if (goal) {
      dx = waypoint ? waypoint.x-bot.x : 0;
      dz = waypoint ? waypoint.z-bot.z : 0;
    } else bot.nav = null;
    turn(bot,dx,dz,dt,now);
    const len = Math.hypot(dx, dz) || 1;
    const heldW = WEAPON_BY_ID[bot.weapon];
    const wScale = heldW?.infinite ? .7-BC_WEAPON_RULES.power(bot,now)*.2 : heldW?.moveScale || 1;
    let ux = dx / len, uz = dz / len;
    if (!water && (dx || dz)) startSlide(bot,ux,uz,now);
    if (water || !bot.grounded || resting) bot.slideTime=0;
    bot.sliding=bot.slideTime>0;
    const low=bot.sliding || now<bot.crouchUntil || (bot.height<PH &&
      bmOverlapsVoxels({x:bot.x,y:bot.y,z:bot.z,w:NAV_WIDTH,h:PH}));
    const crawl=now<bot.proneUntil && !water && bot.grounded && !bot.sliding;
    bot.prone=+(crawl || (bot.crawl>0&&bmOverlapsVoxels({x:bot.x,y:bot.y,z:bot.z,w:NAV_WIDTH,h:PH})));
    bot.crawl=Math.min(1,Math.max(0,(bot.crawl||0)+(bot.prone?dt/role.down:-dt/role.up)));
    bot.height=bot.bodyHeight=bot.crawl ? PH-1.2*bot.crawl : low ? PLAYER_CROUCH_HEIGHT : PH;
    bot.sprinting=!!(now<bot.runUntil && !low && !water && !bot.throwing && bot.grounded &&
      (dx || dz) && (!bot.target || bot.plan?.type==='cover' || bot.plan?.type==='escape'));
    if(bot.crawl)bot.sprinting=false;
    let speed=(bot.crawl?1.5:bot.sprinting ? SPRINT : low ? SNEAK : s.speed)*role.speed;
    if (bot.sliding) {
      playerSteerSlide(bot,ux,uz,dt);
      ux=bot.slideX; uz=bot.slideZ;
      speed=playerSlideSpeed(bot.slideTime,dt)*role.slide/7.5;
      bot.slideTime=Math.max(0,bot.slideTime-dt);
    }
    if (bot.throwing) speed=0;
    if(bot.armor)speed*=EXO.speed;
    let step = Math.min(waypoint && !bot.sliding ? len : Infinity, speed*wScale*dt);
    const x = bot.x, z = bot.z;
    // Queue behind a bot travelling through the same narrow opening. Only
    // the follower yields; crossing traffic must not deadlock both actors.
    let yielding = false;
    if (waypoint) for (const other of bots.values()) {
      if (other === bot || other.hp <= 0 || Math.abs(other.y-bot.y) > 1.2) continue;
      const rx = other.x-x, rz = other.z-z, ahead = rx*ux+rz*uz;
      if (ahead <= 0 || ahead >= 0.75+step || Math.abs(rx*uz-rz*ux) > 0.54) continue;
      const next = other.nav?.route[other.nav.index];
      if (!next || (next.x-other.x)*ux+(next.z-other.z)*uz < 0.1) continue;
      step = Math.min(step,Math.max(0,ahead-0.70));
      yielding = true;
    }
    bot.halfW = NAV_WIDTH;
    bot.hitWall = false;
    if (water && waypoint && !bmLiquidAt(waypoint.x,waypoint.y-1,waypoint.z) && bot.y < water+0.05) {
      bot.vy = Math.max(bot.vy, 8.4);
    }
    if(bot.armor&&bot.grounded&&!bot.glideAt&&!water&&!low&&now>=bot.jumpAt&&
       (bot.stuck>.15||now<bot.alertUntil||goal?.y>bot.y+1)&&!bot.throwing){
      bot.jetUntil=now+900+skill().decision*1400;
      bot.jumpAt=now+4800;
      bot.vy=8.4;
    }
    if(exoJet(bot,!water&&now<bot.jetUntil,dt))bot.vy=EXO.rise;
    else bot.vy -= GRAVITY * (modeDef().gravity || 1) * dt;
    bmMoveCritter(bot, ux*step, bot.vy*dt, uz*step, dt);
    bot.grounded = bot.onGround;
    bot.speed=dt>0 ? Math.hypot(bot.x-x,bot.z-z)/dt : 0;
    if (bot.sliding && (bot.hitWall || !bot.grounded)) bot.slideTime=0;
    if (bmLiquidAt(Math.floor(bot.x), Math.floor(bot.y + 0.4), Math.floor(bot.z))) {
      bot.vy = Math.max(bot.vy, 2.6);
      bot.grounded = true;
    }
    bot.x = Math.max(1, Math.min(WORLD - 1, bot.x));
    bot.z = Math.max(1, Math.min(WORLD - 1, bot.z));
    modes()?.arena?.clamp(bot);
    const progress = (bot.x-x)*ux + (bot.z-z)*uz;
    if (bot.hitWall) bot.steer = null;
    if (!yielding && (dx || dz) && step > 0 && progress < step*0.25 && bot.grounded) {
      bot.stuck += dt;
      if (bot.stuck > 0.32) {
        bot.nav = bot.steer = null;
        bot.flankSign *= -1;
        bot.stuck = 0;
      }
    } else if (progress > 0) bot.stuck = 0;
    if (bot.y < -6) spawnAt(bot);
  }

  /* ---------------- fighting ---------------- */
  function throwCommand(b, t, action) {
    const owner=isOnlineHost() ? net.authPlayers.get(b.id) : b;
    if (!owner || owner.life!==b.life || owner.hp<=0 || owner.queued) return false;
    // Bot ids survive a host change; a fresh host's sequence starts at zero.
    const seq=Date.now()*1000+(++serial%1000);
    return BC.api.throwables.accept(owner,{t,life:b.life,generation:net.generation,
      pair:action.pair,kind:action.kind,yaw:b.yaw,pitch:b.pitch,seq});
  }

  // Compare a few poses using the very same collision preview as the touch
  // guide. Plans use a frozen sighting. They cannot follow an unseen player.
  function considerThrow(b,now) {
    const api=BC.api.throwables,p=b.lastSeenPos;
    if (!p || now-b.lastSeenAt>1100 || now<b.throwAt || now<nextThrow || now<b.blindUntil ||
        b.throwing || b.sliding || !b.grounded || now<b.reloadUntil || now<b.reactAt ||
        !api?.active() || !BC_THROW.enabled(modeDef().id)) return;
    b.throwAt=now+1700+Math.random()*1400;
    if (Math.random()>skill().decision*.62) return;
    const record=isOnlineHost()?net.authPlayers.get(b.id):b;
    const kit=record?.pouch?.life===b.life ? record.pouch : null;
    const pair=kit?.pair || b.style.pair;
    const danger=b.hp<roleOf(b).hp*.49 || b.ammo<5 || now<b.alertUntil;
    const d=Math.hypot(p.x-b.x,p.z-b.z);
    const kind=pair.find((id,i)=>{
      if (kit && kit.ready[i]>now) return false;
      if (id==='smoke') return danger && d>9;
      if (id==='flash') return d>=9 && d<=20 && !!b.target;
      return d>=10 && d<=28 && (!b.target || now-b.seenAt>1050);
    });
    if (!kind) return;
    const fraction=kind==='smoke'?Math.min(.5,6/d):1;
    const point={x:b.x+(p.x-b.x)*fraction,y:kind==='smoke'?b.y:p.y,z:b.z+(p.z-b.z)*fraction};
    const yaw=Math.atan2(b.x-point.x,b.z-point.z);
    const origin=BC_THROW.origin(b,b.height);
    let pitch=0, best=kind==='flash'?6:3.8;
    for (const angle of [-.52,-.38,-.24,-.10,.04,.18,.32,.46]) {
      const end=api.landing({origin,yaw,pitch:angle,kind,held:460});
      const dist=Math.hypot(end[0]-point.x,end[1]-point.y,end[2]-point.z);
      if (dist<best && Math.hypot(end[0]-b.x,end[2]-b.z)>(kind==='smoke'?2:6)) {
        best=dist; pitch=angle;
      }
    }
    if (!pitch) return;
    const action={kind,pair,point,pitch,releaseAt:now+460};
    if (!throwCommand(b,'throwPrep',action)) return;
    b.throwing=action;
    b.runUntil=b.crouchUntil=0;
    nextThrow=now+2000;
  }

  function finishThrow(b,now) {
    const action=b.throwing;
    if (now<b.blindUntil || !b.grounded || now>=action.releaseAt+500) {
      b.throwing=null;
      return;
    }
    if (now<action.releaseAt) return;
    const yaw=Math.atan2(b.x-action.point.x,b.z-action.point.z);
    if (Math.cos(yaw-b.yaw)<.996 || Math.abs(b.pitch-action.pitch)>.04) return;
    if (throwCommand(b,'throwCast',action)) {
      b.shieldUntil=0;
      b.cool=.30;
      b.throwAt=now+5300;
      if (net.players.has(b.id)) net.players.get(b.id).shieldUntil=0;
    }
    b.throwing=null;
  }

  function traceShot(bot, origin, dir, range) {
    const block=raycastVoxel(range,origin,dir);
    let limit=block ? block.dist-COMBAT_SOLID_RAY_EPS : range, hit=null;
    const consider=t=>{
      if (!targetAlive(t,true) || !enemy(bot,t)) return;
      const p=targetPos(t);
      const part=combatRayBody(p,targetHeight(p),origin.x,origin.y,origin.z,dir.x,dir.y,dir.z,limit,p===player.pos?player.form:p.form);
      if (part && part.t<limit) {
        hit={t,head:part.head,distance:part.t,pose:p,height:targetHeight(p),form:p===player.pos?player.form:p.form,dir};
        limit=part.t;
      }
    };
    if (isOnlineHost()) {
      for (const h of net.authPlayers.values()) if (!isBotId(h.id)) consider({kind:'human',id:h.id});
    } else consider('player');
    for (const other of bots.values()) if (other!==bot) consider(other);
    return {hit, block:hit?null:block, distance:Math.max(0,limit)};
  }

  // Consume only snapshots captured by the normal sight/disguise tests.
  function botRocketAim(b,seen,group,now){
    const p=seen||b.lastSeenPos;
    if(!p || now<b.blindUntil || now-b.lastSeenAt>900)return null;
    const w=WEAPON_BY_ID.rpg,d=Math.hypot(p.x-b.x,p.z-b.z);
    if(d<w.botStandOff || d>w.range)return null;
    const lead=Math.min(.85,d/w.speed)*(.55+.45*skill().decision);
    const scale=lead*Math.min(1,8/Math.max(1,Math.hypot(p.vx||0,p.vz||0)));
    const aim={x:p.x+(p.vx||0)*scale,z:p.z+(p.vz||0)*scale,aimY:p.aimY};
    if(seen){
      for(const q of group){
        if(q===p || Math.abs(p.y-q.y)>1.2 || Math.hypot(p.x-q.x,p.z-q.z)>6)continue;
        const x=(p.x+q.x)/2,z=(p.z+q.z)/2,y=Math.min(p.y,q.y);
        if(bmSolidAt(Math.floor(x),Math.floor(y-.1),Math.floor(z)) &&
            clearLine(b,eye(b),{x,z},y+.06))return {x,z,aimY:y-.04,group:true};
      }
      return aim;
    }
    const from=new THREE.Vector3(b.x,eye(b),b.z);
    const dir=new THREE.Vector3(aim.x-b.x,aim.aimY-from.y,aim.z-b.z);
    const length=dir.length(),wall=raycastVoxel(length,from,dir.normalize());
    if(!wall || wall.crate || wall.dist<w.botStandOff || length-wall.dist>5 ||
        !voxelCanBreak(wall.x,wall.y,wall.z,getBlock(wall.x,wall.y,wall.z)) ||
        BC.api.throwables?.smokeBetween(b.x,from.y,b.z,wall.x+.5,wall.y+.5,wall.z+.5))return null;
    return {x:wall.x+.5,z:wall.z+.5,aimY:wall.y+.5,breach:true};
  }
  function botRocketFire(b,w,now){
    const aim=b.rocketAim;
    if(!aim || !BC.api.rockets || b.sliding || b.sprinting || b.form || b.cool>0 ||
        now<b.reloadUntil || now<b.reactAt || now<b.blindUntil || now-b.lastSeenAt>900)return;
    if(!aim.breach && (!b.target || !targetAlive(b.target) || !enemy(b,b.target)))return;
    const dx=aim.x-b.x,dz=aim.z-b.z,flat=Math.hypot(dx,dz),y=eye(b);
    if(flat<w.botStandOff || Math.cos(Math.atan2(-dx,-dz)-b.yaw)<.9997 ||
        Math.abs(Math.atan2(aim.aimY-y,flat)-b.pitch)>.022)return;
    const cp=Math.cos(b.pitch),dir=new THREE.Vector3(-Math.sin(b.yaw)*cp,Math.sin(b.pitch),-Math.cos(b.yaw)*cp);
    const from=new THREE.Vector3(b.x,y,b.z);
    const wall=raycastVoxel(Math.hypot(dx,dz,aim.aimY-y)+.5,from,dir);
    if(wall && (wall.crate || wall.dist<w.botStandOff))return;
    if(aim.breach && (!wall || wall.x!==Math.floor(aim.x) || wall.y!==Math.floor(aim.aimY) ||
        wall.z!==Math.floor(aim.z) || !voxelCanBreak(wall.x,wall.y,wall.z,getBlock(wall.x,wall.y,wall.z))))return;
    if(!aim.breach && wall && wall.dist+1<Math.hypot(dx,dz,aim.aimY-y))return;
    const online=isOnlineHost(),owner=online?net.authPlayers.get(b.id):b;
    const uid=(online?net.id+':':'')+b.id+':rocket:'+b.life+':'+(++serial);
    const rocket=BC.api.rockets.launch(owner,uid,from,dir);
    if(!rocket)return;
    b.shieldUntil=owner.shieldUntil=0;b.firingAt=now;
    if(net.players.has(b.id))net.players.get(b.id).shieldUntil=0;
    b.cool=w.fireMs/1000;b.ammo=w.mag;b.reloadUntil=now+1000*w.reload*roleOf(b).reload;
    b.rocketAim=null;
    const msg={t:'shot',id:b.id,weapon:w.id,rocket,shotId:uid,life:b.life,x:from.x,y,z:from.z,
      yaw:b.yaw,pitch:b.pitch,aim:1,firing:1,combat:1,build:0,reload:0};
    if(online){
      syncAuthRecord(b,false);
      netMqttAuthority({...msg,sid:++owner.outSid});roomNet.save?.dirty();
    }else handleNet(msg,b.id);
  }

  function fire(bot, now, dt) {
    bot.cool -= dt;
    if(bot.weapon==='tianfa' && BC.api.verdict?.bot(bot,bot.target==='player'?'local':bot.target?.id,now))return;
    if (bot.throwing) { finishThrow(bot,now); return; }
    const w = WEAPON_BY_ID[bot.weapon], t = bot.target, s = skill();
    if(w?.projectile){botRocketFire(bot,w,now);return}
    const crate=bot.dropTarget && bot.dropTarget===BC.api.airdrop?.box && bot.dropTarget.phase==='ground' && !w?.relic ? bot.dropTarget:null;
    const prop=crate||bot.decoy;
    if (!w || (!prop && (!t || !targetAlive(t) || !enemy(bot,t))) || bot.sliding || bot.sprinting ||
        bot.cool>0 || now<bot.reloadUntil || now<bot.reactAt || now<bot.blindUntil) return;
    const p = prop || targetPos(t), dist = Math.hypot(p.x - bot.x, p.y - bot.y, p.z - bot.z);
    if (dist>w.range || (!prop && visiblePoint(bot,p,targetHeight(p),now)===null)) return;
    const observed=prop ? {x:p.x,z:p.z,aimY:prop.aimY??p.y+1,motion:0} : bot.lastSeenPos;
    const dx=observed.x-bot.x,dz=observed.z-bot.z;
    if (Math.cos(Math.atan2(-dx,-dz)-bot.yaw)<.998 ||
        Math.abs(Math.atan2(observed.aimY-eye(bot),Math.hypot(dx,dz))-bot.pitch)>.064) return;
    const baseInterval = Math.max(60 / w.rpm, 1 / s.maxRps);
    if(w.infinite)bot.cool=BC_WEAPON_RULES.cadence(bot,w,now);
    else if (w.auto) {
      if (!(bot.burstLeft > 0)) bot.burstLeft = 3 + Math.floor(Math.random() * 4);
      bot.burstLeft--;
      bot.cool = bot.burstLeft > 0 ? baseInterval : baseInterval + s.burstPause;
    } else {
      bot.cool = baseInterval * (1 + Math.random() * 0.22);
    }
    if(!w.infinite)bot.ammo--;
    bot.firingAt = now;
    bot.shieldUntil = 0;
    if (net.players.has(bot.id)) net.players.get(bot.id).shieldUntil = 0;
    if (bot.ammo <= 0) { bot.reloadUntil = now + (w.reload || 2) * roleOf(bot).reload*1000; bot.ammo = w.mag; }
    if(prop&&prop===bot.decoy&&--prop.left<=0)bot.decoy=null;
    if(!prop){
      const sample=bot.observations.get(botTargetId(t));
      if(sample?.left>0 && --sample.left===0)bot.target=null;
    }
    // Error affects the *direction*, never a separate damage lottery. Walls,
    // stances and the first intersected enemy decide every pellet individually.
    const from = new THREE.Vector3(bot.x,eye(bot),bot.z);
    const cp=Math.cos(bot.pitch),sp=Math.sin(bot.pitch),sy=Math.sin(bot.yaw),cy=Math.cos(bot.yaw);
    const cone=combatSpreadValue(w,1,bot.speed,!bot.grounded,bot.height<PH&&!bot.crawl,1,0,false);
    const error=(crate ? .5 : s.error)*(1+.07*observed.motion)*(1+.42*dist/w.range)*(w.pellets>1?1.12:1)/Math.max(3,dist);
    // A bot can mis-aim the entire shell. Its aim error must not scatter
    // the nine pellets independently or turn the centre into a guaranteed hit.
    let aimX=0,aimY=0;
    if(w.pellets>1){
      const angle=Math.random()*2*Math.PI, radius=Math.sqrt(Math.random())*error;
      aimX=Math.cos(angle)*radius;aimY=Math.sin(angle)*radius;
    }
    const offsets=BC_WEAPON_RULES.pelletOffsets(w,w.pellets>1?cone:Math.hypot(cone,error),Math.random);
    const hits=[];
    let to;
    for (let i=0;i<w.pellets;i++) {
      const side=aimX+offsets[2*i],up=aimY+offsets[2*i+1];
      const dir=new THREE.Vector3(-sy*cp+cy*side+sy*sp*up,sp+cp*up,-cy*cp-sy*side+cy*sp*up).normalize();
      const trace=traceShot(bot,from,dir,w.range);
      if (trace.hit) {trace.hit.pellet=i;hits.push(trace.hit)}
      else if(trace.block && (trace.block.crate||w.id==='tianfa')) {
        hits.push({block:trace.block,point:from.clone().addScaledVector(dir,trace.block.dist)});
      }
      if (!to || trace.hit) to={x:from.x+dir.x*trace.distance,y:from.y+dir.y*trace.distance,z:from.z+dir.z*trace.distance};
    }
    const online = isOnlineHost();
    const shotId = (online ? net.id+':' : '')+bot.id+':'+bot.life+':'+(++serial);
    const packet={t:'shot',id:bot.id,weapon:w.id,shotId,life:bot.life,x:from.x,y:from.y,z:from.z,
      yaw:bot.yaw,pitch:bot.pitch,tx:to.x,ty:to.y,tz:to.z,aim:1,firing:1,combat:1,build:0,reload:-1};
    const source=online ? syncAuthRecord(bot,false) : bot;
    if (online) {
      if (!source || source.hp<=0) return;
      source.shieldUntil=0;
      netMqttAuthority({...packet,sid:++source.outSid});
    } else handleNet(packet,bot.id);
    for (const [i,hit] of hits.entries()) {
      if(hit.block){BC.api.airdrop.impact(source,w,hit.block,now,hit.point);continue}
      if (!targetAlive(hit.t)) continue;
      const amount=combatShotDamage(w,hit.head,hit.distance);
      if (online) {
        const victim=net.authPlayers.get(botTargetId(hit.t));
        if (victim) netMqttDamage(source,victim,amount,w.id,hit.head,shotId+':'+i,
          {id:shotId,x:from.x,y:from.y,z:from.z,distance:hit.distance,pellet:hit.pellet,botContact:hit});
        bot.kills=source.kills;
      } else if (hit.t==='player') {
        applyDamage(amount,bot.name,hit.head,bot.id,{weapon:w.id,pos:from,killerPos:from});
        if (!alive) bot.kills++;
      } else hurt(hit.t,amount,hit.head,bot,w.id);
    }
  }

  function hurt(bot, dmg, head, killer, weapon, explosive=false) {
    if (modeDef().endless && killer && killer !== 'player') return false;
    if (bot.hp <= 0 || (weapon!=='airdrop' && performance.now() < (bot.shieldUntil || 0))) return false;
    bot.hp = Math.max(0, bot.hp - (weapon==='airdrop'?dmg:exoDamage(bot,dmg,weapon,explosive)));
    if(bot.form)endBotForm(bot);
    bot.damagedAt = performance.now();
    if (killer && enemy(bot,killer)) alert(bot,botTargetId(killer),BC_THROW.valid(weapon)||weapon==='rpg'?null:targetPos(killer));
    if (bot.hp > 0) return true;
    bot.deaths++;
    BC.api.airdrop?.clearActor(bot);
    bot.target = null;
    bot.respawnAt = performance.now() + (modeDef().respawnMs || 3200);
    const byPlayer = killer === 'player';
    if (killer && !byPlayer) killer.kills++;
    if (byPlayer) {
      kills++;
      setKd();
      toast('已淘汰 ' + bot.name);
      playTone(880, 0.08, 'triangle', 0.08);
    }
    const msg = {
      t: 'died', id: bot.id, life: bot.life, victimId: bot.id, victim: bot.name, by: byPlayer ? playerName : killer ? killer.name : '', weapon, head,
      killId: 'botkill' + (++serial), deaths: bot.deaths, kills: bot.kills, killerKills: byPlayer ? kills : killer ? killer.kills : 0
    };
    if (killer && !byPlayer) { msg.byId = killer.id; msg.killerId = killer.id; }
    if(weapon==='airdrop')msg.by='空投箱';
    handleNet(msg, bot.id);
    return true;
  }

  // Offline only. Online bots are hit by the same host-side trace as humans.
  window.botTakeHit = function (id, dmg, head, weapon, owner, explosive=false) {
    if (typeof net !== 'undefined' && (net.mode || net.online)) return false;
    const bot = bots.get(id);
    if (!bot) return false;
    hurt(bot, Math.round(dmg), head, owner || 'player', weapon, explosive);
    return true;
  };

  /* ---------------- frame ---------------- */
  function stepBot(bot,dt,now,online) {
    roleTick(bot,dt);
    if (now>=bot.thinkAt && !deferredMinds.has(bot)) {
      bot.thinkAt=now+skill().think*(.93+Math.random()*.14);
      think(bot,now);
      botStanceDecision(bot,now);
    }
    if (bot.target && (!targetAlive(bot.target) || !enemy(bot,bot.target))) bot.target=null;
    if(bot.target){
      const pos=targetPos(bot.target),body=pos===player.pos?player:pos;
      if(body.form && bot.weapon!=='tianfa' &&
          (body.form===FORM_AIR||!bot.observations.get(botTargetId(bot.target))?.left))bot.target=null;
    }
    if(moveDisguised(bot,dt,now)){
      if(online)syncAuthRecord(bot,false);
      return;
    }
    move(bot,dt,now);
    if (modeDef().ladder) {
      const want=weaponFor(bot);
      if (want!==bot.weapon) {
        bot.weapon=want; bot.ammo=WEAPON_BY_ID[want].mag;
        bot.reloadUntil=bot.burstLeft=0; bot.cool=.18;
      }
    }
    if (online) syncAuthRecord(bot,false);
    fire(bot,now,dt);
  }

  function frame(dt, now, playing) {
    if (typeof net === 'undefined') return;
    const online = net.mode === 'mqtt';
    if (online && !isOnlineHost()) {
      // Non-host peers receive authoritative bot avatars via the room host; drop any local offline bot instances.
      if (bots.size) clear(true);
      return;
    }
    if (worldBusy()) return;

    const match = modes() ? modes().matchState() : null;
    if (online) {
      const key = 'online:' + net.epoch + ':' + net.generation + ':' + (modes() ? modes().active : '') + ':' + SEED;
      if (key !== activeKey) {
        activeKey = key;
        bots.clear();
        strides.clear(); nextThrow=0;
      }
      reconcileOnlineSlots();
      if (!bots.size) return;
      const score = match ? (match.red || 0) + (match.blue || 0) : 0;
      if (score < lastScore) {
        for (const bot of bots.values()) {
          bot.kills = bot.deaths = 0;
          bot.weapon = weaponFor(bot);
          const rec = net.authPlayers.get(bot.id);
          if (rec) { rec.kills = rec.deaths = 0; rec.weapon = bot.weapon; }
        }
      }
      lastScore = score;
      const running = !(match && match.winner);
      const stepDt = Math.min(dt, 0.05);
      if (running) { planBotWork(now,stepDt); listen(now,true); }
      for (const bot of [...bots.values()]) {
        const rec = net.authPlayers.get(bot.id);
        if (!rec) { bots.delete(bot.id); continue; }
        // Pull authoritative hp/kills/deaths in case a human hit this bot on the host lane.
        bot.hp = rec.hp;
        bot.kills = rec.kills;
        bot.deaths = rec.deaths;
        if (!running) continue;
        if (bot.hp <= 0) {
          if (!bot.respawnAt) bot.respawnAt = (rec.deathAt || now) + (modeDef().respawnMs || 3200);
          // reconcileOnlineSlots has already dealt with excess and queued seats.
          if (now >= bot.respawnAt) {
            bot.respawnAt = 0;
            bot.shieldUntil = now + SPAWN_SHIELD_MS;
            spawnAt(bot);
            const updated = net.authPlayers.get(bot.id);
            if (updated) netMqttAuthority({ t: 'respawn', ...netMqttPublic(updated) });
          }
          continue;
        }
        bot.respawnAt = 0;
        stepBot(bot,stepDt,now,true);
      }
      if (now - poseAt >= ONLINE_POSE_MS) {
        poseAt = now;
        for (const bot of bots.values()) if (bot.hp > 0) pose(bot);
      }
      return;
    }

    // Offline single-player bots
    const key = (modes() ? modes().active : '') + ':' + SEED + ':' + offlineCount() + ':' + match?.round;
    if (key !== activeKey) {
      if (!playing && !activeKey) return;
      activeKey = key;
      strides.clear(); nextThrow=0;
      fillOffline();
    }
    if (!bots.size) return;
    const score = match ? (match.red || 0) + (match.blue || 0) : 0;
    if (score < lastScore) for (const bot of bots.values()) { bot.kills = bot.deaths = 0; bot.weapon = weaponFor(bot); }
    lastScore = score;
    const running = (playing || !alive) && !(match && match.winner);
    if (running) { planBotWork(now,Math.min(dt,0.05)); listen(now,false); }
    for (const bot of bots.values()) {
      if (!running) continue;
      if (bot.hp <= 0) {
        if (now >= bot.respawnAt) {
          spawnAt(bot);
          bot.shieldUntil = now + SPAWN_SHIELD_MS;
          handleNet({ t: 'respawn', id: bot.id, life: bot.life, hp: bot.hp, character:bot.character,x: bot.x, y: bot.y, z: bot.z }, bot.id);
        }
        continue;
      }
      const role=roleOf(bot);
      if (now-bot.damagedAt>6000 && bot.hp<role.hp) bot.hp=Math.min(role.hp,bot.hp+dt*(role.heal+(bot.armor?EXO.heal:0)));
      stepBot(bot,Math.min(dt,0.05),now,false);
    }
    if (now - poseAt >= POSE_MS) {
      poseAt = now;
      for (const bot of bots.values()) if (bot.hp > 0) pose(bot);
    }
  }
  BC.on('frame', frame);

  /* ---------------- wait queue banner & home menu ---------------- */
  const css = `
  .ui-bots { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px 12px; align-items: center; margin-top: 12px; font-size: 13px; color: var(--ui-ink-2); container: bot-options / inline-size; }
  .ui-bots.is-off { display: none; }
  .ui-bots-row { display: flex; gap: 6px; }
  .ui-bots-count { display: grid; grid-template-columns: minmax(max-content, 1.4fr) repeat(4, minmax(0, 1fr)) minmax(max-content, 1.2fr); }
  @container bot-options (max-width: 360px) {
    .ui-bots > span, .ui-bots-row { grid-column: 1 / -1; }
    .ui-bots-count { gap: 4px; }
    #playSetupContent .ui-bots-count button { padding-inline: 4px; }
  }
  .ui-bots-row button { flex: 1; min-height: 36px; padding: 6px 8px; font: 600 13px/1 var(--ui-font); color: var(--mc-choice-ink, var(--ui-ink-2)); cursor: pointer;
    background: var(--mc-choice-bg, var(--ui-2)); border: 1px solid var(--mc-choice-border, var(--ui-line)); border-radius: var(--ui-r); transition: none; white-space: nowrap; }
  .ui-bots-hint { grid-column: 1 / -1; margin: -2px 0 2px; font-size: 12px; line-height: 1.4; color: var(--ui-ink-3, rgba(245, 246, 248, .62)); }
  #bcQueueBanner {
    display: none; max-inline-size: 100%; gap: 3px; padding: 9px 14px;
    border-radius: 8px; background: rgba(17, 19, 23, .92); border: 1px solid var(--mc-line);
    color: var(--mc-ink); font: 600 14px/1.4 var(--mc-font); pointer-events: none;
  }
  #bcQueueBanner .qb-sub { font-size: 12px; font-weight: 400; color: var(--mc-ink-2); }
  #hint:not([hidden]) ~ #roomNotices #bcQueueBanner.show { display: grid; }
  body.started:not(.scoreboard-open, .touch-editing) #bcQueueBanner.show { display: grid; text-align: center; }
  body.touch-playing #bcQueueBanner { padding: 6px 12px; font-size: 13px; }`;

  let queueBanner = null;
  function ensureQueueBanner() {
    if (queueBanner || !document.body) return queueBanner;
    queueBanner = document.createElement('div');
    queueBanner.id = 'bcQueueBanner';
    queueBanner.setAttribute('role', 'status');
    queueBanner.setAttribute('aria-live', 'polite');
    queueBanner.innerHTML = '<div class="qb-title"></div><div class="qb-sub"></div>';
    document.getElementById('roomNotices').appendChild(queueBanner);
    return queueBanner;
  }

  function refreshQueueBanner(queueList, aliveBotsHint) {
    const el = ensureQueueBanner();
    if (!el) return;
    const queued = !!(typeof BC !== 'undefined' && BC.flags && BC.flags.queued && typeof net !== 'undefined' && net.mode === 'mqtt');
    el.classList.toggle('show', queued);
    if (!queued) return;
    const q = Array.isArray(queueList) ? queueList : (net.joinQueue || []);
    const pos = Math.max(1, q.indexOf(net.id) + 1);
    let aliveBots = Number.isFinite(aliveBotsHint) && aliveBotsHint > 0 ? aliveBotsHint : 0;
    if (!aliveBots && net.players) {
      for (const r of net.players.values()) if (isBotId(r.id) && r.hp > 0) aliveBots++;
    }
    el.querySelector('.qb-title').textContent = '等待入场 · 排队第 ' + pos + ' 位，共 ' + Math.max(pos, q.length) + ' 人';
    el.querySelector('.qb-sub').textContent = aliveBots > 0
      ? '场上有 ' + aliveBots + ' 名人机，阵亡后按顺序自动补位'
      : '场上已全是真人，有人离开后按顺序入场';
  }

  BC.on('queueChanged', refreshQueueBanner);
  BC.on('netStatus', () => refreshQueueBanner());
  BC.on('killfeed', () => { if (BC.flags && BC.flags.queued) refreshQueueBanner(); });

  function save() {
    if (personalSettings) return;
    try { localStorage.setItem('blockcraft.bots', JSON.stringify(config)); } catch (e) { /* ignore */ }
  }

  function setRoomOption(key, value) {
    if (!isOnlineHost()) return;
    if (key === 'roomTarget' && validTarget(value)) applyTotalTarget(value);
    else if (key === 'skill' && typeof value === 'string' && Object.hasOwn(SKILLS, value)) config.skill = value;
    else if (key==='airdrop' && typeof value==='boolean' && !modeDef().ladder) {
      config.airdrop=value;
      roomNet.save?.dirty();
    }
    else return;
    reconcileOnlineSlots();
    netMqttRoster();
    roomBeacon();
  }

  function menuRules() {
    return net.mode === 'mqtt' && !isOnlineHost() && net.botSettings || config;
  }

  function row(root, label, options, key, write) {
    const name = document.createElement('span');
    name.className = 'prep-label';
    name.textContent = label;
    const box = document.createElement('div');
    box.className = 'ui-bots-row';
    if (key === 'roomTarget') box.classList.add('ui-bots-count');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', label);
    function choose(value) {
      if (!netCanConfigure()) return;
      if (netRemoteOwner()) {
        netRequestRoomSetting(key, value).then(paint, () => toast('房间设置未生效，请重试'));
        return;
      }
      if (isOnlineHost()) setRoomOption(key, value);
      else write(value);
      paint(); save();
    }
    const buttons = options.map(([value, text]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      if (value === 'more') bindTargetDialog(b, choose);
      else {
        if (key === 'roomTarget' && value) b.setAttribute('aria-label', value + '人');
        b.addEventListener('click', () => choose(value));
      }
      box.appendChild(b);
      return [b, value];
    });
    let painted;
    const paint = () => {
      const selected = menuRules()[key];
      if (painted === selected) return;
      painted = selected;
      for (const [b, value] of buttons) {
        const more = value === 'more';
        const on = more ? selected >= 10 : selected === value;
        b.setAttribute('aria-pressed', String(on));
        if (more) b.setAttribute('aria-label', on ? '更多，当前 ' + selected + ' 人' : '更多');
      }
    };
    paint();
    root.append(name, box);
    return { name, box, paint };
  }

  function bindTargetDialog(button, choose) {
    const dialog = document.getElementById('roomTargetDialog');
    const slider = document.getElementById('roomTargetRange');
    const output = document.getElementById('roomTargetValue');
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-controls', dialog.id);
    const preview = () => {
      output.value = slider.value + ' 人';
      slider.setAttribute('aria-valuetext', output.value);
    };
    slider.addEventListener('input', preview);
    let session;
    button.addEventListener('click', () => {
      if (!netCanConfigure() || dialog.open) return;
      session = net.session;
      slider.value = Math.max(10, menuRules().roomTarget);
      preview();
      dialog.returnValue = '';
      dialog.showModal();
    });
    dialog.addEventListener('close', () => {
      const apply = dialog.returnValue === 'apply';
      dialog.returnValue = '';
      if (apply && session === net.session && validTarget(slider.valueAsNumber)) choose(slider.valueAsNumber);
    });
    BC.on('menuScreenChanged', screen => { if (dialog.open && screen !== 'play') dialog.close('cancel'); });
    BC.on('netStatus', () => {
      if (dialog.open && (!netCanConfigure() || net.session !== session)) dialog.close('cancel');
    });
  }

  function mountMenu() {
    const sheetHost = document.getElementById('prepOptions');
    const anchor = sheetHost || document.getElementById('homeModeDesc');
    if (!anchor) return false;
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
    ensureQueueBanner();
    const root = document.createElement('div');
    root.className = 'ui-bots';
    const hint = document.createElement('span');
    hint.className = 'ui-bots-hint';
    const updateHint = () => {
      const target = menuRules().roomTarget;
      const online = isOnlineHost();
      let text;
      if (netRemoteOwner()) {
        text = target ? `共 ${target} 人，空位由人机补足` : `纯真人，最多 ${NET_MAX_PEERS} 人`;
      } else if (online) {
        const { humans, bots: currentBots, queued } = onlineSlots();
        if (target <= 0) {
          text = `纯真人 ${humans}/${NET_MAX_PEERS} 人，按实际人数开局。`;
        } else {
          text = `${humans} 真人 · ${currentBots} 人机` + (queued ? ` · ${queued} 排队` : '');
        }
      } else if (!target) {
        text = `单人空场练习，联机最多 ${NET_MAX_PEERS} 人`;
      } else {
        text = `你和 ${config.count} 名人机`;
      }
      if (hint.textContent !== text) hint.textContent = text;
    };
    const seats = document.createElement('div');
    seats.className = 'prep-seats';
    root.appendChild(seats);
    const totalRow = row(
      seats,
      '对局人数',
      [...QUICK_TARGETS.map(n => [n, n ? String(n) : '纯真人']), ['more', '更多']],
      'roomTarget', applyTotalTarget
    );
    const skillRow = row(root, '人机难度', [['easy', '简单'], ['normal', '普通'], ['hard', '困难']], 'skill', (v) => { config.skill = v; });
    const choices=BC.el('div',{className:'prep-rules'});
    const drop=BC.el('button',{type:'button',id:'dropSetting',role:'switch','aria-label':'空投'},['空投',BC.el('i',{'aria-hidden':'true'})]);
    root.append(choices);
    choices.append(skillRow.box,drop);
    drop.addEventListener('click',()=>{
      if(!netCanConfigure()||modeDef().ladder)return;
      const next=menuRules().airdrop===false;
      if(netRemoteOwner())netRequestRoomSetting('airdrop',next).then(syncVisibility,()=>toast('空投设置未生效，请重试'));
      else {
        if(isOnlineHost())setRoomOption('airdrop',next);
        else config.airdrop=next;
        save();
      }
    });
    totalRow.name.appendChild(hint);
    if (sheetHost) sheetHost.prepend(root);
    else anchor.after(root);
    const syncVisibility = () => {
      const mode = typeof net !== 'undefined' ? net.mode : null;
      const show = !mode || (mode === 'mqtt' && netCanConfigure());
      root.classList.toggle('is-off', !show);
      if (show) {
        totalRow.paint();
        skillRow.paint();
        drop.hidden=!!modeDef().ladder;
        drop.setAttribute('aria-checked',String(menuRules().airdrop!==false));
        const target = menuRules().roomTarget;
        choices.hidden=!target && drop.hidden;
        choices.classList.toggle('only-drop',!target);
        skillRow.name.style.display = skillRow.box.style.display = target > 0 ? '' : 'none';
        const caption = target >= 10 ? `对局人数 · ${target} 人` : '对局人数';
        if (totalRow.name.firstChild.data !== caption) totalRow.name.firstChild.data = caption;
        updateHint();
      }
    };
    root.addEventListener('click', syncVisibility);
    document.getElementById('roomTargetDialog').addEventListener('close', syncVisibility);
    BC.on('netStatus', syncVisibility);
    BC.on('modeChanged',syncVisibility);
    syncVisibility();
    setInterval(syncVisibility, 500);
    return true;
  }

  // Round decisions can change without recreating the roster, input hooks,
  // menu or simulation timers. Pass closure dependencies explicitly.
  const roundContext = {skill,botTargetId,targetAlive,enemy,targetPos,targetHeight,visiblePoint,botRecognizes,
    isOnlineHost,activeHumans,modeDef,bots,rememberLane,share,contest,considerThrow,updateLookoutChoice,botRocketAim,
    peek,burning,holdLookout,modes,NAV_DIRS,navInside,navFloor,clearLine,plan,atGoal,sideGoal,shelter,
    underRoof,reserved,reportGoal,finishPatrol,findLookout,patrolMap,teamOf,patrolPoint,eye,
    lowCover,hidingCell,freeToHide,hideAs,findDisguise};
  function prepareRound(factory){
    const next=factory(roundContext), old={think,choosePlan,turn,pickGoal,botStanceDecision};
    if(!Object.keys(old).every(k=>typeof next[k]==='function'))throw Error('Incomplete bot module');
    function set(fns){({think,choosePlan,turn,pickGoal,botStanceDecision}=fns)}
    return {apply:()=>set(next),undo:()=>set(old)};
  }
  BC.api.bots = { list: bots, config, prepareRound, reconcileOnlineSlots, onlineSlots, admission, takeOver, leaveRoom, reserveName, setRoomOption,
    clearPractice(){if(!net.mode)clear(false)},
    crush:bot=>hurt(bot,roleOf(bot).hp,false,null,'airdrop') };
  const tryMount = setInterval(() => { if (mountMenu()) clearInterval(tryMount); }, 300);
})();
