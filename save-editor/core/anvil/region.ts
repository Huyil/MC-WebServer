/**
 * Anvil 区域文件（.mca）读写。
 *
 * 布局：
 *   0    .. 4095   location 表：1024 × [3B 起始扇区][1B 扇区数]
 *   4096 .. 8191   timestamp 表：1024 × 4B（秒）
 *   8192 ..        chunk 数据：`[4B 长度(=1+压缩字节数)][1B scheme][payload]`
 *
 * scheme：1=gzip，2=zlib，3=raw。写回时**只追加/覆盖目标 chunk**，
 * 未修改 chunk 的原始字节原样保留（这是不把存档写坏的前提）。
 */
import { gzipDecompress, zlibDecompress } from '../zlib.ts';

export const SECTOR_SIZE = 4096;
export const ENTRIES_PER_REGION = 1024;

export type CompressionScheme = 1 | 2 | 3;

export const SCHEME_LABEL: Record<number, string> = {
  1: 'gzip',
  2: 'zlib',
  3: 'raw',
  4: 'lz4',
  127: 'external',
  255: 'external',
};

export interface RegionLocation {
  index: number;
  /** 区内局部坐标 0..31 */
  lx: number;
  lz: number;
  offset: number;
  sectors: number;
  timestamp: number;
  present: boolean;
}

export function chunkIndex(lx: number, lz: number): number {
  return (lx & 31) + (lz & 31) * 32;
}

export function indexToLocal(index: number): { lx: number; lz: number } {
  return { lx: index & 31, lz: index >> 5 };
}

/** 解析 `r.<x>.<z>.mca`，失败返回 null。 */
export function parseRegionName(name: string): { rx: number; rz: number } | null {
  const m = /^r\.(-?\d+)\.(-?\d+)\.mca$/i.exec(name);
  if (!m) return null;
  return { rx: Number(m[1]), rz: Number(m[2]) };
}

export function regionName(rx: number, rz: number): string {
  return `r.${rx}.${rz}.mca`;
}

export class RegionFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegionFormatError';
  }
}

export interface ChunkPayload {
  /** 解压后的 NBT 字节流 */
  data: Uint8Array;
  scheme: number;
  /** 压缩后 payload 长度 */
  compressedSize: number;
  /** 原始分配的扇区数 */
  sectors: number;
  /** 是否从外部 .mcc 读取（v0.1 只读不写） */
  external: boolean;
}

/**
 * 只读区域文件视图：构造时不复制整个文件，读取时按需解压。
 */
export class RegionFile {
  readonly buf: Uint8Array;
  readonly name: string;

  constructor(buf: Uint8Array, name = '<region>') {
    this.buf = buf;
    this.name = name;
  }

  get size(): number {
    return this.buf.length;
  }

  private hasHeader(): boolean {
    return this.buf.length >= SECTOR_SIZE * 2;
  }

  location(index: number): RegionLocation {
    const { lx, lz } = indexToLocal(index);
    if (!this.hasHeader()) return { index, lx, lz, offset: 0, sectors: 0, timestamp: 0, present: false };
    const p = index * 4;
    const offset = (this.buf[p] << 16) | (this.buf[p + 1] << 8) | this.buf[p + 2];
    const sectors = this.buf[p + 3];
    const tsOff = SECTOR_SIZE + index * 4;
    const timestamp =
      (this.buf[tsOff] * 0x1000000) + ((this.buf[tsOff + 1] << 16) | (this.buf[tsOff + 2] << 8) | this.buf[tsOff + 3]);
    return { index, lx, lz, offset, sectors, timestamp, present: offset !== 0 && sectors !== 0 };
  }

  locations(): RegionLocation[] {
    const out: RegionLocation[] = new Array(ENTRIES_PER_REGION);
    for (let i = 0; i < ENTRIES_PER_REGION; i++) out[i] = this.location(i);
    return out;
  }

  /** 已占用的索引（用于区块占用图）。 */
  occupied(): Uint8Array {
    const bits = new Uint8Array(ENTRIES_PER_REGION);
    for (let i = 0; i < ENTRIES_PER_REGION; i++) {
      const { present } = this.location(i);
      bits[i] = present ? 1 : 0;
    }
    return bits;
  }

  /** 读取原始压缩字节（不解压），用于字节级比较。 */
  rawChunk(index: number): { bytes: Uint8Array; scheme: number; location: RegionLocation } | null {
    const loc = this.location(index);
    if (!loc.present) return null;
    const start = loc.offset * SECTOR_SIZE;
    if (start + 5 > this.buf.length) {
      throw new RegionFormatError(`${this.name}[${index}] 起始偏移 ${start} 超出文件长度 ${this.buf.length}`);
    }
    const length =
      ((this.buf[start] << 24) | (this.buf[start + 1] << 16) | (this.buf[start + 2] << 8) | this.buf[start + 3]) >>> 0;
    if (length === 0) return null;
    const scheme = this.buf[start + 4];
    const end = start + 4 + length;
    if (end > this.buf.length) {
      throw new RegionFormatError(`${this.name}[${index}] 数据长度 ${length} 超出文件尾（${end} > ${this.buf.length}）`);
    }
    return { bytes: this.buf.subarray(start + 5, end), scheme, location: loc };
  }

  readChunk(index: number): ChunkPayload | null {
    const raw = this.rawChunk(index);
    if (!raw) return null;
    const { bytes, scheme, location } = raw;
    if (scheme === 127 || scheme === 255) {
      throw new RegionFormatError(`${this.name}[${index}] 使用外部 .mcc 存储，v0.1 暂不支持`);
    }
    return {
      data: decompressChunk(bytes, scheme, `${this.name}[${index}]`),
      scheme,
      compressedSize: bytes.length,
      sectors: location.sectors,
      external: false,
    };
  }
}

export function decompressChunk(payload: Uint8Array, scheme: number, label = 'chunk'): Uint8Array {
  try {
    switch (scheme) {
      case 1:
        return gzipDecompress(payload);
      case 2:
        return zlibDecompress(payload);
      case 3:
        return payload;
      case 4:
        throw new RegionFormatError(`${label} 使用 LZ4 压缩（1.20.5+ 数据固定器），v0.1 暂不支持`);
      case 127:
      case 255:
        throw new RegionFormatError(`${label} 使用外部 .mcc 存储，v0.1 暂不支持`);
      default:
        throw new RegionFormatError(`${label} 使用了未知压缩 scheme ${scheme}`);
    }
  } catch (err) {
    if (err instanceof RegionFormatError) throw err;
    throw new RegionFormatError(`${label} 解压失败（scheme ${scheme}）：${(err as Error).message}`);
  }
}

export interface ChunkWrite {
  index: number;
  /** 压缩后的 payload（不含 4B 长度与 1B scheme） */
  payload: Uint8Array;
  scheme: CompressionScheme;
}

export interface ChunkWriteReport {
  index: number;
  oldOffset: number;
  oldSectors: number;
  newOffset: number;
  newSectors: number;
  oldCompressed: number;
  newCompressed: number;
  /** true = 追加到文件尾；false = 覆盖原位置 */
  appended: boolean;
  timestamp: number;
}

export interface RegionRewriteResult {
  buffer: Uint8Array;
  reports: ChunkWriteReport[];
}

/**
 * 生成新的区域文件缓冲区。
 *
 * - 小到放得下：写回原扇区，其余扇区清零（避免残留旧数据被误读）。
 * - 放不下：追加到文件末尾（按扇区对齐），旧扇区清零。
 * - 不改动未列入 writes 的任何 chunk 字节。
 */
export function rewriteRegion(orig: Uint8Array, writes: ChunkWrite[], now = Math.floor(Date.now() / 1000)): RegionRewriteResult {
  const baseSize = Math.max(orig.length, SECTOR_SIZE * 2);
  const paddedBase = Math.ceil(baseSize / SECTOR_SIZE) * SECTOR_SIZE;

  const reports: ChunkWriteReport[] = [];
  const pending: { write: ChunkWrite; start: number; sectors: number; oldOffset: number; oldSectors: number; appended: boolean; timestamp: number }[] = [];

  let nextOffset = paddedBase / SECTOR_SIZE;
  const seen = new Set<number>();

  for (const write of writes) {
    if (write.index < 0 || write.index >= ENTRIES_PER_REGION) throw new RegionFormatError(`chunk index 越界：${write.index}`);
    if (seen.has(write.index)) throw new RegionFormatError(`同一 chunk 被写入了两次：${write.index}`);
    seen.add(write.index);

    const total = 5 + write.payload.length;
    const sectors = Math.ceil(total / SECTOR_SIZE);
    if (sectors > 255) {
      throw new RegionFormatError(
        `chunk[${write.index}] 压缩后需要 ${sectors} 个扇区（>255），Anvil 内联存储放不下；v0.1 不支持外部 .mcc`,
      );
    }

    const src = new RegionFile(orig);
    const loc = src.location(write.index);
    const oldOffset = loc.offset;
    const oldSectors = loc.sectors;
    const oldCompressed = loc.present ? rawPayloadLength(orig, loc) : 0;

    let start: number;
    let appended: boolean;
    if (loc.present && sectors <= oldSectors) {
      start = oldOffset * SECTOR_SIZE;
      appended = false;
    } else {
      start = nextOffset * SECTOR_SIZE;
      nextOffset += sectors;
      appended = true;
    }
    pending.push({ write, start, sectors, oldOffset, oldSectors, appended, timestamp: now });
    reports.push({
      index: write.index,
      oldOffset,
      oldSectors,
      newOffset: Math.floor(start / SECTOR_SIZE),
      newSectors: sectors,
      oldCompressed,
      newCompressed: write.payload.length,
      appended,
      timestamp: now,
    });
  }

  const totalSize = Math.max(paddedBase, nextOffset * SECTOR_SIZE);
  const out = new Uint8Array(totalSize);
  if (orig.length > 0) out.set(orig.subarray(0, Math.min(orig.length, totalSize)), 0);
  const view = new DataView(out.buffer);

  for (const p of pending) {
    const { write, start, sectors, appended } = p;
    // 先清空本 chunk 占用的整个扇区范围（覆盖写时清除旧尾部；追加时本来已是 0）
    out.fill(0, start, start + sectors * SECTOR_SIZE);

    const total = 5 + write.payload.length;
    view.setUint32(start, total, false);
    out[start + 4] = write.scheme;
    out.set(write.payload, start + 5);

    // location 表
    const p4 = write.index * 4;
    const newOffset = Math.floor(start / SECTOR_SIZE);
    out[p4] = (newOffset >> 16) & 0xff;
    out[p4 + 1] = (newOffset >> 8) & 0xff;
    out[p4 + 2] = newOffset & 0xff;
    out[p4 + 3] = sectors & 0xff;

    // timestamp 表
    const ts = SECTOR_SIZE + write.index * 4;
    view.setUint32(ts, p.timestamp >>> 0, false);

    // 未追加（覆盖写）时，若旧分配更大，把旧分配尾部已清零——上面对整个新扇区清零了，
    // 但旧扇区可能比新扇区多，需单独清零多出来的部分。
    if (!appended && p.oldSectors > sectors) {
      const oldEnd = (p.oldOffset + p.oldSectors) * SECTOR_SIZE;
      const newEnd = start + sectors * SECTOR_SIZE;
      if (oldEnd <= out.length) out.fill(0, newEnd, oldEnd);
    }
  }

  return { buffer: out, reports };
}

function rawPayloadLength(buf: Uint8Array, loc: RegionLocation): number {
  const start = loc.offset * SECTOR_SIZE;
  if (start + 5 > buf.length) return 0;
  const length = ((buf[start] << 24) | (buf[start + 1] << 16) | (buf[start + 2] << 8) | buf[start + 3]) >>> 0;
  return Math.max(0, length - 1);
}

/** 每个扇区是否为 chunk 起始（用于可视化）。 */
export function sectorUsage(buf: Uint8Array): { usedSectors: number; totalSectors: number; chunkSectors: number } {
  const total = Math.ceil(buf.length / SECTOR_SIZE);
  const region = new RegionFile(buf);
  let used = 0;
  let chunks = 0;
  for (let i = 0; i < ENTRIES_PER_REGION; i++) {
    const loc = region.location(i);
    if (!loc.present) continue;
    used += loc.sectors;
    chunks++;
  }
  return { usedSectors: used, totalSectors: total, chunkSectors: chunks };
}
