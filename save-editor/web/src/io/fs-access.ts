/**
 * 浏览器「虚拟工作目录」：把用户选中的文件夹（或 OPFS）当作存档根目录。
 *
 * 与 Node 版 `WorldStorage` 接口保持一致，方便 core 直接复用。
 *
 * 写回策略（浏览器没有服务端的 rename(2)，但 Chromium 的 move() 可以覆盖同名文件）：
 *   1. 需要时先把原文件复制成 `name.bak`（只在不存在时创建）；
 *   2. 数据写到 `name.tmp-<随机>`；
 *   3. `tmp.move(name)` 原子替换；失败则退化为 remove + move。
 *
 * 权限：`showDirectoryPicker({mode:'readwrite'})` 会在选择时申请；已保存的 handle
 * 每次会话仍需 `requestPermission()`（用户手势触发），由 UI 层负责。
 */

export interface VfsEntry {
  name: string;
  isDirectory: boolean;
  /** -1 = 未读取（大目录里逐个 getFile 很慢） */
  size: number;
  mtimeMs?: number;
}

export interface VfsStat {
  size: number;
  mtimeMs: number;
}

/** File System Access 的最小类型（TS 的 lib.dom 里 move/values 还不全）。 */
interface DirHandle {
  kind: 'directory';
  name: string;
  entries(): AsyncIterableIterator<[string, DirHandle | FileHandleEx]>;
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<DirHandle>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FileHandleEx>;
  removeEntry(name: string, opts?: { recursive?: boolean }): Promise<void>;
  queryPermission?(opts: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission?(opts: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
}
interface FileHandleEx {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable(opts?: { keepExistingData?: boolean }): Promise<WritableFileStreamEx>;
  move?(newName: string): Promise<void>;
}
interface WritableFileStreamEx {
  write(data: Uint8Array | BufferSource | Blob | string): Promise<void>;
  close(): Promise<void>;
  abort?(reason?: unknown): Promise<void>;
}

declare global {
  interface Window {
    showDirectoryPicker?: (opts?: { id?: string; mode?: 'read' | 'readwrite'; startIn?: string }) => Promise<DirHandle>;
  }
}

export class VfsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VfsError';
  }
}

/** 防路径穿越；与 Node 版 assertSafeRel 同语义。 */
export function assertSafeRel(rel: string): string {
  const norm = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm) return '';
  if (/^[a-zA-Z]:/.test(norm)) throw new VfsError(`非法路径（盘符）：${rel}`);
  for (const s of norm.split('/')) if (s === '..') throw new VfsError(`非法路径（..）：${rel}`);
  return norm.split('/').filter((s) => s && s !== '.').join('/');
}

function parentOf(rel: string): { dir: string; name: string } {
  const i = rel.lastIndexOf('/');
  return i < 0 ? { dir: '', name: rel } : { dir: rel.slice(0, i), name: rel.slice(i + 1) };
}

export class FileSystemAccessVFS {
  readonly kind = 'fs-access' as const;
  constructor(
    private root: DirHandle,
    readonly label: string,
  ) {}

  /** 打开系统目录选择器（Chromium）。 */
  static async pick(): Promise<FileSystemAccessVFS | null> {
    if (!window.showDirectoryPicker) throw new VfsError('当前浏览器不支持 File System Access（请用 Chrome/Edge）');
    const handle = await window.showDirectoryPicker({ id: 'save-editor', mode: 'readwrite', startIn: 'documents' });
    return new FileSystemAccessVFS(handle, handle.name || '已选择的目录');
  }

  /** OPFS：用于自动化测试与临时草稿区。 */
  static async opfs(label = 'OPFS'): Promise<FileSystemAccessVFS> {
    const root = (await navigator.storage.getDirectory()) as unknown as DirHandle;
    return new FileSystemAccessVFS(root, label);
  }

  get canWrite(): boolean {
    return true;
  }

  /** 底层目录句柄（可存 IndexedDB，用于下次恢复） */
  get handle(): FileSystemDirectoryHandle {
    return this.root as unknown as FileSystemDirectoryHandle;
  }

  async permission(): Promise<PermissionState> {
    if (!this.root.queryPermission) return 'granted';
    return this.root.queryPermission({ mode: 'readwrite' });
  }

  /** 已保存 handle 的权限续期（必须在用户手势里调用）。 */
  async requestWritePermission(): Promise<boolean> {
    if (!this.root.requestPermission) return true;
    return (await this.root.requestPermission({ mode: 'readwrite' })) === 'granted';
  }

  private async dir(rel: string, create = false): Promise<DirHandle> {
    let handle = this.root;
    for (const seg of assertSafeRel(rel).split('/').filter(Boolean)) {
      handle = await handle.getDirectoryHandle(seg, { create });
    }
    return handle;
  }

  private async file(rel: string, create = false): Promise<{ dir: DirHandle; name: string }> {
    const safe = assertSafeRel(rel);
    if (!safe) throw new VfsError('文件路径为空');
    const { dir, name } = parentOf(safe);
    return { dir: await this.dir(dir, create), name };
  }

  async list(dir: string, opts: { sizes?: boolean } = {}): Promise<VfsEntry[]> {
    let handle: DirHandle;
    try {
      handle = await this.dir(dir);
    } catch {
      return [];
    }
    const out: VfsEntry[] = [];
    for await (const [name, entry] of handle.entries()) {
      if (name.startsWith('.')) continue;
      let size = -1;
      let mtimeMs: number | undefined;
      if (opts.sizes && entry.kind === 'file') {
        try {
          const file = await (entry as FileHandleEx).getFile();
          size = file.size;
          mtimeMs = file.lastModified;
        } catch {
          size = 0;
        }
      }
      out.push({ name, isDirectory: entry.kind === 'directory', size, mtimeMs });
    }
    return out;
  }

  async read(rel: string): Promise<Uint8Array> {
    const { dir, name } = await this.file(rel);
    const fh = await dir.getFileHandle(name);
    const file = await fh.getFile();
    return new Uint8Array(await file.arrayBuffer());
  }

  /** 文件或目录都算存在（core 的维度发现会用 exists 判断 region 目录）。 */
  async exists(rel: string): Promise<boolean> {
    const safe = assertSafeRel(rel);
    if (!safe) return true;
    let dir: DirHandle;
    let name: string;
    try {
      ({ dir, name } = await this.file(safe));
    } catch {
      return false;
    }
    try {
      await dir.getFileHandle(name);
      return true;
    } catch {
      /* 不是文件，再试目录 */
    }
    try {
      await dir.getDirectoryHandle(name);
      return true;
    } catch {
      return false;
    }
  }

  async stat(rel: string): Promise<VfsStat | null> {
    try {
      const { dir, name } = await this.file(rel);
      const file = await (await dir.getFileHandle(name)).getFile();
      return { size: file.size, mtimeMs: file.lastModified };
    } catch {
      return null;
    }
  }

  /** 写文件；默认保留第一份 `.bak`。 */
  async write(rel: string, data: Uint8Array, opts: { backup?: boolean } = {}): Promise<{ backupCreated: boolean }> {
    const safe = assertSafeRel(rel);
    const { dir, name } = await this.file(safe, true);
    const backupRel = `${safe}.bak`;
    let backupCreated = false;
    const backup = opts.backup !== false;
    if (backup && (await this.exists(safe)) && !(await this.exists(backupRel))) {
      const original = await this.read(safe);
      await this.writeRaw(backupRel, original);
      backupCreated = true;
    }
    await this.writeRaw(safe, data);
    return { backupCreated };
  }

  private async writeRaw(safe: string, data: Uint8Array): Promise<void> {
    const { dir, name } = await this.file(safe, true);
    const tmpName = `${name}.tmp-${Math.random().toString(36).slice(2, 8)}`;
    const tmp = await dir.getFileHandle(tmpName, { create: true });
    const stream = await tmp.createWritable();
    try {
      await stream.write(data);
      await stream.close();
    } catch (err) {
      await stream.abort?.(err);
      await dir.removeEntry(tmpName).catch(() => undefined);
      throw err;
    }
    // Chromium 的 move() 可以覆盖同名文件，等于原子替换；不支持时退化为「删除后重写」
    if (tmp.move) {
      try {
        await tmp.move(name);
        return;
      } catch {
        /* 落回下面的慢路径 */
      }
    }
    try {
      await dir.removeEntry(name).catch(() => undefined);
      const dst = await dir.getFileHandle(name, { create: true });
      const w = await dst.createWritable();
      await w.write(data);
      await w.close();
      await dir.removeEntry(tmpName).catch(() => undefined);
    } catch (err) {
      await dir.removeEntry(tmpName).catch(() => undefined);
      throw err;
    }
  }

  async remove(rel: string): Promise<void> {
    const { dir, name } = await this.file(rel);
    await dir.removeEntry(name);
  }
}

/** 把 Uint8Array 转 base64（浏览器端） */
export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}
