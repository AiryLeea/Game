//! Blockcraft PvP — WASM Voxel Physics, Raycasting & Greedy Meshing Kernel.
//!
//! Layout matches JS `10-textures.js`:
//!   WORLD = 256 (16 x 16 chunks of 16), HEIGHT = 80
//!   index(x, y, z) = (y * WORLD + z) * WORLD + x
//!
//! Zero-dependency `cdylib` targeting `wasm32-unknown-unknown`.
//! JS writes directly into the exported static voxel buffer (`get_blocks_ptr`)
//! and reads generated chunk mesh buffers (`mesh_*_ptr`) straight into
//! Three.js `BufferAttribute` typed arrays with no serialization overhead.

#![allow(clippy::too_many_arguments)]

const CHUNK: usize = 16;
const WORLD: usize = 256;
const HEIGHT: usize = 80;
const BLOCK_COUNT: usize = WORLD * WORLD * HEIGHT; // 5,242,880 bytes (~5 MiB)

const AIR: u8 = 0;
const STONE: u8 = 3;
const WATER: u8 = 10;
const GLASS: u8 = 11;

const PHYS_EPS: f64 = 0.00001;
const STEP_UP: f64 = 1.02;

// Max vertices/indices for a single 16x80x16 chunk pass (greedy-merged is far smaller,
// but reserve generous scratch buffers so worst-case checkerboards never overflow).
const MAX_QUADS: usize = 65536;
const MAX_VERTS: usize = MAX_QUADS * 4;
const MAX_INDICES: usize = MAX_QUADS * 6;

static mut BLOCKS: [u8; BLOCK_COUNT] = [0; BLOCK_COUNT];

// Tile table per block ID (0..32): [top, side, bottom]
static mut BLOCK_TILES: [[u8; 3]; 32] = [[0; 3]; 32];

// Mesh output scratch buffers (reused on every chunk build)
static mut MESH_POS: [f32; MAX_VERTS * 3] = [0.0; MAX_VERTS * 3];
static mut MESH_NORM: [f32; MAX_VERTS * 3] = [0.0; MAX_VERTS * 3];
static mut MESH_UV: [f32; MAX_VERTS * 2] = [0.0; MAX_VERTS * 2];
// Packed tile rect [u0, v0, du, dv] per vertex so greedy quads tile textures cleanly in WebGL2 shader
static mut MESH_TILE: [f32; MAX_VERTS * 4] = [0.0; MAX_VERTS * 4];
static mut MESH_COL: [f32; MAX_VERTS * 3] = [0.0; MAX_VERTS * 3];
static mut MESH_IDX: [u32; MAX_INDICES] = [0; MAX_INDICES];

// Scratch output for sweep & raycast calls (avoids heap alloc / multi-value ABI issues)
// [0]=x, [1]=y, [2]=z, [3]=hitX, [4]=hitY, [5]=hitZ, [6]=nx, [7]=ny, [8]=nz, [9]=dist, [10]=block
static mut SCRATCH_OUT: [f64; 16] = [0.0; 16];

// Greedy mask cell for one slice (max 80 x 16 = 1280 cells)
#[derive(Copy, Clone, PartialEq, Eq)]
struct MaskCell {
    present: bool,
    tile: u8,
    ao0: u8,
    ao1: u8,
    ao2: u8,
    ao3: u8,
    is_water: bool,
}

impl MaskCell {
    const EMPTY: Self = Self {
        present: false,
        tile: 0,
        ao0: 0,
        ao1: 0,
        ao2: 0,
        ao3: 0,
        is_water: false,
    };
}

static mut GREEDY_MASK: [MaskCell; HEIGHT * CHUNK] = [MaskCell::EMPTY; HEIGHT * CHUNK];

const AO_LEVELS: [f32; 4] = [0.46, 0.65, 0.83, 1.0];

#[inline(always)]
unsafe fn get_block_raw(x: i32, y: i32, z: i32) -> u8 {
    if y < 0 {
        return STONE;
    }
    if x < 0 || x >= WORLD as i32 || z < 0 || z >= WORLD as i32 || y >= HEIGHT as i32 {
        return AIR;
    }
    let idx = ((y as usize) * WORLD + (z as usize)) * WORLD + (x as usize);
    *BLOCKS.as_ptr().add(idx)
}

#[inline(always)]
unsafe fn is_solid(x: i32, y: i32, z: i32) -> bool {
    let b = get_block_raw(x, y, z);
    b != AIR && b != WATER
}

#[inline(always)]
unsafe fn is_opaque(x: i32, y: i32, z: i32) -> bool {
    let b = get_block_raw(x, y, z);
    b != AIR && b != WATER && b != GLASS
}

/* ==================== Exported Memory Pointers ==================== */

#[no_mangle]
pub extern "C" fn get_blocks_ptr() -> *mut u8 {
    unsafe { BLOCKS.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn get_blocks_len() -> usize {
    BLOCK_COUNT
}

#[no_mangle]
pub extern "C" fn get_scratch_ptr() -> *mut f64 {
    unsafe { SCRATCH_OUT.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn get_mesh_pos_ptr() -> *const f32 {
    unsafe { MESH_POS.as_ptr() }
}

#[no_mangle]
pub extern "C" fn get_mesh_norm_ptr() -> *const f32 {
    unsafe { MESH_NORM.as_ptr() }
}

#[no_mangle]
pub extern "C" fn get_mesh_uv_ptr() -> *const f32 {
    unsafe { MESH_UV.as_ptr() }
}

#[no_mangle]
pub extern "C" fn get_mesh_tile_ptr() -> *const f32 {
    unsafe { MESH_TILE.as_ptr() }
}

#[no_mangle]
pub extern "C" fn get_mesh_col_ptr() -> *const f32 {
    unsafe { MESH_COL.as_ptr() }
}

#[no_mangle]
pub extern "C" fn get_mesh_idx_ptr() -> *const u32 {
    unsafe { MESH_IDX.as_ptr() }
}

#[no_mangle]
pub extern "C" fn set_block_tile(block_id: u32, top: u32, side: u32, bottom: u32) {
    if (block_id as usize) < 32 {
        unsafe {
            BLOCK_TILES[block_id as usize] = [top as u8, side as u8, bottom as u8];
        }
    }
}

#[no_mangle]
pub extern "C" fn set_voxel(x: i32, y: i32, z: i32, b: u32) {
    if x < 0 || x >= WORLD as i32 || z < 0 || z >= WORLD as i32 || y < 0 || y >= HEIGHT as i32 {
        return;
    }
    let idx = ((y as usize) * WORLD + (z as usize)) * WORLD + (x as usize);
    unsafe {
        *BLOCKS.as_mut_ptr().add(idx) = b as u8;
    }
}

/* ==================== Swept AABB Voxel Physics ==================== */

#[inline]
unsafe fn axis_move_internal(
    bx: &mut f64,
    by: &mut f64,
    bz: &mut f64,
    w: f64,
    h: f64,
    axis: u32,
    amount: f64,
) -> bool {
    if !amount.is_finite() || amount == 0.0 {
        return false;
    }
    let px = *bx + if axis == 0 { amount } else { 0.0 };
    let py = *by + if axis == 1 { amount } else { 0.0 };
    let pz = *bz + if axis == 2 { amount } else { 0.0 };

    let min_x = (bx.min(px) - w + PHYS_EPS).floor() as i32;
    let max_x = (bx.max(px) + w - PHYS_EPS).floor() as i32;
    let min_y = (by.min(py) + PHYS_EPS).floor() as i32;
    let max_y = (by.max(py) + h - PHYS_EPS).floor() as i32;
    let min_z = (bz.min(pz) - w + PHYS_EPS).floor() as i32;
    let max_z = (bz.max(pz) + w - PHYS_EPS).floor() as i32;

    let edge = match axis {
        0 => *bx + if amount > 0.0 { w } else { -w },
        1 => *by + if amount > 0.0 { h } else { 0.0 },
        _ => *bz + if amount > 0.0 { w } else { -w },
    };

    let mut allowed = amount;
    for x in min_x..=max_x {
        for y in min_y..=max_y {
            for z in min_z..=max_z {
                if !is_solid(x, y, z) {
                    continue;
                }
                let face = match axis {
                    0 => x as f64,
                    1 => y as f64,
                    _ => z as f64,
                };
                let gap = face + (if amount < 0.0 { 1.0 } else { 0.0 }) - edge;
                if amount > 0.0 && gap >= -PHYS_EPS && gap < allowed {
                    allowed = gap.max(0.0);
                } else if amount < 0.0 && gap <= PHYS_EPS && gap > allowed {
                    allowed = gap.min(0.0);
                }
            }
        }
    }

    match axis {
        0 => *bx += allowed,
        1 => *by += allowed,
        _ => *bz += allowed,
    }
    allowed != amount
}

#[no_mangle]
pub extern "C" fn phys_axis_move_voxels(
    x: f64,
    y: f64,
    z: f64,
    w: f64,
    h: f64,
    axis: u32,
    amount: f64,
) -> u32 {
    unsafe {
        let mut bx = x;
        let mut by = y;
        let mut bz = z;
        let hit = axis_move_internal(&mut bx, &mut by, &mut bz, w, h, axis, amount);
        SCRATCH_OUT[0] = bx;
        SCRATCH_OUT[1] = by;
        SCRATCH_OUT[2] = bz;
        if hit { 1 } else { 0 }
    }
}

#[no_mangle]
pub extern "C" fn phys_sweep_voxels(
    x: f64,
    y: f64,
    z: f64,
    w: f64,
    h: f64,
    dx: f64,
    dy: f64,
    dz: f64,
) -> u32 {
    unsafe {
        let mut bx = x;
        let mut by = y;
        let mut bz = z;
        let hy = axis_move_internal(&mut bx, &mut by, &mut bz, w, h, 1, dy);
        let hx = axis_move_internal(&mut bx, &mut by, &mut bz, w, h, 0, dx);
        let hz = axis_move_internal(&mut bx, &mut by, &mut bz, w, h, 2, dz);
        SCRATCH_OUT[0] = bx;
        SCRATCH_OUT[1] = by;
        SCRATCH_OUT[2] = bz;
        SCRATCH_OUT[3] = if hx { 1.0 } else { 0.0 };
        SCRATCH_OUT[4] = if hy { 1.0 } else { 0.0 };
        SCRATCH_OUT[5] = if hz { 1.0 } else { 0.0 };
        ((hx as u32) | ((hy as u32) << 1) | ((hz as u32) << 2))
    }
}

#[no_mangle]
pub extern "C" fn phys_overlaps_voxels(x: f64, y: f64, z: f64, w: f64, h: f64) -> u32 {
    let x0 = (x - w + PHYS_EPS).floor() as i32;
    let x1 = (x + w - PHYS_EPS).floor() as i32;
    let y0 = (y + PHYS_EPS).floor() as i32;
    let y1 = (y + h - PHYS_EPS).floor() as i32;
    let z0 = (z - w + PHYS_EPS).floor() as i32;
    let z1 = (z + w - PHYS_EPS).floor() as i32;
    unsafe {
        for bx in x0..=x1 {
            for by in y0..=y1 {
                for bz in z0..=z1 {
                    if is_solid(bx, by, bz) {
                        return 1;
                    }
                }
            }
        }
    }
    0
}

#[no_mangle]
pub extern "C" fn phys_support_at(x: f64, y: f64, z: f64, w: f64, depth: f64) -> f64 {
    let half = w.max(0.02);
    let reach = depth.max(0.05);
    let x0 = (x - half + PHYS_EPS).floor() as i32;
    let x1 = (x + half - PHYS_EPS).floor() as i32;
    let z0 = (z - half + PHYS_EPS).floor() as i32;
    let z1 = (z + half - PHYS_EPS).floor() as i32;
    let y0 = (y - PHYS_EPS).floor() as i32;
    let y_end = (y - reach).floor() as i32;
    let mut best = f64::NEG_INFINITY;
    unsafe {
        for bx in x0..=x1 {
            for bz in z0..=z1 {
                let mut by = y0;
                while by >= y_end {
                    if is_solid(bx, by, bz) {
                        let top = (by + 1) as f64;
                        if top <= y + PHYS_EPS && top >= y - reach && top > best {
                            best = top;
                        }
                        break;
                    }
                    by -= 1;
                }
            }
        }
    }
    best
}

#[no_mangle]
pub extern "C" fn phys_step_top(x: f64, y: f64, z: f64, w: f64, h: f64, axis: u32, amount: f64) -> f64 {
    let ex = x + if axis == 0 { amount } else { 0.0 };
    let ez = z + if axis == 2 { amount } else { 0.0 };
    let min_x = (x.min(ex) - w + PHYS_EPS).floor() as i32;
    let max_x = (x.max(ex) + w - PHYS_EPS).floor() as i32;
    let min_z = (z.min(ez) - w + PHYS_EPS).floor() as i32;
    let max_z = (z.max(ez) + w - PHYS_EPS).floor() as i32;
    let min_y = (y - 0.05).floor() as i32;
    let max_y = (y + STEP_UP).floor() as i32;
    let max_h = y + h - PHYS_EPS;
    let mut top = f64::NEG_INFINITY;
    unsafe {
        for bx in min_x..=max_x {
            for bz in min_z..=max_z {
                for by in min_y..=max_y {
                    if !is_solid(bx, by, bz) {
                        continue;
                    }
                    if (by as f64) >= max_h {
                        continue;
                    }
                    let cell_top = (by + 1) as f64;
                    if cell_top <= y + 0.04 || cell_top > y + STEP_UP {
                        continue;
                    }
                    if cell_top > top {
                        top = cell_top;
                    }
                }
            }
        }
    }
    top
}

/* ==================== Exact DDA Voxel Raycast ==================== */

/// Exact Amanatides & Woo 3D DDA voxel raycast.
/// Used for instant hitscan bullet occlusion, line-of-sight checks, and host authority verification.
/// Returns 1 if a solid block is hit within `max_dist`, writing hit position, normal,
/// voxel coord, distance and block id into `SCRATCH_OUT[0..11]`.
#[no_mangle]
pub extern "C" fn raycast_voxel_dda(
    ox: f64,
    oy: f64,
    oz: f64,
    dx: f64,
    dy: f64,
    dz: f64,
    max_dist: f64,
    hit_glass: u32,
) -> u32 {
    let len = (dx * dx + dy * dy + dz * dz).sqrt();
    if !len.is_finite() || len < 1e-9 || max_dist <= 0.0 {
        return 0;
    }
    let rx = dx / len;
    let ry = dy / len;
    let rz = dz / len;

    let mut ix = ox.floor() as i32;
    let mut iy = oy.floor() as i32;
    let mut iz = oz.floor() as i32;

    let step_x = if rx > 0.0 { 1 } else if rx < 0.0 { -1 } else { 0 };
    let step_y = if ry > 0.0 { 1 } else if ry < 0.0 { -1 } else { 0 };
    let step_z = if rz > 0.0 { 1 } else if rz < 0.0 { -1 } else { 0 };

    let t_delta_x = if rx != 0.0 { (1.0 / rx).abs() } else { f64::INFINITY };
    let t_delta_y = if ry != 0.0 { (1.0 / ry).abs() } else { f64::INFINITY };
    let t_delta_z = if rz != 0.0 { (1.0 / rz).abs() } else { f64::INFINITY };

    let mut t_max_x = if rx > 0.0 {
        ((ix + 1) as f64 - ox) * t_delta_x
    } else if rx < 0.0 {
        (ox - ix as f64) * t_delta_x
    } else {
        f64::INFINITY
    };
    let mut t_max_y = if ry > 0.0 {
        ((iy + 1) as f64 - oy) * t_delta_y
    } else if ry < 0.0 {
        (oy - iy as f64) * t_delta_y
    } else {
        f64::INFINITY
    };
    let mut t_max_z = if rz > 0.0 {
        ((iz + 1) as f64 - oz) * t_delta_z
    } else if rz < 0.0 {
        (oz - iz as f64) * t_delta_z
    } else {
        f64::INFINITY
    };

    let mut t = 0.0;
    let mut nx = 0.0;
    let mut ny = 0.0;
    let mut nz = 0.0;

    unsafe {
        // Check starting cell if solid
        let start_b = get_block_raw(ix, iy, iz);
        let start_hit = start_b != AIR && start_b != WATER && (hit_glass != 0 || start_b != GLASS);
        if start_hit {
            SCRATCH_OUT[0] = ix as f64;
            SCRATCH_OUT[1] = iy as f64;
            SCRATCH_OUT[2] = iz as f64;
            SCRATCH_OUT[3] = ox;
            SCRATCH_OUT[4] = oy;
            SCRATCH_OUT[5] = oz;
            SCRATCH_OUT[6] = 0.0;
            SCRATCH_OUT[7] = 1.0;
            SCRATCH_OUT[8] = 0.0;
            SCRATCH_OUT[9] = 0.0;
            SCRATCH_OUT[10] = start_b as f64;
            return 1;
        }

        let max_steps = ((max_dist * 3.2) as usize).min(2048);
        for _ in 0..max_steps {
            if t_max_x < t_max_y {
                if t_max_x < t_max_z {
                    t = t_max_x;
                    if t > max_dist {
                        return 0;
                    }
                    ix += step_x;
                    t_max_x += t_delta_x;
                    nx = -(step_x as f64);
                    ny = 0.0;
                    nz = 0.0;
                } else {
                    t = t_max_z;
                    if t > max_dist {
                        return 0;
                    }
                    iz += step_z;
                    t_max_z += t_delta_z;
                    nx = 0.0;
                    ny = 0.0;
                    nz = -(step_z as f64);
                }
            } else if t_max_y < t_max_z {
                t = t_max_y;
                if t > max_dist {
                    return 0;
                }
                iy += step_y;
                t_max_y += t_delta_y;
                nx = 0.0;
                ny = -(step_y as f64);
                nz = 0.0;
            } else {
                t = t_max_z;
                if t > max_dist {
                    return 0;
                }
                iz += step_z;
                t_max_z += t_delta_z;
                nx = 0.0;
                ny = 0.0;
                nz = -(step_z as f64);
            }

            let b = get_block_raw(ix, iy, iz);
            let is_hit = b != AIR && b != WATER && (hit_glass != 0 || b != GLASS);
            if is_hit {
                SCRATCH_OUT[0] = ix as f64;
                SCRATCH_OUT[1] = iy as f64;
                SCRATCH_OUT[2] = iz as f64;
                SCRATCH_OUT[3] = ox + rx * t;
                SCRATCH_OUT[4] = oy + ry * t;
                SCRATCH_OUT[5] = oz + rz * t;
                SCRATCH_OUT[6] = nx;
                SCRATCH_OUT[7] = ny;
                SCRATCH_OUT[8] = nz;
                SCRATCH_OUT[9] = t;
                SCRATCH_OUT[10] = b as f64;
                return 1;
            }
        }
    }
    0
}

/* ==================== Greedy Chunk Meshing with AO ==================== */

#[inline(always)]
unsafe fn vertex_ao(bx: i32, by: i32, bz: i32, du: [i32; 3], dv: [i32; 3]) -> u8 {
    let s1 = if is_opaque(bx + du[0], by + du[1], bz + du[2]) { 1u8 } else { 0u8 };
    let s2 = if is_opaque(bx + dv[0], by + dv[1], bz + dv[2]) { 1u8 } else { 0u8 };
    if s1 != 0 && s2 != 0 {
        return 0;
    }
    let sc = if is_opaque(bx + du[0] + dv[0], by + du[1] + dv[1], bz + du[2] + dv[2]) {
        1u8
    } else {
        0u8
    };
    3 - (s1 + s2 + sc)
}

#[inline(always)]
fn face_shade(fi: usize) -> f32 {
    match fi {
        0 | 1 => 0.88, // +X, -X
        2 => 1.00,     // +Y
        3 => 0.72,     // -Y
        _ => 0.95,     // +Z, -Z
    }
}

/// Builds a greedy-merged mesh for chunk `(cx, cz)` and pass:
///   pass 0 = solid opaque blocks
///   pass 1 = glass
///   pass 2 = water
/// Returns vertex count (packed into lower 32 bits) and index count in `SCRATCH_OUT[0]`.
/// Vertex positions/normals/tiled-UVs/tile-rect/AO-colors/indices live in static WASM buffers.
#[no_mangle]
pub extern "C" fn build_chunk_greedy(cx: i32, cz: i32, pass: u32) -> u32 {
    let x0 = cx * CHUNK as i32;
    let z0 = cz * CHUNK as i32;

    let mut vc: usize = 0;
    let mut ic: usize = 0;

    // 6 face directions:
    // 0: +X (normal 1,0,0)  uAxis = Z (0..16), vAxis = Y (0..80)
    // 1: -X (normal -1,0,0) uAxis = Z (0..16), vAxis = Y (0..80)
    // 2: +Y (normal 0,1,0)  uAxis = X (0..16), vAxis = Z (0..16)
    // 3: -Y (normal 0,-1,0) uAxis = X (0..16), vAxis = Z (0..16)
    // 4: +Z (normal 0,0,1)  uAxis = X (0..16), vAxis = Y (0..80)
    // 5: -Z (normal 0,0,-1) uAxis = X (0..16), vAxis = Y (0..80)
    const DIRS: [[i32; 3]; 6] = [
        [1, 0, 0],
        [-1, 0, 0],
        [0, 1, 0],
        [0, -1, 0],
        [0, 0, 1],
        [0, 0, -1],
    ];

    unsafe {
        for fi in 0..6usize {
            let dir = DIRS[fi];
            let shade = face_shade(fi);

            // Axis layout: d = slice axis, u = width axis, v = height axis
            let (d_len, u_len, v_len): (usize, usize, usize) = match fi {
                0 | 1 => (CHUNK, CHUNK, HEIGHT), // d=X, u=Z, v=Y
                2 | 3 => (HEIGHT, CHUNK, CHUNK), // d=Y, u=X, v=Z
                _ => (CHUNK, CHUNK, HEIGHT),     // d=Z, u=X, v=Y
            };

            for d in 0..d_len {
                // 1. Fill 2D mask for slice `d`
                let mask_size = u_len * v_len;
                for m in 0..mask_size {
                    GREEDY_MASK[m] = MaskCell::EMPTY;
                }

                for v in 0..v_len {
                    for u in 0..u_len {
                        let (wx, wy, wz) = match fi {
                            0 | 1 => (x0 + d as i32, v as i32, z0 + u as i32),
                            2 | 3 => (x0 + u as i32, d as i32, z0 + v as i32),
                            _ => (x0 + u as i32, v as i32, z0 + d as i32),
                        };

                        let block = get_block_raw(wx, wy, wz);
                        if block == AIR {
                            continue;
                        }
                        let is_water = block == WATER;
                        let is_glass = block == GLASS;
                        if (pass == 0 && (is_water || is_glass))
                            || (pass == 1 && !is_glass)
                            || (pass == 2 && !is_water)
                        {
                            continue;
                        }

                        let nb = get_block_raw(wx + dir[0], wy + dir[1], wz + dir[2]);
                        if is_water {
                            if nb != AIR {
                                continue;
                            }
                        } else if is_glass {
                            if nb != AIR && nb != WATER {
                                continue;
                            }
                        } else if nb != AIR && nb != WATER && nb != GLASS {
                            continue;
                        }

                        let tile = if is_water {
                            21u8
                        } else {
                            let bt = BLOCK_TILES[(block as usize).min(31)];
                            if dir[1] == 1 {
                                bt[0]
                            } else if dir[1] == -1 {
                                bt[2]
                            } else {
                                bt[1]
                            }
                        };

                        // Compute per-corner AO in (u, v) plane
                        let (ao0, ao1, ao2, ao3) = if is_water || is_glass {
                            (3u8, 3u8, 3u8, 3u8)
                        } else {
                            let bx = wx + dir[0];
                            let by = wy + dir[1];
                            let bz = wz + dir[2];
                            let (u_vec, v_vec): ([i32; 3], [i32; 3]) = match fi {
                                0 | 1 => ([0, 0, 1], [0, 1, 0]),
                                2 | 3 => ([1, 0, 0], [0, 0, 1]),
                                _ => ([1, 0, 0], [0, 1, 0]),
                            };
                            let u_neg = [-u_vec[0], -u_vec[1], -u_vec[2]];
                            let v_neg = [-v_vec[0], -v_vec[1], -v_vec[2]];
                            (
                                vertex_ao(bx, by, bz, u_neg, v_neg), // (0,0)
                                vertex_ao(bx, by, bz, u_vec, v_neg), // (1,0)
                                vertex_ao(bx, by, bz, u_vec, v_vec), // (1,1)
                                vertex_ao(bx, by, bz, u_neg, v_vec), // (0,1)
                            )
                        };

                        GREEDY_MASK[v * u_len + u] = MaskCell {
                            present: true,
                            tile,
                            ao0,
                            ao1,
                            ao2,
                            ao3,
                            is_water,
                        };
                    }
                }

                // 2. Greedy rectangle merge across the 2D mask
                let mut v = 0usize;
                while v < v_len {
                    let mut u = 0usize;
                    while u < u_len {
                        let cell = GREEDY_MASK[v * u_len + u];
                        if !cell.present {
                            u += 1;
                            continue;
                        }

                        // Expand width along u
                        let mut w = 1usize;
                        while u + w < u_len && GREEDY_MASK[v * u_len + (u + w)] == cell {
                            w += 1;
                        }

                        // Expand height along v
                        let mut h = 1usize;
                        'outer: while v + h < v_len {
                            for k in 0..w {
                                if GREEDY_MASK[(v + h) * u_len + (u + k)] != cell {
                                    break 'outer;
                                }
                            }
                            h += 1;
                        }

                        // Clear merged cells from mask
                        for dv in 0..h {
                            for du in 0..w {
                                GREEDY_MASK[(v + dv) * u_len + (u + du)].present = false;
                            }
                        }

                        if vc + 4 > MAX_VERTS || ic + 6 > MAX_INDICES {
                            u += w;
                            continue;
                        }

                        // Emit merged quad with correct CCW winding for Three.js FrontSide
                        let uf0 = u as f32;
                        let uf1 = (u + w) as f32;
                        let vf0 = v as f32;
                        let vf1 = (v + h) as f32;
                        let df = d as f32;

                        // Corner order: c0=(u0,v0), c1=(u1,v0), c2=(u1,v1), c3=(u0,v1)
                        let water_drop = if cell.is_water && fi != 3 { 0.12f32 } else { 0.0f32 };
                        let corners: [[f32; 3]; 4] = match fi {
                            0 => {
                                // +X at x0 + d + 1; u=Z, v=Y
                                let px = (x0 as f32) + df + 1.0;
                                [
                                    [px, vf0, (z0 as f32) + uf0],
                                    [px, vf0, (z0 as f32) + uf1],
                                    [px, vf1 - water_drop, (z0 as f32) + uf1],
                                    [px, vf1 - water_drop, (z0 as f32) + uf0],
                                ]
                            }
                            1 => {
                                // -X at x0 + d; u=Z, v=Y
                                let px = (x0 as f32) + df;
                                [
                                    [px, vf0, (z0 as f32) + uf0],
                                    [px, vf0, (z0 as f32) + uf1],
                                    [px, vf1 - water_drop, (z0 as f32) + uf1],
                                    [px, vf1 - water_drop, (z0 as f32) + uf0],
                                ]
                            }
                            2 => {
                                // +Y at d + 1; u=X, v=Z
                                let py = df + 1.0 - water_drop;
                                [
                                    [(x0 as f32) + uf0, py, (z0 as f32) + vf0],
                                    [(x0 as f32) + uf1, py, (z0 as f32) + vf0],
                                    [(x0 as f32) + uf1, py, (z0 as f32) + vf1],
                                    [(x0 as f32) + uf0, py, (z0 as f32) + vf1],
                                ]
                            }
                            3 => {
                                // -Y at d; u=X, v=Z
                                let py = df;
                                [
                                    [(x0 as f32) + uf0, py, (z0 as f32) + vf0],
                                    [(x0 as f32) + uf1, py, (z0 as f32) + vf0],
                                    [(x0 as f32) + uf1, py, (z0 as f32) + vf1],
                                    [(x0 as f32) + uf0, py, (z0 as f32) + vf1],
                                ]
                            }
                            4 => {
                                // +Z at z0 + d + 1; u=X, v=Y
                                let pz = (z0 as f32) + df + 1.0;
                                [
                                    [(x0 as f32) + uf0, vf0, pz],
                                    [(x0 as f32) + uf1, vf0, pz],
                                    [(x0 as f32) + uf1, vf1 - water_drop, pz],
                                    [(x0 as f32) + uf0, vf1 - water_drop, pz],
                                ]
                            }
                            _ => {
                                // -Z at z0 + d; u=X, v=Y
                                let pz = (z0 as f32) + df;
                                [
                                    [(x0 as f32) + uf0, vf0, pz],
                                    [(x0 as f32) + uf1, vf0, pz],
                                    [(x0 as f32) + uf1, vf1 - water_drop, pz],
                                    [(x0 as f32) + uf0, vf1 - water_drop, pz],
                                ]
                            }
                        };

                        // Local repeating UVs (0..w, 0..h) so the WebGL2 shader wraps inside the tile rect
                        let wf = w as f32;
                        let hf = h as f32;
                        let local_uvs: [[f32; 2]; 4] = match fi {
                            0 => [[wf, 0.0], [0.0, 0.0], [0.0, hf], [wf, hf]], // +X: flip U
                            1 => [[0.0, 0.0], [wf, 0.0], [wf, hf], [0.0, hf]], // -X
                            2 => [[0.0, 0.0], [wf, 0.0], [wf, hf], [0.0, hf]], // +Y
                            3 => [[0.0, 0.0], [wf, 0.0], [wf, hf], [0.0, hf]], // -Y
                            4 => [[0.0, 0.0], [wf, 0.0], [wf, hf], [0.0, hf]], // +Z
                            _ => [[wf, 0.0], [0.0, 0.0], [0.0, hf], [wf, hf]], // -Z: flip U
                        };

                        // Atlas tile coordinates in 8x8 grid
                        let col = (cell.tile % 8) as f32;
                        let row = (cell.tile / 8) as f32;
                        let u0_t = col / 8.0;
                        let v0_t = 1.0 - (row + 1.0) / 8.0;
                        let tile_size = 1.0 / 8.0;

                        let aos = [cell.ao0, cell.ao1, cell.ao2, cell.ao3];
                        let nx = dir[0] as f32;
                        let ny = dir[1] as f32;
                        let nz = dir[2] as f32;

                        for c in 0..4 {
                            let vi = vc + c;
                            MESH_POS[vi * 3] = corners[c][0];
                            MESH_POS[vi * 3 + 1] = corners[c][1];
                            MESH_POS[vi * 3 + 2] = corners[c][2];

                            MESH_NORM[vi * 3] = nx;
                            MESH_NORM[vi * 3 + 1] = ny;
                            MESH_NORM[vi * 3 + 2] = nz;

                            MESH_UV[vi * 2] = local_uvs[c][0];
                            MESH_UV[vi * 2 + 1] = local_uvs[c][1];

                            MESH_TILE[vi * 4] = u0_t;
                            MESH_TILE[vi * 4 + 1] = v0_t;
                            MESH_TILE[vi * 4 + 2] = tile_size;
                            MESH_TILE[vi * 4 + 3] = tile_size;

                            let sh = shade * AO_LEVELS[aos[c] as usize];
                            MESH_COL[vi * 3] = sh;
                            MESH_COL[vi * 3 + 1] = sh;
                            MESH_COL[vi * 3 + 2] = sh;
                        }

                        // Winding order verified against outward face normals:
                        // +X: (u=Z, v=Y) -> cross(+Z, +Y) = -X, so reverse winding for +X
                        // -X: cross(+Z, +Y) = -X, matches -X normal
                        // +Y: (u=X, v=Z) -> cross(+X, +Z) = -Y, so reverse winding for +Y
                        // -Y: cross(+X, +Z) = -Y, matches -Y normal
                        // +Z: (u=X, v=Y) -> cross(+X, +Y) = +Z, matches +Z normal
                        // -Z: cross(+X, +Y) = +Z, so reverse winding for -Z
                        let reverse = fi == 0 || fi == 2 || fi == 5;
                        // Flip quad diagonal to prevent AO anisotropy artifacts
                        let flip_diag = (aos[0] + aos[2]) < (aos[1] + aos[3]);

                        let v0 = vc as u32;
                        let v1 = (vc + 1) as u32;
                        let v2 = (vc + 2) as u32;
                        let v3 = (vc + 3) as u32;

                        if !reverse {
                            if !flip_diag {
                                MESH_IDX[ic] = v0;
                                MESH_IDX[ic + 1] = v1;
                                MESH_IDX[ic + 2] = v2;
                                MESH_IDX[ic + 3] = v0;
                                MESH_IDX[ic + 4] = v2;
                                MESH_IDX[ic + 5] = v3;
                            } else {
                                MESH_IDX[ic] = v1;
                                MESH_IDX[ic + 1] = v2;
                                MESH_IDX[ic + 2] = v3;
                                MESH_IDX[ic + 3] = v1;
                                MESH_IDX[ic + 4] = v3;
                                MESH_IDX[ic + 5] = v0;
                            }
                        } else if !flip_diag {
                            MESH_IDX[ic] = v0;
                            MESH_IDX[ic + 1] = v2;
                            MESH_IDX[ic + 2] = v1;
                            MESH_IDX[ic + 3] = v0;
                            MESH_IDX[ic + 4] = v3;
                            MESH_IDX[ic + 5] = v2;
                        } else {
                            MESH_IDX[ic] = v1;
                            MESH_IDX[ic + 1] = v3;
                            MESH_IDX[ic + 2] = v2;
                            MESH_IDX[ic + 3] = v1;
                            MESH_IDX[ic + 4] = v0;
                            MESH_IDX[ic + 5] = v3;
                        }

                        vc += 4;
                        ic += 6;
                        u += w;
                    }
                    v += 1;
                }
            }
        }
        SCRATCH_OUT[0] = ic as f64;
    }

    vc as u32
}
