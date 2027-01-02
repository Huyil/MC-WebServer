import type { BridgeEventType, BridgeMethod, RpcFrame, ServerProbeResult } from '@wmp/protocol';
import { getOrCreateGuestIdentity } from './guest';
import { appPath } from './base-url';
import { localMockClient } from './local-mock';

export type ConnectionRoute = 'direct' | 'relay' | 'gateway' | 'mock';

export interface ConnectionStatusInfo {
  connected: boolean;
  state: 'connected' | 'connecting' | 'reconnecting' | 'offline';
  attempt: number;
  nextRetryMs: number | null;
  reason: string | null;
  route?: ConnectionRoute;
  relayBlocked?: boolean;
}

type EventHandler = (event: BridgeEventType, payload: any) => void;
type StatusHandler = (connected: boolean) => void;
type ConnectionStateHandler = (info: ConnectionStatusInfo) => void;
export type ClientLogLevel = 'error' | 'warn' | 'info';
type ClientLogHandler = (level: ClientLogLevel, source: string, message: string, detail?: string) => void;

function collectFrames(text: string): RpcFrame[] {
  try {
    const parsed = JSON.parse(text) as RpcFrame | { kind: 'batch'; frames: RpcFrame[] };
    if (parsed && (parsed as any).kind === 'batch' && Array.isArray((parsed as any).frames)) {
      return (parsed as any).frames as RpcFrame[];
    }
    return [parsed as RpcFrame];
  } catch {
    return [];
  }
}

function formatRpcDetail(method: string, params: Record<string, unknown>): string {
  let body: string;
  try {
    body = JSON.stringify(params);
  } catch {
    body = '[unserializable params]';
  }
  if (body.length > 1200) body = `${body.slice(0, 1200)}…`;
  return `method=${method} params=${body}`;
}

const SERVER_STORAGE_KEY = 'wmp_active_server';
export const DEFAULT_DIRECT_SERVER = 'mc.huyil.cn:7017';
const DEFAULT_RELAY_ORIGIN = 'https://mc.huyil.cn';
const DIRECT_CONNECT_TIMEOUT_MS = 3500;
const MAX_DIRECT_INFLIGHT = 4;
const BATCH_WINDOW_MS = 20;
const RPC_ERROR_LOG_WINDOW_MS = 10_000;

function isLoopbackHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

export function isLikelyPrivateTargetHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host === '::1' || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function getRelayHttpBase(): string | null {
  if (typeof window === 'undefined') return null;
  const envBase = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_RELAY_BASE;
  if (envBase && envBase.trim()) return envBase.trim().replace(/\/+$/, '');
  if (window.location.protocol === 'https:') {
    return `${window.location.origin}/relay`;
  }
  return `${DEFAULT_RELAY_ORIGIN}/relay`;
}

function getRelayWsUrl(targetKey: string, guestId: string): string | null {
  const httpBase = getRelayHttpBase();
  if (!httpBase) return null;
  const wsBase = httpBase.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
  const qs = new URLSearchParams({
    target: targetKey,
    guestId,
    compress: 'gzip',
  });
  return `${wsBase}/ws?${qs.toString()}`;
}

export function canRelayDirectTarget(target: DirectServerTarget | null): boolean {
  return Boolean(target && !isLikelyPrivateTargetHost(target.host) && getRelayHttpBase());
}

function isJsonResponse(resp: Response): boolean {
  return (resp.headers.get('content-type') || '').includes('application/json');
}

export interface DirectServerTarget {
  key: string;
  host: string;
  port: number;
  wsUrl: string;
  httpBase: string;
  healthUrl: string;
  useTls: boolean;
}

export interface TrafficSnapshot {
  startedAt: number;
  elapsedMs: number;
  sentFrames: number;
  sentBytes: number;
  sentRequests: number;
  recvFrames: number;
  recvBytes: number;
  recvEvents: number;
  recvResponses: number;
  /** Frames/bytes in the last 5 seconds, averaged per second */
  sentFramesPerSec: number;
  sentBytesPerSec: number;
  recvFramesPerSec: number;
  recvBytesPerSec: number;
  byMethod: Record<string, { count: number; bytes: number }>;
  byEvent: Record<string, { count: number; bytes: number }>;
}

const TRAFFIC_BUCKET_MS = 1000;
const TRAFFIC_WINDOW_BUCKETS = 5;

function textBytes(text: string): number {
  try {
    return new TextEncoder().encode(text).length;
  } catch {
    return text.length;
  }
}

interface TrafficBucket {
  sec: number;
  sentFrames: number;
  sentBytes: number;
  recvFrames: number;
  recvBytes: number;
}

export function parseDirectServerTarget(raw: string | null | undefined): DirectServerTarget | null {
  let s = (raw ?? '').trim();
  if (!s || s.toLowerCase() === 'mock') return null;

  let explicitTls: boolean | null = null;
  if (/^wss:\/\//i.test(s)) {
    explicitTls = true;
    s = s.slice(6);
  } else if (/^https:\/\//i.test(s)) {
    explicitTls = true;
    s = s.slice(8);
  } else if (/^ws:\/\//i.test(s)) {
    explicitTls = false;
    s = s.slice(5);
  } else if (/^http:\/\//i.test(s)) {
    explicitTls = false;
    s = s.slice(7);
  }

  const slashIdx = s.indexOf('/');
  if (slashIdx >= 0) s = s.slice(0, slashIdx);
  if (!s) return null;

  const isPageHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const useTls = explicitTls !== null ? explicitTls : isPageHttps;

  let host = s;
  let port = useTls ? 443 : 25565;
  const colonIdx = s.lastIndexOf(':');
  if (colonIdx > 0 && !s.includes(']')) {
    const parsedPort = Number(s.slice(colonIdx + 1));
    if (Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535) {
      host = s.slice(0, colonIdx);
      port = parsedPort;
    }
  }
  host = host.trim().toLowerCase();
  if (!host) return null;

  const key = `${host}:${port}`;
  const wsProto = useTls ? 'wss' : 'ws';
  const httpProto = useTls ? 'https' : 'http';
  return {
    key,
    host,
    port,
    wsUrl: `${wsProto}://${key}/ws`,
    httpBase: `${httpProto}://${key}`,
    healthUrl: `${httpProto}://${key}/health`,
    useTls,
  };
}

async function decodeGzipArrayBuffer(buf: ArrayBuffer): Promise<string> {
  if (typeof DecompressionStream === 'function') {
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([buf]).stream().pipeThrough(ds);
    return await new Response(stream).text();
  }
  throw new Error('Browser does not support DecompressionStream(gzip)');
}

interface OutboundReqItem {
  id: string;
  frame: Record<string, unknown>;
}

export class GatewayWsClient {
  private ws: WebSocket | null = null;
  private seq = 0;
  private pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer: number }>();
  private sendQueue: OutboundReqItem[] = [];
  private batchTimer: number | null = null;
  private inflightDirect = 0;
  private eventHandlers = new Set<EventHandler>();
  private statusHandlers = new Set<StatusHandler>();
  private connStateHandlers = new Set<ConnectionStateHandler>();
  private clientLogHandlers = new Set<ClientLogHandler>();
  private rpcErrorLogAt = new Map<string, number>();
  private connState: ConnectionStatusInfo = {
    connected: false,
    state: 'connecting',
    attempt: 0,
    nextRetryMs: null,
    reason: null,
  };
  private reconnectAttempt = 0;
  private lastRecvAt = Date.now();
  private heartbeatTimer: number | null = null;
  private openWaiters: Array<(ok: boolean) => void> = [];
  private trafficStartedAt = Date.now();
  private trafficSentFrames = 0;
  private trafficSentBytes = 0;
  private trafficSentRequests = 0;
  private trafficRecvFrames = 0;
  private trafficRecvBytes = 0;
  private trafficRecvEvents = 0;
  private trafficRecvResponses = 0;
  private trafficByMethod = new Map<string, { count: number; bytes: number }>();
  private trafficByEvent = new Map<string, { count: number; bytes: number }>();
  private trafficBuckets: TrafficBucket[] = [];
  private reconnectTimer: number | null = null;
  private connected = false;
  private activeServer = '';
  private directFailCount = 0;
  private lastDirectHint: string | null = null;
  private route: ConnectionRoute = 'direct';
  private relayTargets = new Set<string>();
  private tryingRelay = false;
  private directConnectTimer: number | null = null;
  private relayBlocked = false;

  constructor() {
    try {
      const saved = window.localStorage.getItem(SERVER_STORAGE_KEY);
      if (saved) this.activeServer = saved.trim();
    } catch {}
    if (!this.activeServer && typeof window !== 'undefined' && !isLoopbackHost()) {
      this.activeServer = DEFAULT_DIRECT_SERVER;
    }
    // Offline preview runs entirely in the browser; forward its simulated events to subscribers.
    localMockClient.onEvent((event, payload) => {
      for (const h of this.eventHandlers) {
        try {
          h(event, payload);
        } catch {}
      }
    });
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        if (!this.connected && !this.isLocalMockMode()) {
          if (this.reconnectTimer !== null) {
            window.clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
          }
          this.connect();
        }
      });
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && !this.connected && !this.isLocalMockMode()) {
          if (this.reconnectTimer !== null) {
            window.clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
          }
          this.connect();
        }
      });
    }
  }

  private emitConnState(next: ConnectionStatusInfo): void {
    this.connState = next;
    for (const h of this.connStateHandlers) {
      try {
        h(next);
      } catch {}
    }
  }

  private resolveOpenWaiters(ok: boolean): void {
    if (this.openWaiters.length === 0) return;
    const waiters = this.openWaiters.splice(0, this.openWaiters.length);
    for (const fn of waiters) fn(ok);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private startHeartbeat(activeWs: WebSocket): void {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      if (this.ws !== activeWs || activeWs.readyState !== WebSocket.OPEN) {
        this.stopHeartbeat();
        return;
      }
      if (typeof document !== 'undefined' && document.hidden) return;
      if (Date.now() - this.lastRecvAt <= 35_000) return;
      const probe = this.callInternal('server.handshake');
      const timeout = new Promise<never>((_, reject) =>
        window.setTimeout(() => reject(new Error('heartbeat timeout')), 8000),
      );
      void Promise.race([probe, timeout]).catch(() => {
        if (this.ws === activeWs) {
          try {
            activeWs.close();
          } catch {}
        }
      });
    }, 15_000);
  }

  getConnectionState(): ConnectionStatusInfo {
    return this.connState;
  }

  onConnectionState(handler: ConnectionStateHandler): () => void {
    this.connStateHandlers.add(handler);
    return () => this.connStateHandlers.delete(handler);
  }

  waitUntilOpen(timeoutMs = 3000): Promise<boolean> {
    if (this.isLocalMockMode()) return Promise.resolve(true);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return Promise.resolve(true);
    this.connect();
    return new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        resolve(ok);
      };
      const timer = window.setTimeout(() => finish(false), timeoutMs);
      this.openWaiters.push(finish);
    });
  }

  retryNow(): void {
    if (this.isLocalMockMode()) return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempt = 0;
    this.directFailCount = 0;
    if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
      const old = this.ws;
      this.ws = null;
      old.onclose = null;
      try {
        old.close();
      } catch {}
    }
    this.connect();
  }

  /** True when the selected server is the built-in offline preview (no gateway/WS needed). */
  isLocalMockMode(): boolean {
    return (this.activeServer ?? '').trim().toLowerCase() === 'mock';
  }

  private trafficBucket(): TrafficBucket {
    const sec = Math.floor(Date.now() / TRAFFIC_BUCKET_MS);
    let bucket = this.trafficBuckets[this.trafficBuckets.length - 1];
    if (!bucket || bucket.sec !== sec) {
      bucket = { sec, sentFrames: 0, sentBytes: 0, recvFrames: 0, recvBytes: 0 };
      this.trafficBuckets.push(bucket);
      if (this.trafficBuckets.length > TRAFFIC_WINDOW_BUCKETS * 2) {
        this.trafficBuckets.splice(0, this.trafficBuckets.length - TRAFFIC_WINDOW_BUCKETS * 2);
      }
    }
    return bucket;
  }

  private noteTrafficSent(frame: Record<string, unknown>, bytes: number): void {
    this.trafficSentFrames++;
    this.trafficSentBytes += bytes;
    const bucket = this.trafficBucket();
    bucket.sentFrames++;
    bucket.sentBytes += bytes;
    if (frame.kind === 'batch' && Array.isArray(frame.frames)) {
      for (const f of frame.frames as Array<Record<string, unknown>>) {
        this.trafficSentRequests++;
        const method = String(f.method ?? 'unknown');
        const perFrameBytes = textBytes(JSON.stringify(f));
        const entry = this.trafficByMethod.get(method) ?? { count: 0, bytes: 0 };
        entry.count++;
        entry.bytes += perFrameBytes;
        this.trafficByMethod.set(method, entry);
      }
    } else if (frame.kind === 'req') {
      this.trafficSentRequests++;
      const method = String(frame.method ?? 'unknown');
      const entry = this.trafficByMethod.get(method) ?? { count: 0, bytes: 0 };
      entry.count++;
      entry.bytes += bytes;
      this.trafficByMethod.set(method, entry);
    }
  }

  private noteTrafficRecv(bytes: number, frames: RpcFrame[]): void {
    this.trafficRecvFrames++;
    this.trafficRecvBytes += bytes;
    const bucket = this.trafficBucket();
    bucket.recvFrames++;
    bucket.recvBytes += bytes;
    for (const f of frames) {
      if (f.kind === 'event') {
        this.trafficRecvEvents++;
        const name = String(f.event ?? 'unknown');
        const entry = this.trafficByEvent.get(name) ?? { count: 0, bytes: 0 };
        entry.count++;
        entry.bytes += textBytes(JSON.stringify(f));
        this.trafficByEvent.set(name, entry);
      } else if (f.kind === 'res') {
        this.trafficRecvResponses++;
      }
    }
  }

  getTrafficStats(): TrafficSnapshot {
    const nowSec = Math.floor(Date.now() / TRAFFIC_BUCKET_MS);
    const recent = this.trafficBuckets.filter((b) => nowSec - b.sec < TRAFFIC_WINDOW_BUCKETS);
    let sFrames = 0, sBytes = 0, rFrames = 0, rBytes = 0;
    for (const b of recent) {
      sFrames += b.sentFrames;
      sBytes += b.sentBytes;
      rFrames += b.recvFrames;
      rBytes += b.recvBytes;
    }
    const byMethod: Record<string, { count: number; bytes: number }> = {};
    for (const [k, v] of this.trafficByMethod) byMethod[k] = { ...v };
    const byEvent: Record<string, { count: number; bytes: number }> = {};
    for (const [k, v] of this.trafficByEvent) byEvent[k] = { ...v };
    return {
      startedAt: this.trafficStartedAt,
      elapsedMs: Date.now() - this.trafficStartedAt,
      sentFrames: this.trafficSentFrames,
      sentBytes: this.trafficSentBytes,
      sentRequests: this.trafficSentRequests,
      recvFrames: this.trafficRecvFrames,
      recvBytes: this.trafficRecvBytes,
      recvEvents: this.trafficRecvEvents,
      recvResponses: this.trafficRecvResponses,
      sentFramesPerSec: sFrames / TRAFFIC_WINDOW_BUCKETS,
      sentBytesPerSec: sBytes / TRAFFIC_WINDOW_BUCKETS,
      recvFramesPerSec: rFrames / TRAFFIC_WINDOW_BUCKETS,
      recvBytesPerSec: rBytes / TRAFFIC_WINDOW_BUCKETS,
      byMethod,
      byEvent,
    };
  }

  resetTrafficStats(): void {
    this.trafficStartedAt = Date.now();
    this.trafficSentFrames = 0;
    this.trafficSentBytes = 0;
    this.trafficSentRequests = 0;
    this.trafficRecvFrames = 0;
    this.trafficRecvBytes = 0;
    this.trafficRecvEvents = 0;
    this.trafficRecvResponses = 0;
    this.trafficByMethod.clear();
    this.trafficByEvent.clear();
    this.trafficBuckets = [];
  }

  getServer(): string {
    return this.activeServer;
  }

  setServer(address: string | null): void {
    const next = (address ?? '').trim();
    const prev = this.activeServer;
    this.activeServer = next;
    this.directFailCount = 0;
    this.lastDirectHint = null;
    this.tryingRelay = false;
    this.relayBlocked = false;
    if (next !== prev) {
      const parsedNext = parseDirectServerTarget(next);
      if (parsedNext) this.relayTargets.delete(parsedNext.key);
    }
    try {
      if (next) window.localStorage.setItem(SERVER_STORAGE_KEY, next);
      else window.localStorage.removeItem(SERVER_STORAGE_KEY);
    } catch {}
  }

  getConnectionRoute(): ConnectionRoute {
    return this.route;
  }

  isDirectMode(): boolean {
    return parseDirectServerTarget(this.activeServer) !== null;
  }

  getDirectHttpBase(): string | null {
    return parseDirectServerTarget(this.activeServer)?.httpBase ?? null;
  }

  getLastDirectHint(): string | null {
    return this.lastDirectHint;
  }

  async probeDirectServer(address: string): Promise<ServerProbeResult> {
    const target = parseDirectServerTarget(address);
    if (!target) {
      return {
        ok: true,
        address: 'mock',
        latencyMs: 0,
        packId: 'webmodpacks',
        modVersion: 'mock',
        sharedPort: true,
        authMode: 'mock',
      };
    }

    const start = Date.now();
    try {
      const resp = await fetch(target.healthUrl, { signal: AbortSignal.timeout(2500) });
      const latencyMs = Date.now() - start;
      if (!resp.ok) {
        return { ok: false, address: target.key, latencyMs, error: `HTTP ${resp.status}` };
      }
      if (!isJsonResponse(resp)) {
        return { ok: false, address: target.key, latencyMs, error: '目标返回非 JSON 响应' };
      }
      const json = (await resp.json()) as Record<string, any>;
      return {
        ok: Boolean(json?.ok),
        address: target.key,
        latencyMs,
        packId: typeof json?.packId === 'string' ? json.packId : undefined,
        modVersion: typeof json?.modVersion === 'string' ? json.modVersion : undefined,
        sharedPort: Boolean(json?.sharedPort),
        authMode: typeof json?.authMode === 'string' ? json.authMode : undefined,
        viaRelay: false,
      };
    } catch (err) {
      // Direct probe failed (e.g. self-signed certificate): automatically try cloud relay probe for public targets.
      const relayHttp = canRelayDirectTarget(target) ? getRelayHttpBase() : null;
      if (relayHttp) {
        try {
          const resp = await fetch(`${relayHttp}/probe`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ target: target.key }),
            signal: AbortSignal.timeout(5000),
          });
          if (isJsonResponse(resp)) {
            const json = (await resp.json()) as ServerProbeResult;
            if (json && typeof json.ok === 'boolean') {
              return { ...json, viaRelay: true };
            }
          }
        } catch {}
      }
      const isPageHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
      try {
        const resp = await fetch(appPath('api/servers/probe'), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ address: address.trim() }),
          signal: AbortSignal.timeout(4000),
        });
        if (resp.ok && isJsonResponse(resp)) {
          return (await resp.json()) as ServerProbeResult;
        }
      } catch {}
      const msg = isPageHttps && target.useTls
        ? '直连与中转均失败（请确认目标服务器在线且端口可访问）'
        : (err instanceof Error ? err.message : '连接超时或被拒绝');
      return { ok: false, address: target.key, latencyMs: Date.now() - start, error: msg };
    }
  }

  private clearDirectConnectTimer(): void {
    if (this.directConnectTimer !== null) {
      window.clearTimeout(this.directConnectTimer);
      this.directConnectTimer = null;
    }
  }

  reconnect(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.batchTimer !== null) {
      window.clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    this.clearDirectConnectTimer();
    this.stopHeartbeat();
    this.sendQueue = [];
    this.inflightDirect = 0;
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      old.onclose = null;
      old.close();
    }
    for (const [, p] of this.pending) {
      window.clearTimeout(p.timer);
      p.reject(new Error('Switching server'));
    }
    this.pending.clear();
    this.connected = false;
    this.reconnectAttempt = 0;
    this.directFailCount = 0;
    this.lastDirectHint = null;
    this.tryingRelay = false;
    this.relayBlocked = false;
    const direct = parseDirectServerTarget(this.activeServer);
    if (direct) this.relayTargets.delete(direct.key);
    // Drop any previous offline preview world/interval; if the new target is mock it is recreated lazily.
    localMockClient.reset();
    for (const h of this.statusHandlers) h(false);
    this.emitConnState({
      connected: false,
      state: 'connecting',
      attempt: 0,
      nextRetryMs: null,
      reason: null,
      route: direct ? 'direct' : 'gateway',
      relayBlocked: false,
    });
    this.connect();
  }

  connect(): void {
    if (this.isLocalMockMode()) {
      // Offline preview is handled in-process: never open a WebSocket to the static host (it would
      // receive index.html / fail and loop "Switching server").
      this.connected = true;
      this.route = 'mock';
      this.reconnectAttempt = 0;
      this.directFailCount = 0;
      this.lastDirectHint = null;
      for (const h of this.statusHandlers) h(true);
      this.emitConnState({
        connected: true,
        state: 'connected',
        attempt: 0,
        nextRetryMs: null,
        reason: null,
        route: 'mock',
        relayBlocked: false,
      });
      this.resolveOpenWaiters(true);
      return;
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    const { guestId } = getOrCreateGuestIdentity();
    const direct = parseDirectServerTarget(this.activeServer);
    const canRelay = !this.relayBlocked && canRelayDirectTarget(direct);
    const useRelayNow = Boolean(direct && canRelay && (this.relayTargets.has(direct.key) || this.tryingRelay));
    const currentRoute: ConnectionRoute = direct ? (useRelayNow ? 'relay' : 'direct') : 'gateway';
    this.route = currentRoute;

    this.emitConnState({
      connected: false,
      state: this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting',
      attempt: this.reconnectAttempt,
      nextRetryMs: null,
      reason: this.lastDirectHint,
      route: currentRoute,
      relayBlocked: this.relayBlocked,
    });

    let url: string;
    if (direct) {
      if (useRelayNow) {
        url = getRelayWsUrl(direct.key, guestId) ?? `${direct.wsUrl}?guestId=${encodeURIComponent(guestId)}&compress=gzip`;
      } else {
        url = `${direct.wsUrl}?guestId=${encodeURIComponent(guestId)}&compress=gzip`;
      }
    } else {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const qs = new URLSearchParams({ guestId });
      if (this.activeServer) qs.set('server', this.activeServer);
      const wsBase = appPath('ws').replace(/\/$/, '');
      url = `${proto}//${window.location.host}${wsBase}?${qs.toString()}`;
    }

    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
    } catch (err) {
      if (direct && !useRelayNow && canRelay) {
        this.tryingRelay = true;
        this.lastDirectHint = '直连未成功，正在切换云端中转连接…';
        this.emitConnState({
          connected: false,
          state: 'connecting',
          attempt: this.reconnectAttempt,
          nextRetryMs: 150,
          reason: this.lastDirectHint,
          route: 'relay',
          relayBlocked: false,
        });
        this.scheduleReconnect(150);
        return;
      }
      this.reconnectAttempt++;
      this.lastDirectHint = err instanceof Error ? err.message : 'WebSocket 创建失败';
      const delay = this.reconnectAttempt <= 2 ? 2000 : this.reconnectAttempt <= 5 ? 3000 : 5000;
      this.emitConnState({
        connected: false,
        state: 'reconnecting',
        attempt: this.reconnectAttempt,
        nextRetryMs: delay,
        reason: this.lastDirectHint,
        route: currentRoute,
        relayBlocked: this.relayBlocked,
      });
      this.scheduleReconnect(delay);
      return;
    }
    this.ws = ws;

    // Direct-first fast fallback guard: if a direct attempt stalls (e.g. blocked port or slow TLS drop)
    // and relay fallback is eligible, cut over to cloud relay quickly instead of hanging for 30s.
    this.clearDirectConnectTimer();
    if (direct && !useRelayNow && canRelay) {
      this.directConnectTimer = window.setTimeout(() => {
        this.directConnectTimer = null;
        if (this.ws === ws && ws.readyState === WebSocket.CONNECTING) {
          try {
            ws.close();
          } catch {}
        }
      }, DIRECT_CONNECT_TIMEOUT_MS);
    }

    ws.onopen = () => {
      this.clearDirectConnectTimer();
      this.connected = true;
      this.reconnectAttempt = 0;
      this.directFailCount = 0;
      this.lastDirectHint = null;
      this.route = currentRoute;
      if (direct && useRelayNow) {
        this.relayTargets.add(direct.key);
        this.tryingRelay = false;
      } else if (direct) {
        this.relayTargets.delete(direct.key);
        this.tryingRelay = false;
      }
      this.lastRecvAt = Date.now();
      this.startHeartbeat(ws);
      for (const h of this.statusHandlers) h(true);
      this.emitConnState({
        connected: true,
        state: 'connected',
        attempt: 0,
        nextRetryMs: null,
        reason: null,
        route: currentRoute,
        relayBlocked: false,
      });
      this.resolveOpenWaiters(true);
    };

    ws.onmessage = (ev) => {
      this.lastRecvAt = Date.now();
      const processText = (text: string) => {
        try {
          const parsed = JSON.parse(text) as RpcFrame | { kind: 'batch'; frames: RpcFrame[] };
          if (parsed && parsed.kind === 'batch' && Array.isArray((parsed as any).frames)) {
            for (const f of (parsed as any).frames as RpcFrame[]) {
              this.handleFrame(f);
            }
          } else {
            this.handleFrame(parsed as RpcFrame);
          }
        } catch {
          // Ignore malformed frame
        }
      };

      if (ev.data instanceof ArrayBuffer) {
        void decodeGzipArrayBuffer(ev.data)
          .then((text) => {
            this.noteTrafficRecv(ev.data.byteLength, collectFrames(text));
            processText(text);
          })
          .catch(() => {});
      } else {
        const text = String(ev.data);
        this.noteTrafficRecv(textBytes(text), collectFrames(text));
        processText(text);
      }
    };

    ws.onclose = (ev) => {
      this.clearDirectConnectTimer();
      const wasConnected = this.connected;
      this.stopHeartbeat();
      this.ws = null;
      this.connected = false;
      if (this.batchTimer !== null) {
        window.clearTimeout(this.batchTimer);
        this.batchTimer = null;
      }
      this.sendQueue = [];
      this.inflightDirect = 0;
      for (const h of this.statusHandlers) h(false);
      for (const [, p] of this.pending) {
        window.clearTimeout(p.timer);
        p.reject(new Error('WebSocket disconnected'));
      }
      this.pending.clear();

      // Immediate direct -> relay fallback on first direct failure (e.g. browser rejected self-signed TLS cert)
      if (direct && !wasConnected && !useRelayNow && canRelay) {
        this.directFailCount++;
        this.tryingRelay = true;
        this.lastDirectHint = `直连 ${direct.key} 未成功，正在自动切换云端中转…`;
        this.emitConnState({
          connected: false,
          state: 'connecting',
          attempt: this.reconnectAttempt,
          nextRetryMs: 150,
          reason: this.lastDirectHint,
          route: 'relay',
          relayBlocked: false,
        });
        this.scheduleReconnect(150);
        return;
      }

      if (direct && useRelayNow && !wasConnected) {
        if (ev.code === 4403) {
          this.relayBlocked = true;
          this.tryingRelay = false;
          this.relayTargets.delete(direct.key);
          this.lastDirectHint = ev.reason || '目标为内网或受限地址，无法通过公网中转';
        } else if (ev.code === 4526) {
          this.lastDirectHint = ev.reason || '目标服务器证书指纹变更，中转已拦截';
        } else if (ev.code === 4502) {
          this.lastDirectHint = ev.reason || `目标服务器 ${direct.key} 离线或无法连接`;
          // If this target hasn't previously succeeded via relay, alternate direct/relay on retries
          if (!this.relayTargets.has(direct.key)) {
            this.tryingRelay = false;
          }
        } else {
          this.lastDirectHint = ev.reason || `中转连接失败 (${ev.code || 'network'})`;
          if (!this.relayTargets.has(direct.key)) {
            this.tryingRelay = false;
          }
        }
      } else if (direct && !wasConnected) {
        this.directFailCount++;
        if (this.directFailCount >= 2 && direct.useTls) {
          this.lastDirectHint = `无法建立直连 WSS (${direct.key})：请在目标服务器确认证书或开启有效 TLS 证书。`;
        }
      }

      this.reconnectAttempt++;
      const delay = this.reconnectAttempt <= 2 ? 2000 : this.reconnectAttempt <= 5 ? 3000 : 5000;
      const reason = this.lastDirectHint ?? (wasConnected ? '与服务器连接已断开' : '服务器离线或无法连接');
      this.emitConnState({
        connected: false,
        state: 'reconnecting',
        attempt: this.reconnectAttempt,
        nextRetryMs: delay,
        reason,
        route: currentRoute,
        relayBlocked: this.relayBlocked,
      });
      this.scheduleReconnect(delay);
    };
  }

  private handleFrame(frame: RpcFrame): void {
    if (frame.kind === 'res') {
      const p = this.pending.get(frame.id);
      if (!p) return;
      this.pending.delete(frame.id);
      window.clearTimeout(p.timer);
      if (this.isDirectMode()) {
        this.inflightDirect = Math.max(0, this.inflightDirect - 1);
        this.scheduleBatchFlush();
      }
      if (frame.ok) p.resolve(frame.data);
      else p.reject(new Error(frame.error?.message || 'RPC error'));
    } else if (frame.kind === 'event') {
      for (const h of this.eventHandlers) h(frame.event, frame.payload);
    }
  }

  private scheduleBatchFlush(): void {
    if (this.batchTimer !== null || this.sendQueue.length === 0) return;
    if (this.inflightDirect >= MAX_DIRECT_INFLIGHT) return;
    this.batchTimer = window.setTimeout(() => {
      this.batchTimer = null;
      this.flushDirectQueue();
    }, BATCH_WINDOW_MS);
  }

  private flushDirectQueue(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const avail = MAX_DIRECT_INFLIGHT - this.inflightDirect;
    if (avail <= 0 || this.sendQueue.length === 0) return;
    const takeCount = Math.min(avail, this.sendQueue.length);
    const items = this.sendQueue.splice(0, takeCount);
    this.inflightDirect += items.length;
    if (items.length === 1) {
      const text = JSON.stringify(items[0].frame);
      this.ws.send(text);
      this.noteTrafficSent(items[0].frame, textBytes(text));
    } else {
      const batchFrame = { kind: 'batch', frames: items.map((i) => i.frame) };
      const text = JSON.stringify(batchFrame);
      this.ws.send(text);
      this.noteTrafficSent(batchFrame, textBytes(text));
    }
    if (this.sendQueue.length > 0 && this.inflightDirect < MAX_DIRECT_INFLIGHT) {
      this.scheduleBatchFlush();
    }
  }

  private scheduleReconnect(delayOverride?: number): void {
    if (this.reconnectTimer !== null) return;
    const delay = delayOverride ?? (this.directFailCount >= 3 ? 5000 : 2500);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  onEvent(handler: EventHandler): () => void {
    this.eventHandlers.add(handler);
    return () => this.eventHandlers.delete(handler);
  }

  onStatus(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  onClientLog(handler: ClientLogHandler): () => void {
    this.clientLogHandlers.add(handler);
    return () => this.clientLogHandlers.delete(handler);
  }

  private emitClientLog(level: ClientLogLevel, source: string, message: string, detail?: string): void {
    for (const handler of this.clientLogHandlers) {
      try {
        handler(level, source, message, detail);
      } catch {}
    }
  }

  async call<T = any>(method: BridgeMethod, params: Record<string, unknown> = {}): Promise<T> {
    try {
      return await this.callInternal<T>(method, params);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const now = Date.now();
      const logKey = `${method}\u0000${message}`;
      const lastLoggedAt = this.rpcErrorLogAt.get(logKey);
      if (lastLoggedAt === undefined || now - lastLoggedAt >= RPC_ERROR_LOG_WINDOW_MS) {
        this.rpcErrorLogAt.set(logKey, now);
        if (this.rpcErrorLogAt.size > 200) {
          for (const [key, ts] of this.rpcErrorLogAt) {
            if (now - ts >= RPC_ERROR_LOG_WINDOW_MS) this.rpcErrorLogAt.delete(key);
          }
        }
        console.error(`[wmp] RPC ${method} failed`, { method, params, error: err });
        this.emitClientLog('error', `rpc:${method}`, message, formatRpcDetail(method, params));
      }
      if (err && typeof err === 'object') {
        try {
          (err as { __wmpClientLogged?: boolean }).__wmpClientLogged = true;
        } catch {}
      }
      throw err;
    }
  }

  private async callInternal<T = any>(method: BridgeMethod, params: Record<string, unknown> = {}): Promise<T> {
    if (this.isLocalMockMode()) {
      return (await localMockClient.call(method, params)) as T;
    }
    const { guestId } = getOrCreateGuestIdentity();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const id = `c-${++this.seq}`;
      const timeoutMs = method === 'recipes.catalog' ? 25000 : 12000;
      const frame = { kind: 'req', id, sessionId: guestId, method, params };
      return new Promise<T>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          this.pending.delete(id);
          this.sendQueue = this.sendQueue.filter((q) => q.id !== id);
          if (this.isDirectMode()) {
            this.inflightDirect = Math.max(0, this.inflightDirect - 1);
            this.scheduleBatchFlush();
          }
          reject(new Error(`RPC timeout: ${method}`));
        }, timeoutMs);
        this.pending.set(id, { resolve, reject, timer });
        if (this.isDirectMode()) {
          this.sendQueue.push({ id, frame });
          if (this.sendQueue.length >= MAX_DIRECT_INFLIGHT) {
            if (this.batchTimer !== null) {
              window.clearTimeout(this.batchTimer);
              this.batchTimer = null;
            }
            this.flushDirectQueue();
          } else {
            this.scheduleBatchFlush();
          }
        } else {
          const text = JSON.stringify(frame);
          this.ws!.send(text);
          this.noteTrafficSent(frame, textBytes(text));
        }
      });
    }

    // HTTP fallback while WS is connecting
    const direct = parseDirectServerTarget(this.activeServer);
    const rpcUrl = direct ? `${direct.httpBase}/rpc` : appPath('api/rpc');
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-wmp-guest-id': guestId,
    };
    if (!direct && this.activeServer) headers['x-wmp-server'] = this.activeServer;
    const res = await fetch(rpcUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ sessionId: guestId, method, params }),
    });
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      throw new Error(
        direct
          ? `直连服务器 HTTP RPC 不可用 (${res.status})，请确认目标 MC 桥接端已开启且支持 CORS/TLS`
          : '当前为纯静态站点，没有离线 Mock 后端；请填写并直连支持 WebSocket 的 MC 服务器',
      );
    }
    const json = await res.json();
    if (!json.ok) throw new Error(json.error || `RPC failed: ${method}`);
    return json.data as T;
  }
}

export const gatewayClient = new GatewayWsClient();

if (typeof window !== 'undefined') {
  (window as unknown as { __wmpTraffic?: unknown }).__wmpTraffic = {
    stats: () => gatewayClient.getTrafficStats(),
    reset: () => gatewayClient.resetTrafficStats(),
    table: () => {
      const snap = gatewayClient.getTrafficStats();
      console.table(snap.byEvent);
      console.table(snap.byMethod);
      return snap;
    },
  };
}
