/**
 * 世界发现与索引：level.dat、维度、region 列表、区块占用。
 *
 * 只做「目录/中央目录级」的轻量扫描；chunk 解析是懒加载的，
 * 否则 2.5GB / 2392 个 region 的存档打开一次要几分钟。
 */
import { gzipDecompress } from './zlib.ts';
import { joinRel, StorageError, type ArchiveStorage, type WorldStorage } from './storage.ts';
import { parseNbtCompound } from './nbt/reader.ts';
import { getCompound, getNumber, getString, type CompoundTag } from './nbt/tags.ts';
import { RegionFile, parseRegionName, type RegionLocation } from './anvil/region.ts';
import { ChunkParseCache } from './chunk-cache.ts';

export interface WorldMeta {
  id: string;
  label: string;
  storageKind: 'dir' | 'zip' | 'single' | 'fs-access' | 'remote';
  sourcePath: string;
  worldRoot: string;
  levelName: string;
  dataVersion: number;
  versionName: string;
  canWrite: boolean;
  /** zip 文件大小（目录来源为 null） */
  archiveSize: number | null;
  spawn: [number, number, number] | null;
  lastPlayed: number | null;
  gameType: number | null;
}

export interface DimensionInfo {
  /** minecraft:overworld / minecraft:the_nether / minecraft:the_end / <ns>:<name> */
  id: string;
  label: string;
  /** 相对世界根，overworld 为 '' */
  basePath: string;
  regionDir: string;
  entityDir: string;
  /** -1 表示尚未统计（避免打开存档时遍历上千文件） */
  regionCount: number;
  sizeBytes: number;
  /** 单文件模式下的 region 文件名 */
  singleRegion?: string;
}

export interface RegionInfo {
  name: string;
  rx: number;
  rz: number;
  sizeBytes: number;
  /** 修改时间（ms） */
  mtimeMs?: number | null;
  /** 相对世界根的路径 */
  relPath: string;
  chunks: number;
  /** 每个 chunk 占用的扇区数合计（用于「存档膨胀」观察） */
  sectors: number;
}

const DIM_LABELS: Record<string, string> = {
  'minecraft:overworld': '主世界',
  'minecraft:the_nether': '下界',
  'minecraft:the_end': '末地',
};

export function dimensionLabel(id: string): string {
  return DIM_LABELS[id] ?? id;
}

export class WorldOpenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorldOpenError';
  }
}

interface LevelData {
  levelName: string;
  dataVersion: number;
  versionName: string;
  spawn: [number, number, number] | null;
  lastPlayed: number | null;
  gameType: number | null;
}

function parseLevelDat(buf: Uint8Array): LevelData {
  let raw: Uint8Array = buf;
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    try {
      raw = gzipDecompress(raw);
    } catch (err) {
      throw new WorldOpenError(`level.dat 解压失败：${(err as Error).message}`);
    }
  }
  const { root } = parseNbtCompound(new Uint8Array(raw));
  const data = getCompound(root, 'Data');
  if (!data) throw new WorldOpenError('level.dat 缺少 Data 复合标签');
  const version = getCompound(data, 'Version');
  const spawn = data.value.get('Spawn') as CompoundTag | undefined;
  return {
    levelName: getString(data, 'LevelName', '(未命名)'),
    dataVersion: getNumber(data, 'DataVersion', 0),
    versionName: version ? getString(version, 'Name', '') : '',
    spawn:
      spawn && spawn.type === 'compound'
        ? [
            getNumber(spawn, 'X', 0),
            getNumber(spawn, 'Y', 64),
            getNumber(spawn, 'Z', 0),
          ]
        : null,
    lastPlayed: data.value.has('LastPlayed') ? getNumber(data, 'LastPlayed') : null,
    gameType: data.value.has('GameType') ? getNumber(data, 'GameType') : null,
  };
}

export class World {
  readonly meta: WorldMeta;
  readonly dims: DimensionInfo[];
  private storage: WorldStorage;
  private regionCache: Map<string, Promise<RegionFile>> = new Map();
  private regionBytes = 0;
  private readonly cacheLimitBytes = 512 * 1024 * 1024;

  private constructor(meta: WorldMeta, dims: DimensionInfo[], storage: WorldStorage) {
    this.meta = meta;
    this.dims = dims;
    this.storage = storage;
  }

  get canWrite(): boolean {
    return this.storage.canWrite;
  }

  /**
   * 世界级「区块解析缓存」：地图 / 3D / 容器 / 掉落物共用一份。
   *
   * 为什么放在 World 上而不是各个 service 里：地图和 3D 走的是同一个 region 文件、
   * 同一个 chunk NBT，之前各算各的 —— 同一个 r.X.Z.mca 为了画地图解一遍、
   * 为了 3D 再解一遍，来回切页就重复几百毫秒。这里按 (dim, region, index) 缓存
   * **解析后的区块**（方块 sections + 方块实体 + 原始 root），上层各自取需要的那部分。
   */
  readonly chunkCache = new ChunkParseCache();

  /** 远程维度是后台探测出来的：追加一个维度并清掉该维度的 region 缓存。 */
  addDimension(dim: DimensionInfo): boolean {
    if (this.dims.some((d) => d.id === dim.id)) return false;
    this.dims.push(dim);
    const rank = (id: string) => (id === 'minecraft:overworld' ? 0 : id === 'minecraft:the_nether' ? 1 : id === 'minecraft:the_end' ? 2 : 3);
    this.dims.sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
    this.regionListCache.delete(dim.id);
    return true;
  }

  // ------------------------------------------------------------ 打开

  /**
   * 从任意 WorldStorage 打开世界（Node 目录 / zip / 浏览器选中的文件夹都走这里）。
   */
  static async fromStorage(
    storage: WorldStorage,
    opts: { id?: string; label?: string } = {},
  ): Promise<World> {
    const worldRoot = await findWorldRoot(storage);
    if (worldRoot === null) {
      throw new WorldOpenError('没有找到 level.dat：请选择包含 level.dat 的世界目录，或包含世界的 zip');
    }
    const level = parseLevelDat(await storage.read(joinRel(worldRoot, 'level.dat')));
    const dims = await discoverDimensions(storage, worldRoot);
    if (dims.length === 0) throw new WorldOpenError('世界里没有任何 region 目录');

    const baseLabel = storage.label.replace(/\/+$/, '').split(/[\\/]/).pop() || 'world';
    const meta: WorldMeta = {
      id: opts.id ?? makeWorldId(),
      label: opts.label ?? (level.levelName || baseLabel),
      storageKind: storage.kind,
      sourcePath: storage.label,
      worldRoot,
      levelName: level.levelName,
      dataVersion: level.dataVersion,
      versionName: level.versionName,
      canWrite: storage.canWrite,
      archiveSize: (storage as WorldStorage & { size?: number }).size ?? null,
      spawn: level.spawn,
      lastPlayed: level.lastPlayed,
      gameType: level.gameType,
    };
    return new World(meta, dims, storage);
  }

  /** 单 .mca：没有 level.dat，只有一个维度的 region。 */
  static fromSingleRegion(storage: WorldStorage, rel: string, id?: string): World {
    const parsed = parseRegionName(rel.split('/').pop() ?? rel);
    if (!parsed) throw new WorldOpenError(`不是合法的 region 文件名：${rel}`);
    const meta: WorldMeta = {
      id: id ?? makeWorldId(),
      label: `${rel}（单文件）`,
      storageKind: 'single',
      sourcePath: storage.label,
      worldRoot: '',
      levelName: rel,
      dataVersion: 0,
      versionName: '',
      canWrite: storage.canWrite,
      archiveSize: null,
      spawn: null,
      lastPlayed: null,
      gameType: null,
    };
    const dim: DimensionInfo = {
      id: 'minecraft:overworld',
      label: '单文件区域',
      basePath: '',
      regionDir: '',
      entityDir: '',
      regionCount: 1,
      sizeBytes: 0,
      singleRegion: rel,
    };
    return new World(meta, [dim], storage);
  }

  // ------------------------------------------------------------ 索引

  dim(id: string): DimensionInfo | undefined {
    return this.dims.find((d) => d.id === id);
  }

  private requireDim(id: string): DimensionInfo {
    const d = this.dim(id);
    if (!d) throw new WorldOpenError(`维度不存在：${id}`);
    return d;
  }

  regionRel(dimId: string, name: string): string {
    const d = this.requireDim(dimId);
    if (d.singleRegion) return d.singleRegion;
    return joinRel(this.meta.worldRoot, d.regionDir, name);
  }

  entityRel(dimId: string, name: string): string {
    const d = this.requireDim(dimId);
    return joinRel(this.meta.worldRoot, d.entityDir, name);
  }

  private regionListCache = new Map<string, RegionInfo[]>();

  async listRegions(dimId: string): Promise<RegionInfo[]> {
    const cached = this.regionListCache.get(dimId);
    if (cached) return cached;
    const list = await this.listRegionsUncached(dimId);
    this.regionListCache.set(dimId, list);
    return list;
  }

  /** 清缓存（导出/写回后调用）：region 列表 + 已读入的 region 字节。 */
  invalidate(dimId?: string) {
    if (dimId) this.regionListCache.delete(dimId);
    else this.regionListCache.clear();
    this.regionCache.clear();
    this.regionBytes = 0;
    // 解析缓存也要一起失效：写回 / 重新下载后不能再用旧的 sections
    if (dimId) this.chunkCache.dropDim(dimId);
    else this.chunkCache.clear();
  }

  private async listRegionsUncached(dimId: string): Promise<RegionInfo[]> {
    const d = this.requireDim(dimId);
    if (d.singleRegion) {
      const st = await this.storage.stat(d.singleRegion);
      const parsed = parseRegionName(d.singleRegion)!;
      return [{ name: d.singleRegion, rx: parsed.rx, rz: parsed.rz, sizeBytes: st?.size ?? 0, mtimeMs: st?.mtimeMs ?? null, relPath: d.singleRegion, chunks: -1, sectors: -1 }];
    }
    const dir = joinRel(this.meta.worldRoot, d.regionDir);
    const entries = await this.storage.list(dir, { sizes: true });
    const out: RegionInfo[] = [];
    for (const e of entries) {
      if (e.isDirectory || !/\.mca$/i.test(e.name)) continue;
      const parsed = parseRegionName(e.name);
      if (!parsed) continue;
      out.push({
        name: e.name,
        rx: parsed.rx,
        rz: parsed.rz,
        sizeBytes: e.size,
        mtimeMs: e.mtimeMs ?? null,
        relPath: joinRel(dir, e.name),
        chunks: -1,
        sectors: -1,
      });
    }
    out.sort((a, b) => a.rz - b.rz || a.rx - b.rx);
    d.regionCount = out.length;
    d.sizeBytes = out.reduce((n, r) => n + Math.max(0, r.sizeBytes), 0);
    return out;
  }

  /** 读取 region 原始字节（带 LRU 缓存）。 */
  async regionFile(rel: string): Promise<RegionFile> {
    const cached = this.regionCache.get(rel);
    if (cached) return cached;
    const promise = (async () => {
      const buf = await this.storage.read(rel);
      this.regionBytes += buf.length;
      this.evict();
      return new RegionFile(new Uint8Array(buf), rel);
    })();
    this.regionCache.set(rel, promise);
    try {
      return await promise;
    } catch (err) {
      this.regionCache.delete(rel);
      throw err;
    }
  }

  private evict() {
    if (this.regionBytes <= this.cacheLimitBytes) return;
    for (const [key] of this.regionCache) {
      if (this.regionBytes <= this.cacheLimitBytes) break;
      const p = this.regionCache.get(key);
      this.regionCache.delete(key);
      // 无法得知尺寸时按估计值衰减
      p?.then((r) => {
        this.regionBytes = Math.max(0, this.regionBytes - r.size);
      });
    }
  }

  async regionLocations(dimId: string, name: string): Promise<RegionLocation[]> {
    const file = await this.regionFile(this.regionRel(dimId, name));
    return file.locations();
  }

  /** 该 region 的区块占用（1024 位）。 */
  async occupancy(dimId: string, name: string): Promise<Uint8Array> {
    const file = await this.regionFile(this.regionRel(dimId, name));
    return file.occupied();
  }

  async loadChunkRoot(dimId: string, regionName: string, index: number) {
    const file = await this.regionFile(this.regionRel(dimId, regionName));
    const payload = file.readChunk(index);
    if (!payload) return null;
    const parsed = parseNbtCompound(payload.data);
    return { ...parsed, scheme: payload.scheme, compressedSize: payload.compressedSize, sectors: payload.sectors };
  }

  async readRel(rel: string): Promise<Uint8Array> {
    return this.storage.read(rel);
  }

  async writeRel(rel: string, data: Uint8Array): Promise<void> {
    return this.storage.write(rel, data);
  }

  async existsRel(rel: string): Promise<boolean> {
    return this.storage.exists(rel);
  }

  async statRel(rel: string): Promise<{ size: number; mtimeMs: number } | null> {
    return this.storage.stat(rel);
  }

  listStorage(dir: string, opts?: { sizes?: boolean }) {
    return this.storage.list(dir, opts);
  }

  get environment(): WorldStorage {
    return this.storage;
  }

  /** 世界根下的所有 mca（导出用）。 */
  async allRegionRels(): Promise<{ dim: string; rel: string; name: string }[]> {
    const out: { dim: string; rel: string; name: string }[] = [];
    for (const d of this.dims) {
      if (d.singleRegion) {
        out.push({ dim: d.id, rel: d.singleRegion, name: d.singleRegion });
        continue;
      }
      const regions = await this.listRegions(d.id);
      for (const r of regions) out.push({ dim: d.id, rel: r.relPath, name: r.name });
    }
    return out;
  }
}

let worldSeq = 0;
function makeWorldId(): string {
  worldSeq += 1;
  return `w${Date.now().toString(36)}${worldSeq.toString(36)}`;
}

/**
 * 找 level.dat 所在目录：
 *  1. 自身
 *  2. 自身/world
 *  3. 一层子目录里唯一的 level.dat（zip 里取最浅的）
 */
async function findWorldRoot(storage: WorldStorage): Promise<string | null> {
  if (await storage.exists('level.dat')) return '';
  if (await storage.exists('world/level.dat')) return 'world';

  if (storage.kind === 'zip') {
    const zip = storage as ArchiveStorage;
    let best: string | null = null;
    let bestDepth = Infinity;
    for (const name of zip.entries().map((e) => e.name)) {
      if (!name.endsWith('level.dat')) continue;
      const depth = name.split('/').length;
      if (depth < bestDepth) {
        bestDepth = depth;
        best = name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : '';
      }
    }
    return best;
  }

  // 目录：找一层子目录里的 level.dat
  try {
    const entries = await storage.list('');
    const candidates: string[] = [];
    for (const e of entries) {
      if (!e.isDirectory) continue;
      if (await storage.exists(`${e.name}/level.dat`)) candidates.push(e.name);
    }
    if (candidates.length === 1) return candidates[0];
    // 多个候选时优先 world / saves 下的
    for (const preferred of ['world', 'saves', 'World']) {
      if (candidates.includes(preferred)) return preferred;
    }
  } catch {
    /* 忽略 */
  }
  return null;
}

async function discoverDimensions(storage: WorldStorage, worldRoot: string): Promise<DimensionInfo[]> {
  const dims: DimensionInfo[] = [];
  const prefix = (p: string) => joinRel(worldRoot, p);

  const add = async (id: string, basePath: string, singleRegion?: string) => {
    const regionDir = joinRel(basePath, 'region');
    const entityDir = joinRel(basePath, 'entities');
    if (!singleRegion) {
      // 只判断目录是否存在：具体 region 列表在用户展开维度时再列，
      // 否则打开 2400 个 region 的存档会卡十几秒（DrvFs 上逐个 stat 极慢）。
      if (!(await storage.exists(prefix(regionDir)))) return;
    }
    dims.push({
      id,
      label: dimensionLabel(id),
      basePath,
      regionDir,
      entityDir,
      regionCount: singleRegion ? 1 : -1,
      sizeBytes: 0,
      singleRegion,
    });
  };

  await add('minecraft:overworld', '');
  await add('minecraft:the_nether', 'DIM-1');
  await add('minecraft:the_end', 'DIM1');

  try {
    const nsList = await storage.list(prefix('dimensions'));
    for (const ns of nsList) {
      if (!ns.isDirectory) continue;
      let dimList;
      try {
        dimList = await storage.list(prefix(joinRel('dimensions', ns.name)));
      } catch {
        continue;
      }
      for (const d of dimList) {
        if (!d.isDirectory) continue;
        await add(`${ns.name}:${d.name}`, joinRel('dimensions', ns.name, d.name));
      }
    }
  } catch {
    /* 没有 dimensions 目录 */
  }

  // 排序：主世界 / 下界 / 末地 优先，其余按 id
  const rank = (id: string) => (id === 'minecraft:overworld' ? 0 : id === 'minecraft:the_nether' ? 1 : id === 'minecraft:the_end' ? 2 : 3);
  dims.sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
  return dims;
}

/** 单 region 文件也能算「维度大小」的辅助。 */
export async function regionFileSize(abs: string): Promise<number> {
  const fs = await import('node:fs/promises');
  const st = await fs.stat(abs);
  return st.size;
}

export { StorageError };
