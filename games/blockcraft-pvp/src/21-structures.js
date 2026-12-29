/* Blockcraft Battle Ground — fighting structures.
   21-structures.js (after 20-world.js, whose terrain/hash helpers it uses;
   15-modes.js calls STRUCT_buildArenaCover while building an arena)
   Every world gets a planned battlefield: a citadel in the middle, two rings of
   watchtowers, walled compounds, ruins and trench lines, roads that join them
   into loops, and scattered cover. Each locked mode has its own arena layout.
   Everything is deterministic from the seed (hash2), so all players in a room
   generate the same structures without sending any edits. Builders take a
   put(x, y, z, type) callback: setBlock for the world, MODES_edit for arenas
   (which records the original blocks so the arena can be removed again). */
'use strict';

const STRUCT_SALT = 7919;
const STRUCT_RING_SITES = 6;
const STRUCT_INNER_RING = 62;
const STRUCT_OUTER_RING = 100;
const STRUCT_VILLAGE_CLEARANCE = 22;
const battleSites = [];
const battleSpawnPoints = [];

function structHash(a, b) { return hash2(a * 31 + STRUCT_SALT, b * 17 - STRUCT_SALT); }

// Level a rectangular footprint: fill below with a foundation, clear above.
function structPrepare(put, x0, z0, w, d, base, clear, foundation) {
  for (let x = x0; x < x0 + w; x++) {
    for (let z = z0; z < z0 + d; z++) {
      const g = terrainHeight(x, z);
      for (let y = Math.min(g, base - 1); y < base; y++) put(x, y, z, foundation, true);
      for (let y = base; y <= base + clear; y++) put(x, y, z, AIR);
    }
  }
}

function structBase(x0, z0, w, d) {
  let base = 0;
  for (let x = x0; x < x0 + w; x++) for (let z = z0; z < z0 + d; z++) base = Math.max(base, terrainHeight(x, z));
  return Math.max(SEA + 2, base + 1);
}

/* Two-storey 7×7 tower: doors on two sides, wall-hugging block stairs (one
   block per step, so a normal jump climbs them), a mid floor, a crenellated
   roof and window slits for shooting out. */
function structWatchtower(put, cx, cz, fixedBase) {
  const x0 = cx - 3, z0 = cz - 3, w = 7, base = fixedBase || structBase(x0, z0, w, w), H = 9;
  structPrepare(put, x0 - 1, z0 - 1, w + 2, w + 2, base, H + 2, STONE);
  for (let y = base; y < base + H; y++) {
    for (let x = x0; x < x0 + w; x++) for (let z = z0; z < z0 + w; z++) {
      const edge = x === x0 || x === x0 + w - 1 || z === z0 || z === z0 + w - 1;
      if (!edge) continue;
      const corner = (x === x0 || x === x0 + w - 1) && (z === z0 || z === z0 + w - 1);
      let type = corner ? COBBLE : STONEBRICK;
      if ((y - base) % 4 === 1 && !corner && (x === cx || z === cz)) type = AIR; // window slits
      put(x, y, z, type);
    }
  }
  // doors (2 high) on the south and east faces
  for (let y = base; y < base + 2; y++) { put(cx, y, z0, AIR); put(x0 + w - 1, y, cz, AIR); }
  // Mid floor (block at base+4, walk surface base+5) and roof (block at
  // base+8, surface base+9). Each flight is four one-block steps; the slab
  // above steps 2-4 is open. The upper flight starts one block higher
  // relative to its ceiling, so the first step needs headroom as well.
  const mid = base + 4, roof = base + H - 1;
  for (let x = x0 + 1; x < x0 + w - 1; x++) for (let z = z0 + 1; z < z0 + w - 1; z++) {
    if (!(x === x0 + 1 && z >= z0 + 2 && z <= z0 + 4)) put(x, mid, z, PLANKS);
    if (!(x === x0 + w - 2 && z >= z0 + 2 && z <= z0 + 5)) put(x, roof, z, PLANKS);
  }
  for (let k = 1; k <= 4; k++) {
    // ground flight: west wall, rising north to south (z0+1 .. z0+4)
    for (let y = base; y < base + k; y++) put(x0 + 1, y, z0 + k, COBBLE);
    // roof flight: east wall, rising south to north (z0+5 .. z0+2), on the mid floor
    for (let y = mid + 1; y < mid + 1 + k; y++) put(x0 + w - 2, y, z0 + 6 - k, PLANKS);
  }
  // crenellations
  for (let x = x0; x < x0 + w; x++) for (let z = z0; z < z0 + w; z++) {
    const edge = x === x0 || x === x0 + w - 1 || z === z0 || z === z0 + w - 1;
    if (edge && ((x + z) & 1) === 0) put(x, base + H, z, STONEBRICK);
  }
  return { x: cx, z: cz, y: base, kind: 'watchtower' };
}

/* 15×15 walled compound: 3-high walls with two-wide gaps on every side,
   crates and a low centre wall for cover inside. */
function structCompound(put, cx, cz) {
  const x0 = cx - 7, z0 = cz - 7, w = 15, base = structBase(x0, z0, w, w);
  structPrepare(put, x0, z0, w, w, base, 6, COBBLE);
  for (let x = x0; x < x0 + w; x++) for (let z = z0; z < z0 + w; z++) {
      put(x, base - 1, z, GRAVEL, true);
    const edge = x === x0 || x === x0 + w - 1 || z === z0 || z === z0 + w - 1;
    if (!edge) continue;
    const gap = Math.abs(x - cx) <= 1 && (z === z0 || z === z0 + w - 1) || Math.abs(z - cz) <= 1 && (x === x0 || x === x0 + w - 1);
    if (gap) continue;
    for (let y = base; y < base + 3; y++) put(x, y, z, y === base + 2 && ((x + z) & 1) ? AIR : COBBLE);
  }
  // corner crates (2×2×2 planks)
  for (const [dx, dz] of [[-5, -5], [4, -5], [-5, 4], [4, 4]]) {
    for (let x = 0; x < 2; x++) for (let z = 0; z < 2; z++) for (let y = 0; y < 2; y++) put(cx + dx + x, base + y, cz + dz + z, PLANKS);
  }
  // low centre wall, waist high
  for (let i = -2; i <= 2; i++) { put(cx + i, base, cz, STONEBRICK); put(cx + i, base + 1, cz, i === 0 ? AIR : STONEBRICK); }
  return { x: cx, z: cz, y: base, kind: 'compound' };
}

/* Broken stone walls of uneven height around a mossy floor. */
function structRuins(put, cx, cz) {
  const R = 9, base = structBase(cx - R, cz - R, R * 2 + 1, R * 2 + 1);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + structHash(cx + i, cz) * 0.5;
    const r = 3 + structHash(cx - i, cz + i) * (R - 3);
    const len = 3 + Math.floor(structHash(cx + i * 3, cz - i) * 4);
    const along = a + Math.PI / 2;
    const sx = cx + Math.cos(a) * r, sz = cz + Math.sin(a) * r;
    for (let k = 0; k < len; k++) {
      const x = Math.round(sx + Math.cos(along) * k), z = Math.round(sz + Math.sin(along) * k);
      const g = terrainHeight(x, z);
      const top = Math.max(base, g + 1);
      const h = 1 + Math.floor(structHash(x, z) * 4);
      for (let y = g + 1; y < top; y++) put(x, y, z, COBBLE);
      for (let y = top; y < top + h; y++) put(x, y, z, structHash(x + y, z - y) > 0.5 ? MOSSY : STONEBRICK);
      for (let y = top + h; y < top + h + 3; y++) if (getBlock(x, y, z) === LEAVES) put(x, y, z, AIR);
    }
  }
  return { x: cx, z: cz, y: base, kind: 'ruins' };
}

/* Two facing sandbag trench lines with gravel caps and firing gaps. */
function structTrenches(put, cx, cz) {
  const L = 8;
  for (const side of [-1, 1]) {
    for (let i = -L; i <= L; i++) {
      const x = cx + i, z = cz + side * (6 + Math.round(Math.sin(i * 0.5) * 1.2));
      const g = terrainHeight(x, z);
      if (g <= SEA) continue;
      const firingGap = i % 4 === 0;
      put(x, g + 1, z, SAND);
      put(x, g + 2, z, firingGap ? AIR : GRAVEL);
      for (let y = g + 3; y < g + 6; y++) if (getBlock(x, y, z) === LEAVES || getBlock(x, y, z) === LOG) put(x, y, z, AIR);
    }
  }
  return { x: cx, z: cz, y: terrainHeight(cx, cz) + 1, kind: 'trenches' };
}

/* The centre of the map: a walled yard around a climbable tower. The tallest
   point is the most exposed one, so it is worth fighting for, not camping. */
function structCitadel(put, cx, cz) {
  const R = 12, x0 = cx - R, z0 = cz - R, w = R * 2 + 1, base = structBase(x0, z0, w, w);
  structPrepare(put, x0, z0, w, w, base, 8, COBBLE);
  for (let x = x0; x < x0 + w; x++) for (let z = z0; z < z0 + w; z++) {
    put(x, base - 1, z, GRAVEL, true);
    const edge = x === x0 || x === x0 + w - 1 || z === z0 || z === z0 + w - 1;
    // Three-wide gates on every side, so nobody can be pinned inside.
    if (!edge || Math.abs(x - cx) <= 1 || Math.abs(z - cz) <= 1) continue;
    const notch = ((x + z) & 3) === 0;
    for (let y = base; y < base + 2; y++) put(x, y, z, STONEBRICK);
    if (!notch) put(x, base + 2, z, STONEBRICK);
  }
  for (const [dx, dz] of [[-8, -8], [7, -8], [-8, 7], [7, 7], [-8, 0], [7, -1]]) {
    for (let x = 0; x < 2; x++) for (let z = 0; z < 2; z++) for (let y = 0; y < 2; y++) put(cx + dx + x, base + y, cz + dz + z, PLANKS);
  }
  structWatchtower(put, cx, cz, base);
  return { x: cx, z: cz, y: base, kind: 'citadel' };
}

const STRUCT_KINDS = [structWatchtower, structCompound, structRuins, structTrenches];
const STRUCT_NATURAL = () => [GRASS, DIRT, SAND, SNOW, STONE, GRAVEL, SANDSTONE, MUD];

function structFree(x, z, spacing) {
  const h = terrainHeight(x, z);
  if (h < SEA + 2 || h > 42) return false;
  let min = h, max = h;
  for (let dx = -8; dx <= 8; dx += 4) for (let dz = -8; dz <= 8; dz += 4) {
    const hh = terrainHeight(x + dx, z + dz);
    if (hh <= SEA) return false;
    min = Math.min(min, hh); max = Math.max(max, hh);
  }
  if (max - min > 5) return false;
  if (villageSites.some((v) => Math.hypot(v.x - x, v.z - z) < STRUCT_VILLAGE_CLEARANCE)) return false;
  return !battleSites.some((s) => Math.hypot(s.x - x, s.z - z) < spacing);
}

// The nearest buildable ground to a planned position.
function structSpotNear(tx, tz, reach, spacing) {
  for (let r = 0; r <= reach; r += 3) {
    const steps = r === 0 ? 1 : Math.round(r * 1.2);
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const x = Math.round(tx + Math.cos(a) * r), z = Math.round(tz + Math.sin(a) * r);
      if (x >= 20 && z >= 20 && x < WORLD - 20 && z < WORLD - 20 && structFree(x, z, spacing)) return { x, z };
    }
  }
  return null;
}

// Removes a whole tree, so a road never leaves a canopy floating in the air.
function structFell(put, x, z, g) {
  for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) for (let y = g; y <= g + 13; y++) {
    const b = getBlock(x + dx, y, z + dz);
    if (b === LOG || b === LEAVES) put(x + dx, y, z + dz, AIR);
  }
}

function structRoadTile(put, x, z, natural, level, g) {
  if (g <= SEA) { put(x, SEA + 1, z, PLANKS, true); return; }
  if (!natural.includes(getBlock(x, g, z))) return;
  // Grade bare earth only. A crossing must not excavate a foundation or
  // bury a doorway cut into the side of a hill.
  for (let y = g + 1; y <= Math.max(g, level) + 3; y++) {
    const b = getBlock(x, y, z);
    if (b !== AIR && b !== LOG && b !== LEAVES && b !== CACTUS) return;
  }
  for (let y = g + 1; y <= g + 7; y++) {
    const b = getBlock(x, y, z);
    if (b === LOG || b === LEAVES) { structFell(put, x, z, g); break; }
    if (b === CACTUS) put(x, y, z, AIR);
  }
  for (let y = level + 1; y <= g; y++) put(x, y, z, AIR);
  for (let y = g; y < level; y++) put(x, y, z, DIRT);
  put(x, level, z, structHash(x, z) < 0.25 ? COBBLE : GRAVEL, true);
}

// Smooth the whole connected road network before rounding any elevation.
// Crossroads share samples, and short dips disappear without flattening hills.
function structGradeRoads(put, roads, natural) {
  const ground = new Uint8Array(WORLD * WORLD);
  let heights = new Float32Array(ground.length), next = new Float32Array(ground.length);
  const neighbours = [-1, 1, -WORLD, WORLD];
  for (const i of roads) {
    ground[i] = terrainHeight(i % WORLD, Math.floor(i / WORLD));
    heights[i] = Math.max(SEA + 1, ground[i]);
  }
  for (let pass = 0; pass < 20; pass++) {
    for (const i of roads) {
      let sum = heights[i], n = 1;
      for (const offset of neighbours) {
        const h = heights[i + offset];
        if (h) { sum += h; n++; }
      }
      next[i] = ground[i] <= SEA ? SEA + 1 : sum / n;
    }
    [heights, next] = [next, heights];
  }
  // Round once, then trim steep edges to single steps, including bridge ends.
  const queue = Array.from(roads);
  for (const i of roads) heights[i] = Math.round(heights[i]);
  for (let j = 0; j < queue.length; j++) {
    const i = queue[j], ceiling = heights[i] + 1;
    for (const offset of neighbours) {
      if (heights[i + offset] > ceiling) {
        heights[i + offset] = ceiling;
        queue.push(i + offset);
      }
    }
  }
  for (const i of roads) structRoadTile(put, i % WORLD, Math.floor(i / WORLD), natural, heights[i], ground[i]);
}

// A slightly wandering road. Returns its points so cover can line it.
function structRoad(roads, a, b) {
  const length = Math.hypot(b.x - a.x, b.z - a.z), phase = structHash(a.x, b.z) * 6.28;
  const ux = (b.x - a.x) / length, uz = (b.z - a.z) / length, points = [];
  for (let d = 0; d <= length; d += 0.5) {
    const t = d / length, bend = Math.sin(t * Math.PI) * Math.sin(t * 7 + phase) * 4;
    const x = a.x + ux * d - uz * bend, z = a.z + uz * d + ux * bend;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const px = Math.round(x) + i, pz = Math.round(z) + j;
      if (px >= 2 && pz >= 2 && px < WORLD - 2 && pz < WORLD - 2) roads.add(pz * WORLD + px);
    }
    if (d % 16 === 0) points.push({ x, z, nx: -uz, nz: ux });
  }
  return points;
}

/* Small cover, about shoulder high with notches to shoot through. It breaks up
   long sightlines so open ground is crossed in hops, not in one run. */
function structCover(put, cx, cz, natural) {
  const column = (x, z, h, type) => {
    const g = terrainHeight(x, z);
    if (g <= SEA || !natural.includes(getBlock(x, g, z)) || getBlock(x, g + 1, z) !== AIR) return;
    for (let y = g + 1; y <= g + h; y++) put(x, y, z, type);
  };
  const kind = Math.floor(structHash(cx * 3, cz * 5) * 4), flip = structHash(cx, cz * 3) < 0.5 ? 1 : -1;
  if (kind === 0) {
    for (let i = 0; i < 4; i++) column(cx + i * flip, cz, i === 2 ? 1 : 2, COBBLE);
    for (let i = 1; i < 3; i++) column(cx, cz + i * flip, 2, COBBLE);
  } else if (kind === 1) {
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) column(cx + i, cz + j, 2, PLANKS);
    column(cx + 2 * flip, cz, 1, PLANKS);
  } else if (kind === 2) {
    for (let i = -2; i <= 2; i++) if (i !== 1) column(cx + i, cz + Math.abs(i) * flip, 2, i === 0 ? GRAVEL : SAND);
  } else {
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      if (structHash(cx + i * 7, cz + j * 9) > 0.25) column(cx + i, cz + j, 1 + Math.floor(structHash(cx - i, cz - j) * 3), STONE);
    }
  }
}

function structNearVillage(x, z, reach) { return villageSites.some((v) => Math.hypot(v.x - x, v.z - z) < reach); }
function structNearSite(x, z, reach) { return battleSites.some((s) => Math.hypot(s.x - x, s.z - z) < reach); }

/* Called by generateTerrain() after villages, before waterfalls/critters.
   The map is planned, not scattered: a citadel in the middle, two rings of
   sites and roads that form loops. Every site can be reached two ways, so a
   fight can always be flanked and players never have to double back. */
function buildBattleSites() {
  battleSites.length = 0;
  battleSpawnPoints.length = 0;
  const put = (x, y, z, type, paved = false) => {
    if (x < 1 || z < 1 || x >= WORLD - 1 || z >= WORLD - 1 || y < 1 || y >= HEIGHT) return;
    if (paved) setPavedBlock(x, y, z, type);
    else setBlock(x, y, z, type);
  };
  const mid = WORLD / 2, turn = structHash(11, 23) * Math.PI * 2;
  const hubSpot = structSpotNear(mid, mid, 30, 0);
  const hub = hubSpot ? structCitadel(put, hubSpot.x, hubSpot.z) : null;
  if (hub) battleSites.push(hub);
  const plant = (radius, angle, kind) => {
    const spot = structSpotNear(mid + Math.cos(angle) * radius, mid + Math.sin(angle) * radius, 27, 30);
    if (!spot) return null;
    const site = STRUCT_KINDS[kind % STRUCT_KINDS.length](put, spot.x, spot.z);
    battleSites.push(site);
    return site;
  };
  const inner = [], outer = [];
  for (let i = 0; i < STRUCT_RING_SITES; i++) {
    const site = plant(STRUCT_INNER_RING, turn + i * Math.PI * 2 / STRUCT_RING_SITES, i);
    if (site) inner.push(site);
  }
  for (let i = 0; i < STRUCT_RING_SITES; i++) {
    const site = plant(STRUCT_OUTER_RING, turn + (i + 0.5) * Math.PI * 2 / STRUCT_RING_SITES, i + 2);
    if (site) outer.push(site);
  }

  const natural = STRUCT_NATURAL(), lanes = [], roads = new Set();
  inner.forEach((site, i) => { if (inner.length > 2) lanes.push(structRoad(roads, site, inner[(i + 1) % inner.length])); });
  if (hub) inner.forEach((site, i) => { if (i % 2 === 0) lanes.push(structRoad(roads, hub, site)); });
  outer.forEach((site) => {
    const near = inner.slice().sort((a, b) => Math.hypot(a.x - site.x, a.z - site.z) - Math.hypot(b.x - site.x, b.z - site.z));
    for (const other of near.slice(0, 2)) lanes.push(structRoad(roads, site, other));
  });
  structGradeRoads(put, roads, natural);

  const cover = (x, y, z, b) => { if (!roads.has(z * WORLD + x)) put(x, y, z, b); };
  for (const lane of lanes) {
    lane.forEach((point, i) => {
      const side = i % 2 ? 1 : -1, x = Math.round(point.x + point.nx * 5 * side), z = Math.round(point.z + point.nz * 5 * side);
      if (!structNearSite(x, z, 11) && !structNearVillage(x, z, 18)) structCover(cover, x, z, natural);
    });
  }
  // Cover in the gaps between roads, so no field is a free shooting gallery.
  for (let gx = 16; gx < WORLD - 12; gx += 26) for (let gz = 16; gz < WORLD - 12; gz += 26) {
    const x = gx + Math.floor(structHash(gx, gz) * 12), z = gz + Math.floor(structHash(gz, gx) * 12);
    if (structHash(gx * 3, gz * 3) < 0.7 && !structNearSite(x, z, 11) && !structNearVillage(x, z, 18)) structCover(cover, x, z, natural);
  }

  // Far more spawn points than players, around every site.
  for (const site of battleSites) {
    const reach = site.kind === 'citadel' ? 18 : 13;
    for (let i = 0; i < 3; i++) {
      const a = structHash(site.x + i, site.z - i) * Math.PI * 2 + i * 2.1;
      battleSpawnPoints.push({ x: site.x + Math.cos(a) * reach, z: site.z + Math.sin(a) * reach });
    }
  }
}

// Flush inlaid routes guide players through the map without adding obstacles.
function STRUCT_arenaFloor(mode, dx, dz) {
  const x = Math.abs(dx), z = Math.abs(dz);
  if (mode === 'moon') {
    const ring = Math.round(Math.hypot(x, z));
    if (ring === 11 || ring === 32 || ring === 53) return SNOW;
    if (Math.abs(z - 16) <= 2 || x <= 2) return STONEBRICK;
    return (x % 12 === 0 || z % 12 === 0) ? GRAVEL : STONE;
  }
  if (mode === 'lockdown') {
    if (x === 10 || z === 11 || z === 21) return STONEBRICK;
    return x <= 4 || Math.abs(z - 9) <= 1 || Math.abs(x - 14) <= 2 ? GRAVEL : SANDSTONE;
  }
  const lane = Math.min(Math.abs(x - 15), Math.abs(z - 14));
  if (lane === 3 || x + z === 12) return COBBLE;
  if (lane < 3 || x + z < 12) return GRAVEL;
  return Math.max(x, z) < 36 ? SANDSTONE : GRASS;
}

// Coordinates are relative to the centre and the top floor voxel. Keep the
// collision map and the visible mesh identical, including walkable roofs.
function STRUCT_buildArenaCover(put, cx, cz, floor, mode) {
  function box(x0, z0, x1, z1, bottom, top, material) {
    const xmax = Math.max(x0, x1), zmax = Math.max(z0, z1);
    for (let x = Math.min(x0, x1); x <= xmax; x++)
      for (let z = Math.min(z0, z1); z <= zmax; z++)
        for (let y = bottom; y <= top; y++) put(cx + x, floor + y, cz + z, material);
  }
  function crate(x, z, h = 2) {
    box(x - 1, z - 1, x + 1, z + 1, 1, h, PLANKS);
    box(x, z - 1, x, z + 1, h, h, LOG);
  }
  // A cross passage with four three-wide doors, a lintel and a roof.
  function hall(x, z, w, d, material, roof) {
    for (const k of [-1, 1]) for (const s of [-1, 1]) {
      box(x + k * w, z + s * 2, x + k * w, z + s * d, 1, 4, material);
      box(x + k * 2, z + s * d, x + k * w, z + s * d, 1, 4, material);
      box(x + k * w, z + s * d, x + k * w, z + s * d, 1, 5, STONEBRICK);
    }
    box(x - w, z - d, x + w, z + d, 5, 5, roof);
    for (const k of [-1, 1]) {
      box(x - 1, z + k * d, x + 1, z + k * d, 4, 4, LOG);
      box(x + k * w, z - 1, x + k * w, z + 1, 4, 4, LOG);
    }
    box(x - 1, z - 1, x + 1, z + 1, 5, 5, GLASS);
  }
  if (mode === 'gungame') {
    // Market square: open boulevards around a central court. Cut through a
    // roofed hall or take a stall-lined diagonal instead of circling the block.
    box(-3, -3, 3, 3, 1, 1, STONEBRICK);
    box(-1, -1, 1, 1, 2, 6, SANDSTONE);
    box(-2, -2, 2, 2, 7, 7, BRICK);
    box(0, 0, 0, 0, 8, 8, GOLD_BLOCK);
    for (const sign of [-1, 1]) {
      hall(sign * 27, 0, 6, 7, BRICK, PLANKS);
      hall(0, sign * 27, 7, 5, SANDSTONE, BRICK);
      box(-5, sign * 9, 5, sign * 9, 1, 2, COBBLE);
      for (const side of [-1, 1]) {
        const x = sign * 26, z = side * 24;
        const canopy = sign === side ? BRICK : PLANKS;
        for (const dx of [-5, 5]) for (const dz of [-4, 4])
          box(x + dx, z + dz, x + dx, z + dz, 1, 4, LOG);
        for (let i = -6; i <= 6; i++)
          box(x + i, z - 5, x + i, z + 5, 5, 5, i % 3 === 0 ? SANDSTONE : canopy);
        box(x - 3, z, x + 3, z, 1, 2, PLANKS);
        crate(9 * sign, 6 * side);
        crate(16 * sign, 27 * side);
        crate(35 * sign, 10 * side);
        box(38 * sign, 20 * side, 38 * sign, 27 * side, 1, 3, COBBLE);
        box(17 * sign, 38 * side, 24 * sign, 38 * side, 1, 3, BRICK);
        crate(46 * sign, 7 * side);
        crate(7 * sign, 46 * side);
      }
    }
    return;
  }
  // Both team pads have two clear exits and a solid screen on the centre line.
  const moon = mode === 'moon';
  for (const s of [-1, 1]) {
    const x = s * (moon ? 32 : 13);
    const trim = s < 0 ? BRICK : DIAMOND_BLOCK;
    box(x, -4, x, 4, 1, 3, STONEBRICK);
    box(x, -4, x, 4, 4, 4, moon ? SNOW : PLANKS);
    for (const end of [-4, 4]) box(x, end, x, end, 1, 4, trim);
  }
  if (!moon) {
    // Lockdown: an offset pair of corners in each quadrant, short alleys
    // between buildings and a clear outer loop around both flanks.
    box(-1, -2, 1, 2, 1, 3, BRICK);
    box(-1, -2, 1, 2, 4, 4, STONEBRICK);
    const turn = structHash(16, 37) < 0.5 ? 1 : -1;
    for (const s of [-1, 1]) {
      box(-3, s * 15, 3, s * 15, 1, 3, COBBLE);
      crate(0, s * 25);
      for (const t of [-1, 1]) {
        hall(s * 16, t * 16, 5, 4, t === turn ? BRICK : SANDSTONE, PLANKS);
        box(s * 5, t * 6, s * 9, t * 6, 1, 3, BRICK);
        box(s * 5, t * 6, s * 5, t * 3, 1, 3, BRICK);
        box(s * 6, t * 13, s * 6, t * 18, 1, 2, STONEBRICK);
        crate(s * 24, t * 8);
        crate(s * (t === turn ? 10 : 14), t * 24);
      }
    }
    return;
  }

  // Low gravity: two low east-west skyways, crossed by a higher north-south
  // spine. Both levels have stairs; ground routes pass underneath the decks.
  box(-2, -19, 2, 19, 8, 8, SNOW);
  box(-4, -4, 4, 4, 8, 8, STONEBRICK);
  box(-1, -1, 1, 1, 8, 8, DIAMOND_BLOCK);
  for (const s of [-1, 1]) {
    const z = s * 16;
    box(-28, z - 2, 28, z + 2, 4, 4, STONEBRICK);
    box(-28, z, 28, z, 4, 4, SNOW);
    box(-4, z - 4, 4, z + 4, 8, 8, SNOW);
    box(-1, z - 1, 1, z + 1, 1, 7, STONEBRICK);
    box(-1, z - 1, 1, z + 1, 6, 6, DIAMOND_BLOCK);
    box(-4, s * 35, 4, s * 35, 1, 4, STONEBRICK);
    box(s * 12, -3, s * 13, 3, 1, 3, STONEBRICK);
    for (const t of [-1, 1]) {
      const x = t * 24;
      box(x - 5, z - 5, x + 5, z + 5, 4, 4, SNOW);
      box(x - 2, z - 2, x + 2, z + 2, 4, 4, DIAMOND_BLOCK);
      for (const dx of [-4, 4]) for (const dz of [-4, 4])
        box(x + dx, z + dz, x + dx, z + dz, 1, 3, STONEBRICK);
      // Four single steps from ground to side deck, then from bridge to spine.
      for (let k = 1; k <= 4; k++) {
        box(t * (34 - k), z - 2, t * (34 - k), z + 2, 1, k, STONEBRICK);
        box(t * (9 - k), z - 1, t * (9 - k), z + 1, 5, 4 + k, SNOW);
      }
      box(t * 17, z - 1, t * 17, z + 1, 1, 3, STONEBRICK);
      box(t * 14, s * 18, t * 17, s * 18, 5, 6, GLASS);
      box(t * 3, s * 3, t * 3, s * 3, 1, 7, STONEBRICK);
      box(t * 6, s * 27, t * 12, s * 27, 1, 3, STONEBRICK);
      box(t * 25, s * 32, t * 32, s * 39, 1, 4, STONEBRICK);
      box(t * 25, s * 32, t * 32, s * 39, 4, 4, SNOW);
      box(t * 44, s * 22, t * 47, s * 28, 1, 3, STONEBRICK);
      box(t * 49, s * 6, t * 52, s * 11, 1, 3, SNOW);
      box(t * 12, s * 48, t * 17, s * 51, 1, 3, SNOW);
    }
  }
}
