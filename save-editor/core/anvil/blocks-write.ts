/**
 * 写单个方块（1.18+ 的 `sections[].block_states`）。
 *
 * 只动目标 section 的 palette / data：
 *  - 新方块加到 palette 末尾；位宽不够时用新位宽重打包；
 *  - 需要时创建缺失的 section（在空中放方块）；
 *  - 破坏方块时顺手删掉该坐标的 block entity（否则会留下“幽灵箱子”）。
 */
import { tag, getCompound, getList, getNumber, getString, type CompoundTag, type Tag } from '../nbt/tags.ts';
import { bitsForPalette, unpackPackedLongs, isAirId } from './blocks.ts';

export function packPackedLongs(values: Uint16Array, bits: number): BigInt64Array {
  const perLong = Math.floor(64 / bits);
  const out: bigint[] = [];
  for (let i = 0; i < values.length; i += perLong) {
    let v = 0n;
    for (let j = 0; j < perLong && i + j < values.length; j++) v |= BigInt(values[i + j]) << BigInt(j * bits);
    out.push(BigInt.asIntN(64, v));
  }
  return BigInt64Array.from(out);
}

function propsEqual(a: Tag | undefined, b: Record<string, string> | undefined): boolean {
  const ac = a && a.type === 'compound' ? (a as CompoundTag) : null;
  if (!ac && !b) return true;
  const ak = ac ? [...ac.value.keys()].sort() : [];
  const bk = b ? Object.keys(b).sort() : [];
  if (ak.length !== bk.length) return false;
  for (let i = 0; i < ak.length; i++) {
    if (ak[i] !== bk[i]) return false;
    const av = ac!.value.get(ak[i]);
    if (!av || av.type !== 'string' || av.value !== b![bk[i]]) return false;
  }
  return true;
}

function paletteEntryOf(palette: Tag[], id: string, props?: Record<string, string>): number {
  for (let i = 0; i < palette.length; i++) {
    const e = palette[i];
    if (e.type !== 'compound') continue;
    if (getString(e as CompoundTag, 'Name') !== id) continue;
    if (propsEqual((e as CompoundTag).value.get('Properties'), props)) return i;
  }
  return -1;
}

function makeEntry(id: string, props?: Record<string, string>): CompoundTag {
  const c = tag.compound({ Name: tag.string(id) });
  if (props && Object.keys(props).length) {
    c.value.set('Properties', tag.compound(Object.fromEntries(Object.entries(props).map(([k, v]) => [k, tag.string(v)]))));
  }
  return c;
}

function removeBlockEntity(root: CompoundTag, x: number, y: number, z: number): void {
  const list = getList(root, 'block_entities') ?? getList(getCompound(root, 'Level'), 'TileEntities');
  if (!list) return;
  for (let i = list.value.length - 1; i >= 0; i--) {
    const be = list.value[i];
    if (be.type !== 'compound') continue;
    const c = be as CompoundTag;
    if (getNumber(c, 'x', NaN) === x && getNumber(c, 'y', NaN) === y && getNumber(c, 'z', NaN) === z) {
      list.value.splice(i, 1);
    }
  }
}

/**
 * 把 (x,y,z) 设为 id（`minecraft:air` 即破坏）。
 * @returns 是否真的发生了变化
 */
export function setBlockInChunk(
  root: CompoundTag,
  x: number,
  y: number,
  z: number,
  id: string,
  props?: Record<string, string>,
): boolean {
  const sectionY = Math.floor(y / 16);
  const localX = ((x % 16) + 16) % 16;
  const localY = ((y % 16) + 16) % 16;
  const localZ = ((z % 16) + 16) % 16;

  let sectionsTag = getList(root, 'sections');
  if (!sectionsTag) {
    sectionsTag = tag.list('compound', []);
    root.value.set('sections', sectionsTag);
  }
  const sections = sectionsTag.value;
  let section = sections.find((s) => s.type === 'compound' && getNumber(s as CompoundTag, 'Y', NaN) === sectionY) as
    | CompoundTag
    | undefined;

  if (!section) {
    section = tag.compound({
      Y: tag.byte(sectionY),
      block_states: tag.compound({ palette: tag.list('compound', [makeEntry('minecraft:air')]) }),
    });
    // 按 Y 排序插入，保持与游戏/其他工具一致
    const at = sections.findIndex((s) => s.type === 'compound' && getNumber(s as CompoundTag, 'Y', -999) > sectionY);
    if (at < 0) sections.push(section);
    else sections.splice(at, 0, section);
  }

  let bs = getCompound(section, 'block_states');
  if (!bs) {
    bs = tag.compound({ palette: tag.list('compound', [makeEntry('minecraft:air')]) });
    section.value.set('block_states', bs);
  }
  let paletteTag = getList(bs, 'palette');
  if (!paletteTag) {
    paletteTag = tag.list('compound', [makeEntry('minecraft:air')]);
    bs.value.set('palette', paletteTag);
  }
  const palette = paletteTag.value;

  const beforeLen = palette.length;
  let target = paletteEntryOf(palette, id, props);
  if (target < 0) {
    palette.push(makeEntry(id, props));
    target = palette.length - 1;
  }

  const dataTag = bs.value.get('data');
  const oldBits = bitsForPalette(beforeLen);
  const newBits = bitsForPalette(palette.length);
  const hasData = dataTag && dataTag.type === 'longArray' && dataTag.value.length > 0;
  const indices = hasData ? unpackPackedLongs((dataTag as { value: BigInt64Array }).value, oldBits, 4096) : new Uint16Array(4096);

  const li = localX + (localZ << 4) + (localY << 8);
  if (indices[li] === target && hasData && oldBits === newBits) return false;
  indices[li] = target;

  if (palette.length <= 1) {
    bs.value.delete('data');
  } else {
    bs.value.set('data', { type: 'longArray', value: packPackedLongs(indices, newBits) });
  }

  if (isAirId(id)) removeBlockEntity(root, x, y, z);
  return true;
}
