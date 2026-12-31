/** 3D 选择的纯逻辑：右键点击时决定取消哪个选择，方便单测。 */
import type { SelectionBox } from '../types';

export interface SelectionSnapshot {
  boxes: SelectionBox[];
  single: { x: number; y: number; z: number } | null;
}

/**
 * 右键规则（优先级从高到低）：
 *  - 点空白：清空全部；
 *  - 点单选方块：只取消单选；
 *  - 点某个框选区域内部：只取消那个框（后加入的优先）。
 */
export function cancelSelectionAt(
  snapshot: SelectionSnapshot,
  hit: { x: number; y: number; z: number } | null,
): { next: SelectionSnapshot; changed: boolean } {
  if (!hit) {
    if (!snapshot.boxes.length && !snapshot.single) return { next: snapshot, changed: false };
    return { next: { boxes: [], single: null }, changed: true };
  }
  const single = snapshot.single;
  if (single && single.x === hit.x && single.y === hit.y && single.z === hit.z) {
    return { next: { boxes: snapshot.boxes, single: null }, changed: true };
  }
  for (let i = snapshot.boxes.length - 1; i >= 0; i--) {
    const b = snapshot.boxes[i];
    if (hit.x >= b.min[0] && hit.x <= b.max[0] && hit.y >= b.min[1] && hit.y <= b.max[1] && hit.z >= b.min[2] && hit.z <= b.max[2]) {
      return { next: { boxes: snapshot.boxes.filter((_, idx) => idx !== i), single }, changed: true };
    }
  }
  return { next: snapshot, changed: false };
}
