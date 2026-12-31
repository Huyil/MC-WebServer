/**
 * 远程（MCSM 按需）模式的写回回归测试。
 *
 * 历史 bug：`LocalEditor.writeBack()` 里有一句 `if (self.remote) throw`，
 * 导致「离线修改 → 上传覆盖」在远程模式下根本走不通（底部「保存」直接报错）。
 * 这里用一个内存版 WorldStorage 模拟远程存储，确认写回链路真的把字节写了出去。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { World } from '../core/world.ts';
import { EditSession } from '../core/session.ts';
import type { DirEntry, ListOptions, WorldStorage } from '../core/storage.ts';
import { hasSample, SAMPLE_WORLD } from './fixtures.ts';

/** 只提供 region/ + level.dat 的内存存储，写入被记录下来。 */
class MemoryStorage implements WorldStorage {
  readonly kind = 'remote' as const;
  readonly canWrite = true;
  readonly writes: { rel: string; bytes: number }[] = [];
  constructor(
    private readonly files: Map<string, Uint8Array>,
    readonly label = 'remote-test',
  ) {}

  async list(dir: string, _opts?: ListOptions): Promise<DirEntry[]> {
    const prefix = dir ? `${dir}/` : '';
    const seen = new Map<string, DirEntry>();
    for (const rel of this.files.keys()) {
      if (!rel.startsWith(prefix)) continue;
      const rest = rel.slice(prefix.length);
      const slash = rest.indexOf('/');
      const name = slash < 0 ? rest : rest.slice(0, slash);
      if (seen.has(name)) continue;
      seen.set(name, {
        name,
        isDirectory: slash >= 0,
        size: slash >= 0 ? 0 : this.files.get(rel)!.length,
      });
    }
    return [...seen.values()];
  }
  async read(rel: string): Promise<Uint8Array> {
    const hit = this.files.get(rel);
    if (!hit) throw new Error(`ENOENT ${rel}`);
    return hit;
  }
  async exists(rel: string): Promise<boolean> {
    if (this.files.has(rel)) return true;
    const prefix = rel ? `${rel}/` : '';
    for (const key of this.files.keys()) if (key.startsWith(prefix)) return true;
    return false;
  }
  async write(rel: string, data: Uint8Array): Promise<void> {
    this.writes.push({ rel, bytes: data.length });
    this.files.set(rel, data);
  }
  async stat(rel: string): Promise<{ size: number; mtimeMs: number } | null> {
    const hit = this.files.get(rel);
    return hit ? { size: hit.length, mtimeMs: 0 } : null;
  }
}

function sampleFiles(): Map<string, Uint8Array> | null {
  if (!hasSample()) return null;
  const root = SAMPLE_WORLD;
  const files = new Map<string, Uint8Array>();
  files.set('level.dat', new Uint8Array(fs.readFileSync(path.join(root, 'level.dat'))));
  for (const name of fs.readdirSync(path.join(root, 'region'))) {
    if (!name.endsWith('.mca')) continue;
    const abs = path.join(root, 'region', name);
    // 只放一个 region，测试够用且快
    if (name !== 'r.-1.0.mca') continue;
    files.set(`region/${name}`, new Uint8Array(fs.readFileSync(abs)));
  }
  return files.size > 1 ? files : null;
}

test('远程存储：world.canWrite 为 true（否则写回会被会话直接拒绝）', async () => {
  const files = sampleFiles();
  if (!files) return;
  const storage = new MemoryStorage(files);
  const world = await World.fromStorage(storage, { label: 'remote' });
  assert.equal(world.canWrite, true);
});

test('远程存储：离线改方块后 writeBackLocal 真的写出去（不再被 remote 拦住）', async () => {
  const files = sampleFiles();
  if (!files) return;
  const storage = new MemoryStorage(files);
  const world = await World.fromStorage(storage, { label: 'remote' });
  const session = new EditSession(world);
  const dim = 'minecraft:overworld';

  // 找一个确实有区块的坐标来改
  const list = await world.listRegions(dim);
  assert.ok(list.length > 0);
  // 挑一个有区块的 region（内存存储里只放了 r.-1.0.mca）
  let regionName = list[0].name;
  let occ = await world.occupancy(dim, regionName);
  let firstIndex = [...occ].findIndex((v) => v);
  for (const r of list) {
    const o = await world.occupancy(dim, r.name);
    const idx = [...o].findIndex((v) => v);
    if (idx >= 0) {
      regionName = r.name;
      occ = o;
      firstIndex = idx;
      break;
    }
  }
  assert.ok(firstIndex >= 0, '至少一个 region 应该有区块');
  const rx = Number(/^r\.(-?\d+)\./.exec(regionName)![1]);
  const rz = Number(/^r\.-?\d+\.(-?\d+)\./.exec(regionName)![1]);
  const cx = rx * 32 + Math.floor(firstIndex & 31);
  const cz = rz * 32 + Math.floor(firstIndex >> 5);
  const x = cx * 16 + 2;
  const z = cz * 16 + 2;

  await session.setBlocks(dim, cx, cz, [{ x, y: 100, z, id: 'minecraft:stone' }], { label: 'test' });
  assert.ok(session.dirtyCount > 0, '应该产生脏 chunk');

  const report = await session.writeBackLocal();
  assert.ok(report.regions.length > 0, '应该有写回的 region');

  // 写出的字节必须被 storage 收到，且包含 .bak 备份
  const written = storage.writes.map((w) => w.rel);
  assert.ok(
    written.some((r) => r.endsWith('.mca') && !r.endsWith('.bak')),
    `应该上传了 .mca，实际写入：${written.join(',')}`,
  );
  assert.ok(
    written.some((r) => r.endsWith('.mca.bak')),
    '远程写回必须先留 .bak',
  );

  // 写回的 region 必须能被重新解析（不是坏文件）
  const rel = report.regions[0].relPath;
  const bytes = await storage.read(rel);
  const { RegionFile } = await import('../core/anvil/region.ts');
  const file = new RegionFile(bytes, rel);
  assert.ok([...file.occupied()].some((v) => v), '写回后 region 仍应有区块');
});

test('远程存储：没有改动时拒绝写回', async () => {
  const files = sampleFiles();
  if (!files) return;
  const storage = new MemoryStorage(files);
  const world = await World.fromStorage(storage, { label: 'remote' });
  const session = new EditSession(world);
  await assert.rejects(() => session.writeBackLocal(), /没有实际修改/);
});
