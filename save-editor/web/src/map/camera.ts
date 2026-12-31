/**
 * 真·地图相机：无限缩放 / 鼠标锚定 / 始终可平移。
 *
 * 之前的实现有两个结构性问题（也就是"放大不跟鼠标、缩放后范围变小、平移不了"的根因）：
 *  1. 相机参数是「payload 像素坐标 + span 分档」，zoom 只在某个 span 内有效；
 *     一旦跨档就要重算 origin/step，鼠标锚点会漂移。
 *  2. 缩放范围被 clamp 到「当前 payload 能覆盖的范围」，放大后画布变小 → 可平移区域消失。
 *
 * 这里的模型是最简单也最稳的那一种：
 *   screen = center + (world - focus) * scale
 *  - `focus` 是屏幕中心对应的**世界方块坐标**（浮点）；
 *  - `scale` 是「每个方块占多少屏幕像素」，可以无限放大/缩小（只按浮点范围夹一下）；
 *  - 缩放永远绕鼠标位置：解出鼠标下的世界点，改 scale，再让这个点回到鼠标处。
 * 与「加载了哪个 region、每块多少像素」完全解耦，所以不会因为切 region 而跳。
 */

export interface MapCamera {
  /** 屏幕中心对应的世界方块坐标 */
  focusX: number;
  focusZ: number;
  /** 屏幕像素 / 方块 */
  scale: number;
}

export const MIN_SCALE = 1e-9; // 允许把相距数千万方块的 region 一起装进视野
export const MAX_SCALE = 64; // 1 个方块 64 像素 → 单方块铺满视野

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 1;
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale));
}

/** 屏幕坐标（相对画布左上角）→ 世界坐标 */
export function screenToWorld(cam: MapCamera, width: number, height: number, sx: number, sy: number): { x: number; z: number } {
  return {
    x: cam.focusX + (sx - width / 2) / cam.scale,
    z: cam.focusZ + (sy - height / 2) / cam.scale,
  };
}

/** 世界坐标 → 屏幕坐标（相对画布左上角） */
export function worldToScreen(cam: MapCamera, width: number, height: number, x: number, z: number): { x: number; y: number } {
  return {
    x: (x - cam.focusX) * cam.scale + width / 2,
    y: (z - cam.focusZ) * cam.scale + height / 2,
  };
}

/**
 * 以某个屏幕点为锚缩放。
 * @param factor >1 放大，<1 缩小
 */
export function zoomAt(cam: MapCamera, width: number, height: number, sx: number, sy: number, factor: number): MapCamera {
  const next = clampScale(cam.scale * factor);
  if (next === cam.scale) return cam;
  // 锚点下的世界坐标保持不变
  const anchor = screenToWorld(cam, width, height, sx, sy);
  return {
    scale: next,
    focusX: anchor.x - (sx - width / 2) / next,
    focusZ: anchor.z - (sy - height / 2) / next,
  };
}

/** 拖动平移：屏幕位移 → 世界位移 */
export function panBy(cam: MapCamera, dxScreen: number, dyScreen: number): MapCamera {
  return {
    ...cam,
    focusX: cam.focusX - dxScreen / cam.scale,
    focusZ: cam.focusZ - dyScreen / cam.scale,
  };
}

/** 视野里覆盖的世界方块矩形（含 1 方块余量） */
export function viewRect(cam: MapCamera, width: number, height: number) {
  const halfW = width / 2 / cam.scale;
  const halfH = height / 2 / cam.scale;
  return {
    x0: cam.focusX - halfW,
    z0: cam.focusZ - halfH,
    x1: cam.focusX + halfW,
    z1: cam.focusZ + halfH,
    w: halfW * 2,
    h: halfH * 2,
  };
}

/** 视野里覆盖的 region 坐标范围 */
export function visibleRegions(cam: MapCamera, width: number, height: number, pad = 0) {
  const r = viewRect(cam, width, height);
  return {
    rx0: Math.floor(r.x0 / 512) - pad,
    rz0: Math.floor(r.z0 / 512) - pad,
    rx1: Math.floor(r.x1 / 512) + pad,
    rz1: Math.floor(r.z1 / 512) + pad,
  };
}

/** 把一组 region 完整装进画面（最小缩放 = 整个存档的 mca 范围）。 */
export function fitRegions(
  regions: { rx: number; rz: number }[],
  width: number,
  height: number,
  margin = 1.06,
): MapCamera {
  if (!regions.length) return { focusX: 0, focusZ: 0, scale: 1 };
  let minRx = Infinity;
  let maxRx = -Infinity;
  let minRz = Infinity;
  let maxRz = -Infinity;
  for (const r of regions) {
    minRx = Math.min(minRx, r.rx);
    maxRx = Math.max(maxRx, r.rx);
    minRz = Math.min(minRz, r.rz);
    maxRz = Math.max(maxRz, r.rz);
  }
  const x0 = minRx * 512;
  const z0 = minRz * 512;
  const w = (maxRx - minRx + 1) * 512;
  const h = (maxRz - minRz + 1) * 512;
  const scale = clampScale(Math.min(width / (w * margin), height / (h * margin)));
  return { focusX: x0 + w / 2, focusZ: z0 + h / 2, scale };
}

/** 世界方块坐标居中（跳转用），保持当前 scale 或指定。 */
export function centerOn(cam: MapCamera, x: number, z: number, scale?: number): MapCamera {
  return { focusX: x, focusZ: z, scale: scale === undefined ? cam.scale : clampScale(scale) };
}

/** 瓦片坐标 → 世界矩形 */
export function tileRect(rx: number, rz: number) {
  return { x0: rx * 512, z0: rz * 512, x1: rx * 512 + 512, z1: rz * 512 + 512 };
}
