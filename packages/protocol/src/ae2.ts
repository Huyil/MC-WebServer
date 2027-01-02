export type AeKeyKind = 'item' | 'fluid' | 'chemical' | 'energy' | 'source' | 'other';

export interface AeItemEntry {
  id: string;
  kind?: AeKeyKind;
  amount: number;
  craftable: boolean;
  /** Optional requestable pattern IDs */
  patternCount?: number;
  /** Decoded AE2 pattern metadata when this ME entry is an encoded pattern. */
  pattern?: import('./player.ts').EncodedPatternInfo;
}

export interface AeCpuJobEntry {
  itemId: string;
  kind?: AeKeyKind;
  active: number;
  stored: number;
  pending: number;
}

export interface AeCpuTaskNode {
  outputId: string;
  outputAmount: number;
  remaining: number;
  inputs: Array<{ id: string; amount: number; kind?: AeKeyKind }>;
}

export interface AeCpuStatus {
  id: string;
  name: string;
  storageBytes: number;
  coProcessors: number;
  busy: boolean;
  job?: {
    targetItem: string;
    targetAmount: number;
    craftedAmount: number;
    remainingAmount: number;
    elapsedMs: number;
    percent: number;
    suspended?: boolean;
    entries?: AeCpuJobEntry[];
    tasks?: AeCpuTaskNode[];
  };
}

export interface AeStorageBucket {
  usedBytes: number;
  totalBytes: number;
  usedTypes: number;
  totalTypes: number;
}

export interface AeCellSummary {
  itemId: string;
  kind?: AeKeyKind;
  usedBytes: number;
  totalBytes: number;
  usedTypes: number;
  totalTypes: number;
  metricsAvailable?: boolean;
}

export interface AeNetworkStatus {
  available: boolean;
  online: boolean;
  controllerPos?: { x: number; y: number; z: number };
  storedEnergyAe: number;
  maxEnergyAe: number;
  idlePowerUsageAe: number;
  avgInjectionAe?: number;
  avgUsageAe?: number;
  storedEnergyFe?: number;
  maxEnergyFe?: number;
  avgInjectionFe?: number;
  avgUsageFe?: number;
  usedChannels: number;
  maxChannels: number;
  usedItemBytes: number;
  totalItemBytes: number;
  usedItemTypes?: number;
  totalItemTypes?: number;
  storageByType?: {
    item: AeStorageBucket;
    fluid: AeStorageBucket;
    chemical: AeStorageBucket;
    energy?: AeStorageBucket;
    source?: AeStorageBucket;
    other?: AeStorageBucket;
  };
  cells?: AeCellSummary[];
  hasWirelessAccessPoint?: boolean;
  wirelessAccessPoints?: number;
  error?: string;
  directTerminal?: boolean;
  blankPatternCount?: number;
  items: AeItemEntry[];
  cpus: AeCpuStatus[];
}

export interface AePatternSlot {
  index: number;
  item: import('./player.ts').ItemStack | null;
}

export interface AePatternProviderEntry {
  id: string;
  groupName: string;
  iconId: string;
  pos?: { x: number; y: number; z: number };
  face?: string;
  isAssembler: boolean;
  slotCount: number;
  emptySlots: number;
  slots: AePatternSlot[];
}

export interface AePatternProvidersResponse {
  online: boolean;
  providers: AePatternProviderEntry[];
}

export interface AeTransferParams {
  itemId: string;
  amount: number;
}

export interface AeCraftPlanParams {
  itemId: string;
  amount: number;
}

export interface AePlanStep {
  itemId: string;
  needed: number;
  available: number;
  toCraft: number;
  missing: number;
}

export interface AeCraftRecipeStep {
  times: number;
  outputs: Array<{ id: string; kind?: AeKeyKind; amount: number }>;
  inputs: Array<{ id: string; kind?: AeKeyKind; amount: number }>;
}

export interface AeCraftPlan {
  planId: string;
  itemId: string;
  amount: number;
  canSubmit: boolean;
  bytesRequired: number;
  simulationMs: number;
  steps: AePlanStep[];
  /** ae2ct-style pattern dependency data for the pre-submit crafting tree. */
  recipes?: AeCraftRecipeStep[];
  missing: Array<{ itemId: string; amount: number }>;
}

export interface AeCraftSubmitParams {
  planId?: string;
  itemId: string;
  amount: number;
  cpuId?: string;
}

export interface AeCraftCancelParams {
  cpuId: string;
}

export interface AePriorityPos {
  x: number;
  y: number;
  z: number;
}

export interface AePriorityGetResult {
  ok: boolean;
  priority: number;
  error?: string;
}

export interface AePrioritySetParams extends AePriorityPos {
  priority: number;
}

export interface AePrioritySetResult {
  ok: boolean;
  priority?: number;
  error?: string;
}
