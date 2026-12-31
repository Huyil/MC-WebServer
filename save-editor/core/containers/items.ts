/**
 * 物品归一化：同时兼容 1.20.1（legacy）与 1.20.5+（components）。
 *
 * 铁律（PLAN §4.2）：
 *  - 只改 `Items`，不改容器里的其它节点；
 *  - 保持原格式写回，绝不在同一个容器里混写 Count/tag 与 count/components；
 *  - 未识别字段原样保留（模组自定义 NBT）。
 */
import { tag, type CompoundTag, type ListTag, type Tag } from '../nbt/tags.ts';

export type ItemFormat = 'legacy' | 'components';

export interface ItemStack {
  slot: number;
  id: string;
  count: number;
  /** legacy: tag / components: components（可能不存在） */
  data?: Tag;
  format: ItemFormat;
  /** 原始 compound（编辑时保留未识别字段） */
  raw?: CompoundTag;
  /** 调用方是否显式提供了 data（用于区分「没改 NBT」和「清空 NBT」） */
  dataProvided?: boolean;
  /**
   * `dataProvided` 的同义字段（HTTP 层用这个名字）。
   * 两者任一为 true 都表示「这件物品的 NBT 由调用方决定，没有就删掉」。
   */
  clearData?: boolean;
}

export interface ItemsReadResult {
  items: ItemStack[];
  /** 空容器且无法从内容判断格式时为 null，由 DataVersion 兜底 */
  format: ItemFormat | null;
  listTag?: ListTag;
  /** Items 中存在但 id 为 air / 空字符串的脏数据数量 */
  airCount: number;
}

export interface ItemWriteOptions {
  /** 容器没有 Items 或 Items 为空时用于决定写哪种格式 */
  formatHint: ItemFormat;
  /** 容器数据版本，用于更准确判定格式 */
  dataVersion?: number;
}

const LEGACY_KEYS = ['Slot', 'Count', 'tag'] as const;

/** 依据 DataVersion 推断物品格式（3837 = 1.20.5，物品改为 components）。 */
export function formatFromDataVersion(dataVersion: number | undefined): ItemFormat {
  return dataVersion !== undefined && dataVersion >= 3837 ? 'components' : 'legacy';
}

/**
 * 判断物品用的是哪套键名。
 *
 * ⚠️ 现实里**存在混合写法**：实测 1.21.1 的 `playerdata/*.dat` 里，槽位键是 `Slot`
 * （大写，1.20.1 的写法），数量键是 `count`（小写，1.20.5+ 的写法），NBT 键是
 * `components`。所以不能「整条记录只认一套」——那会把 5 件物品全判成空气。
 * 这里按字段各自解析，返回值只表示「这条记录主要属于哪套」，用于写回时选键名。
 */
function itemFormatOf(compound: CompoundTag): ItemFormat {
  const legacyScore =
    (compound.value.has('Count') ? 1 : 0) + (compound.value.has('Slot') ? 1 : 0) + (compound.value.has('tag') ? 1 : 0);
  const modernScore =
    (compound.value.has('count') ? 1 : 0) +
    (compound.value.has('slot') ? 1 : 0) +
    (compound.value.has('components') ? 1 : 0);
  return modernScore > legacyScore ? 'components' : 'legacy';
}

/** 槽位键：`Slot`（legacy）或 `slot`（components），谁在就用谁。 */
function readSlotAny(compound: CompoundTag): number {
  for (const key of ['Slot', 'slot']) {
    const v = compound.value.get(key);
    if (v && (v.type === 'byte' || v.type === 'int' || v.type === 'short')) return v.value;
  }
  return -1;
}

/** 数量键：`Count`（legacy）或 `count`（components），谁在就用谁。 */
function readCountAny(compound: CompoundTag): number {
  for (const key of ['Count', 'count']) {
    const v = compound.value.get(key);
    if (v && (v.type === 'byte' || v.type === 'int' || v.type === 'short')) return v.value;
  }
  return 0;
}

/** NBT 数据键：`tag`（legacy）或 `components`（components）。 */
function readDataAny(compound: CompoundTag): { data: Tag | undefined; format: ItemFormat } {
  const legacy = compound.value.get('tag');
  if (legacy) return { data: legacy, format: 'legacy' };
  const modern = compound.value.get('components');
  if (modern) return { data: modern, format: 'components' };
  return { data: undefined, format: itemFormatOf(compound) };
}

export function readItems(container: CompoundTag, dataVersion?: number): ItemsReadResult {
  const itemsTag = container.value.get('Items');
  if (!itemsTag || itemsTag.type !== 'list') {
    return { items: [], format: null, airCount: 0 };
  }
  const list = itemsTag as ListTag;
  const items: ItemStack[] = [];
  let format: ItemFormat | null = null;
  let airCount = 0;
  for (const entry of list.value) {
    if (entry.type !== 'compound') continue;
    const c = entry as CompoundTag;
    // 逐字段解析，兼容 1.21.x 的混合写法（Slot + count + components）
    const slot = readSlotAny(c);
    const id = stringOf(c.value.get('id'));
    const count = readCountAny(c);
    if (!id || id === 'minecraft:air' || count <= 0) {
      airCount++;
      continue;
    }
    const { data, format: f } = readDataAny(c);
    format ??= f;
    items.push({
      slot: slot >= 0 ? slot : 0,
      id,
      count,
      data,
      format: f,
      raw: c,
    });
  }
  items.sort((a, b) => a.slot - b.slot);
  return { items, format: format ?? (dataVersion !== undefined ? formatFromDataVersion(dataVersion) : null), listTag: list, airCount };
}

function stringOf(v: Tag | undefined): string {
  return v && v.type === 'string' ? v.value : '';
}

/**
 * 把 items 写回容器的 `Items`。
 *
 * - 复用传入的 `raw` compound：保留模组字段（例如 AE2 的存储组件、Create 的 filter）。
 * - 新物品用最小 compound 构造。
 * - `count <= 0` 视为删除该槽。
 */
export function writeItems(container: CompoundTag, items: ItemStack[], opts: ItemWriteOptions): void {
  // 兜底格式：新建的物品用它
  const fallbackFormat: ItemFormat = opts.formatHint ?? formatFromDataVersion(opts.dataVersion);

  const listValue: Tag[] = [];
  const seen = new Set<number>();
  const sorted = [...items].sort((a, b) => a.slot - b.slot);
  for (const item of sorted) {
    if (item.count <= 0) continue;
    if (item.slot < 0) throw new Error(`物品槽位非法：${item.slot}（${item.id}）`);
    if (seen.has(item.slot)) throw new Error(`槽位重复：${item.slot}`);
    seen.add(item.slot);
    // ⚠️ 每件物品用它**自己**的格式，不能拿整批统一的 format。
    // 实测 1.21.1 的 playerdata 是混合的：slot 0 用 components、slot 1..N 用 legacy。
    // 以前用「第一个有 raw 的物品」的格式套全批，导致 slot 0 的 components
    // 被当成 tag 处理 —— 清空 NBT 时删错了键（原 NBT 保留），
    // 写回时还会把 components 当成 legacy 删掉再补个 tag。
    const itemFormat: ItemFormat = item.raw ? item.format : (item.format ?? fallbackFormat);
    listValue.push(buildItem(item, itemFormat));
  }

  const list: ListTag = { type: 'list', elementType: 'compound', value: listValue };
  // 保留 Items 在原 compound 中的**位置**（Map 顺序影响序列化字节，但只重排 Items 自身）
  container.value.set('Items', list);
}

function buildItem(item: ItemStack, format: ItemFormat): Tag {
  const raw = item.raw ? (item.raw as CompoundTag) : tag.compound();
  const c: CompoundTag = raw;

  /**
   * 键名按「原物品实际用了哪个」决定，而不是按整批的 format 决定。
   *
   * 实测 1.21.1 的 playerdata 是**混合**的：`{count:int, Slot:byte, components:{...}}`
   * —— 数量键是 1.20.5+ 的 `count`，槽位键却还是 1.20.1 的 `Slot`。
   * 以前一律按 format 选键名，会把 `Slot` 删掉改写成小写 `slot`，
   * 结果游戏读不到槽位、物品“消失”。
   */
  const hasSlotUpper = c.value.has('Slot');
  const hasSlotLower = c.value.has('slot');
  const hasCountUpper = c.value.has('Count');
  const hasCountLower = c.value.has('count');
  const slotKey = hasSlotUpper ? 'Slot' : hasSlotLower ? 'slot' : format === 'legacy' ? 'Slot' : 'slot';
  // 数量键要按**原物品实际用的那个**优先（大小写各自独立判断），
  // 否则混合格式的物品会被「规范化」成另一种写法，字节和游戏语义都会变。
  const countKey = hasCountUpper ? 'Count' : hasCountLower ? 'count' : format === 'legacy' ? 'Count' : 'count';
  // 数据键：原物品有哪个就用哪个（两个都有时以 format 为准，避免同时留着）
  const hasTag = c.value.has('tag');
  const hasComponents = c.value.has('components');
  const dataKey = hasTag && !hasComponents ? 'tag' : hasComponents && !hasTag ? 'components' : format === 'legacy' ? 'tag' : 'components';
  // 需要清掉的「另一个」数据键
  const otherDataKey = dataKey === 'tag' ? 'components' : 'tag';

  c.value.set('id', tag.string(item.id));

  // 槽位：保持原 tag 类型（byte 就写 byte，int 就写 int）
  const slotTag = c.value.get(slotKey);
  if (slotTag && slotTag.type === 'byte') c.value.set(slotKey, tag.byte(item.slot));
  else if (slotTag && slotTag.type === 'short') c.value.set(slotKey, tag.short(item.slot));
  else if (slotTag && slotTag.type === 'int') c.value.set(slotKey, tag.int(item.slot));
  else c.value.set(slotKey, format === 'legacy' ? tag.byte(item.slot) : tag.int(item.slot));

  // 数量：同理保持原类型；byte 语义下 >127 截断（原版上限）
  const countTag = c.value.get(countKey);
  if (countTag && countTag.type === 'byte') c.value.set(countKey, tag.byte(Math.min(127, item.count)));
  else if (countTag && countTag.type === 'short') c.value.set(countKey, tag.short(item.count));
  else if (countTag && countTag.type === 'int') c.value.set(countKey, tag.int(item.count));
  else c.value.set(countKey, format === 'legacy' ? tag.byte(Math.min(127, item.count)) : tag.int(item.count));

  // 把「另一种槽位/数量键」清掉，避免同一个物品同时有两个槽位键
  if (slotKey === 'Slot') c.value.delete('slot');
  else c.value.delete('Slot');
  if (countKey === 'Count') c.value.delete('count');
  else c.value.delete('Count');

  // 「显式清空」优先级最高：调用方说了不要 NBT，就不能因为 item.data 里
  // 还残留着反序列化时的旧值而把它写回去（前端只置空 dataSnbt 时就是这样）。
  if (item.dataProvided || item.clearData) {
    if (item.data) {
      if (item.data.type !== 'compound') throw new Error(`物品 ${item.id} 的 ${dataKey} 必须是 compound`);
      c.value.set(dataKey, item.data);
      c.value.delete(otherDataKey);
    } else {
      // 两个键都清：混合格式的物品可能只用了其中一个
      c.value.delete('tag');
      c.value.delete('components');
    }
  } else if (item.data) {
    if (item.data.type !== 'compound') throw new Error(`物品 ${item.id} 的 ${dataKey} 必须是 compound`);
    c.value.set(dataKey, item.data);
    c.value.delete(otherDataKey);
  }
  // 否则：没提供 data 且没声明 dataProvided = 调用方不关心 NBT，
  // 必须保留 raw 里原有的 tag/components。
  //
  // 这里曾经是无条件删除，导致「只改数量」的物品把 NBT 一起丢了
  // （附魔、自定义名、AE2 绑定网络全没）。实测踩过：清空一件物品的 NBT 时，
  // 同一批里其它物品的 NBT 也被静默清空。
  return c;
}

/** 物品的最大可堆叠数（1.20.1 里 Count 是 byte，单槽上限 127；游戏内通常 64）。 */
export function maxCountFor(item: { id: string }): number {
  if (/^minecraft:(water|empty|filled)?_?bucket$/.test(item.id)) return 1;
  return 127;
}

// ---------------------------------------------------------------- 显示名

/** 从 1.20.1 `tag.display.Name` / 1.20.5 `components."minecraft:custom_name"` 中取出名字。 */
export function customNameOf(item: ItemStack): string | null {
  const data = item.data;
  if (!data || data.type !== 'compound') return null;
  const c = data as CompoundTag;
  if (item.format === 'legacy') {
    const display = c.value.get('display');
    if (display && display.type === 'compound') {
      const name = (display as CompoundTag).value.get('Name');
      if (name && name.type === 'string') return parseTextComponent(name.value);
    }
    return null;
  }
  const custom = c.value.get('minecraft:custom_name');
  if (custom && custom.type === 'string') return parseTextComponent(custom.value);
  return null;
}

/** 极简 JSON 文本组件解析：{"text":"x"} / ["a","b"] / {"translate":...}。 */
export function parseTextComponent(json: string): string {
  const trimmed = json.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[' && trimmed[0] !== '"')) return trimmed;
  try {
    const v = JSON.parse(trimmed) as unknown;
    return flattenText(v);
  } catch {
    return trimmed;
  }
}

function flattenText(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(flattenText).join('');
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.text === 'string') return o.text;
    if (typeof o.translate === 'string') return String(o.translate);
    if (o.extra) return flattenText(o.extra);
    if (o.with) return flattenText(o.with);
  }
  return '';
}

/** 附魔/自定义数据摘要（列表里显示「+NBT」用）。 */
export function itemDataSummary(item: ItemStack): string[] {
  const out: string[] = [];
  const data = item.data;
  if (!data || data.type !== 'compound') return out;
  const c = data as CompoundTag;
  const ench = c.value.get('Enchantments') ?? c.value.get('minecraft:enchantments');
  if (ench && ench.type === 'list') out.push(`附魔×${ench.value.length}`);
  const display = c.value.get('display');
  if (display && display.type === 'compound') {
    const n = (display as CompoundTag).value.get('Name');
    if (n && n.type === 'string') out.push('自定义名');
    const lore = (display as CompoundTag).value.get('Lore');
    if (lore && lore.type === 'list') out.push(`Lore×${lore.value.length}`);
  }
  if (c.value.has('BlockEntityTag')) {
    const be = c.value.get('BlockEntityTag');
    if (be && be.type === 'compound') {
      const items = (be as CompoundTag).value.get('Items');
      if (items && items.type === 'list') out.push(`内含${items.value.length}组`);
    }
  }
  return out;
}
