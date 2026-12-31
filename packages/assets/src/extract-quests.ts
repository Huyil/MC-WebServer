/**
 * FTB Quests Texture & Theme Asset Extractor.
 *
 * Scans:
 *   - <source>/config/ftbquests/quests/chapters/*.snbt  (image: "..." and "ftbquests:icon": "...")
 *   - <source>/kubejs/assets/ftbquests/ftb_quests_theme.txt  (background: <resloc>)
 *
 * Resolves each referenced texture from:
 *   1. <source>/kubejs/assets/...
 *   2. <source>/mods/*.jar and <source>/*.jar (the instance's NeoForge/vanilla client jar)
 *
 * Outputs:
 *   <out>/tex/<ns>/<rel>.png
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

interface ResourceRef {
  raw: string;
  stripped: string;
  ns: string;
  relPath: string;
  candidates: string[];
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
  const outDir = map.get('out') ?? path.join(root, 'data', 'packs', pack, 'index', 'quests');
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

function buildResourceRef(raw: string): ResourceRef | null {
  const stripped = raw.split(';')[0].trim().replace(/^["']|["']$/g, '').trim();
  const colonIdx = stripped.indexOf(':');
  if (colonIdx <= 0) return null;

  const ns = stripped.slice(0, colonIdx).trim();
  const relPath = stripped.slice(colonIdx + 1).trim().replace(/^\/+/, '');
  if (!ns || !relPath) return null;
  if (ns.includes('..') || relPath.includes('..')) return null;

  const candidates: string[] = [];
  const hasPng = relPath.toLowerCase().endsWith('.png');
  if (relPath.startsWith('textures/')) {
    candidates.push(`assets/${ns}/${hasPng ? relPath : `${relPath}.png`}`);
  } else {
    const withPng = hasPng ? relPath : `${relPath}.png`;
    candidates.push(`assets/${ns}/textures/${withPng}`);
    candidates.push(`assets/${ns}/${withPng}`);
  }

  return { raw, stripped, ns, relPath, candidates };
}

async function collectReferences(source: string): Promise<{
  refs: Map<string, ResourceRef>;
  backgroundRaw: string | null;
}> {
  const refs = new Map<string, ResourceRef>();
  let backgroundRaw: string | null = null;

  const addRef = (raw: string): ResourceRef | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const existing = refs.get(trimmed);
    if (existing) return existing;
    const built = buildResourceRef(trimmed);
    if (built) {
      refs.set(trimmed, built);
    }
    return built;
  };

  // 1. Theme file: kubejs/assets/ftbquests/ftb_quests_theme.txt
  const themePath = path.join(source, 'kubejs', 'assets', 'ftbquests', 'ftb_quests_theme.txt');
  if (fs.existsSync(themePath)) {
    const themeText = await fsp.readFile(themePath, 'utf8');
    const bgMatch = /^\s*background\s*:\s*([^\r\n]+)/m.exec(themeText);
    if (bgMatch) {
      const ref = addRef(bgMatch[1]);
      if (ref) {
        backgroundRaw = ref.raw;
      }
    }
  }

  // 2. Chapter SNBTs: config/ftbquests/quests/chapters/*.snbt
  const chaptersDir = path.join(source, 'config', 'ftbquests', 'quests', 'chapters');
  if (fs.existsSync(chaptersDir)) {
    const files = (await fsp.readdir(chaptersDir, { withFileTypes: true }))
      .filter((e) => e.isFile() && e.name.endsWith('.snbt'))
      .map((e) => path.join(chaptersDir, e.name))
      .sort((a, b) => a.localeCompare(b));

    const imageRe = /\bimage\s*:\s*"([^"]+)"/g;
    const iconRe = /"ftbquests:icon"\s*:\s*"([^"]+)"/g;

    for (const file of files) {
      const text = await fsp.readFile(file, 'utf8');
      let m: RegExpExecArray | null;
      imageRe.lastIndex = 0;
      while ((m = imageRe.exec(text)) !== null) {
        addRef(m[1]);
      }
      iconRe.lastIndex = 0;
      while ((m = iconRe.exec(text)) !== null) {
        addRef(m[1]);
      }
    }
  }

  return { refs, backgroundRaw };
}

function assetPathToOutRel(assetPath: string): string {
  // assets/<ns>/<rest>.png -> tex/<ns>/<rest>.png
  const withoutAssets = assetPath.replace(/^assets\//, '');
  const cleanRel = withoutAssets.toLowerCase().endsWith('.png')
    ? withoutAssets
    : `${withoutAssets}.png`;
  return `tex/${cleanRel}`;
}

function addNormalizedKeys(textures: Record<string, string>, ref: ResourceRef, outRel: string): void {
  textures[ref.raw] = outRel;
  if (ref.stripped !== ref.raw) {
    textures[ref.stripped] = outRel;
  }

  // Normalize ns:textures/foo.png <-> ns:foo
  if (ref.relPath.startsWith('textures/')) {
    const shortPath = ref.relPath.slice('textures/'.length).replace(/\.png$/i, '');
    if (shortPath) {
      const shortKey = `${ref.ns}:${shortPath}`;
      if (!(shortKey in textures)) {
        textures[shortKey] = outRel;
      }
    }
  } else {
    const withPng = ref.relPath.toLowerCase().endsWith('.png') ? ref.relPath : `${ref.relPath}.png`;
    const fullKey = `${ref.ns}:textures/${withPng}`;
    if (!(fullKey in textures)) {
      textures[fullKey] = outRel;
    }
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  console.log(`[extract-quests] Scanning ${args.source} -> ${args.outDir}`);

  const { refs, backgroundRaw } = await collectReferences(args.source);
  console.log(`[extract-quests] Collected ${refs.size} unique texture references`);

  // Map raw -> { assetPath, buf }
  const resolved = new Map<string, { assetPath: string; buf: Buffer }>();
  const unresolved = new Map<string, ResourceRef>(refs);

  // 1. Search <source>/kubejs/assets/...
  const kubejsDir = path.join(args.source, 'kubejs');
  if (fs.existsSync(kubejsDir)) {
    for (const [raw, ref] of Array.from(unresolved.entries())) {
      for (const candidate of ref.candidates) {
        const fsPath = path.join(kubejsDir, ...candidate.split('/'));
        if (fs.existsSync(fsPath)) {
          const stat = await fsp.stat(fsPath);
          if (stat.isFile()) {
            const buf = await fsp.readFile(fsPath);
            resolved.set(raw, { assetPath: candidate, buf });
            unresolved.delete(raw);
            break;
          }
        }
      }
    }
  }
  console.log(
    `[extract-quests] After kubejs/assets: ${resolved.size} found, ${unresolved.size} remaining`,
  );

  // 2. Search <source>/mods/*.jar and any root *.jar of the instance
  if (unresolved.size > 0) {
    const jarPaths: string[] = [];

    const modsDir = path.join(args.source, 'mods');
    if (fs.existsSync(modsDir)) {
      const modEntries = await fsp.readdir(modsDir, { withFileTypes: true });
      const modJars = modEntries
        .filter((e) => e.isFile() && e.name.endsWith('.jar'))
        .map((e) => path.join(modsDir, e.name))
        .sort((a, b) => a.localeCompare(b));
      jarPaths.push(...modJars);
    }

    if (fs.existsSync(args.source)) {
      const rootEntries = await fsp.readdir(args.source, { withFileTypes: true });
      const rootJars = rootEntries
        .filter((e) => e.isFile() && e.name.endsWith('.jar'))
        .map((e) => path.join(args.source, e.name))
        .sort((a, b) => a.localeCompare(b));
      jarPaths.push(...rootJars);
    }

    // Build candidate lookup index: candidate assetPath -> list of unresolved raw keys
    const buildCandidateIndex = (): Map<string, string[]> => {
      const idx = new Map<string, string[]>();
      for (const [raw, ref] of unresolved) {
        for (const c of ref.candidates) {
          let list = idx.get(c);
          if (!list) {
            list = [];
            idx.set(c, list);
          }
          list.push(raw);
        }
      }
      return idx;
    };

    let candidateIndex = buildCandidateIndex();

    for (const jar of jarPaths) {
      if (unresolved.size === 0) break;

      let entryNames: string[];
      try {
        entryNames = await listZipEntries(jar);
      } catch {
        continue;
      }

      const matchedEntries = new Set<string>();
      for (const name of entryNames) {
        if (candidateIndex.has(name)) {
          matchedEntries.add(name);
        }
      }
      if (matchedEntries.size === 0) continue;

      let extracted: Map<string, Buffer>;
      try {
        extracted = await readZipEntries(jar, (n) => matchedEntries.has(n));
      } catch {
        continue;
      }

      let newlyResolved = 0;
      for (const [entryName, buf] of extracted) {
        const raws = candidateIndex.get(entryName);
        if (!raws) continue;
        for (const raw of raws) {
          if (!unresolved.has(raw)) continue;
          resolved.set(raw, { assetPath: entryName, buf });
          unresolved.delete(raw);
          newlyResolved++;
        }
      }

      if (newlyResolved > 0) {
        candidateIndex = buildCandidateIndex();
      }
    }
  }

  // 3. Write extracted PNGs and build manifest.json
  const writtenOutRels = new Set<string>();
  const textures: Record<string, string> = {};
  let backgroundOutRel: string | undefined;

  for (const [raw, ref] of Array.from(refs.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    const hit = resolved.get(raw);
    if (!hit) continue;

    const outRel = assetPathToOutRel(hit.assetPath);
    if (!writtenOutRels.has(outRel)) {
      await writeFileEnsured(path.join(args.outDir, ...outRel.split('/')), hit.buf);
      writtenOutRels.add(outRel);
    }

    addNormalizedKeys(textures, ref, outRel);
    if (raw === backgroundRaw) {
      backgroundOutRel = outRel;
    }
  }

  // Sort texture keys deterministically
  const sortedTextures: Record<string, string> = {};
  for (const k of Object.keys(textures).sort((a, b) => a.localeCompare(b))) {
    sortedTextures[k] = textures[k];
  }

  const manifest: {
    packId: string;
    generatedAt: string;
    background?: string;
    textures: Record<string, string>;
  } = {
    packId: args.pack,
    generatedAt: new Date().toISOString(),
    ...(backgroundOutRel ? { background: backgroundOutRel } : {}),
    textures: sortedTextures,
  };

  await writeFileEnsured(
    path.join(args.outDir, 'manifest.json'),
    Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
  );

  console.log(
    `[extract-quests] Done: ${resolved.size}/${refs.size} textures found (${writtenOutRels.size} unique PNGs written, ${unresolved.size} missing)`,
  );
  if (unresolved.size > 0) {
    const sample = Array.from(unresolved.keys()).sort().slice(0, 15);
    console.log(
      `[extract-quests] Missing sample (${Math.min(sample.length, unresolved.size)}/${unresolved.size}): ${sample.join(', ')}`,
    );
  }
}

main().catch((err) => {
  console.error('[extract-quests] Failed:', err);
  process.exit(1);
});
