#!/usr/bin/env node
/**
 * 端到端验收脚本（无第三方依赖）。
 *
 *  1. 起一个独立端口的服务端（不会碰你正在跑的那个）；
 *  2. 用 HTTP API 走一遍：打开存档 → 列维度/region → 扫描 → 列容器 → 读详情
 *     → 树编辑 → dry-run → 撤销；
 *  3. 用 Edge headless 打开 UI 截图到 artifacts/ui.png；
 *  4. 全部通过退出码 0，否则非 0 并打印失败原因。
 *
 * 用法：
 *   node scripts/verify.mjs [--sample /path/to/world] [--port 3090] [--url http://127.0.0.1:3082]
 *                           [--out artifacts/ui.png] [--width 1680] [--height 1000]
 *                           [--budget 15000] [--keep-server] [--skip-ui]
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);

const PORT = Number(opt('port', 3090));
const SAMPLE = opt('sample', process.env.SAVE_EDITOR_SAMPLE ?? '/mnt/d/Code/log-analysis/save/world');
const OUT = path.resolve(ROOT, opt('out', 'artifacts/ui.png'));
const WIDTH = Number(opt('width', 1680));
const HEIGHT = Number(opt('height', 1000));
const BUDGET = Number(opt('budget', 15000));
const BASE = `http://127.0.0.1:${PORT}`;

const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const green = (s) => (COLOR ? `\x1b[32m${s}\x1b[0m` : s);
const red = (s) => (COLOR ? `\x1b[31m${s}\x1b[0m` : s);
const dim = (s) => (COLOR ? `\x1b[90m${s}\x1b[0m` : s);

let server = null;
let failures = 0;

function log(ok, message, detail = '') {
  if (ok) console.log(`${green('✓')} ${message}${detail ? dim(`  ${detail}`) : ''}`);
  else {
    failures++;
    console.log(`${red('✗')} ${message}${detail ? `\n    ${detail}` : ''}`);
  }
}

async function req(pathname, init = {}) {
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
  return { status: res.status, data, headers: res.headers };
}

async function json(pathname, init) {
  const r = await req(pathname, init);
  if (r.status >= 400) throw new Error(`${pathname} → HTTP ${r.status}: ${JSON.stringify(r.data).slice(0, 400)}`);
  return r.data;
}

async function startServer() {
  if (opt('url')) return;
  console.log(dim(`启动服务端 :${PORT}（${SAMPLE}）…`));
  server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), SAVE_EDITOR_ROOTS: path.dirname(SAMPLE), SAVE_EDITOR_LOG: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs = [];
  server.stdout.on('data', (d) => logs.push(d.toString()));
  server.stderr.on('data', (d) => logs.push(d.toString()));
  for (let i = 0; i < 120; i++) {
    try {
      const r = await req('/api/health');
      if (r.status === 200) return;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  console.error(logs.join(''));
  throw new Error('服务端 60s 内没有起来');
}

function stopServer() {
  if (!server) return;
  server.kill('SIGTERM');
  server = null;
}

async function apiFlow() {
  console.log('\n== API 验收 ==');
  const health = await json('/api/health');
  log(health.ok === true, '健康检查', `items=${health.pack?.itemCount}`);

  const opened = await json('/api/source/open', { method: 'POST', body: JSON.stringify({ path: SAMPLE }) });
  const world = opened.worldId;
  log(!!world, '打开存档', `${opened.meta?.versionName} · ${opened.dims?.length} 个维度 · ${opened.meta?.storageKind}`);
  log((opened.dims?.length ?? 0) >= 2, '维度发现', opened.dims?.slice(0, 4).map((d) => d.id).join(', '));

  const regions = await json(`/api/world/${world}/dim/minecraft:overworld/regions`);
  log((regions.regions?.length ?? 0) > 0, 'region 列表', `${regions.regions?.length} 个`);

  const target = regions.regions.find((r) => r.name === 'r.-1.0.mca') ?? regions.regions[0];
  const t0 = Date.now();
  const scanned = await json(`/api/world/${world}/scan`, {
    method: 'POST',
    body: JSON.stringify({ dim: 'minecraft:overworld', regions: [target.name], sync: true }),
  });
  log(scanned.chunks > 0, `扫描 ${target.name}`, `${scanned.chunks} chunk / ${scanned.containers} 容器 / ${scanned.durationMs}ms`);
  log(!scanned.error, '扫描无错误', scanned.error ?? '');

  const view = await json(`/api/world/${world}/dim/minecraft:overworld/region/${encodeURIComponent(target.name)}`);
  const occupied = view.occupancy.reduce((n, v) => n + (v ? 1 : 0), 0);
  log(occupied === scanned.chunks, '区块占用图与扫描一致', `${occupied} 个已占用槽位`);

  const list = await json(`/api/world/${world}/containers?dim=minecraft:overworld&region=${encodeURIComponent(target.name)}`);
  log((list.containers?.length ?? 0) > 0, '容器列表', `${list.containers.length} 个 · 物品 ${list.stats.items} 组`);

  const barrel = list.containers.find((c) => c.type === 'minecraft:barrel' && c.pos[1] === 94) ?? list.containers.find((c) => c.itemCount > 0);
  log(!!barrel, '定位到样本容器', barrel ? `${barrel.label} ${barrel.pos.join(',')}` : '');
  if (!barrel) return;

  const key = encodeURIComponent(barrel.key);
  const detail = await json(`/api/world/${world}/container/${key}`);
  log(Array.isArray(detail.items) && detail.items.length > 0, '容器详情', `${detail.items.length} 件 · 格式 ${detail.format}`);
  log(!!detail.tree, 'NBT 树数据', `根字段 ${detail.tree.v.map(([k]) => k).join(', ')}`);

  // 树编辑：把第一件物品数量改成 5（只改内存）
  const tree = JSON.parse(JSON.stringify(detail.tree));
  const itemsPair = tree.v.find(([k]) => k === 'Items');
  const countKey = itemsPair[1].v[0].v.some(([k]) => k === 'Count') ? 'Count' : 'count';
  const countType = countKey === 'Count' ? 'byte' : 'int';
  itemsPair[1].v[0].v.find(([k]) => k === countKey)[1].v = 5;
  const patched = await json(`/api/world/${world}/container/${key}`, {
    method: 'PATCH',
    body: JSON.stringify({ rev: detail.revision, tree }),
  });
  log(patched.changes?.some((c) => c.to?.count === 5), '树编辑写入', `${patched.changes.length} 处变化 · count 类型 ${countType}`);

  // 物品级 NBT：给第一件物品加 display.Name
  const itemsPayload = detail.items.map((i) => ({
    slot: i.slot,
    id: i.id,
    count: i.count,
    ...(i.slot === detail.items[0].slot ? { dataSnbt: `{display:{Name:'"编辑器测试"'}}` } : {}),
  }));
  const patchedItem = await json(`/api/world/${world}/container/${key}`, {
    method: 'PATCH',
    body: JSON.stringify({ rev: patched.revision, items: itemsPayload }),
  });
  log(
    typeof patchedItem.items[0].dataSnbt === 'string' && patchedItem.items[0].dataSnbt.includes('display'),
    '物品 NBT 写入（dataSnbt）',
    (patchedItem.items[0].dataSnbt ?? '').replace(/\s+/g, ' ').slice(0, 60),
  );

  // SNBT 解析接口（前端粘贴子树用）
  const parsedSnbt = await json('/api/nbt/snbt', {
    method: 'POST',
    body: JSON.stringify({ snbt: '{a:1b,b:[I;1,2,3],c:[L;5L]}' }),
  });
  log(parsedSnbt.tree?.t === 'compound' && parsedSnbt.tree.v.length === 3, 'SNBT 解析接口', `类型 ${parsedSnbt.type}`);

  const dry = await json(`/api/world/${world}/dry-run`);
  log(dry.changedChunks === 1, 'dry-run 报告', `${dry.changedChunks} 个 chunk / ${dry.totals.regionCount} 个 region`);
  log(dry.totals.bytesBefore > 0, '体积统计', `${dry.totals.bytesBefore} → ${dry.totals.bytesAfter}`);

  const undo1 = await json(`/api/world/${world}/undo`, { method: 'POST' });
  const undone = await json(`/api/world/${world}/undo`, { method: 'POST' });
  log(undone.dirtyChunks === 0, '两次撤销回到干净状态', `rev=${undone.revision}（先 ${undo1.revision}）`);

  const exportZip = await req(`/api/world/${world}/export/zip`, { method: 'POST', headers: { 'x-confirm-write': '1' } });
  log(exportZip.status === 400 || exportZip.status === 200, '导出接口可用', `HTTP ${exportZip.status}（无改动时 400 属预期）`);

  // Y 分层数据（地图/断面共用）
  const cols = await json(`/api/world/${world}/columns?dim=minecraft:overworld&rx=-1&rz=0&step=2`);
  const knownCount = cols.known.filter(Boolean).length;
  log(cols.size === 256 && cols.stats.runs > 0, 'Y 分层数据（地图/断面）', `${cols.stats.chunks} 区块 / ${cols.stats.runs} 段 / ${cols.stats.decodeMs}ms`);
  log(knownCount > 1 && cols.minY <= cols.maxY, '地形识别与 Y 范围', `${cols.palettes.length} 种 / 已知 ${knownCount} / Y ${cols.minY}..${cols.maxY}`);

  // 3D：区块方块载荷 + 材质资产 + 图集
  const render = await json(`/api/world/${world}/render?dim=minecraft:overworld&cx=-16&cz=6&radius=1`);
  log(render.chunks.length === 9, '3D 区块载荷', `${render.chunks.length} 区块 / ${render.stats.sections} sections / ${render.palettes.length} 种方块`);
  const sampleIds = render.palettes.filter((id) => !id.includes('kubejs')).slice(0, 40);
  const assets = await json('/api/render/assets', { method: 'POST', body: JSON.stringify({ ids: sampleIds }) });
  log(
    assets.atlasSize > 0 && Object.keys(assets.textures).length > 0,
    '3D 材质资产',
    `${Object.keys(assets.blocks).length} 方块 / ${Object.keys(assets.textures).length} 材质 / missing ${assets.missing}`,
  );
  const atlas = await req('/api/render/atlas.png');
  log(atlas.status === 200 && String(atlas.headers.get('content-type')).includes('image/png'), '方块图集可下载', `${(atlas.data?.length ?? 0) || ''}`);

  // Y 范围裁剪：只下发相交的 section
  const yPayload = await json(`/api/world/${world}/render?dim=minecraft:overworld&cx=-16&cz=6&radius=0&y0=100&y1=140`);
  const inRange = yPayload.chunks.every((c) => c.sections.every((s) => s.y * 16 + 16 > 100 && s.y * 16 < 140));
  log(inRange && yPayload.chunks.length > 0, '3D Y 范围裁剪', `${yPayload.chunks.length} 区块 / ${yPayload.stats.sections} sections`);
}

function findEdge() {
  const candidates = [
    process.env.EDGE_PATH,
    '/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/mnt/c/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean);
  return candidates.find((p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  });
}

async function screenshot() {
  console.log('\n== UI 截图 ==');
  const url =
    `http://127.0.0.1:${PORT}/editor/?world=${encodeURIComponent(SAMPLE)}` +
    `&region=r.-1.0.mca&container=${encodeURIComponent('minecraft:overworld|block|-251,94,98')}`;
  await fsp.mkdir(path.dirname(OUT), { recursive: true });

  // 优先用 Playwright（可控等待，截图稳定）；没有就退回 Edge headless。
  try {
    const { chromium } = await import('playwright-core');
    const exe = findChromium();
    const env = { ...process.env };
    const libDir = path.join(ROOT, '.cache/chromium-libs/usr/lib/x86_64-linux-gnu');
    if (fs.existsSync(libDir)) env.LD_LIBRARY_PATH = `${libDir}${env.LD_LIBRARY_PATH ? `:${env.LD_LIBRARY_PATH}` : ''}`;
    const fontConf = path.join(ROOT, '.cache/fonts.conf');
    if (fs.existsSync(fontConf)) env.FONTCONFIG_FILE = fontConf;
    const browser = await chromium.launch({ headless: true, executablePath: exe ?? undefined, args: ['--no-sandbox', '--disable-gpu'], env });
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.container-row', { timeout: 60000 });
    await page.waitForTimeout(800);
    await page.screenshot({ path: OUT });
    await browser.close();
    return checkPng('Playwright');
  } catch (err) {
    console.log(dim(`Playwright 截图不可用（${err.message.split('\n')[0]}），改用 Edge`));
  }

  const edge = findEdge();
  if (!edge) {
    log(false, '找不到截图工具（可设 EDGE_PATH 或安装 playwright-core）');
    return;
  }
  const profile = await fsp.mkdtemp(path.join(os.tmpdir(), 'save-editor-edge-'));
  const outWin = execFileSync('wslpath', ['-w', OUT]).toString().trim();
  const profileWin = execFileSync('wslpath', ['-w', profile]).toString().trim();
  const child = spawn(
    edge,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--disable-background-networking',
      '--run-all-compositor-stages-before-draw',
      `--user-data-dir=${profileWin}`,
      `--window-size=${WIDTH},${HEIGHT}`,
      `--virtual-time-budget=${BUDGET}`,
      `--screenshot=${outWin}`,
      url,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d.toString()));
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve(-1);
    }, 90_000);
    child.on('exit', (c) => {
      clearTimeout(timer);
      resolve(c);
    });
  });
  await sleep(500);
  if (!fs.existsSync(OUT)) {
    log(false, '截图失败', `exit=${code} ${stderr.slice(0, 300)}`);
    return;
  }
  checkPng('Edge');
  await fsp.rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
}

function findChromium() {
  const candidates = [
    process.env.CHROMIUM_PATH,
    path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'),
    path.join(os.homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function checkPng(tool) {
  const buf = fs.readFileSync(OUT);
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const w = buf.length > 24 ? buf.readUInt32BE(16) : 0;
  const h = buf.length > 24 ? buf.readUInt32BE(20) : 0;
  log(isPng && buf.length > 20 * 1024, `截图已生成（${tool}）`, `${path.basename(OUT)} ${w}×${h} ${(buf.length / 1024).toFixed(0)} KiB`);
}

try {
  await startServer();
  await apiFlow();
  if (!flag('skip-ui')) await screenshot();
} catch (err) {
  failures++;
  console.error(red(`\n验收异常：${err.message}`));
  if (err.stack) console.error(dim(err.stack.split('\n').slice(1, 4).join('\n')));
} finally {
  if (!flag('keep-server')) stopServer();
}

console.log('');
if (failures === 0) {
  console.log(green('全部通过'));
  process.exit(0);
} else {
  console.log(red(`${failures} 项失败`));
  process.exit(1);
}
