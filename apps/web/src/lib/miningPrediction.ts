import type { WorldSnapshot } from '@wmp/protocol';

/**
 * Client-side mining knowledge so survival breaking never has to wait for a `world.inspect`
 * round trip before showing cracks / breaking a block.
 *
 * - `destroyTicks` / `canHarvest` learned from inspect responses are cached per (blockId, held tool).
 * - Blocks with zero hardness break in a single tick; they are listed here so the very first click
 *   on grass/flowers/crops/torches breaks immediately, even before any inspect has come back.
 * - Everything else starts with a short estimated duration that is replaced by the real
 *   `destroyTicks` as soon as the inspect response arrives.
 */
export interface MiningInfo {
  destroyTicks: number;
  canHarvest: boolean;
  hardness?: number;
}

export const DEFAULT_MINING_ESTIMATE_MS = 600;
const MAX_CACHE_ENTRIES = 512;

const miningInfoCache = new Map<string, MiningInfo>();

export function miningCacheKey(blockId: string, toolId: string): string {
  return `${blockId}|${toolId}`;
}

export function getCachedMiningInfo(blockId: string, toolId: string): MiningInfo | undefined {
  return miningInfoCache.get(miningCacheKey(blockId, toolId));
}

export function recordMiningInfo(
  blockId: string,
  toolId: string,
  info: { destroyTicks?: number; canHarvest?: boolean; hardness?: number },
): void {
  if (!blockId || typeof info.destroyTicks !== 'number' || !Number.isFinite(info.destroyTicks)) return;
  const key = miningCacheKey(blockId, toolId);
  if (!miningInfoCache.has(key) && miningInfoCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = miningInfoCache.keys().next().value;
    if (oldest !== undefined) miningInfoCache.delete(oldest);
  }
  miningInfoCache.set(key, {
    destroyTicks: info.destroyTicks,
    canHarvest: info.canHarvest !== false,
    hardness: info.hardness,
  });
}

export function clearMiningInfoCache(): void {
  miningInfoCache.clear();
}

const AIR_IDS = new Set(['minecraft:air', 'minecraft:cave_air', 'minecraft:void_air']);

export function isAirBlockId(id: string | null | undefined): boolean {
  return !id || AIR_IDS.has(id);
}

export function getBlockIdAt(world: WorldSnapshot | null | undefined, x: number, y: number, z: number): string | null {
  if (!world) return null;
  const [sx, sy, sz] = world.size;
  const lx = x - world.origin.x;
  const ly = y - world.origin.y;
  const lz = z - world.origin.z;
  if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) return null;
  const idx = world.blocks[lx + sx * (lz + sz * ly)];
  return world.palette[idx]?.id ?? null;
}

/**
 * Vanilla blocks with hardness 0 (destroy progress is infinite → destroyTicks <= 1). Plants that
 * are not listed are still handled: the first inspect response teaches the cache the real value.
 */
const INSTANT_BREAK_IDS = new Set<string>([
  // grass, ferns, bushes, aquatic plants
  'minecraft:grass',
  'minecraft:short_grass',
  'minecraft:tall_grass',
  'minecraft:fern',
  'minecraft:large_fern',
  'minecraft:dead_bush',
  'minecraft:seagrass',
  'minecraft:tall_seagrass',
  'minecraft:kelp',
  'minecraft:kelp_plant',
  'minecraft:lily_pad',
  'minecraft:sweet_berry_bush',
  // flowers
  'minecraft:dandelion',
  'minecraft:poppy',
  'minecraft:blue_orchid',
  'minecraft:allium',
  'minecraft:azure_bluet',
  'minecraft:red_tulip',
  'minecraft:orange_tulip',
  'minecraft:white_tulip',
  'minecraft:pink_tulip',
  'minecraft:oxeye_daisy',
  'minecraft:cornflower',
  'minecraft:lily_of_the_valley',
  'minecraft:wither_rose',
  'minecraft:torchflower',
  'minecraft:pitcher_plant',
  'minecraft:sunflower',
  'minecraft:lilac',
  'minecraft:rose_bush',
  'minecraft:peony',
  'minecraft:closed_eyeblossom',
  'minecraft:open_eyeblossom',
  'minecraft:cactus_flower',
  'minecraft:pink_petals',
  'minecraft:wildflowers',
  'minecraft:leaf_litter',
  // saplings
  'minecraft:oak_sapling',
  'minecraft:spruce_sapling',
  'minecraft:birch_sapling',
  'minecraft:jungle_sapling',
  'minecraft:acacia_sapling',
  'minecraft:dark_oak_sapling',
  'minecraft:cherry_sapling',
  'minecraft:pale_oak_sapling',
  'minecraft:mangrove_propagule',
  // mushrooms & nether plants
  'minecraft:brown_mushroom',
  'minecraft:red_mushroom',
  'minecraft:crimson_fungus',
  'minecraft:warped_fungus',
  'minecraft:crimson_roots',
  'minecraft:warped_roots',
  'minecraft:nether_sprouts',
  'minecraft:hanging_roots',
  'minecraft:twisting_vines',
  'minecraft:twisting_vines_plant',
  'minecraft:weeping_vines',
  'minecraft:weeping_vines_plant',
  'minecraft:cave_vines',
  'minecraft:cave_vines_plant',
  'minecraft:small_dripleaf',
  'minecraft:glow_lichen',
  'minecraft:sculk_vein',
  // crops
  'minecraft:wheat',
  'minecraft:carrots',
  'minecraft:potatoes',
  'minecraft:beetroots',
  'minecraft:melon_stem',
  'minecraft:pumpkin_stem',
  'minecraft:attached_melon_stem',
  'minecraft:attached_pumpkin_stem',
  'minecraft:torchflower_crop',
  'minecraft:pitcher_crop',
  'minecraft:nether_wart',
  'minecraft:cocoa',
  // zero-hardness utility blocks
  'minecraft:torch',
  'minecraft:wall_torch',
  'minecraft:soul_torch',
  'minecraft:soul_wall_torch',
  'minecraft:redstone_torch',
  'minecraft:redstone_wall_torch',
  'minecraft:redstone_wire',
  'minecraft:tripwire',
  'minecraft:fire',
  'minecraft:soul_fire',
  'minecraft:sugar_cane',
  'minecraft:scaffolding',
  'minecraft:powder_snow',
  'minecraft:frosted_ice',
  'minecraft:structure_void',
  'minecraft:light',
]);

// Modded crops / saplings / flowers / bushes almost always use hardness 0 as well. If a matched
// block turns out to be slower, the inspect cache takes precedence for every later click.
const INSTANT_BREAK_PATTERNS: RegExp[] = [
  /_sapling$/,
  /_crop$/,
  /_crops$/,
  /_flower$/,
  /_tulip$/,
  /_bush$/,
  /_sprouts?$/,
  /_fungus$/,
  /_mushroom$/,
  /_petals$/,
  /_daisy$/,
  /_orchid$/,
  /_allium$/,
  /_poppy$/,
  /_cornflower$/,
  /_lily$/,
  /_rose$/,
];

export function isInstantBreakBlock(blockId: string | null | undefined): boolean {
  if (!blockId) return false;
  if (INSTANT_BREAK_IDS.has(blockId)) return true;
  const path = blockId.includes(':') ? blockId.slice(blockId.indexOf(':') + 1) : blockId;
  return INSTANT_BREAK_PATTERNS.some((re) => re.test(path));
}

export function miningDurationMsForTicks(ticks: number): number {
  if (ticks <= 1) return 0;
  return Math.max(80, ticks * 50);
}
