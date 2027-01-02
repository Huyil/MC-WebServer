import type {
  AeCraftCancelParams,
  AeCraftPlan,
  AeCraftPlanParams,
  AeCraftSubmitParams,
  AeNetworkStatus,
  AePlanStep,
  AePriorityGetResult,
  AePriorityPos,
  AePrioritySetParams,
  AePrioritySetResult,
  AeTransferParams,
  BlockEntitySummary,
  BlockStateInfo,
  BridgeEventType,
  BridgeMethod,
  CraftRequest,
  CraftResult,
  DroppedItem,
  FluxDeviceState,
  ItemDef,
  JadeInspectResult,
  MachineMenuState,
  PlayerControlMode,
  PlayerControlState,
  PlayerState,
  QuestBookData,
  QuestCheckmarkParams,
  QuestClaimParams,
  QuestCollectAllRewardsResult,
  QuestEmergencyItemsResult,
  QuestSubmitItemsParams,
  RecipeCatalog,
  RecipeEntry,
  ServerHandshake,
  WorldBreakParams,
  WorldDelta,
  WorldPickupParams,
  WorldPickupResult,
  WorldPlaceParams,
  WorldSnapshot,
  WorldUseParams,
  WorldUseResult,
} from '@wmp/protocol';
import type { GatewayConfig } from './env.ts';

const MOCK_MEK_UPGRADES: Array<{ id: string; max: number }> = [
  { id: 'mekanism:upgrade_speed', max: 8 },
  { id: 'mekanism:upgrade_energy', max: 8 },
  { id: 'mekanism:upgrade_chemical', max: 8 },
  { id: 'mekanism:upgrade_muffling', max: 1 },
  { id: 'mekanism:upgrade_anchor', max: 1 },
  { id: 'mekanism:upgrade_filter', max: 1 },
  { id: 'mekanism:upgrade_stone_generator', max: 1 },
];

function mockUpgradeCounts(be: BlockEntitySummary | undefined): Record<string, number> {
  if (!be) return {};
  const extra = (be.extra ??= {});
  const cur = extra.upgrades;
  if (cur && typeof cur === 'object') return cur as Record<string, number>;
  const created: Record<string, number> = {};
  extra.upgrades = created;
  return created;
}

interface AePattern {
  output: string;
  outputCount: number;
  inputs: Array<{ item: string; count: number }>;
  ticksPerCraft: number;
}

interface InternalCpu {
  id: string;
  name: string;
  storageBytes: number;
  coProcessors: number;
  job: null | {
    targetItem: string;
    targetAmount: number;
    craftedAmount: number;
    startedAt: number;
    stepIntervalMs: number;
    lastTickAt: number;
  };
}

const PREVIEW_ITEMS: ItemDef[] = [
  { id: 'minecraft:grass_block', name: 'Grass Block', nameZh: '草方块', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#5d9b47' },
  { id: 'minecraft:dirt', name: 'Dirt', nameZh: '泥土', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#866043' },
  { id: 'minecraft:cobblestone', name: 'Cobblestone', nameZh: '圆石', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#7f7f7f' },
  { id: 'minecraft:stone', name: 'Stone', nameZh: '石头', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#8d8d8d' },
  { id: 'minecraft:oak_log', name: 'Oak Log', nameZh: '橡木原木', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#6b5130' },
  { id: 'minecraft:oak_leaves', name: 'Oak Leaves', nameZh: '橡树树叶', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#3f7c2c' },
  { id: 'minecraft:oak_planks', name: 'Oak Planks', nameZh: '橡木木板', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#a88753', tags: ['minecraft:planks'] },
  { id: 'minecraft:oak_slab', name: 'Oak Slab', nameZh: '橡木台阶', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#a88753' },
  { id: 'minecraft:stick', name: 'Stick', nameZh: '木棍', mod: 'minecraft', modName: 'Minecraft', isBlock: false, color: '#8d6a3c' },
  { id: 'minecraft:crafting_table', name: 'Crafting Table', nameZh: '工作台', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#9c6e3b' },
  { id: 'minecraft:furnace', name: 'Furnace', nameZh: '熔炉', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#6d6d6d' },
  { id: 'minecraft:chest', name: 'Chest', nameZh: '箱子', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#a37234' },
  { id: 'minecraft:water', name: 'Water', nameZh: '水', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#3b78d8' },
  { id: 'minecraft:lava', name: 'Lava', nameZh: '熔岩', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#e85d1a' },
  { id: 'minecraft:glass', name: 'Glass', nameZh: '玻璃', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#a8dce8' },
  { id: 'minecraft:lantern', name: 'Lantern', nameZh: '灯笼', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#f2c14e' },
  { id: 'minecraft:torch', name: 'Torch', nameZh: '火把', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#f5b83d' },
  { id: 'minecraft:sand', name: 'Sand', nameZh: '沙子', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#dbd3a0' },
  { id: 'minecraft:gravel', name: 'Gravel', nameZh: '沙砾', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#8a8685' },
  { id: 'minecraft:iron_ingot', name: 'Iron Ingot', nameZh: '铁锭', mod: 'minecraft', modName: 'Minecraft', isBlock: false, color: '#d8d8d8' },
  { id: 'minecraft:gold_ingot', name: 'Gold Ingot', nameZh: '金锭', mod: 'minecraft', modName: 'Minecraft', isBlock: false, color: '#f5cc42' },
  { id: 'minecraft:diamond', name: 'Diamond', nameZh: '钻石', mod: 'minecraft', modName: 'Minecraft', isBlock: false, color: '#4ee6e0' },
  { id: 'minecraft:redstone', name: 'Redstone Dust', nameZh: '红石粉', mod: 'minecraft', modName: 'Minecraft', isBlock: false, color: '#d92626' },
  { id: 'minecraft:oak_sapling', name: 'Oak Sapling', nameZh: '橡树树苗', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#4d8a35' },
  { id: 'minecraft:piston', name: 'Piston', nameZh: '活塞', mod: 'minecraft', modName: 'Minecraft', isBlock: true, color: '#998260' },
  { id: 'exdeorum:oak_sieve', name: 'Oak Sieve', nameZh: '橡木筛子', mod: 'exdeorum', modName: 'Ex Deorum', isBlock: true, color: '#b8945e' },
  { id: 'exdeorum:string_mesh', name: 'String Mesh', nameZh: '线筛网', mod: 'exdeorum', modName: 'Ex Deorum', isBlock: false, color: '#e6e6dc' },
  { id: 'exdeorum:stone_pebble', name: 'Stone Pebble', nameZh: '石子', mod: 'exdeorum', modName: 'Ex Deorum', isBlock: false, color: '#8d8d8d' },
  { id: 'exdeorum:dust', name: 'Dust', nameZh: '尘土', mod: 'exdeorum', modName: 'Ex Deorum', isBlock: true, color: '#d9d3bc' },
  { id: 'exdeorum:wooden_crook', name: 'Wooden Crook', nameZh: '木钩子', mod: 'exdeorum', modName: 'Ex Deorum', isBlock: false, color: '#9c7848' },
  { id: 'ae2:controller', name: 'ME Controller', nameZh: 'ME 控制器', mod: 'ae2', modName: 'Applied Energistics 2', isBlock: true, color: '#5844a8' },
  { id: 'ae2:drive', name: 'ME Drive', nameZh: 'ME 驱动器', mod: 'ae2', modName: 'Applied Energistics 2', isBlock: true, color: '#445570' },
  { id: 'ae2:crafting_terminal', name: 'ME Crafting Terminal', nameZh: 'ME 合成终端', mod: 'ae2', modName: 'Applied Energistics 2', isBlock: true, color: '#3988b5' },
  { id: 'ae2:fluix_glass_cable', name: 'Fluix ME Glass Cable', nameZh: '福鲁伊克斯 ME 玻璃线缆', mod: 'ae2', modName: 'Applied Energistics 2', isBlock: true, color: '#7b5bd6' },
  { id: 'ae2:64k_crafting_storage', name: '64k Crafting Storage', nameZh: '64k 合成存储器', mod: 'ae2', modName: 'Applied Energistics 2', isBlock: true, color: '#4f7ea8' },
  { id: 'ae2:pattern_provider', name: 'ME Pattern Provider', nameZh: 'ME 样板供应器', mod: 'ae2', modName: 'Applied Energistics 2', isBlock: true, color: '#4f6285' },
  { id: 'ae2:certus_quartz_crystal', name: 'Certus Quartz Crystal', nameZh: '赛特斯石英水晶', mod: 'ae2', modName: 'Applied Energistics 2', isBlock: false, color: '#9cd8f5' },
  { id: 'ae2:charged_certus_quartz_crystal', name: 'Charged Certus Quartz Crystal', nameZh: '充能赛特斯石英水晶', mod: 'ae2', modName: 'Applied Energistics 2', isBlock: false, color: '#64d2ff' },
  { id: 'ae2:fluix_crystal', name: 'Fluix Crystal', nameZh: '福鲁伊克斯水晶', mod: 'ae2', modName: 'Applied Energistics 2', isBlock: false, color: '#9866eb' },
  { id: 'ae2:silicon', name: 'Silicon', nameZh: '硅', mod: 'ae2', modName: 'Applied Energistics 2', isBlock: false, color: '#453e4f' },
  { id: 'ae2:logic_processor', name: 'Logic Processor', nameZh: '逻辑处理器', mod: 'ae2', modName: 'Applied Energistics 2', isBlock: false, color: '#e6c149' },
  { id: 'ae2:calculation_processor', name: 'Calculation Processor', nameZh: '运算处理器', mod: 'ae2', modName: 'Applied Energistics 2', isBlock: false, color: '#73d4f0' },
  { id: 'ae2:engineering_processor', name: 'Engineering Processor', nameZh: '工程处理器', mod: 'ae2', modName: 'Applied Energistics 2', isBlock: false, color: '#4be8d8' },
  { id: 'ae2:cell_component_4k', name: '4k ME Item Storage Component', nameZh: '4k ME 存储组件', mod: 'ae2', modName: 'Applied Energistics 2', isBlock: false, color: '#5ab8d6' },
  { id: 'ae2:item_storage_cell_4k', name: '4k ME Item Storage Cell', nameZh: '4k ME 物品存储元件', mod: 'ae2', modName: 'Applied Energistics 2', isBlock: false, color: '#4c96d6' },
  { id: 'ars_nouveau:arcane_pedestal', name: 'Arcane Pedestal', nameZh: '奥术基座', mod: 'ars_nouveau', modName: 'Ars Nouveau', isBlock: true, color: '#6b5b8a' },
  { id: 'ars_nouveau:arcane_platform', name: 'Arcane Platform', nameZh: '奥术台座', mod: 'ars_nouveau', modName: 'Ars Nouveau', isBlock: true, color: '#7a6a99' },
  { id: 'create:brass_funnel', name: 'Brass Funnel', nameZh: '黄铜漏斗', mod: 'create', modName: 'Create', isBlock: true, color: '#b08d4a' },
  { id: 'create:chute', name: 'Chute', nameZh: '溜槽', mod: 'create', modName: 'Create', isBlock: true, color: '#7d7d7d' },
  { id: 'actuallyadditions:display_stand', name: 'Display Stand', nameZh: '物品展示台', mod: 'actuallyadditions', modName: 'Actually Additions', isBlock: true, color: '#8a8a8a' },
  { id: 'pneumaticcraft:display_shelf', name: 'Display Shelf', nameZh: '物品展示架', mod: 'pneumaticcraft', modName: 'PneumaticCraft', isBlock: true, color: '#8f7a5a' },
  { id: 'allthemodium:allthemodium_ingot', name: 'Allthemodium Ingot', nameZh: 'Allthemodium 锭', mod: 'allthemodium', modName: 'Allthemodium', isBlock: false, color: '#ffae2b' },
  { id: 'allthemodium:allthemodium_block', name: 'Block of Allthemodium', nameZh: 'Allthemodium 块', mod: 'allthemodium', modName: 'Allthemodium', isBlock: true, color: '#f59f1d' },
  { id: 'allthetweaks:atm_star', name: 'ATM Star', nameZh: 'ATM 之星', mod: 'allthetweaks', modName: 'All The Tweaks', isBlock: false, color: '#ffd942' },
];

const PREVIEW_RECIPES: RecipeEntry[] = [
  {
    id: 'minecraft:oak_planks',
    type: 'minecraft:crafting_shapeless',
    category: 'crafting',
    grid: [{ item: 'minecraft:oak_log', count: 1 }, null, null, null, null, null, null, null, null],
    inputs: [{ item: 'minecraft:oak_log', count: 1 }],
    outputs: [{ item: 'minecraft:oak_planks', count: 4 }],
    source: 'runtime',
  },
  {
    id: 'minecraft:stick',
    type: 'minecraft:crafting_shaped',
    category: 'crafting',
    grid: [
      { item: 'minecraft:oak_planks', count: 1 }, null, null,
      { item: 'minecraft:oak_planks', count: 1 }, null, null,
      null, null, null,
    ],
    inputs: [{ item: 'minecraft:oak_planks', count: 2 }],
    outputs: [{ item: 'minecraft:stick', count: 4 }],
    source: 'runtime',
  },
  {
    id: 'minecraft:crafting_table',
    type: 'minecraft:crafting_shaped',
    category: 'crafting',
    grid: [
      { item: 'minecraft:oak_planks', count: 1 }, { item: 'minecraft:oak_planks', count: 1 }, null,
      { item: 'minecraft:oak_planks', count: 1 }, { item: 'minecraft:oak_planks', count: 1 }, null,
      null, null, null,
    ],
    inputs: [{ item: 'minecraft:oak_planks', count: 4 }],
    outputs: [{ item: 'minecraft:crafting_table', count: 1 }],
    source: 'runtime',
  },
  {
    id: 'exdeorum:cobblestone_from_pebbles',
    type: 'minecraft:crafting_shaped',
    category: 'crafting',
    grid: [
      { item: 'exdeorum:stone_pebble', count: 1 }, { item: 'exdeorum:stone_pebble', count: 1 }, null,
      { item: 'exdeorum:stone_pebble', count: 1 }, { item: 'exdeorum:stone_pebble', count: 1 }, null,
      null, null, null,
    ],
    inputs: [{ item: 'exdeorum:stone_pebble', count: 4 }],
    outputs: [{ item: 'minecraft:cobblestone', count: 1 }],
    source: 'runtime',
  },
  {
    id: 'exdeorum:wooden_crook',
    type: 'minecraft:crafting_shaped',
    category: 'crafting',
    grid: [
      { item: 'minecraft:stick', count: 1 }, { item: 'minecraft:stick', count: 1 }, null,
      null, { item: 'minecraft:stick', count: 1 }, null,
      null, { item: 'minecraft:stick', count: 1 }, null,
    ],
    inputs: [{ item: 'minecraft:stick', count: 4 }],
    outputs: [{ item: 'exdeorum:wooden_crook', count: 1 }],
    source: 'runtime',
  },
  {
    id: 'exdeorum:oak_sieve',
    type: 'minecraft:crafting_shaped',
    category: 'crafting',
    grid: [
      { item: 'minecraft:oak_planks', count: 1 }, null, { item: 'minecraft:oak_planks', count: 1 },
      { item: 'minecraft:oak_planks', count: 1 }, { item: 'minecraft:oak_slab', count: 1 }, { item: 'minecraft:oak_planks', count: 1 },
      { item: 'minecraft:stick', count: 1 }, null, { item: 'minecraft:stick', count: 1 },
    ],
    inputs: [
      { item: 'minecraft:oak_planks', count: 4 },
      { item: 'minecraft:oak_slab', count: 1 },
      { item: 'minecraft:stick', count: 2 },
    ],
    outputs: [{ item: 'exdeorum:oak_sieve', count: 1 }],
    source: 'runtime',
  },
  {
    id: 'minecraft:oak_slab',
    type: 'minecraft:crafting_shaped',
    category: 'crafting',
    grid: [
      { item: 'minecraft:oak_planks', count: 1 }, { item: 'minecraft:oak_planks', count: 1 }, { item: 'minecraft:oak_planks', count: 1 },
      null, null, null,
      null, null, null,
    ],
    inputs: [{ item: 'minecraft:oak_planks', count: 3 }],
    outputs: [{ item: 'minecraft:oak_slab', count: 6 }],
    source: 'runtime',
  },
  {
    id: 'minecraft:furnace',
    type: 'minecraft:crafting_shaped',
    category: 'crafting',
    grid: [
      { item: 'minecraft:cobblestone', count: 1 }, { item: 'minecraft:cobblestone', count: 1 }, { item: 'minecraft:cobblestone', count: 1 },
      { item: 'minecraft:cobblestone', count: 1 }, null, { item: 'minecraft:cobblestone', count: 1 },
      { item: 'minecraft:cobblestone', count: 1 }, { item: 'minecraft:cobblestone', count: 1 }, { item: 'minecraft:cobblestone', count: 1 },
    ],
    inputs: [{ item: 'minecraft:cobblestone', count: 8 }],
    outputs: [{ item: 'minecraft:furnace', count: 1 }],
    source: 'runtime',
  },
  {
    id: 'minecraft:piston',
    type: 'minecraft:crafting_shaped',
    category: 'crafting',
    grid: [
      { item: 'minecraft:oak_planks', count: 1 }, { item: 'minecraft:oak_planks', count: 1 }, { item: 'minecraft:oak_planks', count: 1 },
      { item: 'minecraft:cobblestone', count: 1 }, { item: 'minecraft:iron_ingot', count: 1 }, { item: 'minecraft:cobblestone', count: 1 },
      { item: 'minecraft:cobblestone', count: 1 }, { item: 'minecraft:redstone', count: 1 }, { item: 'minecraft:cobblestone', count: 1 },
    ],
    inputs: [
      { item: 'minecraft:oak_planks', count: 3 },
      { item: 'minecraft:cobblestone', count: 4 },
      { item: 'minecraft:iron_ingot', count: 1 },
      { item: 'minecraft:redstone', count: 1 },
    ],
    outputs: [{ item: 'minecraft:piston', count: 1 }],
    source: 'runtime',
  },
  {
    id: 'kubejs:preview/sieve_certus_dust',
    type: 'exdeorum:sieve',
    category: 'sieve',
    machine: 'exdeorum:oak_sieve',
    inputs: [{ item: 'exdeorum:dust', count: 1 }, { item: 'exdeorum:string_mesh', count: 1 }],
    outputs: [{ item: 'ae2:certus_quartz_crystal', count: 1, chance: 0.25 }],
    source: 'kubejs',
  },
  {
    id: 'ae2:inscriber/logic_processor',
    type: 'ae2:inscriber',
    category: 'inscriber',
    machine: 'ae2:inscriber',
    inputs: [
      { item: 'minecraft:gold_ingot', count: 1 },
      { item: 'ae2:silicon', count: 1 },
      { item: 'minecraft:redstone', count: 1 },
    ],
    outputs: [{ item: 'ae2:logic_processor', count: 1 }],
    timeTicks: 40,
    source: 'runtime',
  },
  {
    id: 'ae2:inscriber/calculation_processor',
    type: 'ae2:inscriber',
    category: 'inscriber',
    machine: 'ae2:inscriber',
    inputs: [
      { item: 'ae2:certus_quartz_crystal', count: 1 },
      { item: 'ae2:silicon', count: 1 },
      { item: 'minecraft:redstone', count: 1 },
    ],
    outputs: [{ item: 'ae2:calculation_processor', count: 1 }],
    timeTicks: 40,
    source: 'runtime',
  },
  {
    id: 'ae2:inscriber/engineering_processor',
    type: 'ae2:inscriber',
    category: 'inscriber',
    machine: 'ae2:inscriber',
    inputs: [
      { item: 'minecraft:diamond', count: 1 },
      { item: 'ae2:silicon', count: 1 },
      { item: 'minecraft:redstone', count: 1 },
    ],
    outputs: [{ item: 'ae2:engineering_processor', count: 1 }],
    timeTicks: 40,
    source: 'runtime',
  },
  {
    id: 'ae2:network/cells/item_storage_components_cell_4k_part',
    type: 'minecraft:crafting_shaped',
    category: 'crafting',
    grid: [
      { item: 'minecraft:redstone', count: 1 }, { item: 'ae2:calculation_processor', count: 1 }, { item: 'minecraft:redstone', count: 1 },
      { item: 'ae2:certus_quartz_crystal', count: 1 }, { item: 'minecraft:glass', count: 1 }, { item: 'ae2:certus_quartz_crystal', count: 1 },
      { item: 'minecraft:redstone', count: 1 }, { item: 'ae2:certus_quartz_crystal', count: 1 }, { item: 'minecraft:redstone', count: 1 },
    ],
    inputs: [
      { item: 'minecraft:redstone', count: 4 },
      { item: 'ae2:calculation_processor', count: 1 },
      { item: 'ae2:certus_quartz_crystal', count: 3 },
      { item: 'minecraft:glass', count: 1 },
    ],
    outputs: [{ item: 'ae2:cell_component_4k', count: 1 }],
    source: 'runtime',
  },
  {
    id: 'ae2:network/cells/item_storage_cell_4k',
    type: 'minecraft:crafting_shaped',
    category: 'crafting',
    grid: [
      { item: 'minecraft:glass', count: 1 }, { item: 'minecraft:redstone', count: 1 }, { item: 'minecraft:glass', count: 1 },
      { item: 'minecraft:redstone', count: 1 }, { item: 'ae2:cell_component_4k', count: 1 }, { item: 'minecraft:redstone', count: 1 },
      { item: 'minecraft:iron_ingot', count: 1 }, { item: 'minecraft:iron_ingot', count: 1 }, { item: 'minecraft:iron_ingot', count: 1 },
    ],
    inputs: [
      { item: 'minecraft:glass', count: 2 },
      { item: 'minecraft:redstone', count: 3 },
      { item: 'ae2:cell_component_4k', count: 1 },
      { item: 'minecraft:iron_ingot', count: 3 },
    ],
    outputs: [{ item: 'ae2:item_storage_cell_4k', count: 1 }],
    source: 'runtime',
  },
  {
    id: 'kubejs:preview/allthemodium_block',
    type: 'minecraft:crafting_shaped',
    category: 'crafting',
    grid: [
      { item: 'allthemodium:allthemodium_ingot', count: 1 }, { item: 'allthemodium:allthemodium_ingot', count: 1 }, { item: 'allthemodium:allthemodium_ingot', count: 1 },
      { item: 'allthemodium:allthemodium_ingot', count: 1 }, { item: 'allthemodium:allthemodium_ingot', count: 1 }, { item: 'allthemodium:allthemodium_ingot', count: 1 },
      { item: 'allthemodium:allthemodium_ingot', count: 1 }, { item: 'allthemodium:allthemodium_ingot', count: 1 }, { item: 'allthemodium:allthemodium_ingot', count: 1 },
    ],
    inputs: [{ item: 'allthemodium:allthemodium_ingot', count: 9 }],
    outputs: [{ item: 'allthemodium:allthemodium_block', count: 1 }],
    source: 'kubejs',
  },
];

const AE2_PATTERNS: AePattern[] = [
  { output: 'minecraft:oak_planks', outputCount: 4, inputs: [{ item: 'minecraft:oak_log', count: 1 }], ticksPerCraft: 10 },
  { output: 'minecraft:stick', outputCount: 4, inputs: [{ item: 'minecraft:oak_planks', count: 2 }], ticksPerCraft: 10 },
  {
    output: 'minecraft:piston',
    outputCount: 1,
    inputs: [
      { item: 'minecraft:oak_planks', count: 3 },
      { item: 'minecraft:cobblestone', count: 4 },
      { item: 'minecraft:iron_ingot', count: 1 },
      { item: 'minecraft:redstone', count: 1 },
    ],
    ticksPerCraft: 20,
  },
  {
    output: 'ae2:logic_processor',
    outputCount: 1,
    inputs: [
      { item: 'minecraft:gold_ingot', count: 1 },
      { item: 'ae2:silicon', count: 1 },
      { item: 'minecraft:redstone', count: 1 },
    ],
    ticksPerCraft: 25,
  },
  {
    output: 'ae2:calculation_processor',
    outputCount: 1,
    inputs: [
      { item: 'ae2:certus_quartz_crystal', count: 1 },
      { item: 'ae2:silicon', count: 1 },
      { item: 'minecraft:redstone', count: 1 },
    ],
    ticksPerCraft: 25,
  },
  {
    output: 'ae2:engineering_processor',
    outputCount: 1,
    inputs: [
      { item: 'minecraft:diamond', count: 1 },
      { item: 'ae2:silicon', count: 1 },
      { item: 'minecraft:redstone', count: 1 },
    ],
    ticksPerCraft: 30,
  },
  {
    output: 'ae2:cell_component_4k',
    outputCount: 1,
    inputs: [
      { item: 'minecraft:redstone', count: 4 },
      { item: 'ae2:calculation_processor', count: 1 },
      { item: 'ae2:certus_quartz_crystal', count: 3 },
      { item: 'minecraft:glass', count: 1 },
    ],
    ticksPerCraft: 35,
  },
  {
    output: 'ae2:item_storage_cell_4k',
    outputCount: 1,
    inputs: [
      { item: 'minecraft:glass', count: 2 },
      { item: 'minecraft:redstone', count: 3 },
      { item: 'ae2:cell_component_4k', count: 1 },
      { item: 'minecraft:iron_ingot', count: 3 },
    ],
    ticksPerCraft: 40,
  },
];

export class PreviewMockBridge {
  private readonly itemMap = new Map<string, ItemDef>();
  private readonly world: WorldSnapshot;
  private readonly player: PlayerState;
  private readonly aeStorage = new Map<string, number>();
  private readonly aePatterns = new Map<string, AePattern>();
  private readonly aeCpus: InternalCpu[];
  private readonly pendingPlans = new Map<string, { plan: AeCraftPlan; consume: Map<string, number> }>();
  private readonly aePriorities = new Map<string, number>();
  private readonly questBook: QuestBookData;
  private entitySeq = 1000;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private controlTimer: ReturnType<typeof setInterval> | null = null;
  private savedCameraView: { x: number; y: number; z: number; yaw: number; pitch: number; radius: number; fov: number; dimension: string } | null = null;
  private readonly mockControl: {
    controlling: boolean;
    mode: PlayerControlMode;
    yaw: number;
    pitch: number;
    forward: number;
    strafe: number;
    jump: boolean;
    sneak: boolean;
    sprint: boolean;
    seq: number;
    target: { x: number; y: number; z: number } | null;
    moving: boolean;
    lastTickAt: number;
    lastPlayersSig: string;
  } = {
    controlling: false,
    mode: 'off',
    yaw: 0,
    pitch: 0,
    forward: 0,
    strafe: 0,
    jump: false,
    sneak: false,
    sprint: false,
    seq: 0,
    target: null,
    moving: false,
    lastTickAt: 0,
    lastPlayersSig: '',
  };

  constructor(
    private readonly config: GatewayConfig,
    private readonly emit: (event: BridgeEventType, payload: unknown) => void,
  ) {
    for (const item of PREVIEW_ITEMS) this.itemMap.set(item.id, item);
    for (const p of AE2_PATTERNS) this.aePatterns.set(p.output, p);

    this.world = this.buildStarterIsland();
    this.player = {
      uuid: config.playerUuid || '00000000-0000-4000-8000-000000000001',
      name: config.playerName || 'Huyil',
      onlineInGame: false,
      loggedIn: true,
      creative: false,
      executionMode: 'shadow',
      controlling: false,
      controlMode: 'off',
      mode: 'place',
      selectedHotbar: 0,
      hotbar: [
        'minecraft:cobblestone',
        'minecraft:oak_planks',
        'minecraft:oak_slab',
        'minecraft:glass',
        'minecraft:lantern',
        'exdeorum:oak_sieve',
        'ae2:fluix_glass_cable',
        'minecraft:crafting_table',
        'minecraft:torch',
      ],
      inventory: {
        'minecraft:cobblestone': 128,
        'minecraft:oak_log': 32,
        'minecraft:oak_planks': 64,
        'minecraft:oak_slab': 24,
        'minecraft:glass': 32,
        'minecraft:lantern': 8,
        'minecraft:torch': 16,
        'minecraft:crafting_table': 2,
        'exdeorum:oak_sieve': 2,
        'exdeorum:stone_pebble': 24,
        'ae2:fluix_glass_cable': 24,
        'ae2:certus_quartz_crystal': 16,
        'minecraft:iron_ingot': 24,
        'minecraft:redstone': 32,
        'minecraft:stick': 16,
      },
      dimension: 'minecraft:overworld',
      position: { x: 0, y: 65, z: 2 },
      xpLevel: 12,
    };

    // Starter ME storage inventory
    const starterMe: Record<string, number> = {
      'minecraft:cobblestone': 4096,
      'minecraft:oak_log': 256,
      'minecraft:oak_planks': 512,
      'minecraft:iron_ingot': 384,
      'minecraft:gold_ingot': 192,
      'minecraft:diamond': 64,
      'minecraft:redstone': 1024,
      'minecraft:glass': 512,
      'ae2:certus_quartz_crystal': 256,
      'ae2:charged_certus_quartz_crystal': 64,
      'ae2:fluix_crystal': 128,
      'ae2:silicon': 512,
      'ae2:logic_processor': 16,
      'ae2:calculation_processor': 12,
      'ae2:engineering_processor': 8,
      'exdeorum:dust': 512,
      'allthemodium:allthemodium_ingot': 6,
    };
    for (const [k, v] of Object.entries(starterMe)) this.aeStorage.set(k, v);

    this.aeCpus = [
      { id: 'cpu-1', name: '64k Crafting CPU #1', storageBytes: 65536, coProcessors: 4, job: null },
      { id: 'cpu-2', name: '16k Crafting CPU #2', storageBytes: 16384, coProcessors: 2, job: null },
    ];

    this.questBook = this.buildStarterQuests();
    this.recomputeQuestProgress();
    this.startLoop();
    this.controlTimer = setInterval(() => this.tickMockControl(), 50);
  }

  stop(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.controlTimer) {
      clearInterval(this.controlTimer);
      this.controlTimer = null;
    }
  }

  /** Offline-preview only: simple planar movement so the entity-control UI can be tried without a live server. */
  private tickMockControl(): void {
    const ctrl = this.mockControl;
    const now = Date.now();
    const dt = Math.max(0.001, Math.min(0.1, (now - (ctrl.lastTickAt || now)) / 1000));
    ctrl.lastTickAt = now;
    let arrived = false;
    if (ctrl.controlling) {
      let dx = 0;
      let dz = 0;
      if (ctrl.mode === 'firstPerson') {
        const yawRad = (ctrl.yaw * Math.PI) / 180;
        const sin = Math.sin(yawRad);
        const cos = Math.cos(yawRad);
        let forward = Math.max(-1, Math.min(1, ctrl.forward));
        let strafe = Math.max(-1, Math.min(1, ctrl.strafe));
        const len = Math.hypot(forward, strafe);
        if (len > 1) {
          forward /= len;
          strafe /= len;
        }
        dx = -sin * forward - cos * strafe;
        dz = cos * forward - sin * strafe;
        const speed = ctrl.sneak ? 1.3 : ctrl.sprint && forward > 0.1 ? 5.612 : 4.317;
        this.player.position.x = Math.round((this.player.position.x + dx * speed * dt) * 1000) / 1000;
        this.player.position.z = Math.round((this.player.position.z + dz * speed * dt) * 1000) / 1000;
      } else if (ctrl.mode === 'follow' && ctrl.moving && ctrl.target) {
        const tx = ctrl.target.x + 0.5 - this.player.position.x;
        const tz = ctrl.target.z + 0.5 - this.player.position.z;
        const dist = Math.hypot(tx, tz);
        if (dist <= 0.25) {
          ctrl.moving = false;
          ctrl.target = null;
          arrived = true;
        } else {
          const step = Math.min(dist, 4.317 * dt);
          this.player.position.x = Math.round((this.player.position.x + (tx / dist) * step) * 1000) / 1000;
          this.player.position.z = Math.round((this.player.position.z + (tz / dist) * step) * 1000) / 1000;
          ctrl.yaw = Math.round(((Math.atan2(-tx, tz) * 180) / Math.PI) * 10) / 10;
        }
      }
      this.player.controlling = true;
      this.player.controlMode = ctrl.mode;
      const state: PlayerControlState = {
        controlling: true,
        mode: ctrl.mode,
        uuid: this.player.uuid,
        x: this.player.position.x,
        y: this.player.position.y,
        z: this.player.position.z,
        yaw: ctrl.mode === 'follow' ? ctrl.yaw : Math.round(ctrl.yaw * 100) / 100,
        pitch: ctrl.pitch,
        dimension: this.player.dimension,
        moving: ctrl.moving,
        seq: ctrl.seq,
        onGround: true,
        ...(arrived ? { arrived: true } : {}),
      };
      this.emit('player.moved', state);
      if (arrived) {
        // One-shot RTS command finished: return to idle like the real bridge does.
        ctrl.controlling = false;
        ctrl.mode = 'off';
        ctrl.moving = false;
        ctrl.target = null;
        this.player.controlling = false;
        this.player.controlMode = 'off';
        this.emit('player.moved', {
          controlling: false,
          mode: 'off',
          uuid: this.player.uuid,
          x: this.player.position.x,
          y: this.player.position.y,
          z: this.player.position.z,
          yaw: ctrl.yaw,
          pitch: ctrl.pitch,
          dimension: this.player.dimension,
          moving: false,
          seq: ctrl.seq,
        } satisfies PlayerControlState);
      }
    }
    const avatar = {
      uuid: this.player.uuid,
      name: this.player.name,
      x: this.player.position.x,
      y: this.player.position.y,
      z: this.player.position.z,
      yaw: Math.round(ctrl.yaw * 10) / 10,
      bodyYaw: Math.round(ctrl.yaw * 10) / 10,
      headYaw: Math.round(ctrl.yaw * 10) / 10,
      pitch: Math.round(ctrl.pitch * 10) / 10,
      dimension: this.player.dimension,
      heldItem: this.player.hotbar[this.player.selectedHotbar] ?? null,
      sneaking: ctrl.controlling && ctrl.mode === 'firstPerson' && ctrl.sneak,
      sprinting: ctrl.controlling && ctrl.mode === 'follow' && ctrl.moving,
      elytraFlying: false,
      swinging: false,
    };
    const sig = JSON.stringify(avatar);
    if (ctrl.controlling || sig !== ctrl.lastPlayersSig) {
      ctrl.lastPlayersSig = sig;
      this.emit('world.players', [avatar]);
    }
  }

  private startLoop(): void {
    this.tickTimer = setInterval(() => {
      let aeChanged = false;
      const now = Date.now();
      for (const cpu of this.aeCpus) {
        const job = cpu.job;
        if (!job) continue;
        if (now - job.lastTickAt >= job.stepIntervalMs) {
          job.lastTickAt = now;
          const step = Math.max(1, Math.min(cpu.coProcessors, job.targetAmount - job.craftedAmount));
          job.craftedAmount += step;
          aeChanged = true;
          if (job.craftedAmount >= job.targetAmount) {
            this.aeStorage.set(job.targetItem, (this.aeStorage.get(job.targetItem) ?? 0) + job.targetAmount);
            const doneItem = job.targetItem;
            const doneAmount = job.targetAmount;
            cpu.job = null;
            this.recomputeQuestProgress();
            this.emit('quests.updated', this.questBook);
            this.emit('toast', { level: 'success', message: `AE2 自动合成完成：${doneAmount}x ${this.displayName(doneItem)}` });
          }
        }
      }
      if (aeChanged) {
        this.emit('ae2.updated', this.getAeStatus());
      }
    }, 450);
  }

  private displayName(id: string): string {
    const def = this.itemMap.get(id);
    return def?.nameZh || def?.name || id;
  }

  private buildStarterIsland(): WorldSnapshot {
    const sx = 25;
    const sy = 16;
    const sz = 25;
    const origin = { x: -12, y: 58, z: -12 };
    const palette: BlockStateInfo[] = [{ id: 'minecraft:air' }];
    const paletteIdx = new Map<string, number>([['minecraft:air|', 0]]);
    const blocks = new Array<number>(sx * sy * sz).fill(0);
    const blockEntities: Record<string, BlockEntitySummary> = {};

    const getPalette = (st: BlockStateInfo): number => {
      const k = `${st.id}|${st.shape ?? ''}|${st.waterlogged ? 'w' : ''}`;
      const existing = paletteIdx.get(k);
      if (existing !== undefined) return existing;
      const idx = palette.length;
      palette.push(st);
      paletteIdx.set(k, idx);
      return idx;
    };

    const set = (wx: number, wy: number, wz: number, st: BlockStateInfo, be?: BlockEntitySummary) => {
      const lx = wx - origin.x;
      const ly = wy - origin.y;
      const lz = wz - origin.z;
      if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) return;
      blocks[lx + sx * (lz + sz * ly)] = getPalette(st);
      if (be) blockEntities[`${wx},${wy},${wz}`] = be;
    };

    // Main skyblock island platform (y = 62..64)
    for (let x = -5; x <= 5; x++) {
      for (let z = -5; z <= 5; z++) {
        const dist = Math.hypot(x, z);
        if (dist <= 5.4) {
          set(x, 64, z, { id: 'minecraft:grass_block', shape: 'cube' });
        }
        if (dist <= 4.3) {
          set(x, 63, z, { id: 'minecraft:dirt', shape: 'cube' });
        }
        if (dist <= 3.1) {
          set(x, 62, z, { id: 'minecraft:cobblestone', shape: 'cube' });
        }
        if (dist <= 1.8) {
          set(x, 61, z, { id: 'minecraft:stone', shape: 'cube' });
        }
      }
    }

    // Oak tree at (-3, 65, -3)
    for (let y = 65; y <= 69; y++) set(-3, y, -3, { id: 'minecraft:oak_log', shape: 'cube' });
    for (let dy = 68; dy <= 70; dy++) {
      const r = dy === 70 ? 1 : 2;
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.abs(dx) === r && Math.abs(dz) === r && dy !== 68) continue;
          if (dx === 0 && dz === 0 && dy < 70) continue;
          set(-3 + dx, dy, -3 + dz, { id: 'minecraft:oak_leaves', shape: 'cube' });
        }
      }
    }

    // Cobblestone generator pit (water + cobble + lava)
    set(2, 64, -3, { id: 'minecraft:water', shape: 'fluid' });
    set(3, 64, -3, { id: 'minecraft:cobblestone', shape: 'cube' });
    set(4, 64, -3, { id: 'minecraft:lava', shape: 'fluid', lightLevel: 15 });
    set(2, 63, -3, { id: 'minecraft:cobblestone', shape: 'cube' });
    set(3, 63, -3, { id: 'minecraft:cobblestone', shape: 'cube' });
    set(4, 63, -3, { id: 'minecraft:cobblestone', shape: 'cube' });

    // Starter workstations
    set(0, 65, -2, { id: 'minecraft:crafting_table', shape: 'cube' });
    set(8, 65, 2, { id: 'fluxnetworks:flux_controller', shape: 'cube' }, { type: 'fluxnetworks:flux_controller' });

    set(1, 65, -2, { id: 'minecraft:furnace', shape: 'cube', props: { facing: 'south', lit: 'true' } }, {
      type: 'minecraft:furnace',
      progress: { current: 120, max: 200 },
      items: [{ id: 'minecraft:cobblestone', count: 16, slot: 0 }],
    });
    set(-1, 65, -2, { id: 'exdeorum:oak_sieve', shape: 'slab_top' }, {
      type: 'exdeorum:sieve',
      extra: { mesh: 'exdeorum:string_mesh', progress: '45%' },
    });
    set(-2, 65, 2, { id: 'minecraft:chest', shape: 'cube' }, {
      type: 'minecraft:chest',
      customName: 'Web Modpacks Starter Supplies',
      items: [
        { id: 'exdeorum:wooden_crook', count: 1, slot: 0 },
        { id: 'exdeorum:dust', count: 64, slot: 1 },
        { id: 'ae2:certus_quartz_crystal', count: 16, slot: 2 },
      ],
    });

    // Item display blocks: right-click places/takes the held item (no GUI)
    set(-1, 65, 1, { id: 'ars_nouveau:arcane_pedestal', shape: 'cube' }, {
      type: 'ars_nouveau:arcane_pedestal',
    });
    set(-2, 65, 1, { id: 'actuallyadditions:display_stand', shape: 'cube' }, {
      type: 'actuallyadditions:display_stand',
    });
    set(1, 65, 1, { id: 'ars_nouveau:arcane_platform', shape: 'cube' }, {
      type: 'ars_nouveau:arcane_platform',
    });
    set(2, 65, 1, { id: 'pneumaticcraft:display_shelf', shape: 'cube' }, {
      type: 'pneumaticcraft:display_shelf',
    });
    set(3, 65, 1, { id: 'create:brass_funnel', shape: 'cube' }, {
      type: 'create:brass_funnel',
      filterItem: 'minecraft:iron_ingot',
      filterCount: 8,
    });
    set(4, 65, 1, { id: 'create:chute', shape: 'cube' }, {
      type: 'create:chute',
      filterItem: 'minecraft:oak_planks',
      filterCount: 16,
    });

    // AE2 Tech Pad (connected via glass bridge on east side)
    for (let x = 6; x <= 9; x++) {
      for (let z = -2; z <= 2; z++) {
        set(x, 64, z, { id: x === 6 ? 'minecraft:glass' : 'minecraft:stone', shape: 'cube' });
      }
    }
    set(8, 65, 0, { id: 'ae2:controller', shape: 'cube', props: { state: 'online' }, lightLevel: 7 }, {
      type: 'ae2:controller',
      energy: { stored: 480000, capacity: 500000, unit: 'AE' },
      extra: { channels: '6 / 32', online: true },
    });
    set(8, 65, -1, { id: 'ae2:drive', shape: 'cube' }, {
      type: 'ae2:drive',
      extra: { cellsInstalled: '4 / 10', bytesUsed: '18,432 / 65,536' },
    });
    set(8, 65, 1, { id: 'ae2:64k_crafting_storage', shape: 'cube' }, {
      type: 'ae2:crafting_unit',
      extra: { storage: '64k', coProcessors: 4 },
    });
    set(7, 65, 0, { id: 'ae2:fluix_glass_cable', shape: 'cable' });
    set(7, 65, 1, { id: 'ae2:pattern_provider', shape: 'cube' }, {
      type: 'ae2:pattern_provider',
      extra: { patterns: AE2_PATTERNS.length },
    });
    set(6, 65, 0, { id: 'ae2:crafting_terminal', shape: 'cube', props: { facing: 'west' } }, {
      type: 'ae2:crafting_terminal',
      extra: { linkedGrid: '8,65,0' },
    });

    // Lighting & details
    set(4, 65, 3, { id: 'minecraft:lantern', shape: 'torch', lightLevel: 15 });
    set(-4, 65, 3, { id: 'minecraft:torch', shape: 'torch', lightLevel: 14 });
    set(2, 65, 3, { id: 'minecraft:oak_slab', shape: 'slab_bottom' });
    set(1, 65, 3, { id: 'minecraft:oak_sapling', shape: 'cross' });
    set(8, 66, 0, { id: 'allthemodium:allthemodium_block', shape: 'cube', lightLevel: 8 });

    return {
      dimension: 'minecraft:overworld',
      origin,
      size: [sx, sy, sz],
      spawn: { x: 0, y: 65, z: 2 },
      bounds: {
        minX: origin.x,
        minY: origin.y,
        minZ: origin.z,
        maxX: origin.x + sx - 1,
        maxY: origin.y + sy - 1,
        maxZ: origin.z + sz - 1,
      },
      palette,
      blocks,
      blockEntities,
      droppedItems: [
        { entityId: 1001, itemId: 'ae2:certus_quartz_crystal', count: 3, x: -1.2, y: 65.6, z: -1.1, age: 12 },
        { entityId: 1002, itemId: 'minecraft:oak_sapling', count: 1, x: -2.6, y: 65.2, z: -2.2, age: 25 },
      ],
      revision: 1,
    };
  }

  private buildStarterQuests(): QuestBookData {
    return {
      available: true,
      title: 'Web Modpacks',
      teamName: this.config.playerName || 'Huyil',
      chapters: [
        {
          id: 'getting_started',
          title: '空岛启程 · Getting Started',
          group: 'Preview',
          icon: 'minecraft:oak_sapling',
          order: 0,
          completedCount: 0,
          totalCount: 4,
          quests: [
            {
              id: 'q_welcome',
              chapterId: 'getting_started',
              title: '欢迎来到 Web Modpacks',
              subtitle: '点击勾选完成引导任务',
              description: [
                '你已进入 Web Modpacks v2.0 架构。',
                '当前为本地预览联调环境；当 MCSManager 上的 NeoForge 服务端启动并挂载 webmodpacks-bridge Mod 后，网关将无缝切换至实时真服。',
              ],
              icon: 'allthetweaks:atm_star',
              x: 0,
              y: 0,
              shape: 'hexagon',
              dependencies: [],
              tasks: [{ id: 't_check', type: 'checkmark', title: '确认已了解空岛基础操作', count: 1, progress: 0, completed: false }],
              rewards: [{ id: 'r_welcome_1', type: 'item', item: 'minecraft:oak_log', count: 16, claimed: false }],
              status: 'available',
              canClaim: false,
            },
            {
              id: 'q_pebbles',
              chapterId: 'getting_started',
              title: '第一块圆石',
              subtitle: '收集石子或刷石机产出圆石',
              description: ['在空岛中，4 颗 Ex Deorum 石子可以合成为 1 块圆石，也可以使用右侧刷石机持续采集。'],
              icon: 'minecraft:cobblestone',
              x: 2.5,
              y: 0,
              dependencies: ['q_welcome'],
              tasks: [{ id: 't_cobble', type: 'item', item: 'minecraft:cobblestone', count: 32, progress: 0, completed: false }],
              rewards: [{ id: 'r_cobble', type: 'item', item: 'exdeorum:oak_sieve', count: 1, claimed: false }],
              status: 'locked',
              canClaim: false,
            },
            {
              id: 'q_sieve',
              chapterId: 'getting_started',
              title: '筛出矿物与赛特斯石英',
              subtitle: 'Ex Deorum 核心起步流程',
              description: ['使用橡木筛子筛尘土获得赛特斯石英与红石，迈向自动化第一步。'],
              icon: 'exdeorum:oak_sieve',
              x: 5,
              y: 0,
              dependencies: ['q_pebbles'],
              tasks: [{ id: 't_certus', type: 'item', item: 'ae2:certus_quartz_crystal', count: 16, progress: 0, completed: false }],
              rewards: [{ id: 'r_sieve', type: 'item', item: 'ae2:charged_certus_quartz_crystal', count: 8, claimed: false }],
              status: 'locked',
              canClaim: false,
            },
            {
              id: 'q_crook',
              chapterId: 'getting_started',
              title: '木钩子与树苗',
              subtitle: '用 JEI 查询配方并合成木钩子',
              description: ['按 C 打开工作台，或点击 JEI 中的木钩子配方按 + 一键填入合成。'],
              icon: 'exdeorum:wooden_crook',
              x: 2.5,
              y: 2,
              dependencies: ['q_welcome'],
              tasks: [{ id: 't_crook', type: 'item', item: 'exdeorum:wooden_crook', count: 1, progress: 0, completed: false }],
              rewards: [{ id: 'r_crook', type: 'item', item: 'minecraft:oak_sapling', count: 8, claimed: false }],
              status: 'locked',
              canClaim: false,
            },
          ],
        },
        {
          id: 'ae2_automation',
          title: '应用能源 2 · Applied Energistics 2',
          group: 'Tech',
          icon: 'ae2:controller',
          order: 1,
          completedCount: 0,
          totalCount: 3,
          quests: [
            {
              id: 'q_ae_network',
              chapterId: 'ae2_automation',
              title: '接入 ME 网络',
              subtitle: '在 3D 空岛右键点击 ME 终端或打开顶栏 ME 终端',
              description: ['你的空岛东侧已经建好一套基础 ME 网络（控制器 + 驱动器 + 64k CPU + 样板供应器）。'],
              icon: 'ae2:controller',
              x: 0,
              y: 0,
              shape: 'gear',
              dependencies: [],
              tasks: [{ id: 't_ae_check', type: 'checkmark', title: '检查 ME 控制器与存储容量', count: 1, progress: 0, completed: false }],
              rewards: [{ id: 'r_ae_1', type: 'item', item: 'ae2:fluix_crystal', count: 16, claimed: false }],
              status: 'available',
              canClaim: false,
            },
            {
              id: 'q_ae_processors',
              chapterId: 'ae2_automation',
              title: '批量自动合成处理器',
              subtitle: '在 ME 终端发起 4x 运算处理器自动合成',
              description: ['打开 ME 终端，切换到可合成物品，请求合成运算处理器或 4k 存储元件，观察 CPU 实时推进。'],
              icon: 'ae2:calculation_processor',
              x: 2.8,
              y: 0,
              dependencies: ['q_ae_network'],
              tasks: [{ id: 't_calc_proc', type: 'item', item: 'ae2:calculation_processor', count: 16, progress: 0, completed: false }],
              rewards: [{ id: 'r_ae_proc', type: 'item', item: 'ae2:engineering_processor', count: 4, claimed: false }],
              status: 'locked',
              canClaim: false,
            },
            {
              id: 'q_ae_4k_cell',
              chapterId: 'ae2_automation',
              title: '4k 存储元件自动化',
              subtitle: '通过多级递归样板自动合成 4k 存储元件',
              description: ['ME 规划器会自动递归拆解：4k 元件 → 4k 组件 → 运算处理器，一气呵成。'],
              icon: 'ae2:item_storage_cell_4k',
              x: 5.6,
              y: 0,
              dependencies: ['q_ae_processors'],
              tasks: [{ id: 't_4k_cell', type: 'item', item: 'ae2:item_storage_cell_4k', count: 1, progress: 0, completed: false }],
              rewards: [{ id: 'r_4k_cell', type: 'item', item: 'allthemodium:allthemodium_ingot', count: 3, claimed: false }],
              status: 'locked',
              canClaim: false,
            },
          ],
        },
        {
          id: 'allthemodium',
          title: '模组进阶 · Allthemodium',
          group: 'Endgame',
          icon: 'allthemodium:allthemodium_ingot',
          order: 2,
          completedCount: 0,
          totalCount: 2,
          quests: [
            {
              id: 'q_atm_ingot',
              chapterId: 'allthemodium',
              title: '收集 Allthemodium 锭',
              subtitle: '迈向模组终局的第一块基石',
              description: ['拥有 9 块 Allthemodium 锭，或合成一整块 Allthemodium 块。'],
              icon: 'allthemodium:allthemodium_ingot',
              x: 0,
              y: 0,
              shape: 'pentagon',
              dependencies: [],
              tasks: [{ id: 't_atm_ingot', type: 'item', item: 'allthemodium:allthemodium_ingot', count: 9, progress: 0, completed: false }],
              rewards: [{ id: 'r_atm_ingot', type: 'item', item: 'minecraft:diamond', count: 16, claimed: false }],
              status: 'available',
              canClaim: false,
            },
            {
              id: 'q_atm_star',
              chapterId: 'allthemodium',
              title: '终极目标：终局之星',
              subtitle: '模组终局毕业勋章',
              description: ['连接你的 NeoForge 服务端后，这里将同步真实服务器里的全部 FTB Quests 章节与终局任务线。'],
              icon: 'allthetweaks:atm_star',
              x: 3,
              y: 0,
              shape: 'hexagon',
              dependencies: ['q_atm_ingot'],
              tasks: [{ id: 't_atm_star', type: 'item', item: 'allthetweaks:atm_star', count: 1, progress: 0, completed: false }],
              rewards: [{ id: 'r_atm_star', type: 'xp_levels', title: '100 级经验', xp: 100, claimed: false }],
              status: 'locked',
              canClaim: false,
            },
          ],
        },
      ],
    };
  }

  private getTotalItemCount(itemId: string): number {
    return (this.player.inventory[itemId] ?? 0) + (this.aeStorage.get(itemId) ?? 0);
  }

  private recomputeQuestProgress(): void {
    const statusMap = new Map<string, string>();
    for (const ch of this.questBook.chapters) {
      for (const q of ch.quests) {
        for (const t of q.tasks) {
          if (t.type === 'item' && t.item) {
            const have = this.getTotalItemCount(t.item);
            t.progress = Math.min(t.count, Math.max(t.progress, have));
            if (t.progress >= t.count) t.completed = true;
          }
        }
        statusMap.set(q.id, q.status);
      }
    }

    for (const ch of this.questBook.chapters) {
      let completedCount = 0;
      for (const q of ch.quests) {
        const depsDone = q.dependencies.every((depId) => {
          const st = statusMap.get(depId);
          return st === 'completed' || st === 'claimed';
        });
        if (!depsDone) {
          q.status = 'locked';
          q.canClaim = false;
          continue;
        }
        const allTasksDone = q.tasks.every((t) => t.completed);
        if (allTasksDone) {
          const allClaimed = q.rewards.length > 0 && q.rewards.every((r) => r.claimed);
          q.status = allClaimed ? 'claimed' : 'completed';
          q.canClaim = q.rewards.some((r) => !r.claimed);
          completedCount++;
        } else {
          q.status = 'available';
          q.canClaim = false;
        }
        statusMap.set(q.id, q.status);
      }
      ch.completedCount = completedCount;
      ch.totalCount = ch.quests.length;
    }
  }

  private priorityKey(p: AePriorityPos): string {
    return `${Math.floor(Number(p.x))},${Math.floor(Number(p.y))},${Math.floor(Number(p.z))}`;
  }

  private isPriorityHost(key: string): boolean {
    const type = this.world.blockEntities[key]?.type;
    return type === 'ae2:drive' || type === 'ae2:chest' || type === 'ae2:interface' || type === 'ae2:pattern_provider';
  }

  private worldIndex(wx: number, wy: number, wz: number): number {
    const [sx, sy, sz] = this.world.size;
    const lx = wx - this.world.origin.x;
    const ly = wy - this.world.origin.y;
    const lz = wz - this.world.origin.z;
    if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) return -1;
    return lx + sx * (lz + sz * ly);
  }

  private getOrAddPalette(state: BlockStateInfo): number {
    const idx = this.world.palette.findIndex(
      (p) => p.id === state.id && (p.shape ?? 'cube') === (state.shape ?? 'cube') && !!p.waterlogged === !!state.waterlogged,
    );
    if (idx >= 0) return idx;
    this.world.palette.push(state);
    return this.world.palette.length - 1;
  }

  private inferShape(id: string): BlockStateInfo['shape'] {
    if (id.includes('water') || id.includes('lava')) return 'fluid';
    if (id.includes('slab')) return 'slab_bottom';
    if (id.includes('sieve')) return 'slab_top';
    if (id.includes('torch') || id.includes('lantern')) return 'torch';
    if (id.includes('cable')) return 'cable';
    if (id.includes('sapling')) return 'cross';
    return 'cube';
  }

  private givePlayer(itemId: string, count: number): void {
    this.player.inventory[itemId] = (this.player.inventory[itemId] ?? 0) + count;
    if (!this.player.hotbar.includes(itemId)) {
      const emptyIdx = this.player.hotbar.indexOf(null);
      if (emptyIdx >= 0) this.player.hotbar[emptyIdx] = itemId;
    }
  }

  private consumePlayer(itemId: string, count: number): boolean {
    const have = this.player.inventory[itemId] ?? 0;
    if (have < count) return false;
    const next = have - count;
    if (next <= 0) delete this.player.inventory[itemId];
    else this.player.inventory[itemId] = next;
    return true;
  }

  getHandshake(assetPackAvailable: boolean): ServerHandshake {
    return {
      protocolVersion: 2,
      mode: 'mock',
      packId: this.config.packId || 'webmodpacks',
      packName: 'Web Modpacks',
      mcVersion: '1.21.1',
      loaderVersion: 'neoforge-21.1.172',
      modVersion: '2.0.0-sim',
      serverName: 'Web Modpacks 预览模拟器（等待真服 Bridge 连接）',
      tps: 20.0,
      mspt: 4.2,
      onlinePlayers: 1,
      dimension: 'minecraft:overworld',
      capabilities: { world: true, recipes: true, ae2: true, ftbQuests: true, jadeNbt: true },
      assetPackAvailable,
      bridgeConnected: false,
      bridgeUrl: this.config.bridgeWsUrl,
    };
  }

  private getAeStatus(): AeNetworkStatus {
    const craftableSet = new Set(this.aePatterns.keys());
    const allIds = new Set<string>([...this.aeStorage.keys(), ...craftableSet]);
    const items = Array.from(allIds)
      .map((id) => ({
        id,
        amount: this.aeStorage.get(id) ?? 0,
        craftable: craftableSet.has(id),
      }))
      .filter((x) => x.amount > 0 || x.craftable)
      .sort((a, b) => b.amount - a.amount || a.id.localeCompare(b.id));

    const now = Date.now();
    const buildTasks = (itemId: string, remaining: number, visited = new Set<string>()): Array<{ outputId: string; outputAmount: number; remaining: number; inputs: Array<{ id: string; amount: number; kind: 'item' }> }> => {
      if (visited.has(itemId) || visited.size >= 16) return [];
      const pat = this.aePatterns.get(itemId);
      if (!pat) return [];
      const nextVisited = new Set(visited);
      nextVisited.add(itemId);
      const node = {
        outputId: itemId,
        outputAmount: pat.outputCount,
        remaining,
        inputs: pat.inputs.map((inp) => ({ id: inp.item, amount: inp.count * Math.max(1, Math.ceil(remaining / pat.outputCount)), kind: 'item' as const })),
      };
      const sub: typeof node[] = [];
      for (const inp of pat.inputs) {
        if (this.aePatterns.has(inp.item)) {
          sub.push(...buildTasks(inp.item, inp.count * Math.max(1, Math.ceil(remaining / pat.outputCount)), nextVisited));
        }
      }
      return [node, ...sub];
    };

    const cpus = this.aeCpus.map((c) => {
      const rem = c.job ? Math.max(0, c.job.targetAmount - c.job.craftedAmount) : 0;
      const tasks = c.job ? buildTasks(c.job.targetItem, Math.max(1, rem)) : undefined;
      const entries = c.job
        ? [
            { itemId: c.job.targetItem, kind: 'item' as const, active: 0, stored: c.job.craftedAmount, pending: rem },
            ...((tasks?.[0]?.inputs ?? []).map((inp) => ({
              itemId: inp.id,
              kind: 'item' as const,
              active: 0,
              stored: Math.min(this.aeStorage.get(inp.id) ?? 0, inp.amount),
              pending: Math.max(0, inp.amount - (this.aeStorage.get(inp.id) ?? 0)),
            }))),
          ]
        : undefined;
      return {
        id: c.id,
        name: c.name,
        storageBytes: c.storageBytes,
        coProcessors: c.coProcessors,
        busy: c.job !== null,
        job: c.job
          ? {
              targetItem: c.job.targetItem,
              targetAmount: c.job.targetAmount,
              craftedAmount: c.job.craftedAmount,
              remainingAmount: rem,
              elapsedMs: now - c.job.startedAt,
              percent: Math.min(100, Math.round((c.job.craftedAmount / c.job.targetAmount) * 100)),
              suspended: false,
              entries,
              tasks,
            }
          : undefined,
      };
    });

    return {
      available: true,
      online: true,
      controllerPos: { x: 8, y: 65, z: 0 },
      storedEnergyAe: 482_400,
      maxEnergyAe: 500_000,
      idlePowerUsageAe: 14.5,
      usedChannels: 6,
      maxChannels: 32,
      usedItemBytes: items.reduce((acc, it) => acc + Math.ceil(it.amount / 64) * 8 + 64, 0),
      totalItemBytes: 65536,
      usedItemTypes: Math.min(63, items.length),
      totalItemTypes: 63,
      storageByType: {
        item: {
          usedBytes: items.reduce((acc, it) => acc + Math.ceil(it.amount / 64) * 8 + 64, 0),
          totalBytes: 65536,
          usedTypes: Math.min(63, items.length),
          totalTypes: 63,
        },
        fluid: {
          usedBytes: 512,
          totalBytes: 16384,
          usedTypes: 2,
          totalTypes: 5,
        },
        chemical: {
          usedBytes: 256,
          totalBytes: 4096,
          usedTypes: 1,
          totalTypes: 5,
        },
      },
      items,
      cpus,
    };
  }

  private planAeCraft(params: AeCraftPlanParams): AeCraftPlan {
    const start = Date.now();
    const targetItem = params.itemId;
    const targetAmount = Math.max(1, Math.min(4096, Math.floor(params.amount)));
    const simulatedStock = new Map(this.aeStorage);
    const consume = new Map<string, number>();
    const stepsMap = new Map<string, AePlanStep>();
    const missingMap = new Map<string, number>();

    const recordStep = (id: string, delta: Partial<AePlanStep>) => {
      const cur = stepsMap.get(id) ?? { itemId: id, needed: 0, available: this.aeStorage.get(id) ?? 0, toCraft: 0, missing: 0 };
      cur.needed += delta.needed ?? 0;
      cur.toCraft += delta.toCraft ?? 0;
      cur.missing += delta.missing ?? 0;
      stepsMap.set(id, cur);
    };

    const resolve = (itemId: string, need: number, depth: number, isRoot: boolean): void => {
      if (depth > 12) {
        missingMap.set(itemId, (missingMap.get(itemId) ?? 0) + need);
        recordStep(itemId, { needed: need, missing: need });
        return;
      }

      let remaining = need;
      if (!isRoot) {
        const have = simulatedStock.get(itemId) ?? 0;
        const take = Math.min(have, remaining);
        if (take > 0) {
          simulatedStock.set(itemId, have - take);
          consume.set(itemId, (consume.get(itemId) ?? 0) + take);
          remaining -= take;
        }
      }

      if (remaining <= 0) {
        recordStep(itemId, { needed: need });
        return;
      }

      const pattern = this.aePatterns.get(itemId);
      if (!pattern) {
        missingMap.set(itemId, (missingMap.get(itemId) ?? 0) + remaining);
        recordStep(itemId, { needed: need, missing: remaining });
        return;
      }

      const batches = Math.ceil(remaining / pattern.outputCount);
      const produced = batches * pattern.outputCount;
      recordStep(itemId, { needed: need, toCraft: produced });

      for (const inp of pattern.inputs) {
        resolve(inp.item, inp.count * batches, depth + 1, false);
      }

      const leftover = produced - remaining;
      if (leftover > 0) {
        simulatedStock.set(itemId, (simulatedStock.get(itemId) ?? 0) + leftover);
      }
    };

    resolve(targetItem, targetAmount, 0, true);

    const missing = Array.from(missingMap.entries()).map(([itemId, amount]) => ({ itemId, amount }));
    const steps = Array.from(stepsMap.values());
    const bytesRequired = Math.max(64, steps.reduce((acc, s) => acc + (s.needed + s.toCraft) * 16, 0));
    const plan: AeCraftPlan = {
      planId: `plan-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      itemId: targetItem,
      amount: targetAmount,
      canSubmit: missing.length === 0,
      bytesRequired,
      simulationMs: Math.max(1, Date.now() - start),
      steps,
      missing,
    };

    this.pendingPlans.set(plan.planId, { plan, consume });
    if (this.pendingPlans.size > 32) {
      const oldest = this.pendingPlans.keys().next().value;
      if (oldest) this.pendingPlans.delete(oldest);
    }
    return plan;
  }

  async handle(method: BridgeMethod, params: Record<string, any> = {}, assetPackAvailable = false): Promise<unknown> {
    switch (method) {
      case 'server.handshake':
        return this.getHandshake(assetPackAvailable);

      case 'world.snapshot':
        return this.world;

      case 'world.place': {
        const p = params as WorldPlaceParams;
        const idx = this.worldIndex(p.x, p.y, p.z);
        if (idx < 0) throw new Error('坐标超出空岛可编辑范围');
        const itemId = p.itemId || this.player.hotbar[this.player.selectedHotbar];
        if (!itemId) throw new Error('当前热栏槽位为空');
        const def = this.itemMap.get(itemId);
        if (def && !def.isBlock) throw new Error(`${def.nameZh || def.name} 不是可放置方块`);
        if (!this.player.creative && !this.consumePlayer(itemId, 1)) throw new Error(`背包中 ${this.displayName(itemId)} 数量不足`);

        const prevState = this.world.palette[this.world.blocks[idx]];
        const waterlogged = prevState?.id === 'minecraft:water' && itemId !== 'minecraft:water';
        const faceFacingBlock = itemId === 'ars_nouveau:arcane_pedestal' || itemId === 'ars_nouveau:arcane_platform';
        const props = faceFacingBlock && p.face
          ? { facing: p.face }
          : p.facing ? { facing: p.facing } : undefined;
        const nextState: BlockStateInfo = { id: itemId, shape: this.inferShape(itemId), props, waterlogged: waterlogged || undefined };
        this.world.blocks[idx] = this.getOrAddPalette(nextState);
        this.world.revision++;

        const delta: WorldDelta = {
          dimension: this.world.dimension,
          revision: this.world.revision,
          changes: [{ x: p.x, y: p.y, z: p.z, state: nextState }],
        };
        this.emit('world.delta', delta);
        this.emit('player.updated', this.player);
        return { state: nextState, player: this.player, revision: this.world.revision };
      }

      case 'world.break': {
        const p = params as WorldBreakParams;
        const idx = this.worldIndex(p.x, p.y, p.z);
        if (idx < 0) throw new Error('坐标超出空岛范围');
        const current = this.world.palette[this.world.blocks[idx]];
        if (!current || current.id === 'minecraft:air') throw new Error('目标位置已经是空气');

        const nextState: BlockStateInfo = current.waterlogged
          ? { id: 'minecraft:water', shape: 'fluid' }
          : { id: 'minecraft:air' };
        this.world.blocks[idx] = this.getOrAddPalette(nextState);
        delete this.world.blockEntities[`${p.x},${p.y},${p.z}`];
        this.world.revision++;

        if (!this.player.creative && current.id !== 'minecraft:water' && current.id !== 'minecraft:lava') {
          const dropId = current.id === 'minecraft:grass_block' ? 'minecraft:dirt' : current.id;
          this.world.droppedItems.push({
            entityId: ++this.entitySeq,
            itemId: dropId,
            count: 1,
            x: p.x + 0.5,
            y: p.y + 0.35,
            z: p.z + 0.5,
            age: 0,
          });
          // Cobble generator auto-regenerates when breaking cobblestone adjacent to water & lava
          if (p.x === 3 && p.y === 64 && p.z === -3) {
            setTimeout(() => {
              const cobbleState: BlockStateInfo = { id: 'minecraft:cobblestone', shape: 'cube' };
              this.world.blocks[idx] = this.getOrAddPalette(cobbleState);
              this.world.revision++;
              this.emit('world.delta', {
                dimension: this.world.dimension,
                revision: this.world.revision,
                changes: [{ x: p.x, y: p.y, z: p.z, state: cobbleState }],
              });
            }, 600);
          }
        }

        this.recomputeQuestProgress();
        this.emit('world.delta', {
          dimension: this.world.dimension,
          revision: this.world.revision,
          changes: [{ x: p.x, y: p.y, z: p.z, state: nextState, blockEntity: null }],
        });
        this.emit('world.entities', this.world.droppedItems);
        this.emit('player.updated', this.player);
        this.emit('quests.updated', this.questBook);
        return { state: nextState, player: this.player, revision: this.world.revision };
      }

      case 'world.entities':
        return this.world.droppedItems;

      case 'world.mobs':
        return [];

      case 'world.ultiminePreview': {
        const px = Math.floor(Number(params.x ?? 0));
        const py = Math.floor(Number(params.y ?? 65));
        const pz = Math.floor(Number(params.z ?? 0));
        return {
          available: true,
          shape: 'shapeless',
          positions: [{ x: px, y: py, z: pz }],
        };
      }

      case 'world.ultimineCycleShape':
        return { available: true, shape: 'shapeless' };

      case 'world.cameraSync': {
        const p = params as Record<string, unknown>;
        const x = Number(p.x), y = Number(p.y), z = Number(p.z);
        if ([x, y, z].every(Number.isFinite)) {
          this.savedCameraView = {
            x, y, z,
            yaw: Number.isFinite(Number(p.yaw)) ? Number(p.yaw) : 0,
            pitch: Number.isFinite(Number(p.pitch)) ? Number(p.pitch) : 0,
            radius: Number.isFinite(Number(p.radius)) ? Number(p.radius) : 28,
            fov: Number.isFinite(Number(p.fov)) ? Number(p.fov) : 48,
            dimension: typeof p.dimension === 'string' ? p.dimension : this.player.dimension,
          };
        }
        return { ok: true };
      }

      case 'world.pickup': {
        const p = params as WorldPickupParams;
        const picked: Array<{ itemId: string; count: number }> = [];
        const remaining: DroppedItem[] = [];
        const hasRange = p.x !== undefined && p.y !== undefined && p.z !== undefined && p.radius !== undefined;
        const rSq = hasRange ? Math.max(1, p.radius!) ** 2 : 0;
        for (const item of this.world.droppedItems) {
          const inRange = hasRange && (item.x - p.x!) ** 2 + (item.y - p.y!) ** 2 + (item.z - p.z!) ** 2 <= rSq;
          if (p.all || (p.entityId !== undefined && item.entityId === p.entityId) || inRange) {
            this.givePlayer(item.itemId, item.count);
            picked.push({ itemId: item.itemId, count: item.count });
          } else {
            remaining.push(item);
          }
        }
        this.world.droppedItems = remaining;
        this.recomputeQuestProgress();
        this.emit('world.entities', remaining);
        this.emit('player.updated', this.player);
        this.emit('quests.updated', this.questBook);
        return { picked, remaining, player: this.player } satisfies WorldPickupResult & { player: PlayerState };
      }

      case 'menu.open':
      case 'menu.state': {
        const bx = Number(params.x ?? 0);
        const by = Number(params.y ?? 65);
        const bz = Number(params.z ?? 0);
        const idx = this.worldIndex(bx, by, bz);
        const st = idx >= 0 ? this.world.palette[this.world.blocks[idx]] : { id: 'minecraft:chest' };
        const be = this.world.blockEntities[`${bx},${by},${bz}`];
        const slots = Array.from({ length: 9 }, (_, i) => {
          const found = be?.items?.find((it) => it.slot === i);
          return { index: i, x: (i % 9) * 18, y: 0, item: found ? { id: found.id, count: found.count } : null, role: 'storage' as const };
        });
        const isMek = st.id.startsWith('mekanism:');
        const counts = mockUpgradeCounts(be);
        const menu: MachineMenuState = {
          pos: { x: bx, y: by, z: bz },
          blockId: st.id,
          title: be?.customName || this.displayName(st.id),
          energy: be?.energy,
          progress: be?.progress,
          slots,
          ...(isMek ? { uiStyle: 'mekanism' as const } : {}),
          ...(isMek
            ? {
                upgrades: MOCK_MEK_UPGRADES.map((u) => ({
                  id: u.id,
                  count: counts[u.id] ?? 0,
                  max: u.max,
                  supported: true,
                })),
              }
            : {}),
        };
        return menu;
      }

      case 'menu.transfer': {
        const bx = Number(params.x ?? 0);
        const by = Number(params.y ?? 65);
        const bz = Number(params.z ?? 0);
        const beKey = `${bx},${by},${bz}`;
        const be = (this.world.blockEntities[beKey] ??= { type: 'minecraft:chest', items: [] });
        be.items ??= [];
        const dir = String(params.direction ?? 'to_player');
        const amount = Math.max(1, Math.min(64, Number(params.amount ?? 64)));
        const idxT = this.worldIndex(bx, by, bz);
        const targetBlockId = idxT >= 0 ? this.world.palette[this.world.blocks[idxT]]?.id ?? '' : '';
        if (dir === 'to_player') {
          const reqItemId = params.itemId !== undefined && params.itemId !== null ? String(params.itemId) : '';
          const upDef = MOCK_MEK_UPGRADES.find((u) => u.id === reqItemId);
          if (upDef && params.slotIndex === undefined && targetBlockId.startsWith('mekanism:')) {
            // Uninstall mock Mekanism upgrades
            const counts = mockUpgradeCounts(be);
            const cur = counts[reqItemId] ?? 0;
            const remove = Math.min(amount, cur);
            if (remove > 0) {
              counts[reqItemId] = cur - remove;
              this.givePlayer(reqItemId, remove);
            }
          } else {
            const slotIdx = Number(params.slotIndex ?? 0);
            const found = be.items.find((it) => it.slot === slotIdx);
            if (found && found.count > 0) {
              const take = Math.min(amount, found.count);
              found.count -= take;
              this.givePlayer(found.id, take);
              if (found.count <= 0) be.items = be.items.filter((it) => it !== found);
            }
          }
        } else if (dir === 'to_machine') {
          const itemId = String(params.itemId ?? '');
          const upDef = MOCK_MEK_UPGRADES.find((u) => u.id === itemId);
          if (upDef && targetBlockId.startsWith('mekanism:')) {
            // Install mock Mekanism upgrades
            const have = this.player.inventory[itemId] ?? 0;
            const counts = mockUpgradeCounts(be);
            const cur = counts[itemId] ?? 0;
            const install = Math.min(have, amount, Math.max(0, upDef.max - cur));
            if (install > 0) {
              this.consumePlayer(itemId, install);
              counts[itemId] = cur + install;
            }
          } else {
            const have = this.player.inventory[itemId] ?? 0;
            const move = Math.min(have, amount);
            if (move > 0) {
              this.consumePlayer(itemId, move);
              const existing = be.items.find((it) => it.id === itemId);
              if (existing) existing.count += move;
              else {
                const used = new Set(be.items.map((it) => it.slot ?? 0));
                let slot = 0;
                while (used.has(slot)) slot++;
                be.items.push({ id: itemId, count: move, slot });
              }
            }
          }
        } else if (dir === 'machine_to_machine') {
          const srcX = Number(params.srcX ?? bx);
          const srcY = Number(params.srcY ?? by);
          const srcZ = Number(params.srcZ ?? bz);
          const srcSlot = Number(params.srcSlot ?? 0);
          const targetSlot =
            params.slotIndex !== undefined && params.slotIndex !== null ? Number(params.slotIndex) : -1;
          const srcKey = `${srcX},${srcY},${srcZ}`;
          if (!(srcKey === beKey && targetSlot >= 0 && srcSlot === targetSlot)) {
            const srcBe = (this.world.blockEntities[srcKey] ??= { type: 'minecraft:chest', items: [] });
            srcBe.items ??= [];
            const srcItem = srcBe.items.find((it) => (it.slot ?? 0) === srcSlot);
            if (srcItem && srcItem.count > 0) {
              const move = Math.min(amount, srcItem.count);
              if (targetSlot >= 0) {
                const dstItem = be.items.find((it) => (it.slot ?? 0) === targetSlot);
                if (!dstItem) {
                  srcItem.count -= move;
                  if (srcItem.count <= 0) srcBe.items = srcBe.items.filter((it) => it !== srcItem);
                  be.items.push({ id: srcItem.id, count: move, slot: targetSlot });
                } else if (dstItem.id === srcItem.id) {
                  const space = Math.max(0, 64 - dstItem.count);
                  const add = Math.min(space, move);
                  if (add > 0) {
                    dstItem.count += add;
                    srcItem.count -= add;
                    if (srcItem.count <= 0) srcBe.items = srcBe.items.filter((it) => it !== srcItem);
                  }
                } else if (move >= srcItem.count) {
                  // Clean 2-slot swap
                  const tmpId = dstItem.id;
                  const tmpCnt = dstItem.count;
                  dstItem.id = srcItem.id;
                  dstItem.count = srcItem.count;
                  srcItem.id = tmpId;
                  srcItem.count = tmpCnt;
                }
              } else {
                const existing = be.items.find((it) => it.id === srcItem.id && it.count < 64);
                let rem = move;
                if (existing) {
                  const add = Math.min(64 - existing.count, rem);
                  existing.count += add;
                  rem -= add;
                }
                if (rem > 0) {
                  const used = new Set(be.items.map((it) => it.slot ?? 0));
                  let slot = 0;
                  while (used.has(slot)) slot++;
                  be.items.push({ id: srcItem.id, count: rem, slot });
                }
                srcItem.count -= move;
                if (srcItem.count <= 0) srcBe.items = srcBe.items.filter((it) => it !== srcItem);
              }
            }
          }
          const menu = (await this.handle('menu.state', { x: bx, y: by, z: bz })) as MachineMenuState;
          const srcMenu =
            srcKey !== beKey
              ? ((await this.handle('menu.state', { x: srcX, y: srcY, z: srcZ })) as MachineMenuState)
              : undefined;
          this.emit('player.updated', this.player);
          return { menu, ...(srcMenu ? { srcMenu } : {}), player: this.player };
        }
        const menu = (await this.handle('menu.state', { x: bx, y: by, z: bz })) as MachineMenuState;
        this.emit('player.updated', this.player);
        return { menu, player: this.player };
      }

      case 'menu.close':
        return { ok: true };

      case 'world.use': {
        const p = params as WorldUseParams;
        const idx = this.worldIndex(p.x, p.y, p.z);
        if (idx < 0) return { action: 'none' } satisfies WorldUseResult;
        const st = this.world.palette[this.world.blocks[idx]];
        const be = this.world.blockEntities[`${p.x},${p.y},${p.z}`];
        if (!st) return { action: 'none' } satisfies WorldUseResult;
        if (st.id === 'minecraft:air' || st.id === 'minecraft:cave_air' || st.id === 'minecraft:void_air') {
          return { action: 'none', message: '这里没有可交互的方块' } satisfies WorldUseResult;
        }
        if (st.id === 'minecraft:crafting_table') {
          return { action: 'open_crafting', message: '已打开工作台' } satisfies WorldUseResult;
        }
        if (st.id.startsWith('ae2:')) {
          return { action: 'open_ae2', message: '已连接至 ME 终端', blockEntity: be } satisfies WorldUseResult;
        }
        if (st.id.startsWith('fluxnetworks:')) {
          const flux = (await this.handle('flux.state', { x: p.x, y: p.y, z: p.z })) as FluxDeviceState;
          return { action: 'open_flux', message: `已打开通量设备: ${st.id}`, flux } satisfies WorldUseResult;
        }
        if (st.id === 'exdeorum:oak_sieve') {
          this.givePlayer('ae2:certus_quartz_crystal', 1);
          this.givePlayer('exdeorum:stone_pebble', 2);
          this.recomputeQuestProgress();
          this.emit('player.updated', this.player);
          this.emit('quests.updated', this.questBook);
          return { action: 'interacted', message: '筛网产出：1x 赛特斯石英水晶, 2x 石子', blockEntity: be } satisfies WorldUseResult;
        }
        if (
          st.id === 'ars_nouveau:arcane_pedestal' ||
          st.id === 'ars_nouveau:arcane_platform' ||
          st.id === 'actuallyadditions:display_stand' ||
          st.id === 'pneumaticcraft:display_shelf'
        ) {
          const key = `${p.x},${p.y},${p.z}`;
          const summary: BlockEntitySummary = be ?? { type: st.id };
          const emitItemChange = () => {
            this.world.blockEntities[key] = summary;
            this.world.revision++;
            this.emit('player.updated', this.player);
            this.emit('world.delta', {
              dimension: this.world.dimension,
              revision: this.world.revision,
              changes: [{ x: p.x, y: p.y, z: p.z, state: st, blockEntity: summary }],
            } satisfies WorldDelta);
          };
          if (summary.heldItem) {
            const taken = summary.heldItem;
            const count = summary.heldCount ?? 1;
            delete summary.heldItem;
            delete summary.heldCount;
            this.givePlayer(taken, count);
            emitItemChange();
            return {
              action: 'interacted',
              message: `取回 ${count}x ${this.displayName(taken)}`,
              blockEntity: summary,
            } satisfies WorldUseResult;
          }
          const heldId = this.player.hotbar[this.player.selectedHotbar];
          const canPlace = !!heldId && (this.player.creative || (this.player.inventory[heldId] ?? 0) > 0);
          if (!canPlace) {
            return { action: 'interacted', message: '当前没有可放置的物品', blockEntity: summary } satisfies WorldUseResult;
          }
          if (!this.player.creative) this.consumePlayer(heldId!, 1);
          summary.heldItem = heldId!;
          summary.heldCount = 1;
          emitItemChange();
          return {
            action: 'interacted',
            message: `放置 ${this.displayName(heldId!)}`,
            blockEntity: summary,
          } satisfies WorldUseResult;
        }
        if (st.id === 'minecraft:chest' || st.id === 'minecraft:furnace') {
          const menu = (await this.handle('menu.open', { x: p.x, y: p.y, z: p.z })) as MachineMenuState;
          return { action: 'open_menu', message: `已打开 ${this.displayName(st.id)}`, blockEntity: be, menu } satisfies WorldUseResult;
        }
        return { action: 'interacted', message: `交互：${this.displayName(st.id)}`, blockEntity: be } satisfies WorldUseResult;
      }

      case 'world.inspect': {
        const p = params as WorldBreakParams;
        const idx = this.worldIndex(p.x, p.y, p.z);
        const st = idx >= 0 ? this.world.palette[this.world.blocks[idx]] : { id: 'minecraft:air' };
        const def = this.itemMap.get(st.id);
        const modId = st.id.split(':')[0] || 'minecraft';
        const res: JadeInspectResult = {
          pos: { x: p.x, y: p.y, z: p.z },
          state: st,
          name: def?.name || st.id,
          nameZh: def?.nameZh,
          modId,
          modName: def?.modName || modId,
          hardness: st.id === 'minecraft:bedrock' ? -1 : 1.5,
          destroyProgressPerTick: this.player.creative ? 1 : st.id === 'minecraft:bedrock' ? 0 : 0.05,
          destroyTicks: this.player.creative ? 1 : st.id === 'minecraft:bedrock' ? -1 : 20,
          canHarvest: true,
          blockEntity: this.world.blockEntities[`${p.x},${p.y},${p.z}`],
        };
        return res;
      }

      case 'player.state':
        return this.player;

      case 'player.control': {
        const action = String(params.action ?? 'enter');
        const ctrl = this.mockControl;
        if (action === 'exit') {
          ctrl.controlling = false;
          ctrl.mode = 'off';
          ctrl.moving = false;
          ctrl.target = null;
          ctrl.forward = 0;
          ctrl.strafe = 0;
          ctrl.jump = false;
          ctrl.sneak = false;
          ctrl.sprint = false;
          this.player.controlling = false;
          this.player.controlMode = 'off';
          this.emit('player.moved', {
            controlling: false,
            mode: 'off',
            uuid: this.player.uuid,
            x: this.player.position.x,
            y: this.player.position.y,
            z: this.player.position.z,
            yaw: ctrl.yaw,
            pitch: ctrl.pitch,
            dimension: this.player.dimension,
            moving: false,
            seq: ctrl.seq,
          } satisfies PlayerControlState);
          return { ok: true, controlling: false, mode: 'off' };
        }
        if (!this.player.loggedIn) throw new Error('请先登录账号再控制角色');
        ctrl.mode = params.mode === 'firstPerson' ? 'firstPerson' : 'follow';
        ctrl.controlling = true;
        ctrl.moving = false;
        ctrl.target = null;
        ctrl.forward = 0;
        ctrl.strafe = 0;
        ctrl.jump = false;
        ctrl.sneak = false;
        ctrl.sprint = false;
        ctrl.seq = 0;
        if (typeof params.yaw === 'number' && Number.isFinite(params.yaw)) ctrl.yaw = params.yaw;
        if (typeof params.pitch === 'number' && Number.isFinite(params.pitch)) ctrl.pitch = params.pitch;
        this.player.controlling = true;
        this.player.controlMode = ctrl.mode;
        this.emit('player.moved', {
          controlling: true,
          mode: ctrl.mode,
          uuid: this.player.uuid,
          x: this.player.position.x,
          y: this.player.position.y,
          z: this.player.position.z,
          yaw: ctrl.yaw,
          pitch: ctrl.pitch,
          dimension: this.player.dimension,
          moving: false,
          seq: ctrl.seq,
          onGround: true,
        } satisfies PlayerControlState);
        return { ok: true, controlling: true, mode: ctrl.mode };
      }

      case 'player.moveTo': {
        const ctrl = this.mockControl;
        if (!this.player.loggedIn) throw new Error('请先登录账号再指挥角色移动');
        if (ctrl.controlling && ctrl.mode === 'firstPerson') throw new Error('第一视角下请使用 WASD 移动');
        const tx = Number(params.x ?? this.player.position.x);
        const ty = Number(params.y ?? this.player.position.y);
        const tz = Number(params.z ?? this.player.position.z);
        const dist = Math.hypot(tx - this.player.position.x, tz - this.player.position.z);
        if (dist > 128) return { ok: false, message: '无法到达该位置（超出 128 格范围）' };
        if (dist < 0.05) return { ok: true, pathLength: 0, arrived: true, message: '已在该位置' };
        if (!ctrl.controlling) {
          ctrl.controlling = true;
          ctrl.mode = 'follow';
          ctrl.forward = 0;
          ctrl.strafe = 0;
          ctrl.jump = false;
          ctrl.sneak = false;
          ctrl.sprint = false;
          this.player.controlling = true;
          this.player.controlMode = 'follow';
        }
        ctrl.target = { x: tx, y: ty, z: tz };
        ctrl.moving = true;
        return { ok: true, pathLength: Math.ceil(dist), arrived: false };
      }

      case 'player.stopMove': {
        const ctrl = this.mockControl;
        if (!ctrl.controlling || ctrl.mode !== 'follow') return { ok: true, stopped: false };
        ctrl.controlling = false;
        ctrl.mode = 'off';
        ctrl.moving = false;
        ctrl.target = null;
        this.player.controlling = false;
        this.player.controlMode = 'off';
        this.emit('player.moved', {
          controlling: false,
          mode: 'off',
          uuid: this.player.uuid,
          x: this.player.position.x,
          y: this.player.position.y,
          z: this.player.position.z,
          yaw: ctrl.yaw,
          pitch: ctrl.pitch,
          dimension: this.player.dimension,
          moving: false,
          seq: ctrl.seq,
        } satisfies PlayerControlState);
        return { ok: true, stopped: true };
      }

      case 'player.input': {
        const ctrl = this.mockControl;
        if (!ctrl.controlling || ctrl.mode !== 'firstPerson') return { ok: false, ignored: true };
        ctrl.forward = Number(params.forward ?? 0);
        ctrl.strafe = Number(params.strafe ?? 0);
        ctrl.jump = Boolean(params.jump);
        ctrl.sneak = Boolean(params.sneak);
        ctrl.sprint = Boolean(params.sprint);
        if (typeof params.yaw === 'number' && Number.isFinite(params.yaw)) ctrl.yaw = params.yaw;
        if (typeof params.pitch === 'number' && Number.isFinite(params.pitch)) ctrl.pitch = params.pitch;
        if (typeof params.seq === 'number' && Number.isFinite(params.seq)) ctrl.seq = params.seq;
        return { ok: true, seq: ctrl.seq };
      }

      case 'player.setMode': {
        const m = params.mode;
        if (m === 'place' || m === 'break' || m === 'use') this.player.mode = m;
        this.emit('player.updated', this.player);
        return this.player;
      }

      case 'player.setCreative': {
        this.player.creative = Boolean(params.creative);
        this.emit('player.updated', this.player);
        return this.player;
      }

      case 'player.give': {
        if (!this.player.creative) throw new Error('仅创造模式下可直接获取物品');
        const itemId = String(params.itemId ?? '');
        const count = Math.max(1, Math.min(256, Math.floor(Number(params.count ?? 64))));
        const dropOnGround = Boolean(params.dropOnGround);
        if (!itemId) throw new Error('缺少 itemId');
        if (!dropOnGround) {
          this.givePlayer(itemId, count);
          if (params.bindHotbar) {
            this.player.hotbar[this.player.selectedHotbar] = itemId;
          }
        }
        this.emit('player.updated', this.player);
        return this.player;
      }

      case 'player.selectHotbar': {
        const slot = Number(params.slot ?? 0);
        this.player.selectedHotbar = Math.max(0, Math.min(8, Math.floor(slot)));
        this.emit('player.updated', this.player);
        return this.player;
      }

      case 'player.setHotbarSlot': {
        const slot = Math.max(0, Math.min(8, Math.floor(Number(params.slot ?? 0))));
        this.player.hotbar[slot] = params.itemId ? String(params.itemId) : null;
        this.emit('player.updated', this.player);
        return this.player;
      }

      case 'player.dropItem': {
        const itemId = String(params.itemId ?? '');
        const reqCount = Math.max(1, Math.floor(Number(params.count ?? 1)));
        const have = this.player.inventory[itemId] ?? 0;
        const dropCount = Math.min(have, reqCount);
        if (dropCount > 0) {
          this.player.inventory[itemId] = have - dropCount;
          if (this.player.inventory[itemId] <= 0) delete this.player.inventory[itemId];
          this.world.droppedItems.push({
            entityId: Date.now() % 100000,
            itemId,
            count: dropCount,
            x: Number(params.x ?? this.player.position.x),
            y: Number(params.y ?? this.player.position.y + 0.5),
            z: Number(params.z ?? this.player.position.z),
            age: 0,
          });
          this.emit('world.entities', this.world.droppedItems);
          this.emit('player.updated', this.player);
        }
        return this.player;
      }

      case 'recipes.catalog': {
        const catalog: RecipeCatalog = {
          hash: 'webmodpacks-sim-v2',
          packId: this.config.packId || 'webmodpacks',
          items: PREVIEW_ITEMS,
          recipes: PREVIEW_RECIPES,
          tags: {
            'minecraft:planks': ['minecraft:oak_planks'],
            'c:ingots/iron': ['minecraft:iron_ingot'],
            'c:gems/certus_quartz': ['ae2:certus_quartz_crystal'],
          },
        };
        return catalog;
      }

      case 'recipes.preview': {
        const reqGrid = Array.isArray(params.grid) ? (params.grid as Array<string | null>) : [];
        const counts = new Map<string, number>();
        for (const id of reqGrid) {
          if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
        }
        if (counts.size === 0) return { matched: false, canCraft: false, maxCraftable: 0 };
        const matched = PREVIEW_RECIPES.find((r) => {
          if (r.category !== 'crafting') return false;
          if (r.inputs.length !== counts.size) return false;
          return r.inputs.every((inp) => inp.item && counts.get(inp.item) === inp.count);
        });
        if (!matched || !matched.outputs[0]) return { matched: false, canCraft: false, maxCraftable: 0 };
        let maxCraftable = Infinity;
        const missing: Array<{ id: string; need: number; have: number }> = [];
        for (const [id, need] of counts) {
          const have = this.player.inventory[id] ?? 0;
          maxCraftable = Math.min(maxCraftable, Math.floor(have / Math.max(1, need)));
          if (have < need) missing.push({ id, need, have });
        }
        const safeMax = Number.isFinite(maxCraftable) ? Math.min(64, maxCraftable) : 0;
        return {
          matched: true,
          recipeId: matched.id,
          output: { item: matched.outputs[0].item, count: matched.outputs[0].count },
          canCraft: safeMax >= 1,
          maxCraftable: safeMax,
          ...(missing.length > 0 ? { missing } : {}),
        };
      }

      case 'recipes.craft': {
        const req = params as CraftRequest;
        const times = Math.max(1, Math.min(64, Math.floor(req.count ?? 1)));
        let recipe = req.recipeId ? PREVIEW_RECIPES.find((r) => r.id === req.recipeId) : undefined;
        if (!recipe && Array.isArray(req.grid)) {
          // Match shaped/shapeless 3x3 grid by item multiset for simulator
          const gridCounts = new Map<string, number>();
          for (const g of req.grid) {
            if (g) gridCounts.set(g, (gridCounts.get(g) ?? 0) + 1);
          }
          recipe = PREVIEW_RECIPES.find((r) => {
            if (r.category !== 'crafting') return false;
            if (r.inputs.length !== gridCounts.size) return false;
            return r.inputs.every((inp) => inp.item && gridCounts.get(inp.item) === inp.count);
          });
        }
        if (!recipe) {
          return { ok: false, crafted: [], error: '未匹配到有效配方' } satisfies CraftResult;
        }
        for (const inp of recipe.inputs) {
          if (!inp.item) continue;
          const need = inp.count * times;
          if ((this.player.inventory[inp.item] ?? 0) < need) {
            return {
              ok: false,
              crafted: [],
              error: `材料不足：需要 ${need}x ${this.displayName(inp.item)}`,
            } satisfies CraftResult;
          }
        }
        for (const inp of recipe.inputs) {
          if (inp.item) this.consumePlayer(inp.item, inp.count * times);
        }
        const crafted = recipe.outputs.map((o) => {
          const total = o.count * times;
          this.givePlayer(o.item, total);
          return { item: o.item, count: total };
        });
        this.recomputeQuestProgress();
        this.emit('player.updated', this.player);
        this.emit('quests.updated', this.questBook);
        return { ok: true, crafted, player: this.player };
      }

      case 'ae2.status':
      case 'ae2.items':
        return this.getAeStatus();

      case 'ae2.store': {
        const p = params as AeTransferParams;
        const have = this.player.inventory[p.itemId] ?? 0;
        const move = Math.min(have, Math.max(1, Math.floor(p.amount)));
        if (move <= 0) throw new Error('背包中没有该物品');
        this.consumePlayer(p.itemId, move);
        this.aeStorage.set(p.itemId, (this.aeStorage.get(p.itemId) ?? 0) + move);
        const status = this.getAeStatus();
        this.emit('player.updated', this.player);
        this.emit('ae2.updated', status);
        return status;
      }

      case 'ae2.extract': {
        const p = params as AeTransferParams;
        const have = this.aeStorage.get(p.itemId) ?? 0;
        const move = Math.min(have, Math.max(1, Math.floor(p.amount)));
        if (move <= 0) throw new Error('ME 存储中没有该物品');
        const next = have - move;
        if (next <= 0) this.aeStorage.delete(p.itemId);
        else this.aeStorage.set(p.itemId, next);
        this.givePlayer(p.itemId, move);
        const status = this.getAeStatus();
        this.emit('player.updated', this.player);
        this.emit('ae2.updated', status);
        return status;
      }

      case 'ae2.craftPlan':
        return this.planAeCraft(params as AeCraftPlanParams);

      case 'ae2.craftSubmit': {
        const p = params as AeCraftSubmitParams;
        const cached = p.planId ? this.pendingPlans.get(p.planId) : undefined;
        const plan = cached?.plan ?? this.planAeCraft({ itemId: p.itemId, amount: p.amount });
        const consume = cached?.consume ?? this.pendingPlans.get(plan.planId)?.consume ?? new Map<string, number>();
        if (!plan.canSubmit) {
          throw new Error(`原料不足，缺少 ${plan.missing.map((m) => `${m.amount}x ${this.displayName(m.itemId)}`).join(', ')}`);
        }
        const cpu = p.cpuId
          ? this.aeCpus.find((c) => c.id === p.cpuId && !c.job)
          : this.aeCpus.find((c) => !c.job && c.storageBytes >= plan.bytesRequired) ?? this.aeCpus.find((c) => !c.job);
        if (!cpu) throw new Error('没有空闲的 AE2 合成 CPU');

        for (const [id, qty] of consume) {
          const left = (this.aeStorage.get(id) ?? 0) - qty;
          if (left <= 0) this.aeStorage.delete(id);
          else this.aeStorage.set(id, left);
        }
        const now = Date.now();
        cpu.job = {
          targetItem: plan.itemId,
          targetAmount: plan.amount,
          craftedAmount: 0,
          startedAt: now,
          stepIntervalMs: 650,
          lastTickAt: now,
        };
        const status = this.getAeStatus();
        this.emit('ae2.updated', status);
        return status;
      }

      case 'ae2.craftCancel': {
        const p = params as AeCraftCancelParams;
        const cpu = this.aeCpus.find((c) => c.id === p.cpuId);
        if (cpu && cpu.job) {
          if (cpu.job.craftedAmount > 0) {
            this.aeStorage.set(cpu.job.targetItem, (this.aeStorage.get(cpu.job.targetItem) ?? 0) + cpu.job.craftedAmount);
          }
          cpu.job = null;
        }
        const status = this.getAeStatus();
        this.emit('ae2.updated', status);
        return status;
      }

      case 'ae2.priorityGet': {
        const p = params as AePriorityPos;
        const key = this.priorityKey(p);
        if (!this.isPriorityHost(key)) {
          return { ok: false, priority: 0, error: '该方块不支持优先级设置' } satisfies AePriorityGetResult;
        }
        return { ok: true, priority: this.aePriorities.get(key) ?? 0 } satisfies AePriorityGetResult;
      }

      case 'ae2.prioritySet': {
        const p = params as AePrioritySetParams;
        const key = this.priorityKey(p);
        if (!this.isPriorityHost(key)) {
          return { ok: false, error: '该方块不支持优先级设置' } satisfies AePrioritySetResult;
        }
        const raw = Number(p.priority);
        if (!Number.isFinite(raw) || !Number.isInteger(raw)) {
          return { ok: false, error: '优先级必须是整数' } satisfies AePrioritySetResult;
        }
        const priority = Math.max(-9999, Math.min(9999, raw));
        this.aePriorities.set(key, priority);
        return { ok: true, priority } satisfies AePrioritySetResult;
      }

      case 'ae2.patternProviders':
        return { online: true, providers: [] };

      case 'ae2.patternPreview':
        return { mode: String((params as any)?.mode ?? 'crafting'), matched: false, outputs: [] };

      case 'ae2.encodePattern':
        throw new Error('样板编码需要连接真服执行（离线预览模式不支持真实 AE2 样板编码）');

      case 'ae2.patternTransfer':
        return { providers: { online: true, providers: [] }, ae2: this.getAeStatus(), player: this.player };

      case 'quests.book':
        this.recomputeQuestProgress();
        return this.questBook;

      case 'quests.completeCheckmark': {
        const p = params as QuestCheckmarkParams;
        for (const ch of this.questBook.chapters) {
          const q = ch.quests.find((x) => x.id === p.questId);
          if (!q) continue;
          const t = q.tasks.find((x) => x.id === p.taskId && x.type === 'checkmark');
          if (t) {
            t.progress = 1;
            t.completed = true;
          }
        }
        this.recomputeQuestProgress();
        this.emit('quests.updated', this.questBook);
        return this.questBook;
      }

      case 'quests.submitItems': {
        const p = params as QuestSubmitItemsParams;
        for (const ch of this.questBook.chapters) {
          const q = ch.quests.find((x) => x.id === p.questId);
          if (!q) continue;
          for (const t of q.tasks) {
            if (p.taskId && t.id !== p.taskId) continue;
            if (t.type === 'item' && t.item) {
              const have = this.getTotalItemCount(t.item);
              t.progress = Math.min(t.count, have);
              if (t.progress >= t.count) t.completed = true;
            }
          }
        }
        this.recomputeQuestProgress();
        this.emit('quests.updated', this.questBook);
        return this.questBook;
      }

      case 'quests.claimReward': {
        const p = params as QuestClaimParams;
        for (const ch of this.questBook.chapters) {
          const q = ch.quests.find((x) => x.id === p.questId);
          if (!q || (q.status !== 'completed' && !q.canClaim)) continue;
          for (const r of q.rewards) {
            if (p.rewardId && r.id !== p.rewardId) continue;
            if (r.claimed) continue;
            r.claimed = true;
            if (r.type === 'item' && r.item && r.count) {
              this.givePlayer(r.item, r.count);
            } else if (r.type === 'xp_levels' && r.xp) {
              this.player.xpLevel += r.xp;
            }
          }
        }
        this.recomputeQuestProgress();
        this.emit('player.updated', this.player);
        this.emit('quests.updated', this.questBook);
        return { book: this.questBook, player: this.player };
      }

      case 'quests.collectAllRewards': {
        let claimed = 0;
        for (const ch of this.questBook.chapters) {
          for (const q of ch.quests) {
            if (q.status !== 'completed' && !q.canClaim) continue;
            for (const r of q.rewards) {
              if (r.claimed) continue;
              r.claimed = true;
              claimed++;
              if (r.type === 'item' && r.item && r.count) {
                this.givePlayer(r.item, r.count);
              } else if (r.type === 'xp_levels' && r.xp) {
                this.player.xpLevel += r.xp;
              }
            }
          }
        }
        this.recomputeQuestProgress();
        if (claimed > 0) this.emit('player.updated', this.player);
        this.emit('quests.updated', this.questBook);
        const res: QuestCollectAllRewardsResult = {
          ok: true,
          claimed,
          book: this.questBook,
          player: this.player,
        };
        return res;
      }

      case 'quests.emergencyItems': {
        const items = [
          { item: 'minecraft:oak_log', count: 32 },
          { item: 'minecraft:cobblestone', count: 64 },
          { item: 'minecraft:torch', count: 16 },
        ];
        for (const it of items) this.givePlayer(it.item, it.count);
        this.emit('player.updated', this.player);
        const res: QuestEmergencyItemsResult = {
          ok: true,
          items,
          book: this.questBook,
          player: this.player,
        };
        return res;
      }

      case 'player.pickBlock': {
        const itemId = String(params.itemId ?? '');
        if (itemId) {
          const idx = this.player.hotbar.indexOf(itemId);
          if (idx >= 0) {
            this.player.selectedHotbar = idx;
          } else if (this.player.creative) {
            const empty = this.player.hotbar.findIndex((x) => !x);
            const target = empty >= 0 ? empty : this.player.selectedHotbar;
            this.player.hotbar[target] = itemId;
            this.player.selectedHotbar = target;
            this.player.inventory[itemId] = Math.max(this.player.inventory[itemId] ?? 0, 64);
          }
        }
        return this.player;
      }

      case 'auth.info':
        return {
          yggdrasilUrl: 'https://littleskin.cn/api/yggdrasil',
          serverBound: false,
          loggedIn: Boolean(this.player.loggedIn),
          hasSavedLocation: Boolean(this.player.loggedIn),
          uuid: this.player.uuid,
          name: this.player.name,
          skinUrl: this.player.skinUrl ?? null,
        };

      case 'auth.login': {
        const username = String(params.username ?? '').trim();
        if (!username) return { ok: false, error: '请输入账号' };
        const shortName = username.split('@')[0] || username;
        let h = 2166136261;
        for (let i = 0; i < shortName.length; i++) { h ^= shortName.charCodeAt(i); h = Math.imul(h, 16777619); }
        const tail = (h >>> 0).toString(16).padStart(12, '0');
        this.player.uuid = `00000000-0000-4000-8000-${tail}`;
        this.player.name = shortName;
        this.player.loggedIn = true;
        return {
          ok: true,
          hasSavedLocation: true,
          accessToken: `mock-access-${this.player.name}`,
          clientToken: 'mock-client-token',
          yggdrasilUrl: 'https://littleskin.cn/api/yggdrasil',
          session: { uuid: this.player.uuid, name: this.player.name, skinUrl: null, loggedIn: true },
          spawn: this.savedCameraView
            ? { ...this.savedCameraView }
            : { x: this.player.position.x, y: this.player.position.y, z: this.player.position.z, dimension: this.player.dimension },
          player: this.player,
        };
      }

      case 'auth.restore': {
        const accessToken = String(params.accessToken ?? '').trim();
        const name = String(params.name ?? '').trim();
        const uuid = String(params.uuid ?? this.player.uuid).trim() || this.player.uuid;
        if (!accessToken || !name) {
          return { ok: false, expired: true, error: '皮肤站登录凭证已过期，请重新登录' };
        }
        this.player.uuid = uuid;
        this.player.name = name;
        this.player.loggedIn = true;
        return {
          ok: true,
          restored: true,
          hasSavedLocation: true,
          session: { uuid: this.player.uuid, name: this.player.name, skinUrl: null, loggedIn: true },
          spawn: this.savedCameraView
            ? { ...this.savedCameraView }
            : { x: this.player.position.x, y: this.player.position.y, z: this.player.position.z, dimension: this.player.dimension },
          player: this.player,
        };
      }

      case 'auth.logout':
        this.player.loggedIn = false;
        return {
          ok: true,
          info: { yggdrasilUrl: 'https://littleskin.cn/api/yggdrasil', serverBound: false, loggedIn: false },
          player: this.player,
        };

      case 'chat.history':
        return [];

      case 'world.chunksMap': {
        const cx = Number(params.centerChunkX ?? Math.floor(this.player.position.x / 16));
        const cz = Number(params.centerChunkZ ?? Math.floor(this.player.position.z / 16));
        const r = Math.max(2, Math.min(12, Number(params.radiusChunks ?? 4)));
        const chunks = [];
        for (let z = cz - r; z <= cz + r; z++) {
          for (let x = cx - r; x <= cx + r; x++) {
            const loaded = Math.abs(x) <= 2 && Math.abs(z) <= 2;
            chunks.push({ cx: x, cz: z, loaded, avgColor: loaded ? '#5a8c44' : '#0c1424' });
          }
        }
        return {
          available: true,
          loggedIn: Boolean(this.player.loggedIn),
          dimension: this.player.dimension,
          centerChunkX: cx,
          centerChunkZ: cz,
          radiusChunks: r,
          playerX: this.player.position.x,
          playerZ: this.player.position.z,
          teamName: this.player.name,
          teamColor: '#3b82f6',
          teamType: 'player',
          claimedCount: 0,
          maxClaimChunks: 500,
          forceLoadedCount: 0,
          maxForceLoadChunks: 25,
          chunks,
        };
      }

      case 'world.chunkClaim':
        return {
          ok: true,
          message: '预览模式：已模拟区块操作',
          map: await this.handle('world.chunksMap', params),
        };

      case 'teams.state':
        return {
          available: true,
          loggedIn: Boolean(this.player.loggedIn),
          playerUuid: this.player.uuid,
          playerName: this.player.name,
          team: {
            id: this.player.uuid,
            shortName: this.player.name.toLowerCase(),
            type: 'player',
            displayName: this.player.name,
            description: '预览模式个人队伍',
            color: '#3b82f6',
            freeToJoin: false,
            ownerUuid: this.player.uuid,
            ownerName: this.player.name,
            myRank: 'owner',
            isOwner: true,
            isOfficer: true,
            members: [{ uuid: this.player.uuid, name: this.player.name, rank: 'owner', online: true }],
            allies: [],
            invited: [],
            chunkSettings: { allowAllFakePlayers: false, allowExplosions: false, allowMobGriefing: true, allowPvp: true },
            claimedCount: 0,
            maxClaimChunks: 500,
            forceLoadedCount: 0,
            maxForceLoadChunks: 25,
          },
          allTeams: [],
          knownPlayers: [{ uuid: this.player.uuid, name: this.player.name, online: true }],
        };

      case 'teams.create':
      case 'teams.action':
        return {
          ok: true,
          message: '预览模式：队伍操作已模拟',
          teams: await this.handle('teams.state', {}),
          map: await this.handle('world.chunksMap', params),
        };

      case 'admin.errorLog':
      case 'admin.clearErrorLog':
        return {
          total: 0,
          buffered: 0,
          maxBytes: 2 * 1024 * 1024,
          fileBytes: 0,
          entries: [],
        };

      case 'flux.state':
      case 'flux.configureDevice':
      case 'flux.selectNetwork':
      case 'flux.createNetwork':
      case 'flux.editNetwork':
      case 'flux.deleteNetwork':
      case 'flux.setWireless':
      case 'flux.memberAction':
      case 'flux.batchConfigure':
      case 'flux.disconnectDevices':
        return {
          available: true,
          pos: { x: Number(params.x ?? 8), y: Number(params.y ?? 65), z: Number(params.z ?? 2) },
          blockId: 'fluxnetworks:flux_controller',
          deviceType: 'CONTROLLER',
          customName: String(params.customName ?? '主控通量网络'),
          networkId: 1,
          priority: Number(params.priority ?? 0),
          limit: Number(params.limit ?? 800000),
          maxLimit: 800000,
          disableLimit: Boolean(params.disableLimit),
          surgeMode: Boolean(params.surgeMode),
          forcedLoading: Boolean(params.forcedLoading),
          chunkLoaded: true,
          buffer: 0,
          change: 1280,
          ownerUuid: this.player.uuid,
          selectedNetwork: {
            id: 1,
            name: 'Base Power',
            color: 0x2080ff,
            security: 'PRIVATE',
            ownerUuid: this.player.uuid,
            canAccess: true,
            isOwner: true,
            memberCount: 1,
            connectionCount: 3,
            stats: {
              plugCount: 1,
              pointCount: 1,
              storageCount: 0,
              controllerCount: 1,
              energyInput: 4000,
              energyOutput: 1280,
              totalBuffer: 0,
              totalEnergy: 800000,
              avgTickMicro: 14,
              energyChange: [2600, 10100, 7200, 7200, 7200, 6200],
            },
            members: [
              { uuid: this.player.uuid, name: this.player.name, access: 'OWNER' },
              { uuid: '00000000-0000-0000-0000-000000000002', name: 'liushi_666', access: 'ADMIN' },
              { uuid: '00000000-0000-0000-0000-000000000003', name: 'mosquitozzi', access: 'USER' },
            ],
            connections: [
              { pos: { x: 8, y: 65, z: 2 }, dimension: 'minecraft:overworld', deviceType: 'CONTROLLER', customName: '主控', priority: 0, limit: 800000, buffer: 0, change: 0, chunkLoaded: true, forcedLoading: true },
              { pos: { x: 10, y: 65, z: 2 }, dimension: 'minecraft:overworld', deviceType: 'PLUG', customName: '发电输入', priority: 0, limit: 800000, buffer: 0, change: 4000, chunkLoaded: true, forcedLoading: false },
              { pos: { x: 12, y: 65, z: 2 }, dimension: 'minecraft:overworld', deviceType: 'POINT', customName: 'ME 供电', priority: 0, limit: 800000, buffer: 0, change: -1280, chunkLoaded: true, forcedLoading: false },
            ],
          },
          networks: [
            {
              id: 1,
              name: 'Base Power',
              color: 0x2080ff,
              security: 'PRIVATE',
              ownerUuid: this.player.uuid,
              canAccess: true,
              isOwner: true,
              memberCount: 1,
              connectionCount: 3,
              stats: {
                plugCount: 1,
                pointCount: 1,
                storageCount: 0,
                controllerCount: 1,
                energyInput: 4000,
                energyOutput: 1280,
                totalBuffer: 0,
                totalEnergy: 800000,
                avgTickMicro: 14,
                energyChange: [2600, 10100, 7200, 7200, 7200, 6200],
              },
            },
          ],
          wireless: {
            mode: Number(params.mode ?? 1),
            networkId: 1,
            enabled: Boolean((Number(params.mode ?? 1) & 1) !== 0),
            mainHand: Boolean((Number(params.mode ?? 1) & 2) !== 0),
            offHand: Boolean((Number(params.mode ?? 1) & 4) !== 0),
            hotBar: Boolean((Number(params.mode ?? 1) & 8) !== 0),
            armor: Boolean((Number(params.mode ?? 1) & 16) !== 0),
            curios: Boolean((Number(params.mode ?? 1) & 32) !== 0),
            inventory: Boolean((Number(params.mode ?? 1) & 64) !== 0),
          },
        };

      case 'chat.send': {
        const msg = String(params.message ?? '').trim();
        if (!msg) return { ok: false };
        if (msg.startsWith('/')) {
          const tpMatch = /^\/tp\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/i.exec(msg);
          if (tpMatch) {
            const x = Number(tpMatch[1]);
            const y = Number(tpMatch[2]);
            const z = Number(tpMatch[3]);
            this.player.position = { x, y, z };
            const tpEvent = { x, y, z, dimension: this.player.dimension };
            this.emit('player.teleported', tpEvent);
            this.emit('chat.message', { id: `mock-${Date.now()}`, sender: 'Server', text: `Teleported to ${x}, ${y}, ${z}`, kind: 'command', ts: Date.now() });
            return { ok: true, outputs: [`Teleported to ${x}, ${y}, ${z}`], teleported: tpEvent };
          }
          const line = `[mock] Executed ${msg}`;
          this.emit('chat.message', { id: `mock-${Date.now()}`, sender: 'Server', text: line, kind: 'command', ts: Date.now() });
          return { ok: true, outputs: [line] };
        }
        this.emit('chat.message', { id: `mock-${Date.now()}`, sender: this.player.name, senderUuid: this.player.uuid, text: msg, kind: 'chat', ts: Date.now() });
        return { ok: true };
      }

      default:
        throw new Error(`Unsupported RPC method: ${method}`);
    }
  }
}
