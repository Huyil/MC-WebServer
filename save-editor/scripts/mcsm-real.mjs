#!/usr/bin/env node
/**
 * 真实 MCSM 面板验收（下载 → 改 → 备份 → 分片上传 → 再下载校验）。
 *
 * 只会读取 /world，**不会覆盖服务器上的存档**：修改后的 region 上传到
 * `/world/region/zz-save-editor-verify.mca`（不符合 r.X.Z.mca，游戏会忽略），
 * 并在实例内 copy 出 `.bak`。跑完请自行删除这两个验证文件。
 *
 * 环境变量：
 *   MCSM_BASE   面板地址（http://host:23333）
 *   MCSM_DID    daemonId
 *   MCSM_UUID   实例 uuid
 *   MCSM_KEY    apikey
 *   MCSM_DAEMON daemon 地址（跨机必填，如 http://host:24444）
 *   MCSM_WORLD  实例内世界目录，默认 /world
 *   MCSM_REGION 要拉的 region，默认 r.-1.0.mca
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHash } from 'node:crypto';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = Number(process.env.MCSM_TEST_PORT ?? 3093);
const BASE = `http://127.0.0.1:${PORT}`;
const WORLD = process.env.MCSM_WORLD ?? '/world';
const REGION = process.env.MCSM_REGION ?? 'r.-1.0.mca';
const SCRATCH_NAME = 'zz-save-editor-verify.mca';
const SCRATCH = `${WORLD}/region/${SCRATCH_NAME}`;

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

const { McsmClient } = await import('../server/mcsm/client.ts');
const client = new McsmClient({
  base: process.env.MCSM_BASE,
  daemon: process.env.MCSM_DAEMON || undefined,
  daemonId: process.env.MCSM_DID,
  uuid: process.env.MCSM_UUID,
  apikey: process.env.MCSM_KEY,
});

try {
  for (let i = 0; i < 120; i++) {
    try {
      await api('/api/health');
      break;
    } catch {
      await sleep(500);
    }
  }
  console.log(`\n== 真实面板 ${process.env.MCSM_BASE} ==`);

  const conn = await api('/api/mcsm/connect', {
    method: 'POST',
    body: JSON.stringify({
      base: process.env.MCSM_BASE,
      daemon: process.env.MCSM_DAEMON || undefined,
      daemonId: process.env.MCSM_DID,
      uuid: process.env.MCSM_UUID,
      apikey: process.env.MCSM_KEY,
    }),
  });
  log(!!conn.connectionId, '连接面板（apikey 校验通过）', `daemon=${conn.config.daemon ?? '（票据）'}`);
  const cid = conn.connectionId;

  const exists = await client.exists(`${WORLD}/region/${REGION}`);
  log(exists, `探测 region 存在（HEAD）`, `${WORLD}/region/${REGION}`);
  if (!exists) throw new Error('region 不存在，检查 MCSM_WORLD / MCSM_REGION');

  const pulled = await api(`/api/mcsm/${cid}/pull`, {
    method: 'POST',
    body: JSON.stringify({ worldPath: WORLD, regions: [REGION] }),
  });
  log(pulled.downloads >= 2, '下载 level.dat + region', `${pulled.downloads} 个文件 / ${(pulled.bytes / 1024 / 1024).toFixed(2)} MiB，列表接口可用=${pulled.listWorks}`);
  const world = pulled.worldId;
  const localRegion = path.join(pulled.localWorld, 'region', REGION);

  const scanned = await api(`/api/world/${world}/scan`, {
    method: 'POST',
    body: JSON.stringify({ dim: 'minecraft:overworld', regions: [REGION], sync: true }),
  });
  log(scanned.chunks > 0, '扫描真实 region', `${scanned.chunks} chunk / ${scanned.containers} 容器 / ${scanned.durationMs}ms`);

  const list = await api(`/api/world/${world}/containers?dim=minecraft:overworld&region=${encodeURIComponent(REGION)}`);
  const barrel =
    list.containers.find((c) => c.type === 'minecraft:barrel' && c.itemCount > 0) ??
    list.containers.find((c) => c.itemCount > 0) ??
    list.containers[0];
  log(!!barrel, '找到容器', barrel ? `${barrel.label} ${barrel.pos.join(',')}` : '（该 region 无容器，跳过编辑）');

  const pristineSha = createHash('sha1').update(await fsp.readFile(localRegion)).digest('hex');

  let changed = false;
  if (barrel) {
    const key = encodeURIComponent(barrel.key);
    const detail = await api(`/api/world/${world}/container/${key}`);
    const target = detail.items.find((i) => i.count > 1) ?? detail.items[0];
    if (target) {
      const nextCount = target.count > 1 ? target.count - 1 : 2;
      const patched = await api(`/api/world/${world}/container/${key}`, {
        method: 'PATCH',
        body: JSON.stringify({
          rev: detail.revision,
          items: detail.items.map((i) => ({ slot: i.slot, id: i.id, count: i.slot === target.slot ? nextCount : i.count })),
        }),
      });
      changed = patched.changes.length > 0;
      log(changed, '修改容器物品（内存）', JSON.stringify(patched.changes[0] ?? null));
    }
  }

  if (changed) {
    const dry = await api(`/api/world/${world}/dry-run`);
    log(dry.changedChunks === 1, 'dry-run', `${dry.totals.bytesBefore} → ${dry.totals.bytesAfter}`);
    const written = await api(`/api/world/${world}/export/local`, {
      method: 'POST',
      headers: { 'x-confirm-write': '1' },
      body: JSON.stringify({ backup: true, verify: true }),
    });
    log(written.verified.every((v) => v.ok), '写回本地缓存 + 回读校验', `${written.regions[0]?.regionName}`);
  }

  // 上传到不冲突的验证文件名（不会覆盖 /world/region/r.X.Z.mca）
  const verifyDir = path.join(dataDir, 'verify');
  await fsp.mkdir(verifyDir, { recursive: true });
  const scratchLocal = path.join(verifyDir, SCRATCH_NAME);
  await fsp.copyFile(localRegion, scratchLocal);
  const uploaded = await api(`/api/mcsm/${cid}/upload`, {
    method: 'POST',
    headers: { 'x-confirm-write': '1' },
    body: JSON.stringify({ local: scratchLocal, remoteDir: `${WORLD}/region`, filename: SCRATCH_NAME }),
  });
  log(uploaded.remote === SCRATCH, '分片上传成功（验证文件名，不覆盖存档）', uploaded.remote);

  // 实例内备份该验证文件
  const backup = await api(`/api/mcsm/${cid}/backup`, {
    method: 'POST',
    headers: { 'x-confirm-write': '1' },
    body: JSON.stringify({ remote: SCRATCH }),
  });
  log(backup.dest === `${SCRATCH}.bak`, '实例内备份（files/copy）', backup.dest);

  // 再下载校验
  const back = await client.download(SCRATCH, path.join(verifyDir, 'downloaded.mca'));
  const localBuf = await fsp.readFile(scratchLocal);
  const localHash = createHash('sha1').update(localBuf).digest('hex');
  log(back.sha1 === localHash, '再下载内容与上传一致', `${back.bytes} 字节 sha1=${back.sha1.slice(0, 12)}`);
  const bak = await client.download(`${SCRATCH}.bak`, path.join(verifyDir, 'downloaded.bak.mca'));
  log(bak.sha1 === localHash, '备份副本可下载且一致', `${bak.bytes} 字节`);

  // 确认真实存档没有被这次验收改动
  const check = await client.download(`${WORLD}/region/${REGION}`, path.join(verifyDir, 'real-region.mca'));
  log(check.sha1 === pristineSha, '服务器上的真实 region 未被改动', `sha1=${check.sha1.slice(0, 12)}`);

  // 清理验证文件（MCSM: DELETE /api/files）
  try {
    await api(`/api/mcsm/${cid}/delete`, {
      method: 'POST',
      headers: { 'x-confirm-write': '1' },
      body: JSON.stringify({ targets: [SCRATCH, `${SCRATCH}.bak`] }),
    });
    const gone = (await client.exists(SCRATCH)) === false;
    log(gone, '清理验证文件', `${SCRATCH} 已删除`);
  } catch (err) {
    log(false, '清理验证文件失败（请手动删除）', err.message);
  }
} catch (err) {
  failures++;
  console.log(red(`异常：${err.message}`));
  console.log(dim(logs.join('').slice(-1200)));
} finally {
  server.kill('SIGTERM');
}

console.log('');
if (failures === 0) {
  console.log(green('真实面板验收通过'));
  console.log(dim('实例内验证文件已清理。'));
  process.exit(0);
} else {
  console.log(red(`${failures} 项失败`));
  process.exit(1);
}
