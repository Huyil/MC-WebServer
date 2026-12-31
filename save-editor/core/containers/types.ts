/**
 * 容器类型表（PLAN §4.3）。
 *
 * 只做「槽位数 / 网格列数 / 中文名」的映射：真正的槽位内容永远来自
 * `Items` 数组，不靠类型表推算，所以模组容器也不会被截断。
 */

export interface ContainerType {
  /** 归一化后的类型 id（保留模组命名空间） */
  type: string;
  label: string;
  slots: number;
  columns: number;
  /** 是否命中已知类型表（否则槽位数由 Items 的最大 Slot 推断） */
  known: boolean;
}

interface Spec {
  slots: number;
  columns?: number;
  label: string;
}

const BLOCK_SPECS: Record<string, Spec> = {
  'minecraft:chest': { slots: 27, label: '箱子' },
  'minecraft:trapped_chest': { slots: 27, label: '陷阱箱' },
  'minecraft:barrel': { slots: 27, label: '木桶' },
  'minecraft:shulker_box': { slots: 27, label: '潜影盒' },
  'minecraft:hopper': { slots: 5, columns: 5, label: '漏斗' },
  'minecraft:dispenser': { slots: 9, label: '发射器' },
  'minecraft:dropper': { slots: 9, label: '投掷器' },
  'minecraft:crafter': { slots: 9, label: '合成器' },
  'minecraft:furnace': { slots: 3, columns: 3, label: '熔炉' },
  'minecraft:blast_furnace': { slots: 3, columns: 3, label: '高炉' },
  'minecraft:smoker': { slots: 3, columns: 3, label: '烟熏炉' },
  'minecraft:brewing_stand': { slots: 5, columns: 5, label: '酿造台' },
  'minecraft:decorated_pot': { slots: 1, label: '装饰罐' },
  'minecraft:chiseled_bookshelf': { slots: 6, label: '雕纹书架' },
  'minecraft:campfire': { slots: 4, columns: 2, label: '营火' },
  'minecraft:soul_campfire': { slots: 4, columns: 2, label: '灵魂营火' },
  'minecraft:lectern': { slots: 1, label: '讲台' },
  'minecraft:jukebox': { slots: 1, label: '唱片机' },
  'minecraft:crafter_block': { slots: 9, label: '合成器' },
};

const ENTITY_SPECS: Record<string, Spec> = {
  'minecraft:chest_minecart': { slots: 27, label: '运输矿车' },
  'minecraft:hopper_minecart': { slots: 5, columns: 5, label: '漏斗矿车' },
  'minecraft:donkey': { slots: 15, label: '驴' },
  'minecraft:mule': { slots: 15, label: '骡' },
  'minecraft:llama': { slots: 15, label: '羊驼' },
  'minecraft:trader_llama': { slots: 15, label: '行商羊驼' },
};

const COLOR_PREFIXES = [
  'white_',
  'orange_',
  'magenta_',
  'light_blue_',
  'yellow_',
  'lime_',
  'pink_',
  'gray_',
  'light_gray_',
  'cyan_',
  'purple_',
  'blue_',
  'brown_',
  'green_',
  'red_',
  'black_',
];

/** 去掉染色前缀：minecraft:red_shulker_box → minecraft:shulker_box */
function stripColor(id: string): string {
  for (const p of COLOR_PREFIXES) {
    if (id.includes(`:${p}`)) return id.replace(`:${p}`, ':');
  }
  return id;
}

/**
 * 模组容器启发式：生态里大量模组容器沿用原版命名习惯（*_chest / *_barrel / *_shulker_box）。
 * 这里只用来给出**初始槽位数**；真正 items 超出时以 items 为准。
 */
function heuristic(id: string): Spec | null {
  const name = id.slice(id.indexOf(':') + 1);
  if (/shulker_box$/.test(name)) return { slots: 27, label: '潜影盒（模组）' };
  if (/barrel$/.test(name)) return { slots: 27, label: '木桶（模组）' };
  if (/(chest|box|crate|cabinet|storage|drawer|basket|pot)$/.test(name)) return { slots: 27, label: '容器（模组）' };
  if (/hopper$/.test(name)) return { slots: 5, columns: 5, label: '漏斗（模组）' };
  if (/furnace|smelter|kiln|oven$/.test(name)) return { slots: 3, columns: 3, label: '炉（模组）' };
  if (/dispenser|dropper|drum$/.test(name)) return { slots: 9, label: '容器（模组）' };
  return null;
}

export function classifyContainer(id: string, kind: 'block' | 'entity', maxSlot: number): ContainerType {
  const table = kind === 'entity' ? ENTITY_SPECS : BLOCK_SPECS;
  const direct = table[id] ?? table[stripColor(id)];
  if (direct) {
    return {
      type: stripColor(id),
      label: direct.label,
      slots: Math.max(direct.slots, maxSlot + 1),
      columns: direct.columns ?? 9,
      known: true,
    };
  }

  const h = kind === 'block' ? heuristic(id) : null;
  if (h) {
    return { type: id, label: h.label, slots: Math.max(h.slots, maxSlot + 1), columns: h.columns ?? 9, known: true };
  }

  return {
    type: id,
    label: `${humanize(id)}（未知槽位）`,
    slots: Math.max(1, maxSlot + 1),
    columns: 9,
    known: false,
  };
}

function humanize(id: string): string {
  const name = id.slice(id.indexOf(':') + 1);
  return name.replace(/_/g, ' ');
}

/** 所有已知方块容器 id（扫描预筛用）。 */
export const KNOWN_BLOCK_CONTAINERS = new Set(Object.keys(BLOCK_SPECS));
/** 所有已知实体容器 id。 */
export const KNOWN_ENTITY_CONTAINERS = new Set(Object.keys(ENTITY_SPECS));

/** 实体是不是「可能带 Items」的容器（模组实体靠 Items 存在性判定）。 */
export function isEntityContainerId(id: string): boolean {
  return KNOWN_ENTITY_CONTAINERS.has(id);
}
