/**
 * MCSManager v10 HTTP API client for Web Modpacks v2.0.
 * Handles admin/user instance discovery, lifecycle actions (start/stop/restart),
 * console commands, and 2MB chunked mod jar uploads via daemon tickets.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { McsmInstanceSummary } from '@wmp/protocol';

export interface McsmClientConfig {
  baseUrl: string;
  apiKey: string;
  daemonUrl?: string;
}

const UPLOAD_CHUNK_BYTES = 2 * 1024 * 1024;
const PANEL_UI_ROUTES = new Set([
  'node', 'instances', 'dashboard', 'terminal', 'files', 'settings', 'login', 'overview', 'users', 'daemons',
]);

function normalizeBase(raw: string): string {
  let s = raw.trim();
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  const u = new URL(s);
  u.hash = '';
  u.search = '';
  const first = u.pathname.split('/').filter(Boolean)[0]?.toLowerCase() ?? '';
  if (PANEL_UI_ROUTES.has(first)) u.pathname = '/';
  const p = u.pathname.replace(/\/+$/, '');
  return `${u.protocol}//${u.host}${p === '/' ? '' : p}`;
}

function daemonHttpBase(raw: string, panelUrl: URL, fallbackPort?: number, prefix = ''): string {
  let s = (raw ?? '').trim();
  if (!s) return '';
  let proto = panelUrl.protocol === 'https:' ? 'https' : 'http';
  const m = /^(wss|ws|https?):\/\//i.exec(s);
  if (m) {
    const scheme = m[1].toLowerCase();
    proto = scheme === 'wss' ? 'https' : scheme === 'ws' ? 'http' : scheme;
    s = s.slice(m[0].length);
  }
  s = s.replace(/^\/+/, '');
  const slash = s.indexOf('/');
  let host = slash >= 0 ? s.slice(0, slash) : s;
  const pathPart = slash >= 0 ? s.slice(slash) : '';
  host = host.replace(/\/+$/, '');
  if (!/:\d+$/.test(host) && fallbackPort) host = `${host}:${fallbackPort}`;
  return `${proto}://${host}${pathPart}${prefix}`.replace(/\/+$/, '');
}

function requestRaw(opts: {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  body?: Buffer | string;
  timeoutMs?: number;
}): Promise<{ status: number; body: Buffer }> {
  const url = new URL(opts.url);
  const mod = url.protocol === 'https:' ? https : http;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  return new Promise((resolve, reject) => {
    const req = mod.request(url, { method: opts.method, headers: opts.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`MCSM request timeout (${timeoutMs}ms): ${opts.url}`)));
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

export class McsmClient {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly daemonOverride?: string;

  constructor(cfg: McsmClientConfig) {
    if (!cfg.baseUrl) throw new Error('MCSM_BASE_URL is not configured');
    if (!cfg.apiKey) throw new Error('MCSM_API_KEY is not configured');
    this.baseUrl = normalizeBase(cfg.baseUrl);
    this.apiKey = cfg.apiKey;
    this.daemonOverride = cfg.daemonUrl ? normalizeBase(cfg.daemonUrl) : undefined;
  }

  private keyParam(): string {
    return `apikey=${encodeURIComponent(this.apiKey)}`;
  }

  private async panelJson(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    apiPath: string,
    query: Record<string, string> = {},
    jsonBody?: unknown,
  ): Promise<any> {
    const qs = new URLSearchParams({ apikey: this.apiKey, ...query }).toString();
    const url = `${this.baseUrl}${apiPath}?${qs}`;
    const body = jsonBody !== undefined ? JSON.stringify(jsonBody) : undefined;
    const headers: Record<string, string> = {
      accept: 'application/json',
      'x-requested-with': 'XMLHttpRequest',
      ...(body ? { 'content-type': 'application/json' } : {}),
    };

    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await requestRaw({ method, url, headers, body });
      const text = res.body.toString('utf8');
      if (res.status >= 200 && res.status < 300) {
        return JSON.parse(text);
      }
      const cooldown = /冷却中[^0-9]*([\d.]+)/.exec(text) ?? /cooldown[^0-9]*([\d.]+)/i.exec(text);
      if (cooldown && attempt < 3) {
        await sleep(Math.max(700, Number(cooldown[1]) * 1000 + 200));
        continue;
      }
      throw new Error(`MCSM HTTP ${res.status} (${apiPath}): ${text.slice(0, 240)}`);
    }
  }

  async listInstances(): Promise<McsmInstanceSummary[]> {
    const panelUrl = new URL(this.baseUrl);
    // Try admin endpoint first, fall back to user endpoint on 403
    try {
      const res = await this.panelJson('GET', '/api/service/remote_services');
      if (res?.status === 200 && Array.isArray(res.data)) {
        const list: McsmInstanceSummary[] = [];
        for (const d of res.data as any[]) {
          const rawIp = String(d.ip ?? '').trim();
          const isLoopback = !rawIp || /^(localhost|127\.0\.0\.1|0\.0\.0\.0|::1)$/i.test(rawIp.replace(/^(wss?|https?):\/\//i, '').replace(/:\d+.*$/, ''));
          const daemonUrl = this.daemonOverride || daemonHttpBase(isLoopback ? panelUrl.hostname : rawIp, panelUrl, Number(d.port ?? 24444), String(d.prefix ?? ''));
          const daemonId = String(d.uuid ?? '');
          const daemonName = String(d.remarks || daemonUrl);
          for (const inst of d.instances ?? []) {
            const status = Number(inst.status ?? 0);
            list.push({
              uuid: String(inst.instanceUuid ?? ''),
              nickname: String(inst.config?.nickname ?? inst.instanceUuid ?? ''),
              daemonId,
              daemonName,
              daemonUrl,
              status,
              running: status === 3,
              type: String(inst.config?.type ?? 'minecraft/java'),
            });
          }
        }
        return list;
      }
    } catch (err) {
      if (!(err instanceof Error && err.message.includes('HTTP 403'))) throw err;
    }

    const userRes = await this.panelJson('GET', '/api/auth', { advanced: 'true' });
    const instances = userRes?.data?.instances;
    if (!Array.isArray(instances)) throw new Error('MCSM did not return instance list');
    return instances.map((inst: any) => {
      const status = Number(inst.status ?? 0);
      const daemonUrl = this.daemonOverride || daemonHttpBase(String(inst.hostIp ?? ''), panelUrl);
      return {
        uuid: String(inst.instanceUuid ?? ''),
        nickname: String(inst.nickname ?? inst.instanceUuid ?? ''),
        daemonId: String(inst.daemonId ?? ''),
        daemonName: String(inst.remarks || daemonUrl || panelUrl.hostname),
        daemonUrl,
        status,
        running: status === 3,
        type: String(inst.type ?? 'minecraft/java'),
      };
    });
  }

  async instanceAction(daemonId: string, uuid: string, action: 'open' | 'stop' | 'restart' | 'kill'): Promise<any> {
    return this.panelJson('GET', `/api/protected_instance/${action}`, { daemonId, uuid });
  }

  async sendCommand(daemonId: string, uuid: string, command: string): Promise<any> {
    return this.panelJson('GET', '/api/protected_instance/command', { daemonId, uuid, command });
  }

  async outputLog(daemonId: string, uuid: string): Promise<string> {
    const res = await this.panelJson('GET', '/api/protected_instance/outputlog', { daemonId, uuid });
    const data = res?.data ?? res;
    if (Array.isArray(data)) return data.join('\n');
    if (typeof data === 'string') return data;
    return JSON.stringify(res);
  }

  async uploadFile(
    inst: Pick<McsmInstanceSummary, 'daemonId' | 'uuid' | 'daemonUrl'>,
    localFilePath: string,
    remoteDir: string,
  ): Promise<{ bytes: number; remotePath: string }> {
    const data = await fsp.readFile(localFilePath);
    const sha1 = createHash('sha1').update(data).digest('hex');
    const fileName = path.basename(localFilePath);
    const uploadDir = remoteDir.startsWith('/') ? remoteDir : `/${remoteDir}`;

    // 1. Obtain upload ticket from panel
    const ticketRes = await this.panelJson('POST', '/api/files/upload', {
      daemonId: inst.daemonId,
      uuid: inst.uuid,
      upload_dir: uploadDir,
    });
    const password = String(ticketRes?.data?.password ?? '');
    const addr = String(ticketRes?.data?.addr ?? '');
    if (!password) throw new Error(`Failed to acquire MCSM upload ticket: ${JSON.stringify(ticketRes)}`);

    const panelUrl = new URL(this.baseUrl);
    const daemonBase = this.daemonOverride || inst.daemonUrl || daemonHttpBase(addr, panelUrl);

    // 2. Initialize chunked upload session on daemon (requires sha1 sum)
    const initQs = new URLSearchParams({
      filename: fileName,
      size: String(data.length),
      sum: sha1,
      overwrite: 'true',
    }).toString();
    const initRes = await requestRaw({
      method: 'POST',
      url: `${daemonBase}/upload-new/${encodeURIComponent(password)}?${initQs}`,
      headers: { accept: 'application/json' },
    });
    if (initRes.status < 200 || initRes.status >= 300) {
      throw new Error(`Daemon upload-new failed (${initRes.status}): ${initRes.body.toString('utf8').slice(0, 200)}`);
    }
    const initJson = JSON.parse(initRes.body.toString('utf8'));
    const uploadId = String(initJson?.data?.id ?? initJson?.id ?? '');
    if (!uploadId) throw new Error(`Daemon did not return upload session id: ${initRes.body.toString('utf8')}`);

    // 3. Stream 2MB multipart/form-data pieces
    for (let offset = 0; offset < data.length; offset += UPLOAD_CHUNK_BYTES) {
      const piece = data.subarray(offset, Math.min(offset + UPLOAD_CHUNK_BYTES, data.length));
      const boundary = `----WmpUpload${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
      const head = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
          `Content-Type: application/octet-stream\r\n\r\n`,
        'utf8',
      );
      const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
      const formBody = Buffer.concat([head, piece, tail]);
      const pieceRes = await requestRaw({
        method: 'POST',
        url: `${daemonBase}/upload-piece/${encodeURIComponent(uploadId)}?offset=${offset}`,
        headers: {
          'content-type': `multipart/form-data; boundary=${boundary}`,
          'content-length': String(formBody.length),
        },
        body: formBody,
        timeoutMs: 60_000,
      });
      if (pieceRes.status < 200 || pieceRes.status >= 300) {
        throw new Error(
          `Daemon upload-piece failed at offset ${offset} (${pieceRes.status}): ${pieceRes.body.toString('utf8').slice(0, 200)}`,
        );
      }
    }

    return {
      bytes: data.length,
      remotePath: `${uploadDir.replace(/\/+$/, '')}/${fileName}`,
    };
  }
}

export function findLatestBridgeJar(rootDir: string): string | null {
  const libsDir = path.join(rootDir, 'mods', 'bridge', 'build', 'libs');
  if (!fs.existsSync(libsDir)) return null;
  const jars = fs
    .readdirSync(libsDir)
    .filter((f) => f.endsWith('.jar') && !f.endsWith('-sources.jar') && !f.endsWith('-javadoc.jar'))
    .map((f) => ({ file: path.join(libsDir, f), mtime: fs.statSync(path.join(libsDir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  return jars[0]?.file ?? null;
}
