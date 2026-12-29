'use strict';

// Offline Node test for the Rust -> WASM voxel physics, DDA raycast & greedy meshing kernel.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

// Use the same worker sources and structured-clone semantics as a browser.
// A block outside a chunk can change a corner's shade without changing a face.
function checkTerrainReuse(module, blocks) {
  const src = file => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
  const packer = src('01-wasm-bridge.js');
  const layers = src('30-meshing.js');
  const worker = src('31-mesh-jobs.js');
  let result;
  const self = { postMessage(msg, transfer = []) { result = structuredClone(msg, { transfer }); } };
  Function('self', [
    packer.slice(packer.indexOf('function bcPackChunk(')),
    layers.slice(layers.indexOf('function chunkLayerMask('), layers.indexOf('function rebuildChunk(')),
    worker.slice(worker.indexOf('function bcMeshWorker('), worker.indexOf('BC.api.meshJobs =')),
    'bcMeshWorker();'
  ].join('\n'))(self);
  self.onmessage({ data: { module, count: 16, width: 256, height: 80, size: 16, glass: 11,
    water: 10, cols: 8, rows: 8, tiles: { 3: { top: 3, side: 3, bottom: 3 } } } });
  const build = (data = { world: blocks }) => {
    result = null;
    self.onmessage({ data: { id: 1, keys: [0], seed: 7, ...data } });
    return result;
  };
  const original = build();
  assert.equal(build().reused, true);
  const corner = (11 * 256 + 16) * 256 + 16;
  blocks[corner] = 3;
  const edit = build({ changes: Uint32Array.of((corner << 8) | 3) });
  assert.notDeepEqual(edit.packed[0][4], original.packed[0][4]);
  assert.deepEqual(build().packed, edit.packed, 'the diagonal neighbour invalidates the old shading');
  blocks[corner] = 0;
  const restored = build();
  assert.equal(restored.reused, true);
  assert.deepEqual(restored.packed, original.packed);
  assert.ok(!build({ world: blocks, seed: 8 }).reused, 'changing the seed drops the previous map');
}

async function run() {
  const wasmPath = path.resolve(__dirname, '..', 'assets', 'wasm', 'blockcraft_wasm.wasm');
  const bytes = fs.readFileSync(wasmPath);
  const { instance, module } = await WebAssembly.instantiate(bytes, {});
  const ex = instance.exports;
  const mem = ex.memory;

  const blocksPtr = ex.get_blocks_ptr();
  const blocksLen = ex.get_blocks_len();
  assert.equal(blocksLen, 256 * 256 * 80, 'Voxel buffer length should be 256*256*80');

  const blocks = new Uint8Array(mem.buffer, blocksPtr, blocksLen);
  const scratch = new Float64Array(mem.buffer, ex.get_scratch_ptr(), 16);

  // Register grass (1) and stone (3) tiles
  ex.set_block_tile(1, 0, 1, 2);
  ex.set_block_tile(3, 3, 3, 3);

  // Build a flat 16x16 floor of stone at y = 10 inside chunk (0,0)
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      ex.set_voxel(x, 10, z, 3);
    }
  }
  assert.equal(blocks[(10 * 256 + 5) * 256 + 5], 3, 'Voxel write visible in shared linear memory');

  // 1. Greedy meshing test: a flat 16x16 slab (256 blocks) should collapse its top & bottom faces
  //    into just 2 merged quads (instead of 256*2 = 512 quads!) plus 4 side strips = 6 quads = 24 verts.
  const vc = ex.build_chunk_greedy(0, 0, 0);
  const ic = scratch[0] | 0;
  assert.ok(vc > 0 && vc <= 40, `Expected <= 40 greedy vertices for 16x16 slab, got ${vc}`);
  assert.equal(ic, (vc / 4) * 6, 'Index count must be 6 per quad');

  // 2. Swept AABB physics test: falling onto y=10 (top face at y=11) should stop cleanly at y=11.0
  const hitMask = ex.phys_sweep_voxels(8.5, 13.0, 8.5, 0.3, 1.8, 0.0, -5.0, 0.0);
  assert.equal((hitMask & 2) !== 0, true, 'Downward sweep must report Y hit');
  assert.ok(Math.abs(scratch[1] - 11.0) < 1e-4, `Expected landing at y=11.0, got ${scratch[1]}`);

  // 3. Support query right on top of the slab
  const support = ex.phys_support_at(8.5, 11.0, 8.5, 0.3, 0.5);
  assert.equal(support, 11.0, 'Support surface must be 11.0');

  // 4. Overlap query: standing at y=11 is clear; embedded at y=10.5 overlaps
  assert.equal(ex.phys_overlaps_voxels(8.5, 11.0, 8.5, 0.3, 1.8), 0, 'Standing on slab should not overlap');
  assert.equal(ex.phys_overlaps_voxels(8.5, 10.5, 8.5, 0.3, 1.8), 1, 'Embedded in slab should overlap');

  // 5. Exact DDA voxel raycast downward from y=15 hits (8, 10, 8) at distance 4.0 with normal (0, 1, 0)
  const hit = ex.raycast_voxel_dda(8.5, 15.0, 8.5, 0.0, -1.0, 0.0, 20.0, 1);
  assert.equal(hit, 1, 'Downward raycast must hit slab');
  assert.equal(scratch[0], 8);
  assert.equal(scratch[1], 10);
  assert.equal(scratch[2], 8);
  assert.equal(scratch[7], 1, 'Hit normal Y should be +1');
  assert.ok(Math.abs(scratch[9] - 4.0) < 1e-6, `Hit distance should be 4.0, got ${scratch[9]}`);

  checkTerrainReuse(module, blocks);
  console.log(`WASM Kernel OK: 16x16 slab merged to ${vc} verts (${ic / 3} tris), sweep/support/overlap/DDA raycast and terrain reuse verified.`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
