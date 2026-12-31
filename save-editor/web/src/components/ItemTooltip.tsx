/**
 * 物品悬浮详情（tooltip）。
 *
 * 需求：「支持鼠标指针悬浮显示更多信息」+「可识别物品 ID 的材质显示」。
 *
 * 设计：
 *  - **材质**：优先内容包图集（`/pack/icons-*.png`），按 id 精确匹配；
 *    匹配不到时退回按 id 哈希的稳定色块（相邻两个未知物品也能区分）。
 *  - **信息**：分层展示，能拿到什么显示什么，不编造：
 *      1. 名称（中文名 / 自定义名 / id）
 *      2. 数量 · 所属模组
 *      3. 伤害 / 耐久（`Damage` / `MaxDamage` 或 components 里的 `damage`）
 *      4. 附魔（`Enchantments` / `StoredEnchantments` / components `enchantments`）
 *      5. 自定义名 / Lore（`display.Name` / `display.Lore`）
 *      6. 关键组件（AE2 存储组件、Create filter 之类）按 SNBT 截断展示
 *  - 全局单例：任意位置调用 `showItemTooltip(id, …)`，避免每个格子都挂一个 portal。
 */
import { useEffect, useRef, useState } from 'react';
import { ItemIcon, useAtlas, colorForId } from './ItemIcon';

export interface TooltipItemInfo {
  id: string;
  count?: number;
  /** 物品的 SNBT / JTag 树（有就解析更多信息） */
  dataSnbt?: string | null;
  /** 自定义名（已解好的纯文本） */
  customName?: string | null;
  /** 容器/来源描述，例如 "背包 slot 5"、"Curios · ring" */
  source?: string;
  /** 目录里的中文名 */
  nameZh?: string;
  nameEn?: string;
}

/** 从 SNBT 里粗略抽几个常见字段（不做完整解析，避免 tooltip 卡顿）。 */
function parseHints(snbt: string | null | undefined): {
  customName?: string;
  lore: string[];
  damage?: string;
  enchantments: string[];
  durability?: string;
  components: string[];
} {
  const out: { customName?: string; lore: string[]; damage?: string; enchantments: string[]; durability?: string; components: string[] } = {
    lore: [],
    enchantments: [],
    components: [],
  };
  if (!snbt) return out;
  const text = snbt;

  // display.Name / CustomName（JSON 文本组件，取 text 字段）
  const nameMatch = /(?:Name|CustomName)\s*:\s*("(?:[^"\\]|\\.)*")/.exec(text);
  if (nameMatch) {
    try {
      const raw = JSON.parse(nameMatch[1]) as string;
      out.customName = jsonTextToPlain(raw) || raw;
    } catch {
      /* 不是 JSON，忽略 */
    }
  }

  // Lore
  const loreIdx = text.indexOf('Lore:');
  if (loreIdx >= 0) {
    const slice = text.slice(loreIdx, loreIdx + 1200);
    const items = slice.match(/"(?:[^"\\]|\\.)*"/g) ?? [];
    for (const s of items.slice(0, 6)) {
      try {
        const plain = jsonTextToPlain(JSON.parse(s) as string);
        if (plain) out.lore.push(plain);
      } catch {
        /* ignore */
      }
    }
  }

  // Damage / durability
  const dmg = /(?:^|[,{])Damage\s*:\s*(-?\d+)/.exec(text);
  if (dmg) out.damage = dmg[1];
  const maxDmg = /MaxDamage\s*:\s*(\d+)/.exec(text);
  if (maxDmg) out.durability = maxDmg[1];

  // Enchantments / StoredEnchantments：{id:"...",lvl:3s}
  const enchRe = /(?:id\s*:\s*"([a-z0-9_]+:[a-z0-9_/]+)"\s*,\s*lvl\s*:\s*(\d+)[sb])/gi;
  let m: RegExpExecArray | null;
  while ((m = enchRe.exec(text)) !== null && out.enchantments.length < 12) {
    out.enchantments.push(`${m[1].split(':')[1] ?? m[1]} ${m[2]}`);
  }

  // components 列表（1.20.5+）：抓顶层键名
  const compIdx = text.indexOf('components:');
  if (compIdx >= 0) {
    const slice = text.slice(compIdx, compIdx + 900);
    const keys = slice.match(/[,{]\s*([a-z0-9_.]+:[a-z0-9_./]+)\s*:/g) ?? [];
    for (const k of keys.slice(0, 8)) out.components.push(k.replace(/^[,{]\s*/, '').replace(/\s*:$/, ''));
  }

  return out;
}

/** Minecraft JSON 文本组件 → 纯文本。 */
function jsonTextToPlain(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(jsonTextToPlain).join('');
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    let s = typeof o.text === 'string' ? o.text : '';
    if (typeof o.translate === 'string') s += String(o.translate);
    if (o.extra) s += jsonTextToPlain(o.extra);
    return s;
  }
  return '';
}

/** 全局 tooltip 状态（单例，避免每个格子一个 portal）。 */
type TooltipState = { info: TooltipItemInfo; x: number; y: number } | null;
let setter: ((s: TooltipState) => void) | null = null;

export function showItemTooltip(info: TooltipItemInfo, x: number, y: number): void {
  setter?.({ info, x, y });
}

export function hideItemTooltip(): void {
  setter?.(null);
}

/** 挂在 App 根上的 tooltip 容器。 */
export function ItemTooltipHost() {
  const [state, setState] = useState<TooltipState>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });

  useEffect(() => {
    setter = setState;
    return () => {
      setter = null;
    };
  }, []);

  // 跟随鼠标但避免出界：先渲染到 0,0 量尺寸，再定位
  useEffect(() => {
    if (!state || !ref.current) return;
    const el = ref.current;
    const rect = el.getBoundingClientRect();
    const pad = 12;
    let x = state.x + 16;
    let y = state.y + 18;
    if (x + rect.width + pad > window.innerWidth) x = state.x - rect.width - 16;
    if (y + rect.height + pad > window.innerHeight) y = state.y - rect.height - 14;
    setPos({ x: Math.max(pad, x), y: Math.max(pad, y) });
  }, [state]);

  if (!state) return null;
  return (
    <div ref={ref} className="item-tooltip" style={{ left: pos.x, top: pos.y }}>
      <TooltipBody info={state.info} />
    </div>
  );
}

function TooltipBody({ info }: { info: TooltipItemInfo }) {
  const atlas = useAtlas();
  const hints = parseHints(info.dataSnbt);
  const title = info.customName || hints.customName || info.nameZh || info.nameEn || info.id;
  const mod = info.id.includes(':') ? info.id.split(':')[0] : '';
  const hasIcon = !!(atlas?.icons?.[info.id]);
  const { background } = colorForId(info.id);

  return (
    <>
      <div className="item-tooltip-head">
        <ItemIcon id={info.id} size={36} />
        <div className="item-tooltip-title">
          <div className="name" style={info.customName || hints.customName ? { color: '#c8a2ff' } : undefined}>
            {title}
          </div>
          <div className="id mono">{info.id}</div>
        </div>
      </div>

      <div className="item-tooltip-meta">
        {info.count !== undefined ? (
          <span className="chip">
            数量 <b>{info.count}</b>
          </span>
        ) : null}
        {mod ? <span className="chip">{mod}</span> : null}
        {info.source ? <span className="chip dim">{info.source}</span> : null}
        <span className="chip" title={hasIcon ? '内容包里有这个物品的材质' : '内容包缺材质，按 id 哈希显示色块'}>
          {hasIcon ? '材质 ✓' : '无材质'}
        </span>
      </div>

      {hints.damage !== undefined || hints.durability !== undefined ? (
        <div className="item-tooltip-row">
          <span className="k">耐久</span>
          <span className="v mono">
            {hints.durability
              ? `${Number(hints.durability) - Number(hints.damage ?? 0)} / ${hints.durability}`
              : `伤害值 ${hints.damage}`}
          </span>
        </div>
      ) : null}

      {hints.enchantments.length ? (
        <div className="item-tooltip-row">
          <span className="k">附魔</span>
          <span className="v">{hints.enchantments.join('、')}</span>
        </div>
      ) : null}

      {hints.lore.length ? (
        <div className="item-tooltip-lore">
          {hints.lore.map((l, i) => (
            <div key={i}>{l}</div>
          ))}
        </div>
      ) : null}

      {hints.components.length ? (
        <div className="item-tooltip-row">
          <span className="k">组件</span>
          <span className="v mono small">{hints.components.join(' · ')}</span>
        </div>
      ) : null}

      {info.dataSnbt ? (
        <div className="item-tooltip-nbt mono">
          {info.dataSnbt.length > 260 ? `${info.dataSnbt.slice(0, 260)}…` : info.dataSnbt}
        </div>
      ) : (
        <div className="item-tooltip-nbt dim">无 NBT</div>
      )}

      {!hasIcon ? (
        <div className="item-tooltip-hint">
          色块颜色由 id 哈希得到（<span style={{ color: background }}>■</span>），不是真实材质
        </div>
      ) : null}
    </>
  );
}

/**
 * 给任意元素挂上「悬浮显示物品详情」。
 * 用法：`<span {...itemTooltipProps({ id, count, dataSnbt })}>`
 */
export function itemTooltipProps(info: TooltipItemInfo) {
  return {
    onMouseEnter: (e: React.MouseEvent) => showItemTooltip(info, e.clientX, e.clientY),
    onMouseMove: (e: React.MouseEvent) => showItemTooltip(info, e.clientX, e.clientY),
    onMouseLeave: () => hideItemTooltip(),
  };
}
