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
  mode: InteractionMode;
  selectedHotbar: number;
  /** 9 hotbar slots storing item IDs (or null) */
  hotbar: Array<string | null>;
  /** Aggregated inventory counts by item ID for fast UI & crafting */
  inventory: Record<string, number>;
  /** Unified web backpack view when available from live server: slots 0..35 main inventory + 36..62 ender chest (same storage, no distinction) */
  slots?: Array<ItemStack | null>;
  dimension: string;
  position: { x: number; y: number; z: number };
  xpLevel: number;
}

export interface SavedAccountSummary {
  uuid: string;
  name: string;
  skinUrl?: string | null;
  yggdrasilUrl?: string;
  updatedAt?: number;
  active: boolean;
}

export interface AuthInfoResult {
  yggdrasilUrl: string | null;
  serverBound: boolean;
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
  hasSavedLocation?: boolean;
  session?: {
    uuid: string;
    name: string;
    skinUrl: string | null;
    loggedIn: boolean;
    spectator?: boolean;
    isOp?: boolean;
    opLevel?: number;
  };
  spawn?: { x: number; y: number; z: number; dimension: string };
  player?: PlayerState;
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
