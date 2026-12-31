import { loadConfig } from './env.ts';
import { McsmClient } from './mcsm.ts';

async function main() {
  const cfg = loadConfig();
  if (!cfg.mcsm.baseUrl || !cfg.mcsm.apiKey) {
    console.error('Missing MCSM_BASE_URL or MCSM_API_KEY in .env');
    process.exit(1);
  }
  const client = new McsmClient({
    baseUrl: cfg.mcsm.baseUrl,
    apiKey: cfg.mcsm.apiKey,
    daemonUrl: cfg.mcsm.daemonUrl || undefined,
  });
  console.log(`[mcsm] Connecting to ${client.baseUrl}...`);
  const instances = await client.listInstances();
  if (!instances.length) {
    console.log('[mcsm] Connected, but no instances were returned.');
    return;
  }
  console.table(
    instances.map((i) => ({
      nickname: i.nickname,
      uuid: i.uuid,
      daemonId: i.daemonId,
      running: i.running,
      status: i.status,
      daemonUrl: i.daemonUrl,
    })),
  );
}

main().catch((err) => {
  console.error('[mcsm] Probe failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
