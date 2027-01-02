import { useEffect, useMemo, useRef, useState } from 'react';
import { useGameStore } from '../store/gameStore';
import { getLocalizedNameFromMap } from '../lib/i18n';
import {
  beginItemPointerDrag,
  readHtml5Drag,
  registerDropZone,
  useItemDragState,
  type DragItemPayload,
} from '../lib/itemDrag';
import { ItemBadge, formatCount } from '../components/ItemBadge';
import { showItemTooltip, moveItemTooltip, hideItemTooltip } from '../components/ItemTooltip';
import { clearHotbarSlot } from '../lib/hotbarClear';
import { isMobileBrowser } from '../lib/mobile-input';
import { InventoryScrollbar } from '../components/InventoryScrollbar';

type MobileInvLayout = 'flat' | 'slot' | 'three';
const MOBILE_INV_LAYOUT_KEY = 'wmp_mobile_inv_layout_v1';
const MOBILE_INV_LAYOUTS: ReadonlyArray<{ id: MobileInvLayout; label: string; hint: string }> = [
  { id: 'flat', label: '平铺', hint: '平铺：带名称和数量的卡片，按屏幕宽度自动排列' },
  { id: 'slot', label: '单格', hint: '单格：每个物品占一个紧凑格子，每行 3 个' },
  { id: 'three', label: '三列', hint: '三列：带名称和数量的卡片，每行 3 个' },
];
function loadMobileInvLayout(): MobileInvLayout {
  try {
    const saved = window.localStorage.getItem(MOBILE_INV_LAYOUT_KEY);
    if (saved === 'flat' || saved === 'slot' || saved === 'three') return saved;
  } catch {}
  return 'flat';
}

/**
 * Permanent docked bottom workspace combining:
 *   - Left: Built-in 3x3 Crafting Workbench (drag from inventory/hotbar/JEI or JEI '+' quick-fill; server-computed)
 *   - Right: Flat searchable inventory
 *     - Left-click: equip to hotbar (switches if present, fills empty slot, or replaces current slot)
 *     - Dragging a hotbar slot onto the backpack area clears that hotbar slot (right-click also clears)
 *     - When a floating Machine GUI is open: drag items directly to machine slots or Shift+Left-Click to quick-move
 */
export function WorkbenchDock() {
  const player = useGameStore((s) => s.player);
  const itemMap = useGameStore((s) => s.itemMap);
  const assetVersion = useGameStore((s) => s.assetVersion);
  const grid = useGameStore((s) => s.craftingGrid);
  const craftPreview = useGameStore((s) => s.craftPreview);
  const droppedItems = useGameStore((s) => s.droppedItems);
  const open = useGameStore((s) => s.ui.workbenchDock);
  const keybindings = useGameStore((s) => s.keybindings);
  const activeMachine = useGameStore((s) => s.activeMachine);
  const openMachines = useGameStore((s) => s.openMachines);
  const ae2 = useGameStore((s) => s.ae2);
  const ae2Window = useGameStore((s) => s.ae2Window);
  const aeStore = useGameStore((s) => s.aeStore);
  const openAe2CraftReq = useGameStore((s) => s.openAe2CraftReq);
  const setHoveredInvItem = useGameStore((s) => s.setHoveredInvItem);

  const togglePanel = useGameStore((s) => s.togglePanel);
  const setSlot = useGameStore((s) => s.setCraftingSlot);
  const clearGrid = useGameStore((s) => s.clearCraftingGrid);
  const craftRecipe = useGameStore((s) => s.craftRecipe);
  const selectHotbar = useGameStore((s) => s.selectHotbar);
  const equipInventoryItem = useGameStore((s) => s.equipInventoryItem);
  const transferMachine = useGameStore((s) => s.transferMachine);
  const openJeiRecipe = useGameStore((s) => s.openJeiRecipe);
  const pickupAllDrops = useGameStore((s) => s.pickupAllDrops);

  const { activePayload, hoveredZone } = useItemDragState();

  const [invQuery, setInvQuery] = useState('');
  const invGridRef = useRef<HTMLDivElement>(null);
  const [dragOverSlot, setDragOverSlot] = useState<number | null>(null);
  const [dragOverInv, setDragOverInv] = useState(false);
  const mobileTouch = isMobileBrowser();
  const [mobileCraftOpen, setMobileCraftOpen] = useState(false);
  const [mobileInvLayout, setMobileInvLayout] = useState<MobileInvLayout>(loadMobileInvLayout);
  const [mobileLandscape, setMobileLandscape] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-height: 500px) and (orientation: landscape)').matches);
  const invRecencyRef = useRef<{ initialized: boolean; counts: Record<string, number>; seq: Map<string, number>; next: number }>({
    initialized: false,
    counts: {},
    seq: new Map(),
    next: 0,
  });
  const pullCleanupRef = useRef<(() => void) | null>(null);
  const suppressHotbarClickRef = useRef(false);
  const hotbarPressRef = useRef<{ pointerId: number; slot: number; startX: number; startY: number } | null>(null);
  const ignoreNextHotbarClickRef = useRef(false);

  const hasOpenMachine = Boolean(activeMachine || openMachines.length > 0);
  const hasFilterPanel = useGameStore((s) => Boolean(s.createFilterModal) || Object.keys(s.createFilterEmbedded).length > 0);
  const labelOf = (id: string) => getLocalizedNameFromMap(id, itemMap);

  const hotbarDragSlot =
    activePayload?.source === 'hotbar' &&
    activePayload.playerSlot !== undefined &&
    activePayload.playerSlot >= 0 &&
    activePayload.playerSlot <= 8
      ? activePayload.playerSlot
      : null;
  const hotbarClearHover = hotbarDragSlot !== null && hoveredZone === 'inventory';
  // Ready state while the pointer is not over another drop target (craft grid, machine slot, world...).
  const hotbarClearReady = hotbarDragSlot !== null && (hoveredZone === null || hoveredZone === 'inventory');

  const aeLinked = Boolean(player?.aeInventoryLinked || (ae2?.online && ae2?.available));
  const { aeItemCounts, aeCraftableSet } = useMemo(() => {
    const counts = new Map<string, number>();
    const craftables = new Set<string>();
    if (aeLinked) {
      if (player?.slots) {
        for (const st of player.slots) {
          if (st?.ae && st.id && st.count > 0) {
            counts.set(st.id, Math.max(counts.get(st.id) ?? 0, st.count));
          }
        }
      }
      if (ae2?.items) {
        for (const it of ae2.items) {
          if (!it.kind || it.kind === 'item') {
            if (it.amount > 0) counts.set(it.id, Math.max(counts.get(it.id) ?? 0, it.amount));
            if (it.craftable) craftables.add(it.id);
          }
        }
      }
    }
    return { aeItemCounts: counts, aeCraftableSet: craftables };
  }, [aeLinked, player?.slots, ae2?.items]);

  const combinedHaveOf = (id: string | null | undefined): number => {
    if (!id) return 0;
    return (player?.inventory?.[id] ?? 0) + (aeLinked ? aeItemCounts.get(id) ?? 0 : 0);
  };

  const applyCraftDrop = (payload: DragItemPayload, targetIdx: number) => {
    if (!payload?.itemId) return;
    if (payload.source === 'inventory' || payload.source === 'hotbar') {
      setSlot(targetIdx, { itemId: payload.itemId, ghost: false });
    } else if (payload.source === 'jei' || payload.source === 'ae2') {
      const have = combinedHaveOf(payload.itemId);
      setSlot(targetIdx, { itemId: payload.itemId, ghost: have <= 0 });
    } else if (payload.source === 'craft') {
      if (payload.fromSlot !== undefined && payload.fromSlot !== targetIdx) {
        setSlot(payload.fromSlot, null);
      }
      const have = combinedHaveOf(payload.itemId);
      setSlot(targetIdx, { itemId: payload.itemId, ghost: Boolean(payload.ghost && have <= 0) });
    }
  };

  const applyInvDrop = (payload: DragItemPayload) => {
    if (payload.source === 'hotbar' && payload.playerSlot !== undefined) {
      void clearHotbarSlot(payload.playerSlot);
      return;
    }
    if (payload.source === 'machine' && payload.slotIndex !== undefined) {
      void transferMachine({
        ...(payload.machineId ? { machineId: payload.machineId } : {}),
        direction: 'to_player',
        slotIndex: payload.slotIndex,
        amount: 64,
      });
    }
  };

  const craftDropRef = useRef(applyCraftDrop);
  craftDropRef.current = applyCraftDrop;
  const invDropRef = useRef(applyInvDrop);
  invDropRef.current = applyInvDrop;

  useEffect(() => {
    if (!open) return;
    const unsubs: Array<() => void> = [];
    for (let i = 0; i < 9; i++) {
      const idx = i;
      unsubs.push(registerDropZone(`craft:${idx}`, (payload) => craftDropRef.current(payload, idx)));
    }
    unsubs.push(registerDropZone('inventory', (payload) => invDropRef.current(payload)));
    return () => {
      for (const fn of unsubs) fn();
    };
  }, [open]);

  useEffect(() => {
    if (!open) setMobileCraftOpen(false);
  }, [open]);

  useEffect(() => {
    const mq = window.matchMedia('(max-height: 500px) and (orientation: landscape)');
    const sync = () => setMobileLandscape(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const cycleMobileInvLayout = () => {
    setMobileInvLayout((prev) => {
      const idx = MOBILE_INV_LAYOUTS.findIndex((l) => l.id === prev);
      const next = MOBILE_INV_LAYOUTS[(idx + 1) % MOBILE_INV_LAYOUTS.length].id;
      try {
        window.localStorage.setItem(MOBILE_INV_LAYOUT_KEY, next);
      } catch {}
      return next;
    });
  };

  useEffect(() => {
    return () => {
      pullCleanupRef.current?.();
      pullCleanupRef.current = null;
    };
  }, []);

  const beginHotbarPull = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!mobileTouch) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    ignoreNextHotbarClickRef.current = false;
    pullCleanupRef.current?.();
    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    let triggered = false;
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      if (pullCleanupRef.current === cleanup) pullCleanupRef.current = null;
    };
    const trigger = (openDrawer: boolean) => {
      triggered = true;
      suppressHotbarClickRef.current = true;
      if (openDrawer) togglePanel('workbenchDock', true);
      else {
        setMobileCraftOpen(false);
        togglePanel('workbenchDock', false);
      }
      window.setTimeout(() => {
        suppressHotbarClickRef.current = false;
      }, 380);
      cleanup();
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId || triggered) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (Math.abs(dy) < 24 || Math.abs(dy) < Math.abs(dx) * 1.2) return;
      if (!open && dy < 0) trigger(true);
      else if (open && dy > 0) trigger(false);
    };
    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) cleanup();
    };
    pullCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  const usedSlots = player?.slots ? player.slots.reduce((n, st) => n + (st && st.count > 0 && !st.ae ? 1 : 0), 0) : 0;
  const totalSlots = player?.slots ? player.slots.filter((st) => !st?.ae).length || 36 : 36;
  const hasGhost = grid.some((s) => Boolean(s?.ghost && combinedHaveOf(s.itemId) <= 0));
  const rawGrid = useMemo(() => grid.map((s) => (s ? s.itemId : null)), [grid]);
  const canCraft = Boolean(!hasGhost && craftPreview?.matched && craftPreview.canCraft && craftPreview.output);
  const outputAeCraftable = Boolean(
    aeLinked && craftPreview?.output?.item && aeCraftableSet.has(craftPreview.output.item),
  );
  const firstMissingAeCraftable = useMemo(() => {
    if (!aeLinked) return null;
    if (craftPreview?.missing) {
      for (const m of craftPreview.missing) {
        if (aeCraftableSet.has(m.id)) {
          return { id: m.id, need: Math.max(1, m.need - m.have) };
        }
      }
    }
    for (const s of grid) {
      if (s?.itemId && combinedHaveOf(s.itemId) <= 0 && aeCraftableSet.has(s.itemId)) {
        return { id: s.itemId, need: 1 };
      }
    }
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aeLinked, craftPreview?.missing, grid, aeCraftableSet, aeItemCounts, player?.inventory]);

  const invEntries = useMemo(() => {
    if (!player) return [];
    // Track acquisition recency per item id. Initial stock shares sequence 0 so it keeps the
    // existing count order; any later count increase (pickup/craft/transfer) moves it to the top.
    const rec = invRecencyRef.current;
    const inventory = player.inventory ?? {};
    if (!rec.initialized) {
      if (Object.values(inventory).some((c) => c > 0)) {
        rec.initialized = true;
        for (const [id, c] of Object.entries(inventory)) {
          rec.counts[id] = c;
          rec.seq.set(id, 0);
        }
      }
    } else {
      for (const id of Object.keys(rec.counts)) {
        if (!(id in inventory)) rec.counts[id] = 0;
      }
      for (const [id, c] of Object.entries(inventory)) {
        const prev = rec.counts[id] ?? 0;
        if (c > prev) rec.seq.set(id, ++rec.next);
        rec.counts[id] = c;
      }
    }
    const q = invQuery.trim().toLowerCase();
    const out: Array<{
      key: string;
      id: string;
      count: number;
      playerSlot: number;
      stack: NonNullable<typeof player.slots>[number];
      label: string;
    }> = [];
    const mergedIndices = new Map<string, number>();

    const pushEntry = (
      id: string,
      count: number,
      playerSlot: number,
      stack: NonNullable<typeof player.slots>[number],
    ) => {
      if (count <= 0) return;
      const isPattern = Boolean(stack?.pattern);
      const outId = stack?.pattern?.primaryOutput;
      const label = outId ? labelOf(outId) : labelOf(id);
      if (q) {
        const def = itemMap.get(id);
        const outDef = outId ? itemMap.get(outId) : undefined;
        const ok =
          id.toLowerCase().includes(q) ||
          (def?.name && def.name.toLowerCase().includes(q)) ||
          labelOf(id).toLowerCase().includes(q) ||
          (outId && outId.toLowerCase().includes(q)) ||
          (outDef?.name && outDef.name.toLowerCase().includes(q)) ||
          label.toLowerCase().includes(q);
        if (!ok) return;
      }
      if (isPattern) {
        out.push({ key: `pat-${playerSlot}-${id}`, id, count, playerSlot, stack, label });
        return;
      }
      const existing = mergedIndices.get(id);
      if (existing !== undefined) {
        out[existing].count += count;
      } else {
        mergedIndices.set(id, out.length);
        out.push({ key: id, id, count, playerSlot, stack, label });
      }
    };

    if (player.slots && player.slots.length > 0) {
      for (let i = 0; i < player.slots.length; i++) {
        const st = player.slots[i];
        if (st && st.count > 0) pushEntry(st.id, st.count, i, st);
      }
    } else {
      for (const [id, count] of Object.entries(player.inventory)) {
        if (count > 0) pushEntry(id, count, -1, null);
      }
    }
    if (mobileTouch) {
      return out.sort((a, b) => {
        const recency = (rec.seq.get(b.id) ?? 0) - (rec.seq.get(a.id) ?? 0);
        return recency !== 0 ? recency : b.count - a.count;
      });
    }
    return out.sort((a, b) => (a.stack?.pattern ? 1 : 0) - (b.stack?.pattern ? 1 : 0) || b.count - a.count);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player, invQuery, itemMap, assetVersion, mobileTouch]);

  const handleDropOnCraftSlot = (e: React.DragEvent, targetIdx: number) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverSlot(null);
    const payload = readHtml5Drag(e);
    if (!payload) return;
    applyCraftDrop(payload, targetIdx);
  };

  const handleDropOnInventory = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverInv(false);
    const payload = readHtml5Drag(e);
    if (!payload) return;
    applyInvDrop(payload);
  };

  if (!player) return null;

  const workbenchPanel = (
          <div className="dock-workbench">
            <div className="dock-section-head">
              <span className="dock-section-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span>内置 3×3 工作台（拖拽 / JEI 填充）</span>
                {aeLinked && (
                  <span
                    className="tag-chip"
                    style={{ fontSize: 10, padding: '0 5px', background: 'rgba(56,189,248,0.18)', color: '#7dd3fc' }}
                    title="已联动绑定的 AE2 ME 网络：工作台可直接消耗 ME 库存合成，并支持一键调用 AE 自动合成"
                  >
                    ⚡ ME 联动
                  </span>
                )}
              </span>
              <button className="mini-btn mobile-craft-clear" onClick={clearGrid}>
                清空
              </button>
              {mobileTouch && (
                <button className="mini-btn mobile-craft-close" onClick={() => setMobileCraftOpen(false)}>
                  收起
                </button>
              )}
            </div>
            <div className="dock-craft-row">
              <div className="craft-grid compact">
                {grid.map((slot, i) => {
                  const id = slot?.itemId ?? null;
                  const have = combinedHaveOf(id);
                  const isGhost = Boolean(slot?.ghost && have <= 0);
                  const lacked = Boolean(id && !isGhost && have <= 0);
                  const canAeOrder = Boolean(aeLinked && id && (isGhost || lacked) && aeCraftableSet.has(id));
                  const isOver = dragOverSlot === i || hoveredZone === `craft:${i}`;
                  const craftPayload: DragItemPayload | null = slot
                    ? { source: 'craft', itemId: slot.itemId, fromSlot: i, ghost: isGhost }
                    : null;
                  return (
                    <button
                      key={i}
                      data-drop-zone={`craft:${i}`}
                      className={`craft-slot sm ${isGhost ? 'ghost' : ''} ${lacked ? 'lacked' : ''} ${isOver ? 'drag-over' : ''}`}
                      onPointerDown={(e) => {
                        if (craftPayload) beginItemPointerDrag(e, craftPayload);
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = 'copy';
                        if (dragOverSlot !== i) setDragOverSlot(i);
                      }}
                      onDragLeave={() => {
                        if (dragOverSlot === i) setDragOverSlot(null);
                      }}
                      onDrop={(e) => handleDropOnCraftSlot(e, i)}
                      onClick={(e) => {
                        if (canAeOrder && id && (e.shiftKey || e.ctrlKey)) {
                          e.stopPropagation();
                          openAe2CraftReq(id, 1);
                          return;
                        }
                        setSlot(i, null);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        if (canAeOrder && id) {
                          openAe2CraftReq(id, 1);
                          return;
                        }
                        setSlot(i, null);
                      }}
                      onMouseEnter={(e) => {
                        if (mobileTouch) return;
                        if (id) {
                          showItemTooltip({
                            itemId: id,
                            count: isGhost ? undefined : have,
                            hint: canAeOrder
                              ? '缺料但 AE 可自动合成 · 点 ⚡ 或右键发起 AE 下单 · 左键清空'
                              : isGhost
                                ? 'JEI 虚影（背包与 ME 均缺货）· 点击清空'
                                : '点击清空合成格',
                            x: e.clientX,
                            y: e.clientY,
                          });
                        }
                      }}
                      onMouseMove={(e) => {
                        if (!mobileTouch) moveItemTooltip(e.clientX, e.clientY);
                      }}
                      onMouseLeave={() => {
                        if (!mobileTouch) hideItemTooltip();
                      }}
                    >
                      {id ? <ItemBadge id={id} size={30} disableTooltip /> : null}
                      {canAeOrder && id ? (
                        <span
                          className="ghost-tag"
                          style={{ background: 'rgba(56,189,248,0.88)', color: '#082f49', fontWeight: 700, cursor: 'pointer' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            openAe2CraftReq(id, 1);
                          }}
                          title="点击直接调用 AE 自动合成此原料"
                        >
                          ⚡AE
                        </span>
                      ) : isGhost ? (
                        <span className="ghost-tag">虚影</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
              <div className="craft-arrow">⇒</div>
              <div className="craft-output-col">
                <div className={`craft-output-slot sm ${canCraft ? 'ready' : ''}`}>
                  {craftPreview?.output ? (
                    <>
                      <ItemBadge id={craftPreview.output.item} size={34} />
                      <span className="slot-count">{craftPreview.output.count}</span>
                    </>
                  ) : hasGhost ? (
                    <span className="muted" style={{ fontSize: 10 }}>
                      含虚影
                    </span>
                  ) : (
                    <span className="muted" style={{ fontSize: 10 }}>
                      待放入
                    </span>
                  )}
                </div>
                <div className="craft-btns">
                  <button
                    className="primary-btn sm"
                    disabled={!canCraft}
                    onClick={() => void craftRecipe({ grid: rawGrid, count: 1 })}
                  >
                    合成×1
                  </button>
                  <button
                    className="mini-btn"
                    disabled={!canCraft || (craftPreview?.maxCraftable ?? 0) < 2}
                    onClick={() => void craftRecipe({ grid: rawGrid, count: Math.min(16, craftPreview?.maxCraftable ?? 16) })}
                  >
                    ×{Math.min(16, Math.max(2, craftPreview?.maxCraftable ?? 16))}
                  </button>
                  {outputAeCraftable && craftPreview?.output && (
                    <button
                      className="mini-btn"
                      style={{ borderColor: '#38bdf8', color: '#7dd3fc' }}
                      onClick={() => openAe2CraftReq(craftPreview.output!.item, 1)}
                      title="直接调用 AE2 自动合成此产物"
                    >
                      ⚡AE合成
                    </button>
                  )}
                </div>
                {!canCraft && firstMissingAeCraftable ? (
                  <button
                    type="button"
                    className="mini-btn"
                    style={{ fontSize: 10, padding: '1px 6px', borderColor: 'rgba(56,189,248,0.55)', color: '#7dd3fc' }}
                    onClick={() => openAe2CraftReq(firstMissingAeCraftable.id, firstMissingAeCraftable.need)}
                    title={`AE2 可自动合成缺失原料 ${labelOf(firstMissingAeCraftable.id)}`}
                  >
                    ⚡AE补缺：{labelOf(firstMissingAeCraftable.id)}
                  </button>
                ) : hasGhost ? (
                  <div className="text-err" style={{ fontSize: 10.5 }}>
                    缺料（虚影不可直接合成）
                  </div>
                ) : craftPreview?.matched && craftPreview.missing && craftPreview.missing.length > 0 ? (
                  <div className="text-err" style={{ fontSize: 10.5 }}>
                    缺 {craftPreview.missing.length} 种原料
                  </div>
                ) : null}
              </div>
            </div>
          </div>
  );

  const inlineHotbar = mobileTouch && mobileLandscape && open;
  const layoutInfo = MOBILE_INV_LAYOUTS.find((l) => l.id === mobileInvLayout) ?? MOBILE_INV_LAYOUTS[0];
  const hotbarStrip = (
    <div className="dock-hotbar" onPointerDown={beginHotbarPull}>
      {player.hotbar.map((id, i) => {
        const count = id ? player.inventory[id] ?? 0 : 0;
        const slotStack = player.slots?.[i] ?? null;
        const hotPayload: DragItemPayload | null = id
          ? { source: 'hotbar', itemId: id, playerSlot: i }
          : null;
        const isDragSource = hotbarDragSlot === i;
        return (
          <button
            key={i}
            className={`hot-slot sm ${player.selectedHotbar === i ? 'selected' : ''}`}
            style={
              isDragSource
                ? { boxShadow: '0 0 0 2px rgba(255, 98, 108, 0.85)', borderColor: 'var(--danger)' }
                : undefined
            }
            onPointerDown={(e) => {
              if (mobileTouch) {
                if (e.pointerType === 'touch' || e.pointerType === 'pen') {
                  hotbarPressRef.current = { pointerId: e.pointerId, slot: i, startX: e.clientX, startY: e.clientY };
                }
                return;
              }
              if (hotPayload) beginItemPointerDrag(e, hotPayload);
            }}
            onPointerUp={(e) => {
              if (!mobileTouch) return;
              const press = hotbarPressRef.current;
              if (!press || press.pointerId !== e.pointerId || press.slot !== i) return;
              hotbarPressRef.current = null;
              if (suppressHotbarClickRef.current) return;
              if (Math.hypot(e.clientX - press.startX, e.clientY - press.startY) > 8) return;
              // Select directly on pointerup: some mobile browsers do not synthesize click
              // reliably inside a touch-action:none bar.
              ignoreNextHotbarClickRef.current = true;
              window.setTimeout(() => {
                ignoreNextHotbarClickRef.current = false;
              }, 650);
              void selectHotbar(i);
            }}
            onPointerCancel={() => {
              if (hotbarPressRef.current?.slot === i) hotbarPressRef.current = null;
            }}
            onClick={() => {
              if (ignoreNextHotbarClickRef.current) {
                ignoreNextHotbarClickRef.current = false;
                return;
              }
              if (suppressHotbarClickRef.current) {
                suppressHotbarClickRef.current = false;
                return;
              }
              void selectHotbar(i);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (mobileTouch || !id) return;
              hideItemTooltip();
              void clearHotbarSlot(i);
            }}
            onMouseEnter={(e) => {
              if (mobileTouch) return;
              if (id) showItemTooltip({ itemId: id, count, stack: slotStack, hint: `热栏 #${i + 1} · 按 ${i + 1} 切换 · 拖到背包清空 · 可拖至工作台/机器 · 右键清空`, x: e.clientX, y: e.clientY });
            }}
            onMouseMove={(e) => {
              if (!mobileTouch) moveItemTooltip(e.clientX, e.clientY);
            }}
            onMouseLeave={() => {
              if (!mobileTouch) hideItemTooltip();
            }}
          >
            <span className="hot-idx">{i + 1}</span>
            {id ? <ItemBadge id={id} stack={slotStack} size={28} disableTooltip /> : null}
            {count > 0 && !slotStack?.pattern ? <span className="slot-count">{formatCount(count)}</span> : null}
          </button>
        );
      })}
    </div>
  );

  return (
    <section
      className={`workbench-dock ${open ? 'expanded' : 'collapsed'}${mobileTouch ? ' mobile-touch-dock' : ''}`}
    >
      {!inlineHotbar && (
      <div className="dock-bar">
        {hotbarStrip}
        <div className="dock-bar-actions">
          <button
            className={`mini-btn ${droppedItems.length > 0 ? 'accent' : ''}`}
            onClick={() => void pickupAllDrops()}
            title={`一键拾取空岛上的全部 3D 掉落物 (快捷键 ${keybindings.pickupDrop.toUpperCase()})`}
          >
            拾取掉落物 ({droppedItems.length}) <kbd>{keybindings.pickupDrop.toUpperCase()}</kbd>
          </button>
          <button className="mini-btn" onClick={() => togglePanel('workbenchDock')}>
            {open ? '收起工作台与平铺背包 ▾' : '展开工作台与平铺背包 ▴'} <kbd>{keybindings.toggleWorkbench.toUpperCase()}</kbd>
          </button>
        </div>
      </div>
      )}

      {open && (
        <div className="dock-body">
          {!mobileTouch && workbenchPanel}

          <div
            data-drop-zone="inventory"
            className="dock-inventory"
            style={{
              position: 'relative',
              ...(hotbarClearReady
                ? {
                    outline: `2px dashed ${hotbarClearHover ? 'var(--danger)' : 'rgba(255, 98, 108, 0.7)'}`,
                    outlineOffset: 2,
                    borderRadius: 8,
                    background: hotbarClearHover ? 'rgba(255, 98, 108, 0.16)' : 'rgba(255, 98, 108, 0.06)',
                  }
                : {}),
            }}
          >
            <div className="dock-section-head">
              <span className="dock-section-title">
                {mobileTouch ? (
                  <>
                    背包
                    <span className="mobile-inv-meta"> {invEntries.length}种 · {usedSlots}/{totalSlots}</span>
                  </>
                ) : (
                  <>平铺背包 ({invEntries.length} 种 · {usedSlots}/{totalSlots} 格 · Lv.{player.xpLevel})</>
                )}
                {hasOpenMachine ? ' · 可拖拽/Shift+左键至上方机器' : ''}
                {hotbarDragSlot !== null ? (
                  <span style={{ color: 'var(--danger)', marginLeft: 6 }}>
                    · 拖到背包区域松手清空快捷栏 #{hotbarDragSlot + 1}
                  </span>
                ) : null}
              </span>
              {mobileTouch && (
                <button
                  type="button"
                  className="mini-btn mobile-inv-layout-toggle"
                  onClick={cycleMobileInvLayout}
                  data-layout={mobileInvLayout}
                  aria-label={`背包布局：${layoutInfo.label}，点击切换`}
                  title={`切换背包布局（当前：${layoutInfo.hint}）`}
                >
                  {layoutInfo.label}
                </button>
              )}
              {mobileTouch && (
                <button
                  type="button"
                  className={`mini-btn mobile-workbench-toggle ${mobileCraftOpen ? 'active' : ''}`}
                  onClick={() => setMobileCraftOpen((v) => !v)}
                  aria-expanded={mobileCraftOpen}
                  title="展开/收起工作台浮窗"
                >
                  工作台
                </button>
              )}
              <input
                className="text-input sm"
                style={{ width: 190 }}
                placeholder="过滤背包物品..."
                value={invQuery}
                onChange={(e) => setInvQuery(e.target.value)}
              />
              {inlineHotbar && hotbarStrip}
            </div>
            <div className="flat-inv-scroll-shell">
            <div
              ref={invGridRef}
              data-inv-layout={mobileTouch ? mobileInvLayout : 'flat'}
              className={`flat-inv-grid inv-layout-${mobileTouch ? mobileInvLayout : 'flat'} ${hotbarDragSlot === null && (dragOverInv || (hasOpenMachine && hoveredZone === 'inventory')) ? 'drag-over' : ''}`}
              onDragOver={(e) => {
                if (!hasOpenMachine) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'move';
                if (!dragOverInv) setDragOverInv(true);
              }}
              onDragLeave={() => setDragOverInv(false)}
              onDrop={handleDropOnInventory}
            >
              {invEntries.length === 0 ? (
                <div className="empty-hint">背包为空（挖掘方块后点击 3D 掉落物或按 {keybindings.pickupDrop.toUpperCase()} 拾取）</div>
              ) : (
                invEntries.map((entry) => {
                  const { key, id, count, playerSlot: matchedIdx, stack: matchedStack, label: displayName } = entry;
                  const invPayload: DragItemPayload = {
                    source: 'inventory',
                    itemId: id,
                    ...(matchedIdx >= 0 ? { playerSlot: matchedIdx } : {}),
                  };
                  const isAeVirtual = Boolean(matchedStack?.ae);
                  const hint = isAeVirtual
                    ? 'ME 网络库存 · 左键：从 ME 取出并装备到快捷栏（按需消耗）· 右键：查配方'
                    : ae2Window.open
                      ? '左键：装备到快捷栏 · Shift+左键 / 拖拽：存入 ME 网络 · 右键：查配方'
                      : hasOpenMachine
                        ? `左键：装备到快捷栏 · Shift+左键 / 拖拽：放入机器${hasFilterPanel ? '或过滤器槽位' : ''} · 右键：查配方`
                        : hasFilterPanel
                          ? '左键：装备到快捷栏 · 拖拽：放入过滤器槽位或工作台 · 右键：查配方'
                          : '左键：装备到快捷栏 · 拖拽：工作台 · 右键：查配方';
                  return (
                    <button
                      key={key}
                      className={`flat-inv-card ${matchedStack?.ae ? 'is-ae-virtual' : ''} ${matchedStack?.pattern ? (matchedStack.pattern.isCrafting ? 'is-pat-craft' : 'is-pat-proc') : ''}`}
                      data-ae-virtual={matchedStack?.ae ? 'true' : undefined}
                      onPointerDown={(e) => {
                        if (e.pointerType === 'touch' || e.pointerType === 'pen') {
                          setHoveredInvItem(id);
                          showItemTooltip({
                            itemId: id,
                            count,
                            stack: matchedStack,
                            hint: hasOpenMachine ? '按住拖动到机器槽位 · 轻点装备到快捷栏' : '按住拖动整理物品 · 轻点装备到快捷栏',
                            x: 0,
                            y: 0,
                            anchor: 'top',
                          });
                        }
                        beginItemPointerDrag(e, invPayload);
                      }}
                      onPointerUp={() => {
                        if (!mobileTouch) return;
                        if (useGameStore.getState().hoveredInvItem === id) setHoveredInvItem(null);
                        hideItemTooltip();
                      }}
                      onPointerCancel={() => {
                        if (!mobileTouch) return;
                        if (useGameStore.getState().hoveredInvItem === id) setHoveredInvItem(null);
                        hideItemTooltip();
                      }}
                      onClick={(e) => {
                        if (e.shiftKey) {
                          if (isAeVirtual) {
                            if (hasOpenMachine) {
                              void (async () => {
                                await equipInventoryItem(id);
                                await transferMachine({ direction: 'to_machine', itemId: id, amount: Math.min(64, count) });
                              })();
                            }
                            return;
                          }
                          if (ae2Window.open) {
                            void aeStore(id, Math.min(64, count));
                            return;
                          }
                          if (hasOpenMachine) {
                            void transferMachine({
                              direction: 'to_machine',
                              itemId: id,
                              amount: Math.min(64, count),
                              ...(matchedIdx >= 0 ? { playerSlot: matchedIdx } : {}),
                            });
                            return;
                          }
                        }
                        void equipInventoryItem(id);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        // Touch long-press is reserved for dragging items to machines, never recipe lookup.
                        if (mobileTouch) return;
                        openJeiRecipe(matchedStack?.pattern?.primaryOutput || id, 'recipes');
                      }}
                      onMouseEnter={(e) => {
                        if (mobileTouch) return;
                        setHoveredInvItem(id);
                        showItemTooltip({ itemId: id, count, stack: matchedStack, hint: `${hint} · 悬停按 1–9 移至热栏 · 拖至世界丢弃`, x: e.clientX, y: e.clientY });
                      }}
                      onMouseMove={(e) => {
                        if (!mobileTouch) moveItemTooltip(e.clientX, e.clientY);
                      }}
                      onMouseLeave={() => {
                        if (mobileTouch) return;
                        if (useGameStore.getState().hoveredInvItem === id) setHoveredInvItem(null);
                        hideItemTooltip();
                      }}
                    >
                      <ItemBadge id={id} stack={matchedStack} size={28} disableTooltip />
                      {isAeVirtual && <span className="ae-inv-badge" title="来自已连接的 ME 网络">ME</span>}
                      <div className="flat-inv-meta">
                        <div className="flat-inv-name">{displayName}</div>
                        <div className="flat-inv-cnt">
                          {matchedStack?.pattern
                            ? (matchedStack.pattern.isCrafting ? '合成样板' : '处理样板')
                            : `×${formatCount(count)}`}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
            <InventoryScrollbar targetRef={invGridRef} />
            </div>
            {hotbarDragSlot !== null && hotbarClearReady ? (
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: '50%',
                  top: '50%',
                  transform: 'translate(-50%, -50%)',
                  pointerEvents: 'none',
                  zIndex: 6,
                  padding: '7px 14px',
                  borderRadius: 9,
                  border: `1px solid ${hotbarClearHover ? 'var(--danger)' : 'rgba(255, 98, 108, 0.65)'}`,
                  background: 'rgba(28, 12, 16, 0.9)',
                  color: '#ffd7da',
                  fontSize: 12,
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                  boxShadow: '0 6px 20px rgba(0, 0, 0, 0.45)',
                }}
              >
                {hotbarClearHover
                  ? `松开以清空快捷栏槽位 #${hotbarDragSlot + 1}`
                  : `拖到背包区域清空快捷栏槽位 #${hotbarDragSlot + 1}`}
              </div>
            ) : null}
          </div>
        </div>
      )}
      {mobileTouch && open && mobileCraftOpen && (
        <div className="mobile-craft-popover">{workbenchPanel}</div>
      )}
    </section>
  );
}
