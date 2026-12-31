import type { BridgeEventType } from '@wmp/protocol';
import { PreviewMockBridge } from '../../../gateway/src/mock-bridge.ts';

type MockEventHandler = (event: BridgeEventType, payload: unknown) => void;

/**
 * In-browser offline preview backend.
 *
 * The static production site has no Node gateway, so `server = 'mock'` cannot use a same-origin
 * WebSocket. This wraps the gateway's pure-TS PreviewMockBridge directly in the browser so the
 * "离线预览 (Mock)" entry works on a plain static host (and in dev) with no login and no network.
 */
class LocalMockClient {
  private bridge: PreviewMockBridge | null = null;
  private readonly handlers = new Set<MockEventHandler>();

  private ensureBridge(): PreviewMockBridge {
    if (!this.bridge) {
      // PreviewMockBridge only reads packId / playerName / playerUuid / bridgeWsUrl at runtime;
      // the rest of GatewayConfig is irrelevant in the browser. Type-only import keeps env.ts out of the bundle.
      const config = {
        rootDir: '',
        dataDir: '',
        packId: 'webmodpacks',
        gatewayHost: '',
        gatewayPort: 0,
        adminHost: '',
        adminPort: 0,
        bridgeMode: 'mock',
        bridgeWsUrl: 'local-mock',
        bridgeToken: '',
        allowPrivateServers: false,
        cookieSecure: false,
        presetServers: [],
        playerName: 'Preview',
        playerUuid: '00000000-0000-4000-8000-000000000001',
        assets: { sourceDir: '', iconExportsDir: '', iconFluxDir: '' },
        mcsm: { baseUrl: '', apiKey: '', instanceUuid: '', daemonId: '', daemonUrl: '' },
      } as unknown as ConstructorParameters<typeof PreviewMockBridge>[0];
      this.bridge = new PreviewMockBridge(config, (event, payload) => {
        for (const handler of this.handlers) {
          try {
            handler(event, payload);
          } catch {}
        }
      });
    }
    return this.bridge;
  }

  async call(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return await this.ensureBridge().handle(method as Parameters<PreviewMockBridge['handle']>[0], params ?? {}, true);
  }

  onEvent(handler: MockEventHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  /** Stop the mock's tick interval and discard its world; next call creates a fresh preview. */
  reset(): void {
    if (this.bridge) {
      try {
        this.bridge.stop();
      } catch {}
      this.bridge = null;
    }
  }
}

export const localMockClient = new LocalMockClient();
