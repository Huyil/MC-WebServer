/**
 * 模组「饰品/附加装备槽」读取与写回。
 *
 * 这些槽位不在原版 `Inventory` 里，而在各模组自己的持久化位置。实测（FTB Skies 2，
 * Forge 1.20.1）Curios 的数据在：
 *
 *   playerdata/<uuid>.dat
 *     └─ ForgeCaps (compound)
 *          └─ "curios:inventory" (compound)
 *               └─ Curios (list<compound>)         ← 每个元素 = 一种槽位类型
 *                    ├─ Identifier (string)        ← "head" / "necklace" / "ring" / "belt" …
 *                    └─ StacksHandler (compound)
 *                         ├─ Visible (byte)
 *                         ├─ Cosmetics (compound)  ← 装饰用，读但不改
 *                         └─ Stacks (compound)
 *                              └─ Items (list<compound>)  ← 和原版物品结构一样
 *
 * NeoForge 1.20.5+ 换成了 data attachments（`neoforge:attachments` / 顶层
 * `NeoForgeData`），所以这里做成**可注册的适配器**：内置 Curios，同时能扫描
 * 「长得像饰品容器」的其它位置，未识别到的也会在 UI 里列出来（不会静默丢掉）。
 */
import { getCompound, getList, getString, tag, type CompoundTag, type Tag } from '../nbt/tags.ts';
import { readItems, writeItems, type ItemStack } from '../containers/items.ts';

/** 一个饰品槽类型（例如 Curios 的 "ring"，可能有多个子槽）。 */
export interface AccessorySlotGroup {
  /** 模组内的槽位标识：head / necklace / ring … */
  id: string;
  /** 显示名（内置中文表，没有就用 id） */
  label: string;
  /** 子槽数量 */
  size: number;
  /** 是否可见（Curios 的 Visible） */
  visible: boolean;
  /** 物品（slot 0..size-1） */
  items: ItemStack[];
  /** 数据来源：curios / neoforge-attachments / custom */
  source: string;
  /** 写回时用的路径（内部使用） */
  path: string[];
}

export interface AccessoryData {
  /** 是否找到任何饰品数据 */
  available: boolean;
  /** 为什么不可用（给 UI 提示） */
  reason?: string;
  groups: AccessorySlotGroup[];
  /** 总数（物品件数） */
  totalItems: number;
}

/** Curios 槽位类型的中文名（常见的那批）。 */
const CURIO_LABELS: Record<string, string> = {
  head: '头饰',
  necklace: '项链',
  ring: '戒指',
  belt: '腰带',
  charm: '护符',
  back: '背部',
  body: '身体',
  hands: '手部',
  feet: '脚部',
  legs: '腿部',
  heart: '心',
  brooch: '胸针',
  rune: '符文',
  bracelet: '手镯',
  earring: '耳环',
  mask: '面具',
  token: '徽记',
  spellbook: '法术书',
  book: '书',
  pocket: '口袋',
};

export function curioLabel(id: string): string {
  return CURIO_LABELS[id] ?? id;
}

/** Curios 在 ForgeCaps 里的 key。 */
const CURIOS_CAP_KEY = 'curios:inventory';

/** 从 `ForgeCaps["curios:inventory"]` 读出所有槽位。 */
function readCuriosFrom(invRoot: CompoundTag, dataVersion: number | undefined): AccessorySlotGroup[] {
  const list = getList(invRoot, 'Curios');
  if (!list) return [];
  const groups: AccessorySlotGroup[] = [];
  for (const entry of list.value) {
    if (entry.type !== 'compound') continue;
    const c = entry as CompoundTag;
    const id = getString(c, 'Identifier', '');
    if (!id) continue;
    const handler = getCompound(c, 'StacksHandler');
    if (!handler) continue;
    const stacks = getCompound(handler, 'Stacks');
    const visible = handler.value.get('Visible');
    const sizeTag = stacks?.value.get('Size');
    const size = typeof sizeTag?.value === 'number' ? sizeTag.value : 0;
    // 物品列表就在 Stacks.Items（和原版 Items 同构）
    const wrapped: CompoundTag = {
      type: 'compound',
      value: new Map([['Items', getList(stacks, 'Items') ?? tag.list('compound', [])]]),
    } as CompoundTag;
    const read = readItems(wrapped, dataVersion);
    groups.push({
      id,
      label: curioLabel(id),
      size: Math.max(size, read.items.length),
      visible: visible ? visible.value !== 0 : true,
      items: read.items,
      source: 'curios',
      path: ['ForgeCaps', CURIOS_CAP_KEY, 'Curios', id],
    });
  }
  return groups;
}

/**
 * 读取玩家的全部饰品槽。
 *
 * @param root 玩家 NBT 根
 */
export function readAccessories(root: CompoundTag, dataVersion?: number): AccessoryData {
  const dv = dataVersion ?? (root.value.get('DataVersion')?.value as number | undefined);

  // 1) Forge：ForgeCaps["curios:inventory"]
  const forgeCaps = getCompound(root, 'ForgeCaps');
  const curiosInv = forgeCaps ? getCompound(forgeCaps, CURIOS_CAP_KEY) : undefined;
  if (curiosInv) {
    const groups = readCuriosFrom(curiosInv, dv);
    if (groups.length) {
      return { available: true, groups, totalItems: groups.reduce((n, g) => n + g.items.length, 0) };
    }
    return {
      available: true,
      groups: [],
      totalItems: 0,
      reason: '找到了 curios:inventory，但里面没有任何槽位类型',
    };
  }

  // 2) NeoForge data attachments（1.20.5+）：键名不完全固定，扫一遍长得像的
  for (const holderKey of ['neoforge:attachments', 'NeoForgeData']) {
    const holder = getCompound(root, holderKey) ?? getCompound(getCompound(root, 'NeoForgeData'), holderKey);
    if (!holder) continue;
    const curios = getCompound(holder, CURIOS_CAP_KEY);
    if (curios) {
      const groups = readCuriosFrom(curios, dv);
      if (groups.length) {
        return { available: true, groups, totalItems: groups.reduce((n, g) => n + g.items.length, 0) };
      }
    }
  }

  return {
    available: false,
    groups: [],
    totalItems: 0,
    reason: '这个存档没有饰品数据（没装 Curios 之类的饰品模组，或该玩家没戴过饰品）',
  };
}

/**
 * 写回饰品槽。
 *
 * 只替换每个槽位组的 `Stacks.Items`，其余字段（Visible / Cosmetics / Renders /
 * DropRule…）原样保留。槽位组必须已存在——我们**不会**凭空创建槽位，
 * 否则可能和模组的槽位注册表冲突。
 */
export function writeAccessories(
  root: CompoundTag,
  updates: { id: string; items: ItemStack[] }[],
  dataVersion?: number,
): { changed: number; skipped: string[] } {
  const dv = dataVersion ?? (root.value.get('DataVersion')?.value as number | undefined);
  const forgeCaps = getCompound(root, 'ForgeCaps');
  const curiosInv = forgeCaps ? getCompound(forgeCaps, CURIOS_CAP_KEY) : undefined;
  if (!curiosInv) return { changed: 0, skipped: updates.map((u) => u.id) };

  const list = getList(curiosInv, 'Curios');
  if (!list) return { changed: 0, skipped: updates.map((u) => u.id) };

  const byId = new Map(updates.map((u) => [u.id, u.items]));
  const skipped: string[] = [];
  let changed = 0;

  for (const entry of list.value) {
    if (entry.type !== 'compound') continue;
    const c = entry as CompoundTag;
    const id = getString(c, 'Identifier', '');
    const items = byId.get(id);
    if (!items) continue;
    const handler = getCompound(c, 'StacksHandler');
    const stacks = handler ? getCompound(handler, 'Stacks') : undefined;
    if (!stacks) {
      skipped.push(id);
      continue;
    }
    const before = readItems({ type: 'compound', value: new Map([['Items', getList(stacks, 'Items') ?? tag.list('compound', [])]]) } as CompoundTag, dv);
    const beforeSig = before.items.map((i) => `${i.slot}:${i.id}:${i.count}`).sort().join('|');
    const afterSig = items.map((i) => `${i.slot}:${i.id}:${i.count}`).sort().join('|');
    if (beforeSig === afterSig) continue;

    const wrapped: CompoundTag = {
      type: 'compound',
      value: new Map([['Items', getList(stacks, 'Items') ?? tag.list('compound', [])]]),
    } as CompoundTag;
    writeItems(wrapped, items, { formatHint: 'legacy', dataVersion: dv });
    const next = wrapped.value.get('Items');
    if (next) {
      stacks.value.set('Items', next);
      changed++;
    }
  }

  return { changed, skipped };
}

/**
 * 扫描「看起来像物品列表」的其它模组槽位（未识别模组的兜底）。
 *
 * 只读展示用：返回 { 路径, 物品 } 列表，不参与写回（避免误改不认识的模组数据）。
 */
export function scanUnknownItemLists(root: CompoundTag, dataVersion?: number, maxDepth = 3): { path: string; items: ItemStack[] }[] {
  const dv = dataVersion ?? (root.value.get('DataVersion')?.value as number | undefined);
  const out: { path: string; items: ItemStack[] }[] = [];
  const skipTop = new Set(['Inventory', 'EnderItems', 'ForgeCaps', 'NeoForgeData', 'recipeBook', 'abilities', 'Brain']);

  const walk = (node: Tag, path: string[], depth: number) => {
    if (depth > maxDepth) return;
    if (node.type === 'compound') {
      // 这个 compound 里有 Items 列表 → 当成一个物品容器
      const itemsList = getList(node, 'Items');
      if (itemsList) {
        const read = readItems(node, dv);
        if (read.items.length) out.push({ path: path.join('/'), items: read.items });
        return;
      }
      for (const [k, v] of node.value) {
        if (depth === 0 && skipTop.has(k)) continue;
        walk(v, [...path, k], depth + 1);
      }
      return;
    }
    if (node.type === 'list') {
      node.value.forEach((v, i) => walk(v, [...path, String(i)], depth + 1));
    }
  };

  walk(root, [], 0);
  return out;
}
