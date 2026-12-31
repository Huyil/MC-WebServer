/**
 * 柱状堆栈：把一个 region 的每一列压成「连续相同方块的 Y 区间」。
 *
 * 为什么要这么存：前端要一条能拖动、切换断面的 Y 滑条。如果每换一个 Y 都向服务端
 * 要一次数据，拖动会卡；把整列压成 run 之后，一次性下发，前端在内存里按 Y 取样，
 * 滑条就能 60fps 地换切片。
 */
import { World } from './world.ts';
import { isEmptyBlock } from './anvil/blocks.ts';
import { fromBase64, toBase64 } from './binary.ts';

export interface ColumnStackPayload {
  dim: string;
  rx: number;
  rz: number;
  /** 采样步长：1 = 每方块一列，2 = 每 2×2 方块取样 */
  step: number;
  /** 列数（= 512 / step） */
  size: number;
  originX: number;
  originZ: number;
  /** 方块 id 表，下标 0 固定为“空” */
  palettes: string[];
  /** 与 palettes 对齐：内容包里有材质定义（可当地形显示） */
  known: boolean[];
  /** base64(Uint8Array) size*size：每列 run 数，0 表示整列没有方块 */
  counts: string;
  /** base64(Int16Array)：每个 run 的起始 Y */
  runY0: string;
  /** base64(Int16Array)：每个 run 的结束 Y（含） */
  runY1: string;
  /** base64(Uint16Array)：每个 run 的调色板下标 */
  runPal: string;
  /** 全局 Y 范围（滑条用） */
  minY: number;
  maxY: number;
  stats: { chunks: number; columns: number; runs: number; decodeMs: number };
}

function b64view(view: ArrayBufferView): string {
  return toBase64(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
}

export async function buildColumnStack(
  world: World,
  dim: string,
  rx: number,
  rz: number,
  step = 2,
  isKnown?: (id: string) => boolean,
): Promise<ColumnStackPayload> {
  const started = Date.now();
  const stride = Math.max(1, Math.min(8, Math.floor(step)));
  const size = Math.floor(512 / stride);
  const originX = rx * 512;
  const originZ = rz * 512;

  const counts = new Uint8Array(size * size);
  const cols: { y0: number; y1: number; pal: number }[][] = new Array(size * size);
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

  let chunks = 0;
  let minY = 32767;
  let maxY = -32768;

  // 区块解析走 World 级的共享缓存（地图 / 3D / 容器同一份）：
  // 切到 3D 再切回来时这里不再重复解压 + 解 NBT。
  const regionName = `r.${rx}.${rz}.mca`;
  const coords = { rx, rz };

  const consume = (cx: number, cz: number, chunk: import('./chunk-cache.ts').ParsedChunk) => {
    chunks++;
    for (const section of chunk.sections) {
      const pal = section.palette;
      if (pal.length === 1 && isEmptyBlock(pal[0].id)) continue; // 整段空气
      const baseY = section.y * 16;
      // 先把这一段的 id 映射成调色板下标（每段最多 4096 次，但只有非空气段才做）
      const localPal = pal.map((p) => (isEmptyBlock(p.id) ? 0 : intern(p.id)));
      for (let ly = 0; ly < 16; ly++) {
        for (let lz = 0; lz < 16; lz += stride) {
          for (let lx = 0; lx < 16; lx += stride) {
            const i = lx + (lz << 4) + (ly << 8);
            const palIdx = localPal[section.indices[i]];
            if (!palIdx) continue;
            const x = cx * 16 + lx;
            const z = cz * 16 + lz;
            const col = Math.floor(z / stride) * size + Math.floor(x / stride);
            let runs = cols[col];
            if (!runs) {
              runs = [];
              cols[col] = runs;
              counts[col] = 0;
            }
            const y = baseY + ly;
            const last = runs[runs.length - 1];
            if (last && last.pal === palIdx && last.y1 === y - 1) {
              last.y1 = y;
            } else {
              runs.push({ y0: y, y1: y, pal: palIdx });
            }
            if (counts[col] < 255) counts[col] = runs.length;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
    }
  };

  // 并发读区块：远程（MCSM）时每个区块的首次读取是一次网络往返，串行会拖到分钟级
  const order: { cx: number; cz: number; index: number }[] = [];
  for (let cz = 0; cz < 32; cz++) for (let cx = 0; cx < 32; cx++) order.push({ cx, cz, index: cx + cz * 32 });
  let cursor = 0;
  const CONCURRENCY = 8;
  const worker = async () => {
    for (;;) {
      const slot = order[cursor++];
      if (!slot) return;
      const chunk = await world.chunkCache.load(world, dim, regionName, slot.index, coords);
      if (!chunk) continue;
      consume(slot.cx, slot.cz, chunk);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, order.length) }, worker));

  let totalRuns = 0;
  for (let i = 0; i < cols.length; i++) totalRuns += cols[i]?.length ?? 0;
  const runY0 = new Int16Array(totalRuns);
  const runY1 = new Int16Array(totalRuns);
  const runPal = new Uint16Array(totalRuns);
  let k = 0;
  for (let i = 0; i < cols.length; i++) {
    const runs = cols[i];
    if (!runs) continue;
    counts[i] = Math.min(255, runs.length);
    for (const r of runs) {
      runY0[k] = r.y0;
      runY1[k] = r.y1;
      runPal[k] = r.pal;
      k++;
    }
  }

  return {
    dim,
    rx,
    rz,
    step: stride,
    size,
    originX,
    originZ,
    palettes,
    known: palettes.map((id) => (id === '(empty)' ? false : isKnown ? isKnown(id) : true)),
    counts: b64view(counts),
    runY0: b64view(runY0),
    runY1: b64view(runY1),
    runPal: b64view(runPal),
    minY: minY === 32767 ? 0 : minY,
    maxY: maxY === -32768 ? 0 : maxY,
    stats: { chunks, columns: size * size, runs: totalRuns, decodeMs: Date.now() - started },
  };
}

export class SectionTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SectionTooLargeError';
  }
}

export interface ColumnGridPayload extends ColumnStackPayload {
  /** 拼接了几个 region（每边） */
  radius: number;
}

/**
 * 把 (2r+1)×(2r+1) 个 region 拼成一张连续地图。
 * 复用单 region 的列压缩结果，只做偏移与调色板合并。
 */
export async function buildColumnGrid(
  world: World,
  dim: string,
  rx: number,
  rz: number,
  radius = 1,
  step = 2,
  isKnown?: (id: string) => boolean,
): Promise<ColumnGridPayload> {
  const started = Date.now();
  const r = Math.max(0, Math.min(32, Math.floor(radius)));
  const span = r * 2 + 1;
  // 拼接后最多 2048×2048 列：超出就自动降采样
  const minStride = Math.ceil((512 * span) / 2048);
  const stride = Math.max(minStride, Math.max(1, Math.min(8, Math.floor(step))));
  if (stride > 8) throw new SectionTooLargeError(`世界太大：${span}×${span} 个 region 需要 ${stride}× 降采样，暂不支持`);
  const partSize = Math.floor(512 / stride);
  const size = partSize * span;
  const originX = (rx - r) * 512;
  const originZ = (rz - r) * 512;

  type Part = {
    counts: Uint8Array;
    y0: Int16Array;
    y1: Int16Array;
    pal: Uint16Array;
    starts: Int32Array;
    palette: string[];
    known: boolean[];
    chunks: number;
  };
  const parts = new Map<string, Part>();
  const palettes: string[] = ['(empty)'];
  const known: boolean[] = [false];
  const intern = (id: string, k: boolean): number => {
    const idx = palettes.indexOf(id);
    if (idx >= 0) {
      if (k) known[idx] = true;
      return idx;
    }
    palettes.push(id);
    known.push(k);
    return palettes.length - 1;
  };

  let minY = 255;
  let maxY = 0;
  let chunks = 0;

  // 并行构建各个 region（浏览器 VFS 读 3MB×25 个文件时，串行会拖到分钟级）
  const coords: { dx: number; dz: number; prx: number; prz: number }[] = [];
  for (let dz = 0; dz < span; dz++) {
    for (let dx = 0; dx < span; dx++) coords.push({ dx, dz, prx: rx - r + dx, prz: rz - r + dz });
  }
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const i = cursor++;
      if (i >= coords.length) return;
      const { dx, dz, prx, prz } = coords[i];
      let payload: ColumnStackPayload | null = null;
      try {
        payload = await buildColumnStack(world, dim, prx, prz, stride, isKnown);
      } catch {
        payload = null;
      }
      if (!payload) continue;
      chunks += payload.stats.chunks;
      minY = Math.min(minY, payload.minY);
      maxY = Math.max(maxY, payload.maxY);
      const remap = payload.palettes.map((id, j) => (j === 0 ? 0 : intern(id, payload.known[j] ?? false)));
      const counts = fromBase64(payload.counts);
      const y0 = new Int16Array(fromBase64(payload.runY0).buffer);
      const y1 = new Int16Array(fromBase64(payload.runY1).buffer);
      const pal = new Uint16Array(fromBase64(payload.runPal).buffer);
      for (let k = 0; k < pal.length; k++) pal[k] = remap[pal[k]] ?? 0;
      const starts = new Int32Array(counts.length + 1);
      for (let k = 0; k < counts.length; k++) starts[k + 1] = starts[k] + counts[k];
      parts.set(`${dx},${dz}`, { counts, y0, y1, pal, starts, palette: payload.palettes, known: payload.known, chunks: payload.stats.chunks });
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, Math.max(1, coords.length)) }, worker));

  const counts = new Uint8Array(size * size);
  const runY0: number[] = [];
  const runY1: number[] = [];
  const runPal: number[] = [];
  let columns = 0;

  // 按全局列顺序（z 外层、x 内层）展开，方便前端前缀和
  for (let gz = 0; gz < size; gz++) {
    const dz = Math.floor(gz / partSize);
    const lz = gz % partSize;
    for (let gx = 0; gx < size; gx++) {
      const dx = Math.floor(gx / partSize);
      const lx = gx % partSize;
      const part = parts.get(`${dx},${dz}`);
      const gi = gz * size + gx;
      if (!part) continue;
      const li = lz * partSize + lx;
      const n = part.counts[li];
      counts[gi] = n;
      if (n > 0) columns++;
    }
  }

  // 第二遍：把每个 part 的 run 填进全局列顺序
  const colStarts = new Int32Array(size * size + 1);
  for (let i = 0; i < size * size; i++) colStarts[i + 1] = colStarts[i] + counts[i];
  const total = colStarts[size * size];
  const outY0 = new Int16Array(total);
  const outY1 = new Int16Array(total);
  const outPal = new Uint16Array(total);
  for (let gz = 0; gz < size; gz++) {
    const dz = Math.floor(gz / partSize);
    const lz = gz % partSize;
    for (let gx = 0; gx < size; gx++) {
      const dx = Math.floor(gx / partSize);
      const lx = gx % partSize;
      const part = parts.get(`${dx},${dz}`);
      if (!part) continue;
      const li = lz * partSize + lx;
      const n = part.counts[li];
      if (!n) continue;
      const src = part.starts[li];
      const dst = colStarts[gz * size + gx];
      outY0.set(part.y0.subarray(src, src + n), dst);
      outY1.set(part.y1.subarray(src, src + n), dst);
      outPal.set(part.pal.subarray(src, src + n), dst);
    }
  }

  return {
    dim,
    rx,
    rz,
    radius: r,
    step: stride,
    size,
    originX,
    originZ,
    palettes,
    known,
    counts: toBase64(counts),
    runY0: toBase64(new Uint8Array(outY0.buffer, outY0.byteOffset, outY0.byteLength)),
    runY1: toBase64(new Uint8Array(outY1.buffer, outY1.byteOffset, outY1.byteLength)),
    runPal: toBase64(new Uint8Array(outPal.buffer, outPal.byteOffset, outPal.byteLength)),
    minY: Number.isFinite(minY) ? minY : 0,
    maxY: maxY || 255,
    stats: { chunks, columns, runs: total, decodeMs: Date.now() - started },
  };
}


/**
 * 整个世界（该维度所有 region）拼成一张图。
 * 自动选择中心与半径；过大时抛 SectionTooLargeError，由 UI 提示。
 */
export async function buildWorldMap(
  world: World,
  dim: string,
  isKnown?: (id: string) => boolean,
  maxSize = 2048,
): Promise<ColumnGridPayload> {
  const regions = await world.listRegions(dim);
  if (!regions.length) throw new SectionTooLargeError('该维度没有 region');
  if (regions.length > 64) {
    throw new SectionTooLargeError(`世界太大（${regions.length} 个 region），一次性拼接会非常慢；已退回当前区域 3×3`);
  }
  let rxMin = Infinity;
  let rxMax = -Infinity;
  let rzMin = Infinity;
  let rzMax = -Infinity;
  for (const r of regions) {
    rxMin = Math.min(rxMin, r.rx);
    rxMax = Math.max(rxMax, r.rx);
    rzMin = Math.min(rzMin, r.rz);
    rzMax = Math.max(rzMax, r.rz);
  }
  const cx = Math.floor((rxMin + rxMax) / 2);
  const cz = Math.floor((rzMin + rzMax) / 2);
  const radius = Math.max(Math.ceil((rxMax - rxMin) / 2), Math.ceil((rzMax - rzMin) / 2));
  const span = radius * 2 + 1;
  const stride = Math.max(1, Math.min(8, Math.ceil((512 * span) / maxSize)));
  if (512 * span / stride > maxSize) throw new SectionTooLargeError(`世界太大（${span}×${span} region），一次拼接会超过 ${maxSize}×${maxSize}`);
  const payload = await buildColumnGrid(world, dim, cx, cz, radius, stride, isKnown);
  return { ...payload, radius };
}
