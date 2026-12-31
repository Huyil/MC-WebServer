/**
 * 存档来源抽象：本地目录 / zip / 单个 .mca。
 *
 * 上层（World / 编辑会话）只认「相对路径 + 读/写」，不关心底下是目录还是压缩包。
 */
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';

import { ZipReader, ZipFormatError } from '../core/anvil/zip.ts';

import {
  assertSafeRel,
  mapLimit,
  StorageError,
  type DirEntry,
  type ListOptions,
  type WorldStorage,
} from '../core/storage.ts';

export { assertSafeRel, mapLimit, StorageError, ZipFormatError };
export type { DirEntry, ListOptions, WorldStorage };

export class DirStorage implements WorldStorage {
  readonly kind = 'dir' as const;
  readonly canWrite = true;
  constructor(readonly root: string) {}

  get label() {
    return this.root;
  }

  private resolve(rel: string): string {
    const safe = assertSafeRel(rel);
    const abs = path.resolve(this.root, safe);
    const rootWithSep = this.root.endsWith(path.sep) ? this.root : this.root + path.sep;
    if (abs !== this.root && !abs.startsWith(rootWithSep)) {
      throw new StorageError(`路径越界：${rel}`);
    }
    return abs;
  }

  async list(dir: string, opts: ListOptions = {}): Promise<DirEntry[]> {
    const abs = this.resolve(dir);
    const ents = await fsp.readdir(abs, { withFileTypes: true });
    const visible = ents.filter((e) => !e.name.startsWith('.'));
    if (!opts.sizes) {
      return visible.map((e) => ({ name: e.name, isDirectory: e.isDirectory(), size: -1 }));
    }
    const stats = await mapLimit(visible, 16, async (e) => {
      if (e.isDirectory()) return { size: 0, mtimeMs: undefined as number | undefined };
      try {
        const st = await fsp.stat(path.join(abs, e.name));
        return { size: st.size, mtimeMs: Math.round(st.mtimeMs) };
      } catch {
        return { size: 0, mtimeMs: undefined };
      }
    });
    return visible.map((e, i) => ({ name: e.name, isDirectory: e.isDirectory(), size: stats[i].size, mtimeMs: stats[i].mtimeMs }));
  }

  async read(rel: string): Promise<Uint8Array> {
    return fsp.readFile(this.resolve(rel));
  }

  async exists(rel: string): Promise<boolean> {
    try {
      await fsp.access(this.resolve(rel));
      return true;
    } catch {
      return false;
    }
  }

  async write(rel: string, data: Uint8Array): Promise<void> {
    const abs = this.resolve(rel);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    await fsp.writeFile(tmp, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    // 原子替换：先落临时文件再 rename，避免写一半断电留下残档
    await fsp.rename(tmp, abs);
  }

  async stat(rel: string) {
    try {
      const st = await fsp.stat(this.resolve(rel));
      return { size: st.size, mtimeMs: st.mtimeMs };
    } catch {
      return null;
    }
  }

  /** 读取服务器根目录单文件：先查当前目录，再查父目录（适配打开 .../server/world 时读 .../server/usernamecache.json）。 */
  async readServerRoot(filename: string): Promise<Uint8Array | null> {
    if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..')) return null;
    for (const candidate of [path.join(this.root, filename), path.join(path.dirname(this.root), filename)]) {
      try {
        return await fsp.readFile(candidate);
      } catch {
        /* 试下一个 */
      }
    }
    return null;
  }
}

/**
 * zip 存档来源。中央目录一次性读入，成员内容按需解压。
 * 写回不直接改 zip（会破坏原压缩包），导出走 zip 重打包。
 */
export class ZipStorage implements WorldStorage {
  readonly kind = 'zip' as const;
  readonly canWrite = false;
  private reader: ZipReader;
  private dirSet: Set<string>;
  private fileSet: Set<string>;

  private constructor(
    readonly filePath: string,
    reader: ZipReader,
  ) {
    this.reader = reader;
    this.dirSet = new Set(reader.directories());
    this.fileSet = new Set(reader.files());
  }

  static async open(filePath: string): Promise<ZipStorage> {
    const buf = await fsp.readFile(filePath);
    return new ZipStorage(path.resolve(filePath), ZipReader.open(new Uint8Array(buf)));
  }

  get label() {
    return this.filePath;
  }

  get size(): number {
    return this.reader.buf.length;
  }

  async list(dir: string): Promise<DirEntry[]> {
    const prefix = assertSafeRel(dir) ? `${assertSafeRel(dir)}/` : '';
    const seen = new Set<string>();
    const out: DirEntry[] = [];
    for (const name of this.fileSet) {
      if (!name.startsWith(prefix)) continue;
      const rest = name.slice(prefix.length);
      const slash = rest.indexOf('/');
      const child = slash < 0 ? rest : rest.slice(0, slash);
      if (!child || seen.has(child)) continue;
      seen.add(child);
      const isDir = slash >= 0;
      const full = prefix + child;
      out.push({
        name: child,
        isDirectory: isDir,
        size: isDir ? 0 : this.reader.get(name)?.uncompressedSize ?? 0,
      });
    }
    return out;
  }

  async read(rel: string): Promise<Uint8Array> {
    const name = assertSafeRel(rel);
    if (!this.fileSet.has(name)) throw new StorageError(`zip 中不存在 ${rel}`);
    return Buffer.from(this.reader.read(name));
  }

  async exists(rel: string): Promise<boolean> {
    const name = assertSafeRel(rel);
    return this.fileSet.has(name) || this.dirSet.has(name);
  }

  async write(): Promise<void> {
    throw new StorageError('zip 来源不支持直接写回，请使用「导出 zip」或「导出修改过的 region」');
  }

  async stat(rel: string) {
    const e = this.reader.get(assertSafeRel(rel));
    return e ? { size: e.uncompressedSize, mtimeMs: 0 } : null;
  }

  /** 导出用：原始压缩字节（未修改成员原样复制）。 */
  rawEntry(rel: string) {
    const name = assertSafeRel(rel);
    const entry = this.reader.get(name);
    if (!entry) throw new StorageError(`zip 中不存在 ${rel}`);
    return { entry, raw: this.reader.rawData(entry) };
  }

  entries() {
    return this.reader.entries;
  }
}

export type OpenedStorage = { storage: WorldStorage; isZip: boolean };

/** 打开一个路径：目录 / zip。单文件 .mca 由调用方单独处理。 */
export async function openStorage(target: string): Promise<WorldStorage> {
  const abs = path.resolve(target);
  let st: fs.Stats;
  try {
    st = await fsp.stat(abs);
  } catch {
    throw new StorageError(`路径不存在：${target}`);
  }
  if (st.isDirectory()) return new DirStorage(abs);
  if (st.isFile()) {
    if (/\.zip$/i.test(abs)) return ZipStorage.open(abs);
    if (/\.mca$/i.test(abs)) throw new StorageError('单个 .mca 请走「单区域」打开方式');
  }
  throw new StorageError(`不支持的文件类型：${target}（仅支持目录 / .zip / .mca）`);
}

export async function fileExists(abs: string): Promise<boolean> {
  try {
    await fsp.access(abs);
    return true;
  } catch {
    return false;
  }
}

