#!/usr/bin/env node
/**
 * 内容包 shards 验收（服务端 + 浏览器两层）。
 *
 *  A. 静态层：manifest / base / 瘦索引 / 按模组 shard 都是 brotli（content-encoding: br），
 *     base + 所有模组计数 == 完整包计数；旧单体文件仍可回退；目录穿越被拒绝。
 *  B. 浏览器层：打开一个 region 后只请求 base + 该 region 实际出现的模组 shard，
 *     不再请求 10MB items.json / 32MB blocks.json，且不会下载 chipped / rechiseled。
 *
 * 用法：node scripts/pack-shards-check.mjs [--url http://127.0.0.1:3098]
 */
import fs from 'node:fs';
import http from 'node:http';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const PORT = Number(opt('port', 3098));
const BASE = opt('url', `http://127.0.0.1:${PORT}`);
const SAMPLE = process.env.SAVE_EDITOR_SAMPLE ?? '/mnt/d/Code/log-analysis/save/world';
const REGION = 'r.-1.0.mca';

const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const green = (s) => (COLOR ? `\x1b[32m${s}\x1b[0m` : s);
const red = (s) => (COLOR ? `\x1b[31m${s}\x1b[0m` : s);
let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? green('✓') : red('✗')} ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
}

let server = null;
if (!opt('url')) {
  server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), SAVE_EDITOR_ROOTS: path.dirname(SAMPLE) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write(`[srv] ${d}`));
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) break;
    } catch {
      /* wait */
    }
    await sleep(500);
  }
}

async function get(pathname) {
  const res = await fetch(BASE + pathname);
  const buf = Buffer.from(await res.arrayBuffer());
  return { res, buf };
}

try {
  // ---------------------------------------------------------------- A. 静态层
  const manifestRes = await fetch(`${BASE}/pack/shards/manifest.json`);
  const manifest = await manifestRes.json();
  check('manifest 可读', manifestRes.ok && manifest.version === 1, `${manifest.mods?.length ?? 0} 个模组`);
  check(
    'base 是原版单独一包',
    manifest.base?.mod === 'minecraft' && manifest.base.blocks > 500 && manifest.base.items > 1000,
    `${manifest.base.items} 物品 / ${manifest.base.blocks} 方块`,
  );
  const sumBlocks = manifest.base.blocks + manifest.mods.reduce((n, m) => n + m.blocks, 0);
  const sumItems = manifest.base.items + manifest.mods.reduce((n, m) => n + m.items, 0);
  check('base + 模组计数 == 完整包（方块）', sumBlocks === manifest.totals.blocks, `${sumBlocks}/${manifest.totals.blocks}`);
  check('base + 模组计数 == 完整包（物品）', sumItems === manifest.totals.items, `${sumItems}/${manifest.totals.items}`);

  const search = await get('/pack/shards/search.json.br');
  const searchJson = JSON.parse(search.buf.toString('utf8'));
  const wire = (res) => Number(res.headers.get('content-length') ?? 0) / 1024;
  check(
    '瘦搜索索引：brotli + 全量物品',
    search.res.headers.get('content-encoding') === 'br' && searchJson.items.length === manifest.totals.items,
    `${searchJson.items.length} 条 / 线上 ${wire(search.res).toFixed(0)} KiB（原 ${(search.buf.length / 1024 / 1024).toFixed(1)} MiB）`,
  );

  const baseBlocks = await get('/pack/shards/base.blocks.json.br');
  const baseJson = JSON.parse(baseBlocks.buf.toString('utf8'));
  check(
    '原版方块 shard：brotli 直发',
    baseBlocks.res.headers.get('content-encoding') === 'br' &&
      (baseBlocks.res.headers.get('content-type') ?? '').includes('json') &&
      Object.keys(baseJson.blocks).length === manifest.base.blocks,
    `${Object.keys(baseJson.blocks).length} blocks / 线上 ${wire(baseBlocks.res).toFixed(0)} KiB`,
  );

  const chipped = manifest.mods.find((m) => m.id === 'chipped');
  const chippedRes = await get(`/pack/shards/${chipped.blockFile}`);
  const chippedJson = JSON.parse(chippedRes.buf.toString('utf8'));
  check(
    'chipped 独立 shard 可单独下载',
    chippedRes.res.headers.get('content-encoding') === 'br' && Object.keys(chippedJson.blocks).length === chipped.blocks,
    `${chipped.blocks} blocks / 线上 ${wire(chippedRes.res).toFixed(0)} KiB（原 ${(chippedRes.buf.length / 1024 / 1024).toFixed(1)} MiB）`,
  );

  const index = await get('/pack/shards/blocks-index.json.br');
  const indexJson = JSON.parse(index.buf.toString('utf8'));
  check(
    'id→模组索引（判断已知方块无需先下 shard）',
    Object.keys(indexJson.byMod).length === manifest.blocksIndex.entries && indexJson.byMod['chipped:acacia_barrel'] !== undefined,
    `${manifest.blocksIndex.entries} 条 / 线上 ${wire(index.res).toFixed(0)} KiB`,
  );

  const legacy = await fetch(`${BASE}/pack/blocks.json`, { method: 'HEAD' });
  check('旧单体 blocks.json 仍可回退', legacy.ok);

  // 用原始 http.request：fetch/URL 会先把 ../ 规范化掉，测不到路由本身
  const traverseStatus = await new Promise((resolve, reject) => {
    const req = http.request(
      // `..` 会被 URL 规范化掉，测不到路由；这里用绝对路径片段打 /pack//etc/passwd
      { host: '127.0.0.1', port: PORT, method: 'GET', path: '/pack//etc/passwd' },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on('error', reject);
    req.end();
  });
  check('内容包路径不能逃出 pack 目录', traverseStatus === 403 || traverseStatus === 404, `HTTP ${traverseStatus}`);

  // ---------------------------------------------------------------- B. 浏览器层
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'save-editor-shards-'));
  const worldDir = path.join(dir, 'world');
  await fsp.mkdir(path.join(worldDir, 'region'), { recursive: true });
  await fsp.copyFile(path.join(SAMPLE, 'level.dat'), path.join(worldDir, 'level.dat'));
  await fsp.copyFile(path.join(SAMPLE, 'region', REGION), path.join(worldDir, 'region', REGION));
  // 多一个 region，才会停在「文件名占位」总览，而不是自动打开唯一 region
  await fsp.copyFile(path.join(SAMPLE, 'region', REGION), path.join(worldDir, 'region', 'r.0.0.mca'));
  const seed = [
    { path: 'world/level.dat', b64: (await fsp.readFile(path.join(worldDir, 'level.dat'))).toString('base64') },
    { path: `world/region/${REGION}`, b64: (await fsp.readFile(path.join(worldDir, 'region', REGION))).toString('base64') },
    { path: 'world/region/r.0.0.mca', b64: (await fsp.readFile(path.join(worldDir, 'region', 'r.0.0.mca'))).toString('base64') },
  ];

  const { chromium } = await import('playwright-core');
  const libDir = path.join(ROOT, '.cache/chromium-libs/usr/lib/x86_64-linux-gnu');
  const env = { ...process.env };
  if (path.sep === '/' && fs.existsSync(libDir)) env.LD_LIBRARY_PATH = `${libDir}${env.LD_LIBRARY_PATH ? `:${env.LD_LIBRARY_PATH}` : ''}`;
  const fontConf = path.join(ROOT, '.cache/fonts.conf');
  if (fs.existsSync(fontConf)) env.FONTCONFIG_FILE = fontConf;
  const exe = [
    path.join(process.env.HOME ?? '', '.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'),
    path.join(process.env.HOME ?? '', '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
  ].find((p) => fs.existsSync(p));

  const browser = await chromium.launch({
    headless: true,
    executablePath: exe ?? undefined,
    args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    env,
  });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  page.on('dialog', (d) => void d.accept());
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  const requests = [];
  /** 素材按版本分目录（/pack/<版本>/...）：断言只看版本之后的相对路径。 */
  const normalizePack = (pathname) => pathname.replace(/^\/pack\/\d+\.\d+(?:\.\d+)?\//, '/pack/');
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/pack/') || u.pathname.startsWith('/api/catalog')) {
      requests.push(`${normalizePack(u.pathname)}${u.search}`);
    }
  });

  await page.goto(`${BASE}/editor/`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(async (files) => {
    const root = await navigator.storage.getDirectory();
    const write = async (rel, b64) => {
      const parts = rel.split('/');
      let d = root;
      for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create: true });
      const fh = await d.getFileHandle(parts[parts.length - 1], { create: true });
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const w = await fh.createWritable();
      await w.write(bytes);
      await w.close();
    };
    for (const f of files) await write(f.path, f.b64);
  }, seed);

  await page.evaluate(() => window.__openLocalOpfs('shards 世界'));
  await page.waitForSelector('.map-canvas', { timeout: 120000 });
  const beforeLoad = requests.filter((r) => r.includes('/pack/shards/mods/'));
  check('首屏只拉 base，不下模组 shard', beforeLoad.length === 0, `${beforeLoad.length} 个模组请求`);

  await page.waitForFunction(
    () => {
      const c = document.querySelector('.map-canvas');
      if (!c) return false;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let lit = 0;
      let total = 0;
      for (let i = 0; i < d.length; i += 4 * 97) {
        total++;
        if (d[i] + d[i + 1] + d[i + 2] > 90) lit++;
      }
      return total > 0 && lit / total > 0.004;
    },
    null,
    { timeout: 120000 },
  );
  await page.waitForSelector('.container-row', { timeout: 120000 });

  const shardReqs = [...new Set(requests.filter((r) => r.includes('/pack/shards/')).map((r) => r.split('?')[0]))];
  const modShards = shardReqs.filter((r) => r.includes('/shards/mods/')).map((r) => path.basename(r).replace('.blocks.json.br', ''));
  check('点 region 后才请求 base 方块包', shardReqs.includes('/pack/shards/base.blocks.json.br'));
  check(
    '没有材质定义的模组方块不会触发下载',
    modShards.length === 0,
    modShards.length ? modShards.join(', ') : '该 region 的 mod 方块不在内容包里',
  );
  check('不会下载 chipped', !modShards.includes('chipped'));
  check('不会下载 rechiseled', !modShards.includes('rechiseled'));
  check(
    '不再请求 10MB items.json / 32MB blocks.json',
    !requests.some((r) => r === '/pack/items.json') && !requests.some((r) => r === '/pack/blocks.json'),
  );
  check('搜索走瘦索引', shardReqs.includes('/pack/shards/search.json.br'));

  // 真按需：显式要一个 chipped 方块，才会去拉 chipped shard
  const lazy = await page.evaluate(async () => {
    const pack = window.__localEditor.packRef;
    const before = [...pack.loadedMods];
    const known = pack.hasBlockSync('chipped:acacia_barrel');
    const assets = await pack.assets(['chipped:acacia_barrel']);
    return {
      before,
      known,
      after: [...pack.loadedMods],
      hasVisual: !!assets.blocks['chipped:acacia_barrel'],
      missing: assets.missing,
    };
  });
  const chippedReqs = requests.filter((r) => r.includes('/shards/mods/chipped.'));
  check(
    '需要 chipped 方块时才下载 chipped shard',
    lazy.before.length === 0 && lazy.known === true && lazy.after.includes('chipped') && lazy.hasVisual && chippedReqs.length === 1,
    `known=${lazy.known} loaded=[${lazy.after.join(',')}] missing=${lazy.missing}`,
  );
  check('chipped 之外没有多拉模组', !lazy.after.includes('rechiseled') && lazy.after.length === 1, lazy.after.join(', '));
  check('控制台无错误', errors.length === 0, errors.slice(0, 2).join(' | '));

  await page.screenshot({ path: path.join(ROOT, 'artifacts/ui-shards.png') });
  await browser.close();
  await fsp.rm(dir, { recursive: true, force: true });
} catch (err) {
  check('运行', false, err.message);
} finally {
  server?.kill('SIGTERM');
}
console.log('');
console.log(failures === 0 ? green('内容包 shards 验收通过') : red(`${failures} 项失败`));
process.exit(failures === 0 ? 0 : 1);
