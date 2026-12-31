/**
 * 浏览器/Node 通用的字节工具（core 里不再用 Buffer）。
 *
 * 只保留我们真正需要的能力：拼接、比较、base64、大小端读写。
 * base64 手写实现，避免依赖 btoa（Node 没有）或 Buffer（浏览器没有）。
 */

export type Bytes = Uint8Array;

export function alloc(size: number): Uint8Array {
  return new Uint8Array(size);
}

export function concat(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** 复制成独立的 Uint8Array（避免把外部大 buffer 一起抓住）。 */
export function copyBytes(view: Uint8Array): Uint8Array {
  const out = new Uint8Array(view.length);
  out.set(view);
  return out;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** base64 编码（分块，避免超长数组 spread 爆栈）。 */
export function toBase64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i] << 16;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + '==';
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + '=';
  }
  return out;
}

const B64_LOOKUP = (() => {
  const t = new Uint8Array(128).fill(255);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  t['-'.charCodeAt(0)] = 62;
  t['_'.charCodeAt(0)] = 63;
  return t;
})();

export function fromBase64(s: string): Uint8Array {
  const clean = s.replace(/[^A-Za-z0-9+/_-]/g, '');
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const len = Math.floor((clean.length * 3) / 4) - pad;
  const out = new Uint8Array(len);
  let acc = 0;
  let bits = 0;
  let o = 0;
  for (let i = 0; i < clean.length; i++) {
    const v = B64_LOOKUP[clean.charCodeAt(i) & 127];
    if (v === 255) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
    }
  }
  return o === len ? out : out.subarray(0, o);
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeUtf8(s: string): Uint8Array {
  return encoder.encode(s);
}

export function decodeUtf8(b: Uint8Array): string {
  return decoder.decode(b);
}

export function writeU16BE(view: DataView, offset: number, v: number): void {
  view.setUint16(offset, v, false);
}
export function writeU32BE(view: DataView, offset: number, v: number): void {
  view.setUint32(offset, v >>> 0, false);
}
export function writeU32LE(view: DataView, offset: number, v: number): void {
  view.setUint32(offset, v >>> 0, true);
}
export function writeU16LE(view: DataView, offset: number, v: number): void {
  view.setUint16(offset, v, true);
}
export function writeU64LE(view: DataView, offset: number, v: bigint): void {
  view.setBigUint64(offset, v, true);
}
