import type { BlockEntitySummary, BlockFace, BlockStateInfo, WorldSnapshot } from '@wmp/protocol';
import { clientAssets } from './assets';
import { isAirBlockId } from './miningPrediction';

/** One local edit to apply before the server confirms it. `state === null` removes the block. */
export interface OptimisticWorldEdit {
  x: number;
  y: number;
  z: number;
  state: BlockStateInfo | null;
  blockEntity?: BlockEntitySummary | null;
}

/** Undo token returned by `applyOptimisticEdits`. */
export interface AppliedOptimisticEdit {
  x: number;
  y: number;
  z: number;
  prevIndex: number;
  newIndex: number;
  hadBlockEntity: boolean;
  prevBlockEntity?: BlockEntitySummary;
}

export interface OptimisticEditResult {
  world: WorldSnapshot;
  applied: AppliedOptimisticEdit[];
}

function sameBlockState(a: BlockStateInfo, b: BlockStateInfo): boolean {
  return (
    a.id === b.id &&
    (a.shape ?? 'cube') === (b.shape ?? 'cube') &&
    !!a.waterlogged === !!b.waterlogged &&
    JSON.stringify(a.props ?? {}) === JSON.stringify(b.props ?? {}) &&
    // Server-confirmed states carry real selection boxes; never reuse an optimistic entry that
    // lacks them (it would keep full-cube targeting for slabs/stairs until a reload).
    JSON.stringify(a.boxes ?? null) === JSON.stringify(b.boxes ?? null)
  );
}

function localIndex(world: WorldSnapshot, x: number, y: number, z: number): number {
  const [sx, sy, sz] = world.size;
  const lx = x - world.origin.x;
  const ly = y - world.origin.y;
  const lz = z - world.origin.z;
  if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) return -1;
  return lx + sx * (lz + sz * ly);
}

/**
 * Applies block replacements/removals to a world snapshot copy. Existing palette entries keep
 * their index and new states are appended, so `syncWorldBlockMeshes` still takes its incremental
 * (per-chunk) path. Returns null when nothing actually changed.
 */
export function applyOptimisticEdits(world: WorldSnapshot, edits: OptimisticWorldEdit[]): OptimisticEditResult | null {
  let blocks: number[] | null = null;
  let palette: BlockStateInfo[] | null = null;
  let blockEntities: Record<string, BlockEntitySummary> | null = null;
  const applied: AppliedOptimisticEdit[] = [];

  for (const edit of edits) {
    const idx = localIndex(world, edit.x, edit.y, edit.z);
    if (idx < 0) continue;
    const srcBlocks: number[] = blocks ?? world.blocks;
    const srcPalette: BlockStateInfo[] = palette ?? world.palette;
    const prevIndex = srcBlocks[idx];
    let newIndex = 0;
    if (edit.state) {
      let pIdx: number = srcPalette.findIndex((p: BlockStateInfo) => sameBlockState(p, edit.state!));
      if (pIdx < 0) {
        if (!palette) palette = [...srcPalette];
        palette.push(edit.state);
        pIdx = palette.length - 1;
      }
      newIndex = pIdx;
    }
    if (prevIndex === newIndex) continue;

    if (!blocks) blocks = [...world.blocks];
    blocks[idx] = newIndex;

    const key = `${edit.x},${edit.y},${edit.z}`;
    const curBE = blockEntities ? blockEntities[key] : world.blockEntities[key];
    const hadBlockEntity = curBE !== undefined;
    if (hadBlockEntity || edit.blockEntity) {
      if (!blockEntities) blockEntities = { ...world.blockEntities };
      if (edit.blockEntity) blockEntities[key] = edit.blockEntity;
      else delete blockEntities[key];
    }
    applied.push({ x: edit.x, y: edit.y, z: edit.z, prevIndex, newIndex, hadBlockEntity, prevBlockEntity: curBE });
  }

  if (!blocks || applied.length === 0) return null;
  const next: WorldSnapshot = {
    ...world,
    palette: palette ?? world.palette,
    blocks,
    ...(blockEntities ? { blockEntities } : {}),
  };
  return { world: next, applied };
}

/**
 * Reverts optimistic edits, but only for positions that still hold the exact palette index we
 * wrote. Positions the server already overwrote through a `world.delta` are left untouched.
 */
export function revertOptimisticEdits(world: WorldSnapshot, applied: AppliedOptimisticEdit[]): WorldSnapshot | null {
  if (!applied.length) return null;
  let blocks: number[] | null = null;
  let blockEntities: Record<string, BlockEntitySummary> | null = null;
  let changed = false;
  for (const entry of applied) {
    const idx = localIndex(world, entry.x, entry.y, entry.z);
    if (idx < 0) continue;
    const srcBlocks = blocks ?? world.blocks;
    if (srcBlocks[idx] !== entry.newIndex) continue;
    if (!blocks) blocks = [...world.blocks];
    blocks[idx] = entry.prevIndex;
    changed = true;
    const key = `${entry.x},${entry.y},${entry.z}`;
    const hasNow = (blockEntities ? blockEntities[key] : world.blockEntities[key]) !== undefined;
    if (entry.hadBlockEntity) {
      if (!blockEntities) blockEntities = { ...world.blockEntities };
      blockEntities[key] = entry.prevBlockEntity!;
    } else if (hasNow) {
      if (!blockEntities) blockEntities = { ...world.blockEntities };
      delete blockEntities[key];
    }
  }
  if (!changed || !blocks) return null;
  return { ...world, blocks, ...(blockEntities ? { blockEntities } : {}) };
}

const REPLACEABLE_IDS = new Set<string>([
  'minecraft:air',
  'minecraft:cave_air',
  'minecraft:void_air',
  'minecraft:water',
  'minecraft:lava',
  'minecraft:short_grass',
  'minecraft:grass',
  'minecraft:tall_grass',
  'minecraft:fern',
  'minecraft:large_fern',
  'minecraft:dead_bush',
  'minecraft:short_dry_grass',
  'minecraft:tall_dry_grass',
  'minecraft:bush',
  'minecraft:firefly_bush',
  'minecraft:seagrass',
  'minecraft:tall_seagrass',
  'minecraft:snow',
  'minecraft:fire',
  'minecraft:soul_fire',
  'minecraft:light',
  'minecraft:vine',
  'minecraft:glow_lichen',
  'minecraft:sculk_vein',
  'minecraft:hanging_roots',
  'minecraft:pink_petals',
  'minecraft:wildflowers',
  'minecraft:leaf_litter',
  'minecraft:structure_void',
  'minecraft:powder_snow',
  'minecraft:crimson_roots',
  'minecraft:warped_roots',
  'minecraft:nether_sprouts',
  'minecraft:crimson_fungus',
  'minecraft:warped_fungus',
  'minecraft:small_dripleaf',
  'minecraft:cave_vines',
  'minecraft:cave_vines_plant',
  'minecraft:twisting_vines',
  'minecraft:twisting_vines_plant',
  'minecraft:weeping_vines',
  'minecraft:weeping_vines_plant',
  'minecraft:sweet_berry_bush',
  'minecraft:lily_pad',
  'minecraft:sugar_cane',
]);

const REPLACEABLE_PATTERNS: RegExp[] = [
  /_sapling$/,
  /_tulip$/,
  /_flower$/,
  /_petals?$/,
  /_bush$/,
  /_mushroom$/,
  /_fungus$/,
  /_crop$/,
  /_crops$/,
  /_sprouts?$/,
  /_daisy$/,
  /_orchid$/,
  /_allium$/,
  /_poppy$/,
  /_cornflower$/,
  /_lily$/,
  /_rose$/,
  /(?:^|:)short_grass$/,
  /(?:^|:)tall_grass$/,
  /(?:^|:)fern$/,
  /(?:^|:)large_fern$/,
  /(?:^|:)dead_bush$/,
  /(?:^|:)seagrass$/,
  /(?:^|:)tall_seagrass$/,
  /(?:^|:)torchflower$/,
  /(?:^|:)pitcher_plant$/,
  /(?:^|:)sunflower$/,
  /(?:^|:)lilac$/,
  /(?:^|:)rose_bush$/,
  /(?:^|:)peony$/,
];

/** Blocks that can be replaced by placing another block into their cell (grass, flowers, snow, fluids…). */
export function isLikelyReplaceableBlockId(id: string | null | undefined): boolean {
  if (isAirBlockId(id)) return true;
  if (!id) return true;
  if (REPLACEABLE_IDS.has(id)) return true;
  const path = id.includes(':') ? id.slice(id.indexOf(':') + 1) : id;
  return REPLACEABLE_PATTERNS.some((re) => re.test(path) || re.test(id));
}

// Interactive blocks that do NOT own a block entity (or whose right-click is handled by the block
// itself). Right-clicking one of these must never be optimistically treated as a placement.
const INTERACTIVE_BLOCK_IDS = new Set<string>([
  'minecraft:crafting_table',
  'minecraft:stonecutter',
  'minecraft:loom',
  'minecraft:smithing_table',
  'minecraft:grindstone',
  'minecraft:cartography_table',
  'minecraft:fletching_table',
  'minecraft:anvil',
  'minecraft:chipped_anvil',
  'minecraft:damaged_anvil',
  'minecraft:enchanting_table',
  'minecraft:respawn_anchor',
  'minecraft:composter',
  'minecraft:cauldron',
  'minecraft:water_cauldron',
  'minecraft:lava_cauldron',
  'minecraft:powder_snow_cauldron',
  'minecraft:note_block',
  'minecraft:daylight_detector',
  'minecraft:repeater',
  'minecraft:comparator',
  'minecraft:lever',
  'minecraft:cake',
  'minecraft:candle',
  'minecraft:candle_cake',
  'minecraft:tnt',
  'minecraft:target',
  'minecraft:lightning_rod',
  'minecraft:sculk_sensor',
  'minecraft:calibrated_sculk_sensor',
  'minecraft:suspicious_sand',
  'minecraft:suspicious_gravel',
  'minecraft:heavy_core',
  'minecraft:barrel',
  'minecraft:furnace',
  'minecraft:smoker',
  'minecraft:blast_furnace',
  'minecraft:hopper',
  'minecraft:dispenser',
  'minecraft:dropper',
  'minecraft:observer',
  'minecraft:piston',
  'minecraft:sticky_piston',
  'minecraft:tripwire_hook',
  'minecraft:tripwire',
  'minecraft:redstone_wire',
  'minecraft:redstone_torch',
  'minecraft:redstone_wall_torch',
  'minecraft:redstone_lamp',
  'minecraft:sculk_shrieker',
  'minecraft:spawner',
  'minecraft:end_portal_frame',
  'minecraft:dragon_egg',
  'minecraft:command_block',
  'minecraft:structure_block',
  'minecraft:jigsaw',
  'minecraft:barrier',
  'minecraft:light',
  'minecraft:chest',
  'minecraft:ender_chest',
  'minecraft:trapped_chest',
  'minecraft:bell',
  'minecraft:jukebox',
  'minecraft:brewing_stand',
  'minecraft:beacon',
  'minecraft:conduit',
  'minecraft:lodestone',
  'minecraft:lectern',
  'minecraft:flower_pot',
]);

const INTERACTIVE_SUFFIX_RE =
  /_(?:bed|chest|shulker_box|banner|sign|hanging_sign|door|trapdoor|fence_gate|button|pressure_plate|rail|command_block|flower_pot)$/;

export function isLikelyInteractiveBlockId(id: string | null | undefined): boolean {
  if (!id) return false;
  if (INTERACTIVE_BLOCK_IDS.has(id)) return true;
  const path = id.includes(':') ? id.slice(id.indexOf(':') + 1) : id;
  return INTERACTIVE_SUFFIX_RE.test(path);
}

/** True when we know `itemId` is a block item (has baked block models or cube faces). */
export function isKnownBlockItemId(itemId: string | null | undefined): boolean {
  if (!itemId) return false;
  const models = clientAssets.blockModels;
  if (models?.states?.[itemId]) return true;
  if (clientAssets.blockFaces?.[itemId]) return true;
  return false;
}

const FACE_AXIS: Record<BlockFace, 'x' | 'y' | 'z'> = {
  east: 'x',
  west: 'x',
  up: 'y',
  down: 'y',
  north: 'z',
  south: 'z',
};

function parseVariantKey(key: string): Record<string, string> {
  const props: Record<string, string> = {};
  if (!key) return props;
  for (const pair of key.split(',')) {
    const eq = pair.indexOf('=');
    if (eq > 0) props[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return props;
}

function collectMultipartValues(def: { multipart?: Array<{ when?: unknown }> }): Map<string, Set<string>> {
  const keys = new Map<string, Set<string>>();
  const add = (k: string, v: unknown) => {
    let set = keys.get(k);
    if (!set) {
      set = new Set<string>();
      keys.set(k, set);
    }
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') set.add(String(v));
  };
  const visit = (when: unknown) => {
    if (!when || typeof when !== 'object') return;
    const obj = when as Record<string, unknown>;
    if (Array.isArray(obj.OR)) {
      for (const c of obj.OR) visit(c);
      return;
    }
    if (Array.isArray(obj.AND)) {
      for (const c of obj.AND) visit(c);
      return;
    }
    for (const [k, v] of Object.entries(obj)) add(k, v);
  };
  for (const rule of def.multipart ?? []) visit(rule.when);
  return keys;
}

function defaultPropValue(
  key: string,
  values: Set<string> | undefined,
  desiredFacing: BlockFace | undefined,
  axis: string | undefined,
  face?: BlockFace,
  wantsTopHalf = false,
): string {
  if (key === 'facing' || key === 'orientation' || key === 'facing_direction') {
    const wanted = desiredFacing && desiredFacing !== 'up' && desiredFacing !== 'down' ? desiredFacing : 'north';
    if (!values || values.has(wanted)) return wanted;
    return values.has('north') ? 'north' : [...(values ?? ['north'])][0];
  }
  if (key === 'axis') {
    const wanted = axis ?? 'y';
    if (!values || values.has(wanted)) return wanted;
    return values.has('y') ? 'y' : [...(values ?? ['y'])][0];
  }
  if (key === 'face' && values && (values.has('floor') || values.has('wall') || values.has('ceiling'))) {
    // Buttons / levers: attach to the surface the player clicked.
    const wanted = face === 'down' ? 'ceiling' : face && face !== 'up' ? 'wall' : 'floor';
    return values.has(wanted) ? wanted : values.has('wall') ? 'wall' : [...values][0];
  }
  if (key === 'hanging' && values) {
    return values.has(face === 'down' ? 'true' : 'false') ? (face === 'down' ? 'true' : 'false') : [...values][0];
  }
  if (key === 'half') {
    if (values && (values.has('bottom') || values.has('top'))) {
      const wanted = wantsTopHalf ? 'top' : 'bottom';
      return values.has(wanted) ? wanted : values.has('bottom') ? 'bottom' : 'top';
    }
    if (!values || values.has('bottom')) return 'bottom';
    return values.has('lower') ? 'lower' : [...values][0];
  }
  if (key === 'type' || key === 'slab_type') {
    if (values && (values.has('bottom') || values.has('top'))) {
      const wanted = wantsTopHalf ? 'top' : 'bottom';
      return values.has(wanted) ? wanted : values.has('bottom') ? 'bottom' : 'top';
    }
    if (!values || values.has('bottom')) return 'bottom';
    return [...values][0];
  }
  if (key === 'part') {
    if (!values || values.has('bottom')) return 'bottom';
    return values.has('lower') ? 'lower' : [...values][0];
  }
  if (key === 'shape') {
    if (!values || values.has('straight')) return 'straight';
    return [...values][0];
  }
  if (key === 'north' || key === 'south' || key === 'east' || key === 'west' || key === 'up' || key === 'down') {
    // Redstone wire uses none/side/up; fences & walls only declare their "connected" rules, so false = unconnected.
    if (values?.has('none') && !values.has('false')) return 'none';
    return 'false';
  }
  // Connection / boolean properties: prefer the "nothing attached" value that actually exists.
  for (const candidate of ['false', 'none', '0', 'off', 'single', 'unlocked', 'closed', 'inactive']) {
    if (values?.has(candidate)) return candidate;
  }
  if (values && values.size > 0) return [...values][0];
  if (key === 'delay') return '1';
  return 'false';
}

/**
 * Best-effort predicted state for a freshly placed block. Uses the baked blockstate variants to
 * pick the props that match the requested facing (and sane defaults such as half=bottom), so the
 * optimistic block renders in roughly the right orientation until the authoritative delta lands.
 */
export interface PlacementPredictionOptions {
  /** Local Y (0..1) of the hit point on the clicked block, used for half-block placement. */
  localY?: number;
  /** State of the clicked block, used to predict same-block upgrades (e.g. double slabs). */
  clickedState?: BlockStateInfo | null;
  /** Allow predicting a replacement of the clicked block itself (ghost preview; vanilla double slab). */
  allowReplaceClicked?: boolean;
}

export function predictPlacedBlockState(
  itemId: string,
  face: BlockFace | undefined,
  facing: BlockFace | undefined,
  opts?: PlacementPredictionOptions,
): BlockStateInfo | null {
  if (!itemId) return null;
  const models = clientAssets.blockModels;
  const def = models?.states?.[itemId];
  const faces = clientAssets.blockFaces?.[itemId];
  if (!def && !faces) return null;

  const desiredFacing = facing ?? face;
  // Pillars (axis=x|y|z, e.g. logs) orient by the clicked face; directional blocks use the player facing.
  const desiredAxis = FACE_AXIS[face ?? facing ?? 'up'];
  // Vanilla half-block rule: placing against the underside of a block (or the upper half of a side
  // face) puts the new half on top; otherwise it sits in the bottom half.
  const wantsTopHalf =
    face === 'down' || (face !== undefined && face !== 'up' && opts?.localY !== undefined && opts.localY > 0.5);
  // Facing-drag can explicitly pick up/down: the server applies that to slab TYPE (up -> top).
  const slabWantsTop = facing === 'up' ? true : facing === 'down' ? false : wantsTopHalf;
  const clicked = opts?.clickedState ?? null;
  const clickedSlabType = clicked?.props?.type;
  const upgradesToDoubleSlab =
    opts?.allowReplaceClicked === true &&
    clicked !== null &&
    clicked.id === itemId &&
    ((clickedSlabType === 'bottom' && face === 'up') || (clickedSlabType === 'top' && face === 'down'));

  const variants = def?.variants ? Object.entries(def.variants) : [];
  if (variants.length > 0) {
    let bestKey: string | null = null;
    let bestScore = -Infinity;
    for (const [key] of variants) {
      const props = parseVariantKey(key);
      let score = 0;
      for (const [pk, pv] of Object.entries(props)) {
        if (pk === 'facing' || pk === 'orientation' || pk === 'facing_direction') {
          if (desiredFacing && pv === desiredFacing) score += 8;
          else if (pv === 'north') score += 1;
          else score -= 2;
        } else if (pk === 'axis') {
          if (desiredAxis && pv === desiredAxis) score += 7;
          else if (pv === 'y') score += 1;
          else score -= 2;
        } else if (pk === 'type' || pk === 'slab_type') {
          if (upgradesToDoubleSlab) score += pv === 'double' ? 12 : -4;
          else if (pv === 'double') score -= 6;
          else score += pv === (slabWantsTop ? 'top' : 'bottom') ? 3 : -2;
        } else if (pk === 'half') {
          if (pv === 'bottom' || pv === 'top') score += pv === (wantsTopHalf ? 'top' : 'bottom') ? 3 : -2;
          else score += pv === 'lower' ? 2 : 0;
        } else if (pk === 'part') {
          score += pv === 'bottom' ? 2 : 0;
        } else if (pk === 'shape') {
          score += pv === 'straight' ? 4 : -1;
        } else if (pk === 'hanging') {
          score += pv === (face === 'down' ? 'true' : 'false') ? 3 : -3;
        } else if (pk === 'face' && (pv === 'floor' || pv === 'wall' || pv === 'ceiling')) {
          const wanted = face === 'down' ? 'ceiling' : face && face !== 'up' ? 'wall' : 'floor';
          score += pv === wanted ? 4 : -2;
        } else if (pv === 'false' || pv === 'none' || pv === '0') {
          score += 1;
        } else if (pv === 'true') {
          score -= 1;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestKey = key;
      }
    }
    if (bestKey !== null) {
      const props = parseVariantKey(bestKey);
      return Object.keys(props).length > 0 ? { id: itemId, props } : { id: itemId };
    }
  }

  if (def?.multipart) {
    const keys = collectMultipartValues(def);
    if (keys.size > 0) {
      const props: Record<string, string> = {};
      for (const [key, values] of keys) props[key] = defaultPropValue(key, values, desiredFacing, desiredAxis, face, wantsTopHalf);
      return { id: itemId, props };
    }
  }

  if (faces) return { id: itemId };
  if (def) return { id: itemId };
  return null;
}

export interface PlacementPredictionContext {
  world: WorldSnapshot;
  /** Clicked (existing) block position. */
  clicked: { x: number; y: number; z: number };
  /** Target position where the new block should appear. */
  target: { x: number; y: number; z: number };
  face: BlockFace | undefined;
  facing: BlockFace | undefined;
  itemId: string;
  /** Local Y (0..1) of the hit point on the clicked block, when known. */
  hitLocalY?: number;
}

/**
 * Decides whether a local placement prediction is safe enough to show before the server answers:
 * the held item must be a known block, the clicked block must be a plain solid block (no block
 * entity, not interactable, not replaceable) and the target cell must be replaceable (air).
 */
export function predictOptimisticPlacement(ctx: PlacementPredictionContext): BlockStateInfo | null {
  const { world, clicked, target, face, facing, itemId } = ctx;
  if (!isKnownBlockItemId(itemId)) return null;
  const [sx, sy, sz] = world.size;
  const inBounds = (x: number, y: number, z: number) =>
    x >= world.origin.x && x < world.origin.x + sx && y >= world.origin.y && y < world.origin.y + sy && z >= world.origin.z && z < world.origin.z + sz;
  if (!inBounds(target.x, target.y, target.z) || !inBounds(clicked.x, clicked.y, clicked.z)) return null;

  const clickedLocal = localIndex(world, clicked.x, clicked.y, clicked.z);
  const targetLocal = localIndex(world, target.x, target.y, target.z);
  if (clickedLocal < 0 || targetLocal < 0) return null;
  const clickedId = world.palette[world.blocks[clickedLocal]]?.id;
  const targetId = world.palette[world.blocks[targetLocal]]?.id;
  if (!clickedId || isAirBlockId(clickedId)) return null;
  if (isLikelyReplaceableBlockId(clickedId)) return null;
  if (world.blockEntities[`${clicked.x},${clicked.y},${clicked.z}`] !== undefined) return null;
  if (isLikelyInteractiveBlockId(clickedId)) return null;
  if (!isAirBlockId(targetId) && !isLikelyReplaceableBlockId(targetId)) return null;

  const clickedState = world.palette[world.blocks[clickedLocal]] ?? null;
  return predictPlacedBlockState(itemId, face, facing, { localY: ctx.hitLocalY, clickedState });
}
