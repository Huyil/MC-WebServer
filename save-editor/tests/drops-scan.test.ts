import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { deflateSync } from 'node:zlib';

import { forceLoadedKey, forceLoadedSet, scanDrops } from '../core/entities/drops-scan.ts';
import { rewriteRegion } from '../core/anvil/region.ts';
import { serializeNbt } from '../core/nbt/writer.ts';
import { tag } from '../core/nbt/tags.ts';
import { openWorld } from '../server/world-open.ts';
import { hasSample, SAMPLE_WORLD } from './fixtures.ts';

/** 造一个只含掉落物的 entities region：chunk (lx,lz) 里放一堆 item。 */
function entityRegion(chunks: { lx: number; lz: number; items: { id: string; count: number }[] }[]): Uint8Array {
  const writes = chunks.map((c) => {
    const root = tag.compound({
      DataVersion: tag.int(3465),
      xPos: tag.int(c.lx),
      zPos: tag.int(c.lz),
      Entities: tag.list(
        'compound',
        c.items.map((it) =>
          tag.compound({
            id: tag.string('minecraft:item'),
            Pos: tag.list('double', [tag.double(c.lx * 16 + 8), tag.double(64), tag.double(c.lz * 16 + 8)]),
            Age: tag.short(100),
            Item: tag.compound({ id: tag.string(it.id), Count: tag.byte(it.count) }),
          }),
        ),
      ),
    });
    return {
      index: (c.lx & 31) + (c.lz & 31) * 32,
      payload: new Uint8Array(deflateSync(Buffer.from(serializeNbt('', root)))),
      scheme: 2 as const,
    };
  });
  return rewriteRegion(new Uint8Array(0), writes).buffer;
}

/** 造一个只有 entities/ 的最小世界：空 region 头（8KB）+ 一个带掉落物的区块。 */
async function makeDropWorld(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'drops-scan-'));
  const world = path.join(dir, 'world');
  await fsp.mkdir(path.join(world, 'region'), { recursive: true });
  await fsp.mkdir(path.join(world, 'entities'), { recursive: true });
  await fsp.copyFile(path.join(SAMPLE_WORLD, 'level.dat'), path.join(world, 'level.dat'));
  // 空 region：只有位置表 + 时间戳表（8192 字节），扫描时应被跳过
  await fsp.writeFile(path.join(world, 'entities', 'r.0.0.mca'), Buffer.alloc(8192));
  // 合成一个带掉落物的实体文件：chunk (1,2) 里 3 堆，chunk (5,6) 里 1 堆
  await fsp.writeFile(
    path.join(world, 'entities', 'r.1.0.mca'),
    Buffer.from(
      entityRegion([
        {
          lx: 1,
          lz: 2,
          items: [
            { id: 'minecraft:diamond', count: 5 },
            { id: 'minecraft:diamond', count: 3 },
            { id: 'minecraft:rotten_flesh', count: 12 },
          ],
        },
        { lx: 5, lz: 6, items: [{ id: 'minecraft:stick', count: 64 }] },
      ]),
    ),
  );
  return world;
}

test('常加载区块集合：只收 force_loaded 的领地', () => {
  const set = forceLoadedSet([
    {
      claims: [
        { dim: 'minecraft:overworld', cx: 1, cz: 2, forceLoaded: true },
        { dim: 'minecraft:overworld', cx: 3, cz: 4, forceLoaded: false },
      ],
    },
    { claims: [{ dim: 'minecraft:the_nether', cx: 5, cz: 6, forceLoaded: true }] },
  ]);
  assert.equal(set.size, 2);
  assert.ok(set.has(forceLoadedKey('minecraft:overworld', 1, 2)));
  assert.ok(set.has(forceLoadedKey('minecraft:the_nether', 5, 6)));
  assert.ok(!set.has(forceLoadedKey('minecraft:overworld', 3, 4)));
});

test('空 region 文件按大小跳过，只解析有实体的文件', { skip: !hasSample() }, async () => {
  const worldPath = await makeDropWorld();
  const world = await openWorld(worldPath);
  const seen: string[] = [];
  const result = await scanDrops(world, {
    onProgress: (p) => {
      if (p.phase === 'scanning' && p.currentFile) seen.push(p.currentFile);
    },
  });
  assert.equal(result.skippedFiles, 1, '8KB 的空 region 应被跳过');
  assert.equal(result.files, 1);
  assert.equal(result.chunks, 2);
  assert.ok(!seen.includes('r.0.0.mca'), '空文件不应进入解析阶段');
  assert.equal(result.summary.stacks, 4);
  assert.equal(result.summary.total, 5 + 3 + 12 + 64);
  assert.equal(result.summary.total, result.summary.kinds.reduce((n, k) => n + k.count, 0));
  assert.equal(result.dims.length, 1);
  assert.equal(result.dims[0].dim, 'minecraft:overworld');
  assert.equal(result.dims[0].stacks, 4);
  assert.equal(result.regions.length, 1);
  assert.equal(result.regions[0].kinds, 3);
  assert.equal(result.errors.length, 0);
});

test('只看常加载区块：不在集合里的掉落物被过滤掉', { skip: !hasSample() }, async () => {
  const worldPath = await makeDropWorld();
  const world = await openWorld(worldPath);
  const all = await scanDrops(world);
  assert.ok(all.summary.stacks > 0);

  // 空集合 = 一个都不留（但扫描本身仍然跑完，方便 UI 显示「0 堆」）
  const none = await scanDrops(world, { forceLoadedOnly: true, forceLoaded: new Set() });
  assert.equal(none.summary.stacks, 0);
  assert.equal(none.summary.total, 0);
  assert.equal(none.forceLoadedOnly, true);
  assert.equal(none.files, all.files, '过滤只影响统计，不影响读文件数');

  // 只把 chunk (1,2) 标成常加载 → 只剩那 3 堆
  // 注意：文件是 r.1.0.mca，本地 (1,2) 对应世界区块 (33, 2)
  const set = new Set([forceLoadedKey('minecraft:overworld', 1 * 32 + 1, 2)]);
  const some = await scanDrops(world, { forceLoadedOnly: true, forceLoaded: set });
  assert.equal(some.summary.stacks, 3);
  assert.equal(some.summary.total, 5 + 3 + 12);
  assert.ok(some.summary.stacks <= all.summary.stacks);
  assert.ok(some.regions.every((r) => r.forceLoaded));
});

test('取消：shouldCancel 后不再继续读文件', { skip: !hasSample() }, async () => {
  const worldPath = await makeDropWorld();
  const world = await openWorld(worldPath);
  let calls = 0;
  const result = await scanDrops(world, {
    shouldCancel: () => {
      calls++;
      return calls > 1;
    },
  });
  assert.equal(result.files, 0);
  assert.equal(result.summary.stacks, 0);
});

test('真实样本：全服掉落物统计（多维度 + 进度回调）', { skip: !hasSample() }, async () => {
  const world = await openWorld(SAMPLE_WORLD);
  const phases: string[] = [];
  const result = await scanDrops(world, {
    concurrency: 4,
    onProgress: (p) => {
      if (phases[phases.length - 1] !== p.phase) phases.push(p.phase);
    },
  });
  assert.deepEqual(phases, ['listing', 'scanning', 'done']);
  assert.ok(result.files > 0);
  assert.ok(result.skippedFiles > 0, '样本里大量空 entities 文件应被跳过');
  assert.ok(result.summary.stacks > 0);
  assert.ok(result.dims.length > 1, '样本是多维度存档');
  assert.ok(result.regions.length > 0);
  // 每个 region 行的 items 必须等于该文件里各堆之和（用 summary 交叉验证）
  const byRegion = new Map<string, number>();
  for (const r of result.regions) byRegion.set(`${r.dim}|${r.region}`, r.items);
  assert.equal(
    [...byRegion.values()].reduce((n, v) => n + v, 0),
    result.summary.total,
    '按文件汇总应等于总数',
  );
  // 维度行同理
  assert.equal(
    result.dims.reduce((n, d) => n + d.items, 0),
    result.summary.total,
    '按维度汇总应等于总数',
  );
});
