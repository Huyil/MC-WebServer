/**
 * AE2 cable_bus (ae2:cable_bus) BlockEntity renderer helpers for save-editor.
 *
 * Shared by both browser (mesher / LocalPack) and Node server (RenderService).
 * In Minecraft saves, every AE2 cable (glass / covered / smart / dense_covered /
 * dense_smart, 16 dye colors + fluix) and all mounted side parts (terminals,
 * buses, interfaces, pattern providers, P2P, anchors, quartz fibers, ...) are
 * stored under the single block id `ae2:cable_bus` with their real type, color,
 * and mounted parts inside the block entity NBT (`cable`, `down`, `up`,
 * `north`, `south`, `west`, `east`).
 *
 * See AE2's CableBusContainer.java (NBT_KEY_SIDES & writeToNBT).
 */
import { parseSnbt } from './nbt/snbt.ts';
import type { Tag } from './nbt/tags.ts';

export type CableDir = 'north' | 'south' | 'east' | 'west' | 'up' | 'down';
export type CableVariant = 'glass' | 'covered' | 'smart' | 'dense_covered' | 'dense_smart';
export type CableColor =
  | 'transparent'
  | 'white'
  | 'orange'
  | 'magenta'
  | 'light_blue'
  | 'yellow'
  | 'lime'
  | 'pink'
  | 'gray'
  | 'light_gray'
  | 'cyan'
  | 'purple'
  | 'blue'
  | 'brown'
  | 'green'
  | 'red'
  | 'black';

export const AE2_CABLE_VARIANTS: CableVariant[] = [
  'glass',
  'covered',
  'smart',
  'dense_covered',
  'dense_smart',
];

export const AE2_CABLE_COLORS: CableColor[] = [
  'transparent',
  'white',
  'orange',
  'magenta',
  'light_blue',
  'yellow',
  'lime',
  'pink',
  'gray',
  'light_gray',
  'cyan',
  'purple',
  'blue',
  'brown',
  'green',
  'red',
  'black',
];

/** Exact texture keys required by the AE2 cable_bus renderer. */
export const AE2_CABLE_TEXTURE_KEYS: string[] = [
  ...AE2_CABLE_VARIANTS.flatMap((v) => AE2_CABLE_COLORS.map((c) => `ae2:part/cable/${v}/${c}`)),
  ...['glass', 'covered', 'dense_smart'].flatMap((v) =>
    AE2_CABLE_COLORS.map((c) => `ae2:part/cable/core/${v}/${c}`),
  ),
  'ae2:part/display_base',
  'ae2:part/display_off',
  'ae2:part/display_status_off',
  'ae2:part/display_status_on',
  'ae2:part/display_status_has_channel',
  'ae2:part/terminal_off',
  'ae2:part/terminal_on',
  'ae2:part/crafting_terminal_off',
  'ae2:part/crafting_terminal_on',
  'ae2:part/pattern_encoding_terminal_off',
  'ae2:part/pattern_encoding_terminal_on',
  'ae2:part/pattern_access_terminal_off',
  'ae2:part/pattern_access_terminal_on',
  'ae2:part/storage_bus_base',
  'ae2:part/storage_bus_front',
  'ae2:part/storage_bus_side',
  'ae2:part/import_bus_base',
  'ae2:part/import_bus_front',
  'ae2:part/export_bus_base',
  'ae2:part/export_bus_front',
  'ae2:part/interface_base',
  'ae2:part/pattern_provider_base',
  'ae2:part/quartz_fiber',
  'ae2:part/cable_anchor',
];

/** sRGB [0..1] dye color fallbacks when an atlas texture is unavailable. */
export const AE2_COLOR_RGB: Record<CableColor, [number, number, number]> = {
  transparent: [0.56, 0.4, 0.78], // Fluix
  white: [0.95, 0.95, 0.96],
  orange: [0.95, 0.52, 0.16],
  magenta: [0.78, 0.32, 0.78],
  light_blue: [0.35, 0.72, 0.92],
  yellow: [0.95, 0.84, 0.22],
  lime: [0.48, 0.8, 0.18],
  pink: [0.95, 0.58, 0.7],
  gray: [0.32, 0.35, 0.38],
  light_gray: [0.64, 0.66, 0.68],
  cyan: [0.16, 0.62, 0.66],
  purple: [0.55, 0.26, 0.74],
  blue: [0.24, 0.36, 0.78],
  brown: [0.5, 0.33, 0.2],
  green: [0.28, 0.52, 0.2],
  red: [0.78, 0.2, 0.2],
  black: [0.14, 0.14, 0.18],
};

/** Exact AE2 cable radii in 0..16 pixel units (matching AE2 model JSONs). */
export const AE2_CABLE_RADII: Record<CableVariant, { core: number; arm: number }> = {
  glass: { core: 2, arm: 2 },
  covered: { core: 3, arm: 2 },
  smart: { core: 3, arm: 2 },
  dense_covered: { core: 5, arm: 4 },
  dense_smart: { core: 5, arm: 4 },
};

export const CABLE_DIRS: CableDir[] = ['north', 'south', 'east', 'west', 'up', 'down'];

export const CABLE_DIR_DELTA: Record<CableDir, [number, number, number]> = {
  north: [0, 0, -1],
  south: [0, 0, 1],
  east: [1, 0, 0],
  west: [-1, 0, 0],
  up: [0, 1, 0],
  down: [0, -1, 0],
};

export interface ParsedCableBus {
  cableId?: string;
  variant: CableVariant;
  color: CableColor;
  parts: Partial<Record<CableDir, string>>;
}

function getCompound(tag: Tag | undefined): Map<string, Tag> | null {
  return tag && tag.type === 'compound' ? tag.value : null;
}

function getString(map: Map<string, Tag> | null, key: string): string | undefined {
  const t = map?.get(key);
  return t && t.type === 'string' ? t.value : undefined;
}

/**
 * Parse an AE2 cable item id such as:
 *   ae2:fluix_glass_cable
 *   ae2:blue_smart_cable
 *   ae2:light_gray_covered_dense_cable
 *   ae2:smart_dense_cable
 */
export function parseCableId(id: string | undefined): { variant: CableVariant; color: CableColor } {
  if (!id) return { variant: 'glass', color: 'transparent' };
  const path = id.includes(':') ? id.slice(id.indexOf(':') + 1) : id;

  let variant: CableVariant = 'glass';
  if (path.includes('smart_dense') || path.includes('dense_smart')) variant = 'dense_smart';
  else if (path.includes('covered_dense') || path.includes('dense_covered') || path.includes('dense')) variant = 'dense_covered';
  else if (path.includes('smart')) variant = 'smart';
  else if (path.includes('covered')) variant = 'covered';
  else variant = 'glass';

  let color: CableColor = 'transparent';
  const orderedColors: CableColor[] = [
    'light_blue',
    'light_gray',
    'magenta',
    'orange',
    'yellow',
    'purple',
    'white',
    'green',
    'black',
    'brown',
    'cyan',
    'gray',
    'lime',
    'pink',
    'blue',
    'red',
  ];
  for (const c of orderedColors) {
    if (path.startsWith(`${c}_`) || path.includes(`_${c}_`)) {
      color = c;
      break;
    }
  }
  return { variant, color };
}

/** Parse AE2 cable_bus SNBT into cable variant/color and mounted side parts. */
export function parseCableBusSnbt(snbt: string | undefined): ParsedCableBus | null {
  if (!snbt) return null;
  let root: Tag;
  try {
    root = parseSnbt(snbt);
  } catch {
    return null;
  }
  const map = getCompound(root);
  if (!map) return null;

  const cableTag = getCompound(map.get('cable'));
  const cableId = getString(cableTag, 'id');
  const { variant, color } = parseCableId(cableId);

  const parts: Partial<Record<CableDir, string>> = {};
  for (const dir of CABLE_DIRS) {
    const partMap = getCompound(map.get(dir));
    const partId = getString(partMap, 'id');
    if (partId) parts[dir] = partId;
  }

  return { cableId, variant, color, parts };
}

/** Check whether two AE2 cable colors can connect (AE2 rule: same color or fluix). */
export function cableColorsCompatible(a: CableColor, b: CableColor): boolean {
  return a === b || a === 'transparent' || b === 'transparent';
}

const NON_CONNECTING_AE2 = new Set([
  'ae2:quartz_glass',
  'ae2:quartz_vibrant_glass',
  'ae2:sky_stone_block',
  'ae2:smooth_sky_stone_block',
  'ae2:sky_stone_brick',
  'ae2:sky_stone_small_brick',
  'ae2:fluix_block',
  'ae2:quartz_block',
  'ae2:cut_quartz_block',
  'ae2:smooth_quartz_block',
  'ae2:quartz_bricks',
  'ae2:quartz_pillar',
  'ae2:chiseled_quartz_block',
  'ae2:tiny_tnt',
  'ae2:facade',
]);

/** Decide whether a cable should visually connect to a neighboring block id. */
export function shouldCableConnectToBlock(id: string | undefined): boolean {
  if (!id || !id.startsWith('ae2:')) return false;
  if (id === 'ae2:cable_bus') return true;
  if (NON_CONNECTING_AE2.has(id)) return false;
  if (id.includes('stairs') || id.includes('slab') || id.includes('wall') || id.includes('ore')) return false;
  return true;
}

export interface PartVisualStyle {
  depth: number;
  halfWidth: number;
  frontTex?: string;
  sideTex?: string;
  color: [number, number, number];
}

/** Resolve recognizable geometry and texture for a mounted AE2 cable part. */
export function partStyleForId(partId: string): PartVisualStyle {
  const path = partId.includes(':') ? partId.slice(partId.indexOf(':') + 1) : partId;
  if (path.includes('crafting_terminal')) {
    return { depth: 2, halfWidth: 6, frontTex: 'ae2:part/crafting_terminal_on', sideTex: 'ae2:part/display_base', color: [0.35, 0.72, 0.9] };
  }
  if (path.includes('pattern_encoding_terminal')) {
    return { depth: 2, halfWidth: 6, frontTex: 'ae2:part/pattern_encoding_terminal_on', sideTex: 'ae2:part/display_base', color: [0.45, 0.62, 0.92] };
  }
  if (path.includes('pattern_access_terminal') || path.includes('ex_pattern_access_part')) {
    return { depth: 2, halfWidth: 6, frontTex: 'ae2:part/pattern_access_terminal_on', sideTex: 'ae2:part/display_base', color: [0.58, 0.45, 0.88] };
  }
  if (path.includes('terminal')) {
    return { depth: 2, halfWidth: 6, frontTex: 'ae2:part/terminal_on', sideTex: 'ae2:part/display_base', color: [0.32, 0.62, 0.84] };
  }
  if (path.includes('monitor')) {
    return { depth: 2, halfWidth: 6, frontTex: 'ae2:part/display_on', sideTex: 'ae2:part/display_base', color: [0.42, 0.74, 0.86] };
  }
  if (path.includes('storage_bus')) {
    return { depth: 3, halfWidth: 4, frontTex: 'ae2:part/storage_bus_front', sideTex: 'ae2:part/storage_bus_base', color: [0.76, 0.56, 0.24] };
  }
  if (path.includes('import_bus')) {
    return { depth: 3, halfWidth: 4, frontTex: 'ae2:part/import_bus_front', sideTex: 'ae2:part/import_bus_base', color: [0.3, 0.72, 0.42] };
  }
  if (path.includes('export_bus')) {
    return { depth: 3, halfWidth: 4, frontTex: 'ae2:part/export_bus_front', sideTex: 'ae2:part/export_bus_base', color: [0.82, 0.42, 0.26] };
  }
  if (path.includes('pattern_provider')) {
    return { depth: 2, halfWidth: 6, frontTex: 'ae2:part/pattern_provider_base', sideTex: 'ae2:part/pattern_provider_base', color: [0.38, 0.44, 0.66] };
  }
  if (path.includes('interface')) {
    return { depth: 2, halfWidth: 6, frontTex: 'ae2:part/interface_base', sideTex: 'ae2:part/interface_base', color: [0.42, 0.54, 0.68] };
  }
  if (path.includes('cable_anchor')) {
    return { depth: 1.5, halfWidth: 2, frontTex: 'ae2:part/cable_anchor', sideTex: 'ae2:part/cable_anchor', color: [0.68, 0.7, 0.74] };
  }
  if (path.includes('quartz_fiber')) {
    return { depth: 2, halfWidth: 3, frontTex: 'ae2:part/quartz_fiber', sideTex: 'ae2:part/quartz_fiber', color: [0.82, 0.88, 0.94] };
  }
  if (path.includes('p2p_tunnel')) {
    return { depth: 2.5, halfWidth: 5, frontTex: 'ae2:part/display_base', sideTex: 'ae2:part/display_base', color: [0.6, 0.64, 0.72] };
  }
  if (path.includes('level_emitter')) {
    return { depth: 5, halfWidth: 1.5, color: [0.86, 0.24, 0.22] };
  }
  if (path.includes('annihilation_plane') || path.includes('formation_plane')) {
    return { depth: 1.5, halfWidth: 7, color: [0.46, 0.6, 0.78] };
  }
  if (path.includes('toggle_bus')) {
    return { depth: 3, halfWidth: 3, color: [0.68, 0.28, 0.28] };
  }
  return { depth: 2, halfWidth: 4.5, frontTex: 'ae2:part/display_base', sideTex: 'ae2:part/display_base', color: [0.55, 0.58, 0.66] };
}

/** Build an axis-aligned box [x0,y0,z0,x1,y1,z1] in 0..16 units for a side plate. */
export function sidePlateBox(dir: CableDir, depth: number, halfWidth: number): [number, number, number, number, number, number] {
  const lo = 8 - halfWidth;
  const hi = 8 + halfWidth;
  switch (dir) {
    case 'north': return [lo, lo, 0, hi, hi, depth];
    case 'south': return [lo, lo, 16 - depth, hi, hi, 16];
    case 'west': return [0, lo, lo, depth, hi, hi];
    case 'east': return [16 - depth, lo, lo, 16, hi, hi];
    case 'down': return [lo, 0, lo, hi, depth, hi];
    case 'up': return [lo, 16 - depth, lo, hi, 16, hi];
  }
}

/** Build an arm box [x0,y0,z0,x1,y1,z1] in 0..16 units from center core to side face. */
export function armBox(dir: CableDir, coreRadius: number, armRadius: number): [number, number, number, number, number, number] {
  const a0 = 8 - armRadius;
  const a1 = 8 + armRadius;
  switch (dir) {
    case 'north': return [a0, a0, 0, a1, a1, 8 - coreRadius];
    case 'south': return [a0, a0, 8 + coreRadius, a1, a1, 16];
    case 'west': return [0, a0, a0, 8 - coreRadius, a1, a1];
    case 'east': return [8 + coreRadius, a0, a0, 16, a1, a1];
    case 'down': return [a0, 0, a0, a1, 8 - coreRadius, a1];
    case 'up': return [a0, 8 + coreRadius, a0, a1, 16, a1];
  }
}
