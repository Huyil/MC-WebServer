/**
 * Resolves an app-relative path against Vite's `import.meta.env.BASE_URL`
 * so the app works identically at `/` (local dev) and `/world/` (static VPS deployment).
 */
export function appPath(rel: string): string {
  const base = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
  const clean = rel.replace(/^\/+/, '');
  return `${base}${clean}`;
}
