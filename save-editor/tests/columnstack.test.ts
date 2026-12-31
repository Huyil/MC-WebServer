import test from 'node:test';
import assert from 'node:assert/strict';

import { World } from '../core/world.ts';
import { openWorld } from '../server/world-open.ts';
import { buildColumnStack } from '../core/columnstack.ts';
import { hasSample, SAMPLE_WORLD } from './fixtures.ts';

function u8(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}
function i16(b64: string): Int16Array {
  const b = u8(b64);
  return new Int16Array(b.buffer, b.byteOffset, b.byteLength >> 1);
}
function u16(b64: string): Uint16Array {
  const b = u8(b64);
  return new Uint16Array(b.buffer, b.byteOffset, b.byteLength >> 1);
}

test('柱状堆栈：run 结构与统计自洽', { skip: !hasSample() }, async () => {
  const world = await openWorld(SAMPLE_WORLD);
  const t0 = Date.now();
  const payload = await buildColumnStack(world, 'minecraft:overworld', -1, 0, 4);
  const ms = Date.now() - t0;

  assert.equal(payload.size, 128, 'step=4 → 128×128 列');
  assert.equal(payload.step, 4);
  assert.ok(payload.stats.chunks > 500, `区块数 ${payload.stats.chunks}`);

  const counts = u8(payload.counts);
  const y0 = i16(payload.runY0);
  const y1 = i16(payload.runY1);
  const pal = u16(payload.runPal);
  assert.equal(counts.length, payload.size * payload.size);
  assert.equal(y0.length, payload.stats.runs);
  assert.equal(y1.length, payload.stats.runs);
  assert.equal(pal.length, payload.stats.runs);

  let sum = 0;
  for (const c of counts) sum += c;
  assert.equal(sum, payload.stats.runs, '每列 run 数之和应等于总 run 数');

  // 每个 run 必须 y0 <= y1，且调色板下标合法；同一列内 run 不重叠且按 Y 递增
  assert.ok(payload.palettes.length > 3);
  let offset = 0;
  for (let col = 0; col < counts.length; col++) {
    let prevY1 = -32768;
    for (let k = 0; k < counts[col]; k++) {
      const idx = offset + k;
      assert.ok(y0[idx] <= y1[idx], `run ${idx} 的 Y 区间非法`);
      assert.ok(pal[idx] > 0 && pal[idx] < payload.palettes.length, `run ${idx} 调色板越界`);
      assert.ok(y0[idx] > prevY1, `列 ${col} 的 run 应递增且不重叠`);
      prevY1 = y1[idx];
    }
    offset += counts[col];
  }
  assert.ok(payload.minY <= payload.maxY, `Y 范围 ${payload.minY}..${payload.maxY}`);
  console.log(`  ↳ ${payload.stats.runs} 段 / ${payload.stats.chunks} 区块 / ${ms}ms`);
});

test('柱状堆栈：采样密度与调色板', { skip: !hasSample() }, async () => {
  const world = await openWorld(SAMPLE_WORLD);
  const fine = await buildColumnStack(world, 'minecraft:overworld', -1, 0, 1);
  const coarse = await buildColumnStack(world, 'minecraft:overworld', -1, 0, 4);
  assert.equal(fine.size, 512);
  assert.equal(coarse.size, 128);
  assert.ok(fine.stats.runs > coarse.stats.runs, '细采样应该有更多 run');
  assert.ok(fine.palettes.includes('minecraft:grass_block') || fine.palettes.some((p) => p.includes('diorite')));
  // 顶面方块里不应出现空气占位
  assert.ok(!fine.palettes.includes('minecraft:air'));
});
