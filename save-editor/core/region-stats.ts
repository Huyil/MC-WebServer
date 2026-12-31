/**
 * 统计一个长方体选区内的方块类型与容器。
 *
 * 供 3D 选区面板使用：只读、按 chunk 懒加载，不做全维扫描。
 * 体积上限 20 万方块（约 58×58×58），避免误选整片地形把浏览器卡住。
 */
import type { World } from './world.ts';
import { readChunkSections } from './anvil/blocks.ts';
import { KNOWN_BLOCK_CONTAINERS } from './containers/types.ts';
import { containerKey } from './containers/scan.ts';
import { getCompound, getList, getNumber, getString, type CompoundTag } from './nbt/tags.ts';

export interface RegionTypeCount {
  id: string;
  count: number;
}

export interface RegionContainer {
  key: string;
  id: string;
  pos: [number, number, number];
  type: string;
}

export interface RegionStats {
  min: [number, number, number];
  max: [number, number, number];
  volume: number;
  blocks: number;
  types: RegionTypeCount[];
  containers: RegionContainer[];
  ms: number;
}

export class RegionStatsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegionStatsError';
  }
}

export async function scanRegionStats(
  world: World,
  dim: string,
  a: [number, number, number],
  b: [number, number, number],
): Promise<RegionStats> {
  const started = Date.now();
  const min: [number, number, number] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])];
  const max: [number, number, number] = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])];
  const volume = (max[0] - min[0] + 1) * (max[1] - min[1] + 1) * (max[2] - min[2] + 1);
  if (volume > 200_000) throw new RegionStatsError('选区太大（超过 20 万方块），请缩小范围');

  const counts = new Map<string, number>();
  const containers: RegionContainer[] = [];
  let blocks = 0;

  const cx0 = Math.floor(min[0] / 16);
  const cx1 = Math.floor(max[0] / 16);
  const cz0 = Math.floor(min[2] / 16);
  const cz1 = Math.floor(max[2] / 16);

  for (let cz = cz0; cz <= cz1; cz++) {
    for (let cx = cx0; cx <= cx1; cx++) {
      const rx = Math.floor(cx / 32);
      const rz = Math.floor(cz / 32);
      const index = (cx & 31) + (cz & 31) * 32;
      const regionName = `r.${rx}.${rz}.mca`;
      let loaded;
      try {
        loaded = await world.loadChunkRoot(dim, regionName, index);
      } catch {
        continue;
      }
      if (!loaded) continue;
      const parsed = readChunkSections(loaded.root, cx, cz);

      for (const section of parsed.sections) {
        const sy0 = section.y * 16;
        const sy1 = sy0 + 15;
        if (sy1 < min[1] || sy0 > max[1]) continue;
        const y0 = Math.max(sy0, min[1]);
        const y1 = Math.min(sy1, max[1]);
        const x0 = Math.max(cx * 16, min[0]);
        const x1 = Math.min(cx * 16 + 15, max[0]);
        const z0 = Math.max(cz * 16, min[2]);
        const z1 = Math.min(cz * 16 + 15, max[2]);
        for (let y = y0; y <= y1; y++) {
          const ly = (y - sy0) & 15;
          for (let z = z0; z <= z1; z++) {
            const lz = (z - cz * 16) & 15;
            for (let x = x0; x <= x1; x++) {
              const lx = (x - cx * 16) & 15;
              const entry = section.palette[section.indices[lx + 16 * (lz + 16 * ly)]];
              if (!entry) continue;
              blocks++;
              counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
            }
          }
        }
      }

      // 容器（方块实体）：只统计已知容器类型，且坐标落在选区内
      const be = getList(loaded.root, 'block_entities') ?? getList(getCompound(loaded.root, 'Level'), 'TileEntities');
      if (be) {
        for (const item of be.value) {
          if (item.type !== 'compound') continue;
          const c = item as CompoundTag;
          const id = getString(c, 'id') ?? '';
          if (!KNOWN_BLOCK_CONTAINERS.has(id)) continue;
          const pos: [number, number, number] = [getNumber(c, 'x', 0), getNumber(c, 'y', 0), getNumber(c, 'z', 0)];
          if (pos[0] < min[0] || pos[0] > max[0] || pos[1] < min[1] || pos[1] > max[1] || pos[2] < min[2] || pos[2] > max[2]) continue;
          containers.push({ key: containerKey(dim, 'block', pos), id, pos, type: id.replace(/^minecraft:/, '') });
        }
      }
    }
  }

  const types = [...counts.entries()].map(([id, count]) => ({ id, count })).sort((x, y) => y.count - x.count);
  return { min, max, volume, blocks, types, containers, ms: Date.now() - started };
}
