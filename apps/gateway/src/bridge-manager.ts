import fs from 'node:fs';
import path from 'node:path';
import type { BridgeEventType, BridgeMethod, BridgeRuntimeMode, ServerHandshake } from '@wmp/protocol';
import type { GatewayConfig } from './env.ts';
import { LiveBridgeClient } from './live-bridge.ts';
import { PreviewMockBridge } from './mock-bridge.ts';

export class BridgeManager {
  private readonly mock: PreviewMockBridge;
  private live: LiveBridgeClient | null = null;
  private mode: 'auto' | 'live' | 'mock';
  private inflight = new Map<string, Promise<unknown>>();
  private zhLang: Record<string, string> | null = null;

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

  constructor(
    private readonly config: GatewayConfig,
    private readonly emit: (event: BridgeEventType, payload: unknown, targetSessionId?: string) => void,
  ) {
    this.mode = config.bridgeMode;
    this.mock = new PreviewMockBridge(config, (ev, payload) => {
      if (this.activeMode === 'mock') this.emit(ev, payload);
    });

    if (this.mode !== 'mock' && config.bridgeWsUrl) {
      this.startLiveClient();
    }
  }

  private startLiveClient(): void {
    if (this.live) this.live.stop();
    this.live = new LiveBridgeClient(
      this.config.bridgeWsUrl,
      this.config.bridgeToken,
      (ev, payload, targetSessionId) => {
        if (this.activeMode === 'live') this.emit(ev, payload, targetSessionId);
      },
      (connected) => {
        void this.emitHandshakeUpdate(connected);
      },
    );
    this.live.start();
  }

  private async emitHandshakeUpdate(connected: boolean): Promise<void> {
    try {
      const hs = await this.call<ServerHandshake>('server.handshake');
      this.emit('server.status', hs);
      this.emit('toast', {
        level: connected ? 'success' : 'info',
        message: connected
          ? `已连接至实时 NeoForge 真服 (${this.config.bridgeWsUrl})`
          : '真服桥接未连接，已切换至本地预览模式',
      });
    } catch {
      // Ignore transient disconnect
    }
  }

  get activeMode(): BridgeRuntimeMode {
    if (this.mode === 'mock') return 'mock';
    if (this.mode === 'live') return 'live';
    return this.live?.connected ? 'live' : 'mock';
  }

  get configuredMode(): 'auto' | 'live' | 'mock' {
    return this.mode;
  }

  setMode(next: 'auto' | 'live' | 'mock'): void {
    this.mode = next;
    if (next === 'mock') {
      this.live?.stop();
      this.live = null;
    } else if (!this.live && this.config.bridgeWsUrl) {
      this.startLiveClient();
    }
    void this.emitHandshakeUpdate(this.live?.connected ?? false);
  }

  hasAssetPack(): boolean {
    const dir = path.join(this.config.dataDir, 'packs', this.config.packId, 'index');
    return fs.existsSync(path.join(dir, 'atlas-v2.png')) || fs.existsSync(path.join(dir, 'atlas.png'));
  }

  async callMock<T = unknown>(method: BridgeMethod, params: Record<string, unknown> = {}): Promise<T> {
    return (await this.mock.handle(method, params, this.hasAssetPack())) as T;
  }

  async call<T = unknown>(
    method: BridgeMethod,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<T> {
    const useLive = this.activeMode === 'live';
    if (useLive) {
      if (!this.live?.connected) {
        throw new Error(`实时真服桥接未连接 (${this.config.bridgeWsUrl})，请确认 NeoForge 服务端已启动并安装了 webmodpacks-bridge Mod`);
      }
      const dedupeable =
        method === 'server.handshake' ||
        method === 'world.snapshot' ||
        method === 'recipes.catalog' ||
        method === 'quests.book' ||
        method === 'ae2.status';
      const dedupeKey = dedupeable ? `${sessionId ?? ''}:${method}:${JSON.stringify(params)}` : '';
      if (dedupeKey && this.inflight.has(dedupeKey)) {
        return (await this.inflight.get(dedupeKey)) as T;
      }
      const timeoutMs = method === 'recipes.catalog' ? 25_000 : 12_000;
      const p = this.live
        .call<any>(method, params, timeoutMs, sessionId)
        .then((res) => {
          if (method === 'server.handshake' && res && typeof res === 'object') {
            return {
              ...res,
              assetPackAvailable: this.hasAssetPack(),
              bridgeConnected: true,
              bridgeUrl: this.config.bridgeWsUrl,
            };
          }
          if (method === 'world.inspect') {
            return this.enrichInspectZh(res);
          }
          return res;
        })
        .finally(() => {
          if (dedupeKey) this.inflight.delete(dedupeKey);
        });
      if (dedupeKey) this.inflight.set(dedupeKey, p);
      return (await p) as T;
    }
    return (await this.mock.handle(method, params, this.hasAssetPack())) as T;
  }

  stop(): void {
    this.live?.stop();
    this.mock.stop();
  }
}
