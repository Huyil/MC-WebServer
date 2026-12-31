import test from 'node:test';
import assert from 'node:assert/strict';

import { tag, type CompoundTag } from '../core/nbt/tags.ts';
import { parseSnbt } from '../core/nbt/snbt.ts';
import { bitsForPalette, unpackPackedLongs, readChunkSections } from '../core/anvil/blocks.ts';
import { World } from '../core/world.ts';
import { openWorld } from '../server/world-open.ts';
import { renderChunkArea } from '../core/render.ts';
import { hasSample, SAMPLE_WORLD } from './fixtures.ts';

/** 测试用的打包器（与 unpackPackedLongs 互为逆运算）。 */
function pack(values: number[], bits: number, straddle = false): bigint[] {
  if (!straddle) {
    const perLong = Math.floor(64 / bits);
    const longs: bigint[] = [];
    for (let i = 0; i < values.length; i += perLong) {
      let v = 0n;
      for (let j = 0; j < perLong && i + j < values.length; j++) v |= BigInt(values[i + j]) << BigInt(j * bits);
      longs.push(BigInt.asIntN(64, v));
    }
    return longs;
  }
  const totalBits = values.length * bits;
  const longs: bigint[] = new Array(Math.ceil(totalBits / 64)).fill(0n);
  for (let i = 0; i < values.length; i++) {
    const bit = i * bits;
    const li = Math.floor(bit / 64);
    const off = bit % 64;
    longs[li] |= BigInt(values[i]) << BigInt(off);
    if (off + bits > 64) longs[li + 1] |= BigInt(values[i]) >> BigInt(64 - off);
  }
  return longs.map((v) => BigInt.asIntN(64, v));
}

test('位宽计算：调色板大小 → 4..8 位', () => {
  assert.equal(bitsForPalette(1), 4);
  assert.equal(bitsForPalette(2), 4);
  assert.equal(bitsForPalette(16), 4);
  assert.equal(bitsForPalette(17), 5);
  assert.equal(bitsForPalette(32), 5);
  assert.equal(bitsForPalette(33), 6);
  assert.equal(bitsForPalette(256), 8);
});

test('解包非跨界（1.16+）：4096 个值', () => {
  const values = Array.from({ length: 4096 }, (_, i) => i % 16);
  const longs = pack(values, 4);
  assert.equal(longs.length, 256);
  const out = unpackPackedLongs(longs, 4, 4096);
  assert.deepEqual([...out.slice(0, 40)], values.slice(0, 40));
  assert.deepEqual([...out.slice(-40)], values.slice(-40));
});

test('解包旧版跨界打包（1.15 及更早）', () => {
  const values = Array.from({ length: 4096 }, (_, i) => (i * 7) % 29);
  const longs = pack(values, 5, true);
  const out = unpackPackedLongs(longs, 5, 4096, true);
  assert.deepEqual([...out], values);
});

function modernChunk(palette: string[], indices: number[], y = 0, dataVersion = 3465): CompoundTag {
  const section = tag.compound({
    Y: tag.byte(y),
    block_states: tag.compound({
      palette: tag.list(
        'compound',
        palette.map((name) => tag.compound({ Name: tag.string(name) })),
      ),
      ...(indices.length
        ? { data: { type: 'longArray' as const, value: BigInt64Array.from(pack(indices, bitsForPalette(palette.length))) } }
        : {}),
    }),
  });
  return tag.compound({
    DataVersion: tag.int(dataVersion),
    xPos: tag.int(0),
    zPos: tag.int(0),
    sections: tag.list('compound', [section]),
  });
}

test('解析 1.18+ 区块：调色板 + 下标', () => {
  const palette = ['minecraft:air', 'minecraft:stone', 'minecraft:grass_block'];
  const indices = Array.from({ length: 4096 }, (_, i) => (i < 2048 ? 1 : i < 4000 ? 2 : 0));
  const root = modernChunk(palette, indices);
  const parsed = readChunkSections(root, 0, 0);
  assert.equal(parsed.sections.length, 1);
  const s = parsed.sections[0];
  assert.equal(s.y, 0);
  assert.deepEqual(s.palette.map((p) => p.id), palette);
  assert.equal(s.indices.length, 4096);
  assert.equal(s.indices[0], 1);
  assert.equal(s.indices[2049], 2);
  assert.equal(s.indices[4001], 0);
});

test('解析只含空气的 section（palette 单元素、无 data）', () => {
  const root = modernChunk(['minecraft:air'], []);
  const parsed = readChunkSections(root, 0, 0);
  assert.equal(parsed.sections[0].palette.length, 1);
  assert.equal(parsed.sections[0].indices.length, 4096);
  assert.ok([...parsed.sections[0].indices].every((v) => v === 0));
});

test('解析 1.16/1.17 的 Level.Sections.Palette/BlockStates', () => {
  const palette = ['minecraft:air', 'minecraft:dirt'];
  const indices = Array.from({ length: 4096 }, (_, i) => (i % 3 === 0 ? 1 : 0));
  const level = tag.compound({
    Sections: tag.list('compound', [
      tag.compound({
        Y: tag.byte(2),
        Palette: tag.list('compound', palette.map((name) => tag.compound({ Name: tag.string(name) }))),
        BlockStates: { type: 'longArray', value: BigInt64Array.from(pack(indices, bitsForPalette(palette.length), true)) },
      }),
    ]),
  });
  const root = tag.compound({ DataVersion: tag.int(2586), Level: level });
  const parsed = readChunkSections(root, 0, 0);
  assert.equal(parsed.sections[0].y, 2);
  assert.deepEqual(parsed.sections[0].palette.map((p) => p.id), palette);
  assert.equal(parsed.sections[0].indices[3], 1);
});

test('真实样本区块：能解出非空气方块', { skip: !hasSample() }, async () => {
  const world = await openWorld(SAMPLE_WORLD);
  const loaded = await world.loadChunkRoot('minecraft:overworld', 'r.-1.0.mca', 208);
  assert.ok(loaded, '区块 208 应存在');
  const parsed = readChunkSections(loaded!.root, -16, 6);
  assert.ok(parsed.sections.length >= 10, `section 数 ${parsed.sections.length}`);
  const ids = new Set(parsed.sections.flatMap((s) => s.palette.map((p) => p.id)));
  assert.ok(ids.has('minecraft:stone') || ids.has('minecraft:cobbled_deepslate'), `调色板：${[...ids].slice(0, 8)}`);
  for (const s of parsed.sections) {
    assert.equal(s.indices.length, 4096, `section Y=${s.y} 下标数`);
    assert.ok(s.indices.every((v) => v < s.palette.length), '下标必须落在调色板内');
  }
});

test('3D 渲染载荷：3×3 区块、调色板与统计', { skip: !hasSample() }, async () => {
  const world = await openWorld(SAMPLE_WORLD);
  const payload = await renderChunkArea(world, 'minecraft:overworld', -16, 6, 1);
  assert.equal(payload.chunks.length, 9, `区块数 ${payload.chunks.length}`);
  assert.ok(payload.palettes.length > 5, `调色板 ${payload.palettes.length}`);
  assert.ok(payload.palettes.includes('minecraft:grass_block') || payload.palettes.includes('minecraft:stone'));
  assert.ok(payload.stats.sections > 0 && payload.stats.blocks > 0);
  // 每段的下标 base64 解码后应为 4096 个 uint16
  for (const c of payload.chunks) {
    for (const s of c.sections) {
      const buf = Buffer.from(s.data, 'base64');
      assert.equal(buf.length, 4096 * 2, 'section 数据长度');
      assert.ok(s.palette.every((p) => p >= 0 && p < payload.palettes.length));
    }
  }
  const small = await renderChunkArea(world, 'minecraft:overworld', -16, 6, 0);
  assert.equal(small.chunks.length, 1, '半径 0 只取一个区块');
});
