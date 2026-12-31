import WebSocket from 'ws';
import type { BridgeEventType, BridgeMethod, RpcFrame, RpcResponse } from '@wmp/protocol';

interface PendingCall {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class LiveBridgeClient {
  private ws: WebSocket | null = null;
  private pending = new Map<string, PendingCall>();
  private reqSeq = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private _connected = false;
  private lastError: string | null = null;

  constructor(
    private readonly wsUrl: string,
    private readonly token: string,
    private readonly onEvent: (event: BridgeEventType, payload: unknown, targetSessionId?: string) => void,
    private readonly onStatusChange: (connected: boolean, error?: string) => void,
  ) {}

  get connected(): boolean {
    return this._connected;
  }

  get error(): string | null {
    return this.lastError;
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.removeAllListeners();
      this.ws.close();
      this.ws = null;
    }
    this.rejectAll(new Error('Live bridge stopped'));
    this.setConnected(false);
  }

  private setConnected(val: boolean, err?: string): void {
    const changed = this._connected !== val || err !== this.lastError;
    this._connected = val;
    this.lastError = err ?? null;
    if (changed) {
      this.onStatusChange(val, err);
    }
  }

  private connect(): void {
    if (this.stopped) return;
    const url = new URL(this.wsUrl);
    if (this.token) url.searchParams.set('token', this.token);

    const ws = new WebSocket(url.toString(), { handshakeTimeout: 4000 });
    this.ws = ws;

    ws.on('open', () => {
      this.setConnected(true);
    });

    ws.on('message', (raw) => {
      try {
        const frame = JSON.parse(raw.toString('utf8')) as RpcFrame;
        if (frame.kind === 'res') {
          this.handleResponse(frame);
        } else if (frame.kind === 'event') {
          this.onEvent(frame.event, frame.payload, frame.targetSessionId);
        }
      } catch {
        // Ignore malformed frame
      }
    });

    ws.on('error', (err) => {
      this.setConnected(false, err.message);
    });

    ws.on('close', () => {
      this.ws = null;
      this.rejectAll(new Error('Live bridge disconnected'));
      this.setConnected(false, this.lastError ?? 'Disconnected');
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 5000);
  }

  private handleResponse(res: RpcResponse): void {
    const pending = this.pending.get(res.id);
    if (!pending) return;
    this.pending.delete(res.id);
    clearTimeout(pending.timer);
    if (res.ok) {
      pending.resolve(res.data);
    } else {
      pending.reject(new Error(res.error?.message || 'Bridge RPC failed'));
    }
  }

  private rejectAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  call<T = unknown>(
    method: BridgeMethod,
    params: Record<string, unknown> = {},
    timeoutMs = 8000,
    sessionId?: string,
  ): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Live bridge is not connected'));
    }
    const id = `gw-${++this.reqSeq}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Bridge RPC timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (d: unknown) => void, reject, timer });
      const payload: Record<string, unknown> = { kind: 'req', id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      this.ws!.send(JSON.stringify(payload));
    });
  }
}
