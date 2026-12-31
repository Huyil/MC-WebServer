import { useGameStore } from '../store/gameStore';
import { getLocalizedNameFromMap } from '../lib/i18n';
import { useItemDragState } from '../lib/itemDrag';
import { ItemBadge } from './ItemBadge';

export function DragGhostOverlay() {
  const { activePayload, x, y, hoveredZone } = useItemDragState();
  const itemMap = useGameStore((s) => s.itemMap);

  if (!activePayload) return null;

  const label = getLocalizedNameFromMap(activePayload.itemId, itemMap);
  const isGhostSource = activePayload.source === 'jei' || activePayload.ghost;
  const maxLeft = typeof window !== 'undefined' ? window.innerWidth - 180 : x;
  const maxTop = typeof window !== 'undefined' ? window.innerHeight - 48 : y;
  const left = Math.max(8, Math.min(maxLeft, x + 14));
  const top = Math.max(8, Math.min(maxTop, y + 14));

  return (
    <div
      className={`drag-ghost-overlay ${hoveredZone ? 'over-target' : ''} ${isGhostSource ? 'is-ghost' : ''}`}
      style={{ left, top }}
      aria-hidden="true"
    >
      <ItemBadge id={activePayload.itemId} size={28} disableTooltip disableScale />
      <span className="drag-ghost-label">
        {label}
        {isGhostSource && <span className="drag-ghost-tag">虚影</span>}
      </span>
    </div>
  );
}
