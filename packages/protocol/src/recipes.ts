export interface ItemDef {
  id: string;
  name: string;
  nameZh?: string;
  mod: string;
  modName: string;
  isBlock: boolean;
  tags?: string[];
  /** Primary display color fallback when texture atlas is unavailable */
  color?: string;
}

export interface IngredientSpec {
  item?: string;
  tag?: string;
  count: number;
  alternatives?: string[];
}

export interface FluidSpec {
  id: string;
  amount: number;
  kind?: 'fluid' | 'chemical';
}

export interface RecipeEntry {
  id: string;
  /** e.g. minecraft:crafting_shaped, minecraft:smelting, ae2:inscriber, exdeorum:sieve */
  type: string;
  category: string;
  machine?: string;
  /** Optional 3x3 grid slots (length 9) for shaped/shapeless crafting */
  grid?: Array<IngredientSpec | null>;
  inputs: IngredientSpec[];
  outputs: Array<{ item: string; count: number; chance?: number }>;
  fluidInputs?: FluidSpec[];
  fluidOutputs?: FluidSpec[];
  energyFe?: number;
  timeTicks?: number;
  source: 'runtime' | 'kubejs' | 'mock';
}

export interface RecipeCatalog {
  hash: string;
  packId: string;
  items: ItemDef[];
  recipes: RecipeEntry[];
  tags: Record<string, string[]>;
}

export interface CraftRequest {
  recipeId?: string;
  /** 9-slot crafting grid item IDs */
  grid?: Array<string | null>;
  count?: number;
}

export interface CraftPreviewResult {
  matched: boolean;
  recipeId?: string;
  output?: { item: string; count: number };
  canCraft: boolean;
  maxCraftable: number;
  usedAe?: boolean;
  missing?: Array<{ id: string; need: number; have: number }>;
}

export interface CraftResult {
  ok: boolean;
  crafted: Array<{ item: string; count: number }>;
  usedAe?: boolean;
  error?: string;
}
