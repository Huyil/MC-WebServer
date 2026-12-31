/**
 * 2D 像素地图：按「每个方块一像素」取该列最高非空气方块，交给前端上色。
 *
 * 颜色不在服务端算：前端用图集里方块顶面的平均色 + 高度明暗去上色，
 * 和游戏内地图的观感一致，也避免服务端引入 PNG 解码依赖。
 */
import { World } from './world.ts';
import { readChunkSections, isEmptyBlock } from './anvil/blocks.ts';
import { toBase64 } from './binary.ts';

export interface MapOptions {
  /** 只把「内容包里有定义、且可见」的方块当作地形；否则继续往下找 */
  isTerrain?: (id: string) => boolean;
}

export interface MapPayload {
  dim: string;
  /** 中心区块坐标 */
  cx: number;
  cz: number;
  /** 半径（区块数） */
  radius: number;
  /** 世界方块坐标原点（左上角） */
  originX: number;
  originZ: number;
  width: number;
  height: number;
  /** 顶层方块 id 表，下标 0 固定为“空列” */
  palettes: string[];
  /** base64(Uint16Array)：每列顶层方块的调色板下标，0 = 没有方块 */
  ids: string;
  /** base64(Int16Array)：每列顶层方块的 Y */
  ys: string;
  stats: { chunks: number; found: number; columns: number; decodeMs: number };
}

function b64(bytes: Uint8Array): string {
  return toBase64(bytes);
}

/**
 * @param radius 以 (cx,cz) 为中心向外扩的区块数；1 → 3×3 区块（48×48 方块）
 */
/** 按「区块范围」建图：以 (cx,cz) 为中心，半径 radius 个区块。 */
export async function buildRegionMap(
  world: World,
  dim: string,
  cx: number,
  cz: number,
  radius: number,
  opts: MapOptions = {},
): Promise<MapPayload> {
  const r = Math.max(1, Math.min(16, Math.floor(radius)));
  const size = (r * 2 + 1) * 16;
  return buildMapArea(world, dim, (cx - r) * 16, (cz - r) * 16, size, { cx, cz, radius: r }, opts);
}

/** 按「region 文件」建图：正好 32×32 区块 = 512×512 方块，与区块图一一对应。 */
export async function buildRegionTileMap(
  world: World,
  dim: string,
  rx: number,
  rz: number,
  opts: MapOptions = {},
): Promise<MapPayload> {
  return buildMapArea(world, dim, rx * 512, rz * 512, 512, { cx: rx * 32 + 16, cz: rz * 32 + 16, radius: 16 }, opts);
}

async function buildMapArea(
  world: World,
  dim: string,
  originX: number,
  originZ: number,
  size: number,
  center: { cx: number; cz: number; radius: number },
  opts: MapOptions = {},
): Promise<MapPayload> {
  const started = Date.now();
  const chunksPerSide = size / 16;
  const firstCx = Math.floor(originX / 16);
  const firstCz = Math.floor(originZ / 16);
  const ids = new Uint16Array(size * size); // 0 = 空
  const ys = new Int16Array(size * size).fill(-32768);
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
  let found = 0;

  for (let chunkZ = 0; chunkZ < chunksPerSide; chunkZ++) {
    for (let chunkX = 0; chunkX < chunksPerSide; chunkX++) {
      const ncx = firstCx + chunkX;
      const ncz = firstCz + chunkZ;
      const rx = Math.floor(ncx / 32);
      const rz = Math.floor(ncz / 32);
      const index = (ncx & 31) + (ncz & 31) * 32;
      let loaded;
      try {
        loaded = await world.loadChunkRoot(dim, `r.${rx}.${rz}.mca`, index);
      } catch {
        loaded = null;
      }
      if (!loaded) continue;
      chunks++;
      const parsed = readChunkSections(loaded.root, ncx, ncz);
      // 从最高 section 往下扫，每列只记最上面那个非空气方块
      const filled = new Uint8Array(256);
      const sections = [...parsed.sections].sort((a, b) => b.y - a.y);
      let remaining = 256;
      for (const section of sections) {
        if (remaining <= 0) break;
        const baseY = section.y * 16;
        const pal = section.palette;
        if (pal.length === 1 && isEmptyBlock(pal[0].id)) continue; // 整段空气直接跳过
        for (let i = 0; i < 4096; i++) {
          const lx = i & 15;
          const lz = (i >> 4) & 15;
          const col = lz * 16 + lx;
          if (filled[col]) continue;
          const id = pal[section.indices[i]]?.id;
          if (isEmptyBlock(id)) continue;
          // 模组占位方块（内容包里没有定义）不算地形，继续往下找真正的地表
          if (opts.isTerrain && !opts.isTerrain(id!)) continue;
          filled[col] = 1;
          remaining--;
          found++;
          const x = chunkX * 16 + lx;
          const z = chunkZ * 16 + lz;
          const out = z * size + x;
          ids[out] = intern(id!);
          ys[out] = baseY + (i >> 8);
        }
      }
    }
  }

  return {
    dim,
    cx: center.cx,
    cz: center.cz,
    radius: center.radius,
    originX,
    originZ,
    width: size,
    height: size,
    palettes,
    ids: b64(new Uint8Array(ids.buffer, ids.byteOffset, ids.byteLength)),
    ys: b64(new Uint8Array(ys.buffer, ys.byteOffset, ys.byteLength)),
    stats: { chunks, found, columns: size * size, decodeMs: Date.now() - started },
  };
}
