/**
 * Node 侧的打开入口：把路径解析成 WorldStorage，再交给 core 的 World.fromStorage。
 * 浏览器端对应 `web/src/io/fs-access.ts` + `World.fromStorage`，两边共用同一个 core。
 */
import fsp from 'node:fs/promises';
import path from 'node:path';

import { World } from '../core/world.ts';
import { DirStorage, StorageError, ZipStorage } from './storage-node.ts';

export { WorldOpenError } from '../core/world.ts';

export async function openWorld(target: string, id?: string): Promise<World> {
  const abs = path.resolve(target);
  if (/\.mca$/i.test(abs)) return openSingleRegion(abs, id);

  const st = await fsp.stat(abs).catch(() => null);
  if (!st) throw new StorageError(`路径不存在：${target}`);
  const storage = st.isDirectory() ? new DirStorage(abs) : st.isFile() && /\.zip$/i.test(abs) ? await ZipStorage.open(abs) : null;
  if (!storage) throw new StorageError(`不支持的文件类型：${target}`);
  return World.fromStorage(storage, { id });
}

export async function openSingleRegion(abs: string, id?: string): Promise<World> {
  if (!/\.mca$/i.test(abs)) throw new StorageError(`不是 .mca 文件：${abs}`);
  const storage = new DirStorage(path.dirname(abs));
  return World.fromSingleRegion(storage, path.basename(abs), id);
}
