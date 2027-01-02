import { useEffect, useRef, useState } from 'react';
import { useGameStore } from '../store/gameStore';
import { showTextTooltip, moveItemTooltip, hideItemTooltip } from './ItemTooltip';

// Controls and inventory/drop targets keep their own gestures; everything else is a drag handle.
const WINDOW_DRAG_EXCLUDE = 'button, input, textarea, select, a, [role="button"], [data-drop-zone], .vg-slot, .vg-bar.interactive, .vg-priority-panel, .vg-priority-open, .vg-upgrade-tab, .mek-native-tab, .mek-tool-panel, .vanilla-window-slider-wrap, .vanilla-window-corner-dock';

interface VanillaWindowProps {
  windowId: string;
  title?: React.ReactNode;
  theme?: 'dark' | 'light' | 'frameless';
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
 * Window chrome for vanilla-rendered GUIs: background matches the mod's own
 * theme (dark for Mekanism/Flux/Oritech, light for vanilla/AE2, frameless for
 * Create). The drag grip, scale slider, and close button live in an integrated
 * footer INSIDE the bottom of the window rather than floating above it.
 */
export function VanillaWindow({
  windowId,
  title,
  theme = 'dark',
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
  const defaultScale = useGameStore((s) => s.vanillaGuiScale);
  const ownScale = useGameStore((s) => s.vanillaWindowScales[windowId]);
  const scale = ownScale ?? defaultScale;
  const setVanillaWindowScale = useGameStore((s) => s.setVanillaWindowScale);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    sx: number;
    sy: number;
    ox: number;
    oy: number;
    curX: number;
    curY: number;
  } | null>(null);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 800,
    topbarBottom: 48,
  }));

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

  const margin = 8;
  const topMin = Math.max(42, Math.min(viewport.h - 100, viewport.topbarBottom + 28));
  const maxVisualW = Math.max(120, viewport.w - margin * 2);
  const maxVisualH = Math.max(120, viewport.h - topMin - margin);
  const fitScale = Math.min(1, maxVisualW / Math.max(1, width), maxVisualH / Math.max(1, height));
  const visualW = width * fitScale;
  const visualH = height * fitScale;
  const maxLeft = Math.max(margin, viewport.w - margin - visualW);
  const maxTop = Math.max(topMin, viewport.h - margin - visualH);
  const left = Math.max(margin, Math.min(maxLeft, x));
  const top = Math.max(topMin, Math.min(maxTop, y));

  const boundsRef = useRef({ margin, topMin, maxLeft, maxTop, fitScale });
  boundsRef.current = { margin, topMin, maxLeft, maxTop, fitScale };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      if (e.cancelable) e.preventDefault();
      const b = boundsRef.current;
      const nx = Math.max(b.margin, Math.min(b.maxLeft, d.ox + (e.clientX - d.sx)));
      const ny = Math.max(b.topMin, Math.min(b.maxTop, d.oy + (e.clientY - d.sy)));
      d.curX = nx;
      d.curY = ny;
      const el = rootRef.current;
      if (el) {
        const dx = nx - d.ox;
        const dy = ny - d.oy;
        el.style.transform =
          b.fitScale < 0.999
            ? `translate3d(${dx}px, ${dy}px, 0) scale(${b.fitScale})`
            : `translate3d(${dx}px, ${dy}px, 0)`;
      }
    };
    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      dragRef.current = null;
      const el = rootRef.current;
      const b = boundsRef.current;
      if (el) {
        el.classList.remove('dragging');
        el.style.transform = b.fitScale < 0.999 ? `scale(${b.fitScale})` : '';
      }
      if (d.curX !== d.ox || d.curY !== d.oy) {
        moveWindow(windowId, d.curX, d.curY);
      }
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
    dragRef.current = {
      pointerId: e.pointerId,
      sx: e.clientX,
      sy: e.clientY,
      ox: left,
      oy: top,
      curX: left,
      curY: top,
    };
    rootRef.current?.classList.add('dragging');
  };

  return (
    <div
      ref={rootRef}
      className={`vanilla-window theme-${theme}`}
      style={{
        left,
        top,
        width,
        zIndex,
        ...(fitScale < 0.999 ? { transform: `scale(${fitScale})`, transformOrigin: 'top left' } : {}),
      }}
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
      <div className="vanilla-window-content" style={{ width, height }}>
        {children}
      </div>
      <div className="vanilla-window-corner-dock" onPointerDown={(e) => e.stopPropagation()}>
        <span
          className="vanilla-window-slider-wrap"
          onMouseEnter={(e) => showTextTooltip({ title: typeof title === 'string' ? title : '窗口缩放', lines: ['拖动滑块调整此窗口的 GUI 像素倍率（1x–6x）'], x: e.clientX, y: e.clientY })}
          onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
          onMouseLeave={hideItemTooltip}
        >
          <input
            type="range"
            min={1}
            max={6}
            step={1}
            value={scale}
            className="vanilla-window-slider"
            aria-label="此窗口原版界面像素倍率"
            onChange={(e) => setVanillaWindowScale(windowId, Number(e.target.value))}
          />
          <span className="vanilla-window-scale">{scale}x</span>
        </span>
        <button
          className="vanilla-window-close"
          onClick={onClose}
          aria-label="关闭窗口"
          onMouseEnter={(e) => showTextTooltip({ title: '关闭窗口', x: e.clientX, y: e.clientY })}
          onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
          onMouseLeave={hideItemTooltip}
        >
          ×
        </button>
      </div>
    </div>
  );
}
