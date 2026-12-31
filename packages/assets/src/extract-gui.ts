/**
 * GUI Texture Extractor.
 *
 * Scans sources in priority order (first-seen wins):
 *   1. <source>/kubejs/assets/**            (kubejs overrides)
 *   2. <source>/mods/*.jar                  (sorted by file name)
 *   3. <vanilla client.jar>                 (assets/minecraft/textures/gui/**)
 *
 * Collects PNG entries matching these paths relative to assets/<ns>/:
 *   textures/gui/...png, textures/guis/...png, gui/...png, textures/screen/...png
 *
 * Outputs:
 *   <out>/gui/<ns>/<path>
 *   <out>/gui/manifest.json
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type sharp from 'sharp';
import yauzl from 'yauzl';

interface CliArgs {
  source: string;
  pack: string;
  outDir: string;
  vanillaJar: string;
}

interface ParsedAsset {
  ns: string;
  rel: string;
}

interface PendingImage {
  key: string;
  ns: string;
  rel: string;
  buf: Buffer;
}

interface Stats {
  extracted: number;
  invalid: number;
  fallbackSizes: number;
  perNamespace: Map<string, number>;
}

const GUI_PATH_PATTERNS = [
  /^textures\/gui\/.+\.png$/,
  /^textures\/guis\/.+\.png$/,
  /^gui\/.+\.png$/,
  /^textures\/screen\/.+\.png$/,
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
  const root = path.resolve(import.meta.dirname, '../../..');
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
  const outDir = map.get('out') ?? path.join(root, 'data', 'packs', pack, 'index');
  const vanillaJar =
    map.get('vanilla') ?? path.join(root, 'data', 'cache', 'vanilla', '1.21.1', 'client.jar');
  return { source, pack, outDir, vanillaJar };
}

function isGuiPath(rel: string): boolean {
  if (!rel.toLowerCase().endsWith('.png')) return false;
  return GUI_PATH_PATTERNS.some((re) => re.test(rel));
}

function parseAssetEntry(entryName: string): ParsedAsset | null {
  if (!entryName.startsWith('assets/')) return null;
  const rest = entryName.slice('assets/'.length);
  const slash = rest.indexOf('/');
  if (slash <= 0) return null;
  const ns = rest.slice(0, slash);
  const rel = rest.slice(slash + 1);
  if (!ns || !rel || ns.includes('..') || rel.includes('..')) return null;
  return { ns, rel };
}

async function walkFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await walkFiles(full)));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

async function writeFileEnsured(target: string, buf: Buffer): Promise<void> {
  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.writeFile(target, buf);
}

function readJarImages(
  jarPath: string,
  matcher: (asset: ParsedAsset) => boolean,
  seen: Map<string, string>,
): Promise<PendingImage[]> {
  return new Promise((resolve, reject) => {
    const out: PendingImage[] = [];
    const claimed = new Set<string>();
    yauzl.open(jarPath, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error(`Cannot open ${jarPath}`));
      zip.readEntry();
      zip.on('entry', (entry) => {
        if (/\/$/.test(entry.fileName)) {
          zip.readEntry();
          return;
        }
        const parsed = parseAssetEntry(entry.fileName);
        if (!parsed || !matcher(parsed)) {
          zip.readEntry();
          return;
        }
        const key = `${parsed.ns}:${parsed.rel}`;
        if (seen.has(key) || claimed.has(key)) {
          zip.readEntry();
          return;
        }
        claimed.add(key);
        zip.openReadStream(entry, (sErr, stream) => {
          if (sErr || !stream) {
            zip.readEntry();
            return;
          }
          const chunks: Buffer[] = [];
          let finished = false;
          const finish = (): void => {
            if (finished) return;
            finished = true;
            zip.readEntry();
          };
          stream.on('data', (c: Buffer) => chunks.push(c));
          stream.on('end', () => {
            out.push({ key, ns: parsed.ns, rel: parsed.rel, buf: Buffer.concat(chunks) });
            finish();
          });
          stream.on('error', finish);
        });
      });
      zip.on('end', () => resolve(out));
      zip.on('error', reject);
    });
  });
}

async function collectKubejsImages(
  assetsRoot: string,
  seen: Map<string, string>,
): Promise<PendingImage[]> {
  if (!fs.existsSync(assetsRoot)) return [];
  const out: PendingImage[] = [];
  for (const file of await walkFiles(assetsRoot)) {
    const relFromRoot = path.relative(assetsRoot, file).split(path.sep).join('/');
    const slash = relFromRoot.indexOf('/');
    if (slash <= 0) continue;
    const ns = relFromRoot.slice(0, slash);
    const rel = relFromRoot.slice(slash + 1);
    if (!isGuiPath(rel)) continue;
    const key = `${ns}:${rel}`;
    if (seen.has(key)) continue;
    out.push({ key, ns, rel, buf: await fsp.readFile(file) });
  }
  return out;
}

let sharpModule: typeof sharp | null | undefined;

async function loadSharp(): Promise<typeof sharp | null> {
  if (sharpModule !== undefined) return sharpModule;
  try {
    const mod = await import('sharp');
    sharpModule = mod.default;
  } catch {
    // sharp's native binary may not match this platform (win32 node_modules under WSL)
    sharpModule = null;
  }
  return sharpModule;
}

function readPngHeaderSize(buf: Buffer): [number, number] | null {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(signature)) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (!width || !height) return null;
  return [width, height];
}

async function ingestImages(
  images: PendingImage[],
  outDir: string,
  textures: Map<string, string>,
  sizes: Map<string, [number, number]>,
  stats: Stats,
): Promise<void> {
  const sharp = await loadSharp();
  for (const img of images) {
    if (textures.has(img.key)) continue;
    let size: [number, number] | null = null;
    if (sharp) {
      try {
        const meta = await sharp(img.buf).metadata();
        if (meta.width && meta.height) size = [meta.width, meta.height];
      } catch {
        // fall through to the PNG header fallback
      }
    }
    if (!size) {
      const headerSize = readPngHeaderSize(img.buf);
      if (headerSize) {
        stats.fallbackSizes++;
        size = headerSize;
      }
    }
    if (!size) {
      stats.invalid++;
      continue;
    }
    const outRel = `gui/${img.ns}/${img.rel}`;
    await writeFileEnsured(path.join(outDir, ...outRel.split('/')), img.buf);
    textures.set(img.key, outRel);
    sizes.set(img.key, size);
    stats.extracted++;
    stats.perNamespace.set(img.ns, (stats.perNamespace.get(img.ns) ?? 0) + 1);
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  console.log(`[extract-gui] Scanning ${args.source} -> ${path.join(args.outDir, 'gui')}`);

  if (!fs.existsSync(args.source)) {
    throw new Error(`Source directory not found: ${args.source} (pass --source)`);
  }

  const textures = new Map<string, string>();
  const sizes = new Map<string, [number, number]>();
  const stats: Stats = { extracted: 0, invalid: 0, fallbackSizes: 0, perNamespace: new Map() };

  // 1. kubejs overrides
  const kubejsImages = await collectKubejsImages(
    path.join(args.source, 'kubejs', 'assets'),
    textures,
  );
  await ingestImages(kubejsImages, args.outDir, textures, sizes, stats);
  console.log(`[extract-gui] After kubejs: ${textures.size} textures`);

  // 2. mod jars
  const modsDir = path.join(args.source, 'mods');
  let jars: string[] = [];
  if (fs.existsSync(modsDir)) {
    jars = (await fsp.readdir(modsDir, { withFileTypes: true }))
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.jar'))
      .map((e) => path.join(modsDir, e.name))
      .sort((a, b) => a.localeCompare(b));
  }
  let jarFailures = 0;
  for (const jar of jars) {
    let images: PendingImage[];
    try {
      images = await readJarImages(jar, (a) => isGuiPath(a.rel), textures);
    } catch {
      jarFailures++;
      continue;
    }
    if (images.length > 0) {
      await ingestImages(images, args.outDir, textures, sizes, stats);
    }
  }
  console.log(
    `[extract-gui] After mods (${jars.length} jars, ${jarFailures} unreadable): ${textures.size} textures`,
  );

  // 3. vanilla client jar
  if (fs.existsSync(args.vanillaJar)) {
    try {
      const images = await readJarImages(
        args.vanillaJar,
        (a) =>
          a.ns === 'minecraft' &&
          a.rel.startsWith('textures/gui/') &&
          a.rel.toLowerCase().endsWith('.png'),
        textures,
      );
      await ingestImages(images, args.outDir, textures, sizes, stats);
    } catch (err) {
      console.warn(`[extract-gui] Failed to read vanilla jar ${args.vanillaJar}:`, err);
    }
  } else {
    console.warn(`[extract-gui] Vanilla client jar not found: ${args.vanillaJar}`);
  }
  console.log(`[extract-gui] After vanilla: ${textures.size} textures`);

  const sortedKeys = Array.from(textures.keys()).sort((a, b) => a.localeCompare(b));
  const sortedTextures: Record<string, string> = {};
  const sortedSizes: Record<string, [number, number]> = {};
  for (const key of sortedKeys) {
    sortedTextures[key] = textures.get(key) as string;
    sortedSizes[key] = sizes.get(key) as [number, number];
  }

  const manifest = {
    packId: args.pack,
    generatedAt: new Date().toISOString(),
    textures: sortedTextures,
    sizes: sortedSizes,
  };

  await writeFileEnsured(
    path.join(args.outDir, 'gui', 'manifest.json'),
    Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
  );

  console.log(
    `[extract-gui] Done: ${stats.extracted} textures written, ${stats.invalid} invalid PNGs skipped, ${stats.perNamespace.size} namespaces` +
      (stats.fallbackSizes > 0
        ? ` (${stats.fallbackSizes} sizes read via PNG header fallback; sharp unavailable)`
        : ''),
  );
  const top = Array.from(stats.perNamespace.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15);
  console.log(
    `[extract-gui] Namespaces: ${top.map(([ns, count]) => `${ns}=${count}`).join(', ')}`,
  );
}

main().catch((err) => {
  console.error('[extract-gui] Failed:', err);
  process.exit(1);
});
