/**
 * 编辑会话：脏 chunk、撤销/重做、dry-run、导出与安全写回（PLAN §5.2 / §5.3）。
 *
 * 设计要点：
 *  - 只在内存里改 **已解析的 chunk root**；未触碰的 chunk 字节不动；
 *  - 每次修改前后对容器 compound 做深拷贝快照，撤销/重做只需换回快照；
 *  - 写盘前一定过 dry-run，写盘后一定回读校验。
 */
import { zlibCompress } from './zlib.ts';
import { bytesEqual } from './binary.ts';

import { World } from './world.ts';
import { rewriteRegion, type ChunkWrite, type ChunkWriteReport, type CompressionScheme } from './anvil/region.ts';
import { parseNbtCompound } from './nbt/reader.ts';
import { serializeNbt } from './nbt/writer.ts';
import { cloneTag, tagEqual, type CompoundTag, type Tag } from './nbt/tags.ts';
import { parseSnbt, toSnbt, SnbtError } from './nbt/snbt.ts';
import { findContainerInChunk, type ChunkScan, type ContainerDetail, type ContainerRecord } from './containers/scan.ts';
import { ScanService, describeContainer } from './containers/scan-service.ts';
import { readItems, writeItems, type ItemFormat, type ItemStack } from './containers/items.ts';
import { PROTECTED_KEYS } from './containers/scan-service.ts';
import { ZipWriter } from './anvil/zip.ts';
import { parseBlockEntitySnbt, removeBlockEntity, upsertBlockEntity, blockEntitySnbtMap } from './anvil/block-entities.ts';
import { setBlockInChunk } from './anvil/blocks-write.ts';
import { readChunkSections } from './anvil/blocks.ts';

export class SessionError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'SessionError';
    this.status = status;
  }
}

export interface ItemChange {
  slot: number;
  from: { id: string; count: number } | null;
  to: { id: string; count: number } | null;
}

interface LoadedChunk {
  key: string;
  dim: string;
  regionName: string;
  index: number;
  cx: number;
  cz: number;
  root: CompoundTag;
  pristine: CompoundTag;
  scheme: CompressionScheme;
  touched: Set<string>;
  /** 方块级编辑次数（破坏/放置）；与 touched 一起决定 chunk 是否算脏 */
  blockEdits: number;
}

type HistoryEntry =
  | {
      type: 'container';
      chunkKey: string;
      containerKey: string;
      kind: 'block' | 'entity';
      pos: [number, number, number];
      before: CompoundTag;
      after: CompoundTag;
    }
  | {
      /** 方块编辑：整块 chunk 快照，撤销直接换回去 */
      type: 'chunk';
      chunkKey: string;
      label: string;
      before: CompoundTag;
      after: CompoundTag;
    };

export interface BlockChange {
  dim: string;
  x: number;
  y: number;
  z: number;
  beforeId: string;
  afterId: string;
  beforeNbt: string | null;
  afterNbt: string | null;
}

export interface DryRunChunk {
  dim: string;
  regionName: string;
  index: number;
  cx: number;
  cz: number;
  oldCompressed: number;
  newCompressed: number;
  oldSectors: number;
  newSectors: number;
  appended: boolean;
  containers: number;
}

export interface DryRunRegion {
  dim: string;
  regionName: string;
  relPath: string;
  oldSize: number;
  newSize: number;
  chunks: DryRunChunk[];
}

export interface DryRunContainer {
  key: string;
  label: string;
  pos: [number, number, number];
  dim: string;
  changes: ItemChange[];
}

export interface DryRunReport {
  ok: boolean;
  readOnly: boolean;
  dirtyChunks: number;
  changedChunks: number;
  regions: DryRunRegion[];
  containers: DryRunContainer[];
  totals: {
    added: number;
    removed: number;
    modified: number;
    chunkCount: number;
    regionCount: number;
    bytesBefore: number;
    bytesAfter: number;
  };
  warnings: string[];
}

export interface WriteReport {
  regions: { dim: string; regionName: string; relPath: string; bytesBefore: number; bytesAfter: number; backupRel: string | null }[];
  verified: { key: string; ok: boolean; message?: string }[];
  dryRun: DryRunReport;
}

function sectionMap(root: CompoundTag): Map<number, { palette: string[]; indices: Uint16Array }> {
  const map = new Map<number, { palette: string[]; indices: Uint16Array }>();
  for (const sec of readChunkSections(root, 0, 0).sections) {
    map.set(sec.y, { palette: sec.palette.map((p) => p.id), indices: sec.indices });
  }
  return map;
}

export class EditSession {
  readonly world: World;
  readonly scan: ScanService;
  private chunks = new Map<string, LoadedChunk>();
  private history: HistoryEntry[] = [];
  private redo: HistoryEntry[] = [];
  /** 每次修改自增；前端拿它做乐观并发控制 */
  private rev = 1;

  constructor(world: World, scan?: ScanService) {
    this.world = world;
    this.scan = scan ?? new ScanService(world);
  }

  get revision(): number {
    return this.rev;
  }

  get dirtyCount(): number {
    return [...this.chunks.values()].filter((c) => c.touched.size > 0 || c.blockEdits > 0).length;
  }

  get canUndo(): boolean {
    return this.history.length > 0;
  }
  get canRedo(): boolean {
    return this.redo.length > 0;
  }

  static chunkKey(dim: string, regionName: string, index: number): string {
    return `${dim}|${regionName}|${index}`;
  }

  isChunkDirty(dim: string, regionName: string, index: number): boolean {
    const c = this.chunks.get(EditSession.chunkKey(dim, regionName, index));
    return !!c && c.touched.size > 0;
  }

  /** The tile renderer overlays unsaved block edits on the shared on-disk chunk cache. */
  editedBlockSections(dim: string, regionName: string, index: number) {
    const chunk = this.chunks.get(EditSession.chunkKey(dim, regionName, index));
    return chunk && chunk.blockEdits > 0 ? readChunkSections(chunk.root, chunk.cx, chunk.cz).sections : undefined;
  }

  dirtyChunkKeys(): string[] {
    return [...this.chunks.values()].filter((c) => c.touched.size > 0 || c.blockEdits > 0).map((c) => c.key);
  }

  // ------------------------------------------------------------ chunk 载入

  private async loadChunk(dim: string, regionName: string, index: number): Promise<LoadedChunk> {
    const key = EditSession.chunkKey(dim, regionName, index);
    const hit = this.chunks.get(key);
    if (hit) return hit;
    const loaded = await this.world.loadChunkRoot(dim, regionName, index);
    if (!loaded) throw new SessionError(`区块不存在：${regionName}[${index}]`, 404);
    const { lx, lz } = { lx: index & 31, lz: index >> 5 };
    const m = /^r\.(-?\d+)\.(-?\d+)\.mca$/.exec(regionName);
    const rx = m ? Number(m[1]) : 0;
    const rz = m ? Number(m[2]) : 0;
    const chunk: LoadedChunk = {
      key,
      dim,
      regionName,
      index,
      cx: rx * 32 + lx,
      cz: rz * 32 + lz,
      root: loaded.root,
      // 快照用于「改回原样就不写盘」判定
      pristine: cloneTag(loaded.root),
      scheme: (loaded.scheme === 1 || loaded.scheme === 2 || loaded.scheme === 3 ? loaded.scheme : 2) as CompressionScheme,
      touched: new Set(),
      blockEdits: 0,
    };
    this.chunks.set(key, chunk);
    return chunk;
  }

  private requireRecord(key: string): ContainerRecord {
    const record = this.scan.findRecord(key);
    if (!record) throw new SessionError(`未知容器：${key}（请先扫描所在 region）`, 404);
    return record;
  }

  // ------------------------------------------------------------ 读取

  /** 容器详情：优先读内存里的脏 chunk，保证看到的永远是当前编辑态。 */
  async detail(key: string): Promise<ContainerDetail> {
    const record = this.requireRecord(key);
    const chunkKey = EditSession.chunkKey(record.dim, record.regionName, record.index);
    const loaded = this.chunks.get(chunkKey);
    return this.scan.detail(key, loaded?.root);
  }

  // ------------------------------------------------------------ 编辑

  async setItems(
    key: string,
    items: ItemStack[],
    opts: { format?: ItemFormat; expectedRev?: number } = {},
  ): Promise<{ detail: ContainerDetail; changes: ItemChange[]; revision: number }> {
    if (opts.expectedRev !== undefined && opts.expectedRev !== this.rev) {
      throw new SessionError(`编辑版本已变化（期望 rev=${opts.expectedRev}，当前 ${this.rev}），请刷新后重试`, 409);
    }
    const record = this.requireRecord(key);
    const chunk = await this.loadChunk(record.dim, record.regionName, record.index);
    const container = findContainerInChunk(chunk.root, record.kind, record.pos);
    if (!container) throw new SessionError(`chunk 里找不到容器 ${key}`, 404);

    const before = cloneTag(container);
    const detailBefore = describeContainer(container, record);
    const format: ItemFormat = opts.format ?? detailBefore.format;
    const reconciled = reconcileItems(container, items, format, record);
    this.applyItems(container, reconciled, format, record);

    const after = cloneTag(container);
    if (tagEqual(before, after)) {
      // 没有实际变化：不记历史、不算脏
      return { detail: describeContainer(container, record), changes: [], revision: this.rev };
    }

    chunk.touched.add(key);
    this.history.push({
      type: 'container',
      chunkKey: chunk.key,
      containerKey: key,
      kind: record.kind,
      pos: record.pos,
      before,
      after,
    });
    this.redo.length = 0;
    this.rev++;
    this.refreshChunkRecords(chunk);
    const changes = diffItems(detailBefore.items, readItems(container, record.dataVersion).items);
    return { detail: await this.detail(key), changes, revision: this.rev };
  }

  /**
   * 树编辑路径：用一棵受限子树替换容器内的可编辑字段。
   *
   * 只允许 `Items` 与 `CustomName`（坐标/id/DataVersion 等一律不让改，
   * 否则一次误编辑就能把区块结构写坏）。`CustomName` 缺席 = 删除该字段。
   */
  async setContainerSubtree(
    key: string,
    subset: CompoundTag,
    opts: { expectedRev?: number } = {},
  ): Promise<{ detail: ContainerDetail; changes: ItemChange[]; revision: number }> {
    if (opts.expectedRev !== undefined && opts.expectedRev !== this.rev) {
      throw new SessionError(`编辑版本已变化（期望 rev=${opts.expectedRev}，当前 ${this.rev}），请刷新后重试`, 409);
    }
    const record = this.requireRecord(key);
    const protectedKeys = PROTECTED_KEYS[record.kind];
    const itemsTag = subset.value.get('Items');
    if (itemsTag !== undefined) {
      if (itemsTag.type !== 'list') throw new SessionError('Items 必须是 List', 400);
      if (itemsTag.value.some((x) => x.type !== 'compound')) throw new SessionError('Items 元素必须是 Compound', 400);
      for (const entry of itemsTag.value as CompoundTag[]) {
        const id = entry.value.get('id');
        if (!id || id.type !== 'string') throw new SessionError('Items 元素缺少 string 类型的 id', 400);
        const legacy = entry.value.has('Slot');
        const modern = entry.value.has('slot');
        if (!legacy && !modern) throw new SessionError(`物品 ${id.value} 缺少 Slot/slot`, 400);
        const count = entry.value.get(legacy ? 'Count' : 'count');
        if (!count) throw new SessionError(`物品 ${id.value} 缺少 ${legacy ? 'Count' : 'count'}`, 400);
        if (count.type !== 'byte' && count.type !== 'int' && count.type !== 'short') {
          throw new SessionError(`物品 ${id.value} 的数量类型非法：${count.type}`, 400);
        }
      }
    }

    const chunk = await this.loadChunk(record.dim, record.regionName, record.index);
    const container = findContainerInChunk(chunk.root, record.kind, record.pos);
    if (!container) throw new SessionError(`chunk 里找不到容器 ${key}`, 404);

    const before = cloneTag(container);
    const detailBefore = describeContainer(container, record);

    // 整棵替换，但保护字段必须与原值一致（允许客户端把它们原样带回）
    for (const k of protectedKeys) {
      const before = container.value.get(k);
      const after = subset.value.get(k);
      if (after === undefined) continue; // 未提交保护字段 = 不改
      if (!before || !after || !tagEqual(before, after)) {
        throw new SessionError(`字段 ${k} 由服务端固定，不能修改`, 400);
      }
    }
    for (const k of [...container.value.keys()]) {
      if (!protectedKeys.includes(k)) container.value.delete(k);
    }
    for (const [k, v] of subset.value) {
      if (protectedKeys.includes(k)) continue;
      container.value.set(k, v);
    }

    const after = cloneTag(container);
    if (tagEqual(before, after)) {
      return { detail: describeContainer(container, record), changes: [], revision: this.rev };
    }
    chunk.touched.add(key);
    this.history.push({
      type: 'container',
      chunkKey: chunk.key,
      containerKey: key,
      kind: record.kind,
      pos: record.pos,
      before,
      after,
    });
    this.redo.length = 0;
    this.rev++;
    this.refreshChunkRecords(chunk);
    return {
      detail: await this.detail(key),
      changes: diffItems(detailBefore.items, readItems(container, record.dataVersion).items),
      revision: this.rev,
    };
  }

  /** 直接替换容器 `Items`（SNBT 编辑路径）。 */
  async setItemsSnbt(key: string, itemsSnbt: string, opts: { expectedRev?: number } = {}): Promise<{ detail: ContainerDetail; changes: ItemChange[]; revision: number }> {
    let parsed: Tag;
    try {
      parsed = parseSnbt(itemsSnbt.trim());
    } catch (err) {
      if (err instanceof SnbtError) throw new SessionError(`SNBT 解析失败：${err.message}`, 400);
      throw err;
    }
    if (parsed.type !== 'list') throw new SessionError('SNBT 必须是一个 Items 列表，例如 [{Slot:0b,id:"minecraft:diamond",Count:1b}]', 400);
    if (parsed.value.some((x) => x.type !== 'compound')) throw new SessionError('Items 列表的元素必须是 compound', 400);

    const record = this.requireRecord(key);
    const chunk = await this.loadChunk(record.dim, record.regionName, record.index);
    const container = findContainerInChunk(chunk.root, record.kind, record.pos);
    if (!container) throw new SessionError(`chunk 里找不到容器 ${key}`, 404);
    const format = readItems(container, record.dataVersion).format ?? record.format;

    const before = cloneTag(container);
    container.value.set('Items', parsed);
    const items = readItems(container, record.dataVersion).items;
    const after = cloneTag(container);
    if (tagEqual(before, after)) {
      return { detail: describeContainer(container, record), changes: [], revision: this.rev };
    }
    chunk.touched.add(key);
    this.history.push({ type: 'container', chunkKey: chunk.key, containerKey: key, kind: record.kind, pos: record.pos, before, after });
    this.redo.length = 0;
    this.rev++;
    this.refreshChunkRecords(chunk);
    return { detail: await this.detail(key), changes: diffItems(readItems(before as CompoundTag, record.dataVersion).items, items), revision: this.rev };
  }

  private applyItems(container: CompoundTag, items: ItemStack[], format: ItemFormat, record: ContainerRecord) {
    writeItems(container, items, { formatHint: format, dataVersion: record.dataVersion });
  }

  /** 编辑后刷新该 chunk 的容器索引（列表里的件数/预览要跟着变）。 */
  private refreshChunkRecords(chunk: LoadedChunk) {
    const scan: ChunkScan = this.scan.scanChunkInMemory(chunk.root, {
      dim: chunk.dim,
      regionName: chunk.regionName,
      chunkX: chunk.cx,
      chunkZ: chunk.cz,
      index: chunk.index,
    });
    this.scan.replaceChunk(chunk.dim, chunk.regionName, scan);
  }

  // ------------------------------------------------------------ 方块编辑

  /**
   * 批量放置/破坏方块（一次点击 = 一批 edits，只记一条撤销）。
   * 破坏方块时会顺手删掉该坐标的 block entity。
   */
  async setBlocks(
    dim: string,
    cx: number,
    cz: number,
    edits: { x: number; y: number; z: number; id: string; props?: Record<string, string> }[],
    opts: { expectedRev?: number; label?: string } = {},
  ): Promise<{ changed: number; revision: number; dirty: number }> {
    if (opts.expectedRev !== undefined && opts.expectedRev !== this.rev) {
      throw new SessionError(`编辑版本已变化（期望 rev=${opts.expectedRev}，当前 ${this.rev}），请刷新后重试`, 409);
    }
    if (edits.length === 0) throw new SessionError('没有方块改动', 400);
    if (edits.length > 4096) throw new SessionError('一次最多修改 4096 个方块', 400);

    const rx = Math.floor(cx / 32);
    const rz = Math.floor(cz / 32);
    const regionName = `r.${rx}.${rz}.mca`;
    const index = (cx & 31) + (cz & 31) * 32;
    const chunk = await this.loadChunk(dim, regionName, index);

    const before = cloneTag(chunk.root);
    let changed = 0;
    for (const e of edits) {
      if (!Number.isFinite(e.x) || !Number.isFinite(e.y) || !Number.isFinite(e.z)) continue;
      if (!e.id || typeof e.id !== 'string') continue;
      if (setBlockInChunk(chunk.root, Math.trunc(e.x), Math.trunc(e.y), Math.trunc(e.z), e.id, e.props)) changed++;
    }
    if (changed === 0) {
      return { changed: 0, revision: this.rev, dirty: this.dirtyCount };
    }
    chunk.blockEdits += changed;
    this.history.push({
      type: 'chunk',
      chunkKey: chunk.key,
      label: opts.label ?? `修改 ${changed} 个方块`,
      before,
      after: cloneTag(chunk.root),
    });
    this.redo.length = 0;
    this.rev++;
    this.refreshChunkRecords(chunk);
    return { changed, revision: this.rev, dirty: this.dirtyCount };
  }

  /** 单点版：设置/删除某个方块的方块实体 NBT。 */
  async setBlockNbt(
    dim: string,
    x: number,
    y: number,
    z: number,
    snbt: string | null,
    opts: { expectedRev?: number } = {},
  ): Promise<{ changed: number; revision: number; dirty: number; snbt: string | null }> {
    const res = await this.setBlockNbtMany(dim, [[x, y, z]], snbt, opts);
    return { ...res, snbt: snbt ?? null };
  }

  /**
   * 批量设置/删除方块实体 NBT（block_entities）。
   * 同一批里同一区块只压一次 history；snbt 为 null 表示删除。
   */
  async setBlockNbtMany(
    dim: string,
    positions: [number, number, number][],
    snbt: string | null,
    opts: { expectedRev?: number; label?: string } = {},
  ): Promise<{ changed: number; revision: number; dirty: number }> {
    if (opts.expectedRev !== undefined && opts.expectedRev !== this.rev) {
      throw new SessionError(`编辑版本已变化（期望 rev=${opts.expectedRev}，当前 ${this.rev}），请刷新后重试`, 409);
    }
    if (!positions.length) throw new SessionError('没有方块坐标', 400);
    if (positions.length > 20000) throw new SessionError('一次最多修改 20000 个方块', 400);
    const entity = snbt && snbt.trim() ? parseBlockEntitySnbt(snbt) : null;
    // 按 chunk 分组
    const byChunk = new Map<string, { rx: number; rz: number; index: number; positions: [number, number, number][] }>();
    for (const p of positions) {
      const [x, y, z] = p;
      if (![x, y, z].every((v) => Number.isFinite(v))) continue;
      const cx = Math.floor(x / 16);
      const cz = Math.floor(z / 16);
      const rx = Math.floor(cx / 32);
      const rz = Math.floor(cz / 32);
      const index = (cx & 31) + (cz & 31) * 32;
      const key = `${rx},${rz},${index}`;
      const bucket = byChunk.get(key) ?? { rx, rz, index, positions: [] };
      bucket.positions.push([Math.trunc(x), Math.trunc(y), Math.trunc(z)]);
      byChunk.set(key, bucket);
    }
    let changedTotal = 0;
    for (const bucket of byChunk.values()) {
      const regionName = `r.${bucket.rx}.${bucket.rz}.mca`;
      const chunk = await this.loadChunk(dim, regionName, bucket.index);
      const before = cloneTag(chunk.root);
      let changed = 0;
      for (const [x, y, z] of bucket.positions) {
        if (entity) {
          const copy = cloneTag(entity) as CompoundTag;
          const blockId = this.blockIdAt(chunk.root, x, y, z);
          const id = typeof copy.value.get('id')?.value === 'string' ? String(copy.value.get('id')!.value) : blockId;
          if (!id) continue;
          if (upsertBlockEntity(chunk.root, x, y, z, id, copy)) changed++;
        } else if (removeBlockEntity(chunk.root, x, y, z)) {
          changed++;
        }
      }
      if (!changed) continue;
      chunk.blockEdits += changed;
      changedTotal += changed;
      this.history.push({
        type: 'chunk',
        chunkKey: chunk.key,
        label: opts.label ?? (snbt ? `写入 ${changed} 个方块 NBT` : `删除 ${changed} 个方块 NBT`),
        before,
        after: cloneTag(chunk.root),
      });
      this.refreshChunkRecords(chunk);
    }
    if (changedTotal) {
      this.redo.length = 0;
      this.rev++;
    }
    return { changed: changedTotal, revision: this.rev, dirty: this.dirtyCount };
  }

  /** 当前会话里相对原始存档的方块差异（含 NBT），用于右栏「已修改」。 */
  changedBlocks(limit = 5000): BlockChange[] {
    const out: BlockChange[] = [];
    for (const chunk of this.chunks.values()) {
      if (chunk.blockEdits <= 0) continue;
      if (out.length >= limit) break;
      const beforeSections = sectionMap(chunk.pristine);
      const afterSections = sectionMap(chunk.root);
      const beforeNbt = blockEntitySnbtMap(chunk.pristine);
      const afterNbt = blockEntitySnbtMap(chunk.root);
      const ys = new Set<number>([...beforeSections.keys(), ...afterSections.keys()]);
      const baseX = chunk.cx * 16;
      const baseZ = chunk.cz * 16;
      for (const sy of [...ys].sort((a, b) => a - b)) {
        if (out.length >= limit) break;
        const b = beforeSections.get(sy);
        const a = afterSections.get(sy);
        for (let i = 0; i < 4096; i++) {
          const bid = b ? b.palette[b.indices[i]] ?? 'minecraft:air' : 'minecraft:air';
          const aid = a ? a.palette[a.indices[i]] ?? 'minecraft:air' : 'minecraft:air';
          if (bid === aid) continue;
          const lx = i & 15;
          const lz = (i >> 4) & 15;
          const ly = i >> 8;
          const wx = baseX + lx;
          const wy = sy * 16 + ly;
          const wz = baseZ + lz;
          const key = `${wx},${wy},${wz}`;
          // 方块变了：NBT 取当前值，明确标出来
          out.push({
            dim: chunk.dim,
            x: wx,
            y: wy,
            z: wz,
            beforeId: bid,
            afterId: aid,
            beforeNbt: beforeNbt.get(key) ?? null,
            afterNbt: afterNbt.get(key) ?? null,
          });
          if (out.length >= limit) break;
        }
      }
      // 纯 NBT 改动（方块 id 没变）
      const seen = new Set(out.filter((c) => c.dim === chunk.dim).map((c) => `${c.x},${c.y},${c.z}`));
      for (const [key, after] of afterNbt) {
        if (seen.has(key)) continue;
        const before = beforeNbt.get(key) ?? null;
        if (before === after) continue;
        const [sx, sy, sz] = key.split(',').map(Number);
        out.push({ dim: chunk.dim, x: sx, y: sy, z: sz, beforeId: '', afterId: '', beforeNbt: before, afterNbt: after });
        if (out.length >= limit) break;
      }
      for (const [key, before] of beforeNbt) {
        if (seen.has(key) || afterNbt.has(key)) continue;
        const [sx, sy, sz] = key.split(',').map(Number);
        out.push({ dim: chunk.dim, x: sx, y: sy, z: sz, beforeId: '', afterId: '', beforeNbt: before, afterNbt: null });
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  /** 读某坐标的方块 id（用于给方块实体补 id）。 */
  private blockIdAt(root: CompoundTag, x: number, y: number, z: number): string | null {
    const sy = y >> 4;
    const sections = readChunkSections(root, x >> 4, z >> 4).sections;
    const sec = sections.find((s) => s.y === sy);
    if (!sec) return null;
    const i = (x & 15) + ((z & 15) << 4) + ((y & 15) << 8);
    return sec.palette[sec.indices[i]]?.id ?? null;
  }

  // ------------------------------------------------------------ 撤销 / 重做

  undo(): { revision: number; containerKey: string; label?: string } {
    const entry = this.history.pop();
    if (!entry) throw new SessionError('没有可撤销的操作', 400);
    this.applyHistory(entry, entry.before);
    this.redo.push(entry);
    this.rev++;
    return {
      revision: this.rev,
      containerKey: entry.type === 'container' ? entry.containerKey : '',
      label: entry.type === 'chunk' ? entry.label : undefined,
    };
  }

  redoLast(): { revision: number; containerKey: string; label?: string } {
    const entry = this.redo.pop();
    if (!entry) throw new SessionError('没有可重做的操作', 400);
    this.applyHistory(entry, entry.after);
    this.history.push(entry);
    this.rev++;
    return {
      revision: this.rev,
      containerKey: entry.type === 'container' ? entry.containerKey : '',
      label: entry.type === 'chunk' ? entry.label : undefined,
    };
  }

  private applyHistory(entry: HistoryEntry, target: CompoundTag) {
    if (entry.type === 'chunk') {
      const chunk = this.chunks.get(entry.chunkKey);
      if (!chunk) throw new SessionError('对应 chunk 已不在会话中，无法回滚', 409);
      chunk.root = cloneTag(target);
      // 撤销/重做回到与载入时一致时，清掉脏标记，避免「撤销了还是脏」
      if (tagEqual(chunk.root, chunk.pristine)) {
        chunk.blockEdits = 0;
        chunk.touched.clear();
      } else {
        chunk.blockEdits++;
      }
      this.refreshChunkRecords(chunk);
      return;
    }
    this.swap(entry, target);
  }

  private swap(entry: Extract<HistoryEntry, { type: 'container' }>, target: CompoundTag) {
    const chunk = this.chunks.get(entry.chunkKey);
    if (!chunk) throw new SessionError('对应 chunk 已不在会话中，无法回滚', 409);
    replaceContainer(chunk.root, entry.kind, entry.pos, cloneTag(target));
    const key = entry.containerKey;
    // 判断是否与原始一致
    const current = findContainerInChunk(chunk.root, entry.kind, entry.pos)!;
    const original = findContainerInChunk(chunk.pristine, entry.kind, entry.pos);
    if (original && tagEqual(current, original)) chunk.touched.delete(key);
    else chunk.touched.add(key);
    this.refreshChunkRecords(chunk);
  }

  // ------------------------------------------------------------ dry-run

  async dryRun(): Promise<DryRunReport> {
    const warnings: string[] = [];
    const regions = new Map<string, { dim: string; regionName: string; relPath: string; chunks: { chunk: LoadedChunk; payload: Uint8Array }[] }>();
    const containers: DryRunContainer[] = [];
    let changedChunks = 0;
    let added = 0;
    let removed = 0;
    let modified = 0;

    for (const chunk of this.chunks.values()) {
      if (chunk.touched.size === 0 && chunk.blockEdits === 0) continue;
      const serialized = serializeNbt('', chunk.root);
      const pristineBytes = serializeNbt('', chunk.pristine);
      if (bytesEqual(serialized, pristineBytes)) {
        // 改回原样：不算真正修改
        continue;
      }
      changedChunks++;
      const payload = zlibCompress(serialized, 6);
      const key = `${chunk.dim}|${chunk.regionName}`;
      let bucket = regions.get(key);
      if (!bucket) {
        const relPath = this.world.regionRel(chunk.dim, chunk.regionName);
        bucket = { dim: chunk.dim, regionName: chunk.regionName, relPath, chunks: [] };
        regions.set(key, bucket);
      }
      bucket.chunks.push({ chunk, payload });

      for (const containerKey of chunk.touched) {
        const record = this.scan.findRecord(containerKey);
        const current = findContainerInChunk(chunk.root, record?.kind ?? 'block', record?.pos ?? [0, 0, 0]);
        const original = findContainerInChunk(chunk.pristine, record?.kind ?? 'block', record?.pos ?? [0, 0, 0]);
        if (!current || !original) continue;
        const changes = diffItems(
          readItems(original, record?.dataVersion).items,
          readItems(current, record?.dataVersion).items,
        );
        if (changes.length === 0) continue;
        for (const c of changes) {
          if (!c.from && c.to) added++;
          else if (c.from && !c.to) removed++;
          else modified++;
        }
        containers.push({
          key: containerKey,
          label: record?.label ?? '容器',
          pos: record?.pos ?? [0, 0, 0],
          dim: chunk.dim,
          changes,
        });
      }
    }

    const reportRegions: DryRunRegion[] = [];
    let bytesBefore = 0;
    let bytesAfter = 0;
    try {
      for (const bucket of regions.values()) {
        const orig = await this.world.readRel(bucket.relPath);
        const writes: ChunkWrite[] = bucket.chunks.map(({ chunk, payload }) => ({
          index: chunk.index,
          payload,
          scheme: chunk.scheme,
        }));
        const { buffer, reports } = rewriteRegion(new Uint8Array(orig), writes);
        bytesBefore += orig.length;
        bytesAfter += buffer.length;
        const byIndex = new Map(reports.map((r) => [r.index, r]));
        reportRegions.push({
          dim: bucket.dim,
          regionName: bucket.regionName,
          relPath: bucket.relPath,
          oldSize: orig.length,
          newSize: buffer.length,
          chunks: bucket.chunks.map(({ chunk, payload }) => {
            const rep = byIndex.get(chunk.index);
            return {
              dim: chunk.dim,
              regionName: chunk.regionName,
              index: chunk.index,
              cx: chunk.cx,
              cz: chunk.cz,
              oldCompressed: rep?.oldCompressed ?? 0,
              newCompressed: payload.length,
              oldSectors: rep?.oldSectors ?? 0,
              newSectors: rep?.newSectors ?? 0,
              appended: rep?.appended ?? false,
              containers: chunk.touched.size,
            };
          }),
        });
        for (const rep of reports) {
          if (rep.appended) warnings.push(`${bucket.regionName}: chunk[${rep.index}] 需要追加扇区（${rep.oldSectors} → ${rep.newSectors}）`);
        }
      }
    } catch (err) {
      warnings.push(`计算新 region 大小时失败：${(err as Error).message}`);
    }

    if (!this.world.canWrite) warnings.push('当前来源为只读（zip），只能导出，不能直接写回');
    if (changedChunks === 0) warnings.push('没有实际改动');

    return {
      ok: true,
      readOnly: !this.world.canWrite,
      dirtyChunks: this.dirtyCount,
      changedChunks,
      regions: reportRegions,
      containers,
      totals: {
        added,
        removed,
        modified,
        chunkCount: changedChunks,
        regionCount: reportRegions.length,
        bytesBefore,
        bytesAfter,
      },
      warnings,
    };
  }

  // ------------------------------------------------------------ 导出

  /** 生成某个 region 的新字节（含所有脏 chunk）。 */
  async buildRegion(dim: string, regionName: string): Promise<{ buffer: Uint8Array; reports: ChunkWriteReport[] }> {
    const relPath = this.world.regionRel(dim, regionName);
    const orig = await this.world.readRel(relPath);
    const writes: ChunkWrite[] = [];
    for (const chunk of this.chunks.values()) {
      if (chunk.dim !== dim || chunk.regionName !== regionName) continue;
      if (chunk.touched.size === 0 && chunk.blockEdits === 0) continue;
      const serialized = serializeNbt('', chunk.root);
      if (bytesEqual(serialized, serializeNbt('', chunk.pristine))) continue;
      writes.push({ index: chunk.index, payload: zlibCompress(serialized, 6), scheme: chunk.scheme });
    }
    if (writes.length === 0) throw new SessionError('该 region 没有修改', 400);
    return rewriteRegion(new Uint8Array(orig), writes);
  }

  /** 导出「修改过的 region」压缩包（本地目录来源的常规导出方式）。 */
  async exportChangedZip(): Promise<{ buffer: Uint8Array; files: { dim: string; regionName: string; relPath: string }[] }> {
    const buckets = new Map<string, { dim: string; regionName: string; relPath: string }>();
    for (const chunk of this.chunks.values()) {
      if (chunk.touched.size === 0 && chunk.blockEdits === 0) continue;
      const k = `${chunk.dim}|${chunk.regionName}`;
      if (!buckets.has(k)) {
        buckets.set(k, { dim: chunk.dim, regionName: chunk.regionName, relPath: this.world.regionRel(chunk.dim, chunk.regionName) });
      }
    }
    if (buckets.size === 0) throw new SessionError('没有修改，无法导出', 400);
    const zip = new ZipWriter();
    const files: { dim: string; regionName: string; relPath: string }[] = [];
    for (const bucket of buckets.values()) {
      const { buffer } = await this.buildRegion(bucket.dim, bucket.regionName);
      // 目录结构保留维度路径：DIM-1/region/... / dimensions/ns/name/region/...
      zip.add(bucket.relPath, buffer);
      files.push(bucket);
    }
    return { buffer: zip.finish(), files };
  }

  // ------------------------------------------------------------ 写回

  /**
   * 本地写回：每个 region 先备份 `.bak`（只在不存在时创建），再原子替换，最后回读校验。
   */
  async writeBackLocal(opts: { backup?: boolean; verify?: boolean } = {}): Promise<WriteReport> {
    const backup = opts.backup ?? true;
    const verify = opts.verify ?? true;
    if (!this.world.canWrite) throw new SessionError('当前来源为只读（zip），请使用导出', 409);

    const report = await this.dryRun();
    if (report.changedChunks === 0) throw new SessionError('没有实际修改，未写盘', 400);

    const written: WriteReport['regions'] = [];
    const verified: WriteReport['verified'] = [];

    // 记录每个容器的期望 Items（写后回读比对用）
    const expected = new Map<string, string>();
    for (const chunk of this.chunks.values()) {
      for (const key of chunk.touched) {
        const record = this.scan.findRecord(key);
        if (!record) continue;
        const container = findContainerInChunk(chunk.root, record.kind, record.pos);
        if (!container) continue;
        expected.set(key, toSnbt(container.value.get('Items')!));
      }
    }

    for (const region of report.regions) {
      const { buffer } = await this.buildRegion(region.dim, region.regionName);
      const orig = await this.world.readRel(region.relPath);
      let backupRel: string | null = null;
      if (backup) {
        const rel = `${region.relPath}.bak`;
        if (!(await this.world.existsRel(rel))) {
          await this.world.writeRel(rel, orig);
          backupRel = rel;
        } else {
          backupRel = rel;
        }
      }
      await this.world.writeRel(region.relPath, buffer);
      written.push({
        dim: region.dim,
        regionName: region.regionName,
        relPath: region.relPath,
        bytesBefore: orig.length,
        bytesAfter: buffer.length,
        backupRel,
      });
    }

    // 回读校验：绕过缓存，直接读盘上的新文件
    if (verify) {
      this.world.invalidate();
      for (const region of report.regions) {
        const file = await this.world.regionFile(region.relPath);
        for (const chunkReport of region.chunks) {
          let actualRoot: CompoundTag;
          try {
            const payload = file.readChunk(chunkReport.index);
            if (!payload) throw new Error('写后回读为空');
            actualRoot = parseNbtCompound(payload.data).root;
          } catch (err) {
            for (const key of this.expectedKeysFor(region.dim, region.regionName, chunkReport.index, expected)) {
              verified.push({ key, ok: false, message: `回读失败：${(err as Error).message}` });
            }
            continue;
          }
          for (const key of this.expectedKeysFor(region.dim, region.regionName, chunkReport.index, expected)) {
            const record = this.scan.findRecord(key)!;
            const container = findContainerInChunk(actualRoot, record.kind, record.pos);
            if (!container) {
              verified.push({ key, ok: false, message: '回读时找不到容器' });
              continue;
            }
            const actual = toSnbt(container.value.get('Items')!);
            const want = expected.get(key)!;
            verified.push({ key, ok: actual === want, message: actual === want ? undefined : 'Items 与预期不一致' });
          }
        }
      }
    }

    return { regions: written, verified, dryRun: report };
  }

  private expectedKeysFor(dim: string, regionName: string, index: number, expected: Map<string, string>): string[] {
    const chunk = this.chunks.get(EditSession.chunkKey(dim, regionName, index));
    if (!chunk) return [];
    return [...chunk.touched].filter((k) => expected.has(k));
  }

  /** 写回成功后清空脏状态（历史保留，仍可撤销查看）。 */
  markClean() {
    for (const [key, chunk] of this.chunks) {
      chunk.pristine = cloneTag(chunk.root);
      chunk.touched.clear();
      this.chunks.delete(key);
    }
    this.history.length = 0;
    this.redo.length = 0;
    this.rev++;
  }
}

// ---------------------------------------------------------------- 工具

/**
 * 把「来自 HTTP 的裸物品」与容器里已有的原始 compound 对齐。
 *
 * 前端的 item 只带 slot/id/count；如果不对齐 raw，就会用最小 compound 重建 item，
 * 把 tag（附魔、药水、模组数据）**悄悄丢掉**——这是存档编辑器最危险的 bug 之一。
 */
function reconcileItems(
  container: CompoundTag,
  incoming: ItemStack[],
  format: ItemFormat,
  record: ContainerRecord,
): ItemStack[] {
  const existing = readItems(container, record.dataVersion).items;
  const bySlot = new Map(existing.map((i) => [i.slot, i]));
  return incoming.map((item) => {
    if (item.raw) return item;
    const prev = bySlot.get(item.slot);
    if (prev && prev.id === item.id) {
      return {
        ...item,
        raw: prev.raw,
        data: item.dataProvided ? item.data : (item.data ?? prev.data),
        format: prev.format,
      };
    }
    return { ...item, format };
  });
}

function diffItems(before: ItemStack[], after: ItemStack[]): ItemChange[] {
  const b = new Map(before.map((i) => [i.slot, i]));
  const a = new Map(after.map((i) => [i.slot, i]));
  const slots = new Set([...b.keys(), ...a.keys()]);
  const out: ItemChange[] = [];
  for (const slot of [...slots].sort((x, y) => x - y)) {
    const x = b.get(slot);
    const y = a.get(slot);
    if (x && y && x.id === y.id && x.count === y.count) continue;
    out.push({
      slot,
      from: x ? { id: x.id, count: x.count } : null,
      to: y ? { id: y.id, count: y.count } : null,
    });
  }
  return out;
}

function replaceContainer(root: CompoundTag, kind: 'block' | 'entity', pos: [number, number, number], next: CompoundTag) {
  const level = root.value.get('Level');
  const container = ((root.value.get(kind === 'block' ? 'block_entities' : 'entities') ??
    (level && level.type === 'compound' ? (level as CompoundTag).value.get(kind === 'block' ? 'TileEntities' : 'Entities') : undefined)) as
    | { type: 'list'; value: Tag[] }
    | undefined);
  if (!container || container.type !== 'list') throw new SessionError('chunk 缺少容器列表', 500);
  for (let i = 0; i < container.value.length; i++) {
    const entry = container.value[i];
    if (entry.type !== 'compound') continue;
    const c = entry as CompoundTag;
    const p: [number, number, number] | null =
      kind === 'block'
        ? c.value.has('x')
          ? [num(c, 'x'), num(c, 'y'), num(c, 'z')]
          : null
        : posOf(c);
    if (!p) continue;
    if (p[0] === pos[0] && p[1] === pos[1] && p[2] === pos[2]) {
      container.value[i] = next;
      return;
    }
  }
  throw new SessionError('替换容器失败：chunk 里找不到该坐标', 500);
}

function num(c: CompoundTag, key: string): number {
  const v = c.value.get(key);
  return v && (v.type === 'int' || v.type === 'byte' || v.type === 'short') ? v.value : 0;
}

function posOf(c: CompoundTag): [number, number, number] | null {
  const v = c.value.get('Pos');
  if (!v || v.type !== 'list' || v.value.length < 3) return null;
  const nums = v.value.map((x) => (x.type === 'double' || x.type === 'float' ? x.value : NaN));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return [Math.floor(nums[0]), Math.floor(nums[1]), Math.floor(nums[2])];
}

