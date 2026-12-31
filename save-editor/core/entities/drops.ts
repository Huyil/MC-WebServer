/**
 * 掉落物（实体）读取与统计。
 *
 * 1.17+ 的实体在 `entities/r.X.Z.mca`（和 region 同一种 Anvil 格式），
 * 每个 chunk 根上的 `Entities` 列表里；1.16.5 及更早混在 `region/` 的
 * `Level.Entities` 里。掉落物的判别：`id == 'minecraft:item'`，物品本体在 `Item`。
 *
 * 这里只读、不改：统计「哪个维度/文件/区块掉了多少、什么种类、有没有快过期的」。
 */
import { RegionFile, parseRegionName } from '../anvil/region.ts';
import { parseNbtCompound } from '../nbt/reader.ts';
import { getCompound, getList, getNumber, getString, type CompoundTag } from '../nbt/tags.ts';

export type EntityCategory = 'drop' | 'mob' | 'other';

const OTHER_ENTITY_PATTERNS = [
  /^minecraft:(item_frame|glow_item_frame|painting|armor_stand|leash_knot|end_crystal|area_effect_cloud|marker|interaction|block_display|item_display|text_display|falling_block|tnt|experience_orb|lightning_bolt|eye_of_ender|evoker_fangs)$/,
  /^minecraft:(arrow|spectral_arrow|trident|snowball|egg|ender_pearl|experience_bottle|potion|fireball|small_fireball|dragon_fireball|wither_skull|shulker_bullet|llama_spit|firework_rocket|fishing_bobber|wind_charge|breeze_wind_charge)$/,
  /^minecraft:(.*_?boat|.*_?chest_boat|.*_?raft|.*_?minecart)$/,
];

/** 区分实体类别：掉落物 / 生物 / 投射物·载具·展示等其它实体。 */
export function classifyEntity(id: string): EntityCategory {
  const norm = id.toLowerCase();
  if (norm === 'minecraft:item') return 'drop';
  if (OTHER_ENTITY_PATTERNS.some((re) => re.test(norm))) return 'other';
  if (/(arrow|projectile|bullet|missile|boat|minecart|cart|frame|display|falling|orb|tnt|seat|chair|marker|part|effect|cloud|spell|beam|laser)/.test(norm)) {
    return 'other';
  }
  return 'mob';
}

export interface DropRecord {
  dim: string;
  region: string;
  /** 世界区块坐标 */
  cx: number;
  cz: number;
  pos: [number, number, number];
  /** 物品 id，如 minecraft:rotten_flesh */
  itemId: string;
  /** 这一堆的数量（Item.Count） */
  count: number;
  /** 自定义名称（Item.tag.display.Name 的纯文本） */
  name: string | null;
  /** Age：>= 6000 会被清除；>=5900 还没消失 = 区块卸载导致的冻结掉落物 */
  age: number | null;
}

export interface DropKind {
  itemId: string;
  /** 有多少「堆」 */
  stacks: number;
  /** 总个数 */
  count: number;
}

export interface DropSummary {
  total: number;
  stacks: number;
  kinds: DropKind[];
  byDim: Record<string, number>;
  byFile: Record<string, number>;
  /** 单 chunk 密度最高的几个（卡顿风险） */
  hotChunks: { key: string; dim: string; region: string; cx: number; cz: number; count: number }[];
  /** Age >= 5900 且还活着的（冻结掉落物） */
  frozen: number;
  scannedChunks: number;
  errors: string[];
}

/** Minecraft 的 JSON 文本组件 → 纯文本（只取最常用的 text / translate / extra）。 */
function plainText(json: string): string {
  try {
    const walk = (v: any): string => {
      if (v == null) return '';
      if (typeof v === 'string') return v;
      if (Array.isArray(v)) return v.map(walk).join('');
      if (typeof v === 'object') {
        if (typeof v.text === 'string') return v.text;
        if (typeof v.translate === 'string') return v.translate;
        if (Array.isArray(v.extra)) return v.extra.map(walk).join('');
      }
      return '';
    };
    return walk(JSON.parse(json)).trim();
  } catch {
    return '';
  }
}

function numList(t: CompoundTag | undefined, key: string): [number, number, number] | null {
  const l = getList(t, key);
  if (!l || l.value.length < 3) return null;
  const out: number[] = [];
  for (let i = 0; i < 3; i++) {
    const v = l.value[i];
    out.push(v && (v.type === 'double' || v.type === 'float' || v.type === 'int' || v.type === 'short' || v.type === 'long') ? Number((v as any).value) : NaN);
  }
  if (out.some((n) => !Number.isFinite(n))) return null;
  return [out[0], out[1], out[2]];
}

/** 从一个 region（entities/ 或 region/）文件里读掉落物。 */
export function readDropsFromRegion(
  buf: Uint8Array,
  dim: string,
  regionName: string,
): { drops: DropRecord[]; chunks: number; error?: string } {
  const drops: DropRecord[] = [];
  let chunks = 0;
  let file: RegionFile;
  try {
    file = new RegionFile(buf, regionName);
  } catch (err) {
    return { drops, chunks, error: (err as Error).message };
  }
  const rc = parseRegionName(regionName) ?? { rx: 0, rz: 0 };
  for (let index = 0; index < 1024; index++) {
    const loc = file.location(index);
    if (!loc.present) continue;
    let root: CompoundTag;
    try {
      const payload = file.readChunk(index);
      if (!payload) continue;
      root = parseNbtCompound(payload.data).root;
    } catch {
      continue;
    }
    chunks++;
    const cx = rc.rx * 32 + (loc.lx & 31);
    const cz = rc.rz * 32 + (loc.lz & 31);
    const entities = getList(root, 'Entities') ?? getList(getCompound(root, 'Level'), 'Entities');
    if (!entities) continue;
    for (const e of entities.value) {
      if (e.type !== 'compound') continue;
      const ent = e as CompoundTag;
      if (getString(ent, 'id') !== 'minecraft:item') continue;
      const item = getCompound(ent, 'Item');
      if (!item) continue;
      const itemId = getString(item, 'id');
      if (!itemId) continue;
      // 1.20.5+ 改成小写 count + components，老版本是 byte Count + tag
      const countVal = item.value.has('count')
        ? getNumber(item, 'count', 1)
        : getNumber(item, 'Count', 1);
      const count = Math.max(1, Math.floor(countVal));
      const display = getCompound(getCompound(item, 'tag'), 'display');
      const rawLegacyName = getString(display ?? (undefined as any), 'Name', '');
      const components = getCompound(item, 'components');
      const rawCompName = components ? getString(components, 'minecraft:custom_name', '') : '';
      const rawName = rawCompName || rawLegacyName;
      const name = rawName ? plainText(rawName) : null;
      const pos = numList(ent, 'Pos') ?? [NaN, NaN, NaN];
      const ageNum = getNumber(ent, 'Age', NaN);
      drops.push({
        dim,
        region: regionName,
        cx,
        cz,
        pos,
        itemId,
        count,
        name: name || null,
        age: Number.isFinite(ageNum) ? ageNum : null,
      });
    }
  }
  return { drops, chunks };
}

/** 汇总：种类 / 维度 / 文件 / 热点区块 / 冻结掉落物。 */
export function summarizeDrops(drops: DropRecord[], errors: string[] = [], scannedChunks = 0): DropSummary {
  const kinds = new Map<string, DropKind>();
  const byDim: Record<string, number> = {};
  const byFile: Record<string, number> = {};
  const byChunk = new Map<string, { dim: string; region: string; cx: number; cz: number; count: number }>();
  let frozen = 0;
  for (const d of drops) {
    const k = kinds.get(d.itemId) ?? { itemId: d.itemId, stacks: 0, count: 0 };
    k.stacks++;
    k.count += d.count;
    kinds.set(d.itemId, k);
    byDim[d.dim] = (byDim[d.dim] ?? 0) + d.count;
    byFile[`${d.dim}:${d.region}`] = (byFile[`${d.dim}:${d.region}`] ?? 0) + d.count;
    const ck = `${d.dim}:${d.region}:${d.cx},${d.cz}`;
    const c = byChunk.get(ck) ?? { dim: d.dim, region: d.region, cx: d.cx, cz: d.cz, count: 0 };
    c.count += d.count;
    byChunk.set(ck, c);
    if (d.age != null && d.age >= 5900) frozen++;
  }
  return {
    total: drops.reduce((s, d) => s + d.count, 0),
    stacks: drops.length,
    kinds: [...kinds.values()].sort((a, b) => b.count - a.count),
    byDim,
    byFile,
    hotChunks: [...byChunk.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 20)
      .map(([key, v]) => ({ key, ...v })),
    frozen,
    scannedChunks,
    errors,
  };
}
