/**
 * 容器扫描：chunk NBT → 容器记录。
 *
 * 只解析「有 block_entities / entities 的 chunk」，并且先用字节预筛，
 * 避免为了找一个箱子把 2.5GB 存档全解一遍（PLAN §5.1）。
 */
import { getCompound, getList, getNumber, getString, type CompoundTag, type ListTag, type Tag } from '../nbt/tags.ts';
import { classifyContainer } from './types.ts';
import { customNameOf, itemDataSummary, readItems, type ItemFormat, type ItemStack } from './items.ts';

export interface ContainerItemPreview {
  slot: number;
  id: string;
  count: number;
  customName?: string;
  badges?: string[];
}

export interface ContainerRecord {
  /** 全局唯一：dim|kind|x,y,z */
  key: string;
  kind: 'block' | 'entity';
  /** 原始方块实体/实体 id */
  id: string;
  type: string;
  label: string;
  slots: number;
  columns: number;
  known: boolean;
  dim: string;
  regionName: string;
  chunkX: number;
  chunkZ: number;
  index: number;
  pos: [number, number, number];
  customName?: string;
  itemCount: number;
  format: ItemFormat;
  preview: ContainerItemPreview[];
  /** 该 chunk 的数据版本，编辑时用于格式兜底 */
  dataVersion: number;
}

export interface ChunkScan {
  index: number;
  cx: number;
  cz: number;
  present: boolean;
  status: string;
  dataVersion: number;
  containers: ContainerRecord[];
  blockEntities: number;
  entities: number;
  error?: string;
}

export interface ScanContext {
  dim: string;
  regionName: string;
  chunkX: number;
  chunkZ: number;
  /** 区内索引 0..1023（写回时定位用） */
  index: number;
}

const CONTAINER_ENTITY_HINT = /chest_minecart|hopper_minecart|donkey|mule|llama|storage|inventory|backpack|crate/i;

function numericPos(v: Tag | undefined): [number, number, number] | null {
  if (!v) return null;
  if (v.type === 'intArray' && v.value.length >= 3) return [v.value[0], v.value[1], v.value[2]];
  if (v.type === 'list' && v.value.length >= 3) {
    const nums = v.value.map((x) => (x.type === 'double' || x.type === 'float' || x.type === 'int' ? x.value : NaN));
    if (nums.every((n) => Number.isFinite(n))) return [nums[0], nums[1], nums[2]];
  }
  return null;
}

/**
 * 扫描单个 chunk 根 compound。
 *
 * 兼容两种布局：
 *  - 1.18+：根上 `block_entities` / `entities`
 *  - 1.17-：`Level.TileEntities` / `Level.Entities`
 */
export function scanChunkRoot(root: CompoundTag, ctx: ScanContext): ChunkScan {
  const dataVersion = getNumber(root, 'DataVersion', 0);
  const status = getString(root, 'Status', '');
  const level = getCompound(root, 'Level');

  const blockEntities = getList(root, 'block_entities') ?? (level ? getList(level, 'TileEntities') : undefined);
  const entities = getList(root, 'entities') ?? (level ? getList(level, 'Entities') : undefined);

  const containers: ContainerRecord[] = [];
  const beCount = blockEntities?.value.length ?? 0;
  const entCount = entities?.value.length ?? 0;

  for (const beTag of blockEntities?.value ?? []) {
    if (beTag.type !== 'compound') continue;
    const be = beTag as CompoundTag;
    const id = getString(be, 'id');
    if (!id) continue;
    const itemsTag = be.value.get('Items');
    if (!itemsTag || itemsTag.type !== 'list') continue;

    const parsed = readItems(be, dataVersion);
    if (parsed.items.length === 0 && parsed.airCount === 0) {
      // 有 Items 但全空：仍然收录（用户可能想往里放东西）
    }
    const pos = listOrArrayPos(be) ?? [ctx.chunkX * 16, 0, ctx.chunkZ * 16];
    const maxSlot = parsed.items.reduce((m, i) => Math.max(m, i.slot), -1);
    const ct = classifyContainer(id, 'block', maxSlot);
    containers.push(makeRecord({ ctx, kind: 'block', id, pos, ct, parsed, dataVersion }));
  }

  for (const entTag of entities?.value ?? []) {
    if (entTag.type !== 'compound') continue;
    const ent = entTag as CompoundTag;
    const id = getString(ent, 'id');
    if (!id) continue;
    const itemsTag = ent.value.get('Items');
    const hasItems = !!itemsTag && itemsTag.type === 'list';
    if (!hasItems && !CONTAINER_ENTITY_HINT.test(id)) continue;
    if (!hasItems) continue; // v0.1：只处理真正带 Items 的实体容器

    const parsed = readItems(ent, dataVersion);
    const posF = numericPos(ent.value.get('Pos'));
    if (!posF) continue;
    const pos: [number, number, number] = [Math.floor(posF[0]), Math.floor(posF[1]), Math.floor(posF[2])];
    const maxSlot = parsed.items.reduce((m, i) => Math.max(m, i.slot), -1);
    const ct = classifyContainer(id, 'entity', maxSlot);
    containers.push(makeRecord({ ctx, kind: 'entity', id, pos, ct, parsed, dataVersion }));
  }

  return {
    index: ctx.index,
    cx: ctx.chunkX,
    cz: ctx.chunkZ,
    present: true,
    status,
    dataVersion,
    containers,
    blockEntities: beCount,
    entities: entCount,
  };
}

/** 方块实体坐标既可能是 x/y/z 三个 int，也可能是 Pos。 */
function listOrArrayPos(be: CompoundTag): [number, number, number] | null {
  if (be.value.has('x') && be.value.has('y') && be.value.has('z')) {
    return [getNumber(be, 'x'), getNumber(be, 'y'), getNumber(be, 'z')];
  }
  return numericPos(be.value.get('x'));
}

function makeRecord(args: {
  ctx: ScanContext;
  kind: 'block' | 'entity';
  id: string;
  pos: [number, number, number];
  ct: ReturnType<typeof classifyContainer>;
  parsed: ReturnType<typeof readItems>;
  dataVersion: number;
}): ContainerRecord {
  const { ctx, kind, id, pos, ct, parsed, dataVersion } = args;
  const customName = firstCustomName(parsed.items) ?? undefined;
  const preview: ContainerItemPreview[] = parsed.items.slice(0, 6).map((it) => ({
    slot: it.slot,
    id: it.id,
    count: it.count,
    customName: customNameOf(it) ?? undefined,
    badges: itemDataSummary(it),
  }));
  return {
    key: containerKey(ctx.dim, kind, pos),
    kind,
    id,
    type: ct.type,
    label: ct.label,
    slots: ct.slots,
    columns: ct.columns,
    known: ct.known,
    dim: ctx.dim,
    regionName: ctx.regionName,
    chunkX: ctx.chunkX,
    chunkZ: ctx.chunkZ,
    index: ctx.index,
    pos,
    customName,
    itemCount: parsed.items.length,
    format: parsed.format ?? 'legacy',
    preview,
    dataVersion,
  };
}

function firstCustomName(items: ItemStack[]): string | null {
  // 容器名来自方块实体的 CustomName，不在物品里；这里给列表一个「有自定义名物品」的提示
  for (const it of items) {
    const n = customNameOf(it);
    if (n) return n;
  }
  return null;
}

export function containerKey(dim: string, kind: 'block' | 'entity', pos: [number, number, number]): string {
  return `${dim}|${kind}|${pos[0]},${pos[1]},${pos[2]}`;
}

export interface ContainerDetail {
  record: ContainerRecord;
  items: ItemStack[];
  /** 写回时使用的物品格式 */
  format: ItemFormat;
  /** 方块实体/实体自身的 compound 字段（不含 Items），用于 UI 展示 */
  fields: { key: string; type: string; value: string }[];
  /** 容器 CustomName（方块实体上的） */
  customName: string | null;
  /** 完整 SNBT（编辑用） */
  snbt: string;
  /** 可编辑子树（容器全部字段），供树编辑器使用 */
  subtree: CompoundTag;
  /** 只读字段（坐标 / id / Pos 等，写回时由服务端固定） */
  lockedKeys: string[];
}

/** 从 chunk 根里按坐标找回容器 compound，并读出 items。 */
export function findContainerInChunk(
  root: CompoundTag,
  kind: 'block' | 'entity',
  pos: [number, number, number],
): CompoundTag | null {
  const level = getCompound(root, 'Level');
  const blockEntities = getList(root, 'block_entities') ?? (level ? getList(level, 'TileEntities') : undefined);
  const entities = getList(root, 'entities') ?? (level ? getList(level, 'Entities') : undefined);
  const list: ListTag | undefined = kind === 'block' ? blockEntities : entities;
  for (const entry of list?.value ?? []) {
    if (entry.type !== 'compound') continue;
    const c = entry as CompoundTag;
    const p =
      kind === 'block'
        ? c.value.has('x')
          ? ([getNumber(c, 'x'), getNumber(c, 'y'), getNumber(c, 'z')] as [number, number, number])
          : null
        : (() => {
            const v = numericPos(c.value.get('Pos'));
            return v ? ([Math.floor(v[0]), Math.floor(v[1]), Math.floor(v[2])] as [number, number, number]) : null;
          })();
    if (!p) continue;
    if (p[0] === pos[0] && p[1] === pos[1] && p[2] === pos[2]) return c;
  }
  return null;
}
