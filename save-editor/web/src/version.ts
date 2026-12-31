/**
 * 前端构建版本号与线上更新检测。
 *
 * 构建时由 vite.config.ts 注入 __APP_VERSION__ / __BUILD_ID__ 并同步产出
 * `<base>/version.json`（nginx 配置 no-cache, no-store）。
 * 若线上版本变化，弹出横幅提示用户按 Ctrl+Shift+R 强制刷新或一键重载资源。
 */

declare const __APP_VERSION__: string | undefined;
declare const __BUILD_ID__: string | undefined;

export const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '3.0.12';
export const APP_BUILD_ID = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'dev';

export interface RemoteVersionInfo {
  version: string;
  buildId: string;
  builtAt?: string;
}

export async function fetchRemoteVersion(): Promise<RemoteVersionInfo | null> {
  const metaEnv = (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env;
  const base = (metaEnv?.BASE_URL || '/').replace(/\/+$/, '');
  const url = `${base}/version.json?t=${Date.now()}`;
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') ?? '';
    if (!ct.includes('application/json')) return null;
    const data = (await res.json()) as Partial<RemoteVersionInfo>;
    if (!data?.version || !data?.buildId) return null;
    return { version: String(data.version), buildId: String(data.buildId), builtAt: data.builtAt };
  } catch {
    return null;
  }
}

export function isNewerVersion(remote: RemoteVersionInfo | null): boolean {
  if (!remote) return false;
  if (APP_BUILD_ID === 'dev') return false;
  return remote.version !== APP_VERSION || remote.buildId !== APP_BUILD_ID;
}

/** 尽量绕开浏览器缓存重载当前页（保留路径与查询参数，更新 `_v` 标记）。 */
export function forceReloadApp(): void {
  try {
    const url = new URL(location.href);
    url.searchParams.set('_v', String(Date.now()));
    location.replace(url.toString());
  } catch {
    location.reload();
  }
}
