import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { World } from '../core/world.ts';
import { DirStorage } from '../server/storage-node.ts';
import {
  parsePlayerDat,
  describePlayer,
  summarizePlayer,
  applyPlayerInventory,
  serializePlayerDat,
  setPlayerScalar,
  uuidFromIntArray,
  uuidToIntArray,
  playerSlotLayout,
  slotKindOf,
} from '../core/players/player.ts';
import { listPlayers, readPlayer, writePlayer, uuidOfFile, SCALAR_WHITELIST } from '../core/players/service.ts';

/** 实测样本：1.21.1 + AE2 的玩家文件（5 件物品，含 components 写法）。 */
const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'player-1.21.1.dat');
const UUID = '54856df6-1ab9-3592-962c-7221ef378bb3';

function hasFixture(): boolean {
  return fs.existsSync(FIXTURE);
}

/** 造一个临时世界目录，把 fixture 放进 playerdata/。 */
async function tempWorld(): Promise<{ dir: string; world: World } | null> {
  if (!hasFixture()) return null;
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mc-player-'));
  await fs.promises.mkdir(path.join(dir, 'world', 'playerdata'), { recursive: true });
  await fs.promises.mkdir(path.join(dir, 'world', 'region'), { recursive: true });
  await fs.promises.copyFile(FIXTURE, path.join(dir, 'world', 'playerdata', `${UUID}.dat`));
  // 最小 level.dat：从真实样本借一个，没有就跳过
  const sample = process.env.SAVE_EDITOR_SAMPLE ?? '/mnt/d/Code/log-analysis/save/world';
  const lvl = path.join(sample, 'level.dat');
  if (!fs.existsSync(lvl)) return null;
  await fs.promises.copyFile(lvl, path.join(dir, 'world', 'level.dat'));
  // region 目录要有一个 .mca 才能被识别为维度，借一个最小的
  const regDir = path.join(sample, 'region');
  const first = fs.readdirSync(regDir).find((n) => n.endsWith('.mca'));
  if (!first) return null;
  await fs.promises.copyFile(path.join(regDir, first), path.join(dir, 'world', 'region', first));
  await fs.promises.writeFile(
    path.join(dir, 'world', 'usercache.json'),
    JSON.stringify([{ name: 'Tester', uuid: UUID }]),
  );
  const world = await World.fromStorage(new DirStorage(path.join(dir, 'world')), { label: 'tmp' });
  return { dir: path.join(dir, 'world'), world };
}

test('uuidOfFile：带连字符 / 不带 / .dat_old 都能认', () => {
  assert.equal(uuidOfFile(`${UUID}.dat`), UUID);
  assert.equal(uuidOfFile(`${UUID}.dat_old`), UUID);
  assert.equal(uuidOfFile('54856df61ab93592962c7221ef378bb3.dat'), UUID);
  assert.equal(uuidOfFile('not-a-uuid.dat'), null);
});

test('uuidFromIntArray / uuidToIntArray 互逆（含负数）', () => {
  const arr = uuidToIntArray(UUID);
  assert.ok(arr);
  assert.equal(uuidFromIntArray(arr), UUID);
  // 负数（高位为 1）也要正确
  const back = uuidToIntArray(uuidFromIntArray([-1, -1, -1, -1])!);
  assert.deepEqual(back, [-1, -1, -1, -1]);
});

test('parsePlayerDat + summarize：1.21.1 样本的摘要字段', () => {
  if (!hasFixture()) return;
  const { root, wasGzip } = parsePlayerDat(new Uint8Array(fs.readFileSync(FIXTURE)));
  assert.equal(wasGzip, true);
  const s = summarizePlayer(root, { uuid: UUID, bytes: 0, mtimeMs: null, hasOld: false, name: 'Tester' });
  assert.equal(s.health, 20);
  assert.equal(s.foodLevel, 20);
  assert.equal(s.gameType, 1);
  assert.equal(s.dimension, 'minecraft:overworld');
  assert.equal(s.nbtUuid, UUID);
  assert.equal(s.name, 'Tester');
  // 关键：5 件物品必须全部读出来（曾因 Slot/count 混写被判成 0）
  assert.equal(s.inventoryCount, 5);
  assert.equal(s.enderCount, 0);
});

test('describePlayer：混合格式物品都能读（Slot + count + components）', () => {
  if (!hasFixture()) return;
  const { root } = parsePlayerDat(new Uint8Array(fs.readFileSync(FIXTURE)));
  const d = describePlayer(root, { uuid: UUID, bytes: 0, mtimeMs: null, hasOld: false }, '');
  const bySlot = new Map(d.inventory.map((i) => [i.slot, i]));
  assert.equal(bySlot.size, 5);
  assert.equal(bySlot.get(0)?.id, 'ae2:wireless_crafting_terminal');
  assert.equal(bySlot.get(0)?.count, 1);
  // 第 0 件是 components 写法，其它是 legacy —— 两种都要能读
  assert.equal(bySlot.get(0)?.format, 'components');
  assert.equal(bySlot.get(1)?.format, 'legacy');
  assert.equal(bySlot.get(1)?.count, 64);
  assert.equal(bySlot.get(22)?.id, 'ae2:wireless_booster');
});

test('写回往返：改数量后字节可重新解析，其它字段不丢', () => {
  if (!hasFixture()) return;
  const buf = new Uint8Array(fs.readFileSync(FIXTURE));
  const { root, wasGzip } = parsePlayerDat(buf);
  const before = describePlayer(root, { uuid: UUID, bytes: 0, mtimeMs: null, hasOld: false }, '');
  const topKeysBefore = [...root.value.keys()].sort();

  const next = before.inventory.map((i) => (i.slot === 1 ? { ...i, count: 16 } : i));
  applyPlayerInventory(root, next, undefined, before.dataVersion);
  const out = serializePlayerDat(root, wasGzip);
  assert.ok(out.length > 0);

  const reread = parsePlayerDat(out);
  const after = describePlayer(reread.root, { uuid: UUID, bytes: 0, mtimeMs: null, hasOld: false }, '');
  assert.equal(after.inventory.find((i) => i.slot === 1)?.count, 16);
  assert.equal(after.inventory.length, 5);
  // 顶层键集合不能变（Brain / attributes / recipeBook 等必须原样保留）
  assert.deepEqual([...reread.root.value.keys()].sort(), topKeysBefore);
  assert.equal(after.health, 20);
  assert.equal(after.xpLevel, 0);
});

test('setPlayerScalar：按原 tag 类型写入，非法值被拒', () => {
  if (!hasFixture()) return;
  const { root } = parsePlayerDat(new Uint8Array(fs.readFileSync(FIXTURE)));
  assert.equal(setPlayerScalar(root, 'XpLevel', '42'), true);
  assert.equal(root.value.get('XpLevel')?.value, 42);
  assert.equal(setPlayerScalar(root, 'Health', '7.5'), true);
  assert.equal(root.value.get('Health')?.value, 7.5);
  assert.equal(setPlayerScalar(root, 'XpLevel', 'abc'), false);
  assert.equal(setPlayerScalar(root, 'NoSuchField', '1'), false);
});

test('playerSlotLayout：41 个背包槽 + 27 个末影箱槽', () => {
  const inv = playerSlotLayout(false);
  assert.equal(inv.length, 41);
  assert.equal(inv[0].kind, 'hotbar');
  assert.equal(inv[9].kind, 'main');
  assert.equal(inv[36].kind, 'armor');
  assert.equal(inv[36].hint, 'boots');
  assert.equal(inv[40].kind, 'offhand');
  assert.equal(playerSlotLayout(true).length, 27);
  assert.equal(slotKindOf(0), 'hotbar');
  assert.equal(slotKindOf(40), 'offhand');
});

test('listPlayers：读到玩家名与物品数', async () => {
  const t = await tempWorld();
  if (!t) return;
  const res = await listPlayers(t.world);
  assert.equal(res.players.length, 1);
  const p = res.players[0];
  assert.equal(p.uuid, UUID);
  assert.equal(p.name, 'Tester');
  assert.equal(p.inventoryCount, 5);
});

test('readPlayer + writePlayer：改数量写盘、留备份、回读校验', async () => {
  const t = await tempWorld();
  if (!t) return;
  const detail = await readPlayer(t.world, UUID);
  assert.equal(detail.inventory.length, 5);
  assert.ok(detail.snbt.includes('Inventory'));

  const nextInv = detail.inventory.map((i) => (i.slot === 3 ? { ...i, count: 8 } : i));
  const res = await writePlayer(t.world, UUID, { inventory: nextInv });
  assert.equal(res.uuid, UUID);
  assert.ok(res.backupRel, '必须留备份');
  assert.equal(res.verified.find((v) => v.slot === 3)?.count, 8);

  // 备份内容必须是原始字节
  const backup = await t.world.readRel(res.backupRel!);
  const original = new Uint8Array(fs.readFileSync(FIXTURE));
  assert.deepEqual(new Uint8Array(backup), original);

  // 回读确认
  const again = await readPlayer(t.world, UUID);
  assert.equal(again.inventory.find((i) => i.slot === 3)?.count, 8);
  assert.equal(again.inventory.length, 5);
  assert.equal(again.health, 20);
});

test('writePlayer：标量字段白名单生效', async () => {
  const t = await tempWorld();
  if (!t) return;
  await assert.rejects(() => writePlayer(t.world, UUID, { scalars: { Brain: 'x' } }), /不允许修改字段/);
  const res = await writePlayer(t.world, UUID, { scalars: { XpLevel: '30', Health: '10' } });
  assert.ok(res.bytesAfter > 0);
  const again = await readPlayer(t.world, UUID);
  assert.equal(again.xpLevel, 30);
  assert.equal(again.health, 10);
});

test('writePlayer：只改末影箱不会清空背包', async () => {
  const t = await tempWorld();
  if (!t) return;
  const res = await writePlayer(t.world, UUID, {
    enderItems: [{ slot: 0, id: 'minecraft:diamond', count: 5, format: 'legacy' }],
  });
  assert.ok(res.bytesAfter > 0);
  const again = await readPlayer(t.world, UUID);
  assert.equal(again.inventory.length, 5, '背包不能被清空');
  assert.equal(again.enderItems.length, 1);
  assert.equal(again.enderItems[0].id, 'minecraft:diamond');
});

test('readPlayer：不存在的玩家报 404', async () => {
  const t = await tempWorld();
  if (!t) return;
  await assert.rejects(() => readPlayer(t.world, '00000000-0000-0000-0000-000000000000'), /找不到玩家/);
});

test('writePlayer：非法 UUID 被拒', async () => {
  const t = await tempWorld();
  if (!t) return;
  await assert.rejects(() => writePlayer(t.world, '../etc/passwd', { scalars: {} }), /不是合法的玩家 UUID/);
});

test('SCALAR_WHITELIST 覆盖常用字段但不含危险字段', () => {
  for (const k of ['Health', 'foodLevel', 'XpLevel', 'playerGameType']) assert.ok(SCALAR_WHITELIST.has(k), k);
  for (const k of ['Brain', 'attributes', 'recipeBook', 'Inventory', 'UUID']) assert.ok(!SCALAR_WHITELIST.has(k), k);
});

test('tree 写回：整棵树替换，能改任意字段', async () => {
  const t = await tempWorld();
  if (!t) return;
  const detail = await readPlayer(t.world, UUID);
  const tree = JSON.parse(JSON.stringify(detail.tree)) as { t: string; v: [string, any][] };
  assert.equal(tree.t, 'compound');
  // 改一个平时没有专用 UI 的字段：Score
  const scoreEntry = tree.v.find(([k]) => k === 'Score');
  assert.ok(scoreEntry, '样本里应该有 Score');
  scoreEntry![1] = { t: 'int', v: 1234 };
  // 再加一个自定义字段（模拟模组数据）
  tree.v.push(['TestMod:custom', { t: 'string', v: 'hello' }]);

  const res = await writePlayer(t.world, UUID, { tree });
  assert.ok(res.bytesAfter > 0);
  const again = await readPlayer(t.world, UUID);
  assert.equal(again.score, 1234);
  assert.ok(again.snbt.includes('TestMod:custom'));
});

test('tree 写回：UUID 被保护，改了会被拒绝', async () => {
  const t = await tempWorld();
  if (!t) return;
  const detail = await readPlayer(t.world, UUID);
  const tree = JSON.parse(JSON.stringify(detail.tree)) as { t: string; v: [string, any][] };
  const uuidEntry = tree.v.find(([k]) => k === 'UUID');
  assert.ok(uuidEntry);
  uuidEntry![1] = { t: 'intArray', v: [1, 2, 3, 4] };
  await assert.rejects(() => writePlayer(t.world, UUID, { tree }), /不允许修改玩家 UUID/);
});

test('tree 写回：树里丢了 UUID 会自动补回', async () => {
  const t = await tempWorld();
  if (!t) return;
  const detail = await readPlayer(t.world, UUID);
  const tree = JSON.parse(JSON.stringify(detail.tree)) as { t: string; v: [string, any][] };
  tree.v = tree.v.filter(([k]) => k !== 'UUID');
  await writePlayer(t.world, UUID, { tree });
  const again = await readPlayer(t.world, UUID);
  assert.equal(again.nbtUuid, UUID, 'UUID 必须被自动补回');
});

test('readPlayer 返回可编辑的 tree', async () => {
  const t = await tempWorld();
  if (!t) return;
  const detail = await readPlayer(t.world, UUID);
  const tree = detail.tree as { t: string; v: [string, unknown][] };
  assert.equal(tree.t, 'compound');
  const keys = tree.v.map(([k]) => k);
  for (const k of ['Inventory', 'Health', 'DataVersion', 'Pos']) assert.ok(keys.includes(k), `tree 里缺少 ${k}`);
});

test('物品级 NBT：读出来带 dataSnbt + dataTree，且能改回', async () => {
  const t = await tempWorld();
  if (!t) return;
  const detail = await readPlayer(t.world, UUID);
  // 样本里 slot 0 是带 components 的那件（1.21.1 混合格式）
  const withNbt = detail.inventory.find((i) => i.data);
  assert.ok(withNbt, '样本里应该有带 NBT 的物品');
  assert.ok(withNbt!.dataSnbt && withNbt!.dataSnbt!.length > 0, 'dataSnbt 不能为空');
  assert.ok(withNbt!.dataTree, 'dataTree 不能为空（前端树编辑器要用）');

  // 给另一件物品加一段 NBT，走 items 增量路径
  const target = detail.inventory.find((i) => i.slot === 1)!;
  assert.equal(target.data, undefined, 'slot 1 原本应该没有 NBT');
  const nextInv = detail.inventory.map((i) =>
    i.slot === 1 ? { ...i, dataSnbt: '{display:{Name:\'{"text":"测试改名"}\'}}', format: 'legacy' as const } : i,
  );
  const res = await writePlayer(t.world, UUID, { inventory: nextInv });
  assert.ok(res.bytesAfter > 0);

  const again = await readPlayer(t.world, UUID);
  const s1 = again.inventory.find((i) => i.slot === 1)!;
  assert.ok(s1.dataSnbt?.includes('测试改名'), `NBT 应该写进去，实际：${s1.dataSnbt}`);
  // 原来带 NBT 的那件必须原样保留
  const still = again.inventory.find((i) => i.slot === withNbt!.slot)!;
  assert.ok(still.dataSnbt, '原有物品的 NBT 不能被弄丢');
});

test('物品级 NBT：清空 dataSnbt 会删除 NBT', async () => {
  const t = await tempWorld();
  if (!t) return;
  const detail = await readPlayer(t.world, UUID);
  const withNbt = detail.inventory.find((i) => i.data)!;
  // 复刻前端「删除 NBT」的 payload：data 必须置空，否则旧值会被写回
  const nextInv = detail.inventory.map((i) =>
    i.slot === withNbt.slot
      ? { ...i, data: undefined, dataSnbt: null, dataTree: null, clearData: true }
      : i,
  );
  await writePlayer(t.world, UUID, { inventory: nextInv });
  const again = await readPlayer(t.world, UUID);
  const after = again.inventory.find((i) => i.slot === withNbt.slot)!;
  assert.equal(after.dataSnbt, null, '清空后应该没有 NBT');
});

test('饰品里的物品也带 dataTree', async () => {
  if (!fs.existsSync(path.join(import.meta.dirname, 'fixtures', 'player-curios-1.20.1.dat'))) return;
  // 用 Curios fixture 造一个世界
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mc-curio-'));
  await fs.promises.mkdir(path.join(dir, 'world', 'playerdata'), { recursive: true });
  await fs.promises.mkdir(path.join(dir, 'world', 'region'), { recursive: true });
  const CURIOS_UUID = '11903f15-cbd4-4fff-9225-0aac7ed87c77';
  await fs.promises.copyFile(
    path.join(import.meta.dirname, 'fixtures', 'player-curios-1.20.1.dat'),
    path.join(dir, 'world', 'playerdata', `${CURIOS_UUID}.dat`),
  );
  const sample = process.env.SAVE_EDITOR_SAMPLE ?? '/mnt/d/Code/log-analysis/save/world';
  const lvl = path.join(sample, 'level.dat');
  if (!fs.existsSync(lvl)) return;
  await fs.promises.copyFile(lvl, path.join(dir, 'world', 'level.dat'));
  const regDir = path.join(sample, 'region');
  const first = fs.readdirSync(regDir).find((n) => n.endsWith('.mca'));
  if (!first) return;
  await fs.promises.copyFile(path.join(regDir, first), path.join(dir, 'world', 'region', first));
  const world = await World.fromStorage(new DirStorage(path.join(dir, 'world')), { label: 'curio' });
  const detail = await readPlayer(world, CURIOS_UUID);
  const head = detail.accessories.groups.find((g) => g.id === 'head');
  assert.ok(head);
  const item = head!.items[0];
  assert.ok(item, 'head 槽应该有饰品');
  assert.ok(item.dataTree, '饰品物品也要带 dataTree');
  assert.ok(item.dataSnbt, '饰品物品也要带 dataSnbt');
});

test('回归：只改数量不会清掉物品 NBT（附魔/绑定数据丢失 bug）', async () => {
  const t = await tempWorld();
  if (!t) return;
  const detail = await readPlayer(t.world, UUID);
  const withNbt = detail.inventory.find((i) => i.data)!;
  assert.ok(withNbt.dataSnbt, '前提：这件物品有 NBT');
  const beforeNbt = withNbt.dataSnbt;

  // 只改数量，完全不碰 NBT 字段（data / dataSnbt / clearData 都不动）
  const nextInv = detail.inventory.map((i) =>
    i.slot === withNbt.slot ? { ...i, count: i.count + 1 } : i,
  );
  await writePlayer(t.world, UUID, { inventory: nextInv as any });

  const again = await readPlayer(t.world, UUID);
  const after = again.inventory.find((i) => i.slot === withNbt.slot)!;
  assert.equal(after.count, withNbt.count + 1, '数量应该变了');
  assert.ok(after.dataSnbt, 'NBT 必须保留（这里曾经被静默清空）');
  assert.equal(after.dataSnbt, beforeNbt, 'NBT 内容必须一字不差');
});

test('回归：改一件物品的 NBT 不影响同批其它物品的 NBT', async () => {
  const t = await tempWorld();
  if (!t) return;
  const detail = await readPlayer(t.world, UUID);
  const withNbt = detail.inventory.find((i) => i.data)!;
  const plain = detail.inventory.find((i) => !i.data)!;
  assert.ok(withNbt && plain, '样本里应该同时有「有 NBT」和「无 NBT」的物品');

  // 只给 plain 加 NBT
  const nextInv = detail.inventory.map((i) =>
    i.slot === plain.slot ? { ...i, dataSnbt: '{display:{Name:\'{"text":"新名字"}\'}}' } : i,
  );
  await writePlayer(t.world, UUID, { inventory: nextInv as any });

  const again = await readPlayer(t.world, UUID);
  const withNbtAfter = again.inventory.find((i) => i.slot === withNbt.slot)!;
  const plainAfter = again.inventory.find((i) => i.slot === plain.slot)!;
  assert.equal(plainAfter.dataSnbt?.includes('新名字'), true, '新 NBT 应该写进去');
  assert.equal(withNbtAfter.dataSnbt, withNbt.dataSnbt, '其它物品的 NBT 不能被牵连');
});

test('回归：混合格式（count+Slot+components）写回后键名不变', async () => {
  const t = await tempWorld();
  if (!t) return;
  const detail = await readPlayer(t.world, UUID);
  const mixed = detail.inventory.find((i) => i.format === 'components')!;
  assert.ok(mixed, '样本里应该有 components 格式的物品');

  // 改数量后回读，格式必须还是 components
  const nextInv = detail.inventory.map((i) => (i.slot === mixed.slot ? { ...i, count: 2 } : i));
  await writePlayer(t.world, UUID, { inventory: nextInv as any });

  const again = await readPlayer(t.world, UUID);
  const after = again.inventory.find((i) => i.slot === mixed.slot)!;
  assert.equal(after.format, 'components', '不能把 components 物品降级成 legacy');
  assert.equal(after.count, 2);
  assert.ok(after.dataSnbt, 'components 内容必须保留');
});

test('listPlayers：从服务器根目录（world 上一级）读取 usernamecache.json 映射', async () => {
  const t = await tempWorld();
  if (!t) return;
  // 删掉 world/usercache.json，改为在服务器根目录（world 的父目录）放 usernamecache.json
  await fs.promises.unlink(path.join(t.dir, 'usercache.json'));
  const serverRoot = path.dirname(t.dir);
  await fs.promises.writeFile(
    path.join(serverRoot, 'usernamecache.json'),
    JSON.stringify({ [UUID]: 'HuyilFromRoot' }),
  );
  const res = await listPlayers(t.world);
  assert.equal(res.players.length, 1);
  assert.equal(res.players[0].uuid, UUID);
  assert.equal(res.players[0].name, 'HuyilFromRoot');
  assert.ok(res.nameSources.some((s) => s.startsWith('usernamecache.json')));
});
