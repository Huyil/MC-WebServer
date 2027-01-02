import type { MachineMenuState, MachineSlot } from '@wmp/protocol';
import type { InvOrigin } from '../components/VanillaPlayerInventory';
import type { VanillaGuiBar, VanillaGuiLabel, VanillaGuiRegion, VanillaGuiSlot } from '../components/VanillaGui';

export interface VanillaGuiButton {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  texture?: string;
  label?: string;
  title?: string;
}

export interface VanillaGuiLayout {
  width: number;
  height: number;
  texture?: string | null;
  buttons?: VanillaGuiButton[];
  textureRect?: { x: number; y: number; w: number; h: number };
  textureSlice?: number;
  textureStretch?: boolean;
  /** Composed background slices (cropped machine area + matching panel bottom edge) */
  regions?: VanillaGuiRegion[];
  /** Slot frame texture: undefined = vanilla slot sprite, null = none (baked into background) */
  slotTexture?: string | null;
  /** Background fallback mode when texture is missing/omitted ('none' = transparent/frameless, 'dark' = dark industrial panel) */
  bgVariant?: 'vanilla' | 'dark' | 'none';
  /** Window chrome theme for the surrounding VanillaWindow footer */
  windowTheme?: 'dark' | 'light' | 'frameless';
  /** Default title label color */
  titleColor?: string;
  /** Default title label drop shadow */
  titleShadow?: boolean;
  /** Extra CSS class applied to VanillaGui root */
  guiClassName?: string;
}

export const VANILLA_GENERIC_54: VanillaGuiLayout = {
  width: 176,
  height: 137,
  texture: 'minecraft:textures/gui/container/generic_54.png',
  regions: [
    { x: 0, y: 0, w: 176, h: 130, texture: 'minecraft:textures/gui/container/generic_54.png', srcX: 0, srcY: 0 },
    { x: 0, y: 130, w: 176, h: 7, texture: 'minecraft:textures/gui/container/generic_54.png', srcX: 0, srcY: 215 },
  ],
  slotTexture: null,
};

export const VANILLA_FURNACE: VanillaGuiLayout = {
  width: 176,
  height: 82,
  texture: 'minecraft:textures/gui/container/furnace.png',
  regions: [
    { x: 0, y: 0, w: 176, h: 76, texture: 'minecraft:textures/gui/container/furnace.png', srcX: 0, srcY: 0 },
    { x: 0, y: 76, w: 176, h: 6, texture: 'minecraft:textures/gui/container/furnace.png', srcX: 0, srcY: 160 },
  ],
  slotTexture: null,
};

export const VANILLA_DISPENSER: VanillaGuiLayout = {
  width: 176,
  height: 82,
  texture: 'minecraft:textures/gui/container/dispenser.png',
  regions: [
    { x: 0, y: 0, w: 176, h: 76, texture: 'minecraft:textures/gui/container/dispenser.png', srcX: 0, srcY: 0 },
    { x: 0, y: 76, w: 176, h: 6, texture: 'minecraft:textures/gui/container/dispenser.png', srcX: 0, srcY: 160 },
  ],
  slotTexture: null,
};

export const VANILLA_HOPPER: VanillaGuiLayout = {
  width: 176,
  height: 50,
  texture: 'minecraft:textures/gui/container/hopper.png',
  regions: [
    { x: 0, y: 0, w: 176, h: 44, texture: 'minecraft:textures/gui/container/hopper.png', srcX: 0, srcY: 0 },
    { x: 0, y: 44, w: 176, h: 6, texture: 'minecraft:textures/gui/container/hopper.png', srcX: 0, srcY: 127 },
  ],
  slotTexture: null,
};

export const VANILLA_CRAFTING_TABLE: VanillaGuiLayout = {
  width: 176,
  height: 82,
  texture: 'minecraft:textures/gui/container/crafting_table.png',
  regions: [
    { x: 0, y: 0, w: 176, h: 76, texture: 'minecraft:textures/gui/container/crafting_table.png', srcX: 0, srcY: 0 },
    { x: 0, y: 76, w: 176, h: 6, texture: 'minecraft:textures/gui/container/crafting_table.png', srcX: 0, srcY: 160 },
  ],
  slotTexture: null,
};

/* ============================== AE2 ME Terminal ============================== */

export interface Ae2TerminalLayout {
  width: number;
  height: number;
  rows: number;
  regions: VanillaGuiRegion[];
  /** Slot-cell origin of the 9-column item grid */
  gridOrigin: { x: number; y: number };
  searchRect: { x: number; y: number; w: number; h: number };
}

/**
 * AE2 1.21 terminal GUI style (assets/ae2/screens/terminals/base_terminal.json):
 * header 195x17 + N rows of 195x18 + bottom 195x99. Slot cells start at (7, 17).
 * The player inventory is drawn by the app's bottom dock, so the bottom slice is
 * cropped to a short blank strip + the panel's bottom edge (texture y 164..170).
 */
export function buildAe2TerminalLayout(rows = 6): Ae2TerminalLayout {
  const width = 195;
  const tex = 'ae2:textures/guis/terminal.png';
  const headerH = 17;
  const rowH = 18;
  const bottomGapH = 9;
  const bottomEdgeH = 6;
  const height = headerH + rows * rowH + bottomGapH + bottomEdgeH;
  const regions: VanillaGuiRegion[] = [
    { x: 0, y: 0, w: width, h: headerH, texture: tex, srcX: 0, srcY: 0 },
  ];
  if (rows >= 1) {
    regions.push({ x: 0, y: 17, w: width, h: rowH, texture: tex, srcX: 0, srcY: 17 });
  }
  for (let i = 1; i < rows - 1; i++) {
    regions.push({ x: 0, y: 17 + i * rowH, w: width, h: rowH, texture: tex, srcX: 0, srcY: 35 });
  }
  if (rows >= 2) {
    regions.push({
      x: 0,
      y: 17 + (rows - 1) * rowH,
      w: width,
      h: rowH,
      texture: tex,
      srcX: 0,
      srcY: 53,
    });
  }
  const bottomY = 17 + rows * rowH;
  regions.push({ x: 0, y: bottomY, w: width, h: bottomGapH, texture: tex, srcX: 0, srcY: 71 });
  regions.push({
    x: 0,
    y: bottomY + bottomGapH,
    w: 176,
    h: bottomEdgeH,
    texture: tex,
    srcX: 0,
    srcY: 164,
  });

  return {
    width,
    height,
    rows,
    regions,
    gridOrigin: { x: 7, y: 17 },
    searchRect: { x: 80, y: 4, w: 89, h: 12 },
  };
}

/* ============================== FluxNetworks ============================== */

export const FLUX_PANEL = {
  width: 172,
  height: 172,
  background: 'fluxnetworks:textures/gui/gui_background.png',
  frame: 'fluxnetworks:textures/gui/gui_frame.png',
  icon: 'fluxnetworks:textures/gui/gui_icon.png',
  tabY: -16,
  tabX: (i: number) => 12 + 18 * i,
  createTabX: 148,
  networkBar: { x: 20, y: 8, w: 135, h: 12 },
  fields: { x: 16, y: 28, w: 144, h: 12, gap: 17 },
  switches: { x: 140, y: 120, w: 16, h: 8, gap: 12 },
  list: { x: 15, y: 36, w: 146, h: 12, pitch: 13, perPage: 9 },
} as const;

/* ============================== Mekanism ============================== */

export interface MekSlotPos {
  /** Slot-cell top-left (item pos - 1) */
  x: number;
  y: number;
}

export interface MekBarSpec {
  x: number;
  y: number;
  w: number;
  h: number;
  dir?: 'right' | 'left' | 'up' | 'down';
  texture?: string;
  /** Source region inside the fill texture */
  textureSrc?: { x: number; y: number; w: number; h: number };
  textureBg?: string;
  textureBgSrc?: { x: number; y: number; w: number; h: number };
  textureBgSlice?: number;
  color?: string;
  /** Inset of the fill rect inside the element rect (bar/gauge frame) */
  fillInset?: number;
  kind?: 'energy' | 'progress' | 'fluid' | 'chemical' | 'burn';
  tankIndex?: number;
}

export interface MekOrderedSlot {
  role: string;
  pos: MekSlotPos;
  /** Slot roles from the bridge that map to this position */
  accept?: string[];
}

export interface MekMachineSpec {
  width: number;
  height: number;
  /** Legacy player-inv origin; only `y` is used to bound leftover slots inside the machine area */
  inv: InvOrigin;
  invLabelY: number;
  /** Positions per slot role, in order */
  slots: Record<string, MekSlotPos[]>;
  /** Positions in bridge `getInventorySlots` order (authoritative when roles are missing/wrong) */
  ordered?: MekOrderedSlot[];
  gaugeKind?: 'energy' | 'fluid';
  progress?: MekBarSpec;
  powerBar?: MekBarSpec;
  chemBar?: MekBarSpec;
  fluidBar?: MekBarSpec;
  gauge?: MekBarSpec;
  extraBars?: MekBarSpec[];
  buttons?: VanillaGuiButton[];
}

const MEK_INV_DEFAULT: InvOrigin = { x: 7, y: 83, hotbarY: 141 };
const MEK_SLOT_TEXTURE = 'mekanism:gui/slot/normal.png';

const MEK_SLOT_FRAMES: Record<string, string> = {
  input: 'mekanism:gui/slot/input.png',
  input_2: 'mekanism:gui/slot/input_2.png',
  output: 'mekanism:gui/slot/output.png',
  output_2: 'mekanism:gui/slot/output_2.png',
  energy: 'mekanism:gui/slot/power.png',
  extra: 'mekanism:gui/slot/extra.png',
  fuel: 'mekanism:gui/slot/input.png',
};

/** Slot frame texture for a Mekanism slot role (docs/gui-layouts.md 1.1) */
export function mekSlotFrameTexture(role: string): string {
  return MEK_SLOT_FRAMES[role] ?? MEK_SLOT_TEXTURE;
}

const MEK_POWER_BAR = (x: number, y: number, h = 52): MekBarSpec => ({
  x,
  y,
  w: 6,
  h: h + 2,
  dir: 'up',
  fillInset: 1,
  texture: 'mekanism:gui/bar/vertical_power.png',
  textureBg: 'mekanism:gui/bar/base.png',
  textureBgSlice: 2,
  kind: 'energy',
});

const MEK_PROGRESS_BAR = (x: number, y: number): MekBarSpec => ({
  x,
  y,
  w: 25,
  h: 9,
  dir: 'right',
  texture: 'mekanism:gui/progress/bar.png',
  textureSrc: { x: 0, y: 9, w: 25, h: 9 },
  textureBg: 'mekanism:gui/progress/bar.png',
  textureBgSrc: { x: 0, y: 0, w: 25, h: 9 },
  kind: 'progress',
});

const MEK_PROGRESS_RIGHT = (x: number, y: number): MekBarSpec => ({
  x,
  y,
  w: 32,
  h: 8,
  dir: 'right',
  texture: 'mekanism:gui/progress/right.png',
  textureSrc: { x: 0, y: 8, w: 32, h: 8 },
  textureBg: 'mekanism:gui/progress/right.png',
  textureBgSrc: { x: 0, y: 0, w: 32, h: 8 },
  kind: 'progress',
});

const MEK_PROGRESS_DOWN = (x: number, y: number): MekBarSpec => ({
  x,
  y,
  w: 8,
  h: 20,
  dir: 'down',
  texture: 'mekanism:gui/progress/down.png',
  textureSrc: { x: 8, y: 0, w: 8, h: 20 },
  textureBg: 'mekanism:gui/progress/down.png',
  textureBgSrc: { x: 0, y: 0, w: 8, h: 20 },
  kind: 'progress',
});

const MEK_CHEM_BAR = (x: number, y: number, w: number, h: number, dir: 'up' | 'right'): MekBarSpec => ({
  x,
  y,
  w,
  h,
  dir,
  fillInset: 1,
  color: '#a77bff',
  textureBg: 'mekanism:gui/bar/base.png',
  textureBgSlice: 2,
  kind: 'chemical',
});

const MEK_GAUGE = (
  x: number,
  y: number,
  w: number,
  h: number,
  kind: 'energy' | 'fluid',
): MekBarSpec => ({
  x,
  y,
  w,
  h,
  dir: 'up',
  fillInset: 1,
  color: kind === 'fluid' ? '#3ea8ff' : '#53f2a8',
  textureBg: 'mekanism:gui/gauge/normal.png',
  textureBgSlice: 2,
  kind,
  ...(kind === 'fluid' ? { tankIndex: 0 } : {}),
});

interface Ae2MachineSpec {
  width: number;
  height: number;
  texture: string;
  regions: VanillaGuiRegion[];
  positions: MekSlotPos[];
}

const AE2_DRIVE_TEX = 'ae2:textures/guis/drive.png';
const AE2_ME_CHEST_TEX = 'ae2:textures/guis/me_chest.png';

/** AE2 simple container GUIs (baked slot art in texture, player inventory cropped away) */
const AE2_MACHINE_SPECS: Record<string, Ae2MachineSpec> = {
  drive: {
    width: 176,
    height: 116,
    texture: AE2_DRIVE_TEX,
    regions: [
      { x: 0, y: 0, w: 176, h: 110, texture: AE2_DRIVE_TEX, srcX: 0, srcY: 0 },
      { x: 0, y: 110, w: 176, h: 6, texture: AE2_DRIVE_TEX, srcX: 0, srcY: 195 },
    ],
    positions: (() => {
      const out: MekSlotPos[] = [];
      for (let row = 0; row < 5; row++) {
        for (let col = 0; col < 2; col++) out.push({ x: 70 + col * 18, y: 13 + row * 18 });
      }
      return out;
    })(),
  },
  chest: {
    width: 176,
    height: 79,
    texture: AE2_ME_CHEST_TEX,
    regions: [
      { x: 0, y: 0, w: 176, h: 74, texture: AE2_ME_CHEST_TEX, srcX: 0, srcY: 0 },
      { x: 0, y: 74, w: 176, h: 5, texture: AE2_ME_CHEST_TEX, srcX: 0, srcY: 163 },
    ],
    positions: [{ x: 79, y: 36 }],
  },
};
AE2_MACHINE_SPECS.me_chest = AE2_MACHINE_SPECS.chest;

const MEK_ELECTRIC: MekMachineSpec = {
  width: 176,
  height: 80,
  inv: MEK_INV_DEFAULT,
  invLabelY: 72,
  slots: { input: [{ x: 63, y: 16 }], output: [{ x: 115, y: 34 }], energy: [{ x: 63, y: 52 }] },
  ordered: [
    { role: 'input', pos: { x: 63, y: 16 } },
    { role: 'output', pos: { x: 115, y: 34 } },
    { role: 'energy', pos: { x: 63, y: 52 } },
  ],
  progress: MEK_PROGRESS_BAR(86, 38),
  powerBar: MEK_POWER_BAR(164, 16),
};

const MEK_ADVANCED_ELECTRIC: MekMachineSpec = {
  width: 176,
  height: 80,
  inv: MEK_INV_DEFAULT,
  invLabelY: 72,
  slots: {
    input: [{ x: 63, y: 16 }],
    extra: [{ x: 63, y: 52 }],
    output: [{ x: 115, y: 34 }],
    energy: [{ x: 38, y: 34 }],
  },
  ordered: [
    { role: 'input', pos: { x: 63, y: 16 } },
    { role: 'extra', pos: { x: 63, y: 52 }, accept: ['extra', 'input'] },
    { role: 'output', pos: { x: 115, y: 34 } },
    { role: 'energy', pos: { x: 38, y: 34 } },
  ],
  progress: MEK_PROGRESS_BAR(86, 38),
  powerBar: MEK_POWER_BAR(164, 16),
  chemBar: MEK_CHEM_BAR(68, 36, 8, 14, 'up'),
};

const MEK_METALLURGIC_INFUSER: MekMachineSpec = {
  width: 176,
  height: 80,
  inv: MEK_INV_DEFAULT,
  invLabelY: 72,
  slots: {
    extra: [{ x: 16, y: 34 }],
    input: [{ x: 50, y: 42 }],
    output: [{ x: 108, y: 42 }],
    energy: [{ x: 142, y: 34 }],
  },
  ordered: [
    { role: 'extra', pos: { x: 16, y: 34 }, accept: ['extra', 'input'] },
    { role: 'input', pos: { x: 50, y: 42 } },
    { role: 'output', pos: { x: 108, y: 42 } },
    { role: 'energy', pos: { x: 142, y: 34 } },
  ],
  progress: MEK_PROGRESS_RIGHT(72, 47),
  powerBar: MEK_POWER_BAR(164, 15),
  chemBar: MEK_CHEM_BAR(7, 15, 6, 54, 'up'),
  buttons: [{ id: 'dump_chemical', x: 16, y: 59, w: 21, h: 10, texture: 'mekanism:gui/dump.png', title: '清空化学品槽' }],
};

const MEK_COMBINER: MekMachineSpec = {
  width: 176,
  height: 80,
  inv: MEK_INV_DEFAULT,
  invLabelY: 72,
  slots: {
    input: [{ x: 63, y: 16 }, { x: 63, y: 52 }],
    output: [{ x: 115, y: 34 }],
    energy: [{ x: 38, y: 34 }],
  },
  ordered: [
    { role: 'input', pos: { x: 63, y: 16 } },
    { role: 'input', pos: { x: 63, y: 52 } },
    { role: 'output', pos: { x: 115, y: 34 } },
    { role: 'energy', pos: { x: 38, y: 34 } },
  ],
  progress: MEK_PROGRESS_BAR(86, 38),
  powerBar: MEK_POWER_BAR(164, 15),
};

const MEK_PRECISION_SAWMILL: MekMachineSpec = {
  width: 176,
  height: 80,
  inv: MEK_INV_DEFAULT,
  invLabelY: 72,
  slots: {
    input: [{ x: 55, y: 16 }],
    output: [{ x: 115, y: 34 }, { x: 131, y: 34 }],
    energy: [{ x: 55, y: 52 }],
  },
  ordered: [
    { role: 'input', pos: { x: 55, y: 16 } },
    { role: 'output', pos: { x: 115, y: 34 } },
    { role: 'output', pos: { x: 131, y: 34 } },
    { role: 'energy', pos: { x: 55, y: 52 } },
  ],
  progress: MEK_PROGRESS_BAR(78, 38),
  powerBar: MEK_POWER_BAR(164, 15),
};

const MEK_ENERGY_CUBE: MekMachineSpec = {
  width: 176,
  height: 80,
  inv: MEK_INV_DEFAULT,
  invLabelY: 72,
  slots: { energy: [{ x: 16, y: 34 }, { x: 142, y: 34 }] },
  ordered: [
    { role: 'energy', pos: { x: 16, y: 34 } },
    { role: 'energy', pos: { x: 142, y: 34 } },
  ],
  gauge: MEK_GAUGE(55, 18, 66, 50, 'energy'),
  gaugeKind: 'energy',
};

const MEK_FLUID_TANK: MekMachineSpec = {
  width: 176,
  height: 80,
  inv: MEK_INV_DEFAULT,
  invLabelY: 72,
  slots: { input: [{ x: 145, y: 18 }], output: [{ x: 145, y: 50 }] },
  ordered: [
    { role: 'input', pos: { x: 145, y: 18 }, accept: ['input', 'extra', 'fluid', 'storage'] },
    { role: 'output', pos: { x: 145, y: 50 } },
  ],
  gauge: MEK_GAUGE(48, 18, 66, 50, 'fluid'),
  gaugeKind: 'fluid',
};

interface FactoryTierSpec {
  processes: number;
  baseX: number;
  mult: number;
  width: number;
  invX: number;
}

const FACTORY_TIERS: Record<string, FactoryTierSpec> = {
  basic: { processes: 3, baseX: 55, mult: 38, width: 176, invX: 7 },
  advanced: { processes: 5, baseX: 35, mult: 26, width: 176, invX: 7 },
  elite: { processes: 7, baseX: 29, mult: 19, width: 176, invX: 7 },
  ultimate: { processes: 9, baseX: 27, mult: 19, width: 210, invX: 25 },
};

function buildFactorySpec(tierName: string, factoryType: string): MekMachineSpec {
  const tier = FACTORY_TIERS[tierName] ?? FACTORY_TIERS.basic;
  const isChemical = factoryType === 'injecting' || factoryType === 'compressing' || factoryType === 'purifying' || factoryType === 'infusing';
  const isSawing = factoryType === 'sawing';
  const height = isSawing ? 104 : isChemical ? 91 : 84;
  const invYItem = isSawing ? 105 : isChemical ? 95 : 85;
  const inputs: MekSlotPos[] = [];
  const outputs: MekSlotPos[] = [];
  const ordered: MekOrderedSlot[] = [];
  const extraBars: MekBarSpec[] = [];
  for (let i = 0; i < tier.processes; i++) {
    const xPos = tier.baseX + i * tier.mult;
    inputs.push({ x: xPos - 1, y: 12 });
    ordered.push({ role: 'input', pos: { x: xPos - 1, y: 12 } });
    ordered.push({ role: 'output', pos: { x: xPos - 1, y: 56 } });
    outputs.push({ x: xPos - 1, y: 56 });
    if (isSawing) {
      ordered.push({ role: 'output', pos: { x: xPos - 1, y: 76 } });
      outputs.push({ x: xPos - 1, y: 76 });
    }
    extraBars.push(MEK_PROGRESS_DOWN(xPos + 4, 33));
  }
  ordered.push({ role: 'energy', pos: { x: 6, y: 12 } });
  const slots: Record<string, MekSlotPos[]> = {
    input: inputs,
    output: outputs,
    energy: [{ x: 6, y: 12 }],
  };
  if (isChemical) {
    ordered.push({ role: 'extra', pos: { x: 6, y: 56 }, accept: ['extra', 'input'] });
    slots.extra = [{ x: 6, y: 56 }];
  }
  return {
    width: tier.width,
    height,
    inv: { x: tier.invX, y: invYItem - 1, hotbarY: invYItem + 57 },
    invLabelY: invYItem - 10,
    slots,
    ordered,
    powerBar: MEK_POWER_BAR(tier.width - 13, 15, isSawing ? 73 : 52),
    chemBar: isChemical
      ? MEK_CHEM_BAR(6, 75, tier.width === 210 ? 174 : 140, 6, 'right')
      : undefined,
    extraBars,
    buttons: isChemical
      ? [{
          id: 'dump_chemical',
          x: tier.width === 210 ? 182 : 148,
          y: 76,
          w: 21,
          h: 10,
          texture: 'mekanism:gui/dump.png',
          title: '清空化学品槽',
        }]
      : undefined,
  };
}

export function resolveMekanismSpec(blockId: string): MekMachineSpec | null {
  const id = blockId.includes(':') ? blockId.slice(blockId.indexOf(':') + 1) : blockId;
  const factoryMatch = /^(basic|advanced|elite|ultimate)_(.+)_factory$/.exec(id);
  if (factoryMatch) return buildFactorySpec(factoryMatch[1], factoryMatch[2]);
  if (id === 'enrichment_chamber' || id === 'crusher' || id === 'energized_smelter') return MEK_ELECTRIC;
  if (
    id === 'chemical_injection_chamber' ||
    id === 'osmium_compressor' ||
    id === 'purification_chamber'
  ) {
    return MEK_ADVANCED_ELECTRIC;
  }
  if (id === 'metallurgic_infuser') return MEK_METALLURGIC_INFUSER;
  if (id === 'combiner') return MEK_COMBINER;
  if (id === 'precision_sawmill') return MEK_PRECISION_SAWMILL;
  if (id.endsWith('_energy_cube')) return MEK_ENERGY_CUBE;
  if (id.endsWith('_fluid_tank')) return MEK_FLUID_TANK;
  return null;
}

export interface MekanismLayoutResult {
  layout: VanillaGuiLayout;
  slotPositions: Map<number, { x: number; y: number }>;
  bars: VanillaGuiBar[];
  labels: VanillaGuiLabel[];
  /** Machine slot role per index, for slot-frame texture selection */
  slotRoles: Map<number, string>;
}

export { MEK_SLOT_TEXTURE };

function isLeftRole(role: MachineSlot['role']): boolean {
  return role === 'input' || role === 'fuel' || role === 'extra' || role === 'energy';
}

function genericMekLayout(machine: MachineMenuState): MekanismLayoutResult {
  const id = machine.blockId;
  const isMek =
    machine.uiStyle === 'mekanism' ||
    id.startsWith('mekanism:') ||
    id.startsWith('mekanismgenerators:');
  const isCreate =
    id.startsWith('create:') || id.startsWith('create_enchantment_industry:');
  const isOritech = id.startsWith('oritech:');
  const left: MachineSlot[] = [];
  const right: MachineSlot[] = [];
  const upgrades: MachineSlot[] = [];
  for (const s of machine.slots) {
    const role = s.role ?? 'storage';
    if (isLeftRole(role)) left.push(s);
    else if (role === 'output' || role === 'cell') right.push(s);
    else if (role === 'upgrade') upgrades.push(s);
    else left.push(s);
  }

  const leftRows = Math.max(1, Math.ceil(left.length / 2));
  const rightRows = Math.max(1, Math.ceil(right.length / 2));
  const rows = Math.max(leftRows, rightRows);
  const height = Math.max(70, 17 + rows * 18 + 10);

  const width = 176;
  const slotPositions = new Map<number, { x: number; y: number }>();
  const slotRoles = new Map<number, string>();

  left.forEach((s, i) => {
    const col = Math.floor(i / leftRows);
    const row = i % leftRows;
    slotPositions.set(s.index, { x: 26 + col * 18, y: 17 + row * 18 });
    slotRoles.set(s.index, s.role ?? 'storage');
  });
  right.forEach((s, i) => {
    const col = Math.floor(i / rightRows);
    const row = i % rightRows;
    slotPositions.set(s.index, { x: 116 + col * 18, y: 17 + row * 18 });
    slotRoles.set(s.index, s.role ?? 'storage');
  });
  upgrades.forEach((s, i) => {
    const row = Math.floor(i / 4);
    const col = i % 4;
    slotPositions.set(s.index, { x: 116 + col * 18, y: 17 + (rightRows + row) * 18 });
    slotRoles.set(s.index, 'upgrade');
  });

  const bars: VanillaGuiBar[] = [];
  const labels: VanillaGuiLabel[] = [];

  if (machine.energy && machine.energy.capacity > 0) {
    const pct = Math.min(100, Math.round((machine.energy.stored / machine.energy.capacity) * 100));
    bars.push({
      x: 165,
      y: 17,
      w: 4,
      h: 52,
      pct,
      direction: 'up',
      texture: 'mekanism:gui/bar/vertical_power.png',
      bg: 'rgba(0,0,0,0.55)',
      kind: 'energy',
    });
    labels.push({ x: 161, y: 18, text: `${pct}%`, color: '#4ade80', align: 'right', size: 0.8, shadow: true });
  }
  if (machine.progress && machine.progress.max > 0) {
    const pct = Math.min(100, Math.round((machine.progress.current / machine.progress.max) * 100));
    bars.push({
      x: 86,
      y: 38,
      w: 25,
      h: 9,
      pct,
      direction: 'right',
      color: 'rgba(226,232,240,0.88)',
      bg: 'rgba(0,0,0,0.45)',
      kind: 'progress',
    });
    labels.push({ x: 98, y: 50, text: `${pct}%`, align: 'center', color: '#e2e8f0', size: 0.8, shadow: true });
  }
  (machine.fluids ?? []).forEach((fl, i) => {
    const pct = fl.capacity > 0 ? Math.min(100, Math.round((fl.amount / fl.capacity) * 100)) : 0;
    bars.push({
      x: 8 + i * 8,
      y: 16,
      w: 6,
      h: 40,
      pct,
      direction: 'up',
      color: '#3ea8ff',
      bg: 'rgba(0,0,0,0.55)',
      kind: 'fluid',
      tankIndex: i,
    });
  });
  (machine.chemicals ?? []).forEach((ch, i) => {
    const pct = ch.capacity > 0 ? Math.min(100, Math.round((ch.amount / ch.capacity) * 100)) : 0;
    bars.push({
      x: 140 + i * 8,
      y: 17,
      w: 6,
      h: 40,
      pct,
      direction: 'up',
      color: ch.color || '#a77bff',
      bg: 'rgba(0,0,0,0.55)',
      kind: 'chemical',
    });
  });

  if (isCreate) {
    return {
      layout: {
        width,
        height,
        texture: null,
        bgVariant: 'none',
        windowTheme: 'frameless',
        slotTexture: null,
        titleColor: '#f8fafc',
        titleShadow: true,
        guiClassName: 'vg-theme-create',
        buttons: [],
      },
      slotPositions,
      bars,
      labels,
      slotRoles,
    };
  }

  if (isMek) {
    return {
      layout: {
        width,
        height,
        texture: 'mekanism:gui/inner_screen.png',
        textureSlice: 4,
        bgVariant: 'dark',
        windowTheme: 'dark',
        slotTexture: MEK_SLOT_TEXTURE,
        titleColor: '#e2e8f0',
        titleShadow: true,
        guiClassName: 'vg-theme-mek',
        buttons: [],
      },
      slotPositions,
      bars,
      labels,
      slotRoles,
    };
  }

  if (isOritech) {
    return {
      layout: {
        width,
        height,
        texture: 'oritech:textures/gui/bedrock_panel_dark.png',
        textureSlice: 4,
        bgVariant: 'dark',
        windowTheme: 'dark',
        slotTexture: null,
        titleColor: '#e2e8f0',
        titleShadow: true,
        guiClassName: 'vg-theme-dark',
        buttons: [],
      },
      slotPositions,
      bars,
      labels,
      slotRoles,
    };
  }

  return {
    layout: {
      width,
      height,
      texture: undefined,
      bgVariant: 'dark',
      windowTheme: 'dark',
      slotTexture: null,
      titleColor: '#e2e8f0',
      titleShadow: true,
      guiClassName: 'vg-theme-dark',
      buttons: [],
    },
    slotPositions,
    bars,
    labels,
    slotRoles,
  };
}

/**
 * Build a Mekanism machine layout. Uses exact per-machine layouts when the block
 * id is known (see docs/gui-layouts.md), otherwise a role-based generic layout.
 */
export function buildMekanismMachineLayout(machine: MachineMenuState): MekanismLayoutResult {
  const spec = resolveMekanismSpec(machine.blockId);
  if (!spec) return genericMekLayout(machine);

  const slotPositions = new Map<number, { x: number; y: number }>();
  const slotRoles = new Map<number, string>();
  const usedPos = new Set<string>();
  const pending: MachineSlot[] = [];
  const ordered = spec.ordered ?? [];

  const assign = (slot: MachineSlot, pos: MekSlotPos, role: string) => {
    slotPositions.set(slot.index, pos);
    slotRoles.set(slot.index, role);
    usedPos.add(`${pos.x},${pos.y}`);
  };

  // Pass 1: bridge slot order (authoritative) when the reported role fits the slot
  machine.slots.forEach((slot, i) => {
    const role = slot.role ?? 'storage';
    const o = ordered[i];
    if (!o) {
      pending.push(slot);
      return;
    }
    const accept = o.accept ?? [o.role];
    if (accept.includes(role) || role === 'storage') {
      assign(slot, o.pos, o.role);
    } else {
      pending.push(slot);
    }
  });

  // Pass 2: role-based mapping for any slot whose index did not line up
  const leftovers: MachineSlot[] = [];
  for (const slot of pending) {
    const role = slot.role ?? 'storage';
    const pos = (spec.slots[role] ?? []).find((p) => !usedPos.has(`${p.x},${p.y}`));
    if (pos) assign(slot, pos, role);
    else leftovers.push(slot);
  }

  // Pass 3: positional fallback, then free cells in the machine area
  const invTop = Math.min(spec.inv.y, spec.height - 4);
  let scanY = 16;
  let scanX = 7;
  for (const slot of leftovers) {
    const o = ordered[slot.index];
    if (o && !usedPos.has(`${o.pos.x},${o.pos.y}`)) {
      assign(slot, o.pos, o.role);
      continue;
    }
    while (usedPos.has(`${scanX},${scanY}`) || scanY + 18 > invTop) {
      scanX += 18;
      if (scanX > spec.width - 25) {
        scanX = 7;
        scanY += 18;
      }
      if (scanY + 18 > invTop) break;
    }
    assign(slot, { x: scanX, y: scanY }, slot.role ?? 'storage');
    scanX += 18;
  }

  const bars: VanillaGuiBar[] = [];
  const labels: VanillaGuiLabel[] = [];

  const pushBar = (b: MekBarSpec | undefined, pct: number, kind: VanillaGuiBar['kind'], tankIndex?: number) => {
    if (!b) return;
    bars.push({
      x: b.x,
      y: b.y,
      w: b.w,
      h: b.h,
      pct,
      direction: b.dir ?? 'right',
      ...(b.texture ? { texture: b.texture } : {}),
      ...(b.textureSrc ? { textureSrc: b.textureSrc } : {}),
      ...(b.textureBg ? { textureBg: b.textureBg } : {}),
      ...(b.textureBgSrc ? { textureBgSrc: b.textureBgSrc } : {}),
      ...(b.textureBgSlice ? { textureBgSlice: b.textureBgSlice } : {}),
      ...(b.color ? { color: b.color } : {}),
      ...(b.fillInset ? { fillInset: b.fillInset } : {}),
      ...(b.textureBg ? {} : { bg: 'rgba(0,0,0,0.45)' }),
      kind: b.kind ?? kind,
      ...(tankIndex !== undefined ? { tankIndex } : b.tankIndex !== undefined ? { tankIndex: b.tankIndex } : {}),
    });
  };

  if (machine.energy && machine.energy.capacity > 0) {
    const pct = Math.min(100, Math.round((machine.energy.stored / machine.energy.capacity) * 100));
    if (spec.gauge && spec.gaugeKind !== 'fluid') {
      pushBar(spec.gauge, pct, 'energy');
      labels.push({
        x: spec.gauge.x + spec.gauge.w + 2,
        y: spec.gauge.y + 2,
        text: `${pct}%`,
        color: '#4ade80',
        size: 0.8,
        shadow: true,
      });
    } else {
      pushBar(spec.powerBar, pct, 'energy');
      if (spec.powerBar) {
        labels.push({
          x: spec.powerBar.x - 2,
          y: spec.powerBar.y + 2,
          text: `${pct}%`,
          color: '#4ade80',
          align: 'right',
          size: 0.8,
          shadow: true,
        });
      }
    }
  }
  if (machine.progress && machine.progress.max > 0) {
    const pct = Math.min(100, Math.round((machine.progress.current / machine.progress.max) * 100));
    pushBar(spec.progress, pct, 'progress');
    for (const extra of spec.extraBars ?? []) pushBar(extra, pct, 'progress');
  }
  (machine.chemicals ?? []).forEach((ch, i) => {
    const pct = ch.capacity > 0 ? Math.min(100, Math.round((ch.amount / ch.capacity) * 100)) : 0;
    if (i === 0 && spec.chemBar) pushBar(spec.chemBar, pct, 'chemical');
    else {
      bars.push({
        x: 7,
        y: 16 + i * 8,
        w: 4,
        h: 40,
        pct,
        direction: 'up',
        color: ch.color || '#a77bff',
        bg: 'rgba(0,0,0,0.45)',
        kind: 'chemical',
      });
    }
  });
  (machine.fluids ?? []).forEach((fl, i) => {
    const pct = fl.capacity > 0 ? Math.min(100, Math.round((fl.amount / fl.capacity) * 100)) : 0;
    if (i === 0 && spec.gaugeKind === 'fluid' && spec.gauge) {
      pushBar(spec.gauge, pct, 'fluid', 0);
      labels.push({
        x: spec.gauge.x + spec.gauge.w + 2,
        y: spec.gauge.y + 2,
        text: `${pct}%`,
        color: '#38bdf8',
        size: 0.8,
        shadow: true,
      });
    } else if (i === 0 && spec.fluidBar) {
      pushBar(spec.fluidBar, pct, 'fluid', 0);
    } else {
      bars.push({
        x: 140 + i * 8,
        y: 17,
        w: 6,
        h: 40,
        pct,
        direction: 'up',
        color: '#3ea8ff',
        bg: 'rgba(0,0,0,0.45)',
        kind: 'fluid',
        tankIndex: i,
      });
    }
  });

  return {
    layout: {
      width: spec.width,
      height: spec.height,
      texture: 'mekanism:gui/inner_screen.png',
      textureSlice: 4,
      bgVariant: 'dark',
      windowTheme: 'dark',
      slotTexture: MEK_SLOT_TEXTURE,
      titleColor: '#e2e8f0',
      titleShadow: true,
      guiClassName: 'vg-theme-mek',
      buttons: spec.buttons ?? [],
    },
    slotPositions,
    bars,
    labels,
    slotRoles,
  };
}

/* ============================== Vanilla furnace ============================== */

const FURNACE_SPECS: Record<string, { texture: string; sprite: string }> = {
  'minecraft:furnace': { texture: 'minecraft:textures/gui/container/furnace.png', sprite: 'furnace' },
  'minecraft:blast_furnace': {
    texture: 'minecraft:textures/gui/container/blast_furnace.png',
    sprite: 'blast_furnace',
  },
  'minecraft:smoker': { texture: 'minecraft:textures/gui/container/smoker.png', sprite: 'smoker' },
};

const FURNACE_SLOT_POS: Record<string, MekSlotPos> = {
  input: { x: 55, y: 16 },
  fuel: { x: 55, y: 52 },
  output: { x: 115, y: 34 },
};
const FURNACE_SLOT_ORDER = ['input', 'fuel', 'output'] as const;

function buildFurnaceLayout(
  machine: MachineMenuState,
  spec: { texture: string; sprite: string },
): MekanismLayoutResult {
  const slotPositions = new Map<number, { x: number; y: number }>();
  const slotRoles = new Map<number, string>();
  const used = new Set<string>();
  const pending: MachineSlot[] = [];

  for (const slot of machine.slots) {
    const role = slot.role ?? 'storage';
    const pos = FURNACE_SLOT_POS[role];
    if (pos && !used.has(role)) {
      slotPositions.set(slot.index, pos);
      slotRoles.set(slot.index, role);
      used.add(role);
    } else {
      pending.push(slot);
    }
  }
  for (const slot of pending) {
    const role = FURNACE_SLOT_ORDER.find((r) => !used.has(r));
    if (!role) break;
    slotPositions.set(slot.index, FURNACE_SLOT_POS[role]);
    slotRoles.set(slot.index, role);
    used.add(role);
  }

  const bars: VanillaGuiBar[] = [];
  if (machine.progress && machine.progress.max > 0) {
    const pct = Math.min(100, Math.round((machine.progress.current / machine.progress.max) * 100));
    bars.push({
      x: 79,
      y: 35,
      w: 24,
      h: 16,
      pct,
      direction: 'right',
      texture: `minecraft:textures/gui/sprites/container/${spec.sprite}/burn_progress.png`,
      kind: 'progress',
    });
  }
  if (machine.burn && machine.burn.max > 0) {
    const pct = Math.min(100, Math.round((machine.burn.current / machine.burn.max) * 100));
    bars.push({
      x: 56,
      y: 36,
      w: 14,
      h: 14,
      pct,
      direction: 'up',
      texture: `minecraft:textures/gui/sprites/container/${spec.sprite}/lit_progress.png`,
      kind: 'burn',
    });
  }

  return {
    layout: {
      width: 176,
      height: 82,
      texture: spec.texture,
      regions: [
        { x: 0, y: 0, w: 176, h: 76, texture: spec.texture, srcX: 0, srcY: 0 },
        { x: 0, y: 76, w: 176, h: 6, texture: spec.texture, srcX: 0, srcY: 160 },
      ],
      slotTexture: null,
      windowTheme: 'light',
      titleColor: '#404040',
      titleShadow: false,
    },
    slotPositions,
    bars,
    labels: [],
    slotRoles,
  };
}

function resolveIronFurnaceTexture(blockId: string): string {
  const bare = blockId.slice('ironfurnaces:'.length);
  if (bare.includes('unobtainium')) return 'ironfurnaces:textures/gui/furnace_unobtainium.png';
  if (bare.includes('vibranium')) return 'ironfurnaces:textures/gui/furnace_vibranium.png';
  if (bare.includes('allthemodium')) return 'ironfurnaces:textures/gui/furnace_allthemodium.png';
  if (bare.includes('netherite')) return 'ironfurnaces:textures/gui/furnace_netherite.png';
  return 'ironfurnaces:textures/gui/furnace.png';
}

function buildIronFurnaceLayout(machine: MachineMenuState): MekanismLayoutResult {
  const tex = resolveIronFurnaceTexture(machine.blockId);
  const slotPositions = new Map<number, { x: number; y: number }>();
  const slotRoles = new Map<number, string>();
  const used = new Set<string>();
  const pending: MachineSlot[] = [];
  for (const slot of machine.slots) {
    const role = slot.role ?? 'storage';
    const pos = FURNACE_SLOT_POS[role];
    if (pos && !used.has(role)) {
      slotPositions.set(slot.index, pos);
      slotRoles.set(slot.index, role);
      used.add(role);
    } else {
      pending.push(slot);
    }
  }
  for (const slot of pending) {
    const role = FURNACE_SLOT_ORDER.find((r) => !used.has(r));
    if (!role) break;
    slotPositions.set(slot.index, FURNACE_SLOT_POS[role]);
    slotRoles.set(slot.index, role);
    used.add(role);
  }
  const bars: VanillaGuiBar[] = [];
  if (machine.progress && machine.progress.max > 0) {
    bars.push({
      x: 79,
      y: 35,
      w: 24,
      h: 16,
      pct: Math.min(100, Math.round((machine.progress.current / machine.progress.max) * 100)),
      direction: 'right',
      texture: 'minecraft:textures/gui/sprites/container/furnace/burn_progress.png',
      kind: 'progress',
    });
  }
  if (machine.burn && machine.burn.max > 0) {
    bars.push({
      x: 56,
      y: 36,
      w: 14,
      h: 14,
      pct: Math.min(100, Math.round((machine.burn.current / machine.burn.max) * 100)),
      direction: 'up',
      texture: 'minecraft:textures/gui/sprites/container/furnace/lit_progress.png',
      kind: 'burn',
    });
  }
  return {
    layout: {
      width: 176,
      height: 82,
      texture: tex,
      regions: [
        { x: 0, y: 0, w: 176, h: 76, texture: tex, srcX: 0, srcY: 0 },
        { x: 0, y: 76, w: 176, h: 6, texture: tex, srcX: 0, srcY: 160 },
      ],
      slotTexture: null,
      windowTheme: 'light',
      titleColor: '#404040',
      titleShadow: false,
    },
    slotPositions,
    bars,
    labels: [],
    slotRoles,
  };
}

/**
 * Vanilla-render layout for any machine/container menu:
 *  - vanilla furnaces & Iron Furnaces use their cropped container textures
 *  - AE2 simple containers use their own baked-slot or background textures
 *  - Mekanism machines use exact per-machine specs with Mekanism's dark inner_screen background
 *  - Create machines use a frameless (no-backdrop) style
 *  - Oritech machines use bedrock_panel_dark
 *  - everything else falls back to a sleek dark panel
 */
export function buildMachineVanillaLayout(machine: MachineMenuState): MekanismLayoutResult {
  const furnace = FURNACE_SPECS[machine.blockId];
  if (furnace) return buildFurnaceLayout(machine, furnace);
  if (machine.blockId.startsWith('ironfurnaces:') && machine.slots.length <= 4) {
    return buildIronFurnaceLayout(machine);
  }
  const bare = machine.blockId.includes(':')
    ? machine.blockId.slice(machine.blockId.indexOf(':') + 1)
    : machine.blockId;
  if (
    machine.blockId.startsWith('ae2:') ||
    machine.blockId.startsWith('extendedae:') ||
    machine.blockId.startsWith('advanced_ae:') ||
    machine.blockId.startsWith('megacells:')
  ) {
    const spec = machine.blockId.startsWith('ae2:') ? AE2_MACHINE_SPECS[bare] : undefined;
    if (spec) {
      const slotPositions = new Map<number, { x: number; y: number }>();
      const slotRoles = new Map<number, string>();
      let i = 0;
      for (const slot of machine.slots) {
        const pos = spec.positions[i];
        if (!pos) break;
        slotPositions.set(slot.index, pos);
        slotRoles.set(slot.index, slot.role ?? 'storage');
        i++;
      }
      return {
        layout: {
          width: spec.width,
          height: spec.height,
          texture: spec.texture,
          regions: spec.regions,
          slotTexture: null,
          windowTheme: 'light',
          titleColor: '#404040',
          titleShadow: false,
        },
        slotPositions,
        bars: [],
        labels: [],
        slotRoles,
      };
    }
    const base = genericMekLayout(machine);
    return {
      ...base,
      layout: {
        ...base.layout,
        texture: 'ae2:textures/guis/background.png',
        textureSlice: 4,
        bgVariant: 'vanilla',
        windowTheme: 'light',
        titleColor: '#404040',
        titleShadow: false,
        guiClassName: undefined,
      },
    };
  }
  return buildMekanismMachineLayout(machine);
}

export function makeMachineSlots(
  machine: MachineMenuState,
  positions: Map<number, { x: number; y: number }>,
  handlers: {
    makeSlot: (slot: MachineSlot, pos: { x: number; y: number }) => VanillaGuiSlot;
  },
): VanillaGuiSlot[] {
  const out: VanillaGuiSlot[] = [];
  for (const slot of machine.slots) {
    const pos = positions.get(slot.index);
    if (!pos) continue;
    out.push(handlers.makeSlot(slot, pos));
  }
  return out;
}
