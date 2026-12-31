import test from 'node:test';
import assert from 'node:assert/strict';
import { cancelSelectionAt, type SelectionSnapshot } from '../web/src/three/selection.ts';

const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => ({
  min: [x0, y0, z0] as [number, number, number],
  max: [x1, y1, z1] as [number, number, number],
});

test('右键空白：清空全部框选与单选', () => {
  const snap: SelectionSnapshot = { boxes: [box(0, 0, 0, 3, 3, 3)], single: { x: 9, y: 9, z: 9 } };
  const { next, changed } = cancelSelectionAt(snap, null);
  assert.equal(changed, true);
  assert.deepEqual(next, { boxes: [], single: null });
});

test('右键单选方块：只取消单选，保留框选', () => {
  const boxes = [box(0, 0, 0, 3, 3, 3)];
  const { next, changed } = cancelSelectionAt({ boxes, single: { x: 2, y: 2, z: 2 } }, { x: 2, y: 2, z: 2 });
  assert.equal(changed, true);
  assert.equal(next.single, null);
  assert.deepEqual(next.boxes, boxes);
});

test('右键框选区域：只删后加入的那个框，单选保留', () => {
  const a = box(0, 0, 0, 5, 5, 5);
  const b = box(2, 2, 2, 8, 8, 8);
  const single = { x: 9, y: 9, z: 9 };
  const { next, changed } = cancelSelectionAt({ boxes: [a, b], single }, { x: 3, y: 3, z: 3 });
  assert.equal(changed, true);
  assert.deepEqual(next.boxes, [a]);
  assert.deepEqual(next.single, single);
});

test('右键没命中任何选择：不变', () => {
  const snap: SelectionSnapshot = { boxes: [box(0, 0, 0, 1, 1, 1)], single: null };
  const { next, changed } = cancelSelectionAt(snap, { x: 50, y: 50, z: 50 });
  assert.equal(changed, false);
  assert.equal(next, snap);
});
