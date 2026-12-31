import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { tag, getCompound, getList, getNumber, getString, type CompoundTag } from '../core/nbt/tags.ts';
import { parseSnbt } from '../core/nbt/snbt.ts';
import { setBlockInChunk, packPackedLongs } from '../core/anvil/blocks-write.ts';
import { readChunkSections, bitsForPalette, unpackPackedLongs } from '../core/anvil/blocks.ts';
import { World } from '../core/world.ts';
import { openWorld } from '../server/world-open.ts';
import { ScanService } from '../core/containers/scan-service.ts';
import { EditSession } from '../core/session.ts';
import { hasSample, SAMPLE_WORLD } from './fixtures.ts';

function chunkWith(indices: number[], palette: string[]): CompoundTag {
  return tag.compound({
    DataVersion: tag.int(3465),
    sections: tag.list('compound', [
      tag.compound({
        Y: tag.byte(0),
        block_states: tag.compound({
          palette: tag.list('compound', palette.map((n) => tag.compound({ Name: tag.string(n) }))),
          data: { type: 'longArray', value: packPackedLongs(Uint16Array.from(indices), bitsForPalette(palette.length)) },
        }),
      }),
    ]),
  });
}

function indexOf(y: number, z: number, x: number): number {
  return (x & 15) + ((z & 15) << 4) + ((y & 15) << 8);
}

test('把石头改成空气：只改一个下标', () => {
  const root = chunkWith(new Array(4096).fill(1), ['minecraft:air', 'minecraft:stone']);
  const li = indexOf(3, 5, 7);
  const changed = setBlockInChunk(root, 7, 3, 5, 'minecraft:air');
  assert.equal(changed, true);
  const parsed = readChunkSections(root, 0, 0);
  const s = parsed.sections[0];
  assert.deepEqual(s.palette.map((p) => p.id), ['minecraft:air', 'minecraft:stone']);
  assert.equal(s.indices[li], 0);
  // 其它位置仍是石头
  assert.equal(s.indices[li + 1], 1);
});

test('放一个新方块：调色板扩容 + 重新打包', () => {
  // 17 种状态 → 5 位；再加一种会触发重打包
  const palette = ['minecraft:air', ...Array.from({ length: 16 }, (_, i) => `minecraft:test_${i}`)];
  const root = chunkWith(new Array(4096).fill(0), palette);
  const changed = setBlockInChunk(root, 1, 1, 1, 'minecraft:diamond_block');
  assert.equal(changed, true);
  const s = readChunkSections(root, 0, 0).sections[0];
  assert.equal(s.palette.length, 18);
  assert.equal(s.palette[17].id, 'minecraft:diamond_block');
  assert.equal(s.indices[indexOf(1, 1, 1)], 17);
  // 重打包后其它格子仍为 air
  assert.equal(s.indices[0], 0);
});

test('带 Properties 的方块按状态区分', () => {
  const root = chunkWith(new Array(4096).fill(0), ['minecraft:air']);
  assert.equal(setBlockInChunk(root, 2, 2, 2, 'minecraft:oak_log', { axis: 'x' }), true);
  assert.equal(setBlockInChunk(root, 3, 2, 2, 'minecraft:oak_log', { axis: 'z' }), true);
  assert.equal(setBlockInChunk(root, 4, 2, 2, 'minecraft:oak_log', { axis: 'x' }), true);
  const s = readChunkSections(root, 0, 0).sections[0];
  assert.equal(s.palette.length, 3, 'axis=x / axis=z 应是两个不同状态');
});

test('破坏方块会删掉该坐标的 block entity', () => {
  const root = chunkWith(new Array(4096).fill(1), ['minecraft:air', 'minecraft:chest']);
  root.value.set(
    'block_entities',
    tag.list('compound', [
      parseSnbt('{id:"minecraft:chest",x:7,y:3,z:5,Items:[]}') as CompoundTag,
      parseSnbt('{id:"minecraft:chest",x:1,y:2,z:3,Items:[]}') as CompoundTag,
    ]),
  );
  setBlockInChunk(root, 7, 3, 5, 'minecraft:air');
  const list = getList(root, 'block_entities')!;
  assert.equal(list.value.length, 1);
  assert.equal(getNumber(list.value[0] as CompoundTag, 'x'), 1);
});

test('能自动创建缺失的 section（空中放方块）', () => {
  const root = chunkWith(new Array(4096).fill(0), ['minecraft:air']);
  assert.equal(setBlockInChunk(root, 0, 200, 0, 'minecraft:glowstone'), true);
  const parsed = readChunkSections(root, 0, 0);
  const sections = parsed.sections;
  assert.equal(sections.length, 2);
  assert.equal(sections[1].y, 12, 'y=200 属于 section 12');
  assert.equal(sections[1].palette[sections[1].indices[indexOf(200, 0, 0)]].id, 'minecraft:glowstone');
});

test('重复放置同一方块不算改动', () => {
  const root = chunkWith(new Array(4096).fill(1), ['minecraft:air', 'minecraft:stone']);
  assert.equal(setBlockInChunk(root, 0, 0, 0, 'minecraft:air'), true);
  assert.equal(setBlockInChunk(root, 0, 0, 0, 'minecraft:air'), false);
});

test('会话级：方块编辑 → dry-run → 撤销', { skip: !hasSample() }, async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'save-editor-bw-'));
  const worldDir = path.join(dir, 'world');
  await fsp.mkdir(path.join(worldDir, 'region'), { recursive: true });
  await fsp.copyFile(path.join(SAMPLE_WORLD, 'level.dat'), path.join(worldDir, 'level.dat'));
  await fsp.copyFile(path.join(SAMPLE_WORLD, 'region', 'r.-1.0.mca'), path.join(worldDir, 'region', 'r.-1.0.mca'));

  const world = await openWorld(worldDir);
  const scan = new ScanService(world);
  await scan.scanRegion('minecraft:overworld', 'r.-1.0.mca');
  const session = new EditSession(world, scan);

  // 在区块 (-16,6) 里找一个石头位置，把它改成空气
  const chunk = await world.loadChunkRoot('minecraft:overworld', 'r.-1.0.mca', (16 & 31) + (6 & 31) * 32);
  assert.ok(chunk);
  const sections = readChunkSections(chunk!.root, -16, 6).sections;
  let target: { x: number; y: number; z: number } | null = null;
  for (const s of sections) {
    for (let i = 0; i < 4096 && !target; i++) {
      const id = s.palette[s.indices[i]]?.id;
      if (id && id.includes('stone')) {
        target = { x: -256 + (i & 15), y: s.y * 16 + (i >> 8), z: 96 + ((i >> 4) & 15) };
      }
    }
    if (target) break;
  }
  assert.ok(target, '应能找到一块石头');

  const before = await world.loadChunkRoot('minecraft:overworld', 'r.-1.0.mca', (16 & 31) + (6 & 31) * 32);
  const res = await session.setBlocks('minecraft:overworld', -16, 6, [{ ...target!, id: 'minecraft:air' }]);
  assert.equal(res.changed, 1);
  assert.equal(session.dirtyCount, 1);

  const dry = await session.dryRun();
  assert.equal(dry.changedChunks, 1);

  session.undo();
  assert.equal(session.dirtyCount, 0, '撤销后回到干净状态');
  void before;

  await fsp.rm(dir, { recursive: true, force: true });
});
