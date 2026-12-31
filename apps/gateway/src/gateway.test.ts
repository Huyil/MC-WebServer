import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createGateway } from './index.ts';
import { compareMcVersion, isBetterIcon } from './icon-resolver.ts';
import { isPrivateOrReservedIp, normalizeServerAddress } from './server-pool.ts';
import type {
  AeCraftPlan,
  AeNetworkStatus,
  CraftResult,
  PlayerState,
  QuestBookData,
  RecipeCatalog,
  ServerHandshake,
  WorldSnapshot,
} from '@wmp/protocol';

function createWsRpc(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  let seq = 0;
  const pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  const events: Array<{ event: string; payload: any }> = [];

  const ready = new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });

  ws.on('message', (raw) => {
    const frame = JSON.parse(raw.toString('utf8'));
    if (frame.kind === 'res') {
      const p = pending.get(frame.id);
      if (!p) return;
      pending.delete(frame.id);
      if (frame.ok) p.resolve(frame.data);
      else p.reject(new Error(frame.error?.message || 'RPC error'));
    } else if (frame.kind === 'event') {
      events.push({ event: frame.event, payload: frame.payload });
    }
  });

  return {
    ready,
    events,
    call: async <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
      await ready;
      const id = `t-${++seq}`;
      return new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ kind: 'req', id, method, params }));
      });
    },
    close: () => ws.close(),
  };
}

test('Gateway v2.0 full RPC lifecycle (World + JEI + AE2 + FTB Quests)', async () => {
  const gw = await createGateway({ gatewayPort: 0, bridgeMode: 'mock', packId: 'webmodpacks' });
  const rpc = createWsRpc(gw.port);
  try {
    // 1. Handshake
    const hs = await rpc.call<ServerHandshake>('server.handshake');
    assert.equal(hs.protocolVersion, 2);
    assert.equal(hs.packId, 'webmodpacks');
    assert.equal(hs.mode, 'mock');
    assert.equal(hs.capabilities.ae2, true);
    assert.equal(hs.capabilities.ftbQuests, true);

    // 2. World snapshot, place, inspect, break
    const snap = await rpc.call<WorldSnapshot>('world.snapshot');
    assert.equal(snap.palette[0].id, 'minecraft:air');
    assert.ok(snap.palette.some((p) => p.id === 'ae2:controller'));

    await rpc.call('world.place', { x: 0, y: 65, z: 0, itemId: 'minecraft:cobblestone' });
    const inspect = await rpc.call<any>('world.inspect', { x: 0, y: 65, z: 0 });
    assert.equal(inspect.state.id, 'minecraft:cobblestone');

    await rpc.call('world.break', { x: 0, y: 65, z: 0 });
    const inspectAfter = await rpc.call<any>('world.inspect', { x: 0, y: 65, z: 0 });
    assert.equal(inspectAfter.state.id, 'minecraft:air');

    // 2b. Dropped item entities & pickup
    const dropsBefore = await rpc.call<any[]>('world.entities');
    assert.ok(dropsBefore.length >= 1);
    const pickup = await rpc.call<any>('world.pickup', { all: true });
    assert.ok(pickup.picked.length >= 1);
    assert.equal(pickup.remaining.length, 0);

    // 2c. Generic machine/container menu open & transfer
    const useChest = await rpc.call<any>('world.use', { x: -2, y: 65, z: 2 });
    assert.equal(useChest.action, 'open_menu');
    assert.ok(useChest.menu.slots.length >= 9);

    // 3. JEI catalog & 3x3 crafting
    const catalog = await rpc.call<RecipeCatalog>('recipes.catalog');
    assert.ok(catalog.items.length >= 40);
    assert.ok(catalog.recipes.some((r) => r.source === 'kubejs'));

    const crafted = await rpc.call<CraftResult>('recipes.craft', { recipeId: 'exdeorum:wooden_crook', count: 1 });
    assert.equal(crafted.ok, true);
    assert.equal(crafted.crafted[0].item, 'exdeorum:wooden_crook');

    // 4. AE2 storage, recursive craft plan & submit
    const aeBefore = await rpc.call<AeNetworkStatus>('ae2.status');
    assert.equal(aeBefore.online, true);
    assert.ok(aeBefore.cpus.length >= 2);

    const plan = await rpc.call<AeCraftPlan>('ae2.craftPlan', { itemId: 'ae2:item_storage_cell_4k', amount: 2 });
    assert.equal(plan.canSubmit, true);
    assert.ok(plan.steps.some((s) => s.itemId === 'ae2:cell_component_4k'));

    const aeAfter = await rpc.call<AeNetworkStatus>('ae2.craftSubmit', {
      planId: plan.planId,
      itemId: 'ae2:item_storage_cell_4k',
      amount: 2,
    });
    assert.ok(aeAfter.cpus.some((c) => c.busy));

    // 5. FTB Quests checkmark + reward claim
    const bookBefore = await rpc.call<QuestBookData>('quests.book');
    assert.ok(bookBefore.chapters.length >= 3);

    const bookAfterCheck = await rpc.call<QuestBookData>('quests.completeCheckmark', {
      questId: 'q_welcome',
      taskId: 't_check',
    });
    const welcome = bookAfterCheck.chapters[0].quests.find((q) => q.id === 'q_welcome');
    assert.equal(welcome?.canClaim, true);

    const claimed = await rpc.call<{ book: QuestBookData; player: PlayerState }>('quests.claimReward', {
      questId: 'q_welcome',
    });
    const welcomeAfter = claimed.book.chapters[0].quests.find((q) => q.id === 'q_welcome');
    assert.equal(welcomeAfter?.status, 'claimed');
    assert.ok(rpc.events.some((e) => e.event === 'world.delta'));
  } finally {
    rpc.close();
    await gw.close();
  }
});

test('IconResolver priority: same version prefers dynamic, different version prefers newer', () => {
  assert.ok(compareMcVersion('1.21.4', '1.21.1') > 0);
  assert.ok(compareMcVersion('1.21.1', '1.20.1') > 0);
  assert.ok(compareMcVersion('1.20.1', '1.19.2') > 0);
  assert.equal(compareMcVersion('1.21.1', '1.21.1'), 0);

  // Same version -> dynamic wins over static
  assert.equal(isBetterIcon({ version: '1.21.1', dynamic: true }, { version: '1.21.1', dynamic: false }), true);
  assert.equal(isBetterIcon({ version: '1.21.1', dynamic: false }, { version: '1.21.1', dynamic: true }), false);
  assert.equal(isBetterIcon({ version: '1.21.1', dynamic: true }, { version: '1.21.1', dynamic: true }), false);

  // Different version -> newer version wins even if static vs older dynamic
  assert.equal(isBetterIcon({ version: '1.21.4', dynamic: false }, { version: '1.21.1', dynamic: true }), true);
  assert.equal(isBetterIcon({ version: '1.21.1', dynamic: true }, { version: '1.21.4', dynamic: false }), false);
  assert.equal(isBetterIcon({ version: '1.21.1', dynamic: false }, { version: '1.20.1', dynamic: true }), true);
  assert.equal(isBetterIcon({ version: '1.20.1', dynamic: true }, { version: '1.21.1', dynamic: false }), false);
});

test('Gateway persistent auth cookie lifecycle (/api/auth/login -> restore -> logout)', async () => {
  const gw = await createGateway({ gatewayPort: 0, bridgeMode: 'mock', packId: 'webmodpacks' });
  const base = `http://127.0.0.1:${gw.port}`;
  try {
    // 1. Restore without cookie -> not restored
    const r0 = await fetch(`${base}/api/auth/restore`, { method: 'POST' });
    const d0 = (await r0.json()) as any;
    assert.equal(d0.ok, false);
    assert.equal(d0.restored, false);

    // 2. Login -> sets HttpOnly wmp_auth cookie and strips tokens from JSON body
    const rLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'Tester@example.com', password: 'secret' }),
    });
    const loginJson = (await rLogin.json()) as any;
    assert.equal(loginJson.ok, true);
    assert.equal(loginJson.session.name, 'Tester');
    assert.equal(loginJson.accessToken, undefined);
    assert.equal(loginJson.clientToken, undefined);
    const setCookies = rLogin.headers.getSetCookie();
    const authCookie = setCookies.find((c) => c.startsWith('wmp_auth=')) || '';
    assert.ok(authCookie.startsWith('wmp_auth='), `expected wmp_auth cookie, got: ${setCookies.join('; ')}`);
    assert.ok(authCookie.includes('HttpOnly'));
    const guestCookie = setCookies.find((c) => c.startsWith('wmp_guest=')) || '';
    assert.ok(guestCookie.startsWith('wmp_guest='), `expected wmp_guest cookie, got: ${setCookies.join('; ')}`);
    const cookiePair = authCookie.split(';')[0];

    // 3. Reset mock bridge logged-in state via logout RPC (simulating server restart)
    await fetch(`${base}/api/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'auth.logout', params: {} }),
    });

    // 4. Restore with saved cookie -> succeeds!
    const rRestore = await fetch(`${base}/api/auth/restore`, {
      method: 'POST',
      headers: { cookie: cookiePair },
    });
    const restoreJson = (await rRestore.json()) as any;
    assert.equal(restoreJson.ok, true);
    assert.equal(restoreJson.restored, true);
    assert.equal(restoreJson.session.name, 'Tester');

    // 5. Logout -> clears cookie
    const rLogout = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie: cookiePair } });
    const logoutCookie = rLogout.headers.get('set-cookie') || '';
    assert.ok(logoutCookie.includes('Max-Age=0'));
  } finally {
    await gw.close();
  }
});

test('ServerPool address normalization and SSRF protection', async () => {
  assert.equal(normalizeServerAddress('mc.huyil.cn').key, 'mc.huyil.cn:25565');
  assert.equal(normalizeServerAddress('ws://mc.huyil.cn:25570/ws').key, 'mc.huyil.cn:25570');
  assert.equal(normalizeServerAddress('wss://play.example.com/ws').wsUrl, 'wss://play.example.com:443/ws');

  for (const blocked of ['127.0.0.1', '10.0.0.1', '192.168.1.1', '172.16.5.4', '169.254.169.254', '::1', 'fe80::1']) {
    assert.equal(isPrivateOrReservedIp(blocked), true, `Expected ${blocked} to be blocked`);
  }
  for (const allowed of ['8.8.8.8', '1.1.1.1', '123.125.114.144']) {
    assert.equal(isPrivateOrReservedIp(allowed), false, `Expected ${allowed} to be allowed`);
  }

  const gw = await createGateway({ gatewayPort: 0, bridgeMode: 'mock', adminPort: 0, allowPrivateServers: false });
  const base = `http://127.0.0.1:${gw.port}`;
  try {
    const rList = await fetch(`${base}/api/servers`);
    const listJson = (await rList.json()) as any;
    assert.equal(listJson.ok, true);
    assert.equal(listJson.allowCustomServers, true);
    assert.equal(listJson.allowPrivateServers, false);
    assert.ok(Array.isArray(listJson.presets));

    for (const target of ['127.0.0.1:25565', '169.254.169.254:25565', '10.0.0.2:25565']) {
      const rProbe = await fetch(`${base}/api/servers/probe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ address: target }),
      });
      assert.equal(rProbe.status, 400, `Expected 400 for blocked target ${target}`);
      const pj = (await rProbe.json()) as any;
      assert.equal(pj.ok, false);
      assert.ok(String(pj.error || '').includes('SSRF'));
    }

    // Security headers check
    const rHealth = await fetch(`${base}/health`);
    assert.equal(rHealth.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(rHealth.headers.get('x-frame-options'), 'DENY');
    assert.equal(rHealth.headers.get('referrer-policy'), 'no-referrer');

    // Secure cookie auto-applied behind HTTPS reverse proxy
    const rHttpsLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-proto': 'https',
        'x-forwarded-for': '203.0.113.10',
      },
      body: JSON.stringify({ username: 'ProxyUser@example.com', password: 'pw' }),
    });
    const httpsCookies = rHttpsLogin.headers.getSetCookie();
    assert.ok(httpsCookies.some((c) => c.startsWith('wmp_auth=') && c.includes('Secure')));

    // Login rate limiting (>12 attempts/min from same IP -> 429)
    let got429 = false;
    for (let i = 0; i < 15; i++) {
      const r = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.77' },
        body: JSON.stringify({ username: 'u', password: 'p' }),
      });
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true, 'Expected 429 rate limit on /api/auth/login');
  } finally {
    await gw.close();
  }
});

test('Multi-account vault cookie and default mc.huyil.cn:7017 preset', async () => {
  const gw = await createGateway({ gatewayPort: 0, bridgeMode: 'mock', adminPort: 0 });
  const base = `http://127.0.0.1:${gw.port}`;
  try {
    // 1. Default preset list includes mc.huyil.cn:7017
    const rSrv = await fetch(`${base}/api/servers`);
    const srvJson = (await rSrv.json()) as any;
    assert.ok(srvJson.presets.some((p: any) => p.address === 'mc.huyil.cn:7017'), 'Expected mc.huyil.cn:7017 in presets');

    // 2. Login Account A
    const rA = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.50' },
      body: JSON.stringify({ username: 'Alpha@example.com', password: 'pw' }),
    });
    const dA = (await rA.json()) as any;
    assert.equal(dA.ok, true);
    let cookie = rA.headers.getSetCookie().find((c) => c.startsWith('wmp_auth='))!.split(';')[0];

    // 3. Login Account B (same browser cookie vault)
    const rB = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-forwarded-for': '203.0.113.50' },
      body: JSON.stringify({ username: 'Beta@example.com', password: 'pw' }),
    });
    const dB = (await rB.json()) as any;
    assert.equal(dB.ok, true);
    cookie = rB.headers.getSetCookie().find((c) => c.startsWith('wmp_auth='))!.split(';')[0];

    // 4. GET /api/auth/accounts lists both
    const rAcc = await fetch(`${base}/api/auth/accounts`, { headers: { cookie } });
    const accJson = (await rAcc.json()) as any;
    assert.equal(accJson.ok, true);
    assert.equal(accJson.accounts.length, 2);
    const alpha = accJson.accounts.find((a: any) => a.name === 'Alpha');
    const beta = accJson.accounts.find((a: any) => a.name === 'Beta');
    assert.ok(alpha && beta);

    // 5. Switch back to Alpha
    const rSw = await fetch(`${base}/api/auth/switch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ uuid: alpha.uuid }),
    });
    const swJson = (await rSw.json()) as any;
    assert.equal(swJson.ok, true);
    cookie = rSw.headers.getSetCookie().find((c) => c.startsWith('wmp_auth='))!.split(';')[0];

    // 6. Refresh Alpha
    const rRf = await fetch(`${base}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ uuid: alpha.uuid }),
    });
    const rfJson = (await rRf.json()) as any;
    assert.equal(rfJson.ok, true);
    cookie = rRf.headers.getSetCookie().find((c) => c.startsWith('wmp_auth='))!.split(';')[0];

    // 7. Remove Beta
    const rRm = await fetch(`${base}/api/auth/remove`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ uuid: beta.uuid }),
    });
    const rmJson = (await rRm.json()) as any;
    assert.equal(rmJson.ok, true);
    assert.equal(rmJson.accounts.length, 1);
    assert.equal(rmJson.accounts[0].name, 'Alpha');
  } finally {
    await gw.close();
  }
});
