/**
 * 浏览器端内容包资源：名称、方块外观、材质图集。
 *
 * 这些是**静态资源**（`/pack/*`），与存档数据无关；
 * 生产环境里由 CDN/nginx 直接下发，不经过任何业务服务端。
 *
 * 内容包支持两种布局：
 *  1. 新版 shards（`tools/split-pack.ts` 生成）：原版 base + 每个模组一个 shard，
 *     全部 JSON 预压成 brotli，由服务端 `content-encoding: br` 下发；
 *     方块按 id→模组索引**按需加载**（chipped / rechiseled 只有真用到才下）。
 *  2. 旧版单体 `items.json` / `blocks.json`：没有 shards 时自动回退。
 */
import { ensurePackBase, onPackBaseChange, packUrl } from '../pack/pack-base';
import type { BlockVisual, RenderAssets, TextureRect, PackAtlas } from '../../../core/render.ts';
import { AE2_CABLE_TEXTURE_KEYS } from '../three/ae2-cables';

export interface ItemMeta {
  id: string;
  name?: string;
  nameZh?: string;
  mod?: string;
  modName?: string;
  hidden?: boolean;
  icon?: unknown;
}

export interface ShardManifest {
  version: number;
  pack: string;
  generatedAt: string;
  base: { mod: string; items: number; blocks: number; files: { items: string; blocks: string } };
  search: { items: number; file: string };
  blocksIndex: { entries: number; file: string };
  mods: {
    id: string;
    items: number;
    blocks: number;
    itemFile?: string;
    blockFile?: string;
  }[];
  totals: { items: number; blocks: number };
}

// 素材按 MC 版本分目录（/pack/<版本>/），由 pack-base 解析，这里只取根
function shardRoot(): string {
  return packUrl('shards');
}

/** 静态资源返回 HTML 通常是「服务端版本过旧 / 没部署 /pack 目录」，给出可操作的提示。 */
function assertJsonResponse(res: Response, url: string): void {
  const type = res.headers.get('content-type') ?? '';
  if (!res.ok) {
    throw new Error(`${url} 加载失败：HTTP ${res.status}${type.includes('html') ? '（服务端没有这个静态资源路由，请重启或部署最新版本）' : ''}`);
  }
  if (!type.includes('json')) {
    throw new Error(
      `${url} 返回的是 ${type || '未知类型'} 而不是 JSON。<br>` +
        '多半是服务端版本过旧（缺 /pack 路由），或静态站点没给 .br 文件配 `content-encoding: br`。' +
        '请重启服务 / 检查静态层配置后再试。',
    );
  }
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  assertJsonResponse(res, url);
  return (await res.json()) as T;
}

export class LocalPack {
  private itemsById: Map<string, ItemMeta> | null = null;
  private itemsList: ItemMeta[] | null = null;
  private blocks: Map<string, BlockVisual> | null = null;
  private atlas: PackAtlas | null = null;
  /** 方块 id → 模组（shards 布局；base 里的方块不在表里） */
  private blockIndex = new Map<string, string>();
  private manifest: ShardManifest | null = null;
  private manifestTried = false;
  private manifestLoading: Promise<ShardManifest | null> | null = null;
  private itemsLoading: Promise<void> | null = null;
  private blocksLoading: Promise<void> | null = null;
  private modLoading = new Map<string, Promise<void>>();

  constructor() {
    // 切版本时自动失效，不用每个调用点自己判断
    onPackBaseChange(() => this.reset());
  }

  /** 素材根目录变了（切到别的 MC 版本）：把所有缓存清掉，下次用到再按新目录拉。 */
  reset(): void {
    this.itemsById = null;
    this.itemsList = null;
    this.blocks = null;
    this.atlas = null;
    this.blockIndex = new Map();
    this.manifest = null;
    this.manifestTried = false;
    this.manifestLoading = null;
    this.itemsLoading = null;
    this.blocksLoading = null;
    this.modLoading.clear();
  }
  /** 已加载的模组方块 shard（调试/统计用） */
  readonly loadedMods = new Set<string>();

  /** 读 shards 清单；老内容包没有 shards → null（回退单体文件）。 */
  private async loadManifest(): Promise<ShardManifest | null> {
    if (this.manifestTried) return this.manifest;
    if (this.manifestLoading) return this.manifestLoading;
    this.manifestLoading = (async () => {
      try {
        await ensurePackBase();
        const res = await fetch(`${shardRoot()}/manifest.json`, { cache: 'no-cache' });
        if (!res.ok) return null;
        const data = (await res.json()) as ShardManifest;
        if (!data?.base?.files?.blocks || !data?.search?.file) return null;
        this.manifest = data;
        return data;
      } catch {
        return null;
      } finally {
        this.manifestTried = true;
        this.manifestLoading = null;
      }
    })();
    return this.manifestLoading;
  }

  private shardUrl(file: string, manifest: ShardManifest): string {
    return `${shardRoot()}/${file}?v=${encodeURIComponent(manifest.generatedAt)}`;
  }

  /** 带素材包版本号的 atlas.png URL：素材未重打包时 URL 不变，继续命中浏览器 7 天强缓存。 */
  getAtlasUrl(): string {
    const base = packUrl('atlas.png');
    if (this.manifest?.generatedAt) {
      return `${base}?v=${encodeURIComponent(this.manifest.generatedAt)}`;
    }
    return base;
  }

  async ensureItems(): Promise<void> {
    if (this.itemsById) return;
    if (this.itemsLoading) return this.itemsLoading;
    this.itemsLoading = (async () => {
      const manifest = await this.loadManifest();
      if (!manifest) {
        // 旧布局：整包 items.json
        const data = await getJson<{ items: ItemMeta[] }>(packUrl('items.json'));
        this.itemsList = data.items;
        this.itemsById = new Map(data.items.map((i) => [i.id, i]));
        return;
      }
      // 新版：0.37MB 的瘦索引（id / en / zh / mod），够搜索与名称展示；
      // 完整物品元数据（icon 等）在 mods/<mod>.items.json.br，按需再拉。
      const data = await getJson<{ items: [string, string, string, string][] }>(this.shardUrl(manifest.search.file, manifest));
      const list = data.items.map(([id, name, nameZh, mod]) => ({ id, name, nameZh, mod }));
      this.itemsList = list;
      this.itemsById = new Map(list.map((i) => [i.id, i]));
    })();
    try {
      await this.itemsLoading;
    } finally {
      this.itemsLoading = null;
    }
  }

  /**
   * 按需拉某个模组的完整物品元数据（图标层等）。
   * 当前编辑器只用名称/图标图集，但给 3D/其它消费者留了口子；
   * 找不到 shard 时静默忽略，不影响搜索。
   */
  async ensureItemMod(mod: string): Promise<void> {
    const manifest = await this.loadManifest();
    if (!manifest) return;
    const entry = manifest.mods.find((m) => m.id === mod);
    if (!entry?.itemFile) return;
    const key = `items:${mod}`;
    const running = this.modLoading.get(key);
    if (running) return running;
    const task = (async () => {
      try {
        await this.ensureItems();
        const data = await getJson<{ items: ItemMeta[] }>(this.shardUrl(entry.itemFile!, manifest));
        for (const meta of data.items) {
          const prev = this.itemsById!.get(meta.id);
          if (prev) this.itemsById!.set(meta.id, { ...prev, ...meta });
          else this.itemsById!.set(meta.id, meta);
        }
      } catch {
        /* 可选增强：失败不影响主流程 */
      } finally {
        this.modLoading.delete(key);
      }
    })();
    this.modLoading.set(key, task);
    return task;
  }

  async ensureBlocks(): Promise<void> {
    if (this.blocks && this.atlas) return;
    if (this.blocksLoading) return this.blocksLoading;
    this.blocksLoading = (async () => {
      const manifest = await this.loadManifest();
      if (!manifest) {
        // 旧布局：整包 blocks.json + atlas.json
        const [b, a] = await Promise.all([fetch(packUrl('blocks.json')), fetch(packUrl('atlas.json'))]);
        assertJsonResponse(b, packUrl('blocks.json'));
        assertJsonResponse(a, packUrl('atlas.json'));
        const blocksObj = (await b.json()) as Record<string, BlockVisual>;
        this.blocks = new Map(Object.entries(blocksObj));
        this.atlas = (await a.json()) as PackAtlas;
        return;
      }
      // 新版：原版 base（约 44KB br）+ id→模组索引 + 材质图集，模组 shard 用到才下
      // atlas.json 复用 shards/manifest.json 的 generatedAt（只在素材包重打时变化，UI 发版不触发重下）
      const atlasJsonUrl = `${packUrl('atlas.json')}?v=${encodeURIComponent(manifest.generatedAt)}`;
      const [base, index, atlas] = await Promise.all([
        getJson<{ blocks: Record<string, BlockVisual> }>(this.shardUrl(manifest.base.files.blocks, manifest)),
        getJson<{ byMod: Record<string, string> }>(this.shardUrl(manifest.blocksIndex.file, manifest)),
        getJson<PackAtlas>(atlasJsonUrl),
      ]);
      this.blocks = new Map(Object.entries(base.blocks));
      this.blockIndex = new Map(Object.entries(index.byMod));
      this.atlas = atlas;
    })();
    try {
      await this.blocksLoading;
    } finally {
      this.blocksLoading = null;
    }
  }

  /** 按需加载某个模组的方块 shard，并并入统一 blocks 表。 */
  async ensureBlockMod(mod: string): Promise<void> {
    if (this.loadedMods.has(mod)) return;
    const running = this.modLoading.get(`blocks:${mod}`);
    if (running) return running;
    const manifest = await this.loadManifest();
    if (!manifest) return;
    const entry = manifest.mods.find((m) => m.id === mod);
    if (!entry?.blockFile) return;
    const task = (async () => {
      await this.ensureBlocks();
      const data = await getJson<{ blocks: Record<string, BlockVisual> }>(this.shardUrl(entry.blockFile!, manifest));
      for (const [id, visual] of Object.entries(data.blocks)) this.blocks!.set(id, visual);
      this.loadedMods.add(mod);
    })();
    this.modLoading.set(`blocks:${mod}`, task);
    try {
      await task;
    } finally {
      this.modLoading.delete(`blocks:${mod}`);
    }
  }

  async lookup(ids: string[]): Promise<Record<string, ItemMeta>> {
    await this.ensureItems();
    const out: Record<string, ItemMeta> = {};
    for (const id of ids) {
      const meta = this.itemsById!.get(id);
      if (meta) out[id] = meta;
    }
    return out;
  }

  async search(q: string, limit: number): Promise<{ total: number; items: ItemMeta[] }> {
    await this.ensureItems();
    const query = q.trim().toLowerCase();
    const all = this.itemsList!;
    if (!query) return { total: all.length, items: all.slice(0, limit) };
    const hits = all.filter(
      (i) => i.id.toLowerCase().includes(query) || (i.name ?? '').toLowerCase().includes(query) || (i.nameZh ?? '').includes(query),
    );
    return { total: hits.length, items: hits.slice(0, limit) };
  }

  /** 同步版：shards 布局下查 id→模组索引（已知即 true，不必等 shard 下载）。 */
  hasBlockSync(id: string): boolean {
    if (!this.blocks) return true;
    return this.blocks.has(id) || this.blockIndex.has(id);
  }

  async hasBlock(id: string): Promise<boolean> {
    try {
      await this.ensureBlocks();
    } catch {
      return false;
    }
    return this.hasBlockSync(id);
  }

  async assets(ids: string[]): Promise<RenderAssets> {
    await this.ensureBlocks();
    const missingByMod = new Map<string, string[]>();
    let missing = 0;
    for (const id of ids) {
      if (id === 'ae2:cable_bus') continue;
      if (this.blocks!.has(id)) continue;
      const mod = this.blockIndex.get(id);
      if (!mod) {
        missing++;
        continue;
      }
      const list = missingByMod.get(mod) ?? [];
      list.push(id);
      missingByMod.set(mod, list);
    }
    if (missingByMod.size) {
      // chipped / rechiseled 等大模组只在这里、且只有 region 真用到了才下载
      await Promise.all([...missingByMod.keys()].map((mod) => this.ensureBlockMod(mod)));
    }
    const blocks: Record<string, BlockVisual> = {};
    const texKeys = new Set<string>();
    let hasCableBus = false;
    for (const id of ids) {
      if (id === 'ae2:cable_bus') {
        hasCableBus = true;
        continue;
      }
      const v = this.blocks!.get(id);
      if (!v) {
        missing++;
        continue;
      }
      blocks[id] = v;
      for (const key of Object.values(v.faces ?? {})) texKeys.add(key);
      for (const el of v.elements ?? []) for (const f of Object.values(el.faces ?? {})) texKeys.add(f.texture);
    }
    if (hasCableBus) {
      for (const k of AE2_CABLE_TEXTURE_KEYS) texKeys.add(k);
    }
    texKeys.add('__missing');
    const textures: Record<string, TextureRect> = {};
    for (const key of texKeys) {
      const rect = hasCableBus && key.startsWith('ae2:part/') ? this.atlas!.textures[key] : (this.atlas!.textures[key] ?? this.atlas!.textures['__missing']);
      if (rect) textures[key] = rect;
    }
    return { atlasSize: this.atlas!.size, atlasUrl: this.getAtlasUrl(), blocks, textures, missing };
  }

  /** atlas.json 是图标图集元数据（物品图标），与方块材质图集不是一回事。 */
  async atlasMeta(): Promise<unknown> {
    const res = await fetch('/api/catalog/atlas.json');
    assertJsonResponse(res, '/api/catalog/atlas.json');
    return res.json();
  }
}
