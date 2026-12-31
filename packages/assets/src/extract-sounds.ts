import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import yauzl from 'yauzl';

const ROOT_DIR = path.resolve(import.meta.dirname, '../../..');
const MC_VERSION = process.env.MC_VERSION || '1.21.1';
const ASSETS_DIR = process.env.MC_ASSETS_DIR || 'M:/Minecraft/1.21.1/.minecraft/assets';
const ASSETS_INDEX = process.env.ASSETS_INDEX_FILE || path.join(ASSETS_DIR, 'indexes', '17.json');
const INSTANCE_DIR = process.env.MC_INSTANCE_DIR || process.env.NEOFORGE_DIR || process.env.ATM10SKY_DIR || '';
const MODS_DIR = process.env.MC_MODS_DIR || process.env.NEOFORGE_MODS_DIR || process.env.ATM10SKY_MODS_DIR || (INSTANCE_DIR ? path.join(INSTANCE_DIR, 'mods') : '');
const OUT_ROOT = path.join(ROOT_DIR, 'data', 'sounds', MC_VERSION);
const MAX_MOD_OGG_BYTES = 256 * 1024;

interface SoundEntry {
  sounds?: Array<string | { name?: string; type?: string }>;
}

const VANILLA_INCLUDE_PREFIXES = [
  'minecraft/sounds/dig/',
  'minecraft/sounds/step/',
  'minecraft/sounds/random/pop',
  'minecraft/sounds/random/click',
  'minecraft/sounds/random/orb',
  'minecraft/sounds/block/chest/',
  'minecraft/sounds/block/wooden_door/',
  'minecraft/sounds/ui/',
  'minecraft/sounds/mob/endermen/portal',
];

const VANILLA_EVENT_MAP: Record<string, string[]> = {
  'minecraft:block.grass.break': ['dig/grass1.ogg', 'dig/grass2.ogg', 'dig/grass3.ogg', 'dig/grass4.ogg'],
  'minecraft:block.grass.place': ['dig/grass1.ogg', 'dig/grass2.ogg', 'dig/grass3.ogg', 'dig/grass4.ogg'],
  'minecraft:block.grass.hit': ['step/grass1.ogg', 'step/grass2.ogg', 'step/grass3.ogg', 'step/grass4.ogg'],
  'minecraft:block.gravel.break': ['dig/gravel1.ogg', 'dig/gravel2.ogg', 'dig/gravel3.ogg', 'dig/gravel4.ogg'],
  'minecraft:block.gravel.place': ['dig/gravel1.ogg', 'dig/gravel2.ogg', 'dig/gravel3.ogg', 'dig/gravel4.ogg'],
  'minecraft:block.gravel.hit': ['step/gravel1.ogg', 'step/gravel2.ogg', 'step/gravel3.ogg', 'step/gravel4.ogg'],
  'minecraft:block.sand.break': ['dig/sand1.ogg', 'dig/sand2.ogg', 'dig/sand3.ogg', 'dig/sand4.ogg'],
  'minecraft:block.sand.place': ['dig/sand1.ogg', 'dig/sand2.ogg', 'dig/sand3.ogg', 'dig/sand4.ogg'],
  'minecraft:block.sand.hit': ['step/sand1.ogg', 'step/sand2.ogg', 'step/sand3.ogg', 'step/sand4.ogg'],
  'minecraft:block.stone.break': ['dig/stone1.ogg', 'dig/stone2.ogg', 'dig/stone3.ogg', 'dig/stone4.ogg'],
  'minecraft:block.stone.place': ['dig/stone1.ogg', 'dig/stone2.ogg', 'dig/stone3.ogg', 'dig/stone4.ogg'],
  'minecraft:block.stone.hit': ['step/stone1.ogg', 'step/stone2.ogg', 'step/stone3.ogg', 'step/stone4.ogg'],
  'minecraft:block.wood.break': ['dig/wood1.ogg', 'dig/wood2.ogg', 'dig/wood3.ogg', 'dig/wood4.ogg'],
  'minecraft:block.wood.place': ['dig/wood1.ogg', 'dig/wood2.ogg', 'dig/wood3.ogg', 'dig/wood4.ogg'],
  'minecraft:block.wood.hit': ['step/wood1.ogg', 'step/wood2.ogg', 'step/wood3.ogg', 'step/wood4.ogg'],
  'minecraft:block.wool.break': ['dig/cloth1.ogg', 'dig/cloth2.ogg', 'dig/cloth3.ogg', 'dig/cloth4.ogg'],
  'minecraft:block.wool.place': ['dig/cloth1.ogg', 'dig/cloth2.ogg', 'dig/cloth3.ogg', 'dig/cloth4.ogg'],
  'minecraft:block.wool.hit': ['step/cloth1.ogg', 'step/cloth2.ogg', 'step/cloth3.ogg', 'step/cloth4.ogg'],
  'minecraft:block.glass.break': ['dig/glass1.ogg', 'dig/glass2.ogg', 'dig/glass3.ogg'],
  'minecraft:block.glass.place': ['dig/stone1.ogg', 'dig/stone2.ogg', 'dig/stone3.ogg', 'dig/stone4.ogg'],
  'minecraft:block.glass.hit': ['step/stone1.ogg', 'step/stone2.ogg', 'step/stone3.ogg', 'step/stone4.ogg'],
  'minecraft:block.metal.break': ['dig/stone1.ogg', 'dig/stone2.ogg', 'dig/stone3.ogg', 'dig/stone4.ogg'],
  'minecraft:block.metal.place': ['dig/stone1.ogg', 'dig/stone2.ogg', 'dig/stone3.ogg', 'dig/stone4.ogg'],
  'minecraft:block.metal.hit': ['step/stone1.ogg', 'step/stone2.ogg', 'step/stone3.ogg', 'step/stone4.ogg'],
  'minecraft:entity.item.pickup': ['random/pop.ogg'],
  'minecraft:ui.button.click': ['random/click.ogg'],
  'minecraft:entity.experience_orb.pickup': ['random/orb.ogg'],
  'minecraft:entity.enderman.teleport': ['mob/endermen/portal.ogg', 'mob/endermen/portal2.ogg'],
};

async function readZipEntryBuffer(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (err, stream) => {
      if (err || !stream) return reject(err ?? new Error('No stream'));
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });
  });
}

async function extractModSoundsFromJar(
  jarPath: string,
  events: Record<string, string[]>,
  modStats: Record<string, { files: number; events: number }>,
): Promise<void> {
  await new Promise<void>((resolve) => {
    yauzl.open(jarPath, { lazyEntries: true, autoClose: false }, (err, zip) => {
      if (err || !zip) return resolve();
      const soundsJsonEntries: Array<{ modId: string; entry: yauzl.Entry }> = [];
      const oggEntries: Array<{ modId: string; relPath: string; entry: yauzl.Entry }> = [];
      const foundFiles = new Set<string>();

      zip.readEntry();
      zip.on('entry', (entry) => {
        const name = entry.fileName.replace(/\\/g, '/');
        const jsonMatch = /^assets\/([^/]+)\/sounds\.json$/.exec(name);
        if (jsonMatch && jsonMatch[1] !== 'minecraft') {
          soundsJsonEntries.push({ modId: jsonMatch[1], entry });
        } else {
          const oggMatch = /^assets\/([^/]+)\/sounds\/(.+\.ogg)$/i.exec(name);
          if (oggMatch && oggMatch[1] !== 'minecraft' && entry.uncompressedSize > 0 && entry.uncompressedSize <= MAX_MOD_OGG_BYTES) {
            // Skip obvious music tracks
            if (!/\/music\//i.test(oggMatch[2])) {
              oggEntries.push({ modId: oggMatch[1], relPath: oggMatch[2], entry });
            }
          }
        }
        zip.readEntry();
      });

      zip.on('end', async () => {
        try {
          for (const item of oggEntries) {
            const target = path.join(OUT_ROOT, item.modId, item.relPath);
            await fsp.mkdir(path.dirname(target), { recursive: true });
            const buf = await readZipEntryBuffer(zip, item.entry);
            await fsp.writeFile(target, buf);
            const rel = `${item.modId}/${item.relPath}`;
            foundFiles.add(rel);
            modStats[item.modId] ??= { files: 0, events: 0 };
            modStats[item.modId].files++;
          }

          for (const sj of soundsJsonEntries) {
            try {
              const raw = (await readZipEntryBuffer(zip, sj.entry)).toString('utf8');
              const parsed = JSON.parse(raw) as Record<string, SoundEntry>;
              const modTarget = path.join(OUT_ROOT, sj.modId, 'sounds.json');
              await fsp.mkdir(path.dirname(modTarget), { recursive: true });
              await fsp.writeFile(modTarget, raw, 'utf8');

              modStats[sj.modId] ??= { files: 0, events: 0 };
              for (const [evKey, entry] of Object.entries(parsed)) {
                if (!entry?.sounds || !Array.isArray(entry.sounds)) continue;
                const mapped: string[] = [];
                for (const s of entry.sounds) {
                  if (typeof s === 'string') {
                    const [ns, p] = s.includes(':') ? s.split(':') : [sj.modId, s];
                    const rel = `${ns}/${p}.ogg`;
                    if (foundFiles.has(rel)) mapped.push(rel);
                  } else if (s && typeof s === 'object' && s.type !== 'event' && typeof s.name === 'string') {
                    const [ns, p] = s.name.includes(':') ? s.name.split(':') : [sj.modId, s.name];
                    const rel = `${ns}/${p}.ogg`;
                    if (foundFiles.has(rel)) mapped.push(rel);
                  }
                }
                if (mapped.length > 0) {
                  events[`${sj.modId}:${evKey}`] = mapped;
                  modStats[sj.modId].events++;
                }
              }
            } catch {}
          }
        } catch {}
        zip.close();
        resolve();
      });

      zip.on('error', () => resolve());
    });
  });
}

async function main() {
  console.log(`[extract-sounds] MC version: ${MC_VERSION}`);
  await fsp.mkdir(OUT_ROOT, { recursive: true });

  const events: Record<string, string[]> = {};
  const modStats: Record<string, { files: number; events: number }> = {};

  // 1. Vanilla core sounds from MC asset index
  if (fs.existsSync(ASSETS_INDEX)) {
    const idx = JSON.parse(await fsp.readFile(ASSETS_INDEX, 'utf8')) as {
      objects: Record<string, { hash: string; size: number }>;
    };
    const vanillaFiles = new Set<string>();
    let vCount = 0;

    for (const [key, meta] of Object.entries(idx.objects)) {
      if (!key.endsWith('.ogg')) continue;
      if (!VANILLA_INCLUDE_PREFIXES.some((pre) => key.startsWith(pre))) continue;
      const rel = key.slice('minecraft/sounds/'.length);
      const src = path.join(ASSETS_DIR, 'objects', meta.hash.slice(0, 2), meta.hash);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(OUT_ROOT, 'minecraft', rel);
      await fsp.mkdir(path.dirname(dst), { recursive: true });
      await fsp.copyFile(src, dst);
      vanillaFiles.add(rel);
      vCount++;
    }

    const vanillaSoundsJson: Record<string, string[]> = {};
    let vEvents = 0;
    for (const [evId, paths] of Object.entries(VANILLA_EVENT_MAP)) {
      const valid = paths.filter((p) => vanillaFiles.has(p));
      if (valid.length > 0) {
        events[evId] = valid.map((p) => `minecraft/${p}`);
        vanillaSoundsJson[evId] = valid;
        vEvents++;
      }
    }
    await fsp.mkdir(path.join(OUT_ROOT, 'minecraft'), { recursive: true });
    await fsp.writeFile(
      path.join(OUT_ROOT, 'minecraft', 'sounds.json'),
      JSON.stringify(vanillaSoundsJson, null, 2),
      'utf8',
    );
    modStats.minecraft = { files: vCount, events: vEvents };
    console.log(`[extract-sounds] minecraft: ${vCount} ogg files, ${vEvents} events`);
  } else {
    console.warn(`[extract-sounds] Vanilla index not found: ${ASSETS_INDEX}`);
  }

  // 2. Per-mod sound packs from mod jars
  if (fs.existsSync(MODS_DIR)) {
    const jars = (await fsp.readdir(MODS_DIR)).filter((f) => f.endsWith('.jar'));
    console.log(`[extract-sounds] Scanning ${jars.length} mod jars...`);
    for (const jar of jars) {
      await extractModSoundsFromJar(path.join(MODS_DIR, jar), events, modStats);
    }
  } else {
    console.warn(`[extract-sounds] Mods dir not found: ${MODS_DIR}`);
  }

  const totalFiles = Object.values(modStats).reduce((s, m) => s + m.files, 0);
  const totalEvents = Object.keys(events).length;
  const manifest = {
    mcVersion: MC_VERSION,
    generatedAt: new Date().toISOString(),
    totalFiles,
    totalEvents,
    mods: modStats,
    events,
  };
  await fsp.writeFile(path.join(OUT_ROOT, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log(
    `[extract-sounds] Done! ${Object.keys(modStats).length} mods, ${totalFiles} ogg files, ${totalEvents} events -> ${OUT_ROOT}`,
  );
}

main().catch((err) => {
  console.error('[extract-sounds] error:', err);
  process.exit(1);
});
