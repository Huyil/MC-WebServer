import { useEffect, useMemo, useRef, useState } from 'react';
import { useGameStore } from '../store/gameStore';
import { getLocalizedNameFromMap } from '../lib/i18n';
import { ItemBadge, formatCount } from '../components/ItemBadge';
import { showItemTooltip, moveItemTooltip, hideItemTooltip } from '../components/ItemTooltip';

const NEAR_RADIUS = 6;
const RANGE_COLLECT_RADIUS = 10;
const HOLD_MS = 420;

/**
 * Floating bottom-right Dropped Items widget:
 *  - Lists live dropped ItemEntities on the island (click any to pick up)
 *  - Highlights drops near the 3D cursor with "按 F 拾取 / 长按 F 范围收集"
 *  - Short press F: picks up closest drop near cursor; Long press F (420ms): collects all drops in range!
 */
export function DropsWidget() {
  const droppedItems = useGameStore((s) => s.droppedItems);
  const hoverPos = useGameStore((s) => s.hoverPos);
  const itemMap = useGameStore((s) => s.itemMap);
  const pickupItem = useGameStore((s) => s.pickupItem);
  const pickupInRange = useGameStore((s) => s.pickupInRange);
  const pickupAllDrops = useGameStore((s) => s.pickupAllDrops);
  const pickupKey = useGameStore((s) => s.keybindings.pickupDrop);

  const [holdPct, setHoldPct] = useState(0);
  const holdStartRef = useRef<number | null>(null);
  const holdTriggeredRef = useRef(false);
  const rafRef = useRef<number>(0);

  const sortedDrops = useMemo(() => {
    return droppedItems
      .map((d) => {
        const dist = hoverPos
          ? Math.hypot(d.x - hoverPos.x, d.y - hoverPos.y, d.z - hoverPos.z)
          : Infinity;
        return { ...d, dist };
      })
      .sort((a, b) => a.dist - b.dist || a.entityId - b.entityId);
  }, [droppedItems, hoverPos]);

  const nearbyDrops = useMemo(
    () => sortedDrops.filter((d) => d.dist <= NEAR_RADIUS),
    [sortedDrops],
  );

  // Tap F = pick nearest drop; Hold F (420ms) = collect all drops in range (or all if no cursor pos)
  useEffect(() => {
    const updateProgress = () => {
      if (holdStartRef.current === null) return;
      const elapsed = performance.now() - holdStartRef.current;
      const pct = Math.min(100, Math.round((elapsed / HOLD_MS) * 100));
      setHoldPct(pct);
      if (elapsed >= HOLD_MS && !holdTriggeredRef.current) {
        holdTriggeredRef.current = true;
        const pos = useGameStore.getState().hoverPos;
        if (pos) {
          void useGameStore.getState().pickupInRange(pos.x, pos.y, pos.z, RANGE_COLLECT_RADIUS);
        } else {
          void useGameStore.getState().pickupAllDrops();
        }
        holdStartRef.current = null;
        setHoldPct(0);
        return;
      }
      rafRef.current = requestAnimationFrame(updateProgress);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const pk = useGameStore.getState().keybindings.pickupDrop.toLowerCase();
      if (e.key.toLowerCase() === pk && !e.repeat) {
        if (useGameStore.getState().droppedItems.length === 0) return;
        holdStartRef.current = performance.now();
        holdTriggeredRef.current = false;
        setHoldPct(5);
        rafRef.current = requestAnimationFrame(updateProgress);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const pk = useGameStore.getState().keybindings.pickupDrop.toLowerCase();
      if (e.key.toLowerCase() === pk) {
        cancelAnimationFrame(rafRef.current);
        const wasHolding = holdStartRef.current !== null && !holdTriggeredRef.current;
        holdStartRef.current = null;
        setHoldPct(0);
        if (wasHolding) {
          // Short press F -> pick up closest drop near mouse cursor (or first drop)
          const st = useGameStore.getState();
          if (st.droppedItems.length === 0) return;
          const pos = st.hoverPos;
          let target = st.droppedItems[0];
          if (pos) {
            let best = Infinity;
            for (const d of st.droppedItems) {
              const dist = Math.hypot(d.x - pos.x, d.y - pos.y, d.z - pos.z);
              if (dist < best) {
                best = dist;
                target = d;
              }
            }
          }
          void st.pickupItem(target.entityId);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      cancelAnimationFrame(rafRef.current);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  if (droppedItems.length === 0) return null;

  return (
    <div className={`drops-widget ${nearbyDrops.length > 0 ? 'has-nearby' : ''}`}>
      <div className="drops-head">
        <span className="drops-title">✦ 附近掉落物 ({droppedItems.length})</span>
        <button
          className="mini-btn accent"
          onClick={() =>
            hoverPos
              ? void pickupInRange(hoverPos.x, hoverPos.y, hoverPos.z, RANGE_COLLECT_RADIUS)
              : void pickupAllDrops()
          }
          title="范围收集掉落物"
        >
          全部收集
        </button>
      </div>

      {nearbyDrops.length > 0 && (
        <div className="drops-prompt">
          <span>
            鼠标附近 {nearbyDrops.length} 处掉落 · <kbd>{pickupKey.toUpperCase()}</kbd> 拾取 / <b>长按 <kbd>{pickupKey.toUpperCase()}</kbd></b> 范围收集
          </span>
        </div>
      )}

      {holdPct > 0 && (
        <div className="progress-track" style={{ margin: '4px 0' }}>
          <div className="progress-fill" style={{ width: `${holdPct}%` }} />
        </div>
      )}

      <div className="drops-list">
        {sortedDrops.slice(0, 6).map((d) => {
          const name = getLocalizedNameFromMap(d.itemId, itemMap);
          const isNear = d.dist <= NEAR_RADIUS;
          return (
            <button
              key={d.entityId}
              className={`drop-row ${isNear ? 'near' : ''}`}
              onClick={() => void pickupItem(d.entityId)}
              onMouseEnter={(e) => {
                showItemTooltip({ itemId: d.itemId, count: d.count, hint: '点击直接拾取', x: e.clientX, y: e.clientY });
              }}
              onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
              onMouseLeave={hideItemTooltip}
            >
              <ItemBadge id={d.itemId} size={22} disableTooltip />
              <span className="drop-name">{name}</span>
              <span className="drop-cnt">×{formatCount(d.count)}</span>
              {Number.isFinite(d.dist) && <span className="drop-dist">{d.dist.toFixed(1)}m</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
