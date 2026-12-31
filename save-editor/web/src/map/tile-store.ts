/** Shared per-world/dimension MCA download and top-surface raster cache. */
import { api, isLocalApi } from '../api';
import type { TilePayload } from '../../../core/tile.ts';
import type { MeshAssets } from '../three/mesher';
import { detailPage, TILE_DETAIL_BLOCKS, type TileRenderResult, type TileRenderTask, type TileSurface } from './tile-raster';
import { closeRenderResult, TileRenderer } from './tile-renderer';

export { TILE_DETAIL_BLOCKS } from './tile-raster';
export type TileStatus = 'idle' | 'queued' | 'downloading' | 'parsing' | 'baking' | 'ready' | 'error';

export interface TileManifest {
  name: string;
  rx: number;
  rz: number;
  bytes: number;
  mtimeMs: number | null;
}

export interface TileEntry extends TileManifest {
  status: TileStatus;
  /** Overall 0..1; an unknown download stays at zero until the API returns. */
  progress: number;
  /** One texel per block for map-scale rendering. */
  full?: ImageBitmap;
  /** 64² preview stays loaded even after the full image has been evicted. */
  thumb?: ImageBitmap;
  error?: string;
  loadedAt?: number;
}

export interface TileStoreStats {
  total: number;
  ready: number;
  loading: number;
  failed: number;
  active: { name: string; status: TileStatus; progress: number }[];
}

type Listener = () => void;
type LoadJob = { tile: TileEntry; priority: number };
type RasterJob = {
  priority: number;
  run: () => Promise<TileRenderResult>;
  resolve: (result: TileRenderResult) => void;
  reject: (reason: unknown) => void;
};
type Refinement = {
  tile: TileEntry;
  revision: number;
  priority: number;
  sequence: number;
  page?: readonly [number, number];
};

const MAX_FULL_TILES = 48;
const MAX_DETAIL_PAGES = 128;
const MAX_PENDING_REFINEMENTS = 128;

export class TileStore {
  readonly worldId: string;
  readonly dim: string;
  readonly remote: boolean;
  readonly tiles = new Map<string, TileEntry>();
  private readonly queue = new Map<string, LoadJob>();
  private readonly loading = new Map<string, Promise<void>>();
  private readonly revisions = new Map<string, number>();
  private readonly reloading = new Map<string, Promise<void>>();
  private readonly concurrency: number;
  private readonly listeners = new Set<Listener>();
  private readonly surfaces = new Map<string, TileSurface>();
  private readonly assetsCache = new Map<string, Promise<MeshAssets | null>>();
  private readonly renderer = new TileRenderer();
  private readonly rasterQueue: RasterJob[] = [];
  private readonly refinements = new Map<string, Refinement>();
  private readonly unusableRefinements = new Set<string>();
  private readonly fullLRU = new Set<string>();
  private readonly detailLRU = new Map<string, ImageBitmap>();
  private activeRefinement?: string;
  private sequence = 0;
  private rasterRunning = false;
  private rasterScheduled = false;
  private disposed = false;

  constructor(opts: { worldId: string; dim: string; remote: boolean; manifest: TileManifest[]; concurrency?: number }) {
    this.worldId = opts.worldId;
    this.dim = opts.dim;
    this.remote = opts.remote;
    this.concurrency = Math.max(1, opts.concurrency ?? (opts.remote ? 2 : 4));
    this.addManifest(opts.manifest);
  }

  addManifest(manifest: TileManifest[]): void {
    for (const m of manifest) {
      if (!this.tiles.has(m.name)) this.tiles.set(m.name, { ...m, status: 'idle', progress: 0 });
    }
  }

  get manifest(): TileEntry[] {
    return [...this.tiles.values()];
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    if (!this.disposed) for (const fn of this.listeners) fn();
  }

  stats(): TileStoreStats {
    let ready = 0;
    let failed = 0;
    const active: TileStoreStats['active'] = [];
    for (const t of this.tiles.values()) {
      if (t.status === 'ready') ready++;
      else if (t.status === 'error') failed++;
      else if (t.status !== 'idle') active.push({ name: t.name, status: t.status, progress: t.progress });
    }
    return { total: this.tiles.size, ready, loading: active.length, failed, active };
  }

  get(name: string): TileEntry | undefined {
    return this.tiles.get(name);
  }

  /** Request MCA data. Raising the priority of a queued MCA really reorders the queue. */
  ensure(name: string, priority = 0): void {
    const tile = this.tiles.get(name);
    if (!tile || this.disposed) return;
    const queued = this.queue.get(name);
    if (queued) {
      queued.priority = Math.max(priority, queued.priority);
      return;
    }
    if (tile.status !== 'idle' || this.reloading.has(name)) return;
    this.enqueue(tile, priority);
  }

  private enqueue(tile: TileEntry, priority: number): void {
    tile.status = 'queued';
    tile.progress = 0;
    this.queue.set(tile.name, { tile, priority });
    this.emit();
    this.pump();
  }

  /** Rebuild from fresh MCA data, or from current session edits if invalidate=false. */
  async reload(name: string, invalidate = true): Promise<void> {
    const tile = this.tiles.get(name);
    if (!tile || this.disposed) return;
    const existing = this.reloading.get(name);
    if (existing) return existing;
    this.revisions.set(name, this.revision(name) + 1);
    this.queue.delete(name);
    tile.error = undefined;
    tile.status = 'queued';
    tile.progress = 0;
    const reloading = (async () => {
      // Let the old reader finish before invalidating World caches. Its result is stale.
      await this.loading.get(name);
      if (invalidate && !this.disposed) {
        // The browser LocalEditor method has no world-ID argument, unlike the HTTP API.
        if (isLocalApi()) {
          const resetLocal = api.invalidateRegion as unknown as (dim: string, name: string) => Promise<unknown>;
          await resetLocal(this.dim, name).catch(() => undefined);
        } else {
          await api.invalidateRegion(this.worldId, this.dim, name).catch(() => undefined);
        }
      }
      this.reloading.delete(name);
      if (!this.disposed) this.enqueue(tile, 1000);
    })();
    this.reloading.set(name, reloading);
    this.emit();
    return reloading;
  }

  /** Restore evicted base detail from the compact surface, without touching the MCA. */
  ensureFull(name: string, priority = 0): void {
    const tile = this.tiles.get(name);
    if (!tile || this.disposed) return;
    if (tile.full) {
      this.fullLRU.delete(name);
      this.fullLRU.add(name);
    } else if (tile.status === 'ready' && this.surfaces.has(name)) {
      this.refine(name, { tile, priority, revision: this.revision(name), sequence: ++this.sequence });
    }
  }

  /** Get a cached 32×32 block page at 16 texels/block (region-local page indices). */
  getDetail(name: string, px: number, pz: number): ImageBitmap | undefined {
    const key = this.detailKey(name, px, pz);
    const bitmap = this.detailLRU.get(key);
    if (bitmap) {
      this.detailLRU.delete(key);
      this.detailLRU.set(key, bitmap);
    }
    return bitmap;
  }

  /** Queue a viewport-visible detail page, preserving thumb/full as immediate fallback. */
  ensureDetail(name: string, px: number, pz: number, priority = 0): void {
    const tile = this.tiles.get(name);
    const surface = this.surfaces.get(name);
    if (!tile || tile.status !== 'ready' || !surface || this.disposed) return;
    if (!Number.isInteger(px) || !Number.isInteger(pz) || px < 0 || pz < 0 || px * TILE_DETAIL_BLOCKS >= surface.size || pz * TILE_DETAIL_BLOCKS >= surface.size) return;
    const key = this.detailKey(name, px, pz);
    if (this.detailLRU.has(key)) return;
    this.refine(key, { tile, priority, revision: this.revision(name), sequence: ++this.sequence, page: [px, pz] });
  }

  private detailKey(name: string, px: number, pz: number): string {
    return `${name}:${px}:${pz}`;
  }

  private revision(name: string): number {
    return this.revisions.get(name) ?? 0;
  }

  private current(tile: TileEntry, revision: number): boolean {
    return !this.disposed && this.revision(tile.name) === revision;
  }

  private pump(): void {
    if (this.disposed) return;
    while (this.loading.size < this.concurrency && this.queue.size) {
      let next: LoadJob | undefined;
      for (const job of this.queue.values()) if (!next || job.priority > next.priority) next = job;
      const { tile, priority } = next!;
      this.queue.delete(tile.name);
      const revision = this.revision(tile.name);
      // Register before emitting from load(), so a listener can reliably reload an active MCA.
      this.loading.set(tile.name, Promise.resolve().then(() => this.load(tile, revision, priority)).finally(() => {
        this.loading.delete(tile.name);
        this.pump();
      }));
    }
  }

  private async getAssets(payload: TilePayload): Promise<MeshAssets | null> {
    if (payload.palettes.length < 2) return null;
    const ids = payload.palettes.slice(1).sort();
    const key = ids.join('|');
    let pending = this.assetsCache.get(key);
    if (!pending) {
      pending = (api.renderAssets(ids) as Promise<MeshAssets>).catch(() => {
        this.assetsCache.delete(key);
        return null;
      });
      if (this.assetsCache.size >= 16) this.assetsCache.delete(this.assetsCache.keys().next().value!);
      this.assetsCache.set(key, pending);
    }
    return pending;
  }

  private advance(tile: TileEntry, status: TileStatus, progress: number): void {
    if (tile.status === status && progress < tile.progress + 0.01) return;
    tile.status = status;
    tile.progress = Math.max(tile.progress, progress);
    this.emit();
  }

  private async load(tile: TileEntry, revision: number, priority: number): Promise<void> {
    if (!this.current(tile, revision)) return;
    try {
      this.advance(tile, 'downloading', 0);
      type Progress = { phase: string; done: number; total: number };
      // Browser VFS reports download/parse milestones; HTTP currently resolves atomically.
      const fetchTile = api.tile as (world: string, dim: string, name: string, onProgress: (p: Progress) => void) => Promise<TilePayload>;
      const payload = await fetchTile(this.worldId, this.dim, tile.name, ({ phase, done, total }) => {
        if (!this.current(tile, revision) || !total) return;
        const fraction = Math.max(0, Math.min(1, done / total));
        if (phase === 'parse') this.advance(tile, 'parsing', 0.33 + 0.29 * fraction);
        else if (fraction === 1) this.advance(tile, 'parsing', 0.33);
        else this.advance(tile, 'downloading', 0.33 * fraction);
      });
      if (!this.current(tile, revision)) return;
      tile.bytes = payload.bytes;
      tile.mtimeMs = payload.mtimeMs ?? tile.mtimeMs;
      this.advance(tile, 'baking', 0.66);
      const assets = await this.getAssets(payload);
      if (!this.current(tile, revision)) return;
      const result = await this.raster(priority, () => this.current(tile, revision)
        ? this.render({ kind: 'prepare', payload, assets }, (value) => {
          if (this.current(tile, revision)) this.advance(tile, 'baking', 0.66 + value * 0.33);
        })
        : Promise.resolve({}));
      if (!this.current(tile, revision)) {
        closeRenderResult(result);
        return;
      }
      this.dropBitmaps(tile);
      this.surfaces.set(tile.name, result.surface!);
      tile.thumb = result.thumb;
      if (result.full) this.setFull(tile, result.full);
      tile.loadedAt = Date.now();
      this.advance(tile, 'ready', 1);
    } catch (error) {
      if (!this.current(tile, revision)) return;
      tile.error = error instanceof Error ? error.message : String(error);
      this.advance(tile, 'error', tile.progress);
    }
  }

  private render(task: TileRenderTask, progress?: (value: number) => void): Promise<TileRenderResult> {
    return this.renderer.render(task, progress);
  }

  private raster(priority: number, run: RasterJob['run']): Promise<TileRenderResult> {
    if (this.disposed) return Promise.reject(new Error('瓦片缓存已关闭'));
    return new Promise((resolve, reject) => {
      this.rasterQueue.push({ priority, run, resolve, reject });
      this.scheduleRaster();
    });
  }

  private refine(key: string, job: Refinement): void {
    if (key === this.activeRefinement || this.unusableRefinements.has(key)) return;
    this.refinements.set(key, job);
    if (this.refinements.size > MAX_PENDING_REFINEMENTS) {
      let drop: [string, Refinement] | undefined;
      for (const entry of this.refinements) {
        if (!drop || entry[1].sequence < drop[1].sequence) drop = entry;
      }
      this.refinements.delete(drop![0]);
    }
    this.scheduleRaster();
  }

  private scheduleRaster(): void {
    if (this.disposed || this.rasterRunning || this.rasterScheduled) return;
    this.rasterScheduled = true;
    queueMicrotask(() => {
      this.rasterScheduled = false;
      this.pumpRaster();
    });
  }

  private pumpRaster(): void {
    if (this.disposed || this.rasterRunning) return;
    let run: Promise<unknown> | undefined;
    if (this.rasterQueue.length) {
      this.rasterQueue.sort((a, b) => b.priority - a.priority);
      const job = this.rasterQueue.shift()!;
      run = job.run().then(job.resolve, job.reject);
    } else if (this.refinements.size) {
      let best: [string, Refinement] | undefined;
      for (const entry of this.refinements) {
        const job = entry[1];
        if (!best || job.priority > best[1].priority || (job.priority === best[1].priority && job.sequence > best[1].sequence)) best = entry;
      }
      this.refinements.delete(best![0]);
      this.activeRefinement = best![0];
      run = this.renderRefinement(...best!);
    }
    if (!run) return;
    this.rasterRunning = true;
    void run.finally(() => {
      this.rasterRunning = false;
      this.activeRefinement = undefined;
      this.scheduleRaster();
    });
  }

  private async renderRefinement(key: string, { tile, page, revision }: Refinement): Promise<void> {
    if (!this.current(tile, revision) || tile.status !== 'ready') return;
    const surface = this.surfaces.get(tile.name);
    if (!surface) return;
    try {
      const raster = page ? detailPage(surface, ...page) : surface;
      if (!raster) return;
      const result = await this.render({ kind: page ? 'detail' : 'base', surface: raster });
      if (!this.current(tile, revision)) {
        closeRenderResult(result);
        return;
      }
      if (result.detail) {
        this.detailLRU.set(key, result.detail);
        if (this.detailLRU.size > MAX_DETAIL_PAGES) {
          const oldest = this.detailLRU.keys().next().value!;
          this.detailLRU.get(oldest)?.close();
          this.detailLRU.delete(oldest);
        }
      }
      if (result.full) this.setFull(tile, result.full);
      result.thumb?.close();
      this.emit();
    } catch {
      // Keep the coarse map usable and don't retry a failed refinement every frame.
      if (this.current(tile, revision)) this.unusableRefinements.add(key);
    }
  }

  private setFull(tile: TileEntry, bitmap: ImageBitmap): void {
    tile.full?.close();
    tile.full = bitmap;
    this.fullLRU.delete(tile.name);
    this.fullLRU.add(tile.name);
    if (this.fullLRU.size <= MAX_FULL_TILES) return;
    const oldest = this.fullLRU.values().next().value!;
    const entry = this.tiles.get(oldest)!;
    entry.full?.close();
    entry.full = undefined;
    this.fullLRU.delete(oldest);
  }

  private dropBitmaps(tile: TileEntry): void {
    tile.full?.close();
    tile.thumb?.close();
    tile.full = tile.thumb = undefined;
    this.fullLRU.delete(tile.name);
    const prefix = `${tile.name}:`;
    for (const [key, bitmap] of this.detailLRU) {
      if (!key.startsWith(prefix)) continue;
      bitmap.close();
      this.detailLRU.delete(key);
    }
    for (const key of this.refinements.keys()) if (key === tile.name || key.startsWith(prefix)) this.refinements.delete(key);
    for (const key of this.unusableRefinements) if (key === tile.name || key.startsWith(prefix)) this.unusableRefinements.delete(key);
  }

  readyTiles(): TileEntry[] {
    return [...this.tiles.values()].filter((t) => t.status === 'ready');
  }

  dispose(): void {
    this.disposed = true;
    this.queue.clear();
    this.refinements.clear();
    this.renderer.dispose();
    for (const job of this.rasterQueue.splice(0)) job.reject(new Error('瓦片缓存已关闭'));
    for (const t of this.tiles.values()) this.dropBitmaps(t);
    this.surfaces.clear();
    this.assetsCache.clear();
    this.listeners.clear();
  }
}

/** Keep the same store and bitmaps across map/3D tab switches. */
const stores = new Map<string, TileStore>();

export function tileStoreKey(worldId: string, dim: string): string {
  return `${worldId}|${dim}`;
}

export function getTileStore(worldId: string, dim: string): TileStore | undefined {
  return stores.get(tileStoreKey(worldId, dim));
}

export function ensureTileStore(opts: ConstructorParameters<typeof TileStore>[0]): TileStore {
  const key = tileStoreKey(opts.worldId, opts.dim);
  const existing = stores.get(key);
  if (existing) {
    existing.addManifest(opts.manifest);
    return existing;
  }
  const store = new TileStore(opts);
  stores.set(key, store);
  return store;
}

export function disposeTileStore(worldId: string, dim: string): void {
  const key = tileStoreKey(worldId, dim);
  stores.get(key)?.dispose();
  stores.delete(key);
}

export function disposeAllTileStores(): void {
  for (const s of stores.values()) s.dispose();
  stores.clear();
}
