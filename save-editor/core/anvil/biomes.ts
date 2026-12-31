/**
 * Minecraft 生物群系气候（温度 / 湿度）与方块着色（草 / 树叶 / 水体）。
 *
 * 原理与 Minecraft 原版一致：
 *  - 区块里按 4×4×4（1.18+）或 2D/3D 数值表（≤1.17）存储每个位置的 biome ID；
 *  - 每个 biome 具有 temperature（温度）与 downfall（湿度）以及可选的特殊水色/草色/树叶覆写；
 *  - 根据原版 grass.png / foliage.png 的三角插值公式算出该群系的草色与树叶色；
 *  - 未知模组群系按名称关键词做气候启发式推断，避免退回灰白。
 */

export type RGB01 = readonly [number, number, number];
export type BiomeTintKind = 'none' | 'grass' | 'foliage' | 'water' | 'fixed';

export interface BiomeColors {
  grass: RGB01;
  foliage: RGB01;
  water: RGB01;
}

interface BiomeClimate {
  /** 原版基准温度（约 -0.7 ~ 2.0） */
  temp: number;
  /** 原版湿度（0.0 ~ 1.0） */
  rain: number;
  water?: number;
  grass?: number;
  foliage?: number;
  /** 黑森林 grass 色调特殊混合 */
  darkForest?: boolean;
}

function hexToRgb01(hex: number): RGB01 {
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * 原版 `grass.png` 256×256 气候色图三角插值近似：
 *  - 干热角 (adjTemp=1, adjRain=0): #BFB755 (191, 183, 85)
 *  - 湿热角 (adjTemp=1, adjRain=1): #47CD33 (71, 205, 51)
 *  - 寒冷角 (adjTemp=0, adjRain=0): #80B497 (128, 180, 151)
 */
export function grassColorFromClimate(temp: number, rain: number): RGB01 {
  const t = clamp01(temp);
  const r = clamp01(rain) * t;
  const wHotDry = t - r;
  const wHotWet = r;
  const wCold = 1 - t;
  return [
    (wHotDry * 191 + wHotWet * 71 + wCold * 128) / 255,
    (wHotDry * 183 + wHotWet * 205 + wCold * 180) / 255,
    (wHotDry * 85 + wHotWet * 51 + wCold * 151) / 255,
  ];
}

/**
 * 原版 `foliage.png` 256×256 气候色图三角插值近似：
 *  - 干热角 (adjTemp=1, adjRain=0): #AEA42A (174, 164, 42)
 *  - 湿热角 (adjTemp=1, adjRain=1): #1AB81E (26, 184, 30)
 *  - 寒冷角 (adjTemp=0, adjRain=0): #60A17B (96, 161, 123)
 */
export function foliageColorFromClimate(temp: number, rain: number): RGB01 {
  const t = clamp01(temp);
  const r = clamp01(rain) * t;
  const wHotDry = t - r;
  const wHotWet = r;
  const wCold = 1 - t;
  return [
    (wHotDry * 174 + wHotWet * 26 + wCold * 96) / 255,
    (wHotDry * 164 + wHotWet * 184 + wCold * 161) / 255,
    (wHotDry * 42 + wHotWet * 30 + wCold * 123) / 255,
  ];
}

const DEFAULT_WATER = 0x3f76e4;

/** 1.21.x 原版生物群系气候与特殊色表（键为不含 minecraft: 的短名）。 */
const VANILLA_BIOMES: Record<string, BiomeClimate> = {
  // 平原 / 森林
  plains: { temp: 0.8, rain: 0.4 },
  sunflower_plains: { temp: 0.8, rain: 0.4 },
  forest: { temp: 0.7, rain: 0.8 },
  flower_forest: { temp: 0.7, rain: 0.8 },
  birch_forest: { temp: 0.6, rain: 0.6 },
  old_growth_birch_forest: { temp: 0.6, rain: 0.6 },
  dark_forest: { temp: 0.7, rain: 0.8, darkForest: true },
  pale_garden: { temp: 0.7, rain: 0.8, grass: 0x778272, foliage: 0x878d76, water: 0x76889d },
  meadow: { temp: 0.5, rain: 0.8, water: 0x0e4ecf },
  cherry_grove: { temp: 0.5, rain: 0.8, grass: 0xb6db61, foliage: 0xb6db61, water: 0x5db7ef },

  // 丛林 / 湿地
  jungle: { temp: 0.95, rain: 0.9 },
  sparse_jungle: { temp: 0.95, rain: 0.8 },
  bamboo_jungle: { temp: 0.95, rain: 0.9 },
  swamp: { temp: 0.8, rain: 0.9, grass: 0x6a7039, foliage: 0x6a7039, water: 0x617b64 },
  mangrove_swamp: { temp: 0.8, rain: 0.9, grass: 0x6a7039, foliage: 0x8db127, water: 0x3a7a6a },

  // 沙漠 / 热带草原 / 恶地
  desert: { temp: 2.0, rain: 0.0 },
  savanna: { temp: 2.0, rain: 0.0 },
  savanna_plateau: { temp: 2.0, rain: 0.0 },
  windswept_savanna: { temp: 2.0, rain: 0.0 },
  badlands: { temp: 2.0, rain: 0.0, grass: 0x90814d, foliage: 0x9e814d },
  eroded_badlands: { temp: 2.0, rain: 0.0, grass: 0x90814d, foliage: 0x9e814d },
  wooded_badlands: { temp: 2.0, rain: 0.0, grass: 0x90814d, foliage: 0x9e814d },

  // 针叶林 / 山地 / 冰雪
  taiga: { temp: 0.25, rain: 0.8 },
  old_growth_pine_taiga: { temp: 0.3, rain: 0.8 },
  old_growth_spruce_taiga: { temp: 0.25, rain: 0.8 },
  snowy_taiga: { temp: -0.5, rain: 0.4, water: 0x3d57d6 },
  windswept_hills: { temp: 0.2, rain: 0.3 },
  windswept_gravelly_hills: { temp: 0.2, rain: 0.3 },
  windswept_forest: { temp: 0.2, rain: 0.3 },
  snowy_plains: { temp: 0.0, rain: 0.5 },
  ice_spikes: { temp: 0.0, rain: 0.5 },
  grove: { temp: -0.2, rain: 0.8 },
  snowy_slopes: { temp: -0.3, rain: 0.9 },
  frozen_peaks: { temp: -0.7, rain: 0.9 },
  jagged_peaks: { temp: -0.7, rain: 0.9 },
  stony_peaks: { temp: 1.0, rain: 0.3 },

  // 河流 / 海滩 / 海洋
  river: { temp: 0.5, rain: 0.5 },
  frozen_river: { temp: 0.0, rain: 0.5, water: 0x3938c9 },
  beach: { temp: 0.8, rain: 0.4 },
  snowy_beach: { temp: 0.05, rain: 0.3, water: 0x3d57d6 },
  stony_shore: { temp: 0.2, rain: 0.3 },
  ocean: { temp: 0.5, rain: 0.5 },
  deep_ocean: { temp: 0.5, rain: 0.5 },
  warm_ocean: { temp: 0.5, rain: 0.5, water: 0x43d5ee },
  lukewarm_ocean: { temp: 0.5, rain: 0.5, water: 0x45adf2 },
  deep_lukewarm_ocean: { temp: 0.5, rain: 0.5, water: 0x45adf2 },
  cold_ocean: { temp: 0.5, rain: 0.5, water: 0x3d57d6 },
  deep_cold_ocean: { temp: 0.5, rain: 0.5, water: 0x3d57d6 },
  frozen_ocean: { temp: 0.0, rain: 0.5, water: 0x3938c9 },
  deep_frozen_ocean: { temp: 0.5, rain: 0.5, water: 0x3938c9 },

  // 蘑菇岛 / 洞穴 / 其它维度
  mushroom_fields: { temp: 0.9, rain: 1.0 },
  lush_caves: { temp: 0.5, rain: 0.5 },
  dripstone_caves: { temp: 0.8, rain: 0.4 },
  deep_dark: { temp: 0.8, rain: 0.4 },
  the_void: { temp: 0.5, rain: 0.5 },
  nether_wastes: { temp: 2.0, rain: 0.0 },
  soul_sand_valley: { temp: 2.0, rain: 0.0 },
  crimson_forest: { temp: 2.0, rain: 0.0 },
  warped_forest: { temp: 2.0, rain: 0.0 },
  basalt_deltas: { temp: 2.0, rain: 0.0 },
  the_end: { temp: 0.5, rain: 0.5 },
  end_highlands: { temp: 0.5, rain: 0.5 },
  end_midlands: { temp: 0.5, rain: 0.5 },
  end_barrens: { temp: 0.5, rain: 0.5 },
  small_end_islands: { temp: 0.5, rain: 0.5 },
};

/** 1.15–1.17 旧版数字 biome ID → 原版名称（覆盖最常见主世界与下界群系）。 */
const LEGACY_BIOME_IDS: Record<number, string> = {
  0: 'minecraft:ocean',
  1: 'minecraft:plains',
  2: 'minecraft:desert',
  3: 'minecraft:windswept_hills',
  4: 'minecraft:forest',
  5: 'minecraft:taiga',
  6: 'minecraft:swamp',
  7: 'minecraft:river',
  8: 'minecraft:nether_wastes',
  9: 'minecraft:the_end',
  10: 'minecraft:frozen_ocean',
  11: 'minecraft:frozen_river',
  12: 'minecraft:snowy_plains',
  14: 'minecraft:mushroom_fields',
  16: 'minecraft:beach',
  21: 'minecraft:jungle',
  23: 'minecraft:sparse_jungle',
  24: 'minecraft:deep_ocean',
  25: 'minecraft:stony_shore',
  26: 'minecraft:snowy_beach',
  27: 'minecraft:birch_forest',
  29: 'minecraft:dark_forest',
  30: 'minecraft:snowy_taiga',
  32: 'minecraft:old_growth_pine_taiga',
  35: 'minecraft:savanna',
  36: 'minecraft:savanna_plateau',
  37: 'minecraft:badlands',
  38: 'minecraft:wooded_badlands',
  44: 'minecraft:warm_ocean',
  45: 'minecraft:lukewarm_ocean',
  46: 'minecraft:cold_ocean',
  48: 'minecraft:deep_lukewarm_ocean',
  49: 'minecraft:deep_cold_ocean',
  50: 'minecraft:deep_frozen_ocean',
  129: 'minecraft:sunflower_plains',
  132: 'minecraft:flower_forest',
  140: 'minecraft:ice_spikes',
  165: 'minecraft:eroded_badlands',
  168: 'minecraft:bamboo_jungle',
};

export function legacyBiomeName(numId: number): string {
  return LEGACY_BIOME_IDS[numId] ?? 'minecraft:plains';
}

/** 未知模组群系按名称关键词推断气候，避免退回单调灰绿。 */
function inferModdedClimate(shortName: string): BiomeClimate {
  const s = shortName.toLowerCase();
  if (/(swamp|marsh|bog|bayou|fen|mire|mangrove)/.test(s)) {
    return { temp: 0.8, rain: 0.9, grass: 0x6a7039, foliage: 0x6a7039, water: 0x617b64 };
  }
  if (/(badlands|mesa|canyon|red_rock|outback)/.test(s)) {
    return { temp: 2.0, rain: 0.0, grass: 0x90814d, foliage: 0x9e814d };
  }
  if (/(desert|dune|oasis|arid|wasteland|volcan|lava)/.test(s)) {
    return { temp: 2.0, rain: 0.0 };
  }
  if (/(savanna|steppe|prairie|shrub)/.test(s)) {
    return { temp: 1.6, rain: 0.1 };
  }
  if (/(jungle|rainforest|tropic|lush|bamboo)/.test(s)) {
    return { temp: 0.95, rain: 0.9 };
  }
  if (/(cherry|sakura|blossom)/.test(s)) {
    return { temp: 0.5, rain: 0.8, grass: 0xb6db61, foliage: 0xb6db61, water: 0x5db7ef };
  }
  if (/(warm_ocean|coral|reef|lagoon)/.test(s)) {
    return { temp: 0.8, rain: 0.5, water: 0x43d5ee };
  }
  if (/(frozen|glacier|ice|snow|tundra|arctic|frost|polar)/.test(s)) {
    return { temp: -0.3, rain: 0.5, water: 0x3938c9 };
  }
  if (/(taiga|pine|spruce|boreal|alpine|cold|mountain|peak|highland)/.test(s)) {
    return { temp: 0.25, rain: 0.7, water: 0x3d57d6 };
  }
  if (/(dark|shadow|spooky|omen|haunt|dead)/.test(s)) {
    return { temp: 0.7, rain: 0.8, darkForest: true };
  }
  if (/(meadow|grove|orchard|flower|garden|field)/.test(s)) {
    return { temp: 0.75, rain: 0.75 };
  }
  return { temp: 0.8, rain: 0.4 };
}

const biomeColorCache = new Map<string, BiomeColors>();

/** 计算指定生物群系 ID 的草 / 树叶 / 水体着色（0..1 RGB）。 */
export function biomeColorsOf(biomeId: string | undefined): BiomeColors {
  const key = biomeId || 'minecraft:plains';
  const cached = biomeColorCache.get(key);
  if (cached) return cached;

  const short = key.includes(':') ? key.slice(key.indexOf(':') + 1) : key;
  const climate = VANILLA_BIOMES[short] ?? inferModdedClimate(short);

  let grass = climate.grass !== undefined ? hexToRgb01(climate.grass) : grassColorFromClimate(climate.temp, climate.rain);
  if (climate.darkForest) {
    // 原版黑森林公式：((grass & 0xFEFEFE) + 0x28340A) >> 1
    grass = [
      (grass[0] + 0x28 / 255) * 0.5,
      (grass[1] + 0x34 / 255) * 0.5,
      (grass[2] + 0x0a / 255) * 0.5,
    ];
  }
  const foliage = climate.foliage !== undefined ? hexToRgb01(climate.foliage) : foliageColorFromClimate(climate.temp, climate.rain);
  const water = hexToRgb01(climate.water ?? DEFAULT_WATER);

  const result: BiomeColors = { grass, foliage, water };
  biomeColorCache.set(key, result);
  return result;
}

export const DEFAULT_BIOME_COLORS: BiomeColors = biomeColorsOf('minecraft:plains');

// ------------------------------------------------------------ 方块着色类型判定

const GRASS_TINT_BLOCKS = new Set([
  'minecraft:grass_block',
  'minecraft:short_grass',
  'minecraft:grass',
  'minecraft:tall_grass',
  'minecraft:fern',
  'minecraft:large_fern',
  'minecraft:potted_fern',
  'minecraft:sugar_cane',
  'minecraft:pink_petals',
  'minecraft:bush',
  'minecraft:short_dry_grass',
  'minecraft:tall_dry_grass',
]);

const FOLIAGE_TINT_BLOCKS = new Set([
  'minecraft:oak_leaves',
  'minecraft:jungle_leaves',
  'minecraft:acacia_leaves',
  'minecraft:dark_oak_leaves',
  'minecraft:mangrove_leaves',
  'minecraft:vine',
]);

const WATER_TINT_BLOCKS = new Set([
  'minecraft:water',
  'minecraft:flowing_water',
  'minecraft:bubble_column',
  'minecraft:water_cauldron',
]);

const FIXED_TINT_BLOCKS: Record<string, RGB01> = {
  'minecraft:spruce_leaves': hexToRgb01(0x619961),
  'minecraft:birch_leaves': hexToRgb01(0x80a755),
  'minecraft:lily_pad': hexToRgb01(0x208030),
  'minecraft:attached_melon_stem': hexToRgb01(0xe0c71c),
  'minecraft:attached_pumpkin_stem': hexToRgb01(0xe0c71c),
};

/** 判定方块应该吃哪种生物群系着色。 */
export function blockTintKind(id: string): BiomeTintKind {
  if (WATER_TINT_BLOCKS.has(id)) return 'water';
  if (GRASS_TINT_BLOCKS.has(id)) return 'grass';
  if (FOLIAGE_TINT_BLOCKS.has(id)) return 'foliage';
  if (FIXED_TINT_BLOCKS[id]) return 'fixed';
  return 'none';
}

export function fixedBlockTint(id: string): RGB01 | null {
  return FIXED_TINT_BLOCKS[id] ?? null;
}

/**
 * 判定草方块等复合模型的某个面/材质是否应接收草地着色：
 *  - `grass_block` 只有顶面（`grass_block_top`）与侧面草边覆层（`grass_block_side_overlay`）着色；
 *  - 泥土底面（`dirt`）和侧面泥土底图（`grass_block_side`）绝不着色！
 */
export function faceReceivesBiomeTint(blockId: string, face: string, texture?: string): boolean {
  if (blockId === 'minecraft:grass_block') {
    if (texture) {
      return texture.includes('grass_block_top') || texture.includes('grass_block_side_overlay');
    }
    return face === 'top' || face === 'up';
  }
  if (blockId === 'minecraft:water_cauldron') {
    return !!texture && texture.includes('water');
  }
  return true;
}
