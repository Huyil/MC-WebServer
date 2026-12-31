/**
 * 物品图标：优先用内容包图集；找不到材质时按 id 哈希成**稳定色块**，
 * 这样相邻两个都没材质的物品也能一眼区分（用户明确要求）。
 */
import { useEffect, useState } from 'react';
import type { IconAtlasMeta } from '../types';
import { ensurePackBase, onPackBaseChange, packUrl } from '../pack/pack-base';

let atlasPromise: Promise<IconAtlasMeta | null> | null = null;
let atlasCache: IconAtlasMeta | null = null;
const subscribers = new Set<(m: IconAtlasMeta | null) => void>();

export function loadAtlas(): Promise<IconAtlasMeta | null> {
  if (!atlasPromise) {
    // 先确定素材版本目录，否则会先去 /pack/icons.json（已不存在）吃一个 404
    atlasPromise = ensurePackBase()
      .then(() => fetch(packUrl('icons.json'), { cache: 'no-cache' }))
      .then((r) => (r.ok ? (r.json() as Promise<IconAtlasMeta>) : null))
      .then((meta) => {
        atlasCache = meta;
        for (const fn of subscribers) fn(meta);
        return meta;
      })
      .catch(() => null);
  }
  return atlasPromise;
}

// 切到别的 MC 版本时（素材目录变了）要丢掉旧图集重新读
onPackBaseChange(() => {
  atlasPromise = null;
  atlasCache = null;
  void loadAtlas();
});

export function useAtlas(): IconAtlasMeta | null {
  const [meta, setMeta] = useState<IconAtlasMeta | null>(atlasCache);
  useEffect(() => {
    if (atlasCache) {
      setMeta(atlasCache);
      return;
    }
    subscribers.add(setMeta);
    void loadAtlas();
    return () => {
      subscribers.delete(setMeta);
    };
  }, []);
  return meta;
}

/** 32 位 FNV-1a：给 id 一个稳定哈希。 */
function hashId(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const HUES = 360;
export function colorForId(id: string): { background: string; hue: number } {
  const h = hashId(id);
  const hue = h % HUES;
  // 色相分散 + 明度按高位微调，避免相邻哈希颜色过于接近
  const sat = 58 + (h >>> 9) % 22;
  const light = 46 + (h >>> 17) % 16;
  return { background: `hsl(${hue} ${sat}% ${light}%)`, hue };
}

/**
 * 从 id 里取标记文字（比纯色块更好认）。
 *
 * 优先用物品名部分（`ae2lt:pigmee_fumo` → `PF`），因为同一个模组的物品
 * 前半段常常相同（`vector_operator_empty` / `vector_operator_basic`），
 * 只取首字母会撞车。
 */
export function initialsOf(id: string): string {
  const path = id.includes(':') ? id.slice(id.indexOf(':') + 1) : id;
  const parts = path.split(/[_/.\-]+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  // 取「最有辨识度」的两段：跳过 vector/operator 这类通用前缀太长的，取后两段
  const tail = parts.length >= 2 ? parts.slice(-2) : parts;
  return (tail[0][0] + (tail[1]?.[0] ?? tail[0][1] ?? '')).toUpperCase();
}

/** 模组命名空间（色块右下角小字，帮助判断是哪个模组的物品）。 */
export function modOf(id: string): string {
  const ns = id.includes(':') ? id.slice(0, id.indexOf(':')) : '';
  // minecraft 太常见，不显示
  if (!ns || ns === 'minecraft') return '';
  return ns.length > 8 ? ns.slice(0, 7) : ns;
}

export function ItemIcon({
  id,
  size = 32,
  title,
  className = '',
}: {
  id: string | null | undefined;
  size?: number;
  title?: string;
  className?: string;
}) {
  const atlas = useAtlas();
  if (!id) return <span className={`item-icon ${className}`} style={{ width: size, height: size }} />;
  const slot = atlas?.icons?.[id];
  if (atlas && slot) {
    // icons.json 里的 x/y 是图集里的**像素坐标**（build-icons 写入 ox/oy），不要再乘 cell
    const scale = size / atlas.tile;
    return (
      <span
        className={`item-icon ${className}`}
        title={title ?? id}
        style={{
          width: size,
          height: size,
          // 图集 URL 带 icons.json 的版本号：换图标后旧缓存自动失效
          backgroundImage: `url(${packUrl(`icons-${slot.a}.png`)}?v=${atlas.version})`,
          backgroundPosition: `-${slot.x * scale}px -${slot.y * scale}px`,
          backgroundSize: `${atlas.size * scale}px ${atlas.size * scale}px`,
          backgroundRepeat: 'no-repeat',
          imageRendering: 'pixelated',
        }}
      />
    );
  }
  const { background } = colorForId(id);
  const mod = modOf(id);
  return (
    <span
      className={`item-icon color-block ${className}`}
      title={title ?? `${id}（内容包缺材质，按 id 哈希显示）`}
      style={{ width: size, height: size, background, fontSize: Math.max(7, size * 0.34) }}
    >
      {initialsOf(id)}
      {mod && size >= 22 ? <span className="icon-mod">{mod}</span> : null}
    </span>
  );
}

/** 列表里的迷你图标 + 数量。 */
export function MiniItem({ id, count, size = 16, name }: { id: string; count: number; size?: number; name?: string }) {
  return (
    <span className="mini-icon" title={name ? `${name} ×${count}` : `${id} ×${count}`}>
      <ItemIcon id={id} size={size} />
      {count > 1 ? <span>×{count}</span> : null}
    </span>
  );
}
