import { useEffect, useMemo, useRef, useState } from 'react';
import type { BlockFace, MachineMenuState, MachineSlot } from '@wmp/protocol';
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
import { showItemTooltip, showTextTooltip, moveItemTooltip, hideItemTooltip } from '../components/ItemTooltip';
import { VanillaGui, type VanillaGuiBar, type VanillaGuiLabel, type VanillaGuiSlot } from '../components/VanillaGui';
import { VanillaWindow } from '../components/VanillaWindow';
import { MekMachineTools } from '../components/MekMachineTools';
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
  filter: '过滤',
};

const AE2_FACE_ZH: Record<string, string> = {
  north: '北面',
  south: '南面',
  east: '东面',
  west: '西面',
  up: '顶面',
  down: '底面',
};

const AE2_SETTING_LABELS: Record<string, string> = {
  redstone_controlled: '红石控制',
  fuzzy_mode: '模糊匹配',
  craft_only: '合成模式',
  scheduling_mode: '调度模式',
  access: '存取权限',
  storage_filter: '过滤模式',
  filter_on_extract: '提取过滤',
  blocking_mode: '阻挡模式',
  lock_crafting_mode: '锁定合成',
  operation_mode: '工作模式',
  fullness_mode: '满载模式',
};

const AE2_VALUE_LABELS: Record<string, string> = {
  IGNORE: '始终工作',
  HIGH_SIGNAL: '高电平激活',
  LOW_SIGNAL: '低电平激活',
  SIGNAL_PULSE: '红石脉冲',
  IGNORE_ALL: '忽略耐久/NBT',
  PERCENT_99: '99% 匹配',
  PERCENT_75: '75% 匹配',
  PERCENT_50: '50% 匹配',
  PERCENT_25: '25% 匹配',
  SHARE: '严格匹配',
  YES: '开启',
  NO: '关闭',
  DEFAULT: '顺序轮询',
  ROUNDROBIN: '均匀轮询',
  RANDOM: '随机',
  READ_WRITE: '读写',
  READ: '只读',
  WRITE: '只写',
  NO_ACCESS: '禁用',
  EXTRACTABLE_ONLY: '仅可提取',
  NONE: '全部',
};

function Ae2PriorityControl({
  pos,
  face,
  width,
  scale,
}: {
  pos: { x: number; y: number; z: number };
  face?: BlockFace;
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
      const res = await getAe2Priority({ x, y, z, ...(face ? { face } : {}) });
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
      const res = await setAe2Priority({ x, y, z, ...(face ? { face } : {}) }, parsed);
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

function MachineFloatingItem({ win }: { win: OpenMachineWindow }) {
  const player = useGameStore((s) => s.player);
  const itemMap = useGameStore((s) => s.itemMap);
  const transferMachine = useGameStore((s) => s.transferMachine);
  const machineAction = useGameStore((s) => s.machineAction);
  const updateMachineMenu = useGameStore((s) => s.updateMachineMenu);
  const closeMachine = useGameStore((s) => s.closeMachine);
  const uiRenderMode = useGameStore((s) => s.uiRenderMode);
  const defaultVanillaScale = useGameStore((s) => s.vanillaGuiScale);
  const ownVanillaScale = useGameStore((s) => s.vanillaWindowScales[win.id]);
  const vanillaGuiScale = ownVanillaScale ?? defaultVanillaScale;
  const { hoveredZone } = useItemDragState();
  // Filter slots embedded beside container slots for dual-purpose hosts such as the Create Basin.
  const embeddedFilter = useGameStore((s) => s.createFilterEmbedded[win.id] ?? null);
  const hasEmbeddedFilter = Boolean(embeddedFilter && embeddedFilter.kind === 'block');
  const machine = win.menu;

  const [dragOverSlot, setDragOverSlot] = useState<number | null>(null);
  const [dragOverFluid, setDragOverFluid] = useState<number | null>(null);
  const [dragOverList, setDragOverList] = useState(false);
  const [dumpBusy, setDumpBusy] = useState(false);
  const canDumpChemicals = Boolean(machine.actions?.some((a) => a.id === 'dump_chemical'));
  const hasChemicals = Boolean(machine.chemicals?.some((c) => c.amount > 0));
  const handleDumpChemicals = async () => {
    if (dumpBusy || !canDumpChemicals) return;
    setDumpBusy(true);
    try {
      await machineAction({ machineId: win.id, action: 'dump_chemical' });
    } finally {
      setDumpBusy(false);
    }
  };
  const [filterQuery, setFilterQuery] = useState('');
  const [editingIfaceSlot, setEditingIfaceSlot] = useState<{ index: number; itemId: string; amount: string } | null>(null);
  const mobileTouch = isMobileBrowser();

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
    const targetSlot = slotIndex !== undefined ? machine.slots.find((s) => s.index === slotIndex) : undefined;
    if (targetSlot?.role === 'filter') {
      if (targetSlot.locked || !payload.itemId) return;
      void machineAction({
        machineId: win.id,
        action: 'ae2_config_set',
        slotIndex: targetSlot.index,
        itemId: payload.itemId,
        ...(machine.ae2Part?.supportsConfigAmount ? { amount: 64 } : {}),
      });
      return;
    }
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
          if (!e.shiftKey && !slot.item && (role === 'cell' || machine.ae2Part?.partKind === 'pattern_provider')) {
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
          } else if (!e.shiftKey && slot.item && machine.ae2Part?.partKind === 'pattern_provider') {
            void transferMachine({ machineId: win.id, direction: 'to_player', slotIndex: slot.index, amount: 64 });
          }
        }}
        onMouseEnter={(e) => {
          if (slot.item) {
            showItemTooltip({
              itemId: slot.item.id,
              count: slot.item.count,
              stack: slot.item,
              hint:
                machine.ae2Part?.partKind === 'pattern_provider'
                  ? `[样板槽 #${slot.index + 1}] 点击或拖拽取出 · 悬停按 R 查看样板内容`
                  : `[${ROLE_LABEL[role]} #${slot.index}] 拖拽至背包或其他机器槽位 · Shift+左键快速取出`,
              x: e.clientX,
              y: e.clientY,
            });
          } else {
            showItemTooltip({
              itemId: machine.blockId,
              hint:
                role === 'cell'
                  ? `[${ROLE_LABEL[role]} #${slot.index}] 空硬盘槽 · 拖入存储元件或点击放入当前快捷栏物品`
                  : machine.ae2Part?.partKind === 'pattern_provider'
                    ? `[空样板槽 #${slot.index + 1}] 拖入已编码样板，或点击放入当前快捷栏样板`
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

  // Dedicated AE2 Cable Bus Part GUI (Export Bus, Import Bus, Storage Bus, Interface Part, etc.)
  if (machine.ae2Part) {
    const ae2Part = machine.ae2Part;
    const filterSlots = machine.slots.filter((s) => s.role === 'filter');
    const storageSlots = machine.slots.filter((s) => s.role === 'storage');
    const upgradeSlots = machine.slots.filter((s) => s.role === 'upgrade');
    const partIconId = ae2Part.partItemId || machine.blockId;
    const sideLabel = ae2Part.side ? (AE2_FACE_ZH[ae2Part.side] ?? ae2Part.side) : '';
    const filledFilterCount = filterSlots.filter((s) => !s.locked && s.item).length;

    return (
      <FloatingWindow
        windowId={win.id}
        x={win.x}
        y={win.y}
        zIndex={win.zIndex}
        width={540}
        onClose={() => closeMachine(win.id)}
        title={
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <ItemBadge id={partIconId} size={22} disableTooltip />
            <span>{labelOf(partIconId, machine.title)}</span>
            {sideLabel && <span className="tag-chip">{sideLabel}</span>}
          </span>
        }
        subtitle={`(${machine.pos.x}, ${machine.pos.y}, ${machine.pos.z}) · 拖入物品或从 JEI 拖入配置过滤，点击已设过滤清空`}
      >
        <div className="ae2-bus-panel">
          {(ae2Part.settings && ae2Part.settings.length > 0) || ae2Part.hasPriority ? (
            <div className="ae2-bus-settings-bar">
              {(ae2Part.settings ?? []).map((st) => {
                const keyZh = AE2_SETTING_LABELS[st.key] ?? st.key;
                const valZh = AE2_VALUE_LABELS[st.value] ?? st.value;
                return (
                  <button
                    key={st.key}
                    type="button"
                    className="ae2-bus-setting-btn"
                    title={`点击切换「${keyZh}」(${st.options.map((o) => AE2_VALUE_LABELS[o] ?? o).join(' / ')})`}
                    onClick={() => {
                      void machineAction({ machineId: win.id, action: 'ae2_setting_cycle', settingKey: st.key });
                    }}
                  >
                    <span className="ae2-bus-setting-k">{keyZh}</span>
                    <span className="ae2-bus-setting-v">{valZh}</span>
                  </button>
                );
              })}
              {ae2Part.hasPriority && (
                <div className="ae2-bus-prio-wrap">
                  <Ae2PriorityControl pos={machine.pos} face={ae2Part.side ?? machine.face} width={172} scale={1.35} />
                </div>
              )}
            </div>
          ) : null}

          <div className="ae2-bus-body">
            <div className="ae2-bus-main">
              {filterSlots.length > 0 && (
                <>
                  <div className="ae2-bus-sec-head">
                    <span>
                      过滤配置（已解锁 {ae2Part.availableConfigSlots} / {ae2Part.totalConfigSlots}）
                    </span>
                    <button
                      type="button"
                      className="mini-btn"
                      disabled={filledFilterCount === 0}
                      onClick={() => void machineAction({ machineId: win.id, action: 'ae2_config_clear_all' })}
                    >
                      清空过滤
                    </button>
                  </div>
                  <div className="ae2-bus-filter-grid">
                    {filterSlots.map((slot) => {
                      const zoneId = `machine-slot:${win.id}:${slot.index}`;
                      const isOver = dragOverSlot === slot.index || hoveredZone === zoneId;
                      const locked = Boolean(slot.locked);
                      return (
                        <button
                          key={slot.index}
                          type="button"
                          data-drop-zone={locked ? undefined : zoneId}
                          className={`inv-slot ae2-bus-slot ${locked ? 'is-locked' : ''} ${isOver ? 'drag-over' : ''}`}
                          onDragOver={(e) => {
                            if (locked) return;
                            e.preventDefault();
                            e.stopPropagation();
                            e.dataTransfer.dropEffect = 'copy';
                            if (dragOverSlot !== slot.index) setDragOverSlot(slot.index);
                          }}
                          onDragLeave={() => {
                            if (dragOverSlot === slot.index) setDragOverSlot(null);
                          }}
                          onDrop={(e) => {
                            if (locked) return;
                            handleDropOnMachineSlot(e, slot.index);
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            if (locked || !slot.item) return;
                            void machineAction({ machineId: win.id, action: 'ae2_config_set', slotIndex: slot.index, itemId: null });
                          }}
                          onClick={() => {
                            if (locked) return;
                            if (slot.item) {
                              if (ae2Part.supportsConfigAmount) {
                                setEditingIfaceSlot({
                                  index: slot.index,
                                  itemId: slot.item.id,
                                  amount: String(slot.item.count || 64),
                                });
                              } else {
                                void machineAction({ machineId: win.id, action: 'ae2_config_set', slotIndex: slot.index, itemId: null });
                              }
                            } else {
                              const heldId = player.hotbar[player.selectedHotbar];
                              if (heldId) {
                                void machineAction({
                                  machineId: win.id,
                                  action: 'ae2_config_set',
                                  slotIndex: slot.index,
                                  itemId: heldId,
                                  ...(ae2Part.supportsConfigAmount ? { amount: 64 } : {}),
                                });
                              }
                            }
                          }}
                          onMouseEnter={(e) => {
                            if (locked) {
                              showTextTooltip({
                                title: `未解锁过滤槽 #${slot.index + 1}`,
                                lines: ['在右侧升级槽安装「容量卡」可额外解锁 9 个过滤槽'],
                                x: e.clientX,
                                y: e.clientY,
                              });
                            } else if (slot.item) {
                              showItemTooltip({
                                itemId: slot.item.id,
                                count: ae2Part.supportsConfigAmount ? slot.item.count : undefined,
                                stack: slot.item,
                                hint: ae2Part.supportsConfigAmount
                                  ? `[接口配置槽 #${slot.index + 1}] 左键修改备货数量 · 右键清除 · 拖入新物品替换`
                                  : `[过滤槽 #${slot.index + 1}] 点击或右键清除 · 拖入新物品可替换（不消耗物品）`,
                                x: e.clientX,
                                y: e.clientY,
                              });
                            } else {
                              showTextTooltip({
                                title: ae2Part.supportsConfigAmount ? `空接口配置槽 #${slot.index + 1}` : `空过滤槽 #${slot.index + 1}`,
                                lines: ['从背包、JEI 或 AE 终端拖入物品，或点击填入当前快捷栏物品'],
                                x: e.clientX,
                                y: e.clientY,
                              });
                            }
                          }}
                          onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
                          onMouseLeave={hideItemTooltip}
                        >
                          {locked ? (
                            <span className="ae2-bus-lock" aria-label="未解锁">🔒</span>
                          ) : slot.item ? (
                            <>
                              <ItemBadge id={slot.item.id} stack={slot.item} size={28} disableTooltip />
                              {ae2Part.supportsConfigAmount && slot.item.count > 0 && (
                                <span className="slot-count">{formatCount(slot.item.count)}</span>
                              )}
                            </>
                          ) : (
                            <span className="muted" style={{ fontSize: 9 }}>#{slot.index + 1}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {ae2Part.supportsConfigAmount && editingIfaceSlot && (
                    <div className="ae2-iface-amt-bar">
                      <ItemBadge id={editingIfaceSlot.itemId} size={20} disableTooltip />
                      <span className="ae2-iface-amt-label">
                        槽 #{editingIfaceSlot.index + 1} 备货量：
                      </span>
                      <input
                        className="text-input sm"
                        style={{ width: 68 }}
                        inputMode="numeric"
                        value={editingIfaceSlot.amount}
                        onChange={(e) => setEditingIfaceSlot({ ...editingIfaceSlot, amount: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            const n = Math.max(1, Number.parseInt(editingIfaceSlot.amount, 10) || 1);
                            void machineAction({
                              machineId: win.id,
                              action: 'ae2_config_set',
                              slotIndex: editingIfaceSlot.index,
                              itemId: editingIfaceSlot.itemId,
                              amount: n,
                            });
                            setEditingIfaceSlot(null);
                          }
                        }}
                      />
                      {[1, 16, 64, 512].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          className="mini-btn"
                          onClick={() => {
                            void machineAction({
                              machineId: win.id,
                              action: 'ae2_config_set',
                              slotIndex: editingIfaceSlot.index,
                              itemId: editingIfaceSlot.itemId,
                              amount: preset,
                            });
                            setEditingIfaceSlot(null);
                          }}
                        >
                          {preset}
                        </button>
                      ))}
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() => {
                          const n = Math.max(1, Number.parseInt(editingIfaceSlot.amount, 10) || 1);
                          void machineAction({
                            machineId: win.id,
                            action: 'ae2_config_set',
                            slotIndex: editingIfaceSlot.index,
                            itemId: editingIfaceSlot.itemId,
                            amount: n,
                          });
                          setEditingIfaceSlot(null);
                        }}
                      >
                        确定
                      </button>
                      <button
                        type="button"
                        className="mini-btn danger"
                        onClick={() => {
                          void machineAction({
                            machineId: win.id,
                            action: 'ae2_config_set',
                            slotIndex: editingIfaceSlot.index,
                            itemId: null,
                          });
                          setEditingIfaceSlot(null);
                        }}
                      >
                        清除
                      </button>
                    </div>
                  )}
                </>
              )}

              {storageSlots.length > 0 && (
                <>
                  <div className="ae2-bus-sec-head" style={{ marginTop: 8 }}>
                    <span>
                      {ae2Part.partKind === 'pattern_provider'
                        ? `样板槽位（共 ${storageSlots.length} 格 · 拖入或点击放取 · 悬停按 R 查样板）`
                        : '存储槽位（实际物品 · 拖拽或 Shift+点击取出）'}
                    </span>
                  </div>
                  <div className="ae2-bus-filter-grid">
                    {storageSlots.map((slot) => renderSlotBtn(slot, false))}
                  </div>
                </>
              )}
            </div>

            {upgradeSlots.length > 0 && (
              <div className={`ae2-bus-upgrades ${upgradeSlots.length > 4 ? 'is-wide' : ''}`}>
                <div className="ae2-bus-sec-head">
                  <span>升级卡</span>
                </div>
                <div className={`ae2-bus-upgrade-col ${upgradeSlots.length > 4 ? 'is-two-col' : ''}`}>
                  {upgradeSlots.map((slot, uIdx) => {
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
                        type="button"
                        data-drop-zone={zoneId}
                        className={`inv-slot mek-slot role-upgrade ${isOver ? 'drag-over' : ''}`}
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
                        onClick={() => {
                          if (slot.item) {
                            void transferMachine({ machineId: win.id, direction: 'to_player', slotIndex: slot.index, amount: 1 });
                          } else {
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
                              hint: `[升级槽 #${uIdx + 1}] 点击或拖回背包卸载升级卡`,
                              x: e.clientX,
                              y: e.clientY,
                            });
                          } else {
                            showTextTooltip({
                              title: `AE2 升级槽 #${uIdx + 1}`,
                              lines: ['拖入升级卡（容量卡/加速卡/合成卡/红石卡/模糊卡）或点击放入当前快捷栏升级卡'],
                              x: e.clientX,
                              y: e.clientY,
                            });
                          }
                        }}
                        onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
                        onMouseLeave={hideItemTooltip}
                      >
                        {slot.item ? (
                          <ItemBadge id={slot.item.id} stack={slot.item} size={28} disableTooltip />
                        ) : (
                          <span className="muted" style={{ fontSize: 9 }}>升级</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </FloatingWindow>
    );
  }

  // Dedicated Functional Storage Drawer GUI (slot counts/limits + storage upgrades + utility upgrades + lock)
  if (machine.drawer) {
    const dr = machine.drawer;
    const storageUpgradeSlots = machine.slots.filter((s) => s.role === 'upgrade');
    const utilityUpgradeSlots = machine.slots.filter((s) => s.role === 'extra');
    const renderDrawerUpgradeSlot = (slot: MachineSlot, label: string, idx: number, kindDesc: string) => {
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
          type="button"
          data-drop-zone={zoneId}
          className={`inv-slot mek-slot ${slot.role === 'upgrade' ? 'role-upgrade' : 'role-extra'} ${isOver ? 'drag-over' : ''}`}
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
          onClick={() => {
            if (slot.item) {
              void transferMachine({ machineId: win.id, direction: 'to_player', slotIndex: slot.index, amount: 1 });
            } else {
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
                stack: slot.item,
                hint: `[${label} #${idx + 1}] 点击或拖回背包卸载插件`,
                x: e.clientX,
                y: e.clientY,
              });
            } else {
              showTextTooltip({
                title: `${label} #${idx + 1}`,
                lines: [kindDesc],
                x: e.clientX,
                y: e.clientY,
              });
            }
          }}
          onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
          onMouseLeave={hideItemTooltip}
        >
          {slot.item ? (
            <ItemBadge id={slot.item.id} stack={slot.item} size={28} disableTooltip />
          ) : (
            <span className="muted" style={{ fontSize: 9 }}>{label}</span>
          )}
        </button>
      );
    };

    return (
      <FloatingWindow
        windowId={win.id}
        x={win.x}
        y={win.y}
        zIndex={win.zIndex}
        width={520}
        onClose={() => closeMachine(win.id)}
        title={
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <ItemBadge id={machine.blockId} size={22} disableTooltip />
            <span>{labelOf(machine.blockId, machine.title)}</span>
            {dr.locked && <span className="tag-chip">🔒 已锁定</span>}
            {dr.voidUpgrade && <span className="tag-chip">🕳 虚空</span>}
            {dr.creative && <span className="tag-chip">★ 创造</span>}
          </span>
        }
        subtitle={`(${machine.pos.x}, ${machine.pos.y}, ${machine.pos.z}) · 容量倍率 ×${dr.multiplier} · 正面右键可直接存入，空手或潜行打开管理界面`}
      >
        <div className="fs-drawer-panel">
          <div className="fs-drawer-toolbar">
            <button
              type="button"
              className={`ae2-bus-setting-btn ${dr.locked ? 'is-active' : ''}`}
              onClick={() => void machineAction({ machineId: win.id, action: 'drawer_toggle_lock' })}
            >
              <span className="ae2-bus-setting-v">{dr.locked ? '🔒 已锁定（点击解锁）' : '🔓 未锁定（点击锁定）'}</span>
            </button>
            <button
              type="button"
              className="ae2-bus-setting-btn"
              onClick={() => void machineAction({ machineId: win.id, action: 'drawer_insert_all' })}
            >
              <span className="ae2-bus-setting-v">⬇ 存入背包全部匹配物品</span>
            </button>
          </div>

          <div className="fs-drawer-slots">
            {dr.slots.map((ds) => {
              const zoneId = `machine-slot:${win.id}:${ds.index}`;
              const isOver = dragOverSlot === ds.index || hoveredZone === zoneId;
              const pct = ds.limit > 0 ? Math.min(100, Math.round((ds.count / ds.limit) * 100)) : 0;
              const hasItem = Boolean(ds.itemId);
              const unit = ds.fluid ? ' mB' : '';
              return (
                <div
                  key={ds.index}
                  data-drop-zone={zoneId}
                  className={`fs-drawer-card ${isOver ? 'drag-over' : ''}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = 'move';
                    if (dragOverSlot !== ds.index) setDragOverSlot(ds.index);
                  }}
                  onDragLeave={() => {
                    if (dragOverSlot === ds.index) setDragOverSlot(null);
                  }}
                  onDrop={(e) => handleDropOnMachineSlot(e, ds.index)}
                >
                  <div className="fs-drawer-card-top">
                    <div className="fs-drawer-icon">
                      {hasItem ? (
                        <ItemBadge id={ds.itemId} size={34} />
                      ) : (
                        <span className="muted" style={{ fontSize: 11 }}>空槽 #{ds.index + 1}</span>
                      )}
                    </div>
                    <div className="fs-drawer-meta">
                      <div className="fs-drawer-name">
                        {hasItem ? labelOf(ds.itemId) : `抽屉槽 #${ds.index + 1}（拖入物品存入）`}
                      </div>
                      <div className="fs-drawer-qty">
                        <b>{ds.count.toLocaleString()}</b> / {ds.limit > 0 ? ds.limit.toLocaleString() : '∞'}{unit}
                        {ds.limit > 0 && <span className="muted"> ({pct}%)</span>}
                      </div>
                      <div className="progress-track" style={{ height: 5, marginTop: 4 }}>
                        <div className="progress-fill" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  </div>
                  {!ds.fluid && (
                    <div className="fs-drawer-actions">
                      <button
                        type="button"
                        className="mini-btn"
                        disabled={ds.count <= 0}
                        onClick={() => void transferMachine({ machineId: win.id, direction: 'to_player', slotIndex: ds.index, amount: 1 })}
                      >
                        取 1
                      </button>
                      <button
                        type="button"
                        className="mini-btn"
                        disabled={ds.count <= 0}
                        onClick={() => void transferMachine({ machineId: win.id, direction: 'to_player', slotIndex: ds.index, amount: 64 })}
                      >
                        取 64
                      </button>
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() => {
                          const targetId = ds.itemId || player.hotbar[player.selectedHotbar];
                          if (!targetId) return;
                          void transferMachine({ machineId: win.id, direction: 'to_machine', itemId: targetId, slotIndex: ds.index, amount: 64 });
                        }}
                      >
                        存 64
                      </button>
                      <button
                        type="button"
                        className="mini-btn"
                        disabled={!hasItem}
                        onClick={() => void machineAction({ machineId: win.id, action: 'drawer_insert_all', slotIndex: ds.index })}
                      >
                        全存
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {(storageUpgradeSlots.length > 0 || utilityUpgradeSlots.length > 0) && (
            <div className="fs-drawer-upgrades">
              {storageUpgradeSlots.length > 0 && (
                <div className="fs-drawer-upg-group">
                  <div className="ae2-bus-sec-head">
                    <span>存储扩容插件（{storageUpgradeSlots.length} 槽）</span>
                  </div>
                  <div className="fs-drawer-upg-row">
                    {storageUpgradeSlots.map((slot, i) =>
                      renderDrawerUpgradeSlot(slot, '扩容', i, '拖入或点击安装铜/铁/金/钻石/下界合金/降级卡等存储升级插件'),
                    )}
                  </div>
                </div>
              )}
              {utilityUpgradeSlots.length > 0 && (
                <div className="fs-drawer-upg-group">
                  <div className="ae2-bus-sec-head">
                    <span>功能插件（{utilityUpgradeSlots.length} 槽）</span>
                  </div>
                  <div className="fs-drawer-upg-row">
                    {utilityUpgradeSlots.map((slot, i) =>
                      renderDrawerUpgradeSlot(slot, '功能', i, '拖入或点击安装虚空/拉取/推送/收集/红石等功能升级插件'),
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </FloatingWindow>
    );
  }

  const vanillaLayout = (() => {
    if (uiRenderMode !== 'vanilla') return null;
    if (isPureStorage) {
      const count = Math.min(54, machine.slots.length);
      const cols = Math.min(9, Math.max(1, count));
      const rows = Math.max(1, Math.ceil(count / 9));
      const positions = new Map<number, { x: number; y: number }>();
      machine.slots.slice(0, 54).forEach((s, i) => {
        positions.set(s.index, { x: 7 + (i % 9) * 18, y: 17 + Math.floor(i / 9) * 18 });
      });
      const isCreateStorage =
        machine.blockId.startsWith('create:') || machine.blockId.startsWith('create_enchantment_industry:');
      const isMekStorage =
        machine.blockId.startsWith('mekanism:') || machine.blockId.startsWith('mekanismgenerators:');
      if (isCreateStorage) {
        return {
          layout: {
            width: Math.max(96, 14 + cols * 18),
            height: 24 + rows * 18,
            texture: null,
            bgVariant: 'none' as const,
            windowTheme: 'frameless' as const,
            slotTexture: null,
            titleColor: '#f8fafc',
            titleShadow: true,
            guiClassName: 'vg-theme-create',
          },
          positions,
          bars: [] as VanillaGuiBar[],
          labels: [] as VanillaGuiLabel[],
          slotRoles: new Map<number, string>(),
        };
      }
      if (isMekStorage) {
        return {
          layout: {
            width: 176,
            height: 24 + rows * 18,
            texture: 'mekanism:gui/inner_screen.png',
            textureSlice: 4,
            bgVariant: 'dark' as const,
            windowTheme: 'dark' as const,
            slotTexture: MEK_SLOT_TEXTURE,
            titleColor: '#e2e8f0',
            titleShadow: true,
            guiClassName: 'vg-theme-mek',
          },
          positions,
          bars: [] as VanillaGuiBar[],
          labels: [] as VanillaGuiLabel[],
          slotRoles: new Map<number, string>(),
        };
      }
      return {
        layout: {
          ...VANILLA_GENERIC_54,
          slotTexture: null,
          windowTheme: 'light' as const,
          titleColor: '#404040',
          titleShadow: false,
        },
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
              stack: slot.item,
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
        theme={layout.windowTheme ?? 'dark'}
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
          texture={layout.texture}
          textureRect={layout.textureRect}
          textureSlice={layout.textureSlice}
          bgRegions={layout.regions}
          bgVariant={layout.bgVariant}
          slotTexture={layout.slotTexture}
          className={layout.guiClassName}
          width={layout.width}
          height={layout.height}
          scale={scale}
          slots={machineSlots}
          bars={interactiveBars}
          labels={[
            {
              x: 8,
              y: 6,
              text: labelOf(machine.blockId, machine.title),
              color: layout.titleColor ?? '#404040',
              shadow: layout.titleShadow ?? false,
              size: 1,
            },
            ...labels,
          ]}
        >
          {canDumpChemicals && (layout.buttons ?? []).filter((b) => b.id === 'dump_chemical').map((b) => {
            const url = b.texture ? clientAssets.getGuiTextureUrl(b.texture) : null;
            return (
              <button
                key={b.id}
                type="button"
                className="vg-machine-btn"
                style={{
                  left: b.x * scale,
                  top: b.y * scale,
                  width: b.w * scale,
                  height: b.h * scale,
                }}
                aria-label={b.title ?? '清空化学品槽'}
                disabled={dumpBusy || !hasChemicals}
                onMouseEnter={(e) => showTextTooltip({ title: b.title ?? '清空化学品槽', lines: ['只清空储罐，不返还物品'], x: e.clientX, y: e.clientY })}
                onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
                onMouseLeave={hideItemTooltip}
                onClick={() => void handleDumpChemicals()}
              >
                {url ? (
                  <img src={url} alt="" draggable={false} style={{ width: b.w * scale, height: b.h * scale, imageRendering: 'pixelated' }} />
                ) : (
                  <span style={{ fontSize: Math.max(7, 5.5 * scale) }}>清空</span>
                )}
              </button>
            );
          })}
          {showPriority && <Ae2PriorityControl pos={machine.pos} width={layout.width} scale={scale} />}
          {isMek && <MekMachineTools winId={win.id} machine={machine} width={layout.width} height={layout.height} scale={scale} variant="overlay" />}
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
      {isMek && <MekMachineTools winId={win.id} machine={machine} variant="inline" />}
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
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <span>
                      {ch.amount} / {ch.capacity} mB
                    </span>
                    {canDumpChemicals && (
                      <button
                        type="button"
                        className="mini-btn"
                        disabled={dumpBusy || !hasChemicals}
                        title="清空化学品储罐（不返还物品）"
                        onClick={() => void handleDumpChemicals()}
                      >
                        {dumpBusy ? '清空中…' : '清空'}
                      </button>
                    )}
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
