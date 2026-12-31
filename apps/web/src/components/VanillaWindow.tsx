import { useEffect, useRef } from 'react';
import { useGameStore } from '../store/gameStore';
import { isMobileBrowser } from '../lib/mobile-input';

// Controls and inventory/drop targets keep their own gestures; everything else is a drag handle.
const WINDOW_DRAG_EXCLUDE = 'button, input, textarea, select, a, [role="button"], [data-drop-zone], .vg-slot, .vg-bar.interactive, .vg-priority-panel, .vg-priority-open, .vg-upgrade-tab, .vanilla-window-slider-wrap';

interface VanillaWindowProps {
  windowId: string;
  title?: React.ReactNode;
  x: number;
  y: number;
  zIndex: number;
  /** Content size in screen pixels (already multiplied by the GUI pixel scale) */
  width: number;
  height: number;
  onClose: () => void;
  children: React.ReactNode;
}

/**
 * Bare window chrome for vanilla-rendered GUIs: no dark panel, no border, no
 * scrollbars and no full-size backdrop — the MC GUI texture itself is the only
 * background. Extra controls (drag grip, scale slider, close X) float above the
 * GUI; clicks outside the GUI / controls pass through to the world canvas.
 */
export function VanillaWindow({
  windowId,
  title,
  x,
  y,
  zIndex,
  width,
  height,
  onClose,
  children,
}: VanillaWindowProps) {
  const focusWindow = useGameStore((s) => s.focusWindow);
  const moveWindow = useGameStore((s) => s.moveWindow);
  const setHoveredWindowId = useGameStore((s) => s.setHoveredWindowId);
  const scale = useGameStore((s) => s.vanillaGuiScale);
  const setVanillaGuiScale = useGameStore((s) => s.setVanillaGuiScale);
  const dragRef = useRef<{ pointerId: number; sx: number; sy: number; ox: number; oy: number } | null>(null);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      if (e.cancelable) e.preventDefault();
      const mobile = isMobileBrowser();
      const minTop = mobile ? 42 : 34;
      const maxLeft = Math.max(8, window.innerWidth - (mobile ? 205 : 120));
      const nx = Math.max(8, Math.min(maxLeft, d.ox + (e.clientX - d.sx)));
      const ny = Math.max(minTop, Math.min(window.innerHeight - 60, d.oy + (e.clientY - d.sy)));
      moveWindow(windowId, nx, ny);
    };
    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      dragRef.current = null;
    };
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (useGameStore.getState().hoveredWindowId === windowId) {
        setHoveredWindowId(null);
      }
    };
  }, [windowId, moveWindow, setHoveredWindowId]);

  const beginWindowDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest(WINDOW_DRAG_EXCLUDE)) return;
    e.preventDefault();
    focusWindow(windowId);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    dragRef.current = { pointerId: e.pointerId, sx: e.clientX, sy: e.clientY, ox: x, oy: y };
  };

  return (
    <div
      className="vanilla-window"
      style={{ left: x, top: y, width, height, zIndex }}
      onPointerDown={(e) => {
        focusWindow(windowId);
        beginWindowDrag(e);
      }}
      onMouseEnter={() => setHoveredWindowId(windowId)}
      onMouseLeave={() => {
        if (useGameStore.getState().hoveredWindowId === windowId) {
          setHoveredWindowId(null);
        }
      }}
    >
      <div className="vanilla-window-toolbar">
        <span className="vanilla-window-grip" aria-hidden>
          ⠿
        </span>
        {title && <span className="vanilla-window-title">{title}</span>}
        <span className="vanilla-window-slider-wrap" title="GUI 缩放倍率（1x–6x）">
          <input
            type="range"
            min={1}
            max={6}
            step={1}
            value={scale}
            className="vanilla-window-slider"
            onChange={(e) => setVanillaGuiScale(Number(e.target.value))}
          />
          <span className="vanilla-window-scale">{scale}x</span>
        </span>
        <button className="vanilla-window-close" onClick={onClose} aria-label="关闭窗口" title="关闭">
          ×
        </button>
      </div>
      <div className="vanilla-window-content">{children}</div>
    </div>
  );
}
