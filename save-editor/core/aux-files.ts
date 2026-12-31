/**
 * 世界根下「非 region」小文件的统一读写。
 *
 * 目录 / zip / 浏览器文件夹走 WorldStorage 的 list/read；
 * MCSM 远程模式只按需拉 region，WorldStorage.list 只认识 region 目录，
 * 所以远程实现额外提供 listAuxDir/readAux（bridge 的 files/list + files/download）。
 *
 * ftbchunks 领地、entities/ 掉落物扫描都走这里，避免每个功能各写一份兼容分支。
 */
import { joinRel, type AuxFileStorage, type DirEntry } from './storage.ts';
import type { World } from './world.ts';

export interface AuxDirListing {
  /** 目录是否存在（zip 里可能没有目录条目，所以用「有子项」兜底判断） */
  exists: boolean;
  entries: DirEntry[];
}

/** 列世界根下的目录；不存在时 exists=false 而不是抛错。 */
export async function listAuxDir(
  world: World,
  rel: string,
  opts: { sizes?: boolean } = {},
): Promise<AuxDirListing> {
  const aux = world.environment as Partial<AuxFileStorage>;
  if (aux.listAuxDir) {
    const entries = await aux.listAuxDir(rel).catch(() => null);
    return { exists: !!entries && entries.length > 0, entries: entries ?? [] };
  }
  // zip 来源不一定有目录条目（exists 会假阴性），所以先列一遍再判存在
  const entries = await world.listStorage(rel, opts).catch(() => [] as DirEntry[]);
  if (entries.length > 0) return { exists: true, entries };
  const exists = await world.existsRel(rel).catch(() => false);
  return { exists, entries };
}

/** 读世界根下的任意文件（远程走 bridge 直读，不占 region 的下载限速）。 */
export async function readAux(world: World, rel: string): Promise<Uint8Array> {
  const aux = world.environment as Partial<AuxFileStorage>;
  return aux.readAux ? aux.readAux(rel) : world.readRel(rel);
}

/** 判断世界根下的非 region 文件是否存在（远程优先走 listAuxDir，避免被 region 索引误判）。 */
export async function existsAux(world: World, rel: string): Promise<boolean> {
  const aux = world.environment as Partial<AuxFileStorage>;
  if (aux.existsAux) return aux.existsAux(rel).catch(() => false);
  if (aux.listAuxDir) {
    const clean = rel.replace(/^\/+|\/+$/g, '');
    const cut = clean.lastIndexOf('/');
    const dir = cut < 0 ? '' : clean.slice(0, cut);
    const name = cut < 0 ? clean : clean.slice(cut + 1);
    const entries = await aux.listAuxDir(dir).catch(() => null);
    return !!entries?.some((e) => e.name === name);
  }
  return world.existsRel(rel).catch(() => false);
}

/**
 * 读服务器根目录下的单文件（如 usernamecache.json / usercache.json）。
 * Forge / NeoForge / Spigot / Paper 服务器里这些文件位于 /world 的上一级目录（实例根目录 /）。
 */
export async function readServerRootFile(world: World, filename: string): Promise<Uint8Array | null> {
  const safe = filename.replace(/^\/+/, '');
  if (!safe || safe.includes('/') || safe.includes('\\') || safe.includes('..')) return null;
  const aux = world.environment as Partial<AuxFileStorage>;
  if (aux.readServerRoot) {
    const hit = await aux.readServerRoot(safe).catch(() => null);
    if (hit) return hit;
  }
  // 兜底：也在世界根目录里找一次（部分单机/自定义布局放在 world/ 下）
  const rel = joinRel(world.meta.worldRoot, safe);
  try {
    return await readAux(world, rel);
  } catch {
    return null;
  }
}

/** 读文本（SNBT / JSON 配置）。 */
export async function readAuxText(world: World, rel: string): Promise<string> {
  return new TextDecoder().decode(await readAux(world, rel));
}

/** 列目录里的文件（可按后缀过滤），返回相对世界根的路径。 */
export async function listAuxFiles(
  world: World,
  dir: string,
  suffix?: string,
  opts: { sizes?: boolean } = {},
): Promise<{ dirExists: boolean; files: { name: string; rel: string; size: number }[] }> {
  const listed = await listAuxDir(world, dir, opts);
  const files = listed.entries
    .filter((e) => !e.isDirectory && (!suffix || e.name.toLowerCase().endsWith(suffix)))
    .map((e) => ({ name: e.name, rel: joinRel(dir, e.name), size: e.size }));
  return { dirExists: listed.exists, files };
}
