import { TileRasterizer, type TileRenderResult, type TileRenderTask } from './tile-raster';

export type TileWorkerMessage =
  | { progress: number }
  | { result: TileRenderResult }
  | { error: string };

const rasterizer = new TileRasterizer((w, h) => new OffscreenCanvas(w, h));
self.addEventListener('message', async (event: MessageEvent<TileRenderTask>) => {
  const send = (msg: TileWorkerMessage, transfer: Transferable[] = []) => self.postMessage(msg, { transfer });
  try {
    const result = await rasterizer.render(event.data, (progress) => send({ progress }));
    const transfer: Transferable[] = [];
    if (result.surface) transfer.push(result.surface.columns.buffer);
    if (result.full) transfer.push(result.full);
    if (result.thumb) transfer.push(result.thumb);
    if (result.detail) transfer.push(result.detail);
    send({ result }, transfer);
  } catch (error) {
    send({ error: error instanceof Error ? error.message : String(error) });
  }
});
