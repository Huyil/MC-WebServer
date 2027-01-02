export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type BlockFace = 'up' | 'down' | 'north' | 'south' | 'east' | 'west';

export type BlockShape =
  | 'cube'
  | 'cross'
  | 'slab_bottom'
  | 'slab_top'
  | 'stairs'
  | 'torch'
  | 'cable'
  | 'fluid'
  | 'pane'
  | 'custom';

export interface BlockStateInfo {
  /** Registry block id, e.g. minecraft:grass_block */
  id: string;
  /** Canonical blockstate properties, e.g. { facing: "north", waterlogged: "true" } */
  props?: Record<string, string>;
  waterlogged?: boolean;
  shape?: BlockShape;
  lightLevel?: number;
  /**
   * Block-local outline/selection boxes [minX, minY, minZ, maxX, maxY, maxZ] in 0..1 block units,
   * as reported by the server's real VoxelShape. Omitted for full cubes (treat as [0,0,0,1,1,1]);
   * an empty array means the block has no targetable shape. Pure fluids are skipped here and are
   * handled separately by fluid targeting.
   */
  boxes?: Array<[number, number, number, number, number, number]>;
}

export interface BlockEntitySummary {
  type: string;
  customName?: string;
  energy?: { stored: number; capacity: number; unit?: string };
  fluid?: { id: string; amount: number; capacity: number };
  items?: Array<{ id: string; count: number; slot?: number }>;
  progress?: { current: number; max: number };
  /** Item displayed on pedestal / display-stand style blocks */
  heldItem?: string;
  heldCount?: number;
  /** Create FilteringBehaviour filter item */
  filterItem?: string;
  filterCount?: number;
  extra?: Record<string, unknown>;
}

export interface WorldBounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface DroppedItem {
  entityId: number;
  itemId: string;
  count: number;
  x: number;
  y: number;
  z: number;
  age: number;
}

export interface WorldPickupParams {
  entityId?: number;
  all?: boolean;
  x?: number;
  y?: number;
  z?: number;
  radius?: number;
}

export interface WorldPickupResult {
  picked: Array<{ itemId: string; count: number }>;
  remaining: DroppedItem[];
  /** Set when the inventory had no (or only partial) room for the picked-up drops. */
  inventoryFull?: boolean;
  message?: string;
}

export interface MachineSlot {
  index: number;
  x: number;
  y: number;
  item: { id: string; count: number; pattern?: import('./player.ts').EncodedPatternInfo } | null;
  role?: 'input' | 'output' | 'fuel' | 'upgrade' | 'storage' | 'energy' | 'extra' | 'cell' | 'filter';
  /** True when a config/filter slot is locked (e.g. AE2 bus slot requiring a Capacity Card). */
  locked?: boolean;
  /** Optional per-slot capacity (e.g. Functional Storage drawer slot limit). */
  limit?: number;
}

export interface Ae2PartSetting {
  key: string;
  value: string;
  options: string[];
}

export interface Ae2PartGuiInfo {
  /** Exact part item id (e.g. ae2:export_bus, ae2:import_bus, ae2:storage_bus, ae2:interface, ae2:pattern_provider). */
  partItemId: string;
  /** Part category (export_bus, import_bus, storage_bus, interface, pattern_provider, generic). */
  partKind: string;
  side?: BlockFace;
  availableConfigSlots: number;
  totalConfigSlots: number;
  upgradeSlots: number;
  hasPriority?: boolean;
  /** True when config slots are ghost/filter slots (do not consume player items). */
  configIsFilter?: boolean;
  /** True when config filter slots accept a target amount (e.g. ME Interface stock count). */
  supportsConfigAmount?: boolean;
  settings?: Ae2PartSetting[];
}

export interface FunctionalDrawerSlotInfo {
  index: number;
  itemId: string;
  count: number;
  limit: number;
  fluid?: boolean;
}

export interface FunctionalDrawerState {
  drawerType: string;
  facing?: BlockFace;
  locked: boolean;
  voidUpgrade: boolean;
  creative: boolean;
  multiplier: number;
  slots: FunctionalDrawerSlotInfo[];
  storageUpgradeSlots: number;
  utilityUpgradeSlots: number;
}

export interface MachineUpgradeInfo {
  /** Upgrade item id, e.g. "mekanism:upgrade_speed" */
  id: string;
  /** Installed count */
  count: number;
  /** Maximum installable count for this upgrade type */
  max: number;
  /** Whether the machine supports this upgrade type */
  supported: boolean;
}

export type MekRelativeSide = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';

export interface MekSideConfigTransmission {
  type: 'item' | 'energy' | 'fluid' | 'chemical' | 'heat' | string;
  sides: Record<MekRelativeSide, string>;
  enabledSides: MekRelativeSide[];
  supportedModes: string[];
  canEject: boolean;
  ejecting: boolean;
}

export interface MekConfigState {
  facing?: BlockFace;
  transmissions: MekSideConfigTransmission[];
  strictInput?: boolean;
  outputColor?: string | null;
}

export interface MekFactoryState {
  tier: string;
  factoryType: string;
  sorting: boolean;
  processProgress?: number[];
}

export interface MekRedstoneState {
  mode: string;
  supportedModes: string[];
  powered?: boolean;
}

export interface MekMultiblockState {
  type: string;
  formed: boolean;
  width?: number;
  height?: number;
  length?: number;
  volume?: number;
  stats: Array<{ label: string; value: string; tone?: 'normal' | 'good' | 'warn' | 'danger' }>;
  controls?: Array<{ id: string; label: string; active?: boolean; tone?: 'normal' | 'good' | 'warn' | 'danger'; value?: string }>;
}

export interface MachineMenuState {
  pos: Vec3;
  blockId: string;
  title: string;
  face?: BlockFace;
  uiStyle?: 'generic' | 'mekanism';
  energy?: { stored: number; capacity: number; unit?: string };
  fluids?: Array<{ id: string; amount: number; capacity: number }>;
  chemicals?: Array<{ id: string; name: string; amount: number; capacity: number; color?: string; index?: number }>;
  progress?: { current: number; max: number };
  burn?: { current: number; max: number };
  slots: MachineSlot[];
  /** Mekanism machine upgrade counts per upgrade type (installed via menu.transfer with upgrade item ids) */
  upgrades?: MachineUpgradeInfo[];
  /** Server-advertised machine actions (e.g. dump_chemical for Mekanism IHasDumpButton machines). */
  actions?: Array<{ id: string; label?: string; tankIndex?: number }>;
  /** Mekanism side configuration and auto-eject state */
  mekConfig?: MekConfigState;
  /** Mekanism factory sorting and per-column progress state */
  mekFactory?: MekFactoryState;
  /** Mekanism redstone control state */
  mekRedstone?: MekRedstoneState;
  /** Mekanism multiblock structure state, stats, and controls */
  mekMultiblock?: MekMultiblockState;
  /** AE2 cable-bus part / ME Interface / Pattern Provider metadata */
  ae2Part?: Ae2PartGuiInfo;
  /** Functional Storage drawer metadata (slot counts, capacities, lock/void/upgrades) */
  drawer?: FunctionalDrawerState;
  /** True when slots were read from the server's real AbstractContainerMenu */
  menuBacked?: boolean;
}

export interface WorldSnapshot {
  dimension: string;
  origin: Vec3;
  size: [number, number, number];
  spawn: Vec3;
  bounds: WorldBounds;
  /** Palette index 0 is always minecraft:air */
  palette: BlockStateInfo[];
  /** Flat array of palette indices: index = x + sizeX * (z + sizeZ * y) */
  blocks: number[];
  /** Sparse map keyed by "x,y,z" (world coordinates) */
  blockEntities: Record<string, BlockEntitySummary>;
  /** Real dropped ItemEntities currently inside island bounds */
  droppedItems: DroppedItem[];
  revision: number;
}

export interface BlockChange {
  x: number;
  y: number;
  z: number;
  state: BlockStateInfo;
  blockEntity?: BlockEntitySummary | null;
}

export interface WorldDelta {
  dimension: string;
  revision: number;
  changes: BlockChange[];
}

export interface WorldPlaceParams {
  x: number;
  y: number;
  z: number;
  face?: BlockFace;
  facing?: BlockFace;
  itemId?: string;
  hotbarSlot?: number;
}

export interface WorldBreakParams {
  x: number;
  y: number;
  z: number;
  face?: BlockFace;
  ultimine?: boolean;
}

export interface WorldUseParams {
  x: number;
  y: number;
  z: number;
  face?: BlockFace;
  shift?: boolean;
}

export interface WorldUseResult {
  action: 'none' | 'open_crafting' | 'bind_ae2_network' | 'open_ae2' | 'open_ae2_pattern_access' | 'open_menu' | 'open_container' | 'open_flux' | 'interacted';
  message?: string;
  hasCraftingGrid?: boolean;
  initialMode?: 'craft' | 'crafting_pattern' | 'processing_pattern';
  blockEntity?: BlockEntitySummary;
  menu?: MachineMenuState;
  flux?: import('./flux.ts').FluxDeviceState;
}

export interface UltiminePreviewResult {
  available: boolean;
  shape: string;
  positions: Vec3[];
}

export interface FtbChunkCell {
  cx: number;
  cz: number;
  loaded: boolean;
  onDisk?: boolean;
  /** Base64-encoded 16x16 RGB pixels (768 bytes) with height relief shading */
  terrainB64?: string;
  colors?: string[];
  avgColor?: string;
  claimed?: boolean;
  forceLoaded?: boolean;
  ownerName?: string;
  ownerColor?: number;
  isOwnTeam?: boolean;
}

export interface FtbChunksMapResult {
  available: boolean;
  loggedIn: boolean;
  dimension: string;
  centerChunkX: number;
  centerChunkZ: number;
  radiusChunks: number;
  playerX: number;
  playerZ: number;
  teamId?: string;
  teamName?: string;
  teamColor?: string;
  teamType?: 'player' | 'party' | 'server';
  claimedCount: number;
  maxClaimChunks: number;
  forceLoadedCount: number;
  maxForceLoadChunks: number;
  chunks: FtbChunkCell[];
}

export interface FtbTeamMember {
  uuid: string;
  name: string;
  rank: 'owner' | 'officer' | 'member' | 'ally' | 'invited';
  online: boolean;
}

export interface FtbTeamChunkSettings {
  allowAllFakePlayers: boolean;
  allowExplosions: boolean;
  allowMobGriefing: boolean;
  allowPvp: boolean;
}

export interface FtbTeamDetail {
  id: string;
  shortName: string;
  type: 'player' | 'party' | 'server';
  displayName: string;
  description: string;
  color: string;
  freeToJoin: boolean;
  ownerUuid: string | null;
  ownerName: string;
  myRank: string;
  isOwner: boolean;
  isOfficer: boolean;
  members: FtbTeamMember[];
  allies: Array<{ uuid: string; name: string }>;
  invited: Array<{ uuid: string; name: string }>;
  chunkSettings: FtbTeamChunkSettings;
  claimedCount: number;
  maxClaimChunks: number;
  forceLoadedCount: number;
  maxForceLoadChunks: number;
}

export interface FtbTeamSummary {
  id: string;
  shortName: string;
  displayName: string;
  color: string;
  type: 'player' | 'party' | 'server';
  memberCount: number;
  freeToJoin: boolean;
  invitedSelf: boolean;
}

export interface FtbTeamsStateResult {
  available: boolean;
  loggedIn: boolean;
  playerUuid?: string;
  playerName?: string;
  team: FtbTeamDetail | null;
  allTeams: FtbTeamSummary[];
  knownPlayers: Array<{ uuid: string; name: string; online: boolean }>;
}

export interface WorldMobEntity {
  entityId: number;
  type: string;
  name: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  headYaw: number;
  pitch: number;
  width: number;
  height: number;
  hp: number;
  maxHp: number;
  baby?: boolean;
  hostile?: boolean;
  hurtTime?: number;
  color?: number;
  /** Sheep wool state: true = sheared (skin only), false/undefined = woolly (base + dyed fur layer). */
  sheared?: boolean;
}

export interface OnlinePlayerAvatar {
  uuid: string;
  name: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  bodyYaw?: number;
  headYaw?: number;
  pitch: number;
  dimension: string;
  skinUrl?: string | null;
  /** Bridge-fetched PNG as a data URL (avoids cross-origin WebGL texture taint on static sites). */
  skinData?: string | null;
  slim?: boolean;
  heldItem?: string | null;
  offhandItem?: string | null;
  armor?: {
    head?: string | null;
    chest?: string | null;
    legs?: string | null;
    feet?: string | null;
  };
  sneaking?: boolean;
  sprinting?: boolean;
  elytraFlying?: boolean;
  swinging?: boolean;
}

export interface CameraSyncParams {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  dimension?: string;
}

export interface JadeInspectResult {
  pos: Vec3;
  state: BlockStateInfo;
  name: string;
  nameZh?: string;
  modId: string;
  modName: string;
  harvestTool?: string;
  hardness?: number;
  destroyProgressPerTick?: number;
  destroyTicks?: number;
  canHarvest?: boolean;
  blockEntity?: BlockEntitySummary;
}
