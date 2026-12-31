/**
 * 主线程侧的网格器：优先丢给 Worker，环境不支持时退回同步构建。
 *
 * 一次只处理一个任务：同一时间本来也只会为当前视野建面，排太多反而抢内存。
 */

import * as THREE from 'three';
import { buildChunkMesh, type MeshAssets, type MeshResult, type RenderPayloadLike } from './mesher';
import type { MeshTransferGeometry, MeshTransferResult, MeshWorkerResponse } from './mesh-transfer';

function toGeometry(geo: MeshTransferGeometry): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(geo.position, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(geo.uv, 2));
  g.setAttribute('color', new THREE.BufferAttribute(geo.color, 3));
  g.setIndex(new THREE.BufferAttribute(geo.index, 1));
  g.computeBoundingSphere();
  return g;
}

function fromTransfer(result: MeshTransferResult): MeshResult {
  return {
    opaque: toGeometry(result.opaque),
    transparent: toGeometry(result.transparent),
    unknown: toGeometry(result.unknown),
    missing: result.missing,
    bounds: new THREE.Box3(
      new THREE.Vector3(result.bounds[0], result.bounds[1], result.bounds[2]),
      new THREE.Vector3(result.bounds[3], result.bounds[4], result.bounds[5]),
    ),
    origin: result.origin,
    lookup: result.lookup,
    stats: result.stats,
  };
}

export class ChunkMesher {
  private worker: Worker | null = null;
  private workerBroken = false;
  private seq = 0;
  private pending = new Map<number, { resolve: (r: MeshResult) => void; reject: (e: Error) => void }>();

  get usingWorker(): boolean {
    return this.worker !== null && !this.workerBroken;
  }

  mesh(payload: RenderPayloadLike, assets: MeshAssets, opts: { hideUnknown?: boolean } = {}): Promise<MeshResult> {
    if (this.workerBroken || typeof Worker === 'undefined') {
      return Promise.resolve(buildChunkMesh(payload, assets, opts));
    }
    return new Promise<MeshResult>((resolve, reject) => {
      let worker = this.worker;
      if (!worker) {
        try {
          worker = new Worker(new URL('./mesh-worker.ts', import.meta.url), { type: 'module' });
        } catch (error) {
          this.workerBroken = true;
          resolve(buildChunkMesh(payload, assets, opts));
          return;
        }
        this.worker = worker;
        worker.onmessage = (event: MessageEvent<MeshWorkerResponse>) => {
          const message = event.data;
          const entry = this.pending.get(message.id);
          if (!entry) return;
          this.pending.delete(message.id);
          if (message.ok) entry.resolve(fromTransfer(message.result));
          else entry.reject(new Error(message.error));
        };
        worker.onerror = () => {
          // Worker 起不来（CSP / 打包问题）：整体退回同步，避免区块永远加载不出来
          this.workerBroken = true;
          const inflight = [...this.pending.values()];
          this.pending.clear();
          this.worker?.terminate();
          this.worker = null;
          for (const p of inflight) p.reject(new Error('网格 Worker 不可用'));
        };
      }
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ id, payload, assets, hideUnknown: opts.hideUnknown });
      } catch (error) {
        this.pending.delete(id);
        this.workerBroken = true;
        this.worker?.terminate();
        this.worker = null;
        resolve(buildChunkMesh(payload, assets, opts));
      }
    });
  }

  dispose(): void {
    for (const entry of this.pending.values()) entry.reject(new Error('网格器已关闭'));
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
  }
}
