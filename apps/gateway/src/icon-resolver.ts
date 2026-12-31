import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export interface IconCandidate {
  filePath: string;
  ext: string;
  version: string;
  dynamic: boolean;
}

export interface IconResolverOptions {
  dataDir: string;
  packId: string;
  packVersion: string;
  iconFluxDir?: string;
  iconExportsDir?: string;
}

const IMAGE_EXTS = new Set(['.png', '.gif', '.webp']);
const APNG_SIG = Buffer.from('acTL', 'ascii');
const WEBP_ANIM_SIG = Buffer.from('ANIM', 'ascii');

export function compareMcVersion(a: string, b: string): number {
  const pa = a.split(/[^0-9]+/).filter(Boolean).map((n) => Number.parseInt(n, 10));
  const pb = b.split(/[^0-9]+/).filter(Boolean).map((n) => Number.parseInt(n, 10));
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = Number.isFinite(pa[i]) ? pa[i] : 0;
    const vb = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

/**
 * Priority rule:
 *   1. Different MC version -> strictly newer version wins.
 *   2. Same MC version -> dynamic (APNG / GIF / animated WebP) wins over static.
 */
export function isBetterIcon(
  cand: { version: string; dynamic: boolean },
  curr: { version: string; dynamic: boolean },
): boolean {
  const cmp = compareMcVersion(cand.version, curr.version);
  if (cmp !== 0) return cmp > 0;
  return cand.dynamic && !curr.dynamic;
}

export function isAnimatedImageFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.gif') return true;
  if (ext !== '.png' && ext !== '.webp') return false;
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(256);
      const n = fs.readSync(fd, buf, 0, 256, 0);
      const slice = buf.subarray(0, n);
      return ext === '.png' ? slice.includes(APNG_SIG) : slice.includes(WEBP_ANIM_SIG);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

export function inferMcVersionFromPath(p: string, fallback: string): string {
  const m = /(?:^|[\\/])(1\.\d+(?:\.\d+)?)(?:[\\/]|$)/.exec(p) || /(1\.\d+(?:\.\d+)?)/.exec(p);
  return m ? m[1] : fallback;
}

function sanitizeWinName(name: string): string {
  return name.replace(/[:/\\*?"<>|]/g, '').trim().toLowerCase();
}

function walkImageFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkImageFiles(full, out);
    else if (e.isFile() && IMAGE_EXTS.has(path.extname(e.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

export class IconResolver {
  private readonly opts: IconResolverOptions;
  private bestByItem = new Map<string, IconCandidate>();
  private overrides = new Map<string, IconCandidate>();
  private cachedIndex: { etag: string; json: Buffer; count: number } | null = null;
  private loaded = false;
  private inflight: Promise<void> | null = null;

  constructor(opts: IconResolverOptions) {
    this.opts = opts;
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (this.inflight) return this.inflight;
    this.inflight = this.doLoad().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async loadEnLookup(): Promise<Map<string, string>> {
    const lookup = new Map<string, string>();
    const langFile = path.join(this.opts.dataDir, 'packs', this.opts.packId, 'index', 'lang-v2.json');
    if (!fs.existsSync(langFile)) return lookup;
    try {
      const parsed = JSON.parse(await fsp.readFile(langFile, 'utf8'));
      const en = (parsed?.en_us ?? {}) as Record<string, string>;
      for (const [k, v] of Object.entries(en)) {
        if (typeof v !== 'string') continue;
        const m = /^(item|block)\.([^.]+)\.(.+)$/.exec(k);
        if (!m) continue;
        const itemId = `${m[2]}:${m[3]}`;
        const rawKey = `${m[2]}|${v.trim().toLowerCase()}`;
        if (!lookup.has(rawKey)) lookup.set(rawKey, itemId);
        const sanKey = `${m[2]}|${sanitizeWinName(v)}`;
        if (!lookup.has(sanKey)) lookup.set(sanKey, itemId);
      }
    } catch {
      // ignore missing/corrupt lang file
    }
    return lookup;
  }

  private registerCandidate(itemId: string, cand: IconCandidate): void {
    const curr = this.bestByItem.get(itemId);
    if (!curr || isBetterIcon(cand, curr)) {
      this.bestByItem.set(itemId, cand);
    }
  }

  private resolveItemIdFromPath(rootDir: string, filePath: string, enLookup: Map<string, string>): string | null {
    const ext = path.extname(filePath);
    const stem = path.basename(filePath, ext);
    const sep = stem.indexOf('__');
    if (sep > 0) {
      const ns = stem.slice(0, sep).trim();
      const item = stem.slice(sep + 2).trim();
      if (ns && item) return `${ns}:${item}`;
    }
    const rel = path.relative(rootDir, filePath);
    const modId = rel.split(path.sep)[0]?.toLowerCase();
    if (!modId) return null;
    const cleaned = stem.replace(/^\d+_/, '').trim().toLowerCase();
    return enLookup.get(`${modId}|${cleaned}`) ?? enLookup.get(`${modId}|${sanitizeWinName(cleaned)}`) ?? null;
  }

  private async doLoad(): Promise<void> {
    const enLookup = await this.loadEnLookup();
    const best = new Map<string, IconCandidate>();
    this.bestByItem = best;

    // 1. Versioned icon packs under data/icons/<mcVersion>/
    const dataIconsRoot = path.join(this.opts.dataDir, 'icons');
    if (fs.existsSync(dataIconsRoot)) {
      let verDirs: fs.Dirent[] = [];
      try {
        verDirs = fs.readdirSync(dataIconsRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
      } catch {}
      for (const d of verDirs) {
        if (!/^\d+\.\d+/.test(d.name)) continue;
        const version = d.name;
        const verRoot = path.join(dataIconsRoot, d.name);
        for (const filePath of walkImageFiles(verRoot)) {
          const itemId = this.resolveItemIdFromPath(verRoot, filePath, enLookup);
          if (!itemId) continue;
          const lower = filePath.toLowerCase();
          const dynamic =
            lower.includes(`${path.sep}dynamic${path.sep}`) || isAnimatedImageFile(filePath);
          this.registerCandidate(itemId, {
            filePath,
            ext: path.extname(filePath).toLowerCase(),
            version,
            dynamic,
          });
        }
      }
    }

    // 2. Configured IconFlux directory (e.g. <instance>/IconFlux)
    const iconFluxDir = this.opts.iconFluxDir;
    if (iconFluxDir && fs.existsSync(iconFluxDir)) {
      const version = inferMcVersionFromPath(iconFluxDir, this.opts.packVersion);
      for (const filePath of walkImageFiles(iconFluxDir)) {
        const itemId = this.resolveItemIdFromPath(iconFluxDir, filePath, enLookup);
        if (!itemId) continue;
        const dynamic = isAnimatedImageFile(filePath);
        this.registerCandidate(itemId, {
          filePath,
          ext: path.extname(filePath).toLowerCase(),
          version,
          dynamic,
        });
      }
    }

    // Build override table: only entries strictly newer than packVersion, or same version & dynamic
    const overrides = new Map<string, IconCandidate>();
    const items: Record<string, string> = {};
    let maxSig = 0;
    for (const [itemId, cand] of Array.from(this.bestByItem.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
      const cmp = compareMcVersion(cand.version, this.opts.packVersion);
      if (cmp > 0 || (cmp === 0 && cand.dynamic)) {
        const colon = itemId.indexOf(':');
        if (colon <= 0) continue;
        const ns = itemId.slice(0, colon);
        const item = itemId.slice(colon + 1);
        overrides.set(itemId, cand);
        items[itemId] = `/api/icon/override/${encodeURIComponent(ns)}/${encodeURIComponent(item)}${cand.ext}?v=${encodeURIComponent(cand.version)}&d=${cand.dynamic ? 1 : 0}`;
        maxSig = (maxSig * 31 + itemId.length + cand.version.length) >>> 0;
      }
    }

    this.overrides = overrides;
    const payload = {
      ok: true,
      packVersion: this.opts.packVersion,
      count: overrides.size,
      items,
    };
    const json = Buffer.from(JSON.stringify(payload), 'utf8');
    this.cachedIndex = {
      etag: `"icons-ovr-${this.opts.packVersion}-${overrides.size}-${maxSig.toString(16)}"`,
      json,
      count: overrides.size,
    };
    this.loaded = true;
    console.log(
      `[gateway] icon-resolver loaded: ${this.bestByItem.size} candidates, ${overrides.size} overrides (packVersion=${this.opts.packVersion})`,
    );
  }

  async getOverridesIndex(): Promise<{ etag: string; json: Buffer; count: number }> {
    await this.ensureLoaded();
    return this.cachedIndex!;
  }

  async getOverrideFile(ns: string, item: string): Promise<IconCandidate | null> {
    await this.ensureLoaded();
    return this.overrides.get(`${ns}:${item}`) ?? null;
  }

  async getFallbackFile(ns: string, item: string): Promise<IconCandidate | null> {
    await this.ensureLoaded();
    return this.bestByItem.get(`${ns}:${item}`) ?? null;
  }
}
