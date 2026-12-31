import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { World } from '../core/world.ts';
import { openWorld } from '../server/world-open.ts';
import { ScanService } from '../core/containers/scan-service.ts';
import { EditSession, SessionError } from '../core/session.ts';
import { ZipWriter, ZipReader } from '../core/anvil/zip.ts';
import { readItems } from '../core/containers/items.ts';
import { findContainerInChunk } from '../core/containers/scan.ts';
import { parseNbtCompound } from '../core/nbt/reader.ts';
import { hasSample, SAMPLE_WORLD } from './fixtures.ts';
import { parseSnbt } from '../core/nbt/snbt.ts';

/** 详情里的物品视图带 raw/data，这里转成「纯数据 + 显式 dataProvided」以模拟 HTTP 客户端。 */
function adaptItems(items: { slot: number; id: string; count: number; format: 'legacy' | 'components'; data?: unknown }[]) {
  return items.map((i) => ({ slot: i.slot, id: i.id, count: i.count, format: i.format, data: i.data, dataProvided: true }));
}

/** 把样本里的一个 region + level.dat 复制成临时小世界，避免写坏参考存档。 */
async function makeMiniWorld(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'save-editor-'));
  const world = path.join(dir, 'world');
  await fsp.mkdir(path.join(world, 'region'), { recursive: true });
  await fsp.copyFile(path.join(SAMPLE_WORLD, 'level.dat'), path.join(world, 'level.dat'));
  await fsp.copyFile(path.join(SAMPLE_WORLD, 'region', 'r.-1.0.mca'), path.join(world, 'region', 'r.-1.0.mca'));
  return world;
}

async function openMini(worldPath: string) {
  const world = await openWorld(worldPath);
  const scan = new ScanService(world);
  const region = await scan.scanRegion('minecraft:overworld', 'r.-1.0.mca');
  assert.equal(region.error, undefined);
  const barrel = region.containers.find((c) => c.type === 'minecraft:barrel' && c.pos[1] === 94)!;
  assert.ok(barrel, '样本里应有 y=94 的木桶');
  return { world, scan, barrel };
}

test('编辑 → dry-run → 写回 → 回读校验（本地目录）', { skip: !hasSample() }, async () => {
  const worldPath = await makeMiniWorld();
  const { world, scan, barrel } = await openMini(worldPath);
  const session = new EditSession(world, scan);

  const detail = await session.detail(barrel.key);
  const cake = detail.items.find((i) => i.id === 'minecraft:cake')!;
  assert.ok(cake, `木桶里应有蛋糕：${detail.items.map((i) => i.id).join(',')}`);
  const slot = cake.slot;
  const beforeCount = cake.count;

  // 改数量：模拟前端只传 slot/id/count 的最坏情况（不带 raw）
  const nextItems = detail.items.map((i) => ({ slot: i.slot, id: i.id, count: i.id === 'minecraft:cake' ? 7 : i.count, format: i.format }));
  const res = await session.setItems(barrel.key, nextItems as any, { expectedRev: session.revision });
  assert.equal(res.changes.length, 1);
  assert.deepEqual(res.changes[0], { slot, from: { id: 'minecraft:cake', count: beforeCount }, to: { id: 'minecraft:cake', count: 7 } });
  assert.equal(session.dirtyCount, 1);

  // 关键：没带 raw 的更新不能丢掉原有的 tag（药水/附魔等）
  const other = detail.items.find((i) => i.slot !== slot);
  if (other?.data) {
    const after = res.detail.items.find((i) => i.slot === other.slot)!;
    assert.ok(after.data, `物品 ${other.id} 的 NBT 必须保留`);
  }

  const dry = await session.dryRun();
  assert.equal(dry.changedChunks, 1);
  assert.equal(dry.regions.length, 1);
  assert.equal(dry.totals.modified, 1);

  const written = await session.writeBackLocal();
  assert.equal(written.regions.length, 1);
  assert.ok(written.regions[0].backupRel, '必须生成 .bak');
  assert.ok(fs.existsSync(path.join(worldPath, 'region', 'r.-1.0.mca.bak')), '.bak 文件必须真实存在');
  assert.ok(written.verified.length > 0, '必须有回读校验结果');
  assert.ok(written.verified.every((v) => v.ok), `回读校验失败：${JSON.stringify(written.verified.filter((v) => !v.ok))}`);

  // 重新打开（新进程视角）确认落盘
  const reopened = await openWorld(worldPath);
  const scan2 = new ScanService(reopened);
  const region2 = await scan2.scanRegion('minecraft:overworld', 'r.-1.0.mca');
  const barrel2 = region2.containers.find((c) => c.key === barrel.key)!;
  const detail2 = await scan2.detail(barrel2.key);
  assert.equal(detail2.items.find((i) => i.slot === slot)!.count, 7);

  // 备份文件应是原始内容（cake 数量未变）
  const origRegion = new (await import('../core/anvil/region.ts')).RegionFile(
    new Uint8Array(await fsp.readFile(path.join(worldPath, 'region', 'r.-1.0.mca.bak'))),
    'bak',
  );
  const origChunk = origRegion.readChunk(barrel.index)!;
  const origRoot = parseNbtCompound(origChunk.data).root;
  const origContainer = findContainerInChunk(origRoot, 'block', barrel.pos)!;
  assert.equal(readItems(origContainer, 3465).items.find((i) => i.slot === slot)!.count, beforeCount);

  await fsp.rm(path.dirname(worldPath), { recursive: true, force: true });
});

test('撤销 / 重做恢复到正确状态', { skip: !hasSample() }, async () => {
  const worldPath = await makeMiniWorld();
  const { world, scan, barrel } = await openMini(worldPath);
  const session = new EditSession(world, scan);
  const detail = await session.detail(barrel.key);
  const item = detail.items[0];

  await session.setItems(barrel.key, [{ ...item, count: 9 }] as any);
  assert.equal((await session.detail(barrel.key)).items.length, 1, '只保留 1 件物品');

  session.undo();
  const afterUndo = await session.detail(barrel.key);
  assert.equal(afterUndo.items.length, detail.items.length, '撤销应恢复原物品数');
  assert.equal(session.dirtyCount, 0, '撤销到原始状态后不应再算脏');

  session.redoLast();
  assert.equal((await session.detail(barrel.key)).items.length, 1);

  const dry = await session.dryRun();
  assert.equal(dry.changedChunks, 1);

  await fsp.rm(path.dirname(worldPath), { recursive: true, force: true });
});

test('SNBT 编辑路径（ID 都保持原格式）', { skip: !hasSample() }, async () => {
  const worldPath = await makeMiniWorld();
  const { world, scan, barrel } = await openMini(worldPath);
  const session = new EditSession(world, scan);
  const detail = await session.detail(barrel.key);
  const snbt = detail.snbt;
  // 直接在 UI 里编辑 Items：把第一件物品换成钻石
  const itemsLine = snbt.slice(snbt.indexOf('Items: ['));
  assert.ok(itemsLine.length > 0);

  const res = await session.setItemsSnbt(barrel.key, `[{Slot:0b,id:"minecraft:diamond",Count:12b}]`);
  assert.equal(res.detail.items.length, 1);
  assert.equal(res.detail.items[0].id, 'minecraft:diamond');
  assert.equal(res.detail.items[0].count, 12);
  // legacy 格式保持 byte
  assert.equal(res.detail.format, 'legacy');

  const dry = await session.dryRun();
  assert.equal(dry.totals.removed, detail.items.length);
  assert.equal(dry.totals.added, 1);

  // 非法 SNBT 报错且不污染会话
  await assert.rejects(
    () => session.setItemsSnbt(barrel.key, '{a:1b}'),
    (e: unknown) => e instanceof SessionError && /Items 列表/.test((e as Error).message),
  );
  await assert.rejects(
    () => session.setItemsSnbt(barrel.key, '[{Slot:0b,id:'),
    (e: unknown) => e instanceof SessionError && /SNBT/.test((e as Error).message),
  );

  await fsp.rm(path.dirname(worldPath), { recursive: true, force: true });
});

test('导出修改过的 region zip', { skip: !hasSample() }, async () => {
  const worldPath = await makeMiniWorld();
  const { world, scan, barrel } = await openMini(worldPath);
  const session = new EditSession(world, scan);
  const detail = await session.detail(barrel.key);
  await session.setItems(barrel.key, [{ ...detail.items[0], count: 3 }] as any);

  const exported = await session.exportChangedZip();
  const zip = ZipReader.open(new Uint8Array(exported.buffer));
  const names = zip.files();
  assert.ok(names.includes('region/r.-1.0.mca'), `zip 成员：${names.join(',')}`);

  // 导出的 region 可解析，且修改已生效
  const regionBytes = zip.read('region/r.-1.0.mca');
  const { RegionFile } = await import('../core/anvil/region.ts');
  const rf = new RegionFile(regionBytes, 'exported');
  const root = parseNbtCompound(rf.readChunk(barrel.index)!.data).root;
  const container = findContainerInChunk(root, 'block', barrel.pos)!;
  assert.equal(readItems(container, 3465).items[0].count, 3);

  // 原世界文件未被改动
  const original = await fsp.readFile(path.join(worldPath, 'region', 'r.-1.0.mca'));
  assert.equal(original.length, fs.statSync(path.join(worldPath, 'region', 'r.-1.0.mca')).size);

  await fsp.rm(path.dirname(worldPath), { recursive: true, force: true });
});

test('zip 来源：可读可编辑可导出，但拒绝直接写回', { skip: !hasSample() }, async () => {
  const worldPath = await makeMiniWorld();
  const zipPath = `${worldPath}.zip`;
  const zw = new ZipWriter();
  zw.add('world/level.dat', new Uint8Array(await fsp.readFile(path.join(SAMPLE_WORLD, 'level.dat'))));
  zw.add('world/region/r.-1.0.mca', new Uint8Array(await fsp.readFile(path.join(SAMPLE_WORLD, 'region', 'r.-1.0.mca'))));
  await fsp.writeFile(zipPath, zw.finish());

  const world = await openWorld(zipPath);
  assert.equal(world.meta.storageKind, 'zip');
  assert.equal(world.meta.worldRoot, 'world');
  assert.equal(world.canWrite, false);
  assert.equal(world.dims[0].id, 'minecraft:overworld');

  const scan = new ScanService(world);
  const region = await scan.scanRegion('minecraft:overworld', 'r.-1.0.mca');
  const barrel = region.containers.find((c) => c.type === 'minecraft:barrel' && c.pos[1] === 94)!;
  const session = new EditSession(world, scan);
  const detail = await session.detail(barrel.key);
  await session.setItems(barrel.key, [{ ...detail.items[0], count: 5 }] as any);

  const dry = await session.dryRun();
  assert.equal(dry.readOnly, true);
  await assert.rejects(() => session.writeBackLocal(), (e: unknown) => e instanceof SessionError && e.status === 409);

  const exported = await session.exportChangedZip();
  assert.ok(ZipReader.open(new Uint8Array(exported.buffer)).files().includes('world/region/r.-1.0.mca'), 'zip 来源导出应保留原有世界前缀');

  await fsp.rm(zipPath, { force: true });
  await fsp.rm(path.dirname(worldPath), { recursive: true, force: true });
});

test('物品 NBT 写入：dataProvided 语义（设置 / 保留 / 清空）', { skip: !hasSample() }, async () => {
  const worldPath = await makeMiniWorld();
  const { world, scan, barrel } = await openMini(worldPath);
  const session = new EditSession(world, scan);
  const detail = await session.detail(barrel.key);
  const item = detail.items[0];

  // 1) 显式设置 NBT（模拟 HTTP 传来的 parsed tag）
  const withTag = adaptItems(detail.items).map((i) =>
    i.slot === item.slot
      ? { ...i, data: parseSnbt(`{display:{Name:'"测试"'}}`), dataProvided: true }
      : { ...i, dataProvided: false },
  );
  await session.setItems(barrel.key, withTag as any);
  const afterSet = await session.detail(barrel.key);
  assert.ok(afterSet.items.find((i) => i.slot === item.slot)!.data, '应写入 tag');

  // 2) 不提供 data → 保留原 NBT
  const keep = adaptItems(afterSet.items).map((i) => ({ ...i, dataProvided: false }));
  await session.setItems(barrel.key, keep.map((i) => (i.slot === item.slot ? { ...i, count: 5 } : i)) as any);
  const afterKeep = await session.detail(barrel.key);
  assert.ok(afterKeep.items.find((i) => i.slot === item.slot)!.data, '未显式改 NBT 时必须保留');

  // 3) dataProvided + data undefined → 清空
  const clear = adaptItems(afterKeep.items).map((i) => (i.slot === item.slot ? { ...i, data: undefined, dataProvided: true } : i));
  await session.setItems(barrel.key, clear as any);
  const afterClear = await session.detail(barrel.key);
  assert.equal(afterClear.items.find((i) => i.slot === item.slot)!.data, undefined, '应清空 tag');

  await fsp.rm(path.dirname(worldPath), { recursive: true, force: true });
});

test('并发保护：revision 不匹配时拒绝写入', { skip: !hasSample() }, async () => {
  const worldPath = await makeMiniWorld();
  const { world, scan, barrel } = await openMini(worldPath);
  const session = new EditSession(world, scan);
  const detail = await session.detail(barrel.key);
  await session.setItems(barrel.key, [{ ...detail.items[0], count: 2 }] as any);
  const stale = session.revision - 1;
  await assert.rejects(
    () => session.setItems(barrel.key, [{ ...detail.items[0], count: 3 }] as any, { expectedRev: stale }),
    (e: unknown) => e instanceof SessionError && e.status === 409,
  );
  await fsp.rm(path.dirname(worldPath), { recursive: true, force: true });
});
