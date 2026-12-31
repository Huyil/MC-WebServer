/**
 * `entities/` 目录的完整覆盖：按维度列出实体 region 文件，并给出每个文件的实体统计。
 *
 * 需求里明确要求覆盖 `entities/`。它和 `region/` 是同一套 Anvil 格式，但存的是
 * **实体**（`Entities` 列表）而不是方块。这里提供：
 *  - `entityManifest`：只列文件名 + 大小（地图/列表用，不解析内容）；
 *  - `readEntityRegion`：解析单个文件，按实体 id 汇总，附带坐标。
 *
 * 掉落物（`minecraft:item`）的专门统计在 `core/entities/drops.ts`，这里覆盖全部实体类型。
 */
import { parseNbtCompound } from '../nbt/reader.ts';
import { getCompound, getList, getNumber, getString, type CompoundTag } from '../nbt/tags.ts';
import type { World } from '../world.ts';
import { parseRegionName, RegionFile } from '../anvil/region.ts';
import { listAuxDir, readAux } from '../aux-files.ts';
import { classifyEntity, type EntityCategory } from './drops.ts';

export interface EntityManifestEntry {
  name: string;
  rx: number;
  rz: number;
  bytes: number;
  mtimeMs: number | null;
}

/** 超过 1MB 的外部独立区块文件（c.cx.cz.mcc）：通常是实体堆积过量导致区块溢出。 */
export interface ExternalChunkFile {
  dim: string;
  name: string;
  relPath: string;
  cx: number;
  cz: number;
  bytes: number;
  mtimeMs: number | null;
}

export interface EntityRecord {
  id: string;
  category: EntityCategory;
  /** 世界坐标（取实体的 Pos 列表，缺省为区块中心） */
  pos: [number, number, number];
  /** 所在区块坐标 */
  cx: number;
  cz: number;
  /** 该实体在 chunk 里的 UUID（Most/Least 拼的十六进制），没有就是空串 */
  uuid: string;
  /** 自定义名（CustomName 纯文本） */
  name: string | null;
  /** 是否在区块的 `Entities` 里带 Passenger（骑乘） */
  passengers: number;
  /** 掉落物专属：物品 id、堆叠数、Age */
  itemId?: string;
  itemCount?: number;
  age?: number | null;
}

export interface EntityChunkDensity {
  cx: number;
  cz: number;
  total: number;
  drops: number;
  dropItems: number;
  mobs: number;
  other: number;
  frozen: number;
  topId: string;
  topCount: number;
}

export interface EntityRegionView {
  dim: string;
  region: string;
  /** 文件是否存在（1.16 及更早没有 entities/，实体混在 region/ 里） */
  exists: boolean;
  /** 实际读到的路径（相对世界根） */
  relPath: string | null;
  /** 实体来源类型 */
  storageLayout: 'entities-dir' | 'legacy-region' | 'missing';
  bytes: number;
  chunks: number;
  /** 实体总数 */
  total: number;
  /** 分类计数 */
  drops: number;
  dropItems: number;
  mobs: number;
  other: number;
  frozen: number;
  /** 按 id 汇总，按数量降序（附类别与掉落物总个数） */
  kinds: { id: string; category: EntityCategory; count: number; items?: number }[];
  /** 实体数量最高的区块（用于定位过量堆积） */
  hotChunks: EntityChunkDensity[];
  /** 前 N 个实体（防止大文件把响应撑爆） */
  sample: EntityRecord[];
  truncated: boolean;
  ms: number;
  error?: string;
}

const MCC_RE = /^c\.(-?\d+)\.(-?\d+)\.mcc$/i;

/** 只列文件名（不读内容）：兼容 1.17+ 独立 `entities/` 与 ≤1.16 `region/`，并识别超大外部 `.mcc`。 */
export async function entityManifest(
  world: World,
  dim: string,
): Promise<{
  dim: string;
  storageLayout: 'entities-dir' | 'legacy-region' | 'empty';
  dir: string;
  tiles: EntityManifestEntry[];
  externalChunks: ExternalChunkFile[];
}> {
  const info = world.dim(dim);
  if (!info) throw new Error(`维度不存在：${dim}`);
  const entityDir = info.entityDir || 'entities';
  let dir = entityDir;
  let storageLayout: 'entities-dir' | 'legacy-region' | 'empty' = 'entities-dir';
  let listed = await listAuxDir(world, entityDir, { sizes: true }).catch(() => ({ exists: false, entries: [] }));
  if (!listed.exists || listed.entries.length === 0) {
    // 1.16 及更早没有独立 entities/ 目录：退回 region/（实体在 Level.Entities）
    const legacy = await listAuxDir(world, info.regionDir, { sizes: true }).catch(() => ({ exists: false, entries: [] }));
    if (legacy.exists && legacy.entries.length > 0) {
      dir = info.regionDir;
      storageLayout = 'legacy-region';
      listed = legacy;
    } else {
      storageLayout = 'empty';
    }
  }
  const tiles: EntityManifestEntry[] = [];
  const externalChunks: ExternalChunkFile[] = [];
  for (const e of listed.entries) {
    if (e.isDirectory) continue;
    const mcc = MCC_RE.exec(e.name);
    if (mcc) {
      externalChunks.push({
        dim,
        name: e.name,
        relPath: `${dir}/${e.name}`,
        cx: Number(mcc[1]),
        cz: Number(mcc[2]),
        bytes: e.size,
        mtimeMs: e.mtimeMs ?? null,
      });
      continue;
    }
    if (!/\.mca$/i.test(e.name)) continue;
    const parsed = parseRegionName(e.name);
    if (!parsed) continue;
    tiles.push({ name: e.name, rx: parsed.rx, rz: parsed.rz, bytes: e.size, mtimeMs: e.mtimeMs ?? null });
  }
  tiles.sort((a, b) => a.rz - b.rz || a.rx - b.rx);
  externalChunks.sort((a, b) => b.bytes - a.bytes);
  return { dim, storageLayout, dir, tiles, externalChunks };
}

/** 实体的候选路径：1.17+ 在 entities/，1.16 及更早在 region/ 的 Level.Entities。 */
function candidates(world: World, dim: string, region: string): { rel: string; layout: 'entities-dir' | 'legacy-region' }[] {
  const info = world.dim(dim);
  if (!info) return [];
  const entityRel = info.entityDir ? `${info.entityDir}/${region}` : `entities/${region}`;
  const regionRel = `${info.regionDir}/${region}`;
  return entityRel === regionRel
    ? [{ rel: entityRel, layout: 'legacy-region' }]
    : [
        { rel: entityRel, layout: 'entities-dir' },
        { rel: regionRel, layout: 'legacy-region' },
      ];
}

function plainName(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const v = JSON.parse(raw);
    const walk = (n: any): string => {
      if (n == null) return '';
      if (typeof n === 'string') return n;
      if (Array.isArray(n)) return n.map(walk).join('');
      if (typeof n === 'object') return String(n.text ?? '') + walk(n.extra ?? []);
      return '';
    };
    const text = walk(v);
    return text || raw;
  } catch {
    return raw;
  }
}

function uuidOf(entity: CompoundTag): string {
  const u = entity.value.get('UUID');
  if (!u || u.type !== 'intArray' || u.value.length !== 4) return '';
  return Array.from(u.value as Int32Array)
    .map((n) => (n >>> 0).toString(16).padStart(8, '0'))
    .join('');
}

/** 解析单个实体 region 文件（区分掉落物 / 生物 / 其它，计算每区块密度与过量占用）。 */
export async function readEntityRegion(
  world: World,
  dim: string,
  region: string,
  opts: { sampleLimit?: number } = {},
): Promise<EntityRegionView> {
  const started = Date.now();
  const limit = Math.max(0, Math.min(2000, opts.sampleLimit ?? 300));
  const empty: EntityRegionView = {
    dim,
    region,
    exists: false,
    relPath: null,
    storageLayout: 'missing',
    bytes: 0,
    chunks: 0,
    total: 0,
    drops: 0,
    dropItems: 0,
    mobs: 0,
    other: 0,
    frozen: 0,
    kinds: [],
    hotChunks: [],
    sample: [],
    truncated: false,
    ms: 0,
  };
  let buf: Uint8Array | null = null;
  let relPath: string | null = null;
  let storageLayout: 'entities-dir' | 'legacy-region' | 'missing' = 'missing';
  let lastErr = '';
  for (const cand of candidates(world, dim, region)) {
    try {
      buf = await readAux(world, cand.rel);
      relPath = cand.rel;
      storageLayout = cand.layout;
      break;
    } catch (err) {
      lastErr = (err as Error).message;
    }
  }
  if (!buf) {
    return { ...empty, error: lastErr ? `读不到 ${region}：${lastErr}` : `该维度没有 ${region}`, ms: Date.now() - started };
  }

  const rc = parseRegionName(region) ?? { rx: 0, rz: 0 };
  const file = new RegionFile(buf, region);
  const counts = new Map<string, { category: EntityCategory; count: number; items: number }>();
  const hotChunks: EntityChunkDensity[] = [];
  const sample: EntityRecord[] = [];
  let total = 0;
  let drops = 0;
  let dropItems = 0;
  let mobs = 0;
  let other = 0;
  let frozen = 0;
  let chunks = 0;
  let truncated = false;
  let parseError: string | undefined;

  for (let index = 0; index < 1024; index++) {
    const payload = file.readChunk(index);
    if (!payload) continue;
    chunks++;
    let root: CompoundTag;
    try {
      root = parseNbtCompound(payload.data).root;
    } catch (err) {
      parseError ??= (err as Error).message;
      continue;
    }
    const list = getList(root, 'Entities') ?? getList((root.value.get('Level') as CompoundTag | undefined) ?? root, 'Entities');
    if (!list) continue;
    const lx = index & 31;
    const lz = index >> 5;
    const cx = rc.rx * 32 + lx;
    const cz = rc.rz * 32 + lz;

    let cTotal = 0;
    let cDrops = 0;
    let cDropItems = 0;
    let cMobs = 0;
    let cOther = 0;
    let cFrozen = 0;
    const cKindMap = new Map<string, number>();

    for (const item of list.value) {
      if (item.type !== 'compound') continue;
      const c = item as CompoundTag;
      const id = getString(c, 'id', '') || '(unknown)';
      const category = classifyEntity(id);
      total++;
      cTotal++;

      let itemId: string | undefined;
      let itemCount: number | undefined;
      let age: number | null | undefined;
      let kindKey = id;

      if (category === 'drop') {
        drops++;
        cDrops++;
        const itemComp = getCompound(c, 'Item');
        itemId = itemComp ? getString(itemComp, 'id', '') || undefined : undefined;
        const cntRaw = itemComp
          ? itemComp.value.has('count')
            ? getNumber(itemComp, 'count', 1)
            : getNumber(itemComp, 'Count', 1)
          : 1;
        itemCount = Math.max(1, Math.floor(cntRaw));
        dropItems += itemCount;
        cDropItems += itemCount;
        const ageNum = getNumber(c, 'Age', NaN);
        age = Number.isFinite(ageNum) ? ageNum : null;
        if (age !== null && age >= 5900) {
          frozen++;
          cFrozen++;
        }
        kindKey = itemId ? `item:${itemId}` : id;
      } else if (category === 'mob') {
        mobs++;
        cMobs++;
      } else {
        other++;
        cOther++;
      }

      const prev = counts.get(kindKey);
      if (prev) {
        prev.count++;
        prev.items += itemCount ?? 1;
      } else {
        counts.set(kindKey, { category, count: 1, items: itemCount ?? 1 });
      }
      cKindMap.set(itemId ?? id, (cKindMap.get(itemId ?? id) ?? 0) + 1);

      if (sample.length >= limit) {
        truncated = true;
        continue;
      }
      const posTag = c.value.get('Pos');
      let pos: [number, number, number];
      if (posTag && posTag.type === 'list' && posTag.value.length >= 3) {
        const nums = posTag.value.map((t) => (typeof t.value === 'number' ? t.value : 0));
        pos = [Math.round(nums[0]), Math.round(nums[1]), Math.round(nums[2])];
      } else {
        pos = [cx * 16 + 8, 64, cz * 16 + 8];
      }
      const passengers = getList(c, 'Passengers')?.value.length ?? 0;
      sample.push({
        id,
        category,
        pos,
        cx,
        cz,
        uuid: uuidOf(c),
        name: plainName(c.value.get('CustomName')?.value),
        passengers,
        ...(itemId ? { itemId, itemCount, age } : {}),
      });
    }

    if (cTotal > 0) {
      let topId = '';
      let topCount = 0;
      for (const [k, v] of cKindMap) {
        if (v > topCount) {
          topId = k;
          topCount = v;
        }
      }
      hotChunks.push({ cx, cz, total: cTotal, drops: cDrops, dropItems: cDropItems, mobs: cMobs, other: cOther, frozen: cFrozen, topId, topCount });
    }
  }

  hotChunks.sort((a, b) => b.total - a.total);

  return {
    dim,
    region,
    exists: true,
    relPath,
    storageLayout,
    bytes: buf.length,
    chunks,
    total,
    drops,
    dropItems,
    mobs,
    other,
    frozen,
    kinds: [...counts.entries()]
      .map(([k, v]) => ({
        id: k.startsWith('item:') ? k.slice(5) : k,
        category: v.category,
        count: v.count,
        ...(v.category === 'drop' ? { items: v.items } : {}),
      }))
      .sort((a, b) => b.count - a.count),
    hotChunks: hotChunks.slice(0, 50),
    sample,
    truncated,
    ms: Date.now() - started,
    ...(parseError ? { error: `部分区块解析失败：${parseError}` } : {}),
  };
}
