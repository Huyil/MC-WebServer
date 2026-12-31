/**
 * 区块方块数据解析（1.18+ 的 `sections[].block_states`，兼容 1.13–1.17 的
 * `Level.Sections[].Palette/BlockStates` 与 1.12 及更早的 `Blocks/Add/Data`）。
 *
 * 输出是「调色板 + 4096 个下标」的紧凑结构，交给前端做面剔除与建几何：
 * 服务端只解码位打包，不做任何渲染假设。
 */
import { getCompound, getList, getNumber, getString, type CompoundTag, type Tag } from '../nbt/tags.ts';
import { legacyBiomeName } from './biomes.ts';

export interface BlockPaletteEntry {
  id: string;
  props?: Record<string, string>;
}

/** 单个 section 的 4×4×4 生物群系网格（64 格，下标 = qx + 4*(qz + 4*qy)）。 */
export interface SectionBiomes {
  palette: string[];
  /** 64 个调色板下标 */
  indices: Uint8Array;
}

export interface SectionBlocks {
  /** section 的 Y 序号（世界 y = Y * 16） */
  y: number;
  palette: BlockPaletteEntry[];
  /** 4096 个调色板下标（index = x + 16 * (z + 16 * y)） */
  indices: Uint16Array;
  /** 可选：该 section 的 4×4×4 生物群系数据（用于水体/树叶/草地着色） */
  biomes?: SectionBiomes;
}

export interface ChunkBlocks {
  cx: number;
  cz: number;
  sections: SectionBlocks[];
  dataVersion: number;
}

const AIR = 'minecraft:air';
const CAVE_AIR = 'minecraft:cave_air';
const VOID_AIR = 'minecraft:void_air';

export function isAirId(id: string | undefined): boolean {
  return !id || id === AIR || id === CAVE_AIR || id === VOID_AIR;
}

/** 游戏里不可见、但对存档有意义的占位方块：渲染/地图上按空气处理。 */
const HIDDEN_IDS = new Set([
  'minecraft:structure_void',
  'minecraft:barrier',
  'minecraft:light',
  'minecraft:moving_piston',
]);

export function isHiddenId(id: string | undefined): boolean {
  return !!id && HIDDEN_IDS.has(id);
}

/** 渲染意义上的「没有方块」 */
export function isEmptyBlock(id: string | undefined): boolean {
  return isAirId(id) || isHiddenId(id);
}

/** 位宽：1.16+ 的 block state 至少 4 位，且按 64 位长整除（不跨 long 边界）。 */
export function bitsForPalette(size: number): number {
  let bits = 4;
  while (1 << bits < size) bits++;
  return Math.min(bits, 8); // 单 section 最多 4096 种状态；>8 位是菱形编码，暂不支持
}

/**
 * 解包位压缩的 long 数组。
 *
 * @param straddle 1.16 之前的旧版打包会把一个值拆到两个 long 上
 */
export function unpackPackedLongs(longs: ArrayLike<bigint>, bits: number, count: number, straddle = false): Uint16Array {
  const out = new Uint16Array(count);
  const mask = (1n << BigInt(bits)) - 1n;
  if (straddle) {
    for (let i = 0; i < count; i++) {
      const bit = i * bits;
      const li = Math.floor(bit / 64);
      const off = bit % 64;
      // BigInt 的 >> 是算术右移（会带符号扩展），必须先掩掉高位再拼下一段
      const loMask = (1n << BigInt(64 - off)) - 1n;
      let v = ((longs[li] ?? 0n) >> BigInt(off)) & loMask;
      if (off + bits > 64) v |= (longs[li + 1] ?? 0n) << BigInt(64 - off);
      out[i] = Number(v & mask);
    }
    return out;
  }
  const perLong = Math.floor(64 / bits);
  for (let i = 0; i < count; i++) {
    const li = Math.floor(i / perLong);
    const off = (i % perLong) * bits;
    out[i] = Number(((longs[li] ?? 0n) >> BigInt(off)) & mask);
  }
  return out;
}

function paletteEntry(raw: Tag | undefined): BlockPaletteEntry {
  if (!raw || raw.type !== 'compound') return { id: AIR };
  const c = raw as CompoundTag;
  const id = getString(c, 'Name', AIR) || AIR;
  const propsTag = getCompound(c, 'Properties');
  if (!propsTag || propsTag.value.size === 0) return { id };
  const props: Record<string, string> = {};
  for (const [k, v] of propsTag.value) if (v.type === 'string') props[k] = v.value;
  return { id, props };
}

function readPalette(c: CompoundTag, key = 'palette'): BlockPaletteEntry[] {
  const list = getList(c, key);
  if (!list) return [{ id: AIR }];
  return list.value.map((t) => paletteEntry(t));
}

/** 解析 1.18+ `section.biomes`（4×4×4 = 64 个群系格，非跨 long 位打包）。 */
function readModernBiomes(section: CompoundTag): SectionBiomes | undefined {
  const b = getCompound(section, 'biomes');
  if (!b) return undefined;
  const palList = getList(b, 'palette');
  if (!palList || palList.value.length === 0) return undefined;
  const palette = palList.value.map((t) => (t.type === 'string' && t.value ? t.value : 'minecraft:plains'));
  const indices = new Uint8Array(64);
  if (palette.length <= 1) return { palette, indices };
  const data = b.value.get('data');
  if (!data || data.type !== 'longArray') return { palette, indices };
  let bits = 1;
  while (1 << bits < palette.length) bits++;
  const unpacked = unpackPackedLongs(data.value, Math.min(bits, 8), 64, false);
  for (let i = 0; i < 64; i++) indices[i] = unpacked[i] < palette.length ? unpacked[i] : 0;
  return { palette, indices };
}

/** 从 ≤1.17 的 `Level.Biomes`（intArray 1024 或 256 / byteArray 256）抽取某 section 的 4×4×4 群系。 */
function readLegacySectionBiomes(level: CompoundTag, sectionY: number): SectionBiomes | undefined {
  const tag = level.value.get('Biomes');
  if (!tag) return undefined;
  const arr = tag.type === 'intArray' ? tag.value : tag.type === 'byteArray' ? tag.value : null;
  if (!arr || (arr.length !== 1024 && arr.length !== 256)) return undefined;
  const palette: string[] = [];
  const byName = new Map<string, number>();
  const indices = new Uint8Array(64);
  const intern = (numId: number): number => {
    const name = legacyBiomeName(numId & 0xff);
    let idx = byName.get(name);
    if (idx === undefined) {
      idx = palette.length;
      byName.set(name, idx);
      palette.push(name);
    }
    return idx;
  };
  if (arr.length === 1024) {
    // 1.15–1.17：4×4×64（y = 0..63，每个 section 占 4 层）
    const baseQy = Math.max(0, Math.min(60, sectionY * 4));
    for (let qy = 0; qy < 4; qy++) {
      for (let qz = 0; qz < 4; qz++) {
        for (let qx = 0; qx < 4; qx++) {
          const id = arr[(baseQy + qy) * 16 + qz * 4 + qx] ?? 1;
          indices[qx + 4 * (qz + 4 * qy)] = intern(id);
        }
      }
    }
  } else {
    // ≤1.14：16×16 2D 列（取每 4×4 格左上角采样）
    for (let qz = 0; qz < 4; qz++) {
      for (let qx = 0; qx < 4; qx++) {
        const id = arr[(qz * 4) * 16 + qx * 4] ?? 1;
        const pi = intern(id);
        for (let qy = 0; qy < 4; qy++) indices[qx + 4 * (qz + 4 * qy)] = pi;
      }
    }
  }
  return { palette, indices };
}

/** 1.18+：`sections[].block_states` + `sections[].biomes` */
function readModernSections(root: CompoundTag): SectionBlocks[] {
  const sections = getList(root, 'sections');
  if (!sections) return [];
  const out: SectionBlocks[] = [];
  for (const s of sections.value) {
    if (s.type !== 'compound') continue;
    const c = s as CompoundTag;
    const biomes = readModernBiomes(c);
    const bs = getCompound(c, 'block_states');
    if (!bs) {
      // 没有 block_states 的 section 纯空气
      out.push({ y: getNumber(c, 'Y', 0), palette: [{ id: AIR }], indices: new Uint16Array(4096), biomes });
      continue;
    }
    const palette = readPalette(bs);
    const data = bs.value.get('data');
    if (!data || data.type !== 'longArray' || palette.length <= 1) {
      const indices = new Uint16Array(4096);
      out.push({ y: getNumber(c, 'Y', 0), palette, indices, biomes });
      continue;
    }
    const bits = bitsForPalette(palette.length);
    out.push({ y: getNumber(c, 'Y', 0), palette, indices: unpackPackedLongs(data.value, bits, 4096), biomes });
  }
  return out;
}

/** 1.13–1.17：`Level.Sections[].Palette` + `BlockStates`（旧版跨 long 打包）。 */
function readLegacySections(root: CompoundTag, dataVersion: number): SectionBlocks[] {
  const level = getCompound(root, 'Level') ?? root;
  const sections = getList(level, 'Sections');
  if (!sections) return [];
  const straddle = dataVersion > 0 && dataVersion < 2529; // 20w17a 之前的打包会跨 long
  const out: SectionBlocks[] = [];
  for (const s of sections.value) {
    if (s.type !== 'compound') continue;
    const c = s as CompoundTag;
    const y = getNumber(c, 'Y', 0);
    const biomes = readLegacySectionBiomes(level, y);
    const palette = readPalette(c, 'Palette');
    const states = c.value.get('BlockStates');
    if (states && states.type === 'longArray') {
      const bits = bitsForPalette(palette.length);
      out.push({ y, palette, indices: unpackPackedLongs(states.value, bits, 4096, straddle), biomes });
      continue;
    }
    const blocks = c.value.get('Blocks');
    if (blocks && blocks.type === 'byteArray') {
      // 1.12 及更早：数字方块 id + Add 高位 + Data 元数据。没有 id→名称表，
      // 统一标成 legacy:<id>，前端会用缺材质占位块显示。
      const add = c.value.get('Add');
      const palette: BlockPaletteEntry[] = [];
      const byId = new Map<number, number>();
      const indices = new Uint16Array(4096);
      for (let i = 0; i < 4096; i++) {
        let id = blocks.value[i] & 0xff;
        if (add && add.type === 'byteArray') {
          const nib = add.value[i >> 1] ?? 0;
          id |= ((i & 1 ? nib >> 4 : nib & 0xf) & 0xf) << 8;
        }
        let pi = byId.get(id);
        if (pi === undefined) {
          pi = palette.length;
          byId.set(id, pi);
          palette.push({ id: `legacy:${id}` });
        }
        indices[i] = pi;
      }
      out.push({ y, palette, indices, biomes });
      continue;
    }
    out.push({ y, palette, indices: new Uint16Array(4096), biomes });
  }
  return out;
}

export function readChunkSections(root: CompoundTag, cx: number, cz: number): ChunkBlocks {
  const dataVersion = getNumber(root, 'DataVersion', 0);
  const modern = getList(root, 'sections');
  const sections = modern ? readModernSections(root) : readLegacySections(root, dataVersion);
  sections.sort((a, b) => a.y - b.y);
  return { cx, cz, sections, dataVersion };
}

/** 该 section 是否全是同一种方块（用于跳过空气、压缩传输）。 */
export function sectionIsUniform(section: SectionBlocks): boolean {
  if (section.palette.length > 1) return false;
  for (let i = 0; i < section.indices.length; i++) if (section.indices[i] !== 0) return false;
  return true;
}

export { isAirId as isAir };
