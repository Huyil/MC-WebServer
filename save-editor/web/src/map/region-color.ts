/** .mca 大区块的 hash 颜色：地图色块与 region 总览共用。 */
export function hash32(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function hslRgb(hue: number, sat: number, light: number): [number, number, number] {
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;
  const [r, g, b] =
    hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x] : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

export function regionRgb(rx: number, rz: number): [number, number, number] {
  const h = hash32(`r.${rx}.${rz}.mca`);
  const hue = h % 360;
  const sat = 0.18 + ((h >>> 9) % 12) / 100;
  const light = 0.07 + ((h >>> 17) % 6) / 100;
  return hslRgb(hue, sat, light);
}

export function regionCss(rx: number, rz: number, bright = false): string {
  if (!bright) {
    const [r, g, b] = regionRgb(rx, rz);
    return `rgb(${r | 0},${g | 0},${b | 0})`;
  }
  const h = hash32(`r.${rx}.${rz}.mca`);
  // 未加载的 .mca 只留一点点色相：太亮会盖过已加载的地形
  const [r, g, b] = hslRgb(h % 360, 0.30 + ((h >>> 9) % 12) / 100, 0.085 + ((h >>> 17) % 6) / 100);
  return `rgb(${r | 0},${g | 0},${b | 0})`;
}
