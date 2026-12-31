import test from 'node:test';
import assert from 'node:assert/strict';

import { tag, tagEqual, type Tag } from '../core/nbt/tags.ts';
import { tagToJ, jToTag, JTagError } from '../core/nbt/json.ts';

/** 模拟一次真实的 HTTP 往返：JSON.stringify → parse。 */
function httpRoundTrip(t: Tag): Tag {
  const j = tagToJ(t);
  const wire = JSON.parse(JSON.stringify(j));
  return jToTag(wire);
}

test('JSON 往返保留全部类型（含 NaN / Infinity / -0.0 / long 边界）', () => {
  const root = tag.compound({
    b: tag.byte(-128),
    s: tag.short(-32768),
    i: tag.int(-2147483648),
    lMax: tag.long(9223372036854775807n),
    lMin: tag.long(-9223372036854775808n),
    f: tag.float(1.5),
    d: tag.double(-2.25),
    nan: tag.double(NaN),
    inf: tag.float(Infinity),
    ninf: tag.double(-Infinity),
    negZero: tag.double(-0),
    str: tag.string('钻石 \u0000 与 emoji 😀'),
    emptyList: tag.list('end', []),
    compounds: tag.list('compound', [tag.compound({ a: tag.int(1) }), tag.compound({})]),
    bytes: tag.byteArray(Uint8Array.from([0, 127, 128, 255])),
    ints: tag.intArray(Int32Array.from([-1, 0, 2147483647])),
    longs: tag.longArray(BigInt64Array.from([-1n, 0n, 9223372036854775807n])),
  });
  const back = httpRoundTrip(root);
  assert.ok(tagEqual(root, back), 'AST 必须深度相等（含 NaN）');

  // 序列化后的 JSON 里不能出现 null（否则就是精度/特殊值丢失）
  const wire = JSON.stringify(tagToJ(root));
  assert.ok(!wire.includes('null'), `JSON 里出现了 null：${wire.slice(0, 200)}`);
  assert.ok(wire.includes('"NaN"'));
  assert.ok(wire.includes('"-Infinity"'));
  assert.ok(wire.includes('"-0.0"'));
  assert.ok(wire.includes('"9223372036854775807"'));
});

test('JSON 往返保持 compound 顺序（序列化字节依赖顺序）', () => {
  const root = tag.compound({
    z: tag.int(1),
    a: tag.int(2),
    m: tag.int(3),
  });
  const back = httpRoundTrip(root) as { type: 'compound'; value: Map<string, Tag> };
  assert.deepEqual([...back.value.keys()], ['z', 'a', 'm']);
});

test('越界与非法输入被拒绝', () => {
  assert.throws(() => jToTag({ t: 'byte', v: 200 }), JTagError);
  assert.throws(() => jToTag({ t: 'short', v: 40000 }), JTagError);
  assert.throws(() => jToTag({ t: 'long', v: '1.5' }), JTagError);
  assert.throws(() => jToTag({ t: 'list', e: 'int', v: [{ t: 'string', v: 'x' }] }), JTagError);
  assert.throws(() => jToTag({ t: 'compound', v: [['a', { t: 'int', v: 1 }], ['a', { t: 'int', v: 2 }]] }), JTagError);
  assert.throws(() => jToTag({ t: 'byteArray', v: ['x'] }), JTagError);
  assert.throws(() => jToTag({ t: 'double', v: 'nope' }), JTagError);
});

test('深度限制', () => {
  let node: any = { t: 'int', v: 1 };
  for (let i = 0; i < 80; i++) node = { t: 'compound', v: [['x', node]] };
  assert.throws(() => jToTag(node), /嵌套/);
});

test('空 list 保留声明的元素类型', () => {
  const t = jToTag({ t: 'list', e: 'string', v: [] }) as { type: 'list'; elementType: string };
  assert.equal(t.type, 'list');
  assert.equal(t.elementType, 'string');
  const back = tagToJ(jToTag({ t: 'list', e: 'string', v: [] }));
  assert.deepEqual(back, { t: 'list', e: 'string', v: [] });
});
