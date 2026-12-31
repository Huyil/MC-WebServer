/** 网格 Worker 的消息格式与主线程侧的搬运（不依赖 three，Worker 也能安全引用）。 */

export interface MeshTransferGeometry {
  position: Float32Array;
  uv: Float32Array;
  color: Float32Array;
  index: Uint32Array;
}

export interface MeshTransferResult {
  opaque: MeshTransferGeometry;
  transparent: MeshTransferGeometry;
  unknown: MeshTransferGeometry;
  missing: string[];
  /** [minX, minY, minZ, maxX, maxY, maxZ] */
  bounds: [number, number, number, number, number, number];
  origin: [number, number, number];
  lookup: { ids: Uint16Array; w: number; h: number; d: number; palettes: string[] };
  stats: {
    blocks: number;
    opaqueFaces: number;
    transparentFaces: number;
    ms: number;
    palette: number;
    chunks: number;
    unknown: number;
  };
}

export interface MeshWorkerRequest {
  id: number;
  payload: unknown;
  assets: unknown;
  hideUnknown?: boolean;
}

export type MeshWorkerResponse =
  | { id: number; ok: true; result: MeshTransferResult }
  | { id: number; ok: false; error: string };
