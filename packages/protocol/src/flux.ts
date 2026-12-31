import type { Vec3 } from './world.ts';

export type FluxDeviceType = 'PLUG' | 'POINT' | 'STORAGE' | 'CONTROLLER';
export type FluxSecurityLevel = 'PUBLIC' | 'ENCRYPTED' | 'PRIVATE';

export interface FluxNetworkStats {
  plugCount: number;
  pointCount: number;
  storageCount: number;
  controllerCount: number;
  energyInput: number;
  energyOutput: number;
  totalBuffer: number;
  totalEnergy: number;
  avgTickMicro: number;
  /** Last 6 seconds of network energy change, oldest first */
  energyChange?: number[];
}

export interface FluxConnectionSummary {
  pos: Vec3;
  dimension: string;
  deviceType: FluxDeviceType;
  customName: string;
  priority: number;
  limit: number;
  buffer: number;
  change: number;
  chunkLoaded: boolean;
  forcedLoading: boolean;
}

export interface FluxNetworkMember {
  uuid: string;
  name: string;
  access: 'OWNER' | 'ADMIN' | 'USER' | 'BLOCKED' | 'SUPER_ADMIN';
}

export interface FluxNetworkSummary {
  id: number;
  name: string;
  color: number;
  security: FluxSecurityLevel;
  ownerUuid: string | null;
  canAccess: boolean;
  isOwner: boolean;
  stats: FluxNetworkStats;
  memberCount: number;
  connectionCount: number;
  connections?: FluxConnectionSummary[];
  members?: FluxNetworkMember[];
}

export interface FluxWirelessState {
  mode: number;
  networkId: number;
  enabled: boolean;
  mainHand: boolean;
  offHand: boolean;
  hotBar: boolean;
  armor: boolean;
  curios: boolean;
  inventory: boolean;
}

export interface FluxDeviceState {
  available: boolean;
  pos: Vec3;
  blockId: string;
  deviceType: FluxDeviceType;
  customName: string;
  networkId: number;
  priority: number;
  limit: number;
  maxLimit: number;
  disableLimit: boolean;
  surgeMode: boolean;
  forcedLoading: boolean;
  chunkLoaded: boolean;
  buffer: number;
  change: number;
  ownerUuid: string | null;
  selectedNetwork?: FluxNetworkSummary | null;
  networks: FluxNetworkSummary[];
  wireless?: FluxWirelessState;
}

export interface FluxConfigureDeviceParams {
  x: number;
  y: number;
  z: number;
  customName?: string;
  priority?: number;
  limit?: number;
  disableLimit?: boolean;
  surgeMode?: boolean;
  forcedLoading?: boolean;
}

export interface FluxSelectNetworkParams {
  x: number;
  y: number;
  z: number;
  networkId: number;
  password?: string;
}

export interface FluxCreateNetworkParams {
  x: number;
  y: number;
  z: number;
  name: string;
  color: number;
  security: FluxSecurityLevel;
  password?: string;
}

export interface FluxEditNetworkParams {
  x: number;
  y: number;
  z: number;
  networkId: number;
  name?: string;
  color?: number;
  security?: FluxSecurityLevel;
  password?: string;
}

export interface FluxDeleteNetworkParams {
  x: number;
  y: number;
  z: number;
  networkId: number;
}

export interface FluxMemberActionParams {
  x: number;
  y: number;
  z: number;
  networkId: number;
  targetUuid: string;
  action: 'SET_USER' | 'SET_ADMIN' | 'REMOVE' | 'TRANSFER';
}

export interface FluxBatchConfigureParams {
  x: number;
  y: number;
  z: number;
  targets: Array<{ x: number; y: number; z: number }>;
  priority?: number;
  limit?: number;
  disableLimit?: boolean;
  surgeMode?: boolean;
  forcedLoading?: boolean;
}

export interface FluxSetWirelessParams {
  x: number;
  y: number;
  z: number;
  mode: number;
  networkId?: number;
}
