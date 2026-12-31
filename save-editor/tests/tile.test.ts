import test from 'node:test';
import assert from 'node:assert/strict';

import { World } from '../core/world.ts';
import { DirStorage } from '../server/storage-node.ts';
import { buildTile, tileManifest, TILE_BLOCKS } from '../core/tile.ts';
import { hasSample, SAMPLE_WORLD } from './fixtures.ts';

async function openWorld(): Promise<World | null> {
  if (!hasSample()) return null;
  return World.fromStorage(new DirStorage(SAMPLE_WORLD), { label: 'sample' });
}

test('tile-manifest：只列文件名与大小，不读内容', async () => {
  const world = await openWorld();
  if (!world) return;
  const m = await tileManifest(world, 'minecraft:overworld');
  assert.ok(m.tiles.length > 0, '主世界应该有 region');
  for (const t of m.tiles) {
    assert.match(t.name, /^r\.-?\d+\.-?\d+\.mca$/);
    assert.equal(typeof t.rx, 'number');
    assert.equal(typeof t.rz, 'number');
    assert.ok(t.bytes >= 0);
  }
  // 解析缓存不应该被 manifest 触碰（manifest 只读文件名）
  assert.equal(world.chunkCache.stats().entries, 0);
});

test('buildTile：列数据与占用位图完整，且 512×512', async () => {
  const world = await openWorld();
  if (!world) return;
  const tile = await buildTile(world, 'minecraft:overworld', 'r.0.0.mca');
  assert.equal(tile.size, TILE_BLOCKS);
  assert.equal(tile.originX, 0);
  assert.equal(tile.originZ, 0);
  assert.ok(tile.palettes.length >= 1);
  assert.equal(tile.palettes[0], '(empty)');
  // base64 解码后长度必须对得上
  const counts = Buffer.from(tile.counts, 'base64');
  assert.equal(counts.length, TILE_BLOCKS * TILE_BLOCKS);
  const occupancy = Buffer.from(tile.occupancy, 'base64');
  assert.equal(occupancy.length, 1024);
  const occupied = [...occupancy].filter((v) => v).length;
  assert.ok(occupied > 0, '样本 region 应该有区块');
  assert.ok(tile.stats.chunks > 0);
  assert.ok(tile.stats.runs > 0);
});

test('buildTile 复用共享解析缓存：第二次命中、不重复解析', async () => {
  const world = await openWorld();
  if (!world) return;
  const first = await buildTile(world, 'minecraft:overworld', 'r.0.0.mca');
  const afterFirst = world.chunkCache.stats();
  assert.ok(afterFirst.misses > 0, '第一次必须真的解析');
  const hitsBefore = afterFirst.hits;
  const second = await buildTile(world, 'minecraft:overworld', 'r.0.0.mca');
  const afterSecond = world.chunkCache.stats();
  assert.equal(afterSecond.misses, afterFirst.misses, '第二次不应再解析新区块');
  assert.ok(afterSecond.hits > hitsBefore, '第二次应该命中缓存');
  // 两次结果必须一致
  assert.equal(second.stats.chunks, first.stats.chunks);
  assert.equal(second.stats.runs, first.stats.runs);
  assert.deepEqual(second.palettes, first.palettes);
});

test('dropRegion 让下一次重新解析', async () => {
  const world = await openWorld();
  if (!world) return;
  await buildTile(world, 'minecraft:overworld', 'r.0.0.mca');
  const before = world.chunkCache.stats().misses;
  const dropped = world.chunkCache.dropRegion('minecraft:overworld', 'r.0.0.mca');
  assert.ok(dropped > 0, '应该丢掉了一些区块');
  await buildTile(world, 'minecraft:overworld', 'r.0.0.mca');
  assert.ok(world.chunkCache.stats().misses > before, '丢掉后必须重新解析');
});

test('地图与 3D 读同一份解析缓存（切页不重复解压）', async () => {
  const world = await openWorld();
  if (!world) return;
  const { buildColumnStack } = await import('../core/columnstack.ts');
  const { renderChunkArea } = await import('../core/render.ts');
  await buildColumnStack(world, 'minecraft:overworld', 0, 0, 1);
  const afterMap = world.chunkCache.stats();
  await renderChunkArea(world, 'minecraft:overworld', 0, 0, 1);
  const after3d = world.chunkCache.stats();
  // 3D 只应解析极少量「地图没覆盖到」的区块（3×3 与整 region 的交集基本命中）
  assert.ok(
    after3d.misses - afterMap.misses < 40,
    `3D 复用缓存后新增解析应很少，实际 ${after3d.misses - afterMap.misses}`,
  );
  assert.ok(after3d.hits > afterMap.hits, '3D 应该命中缓存');
});
