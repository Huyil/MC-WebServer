#!/usr/bin/env node
/**
 * Copies the vanilla Minecraft music tracks from the launcher asset store into
 * data/music/ and writes data/music/manifest.json for the static web pack.
 *
 * The static pack mirrors data/music/* at <packBase>/music/* (e.g. /pack/1.21.1/music/).
 * Source files are copied (never moved) from the asset store objects.
 *
 * Usage:
 *   node scripts/prepare-music.mjs
 *   MC_ASSETS_DIR=/path/to/.minecraft/assets node scripts/prepare-music.mjs
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const MC_VERSION = process.env.MC_VERSION || '1.21.1';
const OUT_ROOT = process.env.MUSIC_OUT_DIR || path.join(ROOT_DIR, 'data', 'music');

function resolveAssetsDir() {
  const candidates = [
    process.env.MC_ASSETS_DIR,
    '/mnt/m/Minecraft/1.21.1/.minecraft/assets',
    'M:/Minecraft/1.21.1/.minecraft/assets',
    path.join(ROOT_DIR, '.minecraft', 'assets'),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'indexes', '17.json'))) return dir;
  }
  throw new Error(`Minecraft asset index not found. Tried: ${candidates.join(', ')}`);
}

const ASSETS_DIR = resolveAssetsDir();
const ASSETS_INDEX = process.env.ASSETS_INDEX_FILE || path.join(ASSETS_DIR, 'indexes', '17.json');
const INDEX_PREFIX = 'minecraft/sounds/music/';

const CATEGORY_ORDER = ['overworld', 'creative', 'nether', 'end', 'water', 'swamp', 'menu'];
const CATEGORIES = [
  { id: 'overworld', label: '主世界', icon: '🌳', description: '主世界生存与探索音乐' },
  { id: 'creative', label: '创造模式', icon: '🧱', description: '创造模式专属音乐' },
  { id: 'nether', label: '下界', icon: '🔥', description: '下界群系音乐' },
  { id: 'end', label: '末地', icon: '🌌', description: '末地音乐与末影龙战歌' },
  { id: 'water', label: '水下', icon: '🌊', description: '海洋与水下音乐' },
  { id: 'swamp', label: '沼泽', icon: '🐸', description: '沼泽群系音乐' },
  { id: 'menu', label: '菜单', icon: '🏠', description: '主菜单音乐' },
];

/** Official track titles (filename basename -> display title). */
const TITLE_OVERRIDES = {
  a_familiar_room: 'A Familiar Room',
  an_ordinary_day: 'An Ordinary Day',
  ancestry: 'Ancestry',
  bromeliad: 'Bromeliad',
  clark: 'Clark',
  comforting_memories: 'Comforting Memories',
  aria_math: 'Aria Math',
  biome_fest: 'Biome Fest',
  blind_spots: 'Blind Spots',
  dreiton: 'Dreiton',
  haunt_muskie: 'Haunt Muskie',
  taswell: 'Taswell',
  crescent_dunes: 'Crescent Dunes',
  danny: 'Danny',
  deeper: 'Deeper',
  dry_hands: 'Dry Hands',
  echo_in_the_wind: 'Echo in the Wind',
  eld_unknown: 'Eld Unknown',
  alpha: 'Alpha',
  boss: 'Boss',
  the_end: 'The End',
  endless: 'Endless',
  featherfall: 'Featherfall',
  floating_dream: 'Floating Dream',
  haggstrom: 'Haggstrom',
  infinite_amethyst: 'Infinite Amethyst',
  key: 'Key',
  komorebi: 'Komorebi',
  left_to_bloom: 'Left to Bloom',
  living_mice: 'Living Mice',
  mice_on_venus: 'Mice on Venus',
  minecraft: 'Minecraft',
  ballad_of_the_cats: 'Ballad of the Cats',
  concrete_halls: 'Concrete Halls',
  chrysopoeia: 'Chrysopoeia',
  dead_voxel: 'Dead Voxel',
  rubedo: 'Rubedo',
  so_below: 'So Below',
  warmth: 'Warmth',
  one_more_day: 'One More Day',
  oxygene: 'Oxygène',
  pokopoko: 'Pokopoko',
  puzzlebox: 'Puzzlebox',
  stand_tall: 'Stand Tall',
  subwoofer_lullaby: 'Subwoofer Lullaby',
  aerie: 'Aerie',
  firebugs: 'Firebugs',
  labyrinthine: 'Labyrinthine',
  sweden: 'Sweden',
  watcher: 'Watcher',
  axolotl: 'Axolotl',
  dragon_fish: 'Dragon Fish',
  shuniji: 'Shuniji',
  wending: 'Wending',
  wet_hands: 'Wet Hands',
  yakusoku: 'Yakusoku',
  beginning_2: 'Beginning 2',
  floating_trees: 'Floating Trees',
  moog_city_2: 'Moog City 2',
  mutation: 'Mutation',
};

function humanize(name) {
  return name
    .split('_')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** rel: "game/sweden.ogg" -> category id */
function categoryOf(rel) {
  if (rel.startsWith('menu/')) return 'menu';
  if (rel.startsWith('game/creative/')) return 'creative';
  if (rel.startsWith('game/nether/')) return 'nether';
  if (rel.startsWith('game/end/')) return 'end';
  if (rel.startsWith('game/water/')) return 'water';
  if (rel.startsWith('game/swamp/')) return 'swamp';
  return 'overworld';
}

/**
 * Approximate Vorbis duration from the Ogg container: sample rate lives in the
 * identification header, total PCM samples in the last page's granule position.
 */
function readOggVorbisDuration(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    const idSig = Buffer.from([0x01, 0x76, 0x6f, 0x72, 0x62, 0x69, 0x73]); // \x01vorbis
    const idPos = buf.indexOf(idSig);
    if (idPos < 0) return null;
    const sampleRate = buf.readUInt32LE(idPos + 12);
    if (!sampleRate) return null;
    let granule = 0;
    for (let i = buf.length - 27; i >= 0; i--) {
      if (buf[i] === 0x4f && buf[i + 1] === 0x67 && buf[i + 2] === 0x67 && buf[i + 3] === 0x53) {
        const g = Number(buf.readBigInt64LE(i + 6));
        if (Number.isFinite(g) && g > 0) {
          granule = g;
          break;
        }
      }
    }
    if (!granule) return null;
    return Math.round((granule / sampleRate) * 10) / 10;
  } catch {
    return null;
  }
}

async function main() {
  console.log(`[prepare-music] assets: ${ASSETS_DIR}`);
  console.log(`[prepare-music] output: ${OUT_ROOT}`);
  const idx = JSON.parse(await fsp.readFile(ASSETS_INDEX, 'utf8'));
  const keys = Object.keys(idx.objects)
    .filter((k) => k.startsWith(INDEX_PREFIX) && k.endsWith('.ogg'))
    .sort();
  if (keys.length === 0) throw new Error(`No music tracks found under ${INDEX_PREFIX} in ${ASSETS_INDEX}`);

  await fsp.mkdir(OUT_ROOT, { recursive: true });
  const tracks = [];
  let totalBytes = 0;
  let copied = 0;
  let skipped = 0;
  let missing = 0;

  for (const key of keys) {
    const meta = idx.objects[key];
    const rel = key.slice(INDEX_PREFIX.length); // e.g. game/sweden.ogg
    const src = path.join(ASSETS_DIR, 'objects', meta.hash.slice(0, 2), meta.hash);
    const dst = path.join(OUT_ROOT, ...rel.split('/'));
    if (!fs.existsSync(src)) {
      console.warn(`[prepare-music] missing object for ${key} (${src})`);
      missing++;
      continue;
    }
    await fsp.mkdir(path.dirname(dst), { recursive: true });
    let needCopy = true;
    if (fs.existsSync(dst)) {
      const st = await fsp.stat(dst);
      if (st.size === meta.size) needCopy = false;
    }
    if (needCopy) {
      await fsp.copyFile(src, dst);
      copied++;
    } else {
      skipped++;
    }
    const st = await fsp.stat(dst);
    const category = categoryOf(rel);
    const base = path.posix.basename(rel, '.ogg');
    const id = rel.replace(/\.ogg$/, '');
    tracks.push({
      id,
      file: rel,
      title: TITLE_OVERRIDES[base] ?? humanize(base),
      category,
      categoryLabel: CATEGORIES.find((c) => c.id === category)?.label ?? category,
      durationSec: readOggVorbisDuration(dst),
      bytes: st.size,
    });
    totalBytes += st.size;
  }

  const orderOf = (cat) => {
    const i = CATEGORY_ORDER.indexOf(cat);
    return i < 0 ? CATEGORY_ORDER.length : i;
  };
  tracks.sort((a, b) => orderOf(a.category) - orderOf(b.category) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));

  const usedCategories = new Set(tracks.map((t) => t.category));
  const manifest = {
    packId: `vanilla-music-${MC_VERSION}`,
    mcVersion: MC_VERSION,
    generatedAt: new Date().toISOString(),
    totalTracks: tracks.length,
    totalBytes,
    categories: CATEGORIES.filter((c) => usedCategories.has(c.id)),
    tracks,
  };
  await fsp.writeFile(path.join(OUT_ROOT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  console.log(
    `[prepare-music] ${tracks.length} tracks, ${(totalBytes / 1048576).toFixed(1)} MB (copied ${copied}, already present ${skipped}, missing ${missing})`,
  );
  for (const cat of manifest.categories) {
    const list = tracks.filter((t) => t.category === cat.id);
    console.log(`  ${cat.label} (${cat.id}): ${list.length} tracks`);
  }
  console.log(`[prepare-music] manifest -> ${path.join(OUT_ROOT, 'manifest.json')}`);
}

main().catch((err) => {
  console.error('[prepare-music] error:', err);
  process.exit(1);
});
