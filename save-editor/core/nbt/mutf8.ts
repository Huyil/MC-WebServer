/**
 * Java DataInput/DataOutput 的 modified UTF-8。
 *
 * 与标准 UTF-8 的差异：
 *  - U+0000 编码为 0xC0 0x80（不是 0x00）；
 *  - 增补平面字符按 CESU-8 拆成两个 3 字节代理项。
 *
 * 为了「未修改的字符串字节不变」，读写两端都实现 modified UTF-8；
 * 否则含非 BMP 字符（emoji 命名牌等）的 NBT 会在 round-trip 时改变长度。
 */

/** 解码 modified UTF-8 为 JS 字符串（UTF-16 码元序列）。 */
export function decodeModifiedUtf8(buf: Uint8Array): string {
  let out = '';
  let i = 0;
  const n = buf.length;
  const units: number[] = [];
  while (i < n) {
    const b0 = buf[i++];
    if (b0 < 0x80) {
      units.push(b0);
      continue;
    }
    if (b0 >> 5 === 0b110 && i < n) {
      const b1 = buf[i++];
      if (b0 === 0xc0 && b1 === 0x80) {
        units.push(0); // NUL
      } else {
        units.push(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      }
      continue;
    }
    if (b0 >> 4 === 0b1110 && i + 1 < n) {
      const b1 = buf[i++];
      const b2 = buf[i++];
      units.push(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
      continue;
    }
    // 非法序列：按替换字符处理，尽量不丢结构
    units.push(0xfffd);
  }
  for (let k = 0; k < units.length; k += 4096) {
    out += String.fromCharCode(...units.slice(k, k + 4096));
  }
  return out;
}

/** 编码为 modified UTF-8。 */
export function encodeModifiedUtf8(str: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c === 0) {
      bytes.push(0xc0, 0x80);
    } else if (c < 0x80) {
      bytes.push(c);
    } else if (c < 0x800) {
      bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    } else {
      // 0x800..0xFFFF（含代理项，逐个码元编码 → CESU-8）
      bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  return Uint8Array.from(bytes);
}

/** modified UTF-8 编码后的字节长度（不分配中间数组）。 */
export function modifiedUtf8Length(str: string): number {
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c === 0) n += 2;
    else if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else n += 3;
  }
  return n;
}
