#!/usr/bin/env node
/**
 * Patches the extracted vanilla sound pack in data/sounds/<version>/ with the
 * vanilla events that packages/assets/src/extract-sounds.ts misses:
 *   - minecraft:entity.player.attack.strong (entity/player/attack/strong1..6.ogg)
 *   - minecraft:block.glass.break (random/glass1..3.ogg)
 *
 * The files are copied from the launcher asset store objects into
 * data/sounds/<version>/minecraft/... and added to manifest.json + the
 * minecraft/sounds.json reference file. Idempotent; safe to re-run after
 * `npm run extract:sounds`.
 *
 * Usage:
 *   node scripts/patch-vanilla-sounds.mjs
 *   MC_ASSETS_DIR=/path/to/.minecraft/assets node scripts/patch-vanilla-sounds.mjs
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const MC_VERSION = process.env.MC_VERSION || '1.21.1';
const OUT_ROOT = process.env.SOUNDS_OUT_DIR || path.join(ROOT_DIR, 'data', 'sounds', MC_VERSION);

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

/** event id -> vanilla file paths relative to assets/minecraft/sounds/ */
const VANILLA_PATCH = {
  'minecraft:entity.player.attack.strong': [
    'entity/player/attack/strong1.ogg',
    'entity/player/attack/strong2.ogg',
    'entity/player/attack/strong3.ogg',
    'entity/player/attack/strong4.ogg',
    'entity/player/attack/strong5.ogg',
    'entity/player/attack/strong6.ogg',
  ],
  'minecraft:block.glass.break': ['random/glass1.ogg', 'random/glass2.ogg', 'random/glass3.ogg'],
};

function countOggFiles(dir) {
  let n = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) n += countOggFiles(p);
    else if (entry.name.toLowerCase().endsWith('.ogg')) n++;
  }
  return n;
}

async function main() {
  const manifestPath = path.join(OUT_ROOT, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Sound manifest not found: ${manifestPath}. Run npm run extract:sounds first.`);
  }
  const idx = JSON.parse(await fsp.readFile(ASSETS_INDEX, 'utf8'));
  const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
  manifest.events ??= {};
  manifest.mods ??= {};

  let copied = 0;
  for (const [eventId, files] of Object.entries(VANILLA_PATCH)) {
    const mapped = [];
    for (const rel of files) {
      const key = `minecraft/sounds/${rel}`;
      const meta = idx.objects[key];
      if (!meta) {
        console.warn(`[patch-sounds] ${key} not found in asset index, skipping`);
        continue;
      }
      const src = path.join(ASSETS_DIR, 'objects', meta.hash.slice(0, 2), meta.hash);
      if (!fs.existsSync(src)) {
        console.warn(`[patch-sounds] missing object for ${key}: ${src}`);
        continue;
      }
      const dst = path.join(OUT_ROOT, 'minecraft', ...rel.split('/'));
      await fsp.mkdir(path.dirname(dst), { recursive: true });
      let needCopy = true;
      if (fs.existsSync(dst) && (await fsp.stat(dst)).size === meta.size) needCopy = false;
      if (needCopy) {
        await fsp.copyFile(src, dst);
        copied++;
      }
      mapped.push(`minecraft/${rel}`);
    }
    if (mapped.length > 0) manifest.events[eventId] = mapped;
  }

  // Drop event entries whose files do not exist on disk (e.g. the old glass.break mapping to dig/glass*.ogg).
  const broken = [];
  for (const [eventId, list] of Object.entries(manifest.events)) {
    if (!Array.isArray(list)) continue;
    const valid = list.filter((rel) => typeof rel === 'string' && fs.existsSync(path.join(OUT_ROOT, ...rel.split('/'))));
    if (valid.length !== list.length) broken.push(`${eventId}: ${list.length - valid.length} missing file(s)`);
    if (valid.length === 0) delete manifest.events[eventId];
    else manifest.events[eventId] = valid;
  }

  // Recompute minecraft stats + totals.
  manifest.mods.minecraft = {
    files: countOggFiles(path.join(OUT_ROOT, 'minecraft')),
    events: Object.values(manifest.events).filter((list) => list.some((f) => f.startsWith('minecraft/'))).length,
  };
  manifest.totalFiles = Object.values(manifest.mods).reduce((sum, m) => sum + (m.files || 0), 0);
  manifest.totalEvents = Object.keys(manifest.events).length;
  manifest.vanillaPatch = {
    generatedAt: new Date().toISOString(),
    events: Object.keys(VANILLA_PATCH),
  };
  await fsp.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  // Keep the human-readable minecraft/sounds.json reference in sync.
  const refPath = path.join(OUT_ROOT, 'minecraft', 'sounds.json');
  let ref = {};
  if (fs.existsSync(refPath)) {
    try {
      ref = JSON.parse(await fsp.readFile(refPath, 'utf8'));
    } catch {}
  }
  for (const [eventId, list] of Object.entries(VANILLA_PATCH)) {
    ref[eventId] = list;
  }
  await fsp.writeFile(refPath, JSON.stringify(ref, null, 2), 'utf8');

  console.log(`[patch-sounds] copied ${copied} ogg file(s) -> ${path.join(OUT_ROOT, 'minecraft')}`);
  console.log(`[patch-sounds] totalFiles=${manifest.totalFiles} totalEvents=${manifest.totalEvents} minecraft=${JSON.stringify(manifest.mods.minecraft)}`);
  if (broken.length > 0) {
    console.log(`[patch-sounds] pruned missing references:\n  ${broken.join('\n  ')}`);
  }
  for (const eventId of Object.keys(VANILLA_PATCH)) {
    console.log(`  ${eventId} -> ${manifest.events[eventId]?.length ?? 0} file(s)`);
  }
}

main().catch((err) => {
  console.error('[patch-sounds] error:', err);
  process.exit(1);
});
