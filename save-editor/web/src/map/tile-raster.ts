import type { TilePayload } from '../../../core/tile.ts';
import {
  biomeColorsOf,
  blockTintKind,
  DEFAULT_BIOME_COLORS,
  fixedBlockTint,
  type BiomeColors,
} from '../../../core/anvil/biomes.ts';
import { hashBlockColor } from '../hash-color';
import type { MeshAssets, TextureRect } from '../three/mesher';

export const TILE_DETAIL_BLOCKS = 32;
const TEXELS = 16;
const THUMB_SIZE = 64;

type RGB = readonly [number, number, number];
export interface TileMaterial {
  color: RGB;
  /** 未乘 tint 的贴图平均色（按群系实时着色用） */
  rawColor?: RGB;
  pixels?: Uint8ClampedArray;
  tint: RGB;
  /** 生物群系动态着色通道：none 表示直接用静态 tint */
  biomeChannel?: 'none' | 'grass' | 'foliage' | 'water';
  skip: boolean;
}
export interface TileSurface {
  size: number;
  /** Low 16 bits: palette index (0 = empty); next 8 bits: normalized surface height. */
  columns: Uint32Array;
  materials: TileMaterial[];
  /** 可选：4×4 分辨率地表群系图（宽 = size/4） */
  biomePalettes?: string[];
  biomeGrid?: Uint8Array;
}
export type TileRenderTask =
  | { kind: 'prepare'; payload: TilePayload; assets: MeshAssets | null }
  | { kind: 'base'; surface: TileSurface }
  | { kind: 'detail'; surface: TileSurface };
export interface TileRenderResult {
  surface?: TileSurface;
  full?: ImageBitmap;
  thumb?: ImageBitmap;
  detail?: ImageBitmap;
}

type RasterCanvas = OffscreenCanvas | HTMLCanvasElement;
type RasterContext = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
type Pause = () => Promise<void> | undefined;
const noPause: Pause = () => undefined;

/** A time-budgeted fallback for browsers where the module worker cannot run. */
export function cooperativePause(): Pause {
  let start = performance.now();
  return () => {
    if (performance.now() - start < 4) return;
    return new Promise<void>((resolve) => setTimeout(() => { start = performance.now(); resolve(); }, 0));
  };
}

async function bytesFromBase64(b64: string, pause: Pause): Promise<Uint8Array<ArrayBuffer>> {
  const native = (Uint8Array as typeof Uint8Array & { fromBase64?: (source: string) => Uint8Array<ArrayBuffer> }).fromBase64;
  if (native && pause === noPause) return native.call(Uint8Array, b64);
  const result = new Uint8Array(Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0));
  const chunk = 65536; // Must be a multiple of 4 to split base64 on a codepoint boundary.
  for (let pos = 0, out = 0; pos < b64.length; pos += chunk) {
    const decoded = atob(b64.slice(pos, pos + chunk));
    for (let i = 0; i < decoded.length; i++) result[out++] = decoded.charCodeAt(i);
    const wait = pause();
    if (wait) await wait;
  }
  return result;
}

export async function selectSurface(
  payload: TilePayload,
  materials: TileMaterial[],
  progress: (value: number) => void = () => undefined,
  pause = noPause,
): Promise<TileSurface> {
  const size = payload.size;
  const counts = await bytesFromBase64(payload.counts, pause);
  const ys = new Int16Array((await bytesFromBase64(payload.runY1, pause)).buffer);
  const pal = new Uint16Array((await bytesFromBase64(payload.runPal, pause)).buffer);
  if (counts.length !== size * size || ys.length !== pal.length) throw new Error('瓦片地表数据损坏');
  const columns = new Uint32Array(size * size);
  const span = Math.max(1, payload.maxY - payload.minY);
  let offset = 0;
  for (let col = 0; col < columns.length; col++) {
    // Scan the whole column: section order need not be assumed to be bottom to top.
    const end = offset + counts[col];
    if (end > pal.length) throw new Error('瓦片地表数据损坏');
    let pick = -1;
    let fallback = -1;
    for (; offset < end; offset++) {
      const p = pal[offset];
      if (p === 0 || !materials[p]) continue;
      if (fallback < 0 || ys[offset] >= ys[fallback]) fallback = offset;
      if (!materials[p].skip && (pick < 0 || ys[offset] >= ys[pick])) pick = offset;
    }
    if (pick < 0) pick = fallback;
    if (pick >= 0) {
      const height = Math.round(Math.min(1, Math.max(0, (ys[pick] - payload.minY) / span)) * 255);
      columns[col] = pal[pick] | (height << 16);
    }
    if ((col & 2047) === 2047) {
      if ((col & 32767) === 32767) progress((col + 1) / columns.length);
      const wait = pause();
      if (wait) await wait;
    }
  }
  const biomeGrid = payload.biomeGrid ? await bytesFromBase64(payload.biomeGrid, pause) : undefined;
  return {
    size,
    columns,
    materials,
    ...(payload.biomePalettes && biomeGrid ? { biomePalettes: payload.biomePalettes, biomeGrid } : {}),
  };
}

/** Copy only the requested page to a worker, not the 512² surface. */
export function detailPage(surface: TileSurface, px: number, pz: number): TileSurface | undefined {
  if (!Number.isInteger(px) || !Number.isInteger(pz) || px < 0 || pz < 0) return;
  const x = px * TILE_DETAIL_BLOCKS;
  const z = pz * TILE_DETAIL_BLOCKS;
  if (x >= surface.size || z >= surface.size) return;
  const size = TILE_DETAIL_BLOCKS;
  const width = Math.min(size, surface.size - x);
  const columns = new Uint32Array(size * size);
  // Page material references are typically only a handful, even in modded regions.
  const materials = [surface.materials[0]];
  const indices = new Map<number, number>();
  for (let dz = 0; dz < size && z + dz < surface.size; dz++) {
    const row = (z + dz) * surface.size + x;
    for (let dx = 0; dx < width; dx++) {
      const entry = surface.columns[row + dx];
      const p = entry & 0xffff;
      if (!p) continue;
      let index = indices.get(p);
      if (index === undefined) {
        index = materials.length;
        indices.set(p, index);
        materials.push(surface.materials[p]);
      }
      columns[dz * size + dx] = (entry & 0xff0000) | index;
    }
  }
  let subBiomes: Uint8Array | undefined;
  if (surface.biomeGrid && surface.biomePalettes) {
    const fullB = surface.size >> 2;
    const subB = size >> 2;
    const bx0 = x >> 2;
    const bz0 = z >> 2;
    subBiomes = new Uint8Array(subB * subB);
    for (let dz = 0; dz < subB && bz0 + dz < fullB; dz++) {
      for (let dx = 0; dx < subB && bx0 + dx < fullB; dx++) {
        subBiomes[dz * subB + dx] = surface.biomeGrid[(bz0 + dz) * fullB + (bx0 + dx)];
      }
    }
  }
  return {
    size,
    columns,
    materials,
    ...(subBiomes && surface.biomePalettes ? { biomePalettes: surface.biomePalettes, biomeGrid: subBiomes } : {}),
  };
}

function neutralColor(id: string): RGB {
  const [r, g, b] = hashBlockColor(id);
  const l = (r + g + b) / 3;
  return [92 + (r - l) * 0.14, 92 + (g - l) * 0.14, 92 + (b - l) * 0.14];
}

function tintRgb(tint?: string): RGB {
  if (!tint || !/^#?[0-9a-f]{6}$/i.test(tint)) return [1, 1, 1];
  const n = Number.parseInt(tint.replace('#', ''), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function textureAverage(pixels: Uint8ClampedArray, tint: RGB, fallback: RGB): RGB {
  let r = 0, g = 0, b = 0, w = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const a = pixels[i + 3];
    r += pixels[i] * a;
    g += pixels[i + 1] * a;
    b += pixels[i + 2] * a;
    w += a;
  }
  return w ? [r * tint[0] / w, g * tint[1] / w, b * tint[2] / w] : fallback;
}

/** Shared implementation: OffscreenCanvas in the worker, regular canvas as fallback. */
export class TileRasterizer {
  private atlas = new Map<string, Promise<ImageBitmap>>();
  private textureCache = new Map<string, Uint8ClampedArray>();
  private sample?: RasterContext;

  constructor(private readonly canvas: (w: number, h: number) => RasterCanvas) {}

  private getAtlas(url: string): Promise<ImageBitmap> {
    let pending = this.atlas.get(url);
    if (!pending) {
      pending = fetch(url).then((response) => {
        if (!response.ok) throw new Error('图集加载失败');
        return response.blob();
      }).then((blob) => createImageBitmap(blob)).catch((error) => {
        this.atlas.delete(url);
        throw error;
      });
      this.atlas.set(url, pending);
    }
    return pending;
  }

  dispose(): void {
    for (const pending of this.atlas.values()) void pending.then((bitmap) => bitmap.close(), () => undefined);
    this.atlas.clear();
    this.textureCache.clear();
  }

  private texture(atlas: ImageBitmap, url: string, rect: TextureRect): Uint8ClampedArray {
    const key = `${url}|${rect.x},${rect.y},${rect.w},${rect.h}`;
    let pixels = this.textureCache.get(key);
    if (!pixels) {
      const ctx = this.sample ??= context(this.canvas(TEXELS, TEXELS), true);
      ctx.clearRect(0, 0, TEXELS, TEXELS);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(atlas, rect.x, rect.y, rect.w, rect.h, 0, 0, TEXELS, TEXELS);
      pixels = ctx.getImageData(0, 0, TEXELS, TEXELS).data;
      if (this.textureCache.size >= 4096) this.textureCache.delete(this.textureCache.keys().next().value!);
      this.textureCache.set(key, pixels);
    }
    return pixels;
  }

  private async materials(ids: string[], assets: MeshAssets | null, pause: Pause): Promise<TileMaterial[]> {
    const atlas = assets?.atlasUrl ? await this.getAtlas(assets.atlasUrl).catch(() => null) : null;
    const materials: TileMaterial[] = [];
    for (const id of ids) {
      const visual = assets?.blocks[id];
      const kind = blockTintKind(id);
      const staticTintStr = visual?.faceTint?.top ?? visual?.tint;
      const tint: RGB =
        kind === 'fixed'
          ? (fixedBlockTint(id) ?? tintRgb(staticTintStr))
          : kind === 'grass'
            ? (staticTintStr ? tintRgb(staticTintStr) : DEFAULT_BIOME_COLORS.grass)
            : kind === 'foliage'
              ? (staticTintStr ? tintRgb(staticTintStr) : DEFAULT_BIOME_COLORS.foliage)
              : kind === 'water'
                ? (staticTintStr ? tintRgb(staticTintStr) : DEFAULT_BIOME_COLORS.water)
                : tintRgb(staticTintStr);
      const biomeChannel: TileMaterial['biomeChannel'] =
        kind === 'grass' || kind === 'foliage' || kind === 'water' ? kind : 'none';
      // Prefer the highest upward model face for non-cube blocks with no explicit top.
      let modelTop: string | undefined;
      let modelY = -Infinity;
      for (const el of visual?.elements ?? []) {
        if (el.faces?.up && el.to[1] > modelY) {
          modelTop = el.faces.up.texture;
          modelY = el.to[1];
        }
      }
      const face = visual?.faces?.top ?? modelTop ?? visual?.faces?.side ?? visual?.faces?.north;
      const rect = face && face !== '__missing' ? assets?.textures[face] : undefined;
      const pixels = rect && atlas ? this.texture(atlas, assets!.atlasUrl, rect) : undefined;
      const fallback = neutralColor(id);
      const liquid = id === 'minecraft:water' || id === 'minecraft:lava';
      const rawColor = pixels ? textureAverage(pixels, [1, 1, 1], fallback) : fallback;
      const color: RGB = pixels ? [rawColor[0] * tint[0], rawColor[1] * tint[1], rawColor[2] * tint[2]] : fallback;
      materials.push({
        color,
        rawColor,
        pixels,
        tint,
        biomeChannel,
        skip: !!visual?.cross || (!!visual?.transparent && !liquid),
      });
      if ((materials.length & 31) === 0) {
        const wait = pause();
        if (wait) await wait;
      }
    }
    return materials;
  }

  async render(task: TileRenderTask, progress: (value: number) => void = () => undefined, pause = noPause): Promise<TileRenderResult> {
    if (task.kind === 'detail') {
      return { detail: await this.bitmap(task.surface, true, pause) };
    }
    let surface: TileSurface;
    if (task.kind === 'prepare') {
      const materials = await this.materials(task.payload.palettes, task.assets, pause);
      progress(0.2);
      surface = await selectSurface(task.payload, materials, (p) => progress(0.2 + p * 0.55), pause);
    } else {
      surface = task.surface;
    }
    const base = await this.base(surface, (p) => progress(0.75 + p * 0.24), pause);
    return { ...(task.kind === 'prepare' ? { surface } : {}), ...base };
  }

  private async bitmap(surface: TileSurface, detail: true, pause: Pause): Promise<ImageBitmap> {
    const canvas = this.canvas(surface.size * TEXELS, surface.size * TEXELS);
    await this.paint(canvas, surface, detail, pause);
    return bitmap(canvas);
  }

  private async base(surface: TileSurface, progress: (value: number) => void, pause: Pause): Promise<TileRenderResult> {
    const fullCanvas = this.canvas(surface.size, surface.size);
    await this.paint(fullCanvas, surface, false, pause, progress);
    const thumbCanvas = this.canvas(THUMB_SIZE, THUMB_SIZE);
    const thumb = context(thumbCanvas);
    thumb.imageSmoothingEnabled = true;
    thumb.imageSmoothingQuality = 'high';
    thumb.drawImage(fullCanvas, 0, 0, THUMB_SIZE, THUMB_SIZE);
    const full = await bitmap(fullCanvas);
    try {
      return { full, thumb: await bitmap(thumbCanvas) };
    } catch (error) {
      full.close();
      throw error;
    }
  }

  private async paint(canvas: RasterCanvas, surface: TileSurface, detail: boolean, pause: Pause, progress?: (value: number) => void): Promise<void> {
    const ctx = context(canvas);
    const image = ctx.createImageData(canvas.width, canvas.height);
    const data = image.data;
    const texels = detail ? TEXELS : 1;
    // 预计算每个群系 ID 的草/树叶/水体色，并在 4×4 网格上做一次 3×3 轻度平滑（接近原版 Biome Blend）
    const biomeGrid = surface.biomeGrid;
    const biomeSide = surface.size >> 2;
    const biomeTable: BiomeColors[] | null =
      biomeGrid && surface.biomePalettes ? surface.biomePalettes.map((b) => biomeColorsOf(b)) : null;
    let smoothGrass: Float32Array | null = null;
    let smoothFoliage: Float32Array | null = null;
    let smoothWater: Float32Array | null = null;
    if (biomeGrid && biomeTable && biomeSide > 0 && biomeGrid.length >= biomeSide * biomeSide) {
      const nCells = biomeSide * biomeSide;
      smoothGrass = new Float32Array(nCells * 3);
      smoothFoliage = new Float32Array(nCells * 3);
      smoothWater = new Float32Array(nCells * 3);
      for (let bz = 0; bz < biomeSide; bz++) {
        for (let bx = 0; bx < biomeSide; bx++) {
          let gr = 0, gg = 0, gb = 0;
          let fr = 0, fg = 0, fb = 0;
          let wr = 0, wg = 0, wb = 0;
          let cnt = 0;
          for (let dz = -1; dz <= 1; dz++) {
            const nz = bz + dz;
            if (nz < 0 || nz >= biomeSide) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = bx + dx;
              if (nx < 0 || nx >= biomeSide) continue;
              const bc = biomeTable[biomeGrid[nz * biomeSide + nx]] ?? DEFAULT_BIOME_COLORS;
              gr += bc.grass[0]; gg += bc.grass[1]; gb += bc.grass[2];
              fr += bc.foliage[0]; fg += bc.foliage[1]; fb += bc.foliage[2];
              wr += bc.water[0]; wg += bc.water[1]; wb += bc.water[2];
              cnt++;
            }
          }
          const o = (bz * biomeSide + bx) * 3;
          smoothGrass[o] = gr / cnt; smoothGrass[o + 1] = gg / cnt; smoothGrass[o + 2] = gb / cnt;
          smoothFoliage[o] = fr / cnt; smoothFoliage[o + 1] = fg / cnt; smoothFoliage[o + 2] = fb / cnt;
          smoothWater[o] = wr / cnt; smoothWater[o + 1] = wg / cnt; smoothWater[o + 2] = wb / cnt;
        }
      }
    }

    for (let z = 0; z < surface.size; z++) {
      const bzOff = (z >> 2) * biomeSide;
      for (let x = 0; x < surface.size; x++) {
        const value = surface.columns[z * surface.size + x];
        const p = value & 0xffff;
        if (!p) continue;
        const mat = surface.materials[p];
        const { pixels, biomeChannel } = mat;
        let t0 = mat.tint[0], t1 = mat.tint[1], t2 = mat.tint[2];
        let c0 = mat.color[0], c1 = mat.color[1], c2 = mat.color[2];
        if (biomeChannel && biomeChannel !== 'none' && smoothGrass && smoothFoliage && smoothWater) {
          const bo = (bzOff + (x >> 2)) * 3;
          const arr = biomeChannel === 'grass' ? smoothGrass : biomeChannel === 'foliage' ? smoothFoliage : smoothWater;
          t0 = arr[bo]; t1 = arr[bo + 1]; t2 = arr[bo + 2];
          if (mat.rawColor) {
            c0 = mat.rawColor[0] * t0;
            c1 = mat.rawColor[1] * t1;
            c2 = mat.rawColor[2] * t2;
          }
        }
        const shade = 0.74 + (value >>> 16) * (0.46 / 255);
        for (let dz = 0; dz < texels; dz++) {
          let out = ((z * texels + dz) * canvas.width + x * texels) * 4;
          for (let dx = 0; dx < texels; dx++, out += 4) {
            if (detail && pixels) {
              const i = (dz * texels + dx) * 4;
              const alpha = pixels[i + 3] / 255;
              const inv = 1 - alpha;
              data[out] = (pixels[i] * t0 * alpha + c0 * inv) * shade;
              data[out + 1] = (pixels[i + 1] * t1 * alpha + c1 * inv) * shade;
              data[out + 2] = (pixels[i + 2] * t2 * alpha + c2 * inv) * shade;
            } else {
              data[out] = c0 * shade;
              data[out + 1] = c1 * shade;
              data[out + 2] = c2 * shade;
            }
            data[out + 3] = 255;
          }
        }
      }
      if ((z & 63) === 63) progress?.((z + 1) / surface.size);
      const wait = pause();
      if (wait) await wait;
    }
    ctx.putImageData(image, 0, 0);
  }
}

function context(canvas: RasterCanvas, willReadFrequently = false): RasterContext {
  const ctx = canvas.getContext('2d', { willReadFrequently }) as RasterContext | null;
  if (!ctx) throw new Error('2D 画布不可用');
  return ctx;
}

function bitmap(canvas: RasterCanvas): Promise<ImageBitmap> {
  return 'transferToImageBitmap' in canvas ? Promise.resolve(canvas.transferToImageBitmap()) : createImageBitmap(canvas);
}
