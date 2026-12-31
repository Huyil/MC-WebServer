/**
 * 低缩放时的 .mca 总览：把当前 region 周围的方块按世界坐标铺成网格，
 * 有文件的显示文件名，点一下切过去（远程模式即按需下载）。
 *
 * 它不参与地图的 zoom/pan 变换，而是固定铺满地图区域，
 * 这样「缩小 → 看到附近 mca 的名字方块 → 点开 → 放大回像素图」是连续的。
 */
import { useMemo } from 'react';
import type { RegionInfo } from '../types';

function hash32(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function regionColor(rx: number, rz: number): string {
  const h = hash32(`r.${rx}.${rz}.mca`);
  const hue = h % 360;
  return `hsl(${hue} 42% 34%)`;
}

export function RegionGrid({
  regions,
  rx,
  rz,
  onPick,
  span = 7,
}: {
  regions: RegionInfo[];
  rx: number;
  rz: number;
  onPick: (name: string) => void;
  /** 每边显示多少个 region（奇数，当前 region 居中） */
  span?: number;
}) {
  const half = Math.floor(span / 2);
  const existing = useMemo(() => new Set(regions.map((r) => r.name)), [regions]);
  const cells = useMemo(() => {
    const out: { rx: number; rz: number; name: string; exists: boolean }[] = [];
    for (let dz = -half; dz <= half; dz++) {
      for (let dx = -half; dx <= half; dx++) {
        const cx = rx + dx;
        const cz = rz + dz;
        const name = `r.${cx}.${cz}.mca`;
        out.push({ rx: cx, rz: cz, name, exists: existing.has(name) });
      }
    }
    return out;
  }, [rx, rz, half, existing]);

  return (
    <div className="region-grid-overlay">
      <div className="region-grid-head">
        <span className="hint">
          已缩到 .mca 总览 · 点方块打开（当前 <b className="mono">r.{rx}.{rz}.mca</b>）
        </span>
      </div>
      <div className="region-grid-body" style={{ gridTemplateColumns: `repeat(${span}, 1fr)` }}>
        {cells.map((c) => {
          const current = c.rx === rx && c.rz === rz;
          return (
            <button
              key={c.name}
              className={`region-cell${current ? ' current' : ''}${c.exists ? '' : ' missing'}`}
              style={c.exists ? { background: regionColor(c.rx, c.rz) } : undefined}
              title={c.exists ? c.name : `${c.name}（该维度没有这个文件）`}
              disabled={!c.exists}
              onClick={() => c.exists && !current && onPick(c.name)}
            >
              <span className="mono">{c.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
