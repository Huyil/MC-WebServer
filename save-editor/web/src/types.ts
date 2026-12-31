/** 与服务端共享的响应类型（手写镜像，避免 web 端 import 服务端代码）。 */

export interface CatalogItem {
  id: string;
  name: string;
  nameZh: string;
  mod: string;
}

export interface IconAtlasMeta {
  version: string;
  size: number;
  cell: number;
  tile: number;
  count: number;
  atlases: string[];
  icons: Record<string, { a: number; x: number; y: number }>;
}

export interface AppConfigInfo {
  allowedRoots: string[] | null;
  dataDir: string;
  readOnly: boolean;
  port: number;
  maxOpenWorlds: number;
  pack: { packId: string; packName: string; packDir: string | null; itemCount: number; atlas: Omit<IconAtlasMeta, 'icons'> | null };
  mcsmSaved: boolean;
  /** 云端 bridge 部署：只有 MCSM 控制面，没有本地存档 API */
  bridgeOnly?: boolean;
}

export interface WorldMeta {
  id: string;
  label: string;
  storageKind: 'dir' | 'zip' | 'single';
  sourcePath: string;
  worldRoot: string;
  levelName: string;
  dataVersion: number;
  versionName: string;
  canWrite: boolean;
  archiveSize: number | null;
  spawn: [number, number, number] | null;
  lastPlayed: number | null;
  gameType: number | null;
}

export interface DimensionInfo {
  id: string;
  label: string;
  basePath: string;
  regionDir: string;
  entityDir: string;
  regionCount: number;
  sizeBytes: number;
  singleRegion?: string;
}

export interface WorldSummary {
  worldId: string;
  meta: WorldMeta;
  dims: DimensionInfo[];
  dirtyChunks: number;
  canUndo: boolean;
  canRedo: boolean;
  revision: number;
  scannedRegions: number;
}

export interface RegionInfo {
  name: string;
  rx: number;
  rz: number;
  sizeBytes: number;
  /** 修改时间（ms，远程/本地可能缺） */
  mtimeMs?: number | null;
  relPath: string;
  chunks: number;
  sectors: number;
}

export interface ChunkBrief {
  index: number;
  cx: number;
  cz: number;
  status: string;
  dataVersion: number;
  be: number;
  ent: number;
  error?: string;
}

export interface ContainerPreviewItem {
  slot: number;
  id: string;
  count: number;
  customName?: string;
  badges?: string[];
  name?: string;
}

export interface ContainerRecord {
  key: string;
  kind: 'block' | 'entity';
  id: string;
  type: string;
  label: string;
  slots: number;
  columns: number;
  known: boolean;
  dim: string;
  regionName: string;
  chunkX: number;
  chunkZ: number;
  index: number;
  pos: [number, number, number];
  customName?: string;
  itemCount: number;
  format: 'legacy' | 'components';
  preview: ContainerPreviewItem[];
  dataVersion: number;
  dirty?: boolean;
}

export interface RegionView {
  dim: string;
  region: string;
  rx: number | null;
  rz: number | null;
  sizeBytes: number;
  occupancy: number[];
  containerCounts: Record<string, number>;
  dirtyChunks: number[];
  scanned: boolean;
  scannedAt: number | null;
  scanDurationMs: number | null;
  containers: ContainerRecord[] | null;
  chunks: ChunkBrief[] | null;
}

export interface ItemStackView {
  slot: number;
  id: string;
  count: number;
  format: 'legacy' | 'components';
  name?: string;
  nameEn?: string;
  customName?: string | null;
  badges?: string[];
  /** 物品 NBT 的 SNBT 文本（编辑用；写回时服务端解析成 typed AST） */
  dataSnbt?: string | null;
  /** 物品 NBT 的类型树（JTag，树编辑器用） */
  dataTree?: unknown | null;
  /** 请求里显式清空该物品的 NBT */
  clearData?: boolean;
}

export interface ContainerDetailView {
  record: ContainerRecord;
  items: ItemStackView[];
  format: 'legacy' | 'components';
  fields: { key: string; type: string; value: string }[];
  customName: string | null;
  snbt: string;
  /** 可编辑子树的 JTag（容器全部字段） */
  tree: unknown;
  /** 只读字段（坐标 / id / Pos） */
  lockedKeys: string[];
  revision: number;
}

export interface ItemChange {
  slot: number;
  from: { id: string; count: number } | null;
  to: { id: string; count: number } | null;
}

export interface DryRunReport {
  ok: boolean;
  readOnly: boolean;
  dirtyChunks: number;
  changedChunks: number;
  regions: {
    dim: string;
    regionName: string;
    relPath: string;
    oldSize: number;
    newSize: number;
    chunks: {
      index: number;
      cx: number;
      cz: number;
      oldCompressed: number;
      newCompressed: number;
      oldSectors: number;
      newSectors: number;
      appended: boolean;
      containers: number;
    }[];
  }[];
  containers: { key: string; label: string; pos: [number, number, number]; dim: string; changes: ItemChange[] }[];
  totals: {
    added: number;
    removed: number;
    modified: number;
    chunkCount: number;
    regionCount: number;
    bytesBefore: number;
    bytesAfter: number;
  };
  warnings: string[];
  revision: number;
}

export interface ScanJob {
  id: string;
  state: 'running' | 'done' | 'cancelled' | 'error';
  total: number;
  scanned: number;
  failed: number;
  containers: number;
  errors: string[];
}

export interface McsmPublicConfig {
  base: string;
  daemon: string | null;
  daemonId: string;
  uuid: string;
  nickname: string | null;
  apikeyMasked: string;
  /** admin = 管理员密钥；user = 普通用户密钥（只列该账号名下实例） */
  role: 'admin' | 'user' | null;
  insecure: boolean;
  worldPath: string | null;
}

export interface McsmInstance {
  uuid: string;
  nickname: string;
  daemonId: string;
  daemonName: string;
  daemonUrl: string;
  status: number;
  type: string;
  started: boolean;
}

export interface McsmDaemon {
  id: string;
  name: string;
  url: string;
  available: boolean;
}

export interface McsmEntry {
  name: string;
  isDirectory: boolean;
  size: number;
  mtime: number | null;
}

export interface SelectionBox {
  min: [number, number, number];
  max: [number, number, number];
}

export interface SelectionItem {
  /** id + NBT 的分组键 */
  key: string;
  id: string;
  count: number;
  nbt: string | null;
  nbtLength: number;
  /** 组内前若干个坐标（用于「单个」写入/定位） */
  positions: [number, number, number][];
  truncated: boolean;
}

export interface SelectionSummary {
  boxes: SelectionBox[];
  single: { x: number; y: number; z: number; id: string; nbt: string | null } | null;
  items: SelectionItem[];
  total: number;
  /** 被框选但还没加载的区块数量（提示用） */
  unloadedChunks: number;
  truncated: boolean;
}

export interface BlockChange {
  dim: string;
  x: number;
  y: number;
  z: number;
  beforeId: string;
  afterId: string;
  beforeNbt: string | null;
  afterNbt: string | null;
}

export interface SelectionStats {
  min: [number, number, number];
  max: [number, number, number];
  volume: number;
  blocks: number;
  types: { id: string; count: number }[];
  containers: { key: string; id: string; pos: [number, number, number]; type: string }[];
  ms: number;
}

/** 掉落物（entities/ 里的 minecraft:item） */
export interface DropRecord {
  dim: string;
  region: string;
  cx: number;
  cz: number;
  pos: [number, number, number];
  itemId: string;
  count: number;
  name: string | null;
  age: number | null;
}

export interface DropSummary {
  total: number;
  stacks: number;
  kinds: { itemId: string; stacks: number; count: number }[];
  byDim: Record<string, number>;
  byFile: Record<string, number>;
  hotChunks: { key: string; dim: string; region: string; cx: number; cz: number; count: number }[];
  frozen: number;
  scannedChunks: number;
  errors: string[];
}

/** FTB Chunks 团队领地（core/ftbchunks.ts 的镜像，用于快速跳转） */
export interface TeamChunkClaim {
  dim: string;
  cx: number;
  cz: number;
  x: number;
  z: number;
  claimedAt: number | null;
  forceLoaded: boolean;
  forceLoadedAt: number | null;
}

export interface TeamMember {
  id: string;
  name: string | null;
  rank: string;
}

export interface TeamChunksTeam {
  id: string;
  name: string;
  color: string | null;
  type: 'player' | 'party' | 'server' | 'unknown';
  maxChunks: number;
  maxForceLoaded: number;
  lastLoginTime: number | null;
  owner: string | null;
  members: TeamMember[];
  claims: TeamChunkClaim[];
}

export interface TeamChunksView {
  available: boolean;
  dir: string | null;
  teams: TeamChunksTeam[];
  total: number;
  warnings: string[];
  reason?: string;
}

export type EntityCategory = 'drop' | 'mob' | 'other';

export interface ExternalChunkFile {
  dim: string;
  name: string;
  relPath: string;
  cx: number;
  cz: number;
  bytes: number;
  mtimeMs: number | null;
}

export interface EntityKindRow {
  id: string;
  category: EntityCategory;
  count: number;
  items: number;
}

export interface ExcessChunkRow {
  dim: string;
  region: string;
  cx: number;
  cz: number;
  total: number;
  drops: number;
  dropItems: number;
  mobs: number;
  other: number;
  frozen: number;
  topId: string;
  topCount: number;
  forceLoaded: boolean;
  pos: [number, number, number];
}

/** 全服实体/掉落物扫描（core/entities/drops-scan.ts 的镜像） */
export interface DropScanProgress {
  phase: 'listing' | 'scanning' | 'done';
  dimsTotal: number;
  dimsDone: number;
  filesTotal: number;
  filesDone: number;
  chunks: number;
  stacks: number;
  items: number;
  entitiesTotal?: number;
  bytes: number;
  currentDim: string | null;
  currentFile: string | null;
  elapsedMs: number;
}

export interface DropScanDimRow {
  dim: string;
  storageLayout?: 'entities-dir' | 'legacy-region' | 'empty';
  files: number;
  chunks: number;
  stacks: number;
  items: number;
  mobs?: number;
  other?: number;
  totalEntities?: number;
  bytes: number;
}

export interface DropScanRegionRow {
  dim: string;
  region: string;
  relPath?: string;
  bytes?: number;
  stacks: number;
  items: number;
  mobs?: number;
  other?: number;
  totalEntities?: number;
  kinds: number;
  maxChunkEntities?: number;
  excessChunks?: number;
  forceLoaded: boolean;
}

export interface DropScanResult {
  summary: DropSummary;
  entities?: {
    total: number;
    drops: number;
    dropItems: number;
    mobs: number;
    other: number;
    frozen: number;
    kinds: EntityKindRow[];
    hotChunks: ExcessChunkRow[];
    excessChunkCount: number;
    threshold: number;
    externalChunks: ExternalChunkFile[];
  };
  dims: DropScanDimRow[];
  regions: DropScanRegionRow[];
  files: number;
  chunks: number;
  bytes: number;
  skippedFiles: number;
  elapsedMs: number;
  forceLoadedOnly: boolean;
  errors: string[];
}

export interface DropScanJob {
  id: string;
  worldId: string;
  state: 'running' | 'done' | 'cancelled' | 'error';
  progress: DropScanProgress;
  result: DropScanResult | null;
  startedAt: number;
  finishedAt: number | null;
  errors: string[];
}
