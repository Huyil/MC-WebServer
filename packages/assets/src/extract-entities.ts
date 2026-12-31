/**
 * Vanilla & Modded Entity Texture + GeckoLib Entity Model/Animation Extractor.
 *
 * Scans <source>/*.jar (the NeoForge/vanilla client jar) and <source>/mods/*.jar for:
 *   1. Vanilla common mob textures (mapped from real 1.21.1 jar paths)
 *   2. Mod entity textures under assets/<ns>/textures/entity/<name>.png or
 *      assets/<ns>/textures/entity/<name>/<name>.png
 *   3. GeckoLib entity models under assets/<ns>/geo/entity/<name>.geo.json
 *      or assets/<ns>/geo/<name>.geo.json (when NOT a blockstate and matching
 *      a texture in assets/<ns>/textures/entity/)
 *
 * Outputs:
 *   <out>/textures/<ns>/<rel>.png
 *   <out>/geo/<ns>/<name>.geo.json
 *   <out>/animations/<ns>/<name>.animation.json   (optional)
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

interface GeckoEntityAssetEntry {
  geo: string;
  animation?: string;
  texture: string;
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
  const outDir = map.get('out') ?? path.join(root, 'data', 'packs', pack, 'index', 'entities');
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

/**
 * Exact 1.21.1 vanilla jar texture paths for common Minecraft mobs.
 * Maps entity type ID -> path inside the client jar.
 */
const VANILLA_ENTITY_TEXTURES: Record<string, string> = {
  'minecraft:cow': 'assets/minecraft/textures/entity/cow/cow.png',
  'minecraft:pig': 'assets/minecraft/textures/entity/pig/pig.png',
  'minecraft:sheep': 'assets/minecraft/textures/entity/sheep/sheep.png',
  'minecraft:chicken': 'assets/minecraft/textures/entity/chicken.png',
  'minecraft:villager': 'assets/minecraft/textures/entity/villager/villager.png',
  'minecraft:wandering_trader': 'assets/minecraft/textures/entity/wandering_trader.png',
  'minecraft:zombie': 'assets/minecraft/textures/entity/zombie/zombie.png',
  'minecraft:husk': 'assets/minecraft/textures/entity/zombie/husk.png',
  'minecraft:drowned': 'assets/minecraft/textures/entity/zombie/drowned.png',
  'minecraft:skeleton': 'assets/minecraft/textures/entity/skeleton/skeleton.png',
  'minecraft:stray': 'assets/minecraft/textures/entity/skeleton/stray.png',
  'minecraft:wither_skeleton': 'assets/minecraft/textures/entity/skeleton/wither_skeleton.png',
  'minecraft:creeper': 'assets/minecraft/textures/entity/creeper/creeper.png',
  'minecraft:spider': 'assets/minecraft/textures/entity/spider/spider.png',
  'minecraft:cave_spider': 'assets/minecraft/textures/entity/spider/cave_spider.png',
  'minecraft:enderman': 'assets/minecraft/textures/entity/enderman/enderman.png',
  'minecraft:iron_golem': 'assets/minecraft/textures/entity/iron_golem/iron_golem.png',
  'minecraft:snow_golem': 'assets/minecraft/textures/entity/snow_golem.png',
  'minecraft:bee': 'assets/minecraft/textures/entity/bee/bee.png',
  'minecraft:wolf': 'assets/minecraft/textures/entity/wolf/wolf.png',
  'minecraft:cat': 'assets/minecraft/textures/entity/cat/tabby.png',
  'minecraft:horse': 'assets/minecraft/textures/entity/horse/horse_brown.png',
  'minecraft:slime': 'assets/minecraft/textures/entity/slime/slime.png',
  'minecraft:magma_cube': 'assets/minecraft/textures/entity/slime/magmacube.png',
  'minecraft:blaze': 'assets/minecraft/textures/entity/blaze.png',
  'minecraft:ghast': 'assets/minecraft/textures/entity/ghast/ghast.png',
  'minecraft:witch': 'assets/minecraft/textures/entity/witch.png',
  'minecraft:pillager': 'assets/minecraft/textures/entity/illager/pillager.png',
  'minecraft:vindicator': 'assets/minecraft/textures/entity/illager/vindicator.png',
  'minecraft:evoker': 'assets/minecraft/textures/entity/illager/evoker.png',
  'minecraft:phantom': 'assets/minecraft/textures/entity/phantom.png',
  'minecraft:bat': 'assets/minecraft/textures/entity/bat.png',
  'minecraft:squid': 'assets/minecraft/textures/entity/squid/squid.png',
  'minecraft:glow_squid': 'assets/minecraft/textures/entity/squid/glow_squid.png',
  'minecraft:cod': 'assets/minecraft/textures/entity/fish/cod.png',
  'minecraft:salmon': 'assets/minecraft/textures/entity/fish/salmon.png',
  'minecraft:axolotl': 'assets/minecraft/textures/entity/axolotl/axolotl_lucy.png',
  'minecraft:fox': 'assets/minecraft/textures/entity/fox/fox.png',
  'minecraft:rabbit': 'assets/minecraft/textures/entity/rabbit/brown.png',
  'minecraft:llama': 'assets/minecraft/textures/entity/llama/creamy.png',
  'minecraft:goat': 'assets/minecraft/textures/entity/goat/goat.png',
  'minecraft:frog': 'assets/minecraft/textures/entity/frog/temperate_frog.png',
  'minecraft:allay': 'assets/minecraft/textures/entity/allay/allay.png',
  'minecraft:warden': 'assets/minecraft/textures/entity/warden/warden.png',
  'minecraft:sniffer': 'assets/minecraft/textures/entity/sniffer/sniffer.png',
  'minecraft:camel': 'assets/minecraft/textures/entity/camel/camel.png',
  'minecraft:armadillo': 'assets/minecraft/textures/entity/armadillo.png',
  'minecraft:breeze': 'assets/minecraft/textures/entity/breeze/breeze.png',
  'minecraft:piglin': 'assets/minecraft/textures/entity/piglin/piglin.png',
  'minecraft:zombified_piglin': 'assets/minecraft/textures/entity/piglin/zombified_piglin.png',
  'minecraft:hoglin': 'assets/minecraft/textures/entity/hoglin/hoglin.png',
  'minecraft:strider': 'assets/minecraft/textures/entity/strider/strider.png',
  'minecraft:shulker': 'assets/minecraft/textures/entity/shulker/shulker.png',
  'minecraft:silverfish': 'assets/minecraft/textures/entity/silverfish.png',
  'minecraft:endermite': 'assets/minecraft/textures/entity/endermite.png',
  'minecraft:guardian': 'assets/minecraft/textures/entity/guardian.png',
  'minecraft:ravager': 'assets/minecraft/textures/entity/illager/ravager.png',
  'minecraft:vex': 'assets/minecraft/textures/entity/illager/vex.png',
  'minecraft:ender_dragon': 'assets/minecraft/textures/entity/enderdragon/dragon.png',
  'minecraft:wither': 'assets/minecraft/textures/entity/wither/wither.png',
  // Additional common vanilla 1.21.1 mobs
  'minecraft:mooshroom': 'assets/minecraft/textures/entity/cow/red_mooshroom.png',
  'minecraft:polar_bear': 'assets/minecraft/textures/entity/bear/polarbear.png',
  'minecraft:dolphin': 'assets/minecraft/textures/entity/dolphin.png',
  'minecraft:panda': 'assets/minecraft/textures/entity/panda/panda.png',
  'minecraft:parrot': 'assets/minecraft/textures/entity/parrot/parrot_red_blue.png',
  'minecraft:turtle': 'assets/minecraft/textures/entity/turtle/big_sea_turtle.png',
  'minecraft:ocelot': 'assets/minecraft/textures/entity/cat/ocelot.png',
  'minecraft:donkey': 'assets/minecraft/textures/entity/horse/donkey.png',
  'minecraft:mule': 'assets/minecraft/textures/entity/horse/mule.png',
  'minecraft:skeleton_horse': 'assets/minecraft/textures/entity/horse/horse_skeleton.png',
  'minecraft:zombie_horse': 'assets/minecraft/textures/entity/horse/horse_zombie.png',
  'minecraft:elder_guardian': 'assets/minecraft/textures/entity/guardian_elder.png',
  'minecraft:zoglin': 'assets/minecraft/textures/entity/hoglin/zoglin.png',
  'minecraft:piglin_brute': 'assets/minecraft/textures/entity/piglin/piglin_brute.png',
  'minecraft:bogged': 'assets/minecraft/textures/entity/skeleton/bogged.png',
  'minecraft:zombie_villager': 'assets/minecraft/textures/entity/zombie_villager/zombie_villager.png',
  'minecraft:tadpole': 'assets/minecraft/textures/entity/tadpole/tadpole.png',
  'minecraft:pufferfish': 'assets/minecraft/textures/entity/fish/pufferfish.png',
  'minecraft:tropical_fish': 'assets/minecraft/textures/entity/fish/tropical_a.png',
  'minecraft:trader_llama': 'assets/minecraft/textures/entity/llama/creamy.png',
  'minecraft:illusioner': 'assets/minecraft/textures/entity/illager/illusioner.png',
};

/** Extra layer textures rendered on top of a mob's base texture (keyed entityId -> overlay -> jar path). */
const VANILLA_ENTITY_OVERLAYS: Record<string, Record<string, string>> = {
  'minecraft:sheep': {
    fur: 'assets/minecraft/textures/entity/sheep/sheep_fur.png',
  },
};

const BLOCKSTATE_RE = /^assets\/([^/]+)\/blockstates\/([^/]+)\.json$/;
const TEX_ENTITY_ANY_RE = /^assets\/([^/]+)\/textures\/entity\/(.+)\.png$/;
const TEX_ENTITY_FLAT_RE = /^assets\/([^/]+)\/textures\/entity\/([^/]+)\.png$/;
const TEX_ENTITY_NESTED_RE = /^assets\/([^/]+)\/textures\/entity\/([^/]+)\/([^/]+)\.png$/;

const GEO_ENTITY_RE = /^assets\/([^/]+)\/geo\/entity\/(?:[^/]+\/)*([^/]+)\.geo\.json$/;
const GEO_ROOT_RE = /^assets\/([^/]+)\/geo\/([^/]+)\.geo\.json$/;

const ANIM_ENTITY_EXACT_RE = /^assets\/([^/]+)\/animations\/entity\/(?:[^/]+\/)*([^/]+)\.animation\.json$/;
const ANIM_ENTITY_ALT_RE = /^assets\/([^/]+)\/animations\/entity\/(?:[^/]+\/)*([^/]+)_animations?\.json$/;
const ANIM_ROOT_EXACT_RE = /^assets\/([^/]+)\/animations\/([^/]+)\.animation\.json$/;
const ANIM_ROOT_ALT_RE = /^assets\/([^/]+)\/animations\/([^/]+)_animations?\.json$/;

const OVERLAY_SUFFIX_RE = /(?:_glowmask|_eyes|_emissive|_overlay|_layer|_saddle|_armor|_collar)$/;

interface EntityTexEntry {
  ns: string;
  rel: string; // path relative to textures/entity/, without .png
  baseName: string;
  buf: Buffer;
}

function findMatchingGeckoTexture(
  ns: string,
  name: string,
  nsTextures: EntityTexEntry[],
): EntityTexEntry | undefined {
  if (nsTextures.length === 0) return undefined;

  // 1. Exact flat match: textures/entity/<name>.png
  const exactFlat = nsTextures.find((t) => t.rel === name);
  if (exactFlat) return exactFlat;

  // 2. Exact nested match: textures/entity/<name>/<name>.png
  const exactNested = nsTextures.find((t) => t.rel === `${name}/${name}`);
  if (exactNested) return exactNested;

  // 3. Exact basename match anywhere under textures/entity/**/<name>.png
  const exactBase = nsTextures
    .filter((t) => t.baseName === name)
    .sort((a, b) => a.rel.length - b.rel.length || a.rel.localeCompare(b.rel));
  if (exactBase.length > 0) return exactBase[0];

  // 4. Prefix match: textures/entity/**/<name>*.png (preferring non-overlay variants)
  const prefixMatches = nsTextures
    .filter((t) => t.baseName.startsWith(name))
    .sort((a, b) => {
      const aOverlay = OVERLAY_SUFFIX_RE.test(a.baseName) ? 1 : 0;
      const bOverlay = OVERLAY_SUFFIX_RE.test(b.baseName) ? 1 : 0;
      if (aOverlay !== bOverlay) return aOverlay - bOverlay;
      return a.rel.length - b.rel.length || a.rel.localeCompare(b.rel);
    });
  if (prefixMatches.length > 0) return prefixMatches[0];

  return undefined;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  console.log(`[extract-entities] Scanning ${args.source} -> ${args.outDir}`);

  const texturesMap = new Map<string, { rel: string; buf: Buffer }>();
  let vanillaTexCount = 0;

  // 1. Extract vanilla entity textures from the root client jar(s) of the instance.
  const vanillaJars: string[] = [];
  if (fs.existsSync(args.source)) {
    for (const e of fs.readdirSync(args.source, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isFile() && e.name.toLowerCase().endsWith('.jar')) vanillaJars.push(path.join(args.source, e.name));
    }
  }

  const wantedVanillaPaths = new Set<string>(Object.values(VANILLA_ENTITY_TEXTURES));
  for (const overlays of Object.values(VANILLA_ENTITY_OVERLAYS)) {
    for (const p of Object.values(overlays)) wantedVanillaPaths.add(p);
  }
  const vanillaBuffers = new Map<string, Buffer>();

  for (const jar of vanillaJars) {
    try {
      const found = await readZipEntries(jar, (n) => wantedVanillaPaths.has(n));
      for (const [entryPath, buf] of found) {
        if (!vanillaBuffers.has(entryPath)) {
          vanillaBuffers.set(entryPath, buf);
        }
      }
    } catch (err) {
      console.warn(`[extract-entities] Failed reading vanilla jar ${jar}:`, err);
    }
  }

  for (const [entityId, jarPath] of Object.entries(VANILLA_ENTITY_TEXTURES)) {
    const buf = vanillaBuffers.get(jarPath);
    if (!buf) continue;
    const entityName = entityId.slice('minecraft:'.length);
    const rel = `textures/minecraft/${entityName}.png`;
    texturesMap.set(entityId, { rel, buf });
    vanillaTexCount++;
  }
  for (const [entityId, overlays] of Object.entries(VANILLA_ENTITY_OVERLAYS)) {
    const entityName = entityId.slice('minecraft:'.length);
    for (const [overlayName, jarPath] of Object.entries(overlays)) {
      const buf = vanillaBuffers.get(jarPath);
      if (!buf) continue;
      texturesMap.set(`${entityId}#${overlayName}`, {
        rel: `textures/minecraft/${entityName}_${overlayName}.png`,
        buf,
      });
      vanillaTexCount++;
    }
  }

  // 2. Scan mods/*.jar for mod entity textures and GeckoLib entity models
  const modsDir = path.join(args.source, 'mods');
  const modJars: string[] = [];
  if (fs.existsSync(modsDir)) {
    const entries = await fsp.readdir(modsDir, { withFileTypes: true });
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isFile() && e.name.endsWith('.jar')) {
        modJars.push(path.join(modsDir, e.name));
      }
    }
  } else {
    console.warn(`[extract-entities] Mods directory not found: ${modsDir}`);
  }

  const allEntityTexturesByNs = new Map<string, EntityTexEntry[]>();
  const geosEntity = new Map<string, { ns: string; name: string; buf: Buffer }>();
  const geosRoot = new Map<string, { ns: string; name: string; buf: Buffer }>();
  const animsEntityExact = new Map<string, Buffer>();
  const animsEntityAlt = new Map<string, Buffer>();
  const animsRootExact = new Map<string, Buffer>();
  const animsRootAlt = new Map<string, Buffer>();
  const globalBlockstates = new Set<string>();

  for (const jar of modJars) {
    let entryNames: string[];
    try {
      entryNames = await listZipEntries(jar);
    } catch {
      continue;
    }

    const jarBlockstates = new Set<string>();
    let jarHasRelevant = false;

    for (const n of entryNames) {
      const bm = BLOCKSTATE_RE.exec(n);
      if (bm) {
        const id = `${bm[1]}:${bm[2]}`;
        jarBlockstates.add(id);
        globalBlockstates.add(id);
        continue;
      }
      if (
        TEX_ENTITY_ANY_RE.test(n) ||
        GEO_ENTITY_RE.test(n) ||
        GEO_ROOT_RE.test(n) ||
        ANIM_ENTITY_EXACT_RE.test(n) ||
        ANIM_ENTITY_ALT_RE.test(n) ||
        ANIM_ROOT_EXACT_RE.test(n) ||
        ANIM_ROOT_ALT_RE.test(n)
      ) {
        jarHasRelevant = true;
      }
    }
    if (!jarHasRelevant) continue;

    let found: Map<string, Buffer>;
    try {
      found = await readZipEntries(jar, (n) => {
        if (TEX_ENTITY_ANY_RE.test(n)) return true;
        if (GEO_ENTITY_RE.test(n)) return true;
        if (ANIM_ENTITY_EXACT_RE.test(n) || ANIM_ENTITY_ALT_RE.test(n)) return true;
        let m = GEO_ROOT_RE.exec(n);
        if (m) return !jarBlockstates.has(`${m[1]}:${m[2]}`);
        m = ANIM_ROOT_EXACT_RE.exec(n);
        if (m) return !jarBlockstates.has(`${m[1]}:${m[2]}`);
        m = ANIM_ROOT_ALT_RE.exec(n);
        if (m) return !jarBlockstates.has(`${m[1]}:${m[2]}`);
        return false;
      });
    } catch {
      continue;
    }

    for (const [entryPath, buf] of found) {
      // Entity textures
      let m = TEX_ENTITY_ANY_RE.exec(entryPath);
      if (m) {
        const ns = m[1];
        const rel = m[2];
        if (ns !== 'minecraft') {
          const baseName = rel.includes('/') ? rel.slice(rel.lastIndexOf('/') + 1) : rel;
          let list = allEntityTexturesByNs.get(ns);
          if (!list) {
            list = [];
            allEntityTexturesByNs.set(ns, list);
          }
          list.push({ ns, rel, baseName, buf });

          // Auto-map flat: assets/<ns>/textures/entity/<name>.png -> <ns>:<name>
          const flatMatch = TEX_ENTITY_FLAT_RE.exec(entryPath);
          if (flatMatch) {
            const entityId = `${flatMatch[1]}:${flatMatch[2]}`;
            if (!texturesMap.has(entityId)) {
              texturesMap.set(entityId, {
                rel: `textures/${flatMatch[1]}/${flatMatch[2]}.png`,
                buf,
              });
            }
          } else {
            // Auto-map nested: assets/<ns>/textures/entity/<name>/<name>.png -> <ns>:<name>
            const nestedMatch = TEX_ENTITY_NESTED_RE.exec(entryPath);
            if (nestedMatch && nestedMatch[2] === nestedMatch[3]) {
              const entityId = `${nestedMatch[1]}:${nestedMatch[2]}`;
              if (!texturesMap.has(entityId)) {
                texturesMap.set(entityId, {
                  rel: `textures/${nestedMatch[1]}/${nestedMatch[2]}/${nestedMatch[3]}.png`,
                  buf,
                });
              }
            }
          }
        }
        continue;
      }

      // GeckoLib entity geos
      m = GEO_ENTITY_RE.exec(entryPath);
      if (m) {
        const id = `${m[1]}:${m[2]}`;
        geosEntity.set(id, { ns: m[1], name: m[2], buf });
        continue;
      }
      m = GEO_ROOT_RE.exec(entryPath);
      if (m) {
        const id = `${m[1]}:${m[2]}`;
        if (!jarBlockstates.has(id)) {
          geosRoot.set(id, { ns: m[1], name: m[2], buf });
        }
        continue;
      }

      // GeckoLib animations
      m = ANIM_ENTITY_EXACT_RE.exec(entryPath);
      if (m) {
        animsEntityExact.set(`${m[1]}:${m[2]}`, buf);
        continue;
      }
      m = ANIM_ENTITY_ALT_RE.exec(entryPath);
      if (m) {
        animsEntityAlt.set(`${m[1]}:${m[2]}`, buf);
        continue;
      }
      m = ANIM_ROOT_EXACT_RE.exec(entryPath);
      if (m) {
        const id = `${m[1]}:${m[2]}`;
        if (!jarBlockstates.has(id)) {
          animsRootExact.set(id, buf);
        }
        continue;
      }
      m = ANIM_ROOT_ALT_RE.exec(entryPath);
      if (m) {
        const id = `${m[1]}:${m[2]}`;
        if (!jarBlockstates.has(id)) {
          animsRootAlt.set(id, buf);
        }
      }
    }
  }

  // Write entity textures
  const textures: Record<string, string> = {};
  let modTexCount = 0;
  for (const [entityId, tex] of Array.from(texturesMap.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    await writeFileEnsured(path.join(args.outDir, tex.rel), tex.buf);
    textures[entityId] = tex.rel;
    if (!entityId.startsWith('minecraft:')) {
      modTexCount++;
    }
  }

  // Merge GeckoLib entity geos: /geo/entity/ takes priority over /geo/<name>
  const geos = new Map<string, { ns: string; name: string; buf: Buffer }>();
  for (const [id, entry] of geosRoot) {
    if (!globalBlockstates.has(id)) {
      geos.set(id, entry);
    }
  }
  for (const [id, entry] of geosEntity) {
    geos.set(id, entry);
  }

  const gecko: Record<string, GeckoEntityAssetEntry> = {};
  let skippedNoTex = 0;
  let skippedInvalidGeo = 0;
  let animCount = 0;

  for (const [entityId, g] of Array.from(geos.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    // Verify valid Bedrock 1.12+ geometry file
    try {
      const parsed = JSON.parse(g.buf.toString('utf8'));
      if (!Array.isArray(parsed?.['minecraft:geometry']) || parsed['minecraft:geometry'].length === 0) {
        skippedInvalidGeo++;
        continue;
      }
    } catch {
      skippedInvalidGeo++;
      continue;
    }

    const nsTextures = allEntityTexturesByNs.get(g.ns) ?? [];
    const matchedTex = findMatchingGeckoTexture(g.ns, g.name, nsTextures);
    if (!matchedTex) {
      skippedNoTex++;
      continue;
    }

    const geoRel = `geo/${g.ns}/${g.name}.geo.json`;
    const texRel = `textures/${g.ns}/${g.name}.png`;
    await writeFileEnsured(path.join(args.outDir, geoRel), g.buf);
    await writeFileEnsured(path.join(args.outDir, texRel), matchedTex.buf);

    const entry: GeckoEntityAssetEntry = {
      geo: geoRel,
      texture: texRel,
    };

    const animBuf =
      animsEntityExact.get(entityId) ??
      animsEntityAlt.get(entityId) ??
      animsRootExact.get(entityId) ??
      animsRootAlt.get(entityId);
    if (animBuf) {
      const animRel = `animations/${g.ns}/${g.name}.animation.json`;
      await writeFileEnsured(path.join(args.outDir, animRel), animBuf);
      entry.animation = animRel;
      animCount++;
    }

    gecko[entityId] = entry;
  }

  const manifest = {
    packId: args.pack,
    generatedAt: new Date().toISOString(),
    textures,
    gecko,
  };
  await writeFileEnsured(
    path.join(args.outDir, 'manifest.json'),
    Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
  );

  const geckoCount = Object.keys(gecko).length;
  console.log(
    `[extract-entities] Done: ${vanillaTexCount} vanilla textures, ${modTexCount} mod textures, ` +
      `${geckoCount} GeckoLib entities (${animCount} with animations, ${skippedNoTex} skipped no texture, ${skippedInvalidGeo} skipped invalid geo)`,
  );
}

main().catch((err) => {
  console.error('[extract-entities] Failed:', err);
  process.exit(1);
});
