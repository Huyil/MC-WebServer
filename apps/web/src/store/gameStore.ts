import { create } from 'zustand';
import type {
  AeCraftPlan,
  AeNetworkStatus,
  AePatternProviderEntry,
  AePatternProvidersResponse,
  AePriorityGetResult,
  AePriorityPos,
  AePrioritySetResult,
  AuthInfoResult,
  AuthLoginResult,
  BlockEntitySummary,
  BlockFace,
  ChatMessage,
  CraftPreviewResult,
  DroppedItem,
  FluxDeviceState,
  FtbChunksMapResult,
  FtbTeamsStateResult,
  InteractionMode,
  ItemDef,
  JadeInspectResult,
  MachineMenuState,
  OnlinePlayerAvatar,
  PlayerState,
  PlayerTeleportEvent,
  PresetServerConfig,
  QuestBookData,
  QuestCollectAllRewardsResult,
  QuestEmergencyItemsResult,
  RecipeCatalog,
  RecipeEntry,
  SavedAccountSummary,
  ServerHandshake,
  UltiminePreviewResult,
  Vec3,
  WorldDelta,
  WorldMobEntity,
  WorldPickupResult,
  WorldSnapshot,
  WorldUseResult,
} from '@wmp/protocol';
import { DEFAULT_DIRECT_SERVER, gatewayClient } from '../lib/ws-client';
import { getOrCreateGuestIdentity } from '../lib/guest';
import { appPath } from '../lib/base-url';
import {
  getActiveDirectAccount,
  getDirectAccountByUuid,
  getDirectAccountSummaries,
  removeDirectAccount,
  setActiveDirectAccount,
  upsertDirectAccount,
} from '../lib/direct-auth';
import { clientAssets } from '../lib/assets';
import { getLocalizedNameFromMap } from '../lib/i18n';
import {
  createFilterRpc,
  heldItemIdOf,
  isListFilterId,
  type CreateFilterBlockState,
  type CreateFilterItemState,
  type CreateFilterModalState,
} from '../lib/createFilter';
import { soundManager } from '../lib/sounds';
import { getBlockIdAt, recordMiningInfo } from '../lib/miningPrediction';
import { isMobileBrowser } from '../lib/mobile-input';
import { canEditWorld, canEditWorldAt, worldEditDeniedMessage } from '../lib/guest-build';
import {
  applyOptimisticEdits,
  predictOptimisticPlacement,
  revertOptimisticEdits,
  type AppliedOptimisticEdit,
} from '../lib/worldPrediction';

export interface PlaceBlockOptimisticOptions {
  /** Optimistic edit already applied by smartRightClick while `world.use` was in flight. */
  preApplied?: AppliedOptimisticEdit[] | null;
}

export type MapLayoutMode = 'top-right' | 'bottom-right' | 'floating' | 'fullscreen';

/** 'vanilla' = 原版渲染（MC 纹理/像素风 GUI），'real' = 框架 UI（Web 自绘交互面板） */
export type UiRenderMode = 'vanilla' | 'real';

export const VANILLA_GUI_SCALE_MIN = 1;
export const VANILLA_GUI_SCALE_MAX = 6;
export const VANILLA_GUI_SCALE_DEFAULT = 2;

export interface CraftingSlotItem {
  itemId: string;
  ghost?: boolean;
}

export interface ToastItem {
  id: number;
  level: 'info' | 'success' | 'error';
  message: string;
}

export interface ClientLogEntry {
  id: number;
  ts: number;
  level: 'error' | 'warn' | 'info';
  source: string;
  message: string;
  detail?: string;
}

export type KeyAction =
  | 'hotbar1' | 'hotbar2' | 'hotbar3' | 'hotbar4' | 'hotbar5'
  | 'hotbar6' | 'hotbar7' | 'hotbar8' | 'hotbar9'
  | 'toggleWorkbench' | 'toggleJei' | 'toggleAe2' | 'toggleQuests'
  | 'pickupDrop' | 'jeiRecipe' | 'jeiUses' | 'jeiBookmark'
  | 'toggleGhost' | 'toggleCreative' | 'toggleUltimine' | 'pickBlock'
  | 'openChat' | 'openCommand'
  | 'panForward' | 'panBackward' | 'panLeft' | 'panRight';

export type MouseAction =
  | 'mousePan'
  | 'mouseVerticalPan'
  | 'mouseRotate'
  | 'mousePick'
  | 'mouseBreak'
  | 'mouseUseOrPlace'
  | 'mouseFacingDrag';

export interface MouseBinding {
  button: 0 | 1 | 2;
  shift?: boolean;
  alt?: boolean;
  ctrl?: boolean;
}

export const DEFAULT_MOUSE_BINDINGS: Record<MouseAction, MouseBinding> = {
  mousePan: { button: 1 },
  mouseVerticalPan: { button: 1, ctrl: true },
  mouseRotate: { button: 1, alt: true },
  mousePick: { button: 1 },
  mouseBreak: { button: 0 },
  mouseUseOrPlace: { button: 2 },
  mouseFacingDrag: { button: 2, shift: true },
};

export const MOUSE_BIND_META: Record<MouseAction, { label: string; hint?: string }> = {
  mousePan: { label: '平移视角（按住拖拽）' },
  mouseVerticalPan: { label: '上下移动 Y 轴（按住拖拽）' },
  mouseRotate: { label: '旋转视角（按住拖拽）' },
  mousePick: { label: '吸取方块（单击）', hint: '不拖拽时触发' },
  mouseBreak: { label: '挖掘 / 破坏方块' },
  mouseUseOrPlace: { label: '使用 / 放置方块' },
  mouseFacingDrag: { label: '拖拽选朝向放置', hint: '跳过方块右键使用' },
};

export function matchesMouseBinding(
  e: { button: number; shiftKey: boolean; altKey: boolean; ctrlKey: boolean },
  b: MouseBinding,
): boolean {
  return (
    e.button === b.button &&
    Boolean(e.shiftKey) === Boolean(b.shift) &&
    Boolean(e.altKey) === Boolean(b.alt) &&
    Boolean(e.ctrlKey) === Boolean(b.ctrl)
  );
}

export function formatMouseBinding(b: MouseBinding): string {
  const mods: string[] = [];
  if (b.ctrl) mods.push('Ctrl');
  if (b.alt) mods.push('Alt');
  if (b.shift) mods.push('Shift');
  const btn = b.button === 0 ? '左键' : b.button === 1 ? '中键' : '右键';
  return [...mods, btn].join(' + ');
}

export const DEFAULT_KEYBINDINGS: Record<KeyAction, string> = {
  hotbar1: '1', hotbar2: '2', hotbar3: '3', hotbar4: '4', hotbar5: '5',
  hotbar6: '6', hotbar7: '7', hotbar8: '8', hotbar9: '9',
  toggleWorkbench: 'e',
  toggleJei: 'j',
  toggleAe2: 'Tab',
  toggleQuests: 'q',
  pickupDrop: 'f',
  jeiRecipe: 'r',
  jeiUses: 'u',
  jeiBookmark: 'b',
  toggleGhost: 'g',
  toggleCreative: 'm',
  toggleUltimine: '`',
  pickBlock: '',
  openChat: 't',
  openCommand: '/',
  panForward: 'w',
  panBackward: 's',
  panLeft: 'a',
  panRight: 'd',
};

export const KEYBIND_META: Record<KeyAction, { label: string; hint?: string }> = {
  hotbar1: { label: '热栏 1' }, hotbar2: { label: '热栏 2' }, hotbar3: { label: '热栏 3' },
  hotbar4: { label: '热栏 4' }, hotbar5: { label: '热栏 5' }, hotbar6: { label: '热栏 6' },
  hotbar7: { label: '热栏 7' }, hotbar8: { label: '热栏 8' }, hotbar9: { label: '热栏 9' },
  toggleWorkbench: { label: '展开/收起工作台与背包' },
  toggleJei: { label: '展开/收起 JEI' },
  toggleAe2: { label: '打开/关闭 ME 终端', hint: '默认 Tab 键' },
  toggleQuests: { label: '打开/关闭 任务书' },
  pickupDrop: { label: '拾取掉落物', hint: '短按拾取最近，长按范围收集' },
  jeiRecipe: { label: 'JEI 查配方', hint: '悬停物品时按下' },
  jeiUses: { label: 'JEI 查用途', hint: '悬停物品时按下' },
  jeiBookmark: { label: 'JEI 收藏', hint: '悬停物品时按下' },
  toggleGhost: { label: '开关放置虚影预览' },
  toggleCreative: { label: '切换生存 / 创造模式' },
  toggleUltimine: { label: '连锁采集触发（按住 ~ / `）', hint: '按住触发，也可在右侧栏常驻开启' },
  pickBlock: { label: '选取光标方块（快捷键）', hint: '默认未绑定，可与鼠标中键配合使用' },
  openChat: { label: '打开聊天栏' },
  openCommand: { label: '打开指令栏（自动填 /）' },
  panForward: { label: '视角前移（相机平移）', hint: '默认 W' },
  panBackward: { label: '视角后移（相机平移）', hint: '默认 S' },
  panLeft: { label: '视角左移（相机平移）', hint: '默认 A' },
  panRight: { label: '视角右移（相机平移）', hint: '默认 D' },
};

/** FTB Ultimine shape id -> 中文名 */
const ULTIMINE_SHAPE_ZH: Record<string, string> = {
  shapeless: '无序连锁',
  small_tunnel: '小隧道',
  large_tunnel: '大隧道',
  mining_tunnel: '矿道挖掘',
  diagonal_tunnel: '对角隧道',
  escape_tunnel: '逃生通道',
  small_square: '小方形',
  tree: '砍树',
  vein: '矿脉',
};

export function formatUltimineShape(shape: string | null | undefined): string {
  const key = (shape ?? '').toLowerCase();
  if (!key) return '无序连锁';
  return ULTIMINE_SHAPE_ZH[key] ?? shape!;
}

export interface OpenMachineWindow {
  id: string;
  menu: MachineMenuState;
  x: number;
  y: number;
  zIndex: number;
}

export interface OpenFluxWindow {
  id: string;
  state: FluxDeviceState;
  x: number;
  y: number;
  zIndex: number;
}

export interface FloatingWinState {
  open: boolean;
  x: number;
  y: number;
  zIndex: number;
}

export interface UiPanels {
  jei: boolean;
  workbenchDock: boolean;
  ae2: boolean;
  quests: boolean;
  keybindings: boolean;
  login: boolean;
  serverList: boolean;
  adminOps: boolean;
}

export interface CreateScrollItem {
  index: number;
  label: string;
  value: number;
  min: number;
  max: number;
  formatted: string;
}

let lastUnloadedChunkHintTs = 0;

interface GameStore {
  connected: boolean;
  enteredWorld: boolean;
  loading: boolean;
  error: string | null;
  assetVersion: number;
  handshake: ServerHandshake | null;
  activeServer: string;
  serverPresets: PresetServerConfig[];
  savedAccounts: SavedAccountSummary[];
  world: WorldSnapshot | null;
  worldVersion: number;
  worldRadius: number;
  hoverPos: { x: number; y: number; z: number } | null;
  droppedItems: DroppedItem[];
  mobs: WorldMobEntity[];
  showMobs: boolean;
  chunksMap: FtbChunksMapResult | null;
  mapLayout: MapLayoutMode;
  mapPrevLayout: Exclude<MapLayoutMode, 'fullscreen'>;
  mapVisible: boolean;
  mapFreePos: { x: number; y: number };
  controlsCollapsed: boolean;
  teamsState: FtbTeamsStateResult | null;
  teamsModalOpen: boolean;
  onlinePlayers: OnlinePlayerAvatar[];
  soundEnabled: boolean;
  soundVolume: number;
  kineticFps: number;
  backgroundFps: number;
  player: PlayerState | null;
  catalog: RecipeCatalog | null;
  itemMap: Map<string, ItemDef>;
  recipesByOutput: Map<string, RecipeEntry[]>;
  recipesByInput: Map<string, RecipeEntry[]>;
  ae2: AeNetworkStatus | null;
  ae2DirectTerminal: boolean;
  ae2Mode: 'craft' | 'crafting_pattern' | 'processing_pattern';
  ae2PatternAccessWindow: FloatingWinState;
  ae2PatternProviders: AePatternProviderEntry[];
  ae2CpuWindow: FloatingWinState;
  ae2CraftReqWindow: FloatingWinState;
  ae2CraftReqTarget: { itemId: string; defaultQty?: number } | null;
  ae2FillRequest: { seq: number; recipe: RecipeEntry } | null;
  quests: QuestBookData | null;
  jade: JadeInspectResult | null;
  activeMachine: MachineMenuState | null;
  openMachines: OpenMachineWindow[];
  openFluxWindows: OpenFluxWindow[];
  createFilterModal: CreateFilterModalState | null;
  /** Filter panels embedded beside a machine/container window, keyed by machine window id. */
  createFilterEmbedded: Record<string, CreateFilterModalState>;
  ae2Window: FloatingWinState;
  hoveredWindowId: string | null;
  hoveredInvItem: string | null;
  topZIndex: number;
  ui: UiPanels;
  jeiSelectedItem: string | null;
  jeiTab: 'recipes' | 'uses';
  bookmarks: string[];
  craftingGrid: Array<CraftingSlotItem | null>;
  craftPreview: CraftPreviewResult | null;
  uiScale: number;
  iconScale: number;
  uiRenderMode: UiRenderMode;
  /** 原版渲染 GUI 的像素倍率（1–6，默认 3，Ctrl+滚轮调整） */
  vanillaGuiScale: number;
  showGhostPreview: boolean;
  wasdPan: boolean;
  ultimineEnabled: boolean;
  ultimineHeld: boolean;
  ultimineShape: string;
  keybindings: Record<KeyAction, string>;
  mouseBindings: Record<MouseAction, MouseBinding>;
  authInfo: AuthInfoResult | null;
  clientLogs: ClientLogEntry[];
  chatMessages: ChatMessage[];
  chatOpen: boolean;
  chatDraft: string;
  cameraTargetRequest: { x: number; y: number; z: number; seq: number } | null;
  worldCenter: { x: number; z: number; dimension?: string } | null;
  toasts: ToastItem[];

  init: () => Promise<void>;
  refreshAll: () => Promise<void>;
  fetchServerPresets: () => Promise<void>;
  fetchSavedAccounts: () => Promise<void>;
  switchSavedAccount: (uuid: string, serverOverride?: string) => Promise<void>;
  refreshSavedAccount: (uuid: string, serverOverride?: string) => Promise<void>;
  removeSavedAccount: (uuid: string, serverOverride?: string) => Promise<void>;
  enterWorld: (serverAddress?: string) => Promise<void>;
  returnToPortal: () => void;
  switchServer: (address: string) => Promise<void>;
  togglePanel: (panel: keyof UiPanels, force?: boolean) => void;
  setUiScale: (scale: number) => void;
  setIconScale: (scale: number) => void;
  setUiRenderMode: (mode: UiRenderMode) => void;
  toggleUiRenderMode: () => void;
  setVanillaGuiScale: (scale: number) => void;
  setShowGhostPreview: (show: boolean) => void;
  setWasdPan: (enabled: boolean) => void;
  setUltimineEnabled: (enabled: boolean) => void;
  setUltimineHeld: (held: boolean) => void;
  setSoundEnabled: (enabled: boolean) => void;
  setSoundVolume: (volume: number) => void;
  setKineticFps: (fps: number) => void;
  setBackgroundFps: (fps: number) => void;
  /** Re-fetch world snapshot centered on a new camera position (without changing zoom). */
  recenterWorld: (x: number, z: number, dimension?: string) => Promise<void>;
  /** Re-check / re-restore the login session (entry -> world occasionally lands logged out). */
  refreshLogin: () => Promise<boolean>;
  setShowMobs: (v: boolean) => void;
  toggleShowMobs: () => void;
  setMapLayout: (layout: MapLayoutMode) => void;
  setMapVisible: (v: boolean) => void;
  toggleMapVisible: () => void;
  setMapFreePos: (x: number, y: number) => void;
  setTeamsModalOpen: (open: boolean) => void;
  refreshTeamsState: () => Promise<void>;
  createFtbTeam: (opts: { displayName: string; description?: string; color?: string }) => Promise<boolean>;
  runFtbTeamAction: (action: string, payload?: Record<string, unknown>) => Promise<boolean>;
  toggleControlsCollapsed: () => void;
  refreshChunksMap: (opts?: { centerChunkX?: number; centerChunkZ?: number; radiusChunks?: number }) => Promise<void>;
  claimChunkAction: (
    cx: number,
    cz: number,
    action: 'claim' | 'unclaim' | 'forceLoad' | 'unforceLoad',
    viewOpts?: { centerChunkX?: number; centerChunkZ?: number; radiusChunks?: number },
  ) => Promise<void>;
  teleportTo: (x: number, z: number) => Promise<void>;
  attackEntity: (entityId: number) => Promise<void>;
  interactEntity: (entityId: number) => Promise<void>;
  cycleUltimineShape: (reverse?: boolean) => Promise<void>;
  setKeybinding: (action: KeyAction, key: string) => void;
  setMouseBinding: (action: MouseAction, binding: MouseBinding) => void;
  resetKeybindings: () => void;
  login: (username: string, password: string, yggdrasilUrl?: string, serverOverride?: string) => Promise<AuthLoginResult>;
  logout: () => Promise<void>;
  openChat: (initial?: string) => void;
  closeChat: () => void;
  sendChat: (message: string) => Promise<void>;
  focusCameraOn: (x: number, y: number, z: number) => void;
  teleportCameraToPlayer: () => Promise<void>;
  closeModals: () => void;
  closeWindowAtCursor: () => void;
  focusWindow: (id: string) => void;
  moveWindow: (id: string, x: number, y: number) => void;
  setHoveredWindowId: (id: string | null) => void;
  setHoveredInvItem: (id: string | null) => void;
  dropInventoryItem: (itemId: string, count: number, pos?: { x: number; y: number; z: number }) => Promise<void>;
  pushToast: (level: ToastItem['level'], message: string) => void;
  pushClientLog: (level: ClientLogEntry['level'], source: string, message: string, detail?: string) => void;
  clearClientLogs: () => void;
  openJeiRecipe: (itemId: string, tab?: 'recipes' | 'uses') => void;
  toggleBookmark: (itemId: string) => void;
  fillCraftingFromRecipe: (recipe: RecipeEntry) => void;
  setCraftingSlot: (idx: number, slot: CraftingSlotItem | null) => void;
  clearCraftingGrid: () => void;
  refreshCraftPreview: () => Promise<void>;

  setMode: (mode: InteractionMode) => Promise<void>;
  setCreative: (creative: boolean) => Promise<void>;
  creativeGive: (itemId: string, opts?: number | { count?: number; bindHotbar?: boolean; dropOnGround?: boolean }, legacyBindHotbar?: boolean) => Promise<void>;
  setWorldRadius: (radius: number) => Promise<void>;
  setHoverPos: (pos: { x: number; y: number; z: number } | null) => void;
  pickBlockAt: (x: number, y: number, z: number) => Promise<void>;
  selectHotbar: (slot: number) => Promise<void>;
  setHotbarSlot: (slot: number, itemId: string | null) => Promise<void>;
  equipInventoryItem: (itemId: string) => Promise<void>;
  placeBlock: (
    x: number,
    y: number,
    z: number,
    face?: BlockFace,
    facing?: BlockFace,
    explicitFacing?: boolean,
    optimistic?: PlaceBlockOptimisticOptions,
  ) => Promise<void>;
  breakBlock: (
    x: number,
    y: number,
    z: number,
    opts?: { face?: BlockFace; ultimine?: boolean; optimisticPositions?: Vec3[] },
  ) => Promise<Vec3[]>;
  useBlock: (x: number, y: number, z: number, face?: BlockFace, shift?: boolean) => Promise<boolean>;
  getCreateScroll: (x: number, y: number, z: number) => Promise<CreateScrollItem[]>;
  setCreateScroll: (x: number, y: number, z: number, index: number, value: number) => Promise<CreateScrollItem | null>;
  createFilterOpenBlock: (x: number, y: number, z: number, face?: BlockFace) => Promise<boolean>;
  createFilterOpenHeld: () => Promise<boolean>;
  createFilterClose: (machineId?: string) => void;
  createFilterRefresh: (machineId?: string) => Promise<void>;
  createFilterSetSlot: (
    slot: number,
    payload: { itemId?: string | null; playerSlot?: number; clear?: boolean; amount?: number; upTo?: boolean },
    machineId?: string,
  ) => Promise<boolean>;
  createFilterItemSet: (payload: {
    slot?: number;
    itemId?: string | null;
    playerSlot?: number;
    clear?: boolean;
    blacklist?: boolean;
    respectNbt?: boolean;
  }) => Promise<boolean>;
  smartRightClick: (x: number, y: number, z: number, nx: number, ny: number, nz: number, face: BlockFace, facing?: BlockFace) => Promise<void>;
  inspectBlock: (x: number, y: number, z: number) => Promise<void>;
  fetchInspect: (x: number, y: number, z: number) => Promise<JadeInspectResult | null>;
  previewUltimine: (x: number, y: number, z: number, face?: BlockFace) => Promise<UltiminePreviewResult | null>;
  clearJade: () => void;
  pickupItem: (entityId: number) => Promise<void>;
  pickupInRange: (x: number, y: number, z: number, radius: number) => Promise<void>;
  pickupAllDrops: () => Promise<void>;

  openMachine: (x: number, y: number, z: number) => Promise<void>;
  transferMachine: (params: {
    machineId?: string;
    direction: 'to_machine' | 'to_player' | 'fluid_interact' | 'machine_to_machine';
    slotIndex?: number;
    playerSlot?: number;
    tankIndex?: number;
    srcPos?: Vec3;
    srcSlot?: number;
    itemId?: string;
    amount?: number;
  }) => Promise<void>;
  updateMachineMenu: (id: string, menu: MachineMenuState) => void;
  closeMachine: (id?: string) => void;
  closeFlux: (id?: string) => void;
  fluxAction: (id: string, method: string, params: Record<string, unknown>) => Promise<void>;

  craftRecipe: (opts: { recipeId?: string; grid?: Array<string | null>; count?: number }) => Promise<boolean>;
  aeStore: (itemId: string, amount: number) => Promise<void>;
  aeExtract: (itemId: string, amount: number) => Promise<void>;
  aeCraftPlan: (itemId: string, amount: number) => Promise<AeCraftPlan>;
  aeCraftSubmit: (planId: string, itemId: string, amount: number) => Promise<void>;
  aeCraftCancel: (cpuId: string, toggleSuspend?: boolean) => Promise<void>;
  getAe2Priority: (pos: AePriorityPos) => Promise<AePriorityGetResult>;
  setAe2Priority: (pos: AePriorityPos, priority: number) => Promise<AePrioritySetResult>;
  openAe2CraftReq: (itemId: string, defaultQty?: number) => void;
  closeAe2CraftReq: () => void;
  toggleAe2CpuWindow: (force?: boolean) => void;
  setAe2Mode: (mode: 'craft' | 'crafting_pattern' | 'processing_pattern') => void;
  toggleAe2PatternAccess: (force?: boolean) => void;
  requestAe2Fill: (recipe: RecipeEntry) => void;
  refreshAe2PatternProviders: () => Promise<void>;
  ae2PatternTransfer: (params: {
    direction: 'to_provider' | 'to_player' | 'move_between';
    providerId: string;
    slotIndex?: number;
    playerSlot?: number;
    itemId?: string;
    srcProviderId?: string;
    srcSlot?: number;
  }) => Promise<void>;
  ae2EncodePattern: (params: Record<string, unknown>) => Promise<boolean>;
  completeQuestCheckmark: (questId: string, taskId: string) => Promise<void>;
  claimQuestReward: (questId: string, rewardId?: string) => Promise<void>;
  collectAllQuestRewards: () => Promise<void>;
  claimEmergencyItems: () => Promise<void>;
  switchBridgeMode: (mode: 'auto' | 'live' | 'mock') => Promise<void>;
}

let toastSeq = 0;
let clientLogSeq = 0;
let storeInitialized = false;
let authRestoreAttempted = false;
let authExplicitlyLoggedOut = false;
let refreshInflight: Promise<void> | null = null;
let refreshEpoch = 0;

function clientErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function menuHasVisibleContent(menu: MachineMenuState | null | undefined): boolean {
  if (!menu) return false;
  if (Array.isArray(menu.slots) && menu.slots.length > 0) return true;
  if (Array.isArray(menu.fluids) && menu.fluids.length > 0) return true;
  if (Array.isArray(menu.chemicals) && menu.chemicals.length > 0) return true;
  if (menu.energy) return true;
  return false;
}

function isClientErrorLogged(err: unknown): boolean {
  return !!err && typeof err === 'object' && Boolean((err as { __wmpClientLogged?: boolean }).__wmpClientLogged);
}

function logCaughtClientError(get: () => GameStore, source: string, err: unknown, toast = true): void {
  const message = clientErrorMessage(err);
  if (!isClientErrorLogged(err)) {
    get().pushClientLog('error', source, message, err instanceof Error ? err.stack : undefined);
  }
  if (toast) get().pushToast('error', message);
}

async function parseJsonResponse<T>(resp: Response, nonJsonError: string): Promise<T> {
  const ct = resp.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    throw new Error(nonJsonError);
  }
  return (await resp.json()) as T;
}

function isRemoteHttpsHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return window.location.protocol === 'https:' && host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]';
}

function loadBookmarks(): string[] {
  try {
    const raw = localStorage.getItem('wmp_bookmarks_v2');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export const UI_SCALE_STEPS = [0.75, 0.85, 1, 1.15, 1.25] as const;
export const ICON_SCALE_STEPS = [0.85, 1, 1.15, 1.3, 1.5] as const;
// 0 for kinetic/model animations means "animations off" (frozen), NOT unlimited.
// 0 for background FPS means "no cap" (default).
export const KINETIC_FPS_STEPS = [0, 5, 10, 15, 20, 30, 60, 120, 144, 165] as const;
export const MODEL_ANIM_FPS_STEPS = KINETIC_FPS_STEPS;
export const BACKGROUND_FPS_STEPS = [0, 5, 10, 15, 20, 30, 60] as const;
export const KINETIC_FPS_MAX = 1000;
export const BACKGROUND_FPS_MAX = 1000;

function parseManualFps(raw: string | null, max: number): number | null {
  if (raw === null || raw === '') return null;
  const v = Number(raw);
  if (!Number.isFinite(v)) return null;
  return Math.max(0, Math.min(max, Math.round(v)));
}
export const WORLD_RADIUS_STEPS = [16, 24, 32, 48, 64, 96, 128, 192, 256] as const;
export const WORLD_RADIUS_DEFAULT = 64;
export const WORLD_RADIUS_MAX = 256;

function loadKineticFps(): number {
  try {
    const v = parseManualFps(localStorage.getItem('wmp_kinetic_fps_v1'), KINETIC_FPS_MAX);
    if (v !== null) return v;
  } catch {}
  return 60;
}

function loadBackgroundFps(): number {
  try {
    const v = parseManualFps(localStorage.getItem('wmp_background_fps_v1'), BACKGROUND_FPS_MAX);
    if (v !== null) return v;
  } catch {}
  return 0;
}

function loadUiScale(): number {
  try {
    const raw = Number(localStorage.getItem('wmp_ui_scale_v2'));
    if (UI_SCALE_STEPS.includes(raw as (typeof UI_SCALE_STEPS)[number])) return raw;
  } catch {}
  return 1;
}

function loadIconScale(): number {
  try {
    const raw = Number(localStorage.getItem('wmp_icon_scale_v2'));
    if (ICON_SCALE_STEPS.includes(raw as (typeof ICON_SCALE_STEPS)[number])) return raw;
  } catch {}
  return 1.15;
}

function loadUiRenderMode(): UiRenderMode {
  try {
    const raw = localStorage.getItem('wmp_ui_render_mode_v1');
    if (raw === 'real' || raw === 'vanilla') return raw;
  } catch {}
  return 'vanilla';
}

function loadVanillaGuiScale(): number {
  try {
    const raw = Number(localStorage.getItem('wmp_vanilla_gui_scale_v2'));
    if (Number.isFinite(raw) && raw >= VANILLA_GUI_SCALE_MIN && raw <= VANILLA_GUI_SCALE_MAX) {
      return Math.round(raw);
    }
  } catch {}
  // Phones start with the smallest machine GUI so it fits the fixed 3D view above the backpack.
  return isMobileBrowser() ? VANILLA_GUI_SCALE_MIN : VANILLA_GUI_SCALE_DEFAULT;
}

function loadGhostPreview(): boolean {
  try {
    const raw = localStorage.getItem('wmp_ghost_v2');
    if (raw === '0' || raw === 'false') return false;
    if (raw === '1' || raw === 'true') return true;
  } catch {}
  return !isMobileBrowser();
}

function loadWasdPan(): boolean {
  try {
    const raw = localStorage.getItem('wmp_wasd_pan_v2');
    if (raw === '0' || raw === 'false') return false;
  } catch {}
  return true;
}

function loadShowMobs(): boolean {
  try {
    const raw = localStorage.getItem('wmp_show_mobs_v1');
    if (raw === '0' || raw === 'false') return false;
  } catch {}
  return true;
}

const MAP_LAYOUTS: readonly MapLayoutMode[] = ['top-right', 'bottom-right', 'floating', 'fullscreen'];

function loadMapLayout(): MapLayoutMode {
  try {
    const raw = localStorage.getItem('wmp_map_layout_v2');
    if (raw && (MAP_LAYOUTS as readonly string[]).includes(raw)) return raw as MapLayoutMode;
  } catch {}
  return 'top-right';
}

function loadMapVisible(): boolean {
  try {
    const raw = localStorage.getItem('wmp_map_visible_v2');
    if (raw === '0' || raw === 'false') return false;
    if (raw === '1' || raw === 'true') return true;
  } catch {}
  return !isMobileBrowser();
}

function loadMapFreePos(): { x: number; y: number } {
  try {
    const raw = localStorage.getItem('wmp_map_pos_v1');
    if (raw) {
      const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
      if (typeof parsed.x === 'number' && Number.isFinite(parsed.x) && typeof parsed.y === 'number' && Number.isFinite(parsed.y)) {
        return { x: parsed.x, y: parsed.y };
      }
    }
  } catch {}
  return { x: 24, y: 80 };
}

function loadControlsCollapsed(): boolean {
  try {
    const raw = localStorage.getItem('wmp_controls_collapsed_v1');
    if (raw === '1' || raw === 'true') return true;
  } catch {}
  return false;
}

function loadKeybindings(): Record<KeyAction, string> {
  try {
    const raw = localStorage.getItem('wmp_keys_v2');
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<KeyAction, string>>;
      const merged = { ...DEFAULT_KEYBINDINGS, ...parsed };
      // v0.1.x default for ME terminal was 'a' (now used by camera pan); migrate old default to Tab.
      if (merged.toggleAe2 === 'a') merged.toggleAe2 = 'Tab';
      return merged;
    }
  } catch {}
  return { ...DEFAULT_KEYBINDINGS };
}

function loadMouseBindings(): Record<MouseAction, MouseBinding> {
  try {
    const raw = localStorage.getItem('wmp_mouse_v2');
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<MouseAction, MouseBinding>>;
      return { ...DEFAULT_MOUSE_BINDINGS, ...parsed };
    }
  } catch {}
  return { ...DEFAULT_MOUSE_BINDINGS };
}

let camReqSeq = 0;
let entitiesDebounceTimer: number | null = null;
let pendingEntitiesPayload: DroppedItem[] | null = null;
let mobsThrottleTimer: number | null = null;
let pendingMobsPayload: WorldMobEntity[] | null = null;

function indexCatalog(catalog: RecipeCatalog) {
  const itemMap = new Map<string, ItemDef>();
  for (const it of catalog.items) itemMap.set(it.id, it);
  const recipesByOutput = new Map<string, RecipeEntry[]>();
  const recipesByInput = new Map<string, RecipeEntry[]>();

  for (const r of catalog.recipes) {
    for (const out of r.outputs) {
      const list = recipesByOutput.get(out.item) ?? [];
      list.push(r);
      recipesByOutput.set(out.item, list);
    }
    if (r.fluidOutputs) {
      for (const fo of r.fluidOutputs) {
        const list = recipesByOutput.get(fo.id) ?? [];
        list.push(r);
        recipesByOutput.set(fo.id, list);
      }
    }
    const seenIn = new Set<string>();
    for (const inp of r.inputs) {
      const ids = [inp.item, ...(inp.alternatives ?? [])].filter(Boolean) as string[];
      for (const id of ids) {
        if (seenIn.has(id)) continue;
        seenIn.add(id);
        const list = recipesByInput.get(id) ?? [];
        list.push(r);
        recipesByInput.set(id, list);
      }
    }
    if (r.fluidInputs) {
      for (const fi of r.fluidInputs) {
        if (seenIn.has(fi.id)) continue;
        seenIn.add(fi.id);
        const list = recipesByInput.get(fi.id) ?? [];
        list.push(r);
        recipesByInput.set(fi.id, list);
      }
    }
  }
  return { itemMap, recipesByOutput, recipesByInput };
}

function applyWorldDelta(world: WorldSnapshot, delta: WorldDelta): WorldSnapshot {
  const [sx, sy, sz] = world.size;
  const palette = [...world.palette];
  const blocks = [...world.blocks];
  const blockEntities = { ...world.blockEntities };

  for (const ch of delta.changes) {
    const lx = ch.x - world.origin.x;
    const ly = ch.y - world.origin.y;
    const lz = ch.z - world.origin.z;
    if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) continue;

    let pIdx = palette.findIndex(
      (p) =>
        p.id === ch.state.id &&
        (p.shape ?? 'cube') === (ch.state.shape ?? 'cube') &&
        !!p.waterlogged === !!ch.state.waterlogged &&
        JSON.stringify(p.props ?? {}) === JSON.stringify(ch.state.props ?? {}),
    );
    if (pIdx < 0) {
      pIdx = palette.length;
      palette.push(ch.state);
    }
    blocks[lx + sx * (lz + sz * ly)] = pIdx;

    const beKey = `${ch.x},${ch.y},${ch.z}`;
    if (ch.blockEntity === null) delete blockEntities[beKey];
    else if (ch.blockEntity) blockEntities[beKey] = ch.blockEntity;
  }

  return { ...world, palette, blocks, blockEntities, revision: delta.revision };
}

// ---------------------------------------------------------------------------
// Local prediction helpers (optimistic break/place). All of them mutate the store world
// synchronously and bump worldVersion so the chunk mesher picks the change up next frame.
// ---------------------------------------------------------------------------

/** Latest server revision that authoritatively changed each position, fed by `world.delta`. */
const authoritativeDeltaRevisions = new Map<string, number>();
const MAX_AUTHORITATIVE_KEYS = 20000;

function noteAuthoritativeDelta(delta: WorldDelta): void {
  if (!delta || !Array.isArray(delta.changes)) return;
  for (const ch of delta.changes) {
    const key = `${ch.x},${ch.y},${ch.z}`;
    if (!authoritativeDeltaRevisions.has(key) && authoritativeDeltaRevisions.size >= MAX_AUTHORITATIVE_KEYS) {
      const oldest = authoritativeDeltaRevisions.keys().next().value;
      if (oldest !== undefined) authoritativeDeltaRevisions.delete(oldest);
    }
    authoritativeDeltaRevisions.set(key, delta.revision);
  }
}

function applyOptimisticEditsToStore(edits: Parameters<typeof applyOptimisticEdits>[1]): AppliedOptimisticEdit[] | null {
  const world = useGameStore.getState().world;
  if (!world) return null;
  const result = applyOptimisticEdits(world, edits);
  if (!result) return null;
  useGameStore.setState((s) => ({ world: result.world, worldVersion: s.worldVersion + 1 }));
  return result.applied;
}

function rollbackOptimisticEditsInStore(applied: AppliedOptimisticEdit[] | null | undefined): void {
  if (!applied || applied.length === 0) return;
  const world = useGameStore.getState().world;
  if (!world) return;
  const reverted = revertOptimisticEdits(world, applied);
  if (!reverted) return;
  useGameStore.setState((s) => ({ world: reverted, worldVersion: s.worldVersion + 1 }));
}

function vecKey(p: { x: number; y: number; z: number }): string {
  return `${p.x},${p.y},${p.z}`;
}

/**
 * Once the server's placement delta for `revision` has been processed, a predicted block whose
 * target position was NOT part of that authoritative change was placed somewhere else (or not at
 * all, e.g. the item was consumed by another interaction). Roll it back then.
 */
function reconcilePredictedPlacement(
  applied: AppliedOptimisticEdit[] | null | undefined,
  targetKey: string,
  expectedRevision: number | undefined,
): void {
  if (!applied || applied.length === 0) return;
  if (typeof expectedRevision !== 'number') return;
  let attempts = 0;
  const check = () => {
    attempts++;
    const world = useGameStore.getState().world;
    if (!world) return;
    if (world.revision < expectedRevision) {
      if (attempts < 4) window.setTimeout(check, 60);
      return;
    }
    const touched = authoritativeDeltaRevisions.get(targetKey);
    if (touched === undefined || touched < expectedRevision) {
      rollbackOptimisticEditsInStore(applied);
    }
  };
  check();
}

const mobileAtBoot = isMobileBrowser();
const initialMapLayout = loadMapLayout();
const initialPrevLayout: Exclude<MapLayoutMode, 'fullscreen'> =
  initialMapLayout === 'fullscreen' ? 'top-right' : initialMapLayout;

export const useGameStore = create<GameStore>((set, get) => ({
  connected: false,
  enteredWorld: false,
  loading: true,
  error: null,
  assetVersion: 0,
  handshake: null,
  activeServer: gatewayClient.getServer() || 'mc.huyil.cn:7017',
  serverPresets: [],
  savedAccounts: [],
  world: null,
  worldVersion: 0,
  worldRadius: WORLD_RADIUS_DEFAULT,
  hoverPos: null,
  droppedItems: [],
  mobs: [],
  showMobs: loadShowMobs(),
  chunksMap: null,
  mapLayout: initialMapLayout,
  mapPrevLayout: initialPrevLayout,
  mapVisible: loadMapVisible(),
  mapFreePos: loadMapFreePos(),
  controlsCollapsed: loadControlsCollapsed(),
  teamsState: null,
  teamsModalOpen: false,
  onlinePlayers: [],
  soundEnabled: soundManager.enabled,
  soundVolume: soundManager.volume,
  kineticFps: loadKineticFps(),
  backgroundFps: loadBackgroundFps(),
  player: null,
  catalog: null,
  itemMap: new Map(),
  recipesByOutput: new Map(),
  recipesByInput: new Map(),
  ae2: null,
  ae2DirectTerminal: false,
  ae2Mode: 'craft',
  ae2PatternAccessWindow: { open: false, x: 140, y: 92, zIndex: 32 },
  ae2PatternProviders: [],
  ae2CpuWindow: { open: false, x: 260, y: 88, zIndex: 33 },
  ae2CraftReqWindow: { open: false, x: 340, y: 120, zIndex: 34 },
  ae2CraftReqTarget: null,
  ae2FillRequest: null,
  quests: null,
  jade: null,
  activeMachine: null,
  openMachines: [],
  openFluxWindows: [],
  createFilterModal: null,
  createFilterEmbedded: {},
  ae2Window: { open: false, x: 96, y: 74, zIndex: 31 },
  hoveredWindowId: null,
  hoveredInvItem: null,
  topZIndex: 40,
  ui: {
    jei: !mobileAtBoot,
    workbenchDock: !mobileAtBoot,
    ae2: false,
    quests: false,
    keybindings: false,
    login: false,
    serverList: false,
    adminOps: false,
  },
  jeiSelectedItem: null,
  jeiTab: 'recipes',
  bookmarks: loadBookmarks(),
  craftingGrid: Array(9).fill(null),
  craftPreview: null,
  uiScale: loadUiScale(),
  iconScale: loadIconScale(),
  uiRenderMode: loadUiRenderMode(),
  vanillaGuiScale: loadVanillaGuiScale(),
  showGhostPreview: loadGhostPreview(),
  wasdPan: loadWasdPan(),
  ultimineEnabled: false,
  ultimineHeld: false,
  ultimineShape: 'shapeless',
  keybindings: loadKeybindings(),
  mouseBindings: loadMouseBindings(),
  authInfo: null,
  clientLogs: [],
  chatMessages: [],
  chatOpen: false,
  chatDraft: '',
  cameraTargetRequest: null,
  worldCenter: null,
  toasts: [],

  setUiScale: (scale) => {
    const clamped = UI_SCALE_STEPS.reduce((best, cur) =>
      Math.abs(cur - scale) < Math.abs(best - scale) ? cur : best,
    1);
    try { localStorage.setItem('wmp_ui_scale_v2', String(clamped)); } catch {}
    set({ uiScale: clamped });
  },

  setIconScale: (scale) => {
    const clamped = ICON_SCALE_STEPS.reduce((best, cur) =>
      Math.abs(cur - scale) < Math.abs(best - scale) ? cur : best,
    1.15);
    try { localStorage.setItem('wmp_icon_scale_v2', String(clamped)); } catch {}
    set({ iconScale: clamped });
  },

  setUiRenderMode: (mode) => {
    const next: UiRenderMode = mode === 'real' ? 'real' : 'vanilla';
    try { localStorage.setItem('wmp_ui_render_mode_v1', next); } catch {}
    set({ uiRenderMode: next });
  },

  toggleUiRenderMode: () => {
    const next: UiRenderMode = get().uiRenderMode === 'vanilla' ? 'real' : 'vanilla';
    try { localStorage.setItem('wmp_ui_render_mode_v1', next); } catch {}
    set({ uiRenderMode: next });
  },

  setVanillaGuiScale: (scale) => {
    const clamped = Math.max(VANILLA_GUI_SCALE_MIN, Math.min(VANILLA_GUI_SCALE_MAX, Math.round(scale)));
    try { localStorage.setItem('wmp_vanilla_gui_scale_v2', String(clamped)); } catch {}
    set({ vanillaGuiScale: clamped });
  },

  setShowGhostPreview: (show) => {
    try { localStorage.setItem('wmp_ghost_v2', show ? '1' : '0'); } catch {}
    set({ showGhostPreview: show });
  },

  setWasdPan: (enabled) => {
    try { localStorage.setItem('wmp_wasd_pan_v2', enabled ? '1' : '0'); } catch {}
    set({ wasdPan: enabled });
  },

  setUltimineEnabled: (enabled) => {
    set({ ultimineEnabled: enabled });
    get().pushToast('info', enabled ? '已开启连锁采集 (FTB Ultimine)' : '已关闭连锁采集');
  },

  setUltimineHeld: (held) => {
    if (get().ultimineHeld !== held) set({ ultimineHeld: held });
  },

  setSoundEnabled: (enabled) => {
    soundManager.setEnabled(enabled);
    set({ soundEnabled: enabled });
    if (enabled) soundManager.playTestSound();
  },

  setSoundVolume: (volume) => {
    soundManager.setVolume(volume);
    set({ soundVolume: soundManager.volume });
  },

  setKineticFps: (fps) => {
    // Accept any manually entered integer 0..KINETIC_FPS_MAX (0 freezes model animations).
    const clean = Number.isFinite(fps) ? Math.max(0, Math.min(KINETIC_FPS_MAX, Math.round(fps))) : 60;
    try { localStorage.setItem('wmp_kinetic_fps_v1', String(clean)); } catch {}
    set({ kineticFps: clean });
  },

  setBackgroundFps: (fps) => {
    // Accept any manually entered integer 0..BACKGROUND_FPS_MAX (0 = unlimited background FPS).
    const clean = Number.isFinite(fps) ? Math.max(0, Math.min(BACKGROUND_FPS_MAX, Math.round(fps))) : 0;
    try { localStorage.setItem('wmp_background_fps_v1', String(clean)); } catch {}
    set({ backgroundFps: clean });
  },

  recenterWorld: async (x, z, dimension) => {
    const radius = get().worldRadius;
    const params: Record<string, unknown> = { radius, centerX: Math.round(x), centerZ: Math.round(z) };
    const dim = dimension ?? get().worldCenter?.dimension ?? get().player?.dimension;
    if (dim) params.dimension = dim;
    try {
      const world = await gatewayClient.call<WorldSnapshot>('world.snapshot', params);
      set((s) => ({
        world,
        worldVersion: s.worldVersion + 1,
        worldCenter: { x: Math.round(x), z: Math.round(z), ...(dim ? { dimension: dim } : {}) },
        droppedItems: world.droppedItems ?? s.droppedItems,
      }));
      void clientAssets.ensureBlockModels(world.palette.map((p) => p.id));
    } catch {
      // silent: camera recenter is best-effort
    }
  },

  refreshLogin: async () => {
    try {
      const info = await gatewayClient.call<AuthInfoResult>('auth.info').catch(() => null);
      if (info?.loggedIn) {
        authRestoreAttempted = true;
        authExplicitlyLoggedOut = false;
        set({ authInfo: info });
        const player = await gatewayClient.call<PlayerState>('player.state').catch(() => null);
        if (player) set({ player });
        get().pushToast('success', `登录状态正常：${info.name ?? '已登录'}`);
        return true;
      }
      authRestoreAttempted = true;
      authExplicitlyLoggedOut = false;
      let restored: (AuthLoginResult & { restored?: boolean; refreshed?: boolean; accessToken?: string; clientToken?: string; yggdrasilUrl?: string }) | null = null;
      if (gatewayClient.isDirectMode()) {
        const activeAcc = getActiveDirectAccount();
        if (activeAcc) {
          restored = await gatewayClient
            .call<AuthLoginResult & { restored?: boolean; refreshed?: boolean }>('auth.restore', {
              accessToken: activeAcc.accessToken,
              ...(activeAcc.clientToken ? { clientToken: activeAcc.clientToken } : {}),
              uuid: activeAcc.uuid,
              name: activeAcc.name,
              ...(activeAcc.yggdrasilUrl ? { yggdrasilUrl: activeAcc.yggdrasilUrl } : {}),
            })
            .catch(() => null);
          if (restored?.ok && restored.session && restored.refreshed && restored.accessToken) {
            const list = upsertDirectAccount({
              accessToken: restored.accessToken,
              clientToken: restored.clientToken ?? activeAcc.clientToken,
              uuid: restored.session.uuid,
              name: restored.session.name,
              skinUrl: restored.session.skinUrl ?? activeAcc.skinUrl,
              yggdrasilUrl: restored.yggdrasilUrl ?? activeAcc.yggdrasilUrl,
              updatedAt: Date.now(),
            });
            set({ savedAccounts: list });
          }
        }
      } else {
        const srv = gatewayClient.getServer();
        const { guestId } = getOrCreateGuestIdentity();
        restored = await fetch(appPath('api/auth/restore'), {
          method: 'POST',
          headers: { 'x-wmp-guest-id': guestId, ...(srv ? { 'x-wmp-server': srv } : {}) },
          credentials: 'same-origin',
        })
          .then((r) => (r.ok && (r.headers.get('content-type') || '').includes('application/json') ? r.json() : null))
          .catch(() => null);
      }
      if (restored?.ok && restored.restored && restored.session) {
        const hasSaved = Boolean(restored.hasSavedLocation);
        set((s) => ({
          authInfo: {
            yggdrasilUrl: s.authInfo?.yggdrasilUrl ?? null,
            serverBound: Boolean(s.authInfo?.serverBound),
            loggedIn: true,
            spectator: false,
            hasSavedLocation: hasSaved,
            isOp: s.authInfo?.isOp,
            opLevel: s.authInfo?.opLevel,
            uuid: restored!.session!.uuid,
            name: restored!.session!.name,
            skinUrl: restored!.session!.skinUrl,
          },
          ...(restored.player ? { player: restored.player } : {}),
        }));
        void gatewayClient.call<QuestBookData>('quests.book').then((q) => set({ quests: q })).catch(() => {});
        get().pushToast('success', `已刷新登录：${restored.session.name}`);
        return true;
      }
      // Still logged out: refresh authInfo so UI reflects reality
      if (info) set({ authInfo: info });
      get().pushToast('error', '刷新登录失败：未找到可用登录会话，请重新登录账号');
      return false;
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
      return false;
    }
  },

  setShowMobs: (v) => {
    try { localStorage.setItem('wmp_show_mobs_v1', v ? '1' : '0'); } catch {}
    set({ showMobs: v });
  },

  toggleShowMobs: () => {
    const next = !get().showMobs;
    get().setShowMobs(next);
  },

  setMapLayout: (layout) => {
    try { localStorage.setItem('wmp_map_layout_v2', layout); } catch {}
    set((s) => ({
      mapLayout: layout,
      mapVisible: true,
      mapPrevLayout: layout === 'fullscreen' ? s.mapPrevLayout : layout,
    }));
  },

  setMapVisible: (v) => {
    try { localStorage.setItem('wmp_map_visible_v2', v ? '1' : '0'); } catch {}
    set({ mapVisible: v });
  },

  toggleMapVisible: () => {
    const next = !get().mapVisible;
    get().setMapVisible(next);
  },

  setMapFreePos: (x, y) => {
    const pos = { x: Math.round(x), y: Math.round(y) };
    try { localStorage.setItem('wmp_map_pos_v1', JSON.stringify(pos)); } catch {}
    set({ mapFreePos: pos });
  },

  setTeamsModalOpen: (open) => {
    set({ teamsModalOpen: open });
    if (open) void get().refreshTeamsState();
  },

  refreshTeamsState: async () => {
    try {
      const res = await gatewayClient.call<FtbTeamsStateResult>('teams.state');
      if (res) set({ teamsState: res });
    } catch {
      // ignore transient errors
    }
  },

  createFtbTeam: async (opts) => {
    try {
      const res = await gatewayClient.call<{
        ok: boolean;
        message?: string;
        teams?: FtbTeamsStateResult;
        map?: FtbChunksMapResult;
      }>('teams.create', opts);
      if (res?.teams) set({ teamsState: res.teams });
      if (res?.map) set({ chunksMap: res.map });
      if (res?.ok) {
        get().pushToast('success', res.message || '队伍创建成功');
        return true;
      }
      get().pushToast('error', res?.message || '创建队伍失败');
      return false;
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
      return false;
    }
  },

  runFtbTeamAction: async (action, payload) => {
    try {
      const res = await gatewayClient.call<{
        ok: boolean;
        message?: string;
        teams?: FtbTeamsStateResult;
        map?: FtbChunksMapResult;
      }>('teams.action', { action, ...(payload ?? {}) });
      if (res?.teams) set({ teamsState: res.teams });
      if (res?.map) set({ chunksMap: res.map });
      if (res?.ok) {
        get().pushToast('success', res.message || '操作成功');
        return true;
      }
      get().pushToast('error', res?.message || '操作失败');
      return false;
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
      return false;
    }
  },

  toggleControlsCollapsed: () => {
    const next = !get().controlsCollapsed;
    try { localStorage.setItem('wmp_controls_collapsed_v1', next ? '1' : '0'); } catch {}
    set({ controlsCollapsed: next });
  },

  refreshChunksMap: async (opts) => {
    try {
      const res = await gatewayClient.call<FtbChunksMapResult>('world.chunksMap', opts ?? {});
      if (res) set({ chunksMap: res });
    } catch {
      // swallow transient errors silently
    }
  },

  claimChunkAction: async (cx, cz, action, viewOpts) => {
    try {
      const res = await gatewayClient.call<{ ok: boolean; message?: string; map?: FtbChunksMapResult }>(
        'world.chunkClaim',
        { cx, cz, action, ...(viewOpts ?? {}) },
      );
      if (res?.map) set({ chunksMap: res.map });
      if (res?.ok) {
        const label =
          action === 'claim'
            ? '已圈地'
            : action === 'unclaim'
              ? '已取消圈地'
              : action === 'forceLoad'
                ? '已强加载'
                : '已取消强加载';
        get().pushToast('success', res.message || `${label} (${cx}, ${cz})`);
        if (get().teamsModalOpen || get().mapLayout === 'fullscreen') {
          void get().refreshTeamsState();
        }
      } else {
        get().pushToast('error', res?.message || '区块操作失败');
      }
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  teleportTo: async (x, z) => {
    try {
      const res = await gatewayClient.call<{ ok: boolean; x: number; y: number; z: number; message?: string }>(
        'world.teleport',
        { x, z },
      );
      if (!res?.ok) {
        get().pushToast('error', res?.message || '传送失败');
        return;
      }
      const tx = res.x;
      const ty = res.y;
      const tz = res.z;
      const dim = get().player?.dimension ?? get().worldCenter?.dimension;
      const cx = Math.floor(tx);
      const cz = Math.floor(tz);
      set((s) => ({
        worldCenter: { x: cx, z: cz, dimension: dim },
        player: s.player ? { ...s.player, position: { x: tx, y: ty, z: tz } } : s.player,
      }));
      get().focusCameraOn(tx, ty, tz);
      void gatewayClient
        .call<WorldSnapshot>('world.snapshot', {
          radius: get().worldRadius,
          centerX: cx,
          centerZ: cz,
          ...(dim ? { dimension: dim } : {}),
        })
        .then((world) => {
          set((s) => ({ world, worldVersion: s.worldVersion + 1, droppedItems: world.droppedItems ?? s.droppedItems }));
          void clientAssets.ensureBlockModels(world.palette.map((p) => p.id));
        })
        .catch(() => {});
      soundManager.playEvent('minecraft:entity.enderman.teleport', { volume: 0.6 });
      get().pushToast('info', `已传送至 (${Math.round(tx)}, ${Math.round(ty)}, ${Math.round(tz)})`);
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  attackEntity: async (entityId) => {
    try {
      const res = await gatewayClient.call<{ ok?: boolean; killed?: boolean; message?: string }>('world.attackEntity', {
        entityId,
      });
      if (res?.killed) {
        set((s) => ({ mobs: s.mobs.filter((m) => m.entityId !== entityId) }));
      }
      if (res?.message) get().pushToast('info', res.message);
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  interactEntity: async (entityId) => {
    try {
      const res = await gatewayClient.call<{ ok?: boolean; message?: string; player?: PlayerState }>(
        'world.interactEntity',
        { entityId },
      );
      if (res?.player) set({ player: res.player });
      if (res?.message) get().pushToast('info', res.message);
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  cycleUltimineShape: async (reverse = false) => {
    try {
      const res = await gatewayClient.call<{ available: boolean; shape: string }>('world.ultimineCycleShape', { reverse });
      if (res?.shape) {
        set({ ultimineShape: res.shape });
        get().pushToast('info', `连锁形状：${formatUltimineShape(res.shape)}`);
      }
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  setKeybinding: (action, key) => {
    const next = { ...get().keybindings, [action]: key };
    try { localStorage.setItem('wmp_keys_v2', JSON.stringify(next)); } catch {}
    set({ keybindings: next });
  },

  setMouseBinding: (action, binding) => {
    const next = { ...get().mouseBindings, [action]: binding };
    try { localStorage.setItem('wmp_mouse_v2', JSON.stringify(next)); } catch {}
    set({ mouseBindings: next });
  },

  resetKeybindings: () => {
    const nextKeys = { ...DEFAULT_KEYBINDINGS };
    const nextMouse = { ...DEFAULT_MOUSE_BINDINGS };
    try {
      localStorage.setItem('wmp_keys_v2', JSON.stringify(nextKeys));
      localStorage.setItem('wmp_mouse_v2', JSON.stringify(nextMouse));
    } catch {}
    set({ keybindings: nextKeys, mouseBindings: nextMouse });
  },

  focusCameraOn: (x, y, z) => {
    set({ cameraTargetRequest: { x, y, z, seq: ++camReqSeq } });
  },

  teleportCameraToPlayer: async () => {
    const p = get().player;
    if (!p) return;
    const { x, y, z } = p.position;
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    set({ worldCenter: { x: cx, z: cz, dimension: p.dimension } });
    try {
      const world = await gatewayClient.call<WorldSnapshot>('world.snapshot', {
        radius: get().worldRadius,
        centerX: cx,
        centerZ: cz,
        dimension: p.dimension,
      });
      set((s) => ({ world, worldVersion: s.worldVersion + 1, droppedItems: world.droppedItems ?? s.droppedItems }));
      void clientAssets.ensureBlockModels(world.palette.map((item) => item.id));
    } catch {}
    get().focusCameraOn(x, y, z);
    soundManager.playEvent('minecraft:entity.enderman.teleport', { volume: 0.55 });
    get().pushToast('info', `已传送至玩家坐标 (${Math.round(x)}, ${Math.round(y)}, ${Math.round(z)})`);
  },

  login: async (username, password, yggdrasilUrl, serverOverride) => {
    try {
      const srv = ((serverOverride || '').trim() || gatewayClient.getServer() || get().activeServer || DEFAULT_DIRECT_SERVER).trim();
      if (srv && srv !== gatewayClient.getServer()) {
        gatewayClient.setServer(srv);
        set({ activeServer: srv });
        gatewayClient.reconnect();
      }
      let res: AuthLoginResult & { accounts?: SavedAccountSummary[] };
      if (gatewayClient.isDirectMode()) {
        res = await gatewayClient.call<AuthLoginResult>('auth.login', {
          username,
          password,
          ...(yggdrasilUrl ? { yggdrasilUrl } : {}),
        });
        if (res.ok && res.session && res.accessToken) {
          res.accounts = upsertDirectAccount({
            accessToken: res.accessToken,
            ...(res.clientToken ? { clientToken: res.clientToken } : {}),
            uuid: res.session.uuid,
            name: res.session.name,
            skinUrl: res.session.skinUrl ?? null,
            yggdrasilUrl: res.yggdrasilUrl ?? yggdrasilUrl,
            updatedAt: Date.now(),
          });
        }
      } else {
        const { guestId } = getOrCreateGuestIdentity();
        const httpRes = await fetch(appPath('api/auth/login'), {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-wmp-guest-id': guestId,
            ...(srv ? { 'x-wmp-server': srv } : {}),
          },
          credentials: 'same-origin',
          body: JSON.stringify({
            username,
            password,
            ...(yggdrasilUrl ? { yggdrasilUrl } : {}),
          }),
        });
        res = await parseJsonResponse<AuthLoginResult & { accounts?: SavedAccountSummary[] }>(
          httpRes,
          '当前为纯静态站点且处于离线预览模式，无后端登录接口；请先选择真实 MC 服务器（如 mc.huyil.cn:7017）后再登录',
        );
      }
      if (Array.isArray(res.accounts)) set({ savedAccounts: res.accounts });
      if (res.ok && res.session) {
        authExplicitlyLoggedOut = false;
        authRestoreAttempted = true;
        const hasSaved = Boolean(res.hasSavedLocation);
        const info: AuthInfoResult = {
          yggdrasilUrl: get().authInfo?.yggdrasilUrl ?? null,
          serverBound: Boolean(get().authInfo?.serverBound),
          loggedIn: true,
          spectator: false,
          isOp: Boolean(res.session.isOp ?? res.player?.isOp),
          opLevel: res.session.opLevel ?? res.player?.opLevel ?? 0,
          hasSavedLocation: hasSaved,
          uuid: res.session.uuid,
          name: res.session.name,
          skinUrl: res.session.skinUrl,
        };
        set({
          authInfo: info,
          ...(res.player ? { player: res.player } : {}),
          ...(hasSaved && res.spawn
            ? { worldCenter: { x: Math.floor(res.spawn.x), z: Math.floor(res.spawn.z), dimension: res.spawn.dimension } }
            : {}),
        });
        if (get().enteredWorld) {
          await get().refreshAll();
          if (hasSaved && res.spawn) {
            get().focusCameraOn(res.spawn.x, res.spawn.y, res.spawn.z);
            get().pushToast('success', `已登录并定位：${res.session.name}`);
          } else {
            get().pushToast('success', `已登录：${res.session.name}（无服务器存档坐标，未自动传送）`);
          }
        } else {
          get().pushToast('success', `已添加账号：${res.session.name}`);
        }
      }
      return res;
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },

  logout: async () => {
    try {
      authExplicitlyLoggedOut = true;
      let res: { ok: boolean; info?: AuthInfoResult; player?: PlayerState };
      if (gatewayClient.isDirectMode()) {
        res = await gatewayClient.call<{ ok: boolean; info?: AuthInfoResult; player?: PlayerState }>('auth.logout');
        setActiveDirectAccount('');
        set({ savedAccounts: getDirectAccountSummaries() });
      } else {
        const { guestId } = getOrCreateGuestIdentity();
        const srv = gatewayClient.getServer();
        const httpRes = await fetch(appPath('api/auth/logout'), {
          method: 'POST',
          headers: { 'x-wmp-guest-id': guestId, ...(srv ? { 'x-wmp-server': srv } : {}) },
          credentials: 'same-origin',
        });
        res = await parseJsonResponse<{ ok: boolean; info?: AuthInfoResult; player?: PlayerState }>(
          httpRes,
          '当前为纯静态站点，无后端登出接口',
        );
      }
      set((s) => ({
        authInfo: res.info ?? (s.authInfo ? { ...s.authInfo, loggedIn: false, uuid: undefined, name: undefined, skinUrl: null } : null),
        player: res.player ?? s.player,
        worldCenter: null,
      }));
      await get().refreshAll();
      get().pushToast('info', '已退出皮肤站账号');
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  openChat: (initial = '') => set({ chatOpen: true, chatDraft: initial }),

  closeChat: () => set({ chatOpen: false, chatDraft: '' }),

  sendChat: async (message) => {
    const trimmed = message.trim();
    if (!trimmed) return;
    try {
      await gatewayClient.call('chat.send', { message: trimmed });
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  pushToast: (level, message) => {
    const id = ++toastSeq;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, level, message }] }));
    window.setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 3600);
  },

  pushClientLog: (level, source, message, detail) => {
    const entry: ClientLogEntry = {
      id: ++clientLogSeq,
      ts: Date.now(),
      level,
      source,
      message,
      ...(detail ? { detail } : {}),
    };
    set((s) => ({ clientLogs: [entry, ...s.clientLogs].slice(0, 200) }));
  },

  clearClientLogs: () => set({ clientLogs: [] }),

  init: async () => {
    if (storeInitialized) return;
    storeInitialized = true;

    clientAssets.subscribe(() => {
      set((s) => ({ assetVersion: s.assetVersion + 1 }));
    });
    void clientAssets.load();

    gatewayClient.onStatus((connected) => {
      const wasConnected = get().connected;
      set({ connected });
      if (connected && !wasConnected) {
        void clientAssets.ensureLoaded();
        if (!get().world) void get().refreshAll();
      }
    });
    gatewayClient.onEvent((event, payload) => {
      if (event === 'server.status') {
        set({ handshake: payload as ServerHandshake });
      } else if (event === 'world.delta') {
        const cur = get().world;
        if (cur) {
          const delta = payload as WorldDelta;
          noteAuthoritativeDelta(delta);
          const nextWorld = applyWorldDelta(cur, delta);
          set({ world: nextWorld, worldVersion: get().worldVersion + 1 });
          void clientAssets.ensureBlockModels(nextWorld.palette.map((p) => p.id));
        }
      } else if (event === 'world.entities') {
        pendingEntitiesPayload = Array.isArray(payload) ? (payload as DroppedItem[]) : [];
        if (entitiesDebounceTimer !== null) window.clearTimeout(entitiesDebounceTimer);
        entitiesDebounceTimer = window.setTimeout(() => {
          entitiesDebounceTimer = null;
          if (pendingEntitiesPayload !== null) {
            set({ droppedItems: pendingEntitiesPayload });
            pendingEntitiesPayload = null;
          }
        }, 260);
      } else if (event === 'world.mobs') {
        pendingMobsPayload = Array.isArray(payload) ? (payload as WorldMobEntity[]) : [];
        if (mobsThrottleTimer === null) {
          mobsThrottleTimer = window.setTimeout(() => {
            mobsThrottleTimer = null;
            if (pendingMobsPayload !== null) {
              set({ mobs: pendingMobsPayload });
              pendingMobsPayload = null;
            }
          }, 60);
        }
      } else if (event === 'world.players') {
        set({ onlinePlayers: Array.isArray(payload) ? (payload as OnlinePlayerAvatar[]) : [] });
      } else if (event === 'menu.updated') {
        set({ activeMachine: payload as MachineMenuState });
      } else if (event === 'player.updated') {
        set({ player: payload as PlayerState });
      } else if (event === 'ae2.updated') {
        set({ ae2: payload as AeNetworkStatus });
      } else if (event === 'quests.updated') {
        set({ quests: payload as QuestBookData });
      } else if (event === 'chat.message' && payload) {
        const msg = payload as ChatMessage;
        set((s) => ({ chatMessages: [...s.chatMessages.slice(-99), msg] }));
      } else if (event === 'player.teleported' && payload) {
        const tp = payload as PlayerTeleportEvent;
        const cx = Math.floor(tp.x);
        const cz = Math.floor(tp.z);
        set((s) => ({
          worldCenter: { x: cx, z: cz, dimension: tp.dimension },
          player: s.player ? { ...s.player, position: { x: tp.x, y: tp.y, z: tp.z }, dimension: tp.dimension } : s.player,
        }));
        void gatewayClient
          .call<WorldSnapshot>('world.snapshot', {
            radius: get().worldRadius,
            centerX: cx,
            centerZ: cz,
            dimension: tp.dimension,
          })
          .then((world) => {
            set((s) => ({ world, worldVersion: s.worldVersion + 1, droppedItems: world.droppedItems ?? s.droppedItems }));
            void clientAssets.ensureBlockModels(world.palette.map((p) => p.id));
            void soundManager.load(get().handshake?.mcVersion || '1.21.1');
            get().focusCameraOn(tp.x, tp.y, tp.z);
          })
          .catch(() => {});
        soundManager.playEvent('minecraft:entity.enderman.teleport', { volume: 0.65 });
        get().pushToast('info', `已传送至 (${Math.round(tp.x)}, ${Math.round(tp.y)}, ${Math.round(tp.z)})`);
      } else if (event === 'toast' && payload?.message) {
        get().pushToast(payload.level || 'info', String(payload.message));
      }
    });
    gatewayClient.connect();
    await get().refreshAll();
  },

  refreshAll: async () => {
    if (refreshInflight) return refreshInflight;
    const epoch = refreshEpoch;
    const stale = () => epoch !== refreshEpoch;
    refreshInflight = (async () => {
      try {
        set({ loading: !get().world, error: null });
        // Fetch fast core state first so 3D island renders immediately
        const radius = get().worldRadius;
        const center = get().worldCenter;
        const snapParams: Record<string, unknown> = { radius };
        if (center) {
          snapParams.centerX = center.x;
          snapParams.centerZ = center.z;
          if (center.dimension) snapParams.dimension = center.dimension;
        }
        // Wave 1 (core startup batch — coalesced into 1 WS batch packet in direct mode)
        const [handshake, world, player, authInfo] = await Promise.all([
          gatewayClient.call<ServerHandshake>('server.handshake'),
          gatewayClient.call<WorldSnapshot>('world.snapshot', snapParams),
          gatewayClient.call<PlayerState>('player.state'),
          gatewayClient.call<AuthInfoResult>('auth.info').catch(() => null),
        ]);
        // A server switch happened while this batch was in flight: drop the stale result.
        if (stale()) return;
        set((s) => ({
          loading: false,
          handshake,
          world,
          worldVersion: s.worldVersion + 1,
          droppedItems: world.droppedItems ?? [],
          player,
          ...(authInfo ? { authInfo } : {}),
        }));
        void clientAssets.ensureBlockModels(world.palette.map((p) => p.id));
        void soundManager.load(get().handshake?.mcVersion || '1.21.1');

        // Wave 2 (secondary panels batch — avoids cross-province burst congestion)
        const [ae2, quests, chatHistory, initialMobs] = await Promise.all([
          gatewayClient.call<AeNetworkStatus>('ae2.status'),
          gatewayClient.call<QuestBookData>('quests.book'),
          gatewayClient.call<ChatMessage[]>('chat.history').catch(() => []),
          gatewayClient.call<WorldMobEntity[]>('world.mobs').catch(() => null),
        ]);
        set({
          ae2,
          quests,
          ...(Array.isArray(initialMobs) ? { mobs: initialMobs } : {}),
          ...(Array.isArray(chatHistory) ? { chatMessages: chatHistory } : {}),
        });

        // Auto-restore login session once per load (localStorage vault in direct mode, HttpOnly cookie in gateway mode)
        if (authInfo && !authInfo.loggedIn && !authRestoreAttempted && !authExplicitlyLoggedOut) {
          authRestoreAttempted = true;
          const restorePromise: Promise<(AuthLoginResult & { restored?: boolean }) | null> = gatewayClient.isDirectMode()
            ? (() => {
                const activeAcc = getActiveDirectAccount();
                if (!activeAcc) return Promise.resolve(null);
                return gatewayClient
                  .call<AuthLoginResult & { restored?: boolean; refreshed?: boolean }>('auth.restore', {
                    accessToken: activeAcc.accessToken,
                    ...(activeAcc.clientToken ? { clientToken: activeAcc.clientToken } : {}),
                    uuid: activeAcc.uuid,
                    name: activeAcc.name,
                    ...(activeAcc.yggdrasilUrl ? { yggdrasilUrl: activeAcc.yggdrasilUrl } : {}),
                  })
                  .then((r) => {
                    if (r?.ok && r.session && r.refreshed && r.accessToken) {
                      const list = upsertDirectAccount({
                        accessToken: r.accessToken,
                        clientToken: r.clientToken ?? activeAcc.clientToken,
                        uuid: r.session.uuid,
                        name: r.session.name,
                        skinUrl: r.session.skinUrl ?? activeAcc.skinUrl,
                        yggdrasilUrl: r.yggdrasilUrl ?? activeAcc.yggdrasilUrl,
                        updatedAt: Date.now(),
                      });
                      set({ savedAccounts: list });
                    }
                    return r;
                  })
                  .catch(() => null);
              })()
            : (() => {
                const srv = gatewayClient.getServer();
                const { guestId } = getOrCreateGuestIdentity();
                return fetch(appPath('api/auth/restore'), {
                  method: 'POST',
                  headers: { 'x-wmp-guest-id': guestId, ...(srv ? { 'x-wmp-server': srv } : {}) },
                  credentials: 'same-origin',
                }).then((r) => (r.ok && (r.headers.get('content-type') || '').includes('application/json') ? r.json() : null));
              })();

          restorePromise
            .then((restored) => {
              if (!restored?.ok || !restored.restored || !restored.session) return;
              const hasSaved = Boolean(restored.hasSavedLocation);
              set((s) => ({
                authInfo: {
                  yggdrasilUrl: s.authInfo?.yggdrasilUrl ?? null,
                  serverBound: Boolean(s.authInfo?.serverBound),
                  loggedIn: true,
                  hasSavedLocation: hasSaved,
                  uuid: restored.session!.uuid,
                  name: restored.session!.name,
                  skinUrl: restored.session!.skinUrl,
                },
                ...(restored.player ? { player: restored.player } : {}),
                ...(hasSaved && restored.spawn
                  ? { worldCenter: { x: Math.floor(restored.spawn.x), z: Math.floor(restored.spawn.z), dimension: restored.spawn.dimension } }
                  : {}),
              }));
              void gatewayClient
                .call<QuestBookData>('quests.book')
                .then((q) => set({ quests: q }))
                .catch(() => {});
              if (hasSaved && restored.spawn) {
                const sp = restored.spawn;
                void gatewayClient
                  .call<WorldSnapshot>('world.snapshot', {
                    radius: get().worldRadius,
                    centerX: Math.floor(sp.x),
                    centerZ: Math.floor(sp.z),
                    dimension: sp.dimension,
                  })
                  .then((w) => {
                    set((s) => ({ world: w, worldVersion: s.worldVersion + 1, droppedItems: w.droppedItems ?? s.droppedItems }));
                    void clientAssets.ensureBlockModels(w.palette.map((p) => p.id));
                  })
                  .catch(() => {});
                get().focusCameraOn(sp.x, sp.y, sp.z);
              }
              get().pushToast('success', `已自动恢复皮肤站登录：${restored.session.name}`);
            })
            .catch(() => {});
        }

        // Load full 48k recipe catalog asynchronously without blocking 3D world startup
        if (!get().catalog || get().catalog?.packId !== handshake.packId) {
          const srv = gatewayClient.getServer();
          const directBase = gatewayClient.getDirectHttpBase();
          const applyCat = (catalog: RecipeCatalog | null) => {
            if (!catalog?.items) return;
            const indexed = indexCatalog(catalog);
            set({ catalog, ...indexed });
          };
          if (directBase) {
            fetch(`${directBase}/catalog`)
              .then((r) => (r.ok ? r.json() : null))
              .then((cat: RecipeCatalog | null) => {
                if (cat?.items) applyCat(cat);
                else return gatewayClient.call<RecipeCatalog>('recipes.catalog').then(applyCat);
              })
              .catch(() => {
                void gatewayClient.call<RecipeCatalog>('recipes.catalog').then(applyCat).catch(() => {});
              });
          } else {
            fetch(appPath('api/catalog'), srv ? { headers: { 'x-wmp-server': srv } } : undefined)
              .then((r) => (r.ok ? r.json() : null))
              .then(applyCat)
              .catch(() => {});
          }
        }
      } catch (err) {
        // Pending RPCs from the previous server are rejected with "Switching server" by reconnect();
        // never surface that as an error state or let it clobber the new server's loading state.
        if (stale()) return;
        set({ loading: false, error: err instanceof Error ? err.message : String(err) });
      } finally {
        if (!stale()) refreshInflight = null;
      }
    })();
    return refreshInflight;
  },

  togglePanel: (panel, force) => {
    set((s) => {
      const nextVal = force !== undefined ? force : !s.ui[panel];
      const nextUi = { ...s.ui, [panel]: nextVal };
      if (panel === 'ae2') {
        const nextZ = nextVal ? s.topZIndex + 1 : s.ae2Window.zIndex;
        return {
          ui: nextUi,
          topZIndex: nextVal ? nextZ : s.topZIndex,
          ae2Window: { ...s.ae2Window, open: nextVal, zIndex: nextZ },
          ...(force === undefined ? { ae2DirectTerminal: false } : {}),
        };
      }
      if ((panel === 'quests' || panel === 'keybindings' || panel === 'login') && nextVal) {
        for (const k of ['quests', 'keybindings', 'login'] as const) {
          if (k !== panel) nextUi[k] = false;
        }
        return { ui: nextUi };
      }
      return { ui: nextUi };
    });
  },

  focusWindow: (id) => {
    set((s) => {
      const nextZ = s.topZIndex + 1;
      if (id === 'ae2') {
        return { topZIndex: nextZ, ae2Window: { ...s.ae2Window, zIndex: nextZ } };
      }
      if (id === 'ae2-pattern-access') {
        return { topZIndex: nextZ, ae2PatternAccessWindow: { ...s.ae2PatternAccessWindow, zIndex: nextZ } };
      }
      if (id === 'ae2-cpu') {
        return { topZIndex: nextZ, ae2CpuWindow: { ...s.ae2CpuWindow, zIndex: nextZ } };
      }
      if (id === 'ae2-craft-req') {
        return { topZIndex: nextZ, ae2CraftReqWindow: { ...s.ae2CraftReqWindow, zIndex: nextZ } };
      }
      if (s.openFluxWindows.some((f) => f.id === id)) {
        return { topZIndex: nextZ, openFluxWindows: s.openFluxWindows.map((f) => (f.id === id ? { ...f, zIndex: nextZ } : f)) };
      }
      const nextMachines = s.openMachines.map((m) => (m.id === id ? { ...m, zIndex: nextZ } : m));
      const focused = nextMachines.find((m) => m.id === id);
      return {
        topZIndex: nextZ,
        openMachines: nextMachines,
        activeMachine: focused ? focused.menu : s.activeMachine,
      };
    });
  },

  moveWindow: (id, x, y) => {
    set((s) => {
      if (id === 'ae2') {
        return { ae2Window: { ...s.ae2Window, x, y } };
      }
      if (id === 'ae2-pattern-access') {
        return { ae2PatternAccessWindow: { ...s.ae2PatternAccessWindow, x, y } };
      }
      if (id === 'ae2-cpu') {
        return { ae2CpuWindow: { ...s.ae2CpuWindow, x, y } };
      }
      if (id === 'ae2-craft-req') {
        return { ae2CraftReqWindow: { ...s.ae2CraftReqWindow, x, y } };
      }
      if (s.openFluxWindows.some((f) => f.id === id)) {
        return { openFluxWindows: s.openFluxWindows.map((f) => (f.id === id ? { ...f, x, y } : f)) };
      }
      return { openMachines: s.openMachines.map((m) => (m.id === id ? { ...m, x, y } : m)) };
    });
  },

  setHoveredWindowId: (id) => set({ hoveredWindowId: id }),

  setHoveredInvItem: (id) => set({ hoveredInvItem: id }),

  dropInventoryItem: async (itemId, count, pos) => {
    try {
      const curPlayer = get().player;
      const playerFallbackPos = !!pos && !!curPlayer
        && Math.abs(pos.x - curPlayer.position.x) < 0.05
        && Math.abs(pos.z - curPlayer.position.z) < 0.05
        && Math.abs(pos.y - (curPlayer.position.y + 0.6)) < 0.05;
      const dropPos = pos && !playerFallbackPos ? pos : undefined;
      const player = await gatewayClient.call<PlayerState>('player.dropItem', {
        itemId,
        count,
        ...(dropPos ? { x: dropPos.x, y: dropPos.y, z: dropPos.z } : {}),
      });
      set({ player });
      soundManager.playEvent('minecraft:entity.item.pickup', { volume: 0.45 });
      get().pushToast('info', `已丢弃 ${count}x ${getLocalizedNameFromMap(itemId, get().itemMap)}`);
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  fetchServerPresets: async () => {
    const builtin: PresetServerConfig[] = [
      {
        id: 'mc-huyil-7017',
        name: '远程服务器（mc.huyil.cn:7017）',
        address: 'mc.huyil.cn:7017',
        packId: 'webmodpacks',
        description: '单人测试远程映射端口 (192.168.50.40)',
        isDefault: true,
      },
    ];
    if (gatewayClient.isDirectMode() && isRemoteHttpsHost()) {
      if (get().serverPresets.length === 0) set({ serverPresets: builtin });
      return;
    }
    try {
      const resp = await fetch(appPath('api/servers'));
      if (!resp.ok || !(resp.headers.get('content-type') || '').includes('application/json')) {
        if (get().serverPresets.length === 0) set({ serverPresets: builtin });
        return;
      }
      const json = (await resp.json()) as { ok?: boolean; presets?: PresetServerConfig[] };
      if (json.ok && Array.isArray(json.presets) && json.presets.length > 0) {
        set({ serverPresets: json.presets });
      } else if (get().serverPresets.length === 0) {
        set({ serverPresets: builtin });
      }
    } catch {
      if (get().serverPresets.length === 0) set({ serverPresets: builtin });
    }
  },

  fetchSavedAccounts: async () => {
    if (gatewayClient.isDirectMode()) {
      set({ savedAccounts: getDirectAccountSummaries() });
      return;
    }
    try {
      const resp = await fetch(appPath('api/auth/accounts'), { credentials: 'same-origin' });
      if (!resp.ok || !(resp.headers.get('content-type') || '').includes('application/json')) {
        set({ savedAccounts: getDirectAccountSummaries() });
        return;
      }
      const json = (await resp.json()) as { ok?: boolean; accounts?: SavedAccountSummary[] };
      if (json.ok && Array.isArray(json.accounts)) {
        set({ savedAccounts: json.accounts });
      }
    } catch {
      set({ savedAccounts: getDirectAccountSummaries() });
    }
  },

  switchSavedAccount: async (uuid, serverOverride) => {
    const srv = ((serverOverride || '').trim() || gatewayClient.getServer() || get().activeServer || DEFAULT_DIRECT_SERVER).trim();
    if (gatewayClient.isDirectMode() || (srv && srv.toLowerCase() !== 'mock')) {
      const rec = getDirectAccountByUuid(uuid);
      if (rec) {
        if (srv && srv !== gatewayClient.getServer()) {
          gatewayClient.setServer(srv);
          set({ activeServer: srv });
          gatewayClient.reconnect();
        }
        try {
          const json = await gatewayClient.call<AuthLoginResult & { refreshed?: boolean }>('auth.restore', {
            accessToken: rec.accessToken,
            ...(rec.clientToken ? { clientToken: rec.clientToken } : {}),
            uuid: rec.uuid,
            name: rec.name,
            ...(rec.yggdrasilUrl ? { yggdrasilUrl: rec.yggdrasilUrl } : {}),
          });
          if (json.ok && json.session) {
            const list = json.refreshed && json.accessToken
              ? upsertDirectAccount({
                  accessToken: json.accessToken,
                  clientToken: json.clientToken ?? rec.clientToken,
                  uuid: json.session.uuid,
                  name: json.session.name,
                  skinUrl: json.session.skinUrl ?? rec.skinUrl,
                  yggdrasilUrl: json.yggdrasilUrl ?? rec.yggdrasilUrl,
                  updatedAt: Date.now(),
                })
              : setActiveDirectAccount(uuid);
            set((s) => ({
              savedAccounts: list,
              authInfo: {
                yggdrasilUrl: s.authInfo?.yggdrasilUrl ?? null,
                serverBound: Boolean(s.authInfo?.serverBound),
                loggedIn: true,
                spectator: false,
                isOp: Boolean(json.session!.isOp ?? json.player?.isOp),
                opLevel: json.session!.opLevel ?? json.player?.opLevel ?? 0,
                hasSavedLocation: Boolean(json.hasSavedLocation),
                uuid: json.session!.uuid,
                name: json.session!.name,
                skinUrl: json.session!.skinUrl,
              },
              ...(json.player ? { player: json.player } : {}),
            }));
            get().pushToast('success', `已切换账号：${json.session.name}`);
            if (get().enteredWorld) await get().refreshAll();
          } else {
            get().pushToast('error', json.error || '切换账号失败');
          }
        } catch (e) {
          get().pushToast('error', e instanceof Error ? e.message : String(e));
        }
        return;
      }
    }
    const { guestId } = getOrCreateGuestIdentity();
    try {
      const resp = await fetch(appPath('api/auth/switch'), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-wmp-guest-id': guestId, ...(srv ? { 'x-wmp-server': srv } : {}) },
        credentials: 'same-origin',
        body: JSON.stringify({ uuid }),
      });
      const json = await parseJsonResponse<AuthLoginResult & { accounts?: SavedAccountSummary[] }>(
        resp,
        '当前为纯静态站点，无后端账号切换接口；请使用直连 MC 服务器',
      );
      if (Array.isArray(json.accounts)) set({ savedAccounts: json.accounts });
      if (json.ok && json.session) {
        set((s) => ({
          authInfo: {
            yggdrasilUrl: s.authInfo?.yggdrasilUrl ?? null,
            serverBound: Boolean(s.authInfo?.serverBound),
            loggedIn: true,
            spectator: false,
            isOp: Boolean(json.session!.isOp ?? json.player?.isOp),
            opLevel: json.session!.opLevel ?? json.player?.opLevel ?? 0,
            hasSavedLocation: Boolean(json.hasSavedLocation),
            uuid: json.session!.uuid,
            name: json.session!.name,
            skinUrl: json.session!.skinUrl,
          },
          ...(json.player ? { player: json.player } : {}),
        }));
        get().pushToast('success', `已切换账号：${json.session.name}`);
        if (get().enteredWorld) await get().refreshAll();
      } else {
        get().pushToast('error', json.error || '切换账号失败');
      }
    } catch (e) {
      get().pushToast('error', e instanceof Error ? e.message : String(e));
    }
  },

  refreshSavedAccount: async (uuid, serverOverride) => {
    const srv = ((serverOverride || '').trim() || gatewayClient.getServer() || get().activeServer || DEFAULT_DIRECT_SERVER).trim();
    if (gatewayClient.isDirectMode() || (srv && srv.toLowerCase() !== 'mock')) {
      const rec = getDirectAccountByUuid(uuid);
      if (rec) {
        try {
          const json = await gatewayClient.call<AuthLoginResult & { refreshed?: boolean }>('auth.restore', {
            accessToken: rec.accessToken,
            ...(rec.clientToken ? { clientToken: rec.clientToken } : {}),
            uuid: rec.uuid,
            name: rec.name,
            ...(rec.yggdrasilUrl ? { yggdrasilUrl: rec.yggdrasilUrl } : {}),
          });
          if (json.ok && json.session) {
            const list = upsertDirectAccount({
              accessToken: json.accessToken ?? rec.accessToken,
              clientToken: json.clientToken ?? rec.clientToken,
              uuid: json.session.uuid,
              name: json.session.name,
              skinUrl: json.session.skinUrl ?? rec.skinUrl,
              yggdrasilUrl: json.yggdrasilUrl ?? rec.yggdrasilUrl,
              updatedAt: Date.now(),
            });
            set((s) => ({
              savedAccounts: list,
              authInfo: {
                yggdrasilUrl: s.authInfo?.yggdrasilUrl ?? null,
                serverBound: Boolean(s.authInfo?.serverBound),
                loggedIn: true,
                spectator: false,
                isOp: Boolean(json.session!.isOp ?? json.player?.isOp),
                opLevel: json.session!.opLevel ?? json.player?.opLevel ?? 0,
                hasSavedLocation: Boolean(json.hasSavedLocation),
                uuid: json.session!.uuid,
                name: json.session!.name,
                skinUrl: json.session!.skinUrl,
              },
              ...(json.player ? { player: json.player } : {}),
            }));
            get().pushToast('success', `已更新登录信息：${json.session.name}`);
          } else {
            get().pushToast('error', json.error || '更新登录信息失败，可能凭证已过期');
          }
        } catch (e) {
          get().pushToast('error', e instanceof Error ? e.message : String(e));
        }
        return;
      }
    }
    const { guestId } = getOrCreateGuestIdentity();
    try {
      const resp = await fetch(appPath('api/auth/refresh'), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-wmp-guest-id': guestId, ...(srv ? { 'x-wmp-server': srv } : {}) },
        credentials: 'same-origin',
        body: JSON.stringify({ uuid }),
      });
      const json = await parseJsonResponse<AuthLoginResult & { accounts?: SavedAccountSummary[] }>(
        resp,
        '当前为纯静态站点，无后端账号刷新接口；请使用直连 MC 服务器',
      );
      if (Array.isArray(json.accounts)) set({ savedAccounts: json.accounts });
      if (json.ok && json.session) {
        set((s) => ({
          authInfo: {
            yggdrasilUrl: s.authInfo?.yggdrasilUrl ?? null,
            serverBound: Boolean(s.authInfo?.serverBound),
            loggedIn: true,
            spectator: false,
            isOp: Boolean(json.session!.isOp ?? json.player?.isOp),
            opLevel: json.session!.opLevel ?? json.player?.opLevel ?? 0,
            hasSavedLocation: Boolean(json.hasSavedLocation),
            uuid: json.session!.uuid,
            name: json.session!.name,
            skinUrl: json.session!.skinUrl,
          },
          ...(json.player ? { player: json.player } : {}),
        }));
        get().pushToast('success', `已更新登录信息：${json.session.name}`);
      } else {
        get().pushToast('error', json.error || '更新登录信息失败，可能凭证已过期');
      }
    } catch (e) {
      get().pushToast('error', e instanceof Error ? e.message : String(e));
    }
  },

  removeSavedAccount: async (uuid, serverOverride) => {
    if (gatewayClient.isDirectMode()) {
      const next = removeDirectAccount(uuid);
      set((s) => ({
        savedAccounts: next,
        ...(s.authInfo?.uuid === uuid
          ? { authInfo: s.authInfo ? { ...s.authInfo, loggedIn: false, uuid: undefined, name: undefined, skinUrl: null, isOp: false, opLevel: 0 } : null }
          : {}),
      }));
      get().pushToast('info', '已移除该账号');
      return;
    }
    const { guestId } = getOrCreateGuestIdentity();
    const srv = (serverOverride ?? gatewayClient.getServer()).trim();
    try {
      const resp = await fetch(appPath('api/auth/remove'), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-wmp-guest-id': guestId, ...(srv ? { 'x-wmp-server': srv } : {}) },
        credentials: 'same-origin',
        body: JSON.stringify({ uuid }),
      });
      const json = await parseJsonResponse<{ ok?: boolean; accounts?: SavedAccountSummary[] }>(
        resp,
        '当前为纯静态站点，无后端账号移除接口',
      );
      if (Array.isArray(json.accounts)) set({ savedAccounts: json.accounts });
      if (get().authInfo?.uuid === uuid) {
        set((s) => ({ authInfo: s.authInfo ? { ...s.authInfo, loggedIn: false, uuid: undefined, name: undefined, skinUrl: null, isOp: false, opLevel: 0 } : null }));
      }
      get().pushToast('info', '已移除该账号');
    } catch (e) {
      get().pushToast('error', e instanceof Error ? e.message : String(e));
    }
  },

  enterWorld: async (serverAddress) => {
    const target = (serverAddress ?? gatewayClient.getServer()).trim();
    // Retry session restore every time we enter from the portal (first attempt may race the socket).
    authRestoreAttempted = false;
    set({ enteredWorld: true });
    if (target && target !== gatewayClient.getServer()) {
      await get().switchServer(target);
    } else {
      await get().refreshAll();
    }
  },

  returnToPortal: () => {
    set({ enteredWorld: false });
    void get().fetchSavedAccounts();
    void get().fetchServerPresets();
  },

  switchServer: async (address) => {
    const next = address.trim();
    // Invalidate any refresh still running for the previous server before reconnecting.
    refreshEpoch++;
    refreshInflight = null;
    gatewayClient.setServer(next || null);
    authRestoreAttempted = false;
    set({
      activeServer: next,
      loading: true,
      error: null,
      handshake: null,
      world: null,
      player: null,
      authInfo: null,
      ae2: null,
      quests: null,
      openMachines: [],
      activeMachine: null,
      createFilterModal: null,
      createFilterEmbedded: {},
      catalog: null,
      worldCenter: null,
    });
    gatewayClient.reconnect();
    await get().refreshAll();
    void get().fetchServerPresets();
  },

  closeModals: () => {
    set((s) => ({
      activeMachine: null,
      openMachines: [],
      openFluxWindows: [],
      createFilterModal: null,
      createFilterEmbedded: {},
      ae2Window: { ...s.ae2Window, open: false },
      ae2PatternAccessWindow: { ...s.ae2PatternAccessWindow, open: false },
      ae2CpuWindow: { ...s.ae2CpuWindow, open: false },
      ae2CraftReqWindow: { ...s.ae2CraftReqWindow, open: false },
      ui: { ...s.ui, ae2: false, quests: false, keybindings: false, login: false, serverList: false, adminOps: false },
    }));
  },

  closeWindowAtCursor: () => {
    const s = get();
    if (s.createFilterModal) {
      set({ createFilterModal: null });
      return;
    }
    // 1. Blocking modals (quests / keybindings / login / serverList / adminOps) close first
    if (s.ui.quests || s.ui.keybindings || s.ui.login || s.ui.serverList || s.ui.adminOps) {
      set({ ui: { ...s.ui, quests: false, keybindings: false, login: false, serverList: false, adminOps: false } });
      return;
    }
    // 2. If cursor is hovering a floating window, close that specific window
    if (s.hoveredWindowId) {
      if (s.hoveredWindowId === 'ae2' && s.ae2Window.open) {
        s.togglePanel('ae2', false);
        set({ hoveredWindowId: null });
        return;
      }
      if (s.hoveredWindowId === 'ae2-pattern-access' && s.ae2PatternAccessWindow.open) {
        s.toggleAe2PatternAccess(false);
        set({ hoveredWindowId: null });
        return;
      }
      if (s.hoveredWindowId === 'ae2-cpu' && s.ae2CpuWindow.open) {
        s.toggleAe2CpuWindow(false);
        set({ hoveredWindowId: null });
        return;
      }
      if (s.hoveredWindowId === 'ae2-craft-req' && s.ae2CraftReqWindow.open) {
        s.closeAe2CraftReq();
        set({ hoveredWindowId: null });
        return;
      }
      if (s.openFluxWindows.some((f) => f.id === s.hoveredWindowId)) {
        s.closeFlux(s.hoveredWindowId);
        set({ hoveredWindowId: null });
        return;
      }
      if (s.openMachines.some((m) => m.id === s.hoveredWindowId)) {
        s.closeMachine(s.hoveredWindowId);
        set({ hoveredWindowId: null });
        return;
      }
    }
    // 3. Otherwise close highest-zIndex floating window
    const candidates: Array<{ id: string; z: number }> = [];
    if (s.ae2Window.open) candidates.push({ id: 'ae2', z: s.ae2Window.zIndex });
    if (s.ae2PatternAccessWindow.open) candidates.push({ id: 'ae2-pattern-access', z: s.ae2PatternAccessWindow.zIndex });
    if (s.ae2CpuWindow.open) candidates.push({ id: 'ae2-cpu', z: s.ae2CpuWindow.zIndex });
    if (s.ae2CraftReqWindow.open) candidates.push({ id: 'ae2-craft-req', z: s.ae2CraftReqWindow.zIndex });
    for (const f of s.openFluxWindows) candidates.push({ id: f.id, z: f.zIndex });
    for (const m of s.openMachines) candidates.push({ id: m.id, z: m.zIndex });
    if (candidates.length > 0) {
      candidates.sort((a, b) => b.z - a.z);
      const top = candidates[0].id;
      if (top === 'ae2') s.togglePanel('ae2', false);
      else if (top === 'ae2-pattern-access') s.toggleAe2PatternAccess(false);
      else if (top === 'ae2-cpu') s.toggleAe2CpuWindow(false);
      else if (top === 'ae2-craft-req') s.closeAe2CraftReq();
      else if (top.startsWith('flux:')) s.closeFlux(top);
      else s.closeMachine(top);
      return;
    }
    // 4. Finally close JEI recipe popover if open
    if (s.jeiSelectedItem) {
      set({ jeiSelectedItem: null });
    }
  },

  openJeiRecipe: (itemId, tab = 'recipes') => {
    set((s) => ({ jeiSelectedItem: itemId || null, jeiTab: tab, ui: { ...s.ui, jei: true } }));
  },

  toggleBookmark: (itemId) => {
    set((s) => {
      const exists = s.bookmarks.includes(itemId);
      const next = exists ? s.bookmarks.filter((x) => x !== itemId) : [itemId, ...s.bookmarks].slice(0, 36);
      try { localStorage.setItem('wmp_bookmarks_v2', JSON.stringify(next)); } catch {}
      return { bookmarks: next };
    });
  },

  fillCraftingFromRecipe: (recipe) => {
    const inv = get().player?.inventory ?? {};
    const remaining = new Map<string, number>();
    const grid: Array<CraftingSlotItem | null> = Array(9).fill(null);

    const placeItem = (slotIdx: number, id: string | null) => {
      if (!id) {
        grid[slotIdx] = null;
        return;
      }
      if (!remaining.has(id)) remaining.set(id, inv[id] ?? 0);
      const avail = remaining.get(id) ?? 0;
      if (avail > 0) {
        remaining.set(id, avail - 1);
        grid[slotIdx] = { itemId: id, ghost: false };
      } else {
        grid[slotIdx] = { itemId: id, ghost: true };
      }
    };

    if (recipe.grid && recipe.grid.length > 0) {
      for (let i = 0; i < Math.min(9, recipe.grid.length); i++) {
        const spec = recipe.grid[i];
        const alts = [spec?.item, ...(spec?.alternatives ?? [])].filter(Boolean) as string[];
        const picked = alts.find((a) => (remaining.has(a) ? remaining.get(a)! : inv[a] ?? 0) > 0) ?? alts[0] ?? null;
        placeItem(i, picked);
      }
    } else {
      let idx = 0;
      for (const inp of recipe.inputs) {
        const alts = [inp.item, ...(inp.alternatives ?? [])].filter(Boolean) as string[];
        for (let c = 0; c < inp.count && idx < 9; c++) {
          const picked = alts.find((a) => (remaining.has(a) ? remaining.get(a)! : inv[a] ?? 0) > 0) ?? alts[0] ?? null;
          placeItem(idx++, picked);
        }
      }
    }
    set((s) => ({
      craftingGrid: grid,
      ui: { ...s.ui, workbenchDock: true },
    }));
    void get().refreshCraftPreview();
    get().pushToast('info', '已填充至底部工作台（缺货槽位标记为虚影）');
  },

  setCraftingSlot: (idx, slot) => {
    set((s) => {
      const next = [...s.craftingGrid];
      next[idx] = slot;
      return { craftingGrid: next };
    });
    void get().refreshCraftPreview();
  },

  clearCraftingGrid: () => set({ craftingGrid: Array(9).fill(null), craftPreview: null }),

  refreshCraftPreview: async () => {
    const grid = get().craftingGrid;
    const hasAny = grid.some(Boolean);
    const hasGhost = grid.some((s) => s?.ghost);
    if (!hasAny || hasGhost) {
      set({ craftPreview: null });
      return;
    }
    const rawGrid = grid.map((s) => (s ? s.itemId : null));
    try {
      const preview = await gatewayClient.call<CraftPreviewResult>('recipes.preview', { grid: rawGrid });
      // Ignore stale response if grid changed while awaiting
      const cur = get().craftingGrid.map((s) => (s ? s.itemId : null));
      if (JSON.stringify(cur) === JSON.stringify(rawGrid)) {
        set({ craftPreview: preview });
      }
    } catch {
      set({ craftPreview: null });
    }
  },

  setMode: async (mode) => {
    const player = await gatewayClient.call<PlayerState>('player.setMode', { mode });
    set({ player });
  },

  setCreative: async (creative) => {
    const auth = get().authInfo;
    if (!auth?.loggedIn) {
      get().pushToast('info', '临时访客无法切换创造模式，请先登录皮肤站账号');
      return;
    }
    if (!auth.isOp && !get().player?.isOp) {
      get().pushToast('error', '需要服务器 OP 权限才能切换创造模式');
      return;
    }
    try {
      const player = await gatewayClient.call<PlayerState>('player.setCreative', { creative });
      set({ player });
      get().pushToast('success', creative ? '已切换至创造模式（无限放置 / 中键吸取 / JEI 取物）' : '已切换回生存模式');
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  creativeGive: async (itemId, opts, legacyBindHotbar) => {
    const count = typeof opts === 'number' ? opts : opts?.count ?? 64;
    const bindHotbar = typeof opts === 'number' ? Boolean(legacyBindHotbar) : Boolean(opts?.bindHotbar);
    const dropOnGround = typeof opts === 'number' ? false : Boolean(opts?.dropOnGround);
    try {
      const player = await gatewayClient.call<PlayerState>('player.give', {
        itemId,
        count,
        bindHotbar,
        dropOnGround,
      });
      set({ player });
      const label = getLocalizedNameFromMap(itemId, get().itemMap);
      get().pushToast('success', dropOnGround ? `已丢出 ${count}x ${label}` : `已放入背包：${label}`);
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  setWorldRadius: async (radius) => {
    const clamped = Math.max(16, Math.min(WORLD_RADIUS_MAX, radius));
    set({ worldRadius: clamped });
    try {
      const center = get().worldCenter;
      const params: Record<string, unknown> = { radius: clamped };
      if (center) {
        params.centerX = center.x;
        params.centerZ = center.z;
        if (center.dimension) params.dimension = center.dimension;
      }
      const world = await gatewayClient.call<WorldSnapshot>('world.snapshot', params);
      set((s) => ({ world, worldVersion: s.worldVersion + 1, droppedItems: world.droppedItems ?? s.droppedItems }));
      void clientAssets.ensureBlockModels(world.palette.map((p) => p.id));
      get().pushToast('info', `已加载视野半径 ${clamped} 格 (${world.size[0]}×${world.size[2]})`);
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  setHoverPos: (pos) => set({ hoverPos: pos }),

  pickBlockAt: async (x, y, z) => {
    const { world, player, itemMap } = get();
    if (!world || !player) return;
    const [sx, sy, sz] = world.size;
    const lx = x - world.origin.x;
    const ly = y - world.origin.y;
    const lz = z - world.origin.z;
    if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) return;
    const st = world.palette[world.blocks[lx + sx * (lz + sz * ly)]];
    if (!st || st.id === 'minecraft:air') return;
    const itemId = st.id;
    const label = getLocalizedNameFromMap(itemId, itemMap);
    try {
      const nextPlayer = await gatewayClient.call<PlayerState>('player.pickBlock', { itemId });
      set({ player: nextPlayer });
      if (nextPlayer.hotbar[nextPlayer.selectedHotbar] === itemId) {
        get().pushToast('info', `已选取：${label} → 热栏 #${nextPlayer.selectedHotbar + 1}`);
      } else {
        get().pushToast('info', `背包中没有 ${label}（切换创造模式可直接吸取）`);
      }
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  selectHotbar: async (slot) => {
    try {
      const player = await gatewayClient.call<PlayerState>('player.selectHotbar', { slot });
      set({ player });
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  setHotbarSlot: async (slot, itemId) => {
    const player = await gatewayClient.call<PlayerState>('player.setHotbarSlot', { slot, itemId });
    set({ player });
  },

  equipInventoryItem: async (itemId) => {
    const player = get().player;
    if (!player) return;
    const existingIdx = player.hotbar.indexOf(itemId);
    if (existingIdx >= 0) {
      await get().selectHotbar(existingIdx);
      return;
    }
    const emptyIdx = player.hotbar.findIndex((id) => !id);
    if (emptyIdx >= 0) {
      await get().setHotbarSlot(emptyIdx, itemId);
      await get().selectHotbar(emptyIdx);
      return;
    }
    await get().setHotbarSlot(player.selectedHotbar, itemId);
  },

  placeBlock: async (x, y, z, face, facing, explicitFacing, optimistic) => {
    const auth = get().authInfo;
    if (!canEditWorldAt(auth, x, z, get().world?.dimension)) {
      get().pushToast('info', worldEditDeniedMessage(auth));
      return;
    }
    const targetKey = `${x},${y},${z}`;
    let applied: AppliedOptimisticEdit[] | null = null;
    let predictedId: string | null = null;
    if (optimistic) {
      // smartRightClick already predicted the block while world.use was in flight.
      applied = optimistic.preApplied ?? null;
      predictedId = applied ? get().world?.palette[applied[0]?.newIndex ?? 0]?.id ?? null : null;
    } else {
      const cur = get();
      const itemId = heldItemIdOf(cur.player);
      if (cur.world && itemId) {
        const axis = face === 'east' || face === 'west' ? { x: 1, y: 0, z: 0 } : face === 'up' ? { x: 0, y: 1, z: 0 } : face === 'down' ? { x: 0, y: -1, z: 0 } : face === 'north' ? { x: 0, y: 0, z: -1 } : face === 'south' ? { x: 0, y: 0, z: 1 } : { x: 0, y: 0, z: 0 };
        const predicted = predictOptimisticPlacement({
          world: cur.world,
          clicked: { x: x - axis.x, y: y - axis.y, z: z - axis.z },
          target: { x, y, z },
          face,
          facing,
          itemId,
        });
        if (predicted) {
          applied = applyOptimisticEditsToStore([{ x, y, z, state: predicted, blockEntity: null }]);
          if (applied) predictedId = predicted.id;
        }
      }
    }
    if (predictedId) soundManager.playBlockSound(predictedId, 'place', { position: { x: x + 0.5, y: y + 0.5, z: z + 0.5 } });
    try {
      const res = await gatewayClient.call<any>('world.place', {
        x,
        y,
        z,
        face,
        ...(facing ? { facing } : {}),
        ...(explicitFacing ? { explicitFacing: true } : {}),
      });
      if (res?.player) set({ player: res.player });
      const placedId = String(res?.state?.id ?? predictedId ?? 'minecraft:stone');
      if (!predictedId) soundManager.playBlockSound(placedId, 'place', { position: { x: x + 0.5, y: y + 0.5, z: z + 0.5 } });
      // If the authoritative delta did not touch our predicted cell, the server placed the block
      // elsewhere (or consumed the click); drop the optimistic block once the delta is in.
      if (applied) reconcilePredictedPlacement(applied, targetKey, typeof res?.revision === 'number' ? res.revision : undefined);
      if (res?.chunkTicking === false && Date.now() - lastUnloadedChunkHintTs > 30000) {
        lastUnloadedChunkHintTs = Date.now();
        get().pushToast('info', '当前区块未常加载，红石/流体/机器刻可能暂停 — 请在游戏内用 FTB Chunks 强加载该区块');
      }
    } catch (err) {
      rollbackOptimisticEditsInStore(applied);
      logCaughtClientError(get, 'store:placeBlock', err);
    }
  },

  breakBlock: async (x, y, z, opts) => {
    const auth = get().authInfo;
    if (!canEditWorldAt(auth, x, z, get().world?.dimension)) {
      get().pushToast('info', worldEditDeniedMessage(auth));
      return [];
    }
    // Optimistic local removal: the target (and every previewed Ultimine target) turns to air
    // before the RPC is sent, so the chunk remesh and the follow-up raycast see the new state.
    const optimisticTargets: Vec3[] = [];
    const seen = new Set<string>();
    const pushTarget = (p: Vec3) => {
      const key = vecKey(p);
      if (seen.has(key)) return;
      seen.add(key);
      optimisticTargets.push({ x: p.x, y: p.y, z: p.z });
    };
    pushTarget({ x, y, z });
    if (opts?.ultimine && opts.optimisticPositions?.length) {
      for (const p of opts.optimisticPositions) pushTarget(p);
    }
    let brokenId = 'minecraft:stone';
    const w = get().world;
    if (w) {
      const [sx, sy, sz] = w.size;
      const lx = x - w.origin.x, ly = y - w.origin.y, lz = z - w.origin.z;
      if (lx >= 0 && lx < sx && ly >= 0 && ly < sy && lz >= 0 && lz < sz) {
        brokenId = w.palette[w.blocks[lx + sx * (lz + sz * ly)]]?.id ?? 'minecraft:stone';
      }
    }
    const applied = applyOptimisticEditsToStore(optimisticTargets.map((p) => ({ x: p.x, y: p.y, z: p.z, state: null, blockEntity: null })));
    soundManager.playBlockSound(brokenId, 'break', { position: { x: x + 0.5, y: y + 0.5, z: z + 0.5 } });
    try {
      const res = await gatewayClient.call<any>('world.break', {
        x,
        y,
        z,
        ...(opts?.face ? { face: opts.face } : {}),
        ...(opts?.ultimine ? { ultimine: true } : {}),
      });
      if (res?.player) set({ player: res.player });
      const actualBroken: Vec3[] = Array.isArray(res?.brokenPositions) ? (res.brokenPositions as Vec3[]) : optimisticTargets;
      // Reconcile: optimistically removed cells the server did not actually break (protected
      // targets, tool broke mid-vein, …) come back until the authoritative state says otherwise.
      if (applied && Array.isArray(res?.brokenPositions)) {
        const brokenKeys = new Set(actualBroken.map(vecKey));
        const restore = applied.filter((a) => !brokenKeys.has(`${a.x},${a.y},${a.z}`));
        if (restore.length > 0) rollbackOptimisticEditsInStore(restore);
      }
      return actualBroken;
    } catch (err) {
      rollbackOptimisticEditsInStore(applied);
      logCaughtClientError(get, 'store:breakBlock', err);
      return [];
    }
  },

  useBlock: async (x, y, z, face, shift) => {
    const auth = get().authInfo;
    if (!canEditWorldAt(auth, x, z, get().world?.dimension)) {
      get().pushToast('info', worldEditDeniedMessage(auth));
      return false;
    }
    try {
      // Create filters: right-clicking a filter-bearing block opens the filter GUI; holding a List Filter
      // and right-clicking a block without a filter GUI opens the held filter item's configuration.
      // Filter hosts are always block entities; skipping the probe for plain blocks saves one RTT per
      // click. Create blocks are still probed when their BE summary has not arrived yet.
      const worldNow = get().world;
      const clickedId = worldNow ? getBlockIdAt(worldNow, x, y, z) : null;
      const mayHostFilter = Boolean(worldNow?.blockEntities[`${x},${y},${z}`]) || Boolean(clickedId?.startsWith('create'));
      if (mayHostFilter && (await get().createFilterOpenBlock(x, y, z, face))) return true;
      if (isListFilterId(heldItemIdOf(get().player)) && (await get().createFilterOpenHeld())) return true;
      const res = await gatewayClient.call<WorldUseResult & { player?: PlayerState }>('world.use', {
        x,
        y,
        z,
        face,
        ...(shift ? { shift: true } : {}),
      });
      if (res.player) set({ player: res.player });
      if (res.blockEntity) {
        const beSummary = res.blockEntity;
        set((s) => {
          if (!s.world) return {};
          return {
            world: {
              ...s.world,
              blockEntities: { ...s.world.blockEntities, [`${x},${y},${z}`]: beSummary },
            },
            worldVersion: s.worldVersion + 1,
          };
        });
        const jade = get().jade;
        if (jade && jade.pos.x === x && jade.pos.y === y && jade.pos.z === z) {
          set({ jade: { ...jade, blockEntity: beSummary } });
        }
      }
      if ((res as any)?.chunkTicking === false && Date.now() - lastUnloadedChunkHintTs > 30000) {
        lastUnloadedChunkHintTs = Date.now();
        get().pushToast('info', '当前区块未常加载，红石/流体/机器刻可能暂停 — 请在游戏内用 FTB Chunks 强加载该区块');
      }
      if (res.action === 'open_crafting') {
        set((s) => ({ ui: { ...s.ui, workbenchDock: true } }));
        return true;
      } else if (res.action === 'open_ae2_pattern_access') {
        get().toggleAe2PatternAccess(true);
        void get().refreshAe2PatternProviders();
        return true;
      } else if (res.action === 'open_ae2') {
        const ae2 = await gatewayClient.call<AeNetworkStatus>('ae2.status');
        set({
          ae2,
          ae2DirectTerminal: true,
          ...(res.initialMode ? { ae2Mode: res.initialMode } : {}),
        });
        get().togglePanel('ae2', true);
        return true;
      } else if (res.action === 'open_flux' && res.flux) {
        const flux = res.flux;
        const winId = `flux:${flux.pos.x},${flux.pos.y},${flux.pos.z}`;
        set((s) => {
          const nextZ = s.topZIndex + 1;
          const existing = s.openFluxWindows.find((w) => w.id === winId);
          const nextFlux = existing
            ? s.openFluxWindows.map((w) => (w.id === winId ? { ...w, state: flux, zIndex: nextZ } : w))
            : [
                ...s.openFluxWindows,
                {
                  id: winId,
                  state: flux,
                  x: 210 + (s.openFluxWindows.length % 5) * 28,
                  y: 78 + (s.openFluxWindows.length % 5) * 26,
                  zIndex: nextZ,
                },
              ];
          return { topZIndex: nextZ, openFluxWindows: nextFlux };
        });
        return true;
      } else if (res.action === 'open_menu' && res.menu) {
        const m = res.menu;
        const winId = `${m.pos.x},${m.pos.y},${m.pos.z}${m.face ? `:${m.face}` : ''}`;
        set((s) => {
          const nextZ = s.topZIndex + 1;
          const existing = s.openMachines.find((w) => w.id === winId);
          const nextMachines = existing
            ? s.openMachines.map((w) => (w.id === winId ? { ...w, menu: m, zIndex: nextZ } : w))
            : [
                ...s.openMachines,
                {
                  id: winId,
                  menu: m,
                  x: 190 + (s.openMachines.length % 5) * 32,
                  y: 66 + (s.openMachines.length % 5) * 28,
                  zIndex: nextZ,
                },
              ];
          return {
            topZIndex: nextZ,
            openMachines: nextMachines,
            activeMachine: m,
            ui: { ...s.ui, workbenchDock: true, quests: false, keybindings: false, login: false },
          };
        });
        return true;
      } else if (res.action === 'interacted') {
        if (res.message) get().pushToast('info', res.message);
        return true;
      }
      return false;
    } catch (err) {
      logCaughtClientError(get, 'store:useBlock', err);
      return true;
    }
  },

  getCreateScroll: async (x, y, z) => {
    try {
      const res = await gatewayClient.call<{ items?: CreateScrollItem[] }>('world.createScrollGet', { x, y, z });
      return Array.isArray(res?.items) ? res.items : [];
    } catch (err) {
      logCaughtClientError(get, 'store:getCreateScroll', err, false);
      return [];
    }
  },

  setCreateScroll: async (x, y, z, index, value) => {
    try {
      const res = await gatewayClient.call<{ ok?: boolean; item?: CreateScrollItem; chunkTicking?: boolean }>(
        'world.createScrollSet',
        { x, y, z, index, value },
      );
      if (res?.chunkTicking === false && Date.now() - lastUnloadedChunkHintTs > 30000) {
        lastUnloadedChunkHintTs = Date.now();
        get().pushToast('info', '当前区块未常加载，红石/流体/机器刻可能暂停 — 请在游戏内用 FTB Chunks 强加载该区块');
      }
      return res?.ok && res.item ? res.item : null;
    } catch (err) {
      logCaughtClientError(get, 'store:setCreateScroll', err, false);
      return null;
    }
  },

  createFilterOpenBlock: async (x, y, z, face) => {
    try {
      const res = await createFilterRpc<CreateFilterBlockState>('create.filterGet', {
        x,
        y,
        z,
        ...(face ? { face } : {}),
      });
      if (!res?.supported || !Array.isArray(res.slots) || res.slots.length === 0) return false;
      const menu = res.menu;
      if (menu && menuHasVisibleContent(menu)) {
        // Dual-purpose host (e.g. Create Basin): keep the container GUI and dock the filter panel beside it.
        const winId = `${menu.pos.x},${menu.pos.y},${menu.pos.z}${menu.face ? `:${menu.face}` : ''}`;
        const filterState: CreateFilterModalState = {
          kind: 'block',
          x,
          y,
          z,
          blockId: res.blockId ?? menu.blockId ?? '',
          title: res.title ?? menu.title,
          slots: res.slots,
          embeddedMachineId: winId,
          face: menu.face ?? face,
        };
        set((s) => {
          const nextZ = s.topZIndex + 1;
          const existing = s.openMachines.find((w) => w.id === winId);
          const nextMachines = existing
            ? s.openMachines.map((w) => (w.id === winId ? { ...w, menu, zIndex: nextZ } : w))
            : [
                ...s.openMachines,
                {
                  id: winId,
                  menu,
                  x: 190 + (s.openMachines.length % 5) * 32,
                  y: 66 + (s.openMachines.length % 5) * 28,
                  zIndex: nextZ,
                },
              ];
          return {
            topZIndex: nextZ,
            openMachines: nextMachines,
            activeMachine: menu,
            createFilterEmbedded: { ...s.createFilterEmbedded, [winId]: filterState },
            createFilterModal: s.createFilterModal?.kind === 'item' ? s.createFilterModal : null,
            ui: { ...s.ui, workbenchDock: true, quests: false, keybindings: false, login: false },
            ...(res.player ? { player: res.player } : {}),
          };
        });
        return true;
      }
      set({
        createFilterModal: {
          kind: 'block',
          x,
          y,
          z,
          blockId: res.blockId ?? '',
          title: res.title,
          slots: res.slots,
          face,
        },
        ...(res.player ? { player: res.player } : {}),
      });
      return true;
    } catch (err) {
      logCaughtClientError(get, 'store:createFilterOpenBlock', err, false);
      return false;
    }
  },

  createFilterOpenHeld: async () => {
    try {
      const res = await createFilterRpc<CreateFilterItemState>('create.filterItemGet', {});
      if (!res?.supported || !Array.isArray(res.slots)) return false;
      set({
        createFilterModal: {
          kind: 'item',
          x: 0,
          y: 0,
          z: 0,
          itemId: res.itemId ?? 'create:filter',
          title: res.title,
          slots: res.slots,
          blacklist: !!res.blacklist,
          respectNbt: !!res.respectNbt,
        },
        ...(res.player ? { player: res.player } : {}),
      });
      return true;
    } catch (err) {
      logCaughtClientError(get, 'store:createFilterOpenHeld', err, false);
      return false;
    }
  },

  createFilterClose: (machineId) => {
    if (!machineId) {
      set({ createFilterModal: null });
      return;
    }
    set((s) => {
      if (!(machineId in s.createFilterEmbedded)) return {};
      const next = { ...s.createFilterEmbedded };
      delete next[machineId];
      return { createFilterEmbedded: next };
    });
  },

  createFilterRefresh: async (machineId) => {
    const target = machineId ? get().createFilterEmbedded[machineId] : get().createFilterModal;
    if (!target) return;
    try {
      if (target.kind === 'block') {
        const res = await createFilterRpc<CreateFilterBlockState>('create.filterGet', {
          x: target.x,
          y: target.y,
          z: target.z,
          ...(target.face ? { face: target.face } : {}),
        });
        if (!res?.supported || !Array.isArray(res.slots)) {
          get().pushToast('error', res?.reason ?? '该方块已不支持 Create 过滤器');
          if (machineId) get().createFilterClose(machineId);
          else set({ createFilterModal: null });
          return;
        }
        set((s) => {
          const cur = machineId ? s.createFilterEmbedded[machineId] : s.createFilterModal;
          if (!cur || cur.kind !== 'block') return {};
          const next: CreateFilterModalState = {
            ...cur,
            slots: res.slots ?? [],
            title: res.title ?? cur.title,
            blockId: res.blockId ?? cur.blockId,
          };
          return {
            ...(machineId
              ? { createFilterEmbedded: { ...s.createFilterEmbedded, [machineId]: next } }
              : { createFilterModal: next }),
            ...(res.player ? { player: res.player } : {}),
          };
        });
      } else {
        const res = await createFilterRpc<CreateFilterItemState>('create.filterItemGet', {});
        if (!res?.supported || !Array.isArray(res.slots)) {
          get().pushToast('error', res?.reason ?? '主手已不再持有可编辑的列表过滤器');
          set({ createFilterModal: null });
          return;
        }
        set((s) => {
          const cur = s.createFilterModal;
          if (!cur || cur.kind !== 'item') return {};
          return {
            createFilterModal: {
              ...cur,
              slots: res.slots ?? [],
              blacklist: !!res.blacklist,
              respectNbt: !!res.respectNbt,
              title: res.title ?? cur.title,
              itemId: res.itemId ?? cur.itemId,
            },
            ...(res.player ? { player: res.player } : {}),
          };
        });
      }
    } catch (err) {
      logCaughtClientError(get, 'store:createFilterRefresh', err);
    }
  },

  createFilterSetSlot: async (slot, payload, machineId) => {
    const m = machineId ? get().createFilterEmbedded[machineId] : get().createFilterModal;
    if (!m || m.kind !== 'block') return false;
    try {
      const res = await createFilterRpc<CreateFilterBlockState>('create.filterSet', {
        x: m.x,
        y: m.y,
        z: m.z,
        slot,
        ...payload,
      });
      if (!res?.ok || !Array.isArray(res.slots)) {
        get().pushToast('error', res?.reason ?? '设置过滤器失败');
        return false;
      }
      set((s) => {
        const cur = machineId ? s.createFilterEmbedded[machineId] : s.createFilterModal;
        if (!cur || cur.kind !== 'block' || cur.x !== m.x || cur.y !== m.y || cur.z !== m.z) {
          return res.player ? { player: res.player } : {};
        }
        const next: CreateFilterModalState = {
          ...cur,
          slots: res.slots ?? [],
          title: res.title ?? cur.title,
          blockId: res.blockId ?? cur.blockId,
        };
        return {
          ...(machineId
            ? { createFilterEmbedded: { ...s.createFilterEmbedded, [machineId]: next } }
            : { createFilterModal: next }),
          ...(res.player ? { player: res.player } : {}),
        };
      });
      // Keep the small 3D filter marker (world.blockEntities[*].filterItem) in sync immediately.
      if (res.marker !== undefined) {
        const marker = res.marker;
        set((s) => {
          if (!s.world) return {};
          const key = `${m.x},${m.y},${m.z}`;
          const prev = s.world.blockEntities[key];
          if (!marker?.itemId && !prev) return {};
          const next: BlockEntitySummary = { ...(prev ?? { type: res.blockId ?? 'create:filter_host' }) };
          if (marker?.itemId) {
            next.filterItem = marker.itemId;
            if (marker.count > 0) next.filterCount = marker.count;
            else delete next.filterCount;
          } else {
            delete next.filterItem;
            delete next.filterCount;
          }
          return {
            world: { ...s.world, blockEntities: { ...s.world.blockEntities, [key]: next } },
            worldVersion: s.worldVersion + 1,
          };
        });
      }
      return true;
    } catch (err) {
      logCaughtClientError(get, 'store:createFilterSetSlot', err);
      return false;
    }
  },

  createFilterItemSet: async (payload) => {
    const m = get().createFilterModal;
    if (!m || m.kind !== 'item') return false;
    try {
      const res = await createFilterRpc<CreateFilterItemState>('create.filterItemSet', { ...payload });
      if (!res?.ok || !Array.isArray(res.slots)) {
        get().pushToast('error', res?.reason ?? '设置列表过滤器失败');
        return false;
      }
      set((s) => {
        const cur = s.createFilterModal;
        if (!cur || cur.kind !== 'item') {
          return res.player ? { player: res.player } : {};
        }
        return {
          createFilterModal: {
            ...cur,
            slots: res.slots ?? [],
            blacklist: !!res.blacklist,
            respectNbt: !!res.respectNbt,
            title: res.title ?? cur.title,
            itemId: res.itemId ?? cur.itemId,
          },
          ...(res.player ? { player: res.player } : {}),
        };
      });
      return true;
    } catch (err) {
      logCaughtClientError(get, 'store:createFilterItemSet', err);
      return false;
    }
  },

  smartRightClick: async (x, y, z, nx, ny, nz, face, facing) => {
    const tx = x + nx;
    const ty = y + ny;
    const tz = z + nz;
    // Predict the placement before the sequential filter/use/place RPC chain starts, so a plain
    // right-click on ground shows the block immediately. If `world.use` turns out to consume the
    // click (GUI / interaction), the predicted block is rolled back right away.
    let preApplied: AppliedOptimisticEdit[] | null = null;
    const before = get();
    if (canEditWorld(before.authInfo) && before.world) {
      const itemId = heldItemIdOf(before.player);
      if (itemId) {
        const predicted = predictOptimisticPlacement({
          world: before.world,
          clicked: { x, y, z },
          target: { x: tx, y: ty, z: tz },
          face,
          facing,
          itemId,
        });
        if (predicted) {
          preApplied = applyOptimisticEditsToStore([{ x: tx, y: ty, z: tz, state: predicted, blockEntity: null }]);
        }
      }
    }
    const used = await get().useBlock(x, y, z, face);
    if (!used) {
      await get().placeBlock(tx, ty, tz, face, facing, undefined, preApplied ? { preApplied } : undefined);
    } else if (preApplied) {
      rollbackOptimisticEditsInStore(preApplied);
    }
  },

  inspectBlock: async (x, y, z) => {
    const toolId = heldItemIdOf(get().player) ?? '';
    try {
      const jade = await gatewayClient.call<JadeInspectResult>('world.inspect', { x, y, z });
      set({ jade });
      // Hovering already warms the mining cache, so the first click on a block knows its destroyTicks.
      if (jade?.state?.id && typeof jade.destroyTicks === 'number') {
        recordMiningInfo(jade.state.id, toolId, {
          destroyTicks: jade.destroyTicks,
          canHarvest: jade.canHarvest !== false,
          hardness: jade.hardness,
        });
      }
    } catch (err) {
      logCaughtClientError(get, 'store:inspectBlock', err, false);
    }
  },

  fetchInspect: async (x, y, z) => {
    const toolId = heldItemIdOf(get().player) ?? '';
    try {
      const info = await gatewayClient.call<JadeInspectResult>('world.inspect', { x, y, z });
      if (info?.state?.id && typeof info.destroyTicks === 'number') {
        recordMiningInfo(info.state.id, toolId, {
          destroyTicks: info.destroyTicks,
          canHarvest: info.canHarvest !== false,
          hardness: info.hardness,
        });
      }
      return info;
    } catch (err) {
      logCaughtClientError(get, 'store:fetchInspect', err, false);
      return null;
    }
  },

  previewUltimine: async (x, y, z, face) => {
    try {
      const res = await gatewayClient.call<UltiminePreviewResult>('world.ultiminePreview', { x, y, z, face });
      if (res?.shape && res.shape !== get().ultimineShape) {
        set({ ultimineShape: res.shape });
      }
      return res;
    } catch (err) {
      logCaughtClientError(get, 'store:previewUltimine', err, false);
      return null;
    }
  },

  clearJade: () => set({ jade: null }),

  pickupItem: async (entityId) => {
    try {
      const dropPos = get().droppedItems.find((d) => d.entityId === entityId);
      const res = await gatewayClient.call<WorldPickupResult & { player?: PlayerState }>('world.pickup', { entityId });
      set((s) => ({
        droppedItems: res.remaining ?? s.droppedItems.filter((d) => d.entityId !== entityId),
        player: res.player ?? s.player,
      }));
      if (res.picked?.length) {
        soundManager.playEvent('minecraft:entity.item.pickup', {
          volume: 0.7,
          ...(dropPos ? { position: { x: dropPos.x, y: dropPos.y, z: dropPos.z } } : {}),
        });
        const first = res.picked[0];
        get().pushToast('success', `拾取 ${first.count}x ${getLocalizedNameFromMap(first.itemId, get().itemMap)}`);
      }
      if (res.message) {
        get().pushToast(res.picked?.length ? 'info' : 'error', res.message);
      }
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  pickupInRange: async (x, y, z, radius) => {
    try {
      const res = await gatewayClient.call<WorldPickupResult & { player?: PlayerState }>('world.pickup', { x, y, z, radius });
      set((s) => ({
        droppedItems: res.remaining ?? s.droppedItems,
        player: res.player ?? s.player,
      }));
      const total = (res.picked ?? []).reduce((acc, p) => acc + p.count, 0);
      if (total > 0) {
        soundManager.playEvent('minecraft:entity.item.pickup', { volume: 0.7, position: { x, y, z } });
        get().pushToast('success', `范围收集 ${total} 个掉落物`);
        if (res.message) get().pushToast('info', res.message);
      } else if (res.message) get().pushToast('error', res.message);
      else get().pushToast('info', '光标附近范围内没有掉落物');
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  pickupAllDrops: async () => {
    try {
      const res = await gatewayClient.call<WorldPickupResult & { player?: PlayerState }>('world.pickup', { all: true });
      set((s) => ({
        droppedItems: res.remaining ?? [],
        player: res.player ?? s.player,
      }));
      const total = (res.picked ?? []).reduce((acc, p) => acc + p.count, 0);
      if (total > 0) {
        const pl = get().player?.position;
        soundManager.playEvent('minecraft:entity.item.pickup', {
          volume: 0.7,
          ...(pl ? { position: { x: pl.x, y: pl.y, z: pl.z } } : {}),
        });
        get().pushToast('success', `已一键拾取 ${total} 个掉落物`);
        if (res.message) get().pushToast('info', res.message);
      } else if (res.message) get().pushToast('error', res.message);
      else get().pushToast('info', '当前空岛附近没有掉落物');
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  openMachine: async (x, y, z) => {
    const auth = get().authInfo;
    if (!canEditWorldAt(auth, x, z, get().world?.dimension)) {
      get().pushToast('info', worldEditDeniedMessage(auth));
      return;
    }
    const menu = await gatewayClient.call<MachineMenuState>('menu.open', { x, y, z });
    const winId = `${menu.pos.x},${menu.pos.y},${menu.pos.z}${menu.face ? `:${menu.face}` : ''}`;
    set((s) => {
      const nextZ = s.topZIndex + 1;
      const existing = s.openMachines.find((w) => w.id === winId);
      const nextMachines = existing
        ? s.openMachines.map((w) => (w.id === winId ? { ...w, menu, zIndex: nextZ } : w))
        : [
            ...s.openMachines,
            {
              id: winId,
              menu,
              x: 190 + (s.openMachines.length % 5) * 32,
              y: 66 + (s.openMachines.length % 5) * 28,
              zIndex: nextZ,
            },
          ];
      return {
        topZIndex: nextZ,
        openMachines: nextMachines,
        activeMachine: menu,
        ui: { ...s.ui, workbenchDock: true },
      };
    });
  },

  updateMachineMenu: (id, menu) => {
    set((s) => ({
      openMachines: s.openMachines.map((w) => (w.id === id ? { ...w, menu } : w)),
      ...(s.activeMachine &&
      `${s.activeMachine.pos.x},${s.activeMachine.pos.y},${s.activeMachine.pos.z}${s.activeMachine.face ? `:${s.activeMachine.face}` : ''}` === id
        ? { activeMachine: menu }
        : {}),
    }));
  },

  transferMachine: async (params) => {
    const s = get();
    const targetWin = params.machineId
      ? s.openMachines.find((w) => w.id === params.machineId)
      : [...s.openMachines].sort((a, b) => b.zIndex - a.zIndex)[0];
    const cur = targetWin?.menu ?? s.activeMachine;
    if (!cur) return;
    const { machineId: _ignored, srcPos, ...rest } = params;
    try {
      const res = await gatewayClient.call<{
        menu: MachineMenuState;
        srcMenu?: MachineMenuState | null;
        player?: PlayerState;
      }>('menu.transfer', {
        x: cur.pos.x,
        y: cur.pos.y,
        z: cur.pos.z,
        ...(cur.face ? { face: cur.face } : {}),
        ...(srcPos ? { srcX: srcPos.x, srcY: srcPos.y, srcZ: srcPos.z } : {}),
        ...rest,
      });
      if (res.menu || res.srcMenu) {
        const dstWinId = res.menu ? `${res.menu.pos.x},${res.menu.pos.y},${res.menu.pos.z}${res.menu.face ? `:${res.menu.face}` : ''}` : null;
        const srcWinId = res.srcMenu ? `${res.srcMenu.pos.x},${res.srcMenu.pos.y},${res.srcMenu.pos.z}${res.srcMenu.face ? `:${res.srcMenu.face}` : ''}` : null;
        set((st) => ({
          openMachines: st.openMachines.map((w) => {
            if (dstWinId && w.id === dstWinId && res.menu) return { ...w, menu: res.menu };
            if (srcWinId && w.id === srcWinId && res.srcMenu) return { ...w, menu: res.srcMenu };
            return w;
          }),
          activeMachine: res.menu ?? st.activeMachine,
          player: res.player ?? st.player,
        }));
        soundManager.playEvent('minecraft:ui.button.click', { volume: 0.32 });
      } else if (res.player) {
        set({ player: res.player });
      }
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  closeMachine: (id) => {
    set((s) => {
      const next = id ? s.openMachines.filter((w) => w.id !== id) : [];
      const top = [...next].sort((a, b) => b.zIndex - a.zIndex)[0];
      let nextEmbedded = s.createFilterEmbedded;
      if (id) {
        if (id in nextEmbedded) {
          nextEmbedded = { ...nextEmbedded };
          delete nextEmbedded[id];
        }
      } else {
        nextEmbedded = {};
      }
      return {
        openMachines: next,
        activeMachine: top ? top.menu : null,
        createFilterEmbedded: nextEmbedded,
      };
    });
  },

  closeFlux: (id) => {
    set((s) => ({
      openFluxWindows: id ? s.openFluxWindows.filter((w) => w.id !== id) : [],
    }));
  },

  fluxAction: async (id, method, params) => {
    try {
      const next = await gatewayClient.call<FluxDeviceState>(method as any, params);
      if (next && next.available) {
        set((s) => ({
          openFluxWindows: s.openFluxWindows.map((w) => (w.id === id ? { ...w, state: next } : w)),
        }));
      }
      if (method !== 'flux.state') {
        get().pushToast('success', '通量网络配置已更新');
      }
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  craftRecipe: async (opts) => {
    try {
      const res = await gatewayClient.call<any>('recipes.craft', opts);
      if (res?.player) set({ player: res.player });
      if (res?.ok) {
        const first = res.crafted?.[0];
        if (first) {
          soundManager.playEvent('minecraft:entity.experience_orb.pickup', { volume: 0.55 });
          get().pushToast('success', `合成成功：${first.count}x ${getLocalizedNameFromMap(first.item, get().itemMap)}`);
        }
        void get().refreshCraftPreview();
        return true;
      }
      get().pushToast('error', res?.error || '合成失败');
      return false;
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
      return false;
    }
  },

  aeStore: async (itemId, amount) => {
    try {
      const ae2 = await gatewayClient.call<AeNetworkStatus>('ae2.store', {
        itemId,
        amount,
        directTerminal: get().ae2DirectTerminal,
      });
      const player = await gatewayClient.call<PlayerState>('player.state');
      set({ ae2, player });
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  aeExtract: async (itemId, amount) => {
    try {
      const ae2 = await gatewayClient.call<AeNetworkStatus>('ae2.extract', {
        itemId,
        amount,
        directTerminal: get().ae2DirectTerminal,
      });
      const player = await gatewayClient.call<PlayerState>('player.state');
      set({ ae2, player });
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  aeCraftPlan: async (itemId, amount) => gatewayClient.call<AeCraftPlan>('ae2.craftPlan', { itemId, amount }),

  aeCraftSubmit: async (planId, itemId, amount) => {
    try {
      const ae2 = await gatewayClient.call<AeNetworkStatus>('ae2.craftSubmit', { planId, itemId, amount });
      set({ ae2 });
      get().pushToast('success', `已提交 AE2 自动合成任务 (${amount}x)`);
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  aeCraftCancel: async (cpuId, toggleSuspend) => {
    try {
      const ae2 = await gatewayClient.call<AeNetworkStatus>('ae2.craftCancel', {
        cpuId,
        ...(toggleSuspend ? { toggleSuspend: true } : {}),
      });
      set({ ae2 });
      get().pushToast('info', toggleSuspend ? '已切换合成任务暂停/恢复状态' : '已取消合成任务');
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  getAe2Priority: async (pos) => {
    try {
      return await gatewayClient.call<AePriorityGetResult>('ae2.priorityGet', {
        x: pos.x,
        y: pos.y,
        z: pos.z,
      });
    } catch (err) {
      return { ok: false, priority: 0, error: err instanceof Error ? err.message : String(err) };
    }
  },

  setAe2Priority: async (pos, priority) => {
    try {
      return await gatewayClient.call<AePrioritySetResult>('ae2.prioritySet', {
        x: pos.x,
        y: pos.y,
        z: pos.z,
        priority,
      });
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },

  openAe2CraftReq: (itemId, defaultQty = 4) => {
    set((s) => {
      const nextZ = s.topZIndex + 1;
      return {
        topZIndex: nextZ,
        ae2CraftReqTarget: { itemId, defaultQty },
        ae2CraftReqWindow: { ...s.ae2CraftReqWindow, open: true, zIndex: nextZ },
      };
    });
  },

  closeAe2CraftReq: () => {
    set((s) => ({
      ae2CraftReqWindow: { ...s.ae2CraftReqWindow, open: false },
      ae2CraftReqTarget: null,
    }));
  },

  toggleAe2CpuWindow: (force) => {
    set((s) => {
      const nextOpen = force ?? !s.ae2CpuWindow.open;
      const nextZ = nextOpen ? s.topZIndex + 1 : s.ae2CpuWindow.zIndex;
      return {
        topZIndex: nextOpen ? nextZ : s.topZIndex,
        ae2CpuWindow: { ...s.ae2CpuWindow, open: nextOpen, zIndex: nextZ },
      };
    });
  },

  setAe2Mode: (mode) => set({ ae2Mode: mode }),

  toggleAe2PatternAccess: (force) => {
    set((s) => {
      const nextOpen = force ?? !s.ae2PatternAccessWindow.open;
      const nextZ = nextOpen ? s.topZIndex + 1 : s.ae2PatternAccessWindow.zIndex;
      return {
        topZIndex: nextOpen ? nextZ : s.topZIndex,
        ae2PatternAccessWindow: { ...s.ae2PatternAccessWindow, open: nextOpen, zIndex: nextZ },
      };
    });
    if (get().ae2PatternAccessWindow.open) {
      void get().refreshAe2PatternProviders();
    }
  },

  requestAe2Fill: (recipe) => {
    const isCraft = recipe.category === 'crafting' || recipe.category === 'stonecutting' || recipe.category === 'smithing';
    set((s) => ({
      ae2FillRequest: { seq: (s.ae2FillRequest?.seq ?? 0) + 1, recipe },
      ...(isCraft
        ? (s.ae2Mode === 'processing_pattern' ? { ae2Mode: 'crafting_pattern' as const } : {})
        : { ae2Mode: 'processing_pattern' as const }),
    }));
  },

  refreshAe2PatternProviders: async () => {
    try {
      const res = await gatewayClient.call<AePatternProvidersResponse>('ae2.patternProviders');
      set({ ae2PatternProviders: res?.providers ?? [] });
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  ae2PatternTransfer: async (params) => {
    try {
      const res = await gatewayClient.call<{
        providers?: AePatternProvidersResponse;
        ae2?: AeNetworkStatus;
        player?: PlayerState;
      }>('ae2.patternTransfer', params);
      set((s) => ({
        ae2PatternProviders: res.providers?.providers ?? s.ae2PatternProviders,
        ae2: res.ae2 ?? s.ae2,
        player: res.player ?? s.player,
      }));
      soundManager.playEvent('minecraft:ui.button.click', { volume: 0.35 });
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  ae2EncodePattern: async (params) => {
    try {
      const res = await gatewayClient.call<{
        ok: boolean;
        message?: string;
        ae2?: AeNetworkStatus;
        player?: PlayerState;
      }>('ae2.encodePattern', params);
      set((s) => ({
        ae2: res.ae2 ?? s.ae2,
        player: res.player ?? s.player,
      }));
      if (res.ok) {
        soundManager.playEvent('minecraft:entity.experience_orb.pickup', { volume: 0.55 });
        get().pushToast('success', res.message || '样板编写成功');
        if (get().ae2PatternAccessWindow.open) {
          void get().refreshAe2PatternProviders();
        }
        return true;
      }
      return false;
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
      return false;
    }
  },

  completeQuestCheckmark: async (questId, taskId) => {
    const quests = await gatewayClient.call<QuestBookData>('quests.completeCheckmark', { questId, taskId });
    set({ quests });
  },

  claimQuestReward: async (questId, rewardId) => {
    const res = await gatewayClient.call<{ book: QuestBookData; player: PlayerState }>('quests.claimReward', { questId, rewardId });
    set({ quests: res.book, player: res.player });
    get().pushToast('success', '奖励已发放至背包');
  },

  collectAllQuestRewards: async () => {
    try {
      const res = await gatewayClient.call<QuestCollectAllRewardsResult | QuestBookData>(
        'quests.collectAllRewards',
        {},
      );
      const book: QuestBookData | undefined = 'chapters' in res ? res : res.book;
      const player: PlayerState | undefined = 'chapters' in res ? undefined : res.player;
      set((s) => ({ quests: book ?? s.quests, player: player ?? s.player }));
      try {
        set({ quests: await gatewayClient.call<QuestBookData>('quests.book') });
      } catch {
        // 保留事件推送的任务书
      }
      if ('claimed' in res) {
        get().pushToast('success', res.claimed > 0 ? `已领取 ${res.claimed} 项任务奖励` : '没有可领取的任务奖励');
      } else {
        get().pushToast('success', '已一键领取所有可领取的任务奖励');
      }
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  claimEmergencyItems: async () => {
    try {
      const res = await gatewayClient.call<QuestEmergencyItemsResult | QuestBookData>(
        'quests.emergencyItems',
        {},
      );
      const book: QuestBookData | undefined = 'chapters' in res ? res : res.book;
      const player: PlayerState | undefined = 'chapters' in res ? undefined : res.player;
      set((s) => ({ quests: book ?? s.quests, player: player ?? s.player }));
      if ('ok' in res && !res.ok) {
        get().pushToast('error', res.error || '应急物品暂不可领取');
        return;
      }
      try {
        set({ quests: await gatewayClient.call<QuestBookData>('quests.book') });
      } catch {
        // 保留事件推送的任务书
      }
      const items = 'items' in res ? res.items : [];
      if (items.length === 0) {
        get().pushToast('success', '服务器未配置应急物品');
        return;
      }
      const names = items
        .slice(0, 3)
        .map((it) => `${it.item.split(':').pop()} ×${it.count}`)
        .join('、');
      get().pushToast('success', `已发放应急物品：${names}${items.length > 3 ? ' 等' : ''}`);
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },

  switchBridgeMode: async (mode) => {
    try {
      const res = await fetch(appPath('api/bridge/mode'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      const json = await parseJsonResponse<{ ok?: boolean; error?: string }>(
        res,
        '当前为纯静态站点，不支持切换网关桥接模式',
      );
      if (!json.ok) throw new Error(json.error || '切换失败');
      await get().refreshAll();
      get().pushToast('success', `桥接模式已切换为 ${mode.toUpperCase()}`);
    } catch (err) {
      get().pushToast('error', err instanceof Error ? err.message : String(err));
    }
  },
}));

gatewayClient.onClientLog((level, source, message, detail) => {
  useGameStore.getState().pushClientLog(level, source, message, detail);
});

if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    if (isClientErrorLogged(event.error)) return;
    useGameStore.getState().pushClientLog(
      'error',
      'window.error',
      event.message || 'Unhandled error',
      event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : undefined,
    );
  });
  window.addEventListener('unhandledrejection', (event) => {
    if (isClientErrorLogged(event.reason)) return;
    useGameStore.getState().pushClientLog(
      'error',
      'window.unhandledrejection',
      clientErrorMessage(event.reason),
      event.reason instanceof Error ? event.reason.stack : undefined,
    );
  });
}
