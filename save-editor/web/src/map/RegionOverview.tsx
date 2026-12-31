/**
 * 远程 region 总览：不是文件列表，而是按世界坐标平铺的 .mca 方格。
 *
 * 每个方格 = 一个 region，颜色 = 文件名 hash；点击某一格才加载那一个 .mca
 * （远程模式不会为了看地图预下载整个世界）。缩放后可以看到文件名。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { RegionInfo } from '../types';
import { regionCss } from './region-color';

const CELL = 64;

function fmtSize(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB`;
}

export function RegionOverview({
  regions,
  selected,
  dirtyChunks,
  remote,
  busy,
  onPick,
}: {
  regions: RegionInfo[];
  selected: string | null;
  dirtyChunks: number[];
  remote: boolean;
  busy: boolean;
  /** 第二个参数：当前总览的「每方块屏幕像素」，用来让地图以同样比例接上，不跳变 */
  onPick: (name: string, pxPerBlock?: number) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ x: number; y: number; px: number; py: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [filter, setFilter] = useState('');
  const [hover, setHover] = useState<{ mx: number; my: number; rx: number; rz: number; region: RegionInfo | null } | null>(null);
  const regionByName = useMemo(() => new Map(regions.map((r) => [r.name, r])), [regions]);
  const [fittedKey, setFittedKey] = useState('');


  const bounds = useMemo(() => {
    if (!regions.length) return { minRx: 0, minRz: 0, cols: 1, rows: 1 };
    let minRx = Infinity;
    let maxRx = -Infinity;
    let minRz = Infinity;
    let maxRz = -Infinity;
    for (const r of regions) {
      minRx = Math.min(minRx, r.rx);
      maxRx = Math.max(maxRx, r.rx);
      minRz = Math.min(minRz, r.rz);
      maxRz = Math.max(maxRz, r.rz);
    }
    return { minRx, minRz, cols: maxRx - minRx + 1, rows: maxRz - minRz + 1 };
  }, [regions]);

  // 首次/换维度自动适配窗口
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const key = `${bounds.minRx},${bounds.minRz},${bounds.cols},${bounds.rows}`;
    if (fittedKey === key) return;
    const fit = () => {
      const w = Math.max(80, el.clientWidth - 8);
      const h = Math.max(80, el.clientHeight - 8);
      const z = Math.min(w / (bounds.cols * CELL), h / (bounds.rows * CELL)) * 0.96;
      setZoom(Math.max(0.02, Math.min(6, z)));
      setPan({ x: 0, y: 0 });
      setFittedKey(key);
    };
    fit();
    const ro = new ResizeObserver(() => {
      if (!fittedKey || fittedKey !== key) fit();
    });
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bounds, fittedKey]);

  const match = (r: RegionInfo) => {
    const q = filter.trim().toLowerCase();
    return !q || r.name.toLowerCase().includes(q);
  };
  const hits = useMemo(() => regions.filter(match), [regions, filter]);
  const fmtTime = (ms?: number | null) =>
    ms ? new Date(ms).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';

  const fitView = () => {
    const el = wrapRef.current;
    if (!el) return;
    const w = Math.max(80, el.clientWidth - 8);
    const h = Math.max(80, el.clientHeight - 8);
    setZoom(Math.max(0.02, Math.min(6, Math.min(w / (bounds.cols * CELL), h / (bounds.rows * CELL)) * 0.96)));
    setPan({ x: 0, y: 0 });
  };

  const zoomAt = (factor: number, clientX?: number, clientY?: number) => {
    const stage = stageRef.current;
    if (!stage) return;
    const z2 = Math.max(0.02, Math.min(4, zoom * factor));
    if (Math.abs(z2 - zoom) < 1e-4) return;
    const rect = stage.getBoundingClientRect();
    if (clientX === undefined || clientY === undefined) {
      setZoom(z2);
      return;
    }
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const C = (bounds.cols * CELL) / 2;
    const D = (bounds.rows * CELL) / 2;
    // sx = center + (p - C) * zoom + pan
    const px = (clientX - centerX - pan.x) / zoom + C;
    const py = (clientY - centerY - pan.y) / zoom + D;
    setZoom(z2);
    setPan({ x: clientX - centerX - (px - C) * z2, y: clientY - centerY - (py - D) * z2 });
  };

  const cellPx = CELL * zoom;
  const pxPerBlock = cellPx / 512;
  const showName = cellPx >= 78;
  const showCoords = cellPx >= 14;

  return (
    <div className="region-board-wrap">
      <div className="region-board-head">
        <span className="hint">
          {regions.length} 个 region · {remote ? '远程按需' : ''}
        </span>
        <input
          type="text"
          placeholder="筛选 region 文件名，回车打开第一个匹配…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && hits[0]) onPick(hits[0].name, pxPerBlock);
          }}
        />
        <span className="hint">
          {filter ? `${hits.length} 个匹配` : '点击方格才加载该 region，不会拉整世界'}
        </span>
        <button className="tiny" onClick={fitView} title="缩放到全部 region">
          适配
        </button>
        <button className="tiny" onClick={() => zoomAt(1.4)} title="放大">
          ＋
        </button>
        <button className="tiny" onClick={() => zoomAt(1 / 1.4)} title="缩小">
          －
        </button>
      </div>
      <div
        className="region-board"
        ref={wrapRef}
        onPointerMove={(e) => {
          const d = dragRef.current;
          if (d) {
            if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 4) d.moved = true;
            if (d.moved) {
              suppressClick.current = true;
              setPan({ x: d.px + e.clientX - d.x, y: d.py + e.clientY - d.y });
            }
          }
          const stage = stageRef.current;
          const wrap = wrapRef.current;
          if (!stage || !wrap) return;
          const sr = stage.getBoundingClientRect();
          const wr = wrap.getBoundingClientRect();
          if (!sr.width || !sr.height) return;
          const cw = sr.width / bounds.cols;
          const ch = sr.height / bounds.rows;
          const rx2 = bounds.minRx + Math.floor((e.clientX - sr.left) / cw);
          const rz2 = bounds.minRz + Math.floor((e.clientY - sr.top) / ch);
          const name = `r.${rx2}.${rz2}.mca`;
          setHover({
            mx: e.clientX - wr.left,
            my: e.clientY - wr.top,
            rx: rx2,
            rz: rz2,
            region: regionByName.get(name) ?? null,
          });
        }}
        onPointerLeave={() => setHover(null)}
        onWheel={(e) => {
          zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX, e.clientY);
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 && e.button !== 1) return;
          // 每次新手势都清掉“这是拖拽不是点击”：否则平移一次后，
          // 下一次真正的点击会被当成拖拽尾巴吞掉（看起来要点两下才打开）
          suppressClick.current = false;
          dragRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y, moved: false };
        }}
        onPointerUp={() => {
          dragRef.current = null;
        }}
        onPointerCancel={() => {
          dragRef.current = null;
        }}
        style={{
          backgroundImage:
            'linear-gradient(rgba(130,160,200,0.10) 1px, transparent 1px), linear-gradient(90deg, rgba(130,160,200,0.10) 1px, transparent 1px)',
          backgroundSize: `${CELL * zoom}px ${CELL * zoom}px`,
          backgroundPosition: `calc(50% + ${pan.x}px) calc(50% + ${pan.y}px)`,
        }}
      >
        <div
          className="region-board-stage"
          ref={stageRef}
          style={{
            width: bounds.cols * CELL,
            height: bounds.rows * CELL,
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          }}
        >
          {regions.map((r) => {
            const hit = match(r);
            const dim = filter && !hit;
            return (
              <button
                key={r.name}
                className={`region-board-tile ${selected === r.name ? 'active' : ''} ${dim ? 'dim' : ''}`}
                style={{
                  left: (r.rx - bounds.minRx) * CELL,
                  top: (r.rz - bounds.minRz) * CELL,
                  width: CELL - 2,
                  height: CELL - 2,
                  background: regionCss(r.rx, r.rz, true),
                }}
                title={`${r.name} · ${fmtSize(r.sizeBytes)} · ${r.chunks} 区块${selected === r.name && dirtyChunks.length ? ` · ${dirtyChunks.length} 脏` : ''}`}
                disabled={busy && selected !== r.name}
                onClick={() => {
                  if (suppressClick.current) {
                    suppressClick.current = false;
                    return;
                  }
                  onPick(r.name, pxPerBlock);
                }}
              >
                {showName ? (
                  <span className="rb-name" style={{ fontSize: 10 / zoom }}>
                    {r.name}
                  </span>
                ) : showCoords ? (
                  <span className="rb-coord" style={{ fontSize: 9 / zoom }}>
                    {r.rx},{r.rz}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        {hover ? (
          <div
            className="region-board-tip mono"
            style={{
              left: Math.min(hover.mx + 14, (wrapRef.current?.clientWidth ?? 600) - 230),
              top: Math.min(hover.my + 14, (wrapRef.current?.clientHeight ?? 400) - 80),
              bottom: 'auto',
            }}
          >
            <div style={{ color: 'var(--text)', marginBottom: 2 }}>r.{hover.rx}.{hover.rz}.mca</div>
            <div>
              X {hover.rx * 512}..{hover.rx * 512 + 511} · Z {hover.rz * 512}..{hover.rz * 512 + 511}
            </div>
            {hover.region ? (
              <div>
                {fmtSize(hover.region.sizeBytes)} · {hover.region.chunks} 区块
                {hover.region.mtimeMs ? ` · ${fmtTime(hover.region.mtimeMs)}` : ''}
              </div>
            ) : (
              <div style={{ color: 'var(--text-faint)' }}>该 .mca 不存在（空白区域）</div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
