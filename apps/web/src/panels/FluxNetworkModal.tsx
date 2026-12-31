import { useEffect, useRef, useState } from 'react';
import type { FluxConnectionSummary, FluxDeviceState, FluxNetworkMember, FluxSecurityLevel } from '@wmp/protocol';
import { useGameStore } from '../store/gameStore';
import { FloatingWindow } from '../components/FloatingWindow';
import { ItemBadge, formatCount } from '../components/ItemBadge';
import { FluxVanillaDevice } from './FluxVanillaDevice';
import { FluxWebSwitch } from '../components/FluxWebSwitch';

const PRESET_COLORS = [
  0x2080ff, 0xef4444, 0x22c55e, 0xf59e0b, 0xa855f7, 0x06b6d4, 0xec4899, 0x64748b,
];

const DEVICE_LABEL: Record<string, string> = {
  PLUG: '通量输入端 (Plug)',
  POINT: '通量输出端 (Point)',
  STORAGE: '通量储存 (Storage)',
  CONTROLLER: '通量控制器 (Controller)',
};

const WIRELESS_BITS: Array<{ key: keyof NonNullable<FluxDeviceState['wireless']>; bit: number; label: string }> = [
  { key: 'enabled', bit: 1 << 0, label: '启用无线充电' },
  { key: 'mainHand', bit: 1 << 1, label: '主手' },
  { key: 'offHand', bit: 1 << 2, label: '副手' },
  { key: 'hotBar', bit: 1 << 3, label: '快捷栏' },
  { key: 'armor', bit: 1 << 4, label: '护甲栏' },
  { key: 'curios', bit: 1 << 5, label: '饰品栏 (Curios)' },
  { key: 'inventory', bit: 1 << 6, label: '背包' },
];

type FluxRealTab = 'device' | 'networks' | 'wireless' | 'connections' | 'stats' | 'members' | 'settings';

function colorHex(c: number): string {
  return `#${(c & 0xffffff).toString(16).padStart(6, '0')}`;
}

const ACCESS_LABEL: Record<string, string> = {
  OWNER: '所有者',
  SUPER_ADMIN: '超级管理员',
  ADMIN: '管理员',
  USER: '用户',
  BLOCKED: '已屏蔽',
};

const ACCESS_RANK: Record<string, number> = {
  OWNER: 0,
  SUPER_ADMIN: 1,
  ADMIN: 2,
  USER: 3,
  BLOCKED: 4,
};

function fluxEnergy(n: number, perTick = false): string {
  const abs = Math.abs(n);
  const suffix = perTick ? 'RF/t' : 'RF';
  if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)} G${suffix}`;
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} M${suffix}`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(1)} k${suffix}`;
  return `${Math.round(n)} ${suffix}`;
}

function compactFlux(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}G`;
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function accessColor(access: string): string {
  switch (access) {
    case 'OWNER':
      return '#ffd166';
    case 'SUPER_ADMIN':
      return '#c084fc';
    case 'ADMIN':
      return '#38bdf8';
    case 'BLOCKED':
      return '#ef4444';
    default:
      return '#86efac';
  }
}

function connKey(c: FluxConnectionSummary): string {
  return `${c.pos.x},${c.pos.y},${c.pos.z}`;
}

function FluxEnergyGraph({ values }: { values: number[] }) {
  const vals = values.length > 0 ? values : [0, 0, 0, 0, 0, 0];
  const maxVal = Math.max(...vals, 1);
  const points = vals.map((v, i) => ({
    x: 16 + 20 * i,
    y: 56 - (Math.max(0, v) / maxVal) * 50,
    v,
  }));
  return (
    <div
      style={{
        padding: '6px 8px',
        borderRadius: 7,
        background: 'rgba(15,23,42,0.65)',
        border: '1px solid rgba(148,163,184,0.2)',
      }}
    >
      <div className="panel-sub" style={{ marginBottom: 4 }}>最近 6 秒能量变化 (FE/t)</div>
      <svg viewBox="0 0 132 67" style={{ width: '100%', height: 120, overflow: 'visible' }}>
        <line x1={0} y1={56} x2={132} y2={56} stroke="rgba(148,163,184,0.5)" strokeWidth={0.6} />
        <line x1={2} y1={0} x2={2} y2={59} stroke="rgba(148,163,184,0.5)" strokeWidth={0.6} />
        <polyline fill="none" stroke="#e2e8f0" strokeWidth={0.8} points={points.map((p) => `${p.x},${p.y}`).join(' ')} />
        {points.map((p, i) => (
          <g key={i}>
            <circle cx={p.x} cy={p.y} r={1.2} fill="#e2e8f0" />
            <text x={p.x} y={p.y - 4} fontSize={4.5} fill="#cbd5e1" textAnchor="middle">
              {compactFlux(p.v)}
            </text>
            <text x={p.x} y={64} fontSize={4} fill="#94a3b8" textAnchor="middle">
              {25 - 5 * i}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

export function FluxNetworkModal() {
  const uiRenderMode = useGameStore((s) => s.uiRenderMode);
  if (uiRenderMode === 'vanilla') return <FluxVanillaDevice />;
  return <FluxNetworkModalReal />;
}

function FluxNetworkModalReal() {
  const openFluxWindows = useGameStore((s) => s.openFluxWindows);
  const closeFlux = useGameStore((s) => s.closeFlux);
  const fluxAction = useGameStore((s) => s.fluxAction);

  return (
    <>
      {openFluxWindows.map((win) => (
        <FluxWindowCard
          key={win.id}
          winId={win.id}
          x={win.x}
          y={win.y}
          zIndex={win.zIndex}
          state={win.state}
          onClose={() => closeFlux(win.id)}
          onAction={(method, params) => fluxAction(win.id, method, params)}
        />
      ))}
    </>
  );
}

function FluxWindowCard({
  winId,
  x,
  y,
  zIndex,
  state,
  onClose,
  onAction,
}: {
  winId: string;
  x: number;
  y: number;
  zIndex: number;
  state: FluxDeviceState;
  onClose: () => void;
  onAction: (method: string, params: Record<string, unknown>) => Promise<void>;
}) {
  const [tab, setTab] = useState<FluxRealTab>('device');
  const [name, setName] = useState(state.customName);
  const [priority, setPriority] = useState(state.priority);
  const [limit, setLimit] = useState(state.limit);
  const [disableLimit, setDisableLimit] = useState(state.disableLimit);
  const [surgeMode, setSurgeMode] = useState(state.surgeMode);
  const [forcedLoading, setForcedLoading] = useState(state.forcedLoading);

  const [newNetName, setNewNetName] = useState('');
  const [newNetColor, setNewNetColor] = useState(PRESET_COLORS[0]);
  const [newNetSec, setNewNetSec] = useState<FluxSecurityLevel>('PRIVATE');
  const [newNetPwd, setNewNetPwd] = useState('');
  const [joinPwd, setJoinPwd] = useState('');
  const [editingNetId, setEditingNetId] = useState<number | null>(null);
  const [editNetName, setEditNetName] = useState('');
  const [editNetColor, setEditNetColor] = useState(PRESET_COLORS[0]);
  const [editNetSec, setEditNetSec] = useState<FluxSecurityLevel>('PRIVATE');
  const [editNetPwd, setEditNetPwd] = useState('');
  const [expandedConn, setExpandedConn] = useState<string | null>(null);
  const [expandedMember, setExpandedMember] = useState<string | null>(null);
  const [netName, setNetName] = useState(state.selectedNetwork?.name ?? '');
  const [netSec, setNetSec] = useState<FluxSecurityLevel>(state.selectedNetwork?.security ?? 'PRIVATE');
  const [netColor, setNetColor] = useState(state.selectedNetwork?.color ?? PRESET_COLORS[0]);
  const [netPwd, setNetPwd] = useState('');

  useEffect(() => {
    setName(state.customName);
    setPriority(state.priority);
    setLimit(state.limit);
    setDisableLimit(state.disableLimit);
    setSurgeMode(state.surgeMode);
    setForcedLoading(state.forcedLoading);
  }, [state.customName, state.priority, state.limit, state.disableLimit, state.surgeMode, state.forcedLoading]);

  useEffect(() => {
    setNetName(state.selectedNetwork?.name ?? '');
    setNetSec(state.selectedNetwork?.security ?? 'PRIVATE');
    setNetColor(state.selectedNetwork?.color ?? PRESET_COLORS[0]);
    setNetPwd('');
  }, [state.selectedNetwork?.id, state.selectedNetwork?.name, state.selectedNetwork?.security, state.selectedNetwork?.color]);

  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  useEffect(() => {
    if (tab !== 'connections' && tab !== 'stats' && tab !== 'members') return;
    const timer = window.setInterval(() => {
      void onActionRef.current('flux.state', { x: state.pos.x, y: state.pos.y, z: state.pos.z });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [tab, state.pos.x, state.pos.y, state.pos.z]);

  const basePos = { x: state.pos.x, y: state.pos.y, z: state.pos.z };
  const selNet = state.selectedNetwork;
  const accent = selNet ? colorHex(selNet.color) : '#38bdf8';

  const saveDevice = () =>
    onAction('flux.configureDevice', {
      ...basePos,
      customName: name.trim(),
      priority,
      limit,
      disableLimit,
      surgeMode,
      forcedLoading,
    });

  const toggleWirelessBit = (bit: number) => {
    if (!state.wireless) return;
    const nextMode = state.wireless.mode ^ bit;
    void onAction('flux.setWireless', {
      ...basePos,
      mode: nextMode,
      networkId: state.networkId > 0 ? state.networkId : state.wireless.networkId,
    });
  };

  const applyNetSettings = () => {
    if (!selNet) return;
    void onAction('flux.editNetwork', {
      ...basePos,
      networkId: selNet.id,
      name: netName.trim(),
      color: netColor,
      security: netSec,
      ...(netSec === 'ENCRYPTED' && netPwd ? { password: netPwd } : {}),
    });
  };

  const memberAction = (member: FluxNetworkMember, action: 'SET_USER' | 'SET_ADMIN' | 'REMOVE' | 'TRANSFER') => {
    if (!selNet) return;
    void onAction('flux.memberAction', {
      ...basePos,
      networkId: selNet.id,
      targetUuid: member.uuid,
      action,
    });
  };

  const realTabs: Array<{ key: FluxRealTab; label: string }> = [
    { key: 'device', label: '设备配置' },
    { key: 'networks', label: `网络列表 (${state.networks.length})` },
    { key: 'wireless', label: '无线充电' },
    { key: 'connections', label: `网络连接 (${selNet?.connectionCount ?? 0})` },
    { key: 'stats', label: '网络统计' },
    { key: 'members', label: `网络成员 (${selNet?.members?.length ?? selNet?.memberCount ?? 0})` },
    { key: 'settings', label: '网络设置' },
  ];

  return (
    <FloatingWindow
      windowId={winId}
      x={x}
      y={y}
      zIndex={zIndex}
      width={500}
      className="flux-float-win"
      onClose={onClose}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <ItemBadge id={state.blockId} size={20} disableTooltip />
          <span>{state.customName || DEVICE_LABEL[state.deviceType] || '通量网络设备'}</span>
          {selNet && (
            <span
              className="pill"
              style={{
                borderColor: accent,
                color: accent,
                background: `${accent}1f`,
              }}
            >
              ● {selNet.name}
            </span>
          )}
        </span>
      }
      subtitle={`${DEVICE_LABEL[state.deviceType] ?? state.deviceType} · (${state.pos.x}, ${state.pos.y}, ${state.pos.z}) · 瞬时 ${formatCount(state.change)} FE/t`}
    >
      <div className="tab-row compact" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
        {realTabs.map((t) => (
          <button
            key={t.key}
            className={`tab-btn ${tab === t.key ? 'active' : ''}`}
            style={{ flex: '0 0 auto', fontSize: 11, padding: '4px 7px' }}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
        <div style={{ flex: 1 }} />
        <button className="mini-btn" onClick={() => void onAction('flux.state', basePos)} title="刷新设备状态">
          ↻
        </button>
      </div>

      {tab === 'device' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
          <label className="login-field">
            <span>自定义名称</span>
            <input className="text-input sm" maxLength={24} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <label className="login-field">
              <span>传输优先级 (-9999 ~ 9999)</span>
              <input
                className="text-input sm"
                type="number"
                value={priority}
                onChange={(e) => setPriority(Number(e.target.value) || 0)}
              />
            </label>
            <label className="login-field">
              <span>传输限速 (FE/t)</span>
              <input
                className="text-input sm"
                type="number"
                min={0}
                value={limit}
                disabled={disableLimit}
                onChange={(e) => setLimit(Math.max(0, Number(e.target.value) || 0))}
              />
            </label>
          </div>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', padding: '4px 2px', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <FluxWebSwitch
                checked={disableLimit}
                onChange={() => setDisableLimit(!disableLimit)}
                accent={accent}
                ariaLabel="解除限速"
              />
              <span>解除限速 (Bypass Limit)</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <FluxWebSwitch
                checked={surgeMode}
                onChange={() => setSurgeMode(!surgeMode)}
                accent={accent}
                ariaLabel="电涌模式"
              />
              <span>电涌模式 (Surge)</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <FluxWebSwitch
                checked={forcedLoading}
                onChange={() => setForcedLoading(!forcedLoading)}
                accent={accent}
                ariaLabel="强制加载区块"
              />
              <span>强制加载区块</span>
            </div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
            <span className="panel-sub">
              缓存能量：{formatCount(state.buffer)} FE · 速率：{formatCount(state.change)} FE/t
            </span>
            <button className="primary-btn sm" onClick={() => void saveDevice()}>
              保存设备设置
            </button>
          </div>
        </div>
      )}

      {tab === 'networks' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 190, overflowY: 'auto' }}>
            {state.networks.length === 0 ? (
              <div className="empty-hint">暂无通量网络，可在下方新建</div>
            ) : (
              state.networks.map((net) => {
                const isSelected = net.id === state.networkId;
                const c = colorHex(net.color);
                const isEditing = editingNetId === net.id;
                return (
                  <div
                    key={net.id}
                    style={{
                      padding: '6px 9px',
                      borderRadius: 7,
                      border: `1px solid ${isSelected ? c : 'rgba(148,163,184,0.2)'}`,
                      background: isSelected ? `${c}1a` : 'rgba(15,23,42,0.55)',
                      fontSize: 12,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ width: 10, height: 10, borderRadius: '50%', background: c, flexShrink: 0 }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 600 }}>
                          {net.name}{' '}
                          <span className="panel-sub" style={{ fontWeight: 400 }}>
                            [{net.security === 'PUBLIC' ? '公开' : net.security === 'ENCRYPTED' ? '加密' : '私有'}] · {net.connectionCount} 设备
                          </span>
                        </div>
                      </div>
                      {isSelected ? (
                        <button
                          className="mini-btn"
                          onClick={() => void onAction('flux.selectNetwork', { ...basePos, networkId: -1 })}
                        >
                          断开
                        </button>
                      ) : (
                        <button
                          className="mini-btn accent"
                          onClick={() =>
                            void onAction('flux.selectNetwork', {
                              ...basePos,
                              networkId: net.id,
                              ...(net.security === 'ENCRYPTED' ? { password: joinPwd } : {}),
                            })
                          }
                        >
                          接入
                        </button>
                      )}
                      {net.isOwner && (
                        <>
                          <button
                            className="mini-btn"
                            onClick={() => {
                              if (isEditing) {
                                setEditingNetId(null);
                              } else {
                                setEditingNetId(net.id);
                                setEditNetName(net.name);
                                setEditNetColor(net.color);
                                setEditNetSec(net.security);
                                setEditNetPwd('');
                              }
                            }}
                          >
                            编辑
                          </button>
                          <button
                            className="mini-btn danger"
                            onClick={() => {
                              if (window.confirm(`确定删除通量网络「${net.name}」？`)) {
                                void onAction('flux.deleteNetwork', { ...basePos, networkId: net.id });
                              }
                            }}
                          >
                            删
                          </button>
                        </>
                      )}
                    </div>
                    {isEditing && (
                      <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid rgba(148,163,184,0.16)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <input className="text-input sm" value={editNetName} onChange={(e) => setEditNetName(e.target.value)} placeholder="网络名" />
                          <select className="text-input sm" value={editNetSec} onChange={(e) => setEditNetSec(e.target.value as FluxSecurityLevel)}>
                            <option value="PRIVATE">私有</option>
                            <option value="ENCRYPTED">加密</option>
                            <option value="PUBLIC">公开</option>
                          </select>
                        </div>
                        {editNetSec === 'ENCRYPTED' && (
                          <input className="text-input sm" type="password" value={editNetPwd} onChange={(e) => setEditNetPwd(e.target.value)} placeholder="新密码（留空不改）" />
                        )}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                          {PRESET_COLORS.map((col) => (
                            <button
                              key={col}
                              type="button"
                              onClick={() => setEditNetColor(col)}
                              style={{
                                width: 16,
                                height: 16,
                                borderRadius: '50%',
                                background: colorHex(col),
                                border: editNetColor === col ? '2px solid #fff' : '1px solid transparent',
                                cursor: 'pointer',
                              }}
                            />
                          ))}
                          <div style={{ flex: 1 }} />
                          <button
                            className="primary-btn sm"
                            onClick={() => {
                              void onAction('flux.editNetwork', {
                                ...basePos,
                                networkId: net.id,
                                name: editNetName.trim(),
                                color: editNetColor,
                                security: editNetSec,
                                ...(editNetPwd ? { password: editNetPwd } : {}),
                              });
                              setEditingNetId(null);
                            }}
                          >
                            保存
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {state.networks.some((n) => n.security === 'ENCRYPTED' && n.id !== state.networkId) && (
            <input
              className="text-input sm"
              type="password"
              placeholder="接入加密网络密码（如有）"
              value={joinPwd}
              onChange={(e) => setJoinPwd(e.target.value)}
            />
          )}

          <div style={{ paddingTop: 8, borderTop: '1px solid rgba(148,163,184,0.2)', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="panel-sub" style={{ fontWeight: 600 }}>新建通量网络</div>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="text-input sm"
                style={{ flex: 1 }}
                maxLength={24}
                placeholder="网络名称…"
                value={newNetName}
                onChange={(e) => setNewNetName(e.target.value)}
              />
              <select
                className="text-input sm"
                value={newNetSec}
                onChange={(e) => setNewNetSec(e.target.value as FluxSecurityLevel)}
              >
                <option value="PRIVATE">私有</option>
                <option value="ENCRYPTED">加密</option>
                <option value="PUBLIC">公开</option>
              </select>
            </div>
            {newNetSec === 'ENCRYPTED' && (
              <input
                className="text-input sm"
                type="password"
                placeholder="设置加密密码"
                value={newNetPwd}
                onChange={(e) => setNewNetPwd(e.target.value)}
              />
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {PRESET_COLORS.map((col) => (
                <button
                  key={col}
                  type="button"
                  onClick={() => setNewNetColor(col)}
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: '50%',
                    background: colorHex(col),
                    border: newNetColor === col ? '2px solid #fff' : '1px solid transparent',
                    cursor: 'pointer',
                  }}
                />
              ))}
              <div style={{ flex: 1 }} />
              <button
                className="primary-btn sm"
                disabled={!newNetName.trim()}
                onClick={() => {
                  void onAction('flux.createNetwork', {
                    ...basePos,
                    name: newNetName.trim(),
                    color: newNetColor,
                    security: newNetSec,
                    password: newNetPwd,
                  });
                  setNewNetName('');
                  setNewNetPwd('');
                }}
              >
                + 创建并接入
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === 'wireless' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
          {!state.wireless ? (
            <div className="empty-hint">未读取到玩家无线充电数据</div>
          ) : (
            <>
              <div className="panel-sub">
                无线充电将从当前设备绑定的网络向你的随身装备补充 FE。
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 6 }}>
                {WIRELESS_BITS.map((b) => (
                  <div
                    key={b.key}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '6px 8px',
                      borderRadius: 6,
                      background: 'rgba(15,23,42,0.55)',
                      border: '1px solid rgba(148,163,184,0.18)',
                    }}
                  >
                    <FluxWebSwitch
                      checked={Boolean(state.wireless?.[b.key])}
                      onChange={() => toggleWirelessBit(b.bit)}
                      accent={accent}
                      size={0.85}
                      ariaLabel={b.label}
                    />
                    <span>{b.label}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'connections' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
          {!selNet ? (
            <div className="empty-hint">当前设备尚未接入任何通量网络</div>
          ) : (
            <>
              <div className="panel-sub" style={{ fontWeight: 600 }}>
                已连接设备 ({selNet.connections?.length ?? 0}) · 点击设备展开详细 IO 数据
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 300, overflowY: 'auto' }}>
                {(selNet.connections ?? []).length === 0 ? (
                  <div className="empty-hint">该网络暂无连接设备</div>
                ) : (
                  (selNet.connections ?? []).map((c) => {
                    const key = connKey(c);
                    const expanded = expandedConn === key;
                    const input = c.deviceType === 'PLUG' || c.deviceType === 'STORAGE' ? Math.max(0, c.change) : 0;
                    const output = c.deviceType === 'POINT' || c.deviceType === 'STORAGE' ? Math.max(0, -c.change) : 0;
                    return (
                      <div
                        key={key}
                        style={{
                          borderRadius: 6,
                          background: 'rgba(15,23,42,0.52)',
                          border: `1px solid ${expanded ? accent : 'rgba(148,163,184,0.14)'}`,
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setExpandedConn(expanded ? null : key)}
                          style={{
                            width: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            padding: '5px 8px',
                            background: 'transparent',
                            border: 'none',
                            color: 'inherit',
                            cursor: 'pointer',
                            textAlign: 'left',
                            fontSize: 12,
                          }}
                        >
                          <span className="tag-chip" style={{ fontSize: 10 }}>{c.deviceType}</span>
                          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {c.customName || `(${c.pos.x}, ${c.pos.y}, ${c.pos.z})`}
                          </span>
                          <span style={{ color: c.change >= 0 ? '#4ade80' : '#fbbf24' }}>
                            {c.change >= 0 ? '+' : ''}{fluxEnergy(c.change, true)}
                          </span>
                          <span style={{ fontSize: 10, color: c.chunkLoaded ? '#4ade80' : '#94a3b8' }}>
                            {c.forcedLoading ? '常加载' : c.chunkLoaded ? '在线' : '卸载'}
                          </span>
                          <span style={{ fontSize: 10, color: '#94a3b8' }}>{expanded ? '▾' : '▸'}</span>
                        </button>
                        {expanded && (
                          <div
                            style={{
                              padding: '6px 8px',
                              borderTop: '1px solid rgba(148,163,184,0.14)',
                              display: 'grid',
                              gridTemplateColumns: '1fr 1fr',
                              gap: '4px 10px',
                              fontSize: 11,
                            }}
                          >
                            <div><span className="panel-sub">类型：</span>{DEVICE_LABEL[c.deviceType] ?? c.deviceType}</div>
                            <div><span className="panel-sub">坐标：</span>({c.pos.x}, {c.pos.y}, {c.pos.z}) · {c.dimension}</div>
                            <div><span className="panel-sub">输入：</span><b style={{ color: '#4ade80' }}>{fluxEnergy(input, true)}</b></div>
                            <div><span className="panel-sub">输出：</span><b style={{ color: '#fbbf24' }}>{fluxEnergy(output, true)}</b></div>
                            <div><span className="panel-sub">变化：</span>{fluxEnergy(c.change, true)}</div>
                            <div><span className="panel-sub">缓存：</span>{fluxEnergy(c.buffer)}</div>
                            <div><span className="panel-sub">优先级：</span>{c.priority}</div>
                            <div><span className="panel-sub">传输上限：</span>{c.limit > 0 ? fluxEnergy(c.limit, true) : '无限制'}</div>
                            <div><span className="panel-sub">区块：</span>{c.forcedLoading ? '强制加载' : c.chunkLoaded ? '已加载' : '未加载'}</div>
                            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                              <button
                                className="mini-btn danger"
                                onClick={() =>
                                  void onAction('flux.disconnectDevices', {
                                    ...basePos,
                                    targets: [{ x: c.pos.x, y: c.pos.y, z: c.pos.z }],
                                  })
                                }
                              >
                                断开该连接
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'stats' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
          {!selNet ? (
            <div className="empty-hint">当前设备尚未接入任何通量网络</div>
          ) : (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
                <div className="flux-stat-card">
                  <span className="panel-sub">输入点</span>
                  <b>{selNet.stats.plugCount}</b>
                </div>
                <div className="flux-stat-card">
                  <span className="panel-sub">接入点</span>
                  <b>{selNet.stats.pointCount}</b>
                </div>
                <div className="flux-stat-card">
                  <span className="panel-sub">存储器</span>
                  <b>{selNet.stats.storageCount}</b>
                </div>
                <div className="flux-stat-card">
                  <span className="panel-sub">控制器</span>
                  <b>{selNet.stats.controllerCount}</b>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 6 }}>
                <div className="flux-stat-card">
                  <span className="panel-sub">输入 / 输出</span>
                  <span>
                    <b style={{ color: '#4ade80' }}>{fluxEnergy(selNet.stats.energyInput, true)}</b> /{' '}
                    <b style={{ color: '#fbbf24' }}>{fluxEnergy(selNet.stats.energyOutput, true)}</b>
                  </span>
                </div>
                <div className="flux-stat-card">
                  <span className="panel-sub">网络缓存</span>
                  <b>{fluxEnergy(selNet.stats.totalBuffer)}</b>
                </div>
                <div className="flux-stat-card">
                  <span className="panel-sub">网络能量</span>
                  <b>{fluxEnergy(selNet.stats.totalEnergy)}</b>
                </div>
                <div className="flux-stat-card">
                  <span className="panel-sub">平均 Tick</span>
                  <b>{selNet.stats.avgTickMicro} µs</b>
                </div>
              </div>
              <FluxEnergyGraph values={selNet.stats.energyChange ?? []} />
            </>
          )}
        </div>
      )}

      {tab === 'members' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
          {!selNet ? (
            <div className="empty-hint">当前设备尚未接入任何通量网络</div>
          ) : (
            (() => {
              const members = [...(selNet.members ?? [])].sort((a, b) => {
                const rank = (ACCESS_RANK[a.access] ?? 9) - (ACCESS_RANK[b.access] ?? 9);
                return rank !== 0 ? rank : a.name.localeCompare(b.name);
              });
              return (
                <>
                  <div className="panel-sub" style={{ fontWeight: 600 }}>
                    网络成员 ({members.length}) · 我的权限：{selNet.isOwner ? '所有者' : '用户'}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 300, overflowY: 'auto' }}>
                    {members.length === 0 ? (
                      <div className="empty-hint">暂无成员数据</div>
                    ) : (
                      members.map((m) => {
                        const expanded = expandedMember === m.uuid;
                        return (
                          <div
                            key={m.uuid}
                            style={{
                              borderRadius: 6,
                              background: 'rgba(15,23,42,0.52)',
                              border: `1px solid ${expanded ? accent : 'rgba(148,163,184,0.14)'}`,
                            }}
                          >
                            <button
                              type="button"
                              onClick={() => setExpandedMember(expanded ? null : m.uuid)}
                              style={{
                                width: '100%',
                                display: 'flex',
                                alignItems: 'center',
                                gap: 8,
                                padding: '5px 8px',
                                background: 'transparent',
                                border: 'none',
                                color: 'inherit',
                                cursor: 'pointer',
                                textAlign: 'left',
                                fontSize: 12,
                              }}
                            >
                              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {m.name}
                              </span>
                              <span style={{ color: accessColor(m.access), fontSize: 11 }}>
                                {ACCESS_LABEL[m.access] ?? m.access}
                              </span>
                              <span style={{ fontSize: 10, color: '#94a3b8' }}>{expanded ? '▾' : '▸'}</span>
                            </button>
                            {expanded && (
                              <div
                                style={{
                                  padding: '6px 8px',
                                  borderTop: '1px solid rgba(148,163,184,0.14)',
                                  display: 'flex',
                                  flexWrap: 'wrap',
                                  gap: 6,
                                  alignItems: 'center',
                                }}
                              >
                                <span className="panel-sub" style={{ width: '100%', fontSize: 10 }}>UUID: {m.uuid}</span>
                                <button className="mini-btn" onClick={() => memberAction(m, 'SET_USER')}>设为用户</button>
                                <button className="mini-btn" onClick={() => memberAction(m, 'SET_ADMIN')}>设为管理员</button>
                                <button className="mini-btn danger" onClick={() => memberAction(m, 'REMOVE')}>撤销成员权限</button>
                                <button className="mini-btn" onClick={() => memberAction(m, 'TRANSFER')}>转让所有权</button>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              );
            })()
          )}
        </div>
      )}

      {tab === 'settings' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
          {!selNet ? (
            <div className="empty-hint">当前设备尚未接入任何通量网络</div>
          ) : (
            <>
              <label className="login-field">
                <span>网络名称</span>
                <input className="text-input sm" maxLength={24} value={netName} onChange={(e) => setNetName(e.target.value)} />
              </label>
              <label className="login-field">
                <span>安全等级</span>
                <select className="text-input sm" value={netSec} onChange={(e) => setNetSec(e.target.value as FluxSecurityLevel)}>
                  <option value="PRIVATE">私有</option>
                  <option value="ENCRYPTED">加密</option>
                  <option value="PUBLIC">公开</option>
                </select>
              </label>
              {netSec === 'ENCRYPTED' && (
                <label className="login-field">
                  <span>新密码</span>
                  <input
                    className="text-input sm"
                    type="password"
                    maxLength={16}
                    value={netPwd}
                    onChange={(e) => setNetPwd(e.target.value)}
                    placeholder="留空则不修改"
                  />
                </label>
              )}
              <div>
                <span className="panel-sub">网络颜色</span>
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 4 }}>
                  {PRESET_COLORS.map((col) => (
                    <button
                      key={col}
                      type="button"
                      title={colorHex(col)}
                      onClick={() => setNetColor(col)}
                      style={{
                        width: 20,
                        height: 20,
                        borderRadius: 4,
                        background: colorHex(col),
                        border: `2px solid ${netColor === col ? '#ffffff' : 'rgba(15,23,42,0.6)'}`,
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    />
                  ))}
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                <button
                  className="mini-btn danger"
                  onClick={() => {
                    if (window.confirm(`确定删除通量网络「${selNet.name}」？`)) {
                      void onAction('flux.deleteNetwork', { ...basePos, networkId: selNet.id });
                    }
                  }}
                >
                  删除网络
                </button>
                <button className="primary-btn sm" onClick={applyNetSettings}>
                  应用设置
                </button>
              </div>
            </>
          )}
        </div>
      )}

    </FloatingWindow>
  );
}
