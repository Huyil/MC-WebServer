/**
 * 玩家数据（`world/playerdata/<uuid>.dat`）读取与编辑。
 *
 * 格式：gzip 压缩的 NBT，**没有** `Data` 包一层（和 level.dat 不同，根就是玩家本体）。
 * 1.20.5+ 与 1.21.x 的玩家文件里物品仍然是 legacy 写法（`Slot` / `Count` / `tag`），
 * 所以可以直接复用容器那套 `readItems` / `writeItems`。
 *
 * 这里只做「读出来给 UI」与「把改过的部分写回去」，其余字段（Brain、attributes、
 * recipeBook 这些又大又脆的东西）原样保留，绝不重建。
 */
import { gzipCompress, gzipDecompress } from '../zlib.ts';
import { parseNbtCompound } from '../nbt/reader.ts';
import { serializeNbt } from '../nbt/writer.ts';
import { getList, getNumber, getString, getCompound, tag, type CompoundTag, type Tag } from '../nbt/tags.ts';
import { readItems, writeItems, type ItemStack } from '../containers/items.ts';
import { readAccessories, scanUnknownItemLists } from './accessories.ts';
import { tagToJ } from '../nbt/json.ts';
import { toSnbt } from '../nbt/snbt.ts';
import { customNameOf } from '../containers/items.ts';

/** 玩家背包槽位语义（1.9+ 的固定布局）。 */
export const PLAYER_SLOTS = {
  /** 快捷栏 0..8 */
  hotbar: [0, 8] as const,
  /** 主背包 9..35 */
  main: [9, 35] as const,
  /** 护甲 36..39（脚/腿/胸/头） */
  armor: [36, 39] as const,
  /** 副手 40 */
  offhand: 40,
  /** 末影箱 0..26（在 EnderItems 里，槽位独立编号） */
  enderChest: 27,
};

/** 2×2 合成格不在 playerdata 里（那是容器菜单的临时状态），这里只列持久化的。 */
export const PLAYER_INVENTORY_SIZE = 41;

export type PlayerSlotKind = 'hotbar' | 'main' | 'armor' | 'offhand' | 'ender';

export interface PlayerSlotInfo {
  slot: number;
  kind: PlayerSlotKind;
  /** 该槽位允许放什么（护甲槽按 id 后缀粗略判断，仅用于 UI 提示） */
  hint?: string;
}

/** 生成 UI 用的槽位表（含空格子）。 */
export function playerSlotLayout(ender = false): PlayerSlotInfo[] {
  if (ender) {
    return Array.from({ length: PLAYER_SLOTS.enderChest }, (_, i) => ({ slot: i, kind: 'ender' as const }));
  }
  const out: PlayerSlotInfo[] = [];
  for (let i = 0; i <= 8; i++) out.push({ slot: i, kind: 'hotbar' });
  for (let i = 9; i <= 35; i++) out.push({ slot: i, kind: 'main' });
  const armorHints = ['boots', 'leggings', 'chestplate', 'helmet'];
  for (let i = 36; i <= 39; i++) out.push({ slot: i, kind: 'armor', hint: armorHints[i - 36] });
  out.push({ slot: 40, kind: 'offhand' });
  return out;
}

export function slotKindOf(slot: number): PlayerSlotKind {
  if (slot >= 0 && slot <= 8) return 'hotbar';
  if (slot >= 9 && slot <= 35) return 'main';
  if (slot >= 36 && slot <= 39) return 'armor';
  if (slot === 40) return 'offhand';
  return 'main';
}

export interface PlayerSummary {
  /** 文件名里的 UUID（不带 .dat） */
  uuid: string;
  /** NBT 里的 UUID（int[4] → 带连字符的字符串） */
  nbtUuid: string | null;
  /** 显示名：优先 usercache.json / 存档里的已知名字，否则 UUID 前缀 */
  name: string | null;
  dataVersion: number;
  health: number | null;
  foodLevel: number | null;
  xpLevel: number | null;
  xpTotal: number | null;
  score: number | null;
  gameType: number | null;
  dimension: string | null;
  pos: [number, number, number] | null;
  selectedSlot: number | null;
  /** 背包（Inventory）里非空物品数 */
  inventoryCount: number;
  /** 末影箱（EnderItems）里非空物品数 */
  enderCount: number;
  /** 文件字节数 / 修改时间 */
  bytes: number;
  mtimeMs: number | null;
  /** 有没有 .dat_old 备份 */
  hasOld: boolean;
}

/** 服务端下发给前端的物品视图（比 core 的 ItemStack 多带 SNBT / 树）。 */
export interface PlayerItemView extends ItemStack {
  /** 物品 NBT 的 SNBT（null = 没有 NBT） */
  dataSnbt: string | null;
  /** 物品 NBT 的 JTag 树（前端 NBT 编辑器直接吃） */
  dataTree: unknown | null;
  /** 自定义名（display.Name 的纯文本） */
  customName: string | null;
}

export interface PlayerDetail extends PlayerSummary {
  /** 背包物品（含 slot 0..40） */
  inventory: PlayerItemView[];
  /** 末影箱物品（slot 0..26） */
  enderItems: PlayerItemView[];
  /** 模组饰品槽（Curios 等）：可能为空数组，available 说明有没有 */
  accessories: Omit<import('./accessories.ts').AccessoryData, 'groups'> & {
    groups: (Omit<import('./accessories.ts').AccessorySlotGroup, 'items'> & { items: PlayerItemView[] })[];
  };
  /** 其它模组容器（未识别模组里长得像物品列表的），只读展示 */
  extraContainers: { path: string; items: PlayerItemView[] }[];
  /** 物品格式（玩家文件通常是 legacy） */
  format: 'legacy' | 'components';
  /** 顶层可编辑标量字段（给 UI 做快捷编辑） */
  fields: { key: string; type: string; value: string }[];
  /** abilities 子树的 JTag（飞行/建造等） */
  abilities: Tag | null;
  /** 完整 SNBT（只读展示 / 复制） */
  snbt: string;
  /** 完整 NBT 树（JTag）：NBT 页面直接编辑这棵树 */
  tree: unknown;
}

/** int[4] UUID → 标准 8-4-4-4-12 字符串。 */
export function uuidFromIntArray(arr: ArrayLike<number> | undefined): string | null {
  if (!arr || arr.length !== 4) return null;
  const hex = Array.from(arr)
    .map((n) => (n >>> 0).toString(16).padStart(8, '0'))
    .join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 标准 UUID 字符串 → int[4]（写回 UUID 字段用）。 */
export function uuidToIntArray(uuid: string): number[] | null {
  const clean = uuid.replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(clean)) return null;
  const out: number[] = [];
  for (let i = 0; i < 32; i += 8) {
    const v = Number.parseInt(clean.slice(i, i + 8), 16);
    out.push(v > 0x7fffffff ? v - 0x100000000 : v);
  }
  return out;
}

function isGzip(buf: Uint8Array): boolean {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

/** 解压 + 解 NBT（playerdata 是裸 NBT，没有 Data 包装）。 */
export function parsePlayerDat(buf: Uint8Array): { root: CompoundTag; wasGzip: boolean } {
  const wasGzip = isGzip(buf);
  const raw = wasGzip ? gzipDecompress(buf) : buf;
  const { root } = parseNbtCompound(new Uint8Array(raw));
  return { root, wasGzip };
}

/**
 * 序列化回 `.dat` 字节。
 * 原文件是 gzip 就写 gzip（Minecraft 读得懂两种，但保持原样最安全）。
 */
export function serializePlayerDat(root: CompoundTag, wasGzip = true): Uint8Array {
  // 玩家文件的根名是空字符串（和 chunk 一样）
  const raw = serializeNbt('', root);
  return wasGzip ? gzipCompress(raw) : raw;
}

function posOf(root: CompoundTag): [number, number, number] | null {
  const list = getList(root, 'Pos');
  if (!list || list.value.length < 3) return null;
  const nums = list.value.map((t) => (typeof t.value === 'number' ? t.value : 0));
  return [Math.round(nums[0] * 100) / 100, Math.round(nums[1] * 100) / 100, Math.round(nums[2] * 100) / 100];
}

/** 从根 compound 抽摘要（不需要完整 SNBT，列表页用）。 */
/**
 * 玩家的背包列表键名是 `Inventory` / `EnderItems`，而 `readItems` 认的是 `Items`。
 * 这里包一层临时 compound 复用同一个 reader（不复制数据，只换键名）。
 */
export function listAsItems(list: ReturnType<typeof getList>): CompoundTag {
  return { type: 'compound', value: new Map([['Items', list ?? tag.list('compound', [])]]) } as CompoundTag;
}

export function summarizePlayer(
  root: CompoundTag,
  meta: { uuid: string; bytes: number; mtimeMs: number | null; hasOld: boolean; name?: string | null },
): PlayerSummary {
  const dv = getNumber(root, 'DataVersion', 0);
  const inv = readItems(listAsItems(getList(root, 'Inventory')), dv);
  const ender = readItems(listAsItems(getList(root, 'EnderItems')), dv);
  const nbtUuid = uuidFromIntArray(root.value.get('UUID')?.value as Int32Array | undefined);
/** 浮点字段收敛到 2 位小数：`18.16666603088379` 这种 float 噪声不该出现在 UI 上。 */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

  return {
    uuid: meta.uuid,
    nbtUuid,
    name: meta.name ?? null,
    dataVersion: getNumber(root, 'DataVersion', 0),
    health: root.value.has('Health') ? round2(getNumber(root, 'Health', 20)) : null,
    foodLevel: root.value.has('foodLevel') ? round2(getNumber(root, 'foodLevel', 20)) : null,
    xpLevel: root.value.has('XpLevel') ? getNumber(root, 'XpLevel', 0) : null,
    xpTotal: root.value.has('XpTotal') ? getNumber(root, 'XpTotal', 0) : null,
    score: root.value.has('Score') ? getNumber(root, 'Score', 0) : null,
    gameType: root.value.has('playerGameType') ? getNumber(root, 'playerGameType', 0) : null,
    dimension: root.value.has('Dimension') ? getString(root, 'Dimension', '') : null,
    pos: posOf(root),
    selectedSlot: root.value.has('SelectedItemSlot') ? getNumber(root, 'SelectedItemSlot', 0) : null,
    inventoryCount: inv.items.length,
    enderCount: ender.items.length,
    bytes: meta.bytes,
    mtimeMs: meta.mtimeMs,
    hasOld: meta.hasOld,
  };
}

/** 顶层标量字段（给 UI 做「快捷编辑」表格，避免所有东西都去 NBT 树里翻）。 */
const SUMMARY_FIELDS = [
  'Health',
  'foodLevel',
  'foodSaturationLevel',
  'XpLevel',
  'XpTotal',
  'XpP',
  'Score',
  'playerGameType',
  'SelectedItemSlot',
  'Air',
  'Fire',
  'Invulnerable',
  'FallFlying',
  'Dimension',
] as const;

export function playerFields(root: CompoundTag): { key: string; type: string; value: string }[] {
  const out: { key: string; type: string; value: string }[] = [];
  for (const key of SUMMARY_FIELDS) {
    const t = root.value.get(key);
    if (!t) continue;
    out.push({ key, type: t.type, value: formatScalar(t) });
  }
  return out;
}

function formatScalar(t: Tag): string {
  if (t.type === 'compound' || t.type === 'list') return `(${t.type})`;
  if (t.type === 'byteArray' || t.type === 'intArray' || t.type === 'longArray') {
    const arr = t.value as ArrayLike<unknown>;
    return `[${arr.length}]`;
  }
  if (typeof t.value === 'bigint') return t.value.toString();
  return String(t.value);
}

/** ItemStack → 前端视图（补 SNBT / 树 / 自定义名）。 */
export function toItemView(i: ItemStack): PlayerItemView {
  return {
    ...i,
    dataSnbt: i.data ? toSnbt(i.data, { pretty: true, maxArray: 64 }) : null,
    dataTree: i.data ? tagToJ(i.data) : null,
    customName: i.data ? customNameOf(i) : null,
  };
}

/** 从完整 root 组出详情。 */
export function describePlayer(
  root: CompoundTag,
  meta: { uuid: string; bytes: number; mtimeMs: number | null; hasOld: boolean; name?: string | null },
  snbt: string,
): PlayerDetail {
  const summary = summarizePlayer(root, meta);
  const dv = summary.dataVersion;
  const inv = readItems(listAsItems(getList(root, 'Inventory')), dv);
  const ender = readItems(listAsItems(getList(root, 'EnderItems')), dv);
  return {
    ...summary,
    inventory: inv.items.map(toItemView),
    enderItems: ender.items.map(toItemView),
    accessories: (() => {
      const acc = readAccessories(root, dv);
      return {
        ...acc,
        groups: acc.groups.map((g) => ({ ...g, items: g.items.map(toItemView) })),
      };
    })(),
    extraContainers: scanUnknownItemLists(root, dv).map((c) => ({ ...c, items: c.items.map(toItemView) })),
    format: inv.format ?? ender.format ?? 'legacy',
    fields: playerFields(root),
    abilities: getCompound(root, 'abilities') ?? null,
    tree: tagToJ(root),
    snbt,
  };
}

/**
 * 把改过的背包写回 root。
 *
 * 只替换 `Inventory` / `EnderItems` 这两个列表；其它字段（Brain、attributes、
 * recipeBook、NeoForgeData…）原样保留。
 */
export function applyPlayerInventory(
  root: CompoundTag,
  inv: ItemStack[] | undefined,
  ender?: ItemStack[],
  dataVersion?: number,
): void {
  // inv 传 undefined = 不动背包（只改末影箱时必须这样，否则会把背包清空）
  if (inv) {
    const invRoot = listAsItems(getList(root, 'Inventory'));
    writeItems(invRoot, inv, { formatHint: 'legacy', dataVersion });
    const nextInv = invRoot.value.get('Items');
    if (nextInv) root.value.set('Inventory', nextInv);
  }

  if (ender) {
    const enderRoot = listAsItems(getList(root, 'EnderItems'));
    writeItems(enderRoot, ender, { formatHint: 'legacy', dataVersion });
    const nextEnder = enderRoot.value.get('Items');
    if (nextEnder) root.value.set('EnderItems', nextEnder);
  }
}

/** 单字段写入（数字/字符串/布尔），保持原有 tag 类型。 */
export function setPlayerScalar(root: CompoundTag, key: string, raw: string): boolean {
  const cur = root.value.get(key);
  if (!cur) return false;
  const text = raw.trim();
  switch (cur.type) {
    case 'byte': {
      const v = Number(text);
      if (!Number.isFinite(v)) return false;
      root.value.set(key, tag.byte(Math.max(-128, Math.min(127, Math.round(v)))));
      return true;
    }
    case 'short': {
      const v = Number(text);
      if (!Number.isFinite(v)) return false;
      root.value.set(key, tag.short(Math.max(-32768, Math.min(32767, Math.round(v)))));
      return true;
    }
    case 'int': {
      const v = Number(text);
      if (!Number.isFinite(v)) return false;
      root.value.set(key, tag.int(Math.round(v)));
      return true;
    }
    case 'long': {
      if (!/^-?\d+$/.test(text)) return false;
      root.value.set(key, tag.long(BigInt(text)));
      return true;
    }
    case 'float': {
      const v = Number(text);
      if (!Number.isFinite(v)) return false;
      root.value.set(key, tag.float(v));
      return true;
    }
    case 'double': {
      const v = Number(text);
      if (!Number.isFinite(v)) return false;
      root.value.set(key, tag.double(v));
      return true;
    }
    case 'string': {
      root.value.set(key, tag.string(text));
      return true;
    }
    default:
      return false;
  }
}
