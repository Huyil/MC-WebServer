/**
 * NBT AST ⇄ JSON（供前端树编辑器使用）。
 *
 * 为什么不用「直接 JSON.stringify(Tag)」：
 *  - compound 用 Map → JSON.stringify 会变成 `{}`，顺序也丢；
 *  - long 是 bigint → JSON.stringify 直接抛错；
 *  - 数组是 TypedArray → 会变成普通对象。
 * 所以定义一套显式、可校验的紧凑表示 JTag。
 */
import { tag, type CompoundTag, type Tag, type TagType } from './tags.ts';

export type JTag =
  | { t: 'byte'; v: number }
  | { t: 'short'; v: number }
  | { t: 'int'; v: number }
  | { t: 'long'; v: string }
  | { t: 'float'; v: number | string }
  | { t: 'double'; v: number | string }
  | { t: 'string'; v: string }
  | { t: 'byteArray'; v: number[] }
  | { t: 'intArray'; v: number[] }
  | { t: 'longArray'; v: string[] }
  | { t: 'list'; e: TagType; v: JTag[] }
  | { t: 'compound'; v: [string, JTag][] };

export class JTagError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JTagError';
  }
}

export interface JTagLimits {
  maxDepth: number;
  maxNodes: number;
  maxArrayLength: number;
}

const DEFAULT_LIMITS: JTagLimits = { maxDepth: 64, maxNodes: 200_000, maxArrayLength: 1_000_000 };

export function tagToJ(t: Tag): JTag {
  switch (t.type) {
    case 'float':
    case 'double':
      // JSON 不能表示 NaN/Infinity（会变成 null），-0 也会丢符号；
      // 非有限值与负零一律用字符串标记，保证 HTTP 往返不损坏数据。
      return { t: t.type, v: safeFloat(t.value) };
    case 'byte':
    case 'short':
    case 'int':
      return { t: t.type, v: t.value };
    case 'long':
      return { t: 'long', v: t.value.toString() };
    case 'string':
      return { t: 'string', v: t.value };
    case 'byteArray':
      return { t: 'byteArray', v: Array.from(t.value, (n) => (n > 127 ? n - 256 : n)) };
    case 'intArray':
      return { t: 'intArray', v: Array.from(t.value) };
    case 'longArray':
      return { t: 'longArray', v: Array.from(t.value, (n) => n.toString()) };
    case 'list':
      return { t: 'list', e: t.elementType, v: t.value.map(tagToJ) };
    case 'compound':
      return { t: 'compound', v: [...t.value].map(([k, v]) => [k, tagToJ(v)]) };
    default:
      throw new JTagError(`无法转换的标签类型：${(t as Tag).type}`);
  }
}

export function jToTag(j: unknown, limits: Partial<JTagLimits> = {}): Tag {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  let nodes = 0;
  const walk = (node: unknown, depth: number): Tag => {
    if (++nodes > lim.maxNodes) throw new JTagError(`节点数超过上限 ${lim.maxNodes}`);
    if (depth > lim.maxDepth) throw new JTagError(`嵌套超过 ${lim.maxDepth} 层`);
    if (!node || typeof node !== 'object') throw new JTagError('节点必须是对象');
    const n = node as Record<string, unknown>;
    const t = n.t;
    switch (t) {
      case 'byte':
        return tag.byte(num(n, 'v', -128, 127));
      case 'short':
        return tag.short(num(n, 'v', -32768, 32767));
      case 'int':
        return tag.int(Math.trunc(num(n, 'v', -2147483648, 2147483647)));
      case 'long': {
        const s = String(n.v ?? '0');
        if (!/^-?\d+$/.test(s)) throw new JTagError(`long 值必须是十进制整数：${s}`);
        return { type: 'long', value: BigInt.asIntN(64, BigInt(s)) };
      }
      case 'float':
        return tag.float(floatValue(n.v, 'float'));
      case 'double':
        return tag.double(floatValue(n.v, 'double'));
      case 'string':
        return tag.string(String(n.v ?? ''));
      case 'byteArray': {
        const arr = arrOf(n.v, lim.maxArrayLength, 'byteArray');
        return tag.byteArray(Uint8Array.from(arr.map((x) => num2(x, 'byteArray') & 0xff)));
      }
      case 'intArray': {
        const arr = arrOf(n.v, lim.maxArrayLength, 'intArray');
        return tag.intArray(Int32Array.from(arr.map((x) => num2(x, 'intArray') | 0)));
      }
      case 'longArray': {
        const arr = arrOf(n.v, lim.maxArrayLength, 'longArray');
        return tag.longArray(
          arr.map((x) => {
            const s = String(x);
            if (!/^-?\d+$/.test(s)) throw new JTagError(`longArray 元素必须是整数：${s}`);
            return BigInt.asIntN(64, BigInt(s));
          }),
        );
      }
      case 'list': {
        const e = n.e as TagType;
        if (!Array.isArray(n.v)) throw new JTagError('list.v 必须是数组');
        if (n.v.length > lim.maxArrayLength) throw new JTagError(`list 过长（>${lim.maxArrayLength}）`);
        const values = n.v.map((x) => walk(x, depth + 1));
        if (values.length === 0) {
          return { type: 'list', elementType: e ?? 'end', value: [] };
        }
        const actual = values[0].type;
        for (const v of values) {
          if (v.type !== actual) throw new JTagError(`list 元素类型不一致：${actual} 与 ${v.type}`);
        }
        if (e && e !== actual) throw new JTagError(`list 声明元素类型 ${e}，实际 ${actual}`);
        return { type: 'list', elementType: actual, value: values };
      }
      case 'compound': {
        if (!Array.isArray(n.v)) throw new JTagError('compound.v 必须是 [键, 值] 数组');
        const m = new Map<string, Tag>();
        for (const pair of n.v) {
          if (!Array.isArray(pair) || pair.length !== 2) throw new JTagError('compound 子项必须是 [键, 值]');
          const key = String(pair[0]);
          if (m.has(key)) throw new JTagError(`compound 键重复：${key}`);
          m.set(key, walk(pair[1], depth + 1));
        }
        return { type: 'compound', value: m };
      }
      default:
        throw new JTagError(`未知标签类型：${String(t)}`);
    }
  };
  return walk(j, 0);
}

function safeFloat(v: number): number | string {
  if (Number.isNaN(v)) return 'NaN';
  if (v === Infinity) return 'Infinity';
  if (v === -Infinity) return '-Infinity';
  if (Object.is(v, -0)) return '-0.0';
  return v;
}

function floatValue(raw: unknown, type: string): number {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) throw new JTagError(`${type} 不能用 ${raw}，请用字符串 "NaN" / "Infinity"`);
    return raw;
  }
  const s = String(raw).trim();
  if (/^nan$/i.test(s)) return NaN;
  if (/^(\+infinity|infinity|inf)$/i.test(s)) return Infinity;
  if (/^(-infinity|-inf)$/i.test(s)) return -Infinity;
  if (s === '-0.0' || s === '-0') return -0;
  const n = Number(s);
  if (!Number.isFinite(n)) throw new JTagError(`${type} 取值非法：${s}`);
  return n;
}

function num(n: Record<string, unknown>, key: string, min: number, max: number): number {
  const v = Number(n[key]);
  if (!Number.isFinite(v)) throw new JTagError(`${n.t} 的值必须是有限数字`);
  const t = Math.trunc(v);
  if (t < min || t > max) throw new JTagError(`${n.t} 取值越界：${t}（允许 ${min}..${max}）`);
  return t;
}

function num2(v: unknown, ctx: string): number {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new JTagError(`${ctx} 元素必须是有限数字`);
  return Math.trunc(n);
}

function arrOf(v: unknown, max: number, ctx: string): unknown[] {
  if (!Array.isArray(v)) throw new JTagError(`${ctx} 必须是数组`);
  if (v.length > max) throw new JTagError(`${ctx} 过长（>${max}）`);
  return v;
}

export function jTagToCompound(j: JTag): CompoundTag {
  const t = jToTag(j);
  if (t.type !== 'compound') throw new JTagError('根必须是 compound');
  return t;
}

export { DEFAULT_LIMITS };
