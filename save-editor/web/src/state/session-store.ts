/**
 * 浏览器本地会话与来源记录（IndexedDB + localStorage v2）：
 *  - 上次打开的目录句柄 / MCSM 服务器地址 + 实例 UUID + 世界路径
 *  - 当前维度 / region / 区块 / 地图与 3D 视角
 *  - 直接使用 v2 键名并清理 v1 旧键，不兼容旧版破损实例数据
 */
import { isValidV2Source, type SavedSource } from './source-model';

export type { SavedSource } from './source-model';

export interface MapViewState {
  zoom: number;
  pan: { x: number; y: number };
  step: number;
  topMode?: boolean;
  sliceY?: number;
  /** 3D 打印式切片：[sliceLo, sliceHi] 高度带 */
  sliceLo?: number;
  sliceHi?: number;
}

export interface CameraState {
  pos: [number, number, number];
  target: [number, number, number];
}

export interface SavedMcsmTarget {
  base: string;
  instanceUuid: string;
  worldPath: string;
  label: string;
  daemonName?: string;
}

export interface SavedSession {
  savedAt: number;
  label: string;
  dim: string | null;
  region: string | null;
  chunkIndex: number | null;
  centerView: 'map' | '3d';
  /** 右栏标签 */
  rightTab?: 'selection' | 'modified' | 'container' | 'drops';
  map: MapViewState | null;
  camera: CameraState | null;
  handle?: FileSystemDirectoryHandle | null;
  /** 对应 sources 下拉里的来源 id */
  sourceId?: string;
  /** MCSM 快捷恢复元信息（v2 必须含 base + instanceUuid + worldPath） */
  mcsm?: SavedMcsmTarget | null;
}

const DB_NAME = 'save-editor';
const STORE = 'sessions';
const SESSION_KEY = 'last.v2';
const SOURCES_KEY = 'sources.v2';
const SYNC_SESSION_KEY = 'save-editor.session.v2';

const LEGACY_IDB_KEYS = ['last', 'sources'];
const LEGACY_LS_KEYS = ['save-editor.last-session-sync'];

let legacyCleaned = false;

function purgeLegacyLocalStorage(): void {
  try {
    for (const k of LEGACY_LS_KEYS) localStorage.removeItem(k);
  } catch {
    /* ignore */
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** 一次性清理旧版 IDB / localStorage 记录（不保留旧格式实例）。 */
export async function purgeLegacyStorage(): Promise<void> {
  purgeLegacyLocalStorage();
  if (legacyCleaned) return;
  legacyCleaned = true;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const os = tx.objectStore(STORE);
      for (const k of LEGACY_IDB_KEYS) os.delete(k);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    /* ignore */
  }
}

function isValidV2Session(s: unknown): s is SavedSession {
  if (!s || typeof s !== 'object') return false;
  const v = s as Partial<SavedSession>;
  if (typeof v.savedAt !== 'number' || typeof v.label !== 'string') return false;
  if (v.mcsm) {
    if (!v.mcsm.base || !v.mcsm.instanceUuid || !v.mcsm.worldPath) return false;
  }
  return true;
}

/** 同步备份到 localStorage（不含 handle）：F5 / beforeunload 时绝不丢最后一次状态。 */
export function saveSessionSync(session: SavedSession): void {
  try {
    const { handle: _drop, ...rest } = session;
    localStorage.setItem(SYNC_SESSION_KEY, JSON.stringify({ ...rest, savedAt: Date.now() }));
  } catch {
    /* 隐私模式忽略 */
  }
}

export function loadSessionSync(): SavedSession | null {
  purgeLegacyLocalStorage();
  try {
    const raw = localStorage.getItem(SYNC_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return isValidV2Session(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function clearSessionSync(): void {
  try {
    localStorage.removeItem(SYNC_SESSION_KEY);
  } catch {
    /* ignore */
  }
}

export async function saveSession(session: SavedSession): Promise<void> {
  saveSessionSync(session);
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put({ ...session, savedAt: Date.now() }, SESSION_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function loadSession(): Promise<SavedSession | null> {
  await purgeLegacyStorage();
  const syncFallback = loadSessionSync();
  try {
    const db = await openDb();
    const raw = await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(SESSION_KEY);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    const value = isValidV2Session(raw) ? raw : null;
    if (!value) return syncFallback;
    if (syncFallback && syncFallback.savedAt > value.savedAt) {
      return { ...value, ...syncFallback, handle: value.handle };
    }
    return value;
  } catch {
    return syncFallback;
  }
}

export async function clearSession(): Promise<void> {
  clearSessionSync();
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(SESSION_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function listSources(): Promise<SavedSource[]> {
  await purgeLegacyStorage();
  const db = await openDb();
  const raw = await new Promise<unknown>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(SOURCES_KEY);
    req.onsuccess = () => resolve(req.result ?? []);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return Array.isArray(raw) ? raw.filter(isValidV2Source) : [];
}

export async function saveSources(sources: SavedSource[]): Promise<void> {
  const clean = sources.filter(isValidV2Source);
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(clean, SOURCES_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
