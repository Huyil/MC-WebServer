/**
 * 地图上色：从方块图集里取「顶面纹理」的平均色，再乘上 tint。
 *
 * 只在 16×16 的临时 canvas 上读像素，4096² 的原图不会整张进内存。
 */
import type { BlockVisual, MeshAssets, TextureRect } from '../three/mesher';

let atlasPromise: Promise<HTMLImageElement> | null = null;

export function loadAtlasImage(url: string): Promise<HTMLImageElement> {
  if (!atlasPromise) {
    atlasPromise = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图集加载失败'));
      img.src = url;
    });
  }
  return atlasPromise;
}

const sampleCanvas = document.createElement('canvas');
sampleCanvas.width = 16;
sampleCanvas.height = 16;
const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

/** 取一块材质在 16×16 下的平均色（按 alpha 加权）。 */
export function averageTextureColor(img: HTMLImageElement, rect: TextureRect): [number, number, number] {
  const ctx = sampleCtx;
  if (!ctx) return [200, 40, 200];
  ctx.clearRect(0, 0, 16, 16);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, rect.x, rect.y, rect.w, rect.h, 0, 0, 16, 16);
  const data = ctx.getImageData(0, 0, 16, 16).data;
  let r = 0;
  let g = 0;
  let b = 0;
  let w = 0;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] / 255;
    if (a <= 0.05) continue;
    r += data[i] * a;
    g += data[i + 1] * a;
    b += data[i + 2] * a;
    w += a;
  }
  if (w <= 0) return [180, 40, 180];
  return [r / w, g / w, b / w];
}

export function parseTint(tint: string | undefined): [number, number, number] {
  if (!tint) return [1, 1, 1];
  const hex = tint.replace('#', '');
  if (hex.length !== 6) return [1, 1, 1];
  const n = Number.parseInt(hex, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** 方块在地图上的颜色：顶面纹理平均色 × tint。 */
export function blockColor(
  visual: BlockVisual | undefined,
  assets: MeshAssets,
  img: HTMLImageElement,
  cache: Map<string, [number, number, number]>,
): [number, number, number] {
  if (!visual) return [150, 30, 150];
  const key = visual.cross
    ? (visual.faces?.side ?? visual.faces?.top ?? visual.faces?.north)
    : (visual.faces?.top ?? visual.faces?.side ?? visual.faces?.north);
  if (!key) return [150, 30, 150];
  let base = cache.get(key);
  if (!base) {
    const rect = assets.textures[key] ?? assets.textures['__missing'];
    base = rect ? averageTextureColor(img, rect) : [150, 30, 150];
    cache.set(key, base);
  }
  const tint = parseTint(visual.faceTint?.top ?? visual.tint);
  return [base[0] * tint[0], base[1] * tint[1], base[2] * tint[2]];
}
