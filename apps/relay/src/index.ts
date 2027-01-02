import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import type tls from 'node:tls';
import zlib from 'node:zlib';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import { RelayTargetError, validateRelayTarget, type ValidatedRelayTarget } from './ssrf.ts';
import { formatDayKey, RelayStatsStore, type ActiveConnectionView } from './stats.ts';

const HOST = process.env.RELAY_HOST || '127.0.0.1';
const PORT = Number(process.env.RELAY_PORT || 3088);
const DB_PATH = process.env.RELAY_DB_PATH || path.resolve(process.cwd(), 'data', 'relay-stats.sqlite');
const ADMIN_TOKEN = (process.env.RELAY_ADMIN_TOKEN || '').trim();
const STRICT_TOFU = process.env.RELAY_STRICT_TOFU === 'true';
const MAX_TOTAL_CONNS = Math.max(10, Number(process.env.RELAY_MAX_CONNECTIONS || 200));
const MAX_CONNS_PER_IP = Math.max(2, Number(process.env.RELAY_MAX_CONNS_PER_IP || 12));
const UPSTREAM_HANDSHAKE_TIMEOUT_MS = 6000;
const BRIDGE_VERIFY_TIMEOUT_MS = 15_000;
const FLUSH_INTERVAL_MS = 15_000;
const MAX_WS_PAYLOAD_BYTES = 16 * 1024 * 1024;

function parseHostSet(envVal: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const part of (envVal || '').split(',')) {
    const clean = part.trim().toLowerCase();
    if (clean) out.add(clean);
  }
  return out;
}

const ALLOW_TARGETS = parseHostSet(process.env.RELAY_ALLOW_TARGETS);
const DENY_TARGETS = parseHostSet(process.env.RELAY_DENY_TARGETS);

const AUTH_METHODS = new Set([
  'auth.login',
  'auth.restore',
  'auth.microsoftPoll',
  'auth.info',
  'auth.logout',
]);

const stats = new RelayStatsStore(DB_PATH);
const startedAt = Date.now();
let connSeq = 0;

interface LiveSession {
  connId: string;
  startedAt: number;
  clientIp: string;
  target: string;
  upstreamProto: string;
  accountId: string;
  accountName: string;
  accountProvider: string;
  totalBytesIn: number;
  totalBytesOut: number;
  totalTcpBytesIn: number;
  totalTcpBytesOut: number;
  totalFramesIn: number;
  totalFramesOut: number;
  flush: () => void;
  close: (code?: number, reason?: string) => void;
}

const activeSessions = new Map<string, LiveSession>();
const connsByIp = new Map<string, number>();

function getClientIp(req: http.IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  const xri = req.headers['x-real-ip'];
  if (typeof xri === 'string' && xri.trim()) {
    return xri.trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function normalizeUuid(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const hex = raw.trim().toLowerCase().replace(/-/g, '');
  if (/^[0-9a-f]{32}$/.test(hex)) return hex;
  return null;
}

function sanitizeGuestId(raw: string | null): string {
  const clean = (raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  return clean.length >= 4 ? `guest:${clean}` : `guest:anon`;
}

function rawDataByteLength(data: RawData): number {
  if (Buffer.isBuffer(data)) return data.byteLength;
  if (Array.isArray(data)) return data.reduce((sum, b) => sum + b.byteLength, 0);
  return data.byteLength;
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function checkAdminAuth(req: http.IncomingMessage, url: URL): boolean {
  if (!ADMIN_TOKEN) return false;
  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const queryTok = (url.searchParams.get('token') || '').trim();
  const candidate = bearer || queryTok;
  if (!candidate) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(ADMIN_TOKEN);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization',
    'x-content-type-options': 'nosniff',
  });
  res.end(text);
}

function formatHostForUrl(ip: string, family: 4 | 6): string {
  return family === 6 && !ip.startsWith('[') ? `[${ip}]` : ip;
}

function readHttpBody(req: http.IncomingMessage, maxBytes = 16_384): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function probeSingleProtocol(
  target: ValidatedRelayTarget,
  useTls: boolean,
): Promise<{
  ok: boolean;
  status: number;
  json?: Record<string, any>;
  certFingerprint256?: string;
  error?: string;
}> {
  return new Promise((resolve) => {
    const mod = useTls ? https : http;
    const reqOpts: https.RequestOptions = {
      hostname: target.resolvedIp,
      port: target.port,
      path: '/health',
      method: 'GET',
      timeout: 4000,
      headers: {
        Host: target.key,
        Accept: 'application/json',
        'User-Agent': 'MC-WebServer-Relay/0.1',
      },
      ...(useTls
        ? {
            rejectUnauthorized: false,
            servername: net.isIP(target.host) === 0 ? target.host : undefined,
          }
        : {}),
    };

    const req = mod.request(reqOpts, (res) => {
      let certFp: string | undefined;
      if (useTls) {
        const sock = res.socket as tls.TLSSocket | null;
        const peer = sock?.getPeerCertificate?.();
        if (peer?.fingerprint256) certFp = peer.fingerprint256;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      res.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total <= 65_536) chunks.push(chunk);
      });
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        try {
          const parsed = JSON.parse(raw) as Record<string, any>;
          resolve({
            ok: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300 && Boolean(parsed?.ok),
            status: res.statusCode ?? 0,
            json: parsed,
            certFingerprint256: certFp,
          });
        } catch {
          resolve({
            ok: false,
            status: res.statusCode ?? 0,
            certFingerprint256: certFp,
            error: `目标返回非 JSON 响应 (HTTP ${res.statusCode ?? 0})`,
          });
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('连接超时'));
    });
    req.on('error', (err) => {
      resolve({ ok: false, status: 0, error: err.message });
    });
    req.end();
  });
}

async function probeUpstreamTarget(target: ValidatedRelayTarget): Promise<Record<string, unknown>> {
  const start = Date.now();
  const tryOrder: boolean[] = target.explicitTls === false ? [false] : target.explicitTls === true ? [true] : [true, false];
  let lastErr = '无法连接目标服务器';

  for (const useTls of tryOrder) {
    const res = await probeSingleProtocol(target, useTls);
    if (res.ok && res.json) {
      if (res.certFingerprint256) {
        stats.checkAndPinCert(target.key, res.certFingerprint256, '', false);
      }
      return {
        ok: true,
        address: target.key,
        latencyMs: Date.now() - start,
        viaRelay: true,
        upstreamProto: useTls ? 'wss' : 'ws',
        certFingerprint256: res.certFingerprint256,
        packId: typeof res.json.packId === 'string' ? res.json.packId : undefined,
        modVersion: typeof res.json.modVersion === 'string' ? res.json.modVersion : undefined,
        sharedPort: Boolean(res.json.sharedPort),
        authMode: typeof res.json.authMode === 'string' ? res.json.authMode : undefined,
      };
    }
    if (res.error) lastErr = res.error;
  }

  return {
    ok: false,
    address: target.key,
    latencyMs: Date.now() - start,
    viaRelay: true,
    error: `中转探测失败：${lastErr}`,
  };
}

function connectUpstreamWs(
  target: ValidatedRelayTarget,
  qs: string,
  useTls: boolean,
): Promise<{ ws: WebSocket; proto: 'wss' | 'ws'; certFingerprint256?: string; certSubject?: string }> {
  return new Promise((resolve, reject) => {
    const proto = useTls ? 'wss' : 'ws';
    const ipHost = formatHostForUrl(target.resolvedIp, target.ipFamily);
    const upstreamUrl = `${proto}://${ipHost}:${target.port}/ws${qs ? `?${qs}` : ''}`;

    const ws = new WebSocket(upstreamUrl, {
      handshakeTimeout: UPSTREAM_HANDSHAKE_TIMEOUT_MS,
      maxPayload: MAX_WS_PAYLOAD_BYTES,
      headers: {
        Host: target.key,
        'User-Agent': 'MC-WebServer-Relay/0.1',
      },
      ...(useTls
        ? {
            rejectUnauthorized: false,
            servername: net.isIP(target.host) === 0 ? target.host : undefined,
          }
        : {}),
    });

    let settled = false;
    ws.once('open', () => {
      if (settled) return;
      settled = true;
      let certFingerprint256: string | undefined;
      let certSubject: string | undefined;
      if (useTls) {
        const sock = (ws as unknown as { _socket?: tls.TLSSocket })._socket;
        const peer = sock?.getPeerCertificate?.();
        if (peer?.fingerprint256) {
          certFingerprint256 = peer.fingerprint256;
          certSubject = typeof peer.subject?.CN === 'string' ? peer.subject.CN : '';
        }
      }
      resolve({ ws, proto, certFingerprint256, certSubject });
    });

    ws.once('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });

    ws.once('unexpected-response', (_req, res) => {
      if (settled) return;
      settled = true;
      reject(new Error(`Unexpected HTTP ${res.statusCode ?? 0} from upstream`));
      try {
        ws.terminate();
      } catch {}
    });
  });
}

async function openUpstreamWithFallback(
  target: ValidatedRelayTarget,
  qs: string,
): Promise<{ ws: WebSocket; proto: 'wss' | 'ws'; certFingerprint256?: string; certSubject?: string }> {
  const tryOrder: boolean[] = target.explicitTls === false ? [false] : target.explicitTls === true ? [true] : [true, false];
  let lastErr: unknown = new Error('无法连接上游 MC 桥接服务器');
  for (const useTls of tryOrder) {
    try {
      const conn = await connectUpstreamWs(target, qs, useTls);
      if (conn.certFingerprint256) {
        const pin = stats.checkAndPinCert(target.key, conn.certFingerprint256, conn.certSubject || '', STRICT_TOFU);
        if (!pin.ok) {
          conn.ws.close(1008, 'Certificate fingerprint mismatch');
          throw new RelayTargetError(
            `目标服务器证书指纹变更（原 ${pin.previousFingerprint?.slice(0, 23)}…），已按 TOFU 策略拦截`,
            502,
            4526,
          );
        }
        if (pin.status === 'rotated') {
          console.warn(
            `[relay] cert rotated for ${target.key}: ${pin.previousFingerprint?.slice(0, 23)} -> ${conn.certFingerprint256.slice(0, 23)}`,
          );
        }
      }
      return conn;
    } catch (err) {
      if (err instanceof RelayTargetError) throw err;
      lastErr = err;
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new RelayTargetError(`无法连接目标 MC 桥接服 (${target.key}): ${msg}`, 502, 4502);
}

function collectFramesFromJson(text: string): Array<Record<string, any>> {
  try {
    const parsed = JSON.parse(text) as Record<string, any>;
    if (!parsed || typeof parsed !== 'object') return [];
    if (parsed.kind === 'batch' && Array.isArray(parsed.frames)) {
      return parsed.frames.filter((f: unknown) => f && typeof f === 'object') as Array<Record<string, any>>;
    }
    return [parsed];
  } catch {
    return [];
  }
}

function formatBytesHuman(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
}

function escapeHtml(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderDashboardHtml(payload: {
  uptimeSec: number;
  activeConnections: ActiveConnectionView[];
  summary: Record<string, any>;
}): string {
  const totals = payload.summary.totals || {};
  const byAccount = (payload.summary.byAccount || []) as Array<Record<string, any>>;
  const byTarget = (payload.summary.byTarget || []) as Array<Record<string, any>>;
  const byDay = (payload.summary.byDay || []) as Array<Record<string, any>>;
  const active = payload.activeConnections;

  const activeRows = active
    .map(
      (c) => `<tr>
        <td><code>${escapeHtml(c.accountId)}</code></td>
        <td>${escapeHtml(c.accountName || '-')} <small>(${escapeHtml(c.accountProvider)})</small></td>
        <td><code>${escapeHtml(c.target)}</code> <small>${escapeHtml(c.upstreamProto)}</small></td>
        <td>${escapeHtml(c.clientIp)}</td>
        <td>${c.durationSec}s</td>
        <td>${formatBytesHuman(c.tcpBytesIn)} / ${formatBytesHuman(c.tcpBytesOut)}</td>
      </tr>`,
    )
    .join('');

  const accountRows = byAccount
    .map(
      (a) => `<tr>
        <td><code>${escapeHtml(a.accountId)}</code></td>
        <td>${escapeHtml(a.accountName || '-')} <small>(${escapeHtml(a.accountProvider || 'guest')})</small></td>
        <td>${Number(a.connections || 0)}</td>
        <td>${Math.round(Number(a.onlineMs || 0) / 60_000)} min</td>
        <td>${formatBytesHuman(Number(a.tcpBytesIn || 0))}</td>
        <td>${formatBytesHuman(Number(a.tcpBytesOut || 0))}</td>
        <td><b>${formatBytesHuman(Number(a.tcpBytesIn || 0) + Number(a.tcpBytesOut || 0))}</b></td>
      </tr>`,
    )
    .join('');

  const targetRows = byTarget
    .map(
      (t) => `<tr>
        <td><code>${escapeHtml(t.target)}</code></td>
        <td>${Number(t.uniqueAccounts || 0)}</td>
        <td>${Number(t.connections || 0)}</td>
        <td>${formatBytesHuman(Number(t.tcpBytesIn || 0))}</td>
        <td>${formatBytesHuman(Number(t.tcpBytesOut || 0))}</td>
        <td><b>${formatBytesHuman(Number(t.tcpBytesIn || 0) + Number(t.tcpBytesOut || 0))}</b></td>
      </tr>`,
    )
    .join('');

  const dayRows = byDay
    .map(
      (d) => `<tr>
        <td>${escapeHtml(d.day)}</td>
        <td>${Number(d.uniqueAccounts || 0)}</td>
        <td>${Number(d.connections || 0)}</td>
        <td>${formatBytesHuman(Number(d.tcpBytesIn || 0) + Number(d.tcpBytesOut || 0))}</td>
      </tr>`,
    )
    .join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>MC-WebServer Relay Stats</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #0b1120; color: #e2e8f0; margin: 0; padding: 20px; }
  h1 { font-size: 20px; margin: 0 0 14px; }
  h2 { font-size: 15px; margin: 22px 0 8px; color: #93c5fd; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; }
  .card { background: #111827; border: 1px solid #1f2937; border-radius: 10px; padding: 12px 14px; }
  .card .k { font-size: 12px; color: #94a3b8; }
  .card .v { font-size: 18px; font-weight: 700; margin-top: 4px; color: #f8fafc; }
  table { width: 100%; border-collapse: collapse; background: #111827; border: 1px solid #1f2937; border-radius: 8px; overflow: hidden; font-size: 13px; }
  th, td { padding: 8px 10px; border-bottom: 1px solid #1f2937; text-align: left; }
  th { background: #162033; color: #94a3b8; font-weight: 600; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: #7dd3fc; }
  small { color: #94a3b8; }
</style>
</head>
<body>
  <h1>MC-WebServer 中转服务统计</h1>
  <div class="cards">
    <div class="card"><div class="k">在线中转连接</div><div class="v">${active.length}</div></div>
    <div class="card"><div class="k">累计独立账号</div><div class="v">${Number(totals.uniqueAccounts || 0)}</div></div>
    <div class="card"><div class="k">累计转发总流量 (TCP)</div><div class="v">${formatBytesHuman(Number(totals.tcpBytesIn || 0) + Number(totals.tcpBytesOut || 0))}</div></div>
    <div class="card"><div class="k">累计转发目标服</div><div class="v">${Number(totals.uniqueTargets || 0)}</div></div>
    <div class="card"><div class="k">服务运行时间</div><div class="v">${Math.floor(payload.uptimeSec / 3600)}h ${Math.floor((payload.uptimeSec % 3600) / 60)}m</div></div>
  </div>

  <h2>实时在线连接 (${active.length})</h2>
  <table>
    <thead><tr><th>账号 ID</th><th>玩家名</th><th>目标服务器</th><th>客户端 IP</th><th>时长</th><th>上行 / 下行 (TCP)</th></tr></thead>
    <tbody>${activeRows || '<tr><td colspan="6" style="color:#64748b">当前无在线中转连接</td></tr>'}</tbody>
  </table>

  <h2>按账号流量统计</h2>
  <table>
    <thead><tr><th>账号 ID (UUID / Guest)</th><th>玩家名</th><th>连接次</th><th>时长</th><th>上行 (TCP)</th><th>下行 (TCP)</th><th>合计</th></tr></thead>
    <tbody>${accountRows || '<tr><td colspan="7" style="color:#64748b">暂无统计数据</td></tr>'}</tbody>
  </table>

  <h2>按目标服务器统计</h2>
  <table>
    <thead><tr><th>目标服务器</th><th>独立账号</th><th>连接次</th><th>上行 (TCP)</th><th>下行 (TCP)</th><th>合计</th></tr></thead>
    <tbody>${targetRows || '<tr><td colspan="6" style="color:#64748b">暂无统计数据</td></tr>'}</tbody>
  </table>

  <h2>按日流量趋势</h2>
  <table>
    <thead><tr><th>日期 (UTC+8)</th><th>独立账号</th><th>连接次</th><th>总流量 (TCP)</th></tr></thead>
    <tbody>${dayRows || '<tr><td colspan="4" style="color:#64748b">暂无统计数据</td></tr>'}</tbody>
  </table>
</body>
</html>`;
}

function getActiveConnectionViews(): ActiveConnectionView[] {
  const now = Date.now();
  return Array.from(activeSessions.values()).map((s) => ({
    connId: s.connId,
    startedAt: s.startedAt,
    durationSec: Math.max(0, Math.round((now - s.startedAt) / 1000)),
    clientIp: s.clientIp,
    target: s.target,
    upstreamProto: s.upstreamProto,
    accountId: s.accountId,
    accountName: s.accountName,
    accountProvider: s.accountProvider,
    bytesIn: s.totalBytesIn,
    bytesOut: s.totalBytesOut,
    tcpBytesIn: s.totalTcpBytesIn,
    tcpBytesOut: s.totalTcpBytesOut,
    framesIn: s.totalFramesIn,
    framesOut: s.totalFramesOut,
  }));
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type, authorization',
        'access-control-max-age': '86400',
      });
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const p = url.pathname;

    if (p === '/relay/health' || p === '/health') {
      sendJson(res, 200, {
        ok: true,
        service: 'mc-webserver-relay',
        activeConnections: activeSessions.size,
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      });
      return;
    }

    if (p === '/relay/probe' || p === '/probe') {
      let rawTarget = url.searchParams.get('target') || url.searchParams.get('address') || '';
      if (req.method === 'POST') {
        const body = await readHttpBody(req);
        try {
          const parsed = JSON.parse(body) as { target?: string; address?: string };
          rawTarget = parsed.target || parsed.address || rawTarget;
        } catch {
          sendJson(res, 400, { ok: false, error: '无效的 JSON 请求体' });
          return;
        }
      }
      try {
        const validated = await validateRelayTarget(rawTarget, ALLOW_TARGETS, DENY_TARGETS);
        const result = await probeUpstreamTarget(validated);
        sendJson(res, 200, result);
      } catch (err) {
        if (err instanceof RelayTargetError) {
          sendJson(res, err.code, { ok: false, viaRelay: true, error: err.message });
        } else {
          sendJson(res, 502, { ok: false, viaRelay: true, error: err instanceof Error ? err.message : '探测失败' });
        }
      }
      return;
    }

    if (p === '/relay/admin/stats' || p === '/relay/admin/dashboard') {
      if (!checkAdminAuth(req, url)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized' });
        return;
      }
      // Flush all live connections so stats are completely up-to-date
      for (const s of activeSessions.values()) s.flush();

      const day = url.searchParams.get('day') || undefined;
      const days = url.searchParams.get('days') ? Number(url.searchParams.get('days')) : undefined;
      const accountId = url.searchParams.get('accountId') || undefined;
      const target = url.searchParams.get('target') || undefined;
      const summary = stats.querySummary({ day, days, accountId, target });
      const active = getActiveConnectionViews();
      const uptimeSec = Math.floor((Date.now() - startedAt) / 1000);

      if (p === '/relay/admin/dashboard' || url.searchParams.get('format') === 'html') {
        const html = renderDashboardHtml({ uptimeSec, activeConnections: active, summary });
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        res.end(html);
      } else {
        sendJson(res, 200, {
          ok: true,
          uptimeSec,
          activeConnections: active,
          ...summary,
        });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not Found' });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : 'Internal Error' });
  }
});

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: MAX_WS_PAYLOAD_BYTES,
});

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  if (url.pathname !== '/relay/ws' && url.pathname !== '/ws') {
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }

  const clientIp = getClientIp(req);
  if (activeSessions.size >= MAX_TOTAL_CONNS) {
    socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  const ipCount = connsByIp.get(clientIp) || 0;
  if (ipCount >= MAX_CONNS_PER_IP) {
    socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (clientWs) => {
    void handleRelayConnection(clientWs, req, url, clientIp);
  });
});

async function handleRelayConnection(
  clientWs: WebSocket,
  req: http.IncomingMessage,
  url: URL,
  clientIp: string,
): Promise<void> {
  const rawTarget = url.searchParams.get('target');
  const guestIdParam = url.searchParams.get('guestId');
  const compressParam = url.searchParams.get('compress');
  const connId = `r${++connSeq}`;
  const connStartedAt = Date.now();
  const clientSocket = req.socket;
  let lastSocketBytesRead = clientSocket.bytesRead || 0;
  let lastSocketBytesWritten = clientSocket.bytesWritten || 0;

  connsByIp.set(clientIp, (connsByIp.get(clientIp) || 0) + 1);
  let ipReleased = false;
  const releaseIp = () => {
    if (ipReleased) return;
    ipReleased = true;
    const n = (connsByIp.get(clientIp) || 1) - 1;
    if (n <= 0) connsByIp.delete(clientIp);
    else connsByIp.set(clientIp, n);
  };

  // Synchronously buffer client messages & close state BEFORE any `await` (DNS lookup / upstream handshake)
  // so early frames sent immediately on client `onopen` are never dropped!
  const queuedClientMsgs: Array<{ data: RawData; isBinary: boolean }> = [];
  let clientClosedEarly = false;
  const onEarlyMsg = (data: RawData, isBinary: boolean) => {
    if (queuedClientMsgs.length < 64) {
      queuedClientMsgs.push({ data, isBinary });
    }
  };
  const onEarlyClose = () => {
    clientClosedEarly = true;
  };
  clientWs.on('message', onEarlyMsg);
  clientWs.once('close', onEarlyClose);

  let validated: ValidatedRelayTarget;
  try {
    validated = await validateRelayTarget(rawTarget, ALLOW_TARGETS, DENY_TARGETS);
  } catch (err) {
    clientWs.off('message', onEarlyMsg);
    clientWs.off('close', onEarlyClose);
    releaseIp();
    if (!clientClosedEarly && clientWs.readyState === WebSocket.OPEN) {
      const code = err instanceof RelayTargetError ? err.wsCloseCode : 4403;
      const msg = err instanceof Error ? err.message : 'Invalid target';
      try {
        clientWs.close(code, msg.slice(0, 120));
      } catch {}
    }
    return;
  }

  const upstreamQs = new URLSearchParams();
  if (guestIdParam) upstreamQs.set('guestId', guestIdParam);
  if (compressParam) upstreamQs.set('compress', compressParam);

  let upstreamConn: { ws: WebSocket; proto: 'wss' | 'ws'; certFingerprint256?: string; certSubject?: string };
  try {
    upstreamConn = await openUpstreamWithFallback(validated, upstreamQs.toString());
  } catch (err) {
    clientWs.off('message', onEarlyMsg);
    clientWs.off('close', onEarlyClose);
    releaseIp();
    if (!clientClosedEarly && clientWs.readyState === WebSocket.OPEN) {
      const code = err instanceof RelayTargetError ? err.wsCloseCode : 4502;
      const msg = err instanceof Error ? err.message : 'Upstream connection failed';
      try {
        clientWs.close(code, msg.slice(0, 120));
      } catch {}
    }
    return;
  }

  clientWs.off('message', onEarlyMsg);
  clientWs.off('close', onEarlyClose);
  const upstreamWs = upstreamConn.ws;

  if (clientClosedEarly || clientWs.readyState !== WebSocket.OPEN) {
    try {
      upstreamWs.close();
    } catch {}
    releaseIp();
    return;
  }

  // Per-connection accounting state
  const defaultAccountId = sanitizeGuestId(guestIdParam);
  let accountId = defaultAccountId;
  let accountName = '';
  let accountProvider = 'guest';

  let pendingBytesIn = 0;
  let pendingBytesOut = 0;
  let pendingFramesIn = 0;
  let pendingFramesOut = 0;
  let pendingConnCount = 1;
  let lastFlushAt = connStartedAt;

  // Map of auth request id -> method (only tracks auth.* RPCs; never stores credentials!)
  const pendingAuthReqs = new Map<string, string>();
  let bridgeVerified = false;
  let bridgeVerifyTimer: NodeJS.Timeout | null = null;

  const liveSession: LiveSession = {
    connId,
    startedAt: connStartedAt,
    clientIp,
    target: validated.key,
    upstreamProto: upstreamConn.proto,
    accountId,
    accountName,
    accountProvider,
    totalBytesIn: 0,
    totalBytesOut: 0,
    totalTcpBytesIn: 0,
    totalTcpBytesOut: 0,
    totalFramesIn: 0,
    totalFramesOut: 0,
    flush: () => flushAccounting(),
    close: (code = 1001, reason = 'Relay shutting down') => {
      try {
        clientWs.close(code, reason);
      } catch {}
      try {
        upstreamWs.close(code, reason);
      } catch {}
    },
  };

  function flushAccounting(): void {
    const now = Date.now();
    const curRead = clientSocket.bytesRead || lastSocketBytesRead;
    const curWritten = clientSocket.bytesWritten || lastSocketBytesWritten;
    const tcpInDelta = Math.max(0, curRead - lastSocketBytesRead);
    const tcpOutDelta = Math.max(0, curWritten - lastSocketBytesWritten);
    lastSocketBytesRead = curRead;
    lastSocketBytesWritten = curWritten;

    const onlineDelta = Math.max(0, now - lastFlushAt);
    lastFlushAt = now;

    liveSession.totalTcpBytesIn += tcpInDelta;
    liveSession.totalTcpBytesOut += tcpOutDelta;

    const bIn = pendingBytesIn;
    const bOut = pendingBytesOut;
    const fIn = pendingFramesIn;
    const fOut = pendingFramesOut;
    const cDelta = pendingConnCount;
    pendingBytesIn = 0;
    pendingBytesOut = 0;
    pendingFramesIn = 0;
    pendingFramesOut = 0;
    pendingConnCount = 0;

    stats.recordTraffic({
      day: formatDayKey(now),
      accountId,
      accountName,
      accountProvider,
      target: validated.key,
      bytesIn: bIn,
      bytesOut: bOut,
      tcpBytesIn: tcpInDelta,
      tcpBytesOut: tcpOutDelta,
      framesIn: fIn,
      framesOut: fOut,
      connections: cDelta,
      onlineMs: onlineDelta,
    });
  }

  function switchIdentity(nextId: string, nextName: string, nextProvider: string): void {
    if (nextId === accountId && nextName === accountName && nextProvider === accountProvider) return;
    flushAccounting();
    const isNewAccount = nextId !== accountId;
    accountId = nextId;
    accountName = nextName;
    accountProvider = nextProvider;
    liveSession.accountId = accountId;
    liveSession.accountName = accountName;
    liveSession.accountProvider = accountProvider;
    if (isNewAccount) {
      pendingConnCount += 1;
    }
  }

  function inspectClientFrameForAuth(data: RawData, isBinary: boolean): void {
    if (isBinary) return;
    const buf = rawDataToBuffer(data);
    // Fast-path filter: skip JSON.parse for 99.9% of gameplay RPCs!
    if (!buf.includes('"auth.')) return;
    const text = buf.toString('utf8');
    const frames = collectFramesFromJson(text);
    for (const f of frames) {
      if (f.kind === 'req' && typeof f.id === 'string' && typeof f.method === 'string' && AUTH_METHODS.has(f.method)) {
        if (pendingAuthReqs.size > 64) {
          const oldest = pendingAuthReqs.keys().next().value;
          if (oldest) pendingAuthReqs.delete(oldest);
        }
        pendingAuthReqs.set(f.id, f.method);
      }
    }
  }

  function processUpstreamAuthFrames(frames: Array<Record<string, any>>): void {
    for (const f of frames) {
      if (!bridgeVerified && (f.kind === 'res' || f.kind === 'event')) {
        bridgeVerified = true;
        if (bridgeVerifyTimer) {
          clearTimeout(bridgeVerifyTimer);
          bridgeVerifyTimer = null;
        }
      }
      if (f.kind !== 'res' || typeof f.id !== 'string') continue;
      const method = pendingAuthReqs.get(f.id);
      if (!method) continue;
      pendingAuthReqs.delete(f.id);
      if (!f.ok || !f.data || typeof f.data !== 'object') continue;

      if (method === 'auth.logout') {
        switchIdentity(defaultAccountId, '', 'guest');
        continue;
      }

      if (method === 'auth.info') {
        const d = f.data as Record<string, any>;
        if (d.loggedIn) {
          const uuid = normalizeUuid(d.uuid);
          const name = typeof d.name === 'string' ? d.name.trim() : '';
          if (uuid) {
            const prov = typeof d.provider === 'string' && d.provider ? d.provider : 'yggdrasil';
            switchIdentity(uuid, name, prov);
          }
        }
        continue;
      }

      // auth.login / auth.restore / auth.microsoftPoll
      const d = f.data as Record<string, any>;
      const session = d.session && typeof d.session === 'object' ? (d.session as Record<string, any>) : null;
      const uuid = normalizeUuid(session?.uuid ?? d.uuid);
      const name = typeof (session?.name ?? d.name) === 'string' ? String(session?.name ?? d.name).trim() : '';
      if (uuid) {
        const prov =
          method === 'auth.microsoftPoll'
            ? 'microsoft'
            : typeof (d.provider ?? session?.provider) === 'string' && (d.provider ?? session?.provider)
              ? String(d.provider ?? session?.provider)
              : 'yggdrasil';
        switchIdentity(uuid, name, prov);
      }
    }
  }

  function inspectUpstreamFrame(data: RawData, isBinary: boolean): void {
    // Only decode when we still need to verify MC-WebBridge protocol OR an auth.* response is in flight!
    if (bridgeVerified && pendingAuthReqs.size === 0) return;
    const buf = rawDataToBuffer(data);
    if (!isBinary) {
      const text = buf.toString('utf8');
      processUpstreamAuthFrames(collectFramesFromJson(text));
      return;
    }
    // Binary gzip frame from McSharedPortBridge (only gunzip if < 256 KB and needed for verify/auth)
    if (buf.byteLength > 262_144) {
      // Large binary gzip frame (e.g. world.snapshot): still check gzip magic 1f 8b to mark bridge likely valid
      if (!bridgeVerified && buf.byteLength >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
        bridgeVerified = true;
        if (bridgeVerifyTimer) {
          clearTimeout(bridgeVerifyTimer);
          bridgeVerifyTimer = null;
        }
      }
      return;
    }
    zlib.gunzip(buf, (err, inflated) => {
      if (err || !inflated) return;
      processUpstreamAuthFrames(collectFramesFromJson(inflated.toString('utf8')));
    });
  }

  activeSessions.set(connId, liveSession);
  const flushTimer = setInterval(flushAccounting, FLUSH_INTERVAL_MS);

  const startVerifyTimerOnce = () => {
    if (bridgeVerified || bridgeVerifyTimer) return;
    bridgeVerifyTimer = setTimeout(() => {
      if (!bridgeVerified) {
        cleanup('non_bridge_upstream', 4502, '目标未返回有效的 MC-WebBridge 协议帧');
      }
    }, BRIDGE_VERIFY_TIMEOUT_MS);
  };

  const forwardClientToUpstream = (data: RawData, isBinary: boolean) => {
    if (upstreamWs.readyState !== WebSocket.OPEN) return;
    const bytes = rawDataByteLength(data);
    pendingBytesIn += bytes;
    pendingFramesIn += 1;
    liveSession.totalBytesIn += bytes;
    liveSession.totalFramesIn += 1;
    startVerifyTimerOnce();
    inspectClientFrameForAuth(data, isBinary);
    try {
      upstreamWs.send(data, { binary: isBinary });
    } catch {}
  };

  let closed = false;
  function cleanup(reason: string, clientCloseCode?: number, clientCloseMsg?: string): void {
    if (closed) return;
    closed = true;
    clearInterval(flushTimer);
    if (bridgeVerifyTimer) {
      clearTimeout(bridgeVerifyTimer);
      bridgeVerifyTimer = null;
    }
    activeSessions.delete(connId);
    flushAccounting();
    stats.recordConnection({
      startedAt: connStartedAt,
      endedAt: Date.now(),
      clientIp,
      target: validated.key,
      upstreamProto: upstreamConn.proto,
      accountId,
      accountName,
      accountProvider,
      bytesIn: liveSession.totalBytesIn,
      bytesOut: liveSession.totalBytesOut,
      tcpBytesIn: liveSession.totalTcpBytesIn,
      tcpBytesOut: liveSession.totalTcpBytesOut,
      closeReason: reason,
    });
    releaseIp();
    if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
      try {
        if (clientCloseCode && clientCloseCode >= 1000 && clientCloseCode <= 4999) {
          clientWs.close(clientCloseCode, (clientCloseMsg || reason).slice(0, 120));
        } else {
          clientWs.close();
        }
      } catch {}
    }
    if (upstreamWs.readyState === WebSocket.OPEN || upstreamWs.readyState === WebSocket.CONNECTING) {
      try {
        upstreamWs.close();
      } catch {}
    }
  }

  clientWs.on('message', forwardClientToUpstream);
  clientWs.on('close', (code) => cleanup(`client_close_${code}`));
  clientWs.on('error', () => cleanup('client_error'));

  upstreamWs.on('message', (data: RawData, isBinary: boolean) => {
    if (clientWs.readyState !== WebSocket.OPEN) return;
    const bytes = rawDataByteLength(data);
    pendingBytesOut += bytes;
    pendingFramesOut += 1;
    liveSession.totalBytesOut += bytes;
    liveSession.totalFramesOut += 1;
    inspectUpstreamFrame(data, isBinary);
    try {
      clientWs.send(data, { binary: isBinary });
    } catch {}
  });
  upstreamWs.on('close', (code) => cleanup(`upstream_close_${code}`, code === 1000 ? 1000 : 1011, 'Upstream closed'));
  upstreamWs.on('error', () => cleanup('upstream_error', 1011, 'Upstream error'));

  // Replay any queued messages sent during upstream handshake
  for (const item of queuedClientMsgs) {
    forwardClientToUpstream(item.data, item.isBinary);
  }
}

function shutdown(): void {
  console.log('[relay] Shutting down, flushing stats...');
  for (const s of Array.from(activeSessions.values())) {
    s.close(1001, 'Relay restarting');
    s.flush();
  }
  server.close(() => {
    stats.close();
    process.exit(0);
  });
  setTimeout(() => {
    try {
      stats.close();
    } catch {}
    process.exit(0);
  }, 3000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, HOST, () => {
  console.log(`[relay] MC-WebServer WS relay listening on http://${HOST}:${PORT} (db=${DB_PATH})`);
});
