/**
 * 框选区域的「局部更新」范围计算：只重下选区涉及的 region。
 *
 * 逻辑在 App.tsx 的 refreshSelectionRegions 里，这里把同样的算法抽出来测：
 * 一个 512×512 的 region 覆盖 32×32 区块，选区跨边界时必须两个都算上。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

function regionsOf(
  boxes: { min: [number, number, number]; max: [number, number, number] }[],
  single: { x: number; y: number; z: number } | null = null,
): string[] {
  const names = new Set<string>();
  const push = (x: number, z: number) => names.add(`r.${Math.floor(x / 512)}.${Math.floor(z / 512)}.mca`);
  for (const b of boxes) {
    const rx0 = Math.floor(Math.min(b.min[0], b.max[0]) / 512);
    const rx1 = Math.floor(Math.max(b.min[0], b.max[0]) / 512);
    const rz0 = Math.floor(Math.min(b.min[2], b.max[2]) / 512);
    const rz1 = Math.floor(Math.max(b.min[2], b.max[2]) / 512);
    for (let rz = rz0; rz <= rz1; rz++) for (let rx = rx0; rx <= rx1; rx++) names.add(`r.${rx}.${rz}.mca`);
  }
  if (single) push(single.x, single.z);
  return [...names];
}

test('选区内 → 一个 region', () => {
  assert.deepEqual(regionsOf([{ min: [10, 60, 10], max: [40, 90, 40] }]), ['r.0.0.mca']);
});

test('跨 region 边界 → 两个 region', () => {
  const out = regionsOf([{ min: [500, 60, 10], max: [520, 90, 40] }]).sort();
  assert.deepEqual(out, ['r.0.0.mca', 'r.1.0.mca']);
});

test('负坐标（世界原点另一侧）', () => {
  assert.deepEqual(regionsOf([{ min: [-20, 60, -20], max: [-5, 90, -5] }]), ['r.-1.-1.mca']);
});

test('四角跨四个 region', () => {
  const out = regionsOf([{ min: [-5, 60, -5], max: [5, 90, 5] }]).sort();
  assert.deepEqual(out, ['r.-1.-1.mca', 'r.-1.0.mca', 'r.0.-1.mca', 'r.0.0.mca']);
});

test('单选也参与', () => {
  const out = regionsOf([], { x: 900, y: 70, z: 20 }).sort();
  assert.deepEqual(out, ['r.1.0.mca']);
});

test('选区 + 单选合并去重', () => {
  const out = regionsOf([{ min: [10, 60, 10], max: [20, 70, 20] }], { x: 15, y: 65, z: 15 });
  assert.deepEqual(out, ['r.0.0.mca']);
});

test('框选的最大角也要算（避免只取 min 漏掉）', () => {
  // min 在 r.0.0，max 在 r.2.2 → 必须包含 r.2.2
  const out = regionsOf([{ min: [1, 60, 1], max: [1100, 90, 1100] }]);
  assert.ok(out.includes('r.0.0.mca'));
  assert.ok(out.includes('r.2.2.mca'), `应该包含 r.2.2.mca，实际 ${out.join(',')}`);
});
