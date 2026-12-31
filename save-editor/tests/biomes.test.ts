import test from 'node:test';
import assert from 'node:assert/strict';

import {
  biomeColorsOf,
  blockTintKind,
  faceReceivesBiomeTint,
  foliageColorFromClimate,
  grassColorFromClimate,
} from '../core/anvil/biomes.ts';
import { readChunkSections } from '../core/anvil/blocks.ts';
import { tag } from '../core/nbt/tags.ts';
import { buildTile } from '../core/tile.ts';
import { renderChunkArea } from '../core/render.ts';
import { World } from '../core/world.ts';
import { DirStorage } from '../server/storage-node.ts';
import { hasSample, SAMPLE_WORLD } from './fixtures.ts';

test('biomeColorsOf：不同温度/湿度群系草、树叶、水体色区分明显', () => {
  const plains = biomeColorsOf('minecraft:plains');
  const desert = biomeColorsOf('minecraft:desert');
  const jungle = biomeColorsOf('minecraft:jungle');
  const swamp = biomeColorsOf('minecraft:swamp');
  const warmOcean = biomeColorsOf('minecraft:warm_ocean');
  const frozenOcean = biomeColorsOf('minecraft:frozen_ocean');

  // 沙漠草比丛林草偏黄（R 更高、G 更低）
  assert.ok(desert.grass[0] > jungle.grass[0]);
  assert.ok(jungle.grass[1] > desert.grass[1]);
  // 沼泽水偏绿、暖海更浅青、冻洋更深蓝
  assert.ok(swamp.water[1] > swamp.water[2]);
  assert.ok(warmOcean.water[1] > frozenOcean.water[1]);
  assert.ok(plains.foliage[1] > plains.foliage[0]);
});

test('grassColorFromClimate / foliageColorFromClimate：极端温度湿度边界稳定在 0..1', () => {
  for (const [t, r] of [[-0.7, 0.9], [0, 0], [0.5, 0.5], [0.95, 0.9], [2.0, 0.0]]) {
    const g = grassColorFromClimate(t, r);
    const f = foliageColorFromClimate(t, r);
    for (const c of [...g, ...f]) assert.ok(c >= 0 && c <= 1, `颜色越界: ${c}`);
  }
});

test('blockTintKind 与 faceReceivesBiomeTint：草方块泥土面不着色，顶面和侧边草皮着色', () => {
  assert.equal(blockTintKind('minecraft:water'), 'water');
  assert.equal(blockTintKind('minecraft:grass_block'), 'grass');
  assert.equal(blockTintKind('minecraft:short_grass'), 'grass');
  assert.equal(blockTintKind('minecraft:oak_leaves'), 'foliage');
  assert.equal(blockTintKind('minecraft:spruce_leaves'), 'fixed');
  assert.equal(blockTintKind('minecraft:stone'), 'none');

  assert.equal(faceReceivesBiomeTint('minecraft:grass_block', 'top', 'minecraft:block/grass_block_top'), true);
  assert.equal(faceReceivesBiomeTint('minecraft:grass_block', 'north', 'minecraft:block/grass_block_side_overlay'), true);
  assert.equal(faceReceivesBiomeTint('minecraft:grass_block', 'north', 'minecraft:block/grass_block_side'), false);
  assert.equal(faceReceivesBiomeTint('minecraft:grass_block', 'bottom', 'minecraft:block/dirt'), false);
});

test('readChunkSections：解码 1.18+ section.biomes（4×4×4 位打包）', () => {
  // 2 种群系，1 bit/项：偶数格 = plains (0)，奇数格 = desert (1)
  let packed = 0n;
  for (let i = 0; i < 64; i++) {
    if (i & 1) packed |= 1n << BigInt(i);
  }
  const section = tag.compound({
    Y: tag.byte(4),
    block_states: tag.compound({
      palette: tag.list('compound', [tag.compound({ Name: tag.string('minecraft:grass_block') })]),
    }),
    biomes: tag.compound({
      palette: tag.list('string', [tag.string('minecraft:plains'), tag.string('minecraft:desert')]),
      data: tag.longArray([packed]),
    }),
  });
  const root = tag.compound({
    DataVersion: tag.int(3955),
    sections: tag.list('compound', [section]),
  });
  const parsed = readChunkSections(root, 0, 0);
  assert.equal(parsed.sections.length, 1);
  const b = parsed.sections[0].biomes;
  assert.ok(b, '应当解出 biomes');
  assert.deepEqual(b.palette, ['minecraft:plains', 'minecraft:desert']);
  assert.equal(b.indices.length, 64);
  assert.equal(b.indices[0], 0);
  assert.equal(b.indices[1], 1);
  assert.equal(b.indices[62], 0);
  assert.equal(b.indices[63], 1);
});

test('真实样本：buildTile 与 renderChunkArea 均携带生物群系调色板数据', async () => {
  if (!hasSample()) return;
  const world = await World.fromStorage(new DirStorage(SAMPLE_WORLD), { label: 'sample' });
  const regions = await world.listRegions('minecraft:overworld');
  const target = regions.find((r) => r.name === 'r.0.0.mca') ?? regions[0];
  assert.ok(target);
  const tile = await buildTile(world, 'minecraft:overworld', target.name);
  assert.ok(tile.biomePalettes && tile.biomePalettes.length >= 1, 'tile 应包含 biomePalettes');
  assert.ok(tile.biomeGrid && tile.biomeGrid.length > 0, 'tile 应包含 biomeGrid');

  const rendered = await renderChunkArea(world, 'minecraft:overworld', target.rx * 32, target.rz * 32, 0);
  assert.ok(rendered.biomePalettes && rendered.biomePalettes.length >= 1, 'render 应包含 biomePalettes');
});
