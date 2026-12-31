import { useEffect, useRef } from 'react';
import { useGameStore } from '../store/gameStore';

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
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const nx = Math.max(8, Math.min(window.innerWidth - 120, d.ox + (e.clientX - d.sx)));
      const ny = Math.max(34, Math.min(window.innerHeight - 60, d.oy + (e.clientY - d.sy)));
      moveWindow(windowId, nx, ny);
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (useGameStore.getState().hoveredWindowId === windowId) {
        setHoveredWindowId(null);
      }
    };
  }, [windowId, moveWindow, setHoveredWindowId]);

  return (
    <div
      className="vanilla-window"
      style={{ left: x, top: y, width, height, zIndex }}
      onPointerDown={() => focusWindow(windowId)}
      onMouseEnter={() => setHoveredWindowId(windowId)}
      onMouseLeave={() => {
        if (useGameStore.getState().hoveredWindowId === windowId) {
          setHoveredWindowId(null);
        }
      }}
    >
      <div
        className="vanilla-window-toolbar"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button, input, .vanilla-window-slider-wrap')) return;
          e.preventDefault();
          focusWindow(windowId);
          dragRef.current = { sx: e.clientX, sy: e.clientY, ox: x, oy: y };
        }}
      >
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
