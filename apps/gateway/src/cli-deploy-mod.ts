import path from 'node:path';
import { loadConfig } from './env.ts';
import { McsmClient, findLatestBridgeJar } from './mcsm.ts';

async function main() {
  const cfg = loadConfig();
  const restart = process.argv.includes('--restart');
  const filterArg = process.argv.find((a) => a.startsWith('--instance='))?.split('=')[1];

  const jarPath = findLatestBridgeJar(cfg.rootDir);
  if (!jarPath) {
    console.error('[deploy] No compiled bridge jar found under mods/bridge/build/libs/. Build mods/bridge first.');
    process.exit(1);
  }

  const client = new McsmClient({
    baseUrl: cfg.mcsm.baseUrl,
    apiKey: cfg.mcsm.apiKey,
    daemonUrl: cfg.mcsm.daemonUrl || undefined,
  });

  const instances = await client.listInstances();
  const target =
    (cfg.mcsm.instanceUuid && instances.find((i) => i.uuid === cfg.mcsm.instanceUuid)) ||
    (filterArg && instances.find((i) => i.nickname.toLowerCase().includes(filterArg.toLowerCase()) || i.uuid === filterArg)) ||
    instances.find((i) => i.nickname.toLowerCase().includes(cfg.packId.toLowerCase()));

  if (!target) {
    console.error(`[deploy] Could not match an MCSM instance for "${filterArg || cfg.packId}". Set MCSM_INSTANCE_UUID or pass --instance=<nickname|uuid>. Available:`);
    for (const i of instances) console.error(`  - ${i.nickname} (${i.uuid})`);
    process.exit(1);
  }

  console.log(`[deploy] Uploading ${path.basename(jarPath)} -> ${target.nickname} (/mods)...`);
  const uploaded = await client.uploadFile(target, jarPath, '/mods');
  console.log(`[deploy] Uploaded ${uploaded.bytes.toLocaleString()} bytes to ${uploaded.remotePath}`);

  if (restart) {
    console.log(`[deploy] Restarting instance ${target.nickname}...`);
    await client.instanceAction(target.daemonId, target.uuid, 'restart');
    console.log('[deploy] Restart signal sent.');
  } else {
    console.log('[deploy] Done. Pass --restart to automatically restart the MC instance.');
  }
}

main().catch((err) => {
  console.error('[deploy] Failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
