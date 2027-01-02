/**
 * Generic NeoForge 1.21.1 Client Asset & Icon Packer.
 *
 * Extracts client rendering assets (read-only, safe while IconExporter is running):
 *   1. Vanilla 1.21.1 zh_cn.json (from data/cache/vanilla/1.21.1/zh_cn.json or MC assets/indexes)
 *      + en_us & zh_cn from vanilla jar + mods/*.jar + kubejs/assets
 *   2. Block textures (base 16x16; larger textures keep native resolution up to 128px, minecraft:* prioritized)
 *      + blockstates & model parent inheritance -> atlas-v2.png, atlas-v2.json, block-faces.json, block-models.json
 *   3. Item icons from icon-exports-x64 + IconFlux -> icons-0..N.png + icons-v2.json
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import yauzl from 'yauzl';
import sharp from 'sharp';

interface CliArgs {
  source: string;
  pack: string;
  outDir: string;
  tileSize: number;
  iconSize: number;
  skipIcons: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
      map.set(k, v);
    }
  }
  const source = map.get('source') ?? map.get('instance') ?? process.env.MC_INSTANCE_DIR ?? process.env.NEOFORGE_DIR ?? process.env.ATM10SKY_DIR ?? '';
  const pack = map.get('pack') ?? 'webmodpacks';
  if (!source) {
    console.error('Missing source directory: pass --source "<NeoForge instance dir>" or set MC_INSTANCE_DIR');
    process.exit(1);
  }
  const root = path.resolve(import.meta.dirname, '../../..');
  const outDir = map.get('out') ?? path.join(root, 'data', 'packs', pack, 'index');
  return {
    source,
    pack,
    outDir,
    tileSize: Number(map.get('tileSize') ?? 16),
    iconSize: Number(map.get('iconSize') ?? 32),
    skipIcons: map.get('skipIcons') === 'true',
  };
}

function readZipEntries(zipPath: string, filter: (name: string) => boolean): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    const out = new Map<string, Buffer>();
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error(`Cannot open ${zipPath}`));
      zip.readEntry();
      zip.on('entry', (entry) => {
        if (/\/$/.test(entry.fileName) || !filter(entry.fileName)) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (sErr, stream) => {
          if (sErr || !stream) {
            zip.readEntry();
            return;
          }
          const chunks: Buffer[] = [];
          stream.on('data', (c: Buffer) => chunks.push(c));
          stream.on('end', () => {
            out.set(entry.fileName, Buffer.concat(chunks));
            zip.readEntry();
          });
          stream.on('error', () => zip.readEntry());
        });
      });
      zip.on('end', () => resolve(out));
      zip.on('error', reject);
    });
  });
}

async function collectJars(sourceDir: string): Promise<string[]> {
  const jars: string[] = [];
  // Any jar in the instance root is the vanilla/NeoForge client jar (name varies per launcher/pack).
  if (fs.existsSync(sourceDir)) {
    const rootEntries = await fsp.readdir(sourceDir, { withFileTypes: true });
    for (const e of rootEntries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isFile() && e.name.toLowerCase().endsWith('.jar')) jars.push(path.join(sourceDir, e.name));
    }
  }
  const modsDir = path.join(sourceDir, 'mods');
  if (fs.existsSync(modsDir)) {
    const entries = await fsp.readdir(modsDir, { withFileTypes: true });
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isFile() && e.name.endsWith('.jar')) jars.push(path.join(modsDir, e.name));
    }
  }
  return jars;
}

function normalizeRes(ref: string, defaultNs: string): string {
  const clean = ref.trim();
  if (clean.includes(':')) return clean;
  return `${defaultNs}:${clean}`;
}

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(full, out);
    else if (e.isFile()) out.push(full);
  }
  return out;
}

function loadVanillaZhCn(repoRoot: string, sourceDir: string): Record<string, string> {
  // 1. Check local cached vanilla 1.21.1 zh_cn.json
  const cachedPath = path.join(repoRoot, 'data', 'cache', 'vanilla', '1.21.1', 'zh_cn.json');
  if (fs.existsSync(cachedPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cachedPath, 'utf8'));
      console.log(`[assets] Loaded vanilla zh_cn.json from cache (${Object.keys(parsed).length} keys)`);
      return parsed;
    } catch {}
  }
  // 2. Fallback: resolve from .minecraft/assets/indexes/*.json + objects/
  const mcRoot = path.resolve(sourceDir, '..', '..');
  const indexesDir = path.join(mcRoot, 'assets', 'indexes');
  const objectsDir = path.join(mcRoot, 'assets', 'objects');
  if (fs.existsSync(indexesDir) && fs.existsSync(objectsDir)) {
    for (const idxName of ['17.json', ...fs.readdirSync(indexesDir).filter((f) => f.endsWith('.json'))]) {
      const idxPath = path.join(indexesDir, idxName);
      if (!fs.existsSync(idxPath)) continue;
      try {
        const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
        const hash = idx?.objects?.['minecraft/lang/zh_cn.json']?.hash;
        if (typeof hash === 'string' && hash.length >= 4) {
          const objPath = path.join(objectsDir, hash.slice(0, 2), hash);
          if (fs.existsSync(objPath)) {
            const parsed = JSON.parse(fs.readFileSync(objPath, 'utf8'));
            console.log(`[assets] Loaded vanilla zh_cn.json from MC assets/${idxName} (${Object.keys(parsed).length} keys)`);
            return parsed;
          }
        }
      } catch {}
    }
  }
  console.warn('[assets] Vanilla zh_cn.json not found — vanilla names may fall back to English');
  return {};
}

const PRIORITY_NAMESPACES = [
  'minecraft',
  'ae2',
  'exdeorum',
  'mekanism',
  'mekanismgenerators',
  'ironfurnaces',
  'allthemodium',
  'functionalstorage',
  'sophisticatedstorage',
  'create',
  'oritech',
  'mysticalagriculture',
];

function namespaceRank(texKey: string): number {
  const ns = texKey.split(':')[0];
  const idx = PRIORITY_NAMESPACES.indexOf(ns);
  return idx >= 0 ? idx : 999;
}

type ModelFaceDir = 'north' | 'south' | 'east' | 'west' | 'up' | 'down';

interface RawFace {
  texture?: string;
  uv?: [number, number, number, number];
  rotation?: number;
  tintindex?: number;
}

interface RawElement {
  from?: [number, number, number];
  to?: [number, number, number];
  rotation?: {
    origin?: [number, number, number];
    axis?: 'x' | 'y' | 'z';
    angle?: number;
    rescale?: boolean;
  };
  faces?: Partial<Record<ModelFaceDir, RawFace>>;
}

interface RawModel {
  parent?: string;
  loader?: string;
  type?: string;
  textures?: Record<string, string>;
  elements?: RawElement[];
  children?: Record<string, RawModel>;
  frame?: RawElement[];
  model?: string;
  no_data?: string;
  emitting?: string;
  block?: string;
  casing?: string;
  default_overlays?: Record<string, string>;
}

function parseRawModel(parsed: Record<string, unknown>): RawModel {
  let children: Record<string, RawModel> | undefined;
  if (parsed.children && typeof parsed.children === 'object' && !Array.isArray(parsed.children)) {
    children = {};
    for (const [ck, cv] of Object.entries(parsed.children as Record<string, unknown>)) {
      if (cv && typeof cv === 'object' && !Array.isArray(cv)) {
        children[ck] = parseRawModel(cv as Record<string, unknown>);
      }
    }
  }
  let default_overlays: Record<string, string> | undefined;
  if (parsed.default_overlays && typeof parsed.default_overlays === 'object' && !Array.isArray(parsed.default_overlays)) {
    default_overlays = {};
    for (const [ok, ov] of Object.entries(parsed.default_overlays as Record<string, unknown>)) {
      if (typeof ov === 'string') default_overlays[ok] = ov;
    }
  }
  return {
    parent: typeof parsed.parent === 'string' ? parsed.parent : undefined,
    loader: typeof parsed.loader === 'string' ? parsed.loader : undefined,
    type: typeof parsed.type === 'string' ? parsed.type : undefined,
    textures: parsed.textures && typeof parsed.textures === 'object' ? (parsed.textures as Record<string, string>) : undefined,
    elements: Array.isArray(parsed.elements) ? (parsed.elements as RawElement[]) : undefined,
    children,
    frame: Array.isArray(parsed.frame) ? (parsed.frame as RawElement[]) : undefined,
    model: typeof parsed.model === 'string' ? parsed.model : undefined,
    no_data: typeof parsed.no_data === 'string' ? parsed.no_data : undefined,
    emitting: typeof parsed.emitting === 'string' ? parsed.emitting : undefined,
    block: typeof parsed.block === 'string' ? parsed.block : undefined,
    casing: typeof parsed.casing === 'string' ? parsed.casing : undefined,
    default_overlays,
  };
}

interface BakedFace {
  tex: string;
  uv?: [number, number, number, number];
  rot?: number;
  tint?: boolean;
}

interface BakedElement {
  from: [number, number, number];
  to: [number, number, number];
  rot?: {
    origin: [number, number, number];
    axis: 'x' | 'y' | 'z';
    angle: number;
    rescale?: boolean;
  };
  faces: Partial<Record<ModelFaceDir, BakedFace>>;
}

interface RawApply {
  model: string;
  x?: number;
  y?: number;
}

type RawWhen =
  | Record<string, string | number | boolean>
  | { OR: RawWhen[] }
  | { AND: RawWhen[] };

interface RawBlockState {
  variants?: Record<string, RawApply | RawApply[]>;
  multipart?: Array<{
    when?: RawWhen;
    apply: RawApply | RawApply[];
  }>;
}

interface BlockModelRef {
  m: number;
  x?: number;
  y?: number;
}

type MultipartWhen =
  | Record<string, string>
  | { OR: MultipartWhen[] }
  | { AND: MultipartWhen[] };

interface MultipartRule {
  when?: MultipartWhen;
  apply: BlockModelRef[];
}

interface BlockStateModels {
  variants?: Record<string, BlockModelRef[]>;
  multipart?: MultipartRule[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

function isTrivialFullCube(elements: BakedElement[]): boolean {
  if (elements.length !== 1) return false;
  const el = elements[0];
  if (el.rot) return false;
  const isZero = (v: [number, number, number]) => v[0] === 0 && v[1] === 0 && v[2] === 0;
  const isSixteen = (v: [number, number, number]) => v[0] === 16 && v[1] === 16 && v[2] === 16;
  if (!isZero(el.from) || !isSixteen(el.to)) return false;
  // Also make sure all 6 faces are defined with no weird rotation
  const dirs: ModelFaceDir[] = ['north', 'south', 'east', 'west', 'up', 'down'];
  for (const d of dirs) {
    const f = el.faces[d];
    if (!f || f.rot) return false;
  }
  return true;
}

function normalizeWhen(when: RawWhen | undefined): MultipartWhen | undefined {
  if (!when || typeof when !== 'object') return undefined;
  if ('OR' in when && Array.isArray(when.OR)) {
    const items = when.OR
      .map((clause) => normalizeWhen(clause))
      .filter((c): c is MultipartWhen => c !== undefined);
    if (items.length === 0) return undefined;
    if (items.length === 1) return items[0];
    return { OR: items };
  }
  if ('AND' in when && Array.isArray(when.AND)) {
    const items = when.AND
      .map((clause) => normalizeWhen(clause))
      .filter((c): c is MultipartWhen => c !== undefined);
    if (items.length === 0) return undefined;
    if (items.length === 1) return items[0];
    // Merge flat non-conflicting AND clauses into a single compact map when possible
    const merged: Record<string, string> = {};
    let canFlatten = true;
    for (const item of items) {
      if ('OR' in item || 'AND' in item) {
        canFlatten = false;
        break;
      }
      for (const [k, v] of Object.entries(item)) {
        if (k in merged && merged[k] !== v) {
          canFlatten = false;
          break;
        }
        merged[k] = v;
      }
      if (!canFlatten) break;
    }
    return canFlatten ? merged : { AND: items };
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(when)) {
    if (k === 'OR' || k === 'AND' || typeof v === 'object') continue;
    out[k] = String(v);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const repoRoot = path.resolve(import.meta.dirname, '../../..');
  if (!args.source || !fs.existsSync(args.source)) {
    console.error('Usage: npm run extract:assets -- --source "<NeoForge instance dir>" --pack <packId>');
    process.exit(1);
  }

  console.log(`[assets] Source: ${args.source} -> pack=${args.pack}`);
  const jars = await collectJars(args.source);
  console.log(`[assets] Scanning ${jars.length} jars (vanilla + mods)...`);

  const langEn: Record<string, string> = {};
  const langZh: Record<string, string> = { ...loadVanillaZhCn(repoRoot, args.source) };
  const blockTextures = new Map<string, Buffer>();
  const models = new Map<string, RawModel>();
  const blockstates = new Map<string, RawBlockState>();

  for (const jar of jars) {
    try {
      const entries = await readZipEntries(jar, (name) => {
        if (!name.startsWith('assets/')) return false;
        if (name.endsWith('/lang/en_us.json') || name.endsWith('/lang/zh_cn.json')) return true;
        if (/^assets\/[^/]+\/textures\/block\/.+\.png$/.test(name)) return true;
        if (/^assets\/(?:ae2|extendedae|advanced_ae|megacells|ae2things|appflux|arseng)\/textures\/part\/.+\.png$/.test(name)) return true;
        if (/^assets\/mekanismgenerators\/render\/(?:wind_generator|turbine)\.png$/.test(name)) return true;
        if (/^assets\/[^/]+\/models\/(?:block|machine_casing)\/.+\.json$/.test(name)) return true;
        if (/^assets\/[^/]+\/blockstates\/[^/]+\.json$/.test(name)) return true;
        return false;
      });
      for (const [name, buf] of entries) {
        if (name.endsWith('/lang/en_us.json')) {
          try { Object.assign(langEn, JSON.parse(buf.toString('utf8'))); } catch {}
        } else if (name.endsWith('/lang/zh_cn.json')) {
          try { Object.assign(langZh, JSON.parse(buf.toString('utf8'))); } catch {}
        } else if (name.endsWith('.png')) {
          const m = /^assets\/([^/]+)\/textures\/((?:block|part)\/.+)\.png$/.exec(name);
          if (m) {
            blockTextures.set(`${m[1]}:${m[2]}`, buf);
          } else {
            const mr = /^assets\/(mekanismgenerators)\/(render\/.+)\.png$/.exec(name);
            if (mr) blockTextures.set(`${mr[1]}:${mr[2]}`, buf);
          }
        } else if (name.includes('/models/block/') || name.includes('/models/machine_casing/')) {
          const m = /^assets\/([^/]+)\/models\/((?:block|machine_casing)\/.+)\.json$/.exec(name);
          if (m) {
            try {
              const parsed = JSON.parse(buf.toString('utf8'));
              if (parsed && typeof parsed === 'object') {
                models.set(`${m[1]}:${m[2]}`, parseRawModel(parsed as Record<string, unknown>));
              }
            } catch {}
          }
        } else if (name.includes('/blockstates/')) {
          const m = /^assets\/([^/]+)\/blockstates\/([^/]+)\.json$/.exec(name);
          if (m) {
            try {
              const parsed = JSON.parse(buf.toString('utf8'));
              blockstates.set(`${m[1]}:${m[2]}`, parsed as RawBlockState);
            } catch {}
          }
        }
      }
    } catch {}
  }

  // Resolve full texture maps & elements via parent chain
  // (vanilla BlockModel + neoforge:composite + Mekanism + Fusion + XyCraft + Modern Industrialization loaders)
  interface ResolvedPart {
    textures: Record<string, string>;
    elements: RawElement[];
    ns: string;
  }
  interface ResolvedModel {
    textures: Record<string, string>;
    elements?: RawElement[];
    parts?: ResolvedPart[];
  }
  const makeFullCube = (faceTex: Partial<Record<ModelFaceDir, string>>): RawElement[] => {
    const faces: Partial<Record<ModelFaceDir, RawFace>> = {};
    for (const dir of ['north', 'south', 'east', 'west', 'up', 'down'] as ModelFaceDir[]) {
      const t = faceTex[dir];
      if (t) faces[dir] = { texture: t };
    }
    if (Object.keys(faces).length === 0) return [];
    return [{ from: [0, 0, 0], to: [16, 16, 16], faces }];
  };
  const makeCubeFromTextures = (texMap: Record<string, string>): RawElement[] => {
    const allKey = texMap.all ? '#all'
      : texMap.texture ? '#texture'
      : texMap.particle ? '#particle'
      : undefined;
    const sideKey = texMap.side ? '#side' : allKey;
    const upKey = texMap.up ? '#up' : texMap.top ? '#top' : texMap.end ? '#end' : sideKey;
    const downKey = texMap.down ? '#down' : texMap.bottom ? '#bottom' : texMap.end ? '#end' : sideKey;
    return makeFullCube({
      north: texMap.north ? '#north' : texMap.front ? '#front' : sideKey,
      south: texMap.south ? '#south' : sideKey,
      east: texMap.east ? '#east' : sideKey,
      west: texMap.west ? '#west' : sideKey,
      up: upKey,
      down: downKey,
    });
  };
  const makeTransmitterCore = (modelPath: string | undefined): RawElement[] => {
    const isLarge = typeof modelPath === 'string' && modelPath.includes('large');
    const lo = isLarge ? 4 : 5;
    const hi = isLarge ? 12 : 11;
    return [{
      from: [lo, lo, lo],
      to: [hi, hi, hi],
      faces: {
        north: { texture: '#center_north' },
        south: { texture: '#center_south' },
        east: { texture: '#center_east' },
        west: { texture: '#center_west' },
        up: { texture: '#center_up' },
        down: { texture: '#center_down' },
      },
    }];
  };
  const normalizeModelRef = (ref: string, defaultNs: string): string => {
    const clean = ref.trim();
    if (clean.includes(':')) return clean;
    // Minecraft defaults un-namespaced resource locations to "minecraft:", e.g. "block/cube_all"
    const mcKey = `minecraft:${clean}`;
    if (models.has(mcKey)) return mcKey;
    return `${defaultNs}:${clean}`;
  };
  const getDefaultModelKey = (blockId: string): string => {
    const bs = blockstates.get(blockId);
    const [ns, name] = blockId.split(':');
    if (bs?.variants && typeof bs.variants === 'object') {
      const firstVal = bs.variants[''] ?? Object.values(bs.variants)[0];
      const pick = Array.isArray(firstVal) ? firstVal[0] : firstVal;
      if (pick && typeof pick.model === 'string') return normalizeModelRef(pick.model, ns);
    }
    if (Array.isArray(bs?.multipart) && bs.multipart[0]?.apply) {
      const apply = bs.multipart[0].apply;
      const pick = Array.isArray(apply) ? apply[0] : apply;
      if (pick && typeof pick.model === 'string') return normalizeModelRef(pick.model, ns);
    }
    return `${ns}:block/${name}`;
  };
  const resolvedCache = new Map<string, ResolvedModel>();
  const resolveInlineModel = (m: RawModel, ns: string, fallbackTextures: Record<string, string>, depth: number): ResolvedModel => {
    if (depth > 10) return { textures: fallbackTextures };
    if (m.loader === 'mekanism:data_based' && m.no_data) {
      return resolveModel(normalizeModelRef(m.no_data, ns), depth + 1);
    }
    if (m.loader === 'modern_industrialization:use_block_model' && m.block) {
      const blockId = normalizeRes(m.block, ns);
      return resolveModel(getDefaultModelKey(blockId), depth + 1);
    }
    if (m.loader === 'modern_industrialization:machine') {
      const casingId = m.casing
        ? (m.casing.includes(':') ? m.casing : `modern_industrialization:${m.casing}`)
        : 'modern_industrialization:lv';
      const [cNs, cName] = casingId.split(':');
      const casingCandidates = [
        `${cNs}:machine_casing/${cName}`,
        `${ns}:machine_casing/${cName}`,
        `${cNs}:block/${cName}`,
      ];
      const casingKey = casingCandidates.find((k) => models.has(k)) ?? casingCandidates[0];
      const casingRes = resolveModel(casingKey, depth + 1);
      const textures: Record<string, string> = { ...fallbackTextures, ...casingRes.textures };
      const ov = m.default_overlays ?? {};
      const ovFaces: Partial<Record<ModelFaceDir, RawFace>> = {};
      const ovTextures: Record<string, string> = {};
      const setOvFace = (dir: ModelFaceDir, key: string, tex: string | undefined) => {
        if (!tex) return;
        ovTextures[key] = tex;
        ovFaces[dir] = { texture: `#${key}` };
      };
      setOvFace('north', '__mi_north', ov.front ?? ov.side);
      setOvFace('south', '__mi_south', ov.back ?? ov.side);
      setOvFace('east', '__mi_east', ov.side);
      setOvFace('west', '__mi_west', ov.side);
      setOvFace('up', '__mi_up', ov.top);
      setOvFace('down', '__mi_down', ov.bottom);
      const hasOverlays = Object.keys(ovFaces).length > 0;
      const overlayEl: RawElement | null = hasOverlays
        ? { from: [-0.02, -0.02, -0.02], to: [16.02, 16.02, 16.02], faces: ovFaces }
        : null;
      if (casingRes.parts && casingRes.parts.length > 0) {
        const parts = [...casingRes.parts];
        if (overlayEl) parts.push({ textures: ovTextures, elements: [overlayEl], ns });
        return { textures, parts };
      }
      const baseEls = (casingRes.elements && casingRes.elements.length > 0)
        ? casingRes.elements
        : makeCubeFromTextures(textures);
      if (overlayEl) {
        return {
          textures: { ...textures, ...ovTextures },
          elements: [...baseEls, overlayEl],
        };
      }
      return { textures, elements: baseEls };
    }
    const parent = m.parent ? resolveModel(normalizeModelRef(m.parent, ns), depth + 1) : { textures: {} as Record<string, string> };
    const textures: Record<string, string> = { ...fallbackTextures, ...parent.textures };
    if (m.textures) {
      for (const [k, v] of Object.entries(m.textures)) {
        if (typeof v === 'string') textures[k] = v;
      }
    }
    if (m.loader === 'xycraft_core:connected_textures') {
      const primaryKey = textures.texture_single
        ? '#texture_single'
        : textures.texture_connected
          ? '#texture_connected'
          : textures.base
            ? '#base'
            : textures.particle
              ? '#particle'
              : undefined;
      if (primaryKey) {
        if (!textures.all) textures.all = primaryKey;
        return {
          textures,
          elements: makeFullCube({
            north: primaryKey,
            south: primaryKey,
            east: primaryKey,
            west: primaryKey,
            up: primaryKey,
            down: primaryKey,
          }),
        };
      }
    }
    if (m.children && Object.keys(m.children).length > 0 && (m.loader === 'neoforge:composite' || m.loader === 'forge:composite' || !m.elements)) {
      const parts: ResolvedPart[] = [];
      for (const child of Object.values(m.children)) {
        const cr = resolveInlineModel(child, ns, textures, depth + 1);
        if (cr.parts && cr.parts.length > 0) {
          parts.push(...cr.parts);
        } else if (cr.elements && cr.elements.length > 0) {
          parts.push({ textures: cr.textures, elements: cr.elements, ns });
        }
      }
      if (parts.length > 0) return { textures, parts };
    }
    if (m.loader === 'mekanism:transmitter' || (parent.elements && m.loader === 'mekanism:transmitter')) {
      return { textures, elements: makeTransmitterCore(m.model) };
    }
    const ownEls = (m.elements && m.elements.length > 0)
      ? m.elements
      : (m.frame && m.frame.length > 0 ? m.frame : undefined);
    if (ownEls) return { textures, elements: ownEls };
    if (parent.parts && parent.parts.length > 0) {
      // Child inherits composite parts with texture overrides applied
      const parts = parent.parts.map((p) => ({
        ...p,
        textures: { ...p.textures, ...(m.textures ?? {}) },
      }));
      return { textures, parts };
    }
    if (parent.elements && parent.elements.length > 0) {
      return { textures, elements: parent.elements };
    }
    if (m.loader === 'fusion:model' || m.type === 'fusion:connecting' || m.type === 'connecting') {
      const fallbackCube = makeCubeFromTextures(textures);
      if (fallbackCube.length > 0) return { textures, elements: fallbackCube };
    }
    return { textures, elements: parent.elements };
  };
  const resolveModel = (modelKey: string, depth = 0): ResolvedModel => {
    if (depth > 10) return { textures: {} };
    const cached = resolvedCache.get(modelKey);
    if (cached) return cached;
    const m = models.get(modelKey);
    if (!m) {
      const empty: ResolvedModel = { textures: {} };
      resolvedCache.set(modelKey, empty);
      return empty;
    }
    const ns = modelKey.split(':')[0] || 'minecraft';
    let res = resolveInlineModel(m, ns, {}, depth);
    // Fallback for custom built-in models (e.g. ae2:block/drive -> ae2:block/drive/drive_base)
    if ((!res.elements || res.elements.length === 0) && (!res.parts || res.parts.length === 0)) {
      const bm = /^([^:]+):block\/([^/]+)$/.exec(modelKey);
      if (bm) {
        const baseCand = `${bm[1]}:block/${bm[2]}/${bm[2]}_base`;
        if (models.has(baseCand)) {
          const baseRes = resolveModel(baseCand, depth + 1);
          if ((baseRes.elements && baseRes.elements.length > 0) || (baseRes.parts && baseRes.parts.length > 0)) {
            res = {
              textures: { ...baseRes.textures, ...res.textures },
              elements: baseRes.elements,
              parts: baseRes.parts,
            };
          }
        }
      }
    }
    resolvedCache.set(modelKey, res);
    return res;
  };

  const resolveTexRef = (texMap: Record<string, string>, key: string | undefined, ns: string): string | undefined => {
    let cur = key;
    for (let i = 0; i < 8 && cur; i++) {
      if (cur.startsWith('#')) {
        cur = texMap[cur.slice(1)];
      } else {
        return normalizeRes(cur, ns);
      }
    }
    return undefined;
  };

  // Build legacy blockFaces map (fast fallback for full cubes)
  const blockFaces: Record<string, { top?: string; bottom?: string; side?: string }> = {};
  const allBlockIds = new Set<string>(blockstates.keys());
  for (const mk of models.keys()) {
    const m = /^([^:]+):block\/([^/]+)$/.exec(mk);
    if (m) allBlockIds.add(`${m[1]}:${m[2]}`);
  }
  for (const blockId of allBlockIds) {
    const [ns] = blockId.split(':');
    const resolved = resolveModel(getDefaultModelKey(blockId));
    const texMap = resolved.textures;
    const all = texMap.all || texMap.texture || texMap.cross || texMap.plant || texMap.crop || texMap.particle;
    const side = resolveTexRef(texMap, texMap.side || texMap.front || texMap.north || texMap.wall || all, ns);
    const top = resolveTexRef(texMap, texMap.top || texMap.up || texMap.end || side || all, ns);
    const bottom = resolveTexRef(texMap, texMap.bottom || texMap.down || texMap.end || side || all, ns);
    if (top || side || bottom) {
      blockFaces[blockId] = { top: top ?? side, bottom: bottom ?? side, side: side ?? top };
    }
  }

  // Bake non-full / rotated / multipart block models into deduplicated block-models.json
  const bakedModels: BakedElement[][] = [];
  const bakedModelHash = new Map<string, number>();
  const bakeModelRef = (rawRef: RawApply, ns: string): { ref: BlockModelRef; trivial: boolean } | null => {
    if (!rawRef || typeof rawRef.model !== 'string') return null;
    const modelKey = normalizeModelRef(rawRef.model, ns);
    const resolved = resolveModel(modelKey);
    const mNs = modelKey.split(':')[0] || ns;
    const parts: ResolvedPart[] = resolved.parts && resolved.parts.length > 0
      ? resolved.parts
      : (resolved.elements && resolved.elements.length > 0
          ? [{ textures: resolved.textures, elements: resolved.elements, ns: mNs }]
          : []);
    if (parts.length === 0) return null;

    const els: BakedElement[] = [];
    for (const part of parts) {
      for (const rawEl of part.elements) {
        if (!rawEl.from || !rawEl.to || !rawEl.faces) continue;
        const faces: Partial<Record<ModelFaceDir, BakedFace>> = {};
        let faceCount = 0;
        for (const dir of ['north', 'south', 'east', 'west', 'up', 'down'] as ModelFaceDir[]) {
          const rf = rawEl.faces[dir];
          if (!rf || !rf.texture) continue;
          const tex = resolveTexRef(part.textures, rf.texture, part.ns);
          if (!tex) continue;
          const bf: BakedFace = { tex };
          if (Array.isArray(rf.uv) && rf.uv.length === 4) {
            bf.uv = [r2(rf.uv[0]), r2(rf.uv[1]), r2(rf.uv[2]), r2(rf.uv[3])];
          }
          if (rf.rotation) bf.rot = rf.rotation;
          if (typeof rf.tintindex === 'number' && rf.tintindex >= 0) bf.tint = true;
          faces[dir] = bf;
          faceCount++;
        }
        if (faceCount === 0) continue;
        const be: BakedElement = {
          from: [r2(rawEl.from[0]), r2(rawEl.from[1]), r2(rawEl.from[2])],
          to: [r2(rawEl.to[0]), r2(rawEl.to[1]), r2(rawEl.to[2])],
          faces,
        };
        if (rawEl.rotation && rawEl.rotation.axis && rawEl.rotation.origin && rawEl.rotation.angle) {
          be.rot = {
            origin: [r2(rawEl.rotation.origin[0]), r2(rawEl.rotation.origin[1]), r2(rawEl.rotation.origin[2])],
            axis: rawEl.rotation.axis,
            angle: rawEl.rotation.angle,
            ...(rawEl.rotation.rescale ? { rescale: true } : {}),
          };
        }
        els.push(be);
      }
    }
    if (els.length === 0) return null;

    const trivial = isTrivialFullCube(els) && !rawRef.x && !rawRef.y;
    const key = JSON.stringify(els);
    let idx = bakedModelHash.get(key);
    if (idx === undefined) {
      idx = bakedModels.length;
      bakedModelHash.set(key, idx);
      bakedModels.push(els);
    }
    const ref: BlockModelRef = { m: idx };
    if (rawRef.x) ref.x = rawRef.x;
    if (rawRef.y) ref.y = rawRef.y;
    return { ref, trivial };
  };

  const blockStateModels: Record<string, BlockStateModels> = {};
  for (const [blockId, bs] of blockstates.entries()) {
    const ns = blockId.split(':')[0] || 'minecraft';
    if (bs.multipart && Array.isArray(bs.multipart) && bs.multipart.length > 0) {
      const rules: MultipartRule[] = [];
      for (const mp of bs.multipart) {
        const applies = Array.isArray(mp.apply) ? mp.apply : [mp.apply];
        const refs: BlockModelRef[] = [];
        for (const a of applies) {
          const b = bakeModelRef(a, ns);
          if (b) { refs.push(b.ref); break; }
        }
        if (refs.length === 0) continue;
        const normWhen = normalizeWhen(mp.when);
        rules.push(normWhen ? { when: normWhen, apply: refs } : { apply: refs });
      }
      if (rules.length > 0) {
        blockStateModels[blockId] = { multipart: rules };
      }
    } else if (bs.variants && typeof bs.variants === 'object') {
      const variants: Record<string, BlockModelRef[]> = {};
      let allTrivial = true;
      for (const [k, v] of Object.entries(bs.variants)) {
        const applies = Array.isArray(v) ? v : [v];
        const first = applies[0];
        if (!first) continue;
        const b = bakeModelRef(first, ns);
        if (!b) continue;
        if (!b.trivial) allTrivial = false;
        variants[k] = [b.ref];
      }
      if (!allTrivial && Object.keys(variants).length > 0) {
        blockStateModels[blockId] = { variants };
      }
    }
  }

  // Filter out unreferenced baked models to keep block-models.json compact
  const usedIndices = new Set<number>();
  for (const entry of Object.values(blockStateModels)) {
    if (entry.variants) {
      for (const arr of Object.values(entry.variants)) for (const r of arr) usedIndices.add(r.m);
    }
    if (entry.multipart) {
      for (const rule of entry.multipart) for (const r of rule.apply) usedIndices.add(r.m);
    }
  }
  const remap = new Map<number, number>();
  const compactModels: BakedElement[][] = [];
  for (const oldIdx of usedIndices) {
    remap.set(oldIdx, compactModels.length);
    compactModels.push(bakedModels[oldIdx]);
  }
  for (const entry of Object.values(blockStateModels)) {
    if (entry.variants) {
      for (const arr of Object.values(entry.variants)) for (const r of arr) r.m = remap.get(r.m) ?? 0;
    }
    if (entry.multipart) {
      for (const rule of entry.multipart) for (const r of rule.apply) r.m = remap.get(r.m) ?? 0;
    }
  }

  // Overlay kubejs/assets lang files last so pack overrides win
  const kubeAssets = path.join(args.source, 'kubejs', 'assets');
  for (const file of walkFiles(kubeAssets)) {
    if (file.endsWith('en_us.json')) {
      try { Object.assign(langEn, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch {}
    } else if (file.endsWith('zh_cn.json')) {
      try { Object.assign(langZh, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch {}
    }
  }

  await fsp.mkdir(args.outDir, { recursive: true });

  // Priority-sorted block textures: minecraft:* & core mods FIRST. Textures larger than
  // the base tile keep native resolution (capped at MAX_TEX_SIZE) and are packed with a
  // variable-size shelf packer; everything else stays on the base tile grid.
  const tile = args.tileSize;
  const MAX_TEX_SIZE = 128;
  const MAX_ATLAS_WIDTH = 8192;
  const MAX_ATLAS_HEIGHT = 4096;
  const MAX_ATLAS_PIXELS = MAX_ATLAS_WIDTH * MAX_ATLAS_HEIGHT;
  const texKeys = Array.from(blockTextures.keys()).sort(
    (a, b) => namespaceRank(a) - namespaceRank(b) || a.localeCompare(b),
  );

  interface BlockTexPlan {
    key: string;
    buf: Buffer;
    cropW: number;
    cropH: number;
    w: number;
    h: number;
    x: number;
    y: number;
  }

  const CONCURRENCY = 24;

  // Decide packed dimensions from metadata before allocating the atlas.
  const plans: BlockTexPlan[] = [];
  for (let start = 0; start < texKeys.length; start += CONCURRENCY) {
    const chunk = texKeys.slice(start, start + CONCURRENCY);
    const metas = await Promise.all(
      chunk.map(async (key): Promise<BlockTexPlan | null> => {
        const buf = blockTextures.get(key)!;
        try {
          const meta = await sharp(buf).metadata();
          const rawW = meta.width ?? tile;
          const rawH = meta.height ?? tile;
          if (rawW <= 0 || rawH <= 0) return null;
          const cropW = rawW;
          const cropH = Math.min(rawH, rawW);
          let w: number;
          let h: number;
          if (cropW <= tile) {
            w = tile;
            h = tile;
          } else {
            const scale = Math.min(1, MAX_TEX_SIZE / cropW);
            w = Math.max(1, Math.round(cropW * scale));
            h = Math.max(1, Math.round(cropH * scale));
          }
          return { key, buf, cropW, cropH, w, h, x: 0, y: 0 };
        } catch {
          return null;
        }
      }),
    );
    for (const plan of metas) if (plan) plans.push(plan);
  }

  let totalArea = 0;
  const selected: BlockTexPlan[] = [];
  for (const plan of plans) {
    const area = plan.w * plan.h;
    if (totalArea + area > MAX_ATLAS_PIXELS) continue;
    totalArea += area;
    selected.push(plan);
  }
  const dropped = plans.length - selected.length;

  const packShelf = (items: BlockTexPlan[], width: number): number => {
    const sorted = [...items].sort(
      (a, b) => b.h - a.h || b.w - a.w || a.key.localeCompare(b.key),
    );
    let x = 0;
    let y = 0;
    let rowH = 0;
    for (const item of sorted) {
      if (x > 0 && x + item.w > width) {
        y += rowH;
        x = 0;
        rowH = 0;
      }
      item.x = x;
      item.y = y;
      x += item.w;
      rowH = Math.max(rowH, item.h);
    }
    return y + rowH;
  };

  let width = totalArea <= MAX_ATLAS_HEIGHT * MAX_ATLAS_HEIGHT ? MAX_ATLAS_HEIGHT : MAX_ATLAS_WIDTH;
  let height = packShelf(selected, width);
  if (height > MAX_ATLAS_HEIGHT && width < MAX_ATLAS_WIDTH) {
    width = MAX_ATLAS_WIDTH;
    height = packShelf(selected, width);
  }
  while (height > MAX_ATLAS_HEIGHT && selected.length > 0) {
    selected.pop();
    height = packShelf(selected, width);
  }
  height = Math.max(tile, Math.ceil(height / tile) * tile);

  const atlasMap: Record<string, { u: number; v: number; w: number; h: number }> = {};
  const atlasRaw = Buffer.alloc(width * height * 4);
  let tileCount = 0;
  let largeCount = 0;

  for (let start = 0; start < selected.length; start += CONCURRENCY) {
    const chunk = selected.slice(start, start + CONCURRENCY);
    await Promise.all(
      chunk.map(async (plan) => {
        try {
          const rawTile = await sharp(plan.buf)
            .extract({ left: 0, top: 0, width: plan.cropW, height: plan.cropH })
            .resize(plan.w, plan.h, { kernel: sharp.kernel.nearest })
            .ensureAlpha()
            .raw()
            .toBuffer();
          for (let row = 0; row < plan.h; row++) {
            const srcOff = row * plan.w * 4;
            const dstOff = ((plan.y + row) * width + plan.x) * 4;
            rawTile.copy(atlasRaw, dstOff, srcOff, srcOff + plan.w * 4);
          }
          atlasMap[plan.key] = {
            u: plan.x / width,
            v: plan.y / height,
            w: plan.w / width,
            h: plan.h / height,
          };
          if (plan.w > tile || plan.h > tile) largeCount++;
          tileCount++;
        } catch {}
      }),
    );
  }

  if (tileCount > 0) {
    console.log(
      `[assets] Encoding ${tileCount} block textures (${width}x${height}, ${largeCount} larger than ${tile}px) to PNG...`,
    );
    const atlasPngPath = path.join(args.outDir, 'atlas-v2.png');
    await sharp(atlasRaw, { raw: { width, height, channels: 4 } })
      .png({ compressionLevel: 7 })
      .toFile(atlasPngPath);
    const pngMB = (await fsp.stat(atlasPngPath)).size / 1024 / 1024;
    console.log(`[assets] atlas-v2.png: ${pngMB.toFixed(2)} MB (${width}x${height})`);
  }
  if (dropped > 0) {
    console.log(`[assets] Dropped ${dropped} block textures to stay within the atlas budget`);
  }

  const mcTiles = Object.keys(atlasMap).filter((k) => k.startsWith('minecraft:')).length;
  await fsp.writeFile(
    path.join(args.outDir, 'atlas-v2.json'),
    JSON.stringify({ packId: args.pack, tileSize: tile, width, height, textures: atlasMap }),
  );
  await fsp.writeFile(path.join(args.outDir, 'block-faces.json'), JSON.stringify(blockFaces));
  const modelsJson = JSON.stringify({ models: compactModels, states: blockStateModels });
  await fsp.writeFile(path.join(args.outDir, 'block-models.json'), modelsJson);
  await fsp.writeFile(path.join(args.outDir, 'lang-v2.json'), JSON.stringify({ en_us: langEn, zh_cn: langZh }));
  console.log(
    `[assets] Wrote block atlas (${tileCount} tiles, ${mcTiles} minecraft:*), ${Object.keys(blockFaces).length} block-faces, ${Object.keys(blockStateModels).length} block-models (${compactModels.length} unique, ${(Buffer.byteLength(modelsJson) / 1024 / 1024).toFixed(2)} MB), ${Object.keys(langZh).length} zh_cn (grass_block=${langZh['block.minecraft.grass_block'] ?? 'MISSING'})`,
  );

  if (!args.skipIcons) {
    const iconSources = new Map<string, string>();
    const iconFluxDir = path.join(args.source, 'IconFlux');
    if (fs.existsSync(iconFluxDir)) {
      const enLookup = new Map<string, string>();
      for (const [k, v] of Object.entries(langEn)) {
        const m = /^(item|block)\.([^.]+)\.(.+)$/.exec(k);
        if (m && typeof v === 'string') enLookup.set(`${m[2]}|${v.trim().toLowerCase()}`, `${m[2]}:${m[3]}`);
      }
      for (const f of walkFiles(iconFluxDir).filter((x) => x.endsWith('.png'))) {
        const rel = path.relative(iconFluxDir, f);
        const modId = rel.split(path.sep)[0]?.toLowerCase();
        const baseName = path.basename(f, '.png').replace(/^\d+_/, '').trim().toLowerCase();
        const itemId = enLookup.get(`${modId}|${baseName}`);
        if (itemId) iconSources.set(itemId, f);
      }
    }
    const exportDir = path.join(args.source, 'icon-exports-x64');
    if (fs.existsSync(exportDir)) {
      for (const f of fs.readdirSync(exportDir).filter((x) => x.endsWith('.png'))) {
        const stem = f.slice(0, -4);
        const sep = stem.indexOf('__');
        if (sep > 0) iconSources.set(`${stem.slice(0, sep)}:${stem.slice(sep + 2)}`, path.join(exportDir, f));
      }
    }

    if (iconSources.size > 0) {
      const iconSize = args.iconSize;
      const gridPerSheet = 64;
      const sheetPx = gridPerSheet * iconSize;
      const perSheet = gridPerSheet * gridPerSheet;
      const allEntries = Array.from(iconSources.entries()).sort((a, b) => a[0].localeCompare(b[0]));
      const iconIndex: Record<string, [number, number, number]> = {};
      const sheets: string[] = [];

      const totalSheets = Math.ceil(allEntries.length / perSheet);
      for (let s = 0; s < totalSheets; s++) {
        const batch = allEntries.slice(s * perSheet, (s + 1) * perSheet);
        const sheetRaw = Buffer.alloc(sheetPx * sheetPx * 4);
        let okCount = 0;
        for (let start = 0; start < batch.length; start += CONCURRENCY) {
          const chunk = batch.slice(start, start + CONCURRENCY);
          await Promise.all(
            chunk.map(async ([itemId, filePath], offset) => {
              const i = start + offset;
              const col = i % gridPerSheet;
              const row = Math.floor(i / gridPerSheet);
              try {
                const buf = await fsp.readFile(filePath);
                if (buf.length < 64) return;
                const rawIcon = await sharp(buf)
                  .resize(iconSize, iconSize, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
                  .ensureAlpha()
                  .raw()
                  .toBuffer();
                const baseX = col * iconSize;
                const baseY = row * iconSize;
                for (let y = 0; y < iconSize; y++) {
                  const srcOff = y * iconSize * 4;
                  const dstOff = ((baseY + y) * sheetPx + baseX) * 4;
                  rawIcon.copy(sheetRaw, dstOff, srcOff, srcOff + iconSize * 4);
                }
                iconIndex[itemId] = [s, col, row];
                okCount++;
              } catch {}
            }),
          );
        }
        const sheetName = `icons-${s}.png`;
        sheets.push(sheetName);
        if (okCount > 0) {
          await sharp(sheetRaw, { raw: { width: sheetPx, height: sheetPx, channels: 4 } })
            .png({ compressionLevel: 7 })
            .toFile(path.join(args.outDir, sheetName));
        }
        console.log(`[assets] Packed ${sheetName}: ${okCount} icons`);
      }

      await fsp.writeFile(
        path.join(args.outDir, 'icons-v2.json'),
        JSON.stringify({ packId: args.pack, iconSize, gridPerSheet, sheetSize: sheetPx, sheets, items: iconIndex }),
      );
    }
  }

  console.log('[assets] Done!');
}

main().catch((err) => {
  console.error('[assets] Fatal error:', err);
  process.exit(1);
});
