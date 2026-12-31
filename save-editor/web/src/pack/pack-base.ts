/**
 * 内容包（素材）根目录：`/pack/<mcVersion>/`。
 *
 * 部署时有多个 MC 版本的内容包并存（图标图集 / 方块图集 / shards），
 * 由 `/pack/versions.json` 列出：
 *
 * ```json
 * { "default": "1.21.1", "versions": ["1.20.1", "1.21.1"] }
 * ```
 *
 * 取用规则（用户要求）：**优先当前存档对应的版本，找不到就用最高版本**。
 * 老部署没有 versions.json 时退回扁平的 `/pack/`，行为不变。
 */

const FLAT = '/pack/';

type VersionsIndex = { default?: string; versions?: string[] };

let base = FLAT;
let available: string[] = [];
let requested: string | null = null;
let indexPromise: Promise<VersionsIndex | null> | null = null;
const listeners = new Set<() => void>();

/** 当前已解析的内容包根（总是以 `/` 结尾）。 */
export function packBase(): string {
  return base;
}

/** 拼一个内容包地址：`packUrl('atlas.png')` → `/pack/1.21.1/atlas.png`。 */
export function packUrl(rel: string): string {
  return base + rel.replace(/^\/+/, '');
}

/** 订阅根目录变化（切到别的版本时要重新加载图集/图标）。 */
export function onPackBaseChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 当前可用的版本列表（升序语义由调用方判断，这里保持原样）。 */
export function packVersions(): string[] {
  return available;
}

/** 逐段数值比较，`1.21.1` > `1.20.10` > `1.20.1`；非数字段按字符串比。 */
export function compareVersion(a: string, b: string): number {
  const pa = a.split(/[.\-+]/);
  const pb = b.split(/[.\-+]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i];
    const y = pb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = Number(x);
    const ny = Number(y);
    if (Number.isFinite(nx) && Number.isFinite(ny)) {
      if (nx !== ny) return nx - ny;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

function highest(list: string[]): string | null {
  let best: string | null = null;
  for (const v of list) if (!best || compareVersion(v, best) > 0) best = v;
  return best;
}

function readIndex(): Promise<VersionsIndex | null> {
  indexPromise ??= fetch('/pack/versions.json', { cache: 'no-cache' })
    .then((r) => (r.ok ? (r.json() as Promise<VersionsIndex>) : null))
    .catch(() => null);
  return indexPromise;
}

/**
 * 解析内容包根目录。可以在任意时机重复调用（同一版本只解析一次）。
 * 返回解析后的 base。
 */
export async function ensurePackBase(mcVersion?: string | null): Promise<string> {
  // 不传参数 = 「沿用上次请求的版本，只保证已解析」，不会被无参调用打回默认
  if (mcVersion !== undefined) requested = mcVersion?.trim() || null;

  const index = await readIndex();
  const versions = (index?.versions ?? []).filter((v) => typeof v === 'string' && v);
  available = versions;

  if (!versions.length) {
    // 老布局（扁平 /pack/）或者没有索引：保持原样
    if (base !== FLAT) {
      base = FLAT;
      for (const fn of listeners) fn();
    }
    return base;
  }

  const pick = (requested && versions.includes(requested) ? requested : null) ?? index?.default ?? highest(versions) ?? versions[0];
  const next = `/pack/${pick}/`;
  if (next !== base) {
    base = next;
    for (const fn of listeners) fn();
  }
  return base;
}

/** 当前存档版本没有对应素材时，给 UI 用的一句话提示。 */
export function packFallbackNote(mcVersion: string | null): string | null {
  if (!mcVersion || !available.length || !base.startsWith('/pack/')) return null;
  const using = base.slice('/pack/'.length, -1);
  if (!using || using === mcVersion) return null;
  return `没有 ${mcVersion} 的素材，已回退到 ${using}`;
}
