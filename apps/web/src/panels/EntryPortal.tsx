import { useEffect, useMemo, useState } from 'react';
import type { ServerProbeResult } from '@wmp/protocol';
import { useGameStore } from '../store/gameStore';
import { PlayerHeadAvatar } from '../components/PlayerHeadAvatar';
import { ItemBadge } from '../components/ItemBadge';
import { MicrosoftDeviceLogin } from '../components/MicrosoftDeviceLogin';
import { getOrCreateGuestIdentity } from '../lib/guest';
import { gatewayClient } from '../lib/ws-client';
import { clientAssets } from '../lib/assets';
import { appPath } from '../lib/base-url';
import { APP_VERSION } from '../lib/version';

interface CustomServerEntry {
  id: string;
  name: string;
  address: string;
}

const CUSTOM_SERVERS_KEY = 'wmp_custom_servers_v1';
/** Bundled with the web app so the login backdrop works on every deployment */
const FALLBACK_BG = appPath('entry-bg.png');

function loadCustomServers(): CustomServerEntry[] {
  try {
    const raw = window.localStorage.getItem(CUSTOM_SERVERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((x) => x && typeof x.address === 'string' && x.address.trim());
    }
  } catch {}
  return [];
}

function saveCustomServers(list: CustomServerEntry[]): void {
  try {
    window.localStorage.setItem(CUSTOM_SERVERS_KEY, JSON.stringify(list));
  } catch {}
}

export function EntryPortal() {
  const guest = getOrCreateGuestIdentity();
  const savedAccounts = useGameStore((s) => s.savedAccounts);
  const serverPresets = useGameStore((s) => s.serverPresets);
  const activeServer = useGameStore((s) => s.activeServer);
  const authInfo = useGameStore((s) => s.authInfo);
  const handshake = useGameStore((s) => s.handshake);
  const connected = useGameStore((s) => s.connected);
  const connectionState = useGameStore((s) => s.connectionState);
  const reconnectNow = useGameStore((s) => s.reconnectNow);
  const assetVersion = useGameStore((s) => s.assetVersion);
  const fetchSavedAccounts = useGameStore((s) => s.fetchSavedAccounts);
  const fetchServerPresets = useGameStore((s) => s.fetchServerPresets);
  const login = useGameStore((s) => s.login);
  const switchSavedAccount = useGameStore((s) => s.switchSavedAccount);
  const refreshSavedAccount = useGameStore((s) => s.refreshSavedAccount);
  const removeSavedAccount = useGameStore((s) => s.removeSavedAccount);
  const enterWorld = useGameStore((s) => s.enterWorld);

  const bgUrl = useMemo(() => {
    const url = clientAssets.getQuestBackgroundUrl();
    return url ?? FALLBACK_BG;
  }, [assetVersion]);

  const [selectedServer, setSelectedServer] = useState<string>(activeServer || 'mc.huyil.cn:7017');
  const [customList, setCustomList] = useState<CustomServerEntry[]>(() => loadCustomServers());
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [addAccountTab, setAddAccountTab] = useState<'yggdrasil' | 'microsoft'>('yggdrasil');
  const [showAddServer, setShowAddServer] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginErr, setLoginErr] = useState<string | null>(null);
  const [refreshingUuid, setRefreshingUuid] = useState<string | null>(null);
  const [newSrvName, setNewSrvName] = useState('');
  const [newSrvAddr, setNewSrvAddr] = useState('');
  const [probes, setProbes] = useState<Record<string, ServerProbeResult | { loading: true }>>({});
  const [entering, setEntering] = useState(false);

  useEffect(() => {
    void fetchSavedAccounts();
    void fetchServerPresets();
  }, [fetchSavedAccounts, fetchServerPresets]);

  useEffect(() => {
    if (!activeServer && serverPresets.length > 0 && !serverPresets.some((p) => p.address === selectedServer)) {
      const def = serverPresets.find((p) => p.address.includes('mc.huyil.cn:7017')) ?? serverPresets[0];
      if (def) setSelectedServer(def.address);
    }
  }, [serverPresets, activeServer, selectedServer]);

  const probeServer = async (addr: string) => {
    const trimmed = addr.trim();
    if (!trimmed) return;
    setProbes((p) => ({ ...p, [trimmed]: { loading: true } }));
    try {
      const json = await gatewayClient.probeDirectServer(trimmed);
      setProbes((p) => ({ ...p, [trimmed]: json }));
    } catch (err) {
      setProbes((p) => ({
        ...p,
        [trimmed]: { ok: false, address: trimmed, error: err instanceof Error ? err.message : '探测失败' },
      }));
    }
  };

  const handleAddAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginErr(null);
    setLoginBusy(true);
    try {
      const res = await login(username.trim(), password, undefined, selectedServer);
      if (!res.ok) {
        setLoginErr(res.error || '登录失败');
      } else {
        setUsername('');
        setPassword('');
        setShowAddAccount(false);
        await fetchSavedAccounts();
        // Login may succeed before the skin service answers; auto-refresh so the avatar
        // appears without the user having to click "更新".
        if (!res.session?.skinUrl && res.session?.uuid) {
          try {
            await refreshSavedAccount(res.session.uuid, selectedServer);
          } catch {}
        }
      }
    } finally {
      setLoginBusy(false);
    }
  };

  const handleAddServer = (e: React.FormEvent) => {
    e.preventDefault();
    const addr = newSrvAddr.trim();
    if (!addr) return;
    const entry: CustomServerEntry = {
      id: `custom-${Date.now()}`,
      name: newSrvName.trim() || addr,
      address: addr,
    };
    const next = [entry, ...customList.filter((x) => x.address !== addr)];
    setCustomList(next);
    saveCustomServers(next);
    setSelectedServer(addr);
    setNewSrvName('');
    setNewSrvAddr('');
    setShowAddServer(false);
    void probeServer(addr);
  };

  const handleRemoveServer = (id: string) => {
    const next = customList.filter((x) => x.id !== id);
    setCustomList(next);
    saveCustomServers(next);
  };

  const handleEnter = async (targetAddr?: string) => {
    const addr = targetAddr ?? selectedServer;
    setEntering(true);
    try {
      await enterWorld(addr);
    } finally {
      setEntering(false);
    }
  };

  const renderProbe = (addr: string) => {
    const pr = probes[addr];
    if (!pr) return null;
    if ('loading' in pr) return <span className="entry-probe loading">测速中…</span>;
    if (pr.ok) {
      return (
        <span className="entry-probe ok">
          ● {pr.latencyMs ?? 0}ms{pr.sharedPort ? ' · 共用端口' : ''}
        </span>
      );
    }
    return <span className="entry-probe err">● {pr.error || '不可达'}</span>;
  };

  const allPresets = serverPresets.length > 0
    ? serverPresets
    : [
        {
          id: 'mc-huyil-7017',
          name: '远程服务器（mc.huyil.cn:7017）',
          address: 'mc.huyil.cn:7017',
          packId: 'webmodpacks',
          description: '本地服远程映射端口 (192.168.50.40)',
          isDefault: true,
        },
      ];

  const activeAccount = savedAccounts.find((a) => a.active || (authInfo?.loggedIn && authInfo.uuid === a.uuid));
  const connLabel = connected
    ? handshake?.mode === 'live'
      ? '已连接真服'
      : '预览模式'
    : connectionState.attempt > 0
      ? `离线 · 自动重连中 (第 ${connectionState.attempt} 次)`
      : '正在连接服务器…';

  return (
    <div className="entry-portal">
      <div className="entry-bg" style={{ backgroundImage: `url("${bgUrl}")` }} />
      <div className="entry-bg-overlay" />

      <div className="entry-card">
        <header className="entry-head">
          <div className="entry-brand">
            <div className="entry-logo">
              <ItemBadge id="allthetweaks:atm_star" size={42} disableTooltip />
            </div>
            <div className="entry-brand-text">
              <div className="entry-title">
                Web Modpacks
                <span className="entry-tag">v{APP_VERSION}</span>
              </div>
              <div className="entry-sub">
                选择皮肤站账号与后端 MC 服务器进入空岛世界 · 未登录将以访客进入，出生点编辑由服务器配置决定（{guest.guestName}）
              </div>
            </div>
          </div>
          <div className="entry-status">
            <div className="entry-status-k">当前服务器</div>
            <div className="entry-status-v">{selectedServer === 'mock' ? '离线预览 (Mock)' : selectedServer}</div>
            <div className={`entry-status-conn ${connected ? (handshake?.mode === 'live' ? 'live' : 'mock') : 'off'}`}>
              <span className="entry-dot" /> {connLabel}
              {handshake?.loaderVersion ? ` · ${handshake.loaderVersion}` : ''}
              {!connected && (
                <button
                  type="button"
                  className="mini-btn"
                  style={{ marginLeft: 6, padding: '1px 6px', fontSize: 10.5 }}
                  onClick={reconnectNow}
                >
                  立即重连
                </button>
              )}
            </div>
          </div>
        </header>

        <div className="entry-chips">
          <span className="entry-chip">真实 MC 服务器</span>
          <span className="entry-chip">AE2 ME 终端</span>
          <span className="entry-chip">FTB 任务书</span>
          <span className="entry-chip">JEI 配方</span>
          <span className="entry-chip">3D 空岛世界</span>
          <span className="entry-chip">原版 GUI 渲染</span>
        </div>

        <div className="entry-body">
          {/* Left: Accounts */}
          <section className="entry-panel">
            <div className="entry-panel-head">
              <div className="entry-panel-title">
                已登录账号 <span className="entry-count">{savedAccounts.length}</span>
              </div>
              <button
                className="mini-btn accent"
                onClick={() => {
                  setShowAddAccount((v) => !v);
                  setLoginErr(null);
                }}
              >
                {showAddAccount ? '收起' : '+ 添加账号'}
              </button>
            </div>

            {savedAccounts.length === 0 ? (
              <div className="entry-empty">
                暂无已保存账号。点击右上角「+ 添加账号」登录皮肤站，或直接点击右下角以「👁 临时访客」进入，可在出生点领地内使用临时建筑栏建造。
              </div>
            ) : (
              <div className="entry-list">
                {savedAccounts.map((acc) => {
                  const isActive = acc.active || (authInfo?.loggedIn && authInfo.uuid === acc.uuid);
                  return (
                    <div key={acc.uuid} className={`entry-row entry-acc-row ${isActive ? 'selected' : ''}`}>
                      <PlayerHeadAvatar skinUrl={acc.skinUrl} name={acc.name} size={36} />
                      <div className="entry-row-info">
                        <div className="entry-row-name">
                          {acc.name}
                          <span
                            style={{
                              fontSize: 10.5,
                              padding: '1px 5px',
                              borderRadius: 4,
                              marginLeft: 6,
                              background: acc.provider === 'microsoft' ? 'rgba(34, 197, 94, 0.18)' : 'rgba(56, 189, 248, 0.16)',
                              color: acc.provider === 'microsoft' ? '#86efac' : '#7dd3fc',
                              border: acc.provider === 'microsoft' ? '1px solid rgba(34, 197, 94, 0.35)' : '1px solid rgba(56, 189, 248, 0.3)',
                            }}
                          >
                            {acc.provider === 'microsoft' ? '微软正版' : '皮肤站'}
                          </span>
                          {isActive && <span className="entry-active-tag">● 当前账号</span>}
                        </div>
                        <div className="entry-row-sub" title={acc.uuid}>
                          {acc.uuid.slice(0, 18)}…
                        </div>
                      </div>
                      <div className="entry-row-actions">
                        {!isActive && (
                          <button
                            className="mini-btn accent"
                            onClick={() => void switchSavedAccount(acc.uuid, selectedServer)}
                          >
                            使用
                          </button>
                        )}
                        <button
                          className="mini-btn"
                          disabled={refreshingUuid === acc.uuid}
                          title="从皮肤站刷新令牌、皮肤头像与 OP 权限"
                          onClick={async () => {
                            setRefreshingUuid(acc.uuid);
                            try {
                              await refreshSavedAccount(acc.uuid, selectedServer);
                            } finally {
                              setRefreshingUuid(null);
                            }
                          }}
                        >
                          {refreshingUuid === acc.uuid ? '刷新中…' : '↻ 更新'}
                        </button>
                        <button
                          className="mini-btn"
                          title="移除此账号"
                          onClick={() => void removeSavedAccount(acc.uuid, selectedServer)}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {showAddAccount && (
              <div className="entry-form">
                <div style={{ display: 'flex', gap: 6, marginBottom: 4 }}>
                  <button
                    type="button"
                    className={`mini-btn ${addAccountTab === 'yggdrasil' ? 'accent' : ''}`}
                    onClick={() => {
                      setAddAccountTab('yggdrasil');
                      setLoginErr(null);
                    }}
                  >
                    皮肤站账号
                  </button>
                  <button
                    type="button"
                    className={`mini-btn ${addAccountTab === 'microsoft' ? 'accent' : ''}`}
                    onClick={() => {
                      setAddAccountTab('microsoft');
                      setLoginErr(null);
                    }}
                  >
                    微软正版（设备码）
                  </button>
                </div>

                {addAccountTab === 'yggdrasil' ? (
                  <form style={{ display: 'flex', flexDirection: 'column', gap: 8 }} onSubmit={(e) => void handleAddAccount(e)}>
                    <div className="entry-form-title">
                      添加皮肤站账号（通过 {selectedServer} 绑定认证源验证）
                    </div>
                    <input
                      className="text-input"
                      placeholder="邮箱 / 用户名"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      required
                    />
                    <input
                      className="text-input"
                      type="password"
                      placeholder="密码"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                    />
                    {loginErr && <div className="text-err" style={{ fontSize: 12 }}>{loginErr}</div>}
                    <div className="entry-form-actions">
                      <button type="button" className="mini-btn" onClick={() => setShowAddAccount(false)}>
                        取消
                      </button>
                      <button type="submit" className="mini-btn accent" disabled={loginBusy}>
                        {loginBusy ? '验证中…' : '登录并保存'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <MicrosoftDeviceLogin
                    compact
                    serverAddress={selectedServer}
                    onCancel={() => setShowAddAccount(false)}
                    onSuccess={() => {
                      setShowAddAccount(false);
                      void fetchSavedAccounts();
                    }}
                  />
                )}
              </div>
            )}
          </section>

          {/* Right: Servers */}
          <section className="entry-panel">
            <div className="entry-panel-head">
              <div className="entry-panel-title">选择服务器</div>
              <button className="mini-btn accent" onClick={() => setShowAddServer((v) => !v)}>
                {showAddServer ? '收起' : '+ 添加服务器'}
              </button>
            </div>

            <div className="entry-list">
              {allPresets.map((srv) => {
                const chosen = selectedServer.toLowerCase() === srv.address.toLowerCase();
                return (
                  <div
                    key={srv.id}
                    className={`entry-row entry-srv-row ${chosen ? 'selected' : ''}`}
                    onClick={() => setSelectedServer(srv.address)}
                  >
                    <div className="entry-row-info">
                      <div className="entry-row-name">
                        <span className={`entry-dot ${srv.connected ? 'live' : 'off'}`} />
                        {srv.name}
                      </div>
                      <div className="entry-row-sub">
                        {srv.address}{srv.description ? ` · ${srv.description}` : ''}
                      </div>
                      {renderProbe(srv.address)}
                    </div>
                    <button
                      className="mini-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        void probeServer(srv.address);
                      }}
                    >
                      测速
                    </button>
                  </div>
                );
              })}

              {customList.map((srv) => {
                const chosen = selectedServer.toLowerCase() === srv.address.toLowerCase();
                return (
                  <div
                    key={srv.id}
                    className={`entry-row entry-srv-row ${chosen ? 'selected' : ''}`}
                    onClick={() => setSelectedServer(srv.address)}
                  >
                    <div className="entry-row-info">
                      <div className="entry-row-name">{srv.name}</div>
                      <div className="entry-row-sub">{srv.address}</div>
                      {renderProbe(srv.address)}
                    </div>
                    <div className="entry-row-actions">
                      <button
                        className="mini-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          void probeServer(srv.address);
                        }}
                      >
                        测速
                      </button>
                      <button
                        className="mini-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemoveServer(srv.id);
                        }}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                );
              })}

              <div
                className={`entry-row entry-srv-row ${selectedServer === 'mock' ? 'selected' : ''}`}
                onClick={() => setSelectedServer('mock')}
              >
                <div className="entry-row-info">
                  <div className="entry-row-name">本地离线预览模式 (Mock)</div>
                  <div className="entry-row-sub">无需连接真服，快速预览 3D 与界面</div>
                </div>
              </div>
            </div>

            {showAddServer && (
              <form className="entry-form row" onSubmit={handleAddServer}>
                <input
                  className="text-input"
                  style={{ flex: 1, minWidth: 120 }}
                  placeholder="服务器名称（可选）"
                  value={newSrvName}
                  onChange={(e) => setNewSrvName(e.target.value)}
                />
                <input
                  className="text-input"
                  style={{ flex: 1.4, minWidth: 160 }}
                  placeholder="mc.huyil.cn:7017"
                  value={newSrvAddr}
                  onChange={(e) => setNewSrvAddr(e.target.value)}
                  required
                />
                <button type="submit" className="mini-btn accent">保存并选中</button>
              </form>
            )}
          </section>
        </div>

        <footer className="entry-foot">
          <div className="entry-foot-hint">
            {selectedServer === 'mock'
              ? '本地离线预览（Mock）无需登录，直接进入'
              : activeAccount
                ? `将以账号「${activeAccount.name}」进入 ${selectedServer}`
                : `未选中账号，将以「👁 ${guest.guestName} 临时访客」进入 ${selectedServer}（出生点领地内可编辑）`}
          </div>
          <div className="entry-cta">
            <button className="entry-btn-ghost" onClick={() => void handleEnter('mock')}>
              离线预览
            </button>
            <button className="entry-btn-primary" disabled={entering} onClick={() => void handleEnter()}>
              {entering ? '正在进入…' : '▶ 进入世界'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
