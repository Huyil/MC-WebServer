#!/usr/bin/env node
/**
 * 新版连续地图验收：色块底图 / 单击加载单个 .mca / 圆形进度 / 深度放大材质 / 3D 往返不重下。
 *
 * 用法：node scripts/map-v3-check.mjs [--url http://127.0.0.1:3091] [--sample /path/world]
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { makeMapFixture } from './map-fixture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const PORT = Number(opt('port', 3093));
const SAMPLE = opt('sample', process.env.SAVE_EDITOR_SAMPLE ?? '/mnt/d/Code/log-analysis/save/world');
// 样本存档整片被 kubejs 巨型立方体覆盖，看不出材质差异：用合成地形验收。
const FIXTURE = await makeMapFixture(await fsp.mkdtemp(path.join(os.tmpdir(), 'map-v3-')), SAMPLE);
const OUT_DIR = path.resolve(ROOT, opt('out', 'artifacts'));
const BASE = opt('url', `http://127.0.0.1:${PORT}`);
const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const green = (s) => (COLOR ? `\x1b[32m${s}\x1b[0m` : s);
const red = (s) => (COLOR ? `\x1b[31m${s}\x1b[0m` : s);
const dim = (s) => (COLOR ? `\x1b[90m${s}\x1b[0m` : s);

let failures = 0;
let server = null;
function check(ok, message, detail = '') {
  if (ok) console.log(`${green('✓')} ${message}${detail ? dim(`  ${detail}`) : ''}`);
  else {
    failures++;
    console.log(`${red('✗')} ${message}${detail ? `\n    ${detail}` : ''}`);
  }
}

async function startServer() {
  if (opt('url')) return;
  server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), SAVE_EDITOR_ROOTS: path.dirname(FIXTURE) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs = [];
  server.stdout.on('data', (d) => logs.push(d.toString()));
  server.stderr.on('data', (d) => logs.push(d.toString()));
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) return;
    } catch {
      /* not up */
    }
    await sleep(500);
  }
  throw new Error(`服务端未就绪：\n${logs.join('')}`);
}

function chromiumExecutable() {
  return [
    process.env.CHROMIUM_PATH,
    path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'),
    path.join(os.homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
  ].filter(Boolean).find((p) => fs.existsSync(p)) ?? null;
}

/** 画布上某块区域的「颜色丰富度」：材质细节越多，唯一色越多。 */
const sampleColors = (page, box) =>
  page.evaluate((b) => {
    const c = document.querySelector('.map2-canvas');
    if (!c) return { unique: 0, lit: 0 };
    const dpr = c.width / c.clientWidth;
    const x = Math.max(0, Math.round(b.x * dpr));
    const y = Math.max(0, Math.round(b.y * dpr));
    const w = Math.min(c.width - x, Math.round(b.w * dpr));
    const h = Math.min(c.height - y, Math.round(b.h * dpr));
    if (w <= 0 || h <= 0) return { unique: 0, lit: 0 };
    const d = c.getContext('2d').getImageData(x, y, w, h).data;
    const seen = new Set();
    let lit = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] + d[i + 1] + d[i + 2] > 30) lit++;
      seen.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
    }
    return { unique: seen.size, lit: lit / (d.length / 4) };
  }, box);

async function main() {
  let chromium;
  try {
    ({ chromium } = await import('playwright-core'));
  } catch {
    console.log(dim('未安装 playwright-core，跳过'));
    return;
  }
  const env = { ...process.env };
  const libDir = path.join(ROOT, '.cache/chromium-libs/usr/lib/x86_64-linux-gnu');
  if (fs.existsSync(libDir)) env.LD_LIBRARY_PATH = `${libDir}${env.LD_LIBRARY_PATH ? `:${env.LD_LIBRARY_PATH}` : ''}`;
  const fontConf = path.join(ROOT, '.cache/fonts.conf');
  if (fs.existsSync(fontConf)) env.FONTCONFIG_FILE = fontConf;

  await startServer();
  await fsp.mkdir(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    executablePath: chromiumExecutable() ?? undefined,
    args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    env,
  });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`); });
  const tileRequests = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (/\/api\/world\/[^/]+\/tile$/.test(u.pathname)) tileRequests.push(u.searchParams.get('name') ?? '?');
  });

  try {
    await page.goto(`${BASE}/editor/?world=${encodeURIComponent(FIXTURE)}&region=r.0.0.mca`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.map2-canvas', { timeout: 90000 });
    await page.waitForFunction(() => (document.querySelector('.map2-canvas')?.width ?? 0) > 32, null, { timeout: 90000 });
    await page.waitForFunction(
      () => /瓦片 [1-9]\d*\//.test(document.querySelector('.map-toolbar')?.textContent ?? ''),
      null,
      { timeout: 180000 },
    );
    const wrap = await page.locator('.map2-wrap').boundingBox();
    const center = { x: wrap.x + wrap.width / 2, y: wrap.y + wrap.height / 2 };

    // 1) 未加载的 .mca 保留 hash 色块（不是空白）
    const coarse = await sampleColors(page, { x: 0, y: 0, w: wrap.width, h: wrap.height });
    // 夹具只有 2 个 .mca：已加载的显示地形，未加载的显示 hash 色块，其余是空白
    check(coarse.lit > 0.15 && coarse.unique > 20, '底图：已加载显示地形、未加载保留 hash 色块',
      `${(coarse.lit * 100).toFixed(0)}% 非空 · ${coarse.unique} 种颜色`);

    // 2) 单击未加载的色块 → 只下载这一个 .mca
    const before = tileRequests.length;
    const neighbour = { x: wrap.x + wrap.width * 0.5 + 300, y: wrap.y + wrap.height * 0.5 };
    await page.mouse.click(neighbour.x, neighbour.y);
    await page.waitForFunction(
      (n) => {
        const t = document.querySelector('.map-toolbar')?.textContent ?? '';
        const m = /瓦片 (\d+)\//.exec(t);
        return m ? Number(m[1]) > n : false;
      },
      Number(/瓦片 (\d+)\//.exec((await page.locator('.map-toolbar').innerText()))?.[1] ?? 0),
      { timeout: 120000 },
    );
    const added = tileRequests.slice(before);
    check(added.length === 1, '单击只加载这一个 .mca', added.join(', ') || '无请求');

    // 3) 加载中在地图上画圆形进度条（截一帧看中心附近是否有环形描边）
    const ring = await page.evaluate(() => {
      const c = document.querySelector('.map2-canvas');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      // 进度环用 #8bc4ff / rgba(170,205,255) 描边：找偏蓝的高亮像素
      let blue = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 2] > 180 && d[i + 2] - d[i] > 60 && d[i + 1] > 120) blue++;
      }
      return blue;
    });
    check(ring > 0, '加载进度以圆形指示器画在地图上', `${ring} 个高亮像素`);

    // 4) 深度放大：方块材质（16×16 区块纹理）应比 1 texel/方块 丰富得多
    // 64 px/方块时 48×48 窗口不足一个方块：有材质 → 多种颜色；只有 1 texel/方块 的底图 → 1~2 种
    const atScale1 = await sampleColors(page, { x: wrap.width * 0.4, y: wrap.height * 0.4, w: 48, h: 48 });
    for (let i = 0; i < 22; i++) {
      await page.mouse.move(center.x, center.y);
      await page.mouse.wheel(0, -240);
      await page.waitForTimeout(60);
    }
    await page.waitForTimeout(1500);
    const scaleText = (await page.locator('.map-scale').innerText()).trim();
    const deep = await sampleColors(page, { x: wrap.width * 0.4, y: wrap.height * 0.4, w: 48, h: 48 });
    check(deep.unique >= 8, '继续放大出现方块材质（16×16 纹理）', `${atScale1.unique} → ${deep.unique} 种颜色 · ${scaleText}`);
    await page.screenshot({ path: path.join(OUT_DIR, 'map-v3-deep.png') });

    // 5) 地图 ↔ 3D 往返：不重新下载瓦片，且切换后首帧很快
    const tilesBeforeSwitch = tileRequests.length;
    await page.getByRole('button', { name: '3D', exact: true }).click();
    await page.waitForFunction(() => /区块/.test(document.querySelector('.viewer-sub')?.textContent ?? ''), null, { timeout: 180000 });
    const t3d = Date.now();
    await page.getByRole('button', { name: '地图', exact: true }).click();
    await page.waitForFunction(() => {
      const c = document.querySelector('.map2-canvas');
      if (!c) return false;
      const d = c.getContext('2d').getImageData(0, 0, Math.min(64, c.width), Math.min(64, c.height)).data;
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 40) return true;
      return false;
    }, null, { timeout: 20000 });
    const backMs = Date.now() - t3d;
    check(backMs < 1200, '3D → 地图 首帧 < 1.2s（常驻挂载，不重建）', `${backMs}ms`);
    await page.getByRole('button', { name: '3D', exact: true }).click();
    await page.waitForTimeout(800);
    // 等地图真的画出第一帧，而不是固定 sleep（机器忙的时候固定 sleep 会假失败）
    const t2 = Date.now();
    await page.getByRole('button', { name: '地图', exact: true }).click();
    await page.waitForFunction(
      () => {
        const c = document.querySelector('.map2-canvas');
        if (!c) return false;
        const d = c.getContext('2d').getImageData(0, 0, Math.min(48, c.width), Math.min(48, c.height)).data;
        for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 40) return true;
        return false;
      },
      null,
      { timeout: 8000 },
    ).catch(() => undefined);
    const back2 = Date.now() - t2;
    check(back2 < 800, '再次往返不卡顿', `${back2}ms`);
    check(tileRequests.length === tilesBeforeSwitch, '往返切换不重新下载 .mca', `新增 ${tileRequests.length - tilesBeforeSwitch} 个请求`);

    // 6) 缩到全图：整个 .mca 范围都在画面内
    await page.getByRole('button', { name: '全图', exact: true }).click();
    await page.waitForTimeout(700);
    const overview = await sampleColors(page, { x: 0, y: 0, w: wrap.width, h: wrap.height });
    check(overview.lit > 0.01, '全图：整个存档的 .mca 范围可见', `${(overview.lit * 100).toFixed(1)}% 非空`);
    await page.screenshot({ path: path.join(OUT_DIR, 'map-v3-overview.png') });

    check(errors.length === 0, '控制台无错误', errors.slice(0, 2).join(' | '));
  } catch (err) {
    await page.screenshot({ path: path.join(OUT_DIR, 'map-v3-fail.png') }).catch(() => undefined);
    check(false, '运行', err.message);
  } finally {
    await browser.close();
    server?.kill('SIGTERM');
  }
  console.log('');
  console.log(failures === 0 ? green('新版地图验收通过') : red(`${failures} 项失败`));
  process.exit(failures === 0 ? 0 : 1);
}

await main();
