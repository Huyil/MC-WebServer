export type BridgeRuntimeMode = 'live' | 'mock';

export interface BridgeCapabilities {
  world: boolean;
  recipes: boolean;
  ae2: boolean;
  ftbQuests: boolean;
  ftbChunks?: boolean;
  ftbTeams?: boolean;
  ftbUltimine?: boolean;
  skyblockBuilder?: boolean;
  jadeNbt: boolean;
}

export interface ServerHandshake {
  protocolVersion: 2;
  mode: BridgeRuntimeMode;
  packId: string;
  packName: string;
  mcVersion: string;
  loaderVersion: string;
  modVersion: string;
  serverName: string;
  tps: number;
  mspt: number;
  onlinePlayers: number;
  dimension: string;
  capabilities: BridgeCapabilities;
  assetPackAvailable: boolean;
  bridgeConnected: boolean;
  bridgeUrl?: string;
  sharedPort?: boolean;
  authMode?: string;
  activeWebSessions?: number;
}

export interface McsmInstanceSummary {
  uuid: string;
  nickname: string;
  daemonId: string;
  daemonName: string;
  daemonUrl: string;
  status: number;
  running: boolean;
  type: string;
}

export interface DeployModResult {
  ok: boolean;
  instanceUuid: string;
  instanceName: string;
  remotePath: string;
  bytes: number;
  restarted: boolean;
  message: string;
}

export interface PresetServerConfig {
  id: string;
  name: string;
  address: string;
  packId?: string;
  description?: string;
  connected?: boolean;
  isDefault?: boolean;
}

export interface ServerProbeResult {
  ok: boolean;
  address: string;
  latencyMs?: number;
  packId?: string;
  modVersion?: string;
  sharedPort?: boolean;
  authMode?: string;
  viaRelay?: boolean;
  error?: string;
}

export interface AdminSessionInfo {
  sessionId: string;
  name: string;
  guestName: string;
  uuid?: string;
  loggedIn: boolean;
  isOp: boolean;
  opLevel: number;
  dimension: string;
  lastActiveMs: number;
}

export interface AdminStatusResult {
  tps: number;
  mspt: number;
  memoryUsedMb: number;
  memoryMaxMb: number;
  onlinePlayers: number;
  activeWebSessions: number;
  sharedPort: boolean;
  mcPort: number;
  standalonePortEnabled: boolean;
  authMode: string;
  usingStaticToken: boolean;
  requireOpForCreative: boolean;
  enforceFtbChunksClaim: boolean;
  creativePermissionLevel?: number;
  ftbChunksBypassPermissionLevel?: number;
  allowGuestSpectator: boolean;
  guestBuildEnabled?: boolean;
  maxWsConnections: number;
  maxRpcPerSecond: number;
  auditTotal: number;
  errorTotal?: number;
  sessions: AdminSessionInfo[];
}

export interface AuditLogEntry {
  id: number;
  ts: number;
  sessionId: string;
  actorUuid?: string;
  actorName: string;
  opLevel: number;
  action: string;
  target: string;
  detail?: string;
  ok: boolean;
  error?: string;
}

export interface AuditLogResult {
  total: number;
  buffered: number;
  entries: AuditLogEntry[];
}

export interface ErrorLogEntry {
  id: number;
  ts: number;
  level: 'ERROR' | 'WARN';
  source: string;
  method?: string;
  sessionId?: string;
  actorName?: string;
  code?: string;
  message: string;
  stack?: string;
}

export interface ErrorLogResult {
  total: number;
  buffered: number;
  maxBytes: number;
  fileBytes: number;
  entries: ErrorLogEntry[];
}
