/**
 * 物品目录与图标图集（复用 web-modpacks 内容包，PLAN §6）。
 *
 * 内容包目录结构（由 web-modpacks/tools/build-items.ts 生成）：
 *   index/items.json   { items: [{ id, name, nameZh, mod, icon… }] }
 *   index/icons.json   { version, size, cell, tile, count, atlases: [...], icons: { id: {a,x,y} } }
 *   index/icons-0.png  图集（按 cell 网格切片）
 *
 * 本模块只保留「id / 名称 / 模组」三元组，图标交给前端用 CSS 精灵图裁切。
 */
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';

export interface CatalogItem {
  id: string;
  name: string;
  nameZh: string;
  mod: string;
}

export interface IconAtlasMeta {
  version: string;
  size: number;
  cell: number;
  tile: number;
  count: number;
  atlases: string[];
  baseUrl: string;
}

export interface CatalogInfo {
  packId: string;
  packName: string;
  packDir: string | null;
  itemCount: number;
  atlas: IconAtlasMeta | null;
}

interface RawPackItem {
  id: string;
  name?: string;
  nameZh?: string;
  mod?: string;
  icon?: unknown;
}

export class Catalog {
  private items: CatalogItem[] = [];
  private byId = new Map<string, CatalogItem>();
  /** 搜索用小写缓存：id + 中英文名拼在一起 */
  private haystack: string[] = [];
  private atlasMeta: IconAtlasMeta | null = null;
  private atlasJson: Buffer | null = null;
  readonly info: CatalogInfo;

  /** 无内容包模式（纯静态部署 / 只做 MCSM 的 bridge）：不读任何物品/图标文件。 */
  static disabled(): Catalog {
    const c = new Catalog(null, '', '');
    c.items = [];
    c.byId = new Map();
    return c;
  }

  private constructor(packDir: string | null, packId: string, packName: string) {
    this.info = { packId, packName, packDir, itemCount: 0, atlas: null };
  }

  static async load(opts: { packDir?: string | null; packId?: string } = {}): Promise<Catalog> {
    const found = await resolvePackDir(opts.packDir);
    const catalog = new Catalog(found?.dir ?? null, found?.packId ?? opts.packId ?? 'none', found?.packName ?? '未找到内容包');
    if (!found) {
      catalog.items = [];
      return catalog;
    }
    try {
      const raw = await fsp.readFile(path.join(found.dir, 'items.json'), 'utf8');
      const parsed = JSON.parse(raw) as { items?: RawPackItem[] };
      const list = parsed.items ?? [];
      catalog.items = list.map((it) => ({
        id: it.id,
        name: it.name ?? it.id,
        nameZh: it.nameZh ?? it.name ?? it.id,
        mod: it.mod ?? it.id.split(':')[0],
      }));
      catalog.byId = new Map(catalog.items.map((i) => [i.id, i]));
      catalog.haystack = catalog.items.map((i) => `${i.id}\u0000${i.name}\u0000${i.nameZh}`.toLowerCase());
      catalog.info.itemCount = catalog.items.length;
    } catch (err) {
      console.warn(`[catalog] 读取 items.json 失败：${(err as Error).message}`);
    }

    try {
      const iconsRaw = await fsp.readFile(path.join(found.dir, 'icons.json'));
      const meta = JSON.parse(iconsRaw.toString('utf8')) as Omit<IconAtlasMeta, 'baseUrl'>;
      catalog.atlasMeta = { ...meta, baseUrl: '/api/catalog/atlas' };
      catalog.atlasJson = iconsRaw;
      // 只在 /api/catalog/atlas.json 里返回完整 icons 映射；config/health 里去掉，
      // 否则每次请求都要传 2MB。
      const meta2 = catalog.atlasMeta;
      catalog.info.atlas = {
        version: meta2.version,
        size: meta2.size,
        cell: meta2.cell,
        tile: meta2.tile,
        count: meta2.count,
        atlases: meta2.atlases,
        baseUrl: meta2.baseUrl,
      };
    } catch {
      catalog.atlasMeta = null;
    }
    return catalog;
  }

  get size(): number {
    return this.items.length;
  }

  get(id: string): CatalogItem | undefined {
    return this.byId.get(id);
  }

  /** 名称查询：先精确 id，再按 id 前缀。 */
  lookup(ids: string[]): Map<string, CatalogItem> {
    const out = new Map<string, CatalogItem>();
    for (const id of ids) {
      const hit = this.byId.get(id);
      if (hit) out.set(id, hit);
    }
    return out;
  }

  search(query: string, limit = 60, offset = 0): CatalogItem[] {
    const q = query.trim().toLowerCase();
    if (!q) return this.items.slice(offset, offset + limit);
    const terms = q.split(/\s+/).filter(Boolean);
    const out: CatalogItem[] = [];
    for (let i = 0; i < this.items.length; i++) {
      const hay = this.haystack[i];
      let ok = true;
      for (const t of terms) {
        if (!hay.includes(t)) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      out.push(this.items[i]);
      if (out.length >= offset + limit) break;
    }
    return out.slice(offset, offset + limit);
  }

  /** 排好序的前 N 个（首屏用）。 */
  head(limit = 200): CatalogItem[] {
    return this.items.slice(0, limit);
  }

  iconAtlasJson(): Buffer | null {
    return this.atlasJson;
  }

  /** 读图集 PNG。index 越界返回 null。 */
  async atlasPng(index: number): Promise<Buffer | null> {
    const meta = this.atlasMeta;
    if (!meta || !this.info.packDir) return null;
    const name = meta.atlases[index];
    if (!name || name.includes('/') || name.includes('..')) return null;
    try {
      return await fsp.readFile(path.join(this.info.packDir, name));
    } catch {
      return null;
    }
  }
}

interface FoundPack {
  dir: string;
  packId: string;
  packName: string;
}

/** 依次找：显式目录 → 注册表默认包 → 任意包。 */
export async function resolvePackDir(explicit?: string | null): Promise<FoundPack | null> {
  const candidates: string[] = [];
  if (explicit) candidates.push(path.resolve(explicit));

  const roots = [
    path.resolve(import.meta.dirname, '..', '..'), // web-modpacks/
    path.resolve(import.meta.dirname, '..'), // save-editor/
  ];
  for (const root of roots) {
    candidates.push(path.join(root, 'data', 'packs'));
  }

  for (const cand of candidates) {
    const found = await pickPack(cand);
    if (found) return found;
  }
  return null;
}

async function pickPack(dir: string): Promise<FoundPack | null> {
  // dir 可能本身就是 index 目录
  if (await exists(path.join(dir, 'items.json'))) {
    const packJson = await readJson(path.join(dir, '..', 'index', 'pack.json')).catch(() => null);
    return { dir, packId: path.basename(path.dirname(dir)), packName: (packJson?.name as string) ?? path.basename(path.dirname(dir)) };
  }
  const packsRoot = path.join(dir);
  if (!(await exists(packsRoot))) return null;

  let preferred: string | null = null;
  try {
    const registry = await readJson(path.join(packsRoot, 'registry.json'));
    if (registry && typeof registry.default === 'string') preferred = registry.default;
  } catch {
    /* 没有 registry */
  }
  let ids: string[] = [];
  try {
    ids = (await fsp.readdir(packsRoot, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return null;
  }
  const order = preferred ? [preferred, ...ids.filter((i) => i !== preferred)] : ids;
  for (const id of order) {
    const indexDir = path.join(packsRoot, id, 'index');
    if (await exists(path.join(indexDir, 'items.json'))) {
      const packJson = await readJson(path.join(indexDir, 'pack.json')).catch(() => null);
      return { dir: indexDir, packId: id, packName: (packJson?.name as string) ?? id };
    }
  }
  return null;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

async function readJson(p: string): Promise<any> {
  return JSON.parse(await fsp.readFile(p, 'utf8'));
}

export function catalogName(catalog: Catalog, id: string): string {
  const hit = catalog.get(id);
  if (!hit) return id;
  return hit.nameZh || hit.name || id;
}

export { fs };
