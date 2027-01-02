import { appPath } from './base-url';

export interface AssetManifest {
  available: boolean;
  packId: string;
  assetsBase?: string | null;
  atlasImage: string | null;
  atlasIndex: string | null;
  blockFacesUrl: string | null;
  blockModelsEndpoint: string | null;
  modelShardsBase?: string | null;
  modelShardCount?: number;
  iconsIndexUrl: string | null;
  iconOverridesUrl?: string | null;
  geckoManifestUrl?: string | null;
  objManifestUrl?: string | null;
  entityManifestUrl?: string | null;
  questAssetsManifestUrl?: string | null;
  guiManifestUrl?: string | null;
  langUrl: string | null;
  liveIconEndpoint: string | null;
}

function fnv1aHexShard(key: string, shardCount: number): string {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const idx = (h >>> 0) % shardCount;
  return idx.toString(16).padStart(2, '0');
}

function resolveManifestUrl(url: string | null | undefined, base?: string | null): string | null {
  if (!url) return null;
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('/')) return url;
  if (base) {
    return `${base.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`;
  }
  return appPath(url);
}

export interface QuestAssetsManifest {
  packId: string;
  background?: string;
  textures: Record<string, string>;
}

export interface GuiManifest {
  packId: string;
  generatedAt?: string;
  /** Resource location ("ns:path", path relative to assets/<ns>/) -> relative file URL */
  textures: Record<string, string>;
  /** Resource location -> [width, height] in native texture pixels */
  sizes?: Record<string, [number, number]>;
}

export interface EntityGeckoAsset {
  geo: string;
  animation?: string;
  texture: string;
  glowmask?: string;
}

export interface EntityManifest {
  packId: string;
  generatedAt?: string;
  textures: Record<string, string>;
  gecko: Record<string, EntityGeckoAsset>;
}

export interface GeckoBlockAsset {
  geo: string;
  animation?: string;
  texture: string;
  glowmask?: string;
}

export interface GeckoManifest {
  packId: string;
  generatedAt?: string;
  blocks: Record<string, GeckoBlockAsset>;
}

export interface GeckoLoadedBundle {
  blockId: string;
  geo: unknown;
  animation: unknown | null;
  textureImg: HTMLImageElement;
  glowmaskImg: HTMLImageElement | null;
}

export type GeckoBlockBundle = GeckoLoadedBundle;

export interface ObjMeshPart {
  tex: string;
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
}

export interface ObjMeshData {
  flipV: boolean;
  parts: ObjMeshPart[];
}

export interface ObjManifest {
  packId: string;
  generatedAt?: string;
  blocks: Record<string, { mesh: string; defaultAxis?: 'x' | 'y' | 'z' }>;
}

export interface IconSheetIndex {
  packId: string;
  iconSize: number;
  gridPerSheet: number;
  sheetSize: number;
  sheets: string[];
  /** itemId -> [sheetIdx, col, row] */
  items: Record<string, [number, number, number]>;
}

export interface BlockAtlasIndex {
  packId: string;
  tileSize: number;
  width: number;
  height: number;
  textures: Record<string, { u: number; v: number; w: number; h: number }>;
}

export type BlockFaceMap = Record<string, { top?: string; bottom?: string; side?: string }>;

export type ModelFaceDir = 'north' | 'south' | 'east' | 'west' | 'up' | 'down';

export interface BakedFace {
  /** Resolved texture key in atlas-v2.json, e.g. "minecraft:block/oak_planks" */
  tex: string;
  /** Optional UV in 0..16 space */
  uv?: [number, number, number, number];
  /** Texture rotation in degrees (0, 90, 180, 270) */
  rot?: number;
  /** True when Minecraft applies biome tint (tintindex >= 0) */
  tint?: boolean;
}

export interface BakedElement {
  from: [number, number, number];
  to: [number, number, number];
  rot?: {
    origin: [number, number, number];
    axis: 'x' | 'y' | 'z';
    angle: number;
    rescale?: boolean;
  };
  faces: Partial<Record<ModelFaceDir, BakedFace>>;
}

export interface BlockModelRef {
  /** Index into BlockModelsData.models */
  m: number;
  x?: number;
  y?: number;
}

export type MultipartWhen =
  | Record<string, string>
  | { OR: MultipartWhen[] }
  | { AND: MultipartWhen[] };

export interface MultipartRule {
  when?: MultipartWhen;
  apply: BlockModelRef[];
}

export interface BlockStateModels {
  variants?: Record<string, BlockModelRef[]>;
  multipart?: MultipartRule[];
}

export interface BlockModelsData {
  models: BakedElement[][];
  states: Record<string, BlockStateModels>;
}

const ASSET_CACHE_NAME = 'wmp-assets-v3';
const LEGACY_CACHE_NAMES = ['wmp-assets-v2'];
let legacyCachesCleaned = false;

async function openAssetCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined') return null;
  if (!legacyCachesCleaned) {
    legacyCachesCleaned = true;
    for (const oldName of LEGACY_CACHE_NAMES) {
      void caches.delete(oldName).catch(() => {});
    }
  }
  try {
    return await caches.open(ASSET_CACHE_NAME);
  } catch {
    return null;
  }
}

async function fetchJsonWithCache<T>(
  url: string,
  opts?: { cacheFirst?: boolean; forceReload?: boolean },
): Promise<T | null> {
  const cacheFirst = opts?.cacheFirst ?? false;
  const forceReload = opts?.forceReload ?? false;
  const cache = await openAssetCache();

  const readCached = async (): Promise<T | null> => {
    if (!cache) return null;
    try {
      const hit = await cache.match(url);
      if (!hit || !hit.ok) return null;
      return (await hit.json()) as T;
    } catch {
      return null;
    }
  };

  const fetchAndStore = async (): Promise<T | null> => {
    try {
      // Always revalidate JSON manifests with the server (ETag/304) so redeployed
      // pack manifests / GUI manifests are picked up immediately instead of being
      // served from a long-lived browser HTTP cache.
      const res = await fetch(url, { cache: forceReload ? 'reload' : 'no-cache' });
      if (!res.ok) return null;
      const clone = res.clone();
      const data = (await res.json()) as T;
      if (cache) void cache.put(url, clone).catch(() => {});
      return data;
    } catch {
      return null;
    }
  };

  if (forceReload) {
    return fetchAndStore();
  }

  if (cacheFirst) {
    const cached = await readCached();
    if (cached) {
      // Refresh in background so updated packs eventually propagate
      void fetchAndStore();
      return cached;
    }
    return fetchAndStore();
  }

  const fresh = await fetchAndStore();
  if (fresh) return fresh;
  return readCached();
}

function loadImgFromSrc(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function loadImageWithCache(
  url: string,
  forceReload = false,
): Promise<{ img: HTMLImageElement | null; objectUrl: string | null }> {
  const cache = await openAssetCache();

  const loadFromResponse = async (res: Response): Promise<{ img: HTMLImageElement | null; objectUrl: string | null }> => {
    try {
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const img = await loadImgFromSrc(objectUrl);
      if (!img) {
        URL.revokeObjectURL(objectUrl);
        return { img: null, objectUrl: null };
      }
      return { img, objectUrl };
    } catch {
      return { img: null, objectUrl: null };
    }
  };

  if (cache) {
    if (!forceReload) {
      try {
        const hit = await cache.match(url);
        if (hit && hit.ok) {
          const loaded = await loadFromResponse(hit);
          if (loaded.img) {
            // Revalidate quietly in background (no-cache so updated atlas-v2.png is picked up via ETag/304)
            void fetch(url, { cache: 'no-cache' })
              .then((r) => {
                if (r.ok) void cache.put(url, r).catch(() => {});
              })
              .catch(() => {});
            return loaded;
          }
        }
      } catch {}
    }

    try {
      const res = await fetch(url, { cache: forceReload ? 'reload' : 'no-cache' });
      if (res.ok) {
        const clone = res.clone();
        void cache.put(url, clone).catch(() => {});
        const loaded = await loadFromResponse(res);
        if (loaded.img) return loaded;
      }
    } catch {}
  }

  const img = await loadImgFromSrc(url);
  return { img, objectUrl: null };
}

class ClientAssetRegistry {
  manifest: AssetManifest | null = null;
  icons: IconSheetIndex | null = null;
  iconOverrides: Record<string, string> = {};
  blockAtlas: BlockAtlasIndex | null = null;
  blockFaces: BlockFaceMap = {};
  blockModels: BlockModelsData | null = null;
  geckoManifest: GeckoManifest | null = null;
  objManifest: ObjManifest | null = null;
  entityManifest: EntityManifest | null = null;
  questAssetsManifest: QuestAssetsManifest | null = null;
  guiManifest: GuiManifest | null = null;
  private geckoBaseUrl = '';
  private objBaseUrl = '';
  private entityBaseUrl = '';
  private questAssetsBaseUrl = '';
  private guiBaseUrl = '';
  private geckoBundleCache = new Map<string, Promise<GeckoLoadedBundle | null>>();
  private entityGeckoBundleCache = new Map<string, Promise<GeckoLoadedBundle | null>>();
  private objMeshCache = new Map<string, Promise<ObjMeshData | null>>();
  private geckoObjectUrls: string[] = [];
  zhLang: Record<string, string> = {};
  atlasImageEl: HTMLImageElement | null = null;
  private atlasObjectUrl: string | null = null;
  private listeners = new Set<() => void>();
  private loadingPromise: Promise<void> | null = null;
  private manifestPromise: Promise<AssetManifest | null> | null = null;
  private worldCoreSettled = false;
  private notifyScheduled = false;
  private requestedModelIds = new Set<string>();
  private settledModelIds = new Set<string>();
  private loadedShards = new Set<string>();
  private inFlightShards = new Map<string, Promise<void>>();
  private retryTimer: number | null = null;
  private retryCount = 0;

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify() {
    for (const fn of this.listeners) fn();
  }

  private scheduleNotify() {
    if (this.notifyScheduled) return;
    this.notifyScheduled = true;
    queueMicrotask(() => {
      this.notifyScheduled = false;
      this.notify();
    });
  }

  isReady(): boolean {
    if (!this.manifest) return false;
    if (this.manifest.iconsIndexUrl && !this.icons) return false;
    if (this.manifest.atlasImage && (!this.blockAtlas || !this.atlasImageEl)) return false;
    return true;
  }

  /**
   * Returns true once core 3D rendering assets (atlas + blockFaces + gecko/obj manifests, plus
   * the model shards for the given world palette) have all settled. Used to gate the very first
   * chunk-mesh build on a cold start so the user sees the accurate world in a single pass.
   */
  isWorldRenderReady(paletteIds?: readonly string[]): boolean {
    if (!this.worldCoreSettled) return false;
    if (!this.manifest) return true;
    const hasModelSource = Boolean(this.manifest.modelShardsBase || this.manifest.blockModelsEndpoint);
    if (!hasModelSource || !paletteIds || paletteIds.length === 0) return true;

    const shardCount = this.manifest.modelShardCount ?? 64;
    const useShards = Boolean(this.manifest.modelShardsBase);
    let missingAny = false;
    const unrequested: string[] = [];
    for (const id of paletteIds) {
      if (!id || id === 'minecraft:air') continue;
      if (this.settledModelIds.has(id)) continue;
      if (useShards && this.loadedShards.has(fnv1aHexShard(id, shardCount))) {
        this.requestedModelIds.add(id);
        this.settledModelIds.add(id);
        continue;
      }
      missingAny = true;
      if (!this.requestedModelIds.has(id)) {
        unrequested.push(id);
      }
    }
    if (unrequested.length > 0) {
      void this.ensureBlockModels(unrequested);
    }
    return !missingAny;
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private scheduleRetry(): void {
    if (this.isReady() || this.retryTimer !== null || this.retryCount >= 5) return;
    const delayMs = Math.min(8000, 2000 * Math.pow(2, this.retryCount));
    this.retryCount++;
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      void this.load(false);
    }, delayMs);
  }

  async ensureLoaded(): Promise<void> {
    this.retryCount = 0;
    this.clearRetryTimer();
    return this.load(false);
  }

  async load(force = false): Promise<void> {
    if (!force && this.isReady()) return;
    if (this.loadingPromise) return this.loadingPromise;
    this.loadingPromise = this.doLoad().finally(() => {
      this.loadingPromise = null;
    });
    return this.loadingPromise;
  }

  private ensureManifest(): Promise<AssetManifest | null> {
    if (this.manifest) return Promise.resolve(this.manifest);
    if (this.manifestPromise) return this.manifestPromise;
    this.manifestPromise = (async () => {
      try {
        let manifest = await fetchJsonWithCache<AssetManifest>(appPath('api/assets/manifest'), { cacheFirst: false });
        let staticBase: string | null = null;
        if (!manifest) {
          staticBase = '/pack/1.21.1';
          manifest = await fetchJsonWithCache<AssetManifest>(`${staticBase}/manifest.json`, { cacheFirst: false });
        }
        if (!manifest) return null;
        const mBase = resolveManifestUrl(manifest.assetsBase ?? staticBase, null);
        manifest = {
          ...manifest,
          assetsBase: mBase,
          atlasImage: resolveManifestUrl(manifest.atlasImage, mBase),
          atlasIndex: resolveManifestUrl(manifest.atlasIndex, mBase),
          blockFacesUrl: resolveManifestUrl(manifest.blockFacesUrl, mBase),
          modelShardsBase: resolveManifestUrl(manifest.modelShardsBase, mBase),
          iconsIndexUrl: resolveManifestUrl(manifest.iconsIndexUrl, mBase),
          iconOverridesUrl: resolveManifestUrl(manifest.iconOverridesUrl, mBase),
          geckoManifestUrl: resolveManifestUrl(manifest.geckoManifestUrl, mBase),
          objManifestUrl: resolveManifestUrl(manifest.objManifestUrl, mBase),
          entityManifestUrl: resolveManifestUrl(manifest.entityManifestUrl, mBase),
          questAssetsManifestUrl: resolveManifestUrl(manifest.questAssetsManifestUrl, mBase),
          guiManifestUrl: resolveManifestUrl(manifest.guiManifestUrl, mBase),
          langUrl: resolveManifestUrl(manifest.langUrl, mBase),
        };
        this.manifest = manifest;
        return manifest;
      } catch {
        return null;
      } finally {
        this.manifestPromise = null;
      }
    })();
    return this.manifestPromise;
  }

  private async doLoad(): Promise<void> {
    try {
      const manifest = await this.ensureManifest();
      if (!manifest) {
        this.worldCoreSettled = true;
        this.scheduleRetry();
        this.scheduleNotify();
        return;
      }
      this.scheduleNotify();

      // Core 3D world-rendering tasks: bundled into one single notification when all settle so
      // WorldChunkMeshSync does not run 3-4 redundant full-world rebuilds as each file arrives.
      const worldCoreTasks: Promise<void>[] = [];
      // Auxiliary UI/entity/lang/icon tasks: run concurrently without delaying worldCoreTasks.
      const auxTasks: Promise<void>[] = [];

      if (manifest.iconsIndexUrl && !this.icons) {
        auxTasks.push(
          fetchJsonWithCache<IconSheetIndex>(manifest.iconsIndexUrl, { cacheFirst: true }).then((data) => {
            if (data?.items) {
              this.icons = data;
              this.scheduleNotify();
            }
          }),
        );
      }

      if (manifest.iconOverridesUrl) {
        auxTasks.push(
          fetchJsonWithCache<{ items?: Record<string, string> }>(manifest.iconOverridesUrl, { cacheFirst: false }).then((data) => {
            if (data?.items && typeof data.items === 'object') {
              this.iconOverrides = data.items;
              this.scheduleNotify();
            }
          }),
        );
      }

      if (manifest.blockFacesUrl && Object.keys(this.blockFaces).length === 0) {
        worldCoreTasks.push(
          fetchJsonWithCache<BlockFaceMap>(manifest.blockFacesUrl, { cacheFirst: true }).then((data) => {
            if (data) this.blockFaces = data;
          }),
        );
      }

      if (manifest.langUrl && Object.keys(this.zhLang).length === 0) {
        auxTasks.push(
          fetchJsonWithCache<{ zh_cn?: Record<string, string> }>(manifest.langUrl, { cacheFirst: true }).then((data) => {
            if (data?.zh_cn && typeof data.zh_cn === 'object') {
              this.zhLang = data.zh_cn;
              this.scheduleNotify();
            }
          }),
        );
      }

      if (manifest.geckoManifestUrl && !this.geckoManifest) {
        const gUrl = manifest.geckoManifestUrl;
        worldCoreTasks.push(
          fetchJsonWithCache<GeckoManifest>(gUrl, { cacheFirst: true }).then((data) => {
            if (data?.blocks && typeof data.blocks === 'object') {
              this.geckoManifest = data;
              this.geckoBaseUrl = gUrl.replace(/\/manifest\.json(?:\?.*)?$/, '');
            }
          }),
        );
      }

      if (manifest.objManifestUrl && !this.objManifest) {
        const oUrl = manifest.objManifestUrl;
        worldCoreTasks.push(
          fetchJsonWithCache<ObjManifest>(oUrl, { cacheFirst: true }).then((data) => {
            if (data?.blocks && typeof data.blocks === 'object') {
              this.objManifest = data;
              this.objBaseUrl = oUrl.replace(/\/manifest\.json(?:\?.*)?$/, '');
            }
          }),
        );
      }

      if (manifest.entityManifestUrl && !this.entityManifest) {
        const eUrl = manifest.entityManifestUrl;
        auxTasks.push(
          fetchJsonWithCache<EntityManifest>(eUrl, { cacheFirst: true }).then((data) => {
            if (data && typeof data === 'object') {
              this.entityManifest = {
                packId: data.packId ?? manifest.packId,
                textures: data.textures && typeof data.textures === 'object' ? data.textures : {},
                gecko: data.gecko && typeof data.gecko === 'object' ? data.gecko : {},
              };
              this.entityBaseUrl = eUrl.replace(/\/manifest\.json(?:\?.*)?$/, '');
              this.scheduleNotify();
            }
          }),
        );
      }

      if (manifest.questAssetsManifestUrl && !this.questAssetsManifest) {
        const qUrl = manifest.questAssetsManifestUrl;
        auxTasks.push(
          fetchJsonWithCache<QuestAssetsManifest>(qUrl, { cacheFirst: false }).then((data) => {
            if (data && typeof data === 'object') {
              this.questAssetsManifest = {
                packId: data.packId ?? manifest.packId,
                background: typeof data.background === 'string' && data.background ? data.background : undefined,
                textures: data.textures && typeof data.textures === 'object' ? data.textures : {},
              };
              this.questAssetsBaseUrl = qUrl.replace(/\/manifest\.json(?:\?.*)?$/, '');
              this.scheduleNotify();
            }
          }),
        );
      }

      if (manifest.guiManifestUrl && !this.guiManifest) {
        const gUrl = manifest.guiManifestUrl;
        auxTasks.push(
          fetchJsonWithCache<GuiManifest>(gUrl, { cacheFirst: false }).then((data) => {
            if (data && typeof data === 'object' && data.textures && typeof data.textures === 'object') {
              this.guiManifest = {
                packId: data.packId ?? manifest.packId,
                generatedAt: data.generatedAt,
                textures: data.textures,
                sizes: data.sizes && typeof data.sizes === 'object' ? data.sizes : {},
              };
              // Manifest entries already include the "gui/" prefix (relative to the pack index root)
              this.guiBaseUrl = gUrl.replace(/\/gui\/manifest\.json(?:\?.*)?$/, '');
              this.scheduleNotify();
            }
          }),
        );
      }

      if (manifest.atlasIndex && manifest.atlasImage && (!this.blockAtlas || !this.atlasImageEl)) {
        const atlasIndexUrl = manifest.atlasIndex;
        const atlasImageUrl = manifest.atlasImage;
        worldCoreTasks.push(
          Promise.all([
            this.blockAtlas
              ? Promise.resolve(this.blockAtlas)
              : fetchJsonWithCache<BlockAtlasIndex>(atlasIndexUrl, { cacheFirst: true }),
            this.atlasImageEl
              ? Promise.resolve({ img: this.atlasImageEl, objectUrl: this.atlasObjectUrl })
              : loadImageWithCache(atlasImageUrl),
          ]).then(async ([idx, loadedImg]) => {
            let finalIdx = idx;
            let finalImg = loadedImg;
            if (
              finalIdx?.textures &&
              finalImg.img &&
              (finalImg.img.naturalWidth !== finalIdx.width || finalImg.img.naturalHeight !== finalIdx.height)
            ) {
              // Atlas JSON/PNG pair out of sync (e.g. partial CDN/cache update) — force reload both once
              const [freshIdx, freshImg] = await Promise.all([
                fetchJsonWithCache<BlockAtlasIndex>(atlasIndexUrl, { forceReload: true }),
                loadImageWithCache(atlasImageUrl, true),
              ]);
              if (freshIdx?.textures) finalIdx = freshIdx;
              if (freshImg.img) {
                if (finalImg.objectUrl && finalImg.objectUrl !== this.atlasObjectUrl) {
                  URL.revokeObjectURL(finalImg.objectUrl);
                }
                finalImg = freshImg;
              }
            }
            if (finalIdx?.textures && finalImg.img) {
              if (finalImg.objectUrl && finalImg.objectUrl !== this.atlasObjectUrl) {
                if (this.atlasObjectUrl) URL.revokeObjectURL(this.atlasObjectUrl);
                this.atlasObjectUrl = finalImg.objectUrl;
              }
              this.blockAtlas = finalIdx;
              this.atlasImageEl = finalImg.img;
            }
          }),
        );
      }

      const worldCorePromise = Promise.all(worldCoreTasks).then(() => {
        this.worldCoreSettled = true;
        this.scheduleNotify();
      });

      await Promise.all([worldCorePromise, ...auxTasks]);
      if (this.isReady()) {
        this.retryCount = 0;
        this.clearRetryTimer();
      } else {
        this.scheduleRetry();
      }
      this.scheduleNotify();
    } catch {
      this.worldCoreSettled = true;
      this.scheduleRetry();
      this.scheduleNotify();
    }
  }

  private mergeModelChunk(data: { models?: BakedElement[][]; states?: Record<string, BlockStateModels> }): boolean {
    if (!data?.models || !data?.states) return false;
    if (!this.blockModels) {
      this.blockModels = { models: [], states: {} };
    }
    const offset = this.blockModels.models.length;
    if (data.models.length > 0) {
      this.blockModels.models.push(...data.models);
    }
    let addedStates = 0;
    for (const [id, st] of Object.entries(data.states)) {
      const remapped: BlockStateModels = {};
      if (st.variants) {
        remapped.variants = {};
        for (const [k, refs] of Object.entries(st.variants)) {
          remapped.variants[k] = refs.map((r) => ({ ...r, m: r.m + offset }));
        }
      }
      if (st.multipart) {
        remapped.multipart = st.multipart.map((rule) => ({
          ...(rule.when !== undefined ? { when: rule.when } : {}),
          apply: rule.apply.map((r) => ({ ...r, m: r.m + offset })),
        }));
      }
      this.blockModels.states[id] = remapped;
      addedStates++;
    }
    return data.models.length > 0 || addedStates > 0;
  }

  async ensureBlockModels(ids: string[]): Promise<void> {
    if (!this.manifest) {
      // Kick off full asset loading in background if not started, but ONLY await manifest so
      // model shards download in parallel with atlas-v2.png instead of waiting in a waterfall.
      if (!this.loadingPromise) void this.load();
      await this.ensureManifest();
    }
    const shardsBase = this.manifest?.modelShardsBase;
    const shardCount = this.manifest?.modelShardCount ?? 64;
    const endpoint = this.manifest?.blockModelsEndpoint;
    if ((!shardsBase && !endpoint) || ids.length === 0) {
      let newlySettled = false;
      for (const id of ids) {
        if (id && id !== 'minecraft:air' && !this.settledModelIds.has(id)) {
          this.settledModelIds.add(id);
          newlySettled = true;
        }
      }
      if (newlySettled) this.scheduleNotify();
      return;
    }

    if (shardsBase) {
      const shardsToWait = new Set<string>();
      const idsByShard = new Map<string, string[]>();
      let newlySettledFromCache = false;
      for (const id of ids) {
        if (!id || id === 'minecraft:air' || this.settledModelIds.has(id)) continue;
        const hex = fnv1aHexShard(id, shardCount);
        if (this.loadedShards.has(hex)) {
          // Shard is already merged in memory: never re-fetch or re-append duplicate models.
          this.requestedModelIds.add(id);
          this.settledModelIds.add(id);
          newlySettledFromCache = true;
          continue;
        }
        this.requestedModelIds.add(id);
        shardsToWait.add(hex);
        let list = idsByShard.get(hex);
        if (!list) {
          list = [];
          idsByShard.set(hex, list);
        }
        list.push(id);
      }
      if (shardsToWait.size === 0) {
        if (newlySettledFromCache) this.scheduleNotify();
        return;
      }

      await Promise.all(
        Array.from(shardsToWait).map(async (hex) => {
          let p = this.inFlightShards.get(hex);
          if (!p) {
            p = (async () => {
              try {
                const data = await fetchJsonWithCache<{ models?: BakedElement[][]; states?: Record<string, BlockStateModels> }>(
                  `${shardsBase}/${hex}.json`,
                  { cacheFirst: true },
                );
                if (data) {
                  this.loadedShards.add(hex);
                  this.mergeModelChunk(data);
                  if (data.states) {
                    for (const stateId of Object.keys(data.states)) {
                      this.requestedModelIds.add(stateId);
                      this.settledModelIds.add(stateId);
                    }
                  }
                }
              } finally {
                this.inFlightShards.delete(hex);
              }
            })();
            this.inFlightShards.set(hex, p);
          }
          await p;
          const shardIds = idsByShard.get(hex);
          if (shardIds) {
            for (const id of shardIds) {
              this.settledModelIds.add(id);
            }
          }
        }),
      );
      this.scheduleNotify();
      return;
    }

    const missing: string[] = [];
    for (const id of ids) {
      if (!id || id === 'minecraft:air' || this.requestedModelIds.has(id)) continue;
      this.requestedModelIds.add(id);
      missing.push(id);
    }
    if (missing.length === 0) return;

    try {
      const res = await fetch(endpoint!, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids: missing }),
      });
      if (!res.ok) {
        for (const id of missing) {
          this.requestedModelIds.delete(id);
          this.settledModelIds.add(id);
        }
        this.scheduleNotify();
        return;
      }
      const data = (await res.json()) as {
        ok?: boolean;
        models?: BakedElement[][];
        states?: Record<string, BlockStateModels>;
      };
      this.mergeModelChunk(data);
      for (const id of missing) this.settledModelIds.add(id);
      this.scheduleNotify();
    } catch {
      for (const id of missing) {
        this.requestedModelIds.delete(id);
        this.settledModelIds.add(id);
      }
      this.scheduleNotify();
    }
  }

  getLangName(itemId: string, _locale = 'zh_cn'): string | null {
    if (!itemId) return null;
    const colon = itemId.indexOf(':');
    const ns = colon > 0 ? itemId.slice(0, colon) : 'minecraft';
    const name = colon > 0 ? itemId.slice(colon + 1) : itemId;
    if (!name) return null;
    return (
      this.zhLang[`item.${ns}.${name}`] ||
      this.zhLang[`block.${ns}.${name}`] ||
      this.zhLang[`fluid.${ns}.${name}`] ||
      this.zhLang[`chemical.${ns}.${name}`] ||
      this.zhLang[`gas.${ns}.${name}`] ||
      this.zhLang[`infuse_type.${ns}.${name}`] ||
      null
    );
  }

  getZhName(itemId: string): string | null {
    return this.getLangName(itemId, 'zh_cn');
  }

  getOverrideIconUrl(itemId: string): string | null {
    return this.iconOverrides[itemId] ?? null;
  }

  getIconSprite(itemId: string): { url: string; col: number; row: number; grid: number } | null {
    if (!this.icons || !this.manifest) return null;
    const hit = this.icons.items[itemId];
    if (!hit) return null;
    const [sheetIdx, col, row] = hit;
    const sheetName = this.icons.sheets[sheetIdx];
    if (!sheetName) return null;
    return {
      url: this.manifest.assetsBase
        ? `${this.manifest.assetsBase.replace(/\/+$/, '')}/${sheetName}`
        : appPath(`assets/${this.manifest.packId}/${sheetName}`),
      col,
      row,
      grid: this.icons.gridPerSheet,
    };
  }

  hasGeckoModel(blockId: string): boolean {
    return Boolean(this.geckoManifest?.blocks?.[blockId]);
  }

  loadGeckoBundle(blockId: string): Promise<GeckoLoadedBundle | null> {
    const existing = this.geckoBundleCache.get(blockId);
    if (existing) return existing;
    const entry = this.geckoManifest?.blocks?.[blockId];
    if (!entry || !this.geckoBaseUrl) return Promise.resolve(null);

    const base = this.geckoBaseUrl;
    const promise = (async (): Promise<GeckoLoadedBundle | null> => {
      try {
        const [geo, animation, texLoaded, glowLoaded] = await Promise.all([
          fetchJsonWithCache<unknown>(`${base}/${entry.geo}`, { cacheFirst: true }),
          entry.animation
            ? fetchJsonWithCache<unknown>(`${base}/${entry.animation}`, { cacheFirst: true })
            : Promise.resolve(null),
          loadImageWithCache(`${base}/${entry.texture}`),
          entry.glowmask
            ? loadImageWithCache(`${base}/${entry.glowmask}`)
            : Promise.resolve({ img: null, objectUrl: null }),
        ]);
        if (!geo || !texLoaded.img) {
          if (texLoaded.objectUrl) URL.revokeObjectURL(texLoaded.objectUrl);
          if (glowLoaded.objectUrl) URL.revokeObjectURL(glowLoaded.objectUrl);
          this.geckoBundleCache.delete(blockId);
          return null;
        }
        if (texLoaded.objectUrl) this.geckoObjectUrls.push(texLoaded.objectUrl);
        if (glowLoaded.objectUrl) this.geckoObjectUrls.push(glowLoaded.objectUrl);
        return {
          blockId,
          geo,
          animation: animation ?? null,
          textureImg: texLoaded.img,
          glowmaskImg: glowLoaded.img,
        };
      } catch {
        this.geckoBundleCache.delete(blockId);
        return null;
      }
    })();

    this.geckoBundleCache.set(blockId, promise);
    return promise;
  }

  hasObjModel(blockId: string): boolean {
    return Boolean(this.objManifest?.blocks?.[blockId]);
  }

  loadObjMesh(blockId: string): Promise<ObjMeshData | null> {
    const existing = this.objMeshCache.get(blockId);
    if (existing) return existing;
    const entry = this.objManifest?.blocks?.[blockId];
    if (!entry || !this.objBaseUrl) return Promise.resolve(null);
    const url = `${this.objBaseUrl}/${entry.mesh}`;
    const p = fetchJsonWithCache<ObjMeshData>(url, { cacheFirst: true }).then((data) => {
      if (!data || !Array.isArray(data.parts)) {
        this.objMeshCache.delete(blockId);
        return null;
      }
      return data;
    });
    this.objMeshCache.set(blockId, p);
    return p;
  }

  getEntityTextureUrl(entityType: string): string | null {
    if (!this.entityManifest || !entityType) return null;
    const rel =
      this.entityManifest.textures[entityType] ??
      (entityType.includes(':') ? undefined : this.entityManifest.textures[`minecraft:${entityType}`]);
    if (!rel) return null;
    if (rel.startsWith('/') || rel.startsWith('http://') || rel.startsWith('https://')) return rel;
    return this.entityBaseUrl ? `${this.entityBaseUrl}/${rel}` : rel;
  }

  hasGeckoEntity(entityType: string): boolean {
    if (!this.entityManifest || !entityType) return false;
    return Boolean(
      this.entityManifest.gecko[entityType] ??
        (entityType.includes(':') ? undefined : this.entityManifest.gecko[`minecraft:${entityType}`]),
    );
  }

  loadGeckoEntityBundle(entityType: string): Promise<GeckoLoadedBundle | null> {
    const existing = this.entityGeckoBundleCache.get(entityType);
    if (existing) return existing;
    const entry =
      this.entityManifest?.gecko?.[entityType] ??
      (entityType.includes(':') ? undefined : this.entityManifest?.gecko?.[`minecraft:${entityType}`]);
    if (!entry || !this.entityBaseUrl) return Promise.resolve(null);

    const base = this.entityBaseUrl;
    const resolveUrl = (rel: string) =>
      rel.startsWith('/') || rel.startsWith('http://') || rel.startsWith('https://') ? rel : `${base}/${rel}`;

    const promise = (async (): Promise<GeckoLoadedBundle | null> => {
      try {
        const [geo, animation, texLoaded, glowLoaded] = await Promise.all([
          fetchJsonWithCache<unknown>(resolveUrl(entry.geo), { cacheFirst: true }),
          entry.animation
            ? fetchJsonWithCache<unknown>(resolveUrl(entry.animation), { cacheFirst: true })
            : Promise.resolve(null),
          loadImageWithCache(resolveUrl(entry.texture)),
          entry.glowmask
            ? loadImageWithCache(resolveUrl(entry.glowmask))
            : Promise.resolve({ img: null, objectUrl: null }),
        ]);
        if (!geo || !texLoaded.img) {
          if (texLoaded.objectUrl) URL.revokeObjectURL(texLoaded.objectUrl);
          if (glowLoaded.objectUrl) URL.revokeObjectURL(glowLoaded.objectUrl);
          this.entityGeckoBundleCache.delete(entityType);
          return null;
        }
        if (texLoaded.objectUrl) this.geckoObjectUrls.push(texLoaded.objectUrl);
        if (glowLoaded.objectUrl) this.geckoObjectUrls.push(glowLoaded.objectUrl);
        return {
          blockId: entityType,
          geo,
          animation: animation ?? null,
          textureImg: texLoaded.img,
          glowmaskImg: glowLoaded.img,
        };
      } catch {
        this.entityGeckoBundleCache.delete(entityType);
        return null;
      }
    })();

    this.entityGeckoBundleCache.set(entityType, promise);
    return promise;
  }

  private resolveQuestAssetUrl(rel: string | undefined): string | null {
    if (!rel) return null;
    if (rel.startsWith('/') || rel.startsWith('http://') || rel.startsWith('https://')) return rel;
    const cleanRel = rel.replace(/^\/+/, '');
    if (this.questAssetsBaseUrl) return `${this.questAssetsBaseUrl}/${cleanRel}`;
    if (this.manifest?.assetsBase) return `${this.manifest.assetsBase.replace(/\/+$/, '')}/quests/${cleanRel}`;
    if (this.manifest?.packId) return appPath(`assets/${this.manifest.packId}/quests/${cleanRel}`);
    return cleanRel;
  }

  getQuestBackgroundUrl(): string | null {
    return this.resolveQuestAssetUrl(this.questAssetsManifest?.background);
  }

  getQuestTextureUrl(resLoc: string | undefined): string | null {
    const textures = this.questAssetsManifest?.textures;
    if (!textures || !resLoc) return null;
    const trimmed = resLoc.trim();
    if (!trimmed) return null;

    const direct = textures[trimmed];
    if (direct) return this.resolveQuestAssetUrl(direct);

    const colon = trimmed.indexOf(':');
    const ns = colon > 0 ? trimmed.slice(0, colon) : 'minecraft';
    const rawPath = colon > 0 ? trimmed.slice(colon + 1) : trimmed;
    const strippedPath = rawPath.replace(/^textures\//, '').replace(/\.png$/i, '');

    const pathVariants = [
      rawPath,
      strippedPath,
      `textures/${strippedPath}`,
      `${strippedPath}.png`,
      `textures/${strippedPath}.png`,
    ];

    for (const p of pathVariants) {
      const hit = textures[`${ns}:${p}`] ?? (ns === 'minecraft' ? textures[p] : undefined);
      if (hit) return this.resolveQuestAssetUrl(hit);
    }
    return null;
  }

  private resolveGuiAssetUrl(rel: string | undefined): string | null {
    if (!rel) return null;
    if (rel.startsWith('/') || rel.startsWith('http://') || rel.startsWith('https://')) return rel;
    const cleanRel = rel.replace(/^\/+/, '');
    if (this.guiBaseUrl) return `${this.guiBaseUrl}/${cleanRel}`;
    if (this.manifest?.assetsBase) return `${this.manifest.assetsBase.replace(/\/+$/, '')}/${cleanRel}`;
    if (this.manifest?.packId) return appPath(`assets/${this.manifest.packId}/${cleanRel}`);
    return cleanRel;
  }

  private resolveGuiKey(resLoc: string): string | null {
    const textures = this.guiManifest?.textures;
    if (!textures || !resLoc) return null;
    const trimmed = resLoc.trim();
    if (!trimmed) return null;
    if (textures[trimmed]) return trimmed;
    const colon = trimmed.indexOf(':');
    const ns = colon > 0 ? trimmed.slice(0, colon) : 'minecraft';
    const rawPath = colon > 0 ? trimmed.slice(colon + 1) : trimmed;
    const cleanPath = rawPath.replace(/^\/+/, '');
    const stripped = cleanPath.replace(/^textures\//, '').replace(/\.png$/i, '');
    const variants = [
      cleanPath,
      cleanPath.endsWith('.png') ? cleanPath : `${cleanPath}.png`,
      `textures/${stripped}`,
      `textures/${stripped}.png`,
      `${stripped}`,
      `${stripped}.png`,
      `textures/gui/${stripped}`,
      `textures/gui/${stripped}.png`,
      `textures/guis/${stripped}`,
      `textures/guis/${stripped}.png`,
      `gui/${stripped}`,
      `gui/${stripped}.png`,
    ];
    for (const p of variants) {
      const key = `${ns}:${p}`;
      if (textures[key]) return key;
    }
    return null;
  }

  getGuiTextureUrl(resLoc: string | undefined): string | null {
    if (!resLoc) return null;
    const key = this.resolveGuiKey(resLoc);
    if (key) return this.resolveGuiAssetUrl(this.guiManifest?.textures[key]);
    return null;
  }

  getGuiTextureSize(resLoc: string | undefined): [number, number] | null {
    if (!resLoc) return null;
    const key = this.resolveGuiKey(resLoc);
    if (!key) return null;
    const size = this.guiManifest?.sizes?.[key];
    return size && size.length === 2 ? [size[0], size[1]] : null;
  }

  getLiveIconUrl(itemId: string): string | null {
    if (!this.manifest?.liveIconEndpoint) return null;
    const [ns, name] = itemId.split(':');
    if (!ns || !name) return null;
    return `${this.manifest.liveIconEndpoint}/${encodeURIComponent(ns)}/${encodeURIComponent(name)}.png`;
  }
}

export const clientAssets = new ClientAssetRegistry();
