import { useRef } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react';

interface QuestDetailFloatProps {
  boundsRef: RefObject<HTMLElement | null>;
  pos: { x: number; y: number } | null;
  onPosChange: (pos: { x: number; y: number }) => void;
  onClose: () => void;
  children: ReactNode;
}

export function QuestDetailFloat({ boundsRef, pos, onPosChange, onClose, children }: QuestDetailFloatProps) {
  const panelRef = useRef<HTMLElement | null>(null);
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number; maxX: number; maxY: number } | null>(null);
  // Portrait phones dock the detail as a bottom sheet inside the quest layout instead of a floating card.
  const sheetMode = typeof window !== 'undefined' && window.matchMedia('(max-width: 760px) and (orientation: portrait)').matches;

  const onBarPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (sheetMode || (e.target as HTMLElement).closest('button')) return;
    const panel = panelRef.current;
    const bounds = boundsRef.current;
    if (!panel || !bounds) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const boundsRect = bounds.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    dragRef.current = {
      sx: e.clientX,
      sy: e.clientY,
      ox: panelRect.left - boundsRect.left,
      oy: panelRect.top - boundsRect.top,
      maxX: Math.max(0, boundsRect.width - panelRect.width),
      maxY: Math.max(0, boundsRect.height - panelRect.height),
    };
  };

  const onBarPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    onPosChange({
      x: Math.max(0, Math.min(d.maxX, d.ox + (e.clientX - d.sx))),
      y: Math.max(0, Math.min(d.maxY, d.oy + (e.clientY - d.sy))),
    });
  };

  const onBarPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // pointer capture may already be released
    }
  };

  return (
    <aside
      ref={panelRef}
      className={`quest-detail quest-detail-float${sheetMode ? ' mobile-sheet' : ''}`}
      style={sheetMode ? undefined : pos ? { left: pos.x, top: pos.y } : { right: 12, top: 12 }}
    >
      <div
        className="quest-float-bar"
        onPointerDown={onBarPointerDown}
        onPointerMove={onBarPointerMove}
        onPointerUp={onBarPointerUp}
        onPointerCancel={onBarPointerUp}
      >
        <span className="quest-float-grip">⠿ 任务详情</span>
        <button className="icon-btn" onClick={onClose} aria-label="关闭任务详情">
          ×
        </button>
      </div>
      <div className="quest-float-body scrollable">{children}</div>
    </aside>
  );
}
