import { useEffect, useState } from 'react';
import type { ItemStack } from '@wmp/protocol';
import { useGameStore } from '../store/gameStore';
import { clientAssets } from '../lib/assets';
import { getLocalizedName } from '../lib/i18n';

export interface HoveredItemTooltip {
  itemId?: string;
  count?: number;
  stack?: ItemStack | null;
  hint?: string;
  /** Plain-text tooltip mode (buttons/tabs) rendered with the same mc-tooltip skin as item tooltips. */
  textTitle?: string;
  textLines?: string[];
  x: number;
  y: number;
  /** Mobile touch: pin as a floating card centered at the top instead of following the pointer. */
  anchor?: 'top';
}

type Listener = (state: HoveredItemTooltip | null) => void;

let currentTooltip: HoveredItemTooltip | null = null;
let currentHoveredItemId: string | null = null;
let currentHoveredStack: ItemStack | null = null;
const listeners = new Set<Listener>();

function emitTooltip() {
  for (const fn of listeners) fn(currentTooltip);
}

export function getHoveredItemId(): string | null {
  return currentHoveredItemId;
}

export function getHoveredItemStack(): ItemStack | null {
  return currentHoveredStack;
}

export function showItemTooltip(payload: HoveredItemTooltip): void {
  currentTooltip = payload;
  currentHoveredItemId = payload.itemId || null;
  currentHoveredStack = payload.stack ?? null;
  emitTooltip();
}

/** Show a plain-text tooltip using the exact same .mc-tooltip skin as item tooltips. */
export function showTextTooltip(payload: { title: string; lines?: string[]; x: number; y: number }): void {
  currentTooltip = { itemId: '', textTitle: payload.title, textLines: payload.lines, x: payload.x, y: payload.y };
  currentHoveredItemId = null;
  currentHoveredStack = null;
  emitTooltip();
}

export function moveItemTooltip(x: number, y: number): void {
  if (!currentTooltip) return;
  if (Math.abs(currentTooltip.x - x) < 1 && Math.abs(currentTooltip.y - y) < 1) return;
  currentTooltip = { ...currentTooltip, x, y };
  emitTooltip();
}

export function hideItemTooltip(): void {
  currentHoveredItemId = null;
  currentHoveredStack = null;
  if (!currentTooltip) return;
  currentTooltip = null;
  emitTooltip();
}

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

function formatEnchantment(id: string, level: number): string {
  const [ns, name] = id.includes(':') ? id.split(':', 2) : ['minecraft', id];
  const localized = clientAssets.zhLang[`enchantment.${ns}.${name}`] || name.replace(/_/g, ' ');
  const lvlStr = level >= 1 && level <= 10 ? ROMAN[level] : String(level);
  return level > 1 || id !== 'minecraft:mending' ? `${localized} ${lvlStr}` : localized;
}

function rarityClass(rarity?: string): string {
  switch (rarity) {
    case 'UNCOMMON':
      return 'rarity-uncommon';
    case 'RARE':
      return 'rarity-rare';
    case 'EPIC':
      return 'rarity-epic';
    default:
      return 'rarity-common';
  }
}

export function ItemTooltipOverlay() {
  const [tip, setTip] = useState<HoveredItemTooltip | null>(currentTooltip);
  const [shiftHeld, setShiftHeld] = useState(false);
  const itemMap = useGameStore((s) => s.itemMap);

  useEffect(() => {
    const sub: Listener = (next) => setTip(next);
    listeners.add(sub);
    return () => {
      listeners.delete(sub);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') setShiftHeld(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') setShiftHeld(false);
    };
    const onBlur = () => {
      setShiftHeld(false);
      hideItemTooltip();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  if (!tip) return null;

  if (!tip.itemId) {
    if (!tip.textTitle) return null;
    const lines = tip.textLines ?? [];
    const estW = 260;
    const estH = 40 + lines.length * 18;
    let left = tip.x + 14;
    let top = tip.y - 12;
    if (typeof window !== 'undefined') {
      if (left + estW > window.innerWidth - 14) left = Math.max(14, tip.x - estW - 14);
      if (top + estH > window.innerHeight - 14) top = Math.max(14, window.innerHeight - estH - 14);
      if (top < 14) top = 14;
    }
    return (
      <div className="mc-tooltip" style={{ left, top }} role="tooltip">
        <div className="mc-tooltip-title rarity-common">{tip.textTitle}</div>
        {lines.map((line, i) => (
          <div key={i} className="mc-tooltip-line">{line}</div>
        ))}
      </div>
    );
  }

  const def = itemMap.get(tip.itemId);
  const localizedName = getLocalizedName(tip.itemId, { def });
  const tt = tip.stack?.tooltip;
  const displayName = tt?.customName || localizedName;
  const isRenamed = Boolean(tt?.customName && tt.customName !== localizedName);
  const colon = tip.itemId.indexOf(':');
  const ns = colon > 0 ? tip.itemId.slice(0, colon) : 'minecraft';
  const modName = def?.modName || ns;
  const count = tip.count ?? tip.stack?.count;
  const maxDamage = tt?.maxDamage ?? 0;
  const damage = tt?.damage ?? 0;
  const remainingDurability = maxDamage > 0 ? Math.max(0, maxDamage - damage) : 0;
  const durRatio = maxDamage > 0 ? remainingDurability / maxDamage : 1;
  const durColor = durRatio > 0.5 ? '#55ff55' : durRatio > 0.2 ? '#ffaa00' : '#ff5555';

  // Deduplicate lore & server lines against title and each other
  const seen = new Set<string>([displayName.trim(), localizedName.trim(), tip.itemId.trim(), modName.trim()]);
  const loreLines = (tt?.lore ?? []).filter((l) => {
    const clean = l.trim();
    if (!clean || seen.has(clean)) return false;
    seen.add(clean);
    return true;
  });
  const serverLines = (tt?.lines ?? []).filter((l) => {
    const clean = l.trim();
    if (!clean || seen.has(clean)) return false;
    seen.add(clean);
    return true;
  });
  const advLines = (tt?.advancedLines ?? []).filter((l) => {
    const clean = l.trim();
    if (!clean || seen.has(clean)) return false;
    seen.add(clean);
    return true;
  });

  // Clamp tooltip inside viewport
  const estW = 280;
  const estH = shiftHeld ? 260 : 140;
  const pad = 14;
  let left = tip.x + 14;
  let top = tip.y - 12;
  if (typeof window !== 'undefined') {
    if (left + estW > window.innerWidth - pad) left = Math.max(pad, tip.x - estW - 14);
    if (top + estH > window.innerHeight - pad) top = Math.max(pad, window.innerHeight - estH - pad);
    if (top < pad) top = pad;
  }

  const tags = def?.tags ?? [];
  const maxTags = 10;
  const topFloat = tip.anchor === 'top';

  return (
    <div
      className={`mc-tooltip${topFloat ? ' mc-tooltip-top' : ''}`}
      style={topFloat ? { left: '50%', top: 10, transform: 'translateX(-50%)' } : { left, top }}
      role="tooltip"
    >
      <div className={`mc-tooltip-title ${rarityClass(tt?.rarity)} ${isRenamed ? 'is-italic' : ''}`}>
        {displayName}
        {count !== undefined && count > 1 && (
          <span className="mc-tooltip-count"> ×{count}</span>
        )}
      </div>

      {isRenamed && (
        <div className="mc-tooltip-line muted">{localizedName}</div>
      )}

      {tip.stack?.pattern && (
        <div className="mc-tooltip-section">
          <div
            className="mc-tooltip-line"
            style={{
              fontWeight: 700,
              color: tip.stack.pattern.isCrafting ? '#facc15' : '#38bdf8',
            }}
          >
            {tip.stack.pattern.kind === 'stonecutting'
              ? '合成样板 · 切石机'
              : tip.stack.pattern.kind === 'smithing'
                ? '合成样板 · 锻造台'
                : tip.stack.pattern.isCrafting
                  ? '合成样板'
                  : '处理样板'}
          </div>
          {tip.stack.pattern.primaryOutput && (
            <div className="mc-tooltip-line">
              产物：{getLocalizedName(tip.stack.pattern.primaryOutput, { def: itemMap.get(tip.stack.pattern.primaryOutput) })} ×{tip.stack.pattern.primaryCount}
            </div>
          )}
          {tip.stack.pattern.inputs.length > 0 && (
            <div className="mc-tooltip-line muted" style={{ fontSize: 10.5 }}>
              输入：{tip.stack.pattern.inputs.map((i) => `${getLocalizedName(i.id, { def: itemMap.get(i.id) })}×${i.count}`).join('、')}
            </div>
          )}
          {tip.stack.pattern.outputs.length > 1 && (
            <div className="mc-tooltip-line muted" style={{ fontSize: 10.5 }}>
              输出：{tip.stack.pattern.outputs.map((o) => `${getLocalizedName(o.id, { def: itemMap.get(o.id) })}×${o.count}`).join('、')}
            </div>
          )}
          <div className="mc-tooltip-line" style={{ fontSize: 10, color: '#7dd3fc', marginTop: 2 }}>
            按 R 键打开样板详情（输入 / 输出物品栏）
          </div>
        </div>
      )}

      {tt?.enchantments && tt.enchantments.length > 0 && (
        <div className="mc-tooltip-section">
          {tt.enchantments.map((ench, i) => (
            <div key={`${ench.id}-${i}`} className="mc-tooltip-ench">
              {formatEnchantment(ench.id, ench.level)}
            </div>
          ))}
        </div>
      )}

      {tt?.food && (
        <div className="mc-tooltip-line food">
          🍖 饥饿值 +{tt.food.nutrition} · 饱和度 {tt.food.saturation.toFixed(1)}
        </div>
      )}

      {maxDamage > 0 && (
        <div className="mc-tooltip-line" style={{ color: durColor }}>
          耐久度: {remainingDurability} / {maxDamage}
        </div>
      )}

      {loreLines.length > 0 && (
        <div className="mc-tooltip-section">
          {loreLines.map((line, i) => (
            <div key={`lore-${i}`} className="mc-tooltip-lore">{line}</div>
          ))}
        </div>
      )}

      {serverLines.length > 0 && (
        <div className="mc-tooltip-section">
          {serverLines.map((line, i) => (
            <div key={`srv-${i}`} className="mc-tooltip-line">{line}</div>
          ))}
        </div>
      )}

      <div className="mc-tooltip-mod">{modName}</div>

      {!shiftHeld ? (
        <div className="mc-tooltip-shift-hint">按住 Shift 查看更多信息</div>
      ) : (
        <div className="mc-tooltip-advanced">
          <div className="mc-tooltip-id">{tip.itemId}</div>
          <div className="mc-tooltip-line muted">
            类型：{def?.isBlock ? '方块' : '物品'}
            {tt?.maxStackSize ? ` · 最大堆叠 ${tt.maxStackSize}` : ''}
            {count !== undefined ? ` · 当前 ${count}` : ''}
          </div>
          {advLines.map((line, i) => (
            <div key={`adv-${i}`} className="mc-tooltip-line muted">{line}</div>
          ))}
          {tags.length > 0 && (
            <div className="mc-tooltip-tags">
              {tags.slice(0, maxTags).map((tag) => (
                <span key={tag} className="mc-tooltip-tag">#{tag}</span>
              ))}
              {tags.length > maxTags && (
                <span className="mc-tooltip-tag">+{tags.length - maxTags} 更多</span>
              )}
            </div>
          )}
          {tip.hint && <div className="mc-tooltip-hint">{tip.hint}</div>}
        </div>
      )}
    </div>
  );
}
