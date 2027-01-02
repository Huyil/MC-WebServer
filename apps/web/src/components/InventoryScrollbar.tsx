import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

interface InventoryScrollbarProps {
  targetRef: RefObject<HTMLDivElement | null>;
}

const MIN_THUMB_PX = 34;

/** Wide, touch-draggable scrollbar pinned to the right edge of the backpack item grid. */
export function InventoryScrollbar({ targetRef }: InventoryScrollbarProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; startY: number; startThumbTop: number; travel: number; scrollRange: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [metrics, setMetrics] = useState({ scrollTop: 0, scrollHeight: 0, clientHeight: 0, trackHeight: 0 });

  useEffect(() => {
    const el = targetRef.current;
    const track = trackRef.current;
    if (!el || !track) return;
    const update = () => {
      setMetrics((prev) => {
        const next = { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, trackHeight: track.clientHeight };
        return prev.scrollTop === next.scrollTop && prev.scrollHeight === next.scrollHeight && prev.clientHeight === next.clientHeight && prev.trackHeight === next.trackHeight ? prev : next;
      });
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    ro.observe(track);
    const mo = new MutationObserver(update);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      el.removeEventListener('scroll', update);
      ro.disconnect();
      mo.disconnect();
    };
  }, [targetRef]);

  const scrollable = metrics.scrollHeight > metrics.clientHeight + 1;
  const thumbHeight = scrollable && metrics.trackHeight > 0
    ? Math.min(metrics.trackHeight, Math.max(MIN_THUMB_PX, Math.round((metrics.clientHeight / metrics.scrollHeight) * metrics.trackHeight)))
    : metrics.trackHeight;
  const travel = Math.max(0, metrics.trackHeight - thumbHeight);
  const scrollRange = Math.max(1, metrics.scrollHeight - metrics.clientHeight);
  const thumbTop = scrollable && travel > 0 ? Math.max(0, Math.min(travel, (metrics.scrollTop / scrollRange) * travel)) : 0;

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = targetRef.current;
    const track = trackRef.current;
    if (!el || !track || !scrollable || travel <= 0) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    let startThumbTop = thumbTop;
    if (!(e.target as HTMLElement).closest('.inv-scrollbar-thumb')) {
      const rect = track.getBoundingClientRect();
      startThumbTop = Math.max(0, Math.min(travel, e.clientY - rect.top - thumbHeight / 2));
      el.scrollTop = (startThumbTop / travel) * scrollRange;
    }
    dragRef.current = { pointerId: e.pointerId, startY: e.clientY, startThumbTop, travel, scrollRange };
    setDragging(true);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    const el = targetRef.current;
    if (!d || !el || d.pointerId !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    const nextTop = Math.max(0, Math.min(d.travel, d.startThumbTop + (e.clientY - d.startY)));
    el.scrollTop = (nextTop / d.travel) * d.scrollRange;
  };

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
  };

  return (
    <div
      ref={trackRef}
      className={`inv-scrollbar${dragging ? ' dragging' : ''}${scrollable ? '' : ' not-scrollable'}`}
      role="scrollbar"
      aria-label="背包滚动条"
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={scrollable ? Math.round((metrics.scrollTop / scrollRange) * 100) : 0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
    >
      <div className="inv-scrollbar-thumb" style={{ height: `${thumbHeight}px`, transform: `translateY(${thumbTop}px)` }} />
    </div>
  );
}
