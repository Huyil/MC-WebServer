import type { BlockFace, BlockStateInfo, WorldSnapshot } from '@wmp/protocol';

/** [minX, minY, minZ, maxX, maxY, maxZ] in block-local 0..1 units. */
export type LocalBox = [number, number, number, number, number, number];

export interface VoxelRaycastHit {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  face: BlockFace;
  point: { x: number; y: number; z: number };
  /** True when the target is a source fluid cell (only while holding an empty bucket). */
  fluid?: boolean;
}

export interface VoxelRaycastOptions {
  /** Empty bucket in hand: source fluid surfaces become valid targets so they can be scooped. */
  targetFluids?: boolean;
}

const FULL_BOX: LocalBox = [0, 0, 0, 1, 1, 1];
const AIR_IDS = new Set([
  'minecraft:air',
  'minecraft:cave_air',
  'minecraft:void_air',
  'oritech:machine_core_hidden',
]);

/** Empty fluid containers that can scoop a source fluid. Filled buckets must not target fluids. */
const EMPTY_BUCKET_IDS = new Set(['minecraft:bucket', 'exdeorum:porcelain_bucket', 'forbidden_arcanus:edelwood_bucket']);

export function isEmptyBucketItem(itemId: string | null | undefined): boolean {
  return Boolean(itemId && EMPTY_BUCKET_IDS.has(itemId));
}

/**
 * Pure fluid cells (water/lava/modded fluid blocks). Waterlogged solid blocks keep their own
 * shape and are NOT treated as pure fluids.
 */
export function isPureFluidState(st: BlockStateInfo | null | undefined): boolean {
  if (!st) return false;
  if (st.shape === 'fluid') return true;
  return (
    st.id === 'minecraft:water' ||
    st.id === 'minecraft:lava' ||
    st.id === 'minecraft:flowing_water' ||
    st.id === 'minecraft:flowing_lava'
  );
}

/** Vanilla bucket pickup only works on source fluid cells (fluid level 0). */
export function isSourceFluidState(st: BlockStateInfo | null | undefined): boolean {
  if (!st || !isPureFluidState(st)) return false;
  const raw = st.props?.level;
  if (raw === undefined) return true;
  const level = Number(raw);
  return !Number.isFinite(level) || level === 0;
}

function sameFluidKind(st: BlockStateInfo, other: BlockStateInfo | null | undefined): boolean {
  if (!other) return false;
  if (st.id === 'minecraft:water') return other.id === 'minecraft:water' || Boolean(other.waterlogged);
  if (st.id === 'minecraft:lava') return other.id === 'minecraft:lava';
  return isPureFluidState(other) && other.id === st.id;
}

/** Fluid surface height inside its cell, matching the renderer's fluid volume. */
function fluidSurfaceHeight(st: BlockStateInfo, above: BlockStateInfo | null | undefined): number {
  if (sameFluidKind(st, above)) return 1.0;
  const raw = Number.parseInt(st.props?.level ?? '0', 10);
  const level = Number.isFinite(raw) ? raw : 0;
  if (level >= 8) return 1.0;
  if (level <= 0) return 0.88;
  return Math.max(0.125, (8 - level) / 9);
}

/** Client-side fallback shapes for optimistic / legacy states that have no server "boxes". */
function fallbackBoxes(st: BlockStateInfo): LocalBox[] {
  switch (st.shape) {
    case 'slab_bottom':
      return [[0, 0, 0, 1, 0.5, 1]];
    case 'slab_top':
      return [[0, 0.5, 0, 1, 1, 1]];
    case 'torch':
      return [[0.4375, 0, 0.4375, 0.5625, 0.625, 0.5625]];
    case 'cable':
      return [[0.3125, 0.3125, 0.3125, 0.6875, 0.6875, 0.6875]];
    case 'cross':
      return [[0.15, 0, 0.15, 0.85, 0.85, 0.85]];
    case 'pane':
      return [[0.4375, 0, 0, 0.5625, 1, 1]];
    case 'stairs':
      return stairsBoxes(st.props);
    case 'fluid':
      return [];
    default:
      return [FULL_BOX];
  }
}

function stairsBoxes(props: Record<string, string> | undefined): LocalBox[] {
  const facing = props?.facing ?? 'north';
  const top = props?.half === 'top';
  const base: LocalBox = top ? [0, 0.5, 0, 1, 1, 1] : [0, 0, 0, 1, 0.5, 1];
  let step: LocalBox;
  if (facing === 'east') step = [0.5, top ? 0 : 0.5, 0, 1, top ? 0.5 : 1, 1];
  else if (facing === 'west') step = [0, top ? 0 : 0.5, 0, 0.5, top ? 0.5 : 1, 1];
  else if (facing === 'south') step = [0, top ? 0 : 0.5, 0.5, 1, top ? 0.5 : 1, 1];
  else step = [0, top ? 0 : 0.5, 0, 1, top ? 0.5 : 1, 0.5];
  return [base, step];
}

function boxesForState(st: BlockStateInfo): readonly LocalBox[] {
  if (Array.isArray(st.boxes)) return st.boxes;
  if (st.shape === 'fluid') return [];
  return fallbackBoxes(st);
}

interface BoxHit {
  t: number;
  nx: number;
  ny: number;
  nz: number;
}

/**
 * Ray vs axis-aligned box. Returns the entry face normal and distance. By default boxes that
 * contain the ray origin (camera inside a block) are ignored so the ray x-rays through them.
 */
function intersectRayBox(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
  allowOriginInside = false,
): BoxHit | null {
  let tmin = -Infinity;
  let tmax = Infinity;
  let nx = 0;
  let ny = 0;
  let nz = 0;

  if (Math.abs(dx) < 1e-9) {
    if (ox < minX || ox > maxX) return null;
  } else {
    let t1 = (minX - ox) / dx;
    let t2 = (maxX - ox) / dx;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tmin) {
      tmin = t1;
      nx = dx > 0 ? -1 : 1;
      ny = 0;
      nz = 0;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }

  if (Math.abs(dy) < 1e-9) {
    if (oy < minY || oy > maxY) return null;
  } else {
    let t1 = (minY - oy) / dy;
    let t2 = (maxY - oy) / dy;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tmin) {
      tmin = t1;
      nx = 0;
      ny = dy > 0 ? -1 : 1;
      nz = 0;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }

  if (Math.abs(dz) < 1e-9) {
    if (oz < minZ || oz > maxZ) return null;
  } else {
    let t1 = (minZ - oz) / dz;
    let t2 = (maxZ - oz) / dz;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tmin) {
      tmin = t1;
      nx = 0;
      ny = 0;
      nz = dz > 0 ? -1 : 1;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }

  if (tmax < 0) return null;
  if (tmin < 0) {
    if (!allowOriginInside) return null;
    // Camera is inside the target volume (e.g. submerged): count it as an immediate hit.
    return { t: 0, nx: 0, ny: 1, nz: 0 };
  }
  return { t: tmin, nx, ny, nz };
}

function faceFromNormal(nx: number, ny: number, nz: number): BlockFace {
  if (ny > 0.5) return 'up';
  if (ny < -0.5) return 'down';
  if (nz < -0.5) return 'north';
  if (nz > 0.5) return 'south';
  if (nx > 0.5) return 'east';
  return 'west';
}

/**
 * Shape-aware DDA voxel raycast over the loaded world snapshot.
 *
 * - Partial blocks (slabs, stairs, fences, doors, plants, ...) only intercept the ray where their
 *   actual selection boxes are; aiming at the empty part of their cell passes through to whatever
 *   is behind, matching vanilla's ClipContext.Block.OUTLINE.
 * - Pure fluids are skipped as selection targets. When `targetFluids` is set (empty bucket held),
 *   source fluid surfaces are targeted instead so the bucket can scoop them.
 */
export function raycastBlockWorld(
  world: WorldSnapshot,
  origin: { x: number; y: number; z: number },
  direction: { x: number; y: number; z: number },
  options?: VoxelRaycastOptions,
): VoxelRaycastHit | null {
  const { origin: wo, size, palette, blocks } = world;
  const [sx, sy, sz] = size;
  const ox = origin.x;
  const oy = origin.y;
  const oz = origin.z;
  const dx = direction.x;
  const dy = direction.y;
  const dz = direction.z;

  const minX = wo.x;
  const minY = wo.y;
  const minZ = wo.z;
  const maxX = minX + sx;
  const maxY = minY + sy;
  const maxZ = minZ + sz;

  // Clip the ray to the snapshot AABB.
  let tmin = -Infinity;
  let tmax = Infinity;

  if (Math.abs(dx) > 1e-8) {
    const tx1 = (minX - ox) / dx;
    const tx2 = (maxX - ox) / dx;
    const tNear = Math.min(tx1, tx2);
    const tFar = Math.max(tx1, tx2);
    if (tNear > tmin) tmin = tNear;
    tmax = Math.min(tmax, tFar);
  } else if (ox < minX || ox >= maxX) {
    return null;
  }
  if (Math.abs(dy) > 1e-8) {
    const ty1 = (minY - oy) / dy;
    const ty2 = (maxY - oy) / dy;
    const tNear = Math.min(ty1, ty2);
    const tFar = Math.max(ty1, ty2);
    if (tNear > tmin) tmin = tNear;
    tmax = Math.min(tmax, tFar);
  } else if (oy < minY || oy >= maxY) {
    return null;
  }
  if (Math.abs(dz) > 1e-8) {
    const tz1 = (minZ - oz) / dz;
    const tz2 = (maxZ - oz) / dz;
    const tNear = Math.min(tz1, tz2);
    const tFar = Math.max(tz1, tz2);
    if (tNear > tmin) tmin = tNear;
    tmax = Math.min(tmax, tFar);
  } else if (oz < minZ || oz >= maxZ) {
    return null;
  }
  if (tmax < 0 || tmin > tmax) return null;

  const tStart = Math.max(0, tmin);
  const eps = 1e-4;
  const px = ox + dx * (tStart + eps);
  const py = oy + dy * (tStart + eps);
  const pz = oz + dz * (tStart + eps);

  let x = Math.floor(px);
  let y = Math.floor(py);
  let z = Math.floor(pz);
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
  const tDeltaX = stepX !== 0 ? Math.abs(1 / dx) : Infinity;
  const tDeltaY = stepY !== 0 ? Math.abs(1 / dy) : Infinity;
  const tDeltaZ = stepZ !== 0 ? Math.abs(1 / dz) : Infinity;
  let tMaxX = stepX > 0 ? (x + 1 - px) / dx : stepX < 0 ? (px - x) / -dx : Infinity;
  let tMaxY = stepY > 0 ? (y + 1 - py) / dy : stepY < 0 ? (py - y) / -dy : Infinity;
  let tMaxZ = stepZ > 0 ? (z + 1 - pz) / dz : stepZ < 0 ? (pz - z) / -dz : Infinity;

  const stateAt = (wx: number, wy: number, wz: number): BlockStateInfo | null => {
    const lx = wx - minX;
    const ly = wy - minY;
    const lz = wz - minZ;
    if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) return null;
    const idx = blocks[lx + sx * (lz + sz * ly)];
    return idx > 0 ? palette[idx] ?? null : null;
  };

  const makeHit = (cellX: number, cellY: number, cellZ: number, hit: BoxHit, fluid: boolean): VoxelRaycastHit => ({
    x: cellX,
    y: cellY,
    z: cellZ,
    nx: hit.nx,
    ny: hit.ny,
    nz: hit.nz,
    face: faceFromNormal(hit.nx, hit.ny, hit.nz),
    point: { x: ox + dx * hit.t, y: oy + dy * hit.t, z: oz + dz * hit.t },
    ...(fluid ? { fluid: true } : {}),
  });

  const maxSteps = sx + sy + sz + 8;
  for (let i = 0; i < maxSteps; i++) {
    const lx = x - minX;
    const ly = y - minY;
    const lz = z - minZ;
    if (lx >= 0 && lx < sx && ly >= 0 && ly < sy && lz >= 0 && lz < sz) {
      const pIdx = blocks[lx + sx * (lz + sz * ly)];
      const st = pIdx > 0 ? palette[pIdx] ?? null : null;
      if (st && !AIR_IDS.has(st.id)) {
        if (isPureFluidState(st)) {
          if (options?.targetFluids && isSourceFluidState(st)) {
            const above = stateAt(x, y + 1, z);
            const h = fluidSurfaceHeight(st, above);
            const hit = intersectRayBox(ox, oy, oz, dx, dy, dz, x, y, z, x + 1, y + h, z + 1, true);
            if (hit) return makeHit(x, y, z, hit, true);
          }
          // Regular selection ignores fluids and lets the ray pass through to blocks behind.
        } else {
          const boxes = boxesForState(st);
          let best: BoxHit | null = null;
          for (const b of boxes) {
            const hit = intersectRayBox(
              ox, oy, oz, dx, dy, dz,
              x + b[0], y + b[1], z + b[2],
              x + b[3], y + b[4], z + b[5],
            );
            if (hit && (!best || hit.t < best.t)) best = hit;
          }
          if (best) return makeHit(x, y, z, best, false);
        }
      }
    } else if (i > 0) {
      break;
    }

    if (tMaxX < tMaxY) {
      if (tMaxX < tMaxZ) {
        x += stepX;
        tMaxX += tDeltaX;
      } else {
        z += stepZ;
        tMaxZ += tDeltaZ;
      }
    } else if (tMaxY < tMaxZ) {
      y += stepY;
      tMaxY += tDeltaY;
    } else {
      z += stepZ;
      tMaxZ += tDeltaZ;
    }
  }
  return null;
}
