/**
 * 方块实体（block_entities）读写：箱子/告示牌/熔炉等方块上的 NBT。
 *
 * 区块里的 `block_entities` 是 compound 列表，每个元素带 x/y/z/id。
 * 这里只做「按坐标找 / 新增 / 替换 / 删除」，不解释具体方块实体的结构。
 */
import { get, getList, getNumber, getString, tag, type CompoundTag, type ListTag } from '../nbt/tags.ts';
import { parseSnbt, toSnbt } from '../nbt/snbt.ts';

export interface BlockEntityRecord {
  x: number;
  y: number;
  z: number;
  /** 方块实体 id（通常与方块 id 相同，如 minecraft:chest） */
  id: string;
  /** 原始 SNBT（含 x/y/z/id），编辑/分组都靠它 */
  snbt: string;
  tag: CompoundTag;
}

function posOf(entity: CompoundTag): { x: number; y: number; z: number } | null {
  const x = getNumber(entity, 'x', NaN);
  const y = getNumber(entity, 'y', NaN);
  const z = getNumber(entity, 'z', NaN);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return { x: Math.trunc(x), y: Math.trunc(y), z: Math.trunc(z) };
}

export function blockEntityList(root: CompoundTag): ListTag | undefined {
  return getList(root, 'block_entities');
}

export function readBlockEntities(root: CompoundTag): BlockEntityRecord[] {
  const list = blockEntityList(root);
  if (!list) return [];
  const out: BlockEntityRecord[] = [];
  for (const item of list.value) {
    if (item.type !== 'compound') continue;
    const pos = posOf(item);
    if (!pos) continue;
    out.push({ ...pos, id: getString(item, 'id', ''), snbt: toSnbt(item, { pretty: false }), tag: item });
  }
  return out;
}

export function findBlockEntity(root: CompoundTag, x: number, y: number, z: number): CompoundTag | null {
  const list = blockEntityList(root);
  if (!list) return null;
  for (const item of list.value) {
    if (item.type !== 'compound') continue;
    const pos = posOf(item);
    if (pos && pos.x === x && pos.y === y && pos.z === z) return item;
  }
  return null;
}

function ensureList(root: CompoundTag): ListTag {
  let list = blockEntityList(root);
  if (!list) {
    list = tag.list('compound', []);
    root.value.set('block_entities', list);
  }
  return list;
}

/** 写入/替换一个方块实体；返回是否真的改了。 */
export function upsertBlockEntity(root: CompoundTag, x: number, y: number, z: number, id: string, entity: CompoundTag): boolean {
  // 固定坐标与 id，避免用户 SNBT 里带了错误的坐标
  entity.value.set('x', tag.int(x));
  entity.value.set('y', tag.int(y));
  entity.value.set('z', tag.int(z));
  if (!get(entity, 'id') || entity.value.get('id')?.type !== 'string') entity.value.set('id', tag.string(id));
  const list = ensureList(root);
  for (let i = 0; i < list.value.length; i++) {
    const item = list.value[i];
    if (item.type !== 'compound') continue;
    const pos = posOf(item);
    if (!pos || pos.x !== x || pos.y !== y || pos.z !== z) continue;
    // 无变化就不算改动
    if (toSnbt(item, { pretty: false }) === toSnbt(entity, { pretty: false })) return false;
    list.value[i] = entity;
    return true;
  }
  list.value.push(entity);
  return true;
}

export function removeBlockEntity(root: CompoundTag, x: number, y: number, z: number): boolean {
  const list = blockEntityList(root);
  if (!list) return false;
  for (let i = 0; i < list.value.length; i++) {
    const item = list.value[i];
    if (item.type !== 'compound') continue;
    const pos = posOf(item);
    if (!pos || pos.x !== x || pos.y !== y || pos.z !== z) continue;
    list.value.splice(i, 1);
    return true;
  }
  return false;
}

/** 把一段 SNBT 变成 compound；用于新增/编辑方块实体。 */
export function parseBlockEntitySnbt(snbt: string): CompoundTag {
  const parsed = parseSnbt(snbt);
  if (parsed.type !== 'compound') throw new Error('方块 NBT 必须是 compound（以 { 开头）');
  return parsed;
}

/** 给调用方用：diff 时比较 NBT 是否变化。 */
export function blockEntitySnbtMap(root: CompoundTag): Map<string, string> {
  const map = new Map<string, string>();
  for (const e of readBlockEntities(root)) map.set(`${e.x},${e.y},${e.z}`, e.snbt);
  return map;
}
