import { useMemo } from 'react';
import type { ItemStack } from '@wmp/protocol';
import { useGameStore } from '../store/gameStore';
import { clientAssets } from '../lib/assets';
import { ItemBadge, formatCount } from './ItemBadge';

export interface VanillaSlotContent {
  id: string;
  count: number;
  pattern?: ItemStack['pattern'];
  ghost?: boolean;
}

export interface VanillaGuiSlot {
  /** Slot cell top-left in logical MC pixels (18x18 cell, item drawn at +1,+1) */
  x: number;
  y: number;
  item?: VanillaSlotContent | null;
  zoneId?: string;
  highlight?: boolean;
  /** Show stack count (default true) */
  showCount?: boolean;
  /** Draw slot frame (default true) */
  frame?: boolean;
  /** Per-slot frame texture override (undefined = GUI slotTexture, null = no frame) */
  frameTexture?: string | null;
  onPointerDown?: (e: React.PointerEvent) => void;
  onClick?: (e: React.MouseEvent) => void;
  onMouseEnter?: (e: React.MouseEvent) => void;
  onMouseMove?: (e: React.MouseEvent) => void;
  onMouseLeave?: () => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDragLeave?: (e: React.DragEvent) => void;
  onDrop?: (e: React.DragEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}

export interface VanillaGuiBar {
  x: number;
  y: number;
  w: number;
  h: number;
  /** 0..100 */
  pct: number;
  direction?: 'right' | 'left' | 'up' | 'down';
  color?: string;
  bg?: string;
  /** Fill texture resource location (drawn pixelated, clipped to progress) */
  texture?: string;
  /** Source region inside the fill texture (atlas sprites / progress strips) */
  textureSrc?: { x: number; y: number; w: number; h: number };
  /** Background texture resource location */
  textureBg?: string;
  /** Source region inside the background texture */
  textureBgSrc?: { x: number; y: number; w: number; h: number };
  /** Nine-slice border width (logical px) for the background texture */
  textureBgSlice?: number;
  /** Inset (logical px) of the fill inside the element rect (bar/gauge frame) */
  fillInset?: number;
  kind?: 'energy' | 'progress' | 'fluid' | 'chemical' | 'burn';
  tankIndex?: number;
  /** Makes the bar a drop zone / click target (e.g. fluid tank gauge) */
  zoneId?: string;
  highlight?: boolean;
  onClick?: (e: React.MouseEvent) => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDragLeave?: (e: React.DragEvent) => void;
  onDrop?: (e: React.DragEvent) => void;
  onMouseEnter?: (e: React.MouseEvent) => void;
  onMouseMove?: (e: React.MouseEvent) => void;
  onMouseLeave?: () => void;
}

export interface VanillaGuiLabel {
  x: number;
  y: number;
  text: string;
  color?: string;
  align?: 'left' | 'center' | 'right';
  /** MC font size multiplier (default 1 => 8 logical px) */
  size?: number;
  shadow?: boolean;
}

export interface VanillaGuiIcon {
  x: number;
  y: number;
  w?: number;
  h?: number;
  texture: string;
  opacity?: number;
  /** Optional color applied through the texture's alpha channel (network-colored bars/frames) */
  tint?: string;
  /** Optional source region in texture pixels; scaled to fit w x h */
  srcRect?: { x: number; y: number; w: number; h: number };
}

/** A background slice blitted from a texture (for composed GUIs like AE2 terminal rows) */
export interface VanillaGuiRegion {
  x: number;
  y: number;
  w: number;
  h: number;
  texture: string;
  srcX: number;
  srcY: number;
}

export interface VanillaGuiProps {
  /** Background GUI texture resource location, e.g. "mekanism:gui/base.png" */
  texture?: string | null;
  /** Region of the texture to show (logical MC px), defaults to full logical size */
  textureRect?: { x: number; y: number; w: number; h: number };
  /** 9-slice border width in texture px (e.g. 1 for mekanism:gui/base.png). Stretches the panel. */
  textureSlice?: number;
  /** Stretch the whole texture to the GUI size (ignores textureRect) */
  textureStretch?: boolean;
  /** Tint/color overlay applied to the background (e.g. 'rgba(0,0,0,0.2)') */
  tint?: string;
  /** Background style when no texture/regions are supplied ('none' = transparent/frameless, 'dark' = dark industrial panel) */
  bgVariant?: 'vanilla' | 'dark' | 'none';
  /** Slot frame texture resource location (default vanilla slot sprite) */
  slotTexture?: string | null;
  /** Composed background slices; when set, replaces the single background texture */
  bgRegions?: VanillaGuiRegion[];
  /** Logical GUI size in MC pixels */
  width: number;
  height: number;
  /** Pixel scale (default 3) */
  scale?: number;
  slots?: VanillaGuiSlot[];
  bars?: VanillaGuiBar[];
  labels?: VanillaGuiLabel[];
  icons?: VanillaGuiIcon[];
  className?: string;
  /** Extra overlay children rendered above the GUI, in logical MC pixel coordinates */
  children?: React.ReactNode;
  /** Click-through: disable pointer events on background */
  interactive?: boolean;
}

export function VanillaGui({
  texture,
  textureRect,
  textureSlice,
  textureStretch,
  tint,
  bgVariant = 'vanilla',
  slotTexture,
  bgRegions,
  width,
  height,
  scale = 3,
  slots = [],
  bars = [],
  labels = [],
  icons = [],
  className = '',
  children,
  interactive = true,
}: VanillaGuiProps) {
  useGameStore((s) => s.assetVersion);
  const texUrl = texture ? clientAssets.getGuiTextureUrl(texture) : null;
  const slotSpriteUrl = slotTexture === null
    ? null
    : clientAssets.getGuiTextureUrl(slotTexture ?? 'minecraft:textures/gui/sprites/container/slot.png');
  const texSize = texture ? clientAssets.getGuiTextureSize(texture) : null;

  const rect = textureRect ?? { x: 0, y: 0, w: width, h: height };

  const bgStyle = useMemo<React.CSSProperties>(() => {
    if (!texUrl) return {};
    if (textureSlice && textureSlice > 0) {
      const bw = textureSlice * scale;
      return {
        borderStyle: 'solid',
        borderWidth: bw,
        borderImageSource: `url("${texUrl}")`,
        borderImageSlice: `${textureSlice} fill`,
        borderImageWidth: `${bw}px`,
        borderImageRepeat: 'stretch',
        boxSizing: 'border-box',
        imageRendering: 'pixelated',
      };
    }
    const tw = texSize?.[0] ?? rect.w;
    const th = texSize?.[1] ?? rect.h;
    if (textureStretch) {
      return {
        backgroundImage: `url("${texUrl}")`,
        backgroundRepeat: 'no-repeat',
        backgroundSize: `${width * scale}px ${height * scale}px`,
        backgroundPosition: '0 0',
        imageRendering: 'pixelated',
      };
    }
    return {
      backgroundImage: `url("${texUrl}")`,
      backgroundRepeat: 'no-repeat',
      backgroundSize: `${tw * scale}px ${th * scale}px`,
      backgroundPosition: `-${rect.x * scale}px -${rect.y * scale}px`,
      imageRendering: 'pixelated',
    };
  }, [texUrl, texSize, rect.x, rect.y, rect.w, rect.h, scale, textureSlice, textureStretch, width, height]);

  const slotBg: React.CSSProperties = slotSpriteUrl
    ? {
        backgroundImage: `url("${slotSpriteUrl}")`,
        backgroundSize: '100% 100%',
        imageRendering: 'pixelated',
      }
    : {};

  const hasRegions = Boolean(bgRegions && bgRegions.length > 0);

  return (
    <div
      className={`vg-root ${className}`}
      style={{ width: width * scale, height: height * scale }}
    >
      {!hasRegions && (texUrl || (texture !== null && bgVariant !== 'none') || tint) && (
        <div
          className={`vg-bg ${texUrl || texture === null || bgVariant === 'none' ? '' : bgVariant === 'dark' ? 'vg-bg-dark' : 'vg-bg-fallback'}`}
          style={{
            width: width * scale,
            height: height * scale,
            ...(texUrl ? bgStyle : {}),
            ...(tint ? { backgroundColor: tint } : {}),
            pointerEvents: interactive ? 'auto' : 'none',
          }}
        />
      )}

      {hasRegions &&
        bgRegions!.map((r, i) => {
          const url = clientAssets.getGuiTextureUrl(r.texture);
          if (!url) return null;
          const sz = clientAssets.getGuiTextureSize(r.texture);
          const tw = sz?.[0] ?? r.srcX + r.w;
          const th = sz?.[1] ?? r.srcY + r.h;
          return (
            <div
              key={`region-${i}`}
              className="vg-bg-region"
              style={{
                left: r.x * scale,
                top: r.y * scale,
                width: r.w * scale,
                height: r.h * scale,
                backgroundImage: `url("${url}")`,
                backgroundSize: `${tw * scale}px ${th * scale}px`,
                backgroundPosition: `-${r.srcX * scale}px -${r.srcY * scale}px`,
                imageRendering: 'pixelated',
              }}
            />
          );
        })}

      {icons.map((ic, i) => {
        const url = clientAssets.getGuiTextureUrl(ic.texture);
        if (!url) return null;
        const dw = (ic.w ?? 16) * scale;
        const dh = (ic.h ?? 16) * scale;
        let iconStyle: React.CSSProperties = { backgroundSize: '100% 100%' };
        if (ic.srcRect) {
          const texSize = clientAssets.getGuiTextureSize(ic.texture);
          const sx = dw / ic.srcRect.w;
          const sy = dh / ic.srcRect.h;
          const tw = texSize?.[0] ?? ic.srcRect.x + ic.srcRect.w;
          const th = texSize?.[1] ?? ic.srcRect.y + ic.srcRect.h;
          iconStyle = {
            backgroundSize: `${tw * sx}px ${th * sy}px`,
            backgroundPosition: `-${ic.srcRect.x * sx}px -${ic.srcRect.y * sy}px`,
            backgroundRepeat: 'no-repeat',
          };
        }
        if (ic.tint) {
          return (
            <div
              key={`icon-${i}`}
              className="vg-icon"
              style={
                {
                  left: ic.x * scale,
                  top: ic.y * scale,
                  width: dw,
                  height: dh,
                  background: ic.tint,
                  WebkitMaskImage: `url("${url}")`,
                  maskImage: `url("${url}")`,
                  WebkitMaskRepeat: 'no-repeat',
                  maskRepeat: 'no-repeat',
                  WebkitMaskSize: iconStyle.backgroundSize,
                  maskSize: iconStyle.backgroundSize,
                  WebkitMaskPosition: iconStyle.backgroundPosition,
                  maskPosition: iconStyle.backgroundPosition,
                  opacity: ic.opacity ?? 1,
                  imageRendering: 'pixelated',
                } as React.CSSProperties
              }
            />
          );
        }
        return (
          <div
            key={`icon-${i}`}
            className="vg-icon"
            style={{
              left: ic.x * scale,
              top: ic.y * scale,
              width: dw,
              height: dh,
              backgroundImage: `url("${url}")`,
              opacity: ic.opacity ?? 1,
              imageRendering: 'pixelated',
              ...iconStyle,
            }}
          />
        );
      })}

      {bars.map((bar, i) => {
        const dir = bar.direction ?? 'right';
        const pct = Math.max(0, Math.min(100, bar.pct));
        const inset = bar.fillInset ?? 0;
        const fillW = Math.max(1, (bar.w - inset * 2) * scale);
        const fillH = Math.max(1, (bar.h - inset * 2) * scale);
        const fillUrl = bar.texture ? clientAssets.getGuiTextureUrl(bar.texture) : null;
        const bgUrl = bar.textureBg ? clientAssets.getGuiTextureUrl(bar.textureBg) : null;

        const barStyle: React.CSSProperties = {
          left: bar.x * scale,
          top: bar.y * scale,
          width: bar.w * scale,
          height: bar.h * scale,
        };
        if (bgUrl && bar.textureBgSlice) {
          barStyle.background = 'transparent';
        } else if (bgUrl) {
          const bgSize = bar.textureBgSrc;
          if (bgSize) {
            const ts = clientAssets.getGuiTextureSize(bar.textureBg);
            const tw = ts?.[0] ?? bgSize.x + bgSize.w;
            const th = ts?.[1] ?? bgSize.y + bgSize.h;
            const sx = (bar.w * scale) / bgSize.w;
            const sy = (bar.h * scale) / bgSize.h;
            barStyle.backgroundImage = `url("${bgUrl}")`;
            barStyle.backgroundSize = `${tw * sx}px ${th * sy}px`;
            barStyle.backgroundPosition = `-${bgSize.x * sx}px -${bgSize.y * sy}px`;
            barStyle.backgroundRepeat = 'no-repeat';
            barStyle.imageRendering = 'pixelated';
          } else {
            barStyle.backgroundImage = `url("${bgUrl}")`;
            barStyle.backgroundSize = '100% 100%';
            barStyle.backgroundRepeat = 'no-repeat';
            barStyle.imageRendering = 'pixelated';
          }
        } else {
          barStyle.background = bar.bg ?? 'rgba(0,0,0,0.55)';
        }

        const fillStyle: React.CSSProperties = {
          left: inset * scale,
          top: inset * scale,
          width: fillW,
          height: fillH,
        };
        if (fillUrl) {
          const fillSrc = bar.textureSrc;
          if (fillSrc) {
            const ts = clientAssets.getGuiTextureSize(bar.texture);
            const tw = ts?.[0] ?? fillSrc.x + fillSrc.w;
            const th = ts?.[1] ?? fillSrc.y + fillSrc.h;
            const sx = fillW / fillSrc.w;
            const sy = fillH / fillSrc.h;
            fillStyle.backgroundImage = `url("${fillUrl}")`;
            fillStyle.backgroundSize = `${tw * sx}px ${th * sy}px`;
            fillStyle.backgroundPosition = `-${fillSrc.x * sx}px -${fillSrc.y * sy}px`;
            fillStyle.backgroundRepeat = 'no-repeat';
            fillStyle.imageRendering = 'pixelated';
          } else {
            fillStyle.backgroundImage = `url("${fillUrl}")`;
            fillStyle.backgroundSize = '100% 100%';
            fillStyle.backgroundRepeat = 'no-repeat';
            fillStyle.imageRendering = 'pixelated';
          }
        } else {
          fillStyle.background = bar.color ?? '#3ec6ff';
        }
        if (dir === 'right') fillStyle.clipPath = `inset(0 ${100 - pct}% 0 0)`;
        else if (dir === 'left') fillStyle.clipPath = `inset(0 0 0 ${100 - pct}%)`;
        else if (dir === 'up') fillStyle.clipPath = `inset(${100 - pct}% 0 0 0)`;
        else fillStyle.clipPath = `inset(0 0 ${100 - pct}% 0)`;

        const interactive = Boolean(bar.zoneId || bar.onClick || bar.onDrop);
        return (
          <div
            key={`bar-${i}`}
            data-drop-zone={bar.zoneId}
            className={`vg-bar ${bar.highlight ? 'drag-over' : ''} ${interactive ? 'interactive' : ''}`}
            style={barStyle}
            onClick={bar.onClick}
            onDragOver={bar.onDragOver}
            onDragLeave={bar.onDragLeave}
            onDrop={bar.onDrop}
            onMouseEnter={bar.onMouseEnter}
            onMouseMove={bar.onMouseMove}
            onMouseLeave={bar.onMouseLeave}
          >
            {bgUrl && bar.textureBgSlice ? (
              <div
                className="vg-bar-bg"
                style={{
                  borderStyle: 'solid',
                  borderWidth: bar.textureBgSlice * scale,
                  borderImageSource: `url("${bgUrl}")`,
                  borderImageSlice: `${bar.textureBgSlice} fill`,
                  borderImageWidth: `${bar.textureBgSlice * scale}px`,
                  borderImageRepeat: 'stretch',
                  boxSizing: 'border-box',
                  imageRendering: 'pixelated',
                }}
              />
            ) : null}
            <div className="vg-bar-fill" style={fillStyle} />
          </div>
        );
      })}

      {slots.map((slot, i) => {
        const key = slot.zoneId ?? `slot-${i}-${slot.x}-${slot.y}`;
        const item = slot.item;
        const stack: ItemStack | null = item
          ? { id: item.id, count: item.count, ...(item.pattern ? { pattern: item.pattern } : {}) }
          : null;
        let frameStyle: React.CSSProperties = slotBg;
        if (slot.frame !== false && slot.frameTexture !== undefined) {
          const url = slot.frameTexture === null ? null : clientAssets.getGuiTextureUrl(slot.frameTexture);
          frameStyle = url
            ? { backgroundImage: `url("${url}")`, backgroundSize: '100% 100%', imageRendering: 'pixelated' }
            : {};
        }
        return (
          <div
            key={key}
            data-drop-zone={slot.zoneId}
            className={`vg-slot ${slot.highlight ? 'drag-over' : ''} ${slot.frame === false ? 'no-frame' : ''}`}
            style={{
              left: slot.x * scale,
              top: slot.y * scale,
              width: 18 * scale,
              height: 18 * scale,
              ...(slot.frame === false ? {} : frameStyle),
            }}
            onPointerDown={slot.onPointerDown}
            onClick={slot.onClick}
            onContextMenu={slot.onContextMenu}
            onMouseEnter={slot.onMouseEnter}
            onMouseMove={slot.onMouseMove}
            onMouseLeave={slot.onMouseLeave}
            onDragOver={slot.onDragOver}
            onDragLeave={slot.onDragLeave}
            onDrop={slot.onDrop}
          >
            {item && (
              <>
                <div
                  className="vg-item"
                  style={{ left: scale, top: scale, width: 16 * scale, height: 16 * scale }}
                >
                  <ItemBadge id={item.id} stack={stack} size={16 * scale} disableTooltip disableScale />
                </div>
                {slot.showCount !== false && !item.pattern && item.count > 1 && (
                  <span
                    className="vg-count"
                    style={{ fontSize: Math.round(7.5 * scale), textShadow: `${scale}px ${scale}px 0 #3f3f3f` }}
                  >
                    {formatCount(item.count)}
                  </span>
                )}
              </>
            )}
          </div>
        );
      })}

      {labels.map((label, i) => (
        <div
          key={`label-${i}`}
          className="vg-label"
          style={{
            left: label.x * scale,
            top: label.y * scale,
            color: label.color ?? '#ffffff',
            fontSize: 8 * scale * (label.size ?? 1),
            textShadow: label.shadow === false ? 'none' : `${scale}px ${scale}px 0 #3f3f3f`,
            transform:
              label.align === 'center'
                ? 'translateX(-50%)'
                : label.align === 'right'
                  ? 'translateX(-100%)'
                  : undefined,
          }}
        >
          {label.text}
        </div>
      ))}

      {children}
    </div>
  );
}
