/**
 * 本地模式：浏览器选中的文件夹 + core，直接实现 UI 需要的 API。
 *
 * 这里不经过任何 HTTP 存档接口；`/pack/*` 只是静态内容包资源。
 * 写回走 `EditSession.writeBackLocal()` → `VfsWorldStorage.write()`
 * → 浏览器 VFS（`.bak` + tmp/move 原子替换 + 回读校验）。
 */
import type { EditorApi, WriteReport } from '../api';
import { api, httpApi, setApi } from '../api';
import type { ItemStack } from '../../../core/containers/items.ts';
import { containerStats } from '../../../core/containers/scan-service.ts';
import { chunkIndex } from '../../../core/anvil/region.ts';
import { ScanService } from '../../../core/containers/scan-service.ts';
import { EditSession } from '../../../core/session.ts';
import { World } from '../../../core/world.ts';
import { buildColumnStack, buildColumnGrid, buildWorldMap } from '../../../core/columnstack.ts';
import { renderChunkArea } from '../../../core/render.ts';
import { buildTile, tileManifest } from '../../../core/tile.ts';
import { packUrl } from '../pack/pack-base';
import { entityManifest, readEntityRegion } from '../../../core/entities/manifest.ts';
import { listPlayers, readPlayer, writePlayer } from '../../../core/players/service.ts';
import { scanRegionStats } from '../../../core/region-stats.ts';
import { readAux } from '../../../core/aux-files.ts';
import { readDropsFromRegion, summarizeDrops } from '../../../core/entities/drops.ts';
import { readTeamChunks } from '../../../core/ftbchunks.ts';
import { forceLoadedSet, scanDrops } from '../../../core/entities/drops-scan.ts';
import { customNameOf, itemDataSummary, type ItemStack as CoreItem } from '../../../core/containers/items.ts';
import { tagToJ, jToTag } from '../../../core/nbt/json.ts';
import { parseSnbt, toSnbt } from '../../../core/nbt/snbt.ts';
import { FileSystemAccessVFS } from '../io/fs-access.ts';
import { VfsWorldStorage } from '../io/vfs-storage.ts';
import { LocalPack } from './pack.ts';

interface ItemView {
  slot: number;
  id: string;
  count: number;
  format: string;
  name: string;
  nameEn: string;
  customName: string | null;
  badges: string[];
  dataSnbt: string | null;
  dataTree: unknown;
}

/** 所有 MCSM 接口都只转发到服务端 bridge：本地模式也允许用 MCSM 面板，不用逐个补漏。 */
/**
 * 本地实现与 HTTP 实现的「参数个数」必须一致。
 *
 * 本地版给方法前面加了一个 `_id`（沿用 http 版带 worldId 的习惯）时，
 * 前端 `api.dropsJob(jobId)` 只传一个参数，本地版收不到 jobId →
 * 表现为「掉落物任务不存在」。这个守卫把这类错误在控制台显式打出来。
 */
function assertApiArity(impl: Record<string, unknown>): void {
  for (const key of Object.keys(httpApi)) {
    const local = impl[key];
    const remote = (httpApi as unknown as Record<string, unknown>)[key];
    if (typeof local !== 'function' || typeof remote !== 'function') continue;
    // 本地版比 http 版多收参数 = 调用方不会传，几乎一定是笔误
    if (local.length > remote.length) {
      console.warn(`[local-api] ${key} 的本地实现多收了 ${local.length - remote.length} 个参数：调用方不会传这些值`);
    }
  }
}

const MCSM_FORWARD: Record<string, unknown> = Object.fromEntries(
  Object.entries(httpApi).filter(([key]) => key.startsWith('mcsm')),
);

export class LocalEditor {
  private readonly pack = new LocalPack();
  private readonly storage: VfsWorldStorage | import('../io/remote-storage.ts').RemoteWorldStorage;
  private scan: ScanService;
  private session: EditSession;
  private job: { id: string; state: string; total: number; scanned: number; failed: number; containers: number; errors: string[] } | null = null;
  /** 全服掉落物任务（本地模式只保留最近一次） */
  private dropJob: import('../types').DropScanJob | null = null;
  /** FTB 队伍领地缓存（只读；避免左栏 / 领地弹窗 / 掉落物扫描重复拉取全部 .snbt） */
  private teamChunksPromise: Promise<import('../../../core/ftbchunks.ts').TeamChunksView> | null = null;

  /** 选中的目录句柄（存 IndexedDB 用于下次恢复） */
  rootHandle: FileSystemDirectoryHandle | null = null;
  /** 远程（MCSM 按需）模式：只读 */
  readonly remote: boolean;

  private constructor(
    private readonly world: World,
    storage: VfsWorldStorage | import('../io/remote-storage.ts').RemoteWorldStorage,
    remote = false,
  ) {
    this.remote = remote;
    this.storage = storage;
    this.scan = new ScanService(world);
    this.session = new EditSession(world, this.scan);
  }

  /** 重连（拿到新的 MCSM connectionId）：只换 id，不重建 world，当前视角/缓存都保留。 */
  rebindRemote(connectionId: string): void {
    const st = this.storage as { setConnectionId?: (id: string) => void };
    st.setConnectionId?.(connectionId);
  }

  /** 丢掉当前 region 的本地缓存（OPFS + World region 缓存），下次读取重新下载。 */
  async invalidateRegion(dim: string, regionName: string): Promise<void> {
    this.world.invalidate(dim);
    const st = this.storage as { dropCached?: (rel: string) => Promise<void> };
    if (st.dropCached) {
      const d = this.world.dims.find((x) => x.id === dim);
      if (d) {
        const regionRel = d.singleRegion ?? `${d.regionDir}/${regionName}`;
        const entityRel = `${d.entityDir}/${regionName}`;
        await st.dropCached(regionRel).catch(() => undefined);
        await st.dropCached(entityRel).catch(() => undefined);
      }
    }
  }

  static async pick(): Promise<LocalEditor> {
    const vfs = await FileSystemAccessVFS.pick();
    if (!vfs) throw new Error('没有选择目录');
    if (!(await vfs.requestWritePermission())) throw new Error('没有拿到写入权限（需要点“允许”）');
    const storage = new VfsWorldStorage(vfs);
    const world = await World.fromStorage(storage);
    const editor = new LocalEditor(world, storage);
    editor.rootHandle = vfs.handle;
    return editor;
  }

  /** 自动化测试 / OPFS 演示用：直接用已有 handle。 */
  static async fromHandle(handle: unknown, label = '浏览器文件夹'): Promise<LocalEditor> {
    const vfs = new FileSystemAccessVFS(handle as never, label);
    const storage = new VfsWorldStorage(vfs);
    const world = await World.fromStorage(storage);
    const editor = new LocalEditor(world, storage);
    editor.rootHandle = vfs.handle;
    return editor;
  }

  /** 用任意 WorldStorage 构造（远程按需存储也走这里）。 */
  static fromWorld(world: World, storage: import('../io/remote-storage.ts').RemoteWorldStorage): LocalEditor {
    return new LocalEditor(world, storage, true);
  }

  get summary() {
    return {
      worldId: this.world.meta.id,
      meta: this.world.meta,
      dims: this.world.dims,
      dirtyChunks: this.session.dirtyCount,
      canUndo: this.session.canUndo,
      canRedo: this.session.canRedo,
      revision: this.session.revision,
      scannedRegions: this.scan.scannedKeys.length,
    };
  }

  private async viewItem(i: CoreItem): Promise<ItemView> {
    await this.pack.ensureItems();
    const meta = (await this.pack.lookup([i.id]))[i.id];
    return {
      slot: i.slot,
      id: i.id,
      count: i.count,
      format: i.format,
      name: meta?.nameZh ?? i.id,
      nameEn: meta?.name ?? i.id,
      customName: i.data ? customNameOf(i) : null,
      badges: itemDataSummary(i),
      dataSnbt: i.data ? toSnbt(i.data, { pretty: true, maxArray: 64 }) : null,
      dataTree: i.data ? tagToJ(i.data) : null,
    };
  }

  private async viewDetail(key: string) {
    const detail = await this.session.detail(key);
    const items = [];
    for (const i of detail.items) items.push(await this.viewItem(i));
    return {
      record: detail.record,
      format: detail.format,
      fields: detail.fields,
      customName: detail.customName,
      snbt: detail.snbt,
      tree: tagToJ(detail.subtree),
      lockedKeys: detail.lockedKeys,
      items,
      revision: this.session.revision,
    };
  }

  private apiImpl(): EditorApi {
    const self = this;
    const unsupported = (what: string) => () => Promise.reject(new Error(`本地模式不支持：${what}`));
    const impl = {
      config: async () => ({ allowedRoots: [], dataDir: '', rootDir: '', pack: null, readOnly: false } as never),
      addRoot: async () => ({ allowedRoots: [] }),
      open: async () => self.summary,
      world: async () => self.summary,
      regions: async (_id: string, dim: string) => ({
        dim,
        regions: await self.world.listRegions(dim),
        scanned: self.scan.scannedKeys.filter((k) => k.startsWith(`${dim}|`)),
      }),
      region: async (_id: string, dim: string, regionName: string) => {
        const file = await self.world.regionFile(self.world.regionRel(dim, regionName));
        const list = await self.world.listRegions(dim);
        const info = list.find((r) => r.name === regionName);
        const cached = self.scan.cachedRegion(dim, regionName);
        const byChunk = new Map<number, number>();
        for (const c of cached?.containers ?? []) {
          const idx = chunkIndex(c.chunkX, c.chunkZ);
          byChunk.set(idx, (byChunk.get(idx) ?? 0) + 1);
        }
        return {
          dim,
          region: regionName,
          rx: info?.rx ?? null,
          rz: info?.rz ?? null,
          sizeBytes: file.size,
          occupancy: Array.from(file.occupied()),
          containerCounts: Object.fromEntries(byChunk),
          dirtyChunks: [],
          scanned: !!cached,
          scannedAt: cached?.scannedAt ?? null,
          scanDurationMs: cached?.durationMs ?? null,
          containers: cached?.containers ?? null,
          chunks:
            cached?.chunks.map((c) => ({
              index: c.index,
              cx: c.cx,
              cz: c.cz,
              status: c.status,
              dataVersion: c.dataVersion,
              be: c.blockEntities,
              ent: c.entities,
              error: c.error,
            })) ?? null,
        };
      },
      scan: async (_id: string, dim: string, regions: string[], sync = true) => {
        let chunks = 0;
        let containers = 0;
        let durationMs = 0;
        for (const region of regions) {
          const r = await self.scan.scanRegion(dim, region);
          chunks += r.chunks.length;
          containers += r.containers.length;
          durationMs += r.durationMs;
        }
        return {
          sync,
          region: regions[0] ?? '',
          scanned: true,
          chunks,
          containers,
          durationMs,
          error: null,
          stats: containerStats(self.scan.allRecords()),
        };
      },
      scanDim: async (_id: string, dim: string) => {
        if (self.remote) throw new Error('远程模式：请逐个 region 扫描（整维度扫描会下载所有 region）');
        const list = await self.world.listRegions(dim);
        const jobId = `local-${Date.now()}`;
        self.job = { id: jobId, state: 'running', total: list.length, scanned: 0, failed: 0, containers: 0, errors: [] };
        void (async () => {
          for (const r of list) {
            try {
              const res = await self.scan.scanRegion(dim, r.name);
              self.job!.containers += res.containers.length;
            } catch (err) {
              self.job!.failed++;
              if (self.job!.errors.length < 20) self.job!.errors.push(`${r.name}: ${(err as Error).message}`);
            }
            self.job!.scanned++;
            await new Promise((r) => setTimeout(r, 0));
          }
          self.job!.state = 'done';
        })();
        return { jobId, total: list.length };
      },
      job: async () => self.job,
      cancelJob: async () => {
        if (self.job) self.job.state = 'done';
        return { ok: true };
      },
      drops: async (_id: string, dim: string, region: string) => {
        const info = self.world.dims.find((d) => d.id === dim);
        if (!info) throw new Error(`维度不存在：${dim}`);
        // 1.17+ 在 entities/；1.16 及更早混在 region/ 的 Level.Entities
        const candidates = [
          info.entityDir ? `${info.entityDir}/${region}` : `entities/${region}`,
          `${info.regionDir}/${region}`,
        ];
        let buf: Uint8Array | null = null;
        let lastErr = '';
        for (const rel of candidates) {
          try {
            buf = await readAux(self.world, rel);
            break;
          } catch (err) {
            lastErr = (err as Error).message;
          }
        }
        if (!buf) throw new Error(`该维度没有 ${region}（entities/ 与 region/ 都没有）：${lastErr}`);
        const parsed = readDropsFromRegion(buf, dim, region);
        if (parsed.error) throw new Error(`解析 ${region} 失败：${parsed.error}`);
        return { dim, region, drops: parsed.drops, summary: summarizeDrops(parsed.drops, [], parsed.chunks) };
      },
      dropsScan: async (_id: string, opts: { dims?: string[]; forceLoadedOnly?: boolean; chunkThreshold?: number; concurrency?: number } = {}) => {
        const jobId = `local-drops-${Date.now().toString(36)}`;
        const job: import('../types').DropScanJob = {
          id: jobId,
          worldId: self.summary.worldId,
          state: 'running',
          progress: {
            phase: 'listing',
            dimsTotal: 0,
            dimsDone: 0,
            filesTotal: 0,
            filesDone: 0,
            chunks: 0,
            stacks: 0,
            items: 0,
            bytes: 0,
            currentDim: null,
            currentFile: null,
            elapsedMs: 0,
          },
          result: null,
          startedAt: Date.now(),
          finishedAt: null,
          errors: [],
        };
        self.dropJob = job;
        void (async () => {
          try {
            let forceSet: Set<string> | undefined;
            if (opts.forceLoadedOnly) {
              const teams = await readTeamChunks(self.world);
              forceSet = forceLoadedSet(teams.teams);
              if (forceSet.size === 0) job.errors.push('没有找到 FTB Chunks 的常加载区块，已按全部区块统计');
            }
            job.result = await scanDrops(self.world, {
              dims: opts.dims,
              forceLoadedOnly: opts.forceLoadedOnly && !!forceSet && forceSet.size > 0,
              forceLoaded: forceSet,
              chunkThreshold: opts.chunkThreshold,
              concurrency: opts.concurrency,
              onProgress: (p) => {
                job.progress = p;
              },
              shouldCancel: () => job.state !== 'running',
            });
            job.errors.push(...job.result.errors);
            job.state = job.state === 'running' ? 'done' : job.state;
          } catch (err) {
            job.state = 'error';
            job.errors.push((err as Error).message);
          } finally {
            job.finishedAt = Date.now();
          }
        })();
        return { jobId, worldId: job.worldId };
      },
      // 注意：这两个接口在前端是「只传 jobId」（不带 worldId），本地实现必须同签名，
      // 否则 jobId 收不到 → 轮询必然报「掉落物任务不存在」。
      dropsJob: async (jobId: string) => {
        const job = self.dropJob;
        if (!job || job.id !== jobId) throw new Error('掉落物任务不存在（重新扫描即可）');
        return job;
      },
      cancelDropsJob: async (jobId: string) => {
        const job = self.dropJob;
        if (job && job.id === jobId && job.state === 'running') job.state = 'cancelled';
        return { ok: true };
      },
      teamChunks: async () => {
        if (!self.teamChunksPromise) {
          self.teamChunksPromise = readTeamChunks(self.world).catch((err) => {
            self.teamChunksPromise = null;
            throw err;
          });
        }
        return self.teamChunksPromise;
      },
      containers: async (_id: string, params: { dim?: string; region?: string; q?: string; type?: string }) => {
        await self.pack.ensureItems();
        let records = self.scan.allRecords();
        if (params.dim) records = records.filter((r) => r.dim === params.dim);
        if (params.region) records = records.filter((r) => r.regionName === params.region);
        const query = (params.q ?? '').toLowerCase();
        if (params.type) records = records.filter((r) => r.type === params.type || r.label.includes(params.type!));
        if (query) {
          records = records.filter(
            (r) =>
              r.label.toLowerCase().includes(query) ||
              r.id.toLowerCase().includes(query) ||
              r.preview.some((p) => p.id.toLowerCase().includes(query) || (p.customName ?? '').toLowerCase().includes(query)) ||
              (r.customName ?? '').toLowerCase().includes(query),
          );
        }
        const names = await self.pack.lookup(records.flatMap((r) => r.preview.map((p) => p.id)));
        return {
          total: records.length,
          stats: containerStats(records),
          containers: records.map((r) => ({
            ...r,
            dirty: self.session.isChunkDirty(r.dim, r.regionName, r.index),
            preview: r.preview.map((p) => ({ ...p, name: names[p.id]?.nameZh ?? p.id })),
          })),
        };
      },
      container: async (_id: string, key: string) => self.viewDetail(key),
      setItems: async (_id: string, key: string, items: unknown[], rev?: number) => {
        const res = await self.session.setItems(key, items as ItemStack[], { expectedRev: rev });
        const detail = await self.viewDetail(key);
        return {
          revision: res.revision,
          changes: res.changes,
          items: detail.items,
          canUndo: self.session.canUndo,
          canRedo: self.session.canRedo,
          dirtyChunks: self.session.dirtyCount,
        };
      },
      setSnbt: async (_id: string, key: string, snbt: string, rev?: number) => {
        const res = await self.session.setItemsSnbt(key, snbt, { expectedRev: rev });
        const detail = await self.viewDetail(key);
        return {
          revision: res.revision,
          changes: res.changes,
          items: detail.items,
          canUndo: self.session.canUndo,
          canRedo: self.session.canRedo,
          dirtyChunks: self.session.dirtyCount,
        };
      },
      setTree: async (_id: string, key: string, tree: unknown, rev?: number) => {
        const subset = jToTag(tree);
        if (subset.type !== 'compound') throw new Error('tree 根必须是 compound');
        const res = await self.session.setContainerSubtree(key, subset, { expectedRev: rev });
        const detail = await self.viewDetail(key);
        return {
          revision: res.revision,
          changes: res.changes,
          items: detail.items,
          canUndo: self.session.canUndo,
          canRedo: self.session.canRedo,
          dirtyChunks: self.session.dirtyCount,
        };
      },
      undo: async () => {
        const res = self.session.undo();
        return { ...res, canUndo: self.session.canUndo, canRedo: self.session.canRedo, dirtyChunks: self.session.dirtyCount };
      },
      redo: async () => {
        const res = self.session.redoLast();
        return { ...res, canUndo: self.session.canUndo, canRedo: self.session.canRedo, dirtyChunks: self.session.dirtyCount };
      },
      dryRun: async () => ({ ...(await self.session.dryRun()), revision: self.session.revision }),
      writeBack: async (): Promise<WriteReport> => {
        // 远程（MCSM）模式也走同一条路：RemoteWorldStorage.write 会在实例内先
        // files/copy 出 .bak，再把改好的字节分片上传覆盖。所以「离线修改 → 上传覆盖」
        // 在远程模式下是通的，不再 throw。
        const report = await self.session.writeBackLocal();
        // 与服务端一致：写回成功后清脏、让 region 缓存失效
        self.session.markClean();
        self.world.invalidate();
        return report as unknown as WriteReport;
      },
      setBlocks: async (_id: string, dim: string, cx: number, cz: number, edits: { x: number; y: number; z: number; id: string }[], rev?: number, label?: string) => {
        const res = await self.session.setBlocks(dim, cx, cz, edits, { expectedRev: rev, label });
        return { ...res, canUndo: self.session.canUndo, canRedo: self.session.canRedo, dirtyChunks: self.session.dirtyCount };
      },
      setBlockNbt: async (_id: string, dim: string, positions: [number, number, number][], snbt: string | null, rev?: number) => {
        const res = await self.session.setBlockNbtMany(dim, positions, snbt, { expectedRev: rev });
        return { ...res, canUndo: self.session.canUndo, canRedo: self.session.canRedo, dirtyChunks: self.session.dirtyCount };
      },
      changes: async () => ({ blocks: self.session.changedBlocks() }),
      renderChunk: async (_id: string, dim: string, cx: number, cz: number, radius = 1, y0?: number, y1?: number) => {
        const yRange = y0 !== undefined && y1 !== undefined ? { min: y0, max: y1 } : undefined;
        let payload = await renderChunkArea(self.world, dim, cx, cz, radius, yRange);
        // 目标区块可能停在「生成到一半」：就近找一个有方块的（与服务端同逻辑）
        if (payload.chunks.length === 0) {
          outer: for (let ring = 1; ring <= 6; ring++) {
            for (let dz = -ring; dz <= ring; dz++) {
              for (let dx = -ring; dx <= ring; dx++) {
                if (Math.abs(dx) !== ring && Math.abs(dz) !== ring) continue;
                const ncx = cx + dx;
                const ncz = cz + dz;
                const rx = Math.floor(ncx / 32);
                const rz = Math.floor(ncz / 32);
                const index = (ncx & 31) + (ncz & 31) * 32;
                const chunk = await self.world.chunkCache.load(self.world, dim, `r.${rx}.${rz}.mca`, index, { rx, rz }).catch(() => null);
                if (chunk && chunk.sections.length) {
                  payload = await renderChunkArea(self.world, dim, ncx, ncz, radius, yRange);
                  break outer;
                }
              }
            }
          }
        }
        return payload;
      },
      regionStats: async (_id: string, dim: string, min: [number, number, number], max: [number, number, number]) =>
        scanRegionStats(self.world, dim, min, max),
      renderAssets: async (ids: string[]) => self.pack.assets(ids),
      renderAtlasUrl: () => self.pack.getAtlasUrl(),
      // 玩家数据（playerdata/）
      players: async (_id: string) => listPlayers(self.world),
      player: async (_id: string, uuid: string) => readPlayer(self.world, uuid),
      savePlayer: async (_id: string, uuid: string, payload: Record<string, unknown>) =>
        writePlayer(self.world, uuid, payload as never),
      // entities/ 覆盖
      entityManifest: async (_id: string, dim: string) => entityManifest(self.world, dim),
      entities: async (_id: string, dim: string, region: string, limit = 300) =>
        readEntityRegion(self.world, dim, region, { sampleLimit: limit }),
      // 地图 / 3D 共用瓦片（本地/浏览器 VFS 版，与服务端同一套 core 构建器）
      tileManifest: async (_id: string, dim: string) => tileManifest(self.world, dim),
      tile: async (_id: string, dim: string, name: string, onProgress?: (p: { phase: string; done: number; total: number }) => void) => {
        await self.pack.ensureBlocks().catch(() => undefined);
        return buildTile(self.world, dim, name, {
          isKnown: (id) => self.pack.hasBlockSync(id),
          editedSections: (index) => self.session.editedBlockSections(dim, name, index),
          cooperative: true,
          onProgress: onProgress ? (phase, done, total) => onProgress({ phase, done, total }) : undefined,
        });
      },
      invalidateRegion: async (dim: string, name: string) => self.invalidateRegion(dim, name),
      columns: async (_id: string, dim: string, rx: number, rz: number, step = 2) => {
        // 先加载 base + id→模组索引（几十 KB），known 判定才准确；模组 shard 仍按需
        await self.pack.ensureBlocks().catch(() => undefined);
        return buildColumnStack(self.world, dim, rx, rz, step, (id) => self.pack.hasBlockSync(id));
      },
      columnsWorld: async (_id: string, dim: string) => {
        if (self.remote) throw new Error('远程模式：只加载当前 region（整世界地图需要下载所有 region）');
        await self.pack.ensureBlocks().catch(() => undefined);
        return buildWorldMap(self.world, dim, (id) => self.pack.hasBlockSync(id));
      },
      columnsGrid: async (_id: string, dim: string, rx: number, rz: number, radius = 1, step = 2) => {
        await self.pack.ensureBlocks().catch(() => undefined);
        return buildColumnGrid(self.world, dim, rx, rz, radius, step, (id) => self.pack.hasBlockSync(id));
      },
      lookup: async (ids: string[]) => ({ items: await self.pack.lookup(ids) }),
      catalogSearch: async (q: string, limit = 80) => self.pack.search(q, limit),
      parseSnbt: async (snbt: string) => {
        const tag = parseSnbt(snbt);
        return { tree: tagToJ(tag), type: tag.type };
      },
      atlasMeta: async () => self.pack.atlasMeta(),
      fileUrl: () => '',
      exportRegion: async (_id: string, dim: string, region: string) => {
        const { buffer } = await self.session.buildRegion(dim, region);
        downloadBlob(new Blob([buffer.buffer as ArrayBuffer], { type: 'application/octet-stream' }), region);
      },
      exportZip: async () => {
        const { buffer } = await self.session.exportChangedZip();
        downloadBlob(new Blob([buffer.buffer as ArrayBuffer], { type: 'application/zip' }), 'save-editor-changes.zip');
      },
      chunk: async (_id: string, chunkKey: string) => {
        const mm = /^(-?\d+)\.(-?\d+)\.(-?\d+)\.(-?\d+)$/.exec(chunkKey);
        if (!mm) throw new Error('chunk 路径应为 rx.rz.cx.cz');
        const dim = 'minecraft:overworld';
        const index = chunkIndex(Number(mm[3]), Number(mm[4]));
        const regionName = `r.${mm[1]}.${mm[2]}.mca`;
        const loaded = await self.world.loadChunkRoot(dim, regionName, index);
        if (!loaded) throw new Error('区块不存在');
        return { dim, region: regionName, index, cx: Number(mm[3]), cz: Number(mm[4]), scheme: loaded.scheme, compressedSize: loaded.compressedSize, sectors: loaded.sectors, dirty: self.session.isChunkDirty(dim, regionName, index), topLevelKeys: [...loaded.root.value.keys()] };
      },
      regionMap: unsupported('regionMap'),
      fsRoots: unsupported('fsRoots'),
      fsList: unsupported('fsList'),
      // MCSM 走本机/云端 bridge（存档仍只在浏览器里）
      mcsmConnect: httpApi.mcsmConnect,
      mcsmInstances: httpApi.mcsmInstances,
      mcsmCommand: httpApi.mcsmCommand,
      mcsmLog: httpApi.mcsmLog,
      mcsmRegions: httpApi.mcsmRegions,
      mcsmSelect: httpApi.mcsmSelect,
      mcsmList: httpApi.mcsmList,
      mcsmFindWorld: httpApi.mcsmFindWorld,
      mcsmPull: httpApi.mcsmPull,
      mcsmBackup: httpApi.mcsmBackup,
      mcsmUpload: httpApi.mcsmUpload,
    };
    // 自动带上所有 mcsm* 接口，避免以后新增接口时又出现 “xx is not a function”
    return { ...impl, ...MCSM_FORWARD } as unknown as EditorApi;
  }

  /** 切换全局 api 到本地实现，并返回 world 摘要。 */
  activate(): LocalEditor['summary'] {
    const impl = this.apiImpl();
    assertApiArity(impl);
    setApi(impl);
    return this.summary;
  }

  get packRef(): LocalPack {
    return this.pack;
  }
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// 供调试 / 自动化使用
(window as unknown as Record<string, unknown>).__local = {
  pick: async () => {
    const editor = await LocalEditor.pick();
    editor.activate();
    return editor.summary;
  },
  fromHandle: async (handle: unknown, label?: string) => {
    const editor = await LocalEditor.fromHandle(handle, label);
    const summary = editor.activate();
    (window as unknown as Record<string, unknown>).__localEditor = editor;
    return summary;
  },
  fromOpfs: async (label = 'OPFS 世界') => {
    const root = await navigator.storage.getDirectory();
    const editor = await LocalEditor.fromHandle(root, label);
    const summary = editor.activate();
    (window as unknown as Record<string, unknown>).__localEditor = editor;
    return summary;
  },
};

export { api };
