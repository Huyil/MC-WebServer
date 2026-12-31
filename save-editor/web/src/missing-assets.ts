/** 内容包缺素材的方块汇总：按模组（命名空间）分组，供提示栏使用。 */
export interface MissingModAssets {
  mod: string;
  count: number;
  examples: string[];
}

export interface MissingAssets {
  mods: MissingModAssets[];
  total: number;
}

export function summarizeMissing(ids: Iterable<string>): MissingAssets | null {
  const byMod = new Map<string, Set<string>>();
  for (const id of ids) {
    if (!id || id === '(empty)' || id === 'minecraft:air') continue;
    const mod = id.includes(':') ? id.slice(0, id.indexOf(':')) : 'minecraft';
    const set = byMod.get(mod) ?? new Set<string>();
    set.add(id);
    byMod.set(mod, set);
  }
  if (!byMod.size) return null;
  const mods = [...byMod.entries()]
    .map(([mod, set]) => ({ mod, count: set.size, examples: [...set].slice(0, 3) }))
    .sort((a, b) => b.count - a.count);
  return { mods, total: mods.reduce((n, m) => n + m.count, 0) };
}
