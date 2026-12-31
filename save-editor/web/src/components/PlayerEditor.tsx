/**
 * 玩家数据编辑：背包 / 护甲 / 副手 / 末影箱 / 模组饰品槽 + 属性快捷编辑。
 *
 * 槽位语义按原版固定布局：
 *   0..8   快捷栏
 *   9..35  主背包
 *   36..39 护甲（脚 / 腿 / 胸 / 头）
 *   40     副手
 * 饰品槽来自模组（Curios 等），由后端 `readAccessories` 给出，槽位类型与容量
 * 都由存档决定 —— 这里不硬编码，UI 只按返回的数据画。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { ItemIcon, useAtlas } from './ItemIcon';
import { ItemPicker } from './ItemPicker';
import { NbtTreePanel } from './nbt/NbtTreePanel';
import type { JTag } from './nbt/jtag';
import { itemTooltipProps } from './ItemTooltip';
import { PlayerItemNbtDialog } from './PlayerItemNbtDialog';

export interface PlayerSlotItem {
  slot: number;
  id: string;
  count: number;
  format: 'legacy' | 'components';
  dataSnbt?: string | null;
  dataTree?: unknown | null;
  /** 原始 NBT tag（服务端下发时带的；「删除 NBT」要一起置空） */
  data?: unknown;
  /** 显式清空这件物品的 NBT（与「没改」区分开） */
  clearData?: boolean;
  name?: string;
  customName?: string | null;
  badges?: string[];
}

export interface AccessoryGroup {
  id: string;
  label: string;
  size: number;
  visible: boolean;
  items: PlayerSlotItem[];
  source: string;
}

export interface PlayerDetailView {
  uuid: string;
  nbtUuid: string | null;
  name: string | null;
  dataVersion: number;
  health: number | null;
  foodLevel: number | null;
  xpLevel: number | null;
  xpTotal: number | null;
  score: number | null;
  gameType: number | null;
  dimension: string | null;
  pos: [number, number, number] | null;
  selectedSlot: number | null;
  inventoryCount: number;
  enderCount: number;
  bytes: number;
  mtimeMs: number | null;
  hasOld: boolean;
  inventory: PlayerSlotItem[];
  enderItems: PlayerSlotItem[];
  accessories: { available: boolean; reason?: string; groups: AccessoryGroup[]; totalItems: number };
  extraContainers: { path: string; items: PlayerSlotItem[] }[];
  format: 'legacy' | 'components';
  fields: { key: string; type: string; value: string }[];
  abilities: unknown;
  snbt: string;
  /** 完整 NBT 树（JTag），NBT 页直接编辑 */
  tree: unknown;
}

const GAME_TYPES: Record<number, string> = {
  0: '生存',
  1: '创造',
  2: '冒险',
  3: '旁观',
};

const GAMEMODE_CMD: Record<number, string> = {
  0: 'survival',
  1: 'creative',
  2: 'adventure',
  3: 'spectator',
};

/** 原版 `/item replace entity <player> <slot>` 槽位名映射。 */
function mcItemSlotName(area: 'inv' | 'ender', slot: number): string | null {
  if (area === 'ender') return slot >= 0 && slot <= 26 ? `enderchest.${slot}` : null;
  if (slot >= 0 && slot <= 8) return `hotbar.${slot}`;
  if (slot >= 9 && slot <= 35) return `inventory.${slot - 9}`;
  if (slot === 36) return 'armor.feet';
  if (slot === 37) return 'armor.legs';
  if (slot === 38) return 'armor.chest';
  if (slot === 39) return 'armor.head';
  if (slot === 40) return 'weapon.offhand';
  return null;
}

/** 根据玩家背包改动生成在线命令（支持 1.20.1 与 1.21.1）。 */
function buildOnlinePlayerCommands(
  playerName: string,
  before: PlayerDetailView,
  after: { inv: PlayerSlotItem[]; ender: PlayerSlotItem[]; scalars: Record<string, string> },
): { commands: string[]; warnings: string[] } {
  const commands: string[] = [];
  const warnings: string[] = [];
  const isModern = (before.dataVersion ?? 0) >= 3837;

  const diffArea = (area: 'inv' | 'ender', prevList: PlayerSlotItem[], nextList: PlayerSlotItem[]) => {
    const prevMap = new Map(prevList.map((i) => [i.slot, i]));
    const nextMap = new Map(nextList.map((i) => [i.slot, i]));
    const allSlots = new Set([...prevMap.keys(), ...nextMap.keys()]);
    for (const slot of [...allSlots].sort((a, b) => a - b)) {
      const a = prevMap.get(slot);
      const b = nextMap.get(slot);
      const same =
        a &&
        b &&
        a.id === b.id &&
        a.count === b.count &&
        (a.dataSnbt ?? '') === (b.dataSnbt ?? '') &&
        !b.clearData;
      if (same) continue;
      const mcSlot = mcItemSlotName(area, slot);
      if (!mcSlot) continue;
      if (!b) {
        commands.push(`item replace entity ${playerName} ${mcSlot} with minecraft:air`);
        continue;
      }
      const snbt = b.clearData ? '' : (b.dataSnbt ?? '').replace(/\s+/g, ' ').trim();
      let itemSpec = b.id;
      if (snbt) {
        if (isModern) {
          warnings.push(`槽位 ${mcSlot}（${b.id}）含 1.20.5+ components NBT：在线命令只替换基础物品与数量，复杂组件请等玩家离线后写 .dat`);
        } else {
          itemSpec = `${b.id}${snbt}`;
        }
      }
      commands.push(`item replace entity ${playerName} ${mcSlot} with ${itemSpec} ${b.count}`);
    }
  };

  diffArea('inv', before.inventory, after.inv);
  diffArea('ender', before.enderItems, after.ender);

  for (const [k, v] of Object.entries(after.scalars)) {
    if (k === 'playerGameType') {
      const gm = GAMEMODE_CMD[Number(v)];
      if (gm) commands.push(`gamemode ${gm} ${playerName}`);
    } else if (k === 'XpLevel') {
      const lvl = Math.max(0, Math.floor(Number(v) || 0));
      commands.push(`xp set ${playerName} ${lvl} levels`);
    } else {
      warnings.push(`标量字段 ${k} 无直接原版在线命令，需玩家离线后写入 .dat`);
    }
  }
  return { commands, warnings };
}

const HOTBAR = Array.from({ length: 9 }, (_, i) => i);
const MAIN = Array.from({ length: 27 }, (_, i) => i + 9);
const ARMOR = [39, 38, 37, 36]; // 头 / 胸 / 腿 / 脚（UI 从上往下）
const ARMOR_LABEL: Record<number, string> = { 36: '脚', 37: '腿', 38: '胸', 39: '头' };

/** 一个槽位格子：空槽可点击放入，有物品可点选。 */
function Slot({
  slot,
  item,
  label,
  selected,
  onSelect,
  onPick,
  size = 40,
}: {
  slot: number;
  item: PlayerSlotItem | undefined;
  label?: string;
  selected?: boolean;
  onSelect: (slot: number) => void;
  onPick?: (slot: number) => void;
  size?: number;
}) {
  const tooltip = item
    ? itemTooltipProps({
        id: item.id,
        count: item.count,
        dataSnbt: item.dataSnbt,
        customName: item.customName,
        nameZh: item.name,
        source: label ? `${label} · slot ${slot}` : `slot ${slot}`,
      })
    : {};
  return (
    <button
      className={`inv-slot${item ? ' filled' : ''}${selected ? ' selected' : ''}`}
      style={{ width: size, height: size }}
      title={item ? `${item.name ?? item.id} ×${item.count}` : label ?? `空槽 ${slot}`}
      onClick={() => (item ? onSelect(slot) : onPick?.(slot))}
      {...tooltip}
    >
      {item ? (
        <>
          <ItemIcon id={item.id} size={size - 8} />
          {item.count > 1 ? <span className="inv-count">{item.count}</span> : null}
          {item.dataSnbt ? <span className="inv-nbt">NBT</span> : null}
        </>
      ) : (
        <span className="inv-empty-label">{label ?? ''}</span>
      )}
      <span className="inv-slot-num">{slot}</span>
    </button>
  );
}

export function PlayerEditor({
  worldId,
  detail,
  busy,
  cid,
  onJump,
  onSaved,
  onToast,
}: {
  worldId: string;
  detail: PlayerDetailView;
  busy: boolean;
  /** MCSM 连接 id：有值说明是远程模式，支持在线/离线两种修改方式 */
  cid?: string | null;
  onJump?: (t: { dim: string; x: number; y: number; z: number; mode: 'map' | '3d' }) => void;
  onSaved: () => void;
  onToast: (msg: string, kind?: 'info' | 'error' | 'success') => void;
}) {
  const [tab, setTab] = useState<'inventory' | 'attributes' | 'nbt'>('inventory');
  const [inv, setInv] = useState<PlayerSlotItem[]>(detail.inventory);
  const [ender, setEnder] = useState<PlayerSlotItem[]>(detail.enderItems);
  const [acc, setAcc] = useState<AccessoryGroup[]>(detail.accessories.groups);
  const [scalars, setScalars] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [picker, setPicker] = useState<{ area: 'inv' | 'ender' | 'acc'; slot: number; groupId?: string } | null>(null);
  const [selected, setSelected] = useState<{ area: 'inv' | 'ender' | 'acc'; slot: number; groupId?: string } | null>(null);
  /** 正在编辑 NBT 的槽位（弹窗） */
  const [itemNbtTarget, setItemNbtTarget] = useState<{ area: 'inv' | 'ender' | 'acc'; slot: number; groupId?: string } | null>(
    null,
  );
  /** 「完整 NBT」页的整棵玩家树（可编辑草稿） */
  const [fullTree, setFullTree] = useState<JTag | null>(null);
  const [treeDirty, setTreeDirty] = useState(false);
  const [editMode, setEditMode] = useState<'offline' | 'online'>('offline');
  const [saving, setSaving] = useState(false);
  const atlas = useAtlas();
  /** 远程模式的在线状态：null = 未知 / 非远程 */
  const [online, setOnline] = useState<{ known: boolean; names: string[]; error?: string } | null>(null);
  const [onlineBusy, setOnlineBusy] = useState(false);

  const refreshOnline = useCallback(async () => {
    if (!cid) {
      setOnline(null);
      return;
    }
    setOnlineBusy(true);
    try {
      const res = await api.mcsmOnline(cid);
      setOnline(res);
      if (res.known && detail.name && res.names.includes(detail.name.toLowerCase())) {
        setEditMode('online');
      } else if (res.known) {
        setEditMode('offline');
      }
    } catch (err) {
      setOnline({ known: false, names: [], error: (err as Error).message });
    } finally {
      setOnlineBusy(false);
    }
  }, [cid, detail.name]);

  useEffect(() => {
    void refreshOnline();
  }, [refreshOnline, detail.uuid]);

  /** 这个玩家身上「内容包里没有材质」的物品（去重），给用户一个明确提示。 */
  const missingIcons = useMemo(() => {
    if (!atlas) return [];
    const all = [
      ...inv.map((i) => i.id),
      ...ender.map((i) => i.id),
      ...acc.flatMap((g) => g.items.map((i) => i.id)),
    ];
    const miss = new Set<string>();
    for (const id of all) if (!atlas.icons?.[id]) miss.add(id);
    return [...miss].sort();
  }, [atlas, inv, ender, acc]);

  // 切玩家时重置草稿
  useEffect(() => {
    setInv(detail.inventory);
    setEnder(detail.enderItems);
    setAcc(detail.accessories.groups);
    setScalars({});
    setFullTree(detail.tree as JTag);
    setTreeDirty(false);
    setDirty(false);
    setSelected(null);
  }, [detail.uuid, detail.mtimeMs]);

  const isThisPlayerOnline = !!online?.known && !!detail.name && online.names.includes(detail.name.toLowerCase());

  const invBySlot = useMemo(() => new Map(inv.map((i) => [i.slot, i])), [inv]);
  const enderBySlot = useMemo(() => new Map(ender.map((i) => [i.slot, i])), [ender]);

  const currentItem = (() => {
    if (!selected) return null;
    if (selected.area === 'inv') return invBySlot.get(selected.slot) ?? null;
    if (selected.area === 'ender') return enderBySlot.get(selected.slot) ?? null;
    const g = acc.find((x) => x.id === selected.groupId);
    return g?.items.find((i) => i.slot === selected.slot) ?? null;
  })();

  const setItemAt = (area: 'inv' | 'ender' | 'acc', slot: number, next: PlayerSlotItem | null, groupId?: string) => {
    const apply = (list: PlayerSlotItem[]) => {
      const rest = list.filter((i) => i.slot !== slot);
      return next ? [...rest, next].sort((a, b) => a.slot - b.slot) : rest;
    };
    if (area === 'inv') setInv(apply);
    else if (area === 'ender') setEnder(apply);
    else setAcc((prev) => prev.map((g) => (g.id === groupId ? { ...g, items: apply(g.items) } : g)));
    setDirty(true);
  };

  const removeCurrent = () => {
    if (!selected || !currentItem) return;
    setItemAt(selected.area, selected.slot, null, selected.groupId);
    setSelected(null);
  };

  const setCount = (n: number) => {
    if (!selected || !currentItem) return;
    const count = Math.max(1, Math.min(127, Math.floor(n || 1)));
    setItemAt(selected.area, selected.slot, { ...currentItem, count }, selected.groupId);
  };

  /**
   * 写盘前检查：远程（MCSM）模式下，如果目标玩家**在线**，
   * 服务器内存里的数据会在下次自动存档时覆盖我们写的文件。
   * 玩家不在线才允许写 —— 这一点是实测确认的（save-all flush 后修改仍在）。
   */
  const checkOnlineBeforeWrite = async (): Promise<boolean> => {
    if (!cid) return true; // 本地/VFS 模式没有这层风险
    let online: { known: boolean; names: string[]; raw: string; error?: string } | null = null;
    try {
      online = await api.mcsmOnline(cid);
    } catch {
      online = null;
    }
    if (!online || !online.known) {
      return window.confirm(
        '无法确认这个玩家是否在线（读不到服务器 list 输出）。\n\n' +
          '如果玩家在线，服务器下次自动存档会覆盖掉你写的文件。\n\n' +
          '确定继续写吗？',
      );
    }
    const name = (detail.name ?? '').toLowerCase();
    const isOnline = !!name && online.names.includes(name);
    if (isOnline) {
      onToast(`玩家 ${detail.name} 正在线上：请先让他退出游戏，否则改动会被自动存档覆盖`, 'error');
      return false;
    }
    return true;
  };

  const save = async () => {
    if (!dirty && !treeDirty && !Object.keys(scalars).length) {
      onToast('没有改动', 'info');
      return;
    }

    // ---------- 在线修改模式（玩家在线时走 MCSM 原版命令实时生效）
    if (editMode === 'online') {
      if (!cid) {
        onToast('未连接 MCSM：在线修改需要实例控制台通道', 'error');
        return;
      }
      if (!detail.name) {
        onToast('未能解析出该玩家的昵称（缺少 usernamecache.json 映射），无法发送在线命令', 'error');
        return;
      }
      if (treeDirty) {
        onToast('Minecraft 原版禁止在线 /data modify 修改玩家完整 NBT：请等玩家离线后切到「离线写 .dat」保存', 'error');
        return;
      }
      const { commands, warnings } = buildOnlinePlayerCommands(detail.name, detail, { inv, ender, scalars });
      if (!commands.length) {
        onToast(
          warnings[0] ?? '没有可在线执行的改动（饰品槽 / 完整 NBT 改动需玩家离线后写 .dat）',
          'error',
        );
        return;
      }
      const preview = commands.slice(0, 8).join('\n') + (commands.length > 8 ? `\n…共 ${commands.length} 条命令` : '');
      const warnText = warnings.length ? `\n\n注意：\n· ${warnings.join('\n· ')}` : '';
      if (!window.confirm(`在线修改玩家 ${detail.name}？\n\n将向服务器发送 ${commands.length} 条命令：\n${preview}${warnText}`)) {
        return;
      }
      setSaving(true);
      try {
        for (const cmd of commands) await api.mcsmCommand(cid, cmd);
        setDirty(false);
        setScalars({});
        onToast(`已在线应用 ${commands.length} 条命令到 ${detail.name}`, 'success');
      } catch (err) {
        onToast(`在线修改失败：${(err as Error).message}`, 'error');
      } finally {
        setSaving(false);
      }
      return;
    }

    // ---------- 离线修改模式（写回 playerdata/<uuid>.dat）
    if (!(await checkOnlineBeforeWrite())) return;
    const payload: Record<string, unknown> = {};
    if (dirty) {
      const serializeItem = (i: PlayerSlotItem) => {
        const out: Record<string, unknown> = {
          slot: i.slot,
          id: i.id,
          count: i.count,
          format: i.format,
        };
        if (i.clearData) out.clearData = true;
        else if (typeof i.dataSnbt === 'string') out.dataSnbt = i.dataSnbt;
        return out;
      };
      payload.inventory = inv.map(serializeItem);
      payload.enderItems = ender.map(serializeItem);
      payload.accessories = acc.map((g) => ({ id: g.id, items: g.items.map(serializeItem) }));
    }
    if (Object.keys(scalars).length) payload.scalars = scalars;
    if (treeDirty && fullTree) payload.tree = fullTree;
    setSaving(true);
    try {
      const res = (await api.savePlayer(worldId, detail.uuid, payload)) as {
        verified: { slot: number; id: string; count: number }[];
        backupRel: string | null;
        backupCreated?: boolean;
        bytesBefore: number;
        bytesAfter: number;
      };
      setDirty(false);
      setTreeDirty(false);
      setScalars({});
      onToast(
        `已写回 ${detail.name ?? detail.uuid.slice(0, 8)}（${res.verified.length} 件物品，备份 ${res.backupCreated ? '已新建' : '已存在'}）`,
        'success',
      );
      onSaved();
    } catch (err) {
      onToast((err as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const reset = () => {
    setInv(detail.inventory);
    setEnder(detail.enderItems);
    setAcc(detail.accessories.groups);
    setScalars({});
    setFullTree(detail.tree as JTag);
    setTreeDirty(false);
    setDirty(false);
    setSelected(null);
  };

  /** 按目标（区域 + 槽位）取物品，供 NBT 弹窗用。 */
  const currentItemForTarget = (t: { area: 'inv' | 'ender' | 'acc'; slot: number; groupId?: string }): PlayerSlotItem | null => {
    if (t.area === 'inv') return invBySlot.get(t.slot) ?? null;
    if (t.area === 'ender') return enderBySlot.get(t.slot) ?? null;
    const g = acc.find((x) => x.id === t.groupId);
    return g?.items.find((i) => i.slot === t.slot) ?? null;
  };

  const areaLabelOf = (t: { area: 'inv' | 'ender' | 'acc'; slot: number; groupId?: string }): string => {
    if (t.area === 'inv') {
      const kind = t.slot <= 8 ? '快捷栏' : t.slot <= 35 ? '背包' : t.slot <= 39 ? '护甲' : '副手';
      return `${kind} slot ${t.slot}`;
    }
    if (t.area === 'ender') return `末影箱 slot ${t.slot}`;
    const g = acc.find((x) => x.id === t.groupId);
    return `饰品 · ${g?.label ?? t.groupId} slot ${t.slot}`;
  };

  const renderGrid = (list: PlayerSlotItem[], slots: number[], area: 'inv' | 'ender', labels?: Record<number, string>) => (
    <div className="inv-grid" style={{ gridTemplateColumns: `repeat(9, 1fr)` }}>
      {slots.map((s) => (
        <Slot
          key={s}
          slot={s}
          item={list.find((i) => i.slot === s)}
          label={labels?.[s]}
          selected={selected?.area === area && selected.slot === s}
          onSelect={(slot) => setSelected({ area, slot })}
          onPick={(slot) => setPicker({ area, slot })}
        />
      ))}
    </div>
  );

  return (
    <div className="player-editor">
      <div className="player-head">
        <div className="player-title">
          <b>{detail.name ?? '未知玩家'}</b>
          <span className="mono hint">{detail.uuid}</span>
        </div>
        <div className="player-pills">
          <span className="pill">{GAME_TYPES[detail.gameType ?? 0] ?? `模式 ${detail.gameType}`}</span>
          <span className="pill">
            ❤ {detail.health ?? '?'} · 🍗 {detail.foodLevel ?? '?'}
          </span>
          <span className="pill">Lv {detail.xpLevel ?? 0}</span>
          {detail.pos ? (
            <span className="pill mono">
              {detail.dimension ? `${detail.dimension.replace(/^minecraft:/, '')} @ ` : ''}
              {detail.pos.map((v) => Math.round(v)).join(',')}
            </span>
          ) : null}
          {detail.pos && onJump ? (
            <>
              <button
                className="tiny"
                onClick={() =>
                  onJump({
                    dim: detail.dimension || 'minecraft:overworld',
                    x: Math.round(detail.pos![0]),
                    y: Math.round(detail.pos![1]),
                    z: Math.round(detail.pos![2]),
                    mode: 'map',
                  })
                }
                title="在 2D 地图定位该玩家位置"
              >
                地图
              </button>
              <button
                className="tiny"
                onClick={() =>
                  onJump({
                    dim: detail.dimension || 'minecraft:overworld',
                    x: Math.round(detail.pos![0]),
                    y: Math.round(detail.pos![1]),
                    z: Math.round(detail.pos![2]),
                    mode: '3d',
                  })
                }
                title="在 3D 视图定位该玩家位置"
              >
                3D
              </button>
            </>
          ) : null}
          {detail.hasOld ? <span className="pill dim" title="存档里有 .dat_old 备份">有旧档</span> : null}
        </div>
      </div>

      {cid ? (
        <div
          className={`player-online-bar ${
            online?.known ? (isThisPlayerOnline ? 'danger' : 'ok') : 'unknown'
          }`}
        >
          <span>
            {onlineBusy
              ? '检查玩家在线状态…'
              : !online || !online.known
                ? `无法确认在线状态${online?.error ? `（${online.error}）` : ''}`
                : isThisPlayerOnline
                  ? `● ${detail.name} 当前在线：已自动切到「在线命令」模式（离线写 .dat 会被自动存档覆盖）`
                  : `✓ 玩家离线（当前在线 ${online.names.length} 人）：可用「离线写 .dat」改任意背包 / 饰品 / NBT`}
          </span>
          <div className="view-tabs" style={{ marginLeft: 'auto' }}>
            <button
              className={editMode === 'offline' ? 'active' : ''}
              onClick={() => setEditMode('offline')}
              title="直接改写 playerdata/<uuid>.dat（支持全部背包/饰品/完整 NBT，要求玩家离线）"
            >
              离线写 .dat
            </button>
            <button
              className={editMode === 'online' ? 'active' : ''}
              onClick={() => setEditMode('online')}
              disabled={!detail.name}
              title="通过 MCSM 发送 /item replace、/gamemode、/xp 命令实时生效（玩家在线时使用）"
            >
              在线发命令
            </button>
          </div>
          <button className="tiny ghost" onClick={() => void refreshOnline()} disabled={onlineBusy}>
            刷新
          </button>
        </div>
      ) : null}

      {missingIcons.length ? (
        <div className="missing-icons-bar" title={missingIcons.join('\n')}>
          <span>
            有 <b>{missingIcons.length}</b> 种物品在内容包里没有材质（显示为 id 哈希色块）
          </span>
          <span className="mono hint">
            {missingIcons.slice(0, 4).join('、')}
            {missingIcons.length > 4 ? ` 等 ${missingIcons.length} 种` : ''}
          </span>
        </div>
      ) : null}

      <div className="tabs">
        <button className={tab === 'inventory' ? 'active' : ''} onClick={() => setTab('inventory')}>
          背包 / 饰品{detail.accessories.available ? ` (${detail.accessories.totalItems})` : ''}
        </button>
        <button className={tab === 'attributes' ? 'active' : ''} onClick={() => setTab('attributes')}>
          属性
        </button>
        <button className={tab === 'nbt' ? 'active' : ''} onClick={() => setTab('nbt')}>
          完整 NBT
        </button>
      </div>

      {tab === 'inventory' ? (
        <div className="player-inv-split">
          <div className="player-inv-main">
            <div className="inv-section">
              <div className="inv-section-title">护甲 / 副手</div>
              <div className="inv-armor-row">
                {ARMOR.map((s) => (
                  <Slot
                    key={s}
                    slot={s}
                    item={invBySlot.get(s)}
                    label={ARMOR_LABEL[s]}
                    selected={selected?.area === 'inv' && selected.slot === s}
                    onSelect={(slot) => setSelected({ area: 'inv', slot })}
                    onPick={(slot) => setPicker({ area: 'inv', slot })}
                    size={40}
                  />
                ))}
                <div className="inv-armor-gap" />
                <Slot
                  slot={40}
                  item={invBySlot.get(40)}
                  label="副手"
                  selected={selected?.area === 'inv' && selected.slot === 40}
                  onSelect={(slot) => setSelected({ area: 'inv', slot })}
                  onPick={(slot) => setPicker({ area: 'inv', slot })}
                  size={40}
                />
              </div>
            </div>

            <div className="inv-section">
              <div className="inv-section-title">主背包</div>
              {renderGrid(inv, MAIN, 'inv')}
            </div>

            <div className="inv-section inv-hotbar-section">
              <div className="inv-section-title">
                快捷栏
                {detail.selectedSlot !== null ? <span className="hint"> · 当前选中 {detail.selectedSlot}</span> : null}
              </div>
              {renderGrid(inv, HOTBAR, 'inv')}
            </div>

            <div className="inv-section inv-ender-section">
              <div className="inv-section-title">末影箱</div>
              {renderGrid(ender, Array.from({ length: 27 }, (_, i) => i), 'ender')}
            </div>
          </div>

          <div className="player-inv-acc">
            <div className="inv-section-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>饰品栏</span>
              <span className="hint">
                {detail.accessories.available ? `${detail.accessories.totalItems} 件` : '无数据'}
              </span>
            </div>
            {!detail.accessories.available ? (
              <div className="acc-empty hint">
                这个存档没有饰品数据
                <br />
                {detail.accessories.reason ?? '未检测到 Curios 等饰品模组'}
              </div>
            ) : (
              <div className="acc-list">
                {acc.map((g) => (
                  <div key={g.id} className="acc-group">
                    <div className="acc-group-title">
                      <b>{g.label}</b>
                      <span className="mono hint">{g.id}</span>
                      {!g.visible ? <span className="pill dim">隐藏</span> : null}
                      <span className="hint" style={{ marginLeft: 'auto' }}>
                        {g.items.length}/{g.size}
                      </span>
                    </div>
                    <div className="inv-grid acc-grid">
                      {Array.from({ length: Math.max(g.size, 1) }, (_, i) => i).map((s) => (
                        <Slot
                          key={s}
                          slot={s}
                          item={g.items.find((i) => i.slot === s)}
                          selected={selected?.area === 'acc' && selected.groupId === g.id && selected.slot === s}
                          onSelect={(slot) => setSelected({ area: 'acc', slot, groupId: g.id })}
                          onPick={(slot) => setPicker({ area: 'acc', slot, groupId: g.id })}
                          size={36}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {detail.extraContainers.length ? (
              <div className="acc-group" style={{ marginTop: 6 }}>
                <div className="acc-group-title">
                  <b>其它模组容器</b>
                  <span className="hint">只读</span>
                </div>
                {detail.extraContainers.map((c) => (
                  <div key={c.path} className="extra-container">
                    <span className="mono hint">{c.path}</span>
                    <div className="extra-items">
                      {c.items.map((i) => (
                        <span key={i.slot} className="extra-item" {...itemTooltipProps({ id: i.id, count: i.count, dataSnbt: i.dataSnbt })}>
                          <ItemIcon id={i.id} size={20} />×{i.count}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      ) : tab === 'attributes' ? (
        <div className="player-attrs">
          <div className="player-loc-box">
            <div className="attr-row">
              <span className="attr-key mono">Dimension</span>
              <span className="attr-type hint">维度</span>
              <input
                className="mono"
                value={scalars.Dimension ?? detail.dimension ?? ''}
                onChange={(e) => {
                  setScalars((prev) => ({ ...prev, Dimension: e.target.value }));
                  setDirty(true);
                }}
              />
            </div>
            <div className="attr-row">
              <span className="attr-key mono">Pos (X / Y / Z)</span>
              <span className="attr-type hint">坐标</span>
              <span className="mono" style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {detail.pos ? detail.pos.map((v) => v.toFixed(2)).join(' , ') : '未知'}
                {detail.pos && onJump ? (
                  <>
                    <button
                      type="button"
                      className="tiny"
                      onClick={() =>
                        onJump({
                          dim: detail.dimension || 'minecraft:overworld',
                          x: Math.round(detail.pos![0]),
                          y: Math.round(detail.pos![1]),
                          z: Math.round(detail.pos![2]),
                          mode: 'map',
                        })
                      }
                    >
                      地图定位
                    </button>
                    <button
                      type="button"
                      className="tiny"
                      onClick={() =>
                        onJump({
                          dim: detail.dimension || 'minecraft:overworld',
                          x: Math.round(detail.pos![0]),
                          y: Math.round(detail.pos![1]),
                          z: Math.round(detail.pos![2]),
                          mode: '3d',
                        })
                      }
                    >
                      3D 定位
                    </button>
                  </>
                ) : null}
              </span>
            </div>
          </div>
          <div className="hint" style={{ margin: '6px 0 4px' }}>
            只允许改下面这些字段（其余请用「完整 NBT」或容器编辑，避免误伤 Brain / attributes）
          </div>
          {detail.fields.filter((f) => f.key !== 'Dimension').map((f) => (
            <div key={f.key} className="attr-row">
              <span className="attr-key mono">{f.key}</span>
              <span className="attr-type hint">{f.type}</span>
              <input
                className="mono"
                value={scalars[f.key] ?? f.value}
                onChange={(e) => {
                  setScalars((prev) => ({ ...prev, [f.key]: e.target.value }));
                  setDirty(true);
                }}
              />
            </div>
          ))}
        </div>
      ) : (
        <div className="player-nbt">
          <div className="hint" style={{ marginBottom: 6 }}>
            整棵玩家 NBT 都能改（Brain / attributes / recipeBook / 模组数据都在这里）。
            <b>UUID 与 DataVersion 受保护</b>，改了会被拒绝；改完点下方「保存玩家数据」写盘。
          </div>
          {fullTree ? (
            <NbtTreePanel
              value={fullTree}
              label="玩家"
              onApply={(next) => {
                // 树面板的「应用」= 把草稿落到 fullTree，真正写盘仍走底部保存
                setFullTree(next);
                setTreeDirty(true);
                onToast('已应用到草稿，点「保存玩家数据」写盘', 'info');
              }}
              busy={busy || saving}
              maxHeight={420}
              extraActions={
                <span className="hint">
                  {treeDirty ? '树有未保存改动' : '与存档一致'}
                </span>
              }
            />
          ) : (
            <div className="empty-state">解析玩家 NBT…</div>
          )}
          <details style={{ marginTop: 8 }}>
            <summary className="hint" style={{ cursor: 'pointer' }}>
              SNBT 原文（只读，{detail.snbt.length} 字符）
            </summary>
            <textarea className="mono" readOnly value={detail.snbt} style={{ minHeight: 220, marginTop: 6 }} />
            <div className="row">
              <button
                className="tiny"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(detail.snbt)
                    .then(() => onToast('已复制玩家 SNBT', 'success'))
                    .catch(() => undefined);
                }}
              >
                复制 SNBT
              </button>
            </div>
          </details>
        </div>
      )}

      <div className={`player-item-bar${selected && currentItem ? '' : ' is-empty'}`}>
        {selected && currentItem ? (
          <>
            <ItemIcon id={currentItem.id} size={26} />
            <span className="mono player-item-id" title={currentItem.id}>
              {currentItem.id}
            </span>
            <span className="hint" style={{ flexShrink: 0 }}>slot {selected.slot}</span>
            <label className="hint" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              数量
              <input
                type="number"
                min={1}
                max={127}
                value={currentItem.count}
                onChange={(e) => setCount(Number(e.target.value))}
                style={{ width: 60 }}
              />
            </label>
            <button className="tiny" onClick={() => setPicker(selected)} disabled={busy}>
              替换
            </button>
            <button className="tiny danger" onClick={removeCurrent} disabled={busy}>
              删除
            </button>
            <button
              className="tiny"
              onClick={() => setItemNbtTarget(selected)}
              disabled={busy}
              title="编辑这件物品的 NBT（tag / components）：附魔、自定义名、AE2 绑定数据等"
            >
              {currentItem.dataSnbt ? `NBT (${currentItem.dataSnbt.length})` : '加 NBT'}
            </button>
          </>
        ) : (
          <span className="hint">点击上方任意槽位查看或编辑物品</span>
        )}
      </div>

      <div className="player-actions">
        <button
          className="primary"
          onClick={() => void save()}
          disabled={busy || saving || (!dirty && !treeDirty && !Object.keys(scalars).length)}
        >
          {saving ? '处理中…' : editMode === 'online' ? '在线应用命令' : '保存玩家数据'}
        </button>
        <button onClick={reset} disabled={busy || saving || (!dirty && !treeDirty && !Object.keys(scalars).length)}>
          还原
        </button>
        <span className="hint">
          {dirty || treeDirty || Object.keys(scalars).length
            ? editMode === 'online'
              ? '在线模式：点击将发送原版命令实时生效（完整 NBT / 饰品需离线写 .dat）'
              : `有未保存的改动${treeDirty ? '（含 NBT 树）' : ''}（写回会先留备份并回读校验）`
            : '与存档一致'}
        </span>
      </div>

      {itemNbtTarget ? (
        (() => {
          const it = currentItemForTarget(itemNbtTarget);
          if (!it) return null;
          return (
            <PlayerItemNbtDialog
              itemId={it.id}
              count={it.count}
              slot={itemNbtTarget.slot}
              areaLabel={areaLabelOf(itemNbtTarget)}
              tree={it.dataTree ?? null}
              onClose={() => setItemNbtTarget(null)}
              onApply={(snbt, nextTree) => {
                setItemAt(
                  itemNbtTarget.area,
                  itemNbtTarget.slot,
                  snbt === null
                    ? // 「删除 NBT」：必须显式声明，并清掉 data 残留值，
                      // 否则旧 data 会被服务端当成「有新 NBT」写回去
                      { ...it, dataSnbt: null, dataTree: null, data: undefined, clearData: true }
                    : { ...it, dataSnbt: snbt, dataTree: nextTree as unknown, clearData: undefined },
                  itemNbtTarget.groupId,
                );
              }}
            />
          );
        })()
      ) : null}

      {picker ? (
        <ItemPicker
          slot={picker.slot}
          format={detail.format}
          onClose={() => setPicker(null)}
          onPick={(item, count) => {
            const next: PlayerSlotItem = {
              slot: picker.slot,
              id: item.id,
              count,
              format: detail.format,
              dataSnbt: null,
              name: item.name,
            };
            setItemAt(picker.area, picker.slot, next, picker.groupId);
            setPicker(null);
          }}
        />
      ) : null}
    </div>
  );
}
