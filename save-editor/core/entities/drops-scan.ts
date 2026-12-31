/**
 * 全服实体与掉落物统计（合并原「全服掉落物」与「entities/」扫描）。
 *
 * - 兼容 1.17+/1.21.1 独立 `entities/` 目录与 ≤1.16 内嵌 `region/` 的 `Level.Entities`；
 * - 自动识别超大外部实体区块 `c.X.Z.mcc`（>1MB 溢出告警）；
 * - 空文件（0B 或只有 8KB 头）按大小直接跳过；
 * - 区分掉落物 (`minecraft:item`) / 生物 (`mob`) / 其它 (`other`)，并计算每个区块和区域的实体密度与过量占用告警；
 * - 可选只看 FTB Chunks 的常加载区块（force_loaded）。
 */
import { mapLimit, type DirEntry } from '../storage.ts';
import { listAuxDir, readAux } from '../aux-files.ts';
import { RegionFile, parseRegionName } from '../anvil/region.ts';
import { parseNbtCompound } from '../nbt/reader.ts';
import { getCompound, getList, getNumber, getString, type CompoundTag } from '../nbt/tags.ts';
import type { World } from '../world.ts';
import { classifyEntity, summarizeDrops, type DropRecord, type DropSummary, type EntityCategory } from './drops.ts';
import type { ExternalChunkFile } from './manifest.ts';

/** 只有 8KB 头的空 region 文件（8192 = 2 个扇区：位置表 + 时间戳表） */
const EMPTY_REGION_BYTES = 8192;
const MCC_RE = /^c\.(-?\d+)\.(-?\d+)\.mcc$/i;
const DEFAULT_CHUNK_THRESHOLD = 100;

export interface DropScanProgress {
  phase: 'listing' | 'scanning' | 'done';
  dimsTotal: number;
  dimsDone: number;
  filesTotal: number;
  filesDone: number;
  /** 已解析的区块数（有实体数据的） */
  chunks: number;
  stacks: number;
  items: number;
  /** 全部实体数量（含掉落物 + 生物 + 其它） */
  entitiesTotal?: number;
  bytes: number;
  currentDim: string | null;
  currentFile: string | null;
  elapsedMs: number;
}

export interface DropScanDimRow {
  dim: string;
  storageLayout?: 'entities-dir' | 'legacy-region' | 'empty';
  files: number;
  chunks: number;
  stacks: number;
  items: number;
  mobs: number;
  other: number;
  totalEntities: number;
  bytes: number;
}

export interface DropScanRegionRow {
  dim: string;
  region: string;
  relPath: string;
  bytes: number;
  stacks: number;
  items: number;
  mobs: number;
  other: number;
  totalEntities: number;
  kinds: number;
  maxChunkEntities: number;
  excessChunks: number;
  /** 该 region 里是否有常加载区块（FTB force_loaded） */
  forceLoaded: boolean;
}

export interface EntityKindRow {
  id: string;
  category: EntityCategory;
  /** 实体个数（对掉落物即堆数） */
  count: number;
  /** 仅掉落物有意义：总物品个数 */
  items: number;
}

export interface ExcessChunkRow {
  dim: string;
  region: string;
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
  forceLoaded: boolean;
  /** 代表坐标（用于 3D / 地图精准定位） */
  pos: [number, number, number];
}

export interface DropScanResult {
  summary: DropSummary;
  /** 全部实体分类汇总 */
  entities: {
    total: number;
    drops: number;
    dropItems: number;
    mobs: number;
    other: number;
    frozen: number;
    kinds: EntityKindRow[];
    /** 全部高密度区块 Top 100（按实体总数降序） */
    hotChunks: ExcessChunkRow[];
    /** 超过阈值的过量区块数 */
    excessChunkCount: number;
    threshold: number;
    /** 超大外部区块 .mcc（通常意味着实体严重溢出） */
    externalChunks: ExternalChunkFile[];
  };
  dims: DropScanDimRow[];
  regions: DropScanRegionRow[];
  files: number;
  chunks: number;
  bytes: number;
  /** 按大小跳过的空文件数 */
  skippedFiles: number;
  elapsedMs: number;
  forceLoadedOnly: boolean;
  errors: string[];
}

export interface DropScanOptions {
  /** 只扫这些维度（缺省 = 全部维度） */
  dims?: string[];
  /** 只看 FTB Chunks 常加载区块 */
  forceLoadedOnly?: boolean;
  /** 常加载区块集合，key = `${dim}|${cx}|${cz}`（forceLoadedOnly 时必填） */
  forceLoaded?: Set<string>;
  /** 单区块过量实体告警阈值（默认 100） */
  chunkThreshold?: number;
  /** 并发读文件数（远程建议 2~4） */
  concurrency?: number;
  /** 空文件按大小跳过（远程拿不到大小时自动失效） */
  skipEmptyFiles?: boolean;
  onProgress?: (p: DropScanProgress) => void;
  shouldCancel?: () => boolean;
}

export function forceLoadedKey(dim: string, cx: number, cz: number): string {
  return `${dim}|${cx}|${cz}`;
}

/** 从 FTB 领地数据里取常加载区块集合。 */
export function forceLoadedSet(
  teams: { claims: { dim: string; cx: number; cz: number; forceLoaded: boolean }[] }[],
): Set<string> {
  const out = new Set<string>();
  for (const t of teams) {
    for (const c of t.claims) if (c.forceLoaded) out.add(forceLoadedKey(c.dim, c.cx, c.cz));
  }
  return out;
}

interface FileTask {
  dim: string;
  rel: string;
  name: string;
  size: number;
  layout: 'entities-dir' | 'legacy-region';
}

function numList(t: CompoundTag | undefined, key: string): [number, number, number] | null {
  const l = getList(t, key);
  if (!l || l.value.length < 3) return null;
  const out: number[] = [];
  for (let i = 0; i < 3; i++) {
    const v = l.value[i];
    out.push(v && (v.type === 'double' || v.type === 'float' || v.type === 'int' || v.type === 'short' || v.type === 'long') ? Number((v as any).value) : NaN);
  }
  if (out.some((n) => !Number.isFinite(n))) return null;
  return [out[0], out[1], out[2]];
}

/**
 * 扫全服实体与掉落物。
 */
export async function scanDrops(world: World, opts: DropScanOptions = {}): Promise<DropScanResult> {
  const started = Date.now();
  const errors: string[] = [];
  const dimFilter = opts.dims && opts.dims.length > 0 ? new Set(opts.dims) : null;
  const concurrency = Math.max(1, Math.min(8, opts.concurrency ?? 4));
  const skipEmpty = opts.skipEmptyFiles !== false;
  const forceOnly = !!opts.forceLoadedOnly;
  const forceSet = opts.forceLoaded ?? new Set<string>();
  const threshold = Math.max(1, Math.floor(opts.chunkThreshold ?? DEFAULT_CHUNK_THRESHOLD));

  const progress: DropScanProgress = {
    phase: 'listing',
    dimsTotal: 0,
    dimsDone: 0,
    filesTotal: 0,
    filesDone: 0,
    chunks: 0,
    stacks: 0,
    items: 0,
    entitiesTotal: 0,
    bytes: 0,
    currentDim: null,
    currentFile: null,
    elapsedMs: 0,
  };
  const emit = () => {
    progress.elapsedMs = Date.now() - started;
    opts.onProgress?.({ ...progress });
  };

  // ---------- 1) 列文件（兼容 1.17+/1.21.1 独立 entities/ 与 ≤1.16 region/，并收集 .mcc）
  const targets = world.dims.filter((d) => !dimFilter || dimFilter.has(d.id));
  progress.dimsTotal = targets.length;
  emit();

  const tasks: FileTask[] = [];
  const externalChunks: ExternalChunkFile[] = [];
  const dimLayout = new Map<string, 'entities-dir' | 'legacy-region' | 'empty'>();
  let skippedFiles = 0;

  for (const dim of targets) {
    if (opts.shouldCancel?.()) break;
    progress.currentDim = dim.id;
    emit();
    let dir = dim.entityDir || 'entities';
    let layout: 'entities-dir' | 'legacy-region' | 'empty' = 'entities-dir';
    let listed = await listAuxDir(world, dir, { sizes: true }).catch(() => ({ exists: false, entries: [] as DirEntry[] }));
    if (!listed.exists || listed.entries.length === 0) {
      const legacy = await listAuxDir(world, dim.regionDir, { sizes: true }).catch(() => ({ exists: false, entries: [] as DirEntry[] }));
      if (legacy.exists && legacy.entries.length > 0) {
        dir = dim.regionDir;
        layout = 'legacy-region';
        listed = legacy;
      } else {
        layout = 'empty';
      }
    }
    dimLayout.set(dim.id, layout);
    for (const e of listed.entries) {
      if (e.isDirectory) continue;
      const mcc = MCC_RE.exec(e.name);
      if (mcc) {
        externalChunks.push({
          dim: dim.id,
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
      if (skipEmpty && e.size >= 0 && e.size <= EMPTY_REGION_BYTES) {
        skippedFiles++;
        continue;
      }
      tasks.push({ dim: dim.id, rel: `${dir}/${e.name}`, name: e.name, size: e.size, layout: layout === 'legacy-region' ? 'legacy-region' : 'entities-dir' });
    }
    progress.dimsDone++;
    emit();
  }
  progress.filesTotal = tasks.length;
  progress.phase = 'scanning';
  emit();

  // ---------- 2) 并发解析所有实体文件
  const drops: DropRecord[] = [];
  const dimRows = new Map<string, DropScanDimRow>();
  const regionRows = new Map<string, DropScanRegionRow>();
  const kindMap = new Map<string, EntityKindRow>();
  const hotChunks: ExcessChunkRow[] = [];

  let files = 0;
  let chunks = 0;
  let bytes = 0;
  let items = 0;
  let entitiesTotal = 0;
  let totalMobs = 0;
  let totalOther = 0;
  let totalFrozen = 0;
  let excessChunkCount = 0;
  let cancelled = false;

  const rowOf = (dim: string) => {
    let row = dimRows.get(dim);
    if (!row) {
      row = {
        dim,
        storageLayout: dimLayout.get(dim) ?? 'entities-dir',
        files: 0,
        chunks: 0,
        stacks: 0,
        items: 0,
        mobs: 0,
        other: 0,
        totalEntities: 0,
        bytes: 0,
      };
      dimRows.set(dim, row);
    }
    return row;
  };

  await mapLimit(tasks, concurrency, async (task) => {
    if (cancelled || opts.shouldCancel?.()) {
      cancelled = true;
      return;
    }
    progress.currentDim = task.dim;
    progress.currentFile = task.name;
    let buf: Uint8Array;
    try {
      buf = await readAux(world, task.rel);
    } catch (err) {
      if (errors.length < 50) errors.push(`${task.rel}: ${(err as Error).message}`);
      progress.filesDone++;
      emit();
      return;
    }

    let file: RegionFile;
    try {
      file = new RegionFile(buf, task.name);
    } catch (err) {
      if (errors.length < 50) errors.push(`${task.rel}: ${(err as Error).message}`);
      progress.filesDone++;
      emit();
      return;
    }

    const rc = parseRegionName(task.name) ?? { rx: 0, rz: 0 };
    files++;
    bytes += buf.length;

    const dimRow = rowOf(task.dim);
    dimRow.files++;
    dimRow.bytes += buf.length;

    const regionKey = `${task.dim}|${task.name}`;
    let regionRow = regionRows.get(regionKey);
    if (!regionRow) {
      regionRow = {
        dim: task.dim,
        region: task.name,
        relPath: task.rel,
        bytes: buf.length,
        stacks: 0,
        items: 0,
        mobs: 0,
        other: 0,
        totalEntities: 0,
        kinds: 0,
        maxChunkEntities: 0,
        excessChunks: 0,
        forceLoaded: false,
      };
      regionRows.set(regionKey, regionRow);
    }
    const regionKinds = new Set<string>();

    for (let index = 0; index < 1024; index++) {
      const loc = file.location(index);
      if (!loc.present) continue;
      let root: CompoundTag;
      try {
        const payload = file.readChunk(index);
        if (!payload) continue;
        root = parseNbtCompound(payload.data).root;
      } catch {
        continue;
      }
      chunks++;
      dimRow.chunks++;
      const cx = rc.rx * 32 + (loc.lx & 31);
      const cz = rc.rz * 32 + (loc.lz & 31);
      const isForce = forceSet.has(forceLoadedKey(task.dim, cx, cz));
      if (forceOnly && !isForce) continue;

      const list = getList(root, 'Entities') ?? getList(getCompound(root, 'Level'), 'Entities');
      if (!list || !list.value.length) continue;

      let cTotal = 0;
      let cDrops = 0;
      let cDropItems = 0;
      let cMobs = 0;
      let cOther = 0;
      let cFrozen = 0;
      let samplePos: [number, number, number] | null = null;
      const cKindCounts = new Map<string, number>();

      for (const e of list.value) {
        if (e.type !== 'compound') continue;
        const ent = e as CompoundTag;
        const id = getString(ent, 'id', '') || '(unknown)';
        const cat = classifyEntity(id);
        const pos = numList(ent, 'Pos');
        if (!samplePos && pos) samplePos = [Math.round(pos[0]), Math.round(pos[1]), Math.round(pos[2])];

        entitiesTotal++;
        cTotal++;
        dimRow.totalEntities++;
        regionRow.totalEntities++;
        if (isForce) regionRow.forceLoaded = true;

        if (cat === 'drop') {
          const itemComp = getCompound(ent, 'Item');
          const itemId = itemComp ? getString(itemComp, 'id', '') || 'minecraft:air' : 'minecraft:air';
          const cntRaw = itemComp
            ? itemComp.value.has('count')
              ? getNumber(itemComp, 'count', 1)
              : getNumber(itemComp, 'Count', 1)
            : 1;
          const count = Math.max(1, Math.floor(cntRaw));
          const ageNum = getNumber(ent, 'Age', NaN);
          const age = Number.isFinite(ageNum) ? ageNum : null;
          if (age !== null && age >= 5900) {
            totalFrozen++;
            cFrozen++;
          }
          drops.push({
            dim: task.dim,
            region: task.name,
            cx,
            cz,
            pos: pos ?? [cx * 16 + 8, 64, cz * 16 + 8],
            itemId,
            count,
            name: null,
            age,
          });
          items += count;
          cDrops++;
          cDropItems += count;
          dimRow.stacks++;
          dimRow.items += count;
          regionRow.stacks++;
          regionRow.items += count;
          regionKinds.add(itemId);
          cKindCounts.set(itemId, (cKindCounts.get(itemId) ?? 0) + 1);

          const kKey = `drop|${itemId}`;
          const k = kindMap.get(kKey);
          if (k) {
            k.count++;
            k.items += count;
          } else {
            kindMap.set(kKey, { id: itemId, category: 'drop', count: 1, items: count });
          }
        } else {
          if (cat === 'mob') {
            totalMobs++;
            cMobs++;
            dimRow.mobs++;
            regionRow.mobs++;
          } else {
            totalOther++;
            cOther++;
            dimRow.other++;
            regionRow.other++;
          }
          regionKinds.add(id);
          cKindCounts.set(id, (cKindCounts.get(id) ?? 0) + 1);
          const kKey = `${cat}|${id}`;
          const k = kindMap.get(kKey);
          if (k) {
            k.count++;
            k.items++;
          } else {
            kindMap.set(kKey, { id, category: cat, count: 1, items: 1 });
          }
        }
      }

      if (cTotal > 0) {
        if (cTotal > regionRow.maxChunkEntities) regionRow.maxChunkEntities = cTotal;
        if (cTotal >= threshold) {
          regionRow.excessChunks++;
          excessChunkCount++;
        }
        let topId = '';
        let topCount = 0;
        for (const [k, v] of cKindCounts) {
          if (v > topCount) {
            topId = k;
            topCount = v;
          }
        }
        hotChunks.push({
          dim: task.dim,
          region: task.name,
          cx,
          cz,
          total: cTotal,
          drops: cDrops,
          dropItems: cDropItems,
          mobs: cMobs,
          other: cOther,
          frozen: cFrozen,
          topId,
          topCount,
          forceLoaded: isForce,
          pos: samplePos ?? [cx * 16 + 8, 64, cz * 16 + 8],
        });
      }
    }

    regionRow.kinds = regionKinds.size;
    progress.filesDone++;
    progress.chunks = chunks;
    progress.stacks = drops.length;
    progress.items = items;
    progress.entitiesTotal = entitiesTotal;
    progress.bytes = bytes;
    emit();
  });

  const summary = summarizeDrops(drops, errors, chunks);
  hotChunks.sort((a, b) => b.total - a.total || b.dropItems - a.dropItems);
  externalChunks.sort((a, b) => b.bytes - a.bytes);

  progress.phase = 'done';
  progress.currentFile = null;
  emit();

  return {
    summary,
    entities: {
      total: entitiesTotal,
      drops: drops.length,
      dropItems: items,
      mobs: totalMobs,
      other: totalOther,
      frozen: totalFrozen,
      kinds: [...kindMap.values()].sort((a, b) => b.count - a.count || b.items - a.items),
      hotChunks: hotChunks.slice(0, 120),
      excessChunkCount,
      threshold,
      externalChunks,
    },
    dims: [...dimRows.values()].sort((a, b) => b.totalEntities - a.totalEntities || b.items - a.items || a.dim.localeCompare(b.dim)),
    regions: [...regionRows.values()]
      .filter((r) => r.totalEntities > 0 || r.stacks > 0)
      .sort((a, b) => b.excessChunks - a.excessChunks || b.totalEntities - a.totalEntities || b.bytes - a.bytes),
    files,
    chunks,
    bytes,
    skippedFiles,
    elapsedMs: Date.now() - started,
    forceLoadedOnly: forceOnly,
    errors,
  };
}
