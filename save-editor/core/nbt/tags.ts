/**
 * 类型保真 NBT AST。
 *
 * 关键约束（见 PLAN §4.1）：绝不把 NBT 降级成普通 JS 对象再写回。
 * byte/short/int/long/float/double 各自保留类型，数组保留具体宽度，
 * List 保留元素类型，Compound 用 Map 保留插入顺序。
 */

export type TagType =
  | 'end'
  | 'byte'
  | 'short'
  | 'int'
  | 'long'
  | 'float'
  | 'double'
  | 'byteArray'
  | 'string'
  | 'list'
  | 'compound'
  | 'intArray'
  | 'longArray';

export const TAG_ID: Record<TagType, number> = {
  end: 0,
  byte: 1,
  short: 2,
  int: 3,
  long: 4,
  float: 5,
  double: 6,
  byteArray: 7,
  string: 8,
  list: 9,
  compound: 10,
  intArray: 11,
  longArray: 12,
};

export const ID_TAG: TagType[] = [
  'end',
  'byte',
  'short',
  'int',
  'long',
  'float',
  'double',
  'byteArray',
  'string',
  'list',
  'compound',
  'intArray',
  'longArray',
];

export type ByteTag = { type: 'byte'; value: number };
export type ShortTag = { type: 'short'; value: number };
export type IntTag = { type: 'int'; value: number };
export type LongTag = { type: 'long'; value: bigint };
export type FloatTag = { type: 'float'; value: number };
export type DoubleTag = { type: 'double'; value: number };
export type ByteArrayTag = { type: 'byteArray'; value: Uint8Array };
export type StringTag = { type: 'string'; value: string };
export type IntArrayTag = { type: 'intArray'; value: Int32Array };
export type LongArrayTag = { type: 'longArray'; value: BigInt64Array };

export type ListTag = { type: 'list'; elementType: TagType; value: Tag[] };
export type CompoundTag = { type: 'compound'; value: Map<string, Tag> };

export type Tag =
  | ByteTag
  | ShortTag
  | IntTag
  | LongTag
  | FloatTag
  | DoubleTag
  | ByteArrayTag
  | StringTag
  | ListTag
  | CompoundTag
  | IntArrayTag
  | LongArrayTag;

export type NumericTag = ByteTag | ShortTag | IntTag | LongTag | FloatTag | DoubleTag;
export type Compound = CompoundTag;

// ---------------------------------------------------------------- 构造器

export const tag = {
  byte(value: number): ByteTag {
    return { type: 'byte', value: clampByte(value) };
  },
  short(value: number): ShortTag {
    return { type: 'short', value: clampShort(value) };
  },
  int(value: number): IntTag {
    return { type: 'int', value: value | 0 };
  },
  long(value: bigint | number): LongTag {
    return { type: 'long', value: typeof value === 'bigint' ? BigInt.asIntN(64, value) : BigInt.asIntN(64, BigInt(Math.trunc(value))) };
  },
  float(value: number): FloatTag {
    return { type: 'float', value };
  },
  double(value: number): DoubleTag {
    return { type: 'double', value };
  },
  byteArray(value: Uint8Array | number[]): ByteArrayTag {
    return { type: 'byteArray', value: value instanceof Uint8Array ? value : new Uint8Array(value) };
  },
  string(value: string): StringTag {
    return { type: 'string', value };
  },
  intArray(value: Int32Array | number[]): IntArrayTag {
    return { type: 'intArray', value: value instanceof Int32Array ? value : new Int32Array(value) };
  },
  longArray(value: BigInt64Array | bigint[] | number[]): LongArrayTag {
    if (value instanceof BigInt64Array) return { type: 'longArray', value };
    return { type: 'longArray', value: BigInt64Array.from(value.map((v) => BigInt.asIntN(64, BigInt(v)))) };
  },
  list(elementType: TagType, value: Tag[]): ListTag {
    return { type: 'list', elementType, value };
  },
  /** 由任意记录构造 compound（保持传入顺序）。 */
  compound(value?: Record<string, Tag> | Iterable<[string, Tag]>): CompoundTag {
    if (!value) return { type: 'compound', value: new Map() };
    if (Symbol.iterator in (value as object) && !Array.isArray(value)) {
      return { type: 'compound', value: new Map(value as Iterable<[string, Tag]>) };
    }
    return { type: 'compound', value: new Map(Object.entries(value as Record<string, Tag>)) };
  },
  /** 由子 tag 推断元素类型的便捷 list 构造器。 */
  listOf(value: Tag[]): ListTag {
    return { type: 'list', elementType: value.length ? value[0].type : 'end', value };
  },
};

function clampByte(v: number): number {
  const n = Math.trunc(v) & 0xff;
  return n > 127 ? n - 256 : n;
}
function clampShort(v: number): number {
  const n = Math.trunc(v) & 0xffff;
  return n > 32767 ? n - 65536 : n;
}
/** 与 tag.byte 相同，但用于序列化时把 >127 的输入按有符号截断。 */
export function toSignedByte(v: number): number {
  return clampByte(v);
}
export function toSignedShort(v: number): number {
  return clampShort(v);
}

// ---------------------------------------------------------------- 访问器

export function isCompound(t: Tag | undefined): t is CompoundTag {
  return !!t && t.type === 'compound';
}

export function get(t: CompoundTag | undefined, key: string): Tag | undefined {
  return t?.value.get(key);
}

export function getCompound(t: CompoundTag | undefined, key: string): CompoundTag | undefined {
  const v = get(t, key);
  return isCompound(v) ? v : undefined;
}

export function getList(t: CompoundTag | undefined, key: string): ListTag | undefined {
  const v = get(t, key);
  return v && v.type === 'list' ? v : undefined;
}

export function getString(t: CompoundTag | undefined, key: string, fallback = ''): string {
  const v = get(t, key);
  return v && v.type === 'string' ? v.value : fallback;
}

export function getNumber(t: CompoundTag | undefined, key: string, fallback = 0): number {
  const v = get(t, key);
  return numericValue(v, fallback);
}

export function numericValue(v: Tag | undefined, fallback = 0): number {
  if (!v) return fallback;
  switch (v.type) {
    case 'byte':
    case 'short':
    case 'int':
    case 'float':
    case 'double':
      return v.value;
    case 'long':
      return Number(v.value);
    default:
      return fallback;
  }
}

export function getStringList(t: CompoundTag | undefined, key: string): string[] {
  const l = getList(t, key);
  if (!l) return [];
  return l.value.flatMap((x) => (x.type === 'string' ? [x.value] : []));
}

// ---------------------------------------------------------------- 深拷贝 / 比较

export function cloneTag<T extends Tag>(t: T): T {
  switch (t.type) {
    case 'byteArray':
      return { type: 'byteArray', value: new Uint8Array(t.value) } as T;
    case 'intArray':
      return { type: 'intArray', value: new Int32Array(t.value) } as T;
    case 'longArray':
      return { type: 'longArray', value: new BigInt64Array(t.value) } as T;
    case 'list':
      return { type: 'list', elementType: t.elementType, value: t.value.map((x) => cloneTag(x)) } as T;
    case 'compound': {
      const m = new Map<string, Tag>();
      for (const [k, v] of t.value) m.set(k, cloneTag(v));
      return { type: 'compound', value: m } as T;
    }
    default:
      return { ...t } as T;
  }
}

export function tagEqual(a: Tag | undefined, b: Tag | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.type !== b.type) return false;
  switch (a.type) {
    case 'list': {
      const bb = b as ListTag;
      if (a.elementType !== bb.elementType) return false;
      if (a.value.length !== bb.value.length) return false;
      for (let i = 0; i < a.value.length; i++) if (!tagEqual(a.value[i], bb.value[i])) return false;
      return true;
    }
    case 'compound': {
      const bb = b as CompoundTag;
      if (a.value.size !== bb.value.size) return false;
      const ai = a.value.entries();
      const bi = bb.value.entries();
      // Map 顺序也必须一致：序列化按顺序输出，顺序变了字节就变了。
      for (;;) {
        const x = ai.next();
        const y = bi.next();
        if (x.done || y.done) return x.done === y.done;
        if (x.value[0] !== y.value[0]) return false;
        if (!tagEqual(x.value[1], y.value[1])) return false;
      }
    }
    case 'byteArray': {
      const bb = b as ByteArrayTag;
      if (a.value.length !== bb.value.length) return false;
      for (let i = 0; i < a.value.length; i++) if (a.value[i] !== bb.value[i]) return false;
      return true;
    }
    case 'intArray': {
      const bb = b as IntArrayTag;
      if (a.value.length !== bb.value.length) return false;
      for (let i = 0; i < a.value.length; i++) if (a.value[i] !== bb.value[i]) return false;
      return true;
    }
    case 'longArray': {
      const bb = b as LongArrayTag;
      if (a.value.length !== bb.value.length) return false;
      for (let i = 0; i < a.value.length; i++) if (a.value[i] !== bb.value[i]) return false;
      return true;
    }
    default: {
      const av = (a as { value: unknown }).value;
      const bv = (b as { value: unknown }).value;
      // NaN 必须与 NaN 相等（bit 级语义），否则 float/double 的 NaN 永远判定为「已修改」
      if (typeof av === 'number' && typeof bv === 'number') return Object.is(av, bv);
      return av === bv;
    }
  }
}

/** 结构摘要：用于 dry-run 与调试，不参与序列化。 */
export function tagDigest(t: Tag): string {
  switch (t.type) {
    case 'compound': {
      const parts: string[] = [];
      for (const [k, v] of t.value) parts.push(`${k}:${tagDigest(v)}`);
      return `{${parts.join(',')}}`;
    }
    case 'list':
      return `[${t.elementType};${t.value.map(tagDigest).join(',')}]`;
    case 'byteArray':
      return `B[${t.value.length}]`;
    case 'intArray':
      return `I[${t.value.length}]`;
    case 'longArray':
      return `L[${t.value.length}]`;
    case 'long':
      return `${t.value}L`;
    case 'string':
      return JSON.stringify(t.value);
    default:
      return `${t.value}${t.type[0]}`;
  }
}

/** 大致统计 NBT 反序列化后的体积（用于大 NBT 保护）。 */
export function estimateSize(t: Tag): number {
  switch (t.type) {
    case 'compound': {
      let n = 8;
      for (const [k, v] of t.value) n += k.length * 2 + 3 + estimateSize(v);
      return n;
    }
    case 'list':
      return 5 + t.value.reduce((n, v) => n + estimateSize(v), 0);
    case 'byteArray':
      return 4 + t.value.length;
    case 'intArray':
      return 4 + t.value.length * 4;
    case 'longArray':
      return 4 + t.value.length * 8;
    case 'string':
      return 2 + t.value.length;
    case 'long':
    case 'double':
      return 8;
    case 'float':
    case 'int':
      return 4;
    case 'short':
      return 2;
    default:
      return 1;
  }
}
