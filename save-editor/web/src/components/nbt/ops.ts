/**
 * NBT 树的前端操作（纯函数，便于测试）。
 *
 * 数据结构与服务端 `server/nbt/json.ts` 的 JTag 完全一致：
 * compound 用 [键, 值] 数组保序，long 用十进制字符串防精度丢失。
 */
import type { JTag, JTagType } from './jtag';

export const SCALAR_TYPES: JTagType[] = ['byte', 'short', 'int', 'long', 'float', 'double', 'string'];
export const ALL_TYPES: JTagType[] = [
  'byte',
  'short',
  'int',
  'long',
  'float',
  'double',
  'string',
  'byteArray',
  'intArray',
  'longArray',
  'list',
  'compound',
];

const NUMERIC_LIMITS: Partial<Record<JTagType, [number, number]>> = {
  byte: [-128, 127],
  short: [-32768, 32767],
  int: [-2147483648, 2147483647],
};

export const TYPE_LABEL: Record<JTagType, string> = {
  byte: 'Byte',
  short: 'Short',
  int: 'Int',
  long: 'Long',
  float: 'Float',
  double: 'Double',
  string: 'String',
  byteArray: 'ByteArray',
  intArray: 'IntArray',
  longArray: 'LongArray',
  list: 'List',
  compound: 'Compound',
};

export const TYPE_COLOR: Record<JTagType, string> = {
  byte: '#f0b429',
  short: '#e8985a',
  int: '#6fa8ff',
  long: '#b48cf2',
  float: '#5fd39a',
  double: '#3fc0a0',
  string: '#e6e6a8',
  byteArray: '#8aa4c8',
  intArray: '#8aa4c8',
  longArray: '#a48ac8',
  list: '#c084fc',
  compound: '#9bb7ff',
};

export function defaultTag(type: JTagType, elementType?: JTagType): JTag {
  switch (type) {
    case 'byte':
      return { t: 'byte', v: 0 };
    case 'short':
      return { t: 'short', v: 0 };
    case 'int':
      return { t: 'int', v: 0 };
    case 'long':
      return { t: 'long', v: '0' };
    case 'float':
      return { t: 'float', v: 0 };
    case 'double':
      return { t: 'double', v: 0 };
    case 'string':
      return { t: 'string', v: '' };
    case 'byteArray':
      return { t: 'byteArray', v: [] };
    case 'intArray':
      return { t: 'intArray', v: [] };
    case 'longArray':
      return { t: 'longArray', v: [] };
    case 'list':
      return { t: 'list', e: elementType ?? 'int', v: [] };
    case 'compound':
      return { t: 'compound', v: [] };
  }
}

export function isContainer(t: JTag): boolean {
  return t.t === 'compound' || t.t === 'list';
}

export function childCount(t: JTag): number {
  if (t.t === 'compound' || t.t === 'list') return t.v.length;
  if (t.t === 'byteArray' || t.t === 'intArray' || t.t === 'longArray') return t.v.length;
  if (t.t === 'string') return t.v.length;
  return 0;
}

/** 取子节点（compound 用键名，list 用下标）。 */
export function getChild(parent: JTag, key: string | number): JTag | undefined {
  if (parent.t === 'compound') {
    const pair = parent.v.find(([k]) => k === String(key));
    return pair?.[1];
  }
  if (parent.t === 'list') {
    return parent.v[Number(key)];
  }
  return undefined;
}

export function setChild(parent: JTag, key: string | number, next: JTag): JTag {
  if (parent.t === 'compound') {
    const k = String(key);
    let found = false;
    const v = parent.v.map(([key2, val]) => {
      if (key2 === k) {
        found = true;
        return [k, next] as [string, JTag];
      }
      return [key2, val] as [string, JTag];
    });
    if (!found) v.push([k, next]);
    return { t: 'compound', v };
  }
  if (parent.t === 'list') {
    const v = parent.v.slice();
    v[Number(key)] = next;
    return { t: 'list', e: parent.e, v };
  }
  return parent;
}

export function deleteChild(parent: JTag, key: string | number): JTag {
  if (parent.t === 'compound') {
    return { t: 'compound', v: parent.v.filter(([k]) => k !== String(key)) };
  }
  if (parent.t === 'list') {
    const v = parent.v.slice();
    v.splice(Number(key), 1);
    return { t: 'list', e: parent.e, v };
  }
  return parent;
}

export function addChild(parent: JTag, key: string, value: JTag): JTag {
  if (parent.t === 'compound') {
    const exists = parent.v.some(([k]) => k === key);
    if (exists) return setChild(parent, key, value);
    return { t: 'compound', v: [...parent.v, [key, value]] };
  }
  if (parent.t === 'list') {
    return { t: 'list', e: parent.e, v: [...parent.v, value] };
  }
  return parent;
}

export function renameKey(parent: JTag, oldKey: string, newKey: string): JTag {
  if (parent.t !== 'compound') return parent;
  if (!newKey || newKey === oldKey) return parent;
  if (parent.v.some(([k]) => k === newKey)) return parent;
  return { t: 'compound', v: parent.v.map(([k, v]) => (k === oldKey ? ([newKey, v] as [string, JTag]) : ([k, v] as [string, JTag]))) };
}

/** 按路径（键 / 下标序列）替换节点。 */
export function updateAt(root: JTag, path: (string | number)[], fn: (node: JTag) => JTag): JTag {
  if (path.length === 0) return fn(root);
  const [head, ...rest] = path;
  const child = getChild(root, head);
  if (!child) return root;
  return setChild(root, head, updateAt(child, rest, fn));
}

export function getAt(root: JTag, path: (string | number)[]): JTag | undefined {
  let node: JTag | undefined = root;
  for (const seg of path) {
    if (!node) return undefined;
    node = getChild(node, seg);
  }
  return node;
}

/** 类型转换；不支持的组合返回 null（UI 给出提示，不静默丢数据）。 */
export function convertTag(tag: JTag, target: JTagType): JTag | null {
  if (tag.t === target) return tag;
  const from = tag.t;

  const numericValue = (): bigint | number | null => {
    switch (from) {
      case 'byte':
      case 'short':
      case 'int':
        return tag.v as number;
      case 'float':
      case 'double':
        return typeof tag.v === 'number' ? tag.v : Number(tag.v);
      case 'long':
        return BigInt(tag.v as string);
      case 'string': {
        const s = (tag.v as string).trim();
        if (/^-?\d+$/.test(s)) return BigInt(s);
        if (/^(nan|infinity|-infinity)$/i.test(s)) return Number(s);
        return null;
      }
      default:
        return null;
    }
  };

  // 标量 → 标量
  if (SCALAR_TYPES.includes(target)) {
    const nv = numericValue();
    if (target === 'string') {
      if (nv === null) return null;
      return { t: 'string', v: String(nv) };
    }
    if (nv === null) return null;
    if (target === 'long') return { t: 'long', v: BigInt.asIntN(64, BigInt(nv)).toString() };
    if (target === 'float' || target === 'double') {
      const n = Number(nv);
      return { t: target, v: Number.isFinite(n) && !Object.is(n, -0) ? n : String(Object.is(n, -0) ? '-0.0' : n) } as JTag;
    }
    if (!Number.isFinite(Number(nv))) return null;
    const [min, max] = NUMERIC_LIMITS[target] ?? [-Infinity, Infinity];
    const clamped = Math.max(min, Math.min(max, Number(nv)));
    return { t: target, v: Math.trunc(clamped) } as JTag;
  }

  // 数组 → list
  if (target === 'list' && (from === 'byteArray' || from === 'intArray' || from === 'longArray')) {
    const et: JTagType = from === 'byteArray' ? 'byte' : from === 'intArray' ? 'int' : 'long';
    const values: JTag[] =
      from === 'longArray'
        ? (tag.v as string[]).map((v) => ({ t: 'long', v }) as JTag)
        : (tag.v as number[]).map((v) => ({ t: et, v } as JTag));
    return { t: 'list', e: et, v: values };
  }

  // list → 数组
  if ((target === 'byteArray' || target === 'intArray' || target === 'longArray') && from === 'list') {
    const et = target === 'byteArray' ? 'byte' : target === 'intArray' ? 'int' : 'long';
    const converted = tag.v.map((child) => convertTag(child, et));
    if (converted.some((c) => c === null)) return null;
    const values = converted.map((c) => (c!.t === 'long' ? (c as { t: 'long'; v: string }).v : Number((c as { v: number }).v)));
    return { t: target, v: values } as JTag;
  }

  // list 元素类型转换
  if (from === 'list' && target === 'list') return tag;

  return null;
}

/** list 元素类型切换（逐元素转换）。 */
export function convertListElement(tag: JTag, elementType: JTagType): JTag | null {
  if (tag.t !== 'list') return null;
  if (tag.v.length === 0) return { t: 'list', e: elementType, v: [] };
  if (elementType === 'compound' || elementType === 'list') return null;
  const converted = tag.v.map((c) => convertTag(c, elementType));
  if (converted.some((c) => c === null)) return null;
  return { t: 'list', e: elementType, v: converted as JTag[] };
}

export function parseArrayInput(type: JTagType, text: string): { value: number[] | string[]; error?: string } {
  const trimmed = text.trim();
  if (!trimmed) return { value: [] };
  const parts = trimmed.split(/[,\s]+/).filter(Boolean);
  if (type === 'longArray') {
    const out: string[] = [];
    for (const p of parts) {
      if (!/^-?\d+$/.test(p)) return { value: [], error: `不是整数：${p}` };
      try {
        out.push(BigInt.asIntN(64, BigInt(p)).toString());
      } catch {
        return { value: [], error: `超出 long 范围：${p}` };
      }
    }
    return { value: out };
  }
  const out: number[] = [];
  for (const p of parts) {
    if (!/^-?\d+$/.test(p)) return { value: [], error: `不是整数：${p}` };
    let n = Number(p);
    if (type === 'byteArray') {
      if (n < -128 || n > 127) return { value: [], error: `Byte 越界：${p}` };
    } else if (type === 'intArray') {
      if (n < -2147483648 || n > 2147483647) return { value: [], error: `Int 越界：${p}` };
    }
    out.push(n);
  }
  return { value: out };
}

export function formatArray(tag: JTag, max = 256): string {
  if (tag.t === 'byteArray' || tag.t === 'intArray') {
    const v = tag.v.slice(0, max);
    return v.join(', ') + (tag.v.length > max ? `, …(+${tag.v.length - max})` : '');
  }
  if (tag.t === 'longArray') {
    const v = tag.v.slice(0, max);
    return v.join(', ') + (tag.v.length > max ? `, …(+${tag.v.length - max})` : '');
  }
  return '';
}

/** 标量值的编辑文本。 */
export function formatScalar(tag: JTag): string {
  switch (tag.t) {
    case 'byte':
    case 'short':
    case 'int':
      return String(tag.v);
    case 'long':
      return tag.v;
    case 'float':
    case 'double':
      return String(tag.v);
    case 'string':
      return tag.v;
    default:
      return '';
  }
}

export function parseScalar(type: JTagType, text: string): { tag: JTag; error?: string } {
  const t = text.trim();
  switch (type) {
    case 'byte':
    case 'short':
    case 'int': {
      if (!/^-?\d+$/.test(t)) return { tag: defaultTag(type), error: '需要整数' };
      let n = Number(t);
      const [min, max] = NUMERIC_LIMITS[type]!;
      if (n < min || n > max) {
        n = Math.max(min, Math.min(max, n));
        return { tag: { t: type, v: n } as JTag, error: `已截断到 ${n}` };
      }
      return { tag: { t: type, v: n } as JTag };
    }
    case 'long': {
      if (!/^-?\d+$/.test(t)) return { tag: defaultTag('long'), error: '需要整数（十进制）' };
      try {
        return { tag: { t: 'long', v: BigInt.asIntN(64, BigInt(t)).toString() } };
      } catch {
        return { tag: defaultTag('long'), error: '超出 long 范围' };
      }
    }
    case 'float':
    case 'double': {
      // 非有限值与负零用字符串传递：JSON 会把 NaN/Infinity 变成 null、把 -0 变成 0
      if (/^nan$/i.test(t)) return { tag: { t: type, v: 'NaN' } as JTag };
      if (/^(inf|infinity|\+infinity)$/i.test(t)) return { tag: { t: type, v: 'Infinity' } as JTag };
      if (/^(-inf|-infinity)$/i.test(t)) return { tag: { t: type, v: '-Infinity' } as JTag };
      if (/^-0(\.0*)?$/.test(t)) return { tag: { t: type, v: '-0.0' } as JTag };
      const n = Number(t);
      if (!Number.isFinite(n)) return { tag: defaultTag(type), error: '需要数字（或 NaN / Infinity / -Infinity）' };
      return { tag: { t: type, v: n } as JTag };
    }
    case 'string':
      return { tag: { t: 'string', v: text } };
    default:
      return { tag: defaultTag(type), error: '不是标量类型' };
  }
}

/** 节点数（UI 展示规模、限制递归）。 */
export function countNodes(tag: JTag): number {
  if (tag.t === 'compound') return 1 + tag.v.reduce((n, [, v]) => n + countNodes(v), 0);
  if (tag.t === 'list') return 1 + tag.v.reduce((n, v) => n + countNodes(v), 0);
  return 1;
}

// ---------------------------------------------------------------- SNBT（客户端）

const SAFE_UNQUOTED = /^[0-9A-Za-z_\-.+]+$/;

function quote(s: string): string {
  if (s.length > 0 && SAFE_UNQUOTED.test(s)) return s;
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`;
}

/** 把 JTag 序列化成 SNBT（紧凑），用于复制子树/粘贴到别处。 */
export function toSnbtJ(tag: JTag, depth = 0): string {
  const pad = (n: number) => '  '.repeat(n);
  switch (tag.t) {
    case 'byte':
      return `${tag.v}b`;
    case 'short':
      return `${tag.v}s`;
    case 'int':
      return String(tag.v);
    case 'long':
      return `${tag.v}L`;
    case 'float':
      return `${tag.v}f`;
    case 'double':
      return `${tag.v}d`;
    case 'string':
      return quote(tag.v);
    case 'byteArray':
      return `[B;${tag.v.map((n) => `${n}b`).join(',')}]`;
    case 'intArray':
      return `[I;${tag.v.join(',')}]`;
    case 'longArray':
      return `[L;${tag.v.map((n) => `${n}L`).join(',')}]`;
    case 'list': {
      if (tag.v.length === 0) return '[]';
      const oneLine = `[${tag.v.map((v) => toSnbtJ(v, depth + 1)).join(',')}]`;
      if (oneLine.length <= 160) return oneLine;
      return `[\n${tag.v.map((v) => `${pad(depth + 1)}${toSnbtJ(v, depth + 1)}`).join(',\n')}\n${pad(depth)}]`;
    }
    case 'compound': {
      if (tag.v.length === 0) return '{}';
      const oneLine = `{${tag.v.map(([k, v]) => `${quote(k)}:${toSnbtJ(v, depth + 1)}`).join(',')}}`;
      if (oneLine.length <= 160) return oneLine;
      return `{\n${tag.v.map(([k, v]) => `${pad(depth + 1)}${quote(k)}: ${toSnbtJ(v, depth + 1)}`).join(',\n')}\n${pad(depth)}}`;
    }
  }
}
