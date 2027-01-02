import { useEffect, useState } from 'react';
import { useGameStore } from '../store/gameStore';
import { canRelayDirectTarget, parseDirectServerTarget } from '../lib/ws-client';

/**
 * Direct HTTPS/WSS targets with an expired/invalid certificate are blocked by the browser before
 * JavaScript sees a TLS error. For public servers, ws-client automatically falls back to the
 * cloud relay (which connects to self-signed certs server-to-server). Show this manual browser
 * confirmation modal only when relay fallback cannot be used (e.g. private LAN IPs or relay-blocked).
 */
export function DirectTlsConfirmModal() {
  const enteredWorld = useGameStore((s) => s.enteredWorld);
  const activeServer = useGameStore((s) => s.activeServer);
  const connectionState = useGameStore((s) => s.connectionState);
  const returnToPortal = useGameStore((s) => s.returnToPortal);
  const reconnectNow = useGameStore((s) => s.reconnectNow);
  const direct = parseDirectServerTarget(activeServer);
  const [retrying, setRetrying] = useState(false);
  const [openedTarget, setOpenedTarget] = useState(false);

  useEffect(() => {
    setRetrying(false);
    setOpenedTarget(false);
  }, [activeServer]);

  useEffect(() => {
    if (!retrying) return;
    if (connectionState.connected || connectionState.attempt < 2) setRetrying(false);
  }, [retrying, connectionState.connected, connectionState.attempt]);

  const relayUnavailable = !canRelayDirectTarget(direct) || Boolean(connectionState.relayBlocked);
  const visible =
    Boolean(enteredWorld) &&
    Boolean(direct?.useTls) &&
    relayUnavailable &&
    !connectionState.connected &&
    connectionState.attempt >= 2 &&
    !retrying;
  if (!visible || !direct) return null;

  const openTarget = () => {
    setOpenedTarget(true);
    try {
      window.open(direct.httpBase, '_blank', 'noopener,noreferrer');
    } catch {}
  };
  const retry = () => {
    setRetrying(true);
    reconnectNow();
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <div
        className="modal-card login-modal tls-confirm-modal"
        role="dialog"
        aria-modal="true"
        aria-label="目标服务器证书确认"
        style={{ maxWidth: 500 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <div className="modal-title">目标服务器证书确认</div>
            <div className="modal-sub">{direct.httpBase}</div>
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12.5, lineHeight: 1.65 }}>
          <div>
            连接 <b>{direct.key}</b> 失败。目标使用 HTTPS/WSS，但证书可能已过期或无效，已被浏览器拦截。
          </div>
          <div style={{ color: '#fbbf24' }}>
            浏览器不允许网页直接绕过证书校验，本页面无法自动忽略该错误。
          </div>
          <div>
            如需继续连接，请先在新标签页打开目标地址，在浏览器的证书警告页选择「高级 / 继续访问」确认该服务器证书，然后回到本页点击「重试连接」。
          </div>
          {openedTarget && (
            <div style={{ color: '#7dd3fc' }}>
              已尝试打开目标页面。请在浏览器警告页确认后返回这里重试；若目标没有网页界面，打开后看到空白或 404 也属于正常现象。
            </div>
          )}
          <div style={{ color: '#94a3b8', fontSize: 11.5 }}>
            若重试仍失败，请让目标服务器更换有效证书，或通过 HTTPS/WSS 反向代理后再连接。
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            <button type="button" className="mini-btn" onClick={returnToPortal}>
              返回入口
            </button>
            <button type="button" className="mini-btn" onClick={openTarget}>
              打开目标页面确认证书
            </button>
            <button type="button" className="primary-btn" onClick={retry}>
              我已确认，重试连接
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
