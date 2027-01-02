import { useEffect, useMemo, useRef, useState } from 'react';
import { useGameStore } from '../store/gameStore';
import { getLocalizedNameFromMap } from '../lib/i18n';
import {
  beginItemPointerDrag,
  registerDropZone,
  useItemDragState,
  type DragItemPayload,
} from '../lib/itemDrag';
import { ItemBadge } from '../components/ItemBadge';
import { FloatingWindow } from '../components/FloatingWindow';
import { showItemTooltip, moveItemTooltip, hideItemTooltip } from '../components/ItemTooltip';

export function Ae2PatternAccessTerminal() {
  const win = useGameStore((s) => s.ae2PatternAccessWindow);
  const providers = useGameStore((s) => s.ae2PatternProviders);
  const player = useGameStore((s) => s.player);
  const itemMap = useGameStore((s) => s.itemMap);
  const toggleAe2PatternAccess = useGameStore((s) => s.toggleAe2PatternAccess);
  const refreshAe2PatternProviders = useGameStore((s) => s.refreshAe2PatternProviders);
  const ae2PatternTransfer = useGameStore((s) => s.ae2PatternTransfer);
  const { hoveredZone } = useItemDragState();

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'assembler' | 'machine' | 'free'>('all');
  const [searchMode, setSearchMode] = useState<'all' | 'output' | 'input'>('all');

  useEffect(() => {
    if (!win.open) return;
    void refreshAe2PatternProviders();
    const timer = window.setInterval(() => {
      void refreshAe2PatternProviders();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [win.open, refreshAe2PatternProviders]);

  const dropHandlerRef = useRef((payload: DragItemPayload, providerId: string, slotIndex?: number) => {
    if (!payload.itemId) return;
    if (payload.source === 'machine' && payload.machineId?.startsWith('patprov:') && payload.slotIndex !== undefined) {
      const srcProviderId = payload.machineId.slice('patprov:'.length);
      void ae2PatternTransfer({
        direction: 'move_between',
        srcProviderId,
        srcSlot: payload.slotIndex,
        providerId,
        ...(slotIndex !== undefined ? { slotIndex } : {}),
      });
      return;
    }
    if (payload.source === 'inventory' || payload.source === 'hotbar') {
      void ae2PatternTransfer({
        direction: 'to_provider',
        providerId,
        ...(slotIndex !== undefined ? { slotIndex } : {}),
        ...(payload.playerSlot !== undefined ? { playerSlot: payload.playerSlot } : {}),
        itemId: payload.itemId,
      });
    }
  });
  dropHandlerRef.current = (payload, providerId, slotIndex) => {
    if (!payload.itemId) return;
    if (payload.source === 'machine' && payload.machineId?.startsWith('patprov:') && payload.slotIndex !== undefined) {
      const srcProviderId = payload.machineId.slice('patprov:'.length);
      void ae2PatternTransfer({
        direction: 'move_between',
        srcProviderId,
        srcSlot: payload.slotIndex,
        providerId,
        ...(slotIndex !== undefined ? { slotIndex } : {}),
      });
      return;
    }
    if (payload.source === 'inventory' || payload.source === 'hotbar') {
      void ae2PatternTransfer({
        direction: 'to_provider',
        providerId,
        ...(slotIndex !== undefined ? { slotIndex } : {}),
        ...(payload.playerSlot !== undefined ? { playerSlot: payload.playerSlot } : {}),
        itemId: payload.itemId,
      });
    }
  };

  const zoneSig = providers.map((p) => `${p.id}:${p.slotCount}`).join('|');
  useEffect(() => {
    if (!win.open) return;
    const unsubs: Array<() => void> = [];
    for (const p of providers) {
      const pid = p.id;
      unsubs.push(registerDropZone(`pat-prov:${pid}`, (payload) => dropHandlerRef.current(payload, pid, undefined)));
      for (const s of p.slots) {
        const sIdx = s.index;
        unsubs.push(registerDropZone(`pat-slot:${pid}:${sIdx}`, (payload) => dropHandlerRef.current(payload, pid, sIdx)));
      }
    }
    return () => {
      for (const fn of unsubs) fn();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.open, zoneSig]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const groups = new Map<string, typeof providers>();
    for (const p of providers) {
      if (filter === 'assembler' && !p.isAssembler) continue;
      if (filter === 'machine' && p.isAssembler) continue;
      if (filter === 'free' && p.emptySlots <= 0) continue;
      if (q) {
        const gMatch = searchMode === 'all' && (p.groupName.toLowerCase().includes(q) || p.iconId.toLowerCase().includes(q));
        const slotMatch = p.slots.some((s) => {
          const pattern = s.item?.pattern;
          if (!pattern) return false;
          const matchesId = (id: string) => id.toLowerCase().includes(q) || getLocalizedNameFromMap(id, itemMap).toLowerCase().includes(q);
          const outputMatch = searchMode !== 'input' && (pattern.outputs ?? []).some((o) => matchesId(o.id));
          const inputMatch = searchMode !== 'output' && (pattern.inputs ?? []).some((i) => matchesId(i.id));
          return outputMatch || inputMatch;
        });
        if (!gMatch && !slotMatch) continue;
      }
      const list = groups.get(p.groupName) ?? [];
      list.push(p);
      groups.set(p.groupName, list);
    }
    return Array.from(groups.entries());
  }, [providers, filter, query, searchMode, itemMap]);

  if (!win.open || !player) return null;

  const heldSlot = player.slots?.[player.selectedHotbar] ?? null;

  return (
    <FloatingWindow
      windowId="ae2-pattern-access"
      x={win.x}
      y={win.y}
      zIndex={win.zIndex}
      width={720}
      className="ae2-pattern-access-win"
      onClose={() => toggleAe2PatternAccess(false)}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <ItemBadge id="ae2:pattern_access_terminal" size={20} disableTooltip disableScale />
          <span>AE2 样板接口终端</span>
          <span className="pill ok">{providers.length} 个供应器</span>
        </span>
      }
      subtitle="拖入底部背包/快捷栏的样板至任意机器槽位 · 点击已有样板取出 · 样板间可相互拖拽调整"
    >
      <div className="ae-toolbar" style={{ marginBottom: 8 }}>
        <input
          className="text-input sm"
          placeholder={searchMode === 'input' ? '按样板输入物品搜索...' : searchMode === 'output' ? '按样板产物搜索...' : '搜索机器名称、样板产物或输入...'}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="tab-row compact" title="搜索匹配范围">
          {([['all', '全部'], ['output', '产物'], ['input', '输入']] as const).map(([mode, label]) => (
            <button
              key={mode}
              className={`tab-btn ${searchMode === mode ? 'active' : ''}`}
              onClick={() => setSearchMode(mode)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="tab-row compact">
          {(
            [
              ['all', '全部'],
              ['assembler', '分子装配仓'],
              ['machine', '机器加工'],
              ['free', '有空位'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              className={`tab-btn ${filter === k ? 'active' : ''}`}
              onClick={() => setFilter(k)}
            >
              {lbl}
            </button>
          ))}
        </div>
        <button className="mini-btn" onClick={() => void refreshAe2PatternProviders()}>
          ↻ 刷新
        </button>
      </div>

      <div className="pat-access-list">
        {filteredGroups.length === 0 ? (
          <div className="empty-hint" style={{ padding: 18 }}>
            未找到符合条件的样板供应器（请确认 ME 网络在线且已连接样板供应器）
          </div>
        ) : (
          filteredGroups.map(([groupName, groupProviders]) => (
            <div key={groupName} className="pat-access-group">
              {groupProviders.map((p) => {
                const provZone = `pat-prov:${p.id}`;
                const overProv = hoveredZone === provZone;
                return (
                  <div
                    key={p.id}
                    data-drop-zone={provZone}
                    className={`pat-provider-card ${overProv ? 'drag-over' : ''}`}
                  >
                    <div className="pat-provider-head">
                      <span className="pat-provider-title">
                        <ItemBadge id={p.iconId} size={22} disableTooltip disableScale />
                        <span>{getLocalizedNameFromMap(p.iconId, itemMap, groupName)}</span>
                        {p.isAssembler ? (
                          <span className="tag-chip pat-asm">装配仓</span>
                        ) : (
                          <span className="tag-chip pat-mac">加工机</span>
                        )}
                      </span>
                      <span className="panel-sub">
                        {p.pos ? `(${p.pos.x}, ${p.pos.y}, ${p.pos.z})` : p.id} · 空位{' '}
                        <b style={{ color: p.emptySlots > 0 ? '#4ade80' : '#f87171' }}>{p.emptySlots}</b>/{p.slotCount}
                      </span>
                    </div>

                    <div className="pat-slots-grid">
                      {p.slots.map((slot) => {
                        const sZone = `pat-slot:${p.id}:${slot.index}`;
                        const isOver = hoveredZone === sZone;
                        const item = slot.item;
                        const patPayload: DragItemPayload | null = item
                          ? {
                              source: 'machine',
                              itemId: item.id,
                              slotIndex: slot.index,
                              machineId: `patprov:${p.id}`,
                            }
                          : null;
                        return (
                          <button
                            key={slot.index}
                            data-drop-zone={sZone}
                            className={`pat-slot ${isOver ? 'drag-over' : ''} ${item?.pattern ? (item.pattern.isCrafting ? 'is-craft' : 'is-proc') : ''}`}
                            onPointerDown={(e) => {
                              if (patPayload) beginItemPointerDrag(e, patPayload);
                            }}
                            onClick={() => {
                              if (item) {
                                void ae2PatternTransfer({
                                  direction: 'to_player',
                                  providerId: p.id,
                                  slotIndex: slot.index,
                                });
                              } else if (heldSlot?.pattern) {
                                void ae2PatternTransfer({
                                  direction: 'to_provider',
                                  providerId: p.id,
                                  slotIndex: slot.index,
                                  playerSlot: player.selectedHotbar,
                                  itemId: heldSlot.id,
                                });
                              }
                            }}
                            onMouseEnter={(e) => {
                              if (item) {
                                showItemTooltip({
                                  itemId: item.id,
                                  stack: item,
                                  count: item.count,
                                  hint: '点击取出至背包 · 拖拽至其他供应器槽位',
                                  x: e.clientX,
                                  y: e.clientY,
                                });
                              } else {
                                showItemTooltip({
                                  itemId: p.iconId,
                                  hint: `空样板槽 #${slot.index} · 拖入已编码样板或点击放入当前快捷栏样板`,
                                  x: e.clientX,
                                  y: e.clientY,
                                });
                              }
                            }}
                            onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
                            onMouseLeave={hideItemTooltip}
                          >
                            {item ? <ItemBadge id={item.id} stack={item} size={30} disableTooltip /> : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
    </FloatingWindow>
  );
}
