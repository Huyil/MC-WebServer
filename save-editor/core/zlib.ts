/**
 * 统一的同步压缩层（Node 与浏览器同一份实现）。
 *
 * 为什么不用 `node:zlib`：
 *  - core 要能在浏览器里跑，`node:zlib` 是 Node 专有；
 *  - 浏览器的 `CompressionStream` 是异步的，把 region / session 全链路改成 async 代价太大。
 *
 * fflate 是纯 JS、同步、无 WASM，Node 和浏览器行为一致。代价是比原生 zlib 慢一些，
 * 但 chunk 只有几十 KB，实测可接受；服务端 HTTP 层的 gzip 仍用原生 zlib。
 *
 * 命名对齐 Node zlib 的语义，避免迁移时把 raw deflate 和 zlib 搞混：
 *   zlib*     = zlib 包装（Anvil scheme 2 / `.dat` 常见）
 *   gzip*     = gzip（Anvil scheme 1 / level.dat）
 *   raw*      = 裸 deflate（zip method 8）
 */
import { deflateSync, gunzipSync, gzipSync, inflateSync, unzlibSync, zlibSync } from 'fflate';

export type Bytes = Uint8Array;

/** zlib（RFC1950）压缩，对应 Node 的 `zlib.deflateSync`。 */
export function zlibCompress(data: Bytes, level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6): Uint8Array {
  return zlibSync(data, { level });
}

/** zlib 解压，对应 Node 的 `zlib.inflateSync`。 */
export function zlibDecompress(data: Bytes): Uint8Array {
  return unzlibSync(data);
}

export function gzipCompress(data: Bytes, level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6): Uint8Array {
  return gzipSync(data, { level });
}

export function gzipDecompress(data: Bytes): Uint8Array {
  return gunzipSync(data);
}

/** 裸 deflate（zip 成员），对应 Node 的 `zlib.deflateRawSync`。 */
export function rawDeflateCompress(data: Bytes, level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6): Uint8Array {
  return deflateSync(data, { level });
}

/** 裸 deflate 解压，对应 Node 的 `zlib.inflateRawSync`。 */
export function rawInflateDecompress(data: Bytes): Uint8Array {
  return inflateSync(data);
}
