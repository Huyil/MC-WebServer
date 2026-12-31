/**
 * 零依赖 ZIP 读写（仅支持存档导出需要的子集）。
 *
 * 读：解析中央目录 → 需要哪个成员再解压哪个（不解压整个存档）。
 * 写：支持「原样复制」未修改成员（保留原压缩字节），只为修改过的成员重新压缩。
 * 支持 zip64（大存档 > 4GB 的中央目录），不支持加密。
 */
import { rawDeflateCompress, rawInflateDecompress } from '../zlib.ts';
import { concat, copyBytes, encodeUtf8 } from '../binary.ts';

export class ZipFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipFormatError';
  }
}

export interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
  mtime: number;
  mdate: number;
  isDirectory: boolean;
}

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_EOCD64_LOC = 0x07064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

export class ZipReader {
  readonly buf: Uint8Array;
  readonly entries: ZipEntry[];
  readonly byName: Map<string, ZipEntry>;
  readonly comment: string;

  private constructor(buf: Uint8Array, entries: ZipEntry[], comment: string) {
    this.buf = buf;
    this.entries = entries;
    this.byName = new Map(entries.map((e) => [e.name, e]));
    this.comment = comment;
  }

  static open(buf: Uint8Array): ZipReader {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const minEocd = 22;
    if (buf.length < minEocd) throw new ZipFormatError('文件太小，不是 zip');
    const maxBack = Math.min(buf.length, 22 + 0xffff);
    let eocdPos = -1;
    for (let i = buf.length - minEocd; i >= buf.length - maxBack; i--) {
      if (view.getUint32(i, true) === SIG_EOCD) {
        eocdPos = i;
        break;
      }
    }
    if (eocdPos < 0) throw new ZipFormatError('找不到 zip 尾记录（EOCD）');

    let total = view.getUint16(eocdPos + 10, true);
    let cdSize = view.getUint32(eocdPos + 12, true);
    let cdOffset = view.getUint32(eocdPos + 16, true);
    const commentLen = view.getUint16(eocdPos + 20, true);
    const comment = new TextDecoder().decode(buf.subarray(eocdPos + 22, eocdPos + 22 + commentLen));

    // zip64
    if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const locPos = eocdPos - 20;
      if (locPos >= 0 && view.getUint32(locPos, true) === SIG_EOCD64_LOC) {
        const z64Off = Number(view.getBigUint64(locPos + 8, true));
        if (z64Off + 56 > buf.length) throw new ZipFormatError('zip64 尾记录越界');
        if (view.getUint32(z64Off, true) !== SIG_EOCD64) throw new ZipFormatError('zip64 尾记录签名不符');
        total = Number(view.getBigUint64(z64Off + 32, true));
        cdSize = Number(view.getBigUint64(z64Off + 40, true));
        cdOffset = Number(view.getBigUint64(z64Off + 48, true));
      }
    }
    if (cdOffset + cdSize > buf.length) throw new ZipFormatError('中央目录越界');

    const entries: ZipEntry[] = [];
    let p = cdOffset;
    for (let i = 0; i < total; i++) {
      if (p + 46 > buf.length) throw new ZipFormatError(`中央目录项 ${i} 越界`);
      if (view.getUint32(p, true) !== SIG_CENTRAL) throw new ZipFormatError(`中央目录项 ${i} 签名不符`);
      const flags = view.getUint16(p + 8, true);
      const method = view.getUint16(p + 10, true);
      const mtime = view.getUint16(p + 12, true);
      const mdate = view.getUint16(p + 14, true);
      const crc32 = view.getUint32(p + 16, true);
      let compressedSize = view.getUint32(p + 20, true);
      let uncompressedSize = view.getUint32(p + 24, true);
      const nameLen = view.getUint16(p + 28, true);
      const extraLen = view.getUint16(p + 30, true);
      const commentLen2 = view.getUint16(p + 32, true);
      let localOffset = view.getUint32(p + 42, true);
      const nameBytes = buf.subarray(p + 46, p + 46 + nameLen);
      const name = new TextDecoder('utf-8', { fatal: false }).decode(nameBytes);

      if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
        const extra = buf.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
        const z64 = readZip64Extra(extra);
        if (z64) {
          if (uncompressedSize === 0xffffffff && z64.uncompressedSize !== undefined) uncompressedSize = z64.uncompressedSize;
          if (compressedSize === 0xffffffff && z64.compressedSize !== undefined) compressedSize = z64.compressedSize;
          if (localOffset === 0xffffffff && z64.localOffset !== undefined) localOffset = z64.localOffset;
        }
      }

      entries.push({
        name,
        method,
        flags,
        crc32,
        compressedSize,
        uncompressedSize,
        localOffset,
        mtime,
        mdate,
        isDirectory: name.endsWith('/'),
      });
      p += 46 + nameLen + extraLen + commentLen2;
    }
    return new ZipReader(buf, entries, comment);
  }

  has(name: string): boolean {
    return this.byName.has(name);
  }

  get(name: string): ZipEntry | undefined {
    return this.byName.get(name);
  }

  /** 成员名列表（不含目录）。 */
  files(): string[] {
    return this.entries.filter((e) => !e.isDirectory).map((e) => e.name);
  }

  /** 读取原始压缩字节（不解压）。 */
  rawData(entry: ZipEntry): Uint8Array {
    const view = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength);
    const p = entry.localOffset;
    if (view.getUint32(p, true) !== SIG_LOCAL) throw new ZipFormatError(`${entry.name}: 本地文件头签名不符`);
    const nameLen = view.getUint16(p + 26, true);
    const extraLen = view.getUint16(p + 28, true);
    const start = p + 30 + nameLen + extraLen;
    const end = start + entry.compressedSize;
    if (end > this.buf.length) throw new ZipFormatError(`${entry.name}: 数据越界`);
    return this.buf.subarray(start, end);
  }

  /** 解压并返回成员内容。 */
  read(name: string): Uint8Array {
    const entry = this.byName.get(name);
    if (!entry) throw new ZipFormatError(`zip 中不存在成员 ${name}`);
    if (entry.flags & 0x1) throw new ZipFormatError(`${name}: 加密成员不支持`);
    const raw = this.rawData(entry);
    if (entry.method === 0) return raw;
    if (entry.method === 8) {
      try {
        return rawInflateDecompress(raw);
      } catch (err) {
        throw new ZipFormatError(`${name}: 解压失败（${(err as Error).message}）`);
      }
    }
    throw new ZipFormatError(`${name}: 不支持的压缩方法 ${entry.method}`);
  }

  /** 目录结构（用于维度发现）。 */
  directories(): string[] {
    const dirs = new Set<string>();
    for (const e of this.entries) {
      const parts = e.name.split('/');
      for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
    }
    return [...dirs];
  }
}

function readZip64Extra(extra: Uint8Array): { uncompressedSize?: number; compressedSize?: number; localOffset?: number } | null {
  let p = 0;
  const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  while (p + 4 <= extra.length) {
    const id = view.getUint16(p, true);
    const size = view.getUint16(p + 2, true);
    if (id === 0x0001) {
      let q = p + 4;
      const out: { uncompressedSize?: number; compressedSize?: number; localOffset?: number } = {};
      const take = () => {
        const v = Number(view.getBigUint64(q, true));
        q += 8;
        return v;
      };
      if (q + 8 <= p + 4 + size) out.uncompressedSize = take();
      if (q + 8 <= p + 4 + size) out.compressedSize = take();
      if (q + 8 <= p + 4 + size) out.localOffset = take();
      return out;
    }
    p += 4 + size;
  }
  return null;
}

// ---------------------------------------------------------------- 写

let crcTable: Uint32Array | null = null;
function crc32Table(): Uint32Array {
  if (crcTable) return crcTable;
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  crcTable = t;
  return t;
}

export function crc32(data: Uint8Array): number {
  const t = crc32Table();
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = t[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

interface PendingEntry {
  name: string;
  method: number;
  crc32: number;
  compressed: Uint8Array;
  uncompressedSize: number;
  mtime: number;
  mdate: number;
}

function view(b: Uint8Array): DataView {
  return new DataView(b.buffer, b.byteOffset, b.byteLength);
}

/** 最简 zip 写入器：顺序写入，最后生成中央目录。 */
export class ZipWriter {
  private parts: Uint8Array[] = [];
  private entries: PendingEntry[] = [];
  private offsets: number[] = [];
  private offset = 0;

  get count(): number {
    return this.entries.length;
  }

  /** 新增（或压缩）成员。 */
  add(name: string, data: Uint8Array, opts: { store?: boolean; date?: Date } = {}): void {
    const store = opts.store ?? false;
    const compressed = store ? copyBytes(data) : rawDeflateCompress(data, 6);
    const d = opts.date ?? new Date();
    this.writeEntry({
      name,
      method: store ? 0 : 8,
      crc32: crc32(data),
      compressed,
      uncompressedSize: data.length,
      mtime: dosTime(d),
      mdate: dosDate(d),
    });
  }

  /** 原样复制已有成员（保留压缩字节、CRC、时间戳）。 */
  addRaw(entry: ZipEntry, rawCompressed: Uint8Array): void {
    this.writeEntry({
      name: entry.name,
      method: entry.method,
      crc32: entry.crc32,
      compressed: copyBytes(rawCompressed),
      uncompressedSize: entry.uncompressedSize,
      mtime: entry.mtime,
      mdate: entry.mdate,
    });
  }

  /** 目录项（可选，部分工具依赖）。 */
  addDirectory(name: string, date = new Date()): void {
    const withSlash = name.endsWith('/') ? name : `${name}/`;
    this.writeEntry({
      name: withSlash,
      method: 0,
      crc32: 0,
      compressed: new Uint8Array(0),
      uncompressedSize: 0,
      mtime: dosTime(date),
      mdate: dosDate(date),
    });
  }

  private writeEntry(entry: PendingEntry): void {
    const nameBytes = encodeUtf8(entry.name);
    const local = new Uint8Array(30 + nameBytes.length);
    const v = view(local);
    v.setUint32(0, SIG_LOCAL, true);
    v.setUint16(4, 20, true);
    v.setUint16(6, 0x800, true); // UTF-8 名
    v.setUint16(8, entry.method, true);
    v.setUint16(10, entry.mtime, true);
    v.setUint16(12, entry.mdate, true);
    v.setUint32(14, entry.crc32, true);
    v.setUint32(18, entry.compressed.length, true);
    v.setUint32(22, entry.uncompressedSize, true);
    v.setUint16(26, nameBytes.length, true);
    v.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    this.offsets.push(this.offset);
    this.push(local);
    this.push(entry.compressed);
    this.entries.push(entry);
  }

  private push(b: Uint8Array): void {
    this.parts.push(b);
    this.offset += b.length;
  }

  finish(): Uint8Array {
    const cdStart = this.offset;
    const centralParts: Uint8Array[] = [];
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      const nameBytes = encodeUtf8(e.name);
      const head = new Uint8Array(46);
      const v = view(head);
      v.setUint32(0, SIG_CENTRAL, true);
      v.setUint16(4, 0x031e, true); // made by UNIX, 3.0
      v.setUint16(6, 20, true);
      v.setUint16(8, 0x800, true);
      v.setUint16(10, e.method, true);
      v.setUint16(12, e.mtime, true);
      v.setUint16(14, e.mdate, true);
      v.setUint32(16, e.crc32, true);
      v.setUint32(20, e.compressed.length, true);
      v.setUint32(24, e.uncompressedSize, true);
      v.setUint16(28, nameBytes.length, true);
      v.setUint16(30, 0, true);
      v.setUint16(32, 0, true);
      v.setUint16(34, 0, true);
      v.setUint16(36, 0, true);
      v.setUint32(38, e.name.endsWith('/') ? 0x10 : (0o100644 << 16) >>> 0, true);
      v.setUint32(42, this.offsets[i], true);
      centralParts.push(head, nameBytes);
    }
    const cd = concat(centralParts);
    const cdSize = cd.length;
    if (this.offset + cdSize > 0xffffffff || this.entries.length > 0xffff) {
      throw new ZipFormatError('导出超过 4GB / 65535 成员：v0.1 的 zip 写入器不支持 zip64 输出，请改用「导出修改过的 region」');
    }
    const eocd = new Uint8Array(22);
    const ev = view(eocd);
    ev.setUint32(0, SIG_EOCD, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, this.entries.length, true);
    ev.setUint16(10, this.entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, cdStart, true);
    ev.setUint16(20, 0, true);
    return concat([...this.parts, cd, eocd]);
  }
}

function dosTime(d: Date): number {
  return ((d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2)) & 0xffff;
}
function dosDate(d: Date): number {
  return (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;
}

// ---------------------------------------------------------------- 流式写（大存档导出）

/**
 * 流式 zip 写入器：边读边写，不把整个存档塞进内存。
 * 支持单个成员 > 4GB / 总大小 > 4GB 的 zip64 输出。
 */
export class ZipFileWriter {
  private offset = 0;
  private items: { name: string; method: number; crc32: number; compressedSize: number; uncompressedSize: number; localOffset: number; mtime: number; mdate: number; needsZip64Size: boolean }[] = [];

  /** 目标写入器：Node 传 FileHandle 适配器，浏览器传 FileSystemWritableFileStream 适配器。 */
  constructor(private sink: { write(bytes: Uint8Array): Promise<void> }) {}

  private async write(buf: Uint8Array): Promise<void> {
    await this.sink.write(buf);
    this.offset += buf.length;
  }

  async add(name: string, data: Uint8Array, opts: { store?: boolean; date?: Date } = {}): Promise<void> {
    const store = opts.store ?? false;
    const compressed = store ? copyBytes(data) : rawDeflateCompress(data, 6);
    const d = opts.date ?? new Date();
    await this.writeEntry(name, store ? 0 : 8, crc32(data), compressed, data.length, dosTime(d), dosDate(d));
  }

  /** 原样复制已有成员（保留压缩字节）。 */
  async addRaw(entry: ZipEntry, raw: Uint8Array): Promise<void> {
    await this.writeEntry(entry.name, entry.method, entry.crc32, copyBytes(raw), entry.uncompressedSize, entry.mtime, entry.mdate);
  }

  private async writeEntry(name: string, method: number, crc: number, compressed: Uint8Array, uncompressedSize: number, mtime: number, mdate: number) {
    const nameBytes = encodeUtf8(name);
    const localOffset = this.offset;
    const needsZip64Size = compressed.length >= 0xffffffff || uncompressedSize >= 0xffffffff;
    const extra = needsZip64Size ? zip64Extra([uncompressedSize, compressed.length]) : new Uint8Array(0);

    const local = new Uint8Array(30 + nameBytes.length + extra.length);
    const v = view(local);
    v.setUint32(0, SIG_LOCAL, true);
    v.setUint16(4, needsZip64Size ? 45 : 20, true);
    v.setUint16(6, 0x800, true);
    v.setUint16(8, method, true);
    v.setUint16(10, mtime, true);
    v.setUint16(12, mdate, true);
    v.setUint32(14, crc, true);
    v.setUint32(18, needsZip64Size ? 0xffffffff : compressed.length, true);
    v.setUint32(22, needsZip64Size ? 0xffffffff : uncompressedSize, true);
    v.setUint16(26, nameBytes.length, true);
    v.setUint16(28, extra.length, true);
    local.set(nameBytes, 30);
    local.set(extra, 30 + nameBytes.length);

    await this.write(local);
    await this.write(compressed);
    this.items.push({ name, method, crc32: crc, compressedSize: compressed.length, uncompressedSize, localOffset, mtime, mdate, needsZip64Size });
  }

  async finish(): Promise<void> {
    const cdStart = this.offset;
    for (const e of this.items) {
      const nameBytes = encodeUtf8(e.name);
      const needsOffset64 = e.localOffset >= 0xffffffff;
      const zip64Values: number[] = [];
      if (e.needsZip64Size) zip64Values.push(e.uncompressedSize, e.compressedSize);
      if (needsOffset64) zip64Values.push(e.localOffset);
      const extra = zip64Values.length ? zip64Extra(zip64Values) : new Uint8Array(0);
      const useZip64 = extra.length > 0;

      const head = new Uint8Array(46 + nameBytes.length + extra.length);
      const v = view(head);
      v.setUint32(0, SIG_CENTRAL, true);
      v.setUint16(4, 0x031e, true);
      v.setUint16(6, useZip64 ? 45 : 20, true);
      v.setUint16(8, 0x800, true);
      v.setUint16(10, e.method, true);
      v.setUint16(12, e.mtime, true);
      v.setUint16(14, e.mdate, true);
      v.setUint32(16, e.crc32, true);
      v.setUint32(20, e.needsZip64Size ? 0xffffffff : e.compressedSize, true);
      v.setUint32(24, e.needsZip64Size ? 0xffffffff : e.uncompressedSize, true);
      v.setUint16(28, nameBytes.length, true);
      v.setUint16(30, extra.length, true);
      v.setUint16(32, 0, true);
      v.setUint16(34, 0, true);
      v.setUint16(36, 0, true);
      v.setUint32(38, 0, true);
      v.setUint32(42, needsOffset64 ? 0xffffffff : e.localOffset, true);
      head.set(nameBytes, 46);
      head.set(extra, 46 + nameBytes.length);
      await this.write(head);
    }
    const cdSize = this.offset - cdStart;
    const count = this.items.length;
    const needsZip64 = count > 0xffff || cdStart > 0xffffffff || cdSize > 0xffffffff;

    if (needsZip64) {
      const z64Offset = this.offset;
      const z64 = new Uint8Array(56);
      const zv = view(z64);
      zv.setUint32(0, SIG_EOCD64, true);
      zv.setBigUint64(4, 44n, true);
      zv.setUint16(12, 45, true);
      zv.setUint16(14, 45, true);
      zv.setUint32(16, 0, true);
      zv.setUint32(20, 0, true);
      zv.setBigUint64(24, BigInt(count), true);
      zv.setBigUint64(32, BigInt(count), true);
      zv.setBigUint64(40, BigInt(cdSize), true);
      zv.setBigUint64(48, BigInt(cdStart), true);
      await this.write(z64);

      const loc = new Uint8Array(20);
      const lv = view(loc);
      lv.setUint32(0, SIG_EOCD64_LOC, true);
      lv.setUint32(4, 0, true);
      lv.setBigUint64(8, BigInt(z64Offset), true);
      lv.setUint32(16, 1, true);
      await this.write(loc);
    }

    const eocd = new Uint8Array(22);
    const ev = view(eocd);
    ev.setUint32(0, SIG_EOCD, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, needsZip64 ? 0xffff : count, true);
    ev.setUint16(10, needsZip64 ? 0xffff : count, true);
    ev.setUint32(12, needsZip64 ? 0xffffffff : cdSize, true);
    ev.setUint32(16, needsZip64 ? 0xffffffff : cdStart, true);
    ev.setUint16(20, 0, true);
    await this.write(eocd);
  }

  get size(): number {
    return this.offset;
  }
}

function zip64Extra(values: number[]): Uint8Array {
  const body = new Uint8Array(values.length * 8);
  const bv = view(body);
  values.forEach((v, i) => bv.setBigUint64(i * 8, BigInt(v), true));
  const head = new Uint8Array(4);
  const hv = view(head);
  hv.setUint16(0, 0x0001, true);
  hv.setUint16(2, body.length, true);
  return concat([head, body]);
}
