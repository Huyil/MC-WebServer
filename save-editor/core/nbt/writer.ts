/**
 * 大端 NBT 写回器。
 *
 * 与 reader 对称：写入的标签类型完全由 AST 决定，
 * 因此 `byte 1` 不会变成 `int 1`，`List<Byte>` 也不会退化成 `List<Int>`。
 */
import { gzipCompress, zlibCompress } from '../zlib.ts';
import { copyBytes } from '../binary.ts';
import { TAG_ID, type Tag, type TagType } from './tags.ts';
import { encodeModifiedUtf8, modifiedUtf8Length } from './mutf8.ts';

const GROW_CHUNK = 64 * 1024;

export class NbtWriter {
  private buf: Uint8Array;
  private view: DataView;
  pos = 0;

  constructor(initialCapacity = 4096) {
    this.buf = new Uint8Array(Math.max(16, initialCapacity));
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(n: number) {
    if (this.pos + n <= this.buf.length) return;
    let cap = this.buf.length;
    while (cap < this.pos + n) cap += Math.max(GROW_CHUNK, cap >> 1);
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  private u1(v: number) {
    this.ensure(1);
    this.view.setUint8(this.pos, v & 0xff);
    this.pos += 1;
  }
  private i1(v: number) {
    this.ensure(1);
    this.view.setInt8(this.pos, v);
    this.pos += 1;
  }
  private i2(v: number) {
    this.ensure(2);
    this.view.setInt16(this.pos, v);
    this.pos += 2;
  }
  private i4(v: number) {
    this.ensure(4);
    this.view.setInt32(this.pos, v);
    this.pos += 4;
  }
  private i8(v: bigint) {
    this.ensure(8);
    this.view.setBigInt64(this.pos, v);
    this.pos += 8;
  }
  private f4(v: number) {
    this.ensure(4);
    this.view.setFloat32(this.pos, v);
    this.pos += 4;
  }
  private f8(v: number) {
    this.ensure(8);
    this.view.setFloat64(this.pos, v);
    this.pos += 8;
  }

  private str(s: string) {
    const bytes = encodeModifiedUtf8(s);
    if (bytes.length > 0xffff) throw new Error(`NBT 字符串过长（${bytes.length} > 65535）`);
    this.ensure(2 + bytes.length);
    this.view.setUint16(this.pos, bytes.length);
    this.pos += 2;
    this.buf.set(bytes, this.pos);
    this.pos += bytes.length;
  }

  writeRoot(name: string, root: Tag): void {
    if ((root.type as string) === 'end') throw new Error('根标签不能是 End');
    this.u1(TAG_ID[root.type]);
    this.str(name);
    this.writePayload(root);
  }

  writePayload(tag: Tag): void {
    switch (tag.type) {
      case 'byte':
        this.i1(tag.value);
        return;
      case 'short':
        this.i2(tag.value);
        return;
      case 'int':
        this.i4(tag.value);
        return;
      case 'long':
        this.i8(tag.value);
        return;
      case 'float':
        this.f4(tag.value);
        return;
      case 'double':
        this.f8(tag.value);
        return;
      case 'string':
        this.str(tag.value);
        return;
      case 'byteArray':
        this.i4(tag.value.length);
        this.ensure(tag.value.length);
        this.buf.set(tag.value, this.pos);
        this.pos += tag.value.length;
        return;
      case 'intArray': {
        this.i4(tag.value.length);
        this.ensure(tag.value.length * 4);
        for (let i = 0; i < tag.value.length; i++) this.view.setInt32(this.pos + i * 4, tag.value[i]);
        this.pos += tag.value.length * 4;
        return;
      }
      case 'longArray': {
        this.i4(tag.value.length);
        this.ensure(tag.value.length * 8);
        for (let i = 0; i < tag.value.length; i++) this.view.setBigInt64(this.pos + i * 8, tag.value[i]);
        this.pos += tag.value.length * 8;
        return;
      }
      case 'list': {
        const n = tag.value.length;
        if (n > 0 && tag.elementType === 'end') {
          throw new Error('非空 List 的 elementType 不能是 end');
        }
        this.u1(TAG_ID[tag.elementType]);
        this.i4(n);
        for (const item of tag.value) {
          if (n > 0 && item.type !== tag.elementType) {
            throw new Error(`List 元素类型不一致：声明 ${tag.elementType}，实际 ${item.type}`);
          }
          this.writePayload(item);
        }
        return;
      }
      case 'compound':
        for (const [key, value] of tag.value) {
          if ((value.type as string) === 'end') throw new Error(`compound 字段 ${key} 不能是 End`);
          this.u1(TAG_ID[value.type]);
          this.str(key);
          this.writePayload(value);
        }
        this.u1(0);
        return;
      default:
        throw new Error(`未知标签类型 ${(tag as Tag).type}`);
    }
  }

  /** 已写入的字节（视图共享底层 buffer，调用方需自持）。 */
  bytes(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

/** 序列化为未压缩 NBT 字节。 */
export function serializeNbt(name: string, root: Tag): Uint8Array {
  const w = new NbtWriter(estimateCapacity(root));
  w.writeRoot(name, root);
  return w.bytes();
}

function estimateCapacity(root: Tag): number {
  // 粗略估计，避免频繁扩容；chunk 常见 20~200KB
  const probe = (t: Tag, depth: number): number => {
    switch (t.type) {
      case 'compound': {
        let n = 1;
        for (const [k, v] of t.value) n += 1 + modifiedUtf8Length(k) + probe(v, depth + 1);
        return n;
      }
      case 'list': {
        let n = 5;
        for (const v of t.value) n += probe(v, depth + 1);
        return n;
      }
      case 'byteArray':
        return 4 + t.value.length;
      case 'intArray':
        return 4 + t.value.length * 4;
      case 'longArray':
        return 4 + t.value.length * 8;
      case 'string':
        return 2 + modifiedUtf8Length(t.value);
      case 'long':
      case 'double':
        return 8;
      case 'int':
      case 'float':
        return 4;
      case 'short':
        return 2;
      default:
        return 1;
    }
  };
  return Math.min(64 * 1024 * 1024, Math.max(4096, probe(root, 0)));
}

export type CompressionScheme = 1 | 2 | 3;

/** 压缩（scheme 1=gzip / 2=zlib / 3=raw），用于写回 region 前。 */
export function compressNbt(buf: Uint8Array, scheme: CompressionScheme, level = 6): Uint8Array {
  switch (scheme) {
    case 1:
      return gzipCompress(buf, level as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9);
    case 2:
      return zlibCompress(buf, level as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9);
    case 3:
      return copyBytes(buf);
    default:
      throw new Error(`不支持的压缩 scheme ${scheme}`);
  }
}

export function serializeCompressed(name: string, root: Tag, scheme: CompressionScheme = 2, level = 6): Uint8Array {
  return compressNbt(serializeNbt(name, root), scheme, level);
}

export const SCHEME_NAME: Record<number, string> = {
  1: 'gzip',
  2: 'zlib',
  3: 'raw',
  4: 'lz4',
  127: 'external',
  255: 'external',
};

export type { TagType };
