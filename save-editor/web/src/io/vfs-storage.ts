/**
 * 把浏览器选中的文件夹适配成 core 的 WorldStorage。
 *
 * core 只认 list/read/exists/write/stat，所以 Node 的 DirStorage 与这里的
 * VfsWorldStorage 可以互换；World / ScanService / EditSession 完全不用改。
 */
import type { DirEntry, ListOptions, WorldStorage } from '../../../core/storage.ts';
import { FileSystemAccessVFS } from './fs-access.ts';

export class VfsWorldStorage implements WorldStorage {
  readonly kind = 'fs-access' as const;

  constructor(private vfs: FileSystemAccessVFS) {}

  get label(): string {
    return this.vfs.label;
  }

  get canWrite(): boolean {
    return this.vfs.canWrite;
  }

  list(dir: string, opts?: ListOptions): Promise<DirEntry[]> {
    return this.vfs.list(dir, opts);
  }

  read(rel: string): Promise<Uint8Array> {
    return this.vfs.read(rel);
  }

  exists(rel: string): Promise<boolean> {
    return this.vfs.exists(rel);
  }

  async write(rel: string, data: Uint8Array): Promise<void> {
    await this.vfs.write(rel, data);
  }

  stat(rel: string): Promise<{ size: number; mtimeMs: number } | null> {
    return this.vfs.stat(rel);
  }
}
