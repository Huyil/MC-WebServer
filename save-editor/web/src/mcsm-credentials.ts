/**
 * MCSM 服务器凭据本机缓存（v2，按规范化服务器地址分桶）。
 *
 * 特点：
 *  - 每个面板地址（如 http://192.168.50.40:23333）独立保存 apikey 与 insecure，
 *    多台服务器之间切换不会互相覆盖；
 *  - 直接抛弃旧版单条凭据键（save-editor.mcsm.credentials），不做兼容；
 *  - 仅存当前浏览器 localStorage，不上传到服务端。
 */
import { normalizeServerBase } from './state/source-model.ts';

export interface McsmServerAuth {
  /** 规范化后的面板地址，如 http://192.168.50.40:23333 */
  base: string;
  apikey: string;
  insecure: boolean;
  updatedAt: number;
}

const SERVERS_KEY = 'save-editor.mcsm.servers.v2';
const LEGACY_KEYS = ['save-editor.mcsm.credentials', 'save-editor.mcsm'];

let legacyPurged = false;

function purgeLegacy(): void {
  if (legacyPurged) return;
  legacyPurged = true;
  try {
    for (const k of LEGACY_KEYS) localStorage.removeItem(k);
  } catch {
    /* 隐私模式或非浏览器环境忽略 */
  }
}

function readMap(): Record<string, McsmServerAuth> {
  purgeLegacy();
  try {
    const raw = localStorage.getItem(SERVERS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Partial<McsmServerAuth>>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, McsmServerAuth> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const base = normalizeServerBase(v?.base || k);
      if (!base || !v?.apikey) continue;
      out[base] = {
        base,
        apikey: String(v.apikey),
        insecure: v.insecure === true,
        updatedAt: typeof v.updatedAt === 'number' ? v.updatedAt : 0,
      };
    }
    return out;
  } catch {
    return {};
  }
}

function writeMap(map: Record<string, McsmServerAuth>): void {
  try {
    localStorage.setItem(SERVERS_KEY, JSON.stringify(map));
  } catch {
    /* 隐私模式忽略 */
  }
}

export function saveServerAuth(auth: Omit<McsmServerAuth, 'updatedAt'> & { updatedAt?: number }): McsmServerAuth | null {
  const base = normalizeServerBase(auth.base);
  const apikey = (auth.apikey ?? '').trim();
  if (!base || !apikey) return null;
  const map = readMap();
  const entry: McsmServerAuth = {
    base,
    apikey,
    insecure: auth.insecure === true,
    updatedAt: auth.updatedAt ?? Date.now(),
  };
  map[base] = entry;
  writeMap(map);
  return entry;
}

export function getServerAuth(base: string | null | undefined): McsmServerAuth | null {
  if (!base) return null;
  const norm = normalizeServerBase(base);
  if (!norm) return null;
  return readMap()[norm] ?? null;
}

export function listServerAuths(): McsmServerAuth[] {
  return Object.values(readMap()).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function removeServerAuth(base: string): void {
  const norm = normalizeServerBase(base);
  if (!norm) return;
  const map = readMap();
  if (!(norm in map)) return;
  delete map[norm];
  writeMap(map);
}

export function clearAllServerAuths(): void {
  purgeLegacy();
  try {
    localStorage.removeItem(SERVERS_KEY);
  } catch {
    /* ignore */
  }
}
