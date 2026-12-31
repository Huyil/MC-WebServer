/**
 * 大端 NBT 读取器（Java Edition）。
 *
 * 输入是**已解压**的字节流；解压由调用方（region / level.dat / zip）负责，
 * 以便把「压缩格式」与「NBT 结构」两类问题分开报错。
 */
import { ID_TAG, TAG_ID, type Tag, type TagType, type CompoundTag } from './tags.ts';
import { decodeModifiedUtf8 } from './mutf8.ts';

export interface ParseLimits {
  /** 最大嵌套深度（防恶意/损坏数据打爆栈）。 */
  maxDepth: number;
  /** 单个字符串最大字节数。 */
  maxStringLength: number;
  /** 单个 list/array 最大元素数。 */
  maxArrayLength: number;
  /** 解析结果最大估算字节数（可选）。 */
  maxTotalSize?: number;
}

export const DEFAULT_LIMITS: ParseLimits = {
  maxDepth: 512,
  maxStringLength: 8 * 1024 * 1024,
  maxArrayLength: 64 * 1024 * 1024,
};

export class NbtError extends Error {
  pos: number;
  path: string[];
  constructor(message: string, pos: number, path: string[] = []) {
    super(`${message} @${pos}${path.length ? ` (${path.join('.')})` : ''}`);
    this.name = 'NbtError';
    this.pos = pos;
    this.path = path;
  }
}

export class NbtReader {
  private buf: Uint8Array;
  private view: DataView;
  pos = 0;
  private limits: ParseLimits;
  private path: string[] = [];

  constructor(buf: Uint8Array, limits: Partial<ParseLimits> = {}) {
    this.buf = buf;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  /** 剩余的未读字节数。 */
  get remaining(): number {
    return this.buf.length - this.pos;
  }

  private need(n: number) {
    if (this.pos + n > this.buf.length) {
      throw new NbtError(`数据截断：需要 ${n} 字节，仅剩 ${this.buf.length - this.pos}`, this.pos, this.path);
    }
  }

  u1(): number {
    this.need(1);
    return this.view.getUint8(this.pos++);
  }
  i1(): number {
    this.need(1);
    return this.view.getInt8(this.pos++);
  }
  u2(): number {
    this.need(2);
    const v = this.view.getUint16(this.pos);
    this.pos += 2;
    return v;
  }
  i2(): number {
    this.need(2);
    const v = this.view.getInt16(this.pos);
    this.pos += 2;
    return v;
  }
  i4(): number {
    this.need(4);
    const v = this.view.getInt32(this.pos);
    this.pos += 4;
    return v;
  }
  i8(): bigint {
    this.need(8);
    const v = this.view.getBigInt64(this.pos);
    this.pos += 8;
    return v;
  }
  f4(): number {
    this.need(4);
    const v = this.view.getFloat32(this.pos);
    this.pos += 4;
    return v;
  }
  f8(): number {
    this.need(8);
    const v = this.view.getFloat64(this.pos);
    this.pos += 8;
    return v;
  }

  str(): string {
    const len = this.u2();
    if (len > this.limits.maxStringLength) {
      throw new NbtError(`字符串过长（${len} 字节）`, this.pos - 2, this.path);
    }
    this.need(len);
    const s = decodeModifiedUtf8(this.buf.subarray(this.pos, this.pos + len));
    this.pos += len;
    return s;
  }

  private typeName(t: TagType): string {
    return this.path.length ? `${this.path[this.path.length - 1]}` : 'root';
  }

  /** 读根：`[type][name][payload]`。 */
  readRoot(): { name: string; root: Tag } {
    const typeId = this.u1();
    const type = ID_TAG[typeId];
    if (!type || type === 'end') throw new NbtError(`非法根标签类型 ${typeId}`, 0);
    const name = this.str();
    this.path.push(name || 'root');
    try {
      const root = this.readPayload(type, 0);
      return { name, root };
    } finally {
      this.path.pop();
    }
  }

  readPayload(type: TagType, depth: number): Tag {
    if (depth > this.limits.maxDepth) {
      throw new NbtError(`嵌套过深（>${this.limits.maxDepth}）`, this.pos, this.path);
    }
    switch (type) {
      case 'byte':
        return { type: 'byte', value: this.i1() };
      case 'short':
        return { type: 'short', value: this.i2() };
      case 'int':
        return { type: 'int', value: this.i4() };
      case 'long':
        return { type: 'long', value: this.i8() };
      case 'float':
        return { type: 'float', value: this.f4() };
      case 'double':
        return { type: 'double', value: this.f8() };
      case 'string':
        return { type: 'string', value: this.str() };
      case 'byteArray': {
        const n = this.i4();
        this.checkArrayLength(n, 1);
        this.need(n);
        const arr = new Uint8Array(n);
        arr.set(this.buf.subarray(this.pos, this.pos + n));
        this.pos += n;
        return { type: 'byteArray', value: arr };
      }
      case 'intArray': {
        const n = this.i4();
        this.checkArrayLength(n, 4);
        this.need(n * 4);
        const arr = new Int32Array(n);
        for (let i = 0; i < n; i++) arr[i] = this.view.getInt32(this.pos + i * 4);
        this.pos += n * 4;
        return { type: 'intArray', value: arr };
      }
      case 'longArray': {
        const n = this.i4();
        this.checkArrayLength(n, 8);
        this.need(n * 8);
        const arr = new BigInt64Array(n);
        for (let i = 0; i < n; i++) arr[i] = this.view.getBigInt64(this.pos + i * 8);
        this.pos += n * 8;
        return { type: 'longArray', value: arr };
      }
      case 'list': {
        const elemId = this.u1();
        const elementType = ID_TAG[elemId];
        if (!elementType) throw new NbtError(`非法 List 元素类型 ${elemId}`, this.pos - 1, this.path);
        const n = this.i4();
        this.checkArrayLength(n, 1);
        if (n === 0) return { type: 'list', elementType, value: [] };
        if (elementType === 'end') throw new NbtError('非空 List 的元素类型不能是 End', this.pos, this.path);
        if (elementType === 'compound') {
          // 常见热路径：先按固定步长快速解析
          const out: Tag[] = new Array(n);
          for (let i = 0; i < n; i++) {
            this.path.push(`[${i}]`);
            out[i] = this.readCompound(depth + 1);
            this.path.pop();
          }
          return { type: 'list', elementType, value: out };
        }
        const out: Tag[] = new Array(n);
        for (let i = 0; i < n; i++) out[i] = this.readPayload(elementType, depth + 1);
        return { type: 'list', elementType, value: out };
      }
      case 'compound':
        return this.readCompound(depth);
      case 'end':
        throw new NbtError('意外的 End 标签', this.pos, this.path);
      default:
        throw new NbtError(`未知 NBT 类型 ${type as string}`, this.pos, this.path);
    }
  }

  private readCompound(depth: number): CompoundTag {
    const map = new Map<string, Tag>();
    for (;;) {
      const typeId = this.u1();
      if (typeId === TAG_ID.end) return { type: 'compound', value: map };
      const type = ID_TAG[typeId];
      if (!type) throw new NbtError(`非法标签类型 ${typeId}`, this.pos - 1, this.path);
      const name = this.str();
      this.path.push(name);
      try {
        map.set(name, this.readPayload(type, depth + 1));
      } finally {
        this.path.pop();
      }
    }
  }

  private checkArrayLength(n: number, elemSize: number) {
    if (n < 0) throw new NbtError(`数组长度为负（${n}）`, this.pos, this.path);
    if (n > this.limits.maxArrayLength) {
      throw new NbtError(`数组过长（${n} > ${this.limits.maxArrayLength}）`, this.pos, this.path);
    }
    if (elemSize > 0 && n * elemSize > this.remaining) {
      throw new NbtError(`数组声明 ${n} 个元素，但仅剩 ${this.remaining} 字节`, this.pos, this.path);
    }
  }
}

/** 解析根 compound。 */
export function parseNbt(buf: Uint8Array, limits?: Partial<ParseLimits>): { name: string; root: Tag } {
  return new NbtReader(buf, limits).readRoot();
}

/** 解析并断言根是 compound（chunk / level.dat / block entity 都是）。 */
export function parseNbtCompound(buf: Uint8Array, limits?: Partial<ParseLimits>): { name: string; root: CompoundTag } {
  const { name, root } = parseNbt(buf, limits);
  if (root.type !== 'compound') throw new NbtError(`根不是 compound，而是 ${root.type}`, 0);
  return { name, root };
}
