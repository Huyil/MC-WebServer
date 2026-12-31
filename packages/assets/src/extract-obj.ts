/**
 * NeoForge .obj / .obj.ie / .mtl Block Model Extractor.
 *
 * Scans <source>/mods/*.jar for block OBJ models across all mods and outputs pre-triangulated JSON meshes:
 *   <out>/<ns>/<name>.json
 *   <out>/manifest.json
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import yauzl from 'yauzl';

interface CliArgs {
  source: string;
  pack: string;
  outDir: string;
}

interface RawModelJson {
  parent?: string;
  loader?: string;
  model?: string;
  mtl_override?: string;
  flip_v?: boolean;
  textures?: Record<string, string>;
  inner_model?: RawModelJson;
  children?: Record<string, RawModelJson>;
}

interface RawBlockstateModel {
  model?: string;
}

interface RawBlockstateJson {
  variants?: Record<string, RawBlockstateModel | RawBlockstateModel[]>;
  multipart?: Array<{ apply?: RawBlockstateModel | RawBlockstateModel[] }>;
}

interface ResolvedObjModel {
  loader: string;
  model: string;
  mtlOverride?: string;
  flipV: boolean;
  textures: Record<string, string>;
}

interface ObjMeshPart {
  tex: string;
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
}

interface ObjMeshData {
  flipV: boolean;
  parts: ObjMeshPart[];
}

interface ObjManifestEntry {
  mesh: string;
  defaultAxis?: 'x' | 'y' | 'z';
}

// Explicit partial-model overrides where the blockstate only points to a hub/particle model
const EXPLICIT_OVERRIDES: Array<{
  blockId: string;
  objPath: string;
  texModel: string;
  flipV?: boolean;
  defaultAxis?: 'x' | 'y' | 'z';
}> = [
  {
    blockId: 'create:water_wheel',
    objPath: 'assets/create/models/block/water_wheel/water_wheel.obj',
    texModel: 'create:block/large_water_wheel/textures',
    flipV: true,
    defaultAxis: 'y',
  },
  {
    blockId: 'create:large_water_wheel',
    objPath: 'assets/create/models/block/large_water_wheel/waterwheel_large.obj',
    texModel: 'create:block/large_water_wheel/textures',
    flipV: true,
    defaultAxis: 'y',
  },
  {
    blockId: 'create:crushing_wheel',
    objPath: 'assets/create/models/block/crushing_wheel/crushing_wheel.obj',
    texModel: 'create:block/crushing_wheel/textures',
    flipV: true,
    defaultAxis: 'y',
  },
  {
    blockId: 'create:flywheel',
    objPath: 'assets/create/models/block/flywheel/flywheel.obj',
    texModel: 'create:block/flywheel/block',
    flipV: true,
    defaultAxis: 'y',
  },
];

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
  const source =
    map.get('source') ??
    map.get('instance') ??
    process.env.MC_INSTANCE_DIR ??
    process.env.NEOFORGE_DIR ??
    process.env.ATM10SKY_DIR ??
    '';
  const pack = map.get('pack') ?? 'webmodpacks';
  if (!source) {
    console.error('Missing source directory: pass --source "<NeoForge instance dir>" or set MC_INSTANCE_DIR');
    process.exit(1);
  }
  const root = path.resolve(import.meta.dirname, '../../..');
  const outDir = map.get('out') ?? path.join(root, 'data', 'packs', pack, 'index', 'obj');
  return { source, pack, outDir };
}

function isObjFile(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith('.obj') || lower.endsWith('.obj.ie');
}

function jarHasObjEntries(zipPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return resolve(false);
      let found = false;
      zip.readEntry();
      zip.on('entry', (entry) => {
        if (!/\/$/.test(entry.fileName) && isObjFile(entry.fileName)) {
          found = true;
          zip.close();
          return;
        }
        zip.readEntry();
      });
      zip.on('close', () => resolve(found));
      zip.on('end', () => resolve(found));
      zip.on('error', () => resolve(found));
    });
  });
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

function normalizeRes(ref: string, defaultNs: string): string {
  const clean = ref.trim().replace(/\\/g, '/');
  if (clean.includes(':')) return clean;
  return `${defaultNs}:${clean}`;
}

function resolveAssetPath(ref: string, defaultNs: string, map: Map<string, unknown>): string {
  const norm = normalizeRes(ref, defaultNs);
  const colon = norm.indexOf(':');
  const ns = colon >= 0 ? norm.slice(0, colon) : defaultNs;
  const rel = (colon >= 0 ? norm.slice(colon + 1) : norm).replace(/^\/+/, '');
  const candidates = rel.startsWith('models/')
    ? [`assets/${ns}/${rel}`]
    : [`assets/${ns}/models/${rel}`, `assets/${ns}/${rel}`];
  for (const c of candidates) {
    if (map.has(c)) return c;
  }
  return candidates[0];
}

function isObjLoader(loader?: string): boolean {
  if (!loader) return false;
  return (
    loader === 'neoforge:obj' ||
    loader === 'forge:obj' ||
    loader === 'immersiveengineering:ie_obj' ||
    loader.endsWith(':obj')
  );
}

function round4(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10000) / 10000;
}

function parseMtl(text: string): Map<string, string> {
  const mats = new Map<string, string>();
  let cur = '';
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const sp = line.search(/\s/);
    if (sp < 0) continue;
    const key = line.slice(0, sp).trim();
    const val = line.slice(sp + 1).trim();
    if (key === 'newmtl') {
      cur = val;
    } else if ((key === 'map_Kd' || key === 'map_kd') && cur) {
      mats.set(cur, val);
    }
  }
  return mats;
}

function resolveTexRef(texMap: Record<string, string>, raw: string | undefined, defaultNs: string): string | null {
  let cur = raw?.trim();
  for (let i = 0; i < 8 && cur; i++) {
    if (cur.startsWith('#')) {
      cur = texMap[cur.slice(1)];
    } else {
      return normalizeRes(cur, defaultNs);
    }
  }
  return null;
}

function parseObjToParts(
  objText: string,
  objPath: string,
  mtlOverridePath: string | null,
  mtlMap: Map<string, Map<string, string>>,
  texMap: Record<string, string>,
  defaultNs: string,
  flipV: boolean,
): ObjMeshData {
  const verts: Array<[number, number, number]> = [];
  const texs: Array<[number, number]> = [];
  const norms: Array<[number, number, number]> = [];

  const defaultMtlCand = objPath.replace(/\.obj(\.ie)?$/i, '.mtl');
  let activeMtl: Map<string, string> =
    (mtlOverridePath ? mtlMap.get(mtlOverridePath) : undefined) ?? mtlMap.get(defaultMtlCand) ?? new Map();
  let currentTex =
    resolveTexRef(texMap, texMap.particle || Object.values(texMap)[0], defaultNs) ?? 'minecraft:block/stone';

  const partsByTex = new Map<
    string,
    { positions: number[]; normals: number[]; uvs: number[]; indices: number[]; vertMap: Map<string, number> }
  >();

  const getPart = (tex: string) => {
    let p = partsByTex.get(tex);
    if (!p) {
      p = { positions: [], normals: [], uvs: [], indices: [], vertMap: new Map() };
      partsByTex.set(tex, p);
    }
    return p;
  };

  for (const rawLine of objText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const tokens = line.split(/\s+/);
    const cmd = tokens[0];

    if (cmd === 'v' && tokens.length >= 4) {
      const x = Number(tokens[1]);
      const y = Number(tokens[2]);
      const z = Number(tokens[3]);
      verts.push([Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0, Number.isFinite(z) ? z : 0]);
    } else if (cmd === 'vt' && tokens.length >= 3) {
      const u = Number(tokens[1]);
      const vRaw = Number(tokens[2]);
      const uSafe = Number.isFinite(u) ? u : 0;
      const vSafe = Number.isFinite(vRaw) ? vRaw : 0;
      texs.push([uSafe, flipV ? 1 - vSafe : vSafe]);
    } else if (cmd === 'vn' && tokens.length >= 4) {
      const nx = Number(tokens[1]);
      const ny = Number(tokens[2]);
      const nz = Number(tokens[3]);
      norms.push([Number.isFinite(nx) ? nx : 0, Number.isFinite(ny) ? ny : 1, Number.isFinite(nz) ? nz : 0]);
    } else if (cmd === 'mtllib' && tokens.length >= 2 && !mtlOverridePath) {
      const libRef = tokens.slice(1).join(' ').trim().replace(/\\/g, '/');
      let found: Map<string, string> | undefined;
      if (libRef.includes(':')) {
        found = mtlMap.get(resolveAssetPath(libRef, defaultNs, mtlMap));
      } else {
        const dir = path.posix.dirname(objPath);
        const cand = path.posix.normalize(path.posix.join(dir, libRef));
        found = mtlMap.get(cand);
      }
      if (found) activeMtl = found;
    } else if (cmd === 'usemtl' && tokens.length >= 2) {
      const matName = tokens.slice(1).join(' ');
      const mapKd = activeMtl.get(matName);
      const resolved = resolveTexRef(texMap, mapKd, defaultNs);
      if (resolved) currentTex = resolved;
    } else if (cmd === 'f' && tokens.length >= 4) {
      const part = getPart(currentTex);
      const faceIdx: number[] = [];
      for (let i = 1; i < tokens.length; i++) {
        const key = tokens[i];
        let outIdx = part.vertMap.get(key);
        if (outIdx === undefined) {
          const [viStr, vtiStr, vniStr] = key.split('/');
          const vi = Number(viStr);
          const v =
            Number.isFinite(vi) && vi !== 0
              ? (verts[vi > 0 ? vi - 1 : verts.length + vi] ?? [0, 0, 0])
              : [0, 0, 0];
          const vti = vtiStr ? Number(vtiStr) : 0;
          const vt =
            Number.isFinite(vti) && vti !== 0
              ? (texs[vti > 0 ? vti - 1 : texs.length + vti] ?? [0, 0])
              : [0, 0];
          const vni = vniStr ? Number(vniStr) : 0;
          const vn =
            Number.isFinite(vni) && vni !== 0
              ? (norms[vni > 0 ? vni - 1 : norms.length + vni] ?? [0, 1, 0])
              : [0, 1, 0];

          outIdx = part.positions.length / 3;
          part.positions.push(round4(v[0]), round4(v[1]), round4(v[2]));
          part.uvs.push(round4(vt[0]), round4(vt[1]));
          part.normals.push(round4(vn[0]), round4(vn[1]), round4(vn[2]));
          part.vertMap.set(key, outIdx);
        }
        faceIdx.push(outIdx);
      }
      // Fan triangulation for triangles, quads, and n-gons
      for (let i = 1; i + 1 < faceIdx.length; i++) {
        part.indices.push(faceIdx[0], faceIdx[i], faceIdx[i + 1]);
      }
    }
  }

  const parts: ObjMeshPart[] = [];
  for (const [tex, p] of partsByTex) {
    if (p.indices.length === 0) continue;
    parts.push({ tex, positions: p.positions, normals: p.normals, uvs: p.uvs, indices: p.indices });
  }
  return { flipV, parts };
}

async function writeFileEnsured(target: string, buf: Buffer): Promise<void> {
  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.writeFile(target, buf);
}

function collectBlockstateModels(bs: RawBlockstateJson): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const addPick = (entry?: RawBlockstateModel | RawBlockstateModel[]) => {
    if (!entry) return;
    const arr = Array.isArray(entry) ? entry : [entry];
    for (const item of arr) {
      if (item?.model && !seen.has(item.model)) {
        seen.add(item.model);
        out.push(item.model);
      }
    }
  };
  if (bs.variants) {
    if (bs.variants['']) addPick(bs.variants['']);
    for (const [k, v] of Object.entries(bs.variants)) {
      if (k !== '') addPick(v);
    }
  }
  if (bs.multipart) {
    for (const part of bs.multipart) {
      addPick(part?.apply);
    }
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const modsDir = path.join(args.source, 'mods');
  if (!fs.existsSync(modsDir)) throw new Error(`Mods directory not found: ${modsDir}`);

  console.log(`[extract-obj] Scanning ${modsDir} -> ${args.outDir}`);
  const entries = await fsp.readdir(modsDir, { withFileTypes: true });
  const jars = entries
    .filter((e) => e.isFile() && e.name.endsWith('.jar'))
    .map((e) => path.join(modsDir, e.name))
    .sort((a, b) => a.localeCompare(b));

  const models = new Map<string, RawModelJson>();
  const objFiles = new Map<string, string>();
  const mtlFiles = new Map<string, Map<string, string>>();
  const blockstates = new Map<string, RawBlockstateJson>();

  for (const jar of jars) {
    let hasObj = false;
    try {
      hasObj = await jarHasObjEntries(jar);
    } catch {
      continue;
    }
    if (!hasObj) continue;

    let found: Map<string, Buffer>;
    try {
      found = await readZipEntries(jar, (n) => {
        return (
          isObjFile(n) ||
          n.toLowerCase().endsWith('.mtl') ||
          (/^assets\/[^/]+\/models\/(?!item\/).+\.json$/.test(n)) ||
          (/^assets\/[^/]+\/blockstates\/[^/]+\.json$/.test(n))
        );
      });
    } catch {
      continue;
    }
    console.log(`[extract-obj] Inspecting ${path.basename(jar)}`);

    for (const [name, buf] of found) {
      if (isObjFile(name)) {
        objFiles.set(name, buf.toString('utf8'));
      } else if (name.toLowerCase().endsWith('.mtl')) {
        mtlFiles.set(name, parseMtl(buf.toString('utf8')));
      } else if (name.includes('/models/') && name.endsWith('.json')) {
        const m = /^assets\/([^/]+)\/models\/(.+)\.json$/.exec(name);
        if (m) {
          try {
            const parsed = JSON.parse(buf.toString('utf8'));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              models.set(`${m[1]}:${m[2]}`, parsed as RawModelJson);
            }
          } catch {}
        }
      } else if (name.includes('/blockstates/') && name.endsWith('.json')) {
        const m = /^assets\/([^/]+)\/blockstates\/([^/]+)\.json$/.exec(name);
        if (m) {
          try {
            const parsed = JSON.parse(buf.toString('utf8'));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              blockstates.set(`${m[1]}:${m[2]}`, parsed as RawBlockstateJson);
            }
          } catch {}
        }
      }
    }
  }

  const resolveModelTextures = (modelKey: string, depth = 0): Record<string, string> => {
    if (depth > 10) return {};
    const m = models.get(modelKey);
    if (!m) return {};
    const ns = modelKey.split(':')[0] || 'minecraft';
    const parent = m.parent ? resolveModelTextures(normalizeRes(m.parent, ns), depth + 1) : {};
    return { ...parent, ...(m.textures ?? {}) };
  };

  const resolveObjModel = (
    defOrKey: string | RawModelJson,
    defaultNs: string,
    depth = 0,
  ): ResolvedObjModel | null => {
    if (depth > 10) return null;
    let def: RawModelJson | undefined;
    let curNs = defaultNs;
    if (typeof defOrKey === 'string') {
      const key = normalizeRes(defOrKey, defaultNs);
      curNs = key.split(':')[0] || defaultNs;
      def = models.get(key);
    } else {
      def = defOrKey;
    }
    if (!def || typeof def !== 'object') return null;

    const parentTextures = def.parent ? resolveModelTextures(normalizeRes(def.parent, curNs), depth + 1) : {};
    const localTextures: Record<string, string> = { ...parentTextures, ...(def.textures ?? {}) };

    // Wrapper loaders: immersiveengineering:basic_split / immersiveengineering:mirror
    if (
      (def.loader === 'immersiveengineering:basic_split' || def.loader === 'immersiveengineering:mirror') &&
      def.inner_model &&
      typeof def.inner_model === 'object'
    ) {
      const inner = resolveObjModel(def.inner_model, curNs, depth + 1);
      if (inner) {
        return {
          ...inner,
          textures: { ...localTextures, ...inner.textures },
        };
      }
    }

    // Direct OBJ loader: neoforge:obj, forge:obj, immersiveengineering:ie_obj
    if (isObjLoader(def.loader)) {
      const parentObj = def.parent ? resolveObjModel(normalizeRes(def.parent, curNs), curNs, depth + 1) : null;
      const modelRef = def.model ?? parentObj?.model;
      if (!modelRef) return null;
      const mtlOverride = def.mtl_override ?? parentObj?.mtlOverride;
      const flipV = def.flip_v ?? parentObj?.flipV ?? true;
      return {
        loader: def.loader!,
        model: normalizeRes(modelRef, curNs),
        mtlOverride: mtlOverride ? normalizeRes(mtlOverride, curNs) : undefined,
        flipV: Boolean(flipV),
        textures: { ...(parentObj?.textures ?? {}), ...localTextures },
      };
    }

    // Composite loader (e.g. XyCraft): check parent first, then children
    if (def.loader === 'neoforge:composite') {
      if (def.parent) {
        const parentObj = resolveObjModel(normalizeRes(def.parent, curNs), curNs, depth + 1);
        if (parentObj) {
          return {
            ...parentObj,
            textures: { ...parentObj.textures, ...(def.textures ?? {}) },
          };
        }
      }
      if (def.children && typeof def.children === 'object') {
        for (const child of Object.values(def.children)) {
          if (!child || typeof child !== 'object') continue;
          const childObj = resolveObjModel(child, curNs, depth + 1);
          if (childObj) {
            return {
              ...childObj,
              textures: { ...localTextures, ...childObj.textures },
            };
          }
        }
      }
      return null;
    }

    // No explicit loader: inherit through parent chain
    if (!def.loader && def.parent) {
      const parentObj = resolveObjModel(normalizeRes(def.parent, curNs), curNs, depth + 1);
      if (parentObj) {
        const modelRef = def.model ? normalizeRes(def.model, curNs) : parentObj.model;
        const mtlOverride = def.mtl_override ? normalizeRes(def.mtl_override, curNs) : parentObj.mtlOverride;
        const flipV = def.flip_v ?? parentObj.flipV;
        return {
          ...parentObj,
          model: modelRef,
          mtlOverride,
          flipV: Boolean(flipV),
          textures: { ...parentObj.textures, ...(def.textures ?? {}) },
        };
      }
    }

    return null;
  };

  const blocks: Record<string, ObjManifestEntry> = {};
  let missingObjCount = 0;
  let emptyMeshCount = 0;

  const emitBlockMesh = async (
    blockId: string,
    objPath: string,
    texMap: Record<string, string>,
    flipV: boolean,
    mtlOverridePath: string | null = null,
    defaultAxis?: 'x' | 'y' | 'z',
  ) => {
    const objText = objFiles.get(objPath);
    if (!objText) {
      missingObjCount++;
      console.log(`[extract-obj] Missing OBJ for ${blockId}: ${objPath}`);
      return;
    }
    const [ns, name] = blockId.split(':');
    let meshData: ObjMeshData;
    try {
      meshData = parseObjToParts(objText, objPath, mtlOverridePath, mtlFiles, texMap, ns, flipV);
    } catch (err) {
      console.log(`[extract-obj] Failed to parse OBJ for ${blockId} (${objPath}): ${String(err)}`);
      return;
    }
    if (meshData.parts.length === 0) {
      emptyMeshCount++;
      return;
    }

    const meshRel = `${ns}/${name}.json`;
    await writeFileEnsured(path.join(args.outDir, meshRel), Buffer.from(JSON.stringify(meshData), 'utf8'));
    blocks[blockId] = { mesh: meshRel, ...(defaultAxis ? { defaultAxis } : {}) };
    const totalTris = meshData.parts.reduce((s, p) => s + p.indices.length / 3, 0);
    console.log(`[extract-obj] Extracted ${blockId} -> ${meshRel} (${meshData.parts.length} parts, ${totalTris} tris)`);
  };

  // 1. Explicit overrides for Create dynamic partial models
  for (const ov of EXPLICIT_OVERRIDES) {
    const texMap = resolveModelTextures(ov.texModel);
    await emitBlockMesh(ov.blockId, ov.objPath, texMap, ov.flipV ?? true, null, ov.defaultAxis);
  }

  // 2. Auto-detect any blockstate whose model resolves to an OBJ loader
  for (const [blockId, bs] of blockstates) {
    if (blocks[blockId]) continue;
    const candidates = collectBlockstateModels(bs);
    if (candidates.length === 0) continue;
    const [ns] = blockId.split(':');

    let resolved: ResolvedObjModel | null = null;
    for (const cand of candidates) {
      resolved = resolveObjModel(cand, ns);
      if (resolved) break;
    }
    if (!resolved) continue;

    const objPath = resolveAssetPath(resolved.model, ns, objFiles);
    const mtlOverridePath = resolved.mtlOverride
      ? resolveAssetPath(resolved.mtlOverride, ns, mtlFiles)
      : null;
    await emitBlockMesh(blockId, objPath, resolved.textures, resolved.flipV, mtlOverridePath);
  }

  await writeFileEnsured(
    path.join(args.outDir, 'manifest.json'),
    Buffer.from(
      JSON.stringify({ packId: args.pack, generatedAt: new Date().toISOString(), blocks }, null, 2),
      'utf8',
    ),
  );

  const byNs = new Map<string, number>();
  for (const blockId of Object.keys(blocks)) {
    const ns = blockId.split(':')[0];
    byNs.set(ns, (byNs.get(ns) ?? 0) + 1);
  }
  console.log(`[extract-obj] Done: ${Object.keys(blocks).length} OBJ block models (missingObj=${missingObjCount}, emptyMesh=${emptyMeshCount})`);
  for (const [ns, count] of Array.from(byNs.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    console.log(`[extract-obj]   ${ns}: ${count}`);
  }
}

main().catch((err) => {
  console.error('[extract-obj] Failed:', err);
  process.exit(1);
});
