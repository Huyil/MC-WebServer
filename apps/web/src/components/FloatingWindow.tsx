import { useEffect, useRef } from 'react';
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

  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const nx = Math.max(8, Math.min(window.innerWidth - 180, d.origX + (e.clientX - d.startX)));
      const ny = Math.max(8, Math.min(window.innerHeight - 100, d.origY + (e.clientY - d.startY)));
      moveWindow(windowId, nx, ny);
    };
    const onPointerUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      if (useGameStore.getState().hoveredWindowId === windowId) {
        setHoveredWindowId(null);
      }
    };
  }, [windowId, moveWindow, setHoveredWindowId]);

  return (
    <div
      className={`float-win ${className}`}
      style={{ left: x, top: y, width, zIndex }}
      onPointerDown={() => focusWindow(windowId)}
      onMouseEnter={() => setHoveredWindowId(windowId)}
      onMouseLeave={() => {
        if (useGameStore.getState().hoveredWindowId === windowId) {
          setHoveredWindowId(null);
        }
      }}
    >
      <div
        className="float-win-header"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          e.preventDefault();
          focusWindow(windowId);
          dragRef.current = { startX: e.clientX, startY: e.clientY, origX: x, origY: y };
        }}
      >
        <div className="float-win-title-wrap">
          <div className="float-win-title">{title}</div>
          {subtitle && <div className="float-win-sub">{subtitle}</div>}
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="关闭窗口">
          ×
        </button>
      </div>
      <div className="float-win-body">{children}</div>
    </div>
  );
}
