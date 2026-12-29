/* Blockcraft PvP — WASM Kernel Bridge (physics, DDA raycast, greedy chunk meshing).
   01-wasm-bridge.js
   Loads after 04-runtime.js and before 10-textures.js.
   Exposes window.BC_WASM with synchronous access once instantiated during boot
   (loaded ahead of scripts in index.html so blocks Uint8Array is backed directly
   by WASM linear memory when available, with automatic JS fallback). */
'use strict';

(function () {
  const existing = window.__bcWasmRaw || null;
  const api = {
    ready: false,
    exports: null,
    memory: null,
    blocksView: null,
    scratchF64: null,
    stats: { greedyChunks: 0, greedyVerts: 0, greedyIndices: 0, physCalls: 0, rayCalls: 0 },

    attach(instance) {
      if (!instance || !instance.exports || !instance.exports.memory) return false;
      const ex = instance.exports;
      const mem = ex.memory;
      const blocksPtr = ex.get_blocks_ptr();
      const blocksLen = ex.get_blocks_len();
      const scratchPtr = ex.get_scratch_ptr();

      api.exports = ex;
      api.memory = mem;
      api.blocksView = new Uint8Array(mem.buffer, blocksPtr, blocksLen);
      api.scratchF64 = new Float64Array(mem.buffer, scratchPtr, 16);
      api.ready = true;
      return true;
    },

    syncBlockTiles(defs) {
      if (!api.ready || !defs) return;
      const ex = api.exports;
      for (const key in defs) {
        const id = Number(key);
        const d = defs[key];
        if (!Number.isInteger(id) || id < 0 || id >= 32 || !d) continue;
        ex.set_block_tile(id, d.top | 0, d.side | 0, d.bottom | 0);
      }
    },

    axisMoveVoxels(box, axisIndex, amount) {
      api.stats.physCalls++;
      const ex = api.exports;
      const hit = ex.phys_axis_move_voxels(box.x, box.y, box.z, box.w, box.h, axisIndex, amount);
      const s = api.scratchF64;
      box.x = s[0];
      box.y = s[1];
      box.z = s[2];
      return hit !== 0;
    },

    sweepVoxels(box, dx, dy, dz, out) {
      api.stats.physCalls++;
      const ex = api.exports;
      const mask = ex.phys_sweep_voxels(box.x, box.y, box.z, box.w, box.h, dx, dy, dz);
      const s = api.scratchF64;
      out.x = s[0];
      out.y = s[1];
      out.z = s[2];
      out.hitX = (mask & 1) !== 0;
      out.hitY = (mask & 2) !== 0;
      out.hitZ = (mask & 4) !== 0;
      return out;
    },

    overlapsVoxels(box) {
      api.stats.physCalls++;
      return api.exports.phys_overlaps_voxels(box.x, box.y, box.z, box.w, box.h) !== 0;
    },

    supportAt(x, y, z, w, depth) {
      api.stats.physCalls++;
      return api.exports.phys_support_at(x, y, z, w, depth);
    },

    stepTop(box, axisIndex, amount) {
      api.stats.physCalls++;
      return api.exports.phys_step_top(box.x, box.y, box.z, box.w, box.h, axisIndex, amount);
    },

    raycastVoxel(ox, oy, oz, dx, dy, dz, maxDist, hitGlass) {
      api.stats.rayCalls++;
      const hit = api.exports.raycast_voxel_dda(ox, oy, oz, dx, dy, dz, maxDist, hitGlass ? 1 : 0);
      if (!hit) return null;
      const s = api.scratchF64;
      return {
        x: s[0], y: s[1], z: s[2],
        px: s[3], py: s[4], pz: s[5],
        nx: s[6], ny: s[7], nz: s[8],
        dist: s[9],
        block: s[10] | 0
      };
    },

    buildChunkGreedy(cx, cz, pass) {
      return api.meshGeometry(bcPackChunk(api.exports, cx, cz, pass, ATLAS_COLS, ATLAS_ROWS));
    },
    meshGeometry(data) {
      if (!data) return null;
      const [pos,norm,uv,tile,shade,idx] = data;
      api.stats.greedyChunks++;
      api.stats.greedyVerts += shade.length;
      api.stats.greedyIndices += idx.length;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      geo.setAttribute('aTileCell', new THREE.BufferAttribute(tile, 2));
      geo.setAttribute('aShade', new THREE.BufferAttribute(shade, 1));
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
      geo.computeBoundingSphere();
      return geo;
    }
  };

  if (existing) api.attach(existing);
  window.BC_WASM = api;
  if (typeof BC !== 'undefined' && BC.api) BC.api.wasm = api;
})();

// Also runs inside the meshing worker. Only the compact output arrays leave
// the kernel; the live collision buffer is never transferred or detached.
function bcPackChunk(ex, cx, cz, pass, cols, rows) {
  const vc = ex.build_chunk_greedy(cx, cz, pass);
  if (vc === 0) return null;
  const buf = ex.memory.buffer;
  const ic = new Float64Array(buf, ex.get_scratch_ptr(), 1)[0] | 0;
  const pos = new Float32Array(buf, ex.get_mesh_pos_ptr(), vc * 3).slice();
  // Axis normals are -1, 0 or 1 and greedy UVs are integer block counts.
  // Keep these exact in bytes; one float carries the identical R/G/B shade.
  const norm = new Int8Array(new Float32Array(buf, ex.get_mesh_norm_ptr(), vc * 3));
  const uv = new Uint8Array(new Float32Array(buf, ex.get_mesh_uv_ptr(), vc * 2));
  const rects = new Float32Array(buf, ex.get_mesh_tile_ptr(), vc * 4);
  const colors = new Float32Array(buf, ex.get_mesh_col_ptr(), vc * 3);
  const tile = new Uint8Array(vc * 2), shade = new Float32Array(vc);
  for (let i = 0; i < vc; i++) {
    tile[i * 2] = rects[i * 4] * cols;
    tile[i * 2 + 1] = rects[i * 4 + 1] * rows;
    shade[i] = colors[i * 3];
  }
  const idx = vc <= 65535
    ? new Uint16Array(new Uint32Array(buf, ex.get_mesh_idx_ptr(), ic))
    : new Uint32Array(buf, ex.get_mesh_idx_ptr(), ic).slice();
  return [pos, norm, uv, tile, shade, idx];
}
