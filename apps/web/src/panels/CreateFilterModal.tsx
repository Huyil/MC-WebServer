import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useGameStore } from '../store/gameStore';
import { ItemBadge, formatCount } from '../components/ItemBadge';
import { showItemTooltip, moveItemTooltip, hideItemTooltip } from '../components/ItemTooltip';
import { getLocalizedName, getLocalizedNameFromMap } from '../lib/i18n';
import {
  heldItemIdOf,
  isListFilterId,
  type CreateFilterModalState,
  type CreateFilterSlot,
} from '../lib/createFilter';
import {
  getItemDragSnapshot,
  registerDropZone,
  useItemDragState,
  type DragItemPayload,
} from '../lib/itemDrag';

const SIDE_LABELS: Record<string, string> = {
  north: '北',
  south: '南',
  east: '东',
  west: '西',
  up: '上',
  down: '下',
};

const GRID_STYLE: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(9, minmax(0, 1fr))',
  gap: 6,
};

function filterDropZoneId(panelId: string, slotIndex: number): string {
  return `create-filter:${panelId}:${slotIndex}`;
}

function slotLabel(slot: CreateFilterSlot): string {
  if (slot.side) return `${SIDE_LABELS[slot.side] ?? slot.side}侧`;
  return `#${slot.index + 1}`;
}

function amountText(slot: CreateFilterSlot): string {
  const amount = slot.amount ?? 0;
  if (amount <= 0) return '任意';
  return `${slot.upTo === false ? '=' : '≤'}${amount}`;
}

function FilterSlotButton({
  slot,
  selected,
  disabled,
  fill,
  showAmount,
  compact,
  dropZoneId,
  dragOver,
  onClick,
}: {
  slot: CreateFilterSlot;
  selected: boolean;
  disabled: boolean;
  fill?: boolean;
  showAmount?: boolean;
  compact?: boolean;
  dropZoneId?: string;
  dragOver?: boolean;
  onClick: (slot: CreateFilterSlot) => void;
}) {
  const filled = !!slot.itemId;
  const label = slotLabel(slot);
  const style: CSSProperties = {
    position: 'relative',
    ...(fill ? { width: '100%' } : { width: compact ? 46 : 54, height: compact ? 46 : 54, aspectRatio: 'auto' }),
    borderColor: selected ? 'var(--accent)' : undefined,
    boxShadow: selected ? '0 0 0 2px color-mix(in srgb, var(--accent) 38%, transparent)' : undefined,
    opacity: disabled ? 0.6 : 1,
  };
  const hoverHandlers = filled
    ? {
        onMouseEnter: (e: React.MouseEvent) =>
          showItemTooltip({
            itemId: slot.itemId!,
            count: slot.count,
            hint: `${label} · ${slot.side ? '侧面过滤槽' : '过滤槽位'} · 可从背包拖入物品 · 点击清空并选中`,
            x: e.clientX,
            y: e.clientY,
          }),
        onMouseMove: (e: React.MouseEvent) => moveItemTooltip(e.clientX, e.clientY),
        onMouseLeave: () => hideItemTooltip(),
      }
    : {};
  return (
    <button
      type="button"
      className={`inv-slot ${dragOver ? 'drag-over' : ''}`}
      data-drop-zone={dropZoneId}
      style={style}
      disabled={disabled}
      title={filled ? `${label} · ${slot.name ?? slot.itemId}` : `${label} · 空过滤槽（拖入背包物品或点击选中）`}
      onClick={() => onClick(slot)}
      {...hoverHandlers}
    >
      {filled ? (
        <ItemBadge id={slot.itemId!} size={compact ? 26 : 32} disableTooltip />
      ) : (
        <span style={{ fontSize: 11, color: 'var(--muted)', pointerEvents: 'none' }}>空</span>
      )}
      <span
        style={{
          position: 'absolute',
          left: 4,
          top: 2,
          fontSize: 9,
          lineHeight: 1.1,
          color: 'var(--muted)',
          pointerEvents: 'none',
        }}
      >
        {slot.side ? (SIDE_LABELS[slot.side] ?? slot.side) : slot.index + 1}
      </span>
      {filled && ((showAmount && slot.countVisible) || slot.count > 1) ? (
        <span
          style={{
            position: 'absolute',
            right: 3,
            bottom: 2,
            fontSize: compact ? 9 : 10,
            fontWeight: 700,
            color: '#e2e8f0',
            textShadow: '0 1px 2px #000',
            pointerEvents: 'none',
          }}
        >
          {showAmount && slot.countVisible ? amountText(slot) : formatCount(slot.count)}
        </span>
      ) : null}
    </button>
  );
}

function AmountControl({
  slot,
  disabled,
  onApply,
}: {
  slot: CreateFilterSlot;
  disabled: boolean;
  onApply: (amount: number, upTo: boolean) => Promise<boolean>;
}) {
  const max = Math.max(1, slot.maxAmount ?? 64);
  const amount = slot.amount ?? 0;
  const upTo = slot.upTo ?? true;
  const [draft, setDraft] = useState(String(amount));

  useEffect(() => {
    setDraft(String(amount));
  }, [amount, slot.index, slot.itemId, max]);

  const apply = (raw: number, mode: boolean) => {
    const clamped = Math.max(0, Math.min(max, Math.floor(Number.isFinite(raw) ? raw : 0)));
    setDraft(String(clamped));
    void onApply(clamped, mode);
  };

  const commitDraft = () => {
    const parsed = Number.parseInt(draft, 10);
    if (!Number.isFinite(parsed)) {
      setDraft(String(amount));
      return;
    }
    const clamped = Math.max(0, Math.min(max, parsed));
    if (clamped === amount) {
      setDraft(String(clamped));
      return;
    }
    apply(clamped, clamped === 0 ? true : upTo);
  };

  const quick = Array.from(new Set([1, Math.min(16, max), max])).filter((n) => n > 0);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <span className="panel-sub" style={{ fontSize: 11.5 }}>提取数量</span>
        <button
          type="button"
          className={`mini-btn ${amount === 0 ? 'accent' : ''}`}
          disabled={disabled}
          onClick={() => apply(0, true)}
        >
          任意 *
        </button>
        {quick.map((n) => (
          <button
            key={n}
            type="button"
            className={`mini-btn ${amount === n && amount > 0 ? 'accent' : ''}`}
            disabled={disabled}
            onClick={() => apply(n, amount > 0 ? upTo : true)}
          >
            {n}
          </button>
        ))}
        <input
          className="text-input sm"
          type="number"
          min={0}
          max={max}
          value={draft}
          disabled={disabled}
          style={{ width: 66 }}
          aria-label="过滤数量"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitDraft}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              (e.target as HTMLInputElement).blur();
            }
          }}
        />
        <span className="panel-sub" style={{ fontSize: 11 }}>/ {max}</span>
      </div>
      {amount > 0 ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          <span className="panel-sub" style={{ fontSize: 11.5 }}>模式</span>
          <button
            type="button"
            className={`mini-btn ${upTo ? 'accent' : ''}`}
            disabled={disabled}
            onClick={() => apply(amount, true)}
          >
            ≤ 至多
          </button>
          <button
            type="button"
            className={`mini-btn ${!upTo ? 'accent' : ''}`}
            disabled={disabled}
            onClick={() => apply(amount, false)}
          >
            = 恰好
          </button>
          <span className="panel-sub" style={{ fontSize: 11 }}>
            {upTo ? `每次最多提取 ${amount} 个` : `仅当可提取 ${amount} 个时才工作`}
          </span>
        </div>
      ) : (
        <span className="panel-sub" style={{ fontSize: 11 }}>任意数量（不限制提取数量）</span>
      )}
    </div>
  );
}

export function CreateFilterPanel({
  state,
  machineId,
  compact = false,
}: {
  state: CreateFilterModalState;
  /** Set when embedded beside a machine/container window; omit for the standalone modal. */
  machineId?: string;
  compact?: boolean;
}) {
  const player = useGameStore((s) => s.player);
  const itemMap = useGameStore((s) => s.itemMap);
  const setSlot = useGameStore((s) => s.createFilterSetSlot);
  const setItem = useGameStore((s) => s.createFilterItemSet);
  const refresh = useGameStore((s) => s.createFilterRefresh);
  const openHeld = useGameStore((s) => s.createFilterOpenHeld);
  const close = useGameStore((s) => s.createFilterClose);
  const { activePayload, hoveredZone } = useItemDragState();

  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dropHandlerRef = useRef<(payload: DragItemPayload, slotIndex: number) => void>(() => {});

  const modalKey = `${state.kind}:${state.x},${state.y},${state.z}:${state.itemId ?? ''}:${machineId ?? ''}`;
  useEffect(() => {
    setSelected(0);
    setError(null);
    setBusy(false);
  }, [modalKey]);

  useEffect(() => {
    if (machineId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (getItemDragSnapshot().activePayload) {
        // itemDrag's Escape handler cancels the pointer drag and stops propagation; keep this window open.
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [machineId, close]);

  const slots = state.slots ?? [];
  const safeSelected = slots.length > 0 ? Math.min(Math.max(selected, 0), slots.length - 1) : 0;
  const selectedSlot = slots[safeSelected] ?? null;

  const isBlock = state.kind === 'block';
  const heldId = heldItemIdOf(player);
  const heldListFilter = isListFilterId(heldId);
  const panelId = machineId ?? `standalone:${state.kind}:${state.x},${state.y},${state.z}:${state.itemId ?? ''}`;
  const slotKey = slots.map((s) => s.index).join(',');
  const dragSourceOk = Boolean(
    activePayload?.itemId &&
      (activePayload.source === 'inventory' || activePayload.source === 'hotbar' || activePayload.source === 'jei'),
  );
  const dragOverSlotIndex =
    dragSourceOk && hoveredZone
      ? slots.find((s) => filterDropZoneId(panelId, s.index) === hoveredZone)?.index ?? null
      : null;

  const run = async (fn: () => Promise<boolean>, fallbackError: string): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      const ok = await fn();
      if (!ok) setError(fallbackError);
      return ok;
    } finally {
      setBusy(false);
    }
  };

  dropHandlerRef.current = (payload, slotIndex) => {
    if (busy || !payload?.itemId) return;
    const source = payload.source;
    if (source !== 'inventory' && source !== 'hotbar' && source !== 'jei') return;
    if (source === 'jei') {
      const have = useGameStore.getState().player?.inventory[payload.itemId] ?? 0;
      if (have <= 0) {
        useGameStore.getState().pushToast('info', '背包中没有该物品，无法从 JEI 直接拖入过滤槽');
        return;
      }
    }
    setSelected(slotIndex);
    void run(
      () =>
        setSlot(
          slotIndex,
          {
            itemId: payload.itemId,
            ...(source !== 'jei' && payload.playerSlot !== undefined ? { playerSlot: payload.playerSlot } : {}),
          },
          machineId,
        ),
      '放入过滤器槽位失败',
    );
  };

  useEffect(() => {
    const unsubs: Array<() => void> = [];
    for (const s of slots) {
      const idx = s.index;
      unsubs.push(registerDropZone(filterDropZoneId(panelId, idx), (payload) => dropHandlerRef.current(payload, idx)));
    }
    return () => {
      for (const fn of unsubs) fn();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelId, slotKey]);

  const handleSlotClick = (slot: CreateFilterSlot) => {
    setSelected(slot.index);
    if (!slot.itemId || busy) return;
    void run(
      () => (isBlock ? setSlot(slot.index, { clear: true }, machineId) : setItem({ slot: slot.index, clear: true })),
      '清空过滤器槽位失败',
    );
  };

  const handleAmount = async (amount: number, upTo: boolean): Promise<boolean> => {
    if (!selectedSlot) return false;
    return run(() => setSlot(selectedSlot.index, { amount, upTo }, machineId), '设置过滤数量失败');
  };

  const handleItemConfig = (patch: { blacklist?: boolean; respectNbt?: boolean }) => {
    void run(() => setItem(patch), '保存列表过滤器选项失败');
  };

  const handleRefresh = () => {
    void run(async () => {
      await refresh(machineId);
      return true;
    }, '刷新过滤器失败');
  };

  const handleOpenHeld = () => {
    void run(async () => {
      const ok = await openHeld();
      if (!ok) setError('未能打开主手列表过滤器');
      return ok;
    }, '未能打开主手列表过滤器');
  };

  return (
    <div
      style={
        compact
          ? {
              border: '1px solid var(--border)',
              borderRadius: 10,
              padding: '9px 10px',
              background: 'rgba(13, 20, 36, 0.55)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              minWidth: 0,
            }
          : { display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <span className="section-label">{isBlock ? '过滤器槽位' : '过滤列表槽位'}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="panel-sub" style={{ fontSize: compact ? 10.5 : 11 }}>
              {compact ? '从背包拖入 · 点击清空' : '从背包/快捷栏拖入物品 · 点击已填充槽位可清空'}
            </span>
            <button type="button" className="mini-btn" disabled={busy} onClick={handleRefresh}>
              刷新
            </button>
          </div>
        </div>

        {slots.length === 0 ? (
          <div className="empty-hint">没有可编辑的过滤槽位</div>
        ) : isBlock ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: compact ? 6 : 8 }}>
            {slots.map((slot) => (
              <FilterSlotButton
                key={slot.index}
                slot={slot}
                selected={slot.index === safeSelected}
                disabled={busy}
                showAmount
                compact={compact}
                dropZoneId={filterDropZoneId(panelId, slot.index)}
                dragOver={dragOverSlotIndex === slot.index}
                onClick={handleSlotClick}
              />
            ))}
          </div>
        ) : (
          <div style={GRID_STYLE}>
            {slots.map((slot) => (
              <FilterSlotButton
                key={slot.index}
                slot={slot}
                selected={slot.index === safeSelected}
                disabled={busy}
                fill
                dropZoneId={filterDropZoneId(panelId, slot.index)}
                dragOver={dragOverSlotIndex === slot.index}
                onClick={handleSlotClick}
              />
            ))}
          </div>
        )}

        {isBlock && selectedSlot ? (
          <div
            style={{
              border: '1px solid var(--border)',
              borderRadius: 9,
              padding: compact ? '7px 8px' : '9px 10px',
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
              background: 'rgba(13, 20, 36, 0.55)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 7, fontSize: compact ? 11.5 : 12 }}>
              <span className="panel-sub">当前槽位：{slotLabel(selectedSlot)}</span>
              {selectedSlot.itemId ? (
                <>
                  <ItemBadge id={selectedSlot.itemId} size={18} disableTooltip />
                  <b>{getLocalizedName(selectedSlot.itemId, { def: itemMap.get(selectedSlot.itemId), fallback: selectedSlot.name })}</b>
                  {selectedSlot.isFilterItem ? (
                    <span className="panel-sub" style={{ fontSize: 10.5 }}>过滤物品</span>
                  ) : null}
                  {selectedSlot.fluid ? <span className="panel-sub" style={{ fontSize: 10.5 }}>流体过滤</span> : null}
                  {selectedSlot.recipe ? <span className="panel-sub" style={{ fontSize: 10.5 }}>配方过滤</span> : null}
                  {selectedSlot.active === false ? (
                    <span className="panel-sub" style={{ fontSize: 10.5 }}>当前未激活</span>
                  ) : null}
                </>
              ) : (
                <span className="panel-sub">空 — 将下方背包/快捷栏中的物品拖到此槽位</span>
              )}
            </div>
            {selectedSlot.itemId && selectedSlot.countVisible ? (
              <AmountControl
                key={`${safeSelected}:${selectedSlot.itemId}:${selectedSlot.maxAmount ?? 64}`}
                slot={selectedSlot}
                disabled={busy}
                onApply={handleAmount}
              />
            ) : null}
            {selectedSlot.itemId && selectedSlot.isFilterItem ? (
              <div className="panel-sub" style={{ fontSize: compact ? 10.5 : 11.5, lineHeight: 1.5 }}>
                该槽位装的是 Create 过滤器物品：点击槽位清空后它会回到背包；拿在主手右键任意没有过滤器 GUI 的方块，即可编辑它的内部过滤列表。
              </div>
            ) : null}
          </div>
        ) : null}

        {!isBlock ? (
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 7,
              border: '1px solid var(--border)',
              borderRadius: 9,
              padding: '8px 10px',
              background: 'rgba(13, 20, 36, 0.55)',
            }}
          >
            <span className="panel-sub" style={{ fontSize: 11.5 }}>匹配模式</span>
            <button
              type="button"
              className={`mini-btn ${!state.blacklist ? 'accent' : ''}`}
              disabled={busy}
              onClick={() => handleItemConfig({ blacklist: false })}
            >
              白名单（仅允许列表内）
            </button>
            <button
              type="button"
              className={`mini-btn ${state.blacklist ? 'accent' : ''}`}
              disabled={busy}
              onClick={() => handleItemConfig({ blacklist: true })}
            >
              黑名单（忽略列表内）
            </button>
            <span style={{ width: 1, height: 18, background: 'var(--border)' }} />
            <button
              type="button"
              className={`mini-btn ${state.respectNbt ? 'accent' : ''}`}
              disabled={busy}
              onClick={() => handleItemConfig({ respectNbt: !state.respectNbt })}
            >
              匹配 NBT 数据：{state.respectNbt ? '开' : '关'}
            </button>
          </div>
        ) : null}

        {isBlock && heldListFilter ? (
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <span className="panel-sub" style={{ fontSize: 11.5 }}>主手正持有 Create 列表过滤器：</span>
            <button type="button" className="mini-btn accent" disabled={busy} onClick={handleOpenHeld}>
              编辑手中的列表过滤器
            </button>
          </div>
        ) : null}

        {error ? (
          <div className="text-err" style={{ fontSize: 12 }}>
            {error}
          </div>
        ) : null}
        {busy ? (
          <div className="panel-sub" style={{ fontSize: 11 }}>
            正在同步过滤器…
          </div>
        ) : null}
      </div>

      <div className="panel-sub" style={{ fontSize: compact ? 10.5 : 11, lineHeight: 1.55 }}>
        {compact
          ? '从下方背包或快捷栏拖动物品到过滤槽即可设置；普通物品为幽灵过滤不消耗，列表过滤器消耗 1 个并退回旧的。'
          : isBlock
            ? '提示：从下方背包或快捷栏拖动物品到过滤槽即可设置过滤。普通物品是“幽灵物品”，不会从背包扣除；只有把 Create 过滤器物品（列表过滤器 / 属性过滤器等）装进过滤槽时才会消耗 1 个，替换或清空时会退回背包。'
            : '提示：从下方背包或快捷栏拖动物品到过滤列表槽位即可添加幽灵物品（不消耗）；可嵌套其他过滤器。白名单模式下只匹配列表内物品，黑名单模式下匹配列表外的一切。'}
      </div>
    </div>
  );
}

function CreateFilterFloatingWindow({ modal }: { modal: CreateFilterModalState }) {
  const itemMap = useGameStore((s) => s.itemMap);
  const close = useGameStore((s) => s.createFilterClose);
  const uiScale = useGameStore((s) => s.uiScale);
  const dockOpen = useGameStore((s) => s.ui.workbenchDock);
  const [pos, setPos] = useState(() => {
    const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
    const dockHeight = (dockOpen ? 238 : 46) * uiScale;
    return { x: 24, y: Math.max(64, Math.round(vh - dockHeight - 420)) };
  });
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 800,
    topbarBottom: 48,
  }));
  const [box, setBox] = useState({ w: 440, h: 320 });
  const elRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number; curX: number; curY: number } | null>(null);

  useEffect(() => {
    const sync = () => {
      const topbarBottom = Math.ceil(document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 48);
      setViewport({ w: window.innerWidth, h: window.innerHeight, topbarBottom });
    };
    sync();
    window.addEventListener('resize', sync);
    window.addEventListener('orientationchange', sync);
    window.visualViewport?.addEventListener('resize', sync);
    return () => {
      window.removeEventListener('resize', sync);
      window.removeEventListener('orientationchange', sync);
      window.visualViewport?.removeEventListener('resize', sync);
    };
  }, []);

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const measure = () => setBox({ w: el.offsetWidth || 440, h: el.offsetHeight || 320 });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const margin = 8;
  const baseW = 440;
  const topMin = Math.max(42, Math.min(viewport.h - 100, viewport.topbarBottom + 4));
  const maxVisualW = Math.max(120, viewport.w - margin * 2);
  const maxVisualH = Math.max(120, viewport.h - topMin - margin);
  const fitScale = Math.min(1, maxVisualW / baseW);
  const visualW = (box.w || baseW) * fitScale;
  const visualH = Math.min(box.h * fitScale, maxVisualH);
  const maxLeft = Math.max(margin, viewport.w - margin - visualW);
  const maxTop = Math.max(topMin, viewport.h - margin - visualH);
  const left = Math.max(margin, Math.min(maxLeft, pos.x));
  const top = Math.max(topMin, Math.min(maxTop, pos.y));
  const boundsRef = useRef({ margin, topMin, maxLeft, maxTop, fitScale });
  boundsRef.current = { margin, topMin, maxLeft, maxTop, fitScale };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const b = boundsRef.current;
      const nx = Math.max(b.margin, Math.min(b.maxLeft, d.origX + (e.clientX - d.startX)));
      const ny = Math.max(b.topMin, Math.min(b.maxTop, d.origY + (e.clientY - d.startY)));
      d.curX = nx;
      d.curY = ny;
      const el = elRef.current;
      if (el) {
        const dx = nx - d.origX;
        const dy = ny - d.origY;
        el.style.transform =
          b.fitScale < 0.999
            ? `translate3d(${dx}px, ${dy}px, 0) scale(${b.fitScale})`
            : `translate3d(${dx}px, ${dy}px, 0)`;
      }
    };
    const onUp = () => {
      const d = dragRef.current;
      if (!d) return;
      dragRef.current = null;
      const el = elRef.current;
      const b = boundsRef.current;
      if (el) {
        el.classList.remove('dragging');
        el.style.transform = b.fitScale < 0.999 ? `scale(${b.fitScale})` : '';
      }
      if (d.curX !== d.origX || d.curY !== d.origY) {
        setPos({ x: d.curX, y: d.curY });
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, []);

  const isBlock = modal.kind === 'block';
  const title = isBlock
    ? getLocalizedNameFromMap(modal.blockId ?? '', itemMap, modal.title ?? modal.blockId ?? '过滤器')
    : getLocalizedNameFromMap(modal.itemId ?? 'create:filter', itemMap, modal.title ?? '列表过滤器');

  return (
    <div
      ref={elRef}
      className="float-win"
      style={{
        left,
        top,
        width: baseW,
        maxHeight: Math.max(140, maxVisualH / fitScale),
        zIndex: 500,
        zoom: 1,
        ...(fitScale < 0.999 ? { transform: `scale(${fitScale})`, transformOrigin: 'top left' } : {}),
      }}
    >
      <div
        className="float-win-header"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button,input,select,textarea')) return;
          e.preventDefault();
          dragRef.current = { startX: e.clientX, startY: e.clientY, origX: left, origY: top, curX: left, curY: top };
          elRef.current?.classList.add('dragging');
        }}
      >
        <div className="float-win-title-wrap">
          <div className="float-win-title">
            {isBlock && modal.blockId ? (
              <ItemBadge id={modal.blockId} size={22} disableTooltip />
            ) : (
              <ItemBadge id="create:filter" size={22} disableTooltip />
            )}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</span>
            <span className="panel-sub" style={{ fontWeight: 500, fontSize: 12 }}>
              {isBlock ? '过滤器槽位' : '列表过滤器'}
            </span>
          </div>
          <div className="float-win-sub">
            {isBlock
              ? `(${modal.x}, ${modal.y}, ${modal.z}) · ${modal.blockId ?? ''} · 拖动标题栏移动 · Esc 关闭`
              : '主手 Create 列表过滤器 · 拖动标题栏移动 · Esc 关闭'}
          </div>
        </div>
      </div>
      <div className="float-win-body">
        <CreateFilterPanel state={modal} />
      </div>
      <div className="float-win-corner-dock" onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" className="icon-btn float-win-close" title="关闭 (Esc)" aria-label="关闭窗口" onClick={() => close()}>
          ×
        </button>
      </div>
    </div>
  );
}

export function CreateFilterModal() {
  const modal = useGameStore((s) => s.createFilterModal);
  if (!modal) return null;
  return <CreateFilterFloatingWindow key={`${modal.kind}:${modal.x},${modal.y},${modal.z}:${modal.itemId ?? ''}`} modal={modal} />;
}
