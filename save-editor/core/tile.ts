/**
 * 地图 / 3D 共用的「region tile」：一个 `.mca` 文件 = 一块瓦片。
 *
 * 设计目标（对应重构需求）：
 *  - 连接 MCSM 后**只读文件名**（manifest），不下载任何 .mca；
 *  - 未下载的瓦片用「文件名 hash → 颜色」画成底图色块，**不需要文件内容**；
 *  - 放大到阈值或单击某块时才异步下载那一块，下载有字节级进度；
 *  - 下载完成后解析成列数据（runs），前端烘成一张 512² 位图，
 *    之后所有缩放/平移都只是 drawImage，不再重算；
 *  - 地图与 3D 共用 World 的 `chunkCache`，同一个文件只解析一次。
 */
import type { World } from './world.ts';
import { parseRegionName, type RegionLocation } from './anvil/region.ts';
import { toBase64 } from './binary.ts';
import { isEmptyBlock, type SectionBlocks } from './anvil/blocks.ts';

export const TILE_BLOCKS = 512;

export interface TileRunPayload {
  /** b64(Uint8Array) 512*512：每列 run 数（0 = 整列没有方块） */
  counts: string;
  /** b64(Int16Array)：每个 run 的起始 Y */
  runY0: string;
  /** b64(Int16Array)：每个 run 的结束 Y（含） */
  runY1: string;
  /** b64(Uint16Array)：每个 run 的调色板下标 */
  runPal: string;
}

export interface TilePayload extends TileRunPayload {
  dim: string;
  /** r.X.Z.mca */
  name: string;
  rx: number;
  rz: number;
  /** 每边方块数（固定 512） */
  size: number;
  /** 世界坐标原点（左上角） */
  originX: number;
  originZ: number;
  /** 方块 id 表，下标 0 固定是「空」 */
  palettes: string[];
  /** 与 palettes 对齐：内容包里有材质（可当地形） */
  known: boolean[];
  /** 可选：地表 4×4 生物群系调色板（用于草/树叶/水体按气候着色） */
  biomePalettes?: string[];
  /** 可选：b64(Uint8Array 128*128)，每 4×4 方块一格的地表群系下标 */
  biomeGrid?: string;
  /** b64(Uint8Array 1024)：区块占用位图（下标 = lx + lz*32） */
  occupancy: string;
  minY: number;
  maxY: number;
  /** 文件字节数与修改时间（重新下载时对比用） */
  bytes: number;
  mtimeMs: number | null;
  stats: { chunks: number; columns: number; runs: number; decodeMs: number };
}

function b64view(view: ArrayBufferView): string {
  return toBase64(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
}

/**
 * 构建一个瓦片的列数据。
 *
 * `isKnown` 用来标记「内容包里有没有这个方块」；没有的仍然下发（地图按 hash 色显示），
 * 只是不参与「地表」判定。
 */
export async function buildTile(
  world: World,
  dim: string,
  name: string,
  opts: {
    isKnown?: (id: string) => boolean;
    onProgress?: (phase: string, done: number, total: number) => void;
    editedSections?: (index: number) => SectionBlocks[] | undefined;
    cooperative?: boolean;
  } = {},
): Promise<TilePayload> {
  const started = Date.now();
  const parsed = parseRegionName(name);
  if (!parsed) throw new Error(`不是合法的 region 文件名：${name}`);
  const { rx, rz } = parsed;

  opts.onProgress?.('download', 0, 1);
  const file = await world.regionFile(world.regionRel(dim, name));
  opts.onProgress?.('download', 1, 1);
  const occupancy = file.occupied();

  const size = TILE_BLOCKS;
  const counts = new Uint8Array(size * size);
  const cols: { y0: number[]; y1: number[]; pal: number[] }[] = new Array(size * size);
  const palettes: string[] = ['(empty)'];
  const paletteIndex = new Map<string, number>();
  const intern = (id: string): number => {
    const hit = paletteIndex.get(id);
    if (hit !== undefined) return hit;
    const next = palettes.length;
    palettes.push(id);
    paletteIndex.set(id, next);
    return next;
  };
  const biomeSize = size >> 2; // 128×128（每 4×4 方块对应原版 1 个群系格）
  const biomePalettes: string[] = ['minecraft:plains'];
  const biomeIndex = new Map<string, number>([['minecraft:plains', 0]]);
  const internBiome = (id: string): number => {
    const hit = biomeIndex.get(id);
    if (hit !== undefined) return hit;
    if (biomePalettes.length >= 255) return 0;
    const next = biomePalettes.length;
    biomePalettes.push(id);
    biomeIndex.set(id, next);
    return next;
  };
  const biomeGrid = new Uint8Array(biomeSize * biomeSize);
  const biomeTopY = new Int16Array(biomeSize * biomeSize).fill(-32768);
  let hasBiomes = false;

  let chunks = 0;
  let minY = 32767;
  let maxY = -32768;

  // 并发读：远程（MCSM）首次读取是网络往返，串行会拖到分钟级
  const order: { cx: number; cz: number; index: number }[] = [];
  for (let index = 0; index < occupancy.length; index++) {
    if (occupancy[index]) order.push({ cx: index & 31, cz: index >> 5, index });
  }
  let cursor = 0;
  let done = 0;
  const CONCURRENCY = opts.cooperative ? 2 : 8;
  const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  let sliceStart = performance.now();
  const worker = async () => {
    for (;;) {
      const slot = order[cursor++];
      if (!slot) return;
      if (opts.cooperative && performance.now() - sliceStart >= 7) {
        await yieldTask();
        sliceStart = performance.now();
      }
      const sections = opts.editedSections?.(slot.index) ?? (await world.chunkCache.load(world, dim, name, slot.index, { rx, rz }))?.sections;
      done++;
      if (done % 16 === 0 || done === order.length) opts.onProgress?.('parse', done, order.length);
      if (!sections) continue;
      chunks++;
      for (const section of sections) {
        const pal = section.palette;
        if (pal.length === 1 && isEmptyBlock(pal[0].id)) continue;
        const baseY = section.y * 16;
        const localPal = pal.map((p) => (isEmptyBlock(p.id) ? 0 : intern(p.id)));
        const secBiomes = section.biomes;
        const localBiomePal = secBiomes ? secBiomes.palette.map((b) => internBiome(b)) : null;
        if (secBiomes) hasBiomes = true;
        for (let i = 0; i < 4096; i++) {
          const palIdx = localPal[section.indices[i]];
          if (!palIdx) continue;
          const lx = i & 15;
          const ly = (i >> 8) & 15;
          const lz = (i >> 4) & 15;
          const wx = slot.cx * 16 + lx;
          const wz = slot.cz * 16 + lz;
          const col = wz * size + wx;
          const y = baseY + ly;
          let bucket = cols[col];
          if (!bucket) {
            bucket = { y0: [], y1: [], pal: [] };
            cols[col] = bucket;
          }
          const last = bucket.pal.length - 1;
          if (last >= 0 && bucket.pal[last] === palIdx && bucket.y1[last] === y - 1) bucket.y1[last] = y;
          else {
            bucket.y0.push(y);
            bucket.y1.push(y);
            bucket.pal.push(palIdx);
          }
          if (secBiomes && localBiomePal) {
            const bCell = (wz >> 2) * biomeSize + (wx >> 2);
            if (y > biomeTopY[bCell]) {
              biomeTopY[bCell] = y;
              const bi = secBiomes.indices[(lx >> 2) + 4 * ((lz >> 2) + 4 * (ly >> 2))];
              biomeGrid[bCell] = localBiomePal[bi] ?? 0;
            }
          }
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, order.length) }, worker));

  let totalRuns = 0;
  for (let i = 0; i < cols.length; i++) totalRuns += Math.min(255, cols[i]?.y0.length ?? 0);
  const runY0 = new Int16Array(totalRuns);
  const runY1 = new Int16Array(totalRuns);
  const runPal = new Uint16Array(totalRuns);
  let k = 0;
  for (let i = 0; i < cols.length; i++) {
    const bucket = cols[i];
    if (!bucket) continue;
    counts[i] = Math.min(255, bucket.y0.length);
    // Preserve the highest runs for top-down rendering, with offsets matching counts.
    for (let j = bucket.y0.length - counts[i]; j < bucket.y0.length; j++) {
      runY0[k] = bucket.y0[j];
      runY1[k] = bucket.y1[j];
      runPal[k] = bucket.pal[j];
      k++;
    }
  }

  const isKnown = opts.isKnown;
  const regions = await world.listRegions(dim).catch(() => []);
  const info = regions.find((r) => r.name === name);

  return {
    dim,
    name,
    rx,
    rz,
    size,
    originX: rx * TILE_BLOCKS,
    originZ: rz * TILE_BLOCKS,
    palettes,
    known: palettes.map((id) => (id === '(empty)' ? false : isKnown ? isKnown(id) : true)),
    ...(hasBiomes ? { biomePalettes, biomeGrid: b64view(biomeGrid) } : {}),
    counts: b64view(counts),
    runY0: b64view(runY0),
    runY1: b64view(runY1),
    runPal: b64view(runPal),
    occupancy: b64view(occupancy),
    minY: minY === 32767 ? 0 : minY,
    maxY: maxY === -32768 ? 0 : maxY,
    bytes: file.size,
    mtimeMs: info?.mtimeMs ?? null,
    stats: { chunks, columns: size * size, runs: totalRuns, decodeMs: Date.now() - started },
  };
}

/** 只读文件名 + 大小（不下载内容）：地图底图与「哪些格子存在」用。 */
export interface TileManifestEntry {
  name: string;
  rx: number;
  rz: number;
  bytes: number;
  mtimeMs: number | null;
}

export async function tileManifest(world: World, dim: string): Promise<{ dim: string; tiles: TileManifestEntry[] }> {
  const regions = await world.listRegions(dim);
  return {
    dim,
    tiles: regions.map((r) => ({ name: r.name, rx: r.rx, rz: r.rz, bytes: r.sizeBytes, mtimeMs: r.mtimeMs ?? null })),
  };
}

/** 区块占用的原始位置表（单 region 详情用）。 */
export function tileOccupancy(file: { locations(): RegionLocation[] }): number[] {
  return file.locations().map((l) => (l.present ? l.sectors : 0));
}
