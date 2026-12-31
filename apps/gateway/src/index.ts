import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { WebSocketServer, WebSocket } from 'ws';
import type { BridgeEventType, BridgeMethod, RpcRequest } from '@wmp/protocol';
import { loadConfig, type GatewayConfig } from './env.ts';
import { BridgeManager } from './bridge-manager.ts';
import { ServerPool } from './server-pool.ts';
import { McsmClient } from './mcsm.ts';
import { IconResolver } from './icon-resolver.ts';

const brotliCompressAsync = promisify(zlib.brotliCompress);
const gzipAsync = promisify(zlib.gzip);

const MIME: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.woff2': 'font/woff2',
};

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'geolocation=(), microphone=(), camera=()',
};

function isHttpsRequest(req: http.IncomingMessage, forceSecure: boolean): boolean {
  if (forceSecure) return true;
  const xfp = req.headers['x-forwarded-proto'];
  if (typeof xfp === 'string' && xfp.split(',')[0].trim().toLowerCase() === 'https') return true;
  return false;
}

function getClientIp(req: http.IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

const rateBuckets = new Map<string, number[]>();
function checkRateLimit(bucketKey: string, maxRequests: number, windowMs = 60_000): boolean {
  const now = Date.now();
  const cutoff = now - windowMs;
  const prev = rateBuckets.get(bucketKey);
  const kept = prev ? prev.filter((t) => t > cutoff) : [];
  if (kept.length >= maxRequests) {
    rateBuckets.set(bucketKey, kept);
    return false;
  }
  kept.push(now);
  rateBuckets.set(bucketKey, kept);
  if (rateBuckets.size > 4096) {
    for (const [k, arr] of rateBuckets) {
      if (arr.length === 0 || arr[arr.length - 1] <= cutoff) rateBuckets.delete(k);
    }
  }
  return true;
}

function sendJson(res: http.ServerResponse, status: number, data: unknown, extraHeaders?: Record<string, string | string[]>): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...(extraHeaders ?? {}),
  });
  res.end(body);
}

const AUTH_COOKIE_NAME = 'wmp_auth';
const AUTH_COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 days
const GUEST_COOKIE_NAME = 'wmp_guest';
const GUEST_COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // 1 year

function sanitizeSessionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return cleaned.length >= 6 ? cleaned : null;
}

function resolveSessionIdFromRequest(req: http.IncomingMessage, url?: URL, secureCookie = false): { sessionId: string; setCookie?: string } {
  const secureFlag = secureCookie ? '; Secure' : '';
  const headerGuest = sanitizeSessionId(req.headers['x-wmp-guest-id']);
  const queryGuest = url ? sanitizeSessionId(url.searchParams.get('guestId')) : null;
  const cookies = parseCookies(req.headers.cookie);
  const cookieGuest = sanitizeSessionId(cookies[GUEST_COOKIE_NAME]);
  const chosen = queryGuest || headerGuest || cookieGuest;
  if (chosen) {
    if (!cookieGuest) {
      return {
        sessionId: chosen,
        setCookie: `${GUEST_COOKIE_NAME}=${chosen}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${GUEST_COOKIE_MAX_AGE}${secureFlag}`,
      };
    }
    return { sessionId: chosen };
  }
  const generated = `guest-${crypto.randomBytes(12).toString('hex')}`;
  return {
    sessionId: generated,
    setCookie: `${GUEST_COOKIE_NAME}=${generated}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${GUEST_COOKIE_MAX_AGE}${secureFlag}`,
  };
}

interface AuthAccountRecord {
  accessToken: string;
  clientToken?: string;
  uuid: string;
  name: string;
  skinUrl?: string | null;
  yggdrasilUrl?: string;
  updatedAt?: number;
}

interface AuthVaultPayload {
  activeUuid: string;
  accounts: AuthAccountRecord[];
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function normalizeAccountRecord(obj: any): AuthAccountRecord | null {
  if (!obj || typeof obj.accessToken !== 'string' || !obj.accessToken || typeof obj.uuid !== 'string' || !obj.uuid || typeof obj.name !== 'string' || !obj.name) {
    return null;
  }
  return {
    accessToken: obj.accessToken,
    ...(typeof obj.clientToken === 'string' && obj.clientToken ? { clientToken: obj.clientToken } : {}),
    uuid: obj.uuid,
    name: obj.name,
    ...(typeof obj.skinUrl === 'string' && obj.skinUrl ? { skinUrl: obj.skinUrl } : obj.skinUrl === null ? { skinUrl: null } : {}),
    ...(typeof obj.yggdrasilUrl === 'string' && obj.yggdrasilUrl ? { yggdrasilUrl: obj.yggdrasilUrl } : {}),
    ...(typeof obj.updatedAt === 'number' ? { updatedAt: obj.updatedAt } : { updatedAt: Date.now() }),
  };
}

function readAuthVault(req: http.IncomingMessage): AuthVaultPayload {
  try {
    const raw = parseCookies(req.headers.cookie)[AUTH_COOKIE_NAME];
    if (!raw) return { activeUuid: '', accounts: [] };
    const decoded = Buffer.from(decodeURIComponent(raw), 'base64url').toString('utf8');
    const obj = JSON.parse(decoded) as any;
    if (obj && Array.isArray(obj.accounts)) {
      const accounts = obj.accounts.map(normalizeAccountRecord).filter(Boolean).slice(0, 6) as AuthAccountRecord[];
      const activeUuid = typeof obj.activeUuid === 'string' ? obj.activeUuid : '';
      return { activeUuid, accounts };
    }
    const legacy = normalizeAccountRecord(obj);
    if (legacy) {
      return { activeUuid: legacy.uuid, accounts: [legacy] };
    }
    return { activeUuid: '', accounts: [] };
  } catch {
    return { activeUuid: '', accounts: [] };
  }
}

function readAuthCookie(req: http.IncomingMessage): AuthAccountRecord | null {
  const vault = readAuthVault(req);
  if (!vault.accounts.length) return null;
  if (vault.activeUuid) {
    const found = vault.accounts.find((a) => a.uuid === vault.activeUuid);
    if (found) return found;
  }
  return vault.accounts[0] ?? null;
}

function toPublicAccountList(vault: AuthVaultPayload) {
  return vault.accounts.map((a) => ({
    uuid: a.uuid,
    name: a.name,
    skinUrl: a.skinUrl ?? null,
    ...(a.yggdrasilUrl ? { yggdrasilUrl: a.yggdrasilUrl } : {}),
    updatedAt: a.updatedAt ?? Date.now(),
    active: a.uuid === vault.activeUuid,
  }));
}

function upsertVaultAccount(vault: AuthVaultPayload, record: AuthAccountRecord): AuthVaultPayload {
  const filtered = vault.accounts.filter((a) => a.uuid !== record.uuid && a.name.toLowerCase() !== record.name.toLowerCase());
  const next = [{ ...record, updatedAt: Date.now() }, ...filtered].slice(0, 6);
  return { activeUuid: record.uuid, accounts: next };
}

function buildAuthVaultCookie(vault: AuthVaultPayload | null, secure = false): string {
  const secureFlag = secure ? '; Secure' : '';
  if (!vault || vault.accounts.length === 0) {
    return `${AUTH_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag}`;
  }
  const encoded = encodeURIComponent(Buffer.from(JSON.stringify({
    activeUuid: vault.activeUuid,
    accounts: vault.accounts.slice(0, 6),
  }), 'utf8').toString('base64url'));
  return `${AUTH_COOKIE_NAME}=${encoded}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${AUTH_COOKIE_MAX_AGE}${secureFlag}`;
}

function stripSecrets<T extends Record<string, unknown>>(obj: T): Omit<T, 'accessToken' | 'clientToken'> {
  const { accessToken: _a, clientToken: _c, ...rest } = obj;
  return rest;
}

async function readJson(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += (chunk as Buffer).length;
    if (bytes > 4 * 1024 * 1024) throw new Error('Request body too large');
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const compressedFileCache = new Map<string, { etag: string; br?: Buffer; gzip?: Buffer }>();
const skinProxyCache = new Map<string, { body: Buffer; contentType: string }>();

async function serveFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  filePath: string,
  cacheControl?: string,
): Promise<boolean> {
  try {
    const st = await fsp.stat(filePath);
    if (!st.isFile()) return false;
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME[ext] || 'application/octet-stream';
    const etag = `"${st.size}-${Math.floor(st.mtimeMs)}"`;
    const ccHeaders = cacheControl ? { 'cache-control': cacheControl } : {};
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { etag, ...ccHeaders });
      res.end();
      return true;
    }

    const compressible = ext === '.json' || ext === '.js' || ext === '.css' || ext === '.html' || ext === '.svg';
    const acceptEnc = String(req.headers['accept-encoding'] ?? '');
    if (compressible && acceptEnc.includes('br')) {
      let cached = compressedFileCache.get(filePath);
      if (!cached || cached.etag !== etag) {
        cached = { etag };
        compressedFileCache.set(filePath, cached);
      }
      if (!cached.br) {
        const raw = await fsp.readFile(filePath);
        cached.br = Buffer.from(
          await brotliCompressAsync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }),
        );
      }
      res.writeHead(200, { 'content-type': mime, 'content-encoding': 'br', 'content-length': cached.br.length, etag, ...ccHeaders });
      res.end(cached.br);
      return true;
    }
    if (compressible && acceptEnc.includes('gzip')) {
      let cached = compressedFileCache.get(filePath);
      if (!cached || cached.etag !== etag) {
        cached = { etag };
        compressedFileCache.set(filePath, cached);
      }
      if (!cached.gzip) {
        const raw = await fsp.readFile(filePath);
        cached.gzip = Buffer.from(await gzipAsync(raw, { level: 5 }));
      }
      res.writeHead(200, { 'content-type': mime, 'content-encoding': 'gzip', 'content-length': cached.gzip.length, etag, ...ccHeaders });
      res.end(cached.gzip);
      return true;
    }

    res.writeHead(200, { 'content-type': mime, 'content-length': st.size, etag, ...ccHeaders });
    fs.createReadStream(filePath).pipe(res);
    return true;
  } catch {
    return false;
  }
}

export interface GatewayInstance {
  server: http.Server;
  wss: WebSocketServer;
  bridge: BridgeManager;
  port: number;
  close: () => Promise<void>;
}

export async function createGateway(customConfig?: Partial<GatewayConfig>): Promise<GatewayInstance> {
  const config: GatewayConfig = { ...loadConfig(), ...customConfig };
  const clients = new Set<WebSocket>();
  const clientSessions = new Map<WebSocket, string>();
  const clientServers = new Map<WebSocket, string>();

  const broadcastToServer = (serverKey: string, event: BridgeEventType, payload: unknown, targetSessionId?: string) => {
    const raw = JSON.stringify({ kind: 'event', event, ts: Date.now(), ...(targetSessionId ? { targetSessionId } : {}), payload });
    for (const ws of clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (clientServers.get(ws) !== serverKey) continue;
      if (targetSessionId && clientSessions.get(ws) !== targetSessionId) continue;
      ws.send(raw);
    }
  };

  let serverPool: ServerPool;
  const bridge = new BridgeManager(config, (ev, payload, targetSessionId) => {
    broadcastToServer(serverPool?.defaultServerKey ?? 'mock', ev, payload, targetSessionId);
  });
  serverPool = new ServerPool(config, bridge, (serverKey, ev, payload, targetSessionId) => {
    broadcastToServer(serverKey, ev, payload, targetSessionId);
  });

  const resolveServerParam = (req: http.IncomingMessage, url?: URL): string | null => {
    const q = url?.searchParams.get('server');
    if (q && q.trim()) return q.trim();
    const h = req.headers['x-wmp-server'];
    if (typeof h === 'string' && h.trim()) return h.trim();
    const cookies = parseCookies(req.headers.cookie);
    if (cookies['wmp_server'] && cookies['wmp_server'].trim()) return decodeURIComponent(cookies['wmp_server'].trim());
    return null;
  };
  const mcsm = config.mcsm.baseUrl && config.mcsm.apiKey
    ? new McsmClient({
        baseUrl: config.mcsm.baseUrl,
        apiKey: config.mcsm.apiKey,
        daemonUrl: config.mcsm.daemonUrl || undefined,
      })
    : null;

  const webDistDir = path.join(config.rootDir, 'apps', 'web', 'dist');
  const iconResolver = new IconResolver({
    dataDir: config.dataDir,
    packId: config.packId,
    packVersion: process.env.MC_VERSION || '1.21.1',
    iconFluxDir: config.assets.iconFluxDir,
    iconExportsDir: config.assets.iconExportsDir,
  });
  type BlockModelsDb = { models: unknown[][]; states: Record<string, { variants?: Record<string, Array<{ m: number; x?: number; y?: number }>>; multipart?: Array<{ when?: unknown; apply: Array<{ m: number; x?: number; y?: number }> }> }> };
  let blockModelsDb: BlockModelsDb | null = null;
  let blockModelsInflight: Promise<BlockModelsDb | null> | null = null;

  const getBlockModelsDb = async (): Promise<BlockModelsDb | null> => {
    if (blockModelsDb) return blockModelsDb;
    if (blockModelsInflight) return blockModelsInflight;
    const modelsFile = path.join(config.dataDir, 'packs', config.packId, 'index', 'block-models.json');
    if (!fs.existsSync(modelsFile)) return null;
    blockModelsInflight = (async () => {
      try {
        const raw = await fsp.readFile(modelsFile, 'utf8');
        const parsed = JSON.parse(raw) as BlockModelsDb;
        if (parsed?.models && parsed?.states) {
          blockModelsDb = parsed;
          return blockModelsDb;
        }
        return null;
      } catch (err) {
        console.error('[gateway] failed to load block-models.json:', err);
        return null;
      } finally {
        blockModelsInflight = null;
      }
    })();
    return blockModelsInflight;
  };

  type CatalogCacheEntry = { key: string; json: Buffer; br: Buffer; gzip: Buffer; etag: string };
  const catalogCaches = new Map<string, CatalogCacheEntry>();
  const catalogInflights = new Map<string, Promise<CatalogCacheEntry>>();

  const getCatalogCached = async (serverRaw: string | null): Promise<CatalogCacheEntry> => {
    const target = await serverPool.resolveKey(serverRaw);
    const cacheKey = `${target.key}:${config.packId}`;
    const existing = catalogCaches.get(cacheKey);
    if (existing) return existing;
    const inflight = catalogInflights.get(cacheKey);
    if (inflight) return inflight;
    const p = (async () => {
      try {
        const catalog = await serverPool.call<any>(target, 'recipes.catalog');
        const langFile = path.join(config.dataDir, 'packs', config.packId, 'index', 'lang-v2.json');
        let langSig = '0';
        if (fs.existsSync(langFile) && Array.isArray(catalog?.items)) {
          try {
            const lst = fs.statSync(langFile);
            langSig = `${lst.size}-${Math.floor(lst.mtimeMs)}`;
            const lang = JSON.parse(await fsp.readFile(langFile, 'utf8'));
            const zh = (lang?.zh_cn ?? {}) as Record<string, string>;
            for (const it of catalog.items) {
              if (it.nameZh) continue;
              const [ns, name] = String(it.id ?? '').split(':');
              if (!ns || !name) continue;
              const hit = zh[`item.${ns}.${name}`] || zh[`block.${ns}.${name}`];
              if (hit) it.nameZh = hit;
            }
          } catch {}
        }
        const json = Buffer.from(JSON.stringify(catalog), 'utf8');
        const [br, gzip] = await Promise.all([
          brotliCompressAsync(json, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }),
          gzipAsync(json, { level: 5 }),
        ]);
        const entry: CatalogCacheEntry = {
          key: cacheKey,
          json,
          br: Buffer.from(br),
          gzip: Buffer.from(gzip),
          etag: `"${catalog?.hash ?? json.length}-zh-${langSig}"`,
        };
        catalogCaches.set(cacheKey, entry);
        return entry;
      } finally {
        catalogInflights.delete(cacheKey);
      }
    })();
    catalogInflights.set(cacheKey, p);
    return p;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const pathname = decodeURIComponent(url.pathname);
    const secureCookie = isHttpsRequest(req, config.cookieSecure);
    for (const [hk, hv] of Object.entries(SECURITY_HEADERS)) {
      res.setHeader(hk, hv);
    }

    try {
      if (pathname === '/health') {
        return sendJson(res, 200, {
          ok: true,
          packId: config.packId,
          activeMode: bridge.activeMode,
          configuredMode: bridge.configuredMode,
          mcsmConfigured: Boolean(mcsm),
        });
      }

      if (pathname === '/api/servers' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          defaultServer: serverPool.defaultServerKey,
          allowCustomServers: true,
          allowPrivateServers: config.allowPrivateServers,
          presets: serverPool.getPresetsWithStatus(),
        });
      }

      if (pathname === '/api/servers/probe' && req.method === 'POST') {
        const clientIp = getClientIp(req);
        if (!checkRateLimit(`probe:${clientIp}`, 30, 60_000)) {
          return sendJson(res, 429, { ok: false, error: '测速请求过于频繁，请稍后再试' });
        }
        const body = await readJson(req);
        const address = String(body.address ?? '').trim();
        const probeRes = await serverPool.probe(address);
        return sendJson(res, probeRes.ok ? 200 : 400, probeRes);
      }

      if (pathname === '/api/status' && req.method === 'GET') {
        const serverParam = resolveServerParam(req, url);
        const handshake = await serverPool.call(serverParam ?? '', 'server.handshake');
        return sendJson(res, 200, {
          ok: true,
          handshake,
          configuredMode: bridge.configuredMode,
          mcsmConfigured: Boolean(mcsm),
          mcsmBaseUrl: config.mcsm.baseUrl || null,
        });
      }

      if (pathname === '/api/catalog' && req.method === 'GET') {
        const entry = await getCatalogCached(resolveServerParam(req, url));
        if (req.headers['if-none-match'] === entry.etag) {
          res.writeHead(304, { etag: entry.etag });
          res.end();
          return;
        }
        const acceptEnc = String(req.headers['accept-encoding'] ?? '');
        if (acceptEnc.includes('br')) {
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'content-encoding': 'br',
            'content-length': entry.br.length,
            etag: entry.etag,
          });
          res.end(entry.br);
          return;
        }
        if (acceptEnc.includes('gzip')) {
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'content-encoding': 'gzip',
            'content-length': entry.gzip.length,
            etag: entry.etag,
          });
          res.end(entry.gzip);
          return;
        }
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': entry.json.length,
          etag: entry.etag,
        });
        res.end(entry.json);
        return;
      }

      if (pathname === '/api/auth/accounts' && req.method === 'GET') {
        const vault = readAuthVault(req);
        return sendJson(res, 200, {
          ok: true,
          activeUuid: vault.activeUuid || null,
          accounts: toPublicAccountList(vault),
        });
      }

      if (pathname === '/api/auth/login' && req.method === 'POST') {
        const clientIp = getClientIp(req);
        if (!checkRateLimit(`login:${clientIp}`, 12, 60_000)) {
          return sendJson(res, 429, { ok: false, error: '登录尝试过于频繁，请 1 分钟后再试' });
        }
        const sess = resolveSessionIdFromRequest(req, url, secureCookie);
        const serverParam = resolveServerParam(req, url) ?? '';
        const target = await serverPool.resolveKey(serverParam);
        const body = await readJson(req);
        const username = typeof body.username === 'string' ? body.username.trim() : '';
        const password = typeof body.password === 'string' ? body.password : '';

        let rawRes: Record<string, any> | null = null;
        if (!target.isMock && username && password) {
          try {
            const authInfo = (await serverPool.call(target, 'auth.info', {}, sess.sessionId)) as Record<string, any>;
            const rawYgg = typeof authInfo?.yggdrasilUrl === 'string' ? authInfo.yggdrasilUrl.trim().replace(/\/+$/, '') : '';
            if (rawYgg.startsWith('https://')) {
              const yggResp = await fetch(`${rawYgg}/authserver/authenticate`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                signal: AbortSignal.timeout(10_000),
                body: JSON.stringify({
                  agent: { name: 'Minecraft', version: 1 },
                  username,
                  password,
                  requestUser: false,
                }),
              });
              const yggJson = (await yggResp.json().catch(() => ({}))) as Record<string, any>;
              if (!yggResp.ok || !yggJson?.selectedProfile?.id || !yggJson?.accessToken) {
                const msg = typeof yggJson?.errorMessage === 'string' ? yggJson.errorMessage : `HTTP ${yggResp.status}`;
                rawRes = { ok: false, error: `皮肤站认证失败：${msg}` };
              } else {
                const restoreRes = (await serverPool.call(
                  target,
                  'auth.restore',
                  {
                    accessToken: String(yggJson.accessToken),
                    ...(typeof yggJson.clientToken === 'string' && yggJson.clientToken ? { clientToken: yggJson.clientToken } : {}),
                    uuid: String(yggJson.selectedProfile.id),
                    name: String(yggJson.selectedProfile.name),
                    yggdrasilUrl: rawYgg,
                  },
                  sess.sessionId,
                )) as Record<string, any>;
                rawRes = {
                  ...restoreRes,
                  accessToken: String(yggJson.accessToken),
                  ...(typeof yggJson.clientToken === 'string' && yggJson.clientToken ? { clientToken: yggJson.clientToken } : {}),
                  yggdrasilUrl: rawYgg,
                };
              }
            }
          } catch {
            rawRes = null;
          }
        }

        if (!rawRes) {
          rawRes = (await serverPool.call(target, 'auth.login', body, sess.sessionId)) as Record<string, any>;
        }
        const vault = readAuthVault(req);
        let nextVault = vault;
        const setCookies: string[] = [];
        if (sess.setCookie) setCookies.push(sess.setCookie);
        if (rawRes?.ok && rawRes?.session?.uuid && rawRes?.session?.name && typeof rawRes.accessToken === 'string' && rawRes.accessToken) {
          nextVault = upsertVaultAccount(vault, {
            accessToken: rawRes.accessToken,
            ...(typeof rawRes.clientToken === 'string' && rawRes.clientToken ? { clientToken: rawRes.clientToken } : {}),
            uuid: String(rawRes.session.uuid),
            name: String(rawRes.session.name),
            skinUrl: rawRes.session.skinUrl ?? null,
            ...(typeof rawRes.yggdrasilUrl === 'string' && rawRes.yggdrasilUrl ? { yggdrasilUrl: rawRes.yggdrasilUrl } : {}),
            updatedAt: Date.now(),
          });
          setCookies.push(buildAuthVaultCookie(nextVault, secureCookie));
        }
        const headers: Record<string, string | string[]> = setCookies.length > 0 ? { 'set-cookie': setCookies } : {};
        return sendJson(res, 200, { ...stripSecrets(rawRes ?? { ok: false }), accounts: toPublicAccountList(nextVault) }, headers);
      }

      if ((pathname === '/api/auth/switch' || pathname === '/api/auth/refresh') && req.method === 'POST') {
        const sess = resolveSessionIdFromRequest(req, url, secureCookie);
        const serverParam = resolveServerParam(req, url) ?? '';
        const body = await readJson(req);
        const vault = readAuthVault(req);
        const reqUuid = typeof body.uuid === 'string' && body.uuid.trim() ? body.uuid.trim() : vault.activeUuid;
        const acc = vault.accounts.find((a) => a.uuid === reqUuid);
        if (!acc) {
          return sendJson(res, 404, { ok: false, error: '未找到该已保存账号', accounts: toPublicAccountList(vault) });
        }

        let working: AuthAccountRecord = { ...acc };
        // On explicit refresh, contact HTTPS Yggdrasil /refresh directly to pull fresh token & skin info
        if (pathname === '/api/auth/refresh' && working.yggdrasilUrl && working.yggdrasilUrl.startsWith('https://')) {
          try {
            const rfResp = await fetch(`${working.yggdrasilUrl.replace(/\/+$/, '')}/authserver/refresh`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              signal: AbortSignal.timeout(10_000),
              body: JSON.stringify({
                accessToken: working.accessToken,
                ...(working.clientToken ? { clientToken: working.clientToken } : {}),
                requestUser: false,
              }),
            });
            if (rfResp.ok) {
              const rfJson = (await rfResp.json()) as Record<string, any>;
              if (typeof rfJson?.accessToken === 'string' && rfJson.accessToken) {
                working.accessToken = rfJson.accessToken;
                if (typeof rfJson.clientToken === 'string' && rfJson.clientToken) working.clientToken = rfJson.clientToken;
                if (rfJson.selectedProfile?.name) working.name = String(rfJson.selectedProfile.name);
              }
            }
          } catch {
            // Proceed to bridge validate/restore
          }
        }

        const rawRes = (await serverPool.call(serverParam, 'auth.restore', working as unknown as Record<string, unknown>, sess.sessionId)) as Record<string, any>;
        let nextVault: AuthVaultPayload;
        if (rawRes?.ok && rawRes?.session?.uuid) {
          nextVault = upsertVaultAccount(vault, {
            accessToken: (typeof rawRes.accessToken === 'string' && rawRes.accessToken) ? rawRes.accessToken : working.accessToken,
            clientToken: (typeof rawRes.clientToken === 'string' && rawRes.clientToken) ? rawRes.clientToken : working.clientToken,
            uuid: String(rawRes.session.uuid),
            name: String(rawRes.session.name || working.name),
            skinUrl: rawRes.session.skinUrl ?? working.skinUrl ?? null,
            yggdrasilUrl: (typeof rawRes.yggdrasilUrl === 'string' && rawRes.yggdrasilUrl) ? rawRes.yggdrasilUrl : working.yggdrasilUrl,
            updatedAt: Date.now(),
          });
        } else if (rawRes?.expired) {
          const remaining = vault.accounts.filter((a) => a.uuid !== acc.uuid);
          nextVault = { activeUuid: remaining[0]?.uuid ?? '', accounts: remaining };
        } else {
          nextVault = vault;
        }
        const setCookies: string[] = [buildAuthVaultCookie(nextVault, secureCookie)];
        if (sess.setCookie) setCookies.push(sess.setCookie);
        return sendJson(res, 200, { ...stripSecrets(rawRes ?? { ok: false }), accounts: toPublicAccountList(nextVault) }, { 'set-cookie': setCookies });
      }

      if (pathname === '/api/auth/remove' && req.method === 'POST') {
        const sess = resolveSessionIdFromRequest(req, url, secureCookie);
        const serverParam = resolveServerParam(req, url) ?? '';
        const body = await readJson(req);
        const reqUuid = typeof body.uuid === 'string' ? body.uuid.trim() : '';
        const vault = readAuthVault(req);
        const remaining = vault.accounts.filter((a) => a.uuid !== reqUuid);
        const wasActive = vault.activeUuid === reqUuid;
        if (wasActive) {
          await serverPool.call(serverParam, 'auth.logout', {}, sess.sessionId).catch(() => {});
        }
        const nextVault: AuthVaultPayload = {
          activeUuid: wasActive ? '' : vault.activeUuid,
          accounts: remaining,
        };
        const setCookies: string[] = [buildAuthVaultCookie(nextVault, secureCookie)];
        if (sess.setCookie) setCookies.push(sess.setCookie);
        return sendJson(res, 200, { ok: true, accounts: toPublicAccountList(nextVault) }, { 'set-cookie': setCookies });
      }

      if (pathname === '/api/auth/restore' && req.method === 'POST') {
        const sess = resolveSessionIdFromRequest(req, url, secureCookie);
        const serverParam = resolveServerParam(req, url) ?? '';
        const vault = readAuthVault(req);
        const saved = readAuthCookie(req);
        if (!saved) {
          return sendJson(res, 200, { ok: false, restored: false, accounts: toPublicAccountList(vault) }, sess.setCookie ? { 'set-cookie': sess.setCookie } : undefined);
        }
        const info = (await serverPool.call(serverParam, 'auth.info', {}, sess.sessionId).catch(() => null)) as Record<string, any> | null;
        if (info?.loggedIn && info?.uuid === saved.uuid) {
          return sendJson(res, 200, { ok: true, restored: false, alreadyLoggedIn: true, info, accounts: toPublicAccountList(vault) }, sess.setCookie ? { 'set-cookie': sess.setCookie } : undefined);
        }
        const rawRes = (await serverPool.call(serverParam, 'auth.restore', saved as unknown as Record<string, unknown>, sess.sessionId)) as Record<string, any>;
        const setCookies: string[] = [];
        let nextVault = vault;
        if (sess.setCookie) setCookies.push(sess.setCookie);
        if (rawRes?.ok && rawRes?.session?.uuid && rawRes?.session?.name) {
          nextVault = upsertVaultAccount(vault, {
            accessToken: (rawRes.refreshed && typeof rawRes.accessToken === 'string' && rawRes.accessToken) ? rawRes.accessToken : saved.accessToken,
            clientToken: (rawRes.refreshed && typeof rawRes.clientToken === 'string' && rawRes.clientToken) ? rawRes.clientToken : saved.clientToken,
            uuid: String(rawRes.session.uuid),
            name: String(rawRes.session.name),
            skinUrl: rawRes.session.skinUrl ?? saved.skinUrl ?? null,
            yggdrasilUrl: (typeof rawRes.yggdrasilUrl === 'string' && rawRes.yggdrasilUrl) ? rawRes.yggdrasilUrl : saved.yggdrasilUrl,
            updatedAt: Date.now(),
          });
          setCookies.push(buildAuthVaultCookie(nextVault, secureCookie));
        } else if (!rawRes?.ok && rawRes?.expired) {
          const remaining = vault.accounts.filter((a) => a.uuid !== saved.uuid);
          nextVault = { activeUuid: remaining[0]?.uuid ?? '', accounts: remaining };
          setCookies.push(buildAuthVaultCookie(nextVault, secureCookie));
        }
        const headers: Record<string, string | string[]> = setCookies.length > 0 ? { 'set-cookie': setCookies } : {};
        return sendJson(res, 200, { ...stripSecrets(rawRes ?? { ok: false }), accounts: toPublicAccountList(nextVault) }, headers);
      }

      if (pathname === '/api/auth/logout' && req.method === 'POST') {
        const sess = resolveSessionIdFromRequest(req, url, secureCookie);
        const serverParam = resolveServerParam(req, url) ?? '';
        const body = await readJson(req).catch(() => ({}));
        const rawRes = (await serverPool.call(serverParam, 'auth.logout', {}, sess.sessionId)) as Record<string, any>;
        if (body?.keepSaved) {
          const vault = readAuthVault(req);
          const nextVault: AuthVaultPayload = { activeUuid: '', accounts: vault.accounts };
          return sendJson(res, 200, { ...(rawRes ?? { ok: true }), accounts: toPublicAccountList(nextVault) }, { 'set-cookie': buildAuthVaultCookie(nextVault, secureCookie) });
        }
        return sendJson(res, 200, { ...(rawRes ?? { ok: true }), accounts: [] }, { 'set-cookie': buildAuthVaultCookie(null, secureCookie) });
      }

      if (pathname === '/api/rpc' && req.method === 'POST') {
        const sess = resolveSessionIdFromRequest(req, url, secureCookie);
        const serverParam = resolveServerParam(req, url) ?? '';
        const body = await readJson(req);
        const method = String(body.method ?? '') as BridgeMethod;
        const params = (body.params ?? {}) as Record<string, unknown>;
        const data = await serverPool.call(serverParam, method, params, sess.sessionId);
        return sendJson(res, 200, { ok: true, data }, sess.setCookie ? { 'set-cookie': sess.setCookie } : undefined);
      }

      if (pathname === '/api/bridge/mode' || pathname.startsWith('/api/mcsm/')) {
        return sendJson(res, 403, {
          ok: false,
          error: 'MCSM admin endpoints are only available on the backend admin server',
        });
      }

      if (pathname === '/api/assets/manifest' && req.method === 'GET') {
        const packDir = path.join(config.dataDir, 'packs', config.packId, 'index');
        const hasV2 = fs.existsSync(path.join(packDir, 'atlas-v2.json'));
        const hasV1 = fs.existsSync(path.join(packDir, 'atlas.json'));
        const hasFaces = fs.existsSync(path.join(packDir, 'block-faces.json'));
        const hasModels = fs.existsSync(path.join(packDir, 'block-models.json'));
        const hasIcons = fs.existsSync(path.join(packDir, 'icons-v2.json'));
        const hasGecko = fs.existsSync(path.join(packDir, 'gecko', 'manifest.json'));
        const hasObj = fs.existsSync(path.join(packDir, 'obj', 'manifest.json'));
        const hasEntities = fs.existsSync(path.join(packDir, 'entities', 'manifest.json'));
        const hasQuestAssets = fs.existsSync(path.join(packDir, 'quests', 'manifest.json'));
        const hasGui = fs.existsSync(path.join(packDir, 'gui', 'manifest.json'));
        const hasLiveIcons = Boolean(config.assets.iconExportsDir && fs.existsSync(config.assets.iconExportsDir));
        return sendJson(res, 200, {
          ok: true,
          packId: config.packId,
          available: hasV2 || hasV1 || hasIcons || hasLiveIcons,
          atlasImage: hasV2 ? `/assets/${config.packId}/atlas-v2.png` : hasV1 ? `/assets/${config.packId}/atlas.png` : null,
          atlasIndex: hasV2 ? `/assets/${config.packId}/atlas-v2.json` : hasV1 ? `/assets/${config.packId}/atlas.json` : null,
          blockFacesUrl: hasFaces ? `/assets/${config.packId}/block-faces.json` : null,
          blockModelsEndpoint: hasModels ? '/api/models' : null,
          iconsIndexUrl: hasIcons ? `/assets/${config.packId}/icons-v2.json` : null,
          iconOverridesUrl: '/api/icons/overrides',
          geckoManifestUrl: hasGecko ? `/assets/${config.packId}/gecko/manifest.json` : null,
          objManifestUrl: hasObj ? `/assets/${config.packId}/obj/manifest.json` : null,
          entityManifestUrl: hasEntities ? `/assets/${config.packId}/entities/manifest.json` : null,
          questAssetsManifestUrl: hasQuestAssets ? `/assets/${config.packId}/quests/manifest.json` : null,
          guiManifestUrl: hasGui ? `/assets/${config.packId}/gui/manifest.json` : null,
          langUrl: hasV2 ? `/assets/${config.packId}/lang-v2.json` : null,
          liveIconEndpoint: hasLiveIcons ? '/api/icon' : null,
        });
      }

      if (pathname === '/api/models' && req.method === 'POST') {
        const body = await readJson(req);
        const rawIds: string[] = Array.isArray(body?.ids)
          ? body.ids.filter((x: unknown): x is string => typeof x === 'string' && x.length > 0)
          : [];
        const ids: string[] = Array.from(new Set(rawIds)).slice(0, 5000);
        if (ids.length === 0) {
          return sendJson(res, 200, { ok: true, models: [], states: {} });
        }
        const db = await getBlockModelsDb();
        if (!db) {
          return sendJson(res, 200, { ok: true, models: [], states: {} });
        }
        const idxMap = new Map<number, number>();
        const models: unknown[][] = [];
        const states: Record<string, unknown> = {};
        const remapRef = (ref: { m: number; x?: number; y?: number }) => {
          let localIdx = idxMap.get(ref.m);
          if (localIdx === undefined) {
            localIdx = models.length;
            idxMap.set(ref.m, localIdx);
            models.push(db.models[ref.m] ?? []);
          }
          const out: { m: number; x?: number; y?: number } = { m: localIdx };
          if (ref.x !== undefined) out.x = ref.x;
          if (ref.y !== undefined) out.y = ref.y;
          return out;
        };
        for (const id of ids) {
          const st = db.states[id];
          if (!st) continue;
          const cloned: { variants?: Record<string, unknown[]>; multipart?: Array<{ when?: unknown; apply: unknown[] }> } = {};
          if (st.variants) {
            cloned.variants = {};
            for (const [k, refs] of Object.entries(st.variants)) {
              cloned.variants[k] = refs.map(remapRef);
            }
          }
          if (st.multipart) {
            cloned.multipart = st.multipart.map((rule) => ({
              ...(rule.when !== undefined ? { when: rule.when } : {}),
              apply: rule.apply.map(remapRef),
            }));
          }
          states[id] = cloned;
        }
        return sendJson(res, 200, { ok: true, models, states });
      }

      if (pathname === '/api/sounds/manifest' && req.method === 'GET') {
        const requestedVersion = (url.searchParams.get('mcVersion') || '1.21.1').trim();
        const soundsRoot = path.join(config.dataDir, 'sounds');
        let resolvedVersion: string | null = null;
        let fallback = false;
        if (fs.existsSync(soundsRoot)) {
          const direct = path.join(soundsRoot, requestedVersion, 'manifest.json');
          if (fs.existsSync(direct)) {
            resolvedVersion = requestedVersion;
          } else {
            const avail = fs
              .readdirSync(soundsRoot, { withFileTypes: true })
              .filter((d) => d.isDirectory() && fs.existsSync(path.join(soundsRoot, d.name, 'manifest.json')))
              .map((d) => d.name)
              .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
            if (avail.length > 0) {
              resolvedVersion = avail[0];
              fallback = true;
            }
          }
        }
        if (!resolvedVersion) {
          return sendJson(res, 200, {
            ok: true,
            available: false,
            requestedVersion,
            resolvedVersion: null,
            fallback: false,
            mods: {},
            events: {},
          });
        }
        const manifestRaw = await fsp.readFile(path.join(soundsRoot, resolvedVersion, 'manifest.json'), 'utf8');
        const manifest = JSON.parse(manifestRaw);
        return sendJson(res, 200, {
          ok: true,
          available: true,
          requestedVersion,
          resolvedVersion,
          fallback,
          mods: manifest.mods ?? {},
          events: manifest.events ?? {},
        });
      }

      if (pathname.startsWith('/api/sounds/') && req.method === 'GET') {
        const rel = pathname.slice('/api/sounds/'.length).replace(/^\/+/, '');
        const parts = rel.split('/');
        if (parts.length >= 3 && !rel.includes('..')) {
          const [ver, modId, ...rest] = parts;
          const target = path.join(config.dataDir, 'sounds', ver, modId, ...rest);
          if (fs.existsSync(target)) {
            const st = await fsp.stat(target);
            if (st.isFile()) {
              const ext = path.extname(target).toLowerCase();
              const mime = ext === '.ogg' ? 'audio/ogg' : ext === '.json' ? 'application/json; charset=utf-8' : 'application/octet-stream';
              res.writeHead(200, {
                'content-type': mime,
                'content-length': st.size,
                'cache-control': 'public, max-age=86400',
              });
              fs.createReadStream(target).pipe(res);
              return;
            }
          }
        }
        res.writeHead(404);
        res.end();
        return;
      }

      if (pathname === '/api/skin' && req.method === 'GET') {
        const rawUrl = (url.searchParams.get('url') || '').trim();
        let parsed: URL;
        try {
          parsed = new URL(rawUrl);
        } catch {
          return sendJson(res, 400, { ok: false, error: 'Invalid skin URL' });
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return sendJson(res, 400, { ok: false, error: 'Unsupported protocol' });
        }
        const host = parsed.hostname.toLowerCase();
        if (
          host === 'localhost' ||
          host === '::1' ||
          host.startsWith('127.') ||
          host.startsWith('10.') ||
          host.startsWith('192.168.') ||
          /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
          host.endsWith('.local')
        ) {
          return sendJson(res, 403, { ok: false, error: 'Private host blocked' });
        }
        const cached = skinProxyCache.get(rawUrl);
        if (cached) {
          res.writeHead(200, {
            'content-type': cached.contentType,
            'content-length': cached.body.length,
            'cache-control': 'public, max-age=86400',
          });
          res.end(cached.body);
          return;
        }
        const upstream = await fetch(rawUrl, { signal: AbortSignal.timeout(8000) });
        if (!upstream.ok) {
          res.writeHead(404);
          res.end();
          return;
        }
        const contentType = upstream.headers.get('content-type') || 'image/png';
        const body = Buffer.from(await upstream.arrayBuffer());
        if (body.length > 2 * 1024 * 1024) {
          return sendJson(res, 413, { ok: false, error: 'Skin too large' });
        }
        if (skinProxyCache.size >= 128) {
          const oldest = skinProxyCache.keys().next().value;
          if (oldest) skinProxyCache.delete(oldest);
        }
        skinProxyCache.set(rawUrl, { body, contentType });
        res.writeHead(200, {
          'content-type': contentType,
          'content-length': body.length,
          'cache-control': 'public, max-age=86400',
        });
        res.end(body);
        return;
      }

      if (pathname === '/api/icons/overrides' && req.method === 'GET') {
        const entry = await iconResolver.getOverridesIndex();
        if (req.headers['if-none-match'] === entry.etag) {
          res.writeHead(304, { etag: entry.etag });
          res.end();
          return;
        }
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': entry.json.length,
          etag: entry.etag,
        });
        res.end(entry.json);
        return;
      }

      if (pathname.startsWith('/api/icon/override/') && req.method === 'GET') {
        const rest = pathname.slice('/api/icon/override/'.length).replace(/^\/+/, '');
        const slash = rest.indexOf('/');
        if (slash <= 0 || rest.includes('..')) return sendJson(res, 400, { ok: false, error: 'Invalid icon path' });
        const ns = rest.slice(0, slash);
        const item = rest.slice(slash + 1).replace(/\.(png|gif|webp)$/i, '');
        const cand = await iconResolver.getOverrideFile(ns, item);
        if (cand && fs.existsSync(cand.filePath)) {
          const stat = await fsp.stat(cand.filePath);
          if (stat.isFile() && stat.size >= 64) {
            const mime = MIME[cand.ext] || 'image/png';
            res.writeHead(200, {
              'content-type': mime,
              'content-length': stat.size,
              'cache-control': 'public, max-age=3600',
            });
            fs.createReadStream(cand.filePath).pipe(res);
            return;
          }
        }
        res.writeHead(404);
        res.end();
        return;
      }

      if (pathname.startsWith('/api/icon/') && req.method === 'GET') {
        const dir = config.assets.iconExportsDir;
        const rest = pathname.slice('/api/icon/'.length).replace(/^\/+/, '');
        const slash = rest.indexOf('/');
        if (slash <= 0 || rest.includes('..')) return sendJson(res, 400, { ok: false, error: 'Invalid icon path' });
        const ns = rest.slice(0, slash);
        const item = rest.slice(slash + 1).replace(/\.png$/i, '');
        if (dir) {
          const filePath = path.join(dir, `${ns}__${item}.png`);
          if (fs.existsSync(filePath)) {
            const stat = await fsp.stat(filePath);
            if (stat.size >= 64) {
              res.writeHead(200, {
                'content-type': 'image/png',
                'content-length': stat.size,
                'cache-control': 'public, max-age=3600',
              });
              fs.createReadStream(filePath).pipe(res);
              return;
            }
          }
        }
        const fallback = await iconResolver.getFallbackFile(ns, item);
        if (fallback && fs.existsSync(fallback.filePath)) {
          const stat = await fsp.stat(fallback.filePath);
          if (stat.isFile() && stat.size >= 64) {
            const mime = MIME[fallback.ext] || 'image/png';
            res.writeHead(200, {
              'content-type': mime,
              'content-length': stat.size,
              'cache-control': 'public, max-age=3600',
            });
            fs.createReadStream(fallback.filePath).pipe(res);
            return;
          }
        }
        if (!dir) return sendJson(res, 404, { ok: false, error: 'Live icon dir not configured' });
        res.writeHead(404);
        res.end();
        return;
      }

      if (pathname.startsWith('/assets/')) {
        const rel = pathname.slice('/assets/'.length).replace(/^\/+/, '');
        const [packName, ...rest] = rel.split('/');
        if (packName && rest.length > 0 && !rel.includes('..')) {
          const target = path.join(config.dataDir, 'packs', packName, 'index', ...rest);
          if (await serveFile(req, res, target, 'public, max-age=86400')) return;
        }
        return sendJson(res, 404, { ok: false, error: 'Asset not found' });
      }

      // Production web static files
      if (fs.existsSync(webDistDir)) {
        const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        if (!rel.includes('..')) {
          if (await serveFile(req, res, path.join(webDistDir, rel))) return;
          if (!path.extname(rel) && (await serveFile(req, res, path.join(webDistDir, 'index.html')))) return;
        }
      }

      sendJson(res, 404, { ok: false, error: `Not found: ${pathname}` });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', async (ws, req) => {
    const reqUrl = new URL(req.url ?? '/ws', `http://${req.headers.host ?? 'localhost'}`);
    const { sessionId } = resolveSessionIdFromRequest(req, reqUrl);
    const serverParam = resolveServerParam(req, reqUrl) ?? '';

    let target;
    try {
      target = await serverPool.resolveKey(serverParam);
    } catch (err) {
      ws.send(JSON.stringify({
        kind: 'event',
        event: 'toast',
        ts: Date.now(),
        payload: { level: 'error', message: err instanceof Error ? err.message : String(err) },
      }));
      ws.close(1008, 'Server target blocked');
      return;
    }

    const serverKey = target.key;
    clients.add(ws);
    clientSessions.set(ws, sessionId);
    clientServers.set(ws, serverKey);
    serverPool.subscribe(serverKey);

    // Auto-restore Yggdrasil session cookie on WS connect so multi-session state stays synced
    const savedAuth = readAuthCookie(req);
    if (savedAuth && !target.isMock) {
      void serverPool.call(target, 'auth.restore', savedAuth as unknown as Record<string, unknown>, sessionId).catch(() => {});
    }

    ws.on('message', async (raw) => {
      let id = '';
      try {
        const frame = JSON.parse(raw.toString('utf8')) as RpcRequest;
        id = frame.id ?? '';
        if (frame.kind !== 'req' || !frame.method) return;
        const data = await serverPool.call(target, frame.method, (frame.params ?? {}) as Record<string, unknown>, sessionId);
        ws.send(JSON.stringify({ kind: 'res', id, ok: true, data }));
      } catch (err) {
        ws.send(
          JSON.stringify({
            kind: 'res',
            id,
            ok: false,
            error: {
              code: 'GATEWAY_ERROR',
              message: err instanceof Error ? err.message : String(err),
            },
          }),
        );
      }
    });
    ws.on('close', () => {
      clients.delete(ws);
      clientSessions.delete(ws);
      clientServers.delete(ws);
      serverPool.unsubscribe(serverKey);
      let stillActive = false;
      for (const [otherWs, sid] of clientSessions.entries()) {
        if (sid === sessionId && clientServers.get(otherWs) === serverKey) {
          stillActive = true;
          break;
        }
      }
      if (!stillActive && !target.isMock) {
        void serverPool.call(target, 'session.close', {}, sessionId).catch(() => {});
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(config.gatewayPort, config.gatewayHost, () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : config.gatewayPort;

  // Separate localhost-only Admin HTTP server for high-privilege MCSM & bridge mode control
  let adminServer: http.Server | null = null;
  let adminPort = 0;
  const shouldStartAdmin = (customConfig?.adminPort !== undefined ? customConfig.adminPort > 0 : config.gatewayPort !== 0 && config.adminPort > 0);
  if (shouldStartAdmin) {
    const adminHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Web Modpacks 后台管理</title><style>
body{margin:0;padding:24px;font-family:system-ui,-apple-system,sans-serif;background:#0d1322;color:#e8eefc}
h1{font-size:18px;margin:0 0 6px} .sub{color:#8fa0bf;font-size:12px;margin-bottom:16px}
.row{display:flex;gap:8px;align-items:center;margin-bottom:16px;flex-wrap:wrap}
button{background:#1c2944;color:#e8eefc;border:1px solid #30456f;border-radius:6px;padding:6px 12px;cursor:pointer;font-size:12px}
button:hover{border-color:#58c7ff} button.danger{border-color:#ff6b6b;color:#ff9b9b} button.ok{border-color:#4be8a8;color:#4be8a8}
table{width:100%;border-collapse:collapse;background:#111a2e;border:1px solid #263759;border-radius:8px;overflow:hidden}
th,td{padding:10px 12px;text-align:left;border-bottom:1px solid #1e2d4a;font-size:13px} th{color:#8fa0bf;font-weight:600}
</style></head><body><h1>Web Modpacks 后台管理（仅限本机）</h1><div class="sub">高权限 MCSManager 实例与桥接模式控制台，已与玩家 Web 端隔离。</div>
<div class="row"><span>桥接模式：</span><button onclick="setMode('auto')">Auto</button><button onclick="setMode('live')">Live</button><button onclick="setMode('mock')">Mock</button><button onclick="refresh()">刷新列表</button><span id="st" class="sub" style="margin:0"></span></div>
<table><thead><tr><th>实例名称</th><th>UUID</th><th>状态</th><th>操作</th></tr></thead><tbody id="tb"><tr><td colspan="4">加载中…</td></tr></tbody></table>
<script>
async function refresh(){
  const [sr,ir]=await Promise.all([fetch('/api/status').then(r=>r.json()),fetch('/api/mcsm/instances').then(r=>r.json())]);
  document.getElementById('st').textContent='当前: '+(sr.handshake?.mode||'-')+' / TPS '+(sr.handshake?.tps??'-');
  const tb=document.getElementById('tb');
  if(!ir.configured){tb.innerHTML='<tr><td colspan="4">未配置 MCSManager</td></tr>';return;}
  tb.innerHTML=(ir.instances||[]).map(i=>'<tr><td><b>'+(i.nickname||i.name||'-')+'</b></td><td><code>'+i.uuid+'</code></td><td>'+i.status+'</td><td>'+
    '<button class="ok" onclick="act(\''+i.daemonId+'\',\''+i.uuid+'\',\'open\')">启动</button> '+
    '<button onclick="act(\''+i.daemonId+'\',\''+i.uuid+'\',\'restart\')">重启</button> '+
    '<button class="danger" onclick="act(\''+i.daemonId+'\',\''+i.uuid+'\',\'stop\')">停止</button></td></tr>').join('')||'<tr><td colspan="4">无实例</td></tr>';
}
async function setMode(m){await fetch('/api/bridge/mode',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({mode:m})});refresh();}
async function act(d,u,a){if(!confirm('确定执行 '+a+' ?'))return;await fetch('/api/mcsm/action',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({daemonId:d,uuid:u,action:a})});setTimeout(refresh,1200);}
refresh();
</script></body></html>`;

    adminServer = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      const pathname = decodeURIComponent(url.pathname);
      try {
        if ((pathname === '/' || pathname === '/admin/mcsm') && req.method === 'GET') {
          const buf = Buffer.from(adminHtml, 'utf8');
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': buf.length, 'cache-control': 'no-store' });
          res.end(buf);
          return;
        }
        if (pathname === '/api/status' && req.method === 'GET') {
          const handshake = await bridge.call('server.handshake');
          return sendJson(res, 200, { ok: true, handshake, configuredMode: bridge.configuredMode, mcsmConfigured: Boolean(mcsm) });
        }
        if (pathname === '/api/bridge/mode' && req.method === 'POST') {
          const body = await readJson(req);
          const next = body.mode;
          if (next !== 'auto' && next !== 'live' && next !== 'mock') {
            return sendJson(res, 400, { ok: false, error: 'mode must be auto | live | mock' });
          }
          bridge.setMode(next);
          const handshake = await bridge.call('server.handshake');
          return sendJson(res, 200, { ok: true, configuredMode: next, handshake });
        }
        if (pathname === '/api/mcsm/instances' && req.method === 'GET') {
          if (!mcsm) return sendJson(res, 200, { ok: true, configured: false, instances: [] });
          const instances = await mcsm.listInstances();
          return sendJson(res, 200, { ok: true, configured: true, instances });
        }
        if (pathname === '/api/mcsm/action' && req.method === 'POST') {
          if (!mcsm) return sendJson(res, 400, { ok: false, error: 'MCSManager is not configured in .env' });
          const body = await readJson(req);
          const { daemonId, uuid, action } = body;
          if (!daemonId || !uuid || !['open', 'stop', 'restart', 'kill'].includes(action)) {
            return sendJson(res, 400, { ok: false, error: 'Invalid daemonId / uuid / action' });
          }
          const result = await mcsm.instanceAction(String(daemonId), String(uuid), action);
          return sendJson(res, 200, { ok: true, result });
        }
        sendJson(res, 404, { ok: false, error: `Not found: ${pathname}` });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    });
    await new Promise<void>((resolve) => {
      adminServer!.listen(config.adminPort, config.adminHost, () => resolve());
    });
    const aAddr = adminServer.address();
    adminPort = typeof aAddr === 'object' && aAddr ? aAddr.port : config.adminPort;
    console.log(`[gateway-admin] listening on http://${config.adminHost}:${adminPort}/admin/mcsm`);
  }

  return {
    server,
    wss,
    bridge,
    port,
    close: async () => {
      serverPool.stop();
      bridge.stop();
      for (const c of clients) c.close();
      wss.close();
      await Promise.all([
        new Promise<void>((resolve) => server.close(() => resolve())),
        adminServer ? new Promise<void>((resolve) => adminServer!.close(() => resolve())) : Promise.resolve(),
      ]);
    },
  };
}

// Run directly when invoked as main entry point
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  createGateway()
    .then((gw) => {
      console.log(`[gateway] listening on http://127.0.0.1:${gw.port} (mode=${gw.bridge.configuredMode}, active=${gw.bridge.activeMode})`);
    })
    .catch((err) => {
      console.error('[gateway] fatal startup error:', err);
      process.exit(1);
    });
}
