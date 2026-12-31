/**
 * GeckoLib Block Model & Animation Extractor.
 *
 * Scans <source>/mods/*.jar for:
 *   1. assets/<ns>/geo/block[/models]/<name>.geo.json
 *   2. assets/<ns>/geo/<name>.geo.json (only when assets/<ns>/blockstates/<name>.json exists in the same jar)
 *
 * Outputs:
 *   <out>/geo/<ns>/<name>.geo.json
 *   <out>/animations/<ns>/<name>.animation.json   (optional)
 *   <out>/textures/<ns>/<name>.png
 *   <out>/textures/<ns>/<name>_glowmask.png       (optional)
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

interface GeckoBlockAssetEntry {
  geo: string;
  animation?: string;
  texture: string;
  glowmask?: string;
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
  const outDir = map.get('out') ?? path.join(root, 'data', 'packs', pack, 'index', 'gecko');
  return { source, pack, outDir };
}

function listZipEntries(zipPath: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const out: string[] = [];
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error(`Cannot open ${zipPath}`));
      zip.readEntry();
      zip.on('entry', (entry) => {
        if (!/\/$/.test(entry.fileName)) {
          out.push(entry.fileName);
        }
        zip.readEntry();
      });
      zip.on('end', () => resolve(out));
      zip.on('error', reject);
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

async function writeFileEnsured(target: string, buf: Buffer): Promise<void> {
  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.writeFile(target, buf);
}

const GEO_BLOCK_RE = /^assets\/([^/]+)\/geo\/block\/(?:models\/)?([^/]+)\.geo\.json$/;
const GEO_ROOT_RE = /^assets\/([^/]+)\/geo\/([^/]+)\.geo\.json$/;
const ANIM_BLOCK_RE = /^assets\/([^/]+)\/animations\/block\/(?:models\/)?([^/]+)\.animation\.json$/;
const ANIM_ROOT_EXACT_RE = /^assets\/([^/]+)\/animations\/([^/]+)\.animation\.json$/;
const ANIM_ROOT_ALT_RE = /^assets\/([^/]+)\/animations\/([^/]+)_animations?\.json$/;
const BLOCKSTATE_RE = /^assets\/([^/]+)\/blockstates\/([^/]+)\.json$/;
const TEX_MODEL_RE = /^assets\/([^/]+)\/textures\/block\/models\/([^/]+)\.png$/;
const TEX_BLOCK_RE = /^assets\/([^/]+)\/textures\/block\/([^/]+)\.png$/;
const TEX_BLOCKS_RE = /^assets\/([^/]+)\/textures\/blocks\/([^/]+)\.png$/;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const modsDir = path.join(args.source, 'mods');
  if (!fs.existsSync(modsDir)) {
    throw new Error(`Mods directory not found: ${modsDir}`);
  }

  console.log(`[extract-gecko] Scanning ${modsDir} -> ${args.outDir}`);
  const entries = await fsp.readdir(modsDir, { withFileTypes: true });
  const jars = entries
    .filter((e) => e.isFile() && e.name.endsWith('.jar'))
    .map((e) => path.join(modsDir, e.name))
    .sort((a, b) => a.localeCompare(b));

  const geosBlock = new Map<string, { ns: string; name: string; buf: Buffer }>();
  const geosRoot = new Map<string, { ns: string; name: string; buf: Buffer }>();
  const animsBlock = new Map<string, Buffer>();
  const animsRootExact = new Map<string, Buffer>();
  const animsRootAlt = new Map<string, Buffer>();
  const texModels = new Map<string, Buffer>();
  const texBlocks = new Map<string, Buffer>();
  const texBlocksPlural = new Map<string, Buffer>();

  for (const jar of jars) {
    // Fast central-directory scan to avoid decompressing jars without GeckoLib block geos
    let entryNames: string[];
    try {
      entryNames = await listZipEntries(jar);
    } catch {
      continue;
    }

    const jarBlockstates = new Set<string>();
    for (const n of entryNames) {
      const m = BLOCKSTATE_RE.exec(n);
      if (m) jarBlockstates.add(`${m[1]}:${m[2]}`);
    }

    let jarHasBlockGeo = false;
    for (const n of entryNames) {
      if (GEO_BLOCK_RE.test(n)) {
        jarHasBlockGeo = true;
        break;
      }
      const m = GEO_ROOT_RE.exec(n);
      if (m && jarBlockstates.has(`${m[1]}:${m[2]}`)) {
        jarHasBlockGeo = true;
        break;
      }
    }
    if (!jarHasBlockGeo) continue;

    let found: Map<string, Buffer>;
    try {
      found = await readZipEntries(jar, (n) => {
        if (GEO_BLOCK_RE.test(n) || ANIM_BLOCK_RE.test(n)) return true;
        if (TEX_MODEL_RE.test(n) || TEX_BLOCK_RE.test(n) || TEX_BLOCKS_RE.test(n)) return true;
        let m = GEO_ROOT_RE.exec(n);
        if (m) return jarBlockstates.has(`${m[1]}:${m[2]}`);
        m = ANIM_ROOT_EXACT_RE.exec(n);
        if (m) return jarBlockstates.has(`${m[1]}:${m[2]}`);
        m = ANIM_ROOT_ALT_RE.exec(n);
        if (m) return jarBlockstates.has(`${m[1]}:${m[2]}`);
        return false;
      });
    } catch {
      continue;
    }

    console.log(`[extract-gecko] Inspecting ${path.basename(jar)}`);
    for (const [name, buf] of found) {
      let m = GEO_BLOCK_RE.exec(name);
      if (m) {
        const id = `${m[1]}:${m[2]}`;
        geosBlock.set(id, { ns: m[1], name: m[2], buf });
        continue;
      }
      m = GEO_ROOT_RE.exec(name);
      if (m) {
        const id = `${m[1]}:${m[2]}`;
        if (jarBlockstates.has(id)) {
          geosRoot.set(id, { ns: m[1], name: m[2], buf });
        }
        continue;
      }
      m = ANIM_BLOCK_RE.exec(name);
      if (m) {
        animsBlock.set(`${m[1]}:${m[2]}`, buf);
        continue;
      }
      m = ANIM_ROOT_EXACT_RE.exec(name);
      if (m) {
        const id = `${m[1]}:${m[2]}`;
        if (jarBlockstates.has(id)) {
          animsRootExact.set(id, buf);
        }
        continue;
      }
      m = ANIM_ROOT_ALT_RE.exec(name);
      if (m) {
        const id = `${m[1]}:${m[2]}`;
        if (jarBlockstates.has(id)) {
          animsRootAlt.set(id, buf);
        }
        continue;
      }
      m = TEX_MODEL_RE.exec(name);
      if (m) {
        texModels.set(`${m[1]}:${m[2]}`, buf);
        continue;
      }
      m = TEX_BLOCK_RE.exec(name);
      if (m) {
        texBlocks.set(`${m[1]}:${m[2]}`, buf);
        continue;
      }
      m = TEX_BLOCKS_RE.exec(name);
      if (m) {
        texBlocksPlural.set(`${m[1]}:${m[2]}`, buf);
      }
    }
  }

  // Merge geos with /geo/block/ taking priority over /geo/<name>
  const geos = new Map<string, { ns: string; name: string; buf: Buffer }>(geosRoot);
  for (const [id, entry] of geosBlock) {
    geos.set(id, entry);
  }

  const blocks: Record<string, GeckoBlockAssetEntry> = {};
  let skippedNoTex = 0;
  let animCount = 0;
  let glowCount = 0;

  for (const [blockId, g] of Array.from(geos.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    // Verify it is a valid Bedrock 1.12+ geometry file
    try {
      const parsed = JSON.parse(g.buf.toString('utf8'));
      if (!Array.isArray(parsed?.['minecraft:geometry']) || parsed['minecraft:geometry'].length === 0) {
        console.log(`[extract-gecko] Skipping non-1.12 geo: ${blockId}`);
        continue;
      }
    } catch {
      console.log(`[extract-gecko] Skipping invalid JSON geo: ${blockId}`);
      continue;
    }

    const texBuf = texModels.get(blockId) ?? texBlocks.get(blockId) ?? texBlocksPlural.get(blockId);
    if (!texBuf) {
      skippedNoTex++;
      console.log(`[extract-gecko] Skipping ${blockId} (no matching texture)`);
      continue;
    }

    const geoRel = `geo/${g.ns}/${g.name}.geo.json`;
    const texRel = `textures/${g.ns}/${g.name}.png`;
    await writeFileEnsured(path.join(args.outDir, geoRel), g.buf);
    await writeFileEnsured(path.join(args.outDir, texRel), texBuf);

    const entry: GeckoBlockAssetEntry = {
      geo: geoRel,
      texture: texRel,
    };

    const animBuf = animsBlock.get(blockId) ?? animsRootExact.get(blockId) ?? animsRootAlt.get(blockId);
    if (animBuf) {
      const animRel = `animations/${g.ns}/${g.name}.animation.json`;
      await writeFileEnsured(path.join(args.outDir, animRel), animBuf);
      entry.animation = animRel;
      animCount++;
    }

    const glowKey = `${g.ns}:${g.name}_glowmask`;
    const glowBuf = texModels.get(glowKey) ?? texBlocks.get(glowKey) ?? texBlocksPlural.get(glowKey);
    if (glowBuf) {
      const glowRel = `textures/${g.ns}/${g.name}_glowmask.png`;
      await writeFileEnsured(path.join(args.outDir, glowRel), glowBuf);
      entry.glowmask = glowRel;
      glowCount++;
    }

    blocks[blockId] = entry;
  }

  const manifest = {
    packId: args.pack,
    generatedAt: new Date().toISOString(),
    blocks,
  };
  await writeFileEnsured(
    path.join(args.outDir, 'manifest.json'),
    Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
  );

  const count = Object.keys(blocks).length;
  console.log(
    `[extract-gecko] Done: ${count} blocks (${animCount} with animations, ${glowCount} with glowmasks, ${skippedNoTex} skipped missing texture)`,
  );
}

main().catch((err) => {
  console.error('[extract-gecko] Failed:', err);
  process.exit(1);
});
