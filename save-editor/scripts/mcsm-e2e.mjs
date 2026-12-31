#!/usr/bin/env node
/**
 * P2 验收：MCSM 全链路（mock 面板）走 HTTP API。
 *
 *   连接 → 找世界 → 拉取 level.dat + region → 扫描容器 → 改物品 → dry-run
 *   → 写回本地缓存 → 实例内备份 → 分片上传 → 校验实例内文件已更新且 .bak 是原始数据
 *
 * 用法：node scripts/mcsm-e2e.mjs [--port 3092] [--sample /path/world]
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHash } from 'node:crypto';

// 真实面板凭据不写进仓库：用环境变量传入
const MCSM_APIKEY = process.env.SAVE_EDITOR_MCSM_APIKEY ?? 'test-apikey-000000000000000000000';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : d;
};
const PORT = Number(opt('port', 3092));
const SAMPLE = opt('sample', process.env.SAVE_EDITOR_SAMPLE ?? '/mnt/d/Code/log-analysis/save/world');
const BASE = `http://127.0.0.1:${PORT}`;

const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const green = (s) => (COLOR ? `\x1b[32m${s}\x1b[0m` : s);
const red = (s) => (COLOR ? `\x1b[31m${s}\x1b[0m` : s);
const dim = (s) => (COLOR ? `\x1b[90m${s}\x1b[0m` : s);
let failures = 0;
const log = (ok, msg, detail = '') => {
  if (ok) console.log(`${green('✓')} ${msg}${detail ? dim(`  ${detail}`) : ''}`);
  else {
    failures++;
    console.log(`${red('✗')} ${msg}${detail ? `\n    ${detail}` : ''}`);
  }
};

async function api(pathname, init = {}) {
  const res = await fetch(BASE + pathname, { ...init, headers: { 'content-type': 'application/json', ...(init.headers ?? {}) } });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  if (!res.ok) throw new Error(`${pathname} → ${res.status}: ${JSON.stringify(data).slice(0, 300)}`);
  return data;
}

const { McsmMock } = await import('../server/mcsm/mock.ts');
const level = await fsp.readFile(path.join(SAMPLE, 'level.dat'));
const region = await fsp.readFile(path.join(SAMPLE, 'region', 'r.-1.0.mca'));
const mock = await McsmMock.start({
  apikey: MCSM_APIKEY,
  daemonId: 'e7bf473a22294bea861a70449d28d27f',
  uuid: '3784f4dc2fa24b0bb6bb0de34de205cb',
  files: { '/world/level.dat': level, '/world/region/r.-1.0.mca': region },
  lyingAddr: 'http://localhost:24444',
});

const dataDir = path.join(ROOT, 'data');
await fsp.mkdir(dataDir, { recursive: true });
const server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), SAVE_EDITOR_ROOTS: dataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const logs = [];
server.stdout.on('data', (d) => logs.push(d.toString()));
server.stderr.on('data', (d) => logs.push(d.toString()));

try {
  for (let i = 0; i < 120; i++) {
    try {
      await api('/api/health');
      break;
    } catch {
      await sleep(500);
    }
  }
  console.log(`\n== MCSM 全链路（mock ${mock.panelUrl}）==`);

  const conn = await api('/api/mcsm/connect', {
    method: 'POST',
    body: JSON.stringify({
      base: mock.panelUrl,
      daemon: mock.daemonUrl,
      daemonId: 'e7bf473a22294bea861a70449d28d27f',
      uuid: '3784f4dc2fa24b0bb6bb0de34de205cb',
      apikey: MCSM_APIKEY,
    }),
  });
  log(!!conn.connectionId, '连接面板（票据校验）', `apikey=${conn.apikey}`);
  const cid = conn.connectionId;

  // 连接只负责发现；实例要显式 select（前端 MCSM 对话框也是这个顺序）
  const picked = await api(`/api/mcsm/${cid}/select`, {
    method: 'POST',
    body: JSON.stringify({ uuid: '3784f4dc2fa24b0bb6bb0de34de205cb' }),
  });
  log(picked.instance?.uuid === '3784f4dc2fa24b0bb6bb0de34de205cb', '选择实例', picked.instance?.nickname ?? '');

  const listing = await api(`/api/mcsm/${cid}/list?path=${encodeURIComponent('/world')}`);
  log(listing.entries.some((e) => e.name === 'region'), '列实例目录', listing.entries.map((e) => e.name).join(','));

  const found = await api(`/api/mcsm/${cid}/find-world`, { method: 'POST' });
  log(found.worldPath === '/world', '自动发现世界目录', found.worldPath);

  const pulled = await api(`/api/mcsm/${cid}/pull`, { method: 'POST', body: JSON.stringify({ worldPath: '/world' }) });
  log(!!pulled.worldId, '拉取到本地缓存并打开', `${pulled.downloads} 个文件 / ${(pulled.bytes / 1024 / 1024).toFixed(1)} MiB`);
  const world = pulled.worldId;

  const scanned = await api(`/api/world/${world}/scan`, {
    method: 'POST',
    body: JSON.stringify({ dim: 'minecraft:overworld', regions: ['r.-1.0.mca'], sync: true }),
  });
  log(scanned.containers > 0, '缓存世界可扫描', `${scanned.chunks} chunk / ${scanned.containers} 容器`);

  const list = await api(`/api/world/${world}/containers?dim=minecraft:overworld&region=r.-1.0.mca`);
  const barrel = list.containers.find((c) => c.type === 'minecraft:barrel' && c.pos[1] === 94);
  log(!!barrel, '定位样本容器', barrel ? barrel.pos.join(',') : '');
  const key = encodeURIComponent(barrel.key);
  const detail = await api(`/api/world/${world}/container/${key}`);
  const cake = detail.items.find((i) => i.id === 'minecraft:cake');
  log(!!cake, '容器里有蛋糕', cake ? `槽位 ${cake.slot} × ${cake.count}` : '');

  const patched = await api(`/api/world/${world}/container/${key}`, {
    method: 'PATCH',
    body: JSON.stringify({
      rev: detail.revision,
      items: detail.items.map((i) => ({ slot: i.slot, id: i.id, count: i.slot === cake.slot ? 11 : i.count })),
    }),
  });
  log(patched.changes.length > 0, '改物品数量（11）', JSON.stringify(patched.changes[0]));

  const dry = await api(`/api/world/${world}/dry-run`);
  log(dry.changedChunks === 1, 'dry-run', `${dry.regions[0]?.regionName} ${dry.totals.bytesBefore} → ${dry.totals.bytesAfter}`);

  const written = await api(`/api/world/${world}/export/local`, {
    method: 'POST',
    headers: { 'x-confirm-write': '1' },
    body: JSON.stringify({ backup: true, verify: true }),
  });
  log(written.regions.length === 1 && written.verified.every((v) => v.ok), '写回本地缓存 + 回读校验', `${written.regions[0].regionName}`);

  const remote = '/world/region/r.-1.0.mca';
  const backup = await api(`/api/mcsm/${cid}/backup`, {
    method: 'POST',
    headers: { 'x-confirm-write': '1' },
    body: JSON.stringify({ remote }),
  });
  log(backup.dest === `${remote}.bak`, '实例内备份', backup.dest);
  const backupBuf = mock.file(`${remote}.bak`);
  log(!!backupBuf && backupBuf.equals(region), '备份内容是原始数据', `${backupBuf ? (backupBuf.length / 1024).toFixed(0) : 0} KiB`);

  const local = path.join(pulled.localWorld, 'region', 'r.-1.0.mca');
  const uploaded = await api(`/api/mcsm/${cid}/upload`, {
    method: 'POST',
    headers: { 'x-confirm-write': '1' },
    body: JSON.stringify({ local, remoteDir: '/world/region' }),
  });
  const localBuf = await fsp.readFile(local);
  const remoteBuf = mock.file(remote);
  log(!!remoteBuf && !remoteBuf.equals(region), '分片上传后实例内文件已变化', uploaded.remote);
  log(uploaded.sha1 === createHash('sha1').update(localBuf).digest('hex'), '上传哈希与本地一致', uploaded.sha1.slice(0, 12));
  log(!!remoteBuf && remoteBuf.equals(localBuf), '实例内字节与本地逐字节一致', `${remoteBuf ? remoteBuf.length : 0} 字节`);

  // 浏览器直连模式：原始字节上传（云部署没有服务端存档目录，走的就是这条）
  const rawBytes = Buffer.from('save-editor-raw-upload-payload');
  const rawRes = await fetch(
    `${BASE}/api/mcsm/${cid}/upload-raw?remoteDir=${encodeURIComponent('/world/region')}&filename=zz-raw.bin&backup=1`,
    { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-confirm-write': '1' }, body: rawBytes },
  );
  const rawBody = await rawRes.json().catch(() => ({}));
  log(rawRes.ok && rawBody.remote === '/world/region/zz-raw.bin', '原始字节上传（浏览器→bridge→daemon）', rawBody.remote ?? JSON.stringify(rawBody).slice(0, 80));
  log(mock.file('/world/region/zz-raw.bin')?.equals(rawBytes) === true, 'raw 上传字节逐字节一致', `${rawBytes.length} 字节`);

  // 再下载校验：把实例里的文件拉回本地并比对
  const verifyDir = path.join(ROOT, 'data', 'verify');
  await fsp.mkdir(verifyDir, { recursive: true });
  const dl = await api(`/api/mcsm/${cid}/pull`, { method: 'POST', body: JSON.stringify({ worldPath: '/world' }) });
  const pulledAgain = path.join(dl.localWorld, 'region', 'r.-1.0.mca');
  log(!!dl.worldId, '再下载（模拟运维复核）', `${dl.downloads} 个文件`);
  const again = await fsp.readFile(pulledAgain);
  log(again.equals(localBuf), '再下载内容与上传一致', `${again.length} 字节`);
  void fs;
} catch (err) {
  failures++;
  console.log(red(`异常：${err.message}`));
  console.log(dim(logs.join('').slice(-1500)));
} finally {
  server.kill('SIGTERM');
  await mock.close();
}

console.log('');
if (failures === 0) {
  console.log(green('MCSM 全链路通过'));
  process.exit(0);
} else {
  console.log(red(`${failures} 项失败`));
  process.exit(1);
}
