export type InteractionMode = 'place' | 'break' | 'use';

export interface ItemTooltipData {
  customName?: string;
  rarity?: 'COMMON' | 'UNCOMMON' | 'RARE' | 'EPIC';
  damage?: number;
  maxDamage?: number;
  maxStackSize?: number;
  enchantments?: Array<{ id: string; level: number }>;
  lore?: string[];
  lines?: string[];
  advancedLines?: string[];
  food?: { nutrition: number; saturation: number };
}

export interface EncodedPatternInfo {
  kind: 'crafting' | 'stonecutting' | 'smithing' | 'processing';
  isCrafting: boolean;
  primaryOutput: string;
  primaryCount: number;
  outputs: Array<{ id: string; count: number }>;
  inputs: Array<{ id: string; count: number }>;
}

export interface ItemStack {
  id: string;
  count: number;
  /** Optional serialized DataComponents / NBT snippet for tooltip display */
  components?: Record<string, unknown>;
  /** Optional rich tooltip data extracted from live MC server */
  tooltip?: ItemTooltipData;
  /** Optional decoded AE2 encoded pattern metadata */
  pattern?: EncodedPatternInfo;
  /** True for virtual entries mirrored from the bound, powered ME network (not physical inventory). */
  ae?: boolean;
  /** Create belt_connector first selected shaft position (when pending connection). */
  beltFirstShaft?: { x: number; y: number; z: number } | null;
}

export type PlayerControlMode = 'off' | 'follow' | 'firstPerson';

/** Authoritative state of the logged-in shadow player while a Web session is driving it. */
export interface PlayerControlState {
  controlling: boolean;
  mode: PlayerControlMode;
  uuid: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  dimension: string;
  moving: boolean;
  /** True when the entity stays controlled after arriving (persistent selection); false for one-shot commands. */
  selected?: boolean;
  arrived?: boolean;
  stuck?: boolean;
  onGround?: boolean;
  /** Last movement input sequence processed by the server (echoed for client prediction reconciliation). */
  seq?: number;
}

export interface PlayerControlResult {
  ok: boolean;
  controlling?: boolean;
  mode?: PlayerControlMode;
  arrived?: boolean;
  pathLength?: number;
  message?: string;
}

export interface PlayerState {
  uuid: string;
  name: string;
  onlineInGame: boolean;
  creative?: boolean;
  loggedIn?: boolean;
  spectator?: boolean;
  isOp?: boolean;
  opLevel?: number;
  guestName?: string;
  sessionId?: string;
  skinUrl?: string | null;
  teamName?: string | null;
  /** guest = temporary visitor, shadow = headless real ServerPlayer, proxy = FakePlayer bound to an online client. */
  executionMode?: 'guest' | 'shadow' | 'proxy' | string;
  realClientOnline?: boolean;
  /** True while this Web session is driving its shadow player entity. */
  controlling?: boolean;
  controlMode?: PlayerControlMode;
  mode: InteractionMode;
  selectedHotbar: number;
  /** 9 hotbar slots storing item IDs (or null) */
  hotbar: Array<string | null>;
  /** Aggregated inventory counts by item ID for fast UI & crafting */
  inventory: Record<string, number>;
  /** Unified web backpack view when available from live server: slots 0..35 main inventory + 36..62 ender chest (same storage, no distinction), followed by virtual `ae:true` entries when a powered ME network is bound */
  slots?: Array<ItemStack | null>;
  /** True when a bound ME network is online and receiving power, so virtual AE entries are live. */
  aeInventoryLinked?: boolean;
  /** Create belt_connector first selected shaft on the currently held item (for pending-connection particles). */
  beltFirstShaft?: { x: number; y: number; z: number } | null;
  dimension: string;
  position: { x: number; y: number; z: number };
  xpLevel: number;
}

export type AuthProvider = 'yggdrasil' | 'microsoft';

export interface SavedAccountSummary {
  uuid: string;
  name: string;
  skinUrl?: string | null;
  provider?: AuthProvider;
  yggdrasilUrl?: string;
  updatedAt?: number;
  active: boolean;
}

export interface AuthInfoResult {
  yggdrasilUrl: string | null;
  serverBound: boolean;
  microsoftAuthEnabled?: boolean;
  onlineMode?: boolean;
  allowGuestSpectator?: boolean;
  guestBuildEnabled?: boolean;
  guestBuildRadiusChunks?: number;
  guestBuildDimension?: string;
  guestBuildMinX?: number;
  guestBuildMaxX?: number;
  guestBuildMinZ?: number;
  guestBuildMaxZ?: number;
  loggedIn: boolean;
  provider?: AuthProvider;
  spectator?: boolean;
  isOp?: boolean;
  opLevel?: number;
  uuid?: string;
  name?: string;
  skinUrl?: string | null;
  hasSavedLocation?: boolean;
}

export interface AuthLoginResult {
  ok: boolean;
  error?: string;
  expired?: boolean;
  restored?: boolean;
  refreshed?: boolean;
  provider?: AuthProvider;
  accessToken?: string;
  clientToken?: string;
  refreshToken?: string;
  yggdrasilUrl?: string;
  hasSavedLocation?: boolean;
  session?: {
    uuid: string;
    name: string;
    skinUrl: string | null;
    provider?: AuthProvider;
    loggedIn: boolean;
    spectator?: boolean;
    isOp?: boolean;
    opLevel?: number;
  };
  spawn?: { x: number; y: number; z: number; dimension: string };
  player?: PlayerState;
}

export interface MsDeviceStartResult {
  ok: boolean;
  error?: string;
  flowId?: string;
  userCode?: string;
  verificationUri?: string;
  verificationUriComplete?: string;
  expiresIn?: number;
  interval?: number;
}

export interface MsDevicePollResult extends AuthLoginResult {
  status?: 'pending' | 'complete' | 'expired' | 'declined' | 'error';
  interval?: number;
}

export interface ChatMessage {
  id: string;
  sender: string;
  senderUuid?: string;
  text: string;
  kind: 'chat' | 'system' | 'command' | 'error';
  ts: number;
}

export interface PlayerTeleportEvent {
  x: number;
  y: number;
  z: number;
  dimension: string;
}
