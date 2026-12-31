/**
 * 3D 渲染支撑：把区块解成「调色板 + 下标」，并按需下发布局数据与材质矩形。
 *
 * 参考 web-modpacks 的 3D 渲染器：同样用内容包的 `blocks.json`（方块 → 六面材质 /
 * 模型元素）与 `atlas.json`（材质 → 图集像素矩形）+ `atlas.png`。
 * 这里只负责数据，几何与光照都在前端（web/src/three）。
 */
import { toBase64 } from './binary.ts';
import { World } from './world.ts';
import { isAirId } from './anvil/blocks.ts';

export interface ElementFace {
  texture: string;
  uv?: [number, number, number, number];
  rotation?: number;
}

export interface ElementRotation {
  origin: [number, number, number];
  axis: 'x' | 'y' | 'z';
  angle: number;
  rescale?: boolean;
}

export interface Element {
  from: [number, number, number];
  to: [number, number, number];
  rotation?: ElementRotation;
  faces?: Record<string, ElementFace>;
}

export interface BlockVisual {
  faces?: Record<string, string>;
  cross?: boolean;
  transparent?: boolean;
  tint?: string;
  faceTint?: Record<string, string>;
  elements?: Element[];
  /** Blockstate variant rotations: "axis=x" -> [xDeg, yDeg] or [xDeg, yDeg, 1(uvlock)]. */
  bsRot?: Record<string, [number, number] | [number, number, 1]>;
}

export interface TextureRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PackAtlas {
  size: number;
  cell?: number;
  textures: Record<string, TextureRect>;
}

export interface RenderBlockEntity {
  x: number;
  y: number;
  z: number;
  id: string;
  /** 完整 SNBT（含 x/y/z/id），前端按它区分不同 NBT */
  snbt: string;
}

export interface RenderChunk {
  cx: number;
  cz: number;
  sections: {
    y: number;
    palette: number[];
    data: string;
    /** 4×4×4 生物群系（64 字节 base64，引用 RenderPayload.biomePalettes） */
    biomes?: { palette: number[]; data: string };
  }[];
  /** 该区块的方块实体（箱子/告示牌/熔炉…）；没有 NBT 的方块不在这里 */
  entities?: RenderBlockEntity[];
}

export interface RenderPayload {
  dim: string;
  cx: number;
  cz: number;
  radius: number;
  /** 全局方块 id 表；各 section 的 palette 是它的下标 */
  palettes: string[];
  /** 与 palettes 平行的方块状态属性（axis/facing/half…）；空气/无属性为 null */
  states?: (Record<string, string> | null)[];
  /** 全局生物群系 id 表（用于水体 / 草地 / 树叶按气候着色） */
  biomePalettes?: string[];
  chunks: RenderChunk[];
  stats: { chunks: number; sections: number; blocks: number; encodeMs: number };
}

export interface RenderAssets {
  atlasSize: number;
  atlasUrl: string;
  blocks: Record<string, BlockVisual>;
  textures: Record<string, TextureRect>;
  missing: number;
}

function encodeU16(u16: Uint16Array): string {
  return toBase64(new Uint8Array(u16.buffer, u16.byteOffset, u16.byteLength));
}

/**
 * 取以 (cx,cz) 为中心、边长 `2*radius+1` 的区块方块数据。
 * 跨 region 边界也能正确找到文件（rx = floor(cx/32)）。
 */
export async function renderChunkArea(
  world: World,
  dim: string,
  cx: number,
  cz: number,
  radius = 1,
  yRange?: { min: number; max: number },
): Promise<RenderPayload> {
  const started = Date.now();
  const r = Math.max(0, Math.min(8, Math.floor(radius)));
  // Y 范围只下发相交的 section（客户端再按需裁；这里先省带宽）
  const yMin = yRange ? Math.min(yRange.min, yRange.max) : -Infinity;
  const yMax = yRange ? Math.max(yRange.min, yRange.max) : Infinity;
  const palettes: string[] = [];
  const states: (Record<string, string> | null)[] = [];
  const paletteIndex = new Map<string, number>();
  const biomePalettes: string[] = ['minecraft:plains'];
  const biomeIndex = new Map<string, number>([['minecraft:plains', 0]]);
  const internBiome = (id: string): number => {
    const hit = biomeIndex.get(id);
    if (hit !== undefined) return hit;
    const next = biomePalettes.length;
    biomePalettes.push(id);
    biomeIndex.set(id, next);
    return next;
  };
  let hasBiomes = false;
  const intern = (entry: { id: string; props?: Record<string, string> }): number => {
    const props = entry.props && Object.keys(entry.props).length ? entry.props : null;
    const key = props ? `${entry.id}|${Object.entries(props).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join(',')}` : entry.id;
    const hit = paletteIndex.get(key);
    if (hit !== undefined) return hit;
    const next = palettes.length;
    palettes.push(entry.id);
    states.push(props);
    paletteIndex.set(key, next);
    return next;
  };

  const chunks: RenderChunk[] = [];
  let sections = 0;
  let blocks = 0;

  // 与地图 / 容器共用 World 级的区块解析缓存：同一个 .mca 只解一次
  const cells: { ncx: number; ncz: number; rx: number; rz: number; index: number }[] = [];
  for (let dz = -r; dz <= r; dz++) {
    for (let dx = -r; dx <= r; dx++) {
      const ncx = cx + dx;
      const ncz = cz + dz;
      const rx = Math.floor(ncx / 32);
      const rz = Math.floor(ncz / 32);
      cells.push({ ncx, ncz, rx, rz, index: (ncx & 31) + (ncz & 31) * 32 });
    }
  }
  let cursor = 0;
  const CONCURRENCY = 8;
  const worker = async () => {
    for (;;) {
      const cell = cells[cursor++];
      if (!cell) return;
      const chunk = await world.chunkCache.load(world, dim, `r.${cell.rx}.${cell.rz}.mca`, cell.index, {
        rx: cell.rx,
        rz: cell.rz,
      });
      if (!chunk) continue;
      const out: RenderChunk['sections'] = [];
      for (const s of chunk.sections) {
        if (s.palette.every((p) => isAirId(p.id))) continue; // 纯空气 section 不下发
        if (s.y * 16 + 16 <= yMin || s.y * 16 >= yMax) continue; // 不在 Y 范围内的 section 不下发
        const secBiomes = s.biomes
          ? (() => {
              hasBiomes = true;
              return {
                palette: s.biomes.palette.map((b) => internBiome(b)),
                data: toBase64(s.biomes.indices),
              };
            })()
          : undefined;
        out.push({
          y: s.y,
          palette: s.palette.map((p) => intern(p)),
          data: encodeU16(s.indices),
          ...(secBiomes ? { biomes: secBiomes } : {}),
        });
        sections++;
        blocks += 4096;
      }
      if (out.length) {
        const entities = chunk.blockEntities.map((e) => ({ x: e.x, y: e.y, z: e.z, id: e.id, snbt: e.snbt }));
        chunks.push({ cx: cell.ncx, cz: cell.ncz, sections: out, ...(entities.length ? { entities } : {}) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, cells.length) }, worker));
  chunks.sort((a, b) => a.cz - b.cz || a.cx - b.cx);

  return {
    dim,
    cx,
    cz,
    radius: r,
    palettes,
    states,
    ...(hasBiomes ? { biomePalettes } : {}),
    chunks,
    stats: { chunks: chunks.length, sections, blocks, encodeMs: Date.now() - started },
  };
}
