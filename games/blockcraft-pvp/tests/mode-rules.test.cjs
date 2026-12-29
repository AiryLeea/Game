'use strict';

// Exercise the classic game scripts without starting a room, browser or renderer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const source = (file) => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
const noop = () => {};

function between(text, start, end) {
  const from = text.indexOf(start), to = text.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Missing script section: ${start} to ${end}`);
  return text.slice(from, to);
}

function declaration(file, name) {
  const text = source(file);
  return between(text, `function ${name}(`, '\n}') + '\n}';
}

function load(env, scripts) {
  return Function(...Object.keys(env), '"use strict";\n' + scripts.join('\n'))(...Object.values(env));
}

function gameWorld(seed, simulation = {}) {
  const callbacks = new Map();
  const BC = { api: {}, flags: {}, style: noop, on: (event, fn) => callbacks.set(event, fn),
    emit: (event, change) => { if (event === 'voxelChanged') callbacks.get(event)?.(change); } };
  const window = {}, net = { players: new Map(), authPlayers: new Map(), joinQueue: [], healthSid: -1 };
  const roomNet = { links: new Map() };
  let promotions = 0;
  const pos = { x: 128, y: 32, z: 128, set(x, y, z) { Object.assign(this, { x, y, z }); } };
  const random = Object.create(Math);
  let state = seed;
  random.random = () => ((state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 2 ** 32);
  const player = { pos, onGround:true, bodyHeight:1.8 };
  const game = load({
    spawnShieldActive: () => false, getFrame:()=>callbacks.get('frame'),
    BC, window, net, roomNet, roomCombat:{nextLife: id => (net.authPlayers.get(id)?.life || 0) + 1}, player, playerName: 'test', Math: random, location: { search: `?seed=${seed}` },
    localStorage: { getItem: () => null }, setInterval: noop, resetPlayerMotion: noop, CHARACTERS: { steve: {} },
    spawnVillager: noop, spawnChicken: noop, spawnCritters: noop,
    addRemote: (p) => net.players.set(p.id, p), removeRemote: (id) => net.players.delete(id),
    netAssignTeam: (p) => { p.team = 'red'; }, netMqttQueueState: noop,
    netMqttAuthority: msg => {
      if (msg.t === 'leave') {
        net.authPlayers.delete(msg.id);
        net.players.delete(msg.id);
      }
    },
    netMqttPublic: (p) => p, SPAWN_SHIELD_MS: 1000, setKd: noop, setHealth: noop, toast: noop,
    netPoseNumber: (v) => v, combatRollLifeSlots: () => { promotions++; },
    ...simulation,
  }, [
    source('00-core.js').split('/* ---------------- renderer / scene')[0], source('03-weapon-rules.js'), source('03-throw-rules.js'),
    between(source('10-textures.js'), 'const blocks =', 'const BLOCK_DEFS'),
    source('20-world.js'), source('21-structures.js'), source('15-modes.js'),
    between(source('65-destruction.js'), 'const VOXEL_DURABILITY', 'const VOXEL_DEBRIS_COLORS'),
    between(source('65-destruction.js'), 'const VOXEL_GROUND', 'function DESTRUCTION_weapon'),
    source('39-roles.js'),source('49a-stance.js'),source('60-combat.js').split('const healthFillEl')[0],
    between(source('60-combat.js'),'function rayBox(', 'function raycastRemote('),
    declaration('60-combat.js','combatSpreadValue'),
    between(source('50-player.js'),'const PW =','const player ='),
    between(source('50-player.js'),'function playerSteerSlide(', 'function playerSupportedOffset('),
    declaration('50-player.js','raycastVoxel'),
    source('22-physics.js'),
    declaration('50-player.js', 'respawn'), declaration('50-player.js', 'findSpawn'),
    ...['netIsQueued', 'netSyncQueueFlag', 'netEnterFromQueue', 'netApplyOwnState'].map((n) => declaration('90-net.js', n)),
    ...(simulation.mqtt ? ['netStoreCell','netMqttCommitCell'].map(n=>declaration('90-net.js',n)) : []),
    ...(simulation.simulateItems ? [source('61-throwables.js'), 'const itemFrame = getFrame();'] : []),
    source('95-bots.js'),
    `return { generateTerrain, getBlock, setBlock, blocks, respawn, pos: player.pos, modes: BC.api.modes,
      overlaps: b => bmOverlapsVoxels({x:b.x, y:b.y, z:b.z, w:0.30, h:1.8}),
      worldPaving, fragTerrainCells, rocketTerrainCells, durability:(x,y,z)=>voxelDurability(getBlock(x,y,z),x,y,z),
      rocketBlastCells,raycastVoxel,blastOrigin,
      material:{GRASS, DIRT, STONE, SAND, SNOW, SANDSTONE, GRAVEL, PLANKS, LOG, LEAVES, GLASS, BRICK, STONEBRICK, MUD, GOLD_ORE, DIAMOND_BLOCK},
      enter(id) { MODES_setDefinition(id); MODES_beginRound(); MODES_prepareWorld(); },
      setKills(n) { kills = n; },
      itemStep:typeof itemFrame==='function'?itemFrame:null,
      bots: BC.api.bots, botTakeHit: window.botTakeHit, peerJoined: window.__bcOnPeerJoin,
      botDied: window.__bcOnAuthDeath, net, roomNet, terrainHeight, applyOwn: netApplyOwnState };`
  ]);
  game.frame = callbacks.get('frame');
  game.event = (type, value) => callbacks.get(type)?.(value);
  game.player = player;
  game.api = BC.api;
  game.promotionCount = () => promotions;
  game.flags = BC.flags;
  game.random = random;
  return game;
}

function nicknameSession(saved, automatic) {
  const storage = new Map([['blockcraft.name', saved], ['blockcraft.autoName', automatic]]);
  const net = { id: 'me', session: 1, mode: 'mqtt', online: true, authPlayers: new Map(), players: new Map() };
  const random = Object.create(Math);
  const localStorage = {
    getItem: key => storage.get(key), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k)
  };
  const core = source('00-core.js'), player = source('50-player.js');
  return load({ net, player:{}, Math: random, storage, localStorage, window: {}, BC: { emit: noop }, nameInput: {},
    netIsBotId: id => id.startsWith('bot_') }, [
    between(core, 'function safeName(', 'const AIR ='),
    between(player, "let charKey =", 'function buildAvatar('),
    ...['setPlayerName', 'drawHumanName', 'resolveDefaultName'].map(n => declaration('50-player.js', n)),
    `return { net, storage, random: Math, pool: RANDOM_NAMES, drawHumanName, setPlayerName, resolveDefaultName,
      get name() { return playerName; }, get automatic() { return playerNameAuto; } };`
  ]);
}

test('the 32 shared names are reachable, distinct and five characters; only retired automatic names migrate', () => {
  const retired = '往日昵称';
  const user = nicknameSession(retired);
  assert.equal(user.name, retired);
  assert.equal(user.automatic, false);
  assert.equal(user.pool.length, 32);
  assert.ok(user.pool.every(name => /^\p{Script=Han}{5}$/u.test(name)));
  const choices = new Set();
  for (let i=0; i<32; i++) {
    user.random.random = () => (i+.5)/32;
    choices.add(user.drawHumanName());
  }
  assert.equal(choices.size, 32);
  const old = nicknameSession(retired, retired);
  assert.ok(choices.has(old.name));
  assert.equal(old.storage.get('blockcraft.name'), old.name);
  assert.equal(old.storage.get('blockcraft.autoName'), old.name);
  assert.equal(nicknameSession(old.name, old.name).name, old.name);
  assert.equal(nicknameSession(old.name).automatic, false);
});

test('custom names outrank defaults, and a full room can swap with a bot without taking another human name', async () => {
  const s = nicknameSession(), { net, pool } = s;
  const self = { id: 'me', name: s.name, autoName: true };
  const guest = { id: 'guest', name: s.name, autoName: false };
  net.authPlayers.set(self.id,self); net.authPlayers.set(guest.id,guest);
  const spare = pool.find(n => n !== s.name);
  for (const [i,name] of pool.entries()) if (name!==s.name && name!==spare) {
    net.authPlayers.set('bot_'+i,{id:'bot_'+i,name});
  }
  s.resolveDefaultName([...net.authPlayers.values()]);
  await Promise.resolve();
  assert.equal(s.name,spare);
  self.name=s.name;
  const next=s.drawHumanName();
  assert.ok(pool.includes(next) && next!==s.name && next!==guest.name);
  s.setPlayerName(guest.name,false);
  self.name=guest.name;
  s.resolveDefaultName([guest,self]);
  await Promise.resolve();
  assert.equal(s.name,guest.name);
  assert.ok(!s.storage.has('blockcraft.autoName'));
});

test('a real flat grass patch loses one layer per impact, down through soil and rock', () => {
  const g = gameWorld(7);
  g.generateTerrain(); g.enter('ffa');
  const {GRASS, DIRT, STONE} = g.material;
  assert.equal(g.getBlock(35,27,193),GRASS);
  const excavate = (y) => {
    const cells = g.fragTerrainCells([35.5,y+1.02,193.5]);
    assert.equal(cells.length,9);
    assert.ok(cells.every(p=>p.y===y));
    for (const p of cells) g.setBlock(p.x,p.y,p.z,0);
  };
  excavate(27);
  assert.equal(g.getBlock(35,26,193),DIRT);
  for (let y=26;y>=23;y--) excavate(y);
  assert.equal(g.getBlock(35,22,193),STONE);
  excavate(22);
  assert.equal(g.getBlock(35,22,193),0);
  assert.ok(g.getBlock(35,21,193));
  assert.equal(g.durability(35,0,193),0);
});

test('RPG: a real terrain patch loses one exposed layer; all six faces respect paving and protected materials',()=>{
  const g=gameWorld(7);g.generateTerrain();g.enter('ffa');
  const floor={x:35,y:27,z:193,nx:0,ny:1,nz:0};
  for(let y=27;y>=25;y--){
    const cells=g.rocketTerrainCells({...floor,y});
    assert.equal(cells.length,9);
    for(const p of cells){assert.equal(p.y,y);g.setBlock(p.x,p.y,p.z,0)}
  }
  for(const axis of ['x','y','z'])for(const n of [-1,1]){
    const hit={x:82,y:58,z:86,nx:0,ny:0,nz:0,['n'+axis]:n};
    for(let x=80;x<=84;x++)for(let y=56;y<=60;y++)for(let z=84;z<=88;z++){
      const depth=({x,y,z}[axis]-hit[axis])*n;
      g.setBlock(x,y,z,depth>0?0:g.material.PLANKS);
    }
    const face=g.rocketTerrainCells(hit);
    assert.equal(face.length,9);
    assert.ok(face.every(p=>p[axis]===hit[axis]));
    for(const type of ['STONEBRICK','BRICK','GOLD_ORE','DIAMOND_BLOCK']){
      g.setBlock(hit.x,hit.y,hit.z,g.material[type]);
      assert.deepEqual(g.rocketTerrainCells(hit),[]);
    }
  }
  assert.deepEqual(g.rocketTerrainCells({...floor,y:0}),[]);
});

test('RPG: a direct leaf collision returns removable cells',()=>{
  const g=gameWorld(7);g.generateTerrain();g.enter('ffa');
  const {LEAVES}=g.material;
  for(let x=80;x<=82;x++)for(let y=56;y<=58;y++)for(let z=84;z<=86;z++)g.setBlock(x,y,z,LEAVES);
  const hit=g.raycastVoxel(12,{x:75.5,y:58.25,z:83.25},{x:6/Math.sqrt(41),y:-1/Math.sqrt(41),z:2/Math.sqrt(41)});
  assert.deepEqual([hit.x,hit.y,hit.z,hit.nx],[80,57,84,-1]);
  const straight=g.raycastVoxel(12,{x:75.5,y:57.5,z:85.5},{x:1,y:0,z:0});
  const cells=g.rocketTerrainCells(straight);
  assert.equal(cells.length,9);
  assert.ok(cells.every(p=>p.x===80&&g.getBlock(p.x,p.y,p.z)===LEAVES));
  const edge=g.rocketTerrainCells(hit,g.blastOrigin({x:80,y:57.5,z:84.75},hit));
  assert.deepEqual(edge,cells.filter(p=>p.z<86));
  for(const p of edge)g.setBlock(p.x,p.y,p.z,0);
  assert.equal(g.getBlock(81,57,84),LEAVES);
});

test('RPG: a protected wall hides the nearest leaves; a visible second face still opens',()=>{
  const g=gameWorld(7),{BRICK,LEAVES,PLANKS}=g.material;
  const from=[50.8,55.5,50.5];
  for(let z=49;z<=51;z++)for(let y=54;y<=56;y++)g.setBlock(51,y,z,BRICK);
  g.setBlock(52,55,50,LEAVES);
  assert.deepEqual(g.rocketBlastCells(from),[]);
  // A wall return conceals an entire column of the wooden face.
  for(let x=49;x<=51;x++)for(let y=54;y<=56;y++)for(let z=52;z<=53;z++)g.setBlock(x,y,z,PLANKS);
  const layer=g.rocketBlastCells(from);
  assert.deepEqual(layer, [49,50].flatMap(x=>[54,55,56].map(y=>({x,y,z:52}))));
  assert.equal(g.rocketBlastCells([50.5,61,50.5]).length,0);
  assert.deepEqual(g.rocketTerrainCells({x:51,y:55,z:50,nx:-1,ny:0,nz:0}),[]);
});

test('RPG: buried soil opens only on the exposed side; paving, spawn and another layer are safe',()=>{
  const g=gameWorld(7);g.generateTerrain();g.enter('ffa');
  for(const type of [g.material.DIRT,g.material.STONE,g.material.GRASS]){
    for(let x=35;x<37;x++)for(let y=51;y<=54;y++)for(let z=192;z<=194;z++)g.setBlock(x,y,z,type);
    const side={x:35,y:52,z:193,nx:-1,ny:0,nz:0};
    const layer=g.rocketTerrainCells(side);
    assert.deepEqual(layer,[192,193,194].flatMap(z=>[51,52,53].map(y=>({x:35,y,z}))));
    assert.deepEqual(g.rocketTerrainCells({...side,y:51,nx:0,ny:-1}),[]);
  }
  for(const key of g.worldPaving){
    const x=key%256,y=key>>>16,z=(key>>>8)%256;
    assert.deepEqual(g.rocketTerrainCells({x,y,z,nx:0,ny:1,nz:0}),[]);
  }
  assert.deepEqual(g.rocketBlastCells([35.5,28.01,193.5]),g.rocketTerrainCells({x:35,y:27,z:193,nx:0,ny:1,nz:0}));
});

test('a generated wooden village house can lose its walls, windows and roof but keeps its floor and foundation', () => {
  const g = gameWorld(7);
  g.generateTerrain(); g.enter('ffa');
  const {PLANKS, GLASS, SANDSTONE, MUD} = g.material;
  // A real house at a chunk boundary, including all four sides of its raised rim.
  for (const [x,y,z,type] of [[48,26,212,PLANKS], [48,27,212,GLASS], [50,30,213,PLANKS],
    [47,31,212,PLANKS], [53,31,212,PLANKS], [50,31,210,PLANKS], [50,31,216,PLANKS],
    [48,25,212,SANDSTONE], [48,24,212,MUD]]) {
    const removable = type === PLANKS || type === GLASS;
    assert.equal(g.getBlock(x,y,z),type);
    assert.equal(g.durability(x,y,z)>0,removable);
    const cells = g.fragTerrainCells([x+.5,y+.5,z+.5]);
    assert.equal(cells.some(p=>p.x===x && p.y===y && p.z===z),removable);
  }
});

test('a house on a slope does not inherit protection from a neighbouring floor it replaced', () => {
  const g = gameWorld(1);
  g.generateTerrain(); g.enter('tdm');
  for (let z = 188; z <= 191; z++) {
    assert.equal(g.getBlock(46,26,z),g.material.PLANKS);
    assert.ok(g.durability(46,26,z)>0);
    assert.equal(g.getBlock(46,25,z),g.material.SANDSTONE);
    assert.equal(g.durability(46,25,z),0);
  }
});

test('ordinary cover and natural gravel break; generated paving, bridge planks and masonry stay intact', () => {
  const g=gameWorld(7);
  g.generateTerrain();g.enter('tdm');
  const m=g.material;
  const canRemove=(x,y,z)=>g.fragTerrainCells([x+.5,y+1.02,z+.5]).some(p=>p.x===x&&p.y===y&&p.z===z);
  for(const name of ['GRASS','DIRT','STONE','SAND','SNOW','SANDSTONE','GRAVEL','PLANKS','LOG','BRICK','STONEBRICK','MUD','GOLD_ORE','DIAMOND_BLOCK']){
    const allowed=!['BRICK','STONEBRICK','MUD','GOLD_ORE','DIAMOND_BLOCK'].includes(name);
    g.setBlock(35,27,193,m[name]);
    assert.equal(g.durability(35,27,193)>0,allowed,name);
    assert.equal(canRemove(35,27,193),allowed,name);
  }
  const found=new Set();
  for(const index of g.worldPaving){
    const x=index%256, y=index>>>16, z=(index>>>8)%256, type=g.getBlock(x,y,z);
    if(![m.PLANKS,m.GRAVEL,m.SANDSTONE].includes(type)||found.has(type))continue;
    assert.equal(g.durability(x,y,z),0);
    assert.equal(canRemove(x,y,z),false);
    found.add(type);
  }
  assert.ok(found.has(m.GRAVEL));
  assert.ok(found.has(m.PLANKS),'fixture must include a wooden bridge');
  g.enter('moon');
  const a=g.modes.arena, cx=Math.floor(a.cx),cz=Math.floor(a.cz);
  for(const [dx,h,dz] of [[0,0,9],[11,4,16],[0,8,9],[33,1,16]]){
    const cell=[cx+dx,a.floor+h,cz+dz];
    assert.ok(g.getBlock(...cell));
    assert.equal(g.durability(...cell),0);
    assert.equal(canRemove(...cell),false);
  }
  g.enter('lockdown');
  assert.equal(g.durability(cx,a.floor,cz+9),0);
  assert.ok(g.durability(cx,a.floor+1,cz+25)>0,'wooden crate is still destructible');
});

test('lobby separates the host, playing humans, bots and queue from disconnected reservations', () => {
  const { bots, net, roomNet } = gameWorld(7);
  net.id = 'host';
  bots.config.roomTarget = 4;
  for (const id of ['host', 'guest', 'bot_one', 'bot_two', 'waiting', 'disconnected']) {
    net.authPlayers.set(id, { id, hp:100, queued:id==='waiting' });
  }
  roomNet.links.set('guest', {open:true});
  roomNet.links.set('waiting', {open:true});
  assert.deepEqual(bots.onlineSlots(), {humans:2, bots:2, queued:1, atTarget:true, deadBot:null});
  net.authPlayers.get('bot_one').hp = 0;
  assert.equal(bots.onlineSlots().deadBot.id, 'bot_one');
  bots.config.roomTarget = 0;
  assert.equal(bots.onlineSlots().atTarget, false);
});

test('a full human room rejects newcomers and honours the existing queue after the last bot leaves', async () => {
  const g = gameWorld(7), {net, bots, roomNet} = g;
  Object.assign(net,{id:'host',hostId:'host',mode:'mqtt',online:true,authorityReady:true});
  bots.takeOver({roomTarget:2,skill:'hard'});
  function add(id) {
    const p = {id, name:id, hp:150, life:1, x:90,y:30,z:60,weapon:'rifle'};
    net.authPlayers.set(id,p);roomNet.links.set(id,{open:true});
    return p;
  }
  add('host');
  const bot=add('bot_1');
  bots.reconcileOnlineSlots();
  assert.equal(bots.admission(),'queue');
  g.peerJoined(add('first'));g.peerJoined(add('second'));
  assert.deepEqual(net.joinQueue,['first','second']);
  bot.hp=0;g.botDied(bot);await Promise.resolve();
  bots.reconcileOnlineSlots();
  assert.equal(bots.admission(),'full');
  assert.deepEqual(net.joinQueue,['second']);
  assert.equal(net.authPlayers.get('first').queued,false);
  net.authPlayers.delete('first');
  bots.reconcileOnlineSlots();
  assert.deepEqual(net.joinQueue,[]);
  assert.equal(net.authPlayers.get('second').queued,false);
  assert.equal(bots.onlineSlots().bots,0);
  bots.leaveRoom();
  assert.equal(bots.config.roomTarget,6);
  assert.equal(bots.config.skill,'normal');
});

test('32 seats: a full bot game still admits waiting humans and promotes in order', async () => {
  const { pool }=nicknameSession();
  const g = gameWorld(7,{playerName:pool[0]}), {net,bots,roomNet} = g;
  g.generateTerrain();g.enter('ffa');
  Object.assign(net,{id:'host',hostId:'host',mode:'mqtt',online:true,authorityReady:true});
  function human(id) {
    const p={id,name:id,hp:150,life:1,x:90,y:30,z:60,weapon:'rifle'};
    net.authPlayers.set(id,p);roomNet.links.set(id,{open:true});return p;
  }
  human('host').name=pool[0];
  bots.takeOver({roomTarget:32,skill:'normal'});
  bots.reconcileOnlineSlots();
  assert.equal(bots.list.size,31);
  const names=[...bots.list.values()].map(b=>b.name);
  assert.deepEqual(new Set([pool[0],...names]),new Set(pool));
  for(let i=0;i<31;i++) {
    const waiting=human('wait'+i);
    waiting.name=names[i];
    g.peerJoined(waiting);
    bots.reserveName(waiting.name);
  }
  assert.equal(net.authPlayers.size,63);
  assert.equal(bots.onlineSlots().queued,31);
  const victim=net.authPlayers.get('bot_31');
  victim.hp=0;g.botDied(victim);await Promise.resolve();
  bots.reconcileOnlineSlots();
  assert.equal(net.authPlayers.get('wait0').queued,false);
  assert.equal(net.joinQueue[0],'wait1');
  assert.equal(bots.onlineSlots().humans,2);
  assert.equal(bots.onlineSlots().bots,30);
  const active=[...net.authPlayers.values()].filter(r=>!r.queued);
  assert.equal(new Set(active.map(r=>r.name)).size,32);
  assert.equal(net.authPlayers.get('wait0').name,names[0]);
  bots.takeOver({roomTarget:17,skill:'normal'});
  assert.equal(bots.config.roomTarget,17);
  for(const roomTarget of [9,10.5,33])bots.takeOver({roomTarget,skill:'normal'});
  assert.equal(bots.config.roomTarget,17);
  bots.leaveRoom();
  assert.equal(bots.config.roomTarget,6);
});

test('1V31 uses the FFA terrain, keeps all 31 bots together and restores ordinary practice', () => {
  const g = gameWorld(314159);
  g.generateTerrain();
  g.enter('ffa');
  const terrain = g.blocks.slice(), saved = {...g.bots.config};
  g.enter('moon');
  g.flags.solo31 = true;
  g.enter('ffa');
  g.frame(0, 0, true);
  assert.equal(g.modes.arena.active, false);
  assert.ok(g.blocks.every((v, i) => v === terrain[i]));
  assert.equal(g.modes.localTeam, 'red');
  assert.equal(g.bots.list.size, 31);
  for (const id of g.bots.list.keys()) assert.equal(g.modes.teamFor(id), 'blue');
  const [first, second] = g.bots.list.values();
  first.shieldUntil = 0;
  const hp = first.hp;
  g.botTakeHit(first.id, 10, false, 'rifle', second);
  assert.equal(first.hp, hp);
  g.botTakeHit(first.id, 10, false, 'rifle');
  assert.equal(first.hp, hp - 10);
  g.bots.clearPractice();
  g.flags.solo31 = false;
  g.enter('ffa');
  g.frame(0, 0, true);
  assert.deepEqual(g.bots.config, saved);
  assert.equal(g.bots.list.size, saved.count);
  assert.equal(g.modes.localTeam, null);
  assert.equal(g.modes.matchState().scoreToWin, 20);
});

test('1V31 keeps scoring past both normal limits and still rejects duplicate events', () => {
  const g = gameWorld(7);
  g.flags.solo31 = true;
  g.enter('ffa');
  g.frame(0, 0, true);
  const m = g.modes, round = m.matchState().round;
  const score = i => m.recordKill('', 'test', 'bot_1', '', {killId: 'challenge-' + i});
  for (let i = 1; i <= 10001; i++) assert.equal(score(i), true);
  assert.equal(score(10001), false);
  for (let i = 1; i <= 81; i++) {
    assert.equal(m.recordKill('bot_1', '', '', 'test', {killId: 'bot-' + i}), true);
  }
  const state = m.matchState();
  assert.deepEqual([state.red, state.blue, state.winnerId, state.round], [10001, 81, null, round]);
  g.flags.solo31 = false;
  g.enter('tdm');
  assert.deepEqual([m.scores.red, m.scores.blue], [0, 0]);
  assert.equal(m.matchState().scoreToWin, 40);
});

// Independent route search on the generated voxel map. Reach the central fighting
// lanes on foot with standing clearance, one-block climbs and ordinary drops.
function reachesFight(game, spawn) {
  const { arena } = game.modes;
  const start = [Math.floor(spawn.x), Math.floor(spawn.y), Math.floor(spawn.z)];
  const queue = [start], visited = new Set([String(start)]);
  const solid = (x, y, z) => ![0, 10].includes(game.getBlock(x, y, z));
  for (let i = 0; i < queue.length; i++) {
    const [x, y, z] = queue[i];
    if (Math.hypot(x + 0.5 - arena.cx, z + 0.5 - arena.cz) <= arena.radius * 0.30) return true;
    for (const [nx, nz] of [[x - 1, z], [x + 1, z], [x, z - 1], [x, z + 1]]) {
      if (!arena.contains(nx + 0.5, nz + 0.5)) continue;
      for (const ny of [y, y + 1, y - 1, y - 2, y - 3]) {
        if (!solid(nx, ny - 1, nz) || ny > y && solid(x, y + 2, z)) continue;
        let clear = true;
        for (let h = ny; h <= Math.max(y, ny) + 1; h++) if (solid(nx, h, nz)) clear = false;
        const key = [nx, ny, nz];
        if (clear && !visited.has(String(key))) { visited.add(String(key)); queue.push(key); }
      }
    }
  }
  return false;
}

for (const seed of [20261104, 0, 314159, 7, 20261209, 4294967295]) {
  test(`all modes: spawn, route to combat and bot boundary, seed ${seed}`, () => {
    const g = gameWorld(seed);
    g.generateTerrain();
    const openWorld = g.blocks.slice();
    for (const def of g.modes.MODES) {
      g.enter(def.id);
      g.frame(0, 0, true);
      const arena = g.modes.arena;
      assert.equal(arena.active, def.locked, def.id);
      for (const team of def.teams ? ['red', 'blue'] : [null]) {
        const spot = g.modes.respawnPoint(team);
        assert.ok(g.modes.canSpawnAt(spot.x, spot.y, spot.z), `${def.id}: invalid player spawn`);
        if (arena.active) {
          assert.equal(Math.floor(spot.y), arena.floor + 1, `${def.id}: spawned above/below the play surface`);
          assert.ok(reachesFight(g, spot), `${def.id}/${team}: stranded player`);
          if (def.teams) {
            assert.ok((spot.x - arena.cx) * (team === 'red' ? -1 : 1) > 0);
            const dir = team === 'red' ? 1 : -1;
            for (const sign of [-1, 1]) for (let i = 0; i <= 8; i++) {
              const x = spot.x + dir * i, z = spot.z + sign * 5;
              assert.ok(g.getBlock(x, arena.floor, z) && !g.getBlock(x, arena.floor + 1, z) &&
                !g.getBlock(x, arena.floor + 2, z), `${def.id}: blocked exit on ${team}`);
            }
          }
        }
      }
      const bot = g.bots.list.values().next().value;
      for (const b of g.bots.list.values()) {
        assert.ok(g.modes.canUseWeapon(b.weapon) && b.weapon !== 'knife', `${def.id}: invalid bot loadout ${b.weapon}`);
      }
      if (def.id === 'tdm') {
        bot.shieldUntil = 0;
        const before=bot.hp;
        g.botTakeHit(bot.id, 30, false, 'pistol');
        assert.equal(bot.hp, before-30);
      }
      if (!def.locked) continue;
      for (const b of g.bots.list.values()) {
        assert.ok(arena.contains(b.x, b.z), `${def.id}: bot born outside`);
        assert.ok(reachesFight(g, b), `${def.id}: bot stranded at ${b.x},${b.y},${b.z}`);
        b.thinkAt = Infinity;
        b.target = null;
      }
      // Walk outward above the wall; block collisions alone cannot pass this test.
      Object.assign(bot, { x: arena.cx + arena.radius - 2.61, y: 70, z: arena.cz,
        goal: { x: 255, z: arena.cz }, thinkAt: Infinity, target: null });
      g.frame(0.05, 20, true);
      assert.ok(bot.x <= arena.cx + arena.radius - 2.6 + 1e-8, `${def.id}: bot crossed perimeter`);
      g.respawn({ x: 2, y: 50, z: 2 });
      assert.ok(reachesFight(g, g.pos), `${def.id}: fallback respawn outside the fight`);
    }
    g.enter('tdm');
    assert.ok(g.blocks.every((b, i) => b === openWorld[i]), 'switching through all arenas changed the open map');
  });
}

// Use the actual voxel grid, perception, movement and damage. Only presentation
// and the clock are replaced. The player stands 24 blocks away, one level down.
function botScene(count = 1, mode = 'ffa', simulateItems = false) {
  let now = 10000;
  const shots = [], damage = [];
  class Vector3 {
    constructor(x=0,y=0,z=0){this.set(x,y,z);}
    set(x,y,z){Object.assign(this,{x,y,z});return this;}
    length(){return Math.hypot(this.x,this.y,this.z);}
    normalize(){const d=Math.hypot(this.x,this.y,this.z)||1;return this.set(this.x/d,this.y/d,this.z/d);}
  }
  const g=gameWorld(7,{performance:{now:()=>now},THREE:{Vector3},simulateItems,
    playTone:noop, combatBodyHeight:p=>p.bodyHeight, playerBodyHeight:()=>g.player.bodyHeight,
    playerEyeHeight:()=>1.62, DESTRUCTION_queueRemesh:noop,
    handleNet:m=>{if(m.t==='shot')shots.push(m);},applyDamage:n=>damage.push(n),addTracer:noop});
  g.bots.config.count=count;
  g.enter(mode);
  for(let x=67;x<=133;x++)for(let z=66;z<=138;z++){
    g.setBlock(x,63,z,3);
    if(z<=102)g.setBlock(x,64,z,3);
  }
  g.pos.set(100.5,64,124.5);
  g.frame(0,0,true);
  const list=[...g.bots.list.values()], b=list[0];
  for(const [i,actor] of list.entries())Object.assign(actor,{x:100.5+i*5,y:65,z:100.5,vy:0,
    yaw:Math.PI,pitch:0,weapon:'rifle',ammo:30,grounded:true,onGround:true,target:null,
    jumpAt:Infinity,strafeAt:Infinity,strafe:0,goal:null,nav:null,thinkAt:0,shieldUntil:0,cool:0});
  const wall=height=>{
    for(let x=67;x<=133;x++)for(let y=64;y<=68;y++)g.setBlock(x,y,112,y<64+height?3:0);
  };
  const tick=(n=1)=>{for(let i=0;i<n;i++){
    now+=1000/60;
    g.itemStep?.(1/60,now,true);
    g.frame(1/60,now,true);
  }};
  return {g,b,list,tick,wall,shots,damage,now:()=>now};
}

test('RPG bots: actual sightings lead a runner, aim between two enemies, and keep the reload timer',()=>{
  const {g,b,tick,shots,list,now}=botScene(2);
  const flights=[];
  g.api.rockets={launch:(owner,uid,from,dir)=>{flights.push({uid,from,dir});return {uid}}};
  Object.assign(b,{weapon:'rpg',cool:Infinity,character:'cj',ammo:1});
  const second=list[1];
  Object.assign(second,{x:111.5,z:124.5,y:64,cool:Infinity,thinkAt:Infinity});
  tick();
  g.pos.x+=.3;b.thinkAt=0;tick();
  assert.ok(b.rocketAim.x>g.pos.x);
  second.x=g.pos.x+2.5;b.thinkAt=0;tick();
  assert.ok(b.rocketAim.group);
  assert.ok(Math.abs(b.rocketAim.x-(g.pos.x+second.x)/2)<.1);
  b.cool=0;b.reactAt=0;b.throwAt=Infinity;b.thinkAt=Infinity;
  for(let i=0;i<30&&!flights.length;i++)tick();
  assert.equal(flights.length,1);
  assert.equal(shots.filter(s=>s.weapon==='rpg').length,1);
  assert.equal(b.reloadUntil-now(),2000);
  tick(100);assert.equal(flights.length,1);
});

test('RPG bots only breach near their last sighting and keep their stand-off despite contact fuses',()=>{
  const {g,b,tick,shots}=botScene();
  g.api.rockets={launch:()=>({})};
  Object.assign(b,{weapon:'rpg',cool:Infinity,ammo:1});
  tick();
  assert.ok(b.target);
  for(let y=64;y<=67;y++)g.setBlock(100,y,122,g.material.PLANKS);
  b.thinkAt=0;tick();
  assert.equal(b.target,null);
  assert.ok(b.rocketAim?.breach);
  g.pos.x+=8;b.thinkAt=0;g.player.form=2;tick();
  assert.equal(b.rocketAim.x,100.5);
  for(let y=64;y<=67;y++)g.setBlock(100,y,122,g.material.STONEBRICK);
  b.thinkAt=0;tick();assert.equal(b.rocketAim,null);
  g.player.form=0;g.pos.set(b.x,65,b.z+3);
  b.cool=0;b.thinkAt=0;tick();
  assert.equal(b.rocketAim,null);
  assert.equal(shots.length,0);
});

test('a hurt bot stays upright on open terrain and uses the lower posture only behind a low edge',()=>{
  const {g,b,tick,now}=botScene();
  Object.assign(b,{character:'cj',hp:40,cool:Infinity,damagedAt:now(),yaw:0});
  g.player.form=2;
  for(let i=0;i<120;i++){b.thinkAt=0;tick();assert.equal(b.prone,0)}
  Object.assign(b,{x:100.5,y:65,z:100.5,grounded:true,thinkAt:0,vy:0,
    lastSeenPos:{x:100.5,y:65,z:109.5,height:1.8},lastSeenAt:now(),
    plan:{type:'cover',point:{x:100.5,y:65,z:100.5},until:now()+1800}});
  g.setBlock(100,65,101,3);
  tick(24);
  assert.equal(b.prone,1);
  g.setBlock(100,65,101,0);
  tick(48);
  assert.equal(b.prone,0);
  assert.equal(b.crawl,0);
});

function hidingScene() {
  const scene=botScene(1,'ffa',true),{g,b,tick,now}=scene;
  g.player.form=2;
  Object.assign(b,{character:'steve',hp:50,damagedAt:now(),yaw:0,lookUntil:now()+3000});
  scene.tryHide=()=>{
    for(let i=0;i<20 && !b.form && !b.plan;i++){b.thinkAt=b.nextHide=0;tick()}
  };
  return scene;
}

test('a mimic fills an existing stone recess immediately, even with a different first neighbour',()=>{
  const {g,b,tryHide}=hidingScene();
  g.setBlock(101,65,100,1);
  for(const [x,z] of [[99,100],[100,99],[100,101]])g.setBlock(x,65,z,3);
  tryHide();
  assert.deepEqual([b.form,b.tile,b.y,b.height],[1,3,65,1]);
  assert.equal(g.getBlock(100,64,100),3);
});

test('a mimic walks into a nearby hole rather than cutting a second one',()=>{
  const {g,b,tryHide,tick}=hidingScene();
  g.setBlock(102,64,100,0);
  tryHide();
  assert.equal(b.plan?.type,'hide');
  assert.ok(b.x<101);
  tick(90);
  assert.deepEqual([b.form,b.tile,b.x,b.y,b.z],[1,3,102.5,64,100.5]);
  assert.equal(g.getBlock(100,64,100),3);
});

test('a mimic replaces one real surface cell; it stays open after release and resets on a new round',()=>{
  const {g,b,tryHide}=hidingScene();
  tryHide();
  assert.deepEqual([b.form,b.tile,b.y,b.height],[1,3,64,1]);
  assert.equal(g.getBlock(100,64,100),0);
  assert.equal(g.getBlock(100,63,100),3);
  g.botTakeHit(b.id,5,false,'rifle');
  assert.equal(b.form,0);
  assert.equal(g.getBlock(100,64,100),0);
  assert.equal(g.api.throwables.digDisguise(100,0,100,3),false);
  g.enter('ffa');
  assert.equal(g.getBlock(100,64,100),3);
});

test('paving cannot be dug for disguise, nor does a lone cube pop up on the flat surface',()=>{
  const {g,b,tryHide}=hidingScene();
  g.worldPaving.add((64*256+100)*256+100);
  tryHide();
  assert.equal(b.form,0);
  assert.equal(g.getBlock(100,64,100),3);
});

test('only the room authority commits the disguise edit, with the real cell and generation',()=>{
  const edits=[];
  const g=gameWorld(7,{simulateItems:true,mqtt:{editSerial:0},netMqttAuthority:e=>edits.push(e)});
  const {net}=g;
  net.editHistory=new Map();
  Object.assign(net,{mode:'mqtt',hostId:'a',id:'b',online:true,authorityReady:true,generation:7,epoch:'room'});
  g.setBlock(30,24,30,3);
  g.setBlock(30,25,30,3);
  assert.equal(g.api.throwables.digDisguise(30,25,30,3),false);
  assert.equal(edits.length,0);
  net.id='a';
  assert.equal(g.api.throwables.digDisguise(30,25,30,3),true);
  assert.deepEqual(edits,[{t:'edit',x:30,y:25,z:30,b:0,generation:7,epoch:'room',sid:1}]);
  assert.deepEqual(net.editHistory.get('30,25,30'),edits[0]);
});

test('a team splits a sighting into distinct searches, with no target lock for the responders',()=>{
  const {g,list,tick}=botScene(7,'tdm');
  const [b]=list;
  for(const other of list){
    other.cool=Infinity;
    if(other===b)continue;
    other.yaw=0;
    if(g.modes.teamFor(other.id)!==g.modes.teamFor(b.id))other.shieldUntil=other.thinkAt=Infinity;
  }
  tick(3);
  const responders=list.filter(m=>m.cue?.type==='team');
  assert.equal(responders.length,3);
  assert.ok(responders.every(m=>m.plan?.type==='search'&&!m.target));
  assert.equal(new Set(responders.map(m=>[m.plan.point.x,m.plan.point.z].join(','))).size,3);
});

test('unprompted search on the real map reaches outer sectors, interiors and upper floors',()=>{
  let now=10000;
  const g=gameWorld(7,{performance:{now:()=>now},spawnShieldActive:()=>true,playerEyeHeight:()=>1.62,
    playerBodyHeight:()=>1.8,combatBodyHeight:p=>p.bodyHeight,handleNet:noop});
  g.generateTerrain();
  g.flags.solo31=true;
  g.enter('ffa');
  g.frame(0,now,true);
  for(const b of g.bots.list.values())b.cool=Infinity; // Isolate movement from decoy effects.
  const reached=new Set();
  let room=false,high=false;
  for(let n=0;n<1200;n++){
    g.frame(.05,now+=50,true);
    for(const b of g.bots.list.values()){
      if(Math.max(Math.abs(b.x-128),Math.abs(b.z-128))>91)
        reached.add(Math.floor(b.x/32)+','+Math.floor(b.z/32));
      if(!b.goal || Math.hypot(b.goal.x-b.x,b.goal.y-b.y,b.goal.z-b.z)>1.5)continue;
      if(b.goal.kind==='room' && [2,3,4,5,6].some(h=>g.getBlock(b.x,Math.round(b.y)+h,b.z)))room=true;
      if(b.goal.kind==='high')high=true;
    }
    if(reached.size>=8 && room && high)break;
  }
  assert.ok(reached.size>=8,`only ${reached.size} distant sectors reached`);
  assert.ok(room,'no building reached');
  assert.ok(high,'no tower reached');
});

test('lookout decisions follow personality once per acquisition, including a second identical drop',()=>{
  const {g,list,tick}=botScene(3);
  g.player.form=2;
  for(const b of list)Object.assign(b,{shieldUntil:Infinity,weapon:'sniper',cool:Infinity,character:'cj'});
  const choices=()=>Object.fromEntries(list.map(b=>[b.style.name,b.lookoutChoice?.go]));
  const sample=value=>{
    g.random.random=()=>value;
    for(const b of list)b.thinkAt=0;
    tick();
  };
  sample(.20);
  assert.deepEqual(choices(),{push:false,guard:true,roam:true});
  for(let i=0;i<360;i++)sample(i%2?.01:.99);
  assert.deepEqual(choices(),{push:false,guard:true,roam:true});
  for(const b of list){b.weapon='tianfa';b.gear={stamp:1}}
  sample(.45);
  assert.deepEqual(choices(),{push:false,guard:true,roam:false});
  for(const b of list)b.gear={stamp:2};
  sample(.75);
  assert.deepEqual(choices(),{push:false,guard:false,roam:false});
  sample(.01);
  assert.deepEqual(choices(),{push:false,guard:false,roam:false});
  for(const b of list)b.gear={stamp:3};
  sample(.19);
  assert.deepEqual(choices(),{push:true,guard:true,roam:true});
});

for(const [mode,item] of [['ffa','sniper'],['moon','tianfa']]){
  test(`${item}: walks up to a lookout, lies down there and stands up after changing equipment`,()=>{
    let now=10000,hidden=true;
    const g=gameWorld(7,{performance:{now:()=>now},spawnShieldActive:()=>hidden,
      playerBodyHeight:()=>1.8,combatBodyHeight:p=>p.bodyHeight,handleNet:noop});
    g.generateTerrain();
    g.enter(mode);
    g.bots.config.count=1;
    g.frame(0,now,true);
    const b=g.bots.list.values().next().value;
    const {cx,cz,floor}=g.modes.arena;
    const start=mode==='moon' ? {x:cx+35,y:floor+1,z:cz+16} : {x:29.5,y:32,z:143.5};
    Object.assign(b,start,{grounded:true,onGround:true,vy:0,weapon:item,thinkAt:0,goal:null,
      nav:null,cool:Infinity,ammo:5,character:'cj'});
    g.random.random=()=>.1;
    const tick=()=>g.frame(.05,now+=50,true);
    for(let i=0;i<600 && b.crawl<1;i++){
      const y=b.y;
      tick();
      assert.ok(b.y-y<=1.01,'climbed without a step');
      if(b.prone)assert.ok(b.y>=start.y+3,'lay down on the approach');
    }
    assert.equal(b.crawl,1,JSON.stringify([b.x,b.y,b.z,b.plan?.point,b.goal]));
    const at=[b.x,b.y,b.z];
    for(let i=0;i<40;i++)tick();
    assert.deepEqual([b.x,b.y,b.z],at);
    assert.equal(g.net.players.get(b.id).prone,1);
    assert.ok(Math.abs(g.net.players.get(b.id).height-.6)<1e-6);
    const view=b.plan.point.view;
    g.pos.set(view.x,view.y,view.z);
    hidden=false;
    for(let i=0;i<16;i++)tick();
    assert.equal(b.target,'player');
    assert.deepEqual([b.x,b.y,b.z,b.prone],[...at,1]);
    hidden=true;
    b.weapon='pistol';
    for(let i=0;i<20;i++)tick();
    assert.equal(b.crawl,0);
    assert.equal(b.prone,0);
  });
}

test('no high terrain: a sniper bot never lies down just because of its equipment',()=>{
  const {g,b,tick}=botScene();
  g.random.random=()=>.1;
  g.player.form=2;
  b.weapon='sniper';b.cool=Infinity;b.character='cj';
  for(let i=0;i<360;i++){tick();assert.equal(b.prone,0)}
});

test('a silent player far from the centre is found by exploration, not a position hint',()=>{
  let now=10000;
  const g=gameWorld(7,{performance:{now:()=>now},playerEyeHeight:()=>1.62,
    playerBodyHeight:()=>1.8,combatBodyHeight:p=>p.bodyHeight,handleNet:noop});
  g.generateTerrain();
  g.flags.solo31=true;
  g.enter('ffa');
  g.pos.set(29.5,41,143.5); // roof of seed 7's western tower
  g.frame(0,now,true);
  const list=[...g.bots.list.values()];
  for(const b of list)b.cool=Infinity;
  assert.ok(list.every(b=>!b.target&&!b.cue));
  let found;
  for(let n=0;n<1500&&!found;n++){
    g.frame(.05,now+=50,true);
    found=list.find(b=>b.target==='player');
  }
  assert.ok(found,'no bot found the stationary player in 75 simulated seconds');
  assert.ok(Math.hypot(g.pos.x-found.x,g.pos.z-found.z)<=73);
});

test('a glide breaks contact; the bot keeps the last visible position and does not track an invisible player',()=>{
  const {g,b,tick}=botScene();
  tick();assert.equal(b.target,'player');
  const before={...b.lastSeenPos};
  g.player.form=2;
  g.pos.x+=5;tick(36);
  assert.equal(b.target,null);assert.deepEqual(b.lastSeenPos,before);
  g.player.form=0;tick(20);assert.equal(b.target,'player');
});
test('a witnessed change gets at most two checks, not a fresh suspicion roll every tick',()=>{
  const {g,b,tick,shots}=botScene();
  tick();assert.equal(b.target,'player');
  Object.assign(g.player,{form:1,tile:3,bodyHeight:1});
  tick(15);
  const observed=b.observations.get('player');
  assert.ok(observed.left===1||observed.left===2);
  tick(240);
  assert.ok(shots.length>=1&&shots.length<=2);
  assert.equal(observed.left,0);assert.equal(b.target,null);
});

test('a quiet player behind a bot is not spotted; a sound prompts a finite turn, not a lock',()=>{
  const {g,b,tick,shots}=botScene();
  b.yaw=0;
  tick();
  assert.equal(b.target,null);
  assert.ok(Math.abs(b.yaw)<0.12);
  g.event('shot',{from:{...g.pos}});
  tick();
  assert.ok(Math.abs(b.yaw)<0.24);
  assert.equal(b.target,null);
  assert.equal(shots.length,0);
  tick(70);
  assert.equal(b.target,'player');
});

test('the same two-block wall hides a crouched player, exposes a standing one and stops subsequent hits',()=>{
  const {g,b,tick,wall,shots,damage}=botScene();
  wall(2);g.player.bodyHeight=1.2;g.player.crouching=true;
  tick();
  assert.equal(b.target,null);
  assert.equal(shots.length,0);
  g.player.bodyHeight=1.8;g.player.crouching=false;
  tick(14);
  assert.equal(b.target,'player');
  tick(40);
  assert.ok(shots.length>0);
  g.player.bodyHeight=1.2;g.player.crouching=true;
  const before=damage.length;
  tick(24);
  assert.equal(b.target,null);
  assert.equal(damage.length,before);
});

test('a lost contact is a fixed memory, including through smoke; a hit cannot turn a blind bot into a tracker',()=>{
  const {g,b,tick,now,shots}=botScene(1,'ffa',true);
  tick();assert.equal(b.target,'player');
  const seen={...b.lastSeenPos};
  g.api.throwables.zones.set('screen',{kind:'smoke',pos:[100,64,112],end:now()+8000});
  g.pos.x+=4;
  tick(16);
  assert.equal(b.target,null);
  assert.deepEqual(b.lastSeenPos,seen);
  b.blindUntil=now()+1600;
  g.botTakeHit(b.id,10,false,'rifle');
  assert.equal(b.target,null);
  tick(55);
  assert.deepEqual(b.lastSeenPos,seen);
  assert.equal(shots.length,0);
});

test('ground travel gives a rough footstep cue; crouching and standing still do not',()=>{
  const {g,b,tick}=botScene();
  b.thinkAt=Infinity; b.yaw=0;g.pos.set(100.5,64,109.5);
  tick(5);assert.equal(b.cue,null);
  g.player.crouching=true;
  for(let i=0;i<32;i++){g.pos.x+=.09;tick();}
  assert.equal(b.cue,null);
  g.player.crouching=false;
  for(let i=0;i<32;i++){g.pos.x-=.09;tick();}
  assert.equal(b.cue?.type,'step');
  assert.equal(b.target,null);
  assert.notEqual(b.cue.x,g.pos.x);
});

test('team reports send a neighbour to search without granting vision or following a hidden player',()=>{
  const {g,list:[b,friend,mate],tick,now}=botScene(3,'tdm');
  for(const other of [friend,mate]){other.thinkAt=Infinity;other.yaw=0;other.cool=Infinity;}
  friend.shieldUntil=Infinity;
  assert.notEqual(g.modes.teamFor(b.id),g.modes.localTeam);
  assert.equal(g.modes.teamFor(b.id),g.modes.teamFor(mate.id));
  b.cool=Infinity;
  for(let i=0;i<15 && !mate.cue;i++){b.shareAt=now();b.thinkAt=0;tick();}
  assert.equal(mate.cue?.type,'team');
  assert.equal(mate.target,null);
  mate.thinkAt=0;tick();
  assert.equal(mate.plan?.type,'search');
  assert.equal(mate.target,null);
  assert.ok(Math.hypot(mate.plan.point.x-g.pos.x,mate.plan.point.z-g.pos.z)>2);
});

test('a reloading bot seeks a protected cell; a crouched bot publishes a shorter collider',()=>{
  const {g,b,tick,now}=botScene();
  for(let x=102;x<=105;x++)for(let y=64;y<68;y++)g.setBlock(x,y,103,3);
  b.reloadUntil=now()+2000;tick();
  assert.equal(b.plan?.type,'cover');
  assert.ok(b.plan.point.x>102);
  tick(96);
  const remote=g.net.players.get(b.id);
  assert.equal(remote.crouch,1);
  assert.equal(remote.bodyHeight,1.2);
  assert.equal(b.height,1.2);
});

test('solo bot items have an independent pouch and affect only opponents, including the local player',()=>{
  const {g,list:[b,enemy,mate],now,tick,damage}=botScene(3,'tdm',true);
  const api=g.api.throwables;
  for(const other of [b,enemy,mate]){other.thinkAt=Infinity;other.cool=Infinity;other.z=121.5;other.y=64;}
  b.x=102;mate.x=103;enemy.x=101;
  const initial=[b.hp,mate.hp,enemy.hp];
  const cmd={life:b.life,pair:['fire','smoke'],kind:'fire',yaw:0,pitch:0,seq:1};
  assert.ok(api.accept(b,{...cmd,t:'throwPrep'}));
  assert.ok(api.accept(b,{...cmd,t:'throwCast',seq:2}));
  assert.equal(api.wait(0),0);
  assert.ok(b.pouch.ready[0]>now()+14900);
  assert.equal(api.accept(b,{...cmd,t:'throwPrep',seq:3}),false);
  api.receive({t:'throwZone',uid:[...api.flights.keys()][0],owner:b.id,kind:'fire',pos:[101,64.1,122.5]});
  tick();
  assert.equal(b.hp,initial[0]);assert.equal(mate.hp,initial[1]);
  assert.equal(enemy.hp,initial[2]-20);
  assert.deepEqual(damage,[20]);
  assert.equal(g.net.players.get(b.id).weapon,b.weapon);
  // A second bottle and an old duplicate cannot double the tick rate.
  api.receive({t:'throwZone',uid:'second',owner:b.id,kind:'fire',pos:[101,64.1,122.5]});
  tick(25);assert.deepEqual(damage,[20]);
  tick(6);assert.deepEqual(damage,[20,20]);
  g.pos.x+=15;tick(34);assert.deepEqual(damage,[20,20]);
});

// Freeze only the choice of destination. The production bot frame must actually
// move the body there, not merely report that a route exists on the map.
function walkingBots(mode, count = 1) {
  const g = gameWorld(7);
  g.generateTerrain(); g.enter(mode);
  g.bots.config.count = count;
  g.frame(0, 0, true);
  const bots = [...g.bots.list.values()];
  let now = 0;
  function send(b, x, y, z, tx, ty, tz) {
    Object.assign(b, { x,y,z,vy:0,grounded:true,goal:{x:tx,y:ty,z:tz},target:null,
      thinkAt:Infinity,nav:null,steer:null,stuck:0 });
  }
  function tick(fps = 30) {
    const before = bots.map(b => [b.x,b.y,b.z]);
    g.frame(1/fps, now += 1000/fps, true);
    bots.forEach((b,i) => {
      const [x,y,z] = before[i];
      assert.ok(!g.overlaps(b), `body clipped a block at ${b.x},${b.y},${b.z}`);
      assert.ok(Math.hypot(b.x-x,b.z-z) <= 6/fps && b.y-y <= 1.01, 'teleported past an obstacle');
    });
  }
  return {g,bots,send,tick};
}

test('bots leave and enter the real seed-7 village house through its one-wide door', () => {
  const {bots:[b],send,tick} = walkingBots('ffa');
  for (const [x,z,tx,tz] of [[50.5,213.5,53.5,214.5], [53.5,214.5,50.5,213.5]]) {
    send(b,x,26,z,tx,26,tz);
    let door = false;
    for (let i=0;i<120;i++) {
      tick(20);
      if (Math.floor(b.z)===211 && Math.floor(b.x)===49) door = true;
    }
    assert.ok(door && Math.hypot(b.x-tx,b.z-tz)<0.5);
  }
});

test('bots can walk away from the goal to escape a U and reroute when a wall opens', () => {
  const {g,bots:[b],send,tick} = walkingBots('ffa');
  const wall = (x,z,type) => { for (let y=64;y<68;y++) g.setBlock(x,y,z,type); };
  for (let x=90;x<=130;x++) for (let z=90;z<=130;z++) g.setBlock(x,63,z,3);
  for (let z=104;z<=119;z++) wall(110,z,3);
  for (let x=101;x<110;x++) { wall(x,104,3);wall(x,119,3); }
  send(b,107.5,64,111.5,115.5,64,111.5);
  let outside = false;
  for (let i=0;i<600;i++) { tick(60); if (b.x<101) outside=true; }
  assert.ok(outside && Math.hypot(b.x-115.5,b.z-111.5)<0.5);
  send(b,107.5,64,111.5,115.5,64,111.5);
  for (let i=0;i<16;i++) tick();
  g.flags.bootReady=true;
  wall(110,111,0);
  let usedGap=false;
  for (let i=0;i<114;i++) {
    tick();
    if (Math.floor(b.x)===110 && Math.floor(b.z)===111) usedGap=true;
  }
  assert.ok(usedGap && b.x>115);
});

test('three bots moving in single file clear a doorway without pinning the leader', () => {
  const {g,bots,send,tick} = walkingBots('tdm',3);
  for (let x=90;x<=130;x++) for (let z=90;z<=130;z++) {
    g.setBlock(x,63,z,3);
    if (x===110 && z!==110) for (let y=64;y<68;y++) g.setBlock(x,y,z,3);
  }
  bots.forEach((b,i)=>send(b,107.5-i*1.3,64,110.5,120.5-i*2,64,110.5));
  const passed=new Set();
  for (let i=0;i<180;i++) {
    tick();
    for (const b of bots) if (Math.floor(b.x)===110 && Math.floor(b.z)===110) passed.add(b.id);
  }
  assert.equal(passed.size,3);
  assert.ok(bots.every(b=>b.x>115));
});

test('a bot climbs both sets of skyway stairs without confusing the ground and upper deck', () => {
  const {g,bots:[b],send,tick} = walkingBots('moon');
  const {cx,cz,floor} = g.modes.arena;
  send(b,cx+34,floor+1,cz+16,cx,floor+9,cz);
  const levels = new Set();
  for(let i=0;i<480;i++) { tick(); levels.add(b.y); }
  assert.ok(levels.has(floor+5));
  assert.equal(b.y,floor+9);
  assert.ok(Math.hypot(b.x-cx,b.z-cz)<0.5);
});

test('Low Gravity has continuous one-step routes to both decks and walkable underpasses', () => {
  const g = gameWorld(7);
  g.generateTerrain();
  g.enter('moon');
  const { cx, cz, floor } = g.modes.arena;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    let h = floor;
    for (let d = 34; d >= 0; d--) {
      const x = cx + sx * d, z = cz + sz * 16;
      if (g.getBlock(x, h + 1, z)) h++;
      assert.ok(g.getBlock(x, h, z) && !g.getBlock(x, h + 1, z) && !g.getBlock(x, h + 2, z), `broken walk at ${d}`);
      if (d === 12) assert.equal(h, floor + 4);
    }
    assert.equal(h, floor + 8);
    for (let d = 11; d <= 21; d++) {
      const x = cx + sx * 12, z = cz + sz * d;
      assert.ok(g.getBlock(x, floor, z) && !g.getBlock(x, floor + 1, z) && !g.getBlock(x, floor + 2, z));
    }
  }
});

test('arena rejects an enclosed spawn; a host taking over recovers an out-of-bounds bot without a new life', () => {
  const g = gameWorld(42);
  g.generateTerrain();
  g.enter('lockdown');
  const { cx, cz } = g.modes.arena, x = Math.floor(cx), z = Math.floor(cz);
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    for (let y = 59; y <= 63; y++) g.setBlock(x + dx, y, z + dz, y === 59 || dx || dz ? 3 : 0);
  }
  assert.equal(g.modes.canSpawnAt(cx, 60.05, cz), false);
  Object.assign(g.net, { mode: 'mqtt', id: 'host', hostId: 'host', online: true, authorityReady: true });
  g.net.authPlayers.set('host', { id: 'host', x: cx, z: cz, hp: 150 });
  g.net.authPlayers.set('bot_1', { id: 'bot_1', x: 1, y: 40, z: 1, hp: 77, kills: 3, life: 4, weapon: 'revolver' });
  g.bots.config.roomTarget = 2;
  g.bots.reconcileOnlineSlots();
  const adopted = g.bots.list.get('bot_1');
  assert.ok(g.modes.arena.contains(adopted.x, adopted.z));
  assert.equal(adopted.hp, 77);
  assert.equal(adopted.kills, 3);
  assert.ok(g.modes.activeDef.weapons.includes(adopted.weapon));
  assert.equal(g.net.authPlayers.get(adopted.id).weapon, adopted.weapon);
  assert.equal(g.net.authPlayers.get(adopted.id).life, 4);
});

test('scaled rounds: every goal, one point before winning, full score and ladder exclusion',()=>{
  const g=gameWorld(7),m=g.modes;
  g.generateTerrain();
  for(const [id,base] of Object.entries({tdm:40,ffa:20,lockdown:25,moon:30,gungame:8})){
    for(const multiplier of [1,2,3,4]){
      m.syncScale(multiplier);
      g.enter(id);
      const target=base*(id==='gungame'?1:multiplier);
      assert.equal(m.matchState().scoreToWin,target);
      assert.equal(m.scaleLocked,false);
      for(const n of [target-1,target]){
        m.syncRoomScores({red:n,blue:0},new Map([['peer',{id:'peer',kills:n}]]));
        assert.equal(!!m.matchState().winnerId,n===target);
        assert.equal(m.scaleLocked,true);
      }
    }
  }
});

test('late join: snapshot, last kill, duplicate and next round', () => {
  const g = gameWorld(1), m = g.modes;
  g.enter('gungame');
  Object.assign(g.net, { mode: 'mqtt', online: true, id: 'guest', hostId: 'host', generation: 1 });
  const count = m.activeDef.scoreToWin;
  assert.equal(count, 8);
  g.net.authPlayers.set('host', { id: 'host', name: 'Leader', kills: count - 1 });
  m.syncRoomScores({ red: 0, blue: 0 }, g.net.authPlayers);
  assert.equal(m.matchState().blue, count - 1);
  assert.equal(m.matchState().winnerId, null);
  const event = { authoritative: true, killerKills: count, killId: 'last' };
  assert.equal(m.recordKill('host', 'Leader', 'guest', 'test', event), true);
  assert.equal(m.matchState().winnerId, 'host');
  assert.equal(m.recordKill('host', 'Leader', 'guest', 'test', event), false);
  g.enter('tdm');
  assert.equal(m.matchState().winnerId, null);
  m.syncRoomScores({ red: m.activeDef.scoreToWin, blue: 2 }, new Map());
  assert.equal(m.matchState().winnerId, 'red');
});

test('leaving the queue takes the host spawn once, including numeric flags and repeated poses', () => {
  const g = gameWorld(0);
  g.generateTerrain();
  g.enter('lockdown');
  const spot = g.modes.respawnPoint('blue');
  Object.assign(g.net, { mode: 'mqtt', id: 'guest', localLife: 1, healthSid: 10, joinQueue: ['guest'] });
  g.net.authPlayers.set('guest', { id: 'guest', queued: 1 });
  g.flags.queued = true;
  g.applyOwn({ ...spot, id: 'guest', queued: 0, hp: 150, life: 1, sid: 8 });
  assert.equal(g.promotionCount(), 0);
  const promoted = { ...spot, id: 'guest', queued: 0, hp: 150, life: 2, sid: 11 };
  g.applyOwn(promoted);
  g.applyOwn(promoted);
  assert.equal(g.promotionCount(), 1);
  assert.equal(g.flags.queued, false);
  assert.deepEqual([g.pos.x, g.pos.y, g.pos.z], [spot.x, spot.y, spot.z]);
});

test('joining during the result screen gets the winner and the remaining time, not a new countdown', () => {
  let now = 100, packet;
  function resultScreen(id) {
    const file = '96-match-end.js';
    return load({
      net: { online: true, mode: 'mqtt', hostId: 'host', id, generation: 5 }, gun: {},
      BC: { flags: {}, teamName: (t) => t }, matchEndShow: noop, netValidId: Boolean,
      performance: { now: () => now }, netMqttAuthority: (p) => { packet = p; }
    }, [between(source(file), 'const MATCH_END_MS', 'BC.style('),
      'const MODES_round = 3, MODES_scores = {red: 12, blue: 2};',
      ...['matchEndSnapshot', 'matchEndBegin', 'matchEndReceive'].map((n) => declaration(file, n)),
      'return { begin: matchEndBegin, snapshot: matchEndSnapshot, receive: matchEndReceive, net };']);
  }
  const host = resultScreen('host'), guest = resultScreen('guest');
  host.begin({ team: null, winnerId: 'host', name: '甲' });
  assert.equal(packet.remainingMs, 8000);
  now += 6250;
  const late = host.snapshot();
  guest.receive(late);
  assert.equal(guest.snapshot().winnerId, 'host');
  assert.equal(guest.snapshot().name, '甲');
  assert.equal(guest.snapshot().remainingMs, 1750);
  now += 500;
  guest.receive(late);
  assert.equal(guest.snapshot().remainingMs, 1250);
  host.net.generation++;
  assert.equal(host.snapshot(), null);
});

function combatFixture({ input = 'touch', random = Math.random } = {}) {
  const file = '60-combat.js', BC = { api: {}, flags: { lastInputKind: input } };
  // A wall on the sight line skips graphics and target selection; the real fire,
  // equip and reload code still consumes rounds and advances the same clock.
  class Vec {
    set(x, y, z) { Object.assign(this, { x, y, z }); return this; }
    clone() { return new Vec(); }
    sub() { return this; }
    addScaledVector() { return this; }
    dot() { return 1; }
    lengthSq() { return 1; }
    normalize() { return this; }
    crossVectors() { return this; }
  }
  const vec = () => new Vec().set(0,0,0);
  const env = {
    BC, window: {}, document: { getElementById: () => null }, THREE: { Vector3: Vec },
    Math: Object.assign(Object.create(Math), { random }),
    camera: { fov: 74, updateProjectionMatrix: noop, updateWorldMatrix: noop, getWorldPosition: vec, getWorldDirection: vec },
    player: { pos: vec(), vel: { set: noop } }, keys: {}, quickBuild: { active: false }, touchState: { enabled: input === 'touch' }, thirdPerson: false,
    viewGun: null, localAvatar: null, combatReducedMotion: null, combatLookNeedsSync: false,
    touchRiding: () => null, touchGameplayActive: () => true, combatGetMuzzle: vec, combatCameraTarget: vec,
    combatRaycastSolid: () => ({kind:'voxel',block:{},distance:1}), combatSolidRayOut:{}, raycastRemote:()=>null,
    playerBodyHeight:()=>1.8,
    combatSpreadForShot: () => 0, net: { id: 'self' }, playerName: 'test', combatWorldUp: vec(),
    performance: { now: () => 0 }, combatBodyHeight: () => 1.8, findSpawn: vec,
  };
  for (const name of ['refreshGunModels', 'combatClearGeneratedRecoil', 'combatRefreshLocalPose', 'updateGunVisual',
    'updateCombatHud', 'combatResetGunParts', 'playTone', 'combatSourcePosition', 'netSend', 'combatNetState',
    'combatMuzzleModel', 'combatAimGunAt', 'combatImpactSurface', 'muzzleBurst', 'playShot', 'addTracer',
    'addImpact', 'combatApplyShotRecoil', 'combatStepHandling', 'updateFx', 'setBuildingHeld',
    'combatCopyPosition', 'combatPositionForId', 'setHealth', 'setKd', 'combatTeamForId', 'combatWeaponForId',
    'combatWeaponId', 'combatKillToken', 'addKillFeed']) {
    env[name] = noop;
  }
  return load(env, [
    declaration('00-core.js', 'safeName'),
    source('39-roles.js'),source('49a-stance.js'),
    source('03-weapon-rules.js'),
    source(file).split('function combatFirstAllowedIndex')[0], declaration(file, 'combatQuickBuilding'),
    between(source(file), 'const combatDamp =', '/* Every weapon part'),
    declaration(file, 'isScopeActive'), declaration(file, 'combatAdsRate'),
    ...['startReload', 'cancelReload', 'combatPressTrigger', 'combatSightRay', 'fireOnce', 'selectWeapon', 'updateCombat', 'die',
      'combatFirstAllowedIndex', 'combatOnLoadoutChanged', 'combatSyncLoadout', 'doRespawn'].map((name) => declaration(file, name)),
    declaration('82-touch.js', 'touchPrimary'),
    `gun.slots = ['pistol','rifle']; gun.slotsMode = 'default';
     return { gun, BC, camera, player, net, combatSetFov, currentWeapon, touchPrimary, combatPressTrigger, startReload, selectWeapon, die,
       updateCombat(dt,at){performance.now=()=>at;updateCombat(dt,at)},
       get respawnAt() { return respawnAt; },
       pool: combatModeAllowedFirearms, ensure: combatEnsureLifeSlots, respawn: doRespawn };`
  ]);
}

test('1V31: each life draws two different relics with equal odds for all six slot orders', () => {
  const rules = require('../src/03-weapon-rules.js');
  const weapons = [...rules.items, ...rules.relics];
  const ids = ['tianfa', 'jufeng', 'rpg'];
  const index = id => weapons.findIndex(w => w.id === id);
  const orders = new Set(ids.flatMap(a => ids.filter(b => b !== a).map(b => a + '/' + b)));
  for (const input of ['touch', 'kbm']) {
    const draws = [];
    const g = combatFixture({ input, random: () => {
      assert.ok(draws.length, 'a live loadout must not be rolled again');
      return draws.shift();
    } });
    const { gun, BC } = g;
    BC.flags.solo31 = true;
    BC.api.modes = { active: 'ffa', activeDef: { id: 'ffa', endless: true } };
    const counts = new Map();
    for (const offset of [0,.5,.9999]) for (let i=0;i<3;i++) for (let j=0;j<2;j++) {
      draws.push((i+offset)/3,(j+offset)/2);
      gun.rocketReady=gun.rocketLoaded=4200;
      gun.ammo.fill(0);
      assert.ok(g.respawn());
      assert.equal(draws.length,0);
      const slots=gun.slots,key=slots.join('/');
      assert.ok(orders.has(key),key);
      counts.set(key,(counts.get(key)||0)+1);
      assert.equal(gun.slot,0);
      assert.equal(g.currentWeapon().id,slots[0]);
      assert.equal(gun.rocketReady,0);assert.equal(gun.rocketLoaded,0);
      for (const id of slots) assert.equal(gun.ammo[index(id)],rules.byId[id].mag);
      g.selectWeapon(index(slots[1]),true,1);
      g.ensure();
      g.selectWeapon(index(ids.find(id=>!slots.includes(id))),true);
      assert.equal(g.currentWeapon().id,slots[1]);
      assert.equal(gun.slots,slots);
    }
    for (const order of orders) assert.equal(counts.get(order),3,`${input}: ${order}`);
    // The challenge shares the FFA map. An ordinary respawn must never
    // inherit the previous challenge's two relics or its special draw.
    for(const mode of ['mqtt',null]){
      g.net.mode=mode;
      BC.api.modes.activeDef.endless=!!mode;
      BC.flags.solo31=!!mode;
      draws.push(0,.5);
      g.respawn();
      assert.ok(gun.slots.every(id=>rules.guns.includes(id)));
      assert.equal(draws.length,0);
    }
  }
});

test('regular respawns: the same 22 distinct pairs on touch and mouse, with a general gun in hand', () => {
  const core = ['rifle', 'smg', 'lmg', 'burst'], special = ['shotgun', 'pistol', 'dmr', 'sniper'];
  const key = (pair) => [...pair].sort().join('/');
  const expected = new Set();
  for (const a of core) for (const b of [...core, ...special]) if (a !== b) expected.add(key([a, b]));
  assert.equal(expected.size, 22);
  const modes = gameWorld(1).modes.MODES.filter((def) => !def.weapons && !def.ladder);
  for (const input of ['touch', 'kbm']) {
    let draw;
    const g = combatFixture({ input, random: () => draw });
    for (const def of modes) {
      g.BC.api.modes = { active: def.id, activeDef: def };
      const pairs = new Set();
      for (let i = 0; i < expected.size; i++) {
        draw = (i + 0.5) / expected.size;
        assert.equal(g.respawn(), true);
        const slots = g.gun.slots;
        pairs.add(key(slots));
        assert.ok(core.includes(slots[0]));
        assert.equal(g.currentWeapon().id, slots[0]);
        g.ensure();
        assert.equal(g.gun.slots, slots, 'a legal pair must last the whole life');
      }
      assert.deepEqual(pairs, expected, `${def.id}/${input}`);
      for (const old of [['dmr', 'sniper'], ['smg', 'smg'], ['rifle', 'crossbow'], ['smg']]) {
        g.gun.slots = old;
        g.ensure();
        assert.ok(expected.has(key(g.gun.slots)), `${def.id}: stale pair ${old}`);
      }
    }
  }
});

test('only the five playable modes can be selected or received from a room host', async () => {
  const { modes, net } = gameWorld(7);
  const rules = require('../src/03-weapon-rules.js');
  const ids = ['tdm', 'ffa', 'gungame', 'lockdown', 'moon'];
  assert.deepEqual(modes.MODES.map(d => d.id), ids);
  assert.deepEqual(Object.keys(rules.modes), ids);
  assert.deepEqual(modes.MODES.filter(d => d.teams).map(d => d.id), rules.teamModes);
  const retired = ['hardcore', 'snipers', 'shotguns', 'sidearms'];
  for (const mode of retired) {
    assert.equal(modes.setActive(mode).id, 'tdm');
    assert.equal(rules.allows(mode, 'rifle'), false);
  }
  Object.assign(net, { mode: 'mqtt', online: true, id: 'guest', hostId: 'host', generation: 1 });
  for (const mode of retired) {
    await assert.rejects(modes.receiveConfig({ mode, seed: 7, generation: 2 }, 'host'), { code: 'BC_BAD_CONFIG' });
    assert.equal(modes.active, 'tdm');
  }
});

test('only active equipment survives a mode change or respawn, including Lockdown restrictions', () => {
  const world = gameWorld(1), g = combatFixture({ random: () => 0.5 });
  g.BC.api.modes = world.modes;
  for (const def of world.modes.MODES) {
    world.enter(def.id);
    for (const id of ['machinepistol', 'doublebarrel', 'revolver', 'crossbow']) {
      assert.equal(world.modes.canUseWeapon(id), false, `${def.id}/${id}`);
    }
    if (def.id !== 'lockdown') continue;
    assert.deepEqual(def.weapons, ['rifle', 'smg', 'shotgun', 'burst']);
    g.gun.slotsMode = def.id;
    g.gun.slots = ['revolver', 'doublebarrel'];
    g.ensure();
    assert.ok(g.gun.slots.every(id => def.weapons.includes(id)));
    assert.equal(g.respawn(), true);
    assert.equal(new Set(g.gun.slots).size, 2);
    assert.equal(g.gun.slots.length, 2);
    assert.ok(g.gun.slots.every(id => def.weapons.includes(id)));
    assert.equal(g.currentWeapon().id, g.gun.slots[0]);
  }
});

test('Gun Game advances through all eight rungs, stays on pistol at the win and resets to rifle', () => {
  const world = gameWorld(1), g = combatFixture();
  g.BC.api.modes = world.modes;
  world.enter('gungame');
  const order = ['rifle', 'smg', 'shotgun', 'burst', 'lmg', 'dmr', 'sniper', 'pistol'];
  assert.deepEqual(world.modes.activeDef.ladder, order);
  for (const [n, id] of [...order, 'pistol'].entries()) {
    world.setKills(n);
    assert.deepEqual(world.modes.allowedWeapons(), [id]);
    assert.equal(g.respawn(), true);
    assert.deepEqual(g.gun.slots, []);
    assert.equal(g.currentWeapon().id, id);
  }
  world.enter('gungame');
  g.respawn();
  assert.equal(g.currentWeapon().id, 'rifle');
});

test('hold through reload, lift during reload, swap while held, early press and fresh press', () => {
  const g = combatFixture(), { gun } = g;
  const shots = () => gun.shots[gun.index];
  gun.ammo[0] = 1;
  g.touchPrimary(true);
  assert.equal(shots(), 1);
  g.updateCombat(0.2, 200); // automatic reload of the empty magazine
  assert.ok(gun.reloading > 0);
  g.updateCombat(gun.reloading, 1400);
  assert.equal(shots(), 2);
  assert.equal(gun.ammo[0], g.currentWeapon().mag - 1);
  g.startReload();
  g.updateCombat(gun.reloading, 2400); // manual reload of the same gun, still held
  assert.equal(shots(), 3);
  g.startReload();
  g.touchPrimary(false);
  g.updateCombat(gun.reloading, 3400);
  assert.equal(shots(), 3);
  assert.equal(gun.ammo[0], g.currentWeapon().mag);
  g.touchPrimary(true);
  g.startReload();
  g.selectWeapon(1, true);
  assert.equal(gun.reloading, 0);
  assert.equal(gun.trigger, false);
  g.touchPrimary(true); // A different thumb presses before the new gun is ready.
  g.updateCombat(0.2, 3600);
  assert.equal(shots(), 0);
  g.touchPrimary(false);
  g.touchPrimary(true);
  assert.equal(shots(), 1);
  g.touchPrimary(false);
  g.selectWeapon(0, true);
  g.updateCombat(0.2, 3800);
  g.BC.flags.lastInputKind = 'kbm';
  const before = shots();
  g.combatPressTrigger();
  g.updateCombat(0.25, 4050);
  assert.equal(shots(), before + 1, 'mouse pistol must remain single-shot');
  const desktopPool = g.pool(), slots = gun.slots;
  g.BC.flags.lastInputKind = 'touch';
  assert.deepEqual(g.pool(), desktopPool);
  assert.ok(g.pool().includes('sniper') && g.pool().includes('shotgun'));
  g.ensure();
  assert.equal(gun.slots, slots, 'input change must not reroll this life');
});

test('the last round starts reloading without another input, and an interrupted empty slot reloads on return',()=>{
  const rules=require('../src/03-weapon-rules.js');
  for(const input of ['touch','kbm']) for(const [i,w] of [...rules.items,...rules.relics].entries()){
    const g=combatFixture({input}),{gun}=g;
    const other=i===1?3:1;
    gun.slots=[w.id,rules.items[other].id];
    g.selectWeapon(i,true);
    g.updateCombat(.20,200);
    gun.ammo[i]=1;
    g.combatPressTrigger();
    gun.trigger=false;
    if(w.infinite){
      assert.equal(gun.ammo[i],1);assert.equal(gun.reloading,0);continue;
    }
    assert.equal(gun.ammo[i],0);
    assert.equal(gun.reloading,w.reload*(input==='touch' && !w.projectile ? .85 : 1),w.id);
    assert.equal(gun.burstLeft,0);
    g.selectWeapon(other,true);
    assert.equal(gun.reloading,0);
    g.selectWeapon(i,true);
    g.updateCombat(.20,400);
    assert.ok(gun.reloading>0);
    g.updateCombat(gun.reloading,3500);
    assert.equal(gun.ammo[i],w.mag);assert.equal(gun.shots[i],1);
  }
});

test('RPG: one solid left hand covers the shaft and returns to the foregrip',async()=>{
  const THREE = require('../assets/vendor/three.js');
  const vmRoot=new THREE.Group(),model=new THREE.Group(),round=new THREE.Group();
  const sleeves=[0,1].map(()=>new THREE.Mesh(new THREE.BoxGeometry(.099,1,.102)));
  const grip=new THREE.Vector3(0,-.142,-.03),support=new THREE.Vector3(0,-.132,-.383);
  const u=model.userData;
  Object.assign(u,{family:'rpg',grip,support,rightTarget:grip.clone(),supportTarget:support.clone(),
    muzzle:{position:new THREE.Vector3(0,0,-.678)},reloadPose:{},reloadNodes:[round],
    reloadParts:{round},reloadProgress:-1});
  round.userData.combatBase={position:round.position.clone(),quaternion:round.quaternion.clone(),
    scale:round.scale.clone(),visible:true};
  model.add(round);vmRoot.add(model,...sleeves);
  const sample=load({THREE,model,vmRoot,combatSleeves:sleeves,combatReducedMotion:{matches:false},
    combatClamp01:x=>Math.max(0,Math.min(1,x)),charKey:'cj',partMaterial:(_k,_c,part)=>part,
    atlasBox:(...dims)=>new THREE.BoxGeometry(...dims)},[
    declaration('40-characters.js','addPart'),
    ...['combatStage','combatPulse','combatResetGunParts','updateWeaponReload','combatViewSleeve',
      'combatLauncherHands'].map(name=>declaration('60-combat.js',name)),
    `const combatArmDown=new THREE.Vector3(0,-1,0),combatSleeveWrist=new THREE.Vector3(),combatSleeveDelta=new THREE.Vector3();
     return t=>{updateWeaponReload(model,t,1);combatLauncherHands(model,{});vmRoot.updateMatrixWorld(true)}`
  ]);
  const point=new THREE.Vector3();
  for(const t of [-1,.08,.18,.25,.4,70/156,.52,.6,.68,.76,.82,.94,-1,.45]){
    sample(t);
    const {left,right,skin}=u.viewHands,palm=skin[2];
    assert.equal(left.children.length,1);assert.equal(left.children[0],palm);
    assert.equal(palm.children.length,0);assert.equal(palm.geometry.type,'BoxGeometry');
    assert.equal(palm.material,'handL');assert.equal(right.children.length,2);
    assert.equal(skin[0].material,'handR');assert.equal(skin[1].material,'handR');
    assert.ok(right.position.equals(grip));
    if(t<0 || t>=.92)assert.ok(left.position.equals(support));
    palm.geometry.computeBoundingBox();
    const box=palm.geometry.boundingBox;
    palm.worldToLocal(sleeves[1].localToWorld(point.set(0,.5,0)));
    assert.ok(box.containsPoint(point),`disconnected wrist at ${t}`);
    if(t>=.185 && t<=.76){
      // The shaft extends on both sides of the palm in the pickup pose.
      const center=round.worldToLocal(left.getWorldPosition(point)).z;
      for(const dz of [-.05,0,.05]){
        palm.worldToLocal(round.localToWorld(point.set(0,0,center+dz)));
        assert.ok(box.containsPoint(point),`missed shaft at ${t}`);
      }
      if(t===70/156)for(const z of [-.81,-.53]){
        palm.worldToLocal(round.localToWorld(point.set(0,0,z)));
        assert.ok(!box.containsPoint(point));
      }
    }
  }
});

test('RPG: single press, 1.5x, role-based reload, separate tubes and one shared firing interval',()=>{
  for(const input of ['kbm','touch'])for(const role of ['cj','wolf']){
    const g=combatFixture({input}),{gun}=g;
    g.player.character=role;
    gun.slots=['rpg','rpg'];g.selectWeapon(10,true,0);
    gun.twinAmmo=1;
    g.updateCombat(.2,200);
    assert.ok(Math.abs(g.currentWeapon().zoom-1.5)<1e-6);
    g.combatPressTrigger();
    assert.equal(gun.shots[10],1);
    assert.equal(gun.reloading,2*(role==='wolf'?.85:1));
    gun.trigger=false;
    g.selectWeapon(10,true,1);
    g.updateCombat(.2,400);
    assert.deepEqual([gun.ammo[10],gun.twinAmmo,gun.reloading],[1,0,0]);
    g.combatPressTrigger();assert.equal(gun.shots[10],1);gun.trigger=false;
    g.updateCombat(.61,1010);g.combatPressTrigger();
    assert.equal(gun.shots[10],2);
    g.updateCombat(3,4010);g.updateCombat(.2,4210);
    assert.equal(gun.shots[10],2);
    assert.equal(gun.ammo[10],1);
    gun.trigger=false;g.combatPressTrigger();
    assert.equal(gun.shots[10],3);
  }
});

test('Tianfa requires a new press after a reload even when the trigger stays held',()=>{
  for(const release of [true,false]) {
    const g=combatFixture({input:'kbm'}), {gun}=g;
    gun.slots=['tianfa','rifle'];g.selectWeapon(8,true);g.updateCombat(.2,200);
    gun.ammo[8]=1;g.combatPressTrigger();
    assert.equal(gun.reloading,1.8);assert.equal(gun.cooldown,60/42);
    g.updateCombat(1.7,1900);assert.equal(gun.ammo[8],0);
    if(release)gun.trigger=false;
    g.updateCombat(.11,2010);
    assert.equal(gun.ammo[8],8);
    g.updateCombat(1.6,3610);assert.equal(gun.ammo[8],8);
    gun.trigger=false;
    g.combatPressTrigger();
    assert.equal(gun.ammo[8],7);
  }
});

test('personal FOV preserves every optic and returns to the chosen angle after aim and sprint',()=>{
  const rules=require('../src/03-weapon-rules.js');
  const scale=angle=>1/Math.tan(angle*Math.PI/360);
  const g=combatFixture(),{gun,player,camera}=g;
  const settle=()=>{for(let i=0;i<24;i++)g.updateCombat(1/30,1000+i*1000/30);};
  for(const fov of [60,110,90,74]){
    g.BC.settings={fov};
    g.combatSetFov(fov);
    assert.equal(camera.fov,fov);
    for(const [i,w] of rules.items.entries()){
      gun.slots=[w.id==='rifle'?'smg':'rifle',w.id];
      g.selectWeapon(i,true);
      gun.aiming=true;settle();
      const zoom=scale(camera.fov)/scale(fov);
      const expected=w.id==='sniper'?8:scale(w.scopeFov)/scale(74);
      assert.ok(zoom>1&&Math.abs(zoom-expected)<.001,`${w.id} at ${fov}°: ${zoom}`);
      gun.aiming=false;settle();
      assert.equal(camera.fov,fov);
    }
    player.groundSpeed=8.7;player.sprinting=true;settle();
    assert.equal(camera.fov,fov+3);
    player.groundSpeed=0;player.sprinting=false;settle();
    assert.equal(camera.fov,fov);
  }
});

test('human deaths use the timer from each mode definition', () => {
  for (const def of gameWorld(1).modes.MODES) {
    const g = combatFixture();
    g.BC.api.modes = { activeDef: def };
    g.die('Opponent', 'opponent', { authoritative: true, killId: 'k' });
    assert.equal(g.respawnAt, def.respawnMs, def.id);
  }
});

test('all eight damage curves keep close hits, taper gradually and stop at their class floor',()=>{
  const {items,damageAt}=require('../src/03-weapon-rules.js');
  const full={shotgun:6,smg:12,pistol:15,burst:25,rifle:30,lmg:35,dmr:50,sniper:80};
  const floor={shotgun:10,smg:6,pistol:12,burst:20,rifle:15,lmg:18,dmr:35,sniper:92};
  for(const w of items){
    assert.equal(damageAt(w,false,full[w.id]),w.damage);
    assert.equal(damageAt(w,false,w.range),floor[w.id]);
    assert.equal(damageAt(w,false,w.range+1),floor[w.id]);
    for(const head of [false,true]){
      let prev=damageAt(w,head);
      const step=w.id==='shotgun' ? .125 : 1;
      for(let d=step;d<=w.range;d+=step){
        const damage=damageAt(w,head,d);
        assert.ok(damage<=prev&&prev-damage<=1,`${w.id} at ${d}: ${prev} → ${damage}`);
        prev=damage;
      }
    }
  }
});

test('shotgun: defaults and live sheet agree, one centred pellet plus eight evenly spaced sectors',()=>{
  const rules=require('../src/03-weapon-rules.js');
  const sheet=rules.readBalance(require('../balance.json')),w=rules.byId.shotgun;
  assert.deepEqual(sheet.weapons.shotgun,rules.defaults.weapons.shotgun);
  assert.deepEqual([w.damage,w.head,w.spread,w.full,w.range,w.pellets,w.mag,w.fireMs,w.voxelDamage],
    [26,2,.06,6,18,9,6,800,14]);
  assert.equal(rules.cadence({},w,0),.8);
  assert.deepEqual([0,6,8,10,12,18].map(d=>[rules.damageAt(w,false,d),rules.damageAt(w,true,d)]),
    [[26,52],[26,52],[21,42],[17,35],[14,29],[10,21]]);
  let alternate=0;
  for(const rnd of [()=>0,()=>.999999,()=>.5,()=>[0,.999999,.999999,0][alternate++%4]]){
    const xy=rules.pelletOffsets(w,.048,rnd);
    assert.equal(xy.length,18);
    assert.deepEqual(xy.slice(0,2),[0,0]);
    const angles=[];
    for(let i=2;i<18;i+=2){
      const radius=Math.hypot(xy[i],xy[i+1]);
      assert.ok(radius>=.048*.73&&radius<=.048*.91);
      angles.push(Math.atan2(xy[i+1],xy[i]));
    }
    angles.sort((a,b)=>a-b);
    angles.push(angles[0]+2*Math.PI);
    for(let i=1;i<angles.length;i++){
      const gap=(angles[i]-angles[i-1])*180/Math.PI;
      assert.ok(gap>=37&&gap<=53);
    }
  }
  for(const gun of rules.items.filter(g=>g.pellets===1)){
    const rolls=[.25,.25],xy=rules.pelletOffsets(gun,.02,()=>rolls.shift());
    assert.equal(rolls.length,0);
    assert.ok(Math.abs(xy[0])<1e-10&&Math.abs(xy[1]-.01)<1e-10);
  }
});

test('layout codes round-trip hidden and anchored buttons, gestures and aim tuning only', () => {
  const BC = { clamp: (v,min,max) => Math.min(max, Math.max(min,v)), settings: {
    holdAim:false, aimButtonLook:true, fireButtonLook:false, sensitivity:1.35, muted:true, mode:'ffa',
    weaponSensitivity:{sniper:{hip:0.75,ads:0.45},rifle:{hip:1,ads:1}}
  }};
  const g = load({BC}, [source('03-weapon-rules.js'),
    between(source('82-touch.js'),'const TOUCH_CONTROLS =','const TOUCH_TOP'),
    between(source('82-touch.js'),'const touchPrefs =','function touchDetected'),
    'return {prefs: touchPrefs, exportCode: touchLayoutCode, parse: touchParseLayout};']);
  const controls={fireLeft:{scale:1.2,deleted:true},jump:{fx:0.73,fy:0.55,scale:1.1}};
  Object.assign(g.prefs,{controls,look:2.2,aim:0.4,haptics:false,leftFire:true});
  const code=g.exportCode(), layout=g.parse(' '+code.slice(0,50)+'\n'+code.slice(50)+' ');
  assert.deepEqual(layout.prefs,g.prefs);
  assert.deepEqual(layout.settings,{holdAim:false,aimButtonLook:true,fireButtonLook:false,sensitivity:1.35,
    weaponSensitivity:{sniper:{hip:0.75,ads:0.45}}});
  assert.equal(g.parse(code.slice(0,-8)),null);
  assert.equal(g.parse('BC2-'+code.slice(4)),null);
  const raw = JSON.parse(atob(code.slice(4)));
  for (const edit of [{controls:{edit:[0,0,1,true]}},{controls:{fire:[null,0.2,1,false]}},
    {holdAim:'true'},{scale:0},{tuning:{rifle:[0.8,5]}},{controls:{swap:[1,1,0,false]}}]) {
    assert.equal(g.parse('BC1-'+btoa(JSON.stringify({...raw,...edit}))),null);
  }
  assert.equal(g.exportCode(),code);
  BC.settings.sensitivity=0.01;
  assert.equal(g.parse(g.exportCode()).settings.sensitivity,0.01);
});

test('touch: left fire gets its 12px margin before either empty zone claims a finger', () => {
  let visible = true;
  const classes = { contains: key => key === 'show' && visible, add: noop };
  const leftFire = { classList: classes }, moveZone = {}, lookZone = {};
  const touchUI = { buttons: { fireLeft: leftFire }, moveZone, lookZone, stickBase: { style: {}, classList: classes },
    leftFirePlacement: { cx: 96, cy: 198, size: 60 } };
  const touchState = {};
  const start = load({ player:{},touchUI, touchState, touchGameplayActive: () => true, touchSetMove: noop,
    touchPrimary: () => true, quickBuild: { active: false }, combatMode: true, gun: { trigger: true }, touchRiding: () => null
  }, [between(source('82-touch.js'), 'const TOUCH_LOOK_GAIN', '/* Right-thumb'),
    declaration('82-touch.js', 'touchBeginFire'), declaration('82-touch.js', 'touchZoneStart'), 'return touchZoneStart;']);
  const finger = (identifier, target, clientX, clientY) => ({ identifier, target, clientX, clientY });
  const down = (zone, ...touches) => start({ currentTarget: zone, changedTouches: touches, preventDefault: noop });

  // One OS update: the outside finger owns the stick and the edge finger fires.
  down(moveZone, finger(1, moveZone, 139, 198), finger(2, moveZone, 138, 198), finger(3, leftFire, 96, 198));
  assert.equal(touchState.stick.id, 1);
  assert.deepEqual([...touchState.fireIds], [2]);
  assert.equal(touchState.leftFireId, 2);
  assert.equal(touchState.look, undefined);

  // A resized left-fire control can be dragged into the look half.
  touchUI.leftFirePlacement = { cx: 550, cy: 220, size: 78 };
  down(lookZone, finger(4, lookZone, 550, 271));
  assert.equal(touchState.leftFireId, 4);
  assert.equal(touchState.look, undefined);
  down(lookZone, finger(5, lookZone, 590, 260)); // outside the circle, inside its bounding square
  assert.equal(touchState.look.id, 5);

  visible = false;
  touchState.look = null;
  down(lookZone, finger(6, lookZone, 550, 220));
  assert.equal(touchState.look.id, 6);
  assert.deepEqual([...touchState.fireIds], [2, 4]);

  touchUI.originY=36;touchUI.statusTop=0;visible=true;
  touchState.look=touchState.stick=null;
  down(lookZone,finger(7,lookZone,550,20));
  assert.equal(touchState.look,null);
  down(lookZone,finger(8,lookZone,550,307));
  assert.equal(touchState.leftFireId,8);
  down(moveZone,finger(9,moveZone,90,218));
  assert.equal(touchUI.stickBase.style.top,'182px');
  assert.equal(touchState.stick.y,218);
});
