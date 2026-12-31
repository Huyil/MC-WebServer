import dns from 'node:dns/promises';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import type { BridgeEventType, BridgeMethod, PresetServerConfig, ServerProbeResult } from '@wmp/protocol';
import type { GatewayConfig, PresetServerEnvEntry } from './env.ts';
import type { BridgeManager } from './bridge-manager.ts';
import { LiveBridgeClient } from './live-bridge.ts';

export interface NormalizedServerAddress {
  key: string;
  host: string;
  port: number;
  wsUrl: string;
  healthUrl: string;
}

export interface ValidatedServerTarget {
  isMock: boolean;
  key: string;
  normalized?: NormalizedServerAddress;
  token?: string;
  isPreset?: boolean;
}

const HOST_PATTERN = /^[a-zA-Z0-9.-]+$/;

export function normalizeServerAddress(raw: string): NormalizedServerAddress {
  let s = raw.trim();
  if (!s) throw new Error('服务器地址不能为空');

  let useTls = false;
  if (/^wss:\/\//i.test(s)) {
    useTls = true;
    s = s.slice(6);
  } else if (/^https:\/\//i.test(s)) {
    useTls = true;
    s = s.slice(8);
  } else if (/^ws:\/\//i.test(s)) {
    s = s.slice(5);
  } else if (/^http:\/\//i.test(s)) {
    s = s.slice(7);
  }

  // Strip path suffix (e.g. /ws or /health)
  const slashIdx = s.indexOf('/');
  if (slashIdx >= 0) s = s.slice(0, slashIdx);
  if (!s) throw new Error('服务器地址格式无效');

  let host = s;
  let port = useTls ? 443 : 25565;

  const colonIdx = s.lastIndexOf(':');
  if (colonIdx > 0 && !s.includes(']')) {
    const portStr = s.slice(colonIdx + 1);
    host = s.slice(0, colonIdx);
    const parsedPort = Number(portStr);
    if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
      throw new Error(`端口无效（须在 1024-65535 之间）: ${portStr}`);
    }
    port = parsedPort;
  }

  host = host.trim().toLowerCase();
  if (!host || host.length > 253 || !HOST_PATTERN.test(host) || host.startsWith('.') || host.endsWith('.')) {
    throw new Error(`主机名格式无效: ${host}`);
  }

  const wsProto = useTls ? 'wss' : 'ws';
  const httpProto = useTls ? 'https' : 'http';
  const key = `${host}:${port}`;
  return {
    key,
    host,
    port,
    wsUrl: `${wsProto}://${key}/ws`,
    healthUrl: `${httpProto}://${key}/health`,
  };
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a >= 224) return true; // multicast & reserved
  return false;
}

export function isPrivateOrReservedIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase();
  if (!ip) return true;
  const ver = net.isIP(ip);
  if (ver === 4) {
    return isPrivateIpv4(ip);
  }
  if (ver === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice(7);
      if (net.isIP(mapped) === 4) return isPrivateIpv4(mapped);
    }
    const firstHextet = parseInt(ip.split(':')[0] || '0', 16);
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    return false;
  }
  return true;
}

export async function validateServerTarget(
  raw: string,
  presets: PresetServerEnvEntry[],
  allowPrivateServers: boolean,
): Promise<ValidatedServerTarget> {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'mock') {
    return { isMock: true, key: 'mock' };
  }
  const normalized = normalizeServerAddress(trimmed);

  // Preset servers are explicitly allowlisted by operator config (exempt from private IP block)
  for (const p of presets) {
    try {
      const pn = normalizeServerAddress(p.address);
      if (pn.key === normalized.key) {
        return {
          isMock: false,
          key: normalized.key,
          normalized,
          token: p.token,
          isPreset: true,
        };
      }
    } catch {
      // Ignore malformed preset
    }
  }

  if (!allowPrivateServers) {
    if (normalized.host === 'localhost' || normalized.host.endsWith('.local')) {
      throw new Error('禁止连接内网或保留 IP 地址（SSRF 防护）');
    }
    if (net.isIP(normalized.host) !== 0) {
      if (isPrivateOrReservedIp(normalized.host)) {
        throw new Error('禁止连接内网或保留 IP 地址（SSRF 防护）');
      }
    } else {
      let addrs: Array<{ address: string }>;
      try {
        addrs = await dns.lookup(normalized.host, { all: true });
      } catch {
        throw new Error(`无法解析域名: ${normalized.host}`);
      }
      if (!addrs.length) {
        throw new Error(`域名无解析记录: ${normalized.host}`);
      }
      for (const a of addrs) {
        if (isPrivateOrReservedIp(a.address)) {
          throw new Error('禁止连接内网或保留 IP 地址（SSRF 防护）');
        }
      }
    }
  }

  return {
    isMock: false,
    key: normalized.key,
    normalized,
    isPreset: false,
  };
}

interface PooledUpstream {
  key: string;
  normalized: NormalizedServerAddress;
  client: LiveBridgeClient;
  subscribers: number;
  lastUsedMs: number;
  readyWaiters: Array<{ resolve: () => void; reject: (err: Error) => void }>;
}

const MAX_POOLED_UPSTREAMS = 24;
const IDLE_CLEANUP_MS = 5 * 60 * 1000;

export class ServerPool {
  readonly defaultServerKey: string;
  private readonly upstreams = new Map<string, PooledUpstream>();
  private readonly cleanupTimer: ReturnType<typeof setInterval>;
  private zhLang: Record<string, string> | null = null;

  constructor(
    private readonly config: GatewayConfig,
    private readonly primaryBridge: BridgeManager,
    private readonly onServerEvent: (serverKey: string, event: BridgeEventType, payload: unknown, targetSessionId?: string) => void,
  ) {
    let defKey = 'mock';
    if (config.bridgeMode !== 'mock' && config.presetServers.length > 0) {
      try {
        defKey = normalizeServerAddress(config.presetServers[0].address).key;
      } catch {
        try {
          defKey = normalizeServerAddress(config.bridgeWsUrl).key;
        } catch {
          defKey = 'mock';
        }
      }
    }
    this.defaultServerKey = defKey;

    this.cleanupTimer = setInterval(() => this.pruneIdle(), 60_000);
    if (typeof this.cleanupTimer.unref === 'function') this.cleanupTimer.unref();
  }

  private getZhLang(): Record<string, string> {
    if (this.zhLang) return this.zhLang;
    const langFile = path.join(this.config.dataDir, 'packs', this.config.packId, 'index', 'lang-v2.json');
    try {
      if (fs.existsSync(langFile)) {
        const parsed = JSON.parse(fs.readFileSync(langFile, 'utf8'));
        this.zhLang = (parsed?.zh_cn ?? {}) as Record<string, string>;
        return this.zhLang;
      }
    } catch {}
    this.zhLang = {};
    return this.zhLang;
  }

  private enrichInspectZh(res: any): any {
    if (!res || typeof res !== 'object' || res.nameZh) return res;
    const id = String(res.state?.id ?? '');
    const [ns, name] = id.split(':');
    if (!ns || !name) return res;
    const zh = this.getZhLang();
    const hit = zh[`block.${ns}.${name}`] || zh[`item.${ns}.${name}`];
    return hit ? { ...res, nameZh: hit } : res;
  }

  getPresetsWithStatus(): PresetServerConfig[] {
    return this.config.presetServers.map((p) => {
      let addrKey = p.address;
      try {
        addrKey = normalizeServerAddress(p.address).key;
      } catch {}
      const isDefault = addrKey === this.defaultServerKey;
      const connected = isDefault
        ? this.primaryBridge.activeMode === 'live'
        : Boolean(this.upstreams.get(addrKey)?.client.connected);
      return {
        id: p.id,
        name: p.name,
        address: addrKey,
        packId: p.packId,
        description: p.description,
        connected,
        isDefault,
      };
    });
  }

  async resolveKey(raw: string | null | undefined): Promise<ValidatedServerTarget> {
    if (!raw || !raw.trim()) {
      if (this.defaultServerKey === 'mock') {
        return { isMock: true, key: 'mock' };
      }
      const norm = normalizeServerAddress(this.defaultServerKey);
      return { isMock: false, key: norm.key, normalized: norm, isPreset: true, token: this.config.bridgeToken };
    }
    const target = await validateServerTarget(raw, this.config.presetServers, this.config.allowPrivateServers);
    return target;
  }

  async probe(rawAddress: string): Promise<ServerProbeResult> {
    let target: ValidatedServerTarget;
    try {
      target = await validateServerTarget(rawAddress, this.config.presetServers, this.config.allowPrivateServers);
    } catch (err) {
      return {
        ok: false,
        address: rawAddress,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    if (target.isMock || !target.normalized) {
      return {
        ok: true,
        address: 'mock',
        latencyMs: 0,
        packId: this.config.packId,
        modVersion: 'mock',
        sharedPort: true,
        authMode: 'mock',
      };
    }

    const start = Date.now();
    try {
      const resp = await fetch(target.normalized.healthUrl, { signal: AbortSignal.timeout(3500) });
      const latencyMs = Date.now() - start;
      if (!resp.ok) {
        return {
          ok: false,
          address: target.key,
          latencyMs,
          error: `HTTP ${resp.status}`,
        };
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
      };
    } catch (err) {
      return {
        ok: false,
        address: target.key,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : '连接超时或被拒绝',
      };
    }
  }

  private getOrCreateUpstream(target: ValidatedServerTarget): PooledUpstream {
    if (!target.normalized) throw new Error('Invalid server target');
    const existing = this.upstreams.get(target.key);
    if (existing) {
      existing.lastUsedMs = Date.now();
      return existing;
    }

    if (this.upstreams.size >= MAX_POOLED_UPSTREAMS) {
      // Evict oldest idle upstream
      let oldest: PooledUpstream | null = null;
      for (const u of this.upstreams.values()) {
        if (u.subscribers <= 0 && (!oldest || u.lastUsedMs < oldest.lastUsedMs)) {
          oldest = u;
        }
      }
      if (oldest) {
        oldest.client.stop();
        this.upstreams.delete(oldest.key);
      } else {
        throw new Error('后端服务器连接数已达上限');
      }
    }

    const entry: PooledUpstream = {
      key: target.key,
      normalized: target.normalized,
      subscribers: 0,
      lastUsedMs: Date.now(),
      readyWaiters: [],
      client: null as unknown as LiveBridgeClient,
    };
    entry.client = new LiveBridgeClient(
      target.normalized.wsUrl,
      target.token ?? '',
      (ev, payload, targetSessionId) => {
        this.onServerEvent(entry.key, ev, payload, targetSessionId);
      },
      (connected, err) => {
        if (connected) {
          const waiters = entry.readyWaiters.splice(0);
          for (const w of waiters) w.resolve();
        } else if (err && entry.readyWaiters.length > 0) {
          const waiters = entry.readyWaiters.splice(0);
          for (const w of waiters) w.reject(new Error(`连接后端服务器失败 (${entry.key}): ${err}`));
        }
      },
    );
    this.upstreams.set(target.key, entry);
    entry.client.start();
    return entry;
  }

  private waitForConnected(entry: PooledUpstream, timeoutMs = 4500): Promise<void> {
    if (entry.client.connected) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = entry.readyWaiters.indexOf(waiter);
        if (idx >= 0) entry.readyWaiters.splice(idx, 1);
        reject(new Error(`连接后端服务器超时 (${entry.key})`));
      }, timeoutMs);
      const waiter = {
        resolve: () => { clearTimeout(timer); resolve(); },
        reject: (err: Error) => { clearTimeout(timer); reject(err); },
      };
      entry.readyWaiters.push(waiter);
    });
  }

  subscribe(serverKey: string): void {
    const u = this.upstreams.get(serverKey);
    if (u) {
      u.subscribers++;
      u.lastUsedMs = Date.now();
    }
  }

  unsubscribe(serverKey: string): void {
    const u = this.upstreams.get(serverKey);
    if (u) {
      u.subscribers = Math.max(0, u.subscribers - 1);
      u.lastUsedMs = Date.now();
    }
  }

  async call<T = unknown>(
    target: ValidatedServerTarget | string,
    method: BridgeMethod,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<T> {
    const resolved = typeof target === 'string' ? await this.resolveKey(target) : target;
    if (resolved.isMock) {
      return (await this.primaryBridge.callMock<T>(method, params)) as T;
    }
    if (resolved.key === this.defaultServerKey) {
      return await this.primaryBridge.call<T>(method, params, sessionId);
    }

    const entry = this.getOrCreateUpstream(resolved);
    entry.lastUsedMs = Date.now();
    if (!entry.client.connected) {
      await this.waitForConnected(entry);
    }
    const timeoutMs = method === 'recipes.catalog' ? 25_000 : 12_000;
    const res = await entry.client.call<any>(method, params, timeoutMs, sessionId);
    if (method === 'server.handshake' && res && typeof res === 'object') {
      return {
        ...res,
        assetPackAvailable: this.primaryBridge.hasAssetPack(),
        bridgeConnected: true,
        bridgeUrl: entry.normalized.wsUrl,
      } as T;
    }
    if (method === 'world.inspect') {
      return this.enrichInspectZh(res) as T;
    }
    return res as T;
  }

  private pruneIdle(): void {
    const cutoff = Date.now() - IDLE_CLEANUP_MS;
    for (const [key, entry] of this.upstreams) {
      if (entry.subscribers <= 0 && entry.lastUsedMs < cutoff) {
        entry.client.stop();
        this.upstreams.delete(key);
      }
    }
  }

  stop(): void {
    clearInterval(this.cleanupTimer);
    for (const entry of this.upstreams.values()) {
      entry.client.stop();
    }
    this.upstreams.clear();
  }
}
