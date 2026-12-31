import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { McsmMock } from '../server/mcsm/mock.ts';
import { McsmClient, McsmError, explainMcsmError, multipart, type McsmConfig } from '../server/mcsm/client.ts';
import { hasSample, SAMPLE_WORLD } from './fixtures.ts';

// 真实面板的联调凭据不写进仓库：只有跑 scripts/mcsm-real.mjs 时才需要，
// 通过环境变量传入（CI/本地各自设置）。
const APKEY = process.env.SAVE_EDITOR_MCSM_APIKEY ?? 'test-apikey-000000000000000000000';
const DAEMON_ID = process.env.SAVE_EDITOR_MCSM_DAEMON ?? 'e7bf473a22294bea861a70449d28d27f';
const UUID = process.env.SAVE_EDITOR_MCSM_UUID ?? '3784f4dc2fa24b0bb6bb0de34de205cb';

async function startMock(extra: { userKey?: string } = {}) {
  const level = await fsp.readFile(path.join(SAMPLE_WORLD, 'level.dat')).catch(() => Buffer.from('fake-level'));
  const region = await fsp.readFile(path.join(SAMPLE_WORLD, 'region', 'r.-1.0.mca')).catch(() => Buffer.alloc(9000, 7));
  const mock = await McsmMock.start({
    apikey: APKEY,
    daemonId: DAEMON_ID,
    uuid: UUID,
    files: {
      '/world/level.dat': level,
      '/world/region/r.-1.0.mca': region,
      '/world/region/r.0.0.mca': Buffer.alloc(3_500_000, 3), // >2MB，验证分片上传
      '/server.properties': Buffer.from('motd=test\n'),
    },
    lyingAddr: 'http://localhost:24444', // 模拟跨机时的错误 addr
    ...extra,
  });
  return { mock, region };
}

function clientFor(mock: McsmMock, overrides: Partial<McsmConfig> = {}) {
  return new McsmClient({
    base: mock.panelUrl,
    daemon: mock.daemonUrl, // 覆盖票据里的 localhost
    daemonId: DAEMON_ID,
    uuid: UUID,
    apikey: APKEY,
    ...overrides,
  });
}

test('MCSM：连通性、列目录、发现世界路径', async (t) => {
  const { mock } = await startMock();
  t.after(() => mock.close());
  const client = clientFor(mock);
  await client.ping();
  const root = await client.list('/');
  assert.deepEqual(root.map((e) => e.name).sort(), ['server.properties', 'world']);
  assert.equal(root.find((e) => e.name === 'world')!.isDirectory, true);

  const worldPath = await client.findWorldPath();
  assert.equal(worldPath, '/world');
  const regions = await client.list('/world/region');
  assert.equal(regions.length, 2);
  assert.ok(regions.every((r) => !r.isDirectory));
});

test('MCSM：下载 .mca（daemon 地址覆盖生效）', async (t) => {
  const { mock, region } = await startMock();
  t.after(() => mock.close());
  const client = clientFor(mock);
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mcsm-'));
  const local = path.join(dir, 'r.-1.0.mca');
  const res = await client.download('/world/region/r.-1.0.mca', local);
  assert.equal(res.bytes, region.length);
  assert.equal(res.sha1, createHash('sha1').update(region).digest('hex'));
  assert.ok(fs.existsSync(local));
  assert.ok(Buffer.from(await fsp.readFile(local)).equals(region));
  await fsp.rm(dir, { recursive: true, force: true });
});

test('MCSM：实例内备份（files/copy）', async (t) => {
  const { mock, region } = await startMock();
  t.after(() => mock.close());
  const client = clientFor(mock);
  const dest = await client.backup('/world/region/r.-1.0.mca');
  assert.equal(dest, '/world/region/r.-1.0.mca.bak');
  assert.ok(mock.file('/world/region/r.-1.0.mca.bak')!.equals(region));
  assert.deepEqual(mock.copies, [{ from: '/world/region/r.-1.0.mca', to: '/world/region/r.-1.0.mca.bak' }]);
});

test('MCSM：分片上传（>2MB 多片）并校验内容', async (t) => {
  const { mock } = await startMock();
  t.after(() => mock.close());
  const client = clientFor(mock);
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mcsm-'));
  const big = Buffer.alloc(5 * 1024 * 1024 + 12345);
  let seed = 0x12345678;
  for (let i = 0; i < big.length; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    big[i] = (seed >>> 7) & 0xff;
  }
  const local = path.join(dir, 'r.9.9.mca');
  await fsp.writeFile(local, big);
  const res = await client.upload(local, '/world/region');
  assert.equal(res.bytes, big.length);
  const stored = mock.file('/world/region/r.9.9.mca');
  assert.ok(stored, '上传后实例内应存在该文件');
  assert.ok(stored!.equals(big), '上传内容必须与服务端一致');
  // 至少 3 个分片
  const pieces = mock.requests.filter((r) => r.includes('upload-piece'));
  assert.ok(pieces.length >= 3, `分片数 ${pieces.length}`);
  await fsp.rm(dir, { recursive: true, force: true });
});

test('MCSM：下载 → 改 → 备份 → 上传 → 再下载（P2 验收链路）', { skip: !hasSample() }, async (t) => {
  const { mock, region } = await startMock();
  t.after(() => mock.close());
  const client = clientFor(mock);
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mcsm-'));

  // 1. 下载整个 /world 到本地缓存（只下载 region 目录里的两个文件）
  const localWorld = path.join(dir, 'world');
  await fsp.mkdir(path.join(localWorld, 'region'), { recursive: true });
  const level = await client.download('/world/level.dat', path.join(localWorld, 'level.dat'));
  const regionFile = await client.download('/world/region/r.-1.0.mca', path.join(localWorld, 'region', 'r.-1.0.mca'));
  assert.equal(regionFile.sha1, createHash('sha1').update(region).digest('hex'));
  assert.ok(level.bytes > 0);

  // 2. 以本地目录方式打开、改一个容器
  const { World } = await import('../core/world.ts');
  const { openWorld } = await import('../server/world-open.ts');
  const { ScanService } = await import('../core/containers/scan-service.ts');
  const { EditSession } = await import('../core/session.ts');
  const world = await openWorld(localWorld);
  const scan = new ScanService(world);
  const scanResult = await scan.scanRegion('minecraft:overworld', 'r.-1.0.mca');
  const barrel = scanResult.containers.find((c) => c.type === 'minecraft:barrel' && c.pos[1] === 94)!;
  const session = new EditSession(world, scan);
  const detail = await session.detail(barrel.key);
  await session.setItems(barrel.key, detail.items.map((i, idx) => ({ ...i, count: idx === 0 ? 11 : i.count })) as any);
  const written = await session.writeBackLocal();
  assert.ok(written.verified.every((v) => v.ok), '本地写回需回读校验通过');

  // 3. 实例内备份 + 上传
  await client.backup('/world/region/r.-1.0.mca');
  const upload = await client.upload(path.join(localWorld, 'region', 'r.-1.0.mca'), '/world/region');
  assert.ok(upload.sha1);
  assert.ok(mock.file('/world/region/r.-1.0.mca.bak')!.equals(region), '备份应是原始内容');
  assert.ok(!mock.file('/world/region/r.-1.0.mca')!.equals(region), '上传后应已变化');

  // 4. 再下载校验
  const again = await client.download('/world/region/r.-1.0.mca', path.join(dir, 'verify.mca'));
  assert.equal(again.sha1, upload.sha1, '再下载的哈希应与上传一致');

  await fsp.rm(dir, { recursive: true, force: true });
});

test('MCSM：文件列表不可用时用 HEAD 探测存在性', async (t) => {
  const { mock } = await startMock();
  t.after(() => mock.close());
  const client = clientFor(mock);
  assert.equal(await client.exists('/world/level.dat'), true);
  assert.equal(await client.exists('/world/region/r.-1.0.mca'), true);
  assert.equal(await client.exists('/world/region/r.99.99.mca'), false);
  const found = await client.probeRegions('/world');
  assert.ok(found.includes('r.0.0.mca'), `探测结果：${found.join(',')}`);
  assert.ok(found.includes('r.-1.0.mca'));
});

test('MCSM：上传可指定远端文件名 + 删除文件', async (t) => {
  const { mock } = await startMock();
  t.after(() => mock.close());
  const client = clientFor(mock);
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mcsm-'));
  const local = path.join(dir, 'anything.bin');
  await fsp.writeFile(local, Buffer.from('hello-upload'));
  const res = await client.upload(local, '/world/region', 'zz-verify.mca');
  assert.equal(res.remote, '/world/region/zz-verify.mca');
  assert.ok(mock.file('/world/region/zz-verify.mca'));
  assert.equal(await client.exists('/world/region/zz-verify.mca'), true);
  await client.delete(['/world/region/zz-verify.mca']);
  assert.equal(await client.exists('/world/region/zz-verify.mca'), false);
  await fsp.rm(dir, { recursive: true, force: true });
});

test('MCSM：错误 apikey / 缺字段的报错', async (t) => {
  const { mock } = await startMock();
  t.after(() => mock.close());
  const bad = clientFor(mock, { apikey: 'wrong-key' });
  await assert.rejects(() => bad.list('/'), (e: unknown) => e instanceof McsmError && /403/.test((e as Error).message));
  assert.throws(() => new McsmClient({ base: 'http://x', apikey: '' }), McsmError, 'apikey 必填');
  await assert.rejects(
    () => new McsmClient({ base: 'http://x', apikey: 'k' }).list('/'),
    (e: unknown) => e instanceof McsmError && /请先选择.*实例/.test((e as Error).message),
  );
});

test('MCSM：multipart 编码可被解析回来', () => {
  const payload = Buffer.from('hello 世界');
  const form = multipart('file', 'a.bin', payload);
  const text = form.body.toString('latin1');
  assert.ok(form.contentType.startsWith('multipart/form-data; boundary='));
  assert.ok(text.includes('filename="a.bin"'));
  const start = text.indexOf('\r\n\r\n') + 4;
  const end = text.lastIndexOf('\r\n--');
  assert.ok(form.body.subarray(start, end).equals(payload));
});

test('MCSM：协议选错 / 证书问题时给出可操作提示', () => {
  assert.match(
    explainMcsmError(new Error('HTTP 400：<html>400 The plain HTTP request was sent to HTTPS port</html>')),
    /切到 https/,
  );
  assert.match(explainMcsmError(new Error('write EPROTO ... wrong version number')), /切到 http/);
  assert.match(explainMcsmError(new Error('self-signed certificate in certificate chain')), /允许自签证书/);
  assert.match(explainMcsmError(new Error('getaddrinfo ENOTFOUND mc.example')), /域名解析失败/);
  assert.match(explainMcsmError(new Error('connect ECONNREFUSED 127.0.0.1:23333')), /拒绝连接/);
  // 业务错误原文透传，别被网络提示改写
  assert.match(explainMcsmError(new McsmError('HTTP 403：{"data":"密钥不正确"}', 403)), /密钥不正确/);
});

test('MCSM：普通用户 apikey（管理员接口 403）也能列目录 / 下载', async (t) => {
  const { mock } = await startMock({ userKey: 'user-key-0123456789abcdef' });
  t.after(() => mock.close());
  const client = new McsmClient({ base: mock.panelUrl, apikey: 'user-key-0123456789abcdef' });

  await client.ping();
  assert.equal(client.role, 'user');
  const found = await client.discover();
  assert.equal(found.instances.length, 1);
  assert.equal(found.instances[0].nickname, 'Mock World');
  // daemon 地址由实例 hostIp 推导
  assert.equal(found.instances[0].daemonUrl, mock.daemonUrl);

  await client.selectInstance(found.instances[0].uuid);
  const root = await client.list('/');
  assert.ok(root.some((e) => e.name === 'server.properties'));

  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mcsm-user-'));
  const local = path.join(dir, 'level.dat');
  const res = await client.download('/world/level.dat', local);
  assert.ok(res.bytes > 0);
  await fsp.rm(dir, { recursive: true, force: true });
});
