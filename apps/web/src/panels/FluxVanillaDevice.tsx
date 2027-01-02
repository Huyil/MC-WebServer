import { useEffect, useRef, useState } from 'react';
import type {
  FluxConnectionSummary,
  FluxDeviceState,
  FluxNetworkMember,
  FluxNetworkSummary,
  FluxSecurityLevel,
} from '@wmp/protocol';
import { useGameStore } from '../store/gameStore';
import { VanillaWindow } from '../components/VanillaWindow';
import { VanillaGui, type VanillaGuiIcon, type VanillaGuiLabel } from '../components/VanillaGui';
import { ItemBadge } from '../components/ItemBadge';
import { FLUX_PANEL } from '../lib/guiLayouts';
import { clientAssets } from '../lib/assets';
import { FluxWebSwitch } from '../components/FluxWebSwitch';

const MC_FONT = "'Minecraft', ui-monospace, 'Segoe UI', monospace";

const DEVICE_LABEL: Record<string, string> = {
  PLUG: '通量输入点',
  POINT: '通量接入点',
  STORAGE: '通量存储器',
  CONTROLLER: '通量网络控制器',
};

type FluxTab =
  | 'home'
  | 'selection'
  | 'wireless'
  | 'connections'
  | 'stats'
  | 'members'
  | 'settings'
  | 'create';

const TABS: Array<{ key: FluxTab; ordinal: number; label: string }> = [
  { key: 'home', ordinal: 0, label: '主页' },
  { key: 'selection', ordinal: 1, label: '网络选择' },
  { key: 'wireless', ordinal: 2, label: '无线充能' },
  { key: 'connections', ordinal: 3, label: '网络连接' },
  { key: 'stats', ordinal: 4, label: '网络统计' },
  { key: 'members', ordinal: 5, label: '网络成员' },
  { key: 'settings', ordinal: 6, label: '网络设置' },
  { key: 'create', ordinal: 7, label: '创建新网络' },
];

const FLUX_COLORS = [
  0x295e8a, 0x343477, 0x582a72, 0x882d60, 0xaa3939, 0xaa6f39, 0xc6b900,
  0x609732, 0x87cefa, 0x86608e, 0xf08080, 0xffc0cb, 0xffdab9, 0xeedc82,
];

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

function colorHex(c: number): string {
  return `#${(c & 0xffffff).toString(16).padStart(6, '0')}`;
}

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

function deviceBlockId(type: string): string {
  switch (type) {
    case 'PLUG':
      return 'fluxnetworks:flux_plug';
    case 'POINT':
      return 'fluxnetworks:flux_point';
    case 'STORAGE':
      return 'fluxnetworks:basic_flux_storage';
    default:
      return 'fluxnetworks:flux_controller';
  }
}

function connectionChangeLabel(type: string, change: number): string {
  if (type === 'PLUG') return `输入: ${fluxEnergy(change, true)}`;
  if (type === 'POINT') return `输出: ${fluxEnergy(change, true)}`;
  if (type === 'STORAGE') return `${change >= 0 ? '充能' : '放电'}: ${fluxEnergy(Math.abs(change), true)}`;
  return `变化: ${fluxEnergy(change, true)}`;
}

function connKey(c: FluxConnectionSummary): string {
  return `${c.pos.x},${c.pos.y},${c.pos.z}`;
}

function FluxSwitch({
  x,
  y,
  checked,
  accent,
  scale,
  onChange,
  ariaLabel,
}: {
  x: number;
  y: number;
  checked: boolean;
  accent: string;
  scale: number;
  iconUrl?: string | null;
  onChange: () => void;
  ariaLabel: string;
}) {
  return (
    <FluxWebSwitch
      checked={checked}
      onChange={onChange}
      accent={accent}
      size={scale * 0.5}
      ariaLabel={ariaLabel}
      style={{ position: 'absolute', left: x * scale, top: y * scale, zIndex: 4 }}
    />
  );
}

function fluxButtonStyle(
  color: string,
  scale: number,
  extra: React.CSSProperties = {},
): React.CSSProperties {
  return {
    position: 'absolute',
    boxSizing: 'border-box',
    background: 'rgba(0,0,0,0.58)',
    color,
    border: `${Math.max(1, Math.round(scale * 0.5))}px solid ${color}`,
    borderRadius: 2 * scale,
    fontFamily: MC_FONT,
    fontSize: 7 * scale,
    lineHeight: 1,
    cursor: 'pointer',
    padding: 0,
    textAlign: 'center',
    outline: 'none',
    zIndex: 7,
    ...extra,
  };
}

function fluxInputStyle(scale: number, extra: React.CSSProperties = {}): React.CSSProperties {
  return {
    position: 'absolute',
    boxSizing: 'border-box',
    background: 'rgba(0,0,0,0.35)',
    color: '#ffffff',
    border: 'none',
    outline: 'none',
    padding: `0 ${2 * scale}px`,
    fontFamily: MC_FONT,
    fontSize: 7 * scale,
    lineHeight: 1,
    zIndex: 4,
    ...extra,
  };
}

function fluxBoxStyle(
  accent: string,
  scale: number,
  left: number,
  top: number,
  width: number,
  height = 12,
): React.CSSProperties {
  return {
    position: 'absolute',
    boxSizing: 'border-box',
    left: left * scale,
    top: top * scale,
    width: width * scale,
    height: height * scale,
    border: `${Math.max(1, Math.round(scale * 0.5))}px solid ${accent}`,
    background: 'rgba(0,0,0,0.35)',
    borderRadius: 1 * scale,
    pointerEvents: 'none',
    zIndex: 3,
  };
}

function FluxVanillaCard({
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
  useGameStore((s) => s.assetVersion);
  const defaultScale = useGameStore((s) => s.vanillaGuiScale);
  const ownScale = useGameStore((s) => s.vanillaWindowScales[winId]);
  const scale = ownScale ?? defaultScale;
  const iconUrl = clientAssets.getGuiTextureUrl(FLUX_PANEL.icon);
  const frameUrl = clientAssets.getGuiTextureUrl(FLUX_PANEL.frame);

  const [tab, setTab] = useState<FluxTab>('home');
  const [name, setName] = useState(state.customName);
  const [priority, setPriority] = useState(state.priority);
  const [limit, setLimit] = useState(state.limit);
  const [disableLimit, setDisableLimit] = useState(state.disableLimit);
  const [surgeMode, setSurgeMode] = useState(state.surgeMode);
  const [forcedLoading, setForcedLoading] = useState(state.forcedLoading);

  const [page, setPage] = useState(0);
  const [connPage, setConnPage] = useState(0);
  const [memberPage, setMemberPage] = useState(0);
  const [connSelectionMode, setConnSelectionMode] = useState(false);
  const [selectedConns, setSelectedConns] = useState<Set<string>>(new Set());
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchPriority, setBatchPriority] = useState(0);
  const [batchLimit, setBatchLimit] = useState(800000);
  const [batchDisableLimit, setBatchDisableLimit] = useState(false);
  const [batchSurgeMode, setBatchSurgeMode] = useState(false);
  const [selectedMember, setSelectedMember] = useState<FluxNetworkMember | null>(null);
  const [connDetail, setConnDetail] = useState<FluxConnectionSummary | null>(null);

  const selNet = state.selectedNetwork ?? null;
  const [netName, setNetName] = useState(selNet?.name ?? '');
  const [netSecurity, setNetSecurity] = useState<FluxSecurityLevel>(selNet?.security ?? 'PRIVATE');
  const [netColor, setNetColor] = useState(selNet?.color ?? FLUX_COLORS[0]);
  const [netPassword, setNetPassword] = useState('');
  const [newName, setNewName] = useState('');
  const [newSecurity, setNewSecurity] = useState<FluxSecurityLevel>('PRIVATE');
  const [newColor, setNewColor] = useState(FLUX_COLORS[0]);
  const [newPassword, setNewPassword] = useState('');
  const [wirelessMode, setWirelessMode] = useState(state.wireless?.mode ?? 0);

  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;

  useEffect(() => {
    setName(state.customName);
    setPriority(state.priority);
    setLimit(state.limit);
    setDisableLimit(state.disableLimit);
    setSurgeMode(state.surgeMode);
    setForcedLoading(state.forcedLoading);
  }, [state.customName, state.priority, state.limit, state.disableLimit, state.surgeMode, state.forcedLoading]);

  useEffect(() => {
    setNetName(selNet?.name ?? '');
    setNetSecurity(selNet?.security ?? 'PRIVATE');
    setNetColor(selNet?.color ?? FLUX_COLORS[0]);
    setNetPassword('');
  }, [selNet?.id, selNet?.name, selNet?.security, selNet?.color]);

  useEffect(() => {
    setWirelessMode(state.wireless?.mode ?? 0);
  }, [state.wireless?.mode]);

  useEffect(() => {
    setConnDetail(null);
    setSelectedConns(new Set());
    setConnSelectionMode(false);
    setBatchOpen(false);
    setConnPage(0);
  }, [state.selectedNetwork?.id]);

  useEffect(() => {
    if (tab !== 'stats' && tab !== 'connections' && tab !== 'members' && tab !== 'selection') return;
    const timer = window.setInterval(() => {
      void onActionRef.current('flux.state', { x: state.pos.x, y: state.pos.y, z: state.pos.z });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [tab, state.pos.x, state.pos.y, state.pos.z]);

  const basePos = { x: state.pos.x, y: state.pos.y, z: state.pos.z };
  const accent = selNet ? colorHex(selNet.color) : '#38bdf8';
  const title = state.customName || DEVICE_LABEL[state.deviceType] || '通量网络设备';
  const networks = state.networks;
  const conns = selNet?.connections ?? [];
  const selectedConnList = conns.filter((c) => selectedConns.has(connKey(c)));

  const saveDevice = (
    patch: {
      customName?: string;
      priority?: number;
      limit?: number;
      disableLimit?: boolean;
      surgeMode?: boolean;
      forcedLoading?: boolean;
    } = {},
  ) => {
    void onAction('flux.configureDevice', {
      ...basePos,
      customName: patch.customName ?? name.trim(),
      priority: patch.priority ?? priority,
      limit: patch.limit ?? limit,
      disableLimit: patch.disableLimit ?? disableLimit,
      surgeMode: patch.surgeMode ?? surgeMode,
      forcedLoading: patch.forcedLoading ?? forcedLoading,
    });
  };

  const selectNetwork = (net: FluxNetworkSummary) => {
    let password: string | undefined;
    if (net.security === 'ENCRYPTED' && net.id !== state.networkId) {
      const input = window.prompt('请输入加密网络密码');
      if (input === null) return;
      password = input;
    }
    void onAction('flux.selectNetwork', {
      ...basePos,
      networkId: net.id === state.networkId ? -1 : net.id,
      ...(password ? { password } : {}),
    });
  };

  const disconnectSelected = () => {
    const targets = selectedConnList.map((c) => ({ x: c.pos.x, y: c.pos.y, z: c.pos.z }));
    if (targets.length === 0) return;
    void onAction('flux.disconnectDevices', { ...basePos, targets });
    setSelectedConns(new Set());
    setBatchOpen(false);
  };

  const applyBatch = () => {
    const targets = selectedConnList.map((c) => ({ x: c.pos.x, y: c.pos.y, z: c.pos.z }));
    if (targets.length === 0) return;
    void onAction('flux.batchConfigure', {
      ...basePos,
      targets,
      priority: batchPriority,
      limit: batchLimit,
      disableLimit: batchDisableLimit,
      surgeMode: batchSurgeMode,
    });
    setBatchOpen(false);
  };

  const memberAction = (member: FluxNetworkMember, action: 'SET_USER' | 'SET_ADMIN' | 'REMOVE' | 'TRANSFER') => {
    if (!selNet) return;
    void onAction('flux.memberAction', {
      ...basePos,
      networkId: selNet.id,
      targetUuid: member.uuid,
      action,
    });
    setSelectedMember(null);
  };

  const applyNetworkSettings = () => {
    if (!selNet) return;
    void onAction('flux.editNetwork', {
      ...basePos,
      networkId: selNet.id,
      name: netName.trim(),
      color: netColor,
      security: netSecurity,
      ...(netSecurity === 'ENCRYPTED' && netPassword ? { password: netPassword } : {}),
    });
  };

  const createNetwork = () => {
    if (!newName.trim()) return;
    void onAction('flux.createNetwork', {
      ...basePos,
      name: newName.trim(),
      color: newColor,
      security: newSecurity,
      password: newPassword,
    });
    setNewName('');
    setNewPassword('');
  };

  const labels: VanillaGuiLabel[] = [];
  const icons: VanillaGuiIcon[] = [];
  const children: React.ReactNode[] = [];

  const showNetworkBar =
    tab === 'home' || tab === 'selection' || tab === 'stats' || tab === 'members' || tab === 'settings' || tab === 'create';
  if (showNetworkBar) {
    icons.push({
      x: FLUX_PANEL.networkBar.x,
      y: FLUX_PANEL.networkBar.y,
      w: FLUX_PANEL.networkBar.w,
      h: FLUX_PANEL.networkBar.h,
      texture: FLUX_PANEL.icon,
      tint: accent,
      srcRect: { x: 0, y: 320, w: 270, h: 24 },
    });
    labels.push({
      x: 24,
      y: 10,
      text: selNet ? selNet.name : '未连接网络',
      color: '#ffffff',
      size: 0.78,
    });
  }

  if (tab === 'home') {
    const fieldY = [28, 45, 62];
    labels.push(
      { x: 20, y: fieldY[0] + 2, text: '名称:', color: accent, size: 0.65 },
      { x: 20, y: fieldY[1] + 2, text: '优先级:', color: accent, size: 0.65 },
      { x: 20, y: fieldY[2] + 2, text: '传输上限:', color: accent, size: 0.65 },
      { x: 30, y: 90, text: `输出: ${fluxEnergy(state.change, true)}`, color: '#ffffff', size: 0.75 },
      { x: 30, y: 100, text: `缓存: ${fluxEnergy(state.buffer)}`, color: '#ffffff', size: 0.75 },
      { x: 20, y: 120, text: '电涌模式', color: '#ffffff', size: 0.72 },
      { x: 20, y: 132, text: '绕过上限', color: '#ffffff', size: 0.72 },
      { x: 20, y: 144, text: '区块加载', color: '#ffffff', size: 0.72 },
    );
    children.push(
      <div key="name-box" style={fluxBoxStyle(accent, scale, 16, 28, 144)} />,
      <input
        key="name"
        value={name}
        maxLength={24}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => saveDevice({ customName: name.trim() })}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
        style={fluxInputStyle(scale, { left: 54 * scale, top: 28 * scale, width: 104 * scale, height: 12 * scale })}
      />,
      <div key="priority-box" style={fluxBoxStyle(accent, scale, 16, 45, 144)} />,
      <input
        key="priority"
        type="number"
        value={priority}
        onChange={(e) => setPriority(Number(e.target.value) || 0)}
        onBlur={() => saveDevice({ priority })}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
        style={fluxInputStyle(scale, { left: 54 * scale, top: 45 * scale, width: 104 * scale, height: 12 * scale })}
      />,
      <div key="limit-box" style={fluxBoxStyle(accent, scale, 16, 62, 144)} />,
      <input
        key="limit"
        type="number"
        min={0}
        value={limit}
        disabled={disableLimit}
        onChange={(e) => setLimit(Math.max(0, Number(e.target.value) || 0))}
        onBlur={() => saveDevice({ limit })}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
        style={fluxInputStyle(scale, {
          left: 54 * scale,
          top: 62 * scale,
          width: 104 * scale,
          height: 12 * scale,
          opacity: disableLimit ? 0.45 : 1,
        })}
      />,
      <div
        key="device-icon"
        style={{
          position: 'absolute',
          left: 10 * scale,
          top: 91 * scale,
          width: 16 * scale,
          height: 16 * scale,
          pointerEvents: 'none',
          zIndex: 3,
        }}
      >
        <ItemBadge id={state.blockId} size={16 * scale} disableTooltip disableScale />
      </div>,
      <FluxSwitch
        key="surge"
        x={140}
        y={120}
        checked={surgeMode}
        accent={accent}
        scale={scale}
        iconUrl={iconUrl}
        ariaLabel="电涌模式"
        onChange={() => {
          const next = !surgeMode;
          setSurgeMode(next);
          saveDevice({ surgeMode: next });
        }}
      />,
      <FluxSwitch
        key="disable"
        x={140}
        y={132}
        checked={disableLimit}
        accent={accent}
        scale={scale}
        iconUrl={iconUrl}
        ariaLabel="绕过上限"
        onChange={() => {
          const next = !disableLimit;
          setDisableLimit(next);
          saveDevice({ disableLimit: next });
        }}
      />,
      <FluxSwitch
        key="chunk"
        x={140}
        y={144}
        checked={forcedLoading}
        accent={accent}
        scale={scale}
        iconUrl={iconUrl}
        ariaLabel="区块加载"
        onChange={() => {
          const next = !forcedLoading;
          setForcedLoading(next);
          saveDevice({ forcedLoading: next });
        }}
      />,
    );
  }

  if (tab === 'selection') {
    const pageCount = Math.max(1, Math.ceil(networks.length / FLUX_PANEL.list.perPage));
    const safePage = Math.min(page, pageCount - 1);
    const pageNets = networks.slice(
      safePage * FLUX_PANEL.list.perPage,
      (safePage + 1) * FLUX_PANEL.list.perPage,
    );
    labels.push(
      { x: 19, y: 24, text: '分类方式: 智能', color: '#ffffff', size: 0.68 },
      { x: 158, y: 24, text: `总数: ${networks.length}`, color: '#ffffff', align: 'right', size: 0.68 },
      { x: 87, y: 157, text: `${safePage + 1}/${pageCount}`, color: '#ffffff', align: 'center', size: 0.68 },
    );
    icons.push({
      x: 142,
      y: 10,
      w: 8,
      h: 8,
      texture: FLUX_PANEL.icon,
      srcRect: { x: 0, y: 256, w: 64, h: 64 },
    });
    children.push(
      <button
        key="selection-disconnect-all"
        type="button"
        title="断开当前网络的全部连接"
        onClick={() => {
          const targets = conns.map((c) => ({ x: c.pos.x, y: c.pos.y, z: c.pos.z }));
          if (targets.length > 0) void onAction('flux.disconnectDevices', { ...basePos, targets });
        }}
        style={{
          position: 'absolute',
          left: 142 * scale,
          top: 10 * scale,
          width: 8 * scale,
          height: 8 * scale,
          background: 'transparent',
          border: 'none',
          cursor: 'pointer',
          padding: 0,
          zIndex: 4,
        }}
      />,
    );
    pageNets.forEach((net, i) => {
      const rowY = FLUX_PANEL.list.y + i * FLUX_PANEL.list.pitch;
      const c = colorHex(net.color);
      const isSelected = net.id === state.networkId;
      icons.push({
        x: FLUX_PANEL.list.x,
        y: rowY,
        w: FLUX_PANEL.list.w,
        h: FLUX_PANEL.list.h,
        texture: FLUX_PANEL.icon,
        tint: accent,
        srcRect: { x: 0, y: 352, w: 292, h: 24 },
      });
      labels.push({
        x: 19,
        y: rowY + 2,
        text: net.name,
        color: isSelected ? c : '#ffffff',
        size: 0.65,
      });
      if (net.security !== 'PUBLIC') {
        icons.push({
          x: FLUX_PANEL.list.x + 133,
          y: rowY + 1,
          w: 10,
          h: 10,
          texture: FLUX_PANEL.icon,
          srcRect: { x: 384, y: 256, w: 64, h: 64 },
        });
      }
      if (isSelected) {
        children.push(
          <div
            key={`sel-left-${net.id}`}
            style={{
              position: 'absolute',
              left: (FLUX_PANEL.list.x - 2) * scale,
              top: rowY * scale,
              width: 2 * scale,
              height: 12 * scale,
              background: '#ffffff',
              pointerEvents: 'none',
              zIndex: 2,
            }}
          />,
          <div
            key={`sel-right-${net.id}`}
            style={{
              position: 'absolute',
              left: (FLUX_PANEL.list.x + 147) * scale,
              top: rowY * scale,
              width: 2 * scale,
              height: 12 * scale,
              background: '#ffffff',
              pointerEvents: 'none',
              zIndex: 2,
            }}
          />,
        );
      }
      children.push(
        <button
          key={`net-${net.id}`}
          type="button"
          title={isSelected ? '点击断开该网络' : '点击接入该网络'}
          onClick={() => selectNetwork(net)}
          style={{
            position: 'absolute',
            left: FLUX_PANEL.list.x * scale,
            top: rowY * scale,
            width: FLUX_PANEL.list.w * scale,
            height: FLUX_PANEL.list.h * scale,
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            padding: 0,
            zIndex: 4,
          }}
        />,
      );
    });
    children.push(
      <button
        key="selection-page"
        type="button"
        title="点击翻页"
        onClick={() => setPage((safePage + 1) % pageCount)}
        style={{
          position: 'absolute',
          left: 14 * scale,
          top: 157 * scale,
          width: 148 * scale,
          height: 6 * scale,
          background: 'transparent',
          border: 'none',
          cursor: 'pointer',
          padding: 0,
          zIndex: 4,
        }}
      />,
    );
  }

  if (tab === 'wireless') {
    labels.push(
      { x: 88, y: 10, text: '无线充能', color: '#ffffff', align: 'center', size: 0.8 },
      { x: 20, y: 148, text: '开启无线充能', color: '#ffffff', size: 0.72 },
      {
        x: 88,
        y: 158,
        text:
          state.wireless && state.wireless.networkId === state.networkId
            ? '无线充能生效'
            : '无线充能无效',
        color: '#ffffff',
        align: 'center',
        size: 0.65,
      },
    );
    const w = state.wireless;
    if (!w) {
      labels.push({ x: 86, y: 80, text: '无法读取无线充能数据', color: '#ffffff', align: 'center', size: 0.75 });
    } else {
      const invSrc = 'fluxnetworks:textures/gui/inventory_configuration.png';
      const invButtons: Array<{
        key: string;
        bit: number;
        x: number;
        y: number;
        w: number;
        h: number;
        u: number;
        v: number;
        title: string;
      }> = [
        { key: 'armor', bit: 1 << 4, x: 24, y: 28, w: 52, h: 16, u: 0, v: 160, title: '盔甲槽' },
        { key: 'curios', bit: 1 << 5, x: 100, y: 28, w: 52, h: 16, u: 0, v: 160, title: '饰品槽' },
        { key: 'inventory', bit: 1 << 6, x: 32, y: 52, w: 112, h: 40, u: 0, v: 0, title: '背包' },
        { key: 'hotbar', bit: 1 << 3, x: 32, y: 100, w: 112, h: 16, u: 224, v: 0, title: '快捷栏' },
        { key: 'mainHand', bit: 1 << 1, x: 136, y: 124, w: 16, h: 16, u: 104, v: 160, title: '主手' },
        { key: 'offHand', bit: 1 << 2, x: 24, y: 124, w: 16, h: 16, u: 104, v: 160, title: '副手' },
      ];
      for (const b of invButtons) {
        const on = (wirelessMode & b.bit) !== 0;
        icons.push({
          x: b.x,
          y: b.y,
          w: b.w,
          h: b.h,
          texture: invSrc,
          srcRect: { x: b.u, y: b.v + (on ? b.h * 2 : 0), w: b.w * 2, h: b.h * 2 },
        });
        children.push(
          <button
            key={`wireless-${b.key}`}
            type="button"
            title={b.title}
            onClick={() => setWirelessMode((m) => m ^ b.bit)}
            style={{
              position: 'absolute',
              left: b.x * scale,
              top: b.y * scale,
              width: b.w * scale,
              height: b.h * scale,
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              padding: 0,
              zIndex: 4,
            }}
          />,
        );
      }
      children.push(
        <FluxSwitch
          key="wireless-enable"
          x={140}
          y={148}
          checked={(wirelessMode & 1) !== 0}
          accent={accent}
          scale={scale}
          iconUrl={iconUrl}
          ariaLabel="开启无线充能"
          onChange={() => setWirelessMode((m) => m ^ 1)}
        />,
        <button
          key="wireless-apply"
          type="button"
          onClick={() =>
            void onAction('flux.setWireless', {
              ...basePos,
              mode: wirelessMode,
              networkId: state.networkId > 0 ? state.networkId : w.networkId,
            })
          }
          style={fluxButtonStyle(accent, scale, {
            left: 64 * scale,
            top: 126 * scale,
            width: 48 * scale,
            height: 12 * scale,
            fontSize: 6.5 * scale,
          })}
        >
          应用
        </button>,
      );
    }
  }

  if (tab === 'connections') {
    if (!selNet) {
      labels.push({ x: 86, y: 80, text: '未选择网络', color: '#ffffff', align: 'center', size: 0.8 });
      children.push(
        <button
          key="go-selection"
          type="button"
          onClick={() => setTab('selection')}
          style={fluxButtonStyle(accent, scale, {
            left: 40 * scale,
            top: 100 * scale,
            width: 92 * scale,
            height: 14 * scale,
          })}
        >
          前往网络选择
        </button>,
      );
    } else {
      const connPageCount = Math.max(1, Math.ceil(conns.length / 7));
      const safeConnPage = Math.min(connPage, connPageCount - 1);
      const pageConns = conns.slice(safeConnPage * 7, (safeConnPage + 1) * 7);
      if (connSelectionMode) {
        labels.push(
          { x: 20, y: 10, text: '已选择', color: '#ffffff', size: 0.68 },
          { x: 46, y: 10, text: `${selectedConnList.length} 个项目`, color: '#67e8f9', size: 0.68 },
        );
      } else {
        labels.push({ x: 19, y: 10, text: '分类方式: 智能', color: '#ffffff', size: 0.68 });
      }
      if (!connDetail) {
        labels.push({
          x: 87,
          y: 157,
          text: `${safeConnPage + 1}/${connPageCount}`,
          color: '#ffffff',
          align: 'center',
          size: 0.68,
        });
      }
      icons.push(
        {
          x: 146,
          y: 9,
          w: 10,
          h: 10,
          texture: FLUX_PANEL.icon,
          srcRect: { x: 128, y: 256, w: 64, h: 64 },
        },
        {
          x: 118,
          y: 9,
          w: 10,
          h: 10,
          texture: FLUX_PANEL.icon,
          srcRect: { x: 192, y: 256, w: 64, h: 64 },
        },
        {
          x: 132,
          y: 9,
          w: 10,
          h: 10,
          texture: FLUX_PANEL.icon,
          srcRect: { x: 0, y: 256, w: 64, h: 64 },
        },
      );
      children.push(
        <button
          key="conn-multiselect"
          type="button"
          title={connSelectionMode ? '清除选择' : '全选当前网络连接'}
          onClick={() => {
            if (!connSelectionMode) {
              setConnSelectionMode(true);
              setConnDetail(null);
              setSelectedConns(new Set(conns.map(connKey)));
            } else {
              setConnSelectionMode(false);
              setSelectedConns(new Set());
              setBatchOpen(false);
            }
          }}
          style={{
            position: 'absolute',
            left: 146 * scale,
            top: 9 * scale,
            width: 10 * scale,
            height: 10 * scale,
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            padding: 0,
            zIndex: 5,
          }}
        />,
        <button
          key="conn-edit"
          type="button"
          title="批量编辑已选连接点"
          onClick={() => {
            if (selectedConnList.length === 0) return;
            setBatchPriority(selectedConnList[0].priority);
            setBatchLimit(selectedConnList[0].limit);
            setBatchDisableLimit(false);
            setBatchSurgeMode(false);
            setBatchOpen(true);
          }}
          style={{
            position: 'absolute',
            left: 118 * scale,
            top: 9 * scale,
            width: 10 * scale,
            height: 10 * scale,
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            padding: 0,
            zIndex: 5,
          }}
        />,
        <button
          key="conn-disconnect"
          type="button"
          title="断开已选连接点"
          onClick={disconnectSelected}
          style={{
            position: 'absolute',
            left: 132 * scale,
            top: 9 * scale,
            width: 10 * scale,
            height: 10 * scale,
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            padding: 0,
            zIndex: 5,
          }}
        />,
      );
      const expandedKey = connDetail ? connKey(connDetail) : null;
      const expandedIndex = expandedKey ? pageConns.findIndex((c) => connKey(c) === expandedKey) : -1;
      const orderedConns =
        expandedIndex > 2
          ? [pageConns[expandedIndex], ...pageConns.filter((_, idx) => idx !== expandedIndex)]
          : pageConns;
      const DRAWER_H = 76;
      let cursorY = 22;
      orderedConns.forEach((c) => {
        const key = connKey(c);
        const selected = selectedConns.has(key);
        const expanded = expandedKey === key;
        const rowY = cursorY;
        if (rowY + 18 > 156) return;
        icons.push({
          x: 15,
          y: rowY,
          w: 146,
          h: 18,
          texture: FLUX_PANEL.icon,
          tint: accent,
          srcRect: { x: 0, y: 384, w: 292, h: 36 },
        });
        children.push(
          <div
            key={`conn-icon-${key}`}
            style={{
              position: 'absolute',
              left: 18 * scale,
              top: (rowY + 1) * scale,
              width: 16 * scale,
              height: 16 * scale,
              pointerEvents: 'none',
              zIndex: 3,
            }}
          >
            <ItemBadge id={deviceBlockId(c.deviceType)} size={16 * scale} disableTooltip disableScale />
          </div>,
        );
        labels.push(
          {
            x: 38,
            y: rowY + 2,
            text: c.customName || DEVICE_LABEL[c.deviceType] || c.deviceType,
            color: selected || expanded ? accent : '#ffffff',
            size: 0.65,
          },
          {
            x: 38,
            y: rowY + 10,
            text: connectionChangeLabel(c.deviceType, c.change),
            color: '#cfe0ff',
            size: 0.52,
          },
        );
        if (selected || expanded) {
          children.push(
            <div
              key={`conn-sel-${key}`}
              style={{
                position: 'absolute',
                left: 15 * scale,
                top: rowY * scale,
                width: 146 * scale,
                height: 18 * scale,
                border: `${Math.max(1, Math.round(scale * 0.5))}px solid ${accent}`,
                boxSizing: 'border-box',
                pointerEvents: 'none',
                zIndex: 4,
              }}
            />,
          );
        }
        children.push(
          <button
            key={`conn-row-${key}`}
            type="button"
            title={connSelectionMode ? (selected ? '取消选择' : '选择该连接点') : expanded ? '收起详情' : '展开详情'}
            onClick={() => {
              if (connSelectionMode) {
                setSelectedConns((prev) => {
                  const next = new Set(prev);
                  if (next.has(key)) next.delete(key);
                  else next.add(key);
                  return next;
                });
              } else {
                setConnDetail(expanded ? null : c);
              }
            }}
            style={{
              position: 'absolute',
              left: 15 * scale,
              top: rowY * scale,
              width: 146 * scale,
              height: 18 * scale,
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              padding: 0,
              zIndex: 5,
            }}
          />,
        );
        if (expanded) {
          const drawerY = rowY + 18;
          const drawerH = Math.min(DRAWER_H, 158 - drawerY);
          if (drawerH >= 60) {
            const detailInput = c.deviceType === 'PLUG' || c.deviceType === 'STORAGE' ? Math.max(0, c.change) : 0;
            const detailOutput = c.deviceType === 'POINT' || c.deviceType === 'STORAGE' ? Math.max(0, -c.change) : 0;
            const leftLines: Array<[string, string, string]> = [
              ['类型', DEVICE_LABEL[c.deviceType] ?? c.deviceType, '#ffffff'],
              ['输入', fluxEnergy(detailInput, true), '#86efac'],
              ['变化', fluxEnergy(c.change, true), '#ffffff'],
              ['优先级', String(c.priority), '#ffffff'],
              ['区块', c.forcedLoading ? '强制加载' : c.chunkLoaded ? '已加载' : '未加载', '#ffffff'],
            ];
            const rightLines: Array<[string, string, string]> = [
              ['坐标', `${c.pos.x}, ${c.pos.y}, ${c.pos.z}`, '#ffffff'],
              ['输出', fluxEnergy(detailOutput, true), '#fbbf24'],
              ['缓存', fluxEnergy(c.buffer), '#ffffff'],
              ['上限', c.limit > 0 ? fluxEnergy(c.limit, true) : '无限制', '#ffffff'],
            ];
            children.push(
              <div
                key={`conn-drawer-${key}`}
                style={{
                  position: 'absolute',
                  left: 15 * scale,
                  top: drawerY * scale,
                  width: 146 * scale,
                  height: drawerH * scale,
                  background: 'rgba(4,8,14,0.94)',
                  border: `${Math.max(1, Math.round(scale * 0.5))}px solid ${accent}`,
                  borderTop: 'none',
                  borderBottomLeftRadius: 3 * scale,
                  borderBottomRightRadius: 3 * scale,
                  boxSizing: 'border-box',
                  zIndex: 6,
                  pointerEvents: 'auto',
                }}
              >
                <div
                  style={{
                    position: 'absolute',
                    left: 5 * scale,
                    top: 3 * scale,
                    color: accent,
                    fontFamily: MC_FONT,
                    fontSize: 5.6 * scale,
                    lineHeight: 1,
                    letterSpacing: 0.5 * scale,
                  }}
                >
                  详细 IO
                </div>
                <button
                  type="button"
                  onClick={() => setConnDetail(null)}
                  title="收起详情"
                  style={{
                    position: 'absolute',
                    right: 1 * scale,
                    top: 0,
                    width: 8 * scale,
                    height: 8 * scale,
                    background: 'transparent',
                    border: 'none',
                    color: '#ffffff',
                    fontFamily: MC_FONT,
                    fontSize: 7 * scale,
                    cursor: 'pointer',
                    padding: 0,
                    zIndex: 7,
                  }}
                >
                  ×
                </button>
                {leftLines.map(([k, v, color], i) => (
                  <div
                    key={`l-${k}`}
                    style={{
                      position: 'absolute',
                      left: 5 * scale,
                      top: (14 + i * 10) * scale,
                      width: 66 * scale,
                      display: 'flex',
                      gap: 2 * scale,
                      color: '#9fb6d4',
                      fontFamily: MC_FONT,
                      fontSize: 5.1 * scale,
                      lineHeight: 1,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                    }}
                  >
                    <span style={{ color: accent, flexShrink: 0 }}>{k}:</span>
                    <span style={{ color, overflow: 'hidden', textOverflow: 'ellipsis' }}>{v}</span>
                  </div>
                ))}
                {rightLines.map(([k, v, color], i) => (
                  <div
                    key={`r-${k}`}
                    style={{
                      position: 'absolute',
                      left: 76 * scale,
                      top: (14 + i * 10) * scale,
                      width: 65 * scale,
                      display: 'flex',
                      gap: 2 * scale,
                      color: '#9fb6d4',
                      fontFamily: MC_FONT,
                      fontSize: 5.1 * scale,
                      lineHeight: 1,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                    }}
                  >
                    <span style={{ color: accent, flexShrink: 0 }}>{k}:</span>
                    <span style={{ color, overflow: 'hidden', textOverflow: 'ellipsis' }}>{v}</span>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    void onAction('flux.disconnectDevices', {
                      ...basePos,
                      targets: [{ x: c.pos.x, y: c.pos.y, z: c.pos.z }],
                    });
                    setConnDetail(null);
                  }}
                  style={fluxButtonStyle('#ef4444', scale, {
                    left: 5 * scale,
                    top: 62 * scale,
                    width: 136 * scale,
                    height: 11 * scale,
                    fontSize: 5.5 * scale,
                  })}
                >
                  断开该连接
                </button>
              </div>,
            );
            cursorY = drawerY + drawerH + 2;
          } else {
            cursorY = drawerY + 2;
          }
        } else {
          cursorY += 19;
        }
      });
      if (!connDetail) {
        children.push(
          <button
            key="conn-page"
            type="button"
            title="点击翻页"
            onClick={() => setConnPage((safeConnPage + 1) % connPageCount)}
            style={{
              position: 'absolute',
              left: 14 * scale,
              top: 157 * scale,
              width: 148 * scale,
              height: 6 * scale,
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              padding: 0,
              zIndex: 5,
            }}
          />,
        );
      }
      if (batchOpen) {
        children.push(
          <div
            key="batch-panel"
            style={{
              position: 'absolute',
              left: 8 * scale,
              top: 30 * scale,
              width: 156 * scale,
              height: 132 * scale,
              background: 'rgba(0,0,0,0.9)',
              border: `${Math.max(1, Math.round(scale * 0.5))}px solid ${accent}`,
              borderRadius: 4 * scale,
              zIndex: 8,
              pointerEvents: 'auto',
            }}
          >
            <div
              style={{
                position: 'absolute',
                left: 6 * scale,
                top: 4 * scale,
                color: '#ffffff',
                fontFamily: MC_FONT,
                fontSize: 6.5 * scale,
                lineHeight: 1,
              }}
            >
              批量编辑 {selectedConnList.length} 个连接点
            </div>
            <div
              style={{
                position: 'absolute',
                left: 6 * scale,
                top: 20 * scale,
                color: '#cfe0ff',
                fontFamily: MC_FONT,
                fontSize: 6 * scale,
              }}
            >
              优先级:
            </div>
            <input
              type="number"
              value={batchPriority}
              onChange={(e) => setBatchPriority(Number(e.target.value) || 0)}
              style={{
                position: 'absolute',
                left: 50 * scale,
                top: 18 * scale,
                width: 50 * scale,
                height: 12 * scale,
                boxSizing: 'border-box',
                background: 'rgba(0,0,0,0.4)',
                color: '#ffffff',
                border: `${Math.max(1, Math.round(scale * 0.5))}px solid ${accent}`,
                outline: 'none',
                padding: `0 ${2 * scale}px`,
                fontFamily: MC_FONT,
                fontSize: 6.5 * scale,
              }}
            />
            <div
              style={{
                position: 'absolute',
                left: 6 * scale,
                top: 36 * scale,
                color: '#cfe0ff',
                fontFamily: MC_FONT,
                fontSize: 6 * scale,
              }}
            >
              传输上限:
            </div>
            <input
              type="number"
              min={0}
              value={batchLimit}
              onChange={(e) => setBatchLimit(Math.max(0, Number(e.target.value) || 0))}
              style={{
                position: 'absolute',
                left: 50 * scale,
                top: 34 * scale,
                width: 50 * scale,
                height: 12 * scale,
                boxSizing: 'border-box',
                background: 'rgba(0,0,0,0.4)',
                color: '#ffffff',
                border: `${Math.max(1, Math.round(scale * 0.5))}px solid ${accent}`,
                outline: 'none',
                padding: `0 ${2 * scale}px`,
                fontFamily: MC_FONT,
                fontSize: 6.5 * scale,
              }}
            />
            <div
              style={{
                position: 'absolute',
                left: 104 * scale,
                top: 20 * scale,
                color: '#cfe0ff',
                fontFamily: MC_FONT,
                fontSize: 5.8 * scale,
              }}
            >
              绕过上限
            </div>
            <div
              style={{
                position: 'absolute',
                left: 104 * scale,
                top: 36 * scale,
                color: '#cfe0ff',
                fontFamily: MC_FONT,
                fontSize: 5.8 * scale,
              }}
            >
              电涌模式
            </div>
            <div style={{ position: 'absolute', left: 0, top: 0, width: 156 * scale, height: 132 * scale }}>
              <FluxSwitch
                x={140}
                y={20}
                checked={batchDisableLimit}
                accent={accent}
                scale={scale}
                iconUrl={iconUrl}
                ariaLabel="批量绕过上限"
                onChange={() => setBatchDisableLimit((v) => !v)}
              />
              <FluxSwitch
                x={140}
                y={36}
                checked={batchSurgeMode}
                accent={accent}
                scale={scale}
                iconUrl={iconUrl}
                ariaLabel="批量电涌模式"
                onChange={() => setBatchSurgeMode((v) => !v)}
              />
            </div>
            <button
              type="button"
              onClick={applyBatch}
              style={fluxButtonStyle('#86efac', scale, {
                left: 28 * scale,
                top: 110 * scale,
                width: 48 * scale,
                height: 12 * scale,
                fontSize: 6.5 * scale,
              })}
            >
              应用
            </button>
            <button
              type="button"
              onClick={() => setBatchOpen(false)}
              style={fluxButtonStyle('#ef4444', scale, {
                left: 100 * scale,
                top: 110 * scale,
                width: 48 * scale,
                height: 12 * scale,
                fontSize: 6.5 * scale,
              })}
            >
              取消
            </button>
          </div>,
        );
      }
    }
  }

  if (tab === 'stats') {
    if (!selNet) {
      labels.push({ x: 86, y: 80, text: '未选择网络', color: '#ffffff', align: 'center', size: 0.8 });
      children.push(
        <button
          key="stats-go-selection"
          type="button"
          onClick={() => setTab('selection')}
          style={fluxButtonStyle(accent, scale, {
            left: 40 * scale,
            top: 100 * scale,
            width: 92 * scale,
            height: 14 * scale,
          })}
        >
          前往网络选择
        </button>,
      );
    } else {
      const st = selNet.stats;
      labels.push(
        { x: 12, y: 24, text: `输入点: ${st.plugCount}`, color: accent, size: 0.68 },
        { x: 82, y: 24, text: `存储器: ${st.storageCount}`, color: accent, size: 0.68 },
        { x: 12, y: 36, text: `接入点: ${st.pointCount}`, color: accent, size: 0.68 },
        { x: 82, y: 36, text: `控制器: ${st.controllerCount}`, color: accent, size: 0.68 },
        { x: 12, y: 48, text: `输入: ${fluxEnergy(st.energyInput, true)}`, color: accent, size: 0.68 },
        { x: 12, y: 60, text: `输出: ${fluxEnergy(st.energyOutput, true)}`, color: accent, size: 0.68 },
        { x: 12, y: 72, text: `缓存: ${fluxEnergy(st.totalBuffer)}`, color: accent, size: 0.68 },
        { x: 12, y: 84, text: `能量: ${fluxEnergy(st.totalEnergy)}`, color: accent, size: 0.68 },
      );
      const values =
        st.energyChange && st.energyChange.length > 0 ? st.energyChange : [0, 0, 0, 0, 0, 0];
      const maxVal = Math.max(...values, 1);
      const chartPoints = values.map((v, i) => {
        const px = 16 + 20 * i;
        const py = 56 - (Math.max(0, v) / maxVal) * 50;
        return { px, py, value: v };
      });
      labels.push(
        { x: 24, y: 96, text: 'RF', color: '#ffffff', size: 0.58 },
        { x: 24, y: 104, text: compactFlux(maxVal), color: '#ffffff', size: 0.58 },
        { x: 117, y: 164, text: `平均tick: ${st.avgTickMicro} µs`, color: accent, align: 'center', size: 0.62 },
      );
      chartPoints.forEach((p, i) => {
        labels.push(
          {
            x: 40 + 20 * i,
            y: 153 - (Math.max(0, p.value) / maxVal) * 50 - 8,
            text: compactFlux(p.value),
            color: '#ffffff',
            align: 'center',
            size: 0.5,
          },
          {
            x: 40 + 20 * i,
            y: 156,
            text: String(25 - 5 * i),
            color: '#ffffff',
            align: 'center',
            size: 0.5,
          },
        );
      });
      children.push(
        <svg
          key="stats-chart"
          viewBox="0 0 132 67"
          style={{
            position: 'absolute',
            left: 24 * scale,
            top: 97 * scale,
            width: 132 * scale,
            height: 67 * scale,
            overflow: 'visible',
            pointerEvents: 'none',
            zIndex: 2,
          }}
        >
          <line x1={0} y1={56} x2={132} y2={56} stroke="rgba(255,255,255,0.45)" strokeWidth={0.6} />
          <line x1={2} y1={0} x2={2} y2={59} stroke="rgba(255,255,255,0.45)" strokeWidth={0.6} />
          <polyline
            fill="none"
            stroke="#ffffff"
            strokeWidth={0.8}
            points={chartPoints.map((p) => `${p.px},${p.py}`).join(' ')}
          />
          {chartPoints.map((p, i) => (
            <circle key={i} cx={p.px} cy={p.py} r={1.2} fill="#ffffff" />
          ))}
        </svg>,
      );
    }
  }

  if (tab === 'members') {
    if (!selNet) {
      labels.push({ x: 86, y: 80, text: '未选择网络', color: '#ffffff', align: 'center', size: 0.8 });
      children.push(
        <button
          key="members-go-selection"
          type="button"
          onClick={() => setTab('selection')}
          style={fluxButtonStyle(accent, scale, {
            left: 40 * scale,
            top: 100 * scale,
            width: 92 * scale,
            height: 14 * scale,
          })}
        >
          前往网络选择
        </button>,
      );
    } else {
      const members = [...(selNet.members ?? [])].sort((a, b) => {
        const rank = (ACCESS_RANK[a.access] ?? 9) - (ACCESS_RANK[b.access] ?? 9);
        return rank !== 0 ? rank : a.name.localeCompare(b.name);
      });
      const memberPageCount = Math.max(1, Math.ceil(members.length / 9));
      const safeMemberPage = Math.min(memberPage, memberPageCount - 1);
      const pageMembers = members.slice(safeMemberPage * 9, (safeMemberPage + 1) * 9);
      labels.push(
        { x: 19, y: 24, text: '分类方式: 智能', color: '#ffffff', size: 0.68 },
        {
          x: 158,
          y: 24,
          text: selNet.isOwner ? '所有者' : '用户',
          color: '#ffffff',
          align: 'right',
          size: 0.68,
        },
        {
          x: 87,
          y: 157,
          text: `${safeMemberPage + 1}/${memberPageCount}`,
          color: '#ffffff',
          align: 'center',
          size: 0.68,
        },
      );
      pageMembers.forEach((m, i) => {
        const rowY = 36 + i * 13;
        icons.push({
          x: 15,
          y: rowY,
          w: 146,
          h: 12,
          texture: FLUX_PANEL.icon,
          tint: accent,
          srcRect: { x: 0, y: 352, w: 292, h: 24 },
        });
        labels.push(
          { x: 19, y: rowY + 2, text: m.name, color: '#ffffff', size: 0.65 },
          {
            x: 157,
            y: rowY + 2,
            text: ACCESS_LABEL[m.access] ?? m.access,
            color: accessColor(m.access),
            align: 'right',
            size: 0.65,
          },
        );
        children.push(
          <button
            key={`member-${m.uuid}`}
            type="button"
            title={`${m.name} · ${ACCESS_LABEL[m.access] ?? m.access}`}
            onClick={() => setSelectedMember(m)}
            style={{
              position: 'absolute',
              left: 15 * scale,
              top: rowY * scale,
              width: 146 * scale,
              height: 12 * scale,
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              padding: 0,
              zIndex: 4,
            }}
          />,
        );
      });
      children.push(
        <button
          key="member-page"
          type="button"
          title="点击翻页"
          onClick={() => setMemberPage((safeMemberPage + 1) % memberPageCount)}
          style={{
            position: 'absolute',
            left: 14 * scale,
            top: 157 * scale,
            width: 148 * scale,
            height: 6 * scale,
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            padding: 0,
            zIndex: 4,
          }}
        />,
      );
      if (selectedMember) {
        children.push(
          <div
            key="member-popup"
            style={{
              position: 'absolute',
              left: 8 * scale,
              top: 60 * scale,
              width: 156 * scale,
              height: 106 * scale,
              background: 'rgba(0,0,0,0.92)',
              border: `${Math.max(1, Math.round(scale * 0.5))}px solid ${accent}`,
              borderRadius: 4 * scale,
              zIndex: 8,
              pointerEvents: 'auto',
            }}
          >
            <div
              style={{
                position: 'absolute',
                left: 8 * scale,
                top: 4 * scale,
                color: '#ffffff',
                fontFamily: MC_FONT,
                fontSize: 7 * scale,
              }}
            >
              {selectedMember.name}
            </div>
            <div
              style={{
                position: 'absolute',
                left: 8 * scale,
                top: 16 * scale,
                color: '#cfe0ff',
                fontFamily: MC_FONT,
                fontSize: 5.5 * scale,
              }}
            >
              UUID: {selectedMember.uuid}
            </div>
            <button
              type="button"
              onClick={() => setSelectedMember(null)}
              title="关闭"
              style={{
                position: 'absolute',
                right: 2 * scale,
                top: 2 * scale,
                width: 8 * scale,
                height: 8 * scale,
                background: 'transparent',
                border: 'none',
                color: '#ffffff',
                fontFamily: MC_FONT,
                fontSize: 7 * scale,
                cursor: 'pointer',
                padding: 0,
                zIndex: 9,
              }}
            >
              ×
            </button>
            <button
              type="button"
              onClick={() => memberAction(selectedMember, 'SET_USER')}
              style={fluxButtonStyle('#86efac', scale, {
                left: 8 * scale,
                top: 28 * scale,
                width: 140 * scale,
                height: 12 * scale,
                fontSize: 6.5 * scale,
              })}
            >
              设为用户
            </button>
            <button
              type="button"
              onClick={() => memberAction(selectedMember, 'SET_ADMIN')}
              style={fluxButtonStyle('#38bdf8', scale, {
                left: 8 * scale,
                top: 44 * scale,
                width: 140 * scale,
                height: 12 * scale,
                fontSize: 6.5 * scale,
              })}
            >
              设为管理员
            </button>
            <button
              type="button"
              onClick={() => memberAction(selectedMember, 'REMOVE')}
              style={fluxButtonStyle('#ef4444', scale, {
                left: 8 * scale,
                top: 60 * scale,
                width: 140 * scale,
                height: 12 * scale,
                fontSize: 6.5 * scale,
              })}
            >
              撤销成员权限
            </button>
            <button
              type="button"
              onClick={() => memberAction(selectedMember, 'TRANSFER')}
              style={fluxButtonStyle('#c084fc', scale, {
                left: 8 * scale,
                top: 76 * scale,
                width: 140 * scale,
                height: 12 * scale,
                fontSize: 6.5 * scale,
              })}
            >
              转让所有权
            </button>
          </div>,
        );
      }
    }
  }

  if (tab === 'settings') {
    if (!selNet) {
      labels.push({ x: 86, y: 80, text: '未选择网络', color: '#ffffff', align: 'center', size: 0.8 });
      children.push(
        <button
          key="settings-go-selection"
          type="button"
          onClick={() => setTab('selection')}
          style={fluxButtonStyle(accent, scale, {
            left: 40 * scale,
            top: 100 * scale,
            width: 92 * scale,
            height: 14 * scale,
          })}
        >
          前往网络选择
        </button>,
      );
    } else {
      labels.push(
        { x: 20, y: 30, text: '网络名称:', color: accent, size: 0.65 },
        { x: 20, y: 47, text: '安全等级:', color: accent, size: 0.65 },
      );
      children.push(
        <div key="net-name-box" style={fluxBoxStyle(accent, scale, 16, 28, 144)} />,
        <input
          key="net-name"
          value={netName}
          maxLength={24}
          onChange={(e) => setNetName(e.target.value)}
          style={fluxInputStyle(scale, { left: 70 * scale, top: 28 * scale, width: 88 * scale, height: 12 * scale })}
        />,
        <div key="net-sec-box" style={fluxBoxStyle(accent, scale, 16, 45, 144)} />,
        <select
          key="net-sec"
          value={netSecurity}
          onChange={(e) => setNetSecurity(e.target.value as FluxSecurityLevel)}
          style={{
            position: 'absolute',
            left: 70 * scale,
            top: 45 * scale,
            width: 88 * scale,
            height: 12 * scale,
            boxSizing: 'border-box',
            background: 'rgba(0,0,0,0.35)',
            color: '#ffffff',
            border: 'none',
            outline: 'none',
            fontFamily: MC_FONT,
            fontSize: 6.5 * scale,
            zIndex: 4,
          }}
        >
          <option value="PRIVATE">私有</option>
          <option value="ENCRYPTED">加密</option>
          <option value="PUBLIC">公开</option>
        </select>,
      );
      if (netSecurity === 'ENCRYPTED') {
        labels.push({ x: 20, y: 64, text: '密码:', color: accent, size: 0.65 });
        children.push(
          <div key="net-pwd-box" style={fluxBoxStyle(accent, scale, 16, 62, 144)} />,
          <input
            key="net-pwd"
            type="password"
            value={netPassword}
            maxLength={16}
            onChange={(e) => setNetPassword(e.target.value)}
            style={fluxInputStyle(scale, { left: 70 * scale, top: 62 * scale, width: 88 * scale, height: 12 * scale })}
          />,
        );
      }
      FLUX_COLORS.forEach((c, i) => {
        const cx = 48 + (i % 7) * 16;
        const cy = 87 + Math.floor(i / 7) * 16;
        children.push(
          <button
            key={`net-color-${c}`}
            type="button"
            title="网络颜色"
            onClick={() => setNetColor(c)}
            style={{
              position: 'absolute',
              left: cx * scale,
              top: cy * scale,
              width: 14 * scale,
              height: 14 * scale,
              background: colorHex(c),
              border: `${Math.max(1, Math.round(scale * 0.5))}px solid ${netColor === c ? '#ffffff' : 'rgba(0,0,0,0.7)'}`,
              boxSizing: 'border-box',
              cursor: 'pointer',
              padding: 0,
              zIndex: 4,
            }}
          />,
        );
      });
      children.push(
        <input
          key="net-custom-color"
          type="color"
          value={colorHex(netColor)}
          onChange={(e) => setNetColor(parseInt(e.target.value.slice(1), 16))}
          title="自定义颜色"
          style={{
            position: 'absolute',
            left: 32 * scale,
            top: 107 * scale,
            width: 16 * scale,
            height: 16 * scale,
            padding: 0,
            border: `${Math.max(1, Math.round(scale * 0.5))}px solid ${accent}`,
            background: 'transparent',
            cursor: 'pointer',
            zIndex: 4,
          }}
        />,
        <button
          key="net-delete"
          type="button"
          onClick={() => {
            if (window.confirm(`确定删除通量网络「${selNet.name}」？`)) {
              void onAction('flux.deleteNetwork', { ...basePos, networkId: selNet.id });
            }
          }}
          style={fluxButtonStyle('#ef4444', scale, {
            left: 28 * scale,
            top: 150 * scale,
            width: 48 * scale,
            height: 12 * scale,
            fontSize: 6.5 * scale,
          })}
        >
          删除
        </button>,
        <button
          key="net-apply"
          type="button"
          onClick={applyNetworkSettings}
          style={fluxButtonStyle('#86efac', scale, {
            left: 100 * scale,
            top: 150 * scale,
            width: 48 * scale,
            height: 12 * scale,
            fontSize: 6.5 * scale,
          })}
        >
          应用
        </button>,
      );
    }
  }

  if (tab === 'create') {
    labels.push(
      { x: 20, y: 30, text: '网络名称:', color: accent, size: 0.65 },
      { x: 20, y: 47, text: '安全等级:', color: accent, size: 0.65 },
    );
    children.push(
      <div key="create-name-box" style={fluxBoxStyle(accent, scale, 16, 28, 144)} />,
      <input
        key="create-name"
        value={newName}
        maxLength={24}
        onChange={(e) => setNewName(e.target.value)}
        style={fluxInputStyle(scale, { left: 70 * scale, top: 28 * scale, width: 88 * scale, height: 12 * scale })}
      />,
      <div key="create-sec-box" style={fluxBoxStyle(accent, scale, 16, 45, 144)} />,
      <select
        key="create-sec"
        value={newSecurity}
        onChange={(e) => setNewSecurity(e.target.value as FluxSecurityLevel)}
        style={{
          position: 'absolute',
          left: 70 * scale,
          top: 45 * scale,
          width: 88 * scale,
          height: 12 * scale,
          boxSizing: 'border-box',
          background: 'rgba(0,0,0,0.35)',
          color: '#ffffff',
          border: 'none',
          outline: 'none',
          fontFamily: MC_FONT,
          fontSize: 6.5 * scale,
          zIndex: 4,
        }}
      >
        <option value="PRIVATE">私有</option>
        <option value="ENCRYPTED">加密</option>
        <option value="PUBLIC">公开</option>
      </select>,
    );
    if (newSecurity === 'ENCRYPTED') {
      labels.push({ x: 20, y: 64, text: '密码:', color: accent, size: 0.65 });
      children.push(
        <div key="create-pwd-box" style={fluxBoxStyle(accent, scale, 16, 62, 144)} />,
        <input
          key="create-pwd"
          type="password"
          value={newPassword}
          maxLength={16}
          onChange={(e) => setNewPassword(e.target.value)}
          style={fluxInputStyle(scale, { left: 70 * scale, top: 62 * scale, width: 88 * scale, height: 12 * scale })}
        />,
      );
    }
    FLUX_COLORS.forEach((c, i) => {
      const cx = 48 + (i % 7) * 16;
      const cy = 87 + Math.floor(i / 7) * 16;
      children.push(
        <button
          key={`create-color-${c}`}
          type="button"
          title="网络颜色"
          onClick={() => setNewColor(c)}
          style={{
            position: 'absolute',
            left: cx * scale,
            top: cy * scale,
            width: 14 * scale,
            height: 14 * scale,
            background: colorHex(c),
            border: `${Math.max(1, Math.round(scale * 0.5))}px solid ${newColor === c ? '#ffffff' : 'rgba(0,0,0,0.7)'}`,
            boxSizing: 'border-box',
            cursor: 'pointer',
            padding: 0,
            zIndex: 4,
          }}
        />,
      );
    });
    children.push(
      <input
        key="create-custom-color"
        type="color"
        value={colorHex(newColor)}
        onChange={(e) => setNewColor(parseInt(e.target.value.slice(1), 16))}
        title="自定义颜色"
        style={{
          position: 'absolute',
          left: 32 * scale,
          top: 107 * scale,
          width: 16 * scale,
          height: 16 * scale,
          padding: 0,
          border: `${Math.max(1, Math.round(scale * 0.5))}px solid ${accent}`,
          background: 'transparent',
          cursor: 'pointer',
          zIndex: 4,
        }}
      />,
      <button
        key="create-submit"
        type="button"
        disabled={!newName.trim()}
        onClick={createNetwork}
        style={fluxButtonStyle(newName.trim() ? '#86efac' : '#64748b', scale, {
          left: 64 * scale,
          top: 150 * scale,
          width: 48 * scale,
          height: 12 * scale,
          fontSize: 6.5 * scale,
        })}
      >
        创建
      </button>,
    );
  }

  return (
    <VanillaWindow
      windowId={winId}
      theme="dark"
      x={x}
      y={y}
      zIndex={zIndex}
      width={FLUX_PANEL.width * scale}
      height={(FLUX_PANEL.height + 16) * scale}
      onClose={onClose}
      title={title}
    >
      <div
        style={{
          position: 'relative',
          width: FLUX_PANEL.width * scale,
          height: (FLUX_PANEL.height + 16) * scale,
        }}
      >
        {TABS.map((t) => {
          const left = t.key === 'create' ? FLUX_PANEL.createTabX : FLUX_PANEL.tabX(t.ordinal);
          return (
            <button
              key={t.key}
              className="vg-tab-btn"
              style={{
                left: left * scale,
                top: 0,
                width: 16 * scale,
                height: 16 * scale,
                opacity: tab === t.key ? 1 : 0.7,
                outline: 'none',
              }}
              title={t.label}
              onClick={() => setTab(t.key)}
            >
              <span
                className="vg-tab-icon"
                style={{
                  ...(iconUrl ? { backgroundImage: `url("${iconUrl}")` } : {}),
                  backgroundSize: `${512 * (16 / 64) * scale}px ${512 * (16 / 64) * scale}px`,
                  backgroundPosition: `-${64 * t.ordinal * (16 / 64) * scale}px -${192 * (16 / 64) * scale}px`,
                }}
              />
            </button>
          );
        })}
        <div style={{ position: 'absolute', left: 0, top: 16 * scale }}>
          <VanillaGui
            texture={FLUX_PANEL.background}
            textureStretch
            width={FLUX_PANEL.width}
            height={FLUX_PANEL.height}
            scale={scale}
            slotTexture={null}
            icons={icons}
            labels={labels}
          >
            {children}
          </VanillaGui>
          {frameUrl ? (
            <div
              style={
                {
                  position: 'absolute',
                  inset: 0,
                  background: accent,
                  WebkitMaskImage: `url("${frameUrl}")`,
                  WebkitMaskSize: '100% 100%',
                  WebkitMaskRepeat: 'no-repeat',
                  maskImage: `url("${frameUrl}")`,
                  maskSize: '100% 100%',
                  maskRepeat: 'no-repeat',
                  pointerEvents: 'none',
                  zIndex: 10,
                } as React.CSSProperties
              }
            />
          ) : (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                border: `${2 * scale}px solid ${accent}`,
                borderRadius: 8 * scale,
                pointerEvents: 'none',
                zIndex: 10,
              }}
            />
          )}
        </div>
      </div>
    </VanillaWindow>
  );
}

export function FluxVanillaDevice() {
  const openFluxWindows = useGameStore((s) => s.openFluxWindows);
  const closeFlux = useGameStore((s) => s.closeFlux);
  const fluxAction = useGameStore((s) => s.fluxAction);
  if (openFluxWindows.length === 0) return null;
  return (
    <>
      {openFluxWindows.map((win) => (
        <FluxVanillaCard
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
