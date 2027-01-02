import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react';
import type { BlockFace, MachineMenuState, MekRelativeSide, MekSideConfigTransmission } from '@wmp/protocol';
import { useGameStore } from '../store/gameStore';
import { clientAssets } from '../lib/assets';
import { ItemBadge } from './ItemBadge';
import { showTextTooltip, moveItemTooltip, hideItemTooltip } from './ItemTooltip';

/** Hover tooltip for buttons whose title/lines can change while the pointer stays on them. */
function useHoverTooltip(title: string, lines?: string[]) {
  const posRef = useRef({ x: 0, y: 0 });
  const [hovered, setHovered] = useState(false);
  const linesKey = lines?.join('\n') ?? '';
  useEffect(() => {
    if (!hovered) return;
    showTextTooltip({ title, lines, x: posRef.current.x, y: posRef.current.y });
  }, [title, linesKey, hovered]);
  return {
    onMouseEnter: (e: ReactMouseEvent) => {
      posRef.current = { x: e.clientX, y: e.clientY };
      setHovered(true);
      showTextTooltip({ title, lines, x: e.clientX, y: e.clientY });
    },
    onMouseMove: (e: ReactMouseEvent) => {
      posRef.current = { x: e.clientX, y: e.clientY };
      moveItemTooltip(e.clientX, e.clientY);
    },
    onMouseLeave: () => {
      setHovered(false);
      hideItemTooltip();
    },
  };
}

function tipProps(title: string, lines?: string[]) {
  return {
    onMouseEnter: (e: ReactMouseEvent) => showTextTooltip({ title, lines, x: e.clientX, y: e.clientY }),
    onMouseMove: (e: ReactMouseEvent) => moveItemTooltip(e.clientX, e.clientY),
    onMouseLeave: () => hideItemTooltip(),
  };
}

const MEK_UPGRADE_LABEL: Record<string, string> = {
  'mekanism:upgrade_speed': '速度',
  'mekanism:upgrade_energy': '能量',
  'mekanism:upgrade_chemical': '化学品',
  'mekanism:upgrade_muffling': '降噪',
  'mekanism:upgrade_anchor': '锚',
  'mekanism:upgrade_filter': '过滤',
  'mekanism:upgrade_stone_generator': '造石机',
};

const TX_LABEL: Record<string, string> = {
  item: '物品', items: '物品',
  energy: '能量',
  fluid: '流体', fluids: '流体',
  chemical: '化学品', chemicals: '化学品',
  heat: '热量',
};

const TX_ICON: Record<string, string> = {
  item: 'mekanism:gui/items.png', items: 'mekanism:gui/items.png',
  energy: 'mekanism:gui/energy.png',
  fluid: 'mekanism:gui/fluids.png', fluids: 'mekanism:gui/fluids.png',
  chemical: 'mekanism:gui/chemicals.png', chemicals: 'mekanism:gui/chemicals.png',
  heat: 'mekanism:gui/heat.png',
};

const SIDE_LABEL: Record<MekRelativeSide, string> = {
  front: '前', back: '后', left: '左', right: '右', top: '上', bottom: '下',
};

// Authentic Mekanism 3x3 unfolded cube layout:
// Row 1: [ ] [TOP] [ ]
// Row 2: [LEFT] [FRONT] [RIGHT]
// Row 3: [BACK] [BOTTOM] [ ]
const SIDE_CUBE_LAYOUT: Array<MekRelativeSide | null> = [
  null, 'top', null,
  'left', 'front', 'right',
  'back', 'bottom', null,
];

const DIR_SHORT_ZH: Record<BlockFace, string> = {
  north: '北', south: '南', west: '西', east: '东', up: '顶', down: '底',
};

function relativeSideToWorldDir(side: MekRelativeSide, facing?: BlockFace): BlockFace | null {
  if (side === 'top') return 'up';
  if (side === 'bottom') return 'down';
  if (!facing || facing === 'up' || facing === 'down') return null;
  const ring: BlockFace[] = ['north', 'east', 'south', 'west'];
  const idx = ring.indexOf(facing);
  if (idx < 0) return null;
  if (side === 'front') return facing;
  if (side === 'back') return ring[(idx + 2) % 4];
  // Looking at the machine's front face from outside: left is clockwise (+1), right is counter-clockwise (+3)
  if (side === 'left') return ring[(idx + 1) % 4];
  if (side === 'right') return ring[(idx + 3) % 4];
  return null;
}

const MODE_LABEL: Record<string, string> = {
  none: '无',
  input: '输入',
  input_1: '输入1',
  input_2: '输入2',
  output: '输出',
  output_1: '输出1',
  output_2: '输出2',
  input_output: '输入/输出',
  output_input: '输出/输入',
  energy: '能量',
  extra: '额外',
};
const REDSTONE_LABEL: Record<string, string> = {
  disabled: '忽略', high: '高电平', low: '低电平', pulse: '脉冲',
};

type PanelId = 'upgrades' | 'side' | 'transport' | 'multiblock';

function modeLabel(mode: string | undefined): string {
  const key = (mode ?? 'none').toLowerCase();
  return MODE_LABEL[key] ?? mode ?? '无';
}
function modeClass(mode: string | undefined): string {
  const key = (mode ?? 'none').toLowerCase();
  if (key === 'none') return 'is-none';
  if (key === 'input' || key === 'input_1') return 'is-input';
  if (key === 'input_2') return 'is-input-2';
  if (key === 'output' || key === 'output_1') return 'is-output';
  if (key === 'output_2') return 'is-output-2';
  if (key === 'energy') return 'is-energy';
  if (key === 'extra') return 'is-extra';
  return 'is-both';
}
function txLabel(type: string): string { return TX_LABEL[type] ?? type; }
function txIcon(type: string): string { return TX_ICON[type] ?? 'mekanism:gui/configuration.png'; }

function PageHeader({
  title,
  sub,
  onClose,
}: {
  title: string;
  sub?: string;
  onClose?: () => void;
}) {
  return (
    <div className="mek-page-head">
      <span className="mek-page-title">{title}</span>
      <span className="mek-page-head-right">
        {sub && <span className="mek-page-sub">{sub}</span>}
        {onClose && (
          <button
            type="button"
            className="mek-page-close"
            aria-label="关闭子面板"
            onClick={onClose}
            {...tipProps('关闭')}
          >
            ×
          </button>
        )}
      </span>
    </div>
  );
}

function UpgradePage({ winId, machine, onClose }: { winId: string; machine: MachineMenuState; onClose?: () => void }) {
  useGameStore((s) => s.assetVersion);
  const player = useGameStore((s) => s.player);
  const machineAction = useGameStore((s) => s.machineAction);
  const [busy, setBusy] = useState(false);
  const infos = (machine.upgrades ?? []).filter((u) => u.supported);
  const plusUrl = clientAssets.getGuiTextureUrl('mekanism:gui/button/plus.png');
  const minusUrl = clientAssets.getGuiTextureUrl('mekanism:gui/button/minus.png');

  const run = async (fn: () => Promise<boolean>) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  };
  const installAll = () => run(async () => {
    if (!player) return false;
    for (const u of infos) {
      const amount = Math.min(player.inventory[u.id] ?? 0, Math.max(0, u.max - u.count));
      if (amount <= 0) continue;
      const ok = await machineAction({ machineId: winId, action: 'mek_upgrade_install', upgradeId: u.id, amount });
      if (!ok) break;
    }
    return true;
  });
  const uninstallAll = () => run(async () => {
    for (const u of infos) {
      if (u.count <= 0) continue;
      const ok = await machineAction({ machineId: winId, action: 'mek_upgrade_uninstall', upgradeId: u.id, amount: u.count });
      if (!ok) break;
    }
    return true;
  });

  return (
    <div className="mek-page">
      <PageHeader title="升级插件" sub={busy ? '处理中…' : '点击 + / − 安装或卸下'} onClose={onClose} />
      {infos.length === 0 ? (
        <div className="mek-page-empty">该机器不支持升级插件</div>
      ) : (
        <div className="mek-upgrade-list">
          {infos.map((u) => {
            const have = player?.inventory[u.id] ?? 0;
            const canAdd = u.count < u.max && have > 0;
            const pct = u.max > 0 ? Math.min(100, Math.round((u.count / u.max) * 100)) : 0;
            return (
              <div key={u.id} className="mek-upgrade-row">
                <ItemBadge id={u.id} size={22} disableTooltip />
                <div className="mek-upgrade-meta">
                  <span className="mek-upgrade-name">{MEK_UPGRADE_LABEL[u.id] ?? u.id.replace('mekanism:upgrade_', '')}</span>
                  <span className="mek-upgrade-count">已装 {u.count}/{u.max} · 背包 {have}</span>
                  <div className="mek-upgrade-bar"><div className="mek-upgrade-bar-fill" style={{ width: `${pct}%` }} /></div>
                </div>
                <div className="mek-upgrade-actions">
                  <button
                    type="button"
                    className="mek-icon-btn"
                    disabled={busy || u.count <= 0}
                    aria-label="卸下一个"
                    onClick={() => void run(() => machineAction({ machineId: winId, action: 'mek_upgrade_uninstall', upgradeId: u.id, amount: 1 }))}
                    {...tipProps('卸下一个到背包', [MEK_UPGRADE_LABEL[u.id] ?? u.id])}
                  >
                    {minusUrl ? <img src={minusUrl} alt="" draggable={false} /> : <span>−</span>}
                  </button>
                  <button
                    type="button"
                    className="mek-icon-btn"
                    disabled={busy || !canAdd}
                    aria-label="安装一个"
                    onClick={() => void run(() => machineAction({ machineId: winId, action: 'mek_upgrade_install', upgradeId: u.id, amount: 1 }))}
                    {...tipProps('从背包安装一个', [MEK_UPGRADE_LABEL[u.id] ?? u.id])}
                  >
                    {plusUrl ? <img src={plusUrl} alt="" draggable={false} /> : <span>+</span>}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="mek-page-foot">
        <button type="button" className="mini-btn" disabled={busy || infos.every((u) => u.count >= u.max || (player?.inventory[u.id] ?? 0) <= 0)} onClick={() => void installAll()} {...tipProps('把背包中所有可安装的升级插件装进机器')}>
          全部安装
        </button>
        <button type="button" className="mini-btn" disabled={busy || infos.every((u) => u.count <= 0)} onClick={() => void uninstallAll()} {...tipProps('把机器中所有升级插件退回背包')}>
          全部卸下
        </button>
      </div>
    </div>
  );
}

function TxTabs({ transmissions, value, onChange }: { transmissions: MekSideConfigTransmission[]; value: string; onChange: (v: string) => void }) {
  useGameStore((s) => s.assetVersion);
  return (
    <div className="mek-config-tabs">
      {transmissions.map((t) => {
        const icon = clientAssets.getGuiTextureUrl(txIcon(t.type));
        return (
          <button
            key={t.type}
            type="button"
            className={`mini-btn mek-tx-tab ${t.type === value ? 'accent' : ''}`}
            onClick={() => onChange(t.type)}
            {...tipProps(`切换到${txLabel(t.type)}配置`)}
          >
            {icon && <img className="mek-inline-icon" src={icon} alt="" draggable={false} />}
            <span>{txLabel(t.type)}</span>
          </button>
        );
      })}
    </div>
  );
}

function SideConfigPage({ winId, machine, onClose }: { winId: string; machine: MachineMenuState; onClose?: () => void }) {
  useGameStore((s) => s.assetVersion);
  const machineAction = useGameStore((s) => s.machineAction);
  const [busy, setBusy] = useState(false);
  const cfg = machine.mekConfig;
  const transmissions = cfg?.transmissions ?? [];
  const [txType, setTxType] = useState<string>(transmissions[0]?.type ?? 'item');
  const tx = transmissions.find((t) => t.type === txType) ?? transmissions[0];
  const clearIcon = clientAssets.getGuiTextureUrl('mekanism:gui/button/clear_sides.png');
  const run = async (payload: Record<string, unknown>) => {
    if (busy) return;
    setBusy(true);
    try { await machineAction({ machineId: winId, ...payload, action: String(payload.action) }); } finally { setBusy(false); }
  };
  if (!cfg || !tx) return <div className="mek-page-empty">该机器没有接口配置</div>;
  return (
    <div className="mek-page">
      <PageHeader
        title="接口配置"
        sub={busy ? '处理中…' : `正面朝${cfg.facing ? DIR_SHORT_ZH[cfg.facing] ?? cfg.facing : '—'}`}
        onClose={onClose}
      />
      <TxTabs transmissions={transmissions} value={tx.type} onChange={setTxType} />
      <div className="mek-side-grid">
        {SIDE_CUBE_LAYOUT.map((side, i) => {
          if (!side) return <div key={`sp-${i}`} className="mek-side-spacer" />;
          const mode = tx.sides?.[side];
          const enabled = !tx.enabledSides || tx.enabledSides.length === 0 || tx.enabledSides.includes(side);
          const worldDir = relativeSideToWorldDir(side, cfg.facing);
          const dirHint = worldDir ? `${SIDE_LABEL[side]}（${DIR_SHORT_ZH[worldDir]}）` : SIDE_LABEL[side];
          return (
            <button
              key={side}
              type="button"
              disabled={busy || !enabled}
              className={`mek-side-btn ${modeClass(mode)} ${enabled ? '' : 'is-disabled'}`}
              onClick={(e) =>
                void run({
                  action: 'mek_side_config',
                  transmission: tx.type,
                  side,
                  direction: e.shiftKey ? 'clear' : 'next',
                })
              }
              onContextMenu={(e) => {
                e.preventDefault();
                if (!busy && enabled) {
                  void run({ action: 'mek_side_config', transmission: tx.type, side, direction: 'prev' });
                }
              }}
              {...tipProps(
                `${dirHint} · ${txLabel(tx.type)}：${modeLabel(mode)}`,
                enabled ? ['左键：下一模式 · 右键：上一模式 · Shift+左键：清空'] : ['该面不支持配置'],
              )}
            >
              <span className="mek-side-name">{SIDE_LABEL[side]}</span>
              {worldDir && <span className="mek-side-dir">{DIR_SHORT_ZH[worldDir]}</span>}
              <span className="mek-side-mode">{modeLabel(mode)}</span>
            </button>
          );
        })}
      </div>
      <div className="mek-config-actions">
        <button
          type="button"
          disabled={busy}
          className="mini-btn danger mek-tx-tab"
          onClick={() => void run({ action: 'mek_side_clear_all', transmission: tx.type })}
          {...tipProps('清空该传输类型所有面的配置（恢复无）')}
        >
          {clearIcon && <img className="mek-inline-icon-14" src={clearIcon} alt="" draggable={false} />}
          <span>全部清空</span>
        </button>
      </div>
    </div>
  );
}

function TransportConfigPage({ winId, machine, onClose }: { winId: string; machine: MachineMenuState; onClose?: () => void }) {
  useGameStore((s) => s.assetVersion);
  const machineAction = useGameStore((s) => s.machineAction);
  const [busy, setBusy] = useState(false);
  const cfg = machine.mekConfig;
  const transmissions = cfg?.transmissions ?? [];
  const [txType, setTxType] = useState<string>(transmissions[0]?.type ?? 'item');
  const tx = transmissions.find((t) => t.type === txType) ?? transmissions[0];
  const run = async (payload: Record<string, unknown>) => {
    if (busy) return;
    setBusy(true);
    try { await machineAction({ machineId: winId, ...payload, action: String(payload.action) }); } finally { setBusy(false); }
  };
  if (!cfg || !tx) return <div className="mek-page-empty">该机器没有传输配置</div>;
  const ejectIcon = clientAssets.getGuiTextureUrl('mekanism:gui/button/auto_eject.png');
  const toggleIcon = clientAssets.getGuiTextureUrl('mekanism:gui/button/toggle.png');
  return (
    <div className="mek-page">
      <PageHeader title="输出配置" sub={busy ? '处理中…' : '自动输出 / 严格输入'} onClose={onClose} />
      <TxTabs transmissions={transmissions} value={tx.type} onChange={setTxType} />
      <div className="mek-config-actions">
        {tx.canEject ? (
          <button
            type="button"
            disabled={busy}
            className={`mini-btn mek-inline-btn ${tx.ejecting ? 'accent' : ''}`}
            onClick={() => void run({ action: 'mek_auto_eject', transmission: tx.type })}
            {...tipProps('切换该传输类型的自动输出')}
          >
            {ejectIcon && <img className="mek-inline-icon-14" src={ejectIcon} alt="" draggable={false} />}
            <span>自动输出：{tx.ejecting ? '开' : '关'}</span>
          </button>
        ) : (
          <span className="mek-page-note">该传输类型不支持自动输出</span>
        )}
        {cfg.strictInput !== undefined && (
          <button
            type="button"
            disabled={busy}
            className={`mini-btn mek-inline-btn ${cfg.strictInput ? 'accent' : ''}`}
            onClick={() => void run({ action: 'mek_strict_input' })}
            {...tipProps('开启后只接受机器配方允许的输入')}
          >
            {toggleIcon && <img className="mek-inline-icon" src={toggleIcon} alt="" draggable={false} />}
            <span>严格输入：{cfg.strictInput ? '开' : '关'}</span>
          </button>
        )}
      </div>
      {cfg.outputColor && <div className="mek-page-note">输出颜色：{cfg.outputColor}</div>}
      <div className="mek-page-note">点击上方标签切换传输类型；自动输出只对设为输出的面生效。</div>
    </div>
  );
}

function MultiblockPage({ winId, machine, onClose }: { winId: string; machine: MachineMenuState; onClose?: () => void }) {
  const machineAction = useGameStore((s) => s.machineAction);
  const [busy, setBusy] = useState(false);
  const mb = machine.mekMultiblock;
  if (!mb) return null;
  const run = async (payload: Record<string, unknown>) => {
    if (busy) return;
    setBusy(true);
    try { await machineAction({ machineId: winId, ...payload, action: String(payload.action) }); } finally { setBusy(false); }
  };
  return (
    <div className="mek-page">
      <PageHeader
        title="多方块结构"
        sub={`${mb.type}${mb.width && mb.height && mb.length ? ` · ${mb.width}×${mb.height}×${mb.length}` : ''}`}
        onClose={onClose}
      />
      {mb.stats.length > 0 && (
        <div className="mek-mb-stats">
          {mb.stats.map((s, i) => (
            <div key={i} className={`mek-mb-stat tone-${s.tone ?? 'normal'}`}>
              <span>{s.label}</span><b>{s.value}</b>
            </div>
          ))}
        </div>
      )}
      {mb.controls && mb.controls.length > 0 && (
        <div className="mek-mb-controls">
          {mb.controls.map((c, i) => (
            <button
              key={`${c.id}-${i}`}
              type="button"
              disabled={busy}
              className={`mini-btn ${c.tone === 'danger' ? 'danger' : c.tone === 'good' ? 'accent' : ''}`}
              {...tipProps(c.label)}
              onClick={() => {
                const payload: Record<string, unknown> = { action: c.id };
                if (c.value !== undefined) {
                  const num = Number(c.value);
                  if (c.value.trim() !== '' && Number.isFinite(num)) {
                    if (c.id === 'mek_fission_burn_delta') payload.delta = num;
                    else payload.value = num;
                  } else payload.value = c.value;
                }
                void run(payload);
              }}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Native Mekanism 26x26 side tab using 9-sliced holder_left/right.png (26x9) and exact 1:1 18x18 icons. */
function NativeTab({
  side, x, y, width, height, icon, filter, title, active, statusDot, badge, onClick, disabled, scale,
}: {
  side: 'left' | 'right';
  x: number; y: number; width?: number; height?: number;
  icon: string; filter?: string; title: string; active?: boolean; statusDot?: 'on' | 'off'; badge?: number;
  onClick: () => void; disabled?: boolean; scale: number;
}) {
  useGameStore((s) => s.assetVersion);
  const holderUrl = clientAssets.getGuiTextureUrl(side === 'left' ? 'mekanism:gui/holder_left.png' : 'mekanism:gui/holder_right.png');
  const iconUrl = clientAssets.getGuiTextureUrl(icon);
  // Match Mekanism's exact native holder width (26px) + 18x18 icon + 4px top/bottom padding
  const w = width ?? 26;
  const h = height ?? 26;
  const hoverTip = useHoverTooltip(title);
  const bTop = 3 * scale;
  const bSide = 4 * scale;
  const bgStyle: CSSProperties = holderUrl
    ? {
        borderStyle: 'solid',
        borderTopWidth: bTop,
        borderBottomWidth: bTop,
        borderLeftWidth: bSide,
        borderRightWidth: bSide,
        borderImageSource: `url("${holderUrl}")`,
        borderImageSlice: '3 4 3 4 fill',
        borderImageWidth: `${bTop}px ${bSide}px`,
        borderImageRepeat: 'stretch',
        filter: filter ?? undefined,
      }
    : {
        background: '#475569',
        borderRadius: side === 'left' ? `${3 * scale}px 0 0 ${3 * scale}px` : `0 ${3 * scale}px ${3 * scale}px 0`,
      };
  return (
    <button
      type="button"
      className={`mek-native-tab ${side} ${active ? 'is-open' : ''}`}
      style={{ left: x * scale, top: y * scale, width: w * scale, height: h * scale }}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      {...hoverTip}
    >
      <span className="mek-native-tab-bg" style={bgStyle} />
      {iconUrl && (
        <img
          className="mek-native-tab-icon"
          src={iconUrl}
          alt=""
          draggable={false}
          style={{ width: 18 * scale, height: 18 * scale }}
        />
      )}
      {statusDot && (
        <span
          className={`mek-native-tab-dot ${statusDot === 'on' ? 'is-on' : 'is-off'}`}
          style={{
            width: Math.max(4, Math.round(3 * scale)),
            height: Math.max(4, Math.round(3 * scale)),
            bottom: Math.max(2, Math.round(2 * scale)),
            left: '50%',
            transform: 'translateX(-50%)',
          }}
        />
      )}
      {badge !== undefined && badge > 0 && (
        <span
          className="mek-native-tab-badge"
          style={{ fontSize: Math.max(8, Math.round(5.5 * scale)) }}
        >
          {badge > 99 ? '99+' : badge}
        </span>
      )}
    </button>
  );
}

export function MekMachineTools({
  winId,
  machine,
  width,
  height,
  scale = 1,
  variant = 'overlay',
}: {
  winId: string;
  machine: MachineMenuState;
  width?: number;
  height?: number;
  scale?: number;
  variant?: 'overlay' | 'inline';
}) {
  useGameStore((s) => s.assetVersion);
  const [panel, setPanel] = useState<PanelId | null>(null);
  const player = useGameStore((s) => s.player);
  const machineAction = useGameStore((s) => s.machineAction);
  const [redBusy, setRedBusy] = useState(false);
  const [sortBusy, setSortBusy] = useState(false);

  const upgradeInfos = (machine.upgrades ?? []).filter((u) => u.supported);
  const installable = player
    ? upgradeInfos.reduce((sum, u) => sum + Math.min(player.inventory[u.id] ?? 0, Math.max(0, u.max - u.count)), 0)
    : 0;
  const cfg = machine.mekConfig;
  const transmissions = cfg?.transmissions ?? [];
  const hasSide = transmissions.length > 0;
  const hasTransport = transmissions.some((t) => t.canEject) || cfg?.strictInput !== undefined;
  const hasFactory = Boolean(machine.mekFactory);
  const redstone = machine.mekRedstone;
  const hasRedstone = Boolean(redstone);
  const hasMultiblock = Boolean(machine.mekMultiblock?.formed);

  if (upgradeInfos.length === 0 && !hasSide && !hasFactory && !hasRedstone && !hasMultiblock) return null;

  const toggle = (id: PanelId) => setPanel((cur) => (cur === id ? null : id));
  const closePanel = () => setPanel(null);
  const cycleRedstone = () => {
    if (redBusy) return;
    setRedBusy(true);
    void machineAction({ machineId: winId, action: 'mek_redstone_mode' }).finally(() => setRedBusy(false));
  };
  const toggleSorting = () => {
    if (sortBusy) return;
    setSortBusy(true);
    void machineAction({ machineId: winId, action: 'mek_auto_sort' }).finally(() => setSortBusy(false));
  };

  const panelBody = panel === 'upgrades' ? <UpgradePage winId={winId} machine={machine} onClose={closePanel} />
    : panel === 'side' ? <SideConfigPage winId={winId} machine={machine} onClose={closePanel} />
    : panel === 'transport' ? <TransportConfigPage winId={winId} machine={machine} onClose={closePanel} />
    : panel === 'multiblock' ? <MultiblockPage winId={winId} machine={machine} onClose={closePanel} />
    : null;

  const icon = (key: string) => clientAssets.getGuiTextureUrl(key);
  const redIconKey = redstone?.mode === 'high' ? 'mekanism:gui/redstone_control_high.png'
    : redstone?.mode === 'low' ? 'mekanism:gui/redstone_control_low.png'
    : 'mekanism:gui/redstone_control_disabled.png';
  const redFilter = redstone?.mode === 'high'
    ? 'sepia(0.55) hue-rotate(85deg) saturate(1.8) brightness(0.95)'
    : redstone?.mode === 'low'
      ? 'sepia(0.65) hue-rotate(-30deg) saturate(2.1) brightness(0.95)'
      : 'brightness(0.92)';

  if (variant === 'inline') {
    const btn = (key: string, label: string, title: string, active: boolean, onClick: () => void, disabled = false) => {
      const url = icon(key);
      return (
        <button type="button" className={`mini-btn mek-inline-btn ${active ? 'accent' : ''}`} disabled={disabled} onClick={onClick} {...tipProps(title)}>
          {url && <img className="mek-inline-icon" src={url} alt="" draggable={false} />}
          <span>{label}</span>
        </button>
      );
    };
    return (
      <div className="mek-tools-inline">
        <div className="mek-tools-inline-bar">
          {upgradeInfos.length > 0 && btn('mekanism:gui/upgrade.png', `升级插件${installable > 0 ? ` (${installable})` : ''}`, '升级插件页面', panel === 'upgrades', () => toggle('upgrades'))}
          {hasSide && btn('mekanism:gui/configuration.png', '接口配置', '接口配置', panel === 'side', () => toggle('side'))}
          {hasTransport && btn('mekanism:gui/transporter_config.png', '输出配置', '自动输出 / 严格输入', panel === 'transport', () => toggle('transport'))}
          {hasFactory && btn('mekanism:gui/sorting.png', `自动均分：${machine.mekFactory?.sorting ? '开' : '关'}`, '工厂自动均分', Boolean(machine.mekFactory?.sorting), toggleSorting, sortBusy)}
          {hasRedstone && redstone && btn(redIconKey, `红石：${REDSTONE_LABEL[redstone.mode] ?? redstone.mode}`, '循环切换红石控制模式', false, cycleRedstone, redBusy)}
          {hasMultiblock && btn('mekanism:gui/stats.png', '多方块结构', '多方块统计与控制', panel === 'multiblock', () => toggle('multiblock'))}
        </div>
        {panelBody && <div className="mek-tool-panel is-inline">{panelBody}</div>}
      </div>
    );
  }

  const guiW = width ?? 176;
  const guiH = height ?? 80;
  const tabW = 26;
  const tabH = 26;
  const tabStep = 28;

  type TabEntry = {
    key: string;
    side: 'left' | 'right';
    x: number;
    y: number;
    icon: string;
    filter?: string;
    title: string;
    active: boolean;
    statusDot?: 'on' | 'off';
    badge?: number;
    disabled?: boolean;
    onClick: () => void;
  };

  const tabEntries: TabEntry[] = [];
  let leftY = 4;
  if (hasSide) {
    tabEntries.push({
      key: 'side', side: 'left', x: -tabW, y: leftY,
      icon: 'mekanism:gui/configuration.png',
      filter: 'sepia(0.55) hue-rotate(115deg) saturate(1.45) brightness(0.95)',
      title: '接口配置',
      active: panel === 'side',
      onClick: () => toggle('side'),
    });
    leftY += tabStep;
  }
  if (hasTransport) {
    tabEntries.push({
      key: 'transport', side: 'left', x: -tabW, y: leftY,
      icon: 'mekanism:gui/transporter_config.png',
      filter: 'sepia(0.55) hue-rotate(175deg) saturate(1.6) brightness(0.95)',
      title: '输出配置（自动输出 / 严格输入）',
      active: panel === 'transport',
      onClick: () => toggle('transport'),
    });
    leftY += tabStep;
  }
  if (hasFactory) {
    const sortingOn = Boolean(machine.mekFactory?.sorting);
    tabEntries.push({
      key: 'sorting', side: 'left', x: -tabW, y: leftY,
      icon: 'mekanism:gui/sorting.png',
      filter: sortingOn ? 'sepia(0.6) hue-rotate(18deg) saturate(1.75) brightness(1.0)' : 'brightness(0.88)',
      title: `自动均分：${sortingOn ? '开' : '关'}（点击切换）`,
      active: sortingOn,
      statusDot: sortingOn ? 'on' : 'off',
      disabled: sortBusy,
      onClick: toggleSorting,
    });
  }

  let rightY = 4;
  if (upgradeInfos.length > 0) {
    tabEntries.push({
      key: 'upgrades', side: 'right', x: guiW, y: rightY,
      icon: 'mekanism:gui/upgrade.png',
      filter: 'sepia(0.65) hue-rotate(5deg) saturate(1.85) brightness(0.98)',
      title: '升级插件',
      active: panel === 'upgrades',
      badge: installable,
      onClick: () => toggle('upgrades'),
    });
    rightY += tabStep;
  }
  if (hasMultiblock) {
    tabEntries.push({
      key: 'multiblock', side: 'right', x: guiW, y: rightY,
      icon: 'mekanism:gui/stats.png',
      filter: 'sepia(0.55) hue-rotate(205deg) saturate(1.45) brightness(0.96)',
      title: '多方块结构与控制',
      active: panel === 'multiblock',
      onClick: () => toggle('multiblock'),
    });
    rightY += tabStep;
  }
  if (hasRedstone && redstone) {
    const redY = Math.max(rightY, guiH - tabH - 4);
    tabEntries.push({
      key: 'redstone', side: 'right', x: guiW, y: redY,
      icon: redIconKey,
      filter: redFilter,
      title: `红石控制：${REDSTONE_LABEL[redstone.mode] ?? redstone.mode}（点击切换）`,
      active: false,
      disabled: redBusy,
      onClick: cycleRedstone,
    });
  }

  const panelW = Math.min(340, Math.max(252, (guiW - 10) * scale));
  const panelLeft = Math.max(4, Math.round((guiW * scale - panelW) / 2));
  const panelMaxH = Math.min(380, Math.max(250, guiH * scale + 160));

  return (
    <>
      {tabEntries.map((tab) => (
        <NativeTab
          key={tab.key}
          side={tab.side}
          x={tab.x}
          y={tab.y}
          width={tabW}
          height={tabH}
          icon={tab.icon}
          filter={tab.filter}
          title={tab.title}
          active={tab.active}
          statusDot={tab.statusDot}
          badge={tab.badge}
          scale={scale}
          disabled={tab.disabled}
          onClick={tab.onClick}
        />
      ))}
      {panelBody && (
        <div
          className="mek-tool-panel"
          style={{
            position: 'absolute',
            left: panelLeft,
            top: Math.max(16, 18 * scale),
            width: panelW,
            maxHeight: panelMaxH,
            zIndex: 30,
          }}
        >
          {panelBody}
        </div>
      )}
    </>
  );
}
