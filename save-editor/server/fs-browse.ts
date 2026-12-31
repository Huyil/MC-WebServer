/**
 * 目录浏览（给 UI 的「打开存档」对话框用）。
 *
 * 浏览本身只读；真正打开时会走白名单校验（见 /api/source/open）。
 * 前端拿到的 `writable` 是通过「建临时文件再删掉」真实测出来的，
 * 不是靠 stat 权限位猜——WSL/NTFS 上两者经常不一致。
 */
import fsp from 'node:fs/promises';
import path from 'node:path';

export interface FsEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  /** world = 这一层就有 level.dat；world-parent = 子目录里有世界 */
  kind: 'dir' | 'world' | 'world-parent' | 'zip' | 'mca' | 'file';
}

export interface FsListing {
  path: string;
  parent: string | null;
  writable: boolean;
  entries: FsEntry[];
  error?: string;
}

const SKIP = new Set(['node_modules', '.git', '.cache', 'dist', '$RECYCLE.BIN', 'System Volume Information']);

export async function probeWritable(dir: string): Promise<boolean> {
  const probe = path.join(dir, `.save-editor-write-test-${process.pid}-${Date.now()}`);
  try {
    await fsp.writeFile(probe, 'ok');
    await fsp.unlink(probe);
    return true;
  } catch {
    try {
      await fsp.unlink(probe);
    } catch {
      /* ignore */
    }
    return false;
  }
}

export async function listDirectory(target: string): Promise<FsListing> {
  const abs = path.resolve(target);
  let entries;
  try {
    entries = await fsp.readdir(abs, { withFileTypes: true });
  } catch (err) {
    return { path: abs, parent: path.dirname(abs), writable: false, entries: [], error: (err as Error).message };
  }

  const out: FsEntry[] = [];
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    if (SKIP.has(e.name)) continue;
    const full = path.join(abs, e.name);
    if (e.isDirectory()) {
      let kind: FsEntry['kind'] = 'dir';
      try {
        await fsp.access(path.join(full, 'level.dat'));
        kind = 'world';
      } catch {
        // 再看一层：常见布局是 saves/<world>/level.dat
        try {
          const children = await fsp.readdir(full, { withFileTypes: true });
          for (const c of children.slice(0, 40)) {
            if (!c.isDirectory()) continue;
            try {
              await fsp.access(path.join(full, c.name, 'level.dat'));
              kind = 'world-parent';
              break;
            } catch {
              /* next */
            }
          }
        } catch {
          /* ignore */
        }
      }
      out.push({ name: e.name, path: full, isDir: true, size: 0, kind });
    } else {
      const kind = /\.zip$/i.test(e.name) ? 'zip' : /\.mca$/i.test(e.name) ? 'mca' : 'file';
      let size = 0;
      try {
        size = (await fsp.stat(full)).size;
      } catch {
        /* ignore */
      }
      out.push({ name: e.name, path: full, isDir: false, size, kind });
    }
  }
  out.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    if (a.kind === 'world' && b.kind !== 'world') return -1;
    if (b.kind === 'world' && a.kind !== 'world') return 1;
    return a.name.localeCompare(b.name, 'zh-Hans-CN');
  });

  return { path: abs, parent: path.dirname(abs), writable: await probeWritable(abs), entries: out };
}

/** 常见起点：白名单根 + 家目录 + 当前工作目录。 */
export async function suggestRoots(allowed: string[] | null): Promise<string[]> {
  const out = new Set<string>();
  for (const r of allowed ?? []) out.add(r);
  const home = process.env.HOME ?? process.env.USERPROFILE;
  if (home) out.add(home);
  out.add(process.cwd());
  const list: string[] = [];
  for (const p of out) {
    try {
      const st = await fsp.stat(p);
      if (st.isDirectory()) list.push(p);
    } catch {
      /* ignore */
    }
  }
  return list;
}
