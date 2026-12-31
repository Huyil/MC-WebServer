/**
 * Static audio asset locations.
 *
 * Production is a pure static site: the shared pack is served at
 * `/pack/<mcVersion>/` (same base the asset registry falls back to), so sound
 * effects live at `/pack/<mcVersion>/sounds/<pick>` and vanilla BGM tracks at
 * `/pack/<mcVersion>/music/<relative path>`. Both manifests sit next to them.
 */
export const DEFAULT_MC_VERSION = '1.21.1';

export function staticPackBase(mcVersion: string = DEFAULT_MC_VERSION): string {
  const raw = (mcVersion || DEFAULT_MC_VERSION).trim() || DEFAULT_MC_VERSION;
  return `/pack/${encodeURIComponent(raw)}`;
}

/** Encode a pack-relative path segment by segment, refusing parent traversal. */
export function encodeAssetPath(rel: string): string {
  return rel
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

export function packAssetUrl(rel: string, mcVersion: string = DEFAULT_MC_VERSION): string {
  if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(rel) || rel.startsWith('/')) return rel;
  return `${staticPackBase(mcVersion)}/${encodeAssetPath(rel)}`;
}
