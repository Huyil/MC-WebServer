import { useCallback, useEffect, useState } from 'react';
import type { AdminStatusResult, AuditLogEntry, AuditLogResult, ErrorLogEntry, ErrorLogResult } from '@wmp/protocol';
import { gatewayClient } from '../lib/ws-client';
import { useGameStore } from '../store/gameStore';

const ACTION_FILTERS = [
  { value: '', label: '全部操作' },
  { value: 'world.break', label: '破坏方块' },
  { value: 'world.place', label: '放置方块' },
  { value: 'world.use', label: '右键交互' },
  { value: 'menu.transfer', label: '容器存取' },
  { value: 'ae2.', label: 'AE2 网络' },
  { value: 'player.', label: '创造/给物/丢弃' },
  { value: 'chunkClaim', label: '领地操作' },
  { value: 'teams.', label: '队伍管理' },
  { value: 'chat.send', label: '聊天/指令' },
  { value: 'auth.', label: '登录/登出' },
  { value: 'admin.', label: '运维操作' },
];

function fmtTime(ts: number): string {
  try {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  } catch {
    return '-';
  }
}

export function AdminOpsModal() {
  const togglePanel = useGameStore((s) => s.togglePanel);
  const pushToast = useGameStore((s) => s.pushToast);

  const [tab, setTab] = useState<'status' | 'audit' | 'errors'>('status');
  const [status, setStatus] = useState<AdminStatusResult | null>(null);
  const [audit, setAudit] = useState<AuditLogResult | null>(null);
  const [errorLog, setErrorLog] = useState<ErrorLogResult | null>(null);
  const [errorLevelFilter, setErrorLevelFilter] = useState<'ALL' | 'ERROR' | 'WARN'>('ALL');
  const [errorSearch, setErrorSearch] = useState('');
  const [expandedErrId, setExpandedErrId] = useState<number | null>(null);
  const [actorFilter, setActorFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await gatewayClient.call<AdminStatusResult>('admin.status');
      setStatus(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await gatewayClient.call<AuditLogResult>('admin.auditLog', {
        limit: 150,
        actor: actorFilter.trim(),
        action: actionFilter,
        onlyErrors,
      });
      setAudit(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [actorFilter, actionFilter, onlyErrors]);

  const loadErrors = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await gatewayClient.call<ErrorLogResult>('admin.errorLog', {
        limit: 150,
        level: errorLevelFilter,
        search: errorSearch.trim(),
      });
      setErrorLog(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [errorLevelFilter, errorSearch]);

  const handleClearErrors = async () => {
    if (!window.confirm('确定清空服务器后端错误日志（errors.jsonl）？')) return;
    try {
      const res = await gatewayClient.call<ErrorLogResult>('admin.clearErrorLog');
      setErrorLog(res);
      pushToast('info', '已清空错误日志');
    } catch (e) {
      pushToast('error', e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    if (tab === 'status') void loadStatus();
    else if (tab === 'audit') void loadAudit();
    else void loadErrors();
  }, [tab, loadStatus, loadAudit, loadErrors]);

  const handleReloadConfig = async () => {
    try {
      const res = await gatewayClient.call<{ ok: boolean; message: string; status: AdminStatusResult }>('admin.reloadConfig');
      if (res.status) setStatus(res.status);
      pushToast('success', res.message || '配置已热重载');
    } catch (e) {
      pushToast('error', e instanceof Error ? e.message : String(e));
    }
  };

  const handleKickSession = async (targetSessionId: string, label: string) => {
    if (!window.confirm(`确定断开并保存会话 ${label} (${targetSessionId})？`)) return;
    try {
      const res = await gatewayClient.call<{ ok: boolean; status: AdminStatusResult }>('admin.kickSession', { targetSessionId });
      if (res.status) setStatus(res.status);
      pushToast('info', `已清理会话：${label}`);
    } catch (e) {
      pushToast('error', e instanceof Error ? e.message : String(e));
    }
  };

  const handleExportJson = () => {
    if (!audit?.entries?.length) return;
    const blob = new Blob([JSON.stringify(audit.entries, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `wmp-audit-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="modal-backdrop" onClick={() => togglePanel('adminOps', false)}>
      <div className="modal-card login-modal" style={{ maxWidth: 820, maxHeight: '86vh', display: 'flex', flexDirection: 'column' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <div className="modal-title">🛡 服务器运维与审计面板</div>
            <div className="modal-sub">
              已通过皮肤站 Yggdrasil 凭证 + MC ops.json 核验 OP 权限（零额外后台密钥）
            </div>
          </div>
          <button className="icon-btn" onClick={() => togglePanel('adminOps', false)}>×</button>
        </div>

        <div style={{ display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center' }}>
          <button className={`mini-btn ${tab === 'status' ? 'accent' : ''}`} onClick={() => setTab('status')}>
            运行状态 & 会话
          </button>
          <button className={`mini-btn ${tab === 'audit' ? 'accent' : ''}`} onClick={() => setTab('audit')}>
            操作审计日志{audit ? ` (${audit.total})` : status ? ` (${status.auditTotal})` : ''}
          </button>
          <button className={`mini-btn ${tab === 'errors' ? 'accent' : ''}`} onClick={() => setTab('errors')}>
            错误日志{errorLog ? ` (${errorLog.total})` : status?.errorTotal !== undefined ? ` (${status.errorTotal})` : ''}
          </button>
          <div style={{ flex: 1 }} />
          <button
            className="mini-btn"
            onClick={() => (tab === 'status' ? void loadStatus() : tab === 'audit' ? void loadAudit() : void loadErrors())}
            disabled={loading}
          >
            {loading ? '刷新中…' : '↻ 刷新'}
          </button>
          {tab === 'status' && (
            <button className="mini-btn accent" onClick={() => void handleReloadConfig()}>
              🔄 热重载配置
            </button>
          )}
          {tab === 'audit' && (
            <button className="mini-btn" onClick={handleExportJson} disabled={!audit?.entries?.length}>
              导出 JSON
            </button>
          )}
          {tab === 'errors' && (
            <button className="mini-btn danger" onClick={() => void handleClearErrors()} disabled={!errorLog?.entries?.length}>
              清空日志
            </button>
          )}
        </div>

        {err && <div className="text-err" style={{ fontSize: 12, marginBottom: 8 }}>{err}</div>}

        <div style={{ overflow: 'auto', flex: 1, minHeight: 260 }}>
          {tab === 'status' && status && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                <div className="login-current-card" style={{ flexDirection: 'column', alignItems: 'flex-start', padding: '10px 12px', gap: 2 }}>
                  <div className="panel-sub">TPS / MSPT</div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: status.tps >= 18 ? '#4ade80' : '#fbbf24' }}>
                    {status.tps} <span style={{ fontSize: 12, fontWeight: 400 }}>({status.mspt} ms)</span>
                  </div>
                </div>
                <div className="login-current-card" style={{ flexDirection: 'column', alignItems: 'flex-start', padding: '10px 12px', gap: 2 }}>
                  <div className="panel-sub">JVM 内存</div>
                  <div style={{ fontSize: 16, fontWeight: 700 }}>
                    {status.memoryUsedMb} / {status.memoryMaxMb} MB
                  </div>
                </div>
                <div className="login-current-card" style={{ flexDirection: 'column', alignItems: 'flex-start', padding: '10px 12px', gap: 2 }}>
                  <div className="panel-sub">在线 MC / Web 会话</div>
                  <div style={{ fontSize: 16, fontWeight: 700 }}>
                    {status.onlinePlayers} / {status.activeWebSessions}
                  </div>
                </div>
                <div className="login-current-card" style={{ flexDirection: 'column', alignItems: 'flex-start', padding: '10px 12px', gap: 2 }}>
                  <div className="panel-sub">共用端口</div>
                  <div style={{ fontSize: 16, fontWeight: 700, color: status.sharedPort ? '#38bdf8' : '#fbbf24' }}>
                    {status.sharedPort ? `:${status.mcPort}` : '独立端口'}
                  </div>
                </div>
              </div>

              <div className="login-current-card" style={{ flexDirection: 'column', alignItems: 'stretch', padding: '10px 12px', gap: 6 }}>
                <div style={{ fontWeight: 600, fontSize: 13 }}>安全加固状态自检</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 4, fontSize: 12 }}>
                  <div>鉴权模式：<b style={{ color: '#4ade80' }}>Yggdrasil（{status.usingStaticToken ? '附加静态 Token' : '零额外密钥'}）</b></div>
                  <div>未登录访客：<b style={{ color: status.allowGuestSpectator ? '#38bdf8' : '#94a3b8' }}>{status.allowGuestSpectator ? (status.guestBuildEnabled ? '已开启（出生点可编辑）' : '已开启（只读）') : '已关闭'}</b></div>
                  <div>创造/取物权限等级：<b style={{ color: (status.creativePermissionLevel ?? 2) > 0 ? '#4ade80' : '#f87171' }}>需权限 ≥ {(status.creativePermissionLevel ?? 2)}</b></div>
                  <div>FTB 领地守卫：<b style={{ color: (status.ftbChunksBypassPermissionLevel ?? 2) > 0 ? '#4ade80' : '#f87171' }}>{(status.ftbChunksBypassPermissionLevel ?? 2) > 0 ? `权限 ≥ ${status.ftbChunksBypassPermissionLevel ?? 2} 可绕过` : '未开启'}</b></div>
                  <div>WS 最大连接数：<b>{status.maxWsConnections}</b></div>
                  <div>单连接限流：<b>{status.maxRpcPerSecond} RPC/s</b></div>
                </div>
              </div>

              <div>
                <div className="panel-sub" style={{ marginBottom: 6, fontWeight: 600 }}>活跃 Web 会话（{status.sessions.length}）</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {status.sessions.length === 0 ? (
                    <div className="panel-sub">暂无活跃会话</div>
                  ) : status.sessions.map((s) => (
                    <div key={s.sessionId} className="login-current-card" style={{ padding: '7px 10px', alignItems: 'center', fontSize: 12 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <b>{s.name}</b>
                          <span style={{ color: s.isOp ? '#fbbf24' : s.loggedIn ? '#4ade80' : '#93c5fd', fontSize: 11 }}>
                            {s.isOp ? `OP(${s.opLevel})` : s.loggedIn ? '已登录' : '观察者'}
                          </span>
                        </div>
                        <div className="panel-sub">
                          {s.sessionId} · {s.dimension} · 活跃于 {fmtTime(s.lastActiveMs)}
                        </div>
                      </div>
                      <button className="mini-btn" onClick={() => void handleKickSession(s.sessionId, s.name)}>
                        踢出
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {tab === 'audit' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  className="text-input"
                  style={{ flex: 1, minWidth: 140 }}
                  placeholder="按玩家名 / UUID 筛选…"
                  value={actorFilter}
                  onChange={(e) => setActorFilter(e.target.value)}
                />
                <select
                  className="text-input"
                  value={actionFilter}
                  onChange={(e) => setActionFilter(e.target.value)}
                >
                  {ACTION_FILTERS.map((f) => (
                    <option key={f.value} value={f.value}>{f.label}</option>
                  ))}
                </select>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer' }}>
                  <input type="checkbox" checked={onlyErrors} onChange={(e) => setOnlyErrors(e.target.checked)} />
                  仅看失败/拒绝
                </label>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {!audit?.entries?.length ? (
                  <div className="panel-sub" style={{ padding: 12 }}>暂无匹配的审计记录</div>
                ) : audit.entries.map((e: AuditLogEntry) => (
                  <div
                    key={e.id}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '68px 115px 128px 1fr 56px',
                      gap: 8,
                      padding: '6px 8px',
                      fontSize: 12,
                      borderRadius: 6,
                      background: e.ok ? 'rgba(15,23,42,0.55)' : 'rgba(127,29,29,0.28)',
                      border: `1px solid ${e.ok ? 'rgba(148,163,184,0.16)' : 'rgba(248,113,113,0.4)'}`,
                      alignItems: 'center',
                    }}
                  >
                    <span className="panel-sub">{fmtTime(e.ts)}</span>
                    <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {e.actorName}{e.opLevel >= 2 ? ' ★' : ''}
                    </span>
                    <code style={{ fontSize: 11, color: '#7dd3fc' }}>{e.action}</code>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: e.ok ? '#cbd5e1' : '#fca5a5' }}>
                      {e.target}{e.error ? ` · ${e.error}` : ''}
                    </span>
                    <span style={{ textAlign: 'right', fontWeight: 600, color: e.ok ? '#4ade80' : '#f87171' }}>
                      {e.ok ? 'OK' : 'DENY'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'errors' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  className="text-input"
                  style={{ flex: 1, minWidth: 160 }}
                  placeholder="搜索报错方法 / 玩家 / 消息…"
                  value={errorSearch}
                  onChange={(e) => setErrorSearch(e.target.value)}
                />
                <select
                  className="text-input"
                  value={errorLevelFilter}
                  onChange={(e) => setErrorLevelFilter(e.target.value as 'ALL' | 'ERROR' | 'WARN')}
                >
                  <option value="ALL">全部级别</option>
                  <option value="ERROR">仅 ERROR</option>
                  <option value="WARN">仅 WARN</option>
                </select>
                {errorLog && (
                  <span className="panel-sub">
                    容量 {(errorLog.fileBytes / 1024).toFixed(1)} / {(errorLog.maxBytes / 1024 / 1024).toFixed(1)} MB
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {!errorLog?.entries?.length ? (
                  <div className="panel-sub" style={{ padding: 12 }}>暂无匹配的错误日志</div>
                ) : errorLog.entries.map((e: ErrorLogEntry) => {
                  const isExp = expandedErrId === e.id;
                  return (
                    <div
                      key={e.id}
                      style={{
                        padding: '7px 9px',
                        fontSize: 12,
                        borderRadius: 6,
                        background: e.level === 'ERROR' ? 'rgba(127,29,29,0.28)' : 'rgba(120,53,15,0.26)',
                        border: `1px solid ${e.level === 'ERROR' ? 'rgba(248,113,113,0.42)' : 'rgba(251,191,36,0.42)'}`,
                        cursor: e.stack ? 'pointer' : 'default',
                      }}
                      onClick={() => e.stack && setExpandedErrId(isExp ? null : e.id)}
                    >
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span className="panel-sub">{fmtTime(e.ts)}</span>
                        <span style={{ fontWeight: 700, fontSize: 11, color: e.level === 'ERROR' ? '#f87171' : '#fbbf24' }}>
                          {e.level}
                        </span>
                        {e.method && <code style={{ fontSize: 11, color: '#7dd3fc' }}>{e.method}</code>}
                        {e.actorName && <span className="panel-sub">{e.actorName}</span>}
                        <span style={{ flex: 1, minWidth: 120, color: '#f1f5f9', wordBreak: 'break-word' }}>{e.message}</span>
                        {e.stack && <span className="panel-sub" style={{ fontSize: 10 }}>{isExp ? '▴ 收起堆栈' : '▾ 堆栈'}</span>}
                      </div>
                      {isExp && e.stack && (
                        <pre style={{
                          margin: '6px 0 0',
                          padding: 8,
                          borderRadius: 5,
                          background: 'rgba(2,6,23,0.78)',
                          color: '#cbd5e1',
                          fontSize: 10.5,
                          overflowX: 'auto',
                          whiteSpace: 'pre-wrap',
                          maxHeight: 220,
                        }}>
                          {e.stack}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
