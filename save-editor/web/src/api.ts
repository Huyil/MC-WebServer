/** 极薄的 fetch 封装：统一错误消息、二进制下载、写操作确认头。 */
import type {
  AppConfigInfo,
  CatalogItem,
  ContainerDetailView,
  ContainerRecord,
  DryRunReport,
  ItemChange,
  ItemStackView,
  McsmDaemon,
  McsmEntry,
  McsmInstance,
  McsmPublicConfig,
  RegionInfo,
  RegionView,
  ScanJob,
  WorldSummary,
} from './types';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init: RequestInit = {}, confirmWrite = false): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
  if (init.body && !headers['content-type']) headers['content-type'] = 'application/json';
  if (confirmWrite) headers['x-confirm-write'] = '1';
  const res = await fetch(path, { ...init, headers });
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('text/html')) {
    throw new ApiError(0, `接口 ${path} 返回了 HTML 而不是 JSON：服务端可能版本过旧或路由不存在（请重启后重试）`);
  }
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    if (type.includes('application/json')) {
      try {
        const data = (await res.json()) as { error?: string };
        if (data?.error) message = data.error;
      } catch {
        /* ignore */
      }
    } else {
      const text = await res.text().catch(() => '');
      if (text) message = text.slice(0, 400);
    }
    throw new ApiError(res.status, message);
  }
  if (type.includes('application/json')) return (await res.json()) as T;
  return (await res.text()) as unknown as T;
}

function post<T>(path: string, body?: unknown, confirmWrite = false): Promise<T> {
  return request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) }, confirmWrite);
}

function patch<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
}

export interface WriteReport {
  regions: { dim: string; regionName: string; relPath: string; bytesBefore: number; bytesAfter: number; backupRel: string | null }[];
  verified: { key: string; ok: boolean; message?: string }[];
  dryRun: DryRunReport;
}

export interface PatchItemsResult {
  revision: number;
  changes: ItemChange[];
  items: ItemStackView[];
  canUndo: boolean;
  canRedo: boolean;
  dirtyChunks: number;
}

export const httpApi = {
  config: () => request<AppConfigInfo>('/api/config'),
  addRoot: (path: string) => post<{ allowedRoots: string[] | null }>('/api/config/roots', { path }),
  open: (path: string) => post<WorldSummary>('/api/source/open', { path }),
  world: (id: string) => request<WorldSummary>(`/api/world/${encodeURIComponent(id)}`),
  regions: (id: string, dim: string) =>
    request<{ dim: string; regions: RegionInfo[]; scanned: string[] }>(
      `/api/world/${encodeURIComponent(id)}/dim/${encodeURIComponent(dim)}/regions`,
    ),
  region: (id: string, dim: string, region: string) =>
    request<RegionView>(
      `/api/world/${encodeURIComponent(id)}/dim/${encodeURIComponent(dim)}/region/${encodeURIComponent(region)}`,
    ),
  scan: (id: string, dim: string, regions: string[], sync = true) =>
    post<{ sync?: boolean; region?: RegionView; jobId?: string }>(`/api/world/${encodeURIComponent(id)}/scan`, {
      dim,
      regions,
      sync,
    }),
  scanDim: (id: string, dim: string) =>
    post<{ jobId: string; total: number }>(`/api/world/${encodeURIComponent(id)}/scan`, { dim }),
  job: (jobId: string) => request<ScanJob>(`/api/jobs/${encodeURIComponent(jobId)}`),
  cancelJob: (jobId: string) => post<{ ok: boolean }>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`),
  /** 掉落物：某个 region 的实体里 minecraft:item */
  drops: (id: string, dim: string, region: string) =>
    request<{ dim: string; region: string; drops: import('./types').DropRecord[]; summary: import('./types').DropSummary }>(
      `/api/world/${encodeURIComponent(id)}/drops?dim=${encodeURIComponent(dim)}&region=${encodeURIComponent(region)}`,
    ),
  /** 全服实体/掉落物：后台任务（扫所有维度的 entities/） */
  dropsScan: (id: string, opts: { dims?: string[]; forceLoadedOnly?: boolean; chunkThreshold?: number; concurrency?: number } = {}) =>
    post<{ jobId: string; worldId: string }>(`/api/world/${encodeURIComponent(id)}/drops-scan`, opts),
  dropsJob: (jobId: string) =>
    request<import('./types').DropScanJob>(`/api/drops-jobs/${encodeURIComponent(jobId)}`),
  cancelDropsJob: (jobId: string) =>
    post<{ ok: boolean }>(`/api/drops-jobs/${encodeURIComponent(jobId)}/cancel`),
  /** FTB Chunks 团队领地：只读，用作地图/3D 快速跳转 */
  teamChunks: (id: string) =>
    request<import('./types').TeamChunksView>(`/api/world/${encodeURIComponent(id)}/team-chunks`),
  containers: (id: string, params: { dim?: string; region?: string; q?: string; type?: string }) => {
    const qs = new URLSearchParams();
    if (params.dim) qs.set('dim', params.dim);
    if (params.region) qs.set('region', params.region);
    if (params.q) qs.set('q', params.q);
    if (params.type) qs.set('type', params.type);
    return request<{ total: number; containers: ContainerRecord[]; stats: any }>(
      `/api/world/${encodeURIComponent(id)}/containers?${qs.toString()}`,
    );
  },
  container: (id: string, key: string) =>
    request<ContainerDetailView>(`/api/world/${encodeURIComponent(id)}/container/${encodeURIComponent(key)}`),
  setItems: (id: string, key: string, items: unknown[], rev?: number) =>
    patch<PatchItemsResult>(`/api/world/${encodeURIComponent(id)}/container/${encodeURIComponent(key)}`, { items, rev }),
  setSnbt: (id: string, key: string, snbt: string, rev?: number) =>
    patch<PatchItemsResult>(`/api/world/${encodeURIComponent(id)}/container/${encodeURIComponent(key)}`, { snbt, rev }),
  setTree: (id: string, key: string, tree: unknown, rev?: number) =>
    patch<PatchItemsResult>(`/api/world/${encodeURIComponent(id)}/container/${encodeURIComponent(key)}`, { tree, rev }),
  undo: (id: string) =>
    post<{ revision: number; containerKey: string; canUndo: boolean; canRedo: boolean; dirtyChunks: number }>(
      `/api/world/${encodeURIComponent(id)}/undo`,
    ),
  redo: (id: string) =>
    post<{ revision: number; containerKey: string; canUndo: boolean; canRedo: boolean; dirtyChunks: number }>(
      `/api/world/${encodeURIComponent(id)}/redo`,
    ),
  dryRun: (id: string) => request<DryRunReport>(`/api/world/${encodeURIComponent(id)}/dry-run`),
  writeBack: (id: string) =>
    post<WriteReport>(`/api/world/${encodeURIComponent(id)}/export/local`, { backup: true, verify: true }, true),
  catalogSearch: (q: string, limit = 80) =>
    request<{ total: number; items: CatalogItem[] }>(`/api/catalog/search?q=${encodeURIComponent(q)}&limit=${limit}`),
  lookup: (ids: string[]) =>
    request<{ items: Record<string, CatalogItem> }>(`/api/catalog/lookup?ids=${encodeURIComponent(ids.join(','))}`),
  atlasMeta: () => request<any>('/api/catalog/atlas.json'),
  /** 3D：取区块方块数据（调色板 + 位打包下标） */
  regionStats: (id: string, dim: string, min: [number, number, number], max: [number, number, number]) =>
    post<{
      min: [number, number, number];
      max: [number, number, number];
      volume: number;
      blocks: number;
      types: { id: string; count: number }[];
      containers: { key: string; id: string; pos: [number, number, number]; type: string }[];
      ms: number;
    }>(`/api/world/${encodeURIComponent(id)}/region-stats`, { dim, min, max }),

  renderChunk: (id: string, dim: string, cx: number, cz: number, radius = 1, y0?: number, y1?: number) =>
    request<unknown>(
      `/api/world/${encodeURIComponent(id)}/render?dim=${encodeURIComponent(dim)}&cx=${cx}&cz=${cz}&radius=${radius}` +
        (y0 !== undefined && y1 !== undefined ? `&y0=${Math.floor(y0)}&y1=${Math.floor(y1)}` : ''),
    ),
  /** 地图/3D 共用的瓦片：一个 .mca 的列数据（含占用位图）；未下载时才调用 */
  tile: (id: string, dim: string, name: string) =>
    request<unknown>(
      `/api/world/${encodeURIComponent(id)}/tile?dim=${encodeURIComponent(dim)}&name=${encodeURIComponent(name)}`,
    ),
  /** 玩家数据：列表（只读摘要） */
  players: (id: string) =>
    request<{ dir: string; players: import('./components/PlayerEditor').PlayerDetailView[]; names: Record<string, string>; nameSources?: string[] }>(
      `/api/world/${encodeURIComponent(id)}/players`,
    ),
  /** 玩家数据：单个玩家完整详情 */
  player: (id: string, uuid: string) =>
    request<import('./components/PlayerEditor').PlayerDetailView>(
      `/api/world/${encodeURIComponent(id)}/player/${encodeURIComponent(uuid)}`,
    ),
  /** 玩家数据：写回（背包 / 末影箱 / 饰品 / 标量） */
  savePlayer: (id: string, uuid: string, payload: Record<string, unknown>) =>
    patch<unknown>(`/api/world/${encodeURIComponent(id)}/player/${encodeURIComponent(uuid)}`, payload),
  /** entities/ 清单：只列文件名 + 大小（含外部 .mcc 与存储布局） */
  entityManifest: (id: string, dim: string) =>
    request<{
      dim: string;
      storageLayout?: 'entities-dir' | 'legacy-region' | 'empty';
      dir?: string;
      tiles: { name: string; rx: number; rz: number; bytes: number; mtimeMs: number | null }[];
      externalChunks?: import('./types').ExternalChunkFile[];
    }>(`/api/world/${encodeURIComponent(id)}/entity-manifest?dim=${encodeURIComponent(dim)}`),
  /** 解析单个实体 region：按 id 汇总 + 少量样本 */
  entities: (id: string, dim: string, region: string, limit = 300) =>
    request<unknown>(
      `/api/world/${encodeURIComponent(id)}/entities?dim=${encodeURIComponent(dim)}&region=${encodeURIComponent(region)}&limit=${limit}`,
    ),
  /** 丢掉某个 region 的解析缓存（「重下」用；只影响缓存，不动文件） */
  invalidateRegion: (id: string, dim: string, name: string) =>
    post<{ ok: boolean; dropped: number }>(`/api/world/${encodeURIComponent(id)}/invalidate`, { dim, region: name }),
  /** 瓦片清单：只读文件名 + 大小，不下载内容（MCSM 底图用） */
  tileManifest: (id: string, dim: string) =>
    request<{ dim: string; tiles: { name: string; rx: number; rz: number; bytes: number; mtimeMs: number | null }[] }>(
      `/api/world/${encodeURIComponent(id)}/tile-manifest?dim=${encodeURIComponent(dim)}`,
    ),
  /** 柱状堆栈：一次拉整个 region 的 Y 分层，前端拖滑条切断面 */
  columnsWorld: (id: string, dim: string) =>
    request<unknown>(`/api/world/${encodeURIComponent(id)}/columns-world?dim=${encodeURIComponent(dim)}`),
  columnsGrid: (id: string, dim: string, rx: number, rz: number, radius = 1, step = 2) =>
    request<unknown>(
      `/api/world/${encodeURIComponent(id)}/columns-grid?dim=${encodeURIComponent(dim)}&rx=${rx}&rz=${rz}&radius=${radius}&step=${step}`,
    ),
  columns: (id: string, dim: string, rx: number, rz: number, step = 2) =>
    request<unknown>(
      `/api/world/${encodeURIComponent(id)}/columns?dim=${encodeURIComponent(dim)}&rx=${rx}&rz=${rz}&step=${step}`,
    ),
  /** 目录浏览（打开存档对话框） */
  fsRoots: () => request<{ roots: string[]; cwd: string }>('/api/fs/roots'),
  fsList: (path: string) =>
    request<{
      path: string;
      parent: string | null;
      writable: boolean;
      entries: { name: string; path: string; isDir: boolean; size: number; kind: string }[];
      error?: string;
    }>(`/api/fs/list?path=${encodeURIComponent(path)}`),
  /** 批量放置/破坏方块 */
  setBlocks: (
    id: string,
    dim: string,
    cx: number,
    cz: number,
    edits: { x: number; y: number; z: number; id: string }[],
    rev?: number,
    label?: string,
  ) =>
    patch<{ changed: number; revision: number; dirty: number; dirtyChunks: number; canUndo: boolean; canRedo: boolean }>(
      `/api/world/${encodeURIComponent(id)}/blocks`,
      { dim, cx, cz, edits, rev, label },
    ),
  /** 批量写/删方块实体 NBT（block_entities）；snbt=null 表示删除 */
  setBlockNbt: (id: string, dim: string, positions: [number, number, number][], snbt: string | null, rev?: number) =>
    patch<{ changed: number; revision: number; dirty: number; canUndo: boolean; canRedo: boolean }>(
      `/api/world/${encodeURIComponent(id)}/block-nbt`,
      { dim, positions, snbt, rev },
    ),
  /** 当前会话相对原始存档的方块差异（右栏「已修改」） */
  changes: (id: string) =>
    request<{ blocks: import('./types').BlockChange[] }>(`/api/world/${encodeURIComponent(id)}/changes`),
  /** 2D 像素地图：一个 region 正好 512×512 方块 */
  regionMap: (id: string, dim: string, rx: number, rz: number) =>
    request<unknown>(`/api/world/${encodeURIComponent(id)}/map/region?dim=${encodeURIComponent(dim)}&rx=${rx}&rz=${rz}`),
  /** 3D：只拿本次用到的方块定义与材质矩形 */
  renderAssets: (ids: string[]) => post<unknown>('/api/render/assets', { ids }),
  /** 服务端解析 SNBT → JTag（粘贴子树用） */
  parseSnbt: (snbt: string) => post<{ tree: unknown; type: string }>('/api/nbt/snbt', { snbt }),
  fileUrl: (path: string) => path,

  // MCSM
  mcsmConnect: (cfg: Record<string, unknown>) =>
    post<{
      connectionId: string;
      config: McsmPublicConfig;
      apikey: string;
      instances: McsmInstance[];
      daemons: McsmDaemon[];
    }>('/api/mcsm/connect', cfg),
  mcsmInstances: (cid: string) =>
    request<{ config: McsmPublicConfig; instances: McsmInstance[]; daemons: McsmDaemon[] }>(
      `/api/mcsm/${encodeURIComponent(cid)}/instances`,
    ),
  mcsmSelect: (cid: string, uuid: string) =>
    post<{ config: McsmPublicConfig; instance: McsmInstance }>(`/api/mcsm/${encodeURIComponent(cid)}/select`, { uuid }),
  mcsmList: (cid: string, path: string) =>
    request<{ path: string; entries: McsmEntry[] }>(
      `/api/mcsm/${encodeURIComponent(cid)}/list?path=${encodeURIComponent(path)}`,
    ),
  mcsmFindWorld: (cid: string) => post<{ worldPath: string | null }>(`/api/mcsm/${encodeURIComponent(cid)}/find-world`),
  mcsmRegions: (cid: string, worldPath: string) =>
    request<{ worldPath: string; regions: { name: string; size: number; mtime?: number | null }[]; totalBytes: number; error?: string }>(
      `/api/mcsm/${encodeURIComponent(cid)}/regions?world=${encodeURIComponent(worldPath)}`,
    ),
  mcsmPull: (cid: string, worldPath: string, regions?: string[]) =>
    post<
      WorldSummary & {
        remoteWorld: string;
        localWorld: string;
        downloads: number;
        bytes: number;
        listWorks: boolean;
        files: string[];
      }
    >(`/api/mcsm/${encodeURIComponent(cid)}/pull`, { worldPath, regions }),
  /** 往实例发一条命令（在线读写方块用；不需要 reload） */
  mcsmCommand: (cid: string, command: string) =>
    post<{ ok: boolean; command: string }>(`/api/mcsm/${encodeURIComponent(cid)}/command`, { command }, true),
  /** 在线玩家（写 playerdata 前必须确认目标玩家不在线） */
  mcsmOnline: (cid: string) =>
    request<{ known: boolean; names: string[]; raw: string; error?: string }>(
      `/api/mcsm/${encodeURIComponent(cid)}/online`,
    ),
  mcsmLog: (cid: string, size = 200) =>
    request<{ text: string }>(`/api/mcsm/${encodeURIComponent(cid)}/log?size=${size}`),
  mcsmBackup: (cid: string, remote: string) =>
    post<{ remote: string; dest: string }>(`/api/mcsm/${encodeURIComponent(cid)}/backup`, { remote }, true),
  renderAtlasUrl: () => '/api/render/atlas.png',
  mcsmUpload: (cid: string, local: string, remoteDir: string) =>
    post<{ bytes: number; sha1: string; remote: string }>(`/api/mcsm/${encodeURIComponent(cid)}/upload`, { local, remoteDir }, true),
};

/** 触发浏览器下载（用于 region / zip 导出）。 */
export async function downloadExport(path: string, confirmWrite = false, body?: unknown): Promise<void> {
  const headers: Record<string, string> = {};
  if (body) headers['content-type'] = 'application/json';
  if (confirmWrite) headers['x-confirm-write'] = '1';
  const res = await fetch(path, { method: 'POST', headers, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const data = await res.json();
      if (data?.error) message = data.error;
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, message);
  }
  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = /filename="([^"]+)"/.exec(disposition);
  const filename = match ? decodeURIComponent(match[1]) : 'export.bin';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export type EditorApi = typeof httpApi;

let current: EditorApi = httpApi;

/**
 * 运行时可切换的实现：
 *  - `httpApi`（Node bridge，默认）
 *  - `LocalEditor`（浏览器 VFS + core，见 web/src/local/local-api.ts）
 *
 * 用 Proxy 做分发，组件里的 `api.xxx()` 不需要改。
 */
export const api = new Proxy({} as EditorApi, {
  get: (_target, prop) => (current as unknown as Record<PropertyKey, unknown>)[prop as PropertyKey],
});

export function setApi(next: EditorApi): void {
  current = next;
}

export function isLocalApi(): boolean {
  return current !== httpApi;
}
