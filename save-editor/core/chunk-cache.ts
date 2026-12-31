/**
 * 区块解析缓存（World 级，地图 / 3D / 容器共用）。
 *
 * 之前每个功能各自 `loadChunkRoot()` → `parseNbtCompound()` → `readChunkSections()`：
 *  - 地图画一列数据要解一遍；
 *  - 3D 建面又要解一遍；
 *  - 切回地图再解一遍。
 *
 * 一个 region 有 1024 个区块，每次切页重复解压 + 解 NBT 就是几百毫秒的卡顿来源。
 * 这里把「解压 + 解 NBT + 解 block_states 位打包」的结果缓存起来，
 * 上层按需取用：地图只取列、3D 取 section、容器取 block_entities。
 *
 * 内存：只缓存非空 section 的下标数组（每 section 8KB），按 LRU 字节预算淘汰。
 */

import type { World } from './world.ts';
import { readChunkSections, isEmptyBlock, type SectionBlocks } from './anvil/blocks.ts';
import { readBlockEntities, type BlockEntityRecord } from './anvil/block-entities.ts';
import { getString } from './nbt/tags.ts';

export interface ParsedChunk {
  /** `${dim}|${region}|${index}` */
  key: string;
  dim: string;
  regionName: string;
  index: number;
  cx: number;
  cz: number;
  dataVersion: number;
  /** 区块状态（1.18+ `Status`）；旧版为空 */
  status: string;
  sections: SectionBlocks[];
  blockEntities: BlockEntityRecord[];
  /** 估算字节数（LRU 用） */
  bytes: number;
}

/** 一列的「连续相同方块 Y 区间」；与 columnstack 的 run 格式一致。 */
export interface ColumnRuns {
  y0: number[];
  y1: number[];
  /** 方块 id（不是调色板下标：调用方自己 intern） */
  id: string[];
}

const DEFAULT_BUDGET = 320 * 1024 * 1024;

export class ChunkParseCache {
  private map = new Map<string, ParsedChunk>();
  private inflight = new Map<string, Promise<ParsedChunk | null>>();
  /**
   * 负缓存：确认「这个 index 没有区块」的 key。
   *
   * 稀疏 region（世界边缘、只跑过几条线的存档）里空 index 远多于有数据的：
   * 样本 r.0.0.mca 有 1024 个 index 但只有 1006 个区块。不缓存负结果的话，
   * 每画一次地图都要把 18 个空 index 重新读一遍（远程模式下每次都是一次网络往返）。
   */
  private absent = new Set<string>();
  private bytes = 0;
  private hits = 0;
  private misses = 0;

  constructor(private readonly budget = DEFAULT_BUDGET) {}

  static key(dim: string, regionName: string, index: number): string {
    return `${dim}|${regionName}|${index}`;
  }

  stats() {
    return {
      entries: this.map.size,
      bytes: this.bytes,
      hits: this.hits,
      misses: this.misses,
      /** 已确认不存在（负缓存）的 index 数 */
      absent: this.absent.size,
    };
  }

  /** 该 index 是否已确认不存在（调用方可直接跳过，不必再 await）。 */
  isAbsent(dim: string, regionName: string, index: number): boolean {
    return this.absent.has(ChunkParseCache.key(dim, regionName, index));
  }

  get(dim: string, regionName: string, index: number): ParsedChunk | null {
    const hit = this.map.get(ChunkParseCache.key(dim, regionName, index));
    if (!hit) return null;
    // 命中后重新插到末尾，保持 LRU 顺序
    this.map.delete(hit.key);
    this.map.set(hit.key, hit);
    this.hits++;
    return hit;
  }

  /** 解析（或命中缓存）。区块不存在返回 null。 */
  async load(
    world: World,
    dim: string,
    regionName: string,
    index: number,
    coords: { rx: number; rz: number },
  ): Promise<ParsedChunk | null> {
    const hit = this.get(dim, regionName, index);
    if (hit) return hit;
    const key = ChunkParseCache.key(dim, regionName, index);
    // 负缓存命中：直接返回 null，不再读文件 / 发网络请求
    if (this.absent.has(key)) {
      this.hits++;
      return null;
    }
    const running = this.inflight.get(key);
    if (running) return running;
    this.misses++;
    const task = (async (): Promise<ParsedChunk | null> => {
      let loaded;
      try {
        loaded = await world.loadChunkRoot(dim, regionName, index);
      } catch {
        return null;
      }
      if (!loaded) {
        this.absent.add(key);
        return null;
      }
      const cx = coords.rx * 32 + (index & 31);
      const cz = coords.rz * 32 + (index >> 5);
      const parsed = readChunkSections(loaded.root, cx, cz);
      // 纯空气 section 不占内存（地图/3D 都跳过它们）
      const sections = parsed.sections.filter((s) => !(s.palette.length === 1 && isEmptyBlock(s.palette[0].id)));
      const chunk: ParsedChunk = {
        key,
        dim,
        regionName,
        index,
        cx,
        cz,
        dataVersion: parsed.dataVersion,
        status: getString(loaded.root, 'Status', ''),
        sections,
        blockEntities: readBlockEntities(loaded.root),
        bytes: 0,
      };
      let bytes = 256;
      for (const s of sections) bytes += s.indices.byteLength + s.palette.length * 32;
      for (const e of chunk.blockEntities) bytes += e.snbt.length * 2;
      chunk.bytes = bytes;
      this.put(chunk);
      return chunk;
    })();
    this.inflight.set(key, task);
    try {
      return await task;
    } finally {
      this.inflight.delete(key);
    }
  }

  put(chunk: ParsedChunk): void {
    const prev = this.map.get(chunk.key);
    if (prev) {
      this.map.delete(prev.key);
      this.bytes -= prev.bytes;
    }
    this.map.set(chunk.key, chunk);
    this.bytes += chunk.bytes;
    this.evict();
  }

  /** 丢弃某个 region 的全部解析结果（重新下载 / 编辑后重算）。 */
  dropRegion(dim: string, regionName: string): number {
    const prefix = `${dim}|${regionName}|`;
    let n = 0;
    for (const [key, chunk] of this.map) {
      if (!key.startsWith(prefix)) continue;
      this.map.delete(key);
      this.bytes -= chunk.bytes;
      n++;
    }
    // 负缓存也要清：重新下载后原本「不存在」的 index 可能已经有区块了
    for (const key of [...this.absent]) if (key.startsWith(prefix)) this.absent.delete(key);
    return n;
  }

  dropDim(dim: string): number {
    const prefix = `${dim}|`;
    let n = 0;
    for (const [key, chunk] of this.map) {
      if (!key.startsWith(prefix)) continue;
      this.map.delete(key);
      this.bytes -= chunk.bytes;
      n++;
    }
    for (const key of [...this.absent]) if (key.startsWith(prefix)) this.absent.delete(key);
    return n;
  }

  clear(): void {
    this.map.clear();
    this.inflight.clear();
    this.absent.clear();
    this.bytes = 0;
  }

  private evict(): void {
    while (this.bytes > this.budget && this.map.size > 0) {
      const first = this.map.keys().next();
      if (first.done) break;
      const chunk = this.map.get(first.value);
      this.map.delete(first.value);
      if (chunk) this.bytes -= chunk.bytes;
    }
  }
}

/**
 * 从一个已解析区块里取「每列连续相同方块的 Y 区间」。
 *
 * 地图与 3D 共用同一份 `sections`，这里只做便宜的扫描（每区块 4096 次），
 * 不再重复解压/解 NBT。`sections` 已按 Y 升序、区块内按 i 升序访问时
 * 同一列的 y 单调递增，所以可以直接合并相邻 run。
 */
export function columnRunsOf(chunk: ParsedChunk, stride = 1): (ColumnRuns | null)[] {
  const step = Math.max(1, Math.min(16, Math.floor(stride)));
  const size = Math.floor(16 / step);
  const runs: (ColumnRuns | null)[] = new Array(size * size).fill(null);
  for (const section of chunk.sections) {
    const baseY = section.y * 16;
    const ids = section.palette.map((p) => p.id);
    const indices = section.indices;
    for (let i = 0; i < 4096; i++) {
      const id = ids[indices[i]];
      if (!id || isEmptyBlock(id)) continue;
      const lx = i & 15;
      const ly = (i >> 8) & 15;
      const lz = (i >> 4) & 15;
      const col = Math.floor(lz / step) * size + Math.floor(lx / step);
      const y = baseY + ly;
      let bucket = runs[col];
      if (!bucket) {
        bucket = { y0: [], y1: [], id: [] };
        runs[col] = bucket;
      }
      const last = bucket.id.length - 1;
      if (last >= 0 && bucket.id[last] === id && bucket.y1[last] === y - 1) bucket.y1[last] = y;
      else {
        bucket.y0.push(y);
        bucket.y1.push(y);
        bucket.id.push(id);
      }
    }
  }
  return runs;
}

/**
 * 该列最上面的「实体表面」方块（跳过水/玻璃这类透明方块）。
 * 整列都是透明方块时退回最上面那个非空气方块。
 */
export function topSolidAt(
  chunk: ParsedChunk,
  localX: number,
  localZ: number,
  isTransparent: (id: string) => boolean,
  yLo = -Infinity,
  yHi = Infinity,
): { id: string; y: number } | null {
  let fallback: { id: string; y: number } | null = null;
  for (let s = chunk.sections.length - 1; s >= 0; s--) {
    const section = chunk.sections[s];
    const baseY = section.y * 16;
    if (baseY > yHi) continue;
    if (baseY + 15 < yLo) break;
    const ids = section.palette.map((p) => p.id);
    for (let ly = 15; ly >= 0; ly--) {
      const y = baseY + ly;
      if (y < yLo) break;
      if (y > yHi) continue;
      const i = localX + (localZ << 4) + (ly << 8);
      const id = ids[section.indices[i]];
      if (!id || isEmptyBlock(id)) continue;
      if (!fallback) fallback = { id, y };
      if (!isTransparent(id)) return { id, y };
    }
  }
  return fallback;
}

export function chunkBlockEntityAt(chunk: ParsedChunk, x: number, y: number, z: number): BlockEntityRecord | null {
  for (const e of chunk.blockEntities) if (e.x === x && e.y === y && e.z === z) return e;
  return null;
}
