/**
 * MCSManager v10 文件 API 客户端（PLAN §8）。
 *
 * 走的是「票据 + daemon 直连」：
 *   下载 POST /api/files/download → {password, addr} → GET <daemon>/download/<password>/<name>
 *   上传 POST /api/files/upload   → {password, addr} → POST <daemon>/upload-new/<password>?...
 *                                                    → 2MB 分片 POST <daemon>/upload-piece/<id>?offset=…
 *   备份 POST /api/files/copy     {"targets":[[src, src+".bak"]]}
 *
 * 注意：票据里的 addr 常是 `localhost:24444`，跨机时必须用配置里的 daemon 覆盖。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { URL } from 'node:url';

export interface McsmConfig {
  /** 面板地址，如 http://192.168.1.41:23333 */
  base: string;
  /** daemon 地址（可选；不填则用票据里的 addr） */
  daemon?: string;
  /** 连接面板时可以为空，选实例后再补 */
  daemonId?: string;
  uuid?: string;
  apikey: string;
  /** 选中实例后回填，便于 UI 显示 */
  nickname?: string;
  /** 允许自签证书（仅显式开启） */
  insecure?: boolean;
  /** 世界目录在实例内的路径，如 /world */
  worldPath?: string;
}

export class McsmError extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.name = 'McsmError';
    this.status = status;
  }
}

export interface RemoteEntry {
  name: string;
  isDirectory: boolean;
  size: number;
  mtime: number | null;
}

interface Ticket {
  password: string;
  addr: string;
}

interface RequestOptions {
  method: 'GET' | 'POST' | 'HEAD' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  body?: Buffer | string;
  timeoutMs?: number;
  insecure?: boolean;
}

function requestRaw(opts: RequestOptions): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  const url = new URL(opts.url);
  const isHttps = url.protocol === 'https:';
  const mod = isHttps ? https : http;
  const timeoutMs = opts.timeoutMs ?? 120_000;

  return new Promise((resolve, reject) => {
    const req = mod.request(
      url,
      {
        method: opts.method,
        headers: opts.headers,
        ...(isHttps && opts.insecure ? { rejectUnauthorized: false } : {}),
        agent: isHttps && opts.insecure ? new https.Agent({ rejectUnauthorized: false }) : undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`请求超时（${timeoutMs}ms）：${opts.url}`)));
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

async function requestJson(opts: RequestOptions): Promise<any> {
  const res = await requestRaw({ ...opts, headers: { accept: 'application/json', ...(opts.headers ?? {}) } });
  const text = res.body.toString('utf8');
  if (res.status < 200 || res.status >= 300) {
    throw new McsmError(`HTTP ${res.status}：${truncate(text, 300)}`, res.status);
  }
  try {
    return JSON.parse(text);
  } catch {
    const html = /^\s*</.test(text);
    throw new McsmError(
      html
        ? `面板返回的是网页而不是接口数据（多半是地址里带了 UI 路径或 #路由，或协议选错）：${truncate(text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), 200)}`
        : `响应不是 JSON：${truncate(text, 300)}`,
      res.status,
    );
  }
}

function truncate(s: string, n: number) {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/**
 * 把底层网络 / TLS 错误翻译成可操作提示。
 *
 * 现在面板可选 http / https，最常见的失败就是协议选错（https 端口收到明文，
 * 或 http 端口收到 TLS 握手），Nginx 会回一段 HTML，原样抛给用户很难读。
 */
export function explainMcsmError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const s = raw.toLowerCase();
  // HTML 错误页（Nginx / MCSM 网关）只留文字，别把标签糊到用户脸上
  const clean = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const hint = (msg: string) => `${msg}（${truncate(clean, 140)}）`;
  if (/plain http request was sent to https port|http request was sent to an https/.test(s))
    return hint('这个端口只接受 https：把上面的协议切到 https 再试');
  if (/wrong version number|eproto|ssl routines|unknown protocol|packet length too long|record layer failure/.test(s))
    return hint('这个端口是明文 http：把上面的协议切到 http 再试');
  if (/self[- ]signed|unable to (get|verify) (the )?(local )?issuer|depth zero|certificate/.test(s))
    return hint('面板证书不受信任（自签 / 私有 CA）：勾选「允许自签证书」再试');
  if (/enotfound|eai_again|getaddrinfo/.test(s)) return hint('面板域名解析失败：检查地址拼写');
  if (/econnrefused|ehostunreach|enetunreach/.test(s)) return hint('面板拒绝连接：端口没开或被防火墙 / 安全组挡住');
  if (/etimedout|timeout|超时/i.test(raw)) return hint('连接面板超时：检查地址、端口与网络');
  return raw;
}

/**
 * MCSM 面板 UI 的路由名：用户常常直接把浏览器地址栏里的
 * `http://host:port/#/instances` 粘进来，`#` 之后是前端路由，不是 API 路径。
 * 这些段一旦留在 base 里，请求会变成 `http://host:port/#/instances/api/auth`，
 * 浏览器/环境只把 `#` 前的内容发出去 → 拿到面板的 HTML → 「响应不是 JSON」。
 */
const PANEL_UI_ROUTES = new Set([
  'instances', 'dashboard', 'terminal', 'files', 'file', 'settings', 'login', 'overview',
  'users', 'daemons', 'daemon', 'market', 'system', 'apps', 'store', 'instance', 'home', 'index',
]);

function normalizeBase(base: string): string {
  let b = base.trim();
  if (!b) throw new McsmError('面板地址为空');
  if (!/^https?:\/\//i.test(b)) b = `http://${b}`;

  let url: URL;
  try {
    url = new URL(b);
  } catch {
    throw new McsmError(`面板地址格式不对：${b}（示例：http://1.2.3.4:23333）`);
  }
  // 1) 去掉 #hash 与 ?query —— 前者是前端路由，后者是列表筛选条件，都不属于 API 基址
  url.hash = '';
  url.search = '';
  // 2) 路径只有当它像「面板 UI 路由」时才丢掉；`/mcsm` 这类反代前缀要保留
  const first = url.pathname.split('/').filter(Boolean)[0]?.toLowerCase() ?? '';
  if (PANEL_UI_ROUTES.has(first)) url.pathname = '/';
  // 3) 去掉末尾多余的斜杠
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host}${path === '/' ? '' : path}`;
}

/**
 * 把 MCSM 里各种写法的 daemon 地址统一成 HTTP(S) 基址。
 *
 * 实测面板 `remote_services` / 票据里的 `ip`、`addr` 会返回 `wss://host:35555`
 * 这类 WebSocket 地址；直接当 HTTP 用会解析出主机名 `wss`（ENOTFOUND wss）。
 */
export function daemonBaseFrom(raw: string, panelUrl?: URL, fallbackPort?: number, prefix = ''): string {
  let s = (raw ?? '').trim();
  if (!s) return '';
  let proto = panelUrl?.protocol === 'https:' ? 'https' : 'http';
  const m = /^(wss|ws|https?):\/\//i.exec(s);
  if (m) {
    const p = m[1].toLowerCase();
    proto = p === 'wss' ? 'https' : p === 'ws' ? 'http' : p;
    s = s.slice(m[0].length);
  }
  s = s.replace(/^\/+/, '');
  const slash = s.indexOf('/');
  let host = slash >= 0 ? s.slice(0, slash) : s;
  const pathPrefix = slash >= 0 ? s.slice(slash) : '';
  host = host.replace(/\/+$/, '');
  if (!/:\d+$/.test(host) && fallbackPort) host = `${host}:${fallbackPort}`;
  return `${proto}://${host}${pathPrefix}${prefix}`.replace(/\/+$/, '');
}

function ticketDaemonBase(cfg: McsmConfig, ticket: Ticket): string {
  if (cfg.daemon) return daemonBaseFrom(cfg.daemon);
  const addr = (ticket.addr ?? '').trim();
  if (!addr) throw new McsmError('票据没有返回 addr，且未配置 daemon 地址');
  return daemonBaseFrom(addr);
}

const UPLOAD_CHUNK = 2 * 1024 * 1024;

/** 从「此操作冷却中，约 N 秒后可继续操作」里取等待秒数（MCSM 普通用户的按接口限速）。 */
function cooldownSeconds(err: unknown): number | null {
  if (!(err instanceof McsmError)) return null;
  const m = /冷却中[^0-9]*([\d.]+)\s*秒/.exec(err.message) ?? /cooldown[^0-9]*([\d.]+)/i.exec(err.message);
  if (!m) return null;
  const hinted = Number(m[1]);
  // MCSM 的冷却键由 500ms 定时器清理，0.1s 的限速实际能持续 ~0.6s；
  // 提示里常是「约 0 秒」，等 2s 会白白拖慢分页（6000 个文件要 60+ 页）。
  const wait = Number.isFinite(hinted) && hinted > 0.2 ? hinted : 0.65;
  return Math.min(10, wait);
}

/** 把 MCSM 实例里的 hostIp（常说 wss://host:port）换成 daemon 的 HTTP(S) 基址。 */
function daemonUrlFromHostIp(raw: string, panelUrl: URL): string {
  const addr = (raw ?? '').trim();
  if (!addr) return '';
  if (addr.startsWith('wss://')) return `https://${addr.slice(6)}`.replace(/\/+$/, '');
  if (addr.startsWith('ws://')) return `http://${addr.slice(5)}`.replace(/\/+$/, '');
  if (/^https?:\/\//i.test(addr)) return addr.replace(/\/+$/, '');
  return `${panelUrl.protocol === 'https:' ? 'https' : 'http'}://${addr}`.replace(/\/+$/, '');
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

export interface McsmDiscovery {
  daemons: McsmDaemon[];
  instances: McsmInstance[];
}

export class McsmClient {
  readonly config: McsmConfig;
  private discovery: McsmDiscovery | null = null;
  /**
   * 密钥角色。MCSM 的 apikey 是「按用户」的：管理员密钥能看节点列表，
   * 普通用户密钥访问 /api/overview、/api/service/remote_services 会拿到 403
   * 「密钥不正确」——和密钥填错完全同一个响应，所以必须走不同接口探测。
   */
  role: 'admin' | 'user' | null = null;

  private apiKeyQuery(): string {
    return `apikey=${encodeURIComponent(this.config.apikey)}`;
  }

  constructor(cfg: McsmConfig) {
    if (!cfg.apikey) throw new McsmError('apikey 不能为空');
    this.config = {
      ...cfg,
      base: normalizeBase(cfg.base),
      daemon: cfg.daemon ? normalizeBase(cfg.daemon) : undefined,
      daemonId: cfg.daemonId ?? '',
      uuid: cfg.uuid ?? '',
    };
  }

  /**
   * 面板 API 请求：统一带上 insecure 与 X-Requested-With（后者是 MCSM 用户级接口的要求）。
   *
   * 普通用户密钥会触发面板的按接口冷却（文件类 2~3 秒），返回 500「此操作冷却中」；
   * 这里按提示秒数等待后重试，管理员密钥不受影响。
   */
  private async panelJson(opts: RequestOptions) {
    const req = {
      ...opts,
      insecure: this.config.insecure,
      headers: { 'x-requested-with': 'XMLHttpRequest', ...(opts.headers ?? {}) },
    };
    for (let attempt = 0; ; attempt++) {
      try {
        return await requestJson(req);
      } catch (err) {
        const wait = cooldownSeconds(err);
        if (wait == null || attempt >= 5) throw err;
        await sleep(wait * 1000 + 120);
      }
    }
  }

  /** 面板里所有 daemon 与实例（管理员走节点列表；普通用户密钥退回 /api/auth）。 */
  async discover(): Promise<McsmDiscovery> {
    if (this.role === 'user') return this.discoverAsUser();
    try {
      const admin = await this.discoverAsAdmin();
      this.role = 'admin';
      return admin;
    } catch (err) {
      // 403 = 该密钥不是管理员（MCSM 对「权限不足」也回「密钥不正确」）
      if (!(err instanceof McsmError && err.status === 403)) throw err;
      const user = await this.discoverAsUser();
      this.role = 'user';
      return user;
    }
  }

  private async discoverAsAdmin(): Promise<McsmDiscovery> {
    const res = await this.panelJson({ method: 'GET', url: `${this.config.base}/api/service/remote_services?${this.apiKeyQuery()}` });
    if (res?.status !== 200 || !Array.isArray(res.data)) throw new McsmError(`面板没有返回 daemon 列表：${truncate(JSON.stringify(res), 200)}`);
    const panelUrl = new URL(this.config.base);
    const protocol = panelUrl.protocol === 'https:' ? 'https' : 'http';
    const daemons: McsmDaemon[] = [];
    const instances: McsmInstance[] = [];
    for (const d of res.data as any[]) {
      const rawIp = String(d.ip ?? '').trim();
      const loopback = !rawIp || /^(localhost|127\.0\.0\.1|0\.0\.0\.0|::1)$/i.test(rawIp.replace(/^(wss?|https?):\/\//i, '').replace(/:\d+.*$/, ''));
      const port = Number(d.port ?? 24444);
      const url = daemonBaseFrom(loopback ? panelUrl.hostname : rawIp, panelUrl, port, String(d.prefix ?? ''));
      const daemonId = String(d.uuid ?? '');
      const daemonName = String(d.remarks || url);
      daemons.push({ id: daemonId, name: daemonName, url, available: d.available !== false });
      for (const inst of d.instances ?? []) {
        instances.push({
          uuid: String(inst.instanceUuid ?? ''),
          nickname: String(inst.config?.nickname ?? inst.instanceUuid ?? ''),
          daemonId,
          daemonName,
          daemonUrl: url,
          status: Number(inst.status ?? 0),
          type: String(inst.config?.type ?? ''),
          started: Number(inst.started ?? 0) === 1,
        });
      }
    }
    this.discovery = { daemons, instances };
    return this.discovery;
  }

  /**
   * 普通用户密钥的发现路径：`/api/auth?advanced=true` 会带上该账号名下的实例
   * （含 nickname / daemonId / hostIp），拿不到节点备注与全局状态，但足够打开存档。
   */
  private async discoverAsUser(): Promise<McsmDiscovery> {
    const res = await this.panelJson({ method: 'GET', url: `${this.config.base}/api/auth?advanced=true&${this.apiKeyQuery()}` });
    const data = res?.data;
    if (!data || !Array.isArray(data.instances)) {
      throw new McsmError(`面板没有返回实例列表：${truncate(JSON.stringify(res), 200)}`);
    }
    const panelUrl = new URL(this.config.base);
    const daemons: McsmDaemon[] = [];
    const instances: McsmInstance[] = [];
    const byDaemon = new Map<string, McsmDaemon>();
    for (const inst of data.instances as any[]) {
      const uuid = String(inst.instanceUuid ?? '');
      if (!uuid) continue;
      const daemonId = String(inst.daemonId ?? '');
      let daemon = byDaemon.get(daemonId);
      if (!daemon) {
        const url = daemonUrlFromHostIp(String(inst.hostIp ?? ''), panelUrl);
        daemon = { id: daemonId, name: String(inst.remarks || url || panelUrl.hostname), url, available: true };
        byDaemon.set(daemonId, daemon);
        daemons.push(daemon);
      }
      const status = Number(inst.status ?? 0);
      instances.push({
        uuid,
        nickname: String(inst.nickname ?? uuid),
        daemonId,
        daemonName: daemon.name,
        daemonUrl: daemon.url,
        status,
        type: String(inst.type ?? 'minecraft/java'),
        // MCSM 里 status 3 = 运行中
        started: status === 3,
      });
    }
    this.discovery = { daemons, instances };
    return this.discovery;
  }

  get knownInstances(): McsmInstance[] {
    return this.discovery?.instances ?? [];
  }

  /** 选中一个实例：补 uuid / daemonId / daemon 地址（票据里的 localhost 也能用）。 */
  async selectInstance(uuid: string): Promise<McsmInstance> {
    if (!this.discovery) await this.discover();
    const inst = this.discovery!.instances.find((i) => i.uuid === uuid);
    if (!inst) throw new McsmError(`面板里没有实例 ${uuid}`, 404);
    this.config.uuid = inst.uuid;
    this.config.daemonId = inst.daemonId;
    // hostIp 缺失时留空：下载/上传会自动退回票据里的 addr
    this.config.daemon = inst.daemonUrl || undefined;
    this.config.nickname = inst.nickname;
    return inst;
  }

  private requireInstance(): void {
    if (!this.config.uuid) throw new McsmError('请先选择一个实例', 400);
  }

  /** 脱敏后的配置（可以安全发给前端）。 */
  get publicConfig() {
    return {
      base: this.config.base,
      daemon: this.config.daemon ?? null,
      daemonId: this.config.daemonId ?? '',
      uuid: this.config.uuid ?? '',
      nickname: this.config.nickname ?? null,
      apikeyMasked: `${this.config.apikey.slice(0, 4)}…`,
      role: this.role,
      insecure: !!this.config.insecure,
      worldPath: this.config.worldPath ?? null,
    };
  }

  private url(pathname: string, params: Record<string, string | number | undefined> = {}): string {
    const u = new URL(this.config.base + pathname);
    if (this.config.daemonId) u.searchParams.set('daemonId', this.config.daemonId);
    if (this.config.uuid) u.searchParams.set('uuid', this.config.uuid);
    u.searchParams.set('apikey', this.config.apikey);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, String(v));
    return u.toString();
  }

  private panelPost(pathname: string, params: Record<string, string | number | undefined> = {}, body?: unknown) {
    return this.panelJson({
      method: 'POST',
      url: this.url(pathname, params),
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  /** 连通性检查：overview 是管理员接口，普通用户密钥退回 /api/auth 验证。 */
  async ping(): Promise<void> {
    let firstError: unknown = null;
    try {
      const res = await this.panelJson({ method: 'GET', url: `${this.config.base}/api/overview?${this.apiKeyQuery()}` });
      if (res?.status === 200) {
        this.role = 'admin';
        return;
      }
    } catch (err) {
      firstError = err;
    }
    const me = await this.panelJson({ method: 'GET', url: `${this.config.base}/api/auth?advanced=true&${this.apiKeyQuery()}` }).catch(() => null);
    if (me?.status === 200 && me.data) {
      this.role = 'user';
      return;
    }
    if (firstError) throw firstError;
    throw new McsmError('apikey 无效或面板不可达');
  }

  /** 往实例 stdin 发一条命令（面板 API；不需要 reload，游戏侧立即执行）。 */
  async command(cmd: string): Promise<boolean> {
    this.requireInstance();
    const u = new URL(this.config.base + '/api/protected_instance/command');
    u.searchParams.set('daemonId', this.config.daemonId ?? '');
    u.searchParams.set('uuid', this.config.uuid ?? '');
    u.searchParams.set('apikey', this.config.apikey);
    u.searchParams.set('command', cmd);
    const res = await this.panelJson({ method: 'POST', url: u.toString() });
    if (res?.status && Number(res.status) >= 400) {
      const detail = truncate(JSON.stringify(res), 200);
      // 「实例实际进程不存在」= 服务器没开，这是最常见的失败原因；
      // 原样抛出 MCSM 的英文/机翻措辞用户看不懂，这里翻成人话。
      if (/实例实际进程不存在|process not found|not running/i.test(detail)) {
        throw new McsmError('实例没有在运行：在线操作走的是实例命令，请先启动服务器（离线修改不受影响）', 409);
      }
      throw new McsmError(`命令执行失败：${detail}`);
    }
    return true;
  }

  /** 读实例控制台输出（命令的回显都在这）。 */
  async outputlog(size = 400): Promise<string> {
    this.requireInstance();
    const u = new URL(this.config.base + '/api/protected_instance/outputlog');
    u.searchParams.set('daemonId', this.config.daemonId ?? '');
    u.searchParams.set('uuid', this.config.uuid ?? '');
    u.searchParams.set('apikey', this.config.apikey);
    const res = await this.panelJson({ method: 'GET', url: u.toString() });
    const data = res?.data ?? res;
    if (Array.isArray(data)) return data.join('\n');
    if (typeof data === 'string') return data;
    return JSON.stringify(res).slice(0, 4000);
  }

  async list(target: string, pageSize = 200): Promise<RemoteEntry[]> {
    this.requireInstance();
    const q = target && target !== '/' ? target.replace(/\/+$/, '') : '/';
    const perPage = Math.max(1, Math.min(100, pageSize));
    const out: RemoteEntry[] = [];
    let total = Infinity;
    // 面板把 page_size 硬限制在 100，大世界（6k+ 文件）要翻几十页；别用固定 40 页截断
    for (let page = 0; page < 400 && out.length < Math.min(total, pageSize); page++) {
      // 注意：MCSM 10.12.4 必须带 file_name（哪怕为空），否则 files/list 恒为空
      const res = await this.panelJson({
        method: 'GET',
        url: this.url('/api/files/list', { target: q, page, page_size: perPage, file_name: '' }),
      });
      const data = res?.data ?? res;
      const items: any[] = Array.isArray(data) ? data : (data?.items ?? data?.files ?? []);
      if (!Array.isArray(items)) throw new McsmError(`files/list 返回格式无法识别：${truncate(JSON.stringify(res), 200)}`);
      total = Number(data?.total ?? items.length) || items.length;
      for (const it of items) {
        out.push({
          name: String(it.name ?? it.fileName ?? path.basename(String(it.path ?? ''))),
          // MCSM：type 0 = 目录，type 1 = 文件
          isDirectory: it.isDir !== undefined ? !!it.isDir : Number(it.type) === 0,
          size: Number(it.size ?? 0),
          mtime: Number(it.mtime ?? it.modifyTime ?? 0) || null,
        });
      }
      if (items.length === 0) break;
    }
    return out;
  }

  /** 只列 region 文件（名称 + 大小），用于地图按需加载。 */
  async listRegions(remoteWorld: string): Promise<RemoteEntry[]> {
    const dir = `${remoteWorld.replace(/\/+$/, '')}/region`;
    return (await this.list(dir, 100_000)).filter((e) => !e.isDirectory && e.name.endsWith('.mca'));
  }

  async findWorldPath(): Promise<string | null> {
    this.requireInstance();
    if (this.config.worldPath) return this.config.worldPath;
    const root = await this.list('/');
    const names = new Set(root.map((e) => e.name));
    for (const cand of ['world', 'World', 'saves']) {
      if (names.has(cand)) {
        const inner = await this.list(`/${cand}`).catch(() => []);
        if (inner.some((e) => e.name === 'level.dat')) return `/${cand}`;
        if (cand === 'saves') {
          for (const sub of inner.filter((e) => e.isDirectory)) {
            const deeper = await this.list(`/saves/${sub.name}`).catch(() => []);
            if (deeper.some((e) => e.name === 'level.dat')) return `/saves/${sub.name}`;
          }
        }
      }
    }
    if (names.has('level.dat')) return '/';
    // 列表接口不可用（10.12.4 + daemon 4.12.2）时用票据 + HEAD 探测常见目录
    for (const cand of ['/world', '/server/world', '/mc/world', '/minecraft/world', '/saves/world']) {
      if (await this.exists(`${cand}/level.dat`)) return cand;
    }
    return null;
  }

  /**
   * 探测某个远端文件是否存在。
   *
   * 有些面板/daemon 组合（如 10.12.4 + 4.12.2）的 `files/list` 恒返回空，
   * 只能靠「申请下载票据 + HEAD」来判断存在性。HEAD 不消耗文件内容，代价很低。
   */
  async exists(remote: string): Promise<boolean> {
    try {
      const ticket = await this.downloadTicket(remote);
      const base = ticketDaemonBase(this.config, ticket);
      const url = `${base}/download/${encodeURIComponent(ticket.password)}/${encodeURIComponent(path.posix.basename(remote))}`;
      const res = await requestRaw({ method: 'HEAD', url, insecure: this.config.insecure });
      return res.status >= 200 && res.status < 300;
    } catch {
      return false;
    }
  }

  /** 在 world/region 下探测常见 region 文件名（列表接口不可用时的兜底）。 */
  async probeRegions(remoteWorld: string, names?: string[]): Promise<string[]> {
    const candidates =
      names ??
      ['r.0.0.mca', 'r.-1.-1.mca', 'r.-1.0.mca', 'r.0.-1.mca', 'r.1.0.mca', 'r.0.1.mca', 'r.-1.1.mca', 'r.1.-1.mca'];
    const out: string[] = [];
    for (const name of candidates) {
      if (await this.exists(`${remoteWorld.replace(/\/+$/, '')}/region/${name}`)) out.push(name);
    }
    return out;
  }

  /** 给浏览器直连用的下载票据（浏览器自己访问 daemon，避免绕行 bridge）。 */
  async ticketForDownload(remote: string): Promise<{ password: string; base: string }> {
    this.requireInstance();
    const ticket = await this.downloadTicket(remote);
    return { password: ticket.password, base: ticketDaemonBase(this.config, ticket) };
  }

  /** 给浏览器直连用的上传票据。 */
  async ticketForUpload(dir: string): Promise<{ password: string; base: string }> {
    this.requireInstance();
    const ticket = await this.uploadTicket(dir);
    return { password: ticket.password, base: ticketDaemonBase(this.config, ticket) };
  }

  private async downloadTicket(remote: string): Promise<Ticket> {
    const res = await this.panelPost('/api/files/download', { file_name: remote });
    const data = res?.data ?? res;
    if (!data || !data.password) throw new McsmError(`申请下载票据失败：${truncate(JSON.stringify(res), 300)}`);
    return { password: String(data.password), addr: String(data.addr ?? '') };
  }

  /** 下载实例内文件到本地路径。 */
  async download(remote: string, localPath: string): Promise<{ bytes: number; sha1: string }> {
    this.requireInstance();
    const ticket = await this.downloadTicket(remote);
    const base = ticketDaemonBase(this.config, ticket);
    const url = `${base}/download/${encodeURIComponent(ticket.password)}/${encodeURIComponent(path.posix.basename(remote))}`;
    const res = await requestRaw({ method: 'GET', url, insecure: this.config.insecure });
    if (res.status < 200 || res.status >= 300) throw new McsmError(`下载失败 HTTP ${res.status}：${truncate(res.body.toString('utf8'), 200)}`, res.status);
    await fsp.mkdir(path.dirname(localPath), { recursive: true });
    const tmp = `${localPath}.part`;
    await fsp.writeFile(tmp, res.body);
    await fsp.rename(tmp, localPath);
    return { bytes: res.body.length, sha1: createHash('sha1').update(res.body).digest('hex') };
  }

  /** 实例内复制一份 .bak（不落本地）。 */
  async backup(remote: string, dest?: string): Promise<string> {
    this.requireInstance();
    const target = dest ?? `${remote}.bak`;
    const res = await this.panelPost('/api/files/copy', {}, { targets: [[remote, target]] });
    if (res?.status && typeof res.status === 'number' && res.status >= 400) {
      throw new McsmError(`实例内备份失败：${truncate(JSON.stringify(res), 300)}`);
    }
    return target;
  }

  /** 删除实例内文件（MCSM v10 是 DELETE /api/files + {targets}）。 */
  async delete(remotes: string[]): Promise<number> {
    this.requireInstance();
    const u = new URL(this.config.base + '/api/files');
    u.searchParams.set('daemonId', this.config.daemonId ?? '');
    u.searchParams.set('uuid', this.config.uuid ?? '');
    u.searchParams.set('apikey', this.config.apikey);
    const payload = JSON.stringify({ targets: remotes });
    const res = await this.panelJson({
      method: 'DELETE',
      url: u.toString(),
      // DELETE 没有 body 时 Express 可能拒绝 chunked 请求，显式给 content-length 更稳
      headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) },
      body: payload,
    });
    if (res?.status && Number(res.status) >= 400) throw new McsmError(`删除失败：${truncate(JSON.stringify(res), 300)}`);
    return remotes.length;
  }

  private async uploadTicket(dir: string): Promise<Ticket> {
    const res = await this.panelPost('/api/files/upload', { upload_dir: dir });
    const data = res?.data ?? res;
    if (!data || !data.password) throw new McsmError(`申请上传票据失败：${truncate(JSON.stringify(res), 300)}`);
    return { password: String(data.password), addr: String(data.addr ?? '') };
  }

  /**
   * 分片上传到实例目录，覆盖同名文件。
   * `filenameOverride` 可以改远端文件名（例如上传到不冲突的验证名）。
   */
  async upload(
    localPath: string,
    remoteDir: string,
    filenameOverride?: string,
  ): Promise<{ bytes: number; sha1: string; remote: string }> {
    this.requireInstance();
    const filename = filenameOverride ?? path.basename(localPath);
    const data = await fsp.readFile(localPath);
    const sha1 = createHash('sha1').update(data).digest('hex');
    const ticket = await this.uploadTicket(remoteDir);
    const base = ticketDaemonBase(this.config, ticket);

    const newUrl =
      `${base}/upload-new/${encodeURIComponent(ticket.password)}` +
      `?filename=${encodeURIComponent(filename)}&size=${data.length}&sum=${sha1}&overwrite=true`;
    const created = await requestJson({ method: 'POST', url: newUrl, insecure: this.config.insecure });
    const id = created?.data?.id ?? created?.id;
    if (!id) throw new McsmError(`upload-new 未返回 id：${truncate(JSON.stringify(created), 300)}`);

    for (let offset = 0; offset < data.length; offset += UPLOAD_CHUNK) {
      const piece = data.subarray(offset, Math.min(offset + UPLOAD_CHUNK, data.length));
      const form = multipart('file', filename, piece);
      const url = `${base}/upload-piece/${encodeURIComponent(String(id))}?offset=${offset}`;
      const res = await requestRaw({
        method: 'POST',
        url,
        headers: { 'content-type': form.contentType, 'content-length': String(form.body.length) },
        body: form.body,
        insecure: this.config.insecure,
      });
      if (res.status < 200 || res.status >= 300) {
        throw new McsmError(`分片上传失败（offset=${offset}）HTTP ${res.status}：${truncate(res.body.toString('utf8'), 200)}`, res.status);
      }
      const body = res.body.toString('utf8');
      if (body.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(body);
          if (parsed?.status && Number(parsed.status) >= 400) {
            throw new McsmError(`分片上传被拒绝：${truncate(body, 200)}`);
          }
        } catch (err) {
          if (err instanceof McsmError) throw err;
        }
      }
    }
    return { bytes: data.length, sha1, remote: `${remoteDir.replace(/\/+$/, '')}/${filename}` };
  }
}

/** 构造 multipart/form-data（单文件字段）。 */
export function multipart(field: string, filename: string, data: Uint8Array): { body: Buffer; contentType: string } {
  const boundary = `----SaveEditor${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`,
    'utf8',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return { body: Buffer.concat([head, Buffer.from(data), tail]), contentType: `multipart/form-data; boundary=${boundary}` };
}

/** 从 JSON 配置构造客户端（可来自 data/mcsm.json 或前端提交）。 */
export function clientFromJson(json: unknown): McsmClient {
  if (!json || typeof json !== 'object') throw new McsmError('MCSM 配置必须是对象');
  const o = json as Record<string, unknown>;
  const pick = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : '');
  return new McsmClient({
    base: pick('base'),
    daemon: pick('daemon') || undefined,
    daemonId: pick('daemonId'),
    uuid: pick('uuid'),
    apikey: pick('apikey'),
    insecure: o.insecure === true,
    worldPath: pick('worldPath') || undefined,
  });
}

export async function loadMcsmConfigFile(file: string): Promise<McsmConfig | null> {
  try {
    const raw = await fsp.readFile(file, 'utf8');
    return JSON.parse(raw) as McsmConfig;
  } catch {
    return null;
  }
}

/** 保存配置（0600，仅本机可读）。apikey 不写日志、不回显。 */
export async function saveMcsmConfigFile(file: string, cfg: McsmConfig): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  try {
    await fsp.chmod(file, 0o600);
  } catch {
    /* Windows 上忽略 */
  }
}

export { fs };
