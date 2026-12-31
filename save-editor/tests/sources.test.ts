import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatServerGroupLabel,
  groupSourcesByServer,
  isValidV2Source,
  makeMcsmSource,
  mcsmSourceId,
  normalizeServerBase,
  normalizeWorldPath,
  remoteCacheKey,
  upsertSource,
  type SavedSource,
} from '../web/src/state/source-model.ts';
import {
  clearAllServerAuths,
  getServerAuth,
  listServerAuths,
  removeServerAuth,
  saveServerAuth,
} from '../web/src/mcsm-credentials.ts';

function installMemoryLocalStorage() {
  const map = new Map<string, string>();
  const storage = {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.has(k) ? map.get(k)! : null;
    },
    key(i: number) {
      return [...map.keys()][i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, String(v));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  return map;
}

test('normalizeServerBase / normalizeWorldPath / mcsmSourceId 规范化', () => {
  assert.equal(normalizeServerBase('HTTP://192.168.50.40:23333///'), 'http://192.168.50.40:23333');
  assert.equal(normalizeServerBase('https://Panel.Example.COM/mcsm/'), 'https://panel.example.com/mcsm');
  assert.equal(normalizeWorldPath('world/'), '/world');
  assert.equal(normalizeWorldPath('\\world\\save\\'), '/world/save');
  assert.equal(
    mcsmSourceId('HTTP://192.168.50.40:23333/', 'uuid-1', 'world/'),
    'mcsm|http://192.168.50.40:23333|uuid-1|/world',
  );
  assert.equal(formatServerGroupLabel('http://192.168.50.40:23333'), 'MCSM · 192.168.50.40:23333');
  assert.equal(formatServerGroupLabel('https://mc.huyil.cn:23333/'), 'MCSM · https://mc.huyil.cn:23333');
});

test('isValidV2Source 直接抛弃旧版残缺或旧格式 ID 的实例记录', () => {
  const legacyNoUuid = {
    id: 'mcsm:http://192.168.50.40:23333:/world',
    kind: 'mcsm',
    label: '服务器:723',
    base: 'http://192.168.50.40:23333',
    worldPath: '/world',
    connectionId: 'c123',
    addedAt: 100,
  };
  const legacyNoBase = {
    id: 'mcsm:c123:/world',
    kind: 'mcsm',
    label: '服务器:723',
    worldPath: '/world',
    connectionId: 'c123',
    addedAt: 100,
  };
  const valid = makeMcsmSource({
    base: 'http://192.168.50.40:23333',
    instanceUuid: 'aaa111',
    worldPath: '/world',
    label: '服务器:723',
    addedAt: 200,
  });

  assert.equal(isValidV2Source(legacyNoUuid), false);
  assert.equal(isValidV2Source(legacyNoBase), false);
  assert.equal(isValidV2Source(valid), true);
  assert.equal(isValidV2Source({ id: 'local:1', kind: 'local', label: '新的世界', addedAt: 1 }), true);
});

test('upsertSource 同实例重复打开严格去重，不同实例不互相覆盖', () => {
  const s1a = makeMcsmSource({
    base: 'http://192.168.50.40:23333',
    instanceUuid: 'uuid-723',
    worldPath: '/world',
    label: '服务器:723',
    connectionId: 'cid-1',
    addedAt: 100,
  });
  const s2 = makeMcsmSource({
    base: 'http://192.168.50.40:23333',
    instanceUuid: 'uuid-722',
    worldPath: '/world',
    label: '服务器:722',
    connectionId: 'cid-1',
    addedAt: 200,
  });
  // 同实例再次打开，connectionId 变了、地址末尾多斜杠，必须去重更新而不是产生重复项
  const s1b = makeMcsmSource({
    base: 'http://192.168.50.40:23333/',
    instanceUuid: 'uuid-723',
    worldPath: 'world/',
    label: '服务器:723',
    connectionId: 'cid-2',
    addedAt: 300,
  });

  let list: SavedSource[] = [];
  list = upsertSource(list, s1a);
  list = upsertSource(list, s2);
  list = upsertSource(list, s1b);

  assert.equal(list.length, 2);
  assert.equal(list[0].instanceUuid, 'uuid-723');
  assert.equal(list[0].connectionId, 'cid-2');
  assert.equal(list[1].instanceUuid, 'uuid-722');
});

test('groupSourcesByServer 按连接的服务器地址分栏并自动消歧同名实例', () => {
  const sources: SavedSource[] = [
    { id: 'local:1', kind: 'local', label: '新的世界', addedAt: 50 },
    makeMcsmSource({
      base: 'http://192.168.50.40:23333',
      instanceUuid: 'aaaa1111bbbb',
      worldPath: '/world',
      label: 'ContainedOpolis',
      addedAt: 100,
    }),
    makeMcsmSource({
      base: 'http://192.168.50.40:23333',
      instanceUuid: 'cccc2222dddd',
      worldPath: '/world',
      label: 'CubeWarper',
      addedAt: 200,
    }),
    // 第二台服务器：有两个同名不同 UUID 的实例
    makeMcsmSource({
      base: 'https://panel2.example.com:23333',
      instanceUuid: '111111aaaaaa',
      worldPath: '/world',
      label: '服务器:723',
      addedAt: 300,
    }),
    makeMcsmSource({
      base: 'https://panel2.example.com:23333',
      instanceUuid: '222222bbbbbb',
      worldPath: '/world',
      label: '服务器:723',
      addedAt: 400,
    }),
  ];

  const grouped = groupSourcesByServer(sources);
  assert.equal(grouped.local.length, 1);
  assert.equal(grouped.serverGroups.length, 2);

  // 最近使用过的服务器排在前面
  assert.equal(grouped.serverGroups[0].base, 'https://panel2.example.com:23333');
  assert.equal(grouped.serverGroups[0].label, 'MCSM · https://panel2.example.com:23333');
  assert.deepEqual(
    grouped.serverGroups[0].items.map((x) => x.displayLabel),
    ['服务器:723 (222222)', '服务器:723 (111111)'],
  );

  assert.equal(grouped.serverGroups[1].base, 'http://192.168.50.40:23333');
  assert.equal(grouped.serverGroups[1].label, 'MCSM · 192.168.50.40:23333');
  assert.deepEqual(
    grouped.serverGroups[1].items.map((x) => x.displayLabel),
    ['CubeWarper', 'ContainedOpolis'],
  );
});

test('remoteCacheKey 区分中文实例名、不同 UUID 与不同服务器', () => {
  const k1 = remoteCacheKey({ base: 'http://192.168.50.40:23333', instanceUuid: 'u1', worldPath: '/world', label: '服务器:723' });
  const k2 = remoteCacheKey({ base: 'http://192.168.50.40:23333', instanceUuid: 'u2', worldPath: '/world', label: '服务器:723' });
  const k3 = remoteCacheKey({ base: 'http://10.0.0.2:23333', instanceUuid: 'u1', worldPath: '/world', label: '服务器:723' });
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);
  assert.match(k1, /^[a-z0-9_]+$/i);
});

test('mcsm-credentials 按服务器地址独立存储并清除旧版凭据', () => {
  const map = installMemoryLocalStorage();
  map.set('save-editor.mcsm.credentials', JSON.stringify({ base: 'http://old:23333', apikey: 'oldkey', uuid: 'old' }));
  clearAllServerAuths();

  // 旧键必须被清掉，不迁移旧凭据
  assert.equal(map.has('save-editor.mcsm.credentials'), false);
  assert.equal(getServerAuth('http://old:23333'), null);

  saveServerAuth({ base: 'HTTP://192.168.50.40:23333/', apikey: 'key-a', insecure: false, updatedAt: 100 });
  saveServerAuth({ base: 'https://panel2.example.com/', apikey: 'key-b', insecure: true, updatedAt: 200 });

  assert.equal(getServerAuth('http://192.168.50.40:23333')?.apikey, 'key-a');
  assert.equal(getServerAuth('https://panel2.example.com')?.apikey, 'key-b');
  assert.equal(getServerAuth('https://panel2.example.com')?.insecure, true);
  assert.deepEqual(
    listServerAuths().map((s) => s.base),
    ['https://panel2.example.com', 'http://192.168.50.40:23333'],
  );

  removeServerAuth('http://192.168.50.40:23333');
  assert.equal(getServerAuth('http://192.168.50.40:23333'), null);
  assert.equal(getServerAuth('https://panel2.example.com')?.apikey, 'key-b');
});
