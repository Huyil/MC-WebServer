/**
 * 把相邻的格子（区块 / .mca）合并成连通块，并画出它的实际形状。
 *
 * 左栏的 MCA 列表和「队伍区块」对话框都用这一套：
 *  - 4 邻接连通 → 一块；
 *  - 缩略图按实际占用画（不是外接矩形），大块先降采样到 24×24 再按行合并；
 *  - 支持叠加渲染「已圈地（绿/青）」与「强制加载（红）」格。
 */

/** 2^21：|z| < 2^20 时 x*KEY+z 不会和相邻 x 冲突 */
export const CELL_KEY = 2097152;
const KEY = CELL_KEY;
const MAX_CELLS = 24;

export interface CellCluster<T> {
  items: T[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** 缩略图用的横向连续段：[x, z, len]，单位是「降采样后的格」 */
  runs: [number, number, number][];
  width: number;
  height: number;
  /** 降采样步长（原始格 → 缩略图格） */
  step: number;
  /** 原始格坐标集合（x*CELL_KEY+z），用于精确判断高亮格是否属于本连通块 */
  cellKeys: Set<number>;
}

export interface ClusterOptions {
  /** 合并距离（格数，默认 1 = 紧邻 4-邻接）：两格距离 <= radius 时并入同一连通块，> radius 才分开。 */
  radius?: number;
  /** 距离度量：manhattan（默认，避免斜角误连远处不相关区域）或 chebyshev。 */
  metric?: 'manhattan' | 'chebyshev';
}

export function clusterCells<T>(
  items: readonly T[],
  pos: (item: T) => readonly [number, number],
  opts: ClusterOptions = {},
): CellCluster<T>[] {
  const radius = Math.max(1, Math.floor(opts.radius ?? 1));
  const metric = opts.metric ?? 'manhattan';
  const offsets: [number, number][] = [];
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      if (dx === 0 && dz === 0) continue;
      if (metric === 'manhattan' && Math.abs(dx) + Math.abs(dz) > radius) continue;
      offsets.push([dx, dz]);
    }
  }
  const byKey = new Map<number, T>();
  for (const item of items) {
    const [x, z] = pos(item);
    byKey.set(x * KEY + z, item);
  }
  const seen = new Set<number>();
  const out: CellCluster<T>[] = [];
  for (const start of items) {
    const [sx, sz] = pos(start);
    const startKey = sx * KEY + sz;
    if (seen.has(startKey)) continue;
    seen.add(startKey);
    const group: T[] = [];
    const cellKeys = new Set<number>();
    const stack: T[] = [start];
    while (stack.length) {
      const cur = stack.pop()!;
      group.push(cur);
      const [x, z] = pos(cur);
      cellKeys.add(x * KEY + z);
      for (const [dx, dz] of offsets) {
        const key = (x + dx) * KEY + (z + dz);
        if (seen.has(key)) continue;
        const next = byKey.get(key);
        if (!next) continue;
        seen.add(key);
        stack.push(next);
      }
    }
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const item of group) {
      const [x, z] = pos(item);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const step = Math.max(1, Math.ceil(Math.max(maxX - minX + 1, maxZ - minZ + 1) / MAX_CELLS));
    const width = Math.ceil((maxX - minX + 1) / step);
    const height = Math.ceil((maxZ - minZ + 1) / step);
    const grid = new Uint8Array(width * height);
    for (const item of group) {
      const [x, z] = pos(item);
      grid[Math.floor((z - minZ) / step) * width + Math.floor((x - minX) / step)] = 1;
    }
    const runs: [number, number, number][] = [];
    for (let z = 0; z < height; z++) {
      let runStart = -1;
      for (let x = 0; x <= width; x++) {
        const hit = x < width && grid[z * width + x] === 1;
        if (hit && runStart < 0) runStart = x;
        else if (!hit && runStart >= 0) {
          runs.push([runStart, z, x - runStart]);
          runStart = -1;
        }
      }
    }
    out.push({ items: group, minX, maxX, minZ, maxZ, runs, width, height, step, cellKeys });
  }
  return out;
}

function collectOverlayCells(cluster: CellCluster<unknown>, keys?: Set<number>): [number, number][] {
  if (!keys?.size) return [];
  const out: [number, number][] = [];
  const seen = new Set<number>();
  for (const key of keys) {
    if (!cluster.cellKeys.has(key)) continue;
    const x = Math.round(key / CELL_KEY);
    const z = key - x * CELL_KEY;
    const gx = Math.floor((x - cluster.minX) / cluster.step);
    const gz = Math.floor((z - cluster.minZ) / cluster.step);
    const k = gx + gz * cluster.width;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push([gx, gz]);
  }
  return out;
}

/** 连通块的实际形状（不规则），用于列表左侧的小图标。 */
export function ClusterShape({
  cluster,
  className = 'cluster-shape',
  claimed,
  forced,
}: {
  cluster: CellCluster<unknown>;
  className?: string;
  /** 含已圈地区块的原始格 key（绿/青高亮） */
  claimed?: Set<number>;
  /** 含强加载区块的原始格 key（红高亮，覆盖已圈地） */
  forced?: Set<number>;
}) {
  const claimedCells = collectOverlayCells(cluster, claimed);
  const forcedCells = collectOverlayCells(cluster, forced);
  const stateClass = forcedCells.length ? ' has-force' : claimedCells.length ? ' has-claim' : '';

  return (
    <svg
      className={`${className}${stateClass}`}
      viewBox={`0 0 ${cluster.width} ${cluster.height}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden
    >
      {cluster.runs.map(([x, z, len]) => (
        <rect key={`${x},${z}`} x={x} y={z} width={len} height={1} />
      ))}
      {claimedCells.map(([x, z]) => (
        <rect
          key={`c${x},${z}`}
          className="cluster-shape-claim"
          x={x}
          y={z}
          width={1}
          height={1}
        />
      ))}
      {forcedCells.map(([x, z]) => (
        <rect
          key={`f${x},${z}`}
          className="cluster-shape-force"
          x={x}
          y={z}
          width={1}
          height={1}
        />
      ))}
    </svg>
  );
}
