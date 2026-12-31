/**
 * 方块等距预览（Canvas 2D）。
 *
 * 用途：方块 NBT 编辑界面里「这个方块长什么样」——编辑箱子/告示牌/机器时
 * 能一眼确认改的是哪个方块，避免 NBT 改错对象。
 *
 * 为什么不用 Three.js：NBT 弹窗里只需要一个静态小图，拉 three（500KB+）
 * 和初始化 WebGL 代价太大。这里直接按内容包的 `blocks.json` 画等距立方体：
 *  - 普通方块：顶面 + 左右两个侧面，取各自材质的平均色再按朝向打光；
 *  - 十字模型（花草）：画两片交叉的贴图；
 *  - 多元素模型（台阶/楼梯/栅栏）：按 elements 的 from/to 逐个画盒子。
 *
 * 材质来源：`/pack/atlas.png`（内容包方块图集）+ `/api/render/assets` 给的矩形。
 */
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { loadAtlasImage, averageTextureColor, parseTint } from '../map/colors';
import type { MeshAssets } from '../three/mesher';
import { colorForId, initialsOf } from './ItemIcon';

interface Box {
  from: [number, number, number];
  to: [number, number, number];
  faces?: Record<string, { texture: string }>;
}

/** 等距投影：把方块坐标 (x,y,z) 映射到屏幕。 */
function project(x: number, y: number, z: number, scale: number, cx: number, cy: number) {
  // 标准等距：x 向右下、z 向左下、y 向上
  const sx = cx + (x - z) * scale * 0.866;
  const sy = cy + (x + z) * scale * 0.5 - y * scale;
  return { x: sx, y: sy };
}

/** 按面朝向做简单光照，让立方体有立体感。 */
const FACE_SHADE: Record<string, number> = {
  up: 1.0,
  down: 0.42,
  north: 0.82,
  south: 0.62,
  east: 0.72,
  west: 0.9,
};

function shade(rgb: [number, number, number], k: number): string {
  return `rgb(${Math.round(rgb[0] * k)},${Math.round(rgb[1] * k)},${Math.round(rgb[2] * k)})`;
}

/** 取某个面用的材质 key（和 3D 渲染保持同一套优先级）。 */
function faceTexture(visual: MeshAssets['blocks'][string] | undefined, face: string): string | null {
  if (!visual) return null;
  if (visual.cross) return visual.faces?.side ?? visual.faces?.top ?? visual.faces?.north ?? null;
  return visual.faces?.[face] ?? visual.faces?.top ?? visual.faces?.side ?? visual.faces?.north ?? null;
}

export function BlockPreview({
  id,
  size = 148,
  className = '',
}: {
  id: string;
  size?: number;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let alive = true;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    (async () => {
      // 先探一下有没有这个方块，缺就显示占位（而不是留一张空白 canvas）
      let probe: MeshAssets | null = null;
      try {
        probe = (await api.renderAssets([id])) as unknown as MeshAssets;
      } catch {
        probe = null;
      }
      if (!alive) return;
      if (!probe?.blocks?.[id]) {
        setMissing(true);
        setError(null);
        return;
      }
      setMissing(false);
      await paintBlockPreview(canvas, id, size);
    })().catch((err) => {
      if (alive) setError((err as Error).message);
    });

    return () => {
      alive = false;
    };
  }, [id, size]);

  if (missing) {
    // 内容包没有这个方块：用品红色块 + id 缩写，明确表示「缺材质」而不是空白
    const { background } = colorForId(id);
    return (
      <div
        className={`block-preview missing ${className}`}
        style={{ width: size, height: size, background: '#12161d' }}
        title={`内容包里没有 ${id} 的模型/材质`}
      >
        <span className="block-preview-fallback" style={{ background }}>
          {initialsOf(id)}
        </span>
        <span className="block-preview-note">内容包无此方块</span>
      </div>
    );
  }

  return (
    <div className={`block-preview ${className}`} style={{ width: size, height: size }} title={id}>
      <canvas ref={canvasRef} style={{ width: size, height: size }} />
      {error ? <span className="block-preview-note">{error}</span> : null}
    </div>
  );
}


/**
 * 把方块画到已有 canvas 上（供自动化测试与「批量预览」复用）。
 * 与组件内部逻辑一致，只是不创建 DOM。
 */
export async function paintBlockPreview(canvas: HTMLCanvasElement, id: string, size: number): Promise<boolean> {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(size * dpr);
  canvas.height = Math.round(size * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);

  let assets: MeshAssets | null = null;
  try {
    assets = (await api.renderAssets([id])) as unknown as MeshAssets;
  } catch {
    return false;
  }
  const visual = assets?.blocks?.[id];
  if (!visual) return false;
  const img = assets?.atlasUrl ? await loadAtlasImage(assets.atlasUrl).catch(() => null) : null;
  const texCache = new Map<string, [number, number, number]>();
  const colorOf = (key: string | null): [number, number, number] => {
    if (!key || !img || !assets) return [150, 150, 150];
    const hit = texCache.get(key);
    if (hit) return hit;
    const rect = assets.textures[key];
    const c = rect ? averageTextureColor(img, rect) : ([150, 150, 150] as [number, number, number]);
    texCache.set(key, c);
    return c;
  };
  const tint = parseTint(visual.tint);
  const tinted = (c: [number, number, number]): [number, number, number] => [c[0] * tint[0], c[1] * tint[1], c[2] * tint[2]];
  const pad = 10;
  const scale = (size - pad * 2) / 3.1;
  const cx = size / 2;
  const cy = size * 0.58;

  const quad = (pts: { x: number; y: number }[], fill: string) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    ctx.fill();
  };

  const drawBox = (box: Box) => {
    const [x0, y0, z0] = box.from.map((v) => v / 16) as [number, number, number];
    const [x1, y1, z1] = box.to.map((v) => v / 16) as [number, number, number];
    const topTex = box.faces?.up?.texture ?? faceTexture(visual, 'up');
    if (topTex) {
      const c = tinted(colorOf(topTex));
      quad(
        [
          project(x0, y1, z0, scale, cx, cy),
          project(x1, y1, z0, scale, cx, cy),
          project(x1, y1, z1, scale, cx, cy),
          project(x0, y1, z1, scale, cx, cy),
        ],
        shade(c, FACE_SHADE.up),
      );
    }
    const southTex = box.faces?.south?.texture ?? faceTexture(visual, 'south');
    if (southTex) {
      const c = tinted(colorOf(southTex));
      quad(
        [
          project(x0, y1, z1, scale, cx, cy),
          project(x1, y1, z1, scale, cx, cy),
          project(x1, y0, z1, scale, cx, cy),
          project(x0, y0, z1, scale, cx, cy),
        ],
        shade(c, FACE_SHADE.south),
      );
    }
    const eastTex = box.faces?.east?.texture ?? faceTexture(visual, 'east');
    if (eastTex) {
      const c = tinted(colorOf(eastTex));
      quad(
        [
          project(x1, y1, z0, scale, cx, cy),
          project(x1, y1, z1, scale, cx, cy),
          project(x1, y0, z1, scale, cx, cy),
          project(x1, y0, z0, scale, cx, cy),
        ],
        shade(c, FACE_SHADE.east),
      );
    }
  };

  if (visual.cross) {
    const c = tinted(colorOf(faceTexture(visual, 'north')));
    ctx.strokeStyle = shade(c, 0.9);
    ctx.lineWidth = Math.max(2, scale * 0.16);
    ctx.lineCap = 'round';
    const a = project(0.2, 0, 0.2, scale, cx, cy);
    const b = project(0.8, 1, 0.8, scale, cx, cy);
    const d = project(0.8, 0, 0.2, scale, cx, cy);
    const e = project(0.2, 1, 0.8, scale, cx, cy);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.moveTo(d.x, d.y);
    ctx.lineTo(e.x, e.y);
    ctx.stroke();
  } else if (visual.elements?.length) {
    for (const el of visual.elements) drawBox(el as unknown as Box);
  } else {
    drawBox({ from: [0, 0, 0], to: [16, 16, 16] });
  }
  return true;
}
