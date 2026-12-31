/**
 * 存档来源模型（v2）：
 *  - MCSM 来源唯一身份 = 规范化服务器地址 + 实例 UUID + 规范化世界路径；
 *  - 按连接的服务器地址（base）分栏展示，并处理同服务器下的同名实例消歧；
 *  - 直接抛弃缺少 base / instanceUuid / worldPath 的旧版数据，不做旧记录兼容。
 */

export interface SavedSource {
  /**
   * 稳定唯一 ID：
   *  - local: `local:<uuid>`
   *  - mcsm:  `mcsm|<normalizedBase>|<instanceUuid>|<normalizedWorldPath>`
   */
  id: string;
  kind: 'local' | 'mcsm';
  label: string;
  handle?: FileSystemDirectoryHandle | null;
  /** MCSM 必填：规范化面板地址，如 http://192.168.50.40:23333 */
  base?: string;
  /** MCSM 必填：实例 UUID（切换实例时服务端 mcsmSelect 的唯一依据） */
  instanceUuid?: string;
  /** MCSM 必填：实例内世界目录，如 /world */
  worldPath?: string;
  /** MCSM 展示用节点名 */
  daemonName?: string;
  /** 运行期临时 connectionId（可过期，切换时自动校验或按 server auth 重连） */
  connectionId?: string;
  addedAt: number;
}

/** 规范化 MCSM 面板地址：去尾斜杠、协议与 host 小写。 */
export function normalizeServerBase(raw: string): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    const proto = u.protocol.toLowerCase();
    const host = u.host.toLowerCase();
    const pathname = u.pathname.replace(/\/+$/, '');
    return `${proto}//${host}${pathname}`;
  } catch {
    return trimmed.replace(/^(https?):\/\//i, (_, p: string) => `${p.toLowerCase()}://`);
  }
}

/** 规范化实例内世界路径：统一用 `/`、去多余斜杠、确保前导 `/`。 */
export function normalizeWorldPath(raw: string): string {
  const cleaned = (raw ?? '').trim().replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '');
  if (!cleaned) return '';
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

/** MCSM 来源的确定性唯一 ID。 */
export function mcsmSourceId(base: string, instanceUuid: string, worldPath: string): string {
  const b = normalizeServerBase(base);
  const u = (instanceUuid ?? '').trim();
  const w = normalizeWorldPath(worldPath);
  return `mcsm|${b}|${u}|${w}`;
}

/** 构造规范化后的 MCSM SavedSource。 */
export function makeMcsmSource(input: {
  base: string;
  instanceUuid: string;
  worldPath: string;
  label: string;
  daemonName?: string;
  connectionId?: string;
  addedAt?: number;
}): SavedSource {
  const base = normalizeServerBase(input.base);
  const instanceUuid = input.instanceUuid.trim();
  const worldPath = normalizeWorldPath(input.worldPath);
  return {
    id: mcsmSourceId(base, instanceUuid, worldPath),
    kind: 'mcsm',
    label: input.label.trim() || instanceUuid.slice(0, 8),
    base,
    instanceUuid,
    worldPath,
    daemonName: input.daemonName,
    connectionId: input.connectionId,
    addedAt: input.addedAt ?? Date.now(),
  };
}

/** 仅接受完整 v2 结构；旧版缺 base/instanceUuid/worldPath 的记录直接丢弃。 */
export function isValidV2Source(s: unknown): s is SavedSource {
  if (!s || typeof s !== 'object') return false;
  const v = s as Partial<SavedSource>;
  if (v.kind === 'local') {
    return typeof v.id === 'string' && v.id.length > 0 && typeof v.label === 'string' && v.label.length > 0;
  }
  if (v.kind === 'mcsm') {
    if (
      typeof v.base !== 'string' ||
      !v.base.trim() ||
      typeof v.instanceUuid !== 'string' ||
      !v.instanceUuid.trim() ||
      typeof v.worldPath !== 'string' ||
      !v.worldPath.trim() ||
      typeof v.label !== 'string' ||
      !v.label.trim()
    ) {
      return false;
    }
    return v.id === mcsmSourceId(v.base, v.instanceUuid, v.worldPath);
  }
  return false;
}

/** 插入或更新来源：严格按 canonical id 去重并置顶，同时清理无效旧记录。 */
export function upsertSource(list: SavedSource[], incoming: SavedSource, limit = 30): SavedSource[] {
  const normalized =
    incoming.kind === 'mcsm' && incoming.base && incoming.instanceUuid && incoming.worldPath
      ? makeMcsmSource({
          base: incoming.base,
          instanceUuid: incoming.instanceUuid,
          worldPath: incoming.worldPath,
          label: incoming.label,
          daemonName: incoming.daemonName,
          connectionId: incoming.connectionId,
          addedAt: incoming.addedAt,
        })
      : incoming;

  const valid = list.filter((s) => isValidV2Source(s) && s.id !== normalized.id);
  return [normalized, ...valid].slice(0, limit);
}

/** 服务器分栏标题：去掉常见 http:// 前缀更紧凑；https:// 保留以区分协议。 */
export function formatServerGroupLabel(base: string): string {
  const norm = normalizeServerBase(base);
  if (norm.startsWith('http://')) return `MCSM · ${norm.slice('http://'.length)}`;
  return `MCSM · ${norm}`;
}

export interface ServerSourceGroup {
  base: string;
  label: string;
  latestAt: number;
  items: Array<{ source: SavedSource; displayLabel: string }>;
}

/** 按连接的服务器地址分栏，并对同服务器下的同名实例自动附加消歧后缀。 */
export function groupSourcesByServer(sources: SavedSource[]): {
  local: SavedSource[];
  serverGroups: ServerSourceGroup[];
} {
  const valid = sources.filter(isValidV2Source);
  const local = valid.filter((s) => s.kind === 'local').sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0));
  const byBase = new Map<string, SavedSource[]>();

  for (const s of valid) {
    if (s.kind !== 'mcsm' || !s.base) continue;
    const key = normalizeServerBase(s.base);
    const arr = byBase.get(key) ?? [];
    arr.push(s);
    byBase.set(key, arr);
  }

  const serverGroups: ServerSourceGroup[] = [];
  for (const [base, list] of byBase) {
    list.sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0));
    const labelCount = new Map<string, number>();
    const labelWorldCount = new Map<string, number>();
    for (const s of list) {
      labelCount.set(s.label, (labelCount.get(s.label) ?? 0) + 1);
      const lw = `${s.label}\0${s.worldPath ?? ''}`;
      labelWorldCount.set(lw, (labelWorldCount.get(lw) ?? 0) + 1);
    }

    const items = list.map((source) => {
      let displayLabel = source.label;
      if ((labelCount.get(source.label) ?? 0) > 1) {
        const lw = `${source.label}\0${source.worldPath ?? ''}`;
        if ((labelWorldCount.get(lw) ?? 0) > 1) {
          displayLabel = `${source.label} (${(source.instanceUuid ?? '').slice(0, 6)})`;
        } else {
          displayLabel = `${source.label} · ${source.worldPath}`;
        }
      }
      return { source, displayLabel };
    });

    serverGroups.push({
      base,
      label: formatServerGroupLabel(base),
      latestAt: list[0]?.addedAt ?? 0,
      items,
    });
  }

  serverGroups.sort((a, b) => b.latestAt - a.latestAt || a.base.localeCompare(b.base));
  return { local, serverGroups };
}

/** 稳定短哈希（FNV-1a 双 32 位），确保不同服务器/中文实例名的 OPFS 缓存不碰撞。 */
export function remoteCacheKey(opts: { base?: string; instanceUuid?: string; worldPath: string; label?: string }): string {
  const identity = `${normalizeServerBase(opts.base ?? '')}|${(opts.instanceUuid ?? '').trim()}|${normalizeWorldPath(opts.worldPath)}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < identity.length; i++) {
    const c = identity.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  const hex = h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  const slug = (opts.instanceUuid || opts.label || 'world').replace(/[^a-z0-9]+/gi, '_').slice(0, 20);
  return `v2_${slug}_${hex}`;
}
