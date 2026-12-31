import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

import { tag, tagEqual, cloneTag, type Tag } from '../core/nbt/tags.ts';
import { parseNbt, parseNbtCompound, NbtReader } from '../core/nbt/reader.ts';
import { serializeNbt, NbtWriter } from '../core/nbt/writer.ts';
import { parseSnbt, toSnbt, SnbtError } from '../core/nbt/snbt.ts';
import { decodeModifiedUtf8, encodeModifiedUtf8 } from '../core/nbt/mutf8.ts';
import { RegionFile } from '../core/anvil/region.ts';
import { hasSample, sampleRegion, SAMPLE_WORLD } from './fixtures.ts';

function allTypesTag(): Tag {
  return tag.compound({
    byte: tag.byte(-7),
    short: tag.short(-300),
    int: tag.int(123456789),
    long: tag.long(-9223372036854775808n),
    float: tag.float(1.5),
    double: tag.double(-2.25),
    str: tag.string('钻石 ⛏ 你好'),
    bytes: tag.byteArray(Uint8Array.from([0, 1, 127, 128, 255])),
    ints: tag.intArray(Int32Array.from([0, -1, 2147483647, -2147483648])),
    longs: tag.longArray(BigInt64Array.from([0n, -1n, 9223372036854775807n, -9223372036854775808n])),
    emptyList: tag.list('end', []),
    byteList: tag.list('byte', [tag.byte(1), tag.byte(-1)]),
    strList: tag.list('string', [tag.string('a'), tag.string('')]),
    compoundList: tag.list('compound', [tag.compound({ x: tag.int(1) }), tag.compound({})]),
    nested: tag.compound({ deep: tag.compound({ deeper: tag.list('list', []) }) }),
  });
}

test('NBT round-trip 保留所有类型与顺序', () => {
  const root = allTypesTag();
  const bytes = serializeNbt('', root);
  const { root: back } = parseNbt(bytes);
  assert.ok(tagEqual(root, back), 'AST 必须深度相等');
  // 再写一次，字节必须一致（稳定性）
  assert.deepEqual(Buffer.from(serializeNbt('', back)), Buffer.from(bytes));
});

test('NBT 类型不会被压平', () => {
  const root = tag.compound({ a: tag.byte(1), b: tag.short(1), c: tag.int(1), d: tag.long(1n) });
  const back = parseNbt(serializeNbt('', root)).root;
  assert.equal(back.type, 'compound');
  assert.deepEqual(
    [...(back as any).value.keys()].map((k) => (back as any).value.get(k).type),
    ['byte', 'short', 'int', 'long'],
  );
});

test('modified UTF-8 处理 NUL 与代理对', () => {
  const samples = ['\u0000', 'a\u0000b', '钻石', '⛏', '😀', '😀\u0000⛏中', ''];
  for (const s of samples) {
    const bytes = encodeModifiedUtf8(s);
    assert.equal(decodeModifiedUtf8(bytes), s, `round-trip: ${JSON.stringify(s)}`);
  }
  // NUL 必须是 C0 80，而不是 0x00
  assert.deepEqual([...encodeModifiedUtf8('\u0000')], [0xc0, 0x80]);
  // 增补平面：6 字节（CESU-8）
  assert.equal(encodeModifiedUtf8('😀').length, 6);
});

test('SNBT 解析各类型', () => {
  const t = parseSnbt(
    `{Slot: 0b, Count: 4b, id: "minecraft:diamond", tag: {display: {Name: '{"text":"钻石"}'}}, flags: [I;1,2,3], data: [B;1b,2b], ls: [L;1L,2L], floats: [1.0f, 2.5f], empty: [], list: [{a:1},{a:2}]}`,
  );
  assert.equal(t.type, 'compound');
  const c = t as any;
  assert.equal(c.value.get('Slot').type, 'byte');
  assert.equal(c.value.get('Slot').value, 0);
  assert.equal(c.value.get('Count').value, 4);
  assert.equal(c.value.get('id').value, 'minecraft:diamond');
  const flags = c.value.get('flags');
  assert.equal(flags.type, 'intArray');
  assert.deepEqual([...flags.value], [1, 2, 3]);
  const ls = c.value.get('ls');
  assert.deepEqual([...ls.value], [1n, 2n]);
  const list = c.value.get('list');
  assert.equal(list.elementType, 'compound');
  assert.equal(list.value.length, 2);
});

test('FTB Library 风格：条目间只有换行（无逗号）也能解析', () => {
  const t = parseSnbt(`{
	chunks: {
		"minecraft:overworld": [
			{ x: 1, z: 2, time: 1793133897763L }
			{ x: 3, z: 4, time: 1793133900111L, force_loaded: 1793314131893L }
		]
	}
	max_claim_chunks: 500
}`) as any;
  assert.equal(t.type, 'compound');
  assert.equal(t.value.get('max_claim_chunks').value, 500);
  const chunks = t.value.get('chunks');
  assert.equal(chunks.type, 'compound');
  const list = chunks.value.get('minecraft:overworld');
  assert.equal(list.type, 'list');
  assert.equal(list.value.length, 2);
  assert.equal(list.value[0].value.get('z').value, 2);
  assert.equal(list.value[1].value.get('force_loaded').value, 1793314131893n);
});

test('SNBT → AST → SNBT → AST 稳定', () => {
  const src = `{foo:1b,bar:2s,baz:3L,qux:4.5f,quux:6.25d,name:"a b",list:[1,2,3],empty:{},arr:[L;7L,8L]}`;
  const t1 = parseSnbt(src);
  const s1 = toSnbt(t1);
  const t2 = parseSnbt(s1);
  const s2 = toSnbt(t2);
  assert.equal(s1, s2);
  assert.ok(tagEqual(t2, t2));
  // pretty 版也必须能解析回同样结构
  const t3 = parseSnbt(toSnbt(t1, { pretty: true }));
  assert.equal(toSnbt(t3), s1);
});

test('SNBT 错误定位', () => {
  assert.throws(() => parseSnbt('{a:1'), (e: unknown) => e instanceof SnbtError);
  assert.throws(() => parseSnbt('{a:[1,"x"]}'), (e: unknown) => e instanceof SnbtError);
  assert.throws(() => parseSnbt('[B;1,"a"]'), (e: unknown) => e instanceof SnbtError);
});

test('读取器限制：截断数据给出可读错误', () => {
  const bytes = serializeNbt('', tag.compound({ a: tag.string('hello') }));
  assert.throws(() => parseNbt(bytes.subarray(0, bytes.length - 2)), /截断/);
});

test('样本存档：全部 chunk NBT round-trip 字节一致', { skip: !hasSample() }, () => {
  const file = sampleRegion();
  const buf = new Uint8Array(fs.readFileSync(file));
  const region = new RegionFile(buf, path.basename(file));
  let checked = 0;
  for (let i = 0; i < 1024; i++) {
    const chunk = region.readChunk(i);
    if (!chunk) continue;
    const { name, root } = parseNbt(chunk.data);
    const again = serializeNbt(name, root);
    const normalized = new Uint8Array(chunk.data.length);
    normalized.set(chunk.data);
    // 未修改 chunk 的重新序列化应与原始解压字节完全相同
    assert.equal(again.length, chunk.data.length, `chunk[${i}] 长度变化`);
    assert.ok(Buffer.from(again).equals(Buffer.from(chunk.data)), `chunk[${i}] 字节不一致`);
    checked++;
  }
  assert.ok(checked > 0, '样本 region 应至少有一个 chunk');
  console.log(`  ↳ 校验了 ${checked} 个真实 chunk`);
});

test('样本存档：level.dat 解析出 1.20.1', { skip: !hasSample() }, () => {
  const raw = new Uint8Array(fs.readFileSync(path.join(SAMPLE_WORLD, 'level.dat')));
  // gzip
  assert.equal(raw[0], 0x1f);
  const { root } = parseNbtCompound(gunzipSync(raw));
  const data = (root.value.get('Data') as any).value as Map<string, Tag>;
  assert.equal((data.get('DataVersion') as any).value, 3465);
  assert.equal((data.get('LevelName') as any).value, 'world');
});

test('深拷贝与相等性', () => {
  const a = allTypesTag();
  const b = cloneTag(a);
  assert.ok(tagEqual(a, b));
  (b as any).value.get('int').value = 42;
  assert.ok(!tagEqual(a, b));
});

test('写入器拒绝非空 List 的 end 元素类型', () => {
  const w = new NbtWriter();
  assert.throws(() => w.writeRoot('', tag.list('end', [tag.byte(1)])), /elementType/);
});

test('读取器拒绝越界 list 长度', () => {
  // 手工构造一个声明 10^6 个元素的 list
  const head = Buffer.from([10, 0, 0, 9, 0, 1, 97, 1, 0x00, 0x0f, 0x42, 0x40]);
  assert.throws(() => parseNbt(head), /数组声明|数组过长/);
});
