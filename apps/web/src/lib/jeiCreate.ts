import type { RecipeCatalog, RecipeEntry } from '@wmp/protocol';

export interface CreateRecipeTypeInfo {
  /** Chinese display name for the processing category. */
  label: string;
  /** Representative machine shown on the recipe badge. */
  machine: string;
  /** Every item that can run this recipe type (primary machine first, then supporting blocks). */
  machines: string[];
}

/**
 * Create-family processing recipe types keyed by the namespaced `RecipeEntry.type`.
 * `category` alone is ambiguous: e.g. `pressing` is shared with silentgear,
 * `rolling` with railcraft and `compacting` with exmachinis, so the machine badge
 * and the machine → recipe linkage must be resolved from the type.
 */
export const CREATE_RECIPE_TYPES: Record<string, CreateRecipeTypeInfo> = {
  'create:mixing': {
    label: '混合搅拌',
    machine: 'create:mechanical_mixer',
    machines: ['create:mechanical_mixer', 'create:basin'],
  },
  'create:compacting': {
    label: '塑形',
    machine: 'create:mechanical_press',
    machines: ['create:mechanical_press', 'create:basin'],
  },
  'create:pressing': {
    label: '冲压',
    machine: 'create:mechanical_press',
    machines: ['create:mechanical_press'],
  },
  'create:crushing': {
    label: '粉碎',
    machine: 'create:crushing_wheel',
    machines: ['create:crushing_wheel'],
  },
  'create:milling': {
    label: '研磨',
    machine: 'create:millstone',
    machines: ['create:millstone'],
  },
  'create:cutting': {
    label: '切割',
    machine: 'create:mechanical_saw',
    machines: ['create:mechanical_saw'],
  },
  'create:sandpaper_polishing': {
    label: '砂纸打磨',
    machine: 'create:sand_paper',
    machines: ['create:sand_paper'],
  },
  'create:deploying': {
    label: '部署',
    machine: 'create:deployer',
    machines: ['create:deployer'],
  },
  'create:item_application': {
    label: '物品使用',
    machine: 'create:deployer',
    machines: ['create:deployer'],
  },
  'create:filling': {
    label: '注液',
    machine: 'create:spout',
    machines: ['create:spout'],
  },
  'create:emptying': {
    label: '分液',
    machine: 'create:item_drain',
    machines: ['create:item_drain'],
  },
  'create:haunting': {
    label: '批量缠魂',
    machine: 'create:encased_fan',
    machines: ['create:encased_fan'],
  },
  'create:splashing': {
    label: '批量洗涤',
    machine: 'create:encased_fan',
    machines: ['create:encased_fan'],
  },
  'create:mechanical_crafting': {
    label: '动力合成',
    machine: 'create:mechanical_crafter',
    machines: ['create:mechanical_crafter'],
  },
  'create:sequenced_assembly': {
    label: '序列装配',
    machine: 'create:sequenced_gearshift',
    machines: ['create:sequenced_gearshift'],
  },
  'createaddition:rolling': {
    label: '轧制',
    machine: 'createaddition:rolling_mill',
    machines: ['createaddition:rolling_mill'],
  },
  'createaddition:charging': {
    label: '充能',
    machine: 'createaddition:tesla_coil',
    machines: ['createaddition:tesla_coil'],
  },
  'create_dragons_plus:ending': {
    label: '批量终结',
    machine: 'create:encased_fan',
    machines: ['create:encased_fan'],
  },
  'create_dragons_plus:freezing': {
    label: '批量冷冻',
    machine: 'create:encased_fan',
    machines: ['create:encased_fan'],
  },
  'create_enchantment_industry:grinding': {
    label: '研磨',
    machine: 'create_enchantment_industry:mechanical_grindstone',
    machines: ['create_enchantment_industry:mechanical_grindstone'],
  },
  'create_enchantment_industry:infusing': {
    label: '灌注',
    machine: 'create_enchantment_industry:infuser',
    machines: ['create_enchantment_industry:infuser'],
  },
};

const EMPTY_RECIPES: RecipeEntry[] = [];
const machineRecipeIndexCache = new WeakMap<RecipeCatalog, Map<string, RecipeEntry[]>>();

function buildMachineRecipeIndex(recipes: RecipeEntry[]): Map<string, RecipeEntry[]> {
  const index = new Map<string, RecipeEntry[]>();
  for (const recipe of recipes) {
    const info = CREATE_RECIPE_TYPES[recipe.type];
    if (!info) continue;
    for (const machineId of info.machines) {
      let list = index.get(machineId);
      if (!list) {
        list = [];
        index.set(machineId, list);
      }
      list.push(recipe);
    }
  }
  return index;
}

/** Recipes processed by a machine item, indexed once per catalog instance. */
export function getMachineRecipes(catalog: RecipeCatalog | null | undefined, machineId: string): RecipeEntry[] {
  if (!catalog || !machineId) return EMPTY_RECIPES;
  let index = machineRecipeIndexCache.get(catalog);
  if (!index) {
    index = buildMachineRecipeIndex(catalog.recipes);
    machineRecipeIndexCache.set(catalog, index);
  }
  return index.get(machineId) ?? EMPTY_RECIPES;
}

/** Readable fallback for fluids/items missing from the language pack (e.g. `create:seed_oil` → `Seed Oil`). */
export function humanizeRegistryId(id: string): string {
  const path = id.includes(':') ? id.slice(id.indexOf(':') + 1) : id;
  const name = path.split('/').pop() ?? path;
  return name
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * The bridge flattens Create mechanical crafting patterns into a row-major array
 * without their width. Recover the most plausible width (2..9) by requiring full
 * rows/columns, then preferring horizontally symmetric rows and wider layouts.
 */
export function inferMechanicalGridWidth(grid: ReadonlyArray<unknown | null>): number | null {
  const total = grid.length;
  if (total < 4) return null;
  let best: { width: number; score: number } | null = null;
  for (let width = 2; width <= 9; width++) {
    if (total % width !== 0) continue;
    const rows = total / width;
    if (rows > 9) continue;
    let valid = true;
    let symmetricRows = 0;
    for (let y = 0; y < rows && valid; y++) {
      let filled = false;
      let symmetric = true;
      for (let x = 0; x < width; x++) {
        const left = grid[y * width + x] != null;
        const right = grid[y * width + (width - 1 - x)] != null;
        if (left) filled = true;
        if (left !== right) symmetric = false;
      }
      if (!filled) valid = false;
      else if (symmetric) symmetricRows++;
    }
    if (!valid) continue;
    for (let x = 0; x < width && valid; x++) {
      let filled = false;
      for (let y = 0; y < rows; y++) {
        if (grid[y * width + x] != null) filled = true;
      }
      if (!filled) valid = false;
    }
    if (!valid) continue;
    const score = symmetricRows * 100 + width;
    if (!best || score > best.score) best = { width, score };
  }
  return best ? best.width : null;
}
