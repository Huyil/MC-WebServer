/**
 * 扫描服务：World → 区域级容器索引（带缓存）。
 *
 * 单次 region 扫描会解压并解析该区域全部 chunk（实测几毫秒~几百毫秒），
 * 结果按 region 缓存；整个维度扫描交给 job 异步跑，避免请求超时。
 */
import { World } from '../world.ts';
import { chunkIndex, RegionFile } from '../anvil/region.ts';
import { parseNbtCompound } from '../nbt/reader.ts';
import { getCompound, getNumber, getString, type CompoundTag, type Tag } from '../nbt/tags.ts';
import { describeType } from '../nbt/snbt.ts';
import {
  findContainerInChunk,
  scanChunkRoot,
  type ChunkScan,
  type ContainerDetail,
  type ContainerRecord,
  type ScanContext,
} from './scan.ts';
import { customNameOf, parseTextComponent, readItems, type ItemFormat, type ItemStack } from './items.ts';
import { toSnbt } from '../nbt/snbt.ts';

export interface RegionScanResult {
  dim: string;
  regionName: string;
  regionRel: string;
  chunks: ChunkScan[];
  containers: ContainerRecord[];
  scannedAt: number;
  sizeBytes: number;
  durationMs: number;
  error?: string;
}

export class ScanService {
  private cache = new Map<string, RegionScanResult>();
  private order: string[] = [];
  private readonly maxCached = 24;
  private recordIndex = new Map<string, ContainerRecord>();

  constructor(readonly world: World) {}

  private key(dim: string, region: string) {
    return `${dim}|${region}`;
  }

  /** 已扫描过的 region 名（用于 UI 提示）。 */
  get scannedKeys(): string[] {
    return [...this.cache.keys()];
  }

  cachedRegion(dim: string, region: string): RegionScanResult | undefined {
    return this.cache.get(this.key(dim, region));
  }

  async scanRegion(dim: string, regionName: string, opts: { force?: boolean } = {}): Promise<RegionScanResult> {
    const k = this.key(dim, regionName);
    if (!opts.force) {
      const hit = this.cache.get(k);
      if (hit) return hit;
    }
    const started = Date.now();
    const regionRel = this.world.regionRel(dim, regionName);
    let file: RegionFile;
    try {
      file = await this.world.regionFile(regionRel);
    } catch (err) {
      const failed: RegionScanResult = {
        dim,
        regionName,
        regionRel,
        chunks: [],
        containers: [],
        scannedAt: Date.now(),
        sizeBytes: 0,
        durationMs: Date.now() - started,
        error: `读取 region 失败：${(err as Error).message}`,
      };
      return failed;
    }

    const chunks: ChunkScan[] = [];
    const containers: ContainerRecord[] = [];
    for (let index = 0; index < 1024; index++) {
      const loc = file.location(index);
      if (!loc.present) continue;
      const cx = (loc.lx & 31) + 0;
      const cz = loc.lz & 31;
      const ctx: ScanContext = {
        dim,
        regionName,
        // 区内局部坐标 → 世界区块坐标由 region 名推导
        chunkX: 0,
        chunkZ: 0,
        index,
      };
      const { rx, rz } = parseRegionCoords(regionName);
      ctx.chunkX = rx * 32 + cx;
      ctx.chunkZ = rz * 32 + cz;
      try {
        const payload = file.readChunk(index);
        if (!payload) continue;
        const { root } = parseNbtCompound(payload.data);
        const scan = scanChunkRoot(root, ctx);
        chunks.push(scan);
        containers.push(...scan.containers);
      } catch (err) {
        chunks.push({
          index,
          cx: ctx.chunkX,
          cz: ctx.chunkZ,
          present: true,
          status: '',
          dataVersion: 0,
          containers: [],
          blockEntities: 0,
          entities: 0,
          error: (err as Error).message,
        });
      }
    }

    const result: RegionScanResult = {
      dim,
      regionName,
      regionRel,
      chunks,
      containers,
      scannedAt: Date.now(),
      sizeBytes: file.size,
      durationMs: Date.now() - started,
    };
    this.cache.set(k, result);
    this.order.push(k);
    while (this.order.length > this.maxCached) {
      const old = this.order.shift()!;
      if (old !== k) this.cache.delete(old);
    }
    for (const c of containers) this.recordIndex.set(c.key, c);
    return result;
  }

  findRecord(key: string): ContainerRecord | undefined {
    return this.recordIndex.get(key);
  }

  /** 在内存里扫一个（可能已被编辑的）chunk root，供 session 刷新索引用。 */
  scanChunkInMemory(root: CompoundTag, ctx: ScanContext): ChunkScan {
    return scanChunkRoot(root, ctx);
  }

  /** 用新的 chunk 扫描结果替换缓存里的旧记录（编辑后调用）。 */
  replaceChunk(dim: string, regionName: string, scan: ChunkScan): void {
    const cached = this.cache.get(this.key(dim, regionName));
    if (cached) {
      const stale = cached.containers.filter((c) => c.chunkX === scan.cx && c.chunkZ === scan.cz);
      for (const c of stale) this.recordIndex.delete(c.key);
      cached.containers = [...cached.containers.filter((c) => !(c.chunkX === scan.cx && c.chunkZ === scan.cz)), ...scan.containers];
      const i = cached.chunks.findIndex((c) => c.index === scan.index);
      if (i >= 0) cached.chunks[i] = scan;
      else cached.chunks.push(scan);
    }
    for (const c of scan.containers) this.recordIndex.set(c.key, c);
  }

  allRecords(): ContainerRecord[] {
    return [...this.recordIndex.values()];
  }

  /** 容器详情：从世界（或传入的脏 chunk 根）里现读，保证显示的是最新内容。 */
  async detail(key: string, overrideRoot?: CompoundTag): Promise<ContainerDetail> {
    const record = this.recordIndex.get(key);
    if (!record) throw new Error(`未知容器：${key}`);
    let root = overrideRoot;
    if (!root) {
      const chunk = await this.world.loadChunkRoot(record.dim, record.regionName, record.index);
      if (!chunk) throw new Error(`区块不存在：${record.regionName}[${record.index}]`);
      root = chunk.root;
    }
    const container = findContainerInChunk(root, record.kind, record.pos);
    if (!container) throw new Error(`区块里找不到容器 ${key}（存档可能已被外部修改，请重新扫描）`);
    return describeContainer(container, record);
  }
}

export function parseRegionCoords(regionName: string): { rx: number; rz: number } {
  const m = /^r\.(-?\d+)\.(-?\d+)\.mca$/i.exec(regionName);
  if (!m) throw new Error(`非法 region 名：${regionName}`);
  return { rx: Number(m[1]), rz: Number(m[2]) };
}

/** 不允许在树里编辑的字段：写回时由服务端固定，改了会使区块/实体失效。 */
export const PROTECTED_KEYS: Record<'block' | 'entity', string[]> = {
  block: ['x', 'y', 'z', 'id'],
  entity: ['Pos', 'UUID', 'id'],
};

export function describeContainer(container: CompoundTag, record: ContainerRecord): ContainerDetail {
  const items: ItemStack[] = readItems(container, record.dataVersion).items;
  const fields: { key: string; type: string; value: string }[] = [];
  for (const [k, v] of container.value) {
    if (k === 'Items') continue;
    fields.push({ key: k, type: describeType(v), value: previewValue(v) });
  }
  const nameTag = container.value.get('CustomName');
  const customName =
    nameTag && nameTag.type === 'string' ? parseTextComponent(nameTag.value) : record.customName ?? null;
  // 可编辑子树 = 容器全部字段；保护字段（坐标/id/Pos）也在树里，但标记为只读，
  // 写回时服务端比对原值、拒绝修改（比 FTB 直接“从树里删掉”更容易解释）。
  const subtreeMap = new Map<string, Tag>();
  for (const [k, v] of container.value) subtreeMap.set(k, v);
  return {
    record,
    items,
    format: readItems(container, record.dataVersion).format ?? record.format,
    fields: fields.slice(0, 60),
    customName,
    snbt: containerToSnbt(subtreeMap),
    subtree: { type: 'compound', value: subtreeMap },
    lockedKeys: PROTECTED_KEYS[record.kind],
  };
}

function containerToSnbt(subtree: Map<string, Tag>): string {
  // 与树编辑一致：只输出「可编辑部分」，保护字段由服务端固定
  return toSnbt({ type: 'compound', value: subtree }, { pretty: true, maxArray: 64 });
}

function previewValue(v: Tag): string {
  const s = toSnbt(v, { maxArray: 12 });
  return s.length > 160 ? `${s.slice(0, 160)}…` : s;
}

/** 扫描结果里判断 chunk 是否有容器（UI 网格用）。 */
export function containerChunkSet(scan: RegionScanResult): Map<number, number> {
  const map = new Map<number, number>();
  for (const c of scan.containers) {
    const idx = chunkIndex(c.chunkX, c.chunkZ);
    map.set(idx, (map.get(idx) ?? 0) + 1);
  }
  return map;
}

/** 物品 id 的中文名由 catalog 提供，这里只给出统计。 */
export function containerStats(containers: ContainerRecord[]) {
  const byType = new Map<string, number>();
  const byDim = new Map<string, number>();
  let slots = 0;
  let items = 0;
  let unknown = 0;
  for (const c of containers) {
    byType.set(c.type, (byType.get(c.type) ?? 0) + 1);
    byDim.set(c.dim, (byDim.get(c.dim) ?? 0) + 1);
    slots += c.slots;
    items += c.itemCount;
    if (!c.known) unknown++;
  }
  // 返回普通对象而不是 Map：JSON.stringify(Map) 会变成 {}
  return {
    total: containers.length,
    byType: Object.fromEntries(byType),
    byDim: Object.fromEntries(byDim),
    slots,
    items,
    unknown,
  };
}

export { getCompound, getNumber, getString, customNameOf };
