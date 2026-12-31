import { TileRasterizer, cooperativePause, type TileRenderResult, type TileRenderTask } from './tile-raster';
import type { TileWorkerMessage } from './tile-raster.worker';

export function closeRenderResult(result: TileRenderResult): void {
  result.full?.close();
  result.thumb?.close();
  result.detail?.close();
}

/** One raster job at a time per store: never queue large raw payloads in the worker. */
export class TileRenderer {
  private worker: Worker | null = null;
  private workerUnavailable = false;
  private disposed = false;
  private rejectWorker?: (reason: Error) => void;
  private fallback?: TileRasterizer;

  async render(task: TileRenderTask, progress?: (value: number) => void): Promise<TileRenderResult> {
    if (this.disposed) throw new Error('瓦片渲染器已关闭');
    if (!this.workerUnavailable && typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined') {
      try {
        return await this.runWorker(task, progress);
      } catch (error) {
        if (this.disposed || !this.workerUnavailable) throw error;
      }
    }
    const fallback = this.fallback ??= new TileRasterizer((w, h) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      return canvas;
    });
    return fallback.render(task, progress, cooperativePause());
  }

  private runWorker(task: TileRenderTask, progress?: (value: number) => void): Promise<TileRenderResult> {
    return new Promise((resolve, reject) => {
      const fail = (reason: Error) => {
        this.workerUnavailable = true;
        this.closeWorker(reason);
      };
      this.rejectWorker = reject;
      try {
        const worker = this.worker ??= new Worker(new URL('./tile-raster.worker.ts', import.meta.url), { type: 'module' });
        worker.onerror = () => fail(new Error('瓦片工作线程不可用'));
        worker.onmessageerror = () => fail(new Error('无法读取瓦片工作线程响应'));
        worker.onmessage = (event: MessageEvent<TileWorkerMessage>) => {
          const message = event.data;
          if ('progress' in message) {
            progress?.(message.progress);
            return;
          }
          this.rejectWorker = undefined;
          if ('result' in message) resolve(message.result);
          else reject(new Error(message.error));
        };
        worker.postMessage(task);
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private closeWorker(reason: Error): void {
    this.worker?.terminate();
    this.worker = null;
    this.rejectWorker?.(reason);
    this.rejectWorker = undefined;
  }

  dispose(): void {
    this.disposed = true;
    this.closeWorker(new Error('瓦片渲染器已关闭'));
    this.fallback?.dispose();
  }
}
