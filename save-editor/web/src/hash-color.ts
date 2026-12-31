/** 未知方块（内容包里没有材质/模型）的稳定 hash 色，地图与 3D 共用。 */
export function hashBlockColor(id: string): [number, number, number] {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  const hue = (h >>> 0) % 360;
  // 缺材质的方块压暗：3D 里不该抢真实材质的视觉重量
  const c = (1 - Math.abs(2 * 0.24 - 1)) * 0.45;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = 0.24 - c / 2;
  const [r, g, b] =
    hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x] : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}
