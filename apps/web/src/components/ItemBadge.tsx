import { useEffect, useState } from 'react';
import type { ItemStack } from '@wmp/protocol';
import { useGameStore } from '../store/gameStore';
import { clientAssets } from '../lib/assets';
import { getLocalizedName } from '../lib/i18n';
import { showItemTooltip, moveItemTooltip, hideItemTooltip } from './ItemTooltip';

export function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.floor(n / 1000)}k`;
  if (n >= 1_000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function colorForId(id: string, fallback?: string): string {
  if (fallback) return fallback;
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 360;
  return `hsl(${h}, 52%, 48%)`;
}

const missingOverrideIcons = new Set<string>();
const missingLiveIcons = new Set<string>();

export function ItemBadge({
  id,
  size = 32,
  stack,
  count,
  hint,
  disableTooltip = false,
  disableScale = false,
}: {
  id: string;
  size?: number;
  stack?: ItemStack | null;
  count?: number;
  hint?: string;
  disableTooltip?: boolean;
  disableScale?: boolean;
}) {
  const def = useGameStore((s) => s.itemMap.get(id));
  const assetVersion = useGameStore((s) => s.assetVersion);
  const iconScale = useGameStore((s) => s.iconScale);
  const pattern = stack?.pattern;
  const effectiveId = pattern?.primaryOutput ? pattern.primaryOutput : id;
  const [overrideFailed, setOverrideFailed] = useState(() => missingOverrideIcons.has(effectiveId));
  const [liveFailed, setLiveFailed] = useState(() => missingLiveIcons.has(effectiveId));

  useEffect(() => {
    setOverrideFailed(missingOverrideIcons.has(effectiveId));
    setLiveFailed(missingLiveIcons.has(effectiveId));
  }, [effectiveId, assetVersion]);

  const localizedName = getLocalizedName(id, { def });
  const renderSize = disableScale ? size : Math.max(14, Math.round(size * iconScale));
  const offset = disableScale ? 0 : Math.round((size - renderSize) / 2);
  const patternOverlay = pattern ? (
    <span
      className={`pattern-kind-badge ${pattern.isCrafting ? 'crafting' : 'processing'}`}
      aria-label={pattern.isCrafting ? '合成样板' : '处理样板'}
    >
      {pattern.isCrafting ? '合成样板' : '处理样板'}
    </span>
  ) : null;

  const hoverHandlers = disableTooltip
    ? {}
    : {
        onMouseEnter: (e: React.MouseEvent) =>
          showItemTooltip({ itemId: id, count, stack, hint, x: e.clientX, y: e.clientY }),
        onMouseMove: (e: React.MouseEvent) => moveItemTooltip(e.clientX, e.clientY),
        onMouseLeave: () => hideItemTooltip(),
      };

  // 1. Dynamic / newer-version override icon (APNG / GIF / animated WebP / newer MC version)
  const overrideUrl = !overrideFailed ? clientAssets.getOverrideIconUrl(effectiveId) : null;
  if (overrideUrl) {
    return (
      <span className="item-icon-box" style={{ width: size, height: size }} {...hoverHandlers}>
        <img
          className="item-img"
          src={overrideUrl}
          alt={localizedName}
          width={renderSize}
          height={renderSize}
          draggable={false}
          style={{
            position: 'absolute',
            left: offset,
            top: offset,
            width: renderSize,
            height: renderSize,
            pointerEvents: 'none',
          }}
          loading="lazy"
          decoding="async"
          onError={() => {
            missingOverrideIcons.add(effectiveId);
            setOverrideFailed(true);
          }}
        />
        {patternOverlay}
      </span>
    );
  }

  // 2. Packed sprite sheet (zero per-item HTTP requests)
  const sprite = clientAssets.getIconSprite(effectiveId);
  if (sprite) {
    const bgSize = sprite.grid * renderSize;
    const posX = -sprite.col * renderSize;
    const posY = -sprite.row * renderSize;
    return (
      <span className="item-icon-box" style={{ width: size, height: size }} {...hoverHandlers}>
        <span
          className="item-sprite"
          style={{
            position: 'absolute',
            left: offset,
            top: offset,
            width: renderSize,
            height: renderSize,
            backgroundImage: `url(${sprite.url})`,
            backgroundSize: `${bgSize}px ${bgSize}px`,
            backgroundPosition: `${posX}px ${posY}px`,
            pointerEvents: 'none',
          }}
        />
        {patternOverlay}
      </span>
    );
  }

  // 3. Live icon-exports-x64 PNG fallback (picks up newly exported icons immediately)
  const liveUrl = !liveFailed ? clientAssets.getLiveIconUrl(effectiveId) : null;
  if (liveUrl) {
    return (
      <span className="item-icon-box" style={{ width: size, height: size }} {...hoverHandlers}>
        <img
          className="item-img"
          src={liveUrl}
          alt={localizedName}
          width={renderSize}
          height={renderSize}
          draggable={false}
          style={{
            position: 'absolute',
            left: offset,
            top: offset,
            width: renderSize,
            height: renderSize,
            pointerEvents: 'none',
          }}
          loading="lazy"
          decoding="async"
          onError={() => {
            missingLiveIcons.add(effectiveId);
            setLiveFailed(true);
          }}
        />
        {patternOverlay}
      </span>
    );
  }

  // 4. Deterministic crisp fallback badge
  const color = colorForId(effectiveId, def?.color);
  const label = (pattern?.primaryOutput ? getLocalizedName(effectiveId) : localizedName).slice(0, 10);
  const isBlock = def?.isBlock ?? false;

  return (
    <span className="item-icon-box" style={{ width: size, height: size }} {...hoverHandlers}>
      <span
        className={`item-badge ${isBlock ? 'is-block' : 'is-item'}`}
        style={{
          position: 'absolute',
          left: offset,
          top: offset,
          width: renderSize,
          height: renderSize,
          background: `linear-gradient(135deg, ${color} 0%, color-mix(in srgb, ${color} 55%, #0e1320) 100%)`,
          fontSize: Math.max(8, Math.min(11, Math.floor(renderSize * 0.22))),
          pointerEvents: 'none',
        }}
      >
        <span className="item-badge-glyph">{label}</span>
      </span>
      {patternOverlay}
    </span>
  );
}
