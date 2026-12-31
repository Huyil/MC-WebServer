import WebSocket from 'ws';
import { loadConfig } from './env.ts';
import { McsmClient } from './mcsm.ts';
import { createGateway } from './index.ts';
import type {
  AeNetworkStatus,
  PlayerState,
  QuestBookData,
  RecipeCatalog,
  ServerHandshake,
  WorldSnapshot,
} from '@wmp/protocol';

async function rpcCall<T>(ws: WebSocket, id: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout calling ${method}`)), 15_000);
    const onMsg = (raw: WebSocket.RawData) => {
      try {
        const frame = JSON.parse(raw.toString('utf8'));
        if (frame.kind === 'res' && frame.id === id) {
          ws.off('message', onMsg);
          clearTimeout(timer);
          if (frame.ok) resolve(frame.data as T);
          else reject(new Error(frame.error?.message || `RPC failed: ${method}`));
        }
      } catch {}
    };
    ws.on('message', onMsg);
    ws.send(JSON.stringify({ kind: 'req', id, method, params }));
  });
}

async function main() {
  const cfg = loadConfig();
  const mode = process.argv.includes('--logs') ? 'logs' : 'full';

  if (mode === 'logs' || process.argv.includes('--with-logs')) {
    const mcsm = new McsmClient({
      baseUrl: cfg.mcsm.baseUrl,
      apiKey: cfg.mcsm.apiKey,
      daemonUrl: cfg.mcsm.daemonUrl || undefined,
    });
    const log = await mcsm.outputLog(cfg.mcsm.daemonId, cfg.mcsm.instanceUuid);
    const lines = log.split(/\r?\n/);
    console.log('=== SERVER CONSOLE TAIL (last 35 lines) ===');
    console.log(lines.slice(-35).join('\n'));
    const bridgeLines = lines.filter((l) => /WebModpacksBridge|webmodpacks_bridge/i.test(l));
    if (bridgeLines.length) {
      console.log('\n=== BRIDGE LOG LINES ===');
      console.log(bridgeLines.slice(-15).join('\n'));
    }
    if (mode === 'logs') return;
  }

  if (process.argv.includes('--gateway')) {
    const gw = await createGateway({ gatewayPort: 0, bridgeMode: 'live' });
    try {
      let connected = false;
      for (let i = 0; i < 60; i++) {
        try {
          const hs = await gw.bridge.call<ServerHandshake>('server.handshake');
          if (hs.mode === 'live') {
            connected = true;
            break;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!connected) throw new Error('Gateway failed to connect to live bridge within 6s');

      const stRes = (await fetch(`http://127.0.0.1:${gw.port}/api/status`).then((r) => r.json())) as any;
      console.log('[gw] /api/status =>', JSON.stringify({ ok: stRes.ok, mode: stRes.handshake?.mode, tps: stRes.handshake?.tps, pack: stRes.handshake?.packId }));

      // Default world.snapshot (auto-centered on SharedSpawnPos)
      const snap = await gw.bridge.call<WorldSnapshot>('world.snapshot');
      const nonAir = snap.blocks.filter((b) => b !== 0).length;
      console.log('[gw] default world.snapshot =>', JSON.stringify({
        origin: snap.origin,
        spawn: snap.spawn,
        size: snap.size,
        nonAirBlocks: nonAir,
        paletteCount: snap.palette.length,
        sampleBlocks: snap.palette.slice(0, 12).map((p) => p.id),
      }));

      // Brotli /api/catalog over HTTP
      const t0 = Date.now();
      const catRes = await fetch(`http://127.0.0.1:${gw.port}/api/catalog`, { headers: { 'accept-encoding': 'br' } });
      const rawBytes = Number(catRes.headers.get('content-length') ?? 0);
      const cat = (await catRes.json()) as RecipeCatalog;
      const zhCount = cat.items.filter((i) => Boolean(i.nameZh)).length;
      const fluidRecipes = cat.recipes.filter((r) => (r.fluidInputs?.length ?? 0) > 0 || (r.fluidOutputs?.length ?? 0) > 0).length;
      console.log(`[gw] GET /api/catalog (${catRes.headers.get('content-encoding')}, ${(rawBytes / 1024 / 1024).toFixed(2)} MB compressed, ${Date.now() - t0}ms): ${cat.items.length} items (${zhCount} zh_cn), ${cat.recipes.length} recipes (${fluidRecipes} with fluids)`);

      // Assets manifest & live icon endpoint
      const manifest = await fetch(`http://127.0.0.1:${gw.port}/api/assets/manifest`).then((r) => r.json());
      const iconStatus = (await fetch(`http://127.0.0.1:${gw.port}/api/icon/ae2/certus_quartz_wrench.png`)).status;
      const entities = await gw.bridge.call<any[]>('world.entities');
      console.log('[gw] assets & entities =>', JSON.stringify({ manifest, liveIconHttpStatus: iconStatus, droppedItemsCount: entities.length }));

      // Live FTB Quests with cleaned titles, deps, tasks, rewards, icons
      const book = await gw.bridge.call<QuestBookData>('quests.book');
      const ch0 = book.chapters[0];
      const ch2 = book.chapters.find((c) => c.title.includes('Chapter 1')) ?? book.chapters[1];
      console.log('[gw] quests.book =>', JSON.stringify({
        chapters: book.chapters.length,
        totalQuests: book.chapters.reduce((s, c) => s + c.totalCount, 0),
        sampleChapters: book.chapters.slice(0, 6).map((c) => `${c.title} (${c.totalCount}) [${c.icon}]`),
        sampleQuest: ch2?.quests[0] ?? ch0?.quests[0],
      }, null, 2));
    } finally {
      await gw.close();
    }
    return;
  }

  const httpBase = cfg.bridgeWsUrl.replace(/^ws/i, 'http').replace(/\/ws.*$/, '');
  console.log(`\n[verify] Checking HTTP health: ${httpBase}/health`);
  const healthRes = await fetch(`${httpBase}/health`, { signal: AbortSignal.timeout(5000) });
  const healthJson = await healthRes.json();
  console.log('[verify] /health =>', JSON.stringify(healthJson));

  const wsUrl = new URL(cfg.bridgeWsUrl);
  if (cfg.bridgeToken) wsUrl.searchParams.set('token', cfg.bridgeToken);
  console.log(`[verify] Connecting WebSocket: ${wsUrl.origin}${wsUrl.pathname}`);

  const ws = new WebSocket(wsUrl.toString(), { handshakeTimeout: 5000 });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });

  try {
    const hs = await rpcCall<ServerHandshake>(ws, '1', 'server.handshake');
    console.log('\n[1/6] server.handshake =>', JSON.stringify(hs, null, 2));

    const player = await rpcCall<PlayerState>(ws, '2', 'player.state');
    console.log('\n[2/6] player.state =>', JSON.stringify({
      uuid: player.uuid,
      name: player.name,
      onlineInGame: player.onlineInGame,
      dimension: player.dimension,
      position: player.position,
      xpLevel: player.xpLevel,
      inventoryItems: Object.keys(player.inventory).length,
    }));

    const snap = await rpcCall<WorldSnapshot>(ws, '3', 'world.snapshot', { radius: 8, minY: 56, maxY: 80 });
    const nonAirCount = snap.blocks.filter((b) => b !== 0).length;
    console.log('\n[3/6] world.snapshot =>', JSON.stringify({
      dimension: snap.dimension,
      size: snap.size,
      origin: snap.origin,
      paletteSize: snap.palette.length,
      nonAirBlocks: nonAirCount,
      sampleBlocks: snap.palette.slice(0, 12).map((p) => p.id),
      blockEntities: Object.keys(snap.blockEntities).length,
    }));

    const t0 = Date.now();
    const catalog = await rpcCall<RecipeCatalog>(ws, '4', 'recipes.catalog');
    const kubejsCount = catalog.recipes.filter((r) => r.source === 'kubejs').length;
    console.log(`\n[4/6] recipes.catalog (${Date.now() - t0}ms) =>`, JSON.stringify({
      hash: catalog.hash,
      totalItems: catalog.items.length,
      totalRecipes: catalog.recipes.length,
      kubejsRecipes: kubejsCount,
      sampleKubejs: catalog.recipes.filter((r) => r.source === 'kubejs').slice(0, 5).map((r) => r.id),
    }));

    const ae2 = await rpcCall<AeNetworkStatus>(ws, '5', 'ae2.status');
    console.log('\n[5/6] ae2.status =>', JSON.stringify({
      available: ae2.available,
      online: ae2.online,
      controllerPos: ae2.controllerPos,
      storedEnergyAe: ae2.storedEnergyAe,
      items: ae2.items.length,
      cpus: ae2.cpus.length,
    }));

    const quests = await rpcCall<QuestBookData>(ws, '6', 'quests.book');
    const totalQuests = quests.chapters.reduce((s, c) => s + c.totalCount, 0);
    console.log('\n[6/6] quests.book =>', JSON.stringify({
      available: quests.available,
      title: quests.title,
      chapters: quests.chapters.length,
      totalQuests,
      sampleChapters: quests.chapters.slice(0, 6).map((c) => `${c.title} (${c.totalCount})`),
    }));

    console.log('\nALL 6 LIVE RPC CHECKS SUCCEEDED!');
  } finally {
    ws.close();
  }
}

main().catch((err) => {
  console.error('[verify] Error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
