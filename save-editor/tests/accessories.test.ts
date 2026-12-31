import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { parsePlayerDat, serializePlayerDat } from '../core/players/player.ts';
import { readAccessories, writeAccessories, curioLabel, scanUnknownItemLists } from '../core/players/accessories.ts';
import { getCompound, getList, tag } from '../core/nbt/tags.ts';

/** 真实样本：FTB Skies 2（Forge 1.20.1 + Curios），head 槽戴着 ae2lt:pigmee_fumo。 */
const CURIOS_FIXTURE = path.join(import.meta.dirname, 'fixtures', 'player-curios-1.20.1.dat');

function hasCurios(): boolean {
  return fs.existsSync(CURIOS_FIXTURE);
}
function loadRoot() {
  const { root } = parsePlayerDat(new Uint8Array(fs.readFileSync(CURIOS_FIXTURE)));
  return root;
}

test('readAccessories：从 ForgeCaps["curios:inventory"] 读出全部槽位', () => {
  if (!hasCurios()) return;
  const acc = readAccessories(loadRoot());
  assert.equal(acc.available, true);
  assert.ok(acc.groups.length >= 10, `应该有很多槽位类型，实际 ${acc.groups.length}`);
  const ids = acc.groups.map((g) => g.id);
  for (const expected of ['head', 'necklace', 'ring', 'belt', 'charm']) {
    assert.ok(ids.includes(expected), `缺少槽位 ${expected}`);
  }
  // ring 在样本里有 3 个子槽
  const ring = acc.groups.find((g) => g.id === 'ring');
  assert.ok(ring);
  assert.equal(ring!.size, 3);
});

test('readAccessories：head 槽的饰品被正确读出（含 tag）', () => {
  if (!hasCurios()) return;
  const acc = readAccessories(loadRoot());
  const head = acc.groups.find((g) => g.id === 'head');
  assert.ok(head);
  assert.equal(head!.items.length, 1);
  assert.equal(head!.items[0].id, 'ae2lt:pigmee_fumo');
  assert.equal(head!.items[0].count, 1);
  // 物品自带 tag（CorpseCuriosSlot），必须保留
  assert.ok(head!.items[0].data, '饰品的 tag 不能丢');
  assert.equal(acc.totalItems, 1);
});

test('readAccessories：没有饰品数据时给出可用原因而不是静默空', () => {
  // 用 1.21.1 那个没有 curios 的样本
  const noCurios = path.join(import.meta.dirname, 'fixtures', 'player-1.21.1.dat');
  if (!fs.existsSync(noCurios)) return;
  const { root } = parsePlayerDat(new Uint8Array(fs.readFileSync(noCurios)));
  const acc = readAccessories(root);
  assert.equal(acc.available, false);
  assert.equal(acc.groups.length, 0);
  assert.ok(acc.reason && acc.reason.length > 0, '必须说明为什么没有');
});

test('writeAccessories：改 ring 槽后写回，其它槽位与 tag 不受影响', () => {
  if (!hasCurios()) return;
  const root = loadRoot();
  const before = readAccessories(root);
  const ring = before.groups.find((g) => g.id === 'ring')!;

  const res = writeAccessories(root, [
    { id: 'ring', items: [{ slot: 0, id: 'minecraft:diamond', count: 2, format: 'legacy' }] },
  ]);
  assert.equal(res.changed, 1);
  assert.deepEqual(res.skipped, []);

  // 序列化 → 重新解析，确认真的落进去了
  const bytes = serializePlayerDat(root, true);
  const { root: reread } = parsePlayerDat(bytes);
  const after = readAccessories(reread);
  const ringAfter = after.groups.find((g) => g.id === 'ring')!;
  assert.equal(ringAfter.items.length, 1);
  assert.equal(ringAfter.items[0].id, 'minecraft:diamond');
  assert.equal(ringAfter.items[0].count, 2);
  assert.equal(ringAfter.size, ring.size, '槽位容量不能被改掉');

  // head 槽的饰品必须原样保留
  const headAfter = after.groups.find((g) => g.id === 'head')!;
  assert.equal(headAfter.items[0].id, 'ae2lt:pigmee_fumo');
  assert.ok(headAfter.items[0].data, 'head 槽的 tag 不能被弄丢');
});

test('writeAccessories：不存在的槽位类型被跳过，不会凭空创建', () => {
  if (!hasCurios()) return;
  const root = loadRoot();
  const res = writeAccessories(root, [
    { id: 'no_such_slot', items: [{ slot: 0, id: 'minecraft:stone', count: 1, format: 'legacy' }] },
  ]);
  assert.equal(res.changed, 0);
  const acc = readAccessories(root);
  assert.ok(!acc.groups.some((g) => g.id === 'no_such_slot'));
});

test('writeAccessories：内容没变时不算改动', () => {
  if (!hasCurios()) return;
  const root = loadRoot();
  const acc = readAccessories(root);
  const head = acc.groups.find((g) => g.id === 'head')!;
  const res = writeAccessories(root, [{ id: 'head', items: head.items }]);
  assert.equal(res.changed, 0, '同样的物品不该产生写操作');
});

test('writeAccessories：清空槽位（items=[]）是合法操作', () => {
  if (!hasCurios()) return;
  const root = loadRoot();
  const res = writeAccessories(root, [{ id: 'head', items: [] }]);
  assert.equal(res.changed, 1);
  const acc = readAccessories(root);
  assert.equal(acc.groups.find((g) => g.id === 'head')!.items.length, 0);
});

test('curioLabel：常见槽位有中文名，未知回退 id', () => {
  assert.equal(curioLabel('ring'), '戒指');
  assert.equal(curioLabel('head'), '头饰');
  assert.equal(curioLabel('some_mod_slot'), 'some_mod_slot');
});

test('scanUnknownItemLists：不重复返回已识别的背包/末影箱', () => {
  if (!hasCurios()) return;
  const root = loadRoot();
  const unknown = scanUnknownItemLists(root);
  for (const u of unknown) {
    assert.ok(!u.path.startsWith('Inventory'), `不该把原版背包当未知容器：${u.path}`);
    assert.ok(!u.path.startsWith('EnderItems'), `不该把末影箱当未知容器：${u.path}`);
    assert.ok(!u.path.startsWith('ForgeCaps'), `不该重复扫 ForgeCaps：${u.path}`);
  }
});

test('readAccessories：Visible=false 的槽位被标出来', () => {
  if (!hasCurios()) return;
  const root = loadRoot();
  // 手动把一个槽位设为不可见，确认能读到
  const caps = getCompound(root, 'ForgeCaps')!;
  const inv = getCompound(caps, 'curios:inventory')!;
  const list = getList(inv, 'Curios')!;
  const first = list.value[0] as any;
  const handler = getCompound(first, 'StacksHandler')!;
  handler.value.set('Visible', tag.byte(0));
  const acc = readAccessories(root);
  assert.equal(acc.groups[0].visible, false);
});
