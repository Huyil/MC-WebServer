/**
 * MCSM 面板 + daemon 的最小 mock，用于无实例环境下跑通 P2 全链路。
 *
 * 真实面板把文件操作拆成「票据」+「daemon 传输」，这里如实模拟：
 *  - 面板：files/list、files/download、files/upload、files/copy
 *  - daemon：/download/<password>/<name>、/upload-new/<password>、/upload-piece/<id>?offset=
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';

export interface MockOptions {
  apikey: string;
  /** 普通用户密钥：overview / remote_services 会 403，但 files/* 与 /api/auth 可用 */
  userKey?: string;
  daemonId: string;
  uuid: string;
  /** 实例内路径 → 内容 */
  files: Record<string, Buffer>;
  /** 面板谎报的 daemon 地址（模拟 localhost 票据，验证覆盖逻辑） */
  lyingAddr?: string;
}

interface TicketData {
  kind: 'download' | 'upload';
  path?: string;
  dir?: string;
}

interface UploadSession {
  password: string;
  filename: string;
  size: number;
  sum: string;
  dir: string;
  received: Buffer[];
  receivedBytes: number;
}

function json(res: http.ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export class McsmMock {
  files = new Map<string, Buffer>();
  copies: { from: string; to: string }[] = [];
  requests: string[] = [];
  private tickets = new Map<string, TicketData>();
  private uploads = new Map<string, UploadSession>();
  private panel: http.Server;
  private daemon: http.Server;
  panelUrl = '';
  daemonUrl = '';
  private readonly opts: MockOptions;

  private constructor(opts: MockOptions) {
    this.opts = opts;
    for (const [k, v] of Object.entries(opts.files)) this.files.set(k, v);
    this.panel = http.createServer((req, res) => this.handlePanel(req, res));
    this.daemon = http.createServer((req, res) => this.handleDaemon(req, res));
  }

  static async start(opts: MockOptions): Promise<McsmMock> {
    const mock = new McsmMock(opts);
    await new Promise<void>((r) => mock.panel.listen(0, '127.0.0.1', () => r()));
    await new Promise<void>((r) => mock.daemon.listen(0, '127.0.0.1', () => r()));
    mock.panelUrl = `http://127.0.0.1:${(mock.panel.address() as AddressInfo).port}`;
    mock.daemonUrl = `http://127.0.0.1:${(mock.daemon.address() as AddressInfo).port}`;
    return mock;
  }

  async close(): Promise<void> {
    await new Promise<void>((r) => this.panel.close(() => r()));
    await new Promise<void>((r) => this.daemon.close(() => r()));
  }

  /** 允许测试读取实例内文件（模拟「再下载校验」）。 */
  file(remote: string): Buffer | undefined {
    return this.files.get(normalize(remote));
  }

  // ------------------------------------------------------------ 面板

  private role(url: URL): 'admin' | 'user' | null {
    const key = url.searchParams.get('apikey');
    if (key && key === this.opts.apikey) return 'admin';
    if (key && this.opts.userKey && key === this.opts.userKey) return 'user';
    return null;
  }

  private async handlePanel(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? '/', this.panelUrl);
    this.requests.push(`${req.method} ${url.pathname}`);
    const role = this.role(url);
    // MCSM 对「密钥不存在」和「权限不足」返回同一句「密钥不正确」
    if (!role) return json(res, 403, { status: 403, data: '密钥不正确' });
    if ((url.pathname === '/api/overview' || url.pathname === '/api/service/remote_services') && role !== 'admin') {
      return json(res, 403, { status: 403, data: '密钥不正确' });
    }

    if (url.pathname === '/api/auth') {
      if (String(req.headers['x-requested-with'] ?? '').toLowerCase() !== 'xmlhttprequest') {
        return json(res, 404, { status: 404, data: '[404] Not Found' });
      }
      return json(res, 200, {
        status: 200,
        data: {
          uuid: 'mock-user',
          userName: 'mock',
          instances: [
            {
              instanceUuid: this.opts.uuid ?? 'instance-1',
              daemonId: this.opts.daemonId ?? 'daemon-1',
              nickname: 'Mock World',
              status: 3,
              hostIp: this.daemonUrl,
              remarks: 'Mock Host',
            },
          ],
        },
      });
    }

    if (url.pathname === '/api/overview') {
      return json(res, 200, { status: 200, data: { version: '10.mock', process: { cpu: 0, memory: 0 } } });
    }

    if (url.pathname === '/api/service/remote_services') {
      return json(res, 200, {
        status: 200,
        data: [
          {
            uuid: this.opts.daemonId ?? 'daemon-1',
            ip: 'localhost',
            port: new URL(this.daemonUrl).port || 24444,
            prefix: '',
            available: true,
            remarks: 'Mock Host',
            instances: [{ instanceUuid: this.opts.uuid ?? 'instance-1', status: 3, started: 1, config: { nickname: 'Mock World', type: 'minecraft/java' } }],
          },
        ],
      });
    }

    if (url.pathname === '/api/files/list') {
      const target = normalize(url.searchParams.get('target') ?? '/');
      const prefix = target === '/' ? '/' : `${target}/`;
      const seen = new Set<string>();
      const items: any[] = [];
      for (const p of this.files.keys()) {
        if (!p.startsWith(prefix)) continue;
        const rest = p.slice(prefix.length);
        const slash = rest.indexOf('/');
        const name = slash < 0 ? rest : rest.slice(0, slash);
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const isDir = slash >= 0;
        items.push({ name, isDir, type: isDir ? 1 : 0, size: isDir ? 0 : this.files.get(prefix + name)!.length });
      }
      return json(res, 200, { status: 200, data: { items, total: items.length, page: 0 } });
    }

    if (url.pathname === '/api/files/download') {
      const file = normalize(url.searchParams.get('file_name') ?? '');
      if (!this.files.has(file)) return json(res, 404, { status: 404, message: `文件不存在 ${file}` });
      const password = randomUUID();
      this.tickets.set(password, { kind: 'download', path: file });
      return json(res, 200, { status: 200, data: { password, addr: this.opts.lyingAddr ?? this.daemonUrl } });
    }

    if (url.pathname === '/api/files/upload') {
      const dir = normalize(url.searchParams.get('upload_dir') ?? '/');
      const password = randomUUID();
      this.tickets.set(password, { kind: 'upload', dir });
      return json(res, 200, { status: 200, data: { password, addr: this.opts.lyingAddr ?? this.daemonUrl } });
    }

    if (url.pathname === '/api/files' && req.method === 'DELETE') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const targets: string[] = body.targets ?? [];
      if (!Array.isArray(targets) || targets.length === 0) {
        return json(res, 400, { status: 400, data: 'Validator failed: "targets" is required!' });
      }
      for (const t of targets) this.files.delete(normalize(t));
      return json(res, 200, { status: 200, data: true });
    }

    if (url.pathname === '/api/files/copy') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const targets: [string, string][] = body.targets ?? [];
      for (const [from, to] of targets) {
        const src = this.files.get(normalize(from));
        if (!src) return json(res, 404, { status: 404, message: `copy 源不存在 ${from}` });
        this.files.set(normalize(to), Buffer.from(src));
        this.copies.push({ from: normalize(from), to: normalize(to) });
      }
      return json(res, 200, { status: 200, data: true });
    }

    return json(res, 404, { status: 404, message: `mock 未实现 ${url.pathname}` });
  }

  // ------------------------------------------------------------ daemon

  private async handleDaemon(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? '/', this.daemonUrl);
    this.requests.push(`DAEMON ${req.method} ${url.pathname}`);

    const dl = /^\/download\/([^/]+)\/(.+)$/.exec(url.pathname);
    if (dl && req.method === 'HEAD') {
      const ticket = this.tickets.get(decodeURIComponent(dl[1]));
      if (!ticket || ticket.kind !== 'download') return json(res, 403, { status: 403, message: '票据无效/已用' });
      this.tickets.delete(decodeURIComponent(dl[1]));
      const buf = this.files.get(ticket.path!);
      if (!buf) return json(res, 404, { status: 404, message: '文件已被删除' });
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': buf.length });
      return res.end();
    }
    if (dl && req.method === 'GET') {
      const ticket = this.tickets.get(decodeURIComponent(dl[1]));
      if (!ticket || ticket.kind !== 'download') return json(res, 403, { status: 403, message: '票据无效/已用' });
      this.tickets.delete(decodeURIComponent(dl[1]));
      const buf = this.files.get(ticket.path!);
      if (!buf) return json(res, 404, { status: 404, message: '文件已被删除' });
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': buf.length });
      return res.end(buf);
    }

    const nu = /^\/upload-new\/([^/]+)$/.exec(url.pathname);
    if (nu && req.method === 'POST') {
      const password = decodeURIComponent(nu[1]);
      const ticket = this.tickets.get(password);
      if (!ticket || ticket.kind !== 'upload') return json(res, 403, { status: 403, message: '上传票据无效' });
      const id = randomUUID();
      this.uploads.set(id, {
        password,
        filename: url.searchParams.get('filename') ?? 'upload.bin',
        size: Number(url.searchParams.get('size') ?? 0),
        sum: url.searchParams.get('sum') ?? '',
        dir: ticket.dir ?? '/',
        received: [],
        receivedBytes: 0,
      });
      return json(res, 200, { status: 200, data: { id, received: 0 } });
    }

    const piece = /^\/upload-piece\/([^/]+)$/.exec(url.pathname);
    if (piece && req.method === 'POST') {
      const id = decodeURIComponent(piece[1]);
      const session = this.uploads.get(id);
      if (!session) return json(res, 404, { status: 404, message: '上传会话不存在' });
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const body = await readBody(req);
      const payload = extractMultipart(body);
      if (offset !== session.receivedBytes) {
        return json(res, 400, { status: 400, message: `分片 offset 不连续：期望 ${session.receivedBytes} 实际 ${offset}` });
      }
      session.received.push(payload);
      session.receivedBytes += payload.length;
      if (session.receivedBytes >= session.size) {
        const full = Buffer.concat(session.received);
        const name = normalize(`${session.dir}/${session.filename}`);
        this.files.set(name, full);
        this.uploads.delete(id);
        return json(res, 200, { status: 200, data: { received: full.length, done: true } });
      }
      return json(res, 200, { status: 200, data: { received: session.receivedBytes, done: false } });
    }

    return json(res, 404, { status: 404, message: `daemon mock 未实现 ${url.pathname}` });
  }
}

function normalize(p: string): string {
  const s = `/${p}`.replace(/\\/g, '/').replace(/\/+/g, '/');
  return s.length > 1 ? s.replace(/\/$/, '') : s;
}

/** 从 multipart body 里抠出文件字节（mock 只处理单文件字段）。 */
function extractMultipart(body: Buffer): Buffer {
  const text = body.toString('latin1');
  const headerEnd = text.indexOf('\r\n\r\n');
  if (headerEnd < 0) return body;
  const start = headerEnd + 4;
  const end = text.lastIndexOf('\r\n--');
  if (end < 0 || end < start) return body.subarray(start);
  return body.subarray(start, end);
}
