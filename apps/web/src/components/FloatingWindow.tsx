import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useGameStore } from '../store/gameStore';

interface FloatingWindowProps {
  windowId: string;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  x: number;
  y: number;
  zIndex: number;
  width?: number;
  className?: string;
  onClose: () => void;
  children: React.ReactNode;
}

// Controls and item surfaces keep their own gestures; every other header/body area drags the window.
const WINDOW_DRAG_EXCLUDE =
  'button, input, textarea, select, a, [role="button"], [role="slider"], [data-drop-zone], .inv-slot, .inv-grid, .flat-inv-grid, .flat-inv-card, .inv-scrollbar, .ae-grid, .machine-float-grid, .mek-upgrade-tab, .vanilla-window, .float-win-corner-dock';

export function FloatingWindow({
  windowId,
  title,
  subtitle,
  x,
  y,
  zIndex,
  width = 560,
  className = '',
  onClose,
  children,
}: FloatingWindowProps) {
  const focusWindow = useGameStore((s) => s.focusWindow);
  const moveWindow = useGameStore((s) => s.moveWindow);
  const setHoveredWindowId = useGameStore((s) => s.setHoveredWindowId);
  const uiScale = useGameStore((s) => s.uiScale);
  const ownScale = useGameStore((s) => s.windowScales[windowId]);
  const setWindowScale = useGameStore((s) => s.setWindowScale);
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
  const [box, setBox] = useState({ w: width, h: 0 });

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

  const compactViewport = viewport.w <= 760 || (viewport.h <= 500 && viewport.w <= 1000);
  const margin = 8;
  const topMin = Math.max(compactViewport ? 42 : 8, Math.min(viewport.h - 120, viewport.topbarBottom + 4));
  const maxVisualW = Math.max(120, viewport.w - margin * 2);
  const maxVisualH = Math.max(140, viewport.h - topMin - margin);
  const requestedScale = ownScale ?? uiScale;
  const maxFitScale = Math.min(1.75, maxVisualW / width);
  const scale = Math.max(Math.min(0.2, maxFitScale), Math.min(requestedScale, maxFitScale));
  const maxBaseHeight = Math.max(120, maxVisualH / scale);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => setBox({ w: el.offsetWidth, h: el.offsetHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width, scale]);

  const visualW = (box.w || width) * scale;
  const visualH = box.h * scale;
  const maxLeft = Math.max(margin, viewport.w - margin - visualW);
  const maxTop = Math.max(topMin, viewport.h - margin - visualH);
  const left = Math.max(margin, Math.min(maxLeft, x));
  const top = Math.max(topMin, Math.min(maxTop, y));

  useEffect(() => {
    return () => {
      dragRef.current = null;
      if (useGameStore.getState().hoveredWindowId === windowId) setHoveredWindowId(null);
    };
  }, [windowId, setHoveredWindowId]);

  const clampForDrag = (nx: number, ny: number) => ({
    x: Math.max(margin, Math.min(maxLeft, nx)),
    y: Math.max(topMin, Math.min(maxTop, ny)),
  });

  const onWindowPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    if (e.cancelable) e.preventDefault();
    const clamped = clampForDrag(d.ox + (e.clientX - d.sx), d.oy + (e.clientY - d.sy));
    d.curX = clamped.x;
    d.curY = clamped.y;
    const el = rootRef.current;
    if (el) {
      el.style.transform = `translate3d(${clamped.x - d.ox}px, ${clamped.y - d.oy}px, 0) scale(${scale})`;
    }
  };

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    const el = rootRef.current;
    if (el) {
      el.classList.remove('dragging');
      el.style.transform = `scale(${scale})`;
    }
    if (d.curX !== d.ox || d.curY !== d.oy) {
      moveWindow(windowId, d.curX, d.curY);
    }
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
  };

  const beginWindowDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (dragRef.current) return;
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
      className={`float-win ${className}`}
      style={{
        left,
        top,
        width,
        maxWidth: maxVisualW / scale,
        maxHeight: maxBaseHeight,
        zIndex,
        zoom: 1,
        transform: `scale(${scale})`,
        transformOrigin: 'top left',
      }}
      data-window-id={windowId}
      data-window-scale={scale.toFixed(3)}
      onPointerDown={(e) => {
        focusWindow(windowId);
        beginWindowDrag(e);
      }}
      onPointerMove={onWindowPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onMouseEnter={() => setHoveredWindowId(windowId)}
      onMouseLeave={() => {
        if (useGameStore.getState().hoveredWindowId === windowId) setHoveredWindowId(null);
      }}
    >
      <div className="float-win-header">
        <div className="float-win-title-wrap">
          <div className="float-win-title">{title}</div>
          {subtitle && <div className="float-win-sub">{subtitle}</div>}
        </div>
      </div>
      <div className="float-win-body">{children}</div>
      <div className="float-win-corner-dock" onPointerDown={(e) => e.stopPropagation()}>
        <span className="float-win-size-ctrl" title="此窗口独立尺寸（自动限制在屏幕范围内）">
          <input
            type="range"
            min={0.2}
            max={1.75}
            step={0.01}
            value={Math.round(scale * 100) / 100}
            className="float-win-size-slider"
            aria-label="此窗口界面尺寸"
            onChange={(e) => setWindowScale(windowId, Number(e.target.value))}
          />
          <span className="float-win-size-val">{Math.round(scale * 100)}%</span>
        </span>
        <button className="icon-btn float-win-close" onClick={onClose} aria-label="关闭窗口" title="关闭">
          ×
        </button>
      </div>
    </div>
  );
}
