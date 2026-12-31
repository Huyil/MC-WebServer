import { useEffect, useMemo, useRef, useState } from 'react';
import type { MachineMenuState, MachineSlot } from '@wmp/protocol';
import { useGameStore, type OpenMachineWindow } from '../store/gameStore';
import { getLocalizedNameFromMap } from '../lib/i18n';
import { clientAssets } from '../lib/assets';
import { gatewayClient } from '../lib/ws-client';
import {
  beginItemPointerDrag,
  readHtml5Drag,
  registerDropZone,
  useItemDragState,
  type DragItemPayload,
} from '../lib/itemDrag';
import { ItemBadge, formatCount } from '../components/ItemBadge';
import { FloatingWindow } from '../components/FloatingWindow';
import { CreateFilterPanel } from './CreateFilterModal';
import { showItemTooltip, moveItemTooltip, hideItemTooltip } from '../components/ItemTooltip';
import { VanillaGui, type VanillaGuiBar, type VanillaGuiLabel, type VanillaGuiSlot } from '../components/VanillaGui';
import { VanillaWindow } from '../components/VanillaWindow';
import { isMobileBrowser } from '../lib/mobile-input';
import {
  buildMachineVanillaLayout,
  MEK_SLOT_TEXTURE,
  mekSlotFrameTexture,
  VANILLA_GENERIC_54,
} from '../lib/guiLayouts';

const ROLE_LABEL: Record<NonNullable<MachineSlot['role']>, string> = {
  input: '输入',
  output: '输出',
  fuel: '燃料',
  upgrade: '升级',
  storage: '存储',
  energy: '充放电',
  extra: '辅料',
  cell: '硬盘槽',
};

function Ae2PriorityControl({
  pos,
  width,
  scale,
}: {
  pos: { x: number; y: number; z: number };
  width: number;
  scale: number;
}) {
  const { x, y, z } = pos;
  const getAe2Priority = useGameStore((s) => s.getAe2Priority);
  const setAe2Priority = useGameStore((s) => s.setAe2Priority);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [current, setCurrent] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await getAe2Priority({ x, y, z });
      if (res.ok) {
        setCurrent(res.priority);
        setValue(String(res.priority));
        setError(null);
      } else {
        setError(res.error ?? '读取优先级失败');
      }
    } catch {
      setError('读取优先级失败');
    }
  };

  const confirm = async () => {
    const parsed = Number.parseInt(value.trim(), 10);
    if (!Number.isFinite(parsed)) {
      setError('请输入整数');
      return;
    }
    setBusy(true);
    try {
      const res = await setAe2Priority({ x, y, z }, parsed);
      if (res.ok) {
        const next = res.priority ?? parsed;
        setCurrent(next);
        setValue(String(next));
        setOpen(false);
        setError(null);
      } else {
        setError(res.error ?? '设置优先级失败');
      }
    } catch {
      setError('设置优先级失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        className="vg-priority-open"
        style={{ left: 152 * scale, top: -5 * scale, width: 20 * scale, height: 20 * scale, fontSize: 8 * scale }}
        title={`存储优先级${current !== null ? `：${current}` : ''}`}
        onClick={() => {
          if (!open) void load();
          else setError(null);
          setOpen(!open);
        }}
      >
        P
      </button>
      {open && (
        <div
          className="vg-priority-panel"
          style={{
            left: (width - 120) * scale,
            top: 16 * scale,
            width: 114 * scale,
            padding: 4 * scale,
          }}
        >
          <div className="vg-priority-title" style={{ fontSize: 7.5 * scale }}>
            存储优先级{current !== null ? `（当前 ${current}）` : ''}
          </div>
          <input
            className="vg-priority-input"
            style={{ height: 12 * scale, fontSize: 7.5 * scale, marginTop: 3 * scale }}
            value={value}
            inputMode="numeric"
            autoFocus
            disabled={busy}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void confirm();
              else if (e.key === 'Escape') {
                setOpen(false);
                setError(null);
              }
            }}
          />
          <div className="vg-priority-row" style={{ gap: 3 * scale, marginTop: 3 * scale }}>
            <button
              className="vg-priority-btn"
              style={{ height: 13 * scale, fontSize: 7 * scale }}
              disabled={busy}
              onClick={() => void confirm()}
            >
              确认
            </button>
            <button
              className="vg-priority-btn"
              style={{ height: 13 * scale, fontSize: 7 * scale }}
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setError(null);
              }}
            >
              取消
            </button>
          </div>
          {error && (
            <div className="vg-priority-error" style={{ fontSize: 6.5 * scale, marginTop: 2 * scale }}>
              {error}
            </div>
          )}
        </div>
      )}
    </>
  );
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

/** Mekanism-style upgrade tab attached to the top-right edge of the machine GUI (mekanism:gui/upgrade.png). */
function MekUpgradeTab({
  winId,
  machine,
  width,
  scale,
}: {
  winId: string;
  machine: MachineMenuState;
  width: number;
  scale: number;
}) {
  useGameStore((s) => s.assetVersion);
  const player = useGameStore((s) => s.player);
  const transferMachine = useGameStore((s) => s.transferMachine);
  const pushToast = useGameStore((s) => s.pushToast);
  const [busy, setBusy] = useState(false);

  const upgradeUrl = clientAssets.getGuiTextureUrl('mekanism:gui/upgrade.png');
  const holderUrl = clientAssets.getGuiTextureUrl('mekanism:gui/holder_right.png');
  const upgradeInfos = (machine.upgrades ?? []).filter((u) => u.supported);
  const installedTotal = upgradeInfos.reduce((sum, u) => sum + u.count, 0);
  const installable = player
    ? upgradeInfos.reduce(
        (sum, u) => sum + Math.min(player.inventory[u.id] ?? 0, Math.max(0, u.max - u.count)),
        0,
      )
    : 0;
  const installedText = upgradeInfos
    .filter((u) => u.count > 0)
    .map((u) => `${MEK_UPGRADE_LABEL[u.id] ?? u.id.replace('mekanism:upgrade_', '')} ${u.count}/${u.max}`)
    .join('、');

  const handleInstall = async (uninstall: boolean) => {
    if (busy) return;
    const st = useGameStore.getState();
    const curMenu = st.openMachines.find((w) => w.id === winId)?.menu ?? machine;
    const curPlayer = st.player;
    const infos = (curMenu.upgrades ?? []).filter((u) => u.supported);
    if (infos.length === 0) {
      pushToast('info', '该机器没有升级槽位');
      return;
    }
    if (!curPlayer) return;
    setBusy(true);
    try {
      if (uninstall) {
        const before = infos.reduce((sum, u) => sum + u.count, 0);
        if (before <= 0) {
          pushToast('info', '没有已安装的升级插件');
          return;
        }
        for (const u of infos) {
          if (u.count > 0) {
            await transferMachine({ machineId: winId, direction: 'to_player', itemId: u.id, amount: u.count });
          }
        }
        const afterMenu = useGameStore.getState().openMachines.find((w) => w.id === winId)?.menu ?? curMenu;
        const after = (afterMenu.upgrades ?? [])
          .filter((u) => u.supported)
          .reduce((sum, u) => sum + u.count, 0);
        const removed = Math.max(0, before - after);
        if (removed > 0) pushToast('success', `已卸载 ${removed} 个升级插件`);
        else pushToast('error', '升级插件未能卸载');
      } else {
        const plan = infos
          .map((u) => ({
            id: u.id,
            amount: Math.min(curPlayer.inventory[u.id] ?? 0, Math.max(0, u.max - u.count)),
          }))
          .filter((p) => p.amount > 0);
        if (plan.length === 0) {
          pushToast('info', '背包中没有可安装的升级插件');
          return;
        }
        const before = infos.reduce((sum, u) => sum + u.count, 0);
        for (const step of plan) {
          await transferMachine({ machineId: winId, direction: 'to_machine', itemId: step.id, amount: step.amount });
        }
        const afterMenu = useGameStore.getState().openMachines.find((w) => w.id === winId)?.menu ?? curMenu;
        const after = (afterMenu.upgrades ?? [])
          .filter((u) => u.supported)
          .reduce((sum, u) => sum + u.count, 0);
        const installed = Math.max(0, after - before);
        if (installed > 0) pushToast('success', `已安装 ${installed} 个升级插件`);
        else pushToast('error', '升级插件未能安装（已达上限或机器不支持）');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className={`vg-upgrade-tab ${busy ? 'busy' : ''}`}
      style={{
        left: width * scale,
        top: 6 * scale,
        width: 26 * scale,
        height: 26 * scale,
        ...(holderUrl
          ? {
              borderStyle: 'solid',
              borderWidth: 4 * scale,
              borderImageSource: `url("${holderUrl}")`,
              borderImageSlice: '4 fill',
              borderImageWidth: `${4 * scale}px`,
              borderImageRepeat: 'stretch',
            }
          : {}),
      }}
      title={[
        '安装/升级插件',
        upgradeInfos.length === 0
          ? '该机器没有升级槽位'
          : `已安装：${installedText || '无'}（共 ${installedTotal} 个）`,
        `背包可安装升级：${installable} 个`,
        '左键：安装背包中的升级插件；Shift+左键：卸载全部已安装升级',
      ].join('\n')}
      aria-label="安装/升级插件"
      onClick={(e) => void handleInstall(e.shiftKey)}
    >
      {upgradeUrl && (
        <img
          className="vg-upgrade-icon"
          src={upgradeUrl}
          alt=""
          draggable={false}
          style={{ width: 18 * scale, height: 18 * scale, imageRendering: 'pixelated' }}
        />
      )}
      {installable > 0 && (
        <span className="vg-upgrade-badge" style={{ fontSize: Math.max(8, Math.round(6.5 * scale)) }}>
          {installable > 99 ? '99+' : installable}
        </span>
      )}
    </button>
  );
}

function MachineFloatingItem({ win }: { win: OpenMachineWindow }) {
  const player = useGameStore((s) => s.player);
  const itemMap = useGameStore((s) => s.itemMap);
  const transferMachine = useGameStore((s) => s.transferMachine);
  const updateMachineMenu = useGameStore((s) => s.updateMachineMenu);
  const closeMachine = useGameStore((s) => s.closeMachine);
  const uiRenderMode = useGameStore((s) => s.uiRenderMode);
  const vanillaGuiScale = useGameStore((s) => s.vanillaGuiScale);
  const { hoveredZone } = useItemDragState();
  // Filter slots embedded beside container slots for dual-purpose hosts such as the Create Basin.
  const embeddedFilter = useGameStore((s) => s.createFilterEmbedded[win.id] ?? null);
  const hasEmbeddedFilter = Boolean(embeddedFilter && embeddedFilter.kind === 'block');

  const [dragOverSlot, setDragOverSlot] = useState<number | null>(null);
  const [dragOverFluid, setDragOverFluid] = useState<number | null>(null);
  const [dragOverList, setDragOverList] = useState(false);
  const [filterQuery, setFilterQuery] = useState('');
  const mobileTouch = isMobileBrowser();
  const machine = win.menu;

  useEffect(() => {
    const { x, y, z } = machine.pos;
    const face = machine.face;
    const timer = window.setInterval(() => {
      void gatewayClient
        .call<MachineMenuState>('menu.state', { x, y, z, ...(face ? { face } : {}) })
        .then((next) => updateMachineMenu(win.id, next))
        .catch(() => {});
    }, 1000);
    return () => window.clearInterval(timer);
  }, [win.id, machine.pos.x, machine.pos.y, machine.pos.z, machine.face, updateMachineMenu]);

  const applySlotDrop = (payload: DragItemPayload, slotIndex?: number) => {
    const curPlayer = useGameStore.getState().player;
    if (!curPlayer) return;
    if ((payload.source === 'inventory' || payload.source === 'hotbar') && payload.itemId) {
      const have = curPlayer.inventory[payload.itemId] ?? 0;
      if (have > 0) {
        void transferMachine({
          machineId: win.id,
          direction: 'to_machine',
          itemId: payload.itemId,
          amount: Math.min(64, have),
          ...(payload.playerSlot !== undefined ? { playerSlot: payload.playerSlot } : {}),
          ...(slotIndex !== undefined ? { slotIndex } : {}),
        });
      }
    } else if (payload.source === 'machine' && payload.slotIndex !== undefined && payload.srcPos) {
      if (payload.machineId === win.id && (slotIndex === undefined || payload.slotIndex === slotIndex)) {
        return;
      }
      void transferMachine({
        machineId: win.id,
        direction: 'machine_to_machine',
        srcPos: payload.srcPos,
        srcSlot: payload.slotIndex,
        ...(slotIndex !== undefined ? { slotIndex } : {}),
        amount: 64,
      });
    }
  };

  const applyFluidDrop = (payload: DragItemPayload, tankIndex: number) => {
    if ((payload.source === 'inventory' || payload.source === 'hotbar') && payload.itemId) {
      void transferMachine({
        machineId: win.id,
        direction: 'fluid_interact',
        tankIndex,
        itemId: payload.itemId,
      });
    } else if (payload.source === 'machine' && payload.slotIndex !== undefined && payload.srcPos) {
      void transferMachine({
        machineId: win.id,
        direction: 'fluid_interact',
        tankIndex,
        srcPos: payload.srcPos,
        srcSlot: payload.slotIndex,
        itemId: payload.itemId,
      });
    }
  };

  const slotDropRef = useRef(applySlotDrop);
  slotDropRef.current = applySlotDrop;
  const fluidDropRef = useRef(applyFluidDrop);
  fluidDropRef.current = applyFluidDrop;

  const slotKey = machine.slots.map((s) => s.index).join(',');
  const fluidCount = machine.fluids?.length ?? 0;
  useEffect(() => {
    const unsubs: Array<() => void> = [];
    for (const s of machine.slots) {
      const idx = s.index;
      unsubs.push(registerDropZone(`machine-slot:${win.id}:${idx}`, (payload) => slotDropRef.current(payload, idx)));
    }
    unsubs.push(registerDropZone(`machine-list:${win.id}`, (payload) => slotDropRef.current(payload, undefined)));
    for (let i = 0; i < fluidCount; i++) {
      const idx = i;
      unsubs.push(registerDropZone(`machine-fluid:${win.id}:${idx}`, (payload) => fluidDropRef.current(payload, idx)));
    }
    return () => {
      for (const fn of unsubs) fn();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.id, slotKey, fluidCount]);

  const labelOf = (id: string, fallback?: string) => getLocalizedNameFromMap(id, itemMap, fallback);

  const isMek = machine.uiStyle === 'mekanism';
  const hasMeters = Boolean(
    machine.energy ||
      machine.progress ||
      machine.burn ||
      (machine.fluids && machine.fluids.length > 0) ||
      (machine.chemicals && machine.chemicals.length > 0),
  );
  const hasCellSlots = machine.slots.some((s) => s.role === 'cell');
  const hasTypedRoles = machine.slots.some((s) => (s.role ?? 'storage') !== 'storage');
  const isPureStorage = !hasMeters && !hasTypedRoles;

  const isFurnaceStyle = useMemo(() => {
    if (isMek) return false;
    const roles = new Set(machine.slots.map((s) => s.role ?? 'storage'));
    return roles.has('fuel') && (roles.has('input') || roles.has('energy'));
  }, [isMek, machine.slots]);

  const groupedStorage = useMemo(() => {
    if (!isPureStorage) return [];
    const q = filterQuery.trim().toLowerCase();
    return machine.slots.filter((s) => {
      if (!s.item) return false;
      if (!q) return true;
      const name = labelOf(s.item.id).toLowerCase();
      return s.item.id.toLowerCase().includes(q) || name.includes(q);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPureStorage, machine.slots, filterQuery, itemMap]);

  if (!player) return null;

  const energyPct =
    machine.energy && machine.energy.capacity > 0
      ? Math.min(100, Math.round((machine.energy.stored / machine.energy.capacity) * 100))
      : 0;
  const progPct =
    machine.progress && machine.progress.max > 0
      ? Math.min(100, Math.round((machine.progress.current / machine.progress.max) * 100))
      : 0;
  const burnPct =
    machine.burn && machine.burn.max > 0
      ? Math.min(100, Math.round((machine.burn.current / machine.burn.max) * 100))
      : 0;

  const handleDropOnMachineSlot = (e: React.DragEvent, slotIndex?: number) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverSlot(null);
    setDragOverList(false);
    const payload = readHtml5Drag(e);
    if (!payload) return;
    applySlotDrop(payload, slotIndex);
  };

  const handleFluidDrop = (e: React.DragEvent, tankIndex: number) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverFluid(null);
    const payload = readHtml5Drag(e);
    if (!payload) return;
    applyFluidDrop(payload, tankIndex);
  };

  const renderSlotBtn = (slot: MachineSlot, showRole = hasTypedRoles) => {
    const role = slot.role ?? 'storage';
    const zoneId = `machine-slot:${win.id}:${slot.index}`;
    const isOver = dragOverSlot === slot.index || hoveredZone === zoneId;
    const slotPayload: DragItemPayload | null = slot.item
      ? {
          source: 'machine',
          slotIndex: slot.index,
          itemId: slot.item.id,
          machineId: win.id,
          srcPos: machine.pos,
        }
      : null;
    return (
      <button
        key={slot.index}
        data-drop-zone={zoneId}
        className={`inv-slot ${showRole && role !== 'storage' ? `mek-slot role-${role}` : ''} ${isOver ? 'drag-over' : ''}`}
        onPointerDown={(e) => {
          if (slotPayload) beginItemPointerDrag(e, slotPayload);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'move';
          if (dragOverSlot !== slot.index) setDragOverSlot(slot.index);
        }}
        onDragLeave={() => {
          if (dragOverSlot === slot.index) setDragOverSlot(null);
        }}
        onDrop={(e) => handleDropOnMachineSlot(e, slot.index)}
        onClick={(e) => {
          if (e.shiftKey && slot.item) {
            void transferMachine({ machineId: win.id, direction: 'to_player', slotIndex: slot.index, amount: 64 });
            return;
          }
          if (!e.shiftKey && !slot.item && role === 'cell') {
            const heldId = player.hotbar[player.selectedHotbar];
            if (heldId && (player.inventory[heldId] ?? 0) > 0) {
              void transferMachine({
                machineId: win.id,
                direction: 'to_machine',
                itemId: heldId,
                amount: 1,
                playerSlot: player.selectedHotbar,
                slotIndex: slot.index,
              });
            }
          }
        }}
        onMouseEnter={(e) => {
          if (slot.item) {
            showItemTooltip({
              itemId: slot.item.id,
              count: slot.item.count,
              hint: `[${ROLE_LABEL[role]} #${slot.index}] 拖拽至背包或其他机器槽位 · Shift+左键快速取出`,
              x: e.clientX,
              y: e.clientY,
            });
          } else {
            showItemTooltip({
              itemId: machine.blockId,
              hint:
                role === 'cell'
                  ? `[${ROLE_LABEL[role]} #${slot.index}] 空硬盘槽 · 拖入存储元件或点击放入当前快捷栏物品`
                  : `[${ROLE_LABEL[role]} #${slot.index}] 空槽位 · 从下方背包拖入物品`,
              x: e.clientX,
              y: e.clientY,
            });
          }
        }}
        onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
        onMouseLeave={hideItemTooltip}
      >
        {showRole && role !== 'storage' && <span className={`slot-role-tag role-${role}`}>{ROLE_LABEL[role]}</span>}
        {slot.item ? (
          <>
            <ItemBadge id={slot.item.id} stack={slot.item} size={28} disableTooltip />
            {!slot.item.pattern && <span className="slot-count">{formatCount(slot.item.count)}</span>}
          </>
        ) : (
          <span className="muted" style={{ fontSize: 9.5 }}>
            {showRole && role !== 'storage' ? ROLE_LABEL[role] : `#${slot.index}`}
          </span>
        )}
      </button>
    );
  };

  const emptyCount = machine.slots.filter((s) => !s.item).length;

  const vanillaLayout = (() => {
    if (uiRenderMode !== 'vanilla') return null;
    if (isPureStorage) {
      const positions = new Map<number, { x: number; y: number }>();
      machine.slots.slice(0, 54).forEach((s, i) => {
        positions.set(s.index, { x: 7 + (i % 9) * 18, y: 17 + Math.floor(i / 9) * 18 });
      });
      return {
        layout: { ...VANILLA_GENERIC_54, slotTexture: null },
        positions,
        bars: [] as VanillaGuiBar[],
        labels: [] as VanillaGuiLabel[],
        slotRoles: new Map<number, string>(),
      };
    }
    const built = buildMachineVanillaLayout(machine);
    return {
      layout: built.layout,
      positions: built.slotPositions,
      bars: built.bars,
      labels: built.labels,
      slotRoles: built.slotRoles,
    };
  })();

  if (uiRenderMode === 'vanilla' && vanillaLayout) {
    const { layout, positions, bars, labels, slotRoles } = vanillaLayout;
    const scale = vanillaGuiScale;
    const bakedSlots = layout.slotTexture === null;
    const mekSlots = layout.slotTexture === MEK_SLOT_TEXTURE;
    const makeVanillaSlot = (slot: MachineSlot): VanillaGuiSlot | null => {
      const pos = positions.get(slot.index);
      if (!pos) return null;
      const role = slotRoles.get(slot.index) ?? slot.role ?? 'storage';
      const zoneId = `machine-slot:${win.id}:${slot.index}`;
      const slotPayload: DragItemPayload | null = slot.item
        ? {
            source: 'machine',
            slotIndex: slot.index,
            itemId: slot.item.id,
            machineId: win.id,
            srcPos: machine.pos,
          }
        : null;
      return {
        x: pos.x,
        y: pos.y,
        item: slot.item,
        zoneId,
        highlight: dragOverSlot === slot.index || hoveredZone === zoneId,
        ...(bakedSlots ? { frame: false } : {}),
        ...(mekSlots ? { frameTexture: mekSlotFrameTexture(role) } : {}),
        onPointerDown: (e) => {
          if (slotPayload) beginItemPointerDrag(e, slotPayload);
        },
        onDragOver: (e) => {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'move';
          if (dragOverSlot !== slot.index) setDragOverSlot(slot.index);
        },
        onDragLeave: () => {
          if (dragOverSlot === slot.index) setDragOverSlot(null);
        },
        onDrop: (e) => handleDropOnMachineSlot(e, slot.index),
        onClick: (e) => {
          if (e.shiftKey && slot.item) {
            void transferMachine({ machineId: win.id, direction: 'to_player', slotIndex: slot.index, amount: 64 });
            return;
          }
          if (!e.shiftKey && !slot.item && role === 'cell') {
            const heldId = player.hotbar[player.selectedHotbar];
            if (heldId && (player.inventory[heldId] ?? 0) > 0) {
              void transferMachine({
                machineId: win.id,
                direction: 'to_machine',
                itemId: heldId,
                amount: 1,
                playerSlot: player.selectedHotbar,
                slotIndex: slot.index,
              });
            }
          }
        },
        onMouseEnter: (e) => {
          if (mobileTouch) return;
          if (slot.item) {
            showItemTooltip({
              itemId: slot.item.id,
              count: slot.item.count,
              hint: `[${ROLE_LABEL[role as keyof typeof ROLE_LABEL] ?? role} #${slot.index}] 拖拽至背包或其他机器槽位 · Shift+左键快速取出`,
              x: e.clientX,
              y: e.clientY,
            });
          } else {
            showItemTooltip({
              itemId: machine.blockId,
              hint: `[${ROLE_LABEL[role as keyof typeof ROLE_LABEL] ?? role} #${slot.index}] 空槽位 · 从下方背包拖入物品`,
              x: e.clientX,
              y: e.clientY,
            });
          }
        },
        onMouseMove: (e) => {
          if (!mobileTouch) moveItemTooltip(e.clientX, e.clientY);
        },
        onMouseLeave: () => {
          if (!mobileTouch) hideItemTooltip();
        },
      };
    };

    const machineSlots = machine.slots
      .map((s) => makeVanillaSlot(s))
      .filter((s): s is VanillaGuiSlot => s !== null);

    const interactiveBars: VanillaGuiBar[] = bars.map((bar) => {
      if (bar.kind !== 'fluid') return bar;
      const tankIndex = bar.tankIndex ?? 0;
      const zoneId = `machine-fluid:${win.id}:${tankIndex}`;
      const fl = machine.fluids?.[tankIndex];
      return {
        ...bar,
        zoneId,
        highlight: dragOverFluid === tankIndex || hoveredZone === zoneId,
        onClick: () => {
          const heldId = player.hotbar[player.selectedHotbar];
          if (heldId) {
            void transferMachine({
              machineId: win.id,
              direction: 'fluid_interact',
              tankIndex,
              itemId: heldId,
            });
          }
        },
        onDragOver: (e) => {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'copy';
          if (dragOverFluid !== tankIndex) setDragOverFluid(tankIndex);
        },
        onDragLeave: () => {
          if (dragOverFluid === tankIndex) setDragOverFluid(null);
        },
        onDrop: (e) => handleFluidDrop(e, tankIndex),
        onMouseEnter: (e) => {
          if (!fl) return;
          showItemTooltip({
            itemId: fl.id,
            count: fl.amount,
            hint: `流体 #${tankIndex + 1} · ${fl.amount}/${fl.capacity} mB · 拖入水桶/储罐或点击（使用快捷栏物品）交互`,
            x: e.clientX,
            y: e.clientY,
          });
        },
        onMouseMove: (e) => moveItemTooltip(e.clientX, e.clientY),
        onMouseLeave: hideItemTooltip,
      };
    });

    const showPriority = machine.blockId === 'ae2:drive' || machine.blockId === 'ae2:chest';
    const embeddedFilterPanel = hasEmbeddedFilter && embeddedFilter ? (
      <div
        style={{
          width: 340,
          flex: '0 0 340px',
          minWidth: 0,
          maxHeight: 'calc(100vh - 150px)',
          overflowY: 'auto',
        }}
      >
        <CreateFilterPanel state={embeddedFilter} machineId={win.id} compact />
      </div>
    ) : null;

    return (
      <VanillaWindow
        windowId={win.id}
        x={win.x}
        y={win.y}
        zIndex={win.zIndex}
        width={layout.width * scale + (embeddedFilterPanel ? 348 : 0)}
        height={layout.height * scale}
        onClose={() => closeMachine(win.id)}
        title={labelOf(machine.blockId, machine.title)}
      >
        <div style={embeddedFilterPanel ? { display: 'flex', alignItems: 'flex-start', gap: 8 } : undefined}>
        <VanillaGui
          texture={layout.texture ?? null}
          textureRect={layout.textureRect}
          textureSlice={layout.textureSlice}
          bgRegions={layout.regions}
          slotTexture={layout.slotTexture}
          width={layout.width}
          height={layout.height}
          scale={scale}
          slots={machineSlots}
          bars={interactiveBars}
          labels={[
            { x: 8, y: 6, text: labelOf(machine.blockId, machine.title), color: '#404040', shadow: false, size: 1 },
            ...labels,
          ]}
        >
          {showPriority && <Ae2PriorityControl pos={machine.pos} width={layout.width} scale={scale} />}
          {isMek && <MekUpgradeTab winId={win.id} machine={machine} width={layout.width} scale={scale} />}
        </VanillaGui>
        {embeddedFilterPanel}
        </div>
      </VanillaWindow>
    );
  }

  return (
    <FloatingWindow
      windowId={win.id}
      x={win.x}
      y={win.y}
      zIndex={win.zIndex}
      width={hasEmbeddedFilter ? 860 : isPureStorage ? 540 : 500}
      className={isMek ? 'mek-modal' : ''}
      onClose={() => closeMachine(win.id)}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
          <ItemBadge id={machine.blockId} size={22} disableTooltip />
          <span>{labelOf(machine.blockId, machine.title)}</span>
          {isMek && <span className="tag-chip mek">Mekanism</span>}
        </span>
      }
      subtitle={`(${machine.pos.x}, ${machine.pos.y}, ${machine.pos.z}) · ${isPureStorage ? `容器列表 · 空槽 ${emptyCount}/${machine.slots.length}` : hasEmbeddedFilter ? '容器槽 + 过滤槽并列 · 拖拽或 Shift+左键交互 · Esc 关闭' : '拖拽或 Shift+左键交互 · Esc 关闭鼠标所在窗口'}`}
    >
      <div style={hasEmbeddedFilter ? { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 12 } : undefined}>
        <div style={hasEmbeddedFilter ? { flex: '1 1 360px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 } : undefined}>
      {hasMeters && (
        <div className="machine-meters" style={{ marginBottom: 8 }}>
          {machine.energy && (
            <div className="meter-card">
              <div className="meter-head">
                <span>⚡ 能量</span>
                <span>
                  {formatCount(machine.energy.stored)} / {formatCount(machine.energy.capacity)} {machine.energy.unit ?? 'FE'} ({energyPct}%)
                </span>
              </div>
              <div className="progress-track">
                <div className="progress-fill energy" style={{ width: `${energyPct}%` }} />
              </div>
            </div>
          )}

          {machine.progress && (
            <div className="meter-card">
              <div className="meter-head">
                <span>⚙ 加工进度</span>
                <span>{progPct}%</span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${progPct}%` }} />
              </div>
            </div>
          )}

          {machine.burn && (
            <div className="meter-card">
              <div className="meter-head">
                <span>🔥 燃烧燃料</span>
                <span>{burnPct}%</span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${burnPct}%`, background: '#ff8a3d' }} />
              </div>
            </div>
          )}

          {machine.chemicals?.map((ch, i) => {
            const cp = ch.capacity > 0 ? Math.min(100, Math.round((ch.amount / ch.capacity) * 100)) : 0;
            return (
              <div key={`chem-${i}`} className="meter-card">
                <div className="meter-head">
                  <span>⚗ 化学品 #{i + 1}: {labelOf(ch.id, ch.name)}</span>
                  <span>
                    {ch.amount} / {ch.capacity} mB
                  </span>
                </div>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${cp}%`, background: ch.color || '#a77bff' }} />
                </div>
              </div>
            );
          })}

          {machine.fluids?.map((fl, i) => {
            const fp = fl.capacity > 0 ? Math.min(100, Math.round((fl.amount / fl.capacity) * 100)) : 0;
            const heldId = player.hotbar[player.selectedHotbar];
            const fZone = `machine-fluid:${win.id}:${i}`;
            const isOver = dragOverFluid === i || hoveredZone === fZone;
            return (
              <div
                key={`fl-${i}`}
                data-drop-zone={fZone}
                className={`meter-card fluid-drop-card ${isOver ? 'drag-over' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'copy';
                  if (dragOverFluid !== i) setDragOverFluid(i);
                }}
                onDragLeave={() => {
                  if (dragOverFluid === i) setDragOverFluid(null);
                }}
                onDrop={(e) => handleFluidDrop(e, i)}
                onClick={() => {
                  if (heldId) {
                    void transferMachine({ machineId: win.id, direction: 'fluid_interact', tankIndex: i, itemId: heldId });
                  }
                }}
              >
                <div className="meter-head">
                  <span>💧 流体 #{i + 1}: {labelOf(fl.id)}</span>
                  <span>
                    {fl.amount} / {fl.capacity} mB
                  </span>
                </div>
                <div className="progress-track">
                  <div className="progress-fill fluid" style={{ width: `${fp}%` }} />
                </div>
                <div className="panel-sub" style={{ marginTop: 3 }}>
                  拖入水桶/储罐或点击（使用热栏物品）交互流体
                </div>
              </div>
            );
          })}
        </div>
      )}

      {isPureStorage ? (
        <div
          data-drop-zone={`machine-list:${win.id}`}
          className={`storage-card-wrap ${dragOverList || hoveredZone === `machine-list:${win.id}` ? 'drag-over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'move';
            if (!dragOverList) setDragOverList(true);
          }}
          onDragLeave={() => setDragOverList(false)}
          onDrop={(e) => handleDropOnMachineSlot(e, undefined)}
        >
          <div className="dock-section-head" style={{ marginBottom: 6 }}>
            <span className="panel-sub">已存放 {groupedStorage.length} 格 · 空槽 {emptyCount} 格（拖入存入 / 点击取出）</span>
            <input
              className="text-input sm"
              style={{ width: 165 }}
              placeholder="筛选容器物品..."
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
            />
          </div>
          <div className="flat-inv-grid" style={{ maxHeight: 260 }}>
            {groupedStorage.length === 0 ? (
              <div className="empty-hint">容器为空（从下方背包拖入物品存入）</div>
            ) : (
              groupedStorage.map((slot) => {
                const it = slot.item!;
                const name = labelOf(it.id);
                const cardPayload: DragItemPayload = {
                  source: 'machine',
                  slotIndex: slot.index,
                  itemId: it.id,
                  machineId: win.id,
                  srcPos: machine.pos,
                };
                return (
                  <button
                    key={slot.index}
                    className="flat-inv-card"
                    onPointerDown={(e) => {
                      if (e.pointerType === 'touch' || e.pointerType === 'pen') {
                        showItemTooltip({
                          itemId: it.id,
                          count: it.count,
                          hint: '按住拖到背包或机器槽位 · 轻点取出',
                          x: 0,
                          y: 0,
                          anchor: 'top',
                        });
                      }
                      beginItemPointerDrag(e, cardPayload);
                    }}
                    onPointerUp={() => {
                      if (mobileTouch) hideItemTooltip();
                    }}
                    onPointerCancel={() => {
                      if (mobileTouch) hideItemTooltip();
                    }}
                    onContextMenu={(e) => e.preventDefault()}
                    onClick={() => {
                      void transferMachine({ machineId: win.id, direction: 'to_player', slotIndex: slot.index, amount: 64 });
                    }}
                    onMouseEnter={(e) => {
                      if (mobileTouch) return;
                      showItemTooltip({
                        itemId: it.id,
                        count: it.count,
                        hint: '点击取出 · 拖拽至背包或其他机器槽位',
                        x: e.clientX,
                        y: e.clientY,
                      });
                    }}
                    onMouseMove={(e) => {
                      if (!mobileTouch) moveItemTooltip(e.clientX, e.clientY);
                    }}
                    onMouseLeave={() => {
                      if (!mobileTouch) hideItemTooltip();
                    }}
                  >
                    <ItemBadge id={it.id} stack={it} size={26} disableTooltip />
                    <div className="flat-inv-meta">
                      <div className="flat-inv-name">{it.pattern?.primaryOutput ? labelOf(it.pattern.primaryOutput) : name}</div>
                      <div className="flat-inv-cnt">
                        {it.pattern ? (it.pattern.isCrafting ? '合成样板' : '处理样板') : `×${formatCount(it.count)}`} · 槽 #{slot.index}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : isFurnaceStyle ? (
        <div className="furnace-layout">
          <div className="furnace-col">
            <div className="furnace-col-label">输入</div>
            {machine.slots.filter((s) => s.role === 'input' || s.role === 'energy').map((s) => renderSlotBtn(s, true))}
            <div className="furnace-col-label" style={{ marginTop: 6 }}>🔥 燃料</div>
            {machine.slots.filter((s) => s.role === 'fuel').map((s) => renderSlotBtn(s, true))}
          </div>
          <div className="furnace-arrow-col">
            <span className="furnace-arrow">⇒</span>
            {machine.progress && <span className="panel-sub">{progPct}%</span>}
          </div>
          <div className="furnace-col">
            <div className="furnace-col-label">输出</div>
            {machine.slots.filter((s) => s.role === 'output').length > 0
              ? machine.slots.filter((s) => s.role === 'output').map((s) => renderSlotBtn(s, true))
              : <span className="muted" style={{ fontSize: 11 }}>发电无产物槽</span>}
          </div>
          {machine.slots.some((s) => s.role === 'upgrade' || s.role === 'storage' || s.role === 'extra') && (
            <div className="furnace-extras">
              <div className="furnace-col-label">附加 / 升级</div>
              <div className="inv-grid compact">
                {machine.slots.filter((s) => s.role === 'upgrade' || s.role === 'storage' || s.role === 'extra').map((s) => renderSlotBtn(s, true))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <>
          {hasCellSlots ? (
            <div className="mek-legend">
              <span className="leg cell">硬盘槽（拖入或点击放入 AE2 存储元件，Shift+左键取出）</span>
            </div>
          ) : hasTypedRoles ? (
            <div className="mek-legend">
              <span className="leg input">输入</span>
              <span className="leg output">输出</span>
              <span className="leg extra">辅料/灌注</span>
              <span className="leg energy">充放电</span>
              <span className="leg fuel">燃料</span>
            </div>
          ) : null}
          <div className="inv-grid machine-float-grid">
            {machine.slots.map((slot) => renderSlotBtn(slot, hasTypedRoles))}
          </div>
        </>
      )}
        </div>
        {hasEmbeddedFilter && embeddedFilter ? (
          <div style={{ flex: '0 0 340px', minWidth: 0, maxWidth: '100%' }}>
            <CreateFilterPanel state={embeddedFilter} machineId={win.id} compact />
          </div>
        ) : null}
      </div>
    </FloatingWindow>
  );
}

export function MachineModal() {
  const openMachines = useGameStore((s) => s.openMachines);
  if (openMachines.length === 0) return null;
  return (
    <>
      {openMachines.map((win) => (
        <MachineFloatingItem key={win.id} win={win} />
      ))}
    </>
  );
}
