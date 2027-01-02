import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FtbChunkCell } from '@wmp/protocol';
import { useGameStore, type MapLayoutMode } from '../store/gameStore';
import { gatewayClient } from '../lib/ws-client';
import { TeamsPanel } from './TeamsPanel';
import { showTextTooltip, moveItemTooltip, hideItemTooltip } from '../components/ItemTooltip';

type RadiusOption = 4 | 7 | 10 | 12;

const RADIUS_OPTIONS: Array<{ value: RadiusOption; label: string }> = [
  { value: 4, label: '9×9' },
  { value: 7, label: '15×15' },
  { value: 10, label: '21×21' },
  { value: 12, label: '25×25' },
];

const LAYOUT_BUTTONS: Array<{ id: MapLayoutMode; icon: string; label: string; title: string }> = [
  { id: 'top-right', icon: '↗', label: '右上', title: '固定右上角（自动下推 JEI）' },
  { id: 'bottom-right', icon: '↘', label: '右下', title: '固定右下角' },
  { id: 'floating', icon: '❐', label: '悬浮', title: '可拖拽悬浮地图' },
  { id: 'fullscreen', icon: '⛶', label: '全屏', title: '全屏地图与队伍管理' },
];

const DEFAULT_MINI_ZOOM = 1.6;
const MINI_ZOOM_MIN = 1;
const MINI_ZOOM_MAX = 4;
const MINIMAP_PEEK_HOLD_MS = 260;
const DEFAULT_CANVAS_BOX = { w: 208, h: 200 };
const MINI_DRAG_THRESHOLD = 4;
// Compact minimap pan is a temporary view offset; keep at least half the map texture on screen.
const MINI_PAN_MAX_RATIO = 0.5;

function computeFullscreenSize(): number {
  if (typeof window === 'undefined') return 600;
  return Math.max(320, Math.min(window.innerHeight - 150, window.innerWidth - 420, 780));
}

function intColorToHex(color: number | undefined, fallback: string): string {
  if (typeof color !== 'number' || !Number.isFinite(color)) return fallback;
  return '#' + ((color >>> 0) & 0xffffff).toString(16).padStart(6, '0');
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (full.length !== 6) return `rgba(34, 197, 94, ${alpha})`;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return `rgba(34, 197, 94, ${alpha})`;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function decodeTerrainB64(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64);
    if (bin.length !== 768) return null;
    const out = new Uint8Array(768);
    for (let i = 0; i < 768; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

interface HoveredInfo {
  cx: number;
  cz: number;
  wx: number;
  wz: number;
  cell: FtbChunkCell | null;
}

function CameraLockButton({ locked, onToggle }: { locked: boolean; onToggle: () => void }) {
  const posRef = useRef({ x: 0, y: 0 });
  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    if (!hovered) return;
    showTextTooltip({
      title: locked ? '解锁相机跟随' : '锁定相机为小地图中心',
      lines: [locked ? '当前：小地图中心跟随相机位置与朝向' : '当前：小地图使用世界/玩家默认中心'],
      x: posRef.current.x,
      y: posRef.current.y,
    });
  }, [locked, hovered]);
  return (
    <button
      type="button"
      className={`minimap-dock-btn camera-lock ${locked ? 'active' : ''}`}
      aria-label={locked ? '解锁相机跟随' : '锁定相机为小地图中心'}
      aria-pressed={locked}
      onMouseEnter={(e) => {
        posRef.current = { x: e.clientX, y: e.clientY };
        setHovered(true);
        showTextTooltip({
          title: locked ? '解锁相机跟随' : '锁定相机为小地图中心',
          lines: [locked ? '当前：小地图中心跟随相机位置与朝向' : '当前：小地图使用世界/玩家默认中心'],
          x: e.clientX,
          y: e.clientY,
        });
      }}
      onMouseMove={(e) => {
        posRef.current = { x: e.clientX, y: e.clientY };
        moveItemTooltip(e.clientX, e.clientY);
      }}
      onMouseLeave={() => {
        setHovered(false);
        hideItemTooltip();
      }}
      onClick={onToggle}
    >
      ◎
    </button>
  );
}

export function MinimapPanel() {
  const connected = useGameStore((s) => s.connected);
  const chunksMap = useGameStore((s) => s.chunksMap);
  const mapLayout = useGameStore((s) => s.mapLayout);
  const mapPrevLayout = useGameStore((s) => s.mapPrevLayout);
  const mapVisible = useGameStore((s) => s.mapVisible);
  const mapFreePos = useGameStore((s) => s.mapFreePos);
  const worldCenter = useGameStore((s) => s.worldCenter);
  const worldSpawn = useGameStore((s) => s.world?.spawn);
  const onlinePlayers = useGameStore((s) => s.onlinePlayers);
  const mobs = useGameStore((s) => s.mobs);
  const showMobs = useGameStore((s) => s.showMobs);
  const hoverPos = useGameStore((s) => s.hoverPos);
  const player = useGameStore((s) => s.player);
  const liveCamera = useGameStore((s) => s.liveCamera);
  const teamsModalOpen = useGameStore((s) => s.teamsModalOpen);

  const setMapLayout = useGameStore((s) => s.setMapLayout);
  const setMapVisible = useGameStore((s) => s.setMapVisible);
  const setMapFreePos = useGameStore((s) => s.setMapFreePos);
  const setTeamsModalOpen = useGameStore((s) => s.setTeamsModalOpen);
  const refreshChunksMap = useGameStore((s) => s.refreshChunksMap);
  const claimChunkAction = useGameStore((s) => s.claimChunkAction);
  const teleportTo = useGameStore((s) => s.teleportTo);

  const [radius, setRadius] = useState<RadiusOption>(7);
  const [lockCamera, setLockCamera] = useState<boolean>(() => {
    try { return localStorage.getItem('wmp_minimap_lock_camera_v1') === '1'; } catch { return false; }
  });
  const toggleLockCamera = useCallback(() => {
    setLockCamera((prev) => {
      const next = !prev;
      try { localStorage.setItem('wmp_minimap_lock_camera_v1', next ? '1' : '0'); } catch {}
      return next;
    });
  }, []);
  const [miniZoom, setMiniZoom] = useState<number>(DEFAULT_MINI_ZOOM);
  const [panOffset, setPanOffset] = useState<{ cx: number; cz: number } | null>(null);
  // Compact (top-right / bottom-right / floating) temporary pan, in CSS pixels of the canvas.
  const [miniPan, setMiniPan] = useState<{ x: number; y: number } | null>(null);
  const [miniDragging, setMiniDragging] = useState(false);
  const [fullscreenSize, setFullscreenSize] = useState<number>(() => computeFullscreenSize());
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 800,
    topbarBottom: 48,
  }));
  const [canvasBox, setCanvasBox] = useState<{ w: number; h: number }>(DEFAULT_CANVAS_BOX);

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
  const [hovered, setHovered] = useState<HoveredInfo | null>(null);
  const hoveredWorldRef = useRef<{ x: number; z: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasBoxRef = useRef<HTMLDivElement | null>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const peekRef = useRef<{ pointerId: number; timer: number; active: boolean; finish: (e?: Event) => void } | null>(null);
  const suppressRestoreClickRef = useRef(false);
  const panStateRef = useRef<{
    startX: number;
    startY: number;
    startCx: number;
    startCz: number;
    moved: boolean;
  } | null>(null);
  const miniPanStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    maxPan: number;
    moved: boolean;
  } | null>(null);

  useEffect(() => {
    if (!lockCamera) return;
    panStateRef.current = null;
    miniPanStateRef.current = null;
    setMiniDragging(false);
    setPanOffset(null);
    setMiniPan(null);
  }, [lockCamera]);

  const isFullscreen = mapLayout === 'fullscreen';
  const isFloating = mapLayout === 'floating';
  const isDocked = mapLayout === 'top-right' || mapLayout === 'bottom-right';
  // Minimap (docked & floating) is locked to 9x9 minimum chunk radius; mouse wheel zooms in smoothly
  const activeRadius: RadiusOption = isFullscreen ? radius : 4;
  const activeZoom = isFullscreen ? 1 : miniZoom;
  const canvasW = isFullscreen ? fullscreenSize : canvasBox.w;
  const canvasH = isFullscreen ? fullscreenSize : canvasBox.h;
  // Compact pan is purely visual (does not refetch chunks); fullscreen pan shifts the queried chunk center.
  const miniPanX = !isFullscreen && !lockCamera && miniPan ? miniPan.x : 0;
  const miniPanY = !isFullscreen && !lockCamera && miniPan ? miniPan.y : 0;
  const hasMiniPan = !lockCamera && !isFullscreen && !!miniPan && (miniPan.x !== 0 || miniPan.y !== 0);

  // Smart default center: locked camera -> worldCenter -> player -> worldSpawn -> chunksMap
  const cameraCenterX = lockCamera && liveCamera ? liveCamera.x : null;
  const cameraCenterZ = lockCamera && liveCamera ? liveCamera.z : null;
  const defaultCenterCx = Math.floor(
    (cameraCenterX ?? worldCenter?.x ?? player?.position.x ?? worldSpawn?.x ?? chunksMap?.playerX ?? 0) / 16,
  );
  const defaultCenterCz = Math.floor(
    (cameraCenterZ ?? worldCenter?.z ?? player?.position.z ?? worldSpawn?.z ?? chunksMap?.playerZ ?? 0) / 16,
  );
  const queryCenterCx = !lockCamera && isFullscreen && panOffset ? panOffset.cx : defaultCenterCx;
  const queryCenterCz = !lockCamera && isFullscreen && panOffset ? panOffset.cz : defaultCenterCz;

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      const peek = peekRef.current;
      if (peek) {
        window.clearTimeout(peek.timer);
        window.removeEventListener('pointerup', peek.finish);
        window.removeEventListener('pointercancel', peek.finish);
        window.removeEventListener('blur', peek.finish);
        peekRef.current = null;
        if (peek.active) setMapVisible(false);
      }
    };
  }, [setMapVisible]);

  const handleRestorePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (peekRef.current) return;
    const pointerId = e.pointerId;
    const peek = { pointerId, timer: 0, active: false, finish: (_ev?: Event) => {} };
    const finish = (ev?: Event) => {
      if (ev && 'pointerId' in ev && (ev as PointerEvent).pointerId !== pointerId) return;
      window.clearTimeout(peek.timer);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', finish);
      if (peekRef.current === peek) peekRef.current = null;
      if (!peek.active) return;
      suppressRestoreClickRef.current = true;
      setMapVisible(false);
      window.setTimeout(() => {
        suppressRestoreClickRef.current = false;
      }, 450);
    };
    peek.finish = finish;
    peek.timer = window.setTimeout(() => {
      if (peekRef.current !== peek) return;
      peek.active = true;
      suppressRestoreClickRef.current = true;
      setMapVisible(true);
    }, MINIMAP_PEEK_HOLD_MS);
    peekRef.current = peek;
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', finish);
  };

  // Docked / floating minimap fills the whole panel area (rectangular), so measure it live.
  useEffect(() => {
    if (isFullscreen || !mapVisible) return;
    const el = canvasBoxRef.current;
    if (!el) return;
    const update = () => {
      const w = Math.max(64, Math.round(el.clientWidth));
      const h = Math.max(64, Math.round(el.clientHeight));
      setCanvasBox((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isFullscreen, mapVisible, mapLayout]);

  useEffect(() => {
    if (!isFullscreen) {
      setPanOffset(null);
      return;
    }
    const onResize = () => setFullscreenSize(computeFullscreenSize());
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [isFullscreen]);

  // Temporary compact pan is cleared whenever the layout changes (including to/from fullscreen) or the map hides.
  useEffect(() => {
    miniPanStateRef.current = null;
    setMiniDragging(false);
    setMiniPan(null);
  }, [mapLayout, mapVisible]);

  // Escape exits fullscreen back to previous layout
  useEffect(() => {
    if (!mapVisible || !isFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setMapLayout(mapPrevLayout);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isFullscreen, mapPrevLayout, mapVisible, setMapLayout]);

  // Poll chunks map every 4s while visible
  useEffect(() => {
    if (!connected || !mapVisible) return;
    const opts = {
      centerChunkX: queryCenterCx,
      centerChunkZ: queryCenterCz,
      radiusChunks: activeRadius,
    };
    void refreshChunksMap(opts);
    const pollMs = gatewayClient.isDirectMode() ? 12000 : 4000;
    const timer = window.setInterval(() => {
      void refreshChunksMap(opts);
    }, pollMs);
    return () => window.clearInterval(timer);
  }, [connected, mapVisible, queryCenterCx, queryCenterCz, activeRadius, refreshChunksMap]);

  useEffect(() => {
    hoveredWorldRef.current = null;
    setHovered(null);
  }, [mapLayout, mapVisible]);

  // Capture-phase 'T' hotkey to teleport to hovered map coordinates
  useEffect(() => {
    if (!mapVisible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 't') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const target = hoveredWorldRef.current;
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      void teleportTo(target.x, target.z);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [mapVisible, teleportTo]);

  const cellMap = useMemo(() => {
    const m = new Map<string, FtbChunkCell>();
    if (!chunksMap?.chunks) return m;
    for (const c of chunksMap.chunks) m.set(`${c.cx},${c.cz}`, c);
    return m;
  }, [chunksMap]);

  const playerX = chunksMap?.playerX ?? player?.position.x ?? hoverPos?.x ?? 0;
  const playerZ = chunksMap?.playerZ ?? player?.position.z ?? hoverPos?.z ?? 0;
  const centerChunkX = chunksMap?.centerChunkX ?? queryCenterCx;
  const centerChunkZ = chunksMap?.centerChunkZ ?? queryCenterCz;
  const renderRadius = chunksMap?.radiusChunks ?? activeRadius;
  const gridCount = renderRadius * 2 + 1;
  const minCx = centerChunkX - renderRadius;
  const minCz = centerChunkZ - renderRadius;

  // Draw crisp 16x16 per-chunk relief terrain + claims + force-load + entities
  useEffect(() => {
    if (!mapVisible) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const cw = canvasW;
    const ch = canvasH;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
      canvas.width = Math.round(cw * dpr);
      canvas.height = Math.round(ch * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    // Offscreen 16px-per-chunk terrain raster buffer for razor-sharp pixel art
    const texSize = gridCount * 16;
    let off = offscreenRef.current;
    if (!off) {
      off = document.createElement('canvas');
      offscreenRef.current = off;
    }
    if (off.width !== texSize || off.height !== texSize) {
      off.width = texSize;
      off.height = texSize;
    }
    const octx = off.getContext('2d');
    if (octx) {
      const imgData = octx.createImageData(texSize, texSize);
      const buf = imgData.data;
      // Fill base void color #0c1424
      for (let i = 0; i < buf.length; i += 4) {
        buf[i] = 0x0c;
        buf[i + 1] = 0x14;
        buf[i + 2] = 0x24;
        buf[i + 3] = 255;
      }

      for (let dz = 0; dz < gridCount; dz++) {
        for (let dx = 0; dx < gridCount; dx++) {
          const cell = cellMap.get(`${minCx + dx},${minCz + dz}`);
          if (!cell) continue;
          if (cell.terrainB64) {
            const rgb = decodeTerrainB64(cell.terrainB64);
            if (rgb) {
              for (let lz = 0; lz < 16; lz++) {
                const dstRow = ((dz * 16 + lz) * texSize + dx * 16) * 4;
                const srcRow = lz * 48;
                for (let lx = 0; lx < 16; lx++) {
                  const s = srcRow + lx * 3;
                  const d = dstRow + lx * 4;
                  buf[d] = rgb[s];
                  buf[d + 1] = rgb[s + 1];
                  buf[d + 2] = rgb[s + 2];
                  buf[d + 3] = 255;
                }
              }
              continue;
            }
          }
          // Fallback to legacy 4x4 colors or avgColor
          if (cell.loaded && cell.colors && cell.colors.length >= 16) {
            for (let py = 0; py < 4; py++) {
              for (let px = 0; px < 4; px++) {
                const hex = (cell.colors[py * 4 + px] || '#0c1424').replace('#', '');
                const n = parseInt(hex, 16);
                const r = Number.isNaN(n) ? 0x0c : (n >> 16) & 255;
                const g = Number.isNaN(n) ? 0x14 : (n >> 8) & 255;
                const b = Number.isNaN(n) ? 0x24 : n & 255;
                for (let sy = 0; sy < 4; sy++) {
                  for (let sx = 0; sx < 4; sx++) {
                    const d = ((dz * 16 + py * 4 + sy) * texSize + dx * 16 + px * 4 + sx) * 4;
                    buf[d] = r;
                    buf[d + 1] = g;
                    buf[d + 2] = b;
                    buf[d + 3] = 255;
                  }
                }
              }
            }
          } else if (cell.loaded && cell.avgColor && cell.avgColor !== '#0c1424') {
            const hex = cell.avgColor.replace('#', '');
            const n = parseInt(hex, 16);
            if (!Number.isNaN(n)) {
              const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
              for (let lz = 0; lz < 16; lz++) {
                for (let lx = 0; lx < 16; lx++) {
                  const d = ((dz * 16 + lz) * texSize + dx * 16 + lx) * 4;
                  buf[d] = r;
                  buf[d + 1] = g;
                  buf[d + 2] = b;
                  buf[d + 3] = 255;
                }
              }
            }
          }
        }
      }
      octx.putImageData(imgData, 0, 0);
      ctx.imageSmoothingEnabled = false;
      // Cover the rectangular panel with the square chunk grid (no stretching, edges crop).
      const drawSize = Math.max(cw, ch) * activeZoom;
      const offX = (cw - drawSize) / 2 + miniPanX;
      const offY = (ch - drawSize) / 2 + miniPanY;
      ctx.fillStyle = '#0c1424';
      ctx.fillRect(0, 0, cw, ch);
      ctx.drawImage(off, offX, offY, drawSize, drawSize);
    }

    const drawSize = Math.max(cw, ch) * activeZoom;
    const offX = (cw - drawSize) / 2 + miniPanX;
    const offY = (ch - drawSize) / 2 + miniPanY;
    const cellPx = drawSize / gridCount;

    const sameOwner = (a: FtbChunkCell | undefined, b: FtbChunkCell | undefined): boolean => {
      if (!a?.claimed || !b?.claimed) return false;
      if (a.ownerName && b.ownerName) return a.ownerName === b.ownerName;
      return Boolean(a.isOwnTeam) === Boolean(b.isOwnTeam);
    };

    for (let dz = 0; dz < gridCount; dz++) {
      for (let dx = 0; dx < gridCount; dx++) {
        const cx = minCx + dx;
        const cz = minCz + dz;
        const sx = offX + dx * cellPx;
        const sy = offY + dz * cellPx;
        if (sx + cellPx < 0 || sy + cellPx < 0 || sx > cw || sy > ch) continue;
        const cell = cellMap.get(`${cx},${cz}`);

        if (cell?.claimed) {
          const baseHex = cell.isOwnTeam
            ? intColorToHex(cell.ownerColor, '#22c55e')
            : intColorToHex(cell.ownerColor, '#f59e0b');
          // Translucent claim fill overlay ONLY in fullscreen mode
          if (isFullscreen) {
            ctx.fillStyle = hexToRgba(baseHex, 0.28);
            ctx.fillRect(sx, sy, cellPx, cellPx);
          }
          // Outer perimeter border only (merges contiguous chunks of the same team cleanly)
          ctx.strokeStyle = hexToRgba(baseHex, 0.96);
          ctx.lineWidth = isFullscreen ? 2.2 : 1.8;
          ctx.beginPath();
          if (!sameOwner(cell, cellMap.get(`${cx},${cz - 1}`))) {
            ctx.moveTo(sx, sy + 0.5);
            ctx.lineTo(sx + cellPx, sy + 0.5);
          }
          if (!sameOwner(cell, cellMap.get(`${cx},${cz + 1}`))) {
            ctx.moveTo(sx, sy + cellPx - 0.5);
            ctx.lineTo(sx + cellPx, sy + cellPx - 0.5);
          }
          if (!sameOwner(cell, cellMap.get(`${cx - 1},${cz}`))) {
            ctx.moveTo(sx + 0.5, sy);
            ctx.lineTo(sx + 0.5, sy + cellPx);
          }
          if (!sameOwner(cell, cellMap.get(`${cx + 1},${cz}`))) {
            ctx.moveTo(sx + cellPx - 0.5, sy);
            ctx.lineTo(sx + cellPx - 0.5, sy + cellPx);
          }
          ctx.stroke();
        }

        // Force-load golden hatch overlay ONLY in fullscreen mode
        if (isFullscreen && cell?.forceLoaded) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(sx, sy, cellPx, cellPx);
          ctx.clip();
          ctx.strokeStyle = 'rgba(250, 204, 21, 0.78)';
          ctx.lineWidth = 1.3;
          const step = Math.max(4, cellPx / 3.5);
          ctx.beginPath();
          for (let offset = -cellPx; offset < cellPx * 2; offset += step) {
            ctx.moveTo(sx + offset, sy);
            ctx.lineTo(sx + offset - cellPx, sy + cellPx);
          }
          ctx.stroke();
          ctx.restore();
        }

        ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
        ctx.lineWidth = 0.6;
        ctx.strokeRect(sx, sy, cellPx, cellPx);
      }
    }

    if (hovered) {
      const hdx = hovered.cx - minCx;
      const hdz = hovered.cz - minCz;
      if (hdx >= 0 && hdx < gridCount && hdz >= 0 && hdz < gridCount) {
        ctx.strokeStyle = 'rgba(224, 242, 254, 0.96)';
        ctx.lineWidth = isDocked ? 1.4 : 2;
        ctx.strokeRect(offX + hdx * cellPx + 0.5, offY + hdz * cellPx + 0.5, cellPx - 1, cellPx - 1);
      }
    }

    const toCanvas = (wx: number, wz: number) => ({
      x: offX + (wx / 16 - minCx) * cellPx,
      y: offY + (wz / 16 - minCz) * cellPx,
    });

    if (showMobs && mobs.length > 0) {
      for (const mob of mobs) {
        const pt = toCanvas(mob.x, mob.z);
        if (pt.x < -2 || pt.x > cw + 2 || pt.y < -2 || pt.y > ch + 2) continue;
        ctx.fillStyle = mob.hostile ? '#f87171' : '#a7f3d0';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, isFullscreen ? 2.8 : isFloating ? 2.1 : 1.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    for (const op of onlinePlayers) {
      if (player?.name && op.name === player.name) continue;
      const pt = toCanvas(op.x, op.z);
      if (pt.x < -4 || pt.x > cw + 4 || pt.y < -4 || pt.y > ch + 4) continue;
      ctx.fillStyle = '#22d3ee';
      ctx.strokeStyle = '#083344';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, isFullscreen ? 4.8 : 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    const selfPt = toCanvas(playerX, playerZ);
    if (selfPt.x >= -6 && selfPt.x <= cw + 6 && selfPt.y >= -6 && selfPt.y <= ch + 6) {
      ctx.fillStyle = '#3b82f6';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(selfPt.x, selfPt.y, isFullscreen ? 5.6 : isFloating ? 4.4 : 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Free-camera / first-person camera marker with view direction cone + arrow.
    if (liveCamera) {
      const camPt = toCanvas(liveCamera.x, liveCamera.z);
      if (camPt.x >= -20 && camPt.x <= cw + 20 && camPt.y >= -20 && camPt.y <= ch + 20) {
        const dLen = Math.hypot(liveCamera.dirX, liveCamera.dirZ);
        const ux = dLen > 1e-6 ? liveCamera.dirX / dLen : 0;
        const uz = dLen > 1e-6 ? liveCamera.dirZ / dLen : 1;
        const r = isFullscreen ? 5.8 : isFloating ? 4.6 : 3.8;
        const arrowLen = isFullscreen ? 18 : isFloating ? 14 : 12;
        const ang = Math.atan2(uz, ux);
        const coneR = r + arrowLen + (isFullscreen ? 10 : 7);
        ctx.save();
        ctx.translate(camPt.x, camPt.y);
        // View cone
        ctx.fillStyle = 'rgba(250, 204, 21, 0.22)';
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, coneR, ang - 0.42, ang + 0.42);
        ctx.closePath();
        ctx.fill();
        // Direction shaft
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = isFullscreen ? 2 : 1.5;
        ctx.beginPath();
        ctx.moveTo(ux * r, uz * r);
        ctx.lineTo(ux * (r + arrowLen), uz * (r + arrowLen));
        ctx.stroke();
        // Arrow head
        const tipX = ux * (r + arrowLen + 2.5);
        const tipZ = uz * (r + arrowLen + 2.5);
        const bx = ux * (r + arrowLen - 3);
        const bz = uz * (r + arrowLen - 3);
        const hw = isFullscreen ? 3.4 : 2.5;
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.moveTo(tipX, tipZ);
        ctx.lineTo(bx - uz * hw, bz + ux * hw);
        ctx.lineTo(bx + uz * hw, bz - ux * hw);
        ctx.closePath();
        ctx.fill();
        // Camera dot
        ctx.fillStyle = '#f59e0b';
        ctx.strokeStyle = '#fffbeb';
        ctx.lineWidth = isFullscreen ? 1.8 : 1.4;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#fff7ed';
        ctx.beginPath();
        ctx.arc(0, 0, isFullscreen ? 1.9 : 1.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    ctx.font = `700 ${isFullscreen ? 13 : 10}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(226, 232, 240, 0.88)';
    ctx.fillText('N', cw / 2, 4);

    ctx.restore();
  }, [
    canvasW,
    canvasH,
    cellMap,
    gridCount,
    hovered,
    isDocked,
    isFloating,
    isFullscreen,
    liveCamera,
    mapVisible,
    miniPanX,
    miniPanY,
    minCx,
    minCz,
    mobs,
    onlinePlayers,
    player?.name,
    playerX,
    playerZ,
    showMobs,
    activeZoom,
  ]);

  const handleMiniWheel = useCallback(
    (e: React.WheelEvent<HTMLCanvasElement>) => {
      if (isFullscreen) return;
      e.preventDefault();
      e.stopPropagation();
      const delta = e.deltaY < 0 ? 0.25 : -0.25;
      const nextZoom = Math.max(MINI_ZOOM_MIN, Math.min(MINI_ZOOM_MAX, Math.round((miniZoom + delta) * 100) / 100));
      if (nextZoom === miniZoom) return;
      setMiniZoom(nextZoom);
      setMiniPan((p) => {
        if (!p) return p;
        const canvas = canvasRef.current;
        const base = canvas ? Math.max(canvas.clientWidth, canvas.clientHeight) : Math.max(canvasBox.w, canvasBox.h);
        const maxPan = base * nextZoom * MINI_PAN_MAX_RATIO;
        const x = Math.max(-maxPan, Math.min(maxPan, p.x));
        const y = Math.max(-maxPan, Math.min(maxPan, p.y));
        return x === p.x && y === p.y ? p : { x, y };
      });
    },
    [canvasBox.h, canvasBox.w, isFullscreen, miniZoom],
  );

  const pickAtEvent = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement> | React.MouseEvent<HTMLCanvasElement>): HoveredInfo | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const drawSize = Math.max(rect.width, rect.height) * activeZoom;
      const offX = (rect.width - drawSize) / 2 + miniPanX;
      const offY = (rect.height - drawSize) / 2 + miniPanY;
      const rawNx = (e.clientX - rect.left - offX) / drawSize;
      const rawNy = (e.clientY - rect.top - offY) / drawSize;
      // Compact pan can reveal void beyond the loaded 9x9 texture; don't pick a clamped edge chunk there.
      if (!isFullscreen && (rawNx < 0 || rawNx >= 1 || rawNy < 0 || rawNy >= 1)) return null;
      const nx = Math.max(0, Math.min(0.999999, rawNx));
      const ny = Math.max(0, Math.min(0.999999, rawNy));
      const gx = nx * gridCount;
      const gz = ny * gridCount;
      const cx = Math.floor(minCx + gx);
      const cz = Math.floor(minCz + gz);
      const wx = Math.floor((minCx + gx) * 16);
      const wz = Math.floor((minCz + gz) * 16);
      return { cx, cz, wx, wz, cell: cellMap.get(`${cx},${cz}`) ?? null };
    },
    [activeZoom, cellMap, gridCount, isFullscreen, miniPanX, miniPanY, minCx, minCz],
  );

  const handleCanvasPointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!isFullscreen) {
        // Compact minimap: left button drags the view; no claim / force-load actions here.
        if (e.button !== 0 || lockCamera) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const drawSize = Math.max(rect.width, rect.height) * activeZoom;
        miniPanStateRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          startPanX: miniPan?.x ?? 0,
          startPanY: miniPan?.y ?? 0,
          maxPan: drawSize * MINI_PAN_MAX_RATIO,
          moved: false,
        };
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Best-effort capture; handlePointerMove also stops the drag when the button is released.
        }
        setMiniDragging(true);
        return;
      }
      if (e.button === 1 || (e.button === 0 && e.altKey)) {
        if (lockCamera) return;
        e.preventDefault();
        panStateRef.current = {
          startX: e.clientX,
          startY: e.clientY,
          startCx: queryCenterCx,
          startCz: queryCenterCz,
          moved: false,
        };
      }
    },
    [activeZoom, isFullscreen, lockCamera, miniPan, queryCenterCx, queryCenterCz],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (panStateRef.current && isFullscreen) {
        const ps = panStateRef.current;
        const cellPx = canvasW / gridCount;
        const dcx = Math.round((ps.startX - e.clientX) / cellPx);
        const dcz = Math.round((ps.startY - e.clientY) / cellPx);
        if (Math.abs(dcx) > 0 || Math.abs(dcz) > 0) {
          ps.moved = true;
          setPanOffset({ cx: ps.startCx + dcx, cz: ps.startCz + dcz });
        }
        return;
      }
      const mps = miniPanStateRef.current;
      if (mps && !isFullscreen) {
        if (mps.pointerId !== e.pointerId) return;
        if (e.buttons === 0) {
          miniPanStateRef.current = null;
          setMiniDragging(false);
        } else {
          const dx = e.clientX - mps.startX;
          const dy = e.clientY - mps.startY;
          if (!mps.moved && Math.hypot(dx, dy) < MINI_DRAG_THRESHOLD) return;
          mps.moved = true;
          const clamp = (v: number) => Math.max(-mps.maxPan, Math.min(mps.maxPan, v));
          setMiniPan({ x: clamp(mps.startPanX + dx), y: clamp(mps.startPanY + dy) });
          hoveredWorldRef.current = null;
          setHovered(null);
          return;
        }
      }
      const info = pickAtEvent(e);
      if (!info) {
        // Pointer is over the void revealed by compact pan (or the canvas has no size): drop stale hover.
        hoveredWorldRef.current = null;
        setHovered(null);
        return;
      }
      hoveredWorldRef.current = { x: info.wx, z: info.wz };
      setHovered(info);
    },
    [canvasW, gridCount, isFullscreen, pickAtEvent],
  );

  const handleCanvasPointerUp = useCallback(() => {
    panStateRef.current = null;
    if (miniPanStateRef.current) {
      miniPanStateRef.current = null;
      setMiniDragging(false);
    }
  }, []);

  const handlePointerLeave = useCallback(() => {
    panStateRef.current = null;
    hoveredWorldRef.current = null;
    setHovered(null);
  }, []);

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      // Claiming is only available on the fullscreen map; a plain click on the compact minimap does nothing.
      if (!isFullscreen) return;
      if (e.altKey || panStateRef.current?.moved) return;
      const info = pickAtEvent(e);
      if (!info) return;
      const viewOpts = { centerChunkX: queryCenterCx, centerChunkZ: queryCenterCz, radiusChunks: activeRadius };
      if (e.shiftKey) {
        void claimChunkAction(info.cx, info.cz, info.cell?.forceLoaded ? 'unforceLoad' : 'forceLoad', viewOpts);
      } else {
        void claimChunkAction(info.cx, info.cz, info.cell?.claimed ? 'unclaim' : 'claim', viewOpts);
      }
    },
    [activeRadius, claimChunkAction, isFullscreen, pickAtEvent, queryCenterCx, queryCenterCz],
  );

  const handleContextMenu = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      e.preventDefault();
      // Force-load toggling is only available on the fullscreen map.
      if (!isFullscreen) return;
      const info = pickAtEvent(e);
      if (!info) return;
      const viewOpts = { centerChunkX: queryCenterCx, centerChunkZ: queryCenterCz, radiusChunks: activeRadius };
      void claimChunkAction(info.cx, info.cz, info.cell?.forceLoaded ? 'unforceLoad' : 'forceLoad', viewOpts);
    },
    [activeRadius, claimChunkAction, isFullscreen, pickAtEvent, queryCenterCx, queryCenterCz],
  );

  const handleHeaderPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isFloating || e.button !== 0) return;
      if ((e.target as HTMLElement | null)?.closest('button')) return;
      const panel = panelRef.current;
      if (!panel) return;
      const rect = panel.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const originLeft = rect.left;
      const originTop = rect.top;
      const panelW = rect.width;
      const panelH = rect.height;

      dragCleanupRef.current?.();
      let curX = originLeft;
      let curY = originTop;

      const onMove = (ev: PointerEvent) => {
        const maxX = Math.max(8, window.innerWidth - panelW - 8);
        const maxY = Math.max(8, window.innerHeight - panelH - 8);
        curX = Math.max(8, Math.min(maxX, originLeft + ev.clientX - startX));
        curY = Math.max(8, Math.min(maxY, originTop + ev.clientY - startY));
        panel.style.transform = `translate3d(${curX - originLeft}px, ${curY - originTop}px, 0)`;
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        panel.style.transform = '';
        if (curX !== originLeft || curY !== originTop) {
          setMapFreePos(curX, curY);
        }
        if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
      };

      dragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
    },
    [isFloating, setMapFreePos],
  );

  const renderModeSwitch = () => (
    <div className="minimap-dock-btns">
      {LAYOUT_BUTTONS.map((opt) => (
        <button
          key={opt.id}
          type="button"
          className={`minimap-dock-btn ${mapLayout === opt.id ? 'active' : ''}`}
          onClick={() => setMapLayout(opt.id)}
          title={opt.title}
        >
          {opt.icon}
        </button>
      ))}
      <CameraLockButton locked={lockCamera} onToggle={toggleLockCamera} />
      <button
        type="button"
        className={`minimap-dock-btn ${teamsModalOpen && !isFullscreen ? 'active' : ''}`}
        onClick={() => {
          if (isFullscreen) return;
          setTeamsModalOpen(!teamsModalOpen);
        }}
        title="FTB 队伍管理（新建/邀请/圈地权限）"
      >
        队
      </button>
      <button
        type="button"
        className="minimap-dock-btn close"
        onClick={() => {
          if (isFullscreen) setMapLayout(mapPrevLayout);
          else setMapVisible(false);
        }}
        title={isFullscreen ? '退出全屏 (Esc)' : '隐藏地图'}
      >
        ✕
      </button>
    </div>
  );

  if (!mapVisible) {
    if (!connected) return null;
    return (
      <button
        type="button"
        className="minimap-restore-pill"
        onPointerDown={handleRestorePointerDown}
        onClick={() => {
          if (suppressRestoreClickRef.current) {
            suppressRestoreClickRef.current = false;
            return;
          }
          setMapVisible(true);
        }}
        title="轻点固定显示；长按临时查看地图，松手最小化"
      >
        🗺 地图
      </button>
    );
  }

  // Fullscreen map + embedded FTB Teams sidebar
  if (isFullscreen) {
    return (
      <div
        className="map-fullscreen-backdrop"
        onClick={(e) => {
          if (e.target === e.currentTarget) setMapLayout(mapPrevLayout);
        }}
      >
        <div className="map-fullscreen-card with-teams">
          <div className="map-fullscreen-left">
            <div className="map-header">
              <div className="map-title-row">
                <span className="map-title">
                  FTB 区块地图
                  {chunksMap?.teamName && (
                    <span
                      className="map-team-pill"
                      style={{ borderColor: chunksMap.teamColor || '#3b82f6' }}
                    >
                      {chunksMap.teamName}
                    </span>
                  )}
                </span>
                <div className="map-action-group">
                  <span className="map-quota">
                    圈地 {chunksMap?.claimedCount ?? 0}/{chunksMap?.maxClaimChunks ?? 0} · 强加载{' '}
                    {chunksMap?.forceLoadedCount ?? 0}/{chunksMap?.maxForceLoadChunks ?? 0}
                  </span>
                  {renderModeSwitch()}
                </div>
              </div>
              <div className="map-controls">
                <div className="map-radius-group">
                  {RADIUS_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`map-ctrl-btn ${radius === opt.value ? 'active' : ''}`}
                      onClick={() => setRadius(opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <div className="map-action-group">
                  {panOffset && (
                    <button
                      type="button"
                      className="map-ctrl-btn"
                      onClick={() => setPanOffset(null)}
                    >
                      回中心
                    </button>
                  )}
                  <button
                    type="button"
                    className={`map-ctrl-btn ${lockCamera ? 'active' : ''}`}
                    onClick={toggleLockCamera}
                  >
                    {lockCamera ? '解锁相机' : '锁定相机'}
                  </button>
                  <button
                    type="button"
                    className="map-ctrl-btn"
                    onClick={() =>
                      void refreshChunksMap({
                        centerChunkX: queryCenterCx,
                        centerChunkZ: queryCenterCz,
                        radiusChunks: activeRadius,
                      })
                    }
                  >
                    刷新
                  </button>
                </div>
              </div>
            </div>

            {chunksMap && !chunksMap.loggedIn && (
              <div className="map-unlogged-hint">未登录（可预览地形与传送，登录后可圈地和管理队伍）</div>
            )}

            <div className="map-canvas-wrap fullscreen">
              <canvas
                ref={canvasRef}
                className="minimap-canvas expanded fullscreen"
                style={{ width: fullscreenSize, height: fullscreenSize }}
                onPointerDown={handleCanvasPointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handleCanvasPointerUp}
                onPointerLeave={handlePointerLeave}
                onClick={handleClick}
                onContextMenu={handleContextMenu}
              />
              {hovered && (
                <div className="map-hover-tooltip">
                  <span>
                    区块 ({hovered.cx}, {hovered.cz}) · ({hovered.wx}, {hovered.wz})
                  </span>
                  {hovered.cell?.claimed && (
                    <span className="map-tip-claim">
                      {' '}
                      · {hovered.cell.ownerName || (hovered.cell.isOwnTeam ? '本队' : '其他队伍')}
                    </span>
                  )}
                  {hovered.cell?.forceLoaded && <span className="map-tip-force"> · 强加载</span>}
                  {hovered.cell?.onDisk && hovered.cell.loaded && (
                    <span className="map-tip-unloaded"> · 存档</span>
                  )}
                  {!hovered.cell?.loaded && <span className="map-tip-unloaded"> · 虚空</span>}
                </div>
              )}
            </div>

            <div className="map-footer">
              左键圈地 · 右键/Shift+左键强加载 · 中键/Alt+拖拽平移 · 悬停按 T 传送 · Esc 退出
            </div>
          </div>

          <TeamsPanel embedded />
        </div>
      </div>
    );
  }

  // Docked (top-right / bottom-right) and Floating modes
  const freeStyle = isFloating
    ? {
        left: Math.max(8, Math.min(Math.max(8, viewport.w - 224), mapFreePos.x)),
        top: Math.max(
          Math.max(8, viewport.topbarBottom + 4),
          Math.min(Math.max(8, viewport.h - 240), mapFreePos.y),
        ),
      }
    : undefined;
  return (
    <aside
      ref={panelRef}
      className={`minimap-panel layout-${mapLayout}`}
      style={freeStyle}
    >
      <div
        className={`minimap-compact-head ${isFloating ? 'minimap-drag-handle' : ''}`}
        onPointerDown={handleHeaderPointerDown}
        title={isFloating ? '拖拽移动悬浮地图' : undefined}
      >
        <span className="minimap-chunk-badge">
          {chunksMap?.teamColor && (
            <span className="teams-color-dot sm" style={{ background: chunksMap.teamColor }} />
          )}
          ({defaultCenterCx}, {defaultCenterCz})
        </span>
        {renderModeSwitch()}
      </div>

      {isFloating && (
        <div className="map-float-subbar">
          <span className="map-quota">
            圈地 {chunksMap?.claimedCount ?? 0}/{chunksMap?.maxClaimChunks ?? 0}
          </span>
          <span className="muted" style={{ fontSize: 10 }}>
            滚轮放大 {miniZoom.toFixed(2)}×（最小 9×9）
          </span>
        </div>
      )}

      <div className="minimap-canvas-box" ref={canvasBoxRef} style={{ position: 'relative' }}>
        <canvas
          ref={canvasRef}
          className="minimap-canvas"
          style={{
            width: '100%',
            height: '100%',
            cursor: miniDragging ? 'grabbing' : 'grab',
            touchAction: 'none',
          }}
          onWheel={handleMiniWheel}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handleCanvasPointerUp}
          onPointerCancel={handleCanvasPointerUp}
          onLostPointerCapture={handleCanvasPointerUp}
          onPointerLeave={handlePointerLeave}
          onClick={handleClick}
          onContextMenu={handleContextMenu}
          onDoubleClick={() => setMiniPan(null)}
        />
        {hasMiniPan && (
          <button
            type="button"
            className="map-ctrl-btn"
            style={{
              position: 'absolute',
              top: 4,
              right: 4,
              zIndex: 2,
              lineHeight: '14px',
              background: 'rgba(15, 23, 42, 0.82)',
            }}
            onClick={(e) => {
              e.stopPropagation();
              setMiniPan(null);
            }}
            title="回到地图中心（也可双击地图复位）"
          >
            回中心
          </button>
        )}
      </div>

      <div className="map-footer">左键拖拽平移 · 双击复位 · 滚轮缩放</div>

    </aside>
  );
}
