import test from 'node:test';
import assert from 'node:assert/strict';

import { tag, type CompoundTag } from '../core/nbt/tags.ts';
import { parseSnbt } from '../core/nbt/snbt.ts';
import { classifyContainer, KNOWN_BLOCK_CONTAINERS } from '../core/containers/types.ts';
import { readItems, writeItems, formatFromDataVersion, customNameOf, parseTextComponent, type ItemStack } from '../core/containers/items.ts';
import { scanChunkRoot, findContainerInChunk, containerKey } from '../core/containers/scan.ts';
import { World } from '../core/world.ts';
import { openWorld } from '../server/world-open.ts';
import { ScanService, containerStats } from '../core/containers/scan-service.ts';
import { hasSample, SAMPLE_WORLD } from './fixtures.ts';

function chunkWith(blockEntities: CompoundTag[], entities: CompoundTag[] = []): CompoundTag {
  return tag.compound({
    xPos: tag.int(0),
    zPos: tag.int(0),
    DataVersion: tag.int(3465),
    Status: tag.string('minecraft:full'),
    block_entities: tag.list('compound', blockEntities),
    entities: tag.list('compound', entities),
  });
}

test('容器类型表：槽位数与列数', () => {
  assert.equal(classifyContainer('minecraft:chest', 'block', 0).slots, 27);
  assert.equal(classifyContainer('minecraft:barrel', 'block', 0).slots, 27);
  assert.equal(classifyContainer('minecraft:red_shulker_box', 'block', 0).slots, 27);
  assert.equal(classifyContainer('minecraft:hopper', 'block', 0).slots, 5);
  assert.equal(classifyContainer('minecraft:hopper', 'block', 0).columns, 5);
  assert.equal(classifyContainer('minecraft:brewing_stand', 'block', 0).slots, 5);
  assert.equal(classifyContainer('minecraft:chiseled_bookshelf', 'block', 0).slots, 6);
  assert.equal(classifyContainer('minecraft:campfire', 'block', 0).slots, 4);
  assert.equal(classifyContainer('minecraft:decorated_pot', 'block', 0).slots, 1);
  assert.equal(classifyContainer('minecraft:chest_minecart', 'entity', 0).slots, 27);
  assert.equal(classifyContainer('minecraft:donkey', 'entity', 0).slots, 15);
  // 模组容器：启发式 27 格
  assert.equal(classifyContainer('somemod:storage_crate', 'block', 3).known, true);
  // 完全未知：按最大槽位推断
  const unknown = classifyContainer('somemod:weird_thing', 'block', 11);
  assert.equal(unknown.slots, 12);
  assert.equal(unknown.known, false);
  // Items 超出类型表槽位时以 Items 为准（不被截断）
  assert.equal(classifyContainer('minecraft:chest', 'block', 53).slots, 54);
  assert.ok(KNOWN_BLOCK_CONTAINERS.has('minecraft:chest'));
});

test('1.20.1 物品读取与写回保持 legacy 格式', () => {
  const container = parseSnbt(
    `{Items:[{Slot:0b,id:"minecraft:diamond",Count:4b,tag:{display:{Name:'"钻石"'}}},{Slot:5b,id:"minecraft:stone",Count:64b}]}`,
  ) as CompoundTag;
  const read = readItems(container, 3465);
  assert.equal(read.format, 'legacy');
  assert.equal(read.items.length, 2);
  assert.equal(read.items[0].slot, 0);
  assert.equal(read.items[0].count, 4);
  assert.equal(read.items[0].id, 'minecraft:diamond');
  assert.equal(customNameOf(read.items[0]), '钻石');

  // 改数量 + 新增 + 删除
  const items: ItemStack[] = [
    { ...read.items[0], count: 16 },
    { slot: 8, id: 'minecraft:emerald', count: 3, format: 'legacy' },
  ];
  writeItems(container, items, { formatHint: 'legacy', dataVersion: 3465 });
  const list = container.value.get('Items');
  assert.equal(list?.type, 'list');
  const values = (list as any).value as CompoundTag[];
  assert.equal(values.length, 2);
  // 必须仍是 Slot/Count/tag，且 tag 原样保留
  assert.equal(values[0].value.get('Slot')?.type, 'byte');
  assert.equal((values[0].value.get('Count') as any).value, 16);
  assert.ok(values[0].value.has('tag'));
  assert.equal(values[1].value.get('Slot')?.type, 'byte');
  // 不允许混写 components
  assert.ok(!values[1].value.has('count'));
  assert.ok(!values[1].value.has('components'));
});

test('1.20.5 物品读取与写回保持 components 格式', () => {
  const container = parseSnbt(
    `{Items:[{slot:0,id:"minecraft:diamond_sword",count:1,components:{"minecraft:damage":3}}]}`,
  ) as CompoundTag;
  const read = readItems(container, 3837);
  assert.equal(read.format, 'components');
  assert.equal(read.items[0].slot, 0);
  const items: ItemStack[] = [{ ...read.items[0], count: 1 }, { slot: 3, id: 'minecraft:apple', count: 5, format: 'components' }];
  writeItems(container, items, { formatHint: 'components', dataVersion: 3837 });
  const values = (container.value.get('Items') as any).value as CompoundTag[];
  assert.equal(values[0].value.get('slot')?.type, 'int');
  assert.equal(values[0].value.get('count')?.type, 'int');
  assert.ok(values[0].value.has('components'));
  assert.ok(!values[0].value.has('Slot'));
  assert.ok(!values[0].value.has('Count'));
  assert.equal(formatFromDataVersion(3837), 'components');
  assert.equal(formatFromDataVersion(3465), 'legacy');
});

test('物品写回保留模组自定义字段', () => {
  const container = parseSnbt(
    `{Items:[{Slot:2b,id:"ae2:item_storage_cell",Count:1b,tag:{customModData:{foo:1,L:[L;5L]},display:{Name:'"终端"'}}}]}`,
  ) as CompoundTag;
  const read = readItems(container, 3465);
  writeItems(container, [{ ...read.items[0], count: 1 }], { formatHint: 'legacy' });
  const item = (container.value.get('Items') as any).value[0] as CompoundTag;
  const tagTag = item.value.get('tag') as CompoundTag;
  assert.ok(tagTag.value.has('customModData'), '未知字段必须保留');
  assert.equal(((tagTag.value.get('customModData') as CompoundTag).value.get('L') as any).type, 'longArray');
});

test('空容器按 DataVersion 兜底格式', () => {
  const container = tag.compound({ id: tag.string('minecraft:chest'), Items: tag.list('compound', []) });
  const read = readItems(container, 3465);
  assert.equal(read.format, 'legacy');
  assert.equal(read.items.length, 0);
  writeItems(container, [{ slot: 0, id: 'minecraft:apple', count: 1, format: 'legacy' }], { formatHint: 'legacy' });
  const item = (container.value.get('Items') as any).value[0] as CompoundTag;
  assert.equal(item.value.get('Count')?.type, 'byte');
});

test('chunk 扫描：方块实体与实体容器', () => {
  const chest = parseSnbt(`{id:"minecraft:chest",x:10,y:64,z:-5,Items:[{Slot:0b,id:"minecraft:apple",Count:2b}]}`) as CompoundTag;
  const cart = parseSnbt(`{id:"minecraft:chest_minecart",Pos:[10.5d,64.0d,-5.2d],Items:[{Slot:1b,id:"minecraft:coal",Count:7b}]}`) as CompoundTag;
  const junk = parseSnbt(`{id:"minecraft:sign",x:0,y:64,z:0,Text1:'"hi"'}`) as CompoundTag;
  const root = chunkWith([chest, junk], [cart]);
  const scan = scanChunkRoot(root, { dim: 'minecraft:overworld', regionName: 'r.0.0.mca', chunkX: 0, chunkZ: -1, index: 0 });
  assert.equal(scan.blockEntities, 2);
  assert.equal(scan.entities, 1);
  assert.equal(scan.containers.length, 2);
  const blockC = scan.containers.find((c) => c.kind === 'block')!;
  const entC = scan.containers.find((c) => c.kind === 'entity')!;
  assert.deepEqual(blockC.pos, [10, 64, -5]);
  assert.equal(blockC.slots, 27);
  assert.equal(blockC.itemCount, 1);
  assert.equal(blockC.key, containerKey('minecraft:overworld', 'block', [10, 64, -5]));
  assert.deepEqual(entC.pos, [10, 64, -6], '实体坐标向下取整');
  assert.equal(entC.slots, 27);
  assert.equal(entC.label, '运输矿车');

  // 定位找回
  const found = findContainerInChunk(root, 'block', [10, 64, -5]);
  assert.ok(found);
  assert.equal(found!.value.get('Items')?.type, 'list');
});

test('chunk 扫描兼容 1.17 的 Level.TileEntities 布局', () => {
  const be = parseSnbt(`{id:"minecraft:barrel",x:1,y:2,z:3,Items:[{Slot:0b,id:"minecraft:bread",Count:3b}]}`) as CompoundTag;
  const root = tag.compound({
    DataVersion: tag.int(3120),
    Level: tag.compound({
      TileEntities: tag.list('compound', [be]),
      Entities: tag.list('compound', []),
    }),
  });
  const scan = scanChunkRoot(root, { dim: 'minecraft:overworld', regionName: 'r.0.0.mca', chunkX: 0, chunkZ: 0, index: 1 });
  assert.equal(scan.containers.length, 1);
  assert.equal(scan.containers[0].type, 'minecraft:barrel');
});

test('文本组件解析', () => {
  assert.equal(parseTextComponent('"钻石"'), '钻石');
  assert.equal(parseTextComponent('{"text":"钻石","color":"red"}'), '钻石');
  assert.equal(parseTextComponent('{"extra":[{"text":"a"},{"text":"b"}]}'), 'ab');
  assert.equal(parseTextComponent('{"translate":"block.minecraft.chest"}'), 'block.minecraft.chest');
});

test('实机：扫描样本 region 能发现木桶/雕纹书架', { skip: !hasSample() }, async () => {
  const world = await openWorld(SAMPLE_WORLD);
  assert.equal(world.meta.dataVersion, 3465);
  assert.ok(world.dims.length >= 32, `维度应 >= 32，实际 ${world.dims.length}`);
  console.log('  ↳ 维度数', world.dims.length, world.dims.slice(0, 4).map((d) => d.id).join(','));
  assert.equal(world.dims[0].id, 'minecraft:overworld');

  const regions = await world.listRegions('minecraft:overworld');
  assert.ok(regions.length > 2000, `主世界 region 数应 > 2000，实际 ${regions.length}`);

  const scan = new ScanService(world);
  const result = await scan.scanRegion('minecraft:overworld', 'r.-1.0.mca');
  assert.equal(result.error, undefined);
  assert.ok(result.chunks.length > 500, `chunk 数 ${result.chunks.length}`);
  assert.ok(result.containers.length > 0, '应发现容器');

  const stats = containerStats(result.containers);
  assert.ok(stats.total > 20, `容器数 ${stats.total}`);
  assert.ok(stats.unknown >= 0);

  const types = new Set(result.containers.map((c) => c.type));
  assert.ok(types.has('minecraft:barrel') || types.has('minecraft:chiseled_bookshelf'), `类型：${[...types].join(',')}`);

  // 已知的那只木桶：(-251,94,98)，2 件物品
  const barrel = result.containers.find((c) => c.type === 'minecraft:barrel' && c.pos[1] === 94);
  assert.ok(barrel, '应找到 y=94 的木桶');
  assert.equal(barrel!.slots, 27);
  assert.equal(barrel!.itemCount, 2);

  const detail = await scan.detail(barrel!.key);
  assert.equal(detail.items.length, 2);
  assert.ok(detail.snbt.includes('Items'));
  assert.equal(detail.format, 'legacy');
  // 物品按槽位排序
  assert.deepEqual(detail.items.map((i) => i.slot), [...detail.items.map((i) => i.slot)].sort((a, b) => a - b));
});
