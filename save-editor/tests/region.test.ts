import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

import { RegionFile, rewriteRegion, SECTOR_SIZE, chunkIndex, parseRegionName, regionName } from '../core/anvil/region.ts';
import { serializeNbt } from '../core/nbt/writer.ts';
import { parseNbt } from '../core/nbt/reader.ts';
import { tag, tagEqual, type CompoundTag, type Tag } from '../core/nbt/tags.ts';
import { hasSample, sampleRegion } from './fixtures.ts';

function loadRegion(): { buf: Buffer; region: RegionFile } {
  const file = sampleRegion();
  const buf = fs.readFileSync(file);
  return { buf, region: new RegionFile(new Uint8Array(buf), path.basename(file)) };
}

function firstPresent(region: RegionFile): number {
  for (let i = 0; i < 1024; i++) if (region.location(i).present) return i;
  throw new Error('样本 region 没有 chunk');
}

/** 选一个占用扇区最少的 chunk（追加写测试用）。 */
function smallestChunk(region: RegionFile): number {
  let best = -1;
  let bestSectors = Infinity;
  for (let i = 0; i < 1024; i++) {
    const loc = region.location(i);
    if (loc.present && loc.sectors < bestSectors) {
      best = i;
      bestSectors = loc.sectors;
    }
  }
  if (best < 0) throw new Error('样本 region 没有 chunk');
  return best;
}

function assertOtherChunksIntact(before: RegionFile, after: RegionFile, skip: Set<number>) {
  let compared = 0;
  for (let i = 0; i < 1024; i++) {
    if (skip.has(i)) continue;
    const a = before.rawChunk(i);
    const b = after.rawChunk(i);
    if (!a) {
      assert.equal(b, null, `chunk[${i}] 本应为空`);
      continue;
    }
    assert.ok(b, `chunk[${i}] 丢失`);
    assert.equal(a.scheme, b.scheme, `chunk[${i}] 压缩 scheme 被改动`);
    assert.ok(Buffer.from(a.bytes).equals(Buffer.from(b.bytes)), `chunk[${i}] 字节被改动`);
    compared++;
  }
  return compared;
}

test('覆盖写：放得下时原位置写入，其它 chunk 字节不变', { skip: !hasSample() }, () => {
  const { buf, region } = loadRegion();
  const index = firstPresent(region);
  const chunk = region.readChunk(index)!;
  const { name, root } = parseNbt(chunk.data);
  const c = root as CompoundTag;
  // 加一个无害的自定义字段，让 payload 略微变大但仍在原分配内
  c.value.set('SaveEditorMarker', tag.string('cover-write'));
  const payload = deflateSync(serializeNbt(name, root), { level: 6 });

  const { buffer, reports } = rewriteRegion(new Uint8Array(buf), [{ index, payload, scheme: 2 }]);
  assert.equal(reports.length, 1);
  const rep = reports[0];
  assert.equal(rep.appended, false, '应覆盖原位置');
  assert.equal(rep.newOffset, rep.oldOffset);

  const after = new RegionFile(new Uint8Array(buffer), 'after');
  const compared = assertOtherChunksIntact(region, after, new Set([index]));
  assert.ok(compared > 0);

  // 写入后的 chunk 能读回并包含标记
  const back = after.readChunk(index)!;
  const reparsed = parseNbt(back.data).root as CompoundTag;
  assert.equal((reparsed.value.get('SaveEditorMarker') as any).value, 'cover-write');
  // 未修改字段仍在
  assert.ok(tagEqual(c.value.get('xPos') as Tag, reparsed.value.get('xPos') as Tag));
});

test('追加写：放不下时追加到文件尾并更新 location', { skip: !hasSample() }, () => {
  const { buf, region } = loadRegion();
  const index = smallestChunk(region);
  const chunk = region.readChunk(index)!;
  const oldLoc = region.location(index);

  const { name, root } = parseNbt(chunk.data);
  // 塞入大量数据，保证超过原扇区数
  const blob = new Uint8Array(oldLoc.sectors * SECTOR_SIZE + 8192);
  let seed = 0x9e3779b9;
  for (let i = 0; i < blob.length; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    blob[i] = (seed >>> 8) & 0xff;
  }
  (root as CompoundTag).value.set('SaveEditorBlob', tag.byteArray(blob));
  const payload = deflateSync(serializeNbt(name, root), { level: 6 });

  const { buffer, reports } = rewriteRegion(new Uint8Array(buf), [{ index, payload, scheme: 2 }]);
  const rep = reports[0];
  assert.equal(rep.appended, true);
  assert.ok(rep.newOffset * SECTOR_SIZE >= Math.floor(buf.length / SECTOR_SIZE) * SECTOR_SIZE, '追加位置应在原文件尾之后');
  assert.equal(buffer.length % SECTOR_SIZE, 0, '文件必须是扇区整数倍');

  const after = new RegionFile(new Uint8Array(buffer), 'after');
  assert.equal(after.location(index).offset, rep.newOffset);
  assert.equal(after.location(index).sectors, rep.newSectors);
  assertOtherChunksIntact(region, after, new Set([index]));

  const reparsed = parseNbt(after.readChunk(index)!.data).root as CompoundTag;
  const backBlob = reparsed.value.get('SaveEditorBlob') as any;
  assert.equal(backBlob.value.length, oldLoc.sectors * SECTOR_SIZE + 8192);
  assert.deepEqual([...backBlob.value.subarray(0, 64)], [...blob.subarray(0, 64)], '追加写后数据必须完整');
});

test('覆盖写后旧分配尾部被清零（不残留旧数据）', { skip: !hasSample() }, () => {
  const { buf, region } = loadRegion();
  // 找一个占多个扇区的 chunk，用很小的 payload 覆盖
  let index = -1;
  for (let i = 0; i < 1024; i++) {
    const loc = region.location(i);
    if (loc.present && loc.sectors >= 3) {
      index = i;
      break;
    }
  }
  if (index < 0) return; // 样本里没有多扇区 chunk 就跳过
  const oldLoc = region.location(index);
  const tiny = deflateSync(serializeNbt('', tag.compound({ xPos: tag.int(0), zPos: tag.int(0), Status: tag.string('minecraft:full') })), { level: 6 });

  const { buffer, reports } = rewriteRegion(new Uint8Array(buf), [{ index, payload: tiny, scheme: 2 }]);
  assert.equal(reports[0].appended, false);
  const start = oldLoc.offset * SECTOR_SIZE;
  const dataEnd = start + 4 + 1 + tiny.length;
  const oldEnd = (oldLoc.offset + oldLoc.sectors) * SECTOR_SIZE;
  for (let p = dataEnd; p < oldEnd; p++) {
    assert.equal(buffer[p], 0, `扇区尾部偏移 ${p} 未清零`);
  }
});

test('timestamp 被更新', { skip: !hasSample() }, () => {
  const { buf, region } = loadRegion();
  const index = firstPresent(region);
  const chunk = region.readChunk(index)!;
  const now = 1700000000;
  const { buffer } = rewriteRegion(new Uint8Array(buf), [{ index, payload: deflateSync(chunk.data), scheme: 2 }], now);
  const after = new RegionFile(new Uint8Array(buffer));
  assert.equal(after.location(index).timestamp, now);
});

test('拒绝超过 255 扇区的 chunk', { skip: !hasSample() }, () => {
  const { buf, region } = loadRegion();
  const index = firstPresent(region);
  const huge = new Uint8Array(300 * SECTOR_SIZE);
  assert.throws(() => rewriteRegion(new Uint8Array(buf), [{ index, payload: huge, scheme: 3 }]), /255/);
});

test('同一 chunk 重复写入被拒绝', { skip: !hasSample() }, () => {
  const { buf, region } = loadRegion();
  const index = firstPresent(region);
  const p = deflateSync(serializeNbt('', tag.compound({})));
  assert.throws(
    () =>
      rewriteRegion(new Uint8Array(buf), [
        { index, payload: p, scheme: 2 },
        { index, payload: p, scheme: 2 },
      ]),
    /两次/,
  );
});

test('region 名称解析', () => {
  assert.deepEqual(parseRegionName('r.-1.2.mca'), { rx: -1, rz: 2 });
  assert.equal(parseRegionName('r.foo.mca'), null);
  assert.equal(regionName(-3, 7), 'r.-3.7.mca');
  assert.equal(chunkIndex(0, 0), 0);
  assert.equal(chunkIndex(31, 31), 1023);
  assert.equal(chunkIndex(-32, -32), 0, '负坐标按 &31 归一到区内');
});

test('空文件/超短文件被当作空 region 处理', () => {
  const { buffer } = rewriteRegion(new Uint8Array(0), [
    { index: 5, payload: deflateSync(serializeNbt('', tag.compound({ a: tag.int(1) }))), scheme: 2 },
  ]);
  assert.ok(buffer.length >= SECTOR_SIZE * 2);
  const after = new RegionFile(new Uint8Array(buffer));
  assert.ok(after.location(5).present);
  assert.equal(after.location(5).offset, 2, '数据应排在两张表之后');
});
