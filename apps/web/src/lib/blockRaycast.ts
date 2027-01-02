import type { BlockFace, BlockStateInfo, WorldSnapshot } from '@wmp/protocol';
import type { CableBusExtraData, CableBusPartData } from '../engine/Ae2CableBus3D';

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
  /** Block-local outline boxes for the exact targeted block or multipart sub-part. */
  boxes?: LocalBox[];
  /** For AE2 cable_bus multiparts: attached face of the targeted sub-part (undefined for center cable). */
  partSide?: BlockFace;
  /** For AE2 cable_bus multiparts: exact item id of the targeted sub-part or center cable. */
  partItemId?: string;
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

const VALID_FACES = new Set<BlockFace>(['north', 'south', 'east', 'west', 'up', 'down']);
const OPPOSITE_FACE: Record<BlockFace, BlockFace> = {
  north: 'south',
  south: 'north',
  east: 'west',
  west: 'east',
  up: 'down',
  down: 'up',
};

function asBlockFace(dir: string): BlockFace | null {
  return VALID_FACES.has(dir as BlockFace) ? (dir as BlockFace) : null;
}

/** Transforms a pixel-space [0..16] box authored on the north face (z=0 outer) onto `face` in [0..1] units. */
function orientNorthPxBox(b: [number, number, number, number, number, number], face: BlockFace): LocalBox {
  const [x1, y1, z1, x2, y2, z2] = b;
  let r: [number, number, number, number, number, number];
  switch (face) {
    case 'north': r = [x1, y1, z1, x2, y2, z2]; break;
    case 'south': r = [16 - x2, y1, 16 - z2, 16 - x1, y2, 16 - z1]; break;
    case 'east': r = [16 - z2, y1, x1, 16 - z1, y2, x2]; break;
    case 'west': r = [z1, y1, 16 - x2, z2, y2, 16 - x1]; break;
    case 'up': r = [x1, 16 - z2, y1, x2, 16 - z1, y2]; break;
    case 'down': r = [x1, z1, 16 - y2, x2, z2, 16 - y1]; break;
  }
  return [r[0] / 16, r[1] / 16, r[2] / 16, r[3] / 16, r[4] / 16, r[5] / 16];
}

function pxBoxToLocal(b: [number, number, number, number, number, number]): LocalBox {
  return [b[0] / 16, b[1] / 16, b[2] / 16, b[3] / 16, b[4] / 16, b[5] / 16];
}

function armPxBox(face: BlockFace, minCross: number, maxCross: number, startEdge: number, endInner: number): LocalBox {
  let r: [number, number, number, number, number, number];
  switch (face) {
    case 'down': r = [minCross, startEdge, minCross, maxCross, endInner, maxCross]; break;
    case 'up': r = [minCross, 16 - endInner, minCross, maxCross, 16 - startEdge, maxCross]; break;
    case 'north': r = [minCross, minCross, startEdge, maxCross, maxCross, endInner]; break;
    case 'south': r = [minCross, minCross, 16 - endInner, maxCross, maxCross, 16 - startEdge]; break;
    case 'west': r = [startEdge, minCross, minCross, endInner, maxCross, maxCross]; break;
    case 'east': r = [16 - endInner, minCross, minCross, 16 - startEdge, maxCross, maxCross]; break;
  }
  return pxBoxToLocal(r);
}

function straightCableLocalBox(face: BlockFace, minCross: number, maxCross: number): LocalBox {
  switch (face) {
    case 'up':
    case 'down': return pxBoxToLocal([minCross, 0, minCross, maxCross, 16, maxCross]);
    case 'east':
    case 'west': return pxBoxToLocal([0, minCross, minCross, 16, maxCross, maxCross]);
    case 'north':
    case 'south': return pxBoxToLocal([minCross, minCross, 0, maxCross, maxCross, 16]);
  }
}

function partLocalBoxes(face: BlockFace, part: CableBusPartData): LocalBox[] {
  const id = (part.itemId ?? '').toLowerCase();
  if (part.kind === 'panel') {
    return [
      orientNorthPxBox([2, 2, 0, 14, 14, 2], face),
      orientNorthPxBox([4, 4, 2, 12, 12, 3], face),
    ];
  }
  if (part.kind === 'plate') {
    return [
      orientNorthPxBox([2, 2, 0, 14, 14, 2], face),
      orientNorthPxBox([5, 5, 2, 11, 11, 4], face),
    ];
  }
  if (part.kind === 'bus') {
    if (id.includes('storage_bus')) {
      return [
        orientNorthPxBox([2, 2, 0, 14, 14, 2], face),
        orientNorthPxBox([5, 5, 2, 11, 11, 4], face),
      ];
    }
    if (id.includes('export_bus')) {
      return [
        orientNorthPxBox([6, 6, 0, 10, 10, 1], face),
        orientNorthPxBox([5, 5, 1, 11, 11, 2], face),
        orientNorthPxBox([4, 4, 2, 12, 12, 4], face),
        orientNorthPxBox([6, 6, 4, 10, 10, 5], face),
      ];
    }
    return [
      orientNorthPxBox([4, 4, 0, 12, 12, 2], face),
      orientNorthPxBox([5, 5, 2, 11, 11, 3], face),
      orientNorthPxBox([6, 6, 3, 10, 10, 5], face),
    ];
  }
  if (part.kind === 'p2p') {
    return [
      orientNorthPxBox([2, 2, 0, 14, 14, 3], face),
      orientNorthPxBox([5, 5, 3, 11, 11, 4], face),
    ];
  }
  if (id.includes('anchor')) {
    return [orientNorthPxBox([7, 7, 0, 9, 9, 6], face)];
  }
  return [orientNorthPxBox([6, 6, 0, 10, 10, 6], face)];
}

interface CableBusTarget {
  boxes: LocalBox[];
  partSide?: BlockFace;
  partItemId?: string;
}

/** Builds per-sub-part selection boxes for an `ae2:cable_bus` matching Ae2CableBus3D & AE2 getBoxes(). */
export function getCableBusTargets(cb: CableBusExtraData | undefined): CableBusTarget[] {
  if (!cb) {
    return [{ boxes: [[0.3125, 0.3125, 0.3125, 0.6875, 0.6875, 0.6875]] }];
  }
  const targets: CableBusTarget[] = [];
  const parts = cb.parts ?? {};
  const partEntries: Array<[BlockFace, CableBusPartData]> = [];
  for (const [rawFace, part] of Object.entries(parts)) {
    const f = asBlockFace(rawFace);
    if (f && part) partEntries.push([f, part]);
  }

  // Center ME cable (core + arms)
  const hasCenterCable = Boolean(cb.cableItem || cb.cableType || (cb.connections?.length ?? 0) > 0);
  if (hasCenterCable) {
    const ct = (cb.cableType ?? '').toUpperCase();
    const itemLower = (cb.cableItem ?? '').toLowerCase();
    const isDense = ct.includes('DENSE') || itemLower.includes('dense_');
    const isGlass = !isDense && !ct.includes('COVERED') && !ct.includes('SMART') && !itemLower.includes('covered_') && !itemLower.includes('smart_');
    const rawCore = cb.coreType?.toUpperCase();
    const coreType = rawCore === 'GLASS' || rawCore === 'COVERED' || rawCore === 'DENSE'
      ? rawCore
      : isGlass ? 'GLASS' : isDense ? 'DENSE' : 'COVERED';

    const conns: BlockFace[] = [];
    for (const raw of cb.connections ?? []) {
      const f = asBlockFace(raw);
      if (f && !conns.includes(f)) conns.push(f);
    }

    const cableBoxes: LocalBox[] = [];
    const ownType = ct || (isDense ? 'DENSE_COVERED' : isGlass ? 'GLASS' : 'COVERED');
    const straight =
      partEntries.length === 0 &&
      conns.length === 2 &&
      OPPOSITE_FACE[conns[0]] === conns[1] &&
      (!cb.connectionTypes ||
        ((cb.connectionTypes[conns[0]] ?? ownType).toUpperCase() === ownType &&
          (cb.connectionTypes[conns[1]] ?? ownType).toUpperCase() === ownType));

    if (straight) {
      const lo = coreType === 'GLASS' ? 6 : coreType === 'DENSE' ? 3 : 5;
      const hi = coreType === 'GLASS' ? 10 : coreType === 'DENSE' ? 13 : 11;
      cableBoxes.push(straightCableLocalBox(conns[0], lo, hi));
    } else {
      const lo = coreType === 'GLASS' ? 6 : coreType === 'DENSE' ? 3 : 5;
      const hi = coreType === 'GLASS' ? 10 : coreType === 'DENSE' ? 13 : 11;
      cableBoxes.push(pxBoxToLocal([lo, lo, lo, hi, hi, hi]));

      for (const f of conns) {
        const cType = (cb.connectionTypes?.[f] ?? ownType).toUpperCase();
        if (isDense && (cType === 'DENSE_COVERED' || cType === 'DENSE_SMART')) {
          cableBoxes.push(armPxBox(f, 4, 12, 0, 5));
        } else if (isGlass) {
          cableBoxes.push(armPxBox(f, 6, 10, 0, 6));
        } else {
          cableBoxes.push(armPxBox(f, 6, 10, 0, 5));
        }
      }

      if (!isDense) {
        const inner = coreType === 'GLASS' ? 6 : 5;
        for (const [f] of partEntries) {
          const dist = cb.attachmentConnections?.[f] ?? 3;
          if (typeof dist === 'number' && dist > 0 && dist < inner) {
            cableBoxes.push(armPxBox(f, 6, 10, dist, inner));
          }
        }
      }
    }

    if (cableBoxes.length > 0) {
      targets.push({
        boxes: cableBoxes,
        partItemId: cb.cableItem,
      });
    }
  }

  // Attached face parts (Export Bus, Import Bus, Storage Bus, Terminals, Interfaces, P2P, etc.)
  for (const [face, part] of partEntries) {
    targets.push({
      boxes: partLocalBoxes(face, part),
      partSide: face,
      partItemId: part.itemId,
    });
  }

  if (targets.length === 0) {
    return [{ boxes: [[0.3125, 0.3125, 0.3125, 0.6875, 0.6875, 0.6875]] }];
  }
  return targets;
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

  const makeHit = (
    cellX: number,
    cellY: number,
    cellZ: number,
    hit: BoxHit,
    fluid: boolean,
    boxes?: LocalBox[],
    partSide?: BlockFace,
    partItemId?: string,
  ): VoxelRaycastHit => ({
    x: cellX,
    y: cellY,
    z: cellZ,
    nx: hit.nx,
    ny: hit.ny,
    nz: hit.nz,
    face: faceFromNormal(hit.nx, hit.ny, hit.nz),
    point: { x: ox + dx * hit.t, y: oy + dy * hit.t, z: oz + dz * hit.t },
    ...(fluid ? { fluid: true } : {}),
    ...(boxes && boxes.length > 0 ? { boxes } : {}),
    ...(partSide ? { partSide } : {}),
    ...(partItemId ? { partItemId } : {}),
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
            if (hit) return makeHit(x, y, z, hit, true, [[0, 0, 0, 1, h, 1]]);
          }
          // Regular selection ignores fluids and lets the ray pass through to blocks behind.
        } else if (st.id === 'ae2:cable_bus') {
          const cb = world.blockEntities?.[`${x},${y},${z}`]?.extra?.cableBus as CableBusExtraData | undefined;
          const targets = getCableBusTargets(cb);
          let bestHit: BoxHit | null = null;
          let bestTarget: CableBusTarget | null = null;
          for (const target of targets) {
            for (const b of target.boxes) {
              const hit = intersectRayBox(
                ox, oy, oz, dx, dy, dz,
                x + b[0], y + b[1], z + b[2],
                x + b[3], y + b[4], z + b[5],
              );
              if (
                hit &&
                (!bestHit ||
                  hit.t < bestHit.t - 0.002 ||
                  (Math.abs(hit.t - bestHit.t) <= 0.002 && target.partSide && !bestTarget?.partSide))
              ) {
                bestHit = hit;
                bestTarget = target;
              }
            }
          }
          if (bestHit && bestTarget) {
            return makeHit(x, y, z, bestHit, false, bestTarget.boxes, bestTarget.partSide, bestTarget.partItemId);
          }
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
          if (best) return makeHit(x, y, z, best, false, boxes as LocalBox[]);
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
