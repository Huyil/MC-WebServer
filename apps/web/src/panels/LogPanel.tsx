import { useEffect, useMemo, useState } from 'react';
import { useGameStore, type ClientLogEntry } from '../store/gameStore';
import { gatewayClient, type TrafficSnapshot } from '../lib/ws-client';

function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function fmtDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return h > 0 ? `${h}h${String(m).padStart(2, '0')}m${String(s).padStart(2, '0')}s` : `${m}m${String(s).padStart(2, '0')}s`;
}

function topEntries(map: Record<string, { count: number; bytes: number }>, limit: number): Array<[string, { count: number; bytes: number }]> {
  return Object.entries(map)
    .sort((a, b) => b[1].count - a[1].count || b[1].bytes - a[1].bytes)
    .slice(0, limit);
}

function fmtTime(ts: number): string {
  try {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  } catch {
    return '-';
  }
}

export function LogPanel({ onClose }: { onClose: () => void }) {
  const logs = useGameStore((s) => s.clientLogs);
  const clearClientLogs = useGameStore((s) => s.clearClientLogs);
  const pushToast = useGameStore((s) => s.pushToast);
  const [levelFilter, setLevelFilter] = useState<'all' | 'error' | 'warn' | 'info'>('all');
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [traffic, setTraffic] = useState<TrafficSnapshot>(() => gatewayClient.getTrafficStats());

  useEffect(() => {
    const timer = window.setInterval(() => setTraffic(gatewayClient.getTrafficStats()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  type LogEntry = ClientLogEntry;

  const counts = useMemo(() => {
    const c = { error: 0, warn: 0, info: 0 };
    for (const l of logs) {
      if (l.level === 'error') c.error++;
      else if (l.level === 'warn') c.warn++;
      else c.info++;
    }
    return c;
  }, [logs]);

  const visible = useMemo(() => {
    const list = levelFilter === 'all' ? logs : logs.filter((l) => l.level === levelFilter);
    return [...list].sort((a, b) => b.ts - a.ts).slice(0, 500);
  }, [logs, levelFilter]);

  const formatEntry = (l: LogEntry) =>
    `[${fmtTime(l.ts)}] ${l.level.toUpperCase()} ${l.source}: ${l.message}${l.detail ? `\n${l.detail}` : ''}`;

  const handleCopy = async () => {
    if (visible.length === 0) return;
    const text = visible.map(formatEntry).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      pushToast('success', `已复制 ${visible.length} 条日志`);
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        pushToast('success', `已复制 ${visible.length} 条日志`);
      } catch {
        pushToast('error', '复制日志失败（浏览器不允许访问剪贴板）');
      }
    }
  };

  const handleClear = () => {
    clearClientLogs();
    setExpandedId(null);
    pushToast('info', '已清空日志');
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card log-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <div className="modal-title">📜 运行日志</div>
            <div className="modal-sub">
              客户端与 RPC 错误记录（最新在前）· 错误 {counts.error} · 警告 {counts.warn} · 信息 {counts.info}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭日志面板">
            ×
          </button>
        </div>

        <div className="log-traffic">
          <div className="log-traffic-head">
            <b>📶 网络流量</b>
            <span className="muted">最近 5 秒均值 · 已运行 {fmtDuration(traffic.elapsedMs)}</span>
            <button
              className="mini-btn"
              onClick={() => {
                gatewayClient.resetTrafficStats();
                setTraffic(gatewayClient.getTrafficStats());
                pushToast('info', '流量统计已重置');
              }}
            >
              重置统计
            </button>
          </div>
          <div className="log-traffic-row">
            <span>发送 <b>{traffic.sentFrames}</b> 包 / {fmtBytes(traffic.sentBytes)}</span>
            <span className="traffic-rate up">↑ {traffic.sentFramesPerSec.toFixed(1)} 包/s · {fmtBytes(traffic.sentBytesPerSec)}/s</span>
            <span>接收 <b>{traffic.recvFrames}</b> 包 / {fmtBytes(traffic.recvBytes)}</span>
            <span className="traffic-rate down">↓ {traffic.recvFramesPerSec.toFixed(1)} 包/s · {fmtBytes(traffic.recvBytesPerSec)}/s</span>
          </div>
          <div className="log-traffic-row muted">
            <span>RPC 请求 {traffic.sentRequests} · 响应 {traffic.recvResponses} · 事件 {traffic.recvEvents}</span>
          </div>
          <div className="log-traffic-row">
            {topEntries(traffic.byEvent, 6).map(([name, v]) => (
              <span key={`ev-${name}`} className="traffic-chip">
                {name} ×{v.count} ({fmtBytes(v.bytes)})
              </span>
            ))}
          </div>
          <div className="log-traffic-row">
            {topEntries(traffic.byMethod, 6).map(([name, v]) => (
              <span key={`m-${name}`} className="traffic-chip method">
                {name} ×{v.count} ({fmtBytes(v.bytes)})
              </span>
            ))}
          </div>
        </div>

        <div className="log-toolbar">
          <div className="log-filter-row">
            {(['all', 'error', 'warn', 'info'] as const).map((lv) => (
              <button
                key={lv}
                className={`mini-btn ${levelFilter === lv ? 'accent' : ''}`}
                onClick={() => setLevelFilter(lv)}
              >
                {lv === 'all'
                  ? `全部 (${logs.length})`
                  : lv === 'error'
                    ? `错误 (${counts.error})`
                    : lv === 'warn'
                      ? `警告 (${counts.warn})`
                      : `信息 (${counts.info})`}
              </button>
            ))}
          </div>
          <div className="log-actions">
            <button className="mini-btn" onClick={() => void handleCopy()} disabled={visible.length === 0}>
              复制全部
            </button>
            <button className="mini-btn danger" onClick={handleClear} disabled={logs.length === 0}>
              清空
            </button>
          </div>
        </div>

        <div className="log-list">
          {visible.length === 0 ? (
            <div className="log-empty">暂无日志</div>
          ) : (
            visible.map((l) => {
              const hasDetail = Boolean(l.detail);
              const isExp = expandedId === l.id;
              return (
                <div
                  key={l.id}
                  className={`log-row level-${l.level} ${hasDetail ? 'clickable' : ''}`}
                  onClick={() => hasDetail && setExpandedId(isExp ? null : l.id)}
                >
                  <div className="log-row-head">
                    <span className="log-time">{fmtTime(l.ts)}</span>
                    <span className={`log-level level-${l.level}`}>{l.level.toUpperCase()}</span>
                    <code className="log-source">{l.source}</code>
                    <span className="log-message">{l.message}</span>
                    {hasDetail && <span className="log-expand">{isExp ? '▴' : '▾'}</span>}
                  </div>
                  {isExp && hasDetail && <pre className="log-detail">{l.detail}</pre>}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
