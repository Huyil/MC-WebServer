import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ContainerRecord, RegionInfo, TeamChunksTeam } from '../types';
import type { MapViewState } from '../state/session-store';
import { loadPrefs, savePrefs } from '../ui-prefs';
import { centerOn, clampScale, fitRegions, panBy, screenToWorld, viewRect, zoomAt, type MapCamera } from './camera';
import { RegionIndex } from './region-index';
import { ensureTileStore, TILE_DETAIL_BLOCKS, type TileEntry } from './tile-store';
import { TILE_BLOCKS } from '../../../core/tile.ts';

const AUTO_LIMIT = 12;
const THUMB_SCALE = 1 / 8;
const TEXTURE_SCALE = 8;
const TAU = 2 * Math.PI;
type Point = { x: number; y: number };
type Size = { w: number; h: number };
type Zoom = Point & { scale: number };
const initialCamera: MapCamera = { focusX: 0, focusZ: 0, scale: 1 };
const loadStatus: Record<TileEntry['status'], string> = {
  idle: '未加载 · 单击加载', queued: '排队中', downloading: '读取中', parsing: '解析中',
  baking: '渲染中', ready: '已渲染 · 单击选区块', error: '加载失败 · 单击重试',
};
const isLoading = (tile?: TileEntry) => tile && tile.status !== 'idle' && tile.status !== 'ready' && tile.status !== 'error';

/** 加载中的圆形进度环：画在对应 .mca 的中心。 */
function drawProgress(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, tile: TileEntry, time: number) {
  ctx.fillStyle = 'rgba(8,12,20,.86)';
  ctx.beginPath();
  ctx.arc(x, y, r + 3, 0, TAU);
  ctx.fill();
  ctx.lineWidth = r > 6 ? 2 : 1;
  ctx.strokeStyle = 'rgba(170,205,255,.30)';
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.stroke();
  if (tile.status === 'queued') return;
  const start = tile.progress ? -Math.PI / 2 : time / 230;
  ctx.strokeStyle = '#8bc4ff';
  ctx.beginPath();
  ctx.arc(x, y, r, start, start + TAU * (tile.progress ? Math.max(.03, tile.progress) : .24));
  ctx.stroke();
}

export function MapView({
  worldId, dim, regions, remote, focusRegion, containers, dirtyChunks, selectedChunk, focus, teams = [],
  onSelectChunk, initialView, onViewChange, onHoverCoord, refresh = null, fit = null, active = true,
}: {
  worldId: string;
  dim: string;
  regions: RegionInfo[];
  remote: boolean;
  focusRegion?: string | null;
  containers: ContainerRecord[];
  /** FTB Chunks 队伍领地（只画当前维度） */
  teams?: TeamChunksTeam[];
  dirtyChunks: number[];
  selectedChunk: number | null;
  focus?: { x: number; z: number; nonce: number; zoom?: number } | null;
  onSelectChunk: (name: string, index: number) => void;
  initialView?: MapViewState | null;
  onViewChange: (view: MapViewState) => void;
  /** 鼠标在地图上悬停的世界坐标（离开画布传 null） */
  onHoverCoord?: (pos: { x: number; y: number | null; z: number } | null) => void;
  /** 只重烘这些 region（方块被编辑后由 App 精确指定） */
  refresh?: { names: string[]; nonce: number } | null;
  /** 把一组 region 装进画面（左栏点「合并后的区块组」时用） */
  fit?: { names: string[]; nonce: number } | null;
  active?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const scaleRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const tipNameRef = useRef<HTMLDivElement>(null);
  const tipCoordsRef = useRef<HTMLDivElement>(null);
  const tipStatusRef = useRef<HTMLDivElement>(null);
  const camera = useRef<MapCamera>(initialCamera);
  const size = useRef<Size>({ w: 0, h: 0 });
  const zoom = useRef<Zoom | null>(null);
  const pointer = useRef<Point | null>(null);
  const gesture = useRef<{ points: Map<number, Point>; origin: Point; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const requestFrame = useRef<() => void>(() => undefined);
  const applyCamera = useRef<(cam: MapCamera) => void>(() => undefined);
  const settle = useRef<() => void>(() => undefined);
  const lastRegion = useRef(focusRegion);
  const fitted = useRef(false);
  const useSavedView = useRef(initialView);
  const focusNonce = useRef<number | null>(null);
  const lastRefresh = useRef(0);
  const lastFit = useRef(0);
  const [prefs, setPrefs] = useState(() => loadPrefs('save-editor.map.opts.v5', {
    showGrid: true, showMarkers: false, showNames: true, autoDownload: false, showClaims: true,
  }));
  const manifest = useMemo(() => regions.map((r) => ({
    name: r.name, rx: r.rx, rz: r.rz, bytes: r.sizeBytes, mtimeMs: r.mtimeMs ?? null,
  })), [regions]);
  const index = useMemo(() => new RegionIndex(manifest), [manifest]);
  // 队伍领地 / 强加载：按区块坐标打包成整数集合，画「只与非本队相邻的边」= 合并外轮廓
  const claims = useMemo(() => {
    const CHUNK_KEY = 2097152; // 2^21：|cz| < 2^20 时 cx*2^21+cz 不冲突
    const byTeam: { id: string; color: string; cells: Set<number>; forced: Set<number> }[] = [];
    for (const team of teams) {
      const cells = new Set<number>();
      const forced = new Set<number>();
      for (const c of team.claims) {
        if (c.dim !== dim) continue;
        const key = c.cx * CHUNK_KEY + c.cz;
        cells.add(key);
        if (c.forceLoaded) forced.add(key);
      }
      if (cells.size) byTeam.push({ id: team.id, color: team.color ?? '#8b93a7', cells, forced });
    }
    return { byTeam, CHUNK_KEY };
  }, [teams, dim]);
  const [store, setStore] = useState<ReturnType<typeof ensureTileStore> | null>(null);
  const [counts, setCounts] = useState({ ready: 0, loading: 0, failed: 0 });
  const live = useRef({ index, manifest, store, prefs, focusRegion, containers, dirtyChunks, selectedChunk, claims, focus, onViewChange, onHoverCoord });
  useLayoutEffect(() => {
    live.current = { index, manifest, store, prefs, focusRegion, containers, dirtyChunks, selectedChunk, claims, focus, onViewChange, onHoverCoord };
    requestFrame.current();
  });

  useLayoutEffect(() => {
    setStore(ensureTileStore({ worldId, dim, remote, manifest, concurrency: remote ? 2 : 4 }));
  }, [worldId, dim, remote, manifest]);
  useEffect(() => savePrefs('save-editor.map.opts.v5', prefs), [prefs]);

  // Input, resize and tile notifications share one frame scheduler; camera and HUD never go through React state.
  useLayoutEffect(() => {
    const el = wrapRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!active || !el || !canvas || !ctx) return;
    let raf: number | null = null;
    let autoTimer: number | undefined;
    let previousTime = 0;
    let lastReported: MapCamera | undefined;
    let lastTip = '';

    const invalidate = () => { if (raf === null) raf = requestAnimationFrame(draw); };
    const postponeAuto = () => {
      window.clearTimeout(autoTimer);
      if (!live.current.prefs.autoDownload) return;
      autoTimer = window.setTimeout(() => {
        const data = live.current;
        const cam = camera.current;
        if (!data.prefs.autoDownload || zoom.current || gesture.current || cam.scale * TILE_BLOCKS < 60) return;
        const candidates = [...data.index.visible(cam, size.current.w, size.current.h)]
          .filter((r) => data.store?.get(r.name)?.status === 'idle')
          .map((r) => ({ name: r.name, d: Math.hypot((r.rx + .5) * TILE_BLOCKS - cam.focusX, (r.rz + .5) * TILE_BLOCKS - cam.focusZ) }))
          .sort((a, b) => a.d - b.d).slice(0, AUTO_LIMIT);
        candidates.forEach((r, i) => data.store?.ensure(r.name, AUTO_LIMIT - i));
      }, 260);
    };
    const updateCamera = (next: MapCamera) => {
      camera.current = next;
      if (lastReported === next) return;
      lastReported = next;
      live.current.onViewChange({ zoom: next.scale, pan: { x: next.focusX, y: next.focusZ }, step: 1 });
    };
    const commit = (next: MapCamera) => {
      zoom.current = null;
      updateCamera(next);
      postponeAuto();
      invalidate();
    };
    const measure = () => {
      const w = el.clientWidth, h = el.clientHeight;
      if (!w || !h) return;
      if (size.current.w !== w || size.current.h !== h) zoom.current = null;
      size.current = { w, h };
      if (!fitted.current && live.current.manifest.length) {
        fitted.current = true;
        const pendingFocus = live.current.focus;
        const saved = useSavedView.current;
        const anchor = live.current.focusRegion ? live.current.index.byName.get(live.current.focusRegion) : undefined;
        // 跨维度跳转时 MapView 会重建：首次 fit 优先响应待处理的 focus，避免居中被跳过
        let next: MapCamera;
        if (pendingFocus && pendingFocus.nonce !== focusNonce.current) {
          focusNonce.current = pendingFocus.nonce;
          next = centerOn(initialCamera, pendingFocus.x, pendingFocus.z, pendingFocus.zoom ?? 4);
        } else if (saved && saved.zoom > 0 && Number.isFinite(saved.zoom)) {
          next = centerOn(initialCamera, saved.pan?.x ?? 0, saved.pan?.y ?? 0, saved.zoom);
        } else if (anchor) {
          next = centerOn(initialCamera, (anchor.rx + .5) * TILE_BLOCKS, (anchor.rz + .5) * TILE_BLOCKS,
            clampScale(Math.min(w, h) / (3 * TILE_BLOCKS)));
        } else {
          next = fitRegions(live.current.manifest, w, h);
        }
        commit(next);
      }
      postponeAuto();
      invalidate();
    };

    function draw(time: number) {
      raf = null;
      const { w, h } = size.current;
      if (!w || !h) return;
      const target = zoom.current;
      if (target) {
        const now = camera.current.scale;
        const remaining = Math.log(target.scale / now);
        const step = remaining * (1 - Math.exp(-Math.min(32, time - previousTime || 16) / 48));
        const done = Math.abs(remaining) < .002;
        updateCamera(zoomAt(camera.current, w, h, target.x, target.y, done ? target.scale / now : Math.exp(step)));
        if (done) {
          zoom.current = null;
          postponeAuto();
        } else invalidate();
      }
      previousTime = time;
      const cam = camera.current;
      const { index, store, prefs, focusRegion, containers, dirtyChunks, selectedChunk } = live.current;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const W = Math.round(w * dpr), H = Math.round(h * dpr);
      if (canvas!.width !== W || canvas!.height !== H) {
        canvas!.width = W;
        canvas!.height = H;
      }
      const g = ctx!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      g.imageSmoothingEnabled = false;
      const view = viewRect(cam, w, h);
      const scale = cam.scale;
      const side = TILE_BLOCKS * scale;
      const toX = (x: number) => (x - cam.focusX) * scale + w / 2;
      const toY = (z: number) => (z - cam.focusZ) * scale + h / 2;
      const snap = (p: number) => Math.round(p * dpr) / dpr;
      const chunkPx = 16 * scale;
      const wantFull = scale >= THUMB_SCALE;
      const stationary = !gesture.current?.moved && !zoom.current;
      const showDetail = scale >= TEXTURE_SCALE;
      const progress: { x: number; y: number; tile: TileEntry }[] = [];

      for (const region of index.visible(cam, w, h)) {
        const wx = region.rx * TILE_BLOCKS, wz = region.rz * TILE_BLOCKS;
        const x = toX(wx), y = toY(wz);
        const tile = store?.get(region.name);
        const bmp = wantFull ? tile?.full ?? tile?.thumb : tile?.thumb ?? tile?.full;
        const sx = snap(x), sy = snap(y);
        const sw = Math.max(1 / dpr, snap(x + side) - sx), sh = Math.max(1 / dpr, snap(y + side) - sy);
        // 只画视口内那一块：放大到 64 px/方块时整块瓦片是 32768²，直接 drawImage 会超出
        // Skia 的绘制上限而静默失败（画面全黑）。
        const dx0 = Math.max(0, sx), dy0 = Math.max(0, sy);
        const dx1 = Math.min(w, sx + sw), dy1 = Math.min(h, sy + sh);
        const visible = dx1 > dx0 && dy1 > dy0;
        if (bmp) {
          // 已加载的 .mca：先铺深色底，让「没有区块」的空洞和未加载的 hash 色块区分开
          g.fillStyle = '#0b0f14';
          if (visible) g.fillRect(dx0, dy0, dx1 - dx0, dy1 - dy0);
          if (visible) {
            const k = bmp.width / sw;
            g.drawImage(bmp, (dx0 - sx) * k, (dy0 - sy) * k, (dx1 - dx0) * k, (dy1 - dy0) * k, dx0, dy0, dx1 - dx0, dy1 - dy0);
          }
          if (stationary && scale >= .5 && tile?.status === 'ready') store?.ensureFull(region.name);
        } else {
          g.fillStyle = region.color;
          if (visible) g.fillRect(dx0, dy0, dx1 - dx0, dy1 - dy0);
        }
        if (showDetail && tile?.status === 'ready' && store) {
          const page = TILE_DETAIL_BLOCKS;
          const max = TILE_BLOCKS / page - 1;
          const px0 = Math.max(0, Math.floor((view.x0 - wx) / page));
          const pz0 = Math.max(0, Math.floor((view.z0 - wz) / page));
          const px1 = Math.min(max, Math.floor((view.x1 - wx) / page));
          const pz1 = Math.min(max, Math.floor((view.z1 - wz) / page));
          for (let pz = pz0; pz <= pz1; pz++) for (let px = px0; px <= px1; px++) {
            const pageBitmap = store.getDetail(region.name, px, pz);
            if (pageBitmap) {
              const x0 = snap(toX(wx + px * page)), y0 = snap(toY(wz + pz * page));
              const x1 = snap(toX(wx + (px + 1) * page)), y1 = snap(toY(wz + (pz + 1) * page));
              const cx0 = Math.max(0, x0), cy0 = Math.max(0, y0);
              const cx1 = Math.min(w, x1), cy1 = Math.min(h, y1);
              if (cx1 > cx0 && cy1 > cy0) {
                const k = pageBitmap.width / (x1 - x0);
                g.drawImage(pageBitmap, (cx0 - x0) * k, (cy0 - y0) * k, (cx1 - cx0) * k, (cy1 - cy0) * k, cx0, cy0, cx1 - cx0, cy1 - cy0);
              }
            } else if (stationary) store.ensureDetail(region.name, px, pz);
          }
        }
        if (prefs.showGrid && bmp && chunkPx >= 5) {
          const left = Math.max(0, x), right = Math.min(w, x + side);
          const top = Math.max(0, y), bottom = Math.min(h, y + side);
          g.strokeStyle = 'rgba(165,195,225,.19)';
          g.lineWidth = 1 / dpr;
          g.beginPath();
          for (let i = Math.max(1, Math.ceil((left - x) / chunkPx)); i < 32 && x + i * chunkPx <= right; i++) {
            const p = snap(x + i * chunkPx) + .5 / dpr;
            g.moveTo(p, top); g.lineTo(p, bottom);
          }
          for (let i = Math.max(1, Math.ceil((top - y) / chunkPx)); i < 32 && y + i * chunkPx <= bottom; i++) {
            const p = snap(y + i * chunkPx) + .5 / dpr;
            g.moveTo(left, p); g.lineTo(right, p);
          }
          g.stroke();
        }
        if (side >= 12 && (prefs.showGrid || region.name === focusRegion)) {
          g.lineWidth = region.name === focusRegion ? 2 : 1 / dpr;
          g.strokeStyle = region.name === focusRegion ? '#86b8ff' : 'rgba(210,225,255,.26)';
          g.strokeRect(sx + .5 / dpr, sy + .5 / dpr, sw - 1 / dpr, sh - 1 / dpr);
        }
        // Draw full filenames when they fit. At far zoom the hover HUD always has the complete range.
        if (prefs.showNames && side >= region.name.length * 7 + 14 && x > -side + 15 && y > -18) {
          g.font = '11px ui-monospace, monospace';
          g.textBaseline = 'top';
          const labelW = region.name.length * 7 + 10;
          g.fillStyle = 'rgba(8,12,20,.78)';
          g.fillRect(x + 4, y + 4, labelW, 17);
          g.fillStyle = tile?.status === 'error' ? '#ff9f9f' : '#e5efff';
          g.fillText(region.name, x + 9, y + 7);
        }
        if (tile && isLoading(tile)) {
          progress.push({ x: Math.min(w - 8, Math.max(8, x + side / 2)), y: Math.min(h - 8, Math.max(8, y + side / 2)), tile });
        }
      }
      // 容器点：只画「该 .mca 已经加载好」的，避免还没下完就先冒出一堆点
      if (prefs.showMarkers && focusRegion && store?.get(focusRegion)?.status === 'ready') {
        for (const c of containers) {
          const x = toX(c.pos[0]), y = toY(c.pos[2]);
          if (x < -4 || y < -4 || x > w + 4 || y > h + 4) continue;
          g.fillStyle = c.kind === 'entity' ? '#7ab7ff' : '#f0b429';
          g.strokeStyle = '#121a22';
          g.lineWidth = 1;
          g.beginPath(); g.arc(x, y, 3, 0, TAU); g.fill(); g.stroke();
        }
      }
      // 队伍领地 / 强加载：合并外轮廓（只画与非本队相邻的那条边）
      // 区块小于 3px 时画外轮廓只会糊成一片，也省掉每帧遍历几千个 claim
      if (prefs.showClaims) {
        const { byTeam, CHUNK_KEY } = live.current.claims;
        // 强加载区块：任何缩放都画成红色（低缩放至少 1px），
        // 这样在 region 总览/缩略图尺度也能一眼看到强加载位置。
        for (const team of byTeam) {
          if (!team.forced.size) continue;
          g.fillStyle = 'rgba(255, 90, 90, 0.45)';
          for (const key of team.forced) {
            const cx = Math.round(key / CHUNK_KEY);
            const cz = key - cx * CHUNK_KEY;
            const x0 = toX(cx * 16), z0 = toY(cz * 16);
            const x1 = toX((cx + 1) * 16), z1 = toY((cz + 1) * 16);
            if (x1 < -2 || z1 < -2 || x0 > w + 2 || z0 > h + 2) continue;
            g.fillRect(x0, z0, Math.max(1, x1 - x0), Math.max(1, z1 - z0));
          }
        }
        if (chunkPx >= 3) {
          const edge = (x0: number, y0: number, x1: number, y1: number) => {
            g.moveTo(x0, y0);
            g.lineTo(x1, y1);
          };
          const outline = (cells: Set<number>, color: string, width: number) => {
            g.strokeStyle = color;
            g.lineWidth = width;
            g.beginPath();
            for (const key of cells) {
              // cz 可能为负：key/K 会略小于 cx，必须四舍五入而不是 floor
              const cx = Math.round(key / CHUNK_KEY);
              const cz = key - cx * CHUNK_KEY;
              const x0 = toX(cx * 16), z0 = toY(cz * 16);
              const x1 = toX((cx + 1) * 16), z1 = toY((cz + 1) * 16);
              if (x1 < -2 || z1 < -2 || x0 > w + 2 || z0 > h + 2) continue;
              if (!cells.has(key - CHUNK_KEY)) edge(x0, z0, x0, z1);
              if (!cells.has(key + CHUNK_KEY)) edge(x1, z0, x1, z1);
              if (!cells.has(key - 1)) edge(x0, z0, x1, z0);
              if (!cells.has(key + 1)) edge(x0, z1, x1, z1);
            }
            g.stroke();
          };
          // 两个框：外框 = 圈地（队伍色），内框 = 圈地里的强加载区块（红色细框）
          for (const team of byTeam) {
            outline(team.cells, team.color, 2);
            if (team.forced.size) outline(team.forced, '#ff5a5a', 1.5);
          }
        }
      }
      const selected = focusRegion ? index.byName.get(focusRegion) : undefined;
      if (selected && chunkPx >= 2) {
        const outline = (i: number, color: string) => {
          g.strokeStyle = color;
          g.lineWidth = 1.5;
          const x = toX(selected.rx * TILE_BLOCKS + (i & 31) * 16);
          const y = toY(selected.rz * TILE_BLOCKS + (i >> 5) * 16);
          g.strokeRect(x, y, chunkPx, chunkPx);
        };
        for (const i of dirtyChunks) outline(i, '#c084fc');
        if (selectedChunk !== null) outline(selectedChunk, '#6fa8ff');
      }
      for (const p of progress) drawProgress(g, p.x, p.y, Math.max(3, Math.min(10, side / 5)), p.tile, time);
      if (progress.some(({ tile }) => tile.status !== 'queued' && !tile.progress)) invalidate();

      const label = scale >= 1 ? `${scale.toFixed(scale >= 8 ? 0 : 1)} px/方块` : `1:${Math.round(1 / scale)}`;
      if (scaleRef.current?.textContent !== label && scaleRef.current) scaleRef.current.textContent = label;
      const p = pointer.current;
      const tip = tipRef.current;
      if (tip && p && !gesture.current?.moved) {
        const { x, z } = screenToWorld(cam, w, h, p.x, p.y);
        const ix = Math.floor(x);
        const iz = Math.floor(z);
        const rx = Math.floor(x / TILE_BLOCKS), rz = Math.floor(z / TILE_BLOCKS);
        const name = `r.${rx}.${rz}.mca`;
        const tile = store?.get(name);
        const coords = `X ${ix} · Z ${iz}`;
        const status = !index.byName.has(name) ? '文件不存在' : tile && isLoading(tile) && tile.progress
          ? `${loadStatus[tile.status]} ${Math.round(tile.progress * 100)}%` : loadStatus[tile?.status ?? 'idle'];
        const key = `${name}|${coords}|${status}`;
        if (key !== lastTip) {
          lastTip = key;
          tipNameRef.current!.textContent = name;
          tipCoordsRef.current!.textContent = coords;
          tipStatusRef.current!.textContent = `${status} · X ${rx * TILE_BLOCKS}…${(rx + 1) * TILE_BLOCKS - 1} / Z ${rz * TILE_BLOCKS}…${(rz + 1) * TILE_BLOCKS - 1}`;
          live.current.onHoverCoord?.({ x: ix, y: null, z: iz });
        }
        tip.hidden = false;
        tip.style.transform = `translate(${Math.max(0, Math.min(p.x + 14, w - 325))}px, ${Math.max(0, Math.min(p.y + 14, h - 70))}px)`;
      } else if (tip) {
        if (lastTip !== '') {
          lastTip = '';
          live.current.onHoverCoord?.(null);
        }
        tip.hidden = true;
      }
    }

    const wheel = (e: WheelEvent) => {
      if (!e.deltaY) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? size.current.h : 1;
      const delta = Math.max(-180, Math.min(180, e.deltaY * unit));
      const scale = clampScale((zoom.current?.scale ?? camera.current.scale) * Math.exp(-delta * .0025));
      if (scale === (zoom.current?.scale ?? camera.current.scale)) return;
      const p = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      pointer.current = p;
      zoom.current = { ...p, scale };
      invalidate();
    };
    requestFrame.current = invalidate;
    applyCamera.current = commit;
    settle.current = postponeAuto;
    el.addEventListener('wheel', wheel, { passive: false });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => {
      if (raf !== null) cancelAnimationFrame(raf);
      window.clearTimeout(autoTimer);
      el.removeEventListener('wheel', wheel);
      ro.disconnect();
      requestFrame.current = settle.current = () => undefined;
      // Allow external focus/edits while hidden; the retained camera is drawn at reactivation.
      applyCamera.current = (next) => {
        camera.current = next;
        live.current.onViewChange({ zoom: next.scale, pan: { x: next.focusX, y: next.focusZ }, step: 1 });
      };
      zoom.current = null;
      gesture.current = null;
      pointer.current = null;
      el.classList.remove('dragging');
      if (tipRef.current) tipRef.current.hidden = true;
    };
  }, [active]);

  useEffect(() => {
    if (!store || !active) return;
    let timer: number | undefined;
    const publish = () => {
      timer = undefined;
      const { ready, loading, failed } = store.stats();
      setCounts((prev) => prev.ready === ready && prev.loading === loading && prev.failed === failed ? prev : { ready, loading, failed });
    };
    publish();
    const unsubscribe = store.subscribe(() => {
      requestFrame.current();
      timer ??= window.setTimeout(publish, 120);
    });
    requestFrame.current();
    settle.current();
    return () => { unsubscribe(); window.clearTimeout(timer); };
  }, [store, active]);
  useEffect(() => { settle.current(); }, [prefs.autoDownload]);

  // 自动化/调试钩子：验收脚本用它读相机与瓦片状态（不参与渲染）。
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__mapView = {
      camera: () => ({ ...camera.current }),
      size: () => ({ ...size.current }),
      store: () => store,
      detail: (name: string, px: number, pz: number) => !!store?.getDetail(name, px, pz),
      setCamera: (x: number, z: number, scale: number) => applyCamera.current(centerOn(camera.current, x, z, scale)),
      claims: () => ({
        teams: live.current.claims.byTeam.length,
        forced: live.current.claims.byTeam.reduce((n, t) => n + t.forced.size, 0),
        shapes: live.current.claims.byTeam.map((t) => ({ id: t.id, all: t.cells.size, forced: t.forced.size })),
        prefs: live.current.prefs,
      }),
    };
  }, [store]);

  // 当前选中的 .mca 立即加载（单击色块 / 左栏选择都走这里）：只下这一个文件，不做整屏批量下载。
  useEffect(() => {
    if (!store || !focusRegion) return;
    if (store.get(focusRegion)?.status === 'idle') store.ensure(focusRegion, 5000);
  }, [store, focusRegion]);

  // Sidebar selection can bring a region into view; clicking a visible map tile never recenters it.
  useLayoutEffect(() => {
    const { w, h } = size.current;
    if (!fitted.current || !w || !h || lastRegion.current === focusRegion) return;
    lastRegion.current = focusRegion;
    const region = focusRegion ? index.byName.get(focusRegion) : undefined;
    if (!region) return;
    const v = viewRect(camera.current, w, h);
    const x = region.rx * TILE_BLOCKS, z = region.rz * TILE_BLOCKS;
    if (x > v.x1 || x + TILE_BLOCKS < v.x0 || z > v.z1 || z + TILE_BLOCKS < v.z0) {
      applyCamera.current(centerOn(camera.current, x + TILE_BLOCKS / 2, z + TILE_BLOCKS / 2));
    }
  }, [focusRegion, index, active]);
  useLayoutEffect(() => {
    if (!focus || !fitted.current || focus.nonce === focusNonce.current) return;
    focusNonce.current = focus.nonce;
    applyCamera.current(centerOn(camera.current, focus.x, focus.z, focus.zoom ?? Math.max(camera.current.scale, 4)));
  }, [focus, active]);

  useEffect(() => {
    if (!fit || fit.nonce === lastFit.current) return;
    lastFit.current = fit.nonce;
    const subset = fit.names.map((n) => index.byName.get(n)).filter((r): r is NonNullable<typeof r> => !!r);
    const { w, h } = size.current;
    if (!subset.length || !w || !h) return;
    applyCamera.current(fitRegions(subset, w, h));
  }, [fit, index]);

  useEffect(() => {
    if (!store || !refresh || refresh.nonce === lastRefresh.current) return;
    lastRefresh.current = refresh.nonce;
    // 只重烘被编辑到的 .mca；invalidate=false 保留会话内未落盘的改动（core 已读 session 覆盖层）。
    for (const name of refresh.names) {
      if (store.get(name)?.status === 'ready') void store.reload(name, false);
    }
  }, [refresh, store]);

  function point(e: { clientX: number; clientY: number; currentTarget: HTMLElement }): Point {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function down(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 && e.button !== 1) return;
    const p = point(e);
    if (!gesture.current) {
      suppressClick.current = false;
      gesture.current = { points: new Map(), origin: p, moved: false };
    }
    gesture.current.points.set(e.pointerId, p);
    zoom.current = null;
    if (gesture.current.points.size > 1) gesture.current.moved = true;
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: React.PointerEvent<HTMLDivElement>) {
    const p = point(e);
    pointer.current = p;
    const d = gesture.current;
    const prev = d?.points.get(e.pointerId);
    if (d && prev) {
      const other = [...d.points].find(([id]) => id !== e.pointerId)?.[1];
      if (other) {
        const oldDistance = Math.hypot(prev.x - other.x, prev.y - other.y);
        const newDistance = Math.hypot(p.x - other.x, p.y - other.y);
        const { w, h } = size.current;
        const scaled = zoomAt(camera.current, w, h, (prev.x + other.x) / 2, (prev.y + other.y) / 2, newDistance / Math.max(1, oldDistance));
        applyCamera.current(panBy(scaled, (p.x - prev.x) / 2, (p.y - prev.y) / 2));
      } else if (d.moved || Math.hypot(p.x - d.origin.x, p.y - d.origin.y) > 3) {
        const from = d.moved ? prev : d.origin;
        d.moved = true;
        applyCamera.current(panBy(camera.current, p.x - from.x, p.y - from.y));
      }
      d.points.set(e.pointerId, p);
      if (d.moved) e.currentTarget.classList.add('dragging');
    }
    requestFrame.current();
  }
  function up(e: React.PointerEvent<HTMLDivElement>) {
    const d = gesture.current;
    if (!d?.points.delete(e.pointerId) || d.points.size) return;
    suppressClick.current = d.moved;
    gesture.current = null;
    if (e.pointerType !== 'mouse') pointer.current = null;
    e.currentTarget.classList.remove('dragging');
    settle.current();
    requestFrame.current();
  }
  function click(e: React.MouseEvent<HTMLDivElement>) {
    if (suppressClick.current || !store) return;
    const p = point(e);
    const { w, h } = size.current;
    const { x, z } = screenToWorld(camera.current, w, h, p.x, p.y);
    const r = index.at(x, z);
    if (!r) return;
    const tile = store.get(r.name);
    if (tile?.status === 'ready') {
      const i = (Math.floor(x / 16) & 31) + (Math.floor(z / 16) & 31) * 32;
      onSelectChunk(r.name, i);
    } else if (tile?.status === 'error') void store.reload(r.name);
    else store.ensure(r.name, 5000);
  }
  const zoomCenter = (factor: number) => {
    const { w, h } = size.current;
    zoom.current = { x: w / 2, y: h / 2, scale: clampScale((zoom.current?.scale ?? camera.current.scale) * factor) };
    requestFrame.current();
  };
  const reloadVisible = () => {
    for (const r of index.visible(camera.current, size.current.w, size.current.h)) {
      const tile = store?.get(r.name);
      if (tile?.status === 'ready' || tile?.status === 'error') void store?.reload(r.name);
    }
  };

  return (
    <div className="map-view map2">
      <div className="map-toolbar">
        <button className="tiny" onClick={() => zoomCenter(1 / 1.5)} title="缩小">－</button>
        <button className="tiny" onClick={() => zoomCenter(1.5)} title="放大">＋</button>
        <span className="mono hint map-scale" ref={scaleRef} title="每方块对应的屏幕像素" />
        <button className="tiny" onClick={() => applyCamera.current(fitRegions(manifest, size.current.w, size.current.h))} title="查看当前维度所有 .mca 文件">全图</button>
        <button className="tiny" onClick={() => applyCamera.current({ ...camera.current, scale: 1 })} title="1 方块 = 1 像素">1:1</button>
        {([
          ['showGrid', '区块线'], ['showNames', '文件名'], ['showClaims', '领地'], ['showMarkers', '容器点'], ['autoDownload', '自动下载'],
        ] as const).map(([key, title]) => (
          <label className="hint" key={key}><input type="checkbox" checked={prefs[key]} onChange={(e) => setPrefs({ ...prefs, [key]: e.target.checked })} /> {title}</label>
        ))}
        <div style={{ flex: 1 }} />
        <span className="mono hint" title="可用地形 / 该维度的 .mca 总数">
          瓦片 {counts.ready}/{manifest.length}{counts.loading ? ` · 加载中 ${counts.loading}` : ''}{counts.failed ? ` · 失败 ${counts.failed}` : ''}
        </span>
        {focusRegion && store?.get(focusRegion) && <button className="tiny" onClick={() => void store.reload(focusRegion)}>重下当前</button>}
        {!!(counts.ready || counts.failed) && <button className="tiny" onClick={reloadVisible}>重下视野</button>}
      </div>
      <div className="map-canvas-wrap map2-wrap" ref={wrapRef}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}
        onPointerLeave={() => { pointer.current = null; requestFrame.current(); }} onClick={click}>
        <canvas ref={canvasRef} className="map-canvas map2-canvas" aria-label="MCA 世界地图" />
        <div className="jade map-pointer-info" ref={tipRef} hidden>
          <div className="jade-name mono" ref={tipNameRef} />
          <div className="jade-id mono" ref={tipCoordsRef} />
          <div className="jade-meta mono" ref={tipStatusRef} />
        </div>
      </div>
      <div className="map-legend">
        <span className="legend-item"><i style={{ background: '#39445a' }} /> 未加载</span>
        <span className="legend-item"><i style={{ background: '#5fd39a' }} /> 已渲染</span>
        <span className="legend-item"><i style={{ background: '#f0b429' }} /> 容器</span>
        <span className="hint">滚轮 / 双指缩放 · 拖动平移 · 单击色块加载 .mca · 继续放大看方块材质</span>
      </div>
    </div>
  );
}
