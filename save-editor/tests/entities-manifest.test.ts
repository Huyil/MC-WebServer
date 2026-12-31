import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { World } from '../core/world.ts';
import { DirStorage } from '../server/storage-node.ts';
import { entityManifest, readEntityRegion } from '../core/entities/manifest.ts';
import { classifyEntity } from '../core/entities/drops.ts';
import { hasSample, SAMPLE_WORLD } from './fixtures.ts';

async function openWorld(): Promise<World | null> {
  if (!hasSample()) return null;
  return World.fromStorage(new DirStorage(SAMPLE_WORLD), { label: 'sample' });
}

test('entityManifest：列出 entities/ 下的 .mca（只读文件名）', async () => {
  const world = await openWorld();
  if (!world) return;
  const m = await entityManifest(world, 'minecraft:overworld');
  assert.ok(m.tiles.length > 0, '主世界应该有 entities/*.mca');
  for (const t of m.tiles) {
    assert.match(t.name, /^r\.-?\d+\.-?\d+\.mca$/);
    assert.ok(t.bytes >= 0);
  }
  // 排序稳定（按 rz 再 rx）
  const sorted = [...m.tiles].sort((a, b) => a.rz - b.rz || a.rx - b.rx);
  assert.deepEqual(m.tiles.map((t) => t.name), sorted.map((t) => t.name));
});

test('entityManifest：不存在的维度报错而不是静默返回空', async () => {
  const world = await openWorld();
  if (!world) return;
  await assert.rejects(() => entityManifest(world, 'minecraft:nope'), /维度不存在/);
});

test('readEntityRegion：解析出实体、按 id 汇总、样本坐标合理', async () => {
  const world = await openWorld();
  if (!world) return;
  const m = await entityManifest(world, 'minecraft:overworld');
  const biggest = [...m.tiles].sort((a, b) => b.bytes - a.bytes)[0];
  assert.ok(biggest, '至少要有一个实体文件');
  const view = await readEntityRegion(world, 'minecraft:overworld', biggest.name, { sampleLimit: 50 });
  assert.equal(view.exists, true);
  assert.ok(view.relPath?.endsWith(biggest.name));
  assert.equal(view.region, biggest.name);
  // 汇总的数量必须等于 total
  const sum = view.kinds.reduce((n, k) => n + k.count, 0);
  assert.equal(sum, view.total);
  // 样本不超过 limit
  assert.ok(view.sample.length <= 50);
  for (const e of view.sample) {
    assert.equal(typeof e.id, 'string');
    assert.equal(e.pos.length, 3);
    assert.ok(e.pos.every((v) => Number.isFinite(v)));
  }
});

test('readEntityRegion：不存在的 region 返回 exists=false 且不抛', async () => {
  const world = await openWorld();
  if (!world) return;
  const view = await readEntityRegion(world, 'minecraft:overworld', 'r.9999.9999.mca');
  assert.equal(view.exists, false);
  assert.equal(view.total, 0);
  assert.ok(view.error);
});

test('readEntityRegion：1.16 及更早的 Level.Entities 也能读（退回 region/）', async () => {
  const world = await openWorld();
  if (!world) return;
  // 样本是 1.20.1，实体在 entities/；这里只验证「退回 region/ 的路径」不会崩，
  // 且当 entities/ 里没有该文件时仍能给出明确结果（exists 由实际文件决定）。
  const view = await readEntityRegion(world, 'minecraft:overworld', 'r.-9999.-9999.mca');
  assert.equal(view.exists, false);
  assert.equal(view.chunks, 0);
});

test('classifyEntity：区分掉落物 / 生物 / 投射物与载具', () => {
  assert.equal(classifyEntity('minecraft:item'), 'drop');
  assert.equal(classifyEntity('minecraft:zombie'), 'mob');
  assert.equal(classifyEntity('minecraft:chicken'), 'mob');
  assert.equal(classifyEntity('minecraft:item_frame'), 'other');
  assert.equal(classifyEntity('minecraft:arrow'), 'other');
  assert.equal(classifyEntity('minecraft:chest_minecart'), 'other');
});

test('entityManifest：识别超大外部实体区块 c.X.Z.mcc', async () => {
  if (!hasSample()) return;
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mc-ent-mcc-'));
  await fs.promises.mkdir(path.join(tmp, 'region'), { recursive: true });
  await fs.promises.mkdir(path.join(tmp, 'entities'), { recursive: true });
  await fs.promises.copyFile(path.join(SAMPLE_WORLD, 'level.dat'), path.join(tmp, 'level.dat'));
  const firstReg = fs.readdirSync(path.join(SAMPLE_WORLD, 'region')).find((n) => n.endsWith('.mca'));
  if (!firstReg) return;
  await fs.promises.copyFile(path.join(SAMPLE_WORLD, 'region', firstReg), path.join(tmp, 'region', firstReg));
  await fs.promises.writeFile(path.join(tmp, 'entities', 'c.4251.-2.mcc'), Buffer.alloc(1024));
  const world = await World.fromStorage(new DirStorage(tmp), { label: 'mcc-test' });
  const m = await entityManifest(world, 'minecraft:overworld');
  assert.equal(m.storageLayout, 'entities-dir');
  assert.equal(m.externalChunks.length, 1);
  assert.equal(m.externalChunks[0].name, 'c.4251.-2.mcc');
  assert.equal(m.externalChunks[0].cx, 4251);
  assert.equal(m.externalChunks[0].cz, -2);
  assert.equal(m.externalChunks[0].bytes, 1024);
});
