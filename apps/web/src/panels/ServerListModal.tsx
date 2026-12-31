import { useEffect, useState } from 'react';
import type { ServerProbeResult } from '@wmp/protocol';
import { useGameStore } from '../store/gameStore';
import { gatewayClient } from '../lib/ws-client';

interface CustomServerEntry {
  id: string;
  name: string;
  address: string;
}

const CUSTOM_SERVERS_KEY = 'wmp_custom_servers_v1';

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

export function ServerListModal() {
  const presets = useGameStore((s) => s.serverPresets);
  const activeServer = useGameStore((s) => s.activeServer);
  const handshake = useGameStore((s) => s.handshake);
  const fetchServerPresets = useGameStore((s) => s.fetchServerPresets);
  const switchServer = useGameStore((s) => s.switchServer);
  const togglePanel = useGameStore((s) => s.togglePanel);

  const [customList, setCustomList] = useState<CustomServerEntry[]>(() => loadCustomServers());
  const [newName, setNewName] = useState('');
  const [newAddr, setNewAddr] = useState('');
  const [directAddr, setDirectAddr] = useState('');
  const [probes, setProbes] = useState<Record<string, ServerProbeResult | { loading: true }>>({});

  useEffect(() => {
    void fetchServerPresets();
  }, [fetchServerPresets]);

  const probeAddress = async (addr: string) => {
    const trimmed = addr.trim();
    if (!trimmed) return;
    setProbes((p) => ({ ...p, [trimmed]: { loading: true } }));
    try {
      const json = await gatewayClient.probeDirectServer(trimmed);
      setProbes((p) => ({ ...p, [trimmed]: json }));
    } catch (err) {
      setProbes((p) => ({
        ...p,
        [trimmed]: { ok: false, address: trimmed, error: err instanceof Error ? err.message : '测速失败' },
      }));
    }
  };

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const addr = newAddr.trim();
    if (!addr) return;
    const entry: CustomServerEntry = {
      id: `custom-${Date.now()}`,
      name: newName.trim() || addr,
      address: addr,
    };
    const next = [entry, ...customList.filter((x) => x.address !== addr)];
    setCustomList(next);
    saveCustomServers(next);
    setNewName('');
    setNewAddr('');
    void probeAddress(addr);
  };

  const handleDelete = (id: string) => {
    const next = customList.filter((x) => x.id !== id);
    setCustomList(next);
    saveCustomServers(next);
  };

  const connect = (addr: string) => {
    togglePanel('serverList', false);
    void switchServer(addr);
  };

  const renderProbeBadge = (addr: string) => {
    const pr = probes[addr];
    if (!pr) return null;
    if ('loading' in pr) return <span className="panel-sub">测速中…</span>;
    if (pr.ok) {
      return (
        <span className="panel-sub" style={{ color: '#4ade80' }}>
          ● {pr.latencyMs ?? 0}ms{pr.packId ? ` · ${pr.packId}` : ''}{pr.sharedPort ? ' · 共用端口' : ''}
        </span>
      );
    }
    return <span className="panel-sub" style={{ color: '#f87171' }}>● {pr.error || '不可达'}</span>;
  };

  const isCurrent = (addr: string) => {
    if (!activeServer && handshake?.mode === 'mock' && addr === 'mock') return true;
    if (activeServer && activeServer.toLowerCase() === addr.toLowerCase()) return true;
    if (!activeServer && presets.some((p) => p.isDefault && p.address === addr)) return true;
    return false;
  };

  return (
    <div className="modal-backdrop" onClick={() => togglePanel('serverList', false)}>
      <div className="modal-card login-modal" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <div className="modal-title">多人服务器列表</div>
            <div className="modal-sub">
              选择预设后端或输入任意公网 MC 共用端口地址（默认端口 25565，已开启内网 SSRF 防护）
            </div>
          </div>
          <button className="icon-btn" onClick={() => togglePanel('serverList', false)}>×</button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '4px 0' }}>
          <div>
            <div className="panel-sub" style={{ marginBottom: 6, fontWeight: 600 }}>预设服务器</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {presets.map((p) => (
                <div key={p.id} className="login-current-card" style={{ padding: '8px 12px', alignItems: 'center' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ color: p.connected ? '#4ade80' : '#94a3b8', fontSize: 10 }}>●</span>
                      <span style={{ fontWeight: 600, fontSize: 13 }}>{p.name}</span>
                      {isCurrent(p.address) && (
                        <span className="panel-sub" style={{ color: '#38bdf8' }}>当前</span>
                      )}
                    </div>
                    <div className="panel-sub">{p.address}{p.packId ? ` · ${p.packId}` : ''}{p.description ? ` · ${p.description}` : ''}</div>
                    {renderProbeBadge(p.address)}
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button className="mini-btn" onClick={() => void probeAddress(p.address)}>测速</button>
                    <button className="mini-btn accent" onClick={() => connect(p.address)}>连接</button>
                  </div>
                </div>
              ))}
              <div className="login-current-card" style={{ padding: '8px 12px', alignItems: 'center' }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>本地离线预览模式 (Mock)</div>
                  <div className="panel-sub">无需连接真实 MC 服务器，本地体验 3D 与 UI</div>
                </div>
                <button className="mini-btn" onClick={() => connect('mock')}>切换</button>
              </div>
            </div>
          </div>

          <div>
            <div className="panel-sub" style={{ marginBottom: 6, fontWeight: 600 }}>我的服务器列表（保存在本机浏览器）</div>
            {customList.length === 0 ? (
              <div className="panel-sub" style={{ padding: '6px 0' }}>暂无自定义服务器，可在下方添加。</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {customList.map((c) => (
                  <div key={c.id} className="login-current-card" style={{ padding: '8px 12px', alignItems: 'center' }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>
                        {c.name}{' '}
                        {isCurrent(c.address) && <span className="panel-sub" style={{ color: '#38bdf8' }}>当前</span>}
                      </div>
                      <div className="panel-sub">{c.address}</div>
                      {renderProbeBadge(c.address)}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button className="mini-btn" onClick={() => void probeAddress(c.address)}>测速</button>
                      <button className="mini-btn accent" onClick={() => connect(c.address)}>连接</button>
                      <button className="mini-btn" onClick={() => handleDelete(c.id)}>删除</button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <form onSubmit={handleAdd} style={{ display: 'flex', gap: 6, marginTop: 8 }}>
              <input
                className="text-input"
                style={{ flex: 1 }}
                placeholder="备注名（可选）"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <input
                className="text-input"
                style={{ flex: 1.4 }}
                placeholder="mc.example.com:25565"
                value={newAddr}
                onChange={(e) => setNewAddr(e.target.value)}
                required
              />
              <button type="submit" className="mini-btn accent">添加</button>
            </form>
          </div>

          <div>
            <div className="panel-sub" style={{ marginBottom: 6, fontWeight: 600 }}>直连服务器</div>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="text-input"
                style={{ flex: 1 }}
                placeholder="输入地址直接进入，如 mc.huyil.cn 或 mc.huyil.cn:25565"
                value={directAddr}
                onChange={(e) => setDirectAddr(e.target.value)}
              />
              <button
                className="mini-btn"
                onClick={() => void probeAddress(directAddr)}
                disabled={!directAddr.trim()}
              >
                检测
              </button>
              <button
                className="primary-btn"
                onClick={() => connect(directAddr.trim())}
                disabled={!directAddr.trim()}
              >
                直接连接
              </button>
            </div>
            {directAddr.trim() && renderProbeBadge(directAddr.trim())}
          </div>
        </div>
      </div>
    </div>
  );
}
