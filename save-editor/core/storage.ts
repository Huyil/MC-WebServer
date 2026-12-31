/**
 * 存档来源抽象（纯接口，Node 与浏览器各有一份实现）。
 *
 * 上层 World / ScanService / EditSession 只认「相对路径 + 读/写」，
 * 不关心底下是本地目录、zip，还是浏览器里用户选中的文件夹。
 */

export interface DirEntry {
  name: string;
  isDirectory: boolean;
  /** 大小；-1 表示未取（避免在大目录上逐个 stat 拖慢打开速度） */
  size: number;
  /** 修改时间（ms）；未取时为 undefined */
  mtimeMs?: number;
}

export interface ListOptions {
  /** 是否读取文件大小。默认为 false：DrvFs/网络盘上逐个 stat 极慢。 */
  sizes?: boolean;
}

export interface WorldStorage {
  readonly kind: 'dir' | 'zip' | 'fs-access' | 'remote';
  /** 给用户看的来源描述（路径 / 目录名）。 */
  readonly label: string;
  readonly canWrite: boolean;
  list(dir: string, opts?: ListOptions): Promise<DirEntry[]>;
  read(rel: string): Promise<Uint8Array>;
  exists(rel: string): Promise<boolean>;
  write(rel: string, data: Uint8Array): Promise<void>;
  stat(rel: string): Promise<{ size: number; mtimeMs: number } | null>;
}

/** zip 来源额外提供成员列表（找 level.dat 用）。 */
export interface ArchiveStorage extends WorldStorage {
  entries(): { name: string }[];
}

/**
 * 远程来源（MCSM）的额外能力：读世界根下任意小文件（ftbchunks / ftbteams 的 .snbt）。
 *
 * 远程模式只按需拉 region，WorldStorage.list/exists 只认识 region 目录；
 * 队伍领地这类「几十个几 KB 的配置」走 bridge 的 files/list + files/download 更直接。
 * 返回 null 表示目录不存在（不是空目录）。
 */
export interface AuxFileStorage extends WorldStorage {
  listAuxDir(dir: string): Promise<DirEntry[] | null>;
  readAux(rel: string): Promise<Uint8Array>;
  /** 可选：读服务器根目录下的单文件（例如 /usernamecache.json、/usercache.json，通常在 world/ 上一级） */
  readServerRoot?(filename: string): Promise<Uint8Array | null>;
  /** 可选：判断非 region 路径是否存在（例如 playerdata/<uuid>.dat_old / .dat_bak） */
  existsAux?(rel: string): Promise<boolean>;
}

export class StorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageError';
  }
}

/** 防路径穿越：拒绝绝对路径、`..` 段、Windows 盘符。 */
export function assertSafeRel(rel: string): string {
  const norm = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm) return '';
  if (/^[a-zA-Z]:/.test(norm)) throw new StorageError(`非法路径（盘符）：${rel}`);
  const segs = norm.split('/');
  for (const s of segs) {
    if (s === '..') throw new StorageError(`非法路径（..）：${rel}`);
  }
  return segs.filter((s) => s && s !== '.').join('/');
}

/** 并发受限的 map。 */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

export function joinRel(...parts: Array<string | undefined | null>): string {
  return parts
    .filter((p): p is string => typeof p === 'string' && p !== '')
    .map((p) => p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');
}
