import assert from 'node:assert/strict';
import test from 'node:test';
import type { TilePayload } from '../core/tile.ts';
import { detailPage, selectSurface, textureAverage, TileRasterizer, type TileMaterial } from '../web/src/map/tile-raster.ts';

const empty: TileMaterial = { color: [0, 0, 0], tint: [1, 1, 1], skip: true };
const stone: TileMaterial = { color: [100, 100, 100], tint: [1, 1, 1], skip: false };
const plant: TileMaterial = { color: [20, 100, 20], tint: [1, 1, 1], skip: true };
const base64 = (a: ArrayBufferView) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');

test('selects the highest terrain independent of run order, with transparent fallback', async () => {
  const surface = await selectSurface({
    size: 2, minY: 0, maxY: 40,
    counts: base64(Uint8Array.of(3, 1, 0, 1)),
    runY1: base64(Int16Array.of(25, 36, 10, 6, 40)),
    runPal: base64(Uint16Array.of(1, 2, 1, 2, 1)),
  } as TilePayload, [empty, stone, plant]);
  assert.deepEqual([...surface.columns], [1 | (159 << 16), 2 | (38 << 16), 0, 1 | (255 << 16)]);
});

test('deep zoom extracts and remaps only the requested region-local page', () => {
  const surface = { size: 64, columns: new Uint32Array(64 * 64), materials: [empty, stone, plant] };
  surface.columns[31] = 1;
  surface.columns[32] = 2 | (88 << 16);
  surface.columns[63 + 31 * 64] = 2 | (91 << 16);
  const page = detailPage(surface, 1, 0)!;
  assert.equal(page.size, 32);
  assert.deepEqual(page.materials, [empty, plant]);
  assert.equal(page.columns[0], 1 | (88 << 16));
  assert.equal(page.columns[1023], 1 | (91 << 16));
  assert.equal(page.columns[1], 0);
  assert.equal(detailPage(surface, 2, 0), undefined);
  assert.equal(detailPage(surface, -1, 0), undefined);
});

test('low LOD averages by alpha; deep LOD preserves tinted pixels and empty columns', async () => {
  const pixels = new Uint8ClampedArray(16 * 16 * 4);
  pixels.set([200, 40, 80, 255, 10, 100, 200, 255, 255, 255, 255, 0]);
  const tint = [0.5, 1, 0.5] as const;
  const color = textureAverage(pixels, tint, [0, 0, 0]);
  assert.deepEqual(color, [52.5, 70, 70]);
  let rendered: Uint8ClampedArray | undefined;
  const raster = new TileRasterizer((width, height) => ({
    width, height,
    getContext: () => ({
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: (image: ImageData) => { rendered = image.data; },
    }),
    transferToImageBitmap: () => ({ width, height }),
  } as unknown as OffscreenCanvas));
  const result = await raster.render({ kind: 'detail', surface: {
    size: 2,
    columns: Uint32Array.of(1, 0, 0, 1),
    materials: [empty, { color, pixels, tint, skip: false }],
  } });
  assert.equal(result.detail?.width, 32);
  assert.deepEqual([...rendered!.subarray(0, 12)], [74, 30, 30, 255, 4, 74, 74, 255, 39, 52, 52, 255]);
  assert.deepEqual([...rendered!.subarray(16 * 4, 17 * 4)], [0, 0, 0, 0]);
});
