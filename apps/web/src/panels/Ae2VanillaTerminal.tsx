import { useEffect, useMemo, useRef, useState } from 'react';
import { useGameStore } from '../store/gameStore';
import { getLocalizedNameFromMap } from '../lib/i18n';
import {
  beginItemPointerDrag,
  registerDropZone,
  useItemDragState,
  type DragItemPayload,
} from '../lib/itemDrag';
import { VanillaGui, type VanillaGuiSlot } from '../components/VanillaGui';
import { VanillaWindow } from '../components/VanillaWindow';
import { showItemTooltip, moveItemTooltip, hideItemTooltip } from '../components/ItemTooltip';
import { formatCount } from '../components/ItemBadge';
import { buildAe2TerminalLayout } from '../lib/guiLayouts';

const ROWS = 6;
const COLS = 9;
const PAGE_SIZE = ROWS * COLS;

export function Ae2VanillaTerminal() {
  const ae2 = useGameStore((s) => s.ae2);
  const ae2Window = useGameStore((s) => s.ae2Window);
  const ae2DirectTerminal = useGameStore((s) => s.ae2DirectTerminal);
  const itemMap = useGameStore((s) => s.itemMap);
  const togglePanel = useGameStore((s) => s.togglePanel);
  const aeExtract = useGameStore((s) => s.aeExtract);
  const aeStore = useGameStore((s) => s.aeStore);
  const openAe2CraftReq = useGameStore((s) => s.openAe2CraftReq);
  const defaultScale = useGameStore((s) => s.vanillaGuiScale);
  const ownScale = useGameStore((s) => s.vanillaWindowScales['ae2']);
  const scale = ownScale ?? defaultScale;

  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const { hoveredZone } = useItemDragState();

  const layout = useMemo(() => buildAe2TerminalLayout(ROWS), []);

  const filtered = useMemo(() => {
    const list = ae2?.items ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((it) => {
      const def = itemMap.get(it.id);
      const zh = getLocalizedNameFromMap(it.id, itemMap, def?.name).toLowerCase();
      return (
        it.id.toLowerCase().includes(q) ||
        (def?.name && def.name.toLowerCase().includes(q)) ||
        zh.includes(q)
      );
    });
  }, [ae2, query, itemMap]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageItems = filtered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);

  const storeDropRef = useRef<(payload: DragItemPayload) => void>(() => {});
  storeDropRef.current = (payload) => {
    if (!payload.itemId) return;
    if (payload.source === 'inventory' || payload.source === 'hotbar' || payload.source === 'jei') {
      void aeStore(payload.itemId, 64);
    }
  };

  useEffect(() => {
    if (!ae2Window.open) return;
    const unsubs: Array<() => void> = [
      registerDropZone('ae2-vanilla-store', (payload) => storeDropRef.current(payload)),
    ];
    for (let i = 0; i < PAGE_SIZE; i++) {
      unsubs.push(registerDropZone(`ae2-vanilla-slot:${i}`, (payload) => storeDropRef.current(payload)));
    }
    return () => {
      for (const fn of unsubs) fn();
    };
  }, [ae2Window.open]);

  if (!ae2Window.open || !ae2) return null;

  const gridSlots: VanillaGuiSlot[] = [];
  for (let i = 0; i < PAGE_SIZE; i++) {
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    const it = pageItems[i];
    const zoneId = `ae2-vanilla-slot:${i}`;
    gridSlots.push({
      x: layout.gridOrigin.x + col * 18,
      y: layout.gridOrigin.y + row * 18,
      item: it ? { id: it.id, count: Math.max(0, it.amount) } : null,
      zoneId,
      highlight: hoveredZone === zoneId,
      showCount: Boolean(it && it.amount > 1),
      onPointerDown: (e) => {
        if (it && (it.kind ?? 'item') === 'item') {
          beginItemPointerDrag(e, { source: 'ae2', itemId: it.id });
        }
      },
      onClick: () => {
        if (!it) return;
        if ((it.kind ?? 'item') === 'item' && it.amount > 0) {
          void aeExtract(it.id, Math.min(64, it.amount));
        } else if (it.craftable) {
          openAe2CraftReq(it.id, 4);
        }
      },
      onContextMenu: (e) => {
        e.preventDefault();
        if (it?.craftable) openAe2CraftReq(it.id, 4);
      },
      onMouseEnter: (e) => {
        if (!it) return;
        const kind = it.kind ?? 'item';
        showItemTooltip({
          itemId: it.id,
          count: it.amount,
          hint:
            kind !== 'item'
              ? `${kind === 'fluid' ? '流体' : '化学品'} · 存储量 ${formatCount(it.amount)} mB`
              : it.craftable
                ? '左键取出×64 · 右键打开合成请求'
                : '左键取出最多 64 个',
          x: e.clientX,
          y: e.clientY,
        });
      },
      onMouseMove: (e) => moveItemTooltip(e.clientX, e.clientY),
      onMouseLeave: hideItemTooltip,
    });
  }

  const startIdx = safePage * PAGE_SIZE + 1;
  const endIdx = Math.min(filtered.length, (safePage + 1) * PAGE_SIZE);

  return (
    <VanillaWindow
      windowId="ae2"
      theme="light"
      x={ae2Window.x}
      y={ae2Window.y}
      zIndex={ae2Window.zIndex}
      width={layout.width * scale}
      height={layout.height * scale}
      onClose={() => togglePanel('ae2', false)}
      title="ME 终端"
    >
      <div
        data-drop-zone="ae2-vanilla-store"
        style={{ position: 'relative', width: layout.width * scale, height: layout.height * scale }}
        onWheel={(e) => {
          e.preventDefault();
          if (e.deltaY > 0) setPage((p) => Math.min(pageCount - 1, p + 1));
          else if (e.deltaY < 0) setPage((p) => Math.max(0, p - 1));
        }}
      >
        <VanillaGui
          width={layout.width}
          height={layout.height}
          scale={scale}
          bgRegions={layout.regions}
          slotTexture={null}
          slots={gridSlots}
          labels={[
            { x: 8, y: 6, text: 'ME 终端', color: '#404040', shadow: false },
            {
              x: layout.width - 26,
              y: 8,
              text: filtered.length > 0 ? `${startIdx}-${endIdx}/${filtered.length}` : '0/0',
              color: '#404040',
              shadow: false,
              align: 'right',
              size: 0.7,
            },
          ]}
        >
          <input
            className="vg-search-input"
            style={{
              left: layout.searchRect.x * scale,
              top: layout.searchRect.y * scale,
              width: layout.searchRect.w * scale,
              height: layout.searchRect.h * scale,
              fontSize: 7.5 * scale,
            }}
            placeholder="搜索..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
          />
          {!ae2DirectTerminal && ae2.hasWirelessAccessPoint === false && (
            <div
              className="vg-label"
              style={{
                left: 8 * scale,
                top: (layout.height - 12) * scale,
                fontSize: 6 * scale,
                color: '#8a1f1f',
                textShadow: 'none',
              }}
            >
              需要无线访问点
            </div>
          )}
        </VanillaGui>
      </div>
    </VanillaWindow>
  );
}
