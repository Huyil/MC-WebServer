import { clientAssets } from './assets';
import type { ItemDef } from '@wmp/protocol';

/**
 * Unified localization resolver for items, blocks, fluids, chemicals, and UI labels.
 * Lookup priority:
 *   1. Extracted pack language file (`lang-v2.json` via `clientAssets.getLangName`)
 *   2. Runtime catalog `nameZh`
 *   3. Explicit fallback (e.g., server-provided `name` or `nameZh`)
 *   4. Catalog English `name`
 *   5. Registry path (`id.split(':')[1]`)
 */
export function getLocalizedName(
  id: string,
  opts?: { def?: ItemDef | null; fallback?: string | null; locale?: string },
): string {
  if (!id) return opts?.fallback ?? '';
  const langHit = clientAssets.getLangName(id, opts?.locale);
  if (langHit) return langHit;
  if (opts?.def?.nameZh) return opts.def.nameZh;
  if (opts?.fallback) return opts.fallback;
  if (opts?.def?.name) return opts.def.name;
  const colon = id.indexOf(':');
  return colon > 0 ? id.slice(colon + 1) : id;
}

export function getLocalizedNameFromMap(
  id: string,
  itemMap: Map<string, ItemDef>,
  fallback?: string | null,
): string {
  return getLocalizedName(id, { def: itemMap.get(id), fallback });
}
