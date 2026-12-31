/**
 * 网格构建的 Worker 版本：把 1.4M 方块的建面计算挪出主线程。
 *
 * 主线程只负责把 payload / assets 发进来、把顶点数组接回去重建
 * BufferGeometry（这一步只是内存拷贝，几毫秒级）。
 */

import { buildChunkMesh, type MeshAssets, type RenderPayloadLike } from './mesher';
import type { MeshWorkerRequest, MeshWorkerResponse } from './mesh-transfer';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<MeshWorkerRequest>) => void) | null;
  postMessage: (message: MeshWorkerResponse, transfer?: Transferable[]) => void;
};

scope.onmessage = (event) => {
  const { id, payload, assets, hideUnknown } = event.data;
  try {
    const result = buildChunkMesh(payload as RenderPayloadLike, assets as MeshAssets, { hideUnknown });
    const transfer: Transferable[] = [];
    const pack = (geo: typeof result.opaque) => {
      const position = geo.getAttribute('position');
      const uv = geo.getAttribute('uv');
      const color = geo.getAttribute('color');
      const index = geo.getIndex();
      const out = {
        position: position.array as Float32Array,
        uv: uv.array as Float32Array,
        color: color.array as Float32Array,
        index: (index ? index.array : new Uint32Array(0)) as Uint32Array,
      };
      transfer.push(out.position.buffer, out.uv.buffer, out.color.buffer, out.index.buffer);
      geo.dispose();
      return out;
    };
    scope.postMessage(
      {
        id,
        ok: true,
        result: {
          opaque: pack(result.opaque),
          transparent: pack(result.transparent),
          unknown: pack(result.unknown),
          missing: result.missing,
          bounds: [
            result.bounds.min.x,
            result.bounds.min.y,
            result.bounds.min.z,
            result.bounds.max.x,
            result.bounds.max.y,
            result.bounds.max.z,
          ],
          origin: result.origin,
          lookup: result.lookup,
          stats: result.stats,
        },
      },
      transfer,
    );
  } catch (error) {
    scope.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
