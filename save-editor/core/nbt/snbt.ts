/**
 * SNBT（Stringified NBT）解析与格式化。
 *
 * 用于 UI 里的「原始 NBT 编辑」：解析结果同样是 typed AST，
 * 因此改完写回不会出现 `Count:4` 变成 int 这种事故。
 *
 * 支持 Java 版 SNBT 语法：带后缀数字（b/s/L/f/d）、引号字符串与转义、
 * 三种数组前缀（B; / I; / L;）、尾逗号（1.20.2+ 容许）、true/false。
 */
import { tag, type Tag, type TagType } from './tags.ts';

export class SnbtError extends Error {
  pos: number;
  constructor(message: string, pos: number) {
    super(`${message}（位置 ${pos}）`);
    this.name = 'SnbtError';
    this.pos = pos;
  }
}

const UNQUOTED_RE = /[0-9A-Za-z_\-.+]/;

export function parseSnbt(text: string): Tag {
  const p = new SnbtParser(text);
  const v = p.parseValue();
  p.skipWs();
  if (!p.eof()) throw new SnbtError(`多余内容 ${JSON.stringify(p.rest().slice(0, 20))}`, p.pos);
  return v;
}

class SnbtParser {
  pos = 0;
  constructor(public text: string) {}

  eof() {
    return this.pos >= this.text.length;
  }
  rest() {
    return this.text.slice(this.pos);
  }
  peek(): string {
    return this.text[this.pos] ?? '';
  }
  skipWs() {
    while (!this.eof() && /\s/.test(this.text[this.pos])) this.pos++;
  }
  expect(ch: string) {
    this.skipWs();
    if (this.peek() !== ch) throw new SnbtError(`期望 ${ch}，实际 ${this.peek() || 'EOF'}`, this.pos);
    this.pos++;
  }

  parseValue(): Tag {
    this.skipWs();
    if (this.eof()) throw new SnbtError('空的 SNBT', this.pos);
    const ch = this.peek();
    if (ch === '{') return this.parseCompound();
    if (ch === '[') return this.parseListOrArray();
    if (ch === '"' || ch === "'") return { type: 'string', value: this.parseQuoted() };
    return this.parseBare();
  }

  private parseCompound(): Tag {
    const start = this.pos;
    this.expect('{');
    const map = new Map<string, Tag>();
    for (;;) {
      this.skipWs();
      if (this.peek() === '}') {
        this.pos++;
        return { type: 'compound', value: map };
      }
      if (this.eof()) throw new SnbtError('compound 未闭合', start);
      let key: string;
      const ch = this.peek();
      if (ch === '"' || ch === "'") key = this.parseQuoted();
      else key = this.parseUnquotedKey();
      this.skipWs();
      if (this.peek() !== ':') throw new SnbtError(`compound 键 ${key} 后缺少冒号`, this.pos);
      this.pos++;
      const value = this.parseValue();
      map.set(key, value);
      this.skipWs();
      if (this.peek() === ',') {
        this.pos++;
        continue;
      }
      // FTB Library 写出的 .snbt（ftbchunks/ftbteams）用换行分隔条目、不写逗号；
      // 原版 NBT 读取器也接受这种写法，所以这里放宽为「空白即分隔」。
      continue;
    }
  }

  private parseUnquotedKey(): string {
    const start = this.pos;
    while (!this.eof() && (UNQUOTED_RE.test(this.text[this.pos]) || this.text[this.pos] === ':')) {
      // key 里允许冒号（命名空间）——但当前字符是冒号且后面紧跟值时结束
      if (this.text[this.pos] === ':' && this.text[this.pos + 1] !== ':') break;
      this.pos++;
    }
    if (this.pos === start) throw new SnbtError('期望键名', this.pos);
    return this.text.slice(start, this.pos);
  }

  private parseListOrArray(): Tag {
    const start = this.pos;
    this.expect('[');
    this.skipWs();
    const first = this.peek();
    // 数组前缀：[B; / [I; / [L;
    if ((first === 'B' || first === 'I' || first === 'L') && this.text[this.pos + 1] === ';') {
      const kind = first;
      this.pos += 2;
      const items: number[] = [];
      for (;;) {
        this.skipWs();
        if (this.peek() === ']') {
          this.pos++;
          break;
        }
        if (this.eof()) throw new SnbtError('数组未闭合', start);
        const t = this.parseBare();
        if (t.type !== 'byte' && t.type !== 'int' && t.type !== 'long' && t.type !== 'short') {
          throw new SnbtError('数组元素必须是数字', this.pos);
        }
        items.push(t.type === 'long' ? Number(t.value) : (t.value as number));
        this.skipWs();
        if (this.peek() === ',') {
          this.pos++;
          continue;
        }
        if (this.peek() === ']') continue;
        throw new SnbtError('数组中期望 , 或 ]', this.pos);
      }
      if (kind === 'B') return { type: 'byteArray', value: Uint8Array.from(items.map((n) => n & 0xff)) };
      if (kind === 'I') return { type: 'intArray', value: Int32Array.from(items) };
      return { type: 'longArray', value: BigInt64Array.from(items.map((n) => BigInt(n))) };
    }

    const values: Tag[] = [];
    for (;;) {
      this.skipWs();
      if (this.peek() === ']') {
        this.pos++;
        break;
      }
      if (this.eof()) throw new SnbtError('list 未闭合', start);
      values.push(this.parseValue());
      this.skipWs();
      if (this.peek() === ',') {
        this.pos++;
        continue;
      }
      // 同上：容忍 FTB Library 的「换行即分隔」列表写法
      continue;
    }
    if (values.length === 0) return { type: 'list', elementType: 'end', value: [] };
    const elementType = values[0].type;
    for (const v of values) {
      if (v.type !== elementType) {
        throw new SnbtError(`list 元素类型不一致：${elementType} 与 ${v.type}（原版不允许混合）`, this.pos);
      }
    }
    return { type: 'list', elementType, value: values };
  }

  private parseQuoted(): string {
    const quote = this.text[this.pos++];
    let out = '';
    for (;;) {
      if (this.eof()) throw new SnbtError('字符串未闭合', this.pos);
      const ch = this.text[this.pos++];
      if (ch === quote) return out;
      if (ch !== '\\') {
        out += ch;
        continue;
      }
      const esc = this.text[this.pos++];
      switch (esc) {
        case 'n':
          out += '\n';
          break;
        case 't':
          out += '\t';
          break;
        case 'r':
          out += '\r';
          break;
        case 'b':
          out += '\b';
          break;
        case 'f':
          out += '\f';
          break;
        case '\\':
          out += '\\';
          break;
        case '"':
          out += '"';
          break;
        case "'":
          out += "'";
          break;
        case 'u': {
          const hex = this.text.slice(this.pos, this.pos + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new SnbtError('非法 \\u 转义', this.pos);
          out += String.fromCharCode(parseInt(hex, 16));
          this.pos += 4;
          break;
        }
        case 'x': {
          const hex = this.text.slice(this.pos, this.pos + 2);
          if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw new SnbtError('非法 \\x 转义', this.pos);
          out += String.fromCharCode(parseInt(hex, 16));
          this.pos += 2;
          break;
        }
        default:
          throw new SnbtError(`未知转义 \\${esc}`, this.pos - 1);
      }
    }
  }

  private parseBare(): Tag {
    const start = this.pos;
    while (!this.eof()) {
      const ch = this.text[this.pos];
      if (ch === ',' || ch === '}' || ch === ']' || ch === ':' || /\s/.test(ch)) break;
      this.pos++;
    }
    const raw = this.text.slice(start, this.pos);
    if (!raw) throw new SnbtError('期望值', start);
    if (raw === 'true') return { type: 'byte', value: 1 };
    if (raw === 'false') return { type: 'byte', value: 0 };
    if (/^[+-]?(NaN|Infinity)$/.test(raw) || raw === '-Infinity') {
      return { type: 'double', value: raw.includes('NaN') ? NaN : raw.startsWith('-') ? -Infinity : Infinity };
    }
    const m = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)([bBsSlLfFdD])?$/.exec(raw);
    if (!m) {
      // 非数字 → 当作未加引号的字符串（SNBT 允许，例如 minecraft:diamond）
      return { type: 'string', value: raw };
    }
    const num = m[1];
    const suffix = m[2]?.toLowerCase();
    const isFloatish = num.includes('.') || /[eE]/.test(num);
    switch (suffix) {
      case 'b':
        return { type: 'byte', value: toByte(Number(num)) };
      case 's':
        return { type: 'short', value: toShort(Number(num)) };
      case 'l':
        return { type: 'long', value: BigInt(num) };
      case 'f':
        return { type: 'float', value: Math.fround(Number(num)) };
      case 'd':
        return { type: 'double', value: Number(num) };
      default:
        return isFloatish ? { type: 'double', value: Number(num) } : { type: 'int', value: Number(num) | 0 };
    }
  }
}

function toByte(n: number): number {
  const v = Math.trunc(n) & 0xff;
  return v > 127 ? v - 256 : v;
}
function toShort(n: number): number {
  const v = Math.trunc(n) & 0xffff;
  return v > 32767 ? v - 65536 : v;
}

// ---------------------------------------------------------------- 格式化

export interface FormatOptions {
  /** 多行缩进；顶层 compound/list 才换行。 */
  pretty?: boolean;
  indent?: string;
  /** 数组超过该长度时截断显示（默认不截断）。 */
  maxArray?: number;
}

const SAFE_UNQUOTED = /^[0-9A-Za-z_\-.+]+$/;

function quoteString(s: string): string {
  if (s.length > 0 && SAFE_UNQUOTED.test(s)) return s;
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`;
}

function formatNumber(t: Tag): string {
  switch (t.type) {
    case 'byte':
      return `${t.value}b`;
    case 'short':
      return `${t.value}s`;
    case 'long':
      return `${t.value}L`;
    case 'float':
      return `${Number.isFinite(t.value) ? formatFloat(t.value) : String(t.value)}f`;
    case 'double':
      return `${Number.isFinite(t.value) ? formatDouble(t.value) : String(t.value)}d`;
    case 'int':
      return String(t.value);
    default:
      return '';
  }
}

function formatFloat(v: number): string {
  return Number.isInteger(v) ? v.toFixed(1) : String(v);
}
function formatDouble(v: number): string {
  return Number.isInteger(v) ? v.toFixed(1) : String(v);
}

export function toSnbt(t: Tag, opts: FormatOptions = {}): string {
  const pretty = opts.pretty ?? false;
  const indent = opts.indent ?? '  ';
  return write(t, pretty ? 0 : -1, indent, opts);
}

function write(t: Tag, depth: number, indent: string, opts: FormatOptions): string {
  const multi = depth >= 0;
  const pad = (d: number) => indent.repeat(d);
  switch (t.type) {
    case 'compound': {
      if (t.value.size === 0) return '{}';
      if (!multi) {
        const parts: string[] = [];
        for (const [k, v] of t.value) parts.push(`${quoteString(k)}:${write(v, -1, indent, opts)}`);
        return `{${parts.join(',')}}`;
      }
      const lines = [...t.value].map(
        ([k, v]) => `${pad(depth + 1)}${quoteString(k)}: ${write(v, depth + 1, indent, opts)}`,
      );
      return `{\n${lines.join(',\n')}\n${pad(depth)}}`;
    }
    case 'list': {
      if (t.value.length === 0) return '[]';
      if (!multi || t.value.every((v) => v.type !== 'compound' && v.type !== 'list')) {
        const parts = t.value.map((v) => write(v, -1, indent, opts));
        const oneLine = `[${parts.join(',')}]`;
        if (oneLine.length <= 120) return oneLine;
        if (!multi) return oneLine;
      }
      const lines = t.value.map((v) => `${pad(depth + 1)}${write(v, depth + 1, indent, opts)}`);
      return `[\n${lines.join(',\n')}\n${pad(depth)}]`;
    }
    case 'byteArray': {
      const vals = t.value;
      const shown = opts.maxArray && vals.length > opts.maxArray ? vals.subarray(0, opts.maxArray) : vals;
      const body = Array.from(shown, (n) => `${n > 127 ? n - 256 : n}b`).join(',');
      return `[B;${body}${opts.maxArray && vals.length > opts.maxArray ? `,…(${vals.length})` : ''}]`;
    }
    case 'intArray': {
      const vals = t.value;
      const shown = opts.maxArray && vals.length > opts.maxArray ? vals.subarray(0, opts.maxArray) : vals;
      const body = Array.from(shown).join(',');
      return `[I;${body}${opts.maxArray && vals.length > opts.maxArray ? `,…(${vals.length})` : ''}]`;
    }
    case 'longArray': {
      const vals = t.value;
      const shown = opts.maxArray && vals.length > opts.maxArray ? vals.subarray(0, opts.maxArray) : vals;
      const body = Array.from(shown, (n) => `${n}L`).join(',');
      return `[L;${body}${opts.maxArray && vals.length > opts.maxArray ? `,…(${vals.length})` : ''}]`;
    }
    case 'string':
      return quoteString(t.value);
    case 'byte':
    case 'short':
    case 'int':
    case 'long':
    case 'float':
    case 'double':
      return formatNumber(t);
    default:
      return '?';
  }
}

/** 供 UI 显示的「宽松」SNBT：长数组截断，避免一次性渲染几十万数字。 */
export function toDisplaySnbt(t: Tag, maxArray = 32): string {
  return toSnbt(t, { pretty: false, maxArray });
}

export const SNBT_HINT = '示例：{Slot:0b,id:"minecraft:diamond",Count:1b,tag:{display:{Name:\'"钻石"\'}}}';

/** 数组/列表的类型名（给 UI 标注用）。 */
export function describeType(t: Tag): string {
  if (t.type === 'list') return `List<${t.elementType}> × ${t.value.length}`;
  if (t.type === 'compound') return `Compound × ${t.value.size}`;
  if (t.type === 'byteArray' || t.type === 'intArray' || t.type === 'longArray') return `${t.type} × ${t.value.length}`;
  if (t.type === 'string') return `String(${t.value.length})`;
  return t.type;
}

export type { TagType };
