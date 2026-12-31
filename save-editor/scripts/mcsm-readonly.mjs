#!/usr/bin/env node
/**
 * MCSM 只读验收（http 或 https 面板都行）。
 *
 * 只做四件事：连面板（apikey 校验）→ 发现实例 → 找世界目录 → 拉 level.dat 校验字节。
 * **不会**调用 copy / upload / delete / 写回，也不改远端任何文件；服务端还会以
 * SAVE_EDITOR_READONLY=1 启动，写接口在本机就被挡住。
 *
 * 环境变量：
 *   MCSM_BASE   面板地址，http:// 或 https://（自签证书加 MCSM_INSECURE=1）
 *   MCSM_KEY    apikey
 *   MCSM_UUID   实例 uuid（可选，缺省取第一个）
 *   MCSM_WORLD  实例内世界目录（可选，缺省自动发现）
 *   MCSM_PORT   本地编辑器端口（缺省 3094）
 *
 * 例：
 *   MCSM_BASE=https://mc.blackyin.xyz:25545 MCSM_KEY=xxxx npm run verify:mcsm:readonly
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = Number(process.env.MCSM_PORT ?? 3094);
const BASE = `http://127.0.0.1:${PORT}`;
const PANEL = process.env.MCSM_BASE ?? '';
const KEY = process.env.MCSM_KEY ?? '';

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
  const res = await fetch(BASE + pathname, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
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

if (!PANEL || !KEY) {
  console.error('需要 MCSM_BASE 与 MCSM_KEY 环境变量');
  process.exit(2);
}

const dataDir = path.join(ROOT, '.cache', `mcsm-ro-${Date.now().toString(36)}`);
await fsp.mkdir(dataDir, { recursive: true });
const server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(PORT),
    SAVE_EDITOR_DATA: dataDir,
    SAVE_EDITOR_ROOTS: dataDir,
    SAVE_EDITOR_READONLY: '1',
  },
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
  console.log(`\n== 只读验收 ${PANEL} ==`);

  const conn = await api('/api/mcsm/connect', {
    method: 'POST',
    body: JSON.stringify({ base: PANEL, apikey: KEY, insecure: process.env.MCSM_INSECURE === '1', save: false }),
  });
  const cid = conn.connectionId;
  const proto = new URL(conn.config.base).protocol.replace(':', '');
  log(true, `连接面板（${proto}）`, `daemon=${conn.config.daemon ?? '（票据）'} · ${conn.daemons.length} daemon / ${conn.instances.length} 实例`);

  const chosen = process.env.MCSM_UUID
    ? conn.instances.find((i) => i.uuid === process.env.MCSM_UUID)
    : conn.instances[0];
  if (!chosen) throw new Error('面板里没有可用实例');
  const sel = await api(`/api/mcsm/${cid}/select`, { method: 'POST', body: JSON.stringify({ uuid: chosen.uuid }) });
  log(!!sel.config.daemon, `选择实例 ${sel.instance.nickname}`, `daemon=${sel.config.daemon}`);

  const found = await api(`/api/mcsm/${cid}/find-world`, { method: 'POST', body: '{}' });
  const world = process.env.MCSM_WORLD || found.worldPath;
  log(!!world, '定位世界目录', world || '（未找到，可设 MCSM_WORLD）');
  if (!world) throw new Error('找不到世界目录');

  const regions = await api(`/api/mcsm/${cid}/regions?world=${encodeURIComponent(world)}`);
  log(regions.regions.length > 0, '列出 region', `${regions.regions.length} 个 / ${(regions.totalBytes / 1024 / 1024).toFixed(1)} MiB`);

  const levelUrl = `${BASE}/api/mcsm/${cid}/file?path=${encodeURIComponent(`${world}/level.dat`)}`;
  const levelRes = await fetch(levelUrl);
  const buf = Buffer.from(await levelRes.arrayBuffer());
  const gzip = buf[0] === 0x1f && buf[1] === 0x8b;
  log(levelRes.ok && buf.length > 0 && gzip, '下载 level.dat（只读）', `${buf.length} B · gzip=${gzip} · HTTP ${levelRes.status}`);
  if (!levelRes.ok) throw new Error(`level.dat 下载失败：${buf.toString('utf8').slice(0, 200)}`);

  // 只读模式下写接口必须被拒绝
  const blocked = await fetch(`${BASE}/api/mcsm/${cid}/upload`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-confirm-write': '1' },
    body: JSON.stringify({ local: path.join(dataDir, 'nope.bin'), remoteDir: world }),
  });
  log(blocked.status === 403 || blocked.status === 400, '只读模式挡住写接口', `upload → HTTP ${blocked.status}`);

  const cidState = await api(`/api/mcsm/${cid}`);
  log(cidState.config.apikeyMasked.endsWith('…'), 'apikey 已脱敏回显', cidState.config.apikeyMasked);
} catch (err) {
  failures++;
  console.log(red(`异常：${err.message}`));
  if (logs.length) console.log(dim(logs.join('').slice(-800)));
} finally {
  server.kill('SIGTERM');
}

console.log('');
if (failures === 0) {
  console.log(green('只读验收通过（未修改远端任何文件）'));
  process.exit(0);
}
console.log(red(`${failures} 项失败`));
process.exit(1);
