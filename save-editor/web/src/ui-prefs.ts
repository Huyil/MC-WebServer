/** 轻量 UI 偏好缓存（localStorage）：刷新后保持勾选项/视距/切片等。 */
export function loadPrefs<T extends object>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as T;
    return { ...fallback, ...parsed };
  } catch {
    return fallback;
  }
}

export function savePrefs(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 隐私模式忽略 */
  }
}
