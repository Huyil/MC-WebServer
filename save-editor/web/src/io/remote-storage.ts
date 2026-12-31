/**
 * MCSM 远程存档（按需拉取）：
 *  - 只拿 region 清单（文件名 + 大小），不下载整包；
 *  - 浏览器 OPFS 做缓存，读哪个 region 才下载哪个（中位 ~0.7MB）；
 *  - 实现 core 的 WorldStorage 接口，地图/容器/3D 都按需触发读取。
 */
import type { DirEntry, ListOptions, WorldStorage } from '../../../core/storage.ts';
import { remoteCacheKey } from '../state/source-model.ts';
import { FileSystemAccessVFS } from './fs-access.ts';

export interface RemoteRegion {
  name: string;
  size: number;
  /** 面板 files/list 的修改时间（ms） */
  mtime?: number | null;
}

export interface RemoteDim {
  /** minecraft:overworld / DIM-1 / dimensions/ns:name */
  id: string;
  /** 相对世界根的路径，overworld 为 '' */
  basePath: string;
  regions: RemoteRegion[];
}

export class RemoteWorldStorage implements WorldStorage {
  readonly kind = 'remote' as const;
  /** 远程世界可以直接写回：浏览器把 region 字节 POST 给 bridge，再由它转 MCSM */
  readonly canWrite = true;
  private vfs: FileSystemAccessVFS | null = null;
  private cachePrefix: string;
  /** 远程 .mca 下载串行化 + 固定间隔，避免一次加载多个 region 时形成流量洪峰 */
  private downloadQueue: Promise<unknown> = Promise.resolve();
  private lastDownloadAt = 0;
  private static readonly MIN_GAP_MS = 220;
  private readonly files = new Map<string, RemoteRegion>();
  /**
   * 连接被面板清理（404/410）后置位：之后所有读直接失败，不再发请求。
   * 否则每个待加载的 region 都会「ticket 404 + file 404」各来一遍，
   * 还会反复广播 mcsm-connection-lost，把自动重连拖进死循环。
   */
  private dead = false;

  constructor(private readonly opts: {
    connectionId: string;
    worldPath: string;
    label: string;
    /** 规范化服务器地址与实例 UUID，确保 OPFS 缓存跨服务器/中文实例名不碰撞 */
    base?: string;
    instanceUuid?: string;
    dims: RemoteDim[];
    /** 自定义维度首次展开时按需拉 region 清单（不要在打开时预拉） */
    loadRegions?: (basePath: string) => Promise<RemoteRegion[]>;
    onFetch?: (rel: string, bytes: number) => void;
  }) {
    // 缓存键绑定 server base + instanceUuid + worldPath，不带 connectionId
    const hash = remoteCacheKey({
      base: opts.base,
      instanceUuid: opts.instanceUuid,
      worldPath: opts.worldPath,
      label: opts.label,
    });
    this.cachePrefix = `remote/${hash}`;
    for (const d of opts.dims) {
      for (const r of d.regions) {
        this.files.set(d.basePath ? `${d.basePath}/region/${r.name}` : `region/${r.name}`, r);
      }
    }
  }

  get label(): string {
    return this.opts.label;
  }

  /** 重连后换一个新的 connectionId：不重建 world / 不丢当前视角。 */
  setConnectionId(id: string): void {
    this.opts.connectionId = id;
    this.dead = false;
  }

  /** 连接是否已被判定失效（UI 据此提示「请重连」而不是一直转圈）。 */
  get disconnected(): boolean {
    return this.dead;
  }

  private assertAlive(): void {
    if (this.dead) throw new Error('MCSM 连接已断开，请重新连接');
  }

  private markDead(): void {
    if (this.dead) return;
    this.dead = true;
    window.dispatchEvent(new Event('mcsm-connection-lost'));
  }

  /** 丢掉某个文件的 OPFS 缓存（下次 read 会重新下载）。 */
  async dropCached(rel: string): Promise<void> {
    const clean = rel.replace(/^\/+|\/+$/g, '');
    if (!this.vfs) return;
    try {
      await this.vfs.remove(`${this.cachePrefix}/${clean}`);
    } catch {
      /* 不存在就算了 */
    }
  }

  get dims(): RemoteDim[] {
    return this.opts.dims;
  }

  get cachedCount(): number {
    return this.files.size;
  }

  /** 后台拿到某个维度的 region 清单后补进来（自定义维度/晚到的维度）。 */
  setDimRegions(id: string, regions: RemoteRegion[]): void {
    const dim = this.opts.dims.find((d) => d.id === id);
    if (!dim) return;
    dim.regions = regions;
    for (const r of regions) {
      this.files.set(dim.basePath ? `${dim.basePath}/region/${r.name}` : `region/${r.name}`, r);
    }
  }

  /** 后台发现的自定义维度：先只挂名字，region 清单等展开时再拉。 */
  addDim(dim: RemoteDim): void {
    if (this.opts.dims.some((d) => d.id === dim.id)) return;
    this.opts.dims.push(dim);
    for (const r of dim.regions) {
      this.files.set(dim.basePath ? `${dim.basePath}/region/${r.name}` : `region/${r.name}`, r);
    }
  }

  async init(): Promise<void> {
    this.vfs = await FileSystemAccessVFS.opfs('OPFS');
  }

  private async cached(rel: string): Promise<Uint8Array | null> {
    if (!this.vfs) return null;
    try {
      return await this.vfs.read(`${this.cachePrefix}/${rel}`);
    } catch {
      return null;
    }
  }

  async list(dir: string, _opts?: ListOptions): Promise<DirEntry[]> {
    const d = dir.replace(/^\/+|\/+$/g, '');
    if (d === '') {
      const out: DirEntry[] = [{ name: 'level.dat', isDirectory: false, size: -1 }];
      const seen = new Set<string>();
      for (const dim of this.opts.dims) {
        const first = dim.basePath === '' ? 'region' : dim.basePath.split('/')[0];
        if (seen.has(first)) continue;
        seen.add(first);
        out.push({ name: first, isDirectory: true, size: 0 });
      }
      return out;
    }
    // 自定义维度：第一次 list 到它的 region 目录时才向面板要清单
    const lazyDim = this.opts.dims.find((dim) => !dim.regions.length && (dim.basePath ? `${dim.basePath}/region` : 'region') === d);
    if (lazyDim && this.opts.loadRegions) {
      try {
        const regions = await this.opts.loadRegions(lazyDim.basePath);
        lazyDim.regions = regions;
        for (const r of regions) {
          this.files.set(lazyDim.basePath ? `${lazyDim.basePath}/region/${r.name}` : `region/${r.name}`, r);
        }
      } catch {
        /* 拉不到就显示空 */
      }
    }
    const entries: DirEntry[] = [];
    const prefix = `${d}/`;
    const seen = new Set<string>();
    for (const [rel, info] of this.files) {
      if (!rel.startsWith(prefix)) continue;
      const rest = rel.slice(prefix.length);
      const slash = rest.indexOf('/');
      const name = slash < 0 ? rest : rest.slice(0, slash);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      if (slash < 0) entries.push({ name, isDirectory: false, size: info.size });
      else entries.push({ name, isDirectory: true, size: 0 });
    }
    return entries;
  }

  async exists(rel: string): Promise<boolean> {
    const d = rel.replace(/^\/+|\/+$/g, '');
    if (this.files.has(d)) return true;
    if (d === 'level.dat') return true;
    // 目录：有子文件即存在
    const prefix = d ? `${d}/` : '';
    for (const key of this.files.keys()) if (key.startsWith(prefix)) return true;
    for (const dim of this.opts.dims) {
      if (dim.basePath && (dim.basePath === d || dim.basePath.startsWith(`${d}/`))) return true;
    }
    return false;
  }

  async read(rel: string): Promise<Uint8Array> {
    const clean = rel.replace(/^\/+|\/+$/g, '');
    const hit = await this.cached(clean);
    if (hit) return hit;
    // 一次只下一条，且两条之间至少隔 220ms：3D/地图同时要几个 region 时不会瞬时打满带宽
    const bytes = await this.withRetry(() =>
      this.throttled(async () => {
        // 优先浏览器直连 daemon（和面板网页下载同一条路，快得多）；
        // 拿不到票据 / 跨网被墙时退回 bridge 中转。
        return (await this.directDownload(clean).catch(() => null)) ?? (await this.viaBridge(clean));
      }),
    );
    this.opts.onFetch?.(clean, bytes.length);
    if (this.vfs) {
      await this.vfs.write(`${this.cachePrefix}/${clean}`, bytes, { backup: false }).catch(() => undefined);
    }
    return bytes;
  }

  /** 5xx / 网络错误自动重试 2 次（4xx 是权限/不存在，不重试）。 */
  private async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastErr = err;
        const msg = (err as Error)?.message ?? String(err);
        if (/HTTP 40[0-9]|连接已过期|连接已断开|连接不存在|ENOTFOUND|EAI_AGAIN/.test(msg)) throw err;
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
      }
    }
    throw lastErr;
  }

  /** 串行队列 + 最小间隔（同一连接内所有远程文件共享）。 */
  private async throttled<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.downloadQueue.then(async () => {
      const wait = RemoteWorldStorage.MIN_GAP_MS - (Date.now() - this.lastDownloadAt);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      this.lastDownloadAt = Date.now();
      return fn();
    });
    this.downloadQueue = run.catch(() => undefined);
    return run;
  }

  /** 浏览器 → 面板取票据 → 直接 GET daemon。 */
  private async directDownload(clean: string): Promise<Uint8Array> {
    this.assertAlive();
    const remote = this.remoteOf(clean);
    const ticket = await postJson(`/api/mcsm/${encodeURIComponent(this.opts.connectionId)}/ticket`, {
      kind: 'download',
      path: remote,
    }).catch((err: unknown) => {
      // 票据接口是「按连接」的：这里 404 基本就是连接被面板清理了
      if (/HTTP 404|连接不存在/.test((err as Error)?.message ?? '')) this.markDead();
      throw err;
    });
    if (!ticket?.password || !ticket?.base) throw new Error('没有拿到下载票据');
    const base = String(ticket.base).replace(/\/+$/, '');
    // daemon 与页面不同源时浏览器直连几乎必然被 CORS 挡住（控制台还会留一条红字），
    // 直接走 bridge 兜底，避免每次读 region 都先失败一次。
    let sameOrigin = false;
    try {
      sameOrigin = new URL(base).origin === location.origin;
    } catch {
      sameOrigin = false;
    }
    if (!sameOrigin) throw new Error('daemon 与站点不同源，改走 bridge 下载');
    const name = remote.slice(remote.lastIndexOf('/') + 1);
    const res = await fetch(`${base}/download/${encodeURIComponent(ticket.password)}/${encodeURIComponent(name)}`);
    if (!res.ok) throw new Error(`直连下载 ${clean} 失败：HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** 兜底：bridge 下载后转发（多一跳，但一定可用）。 */
  private async viaBridge(clean: string): Promise<Uint8Array> {
    this.assertAlive();
    const remote = this.remoteOf(clean);
    const res = await fetch(
      `/api/mcsm/${encodeURIComponent(this.opts.connectionId)}/file?path=${encodeURIComponent(remote)}`,
    );
    if (!res.ok) {
      let detail = '';
      try {
        const body = (await res.json()) as { error?: string };
        if (body?.error) detail = `：${body.error}`;
      } catch {
        /* ignore */
      }
      // 只有「连接本身不存在 / 已过期」才标记整条连接失效；单文件 404（例如没有 usercache.json）不应杀连接
      if ((res.status === 404 || res.status === 410) && /连接不存在|连接已过期/.test(detail)) {
        this.markDead();
        throw new Error('MCSM 连接已过期，正在自动重连…');
      }
      throw new Error(`拉取 ${clean} 失败：HTTP ${res.status}${detail}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  private remoteOf(clean: string): string {
    return `${this.opts.worldPath.replace(/\/+$/, '')}/${clean}`;
  }

  /**
   * 写回远端：
   * - `.bak`：不传字节，直接让面板在实例内 `files/copy`（省一次大文件上传）；
   * - 普通文件：POST 原始字节到 bridge 的 upload-raw，由 bridge 走票据上传到 daemon。
   */
  async write(rel: string, data: Uint8Array): Promise<void> {
    const clean = rel.replace(/^\/+|\/+$/g, '');
    const remote = this.remoteOf(clean);
    if (clean.endsWith('.bak')) {
      await postJson(
        `/api/mcsm/${encodeURIComponent(this.opts.connectionId)}/backup`,
        { remote: remote.slice(0, -4) },
        true,
      );
      this.dropAuxDirCache(clean);
      return;
    }
    const cut = remote.lastIndexOf('/');
    const dir = remote.slice(0, cut);
    const name = remote.slice(cut + 1);
    // 优先浏览器直连 daemon 分片上传；不可用时退回 bridge 中转
    const direct = await this.directUpload(dir, name, data).catch(() => false);
    if (!direct) {
      const url =
        `/api/mcsm/${encodeURIComponent(this.opts.connectionId)}/upload-raw` +
        `?remoteDir=${encodeURIComponent(dir)}&filename=${encodeURIComponent(name)}`;
      await postJson(url, data, true);
    }
    this.files.set(clean, { name, size: data.length });
    this.dropAuxDirCache(clean);
    if (this.vfs) {
      await this.vfs.write(`${this.cachePrefix}/${clean}`, data, { backup: false }).catch(() => undefined);
    }
  }

  /** 浏览器 → 面板取上传票据 → 直接 upload-new + 2MB 分片 upload-piece。 */
  private async directUpload(remoteDir: string, filename: string, data: Uint8Array): Promise<boolean> {
    const ticket = await postJson(
      `/api/mcsm/${encodeURIComponent(this.opts.connectionId)}/ticket`,
      { kind: 'upload', dir: remoteDir },
      true,
    );
    if (!ticket?.password || !ticket?.base) return false;
    const base = String(ticket.base).replace(/\/+$/, '');
    const sum = await sha1Hex(data);
    const created = await fetch(
      `${base}/upload-new/${encodeURIComponent(ticket.password)}` +
        `?filename=${encodeURIComponent(filename)}&size=${data.length}&sum=${sum}&overwrite=true`,
      { method: 'POST' },
    );
    const cj: any = await created.json().catch(() => null);
    const id = cj?.data?.id ?? cj?.id;
    if (!id) return false;
    const CHUNK = 2 * 1024 * 1024;
    for (let off = 0; off < data.length; off += CHUNK) {
      const piece = data.subarray(off, Math.min(off + CHUNK, data.length));
      const form = new FormData();
      form.append('file', new Blob([piece as unknown as BlobPart]), filename);
      const res = await fetch(`${base}/upload-piece/${encodeURIComponent(String(id))}?offset=${off}`, {
        method: 'POST',
        body: form,
      });
      if (!res.ok) return false;
    }
    return true;
  }

  async stat(rel: string): Promise<{ size: number; mtimeMs: number } | null> {
    const clean = rel.replace(/^\/+|\/+$/g, '');
    const info = this.files.get(clean);
    if (info) return { size: info.size, mtimeMs: 0 };
    if (clean === 'level.dat') return { size: 0, mtimeMs: 0 };
    return null;
  }

  // ------------------------------------------------- 世界根下的任意小文件（队伍/领地 SNBT / entities / playerdata）
  /** 目录列表缓存：一次打开只问 bridge 一次；null 表示目录不存在 */
  private readonly auxDirs = new Map<string, DirEntry[] | null>();
  /** 实例根目录文件缓存（如 /usernamecache.json、/usercache.json） */
  private readonly serverRootFiles = new Map<string, Uint8Array | null>();

  private dropAuxDirCache(cleanRel: string): void {
    const cut = cleanRel.lastIndexOf('/');
    const parent = cut < 0 ? '' : cleanRel.slice(0, cut);
    this.auxDirs.delete(parent);
  }

  /**
   * core 的 WorldStorage 只认识 region；ftbchunks/ftbteams/entities/playerdata 这种目录
   * 需要走 bridge 的 files/list。返回 null = 目录不存在。
   */
  async listAuxDir(dir: string): Promise<DirEntry[] | null> {
    const clean = dir.replace(/^\/+|\/+$/g, '');
    if (this.auxDirs.has(clean)) return this.auxDirs.get(clean)!;
    try {
      const res = await getJson(
        `/api/mcsm/${encodeURIComponent(this.opts.connectionId)}/list?path=${encodeURIComponent(this.remoteOf(clean))}`,
      );
      const list: any[] = Array.isArray(res?.entries) ? res.entries : [];
      const entries: DirEntry[] = list.map((e) => ({
        name: String(e.name ?? ''),
        isDirectory: !!e.isDirectory,
        size: Number.isFinite(Number(e.size)) ? Number(e.size) : -1,
        mtimeMs: e.mtime != null && Number.isFinite(Number(e.mtime)) ? Number(e.mtime) : undefined,
      }));
      this.auxDirs.set(clean, entries);
      return entries;
    } catch {
      return null;
    }
  }

  /** 判断非 region 文件是否存在（通过 listAuxDir 检查，不触发整文件下载）。 */
  async existsAux(rel: string): Promise<boolean> {
    const clean = rel.replace(/^\/+|\/+$/g, '');
    if (this.files.has(clean)) return true;
    const cut = clean.lastIndexOf('/');
    const dir = cut < 0 ? '' : clean.slice(0, cut);
    const name = cut < 0 ? clean : clean.slice(cut + 1);
    const list = await this.listAuxDir(dir);
    return !!list?.some((e) => e.name === name);
  }

  /** 读服务器实例根目录下的单文件（例如 /usernamecache.json、/usercache.json）。 */
  async readServerRoot(filename: string): Promise<Uint8Array | null> {
    const safe = filename.replace(/^\/+/, '');
    if (!safe || safe.includes('/') || safe.includes('\\') || safe.includes('..')) return null;
    if (this.serverRootFiles.has(safe)) return this.serverRootFiles.get(safe)!;
    this.assertAlive();
    try {
      const res = await fetch(
        `/api/mcsm/${encodeURIComponent(this.opts.connectionId)}/file?path=${encodeURIComponent(`/${safe}`)}`,
      );
      if (!res.ok) {
        if (res.status === 404 || res.status === 410) {
          // 区分「连接过期」和「文件不存在」
          const text = await res.text().catch(() => '');
          if (/连接不存在|连接已过期/.test(text)) this.markDead();
        }
        this.serverRootFiles.set(safe, null);
        return null;
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      this.serverRootFiles.set(safe, bytes);
      return bytes;
    } catch {
      return null;
    }
  }

  /** 绕开 region 的 220ms 限速：小文件与 entities/playerdata 直读 bridge（带重试）。 */
  async readAux(rel: string): Promise<Uint8Array> {
    const clean = rel.replace(/^\/+|\/+$/g, '');
    const hit = await this.cached(clean);
    if (hit) return hit;
    const bytes = await this.withRetry(() => this.viaBridge(clean));
    if (this.vfs) {
      await this.vfs.write(`${this.cachePrefix}/${clean}`, bytes, { backup: false }).catch(() => undefined);
    }
    return bytes;
  }
}

/** bridge 的只读接口（files/list 等）。 */
async function getJson(url: string): Promise<any> {
  const res = await fetch(url);
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : `HTTP ${res.status}`);
  return data;
}

/** bridge 的写接口：带 x-confirm-write；错误体是 JSON {error}。 */
async function postJson(url: string, body: unknown, confirm = false): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      ...(body instanceof Uint8Array ? { 'content-type': 'application/octet-stream' } : { 'content-type': 'application/json' }),
      ...(confirm ? { 'x-confirm-write': '1' } : {}),
    },
    body: (body instanceof Uint8Array ? body : JSON.stringify(body)) as BodyInit,
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : `HTTP ${res.status}`);
  return data;
}

async function sha1Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', data as unknown as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
