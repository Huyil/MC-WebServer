#!/usr/bin/env node
/**
 * 统一来源选择器 + 远程按需地图的浏览器验收（MCSM mock 面板）。
 *
 *  来源下拉 → ＋ MCSM 实例 → 连接 → 选实例 → 填 /world → 按需打开
 *  → 只出现 region 文件名占位（不下载任何 .mca）→ 点一个 region 才下那一个
 *  → 刷新后来源仍在下拉里（IndexedDB）。
 *
 * 用法：node scripts/sources-check.mjs
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

// 真实面板凭据不写进仓库：用环境变量传入
const MCSM_APIKEY = process.env.SAVE_EDITOR_MCSM_APIKEY ?? 'test-apikey-000000000000000000000';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 3096;
const BASE = `http://127.0.0.1:${PORT}`;
const SAMPLE = process.env.SAVE_EDITOR_SAMPLE ?? '/mnt/d/Code/log-analysis/save/world';
const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const green = (s) => (COLOR ? `\x1b[32m${s}\x1b[0m` : s);
const red = (s) => (COLOR ? `\x1b[31m${s}\x1b[0m` : s);
let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? green('✓') : red('✗')} ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
}

const { McsmMock } = await import('../server/mcsm/mock.ts');
const level = await fsp.readFile(path.join(SAMPLE, 'level.dat'));
const region = await fsp.readFile(path.join(SAMPLE, 'region', 'r.-1.0.mca'));
const mock = await McsmMock.start({
  apikey: MCSM_APIKEY,
  daemonId: 'e7bf473a22294bea861a70449d28d27f',
  uuid: '3784f4dc2fa24b0bb6bb0de34de205cb',
  files: {
    '/world/level.dat': level,
    '/world/region/r.-1.0.mca': region,
    '/world/region/r.0.0.mca': region,
    '/world/region/r.0.1.mca': region,
  },
  lyingAddr: 'http://localhost:24444',
});

const server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), SAVE_EDITOR_ROOTS: path.join(ROOT, 'data') },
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

let browser;
try {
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
  browser = await chromium.launch({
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
  const regionDownloads = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname.endsWith('/file') && (u.searchParams.get('path') ?? '').endsWith('.mca')) {
      regionDownloads.push(u.searchParams.get('path'));
    }
  });

  await page.goto(`${BASE}/editor/`, { waitUntil: 'domcontentloaded' });
  check('只有一个来源入口', (await page.locator('#source-select').count()) === 1 && (await page.getByRole('button', { name: 'MCSM…' }).count()) === 0);

  await page.selectOption('#source-select', '__add-mcsm__');
  await page.waitForSelector('.modal', { timeout: 10000 });
  await page.selectOption('.modal select', 'http');
  await page.fill('.modal input[placeholder="192.168.1.40:23333"]', mock.panelUrl.replace(/^https?:\/\//, ''));
  await page.fill('.modal input[type="password"]', MCSM_APIKEY);
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await page.waitForSelector('.region-item:has-text("Mock World")', { timeout: 30000 });
  check('连接面板并列出实例', true);
  // 搜索 + 置顶
  await page.fill('.instance-tools input', 'no-such-instance');
  await page.waitForTimeout(200);
  const filtered = await page.locator('.instance-row').count();
  await page.fill('.instance-tools input', '');
  await page.waitForTimeout(200);
  check('实例搜索框可过滤', filtered === 0, `过滤后 ${filtered} 行`);
  await page.locator('.pin-btn').first().click();
  const pins = await page.evaluate(() => {
    try {
      return JSON.parse(localStorage.getItem('save-editor.mcsm.pins') || '[]');
    } catch {
      return [];
    }
  });
  const pinActive = await page.locator('.pin-btn.active').count();
  check('实例可置顶并记住', pinActive > 0 && pins.length > 0, `pins=${pins.join(',')}`);
  await page.locator('.region-item', { hasText: 'Mock World' }).first().click();
  await page.fill('.modal input[placeholder="/world"]', '/world');
  await page.getByRole('button', { name: '按需打开', exact: true }).click();

  // 单层地图：没选 region 时同一张画布把整个维度画成 .mca 色块（不再切到另一张总览图）
  await page.waitForSelector('.map-canvas', { timeout: 120000 });
  await page.waitForFunction(() => {
    const c = document.querySelector('.map-canvas');
    if (!c) return false;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let lit = 0;
    const total = c.width * c.height;
    for (let i = 0; i < d.length; i += 4 * 97) if (d[i] + d[i + 1] + d[i + 2] > 90) lit++;
    return lit / (total / 97) > 0.05;
  }, null, { timeout: 120000 });
  check('远程打开后地图直接显示 .mca 色块总览', true, '单层画布');
  await page.screenshot({ path: path.join(ROOT, 'artifacts/ui-region-board.png') });
  check('占位阶段不下载任何 .mca', regionDownloads.length === 0, regionDownloads.join(', '));
  await page.screenshot({ path: path.join(ROOT, 'artifacts/ui-region-overview.png') });
  const selectedText = (await page.locator('#source-select option:checked').innerText()).trim();
  check('来源下拉记录 MCSM 来源', /Mock World/i.test(selectedText), selectedText);

  // 左栏 MCA 列表点 r.-1.0.mca：只下载这一格，画布就地加载（不跳转）
  // 左栏默认按「相邻合并」显示连通块；用筛选框切回单文件列表再点
  await page.fill('.sidebar-mca', '').catch(() => undefined);
  await page.locator('.sidebar-tools input[placeholder="筛选 r.X.Z.mca…"]').fill('r.-1.0.mca');
  await page.waitForTimeout(300);
  await page.locator('.mca-row', { hasText: 'r.-1.0.mca' }).first().click();
  await page.waitForFunction(() => document.querySelectorAll('.container-row').length > 0, null, { timeout: 120000 });
  await page.waitForFunction(() => document.querySelectorAll('.container-row').length > 0, null, { timeout: 120000 });
  const uniq = [...new Set(regionDownloads)];
  check('点一个 region 只下这一个 .mca', uniq.length === 1 && uniq[0].endsWith('r.-1.0.mca'), uniq.join(', '));
  const rows = await page.locator('.container-row').count();
  check('容器列表跟着该 region', rows === 243, `${rows} 行`);

  // 切换实例：复用已有连接，不应再要求 apikey
  await page.getByRole('button', { name: '切换实例', exact: true }).click();
  await page.waitForSelector('.modal .instance-row', { timeout: 30000 });
  const resumeRows = await page.locator('.modal .instance-row').count();
  const pwdVisible = await page.locator('.modal input[type="password"]').count();
  const resumeText = (await page.locator('.modal').innerText()).replace(/\s+/g, ' ');
  check('切换实例无需重新输入 apikey', resumeRows > 0 && pwdVisible === 0 && /Mock World/.test(resumeText), `${resumeRows} 个实例 · 密码框 ${pwdVisible}`);
  await page.locator('.modal header button').click();
  await page.waitForTimeout(300);

  // 刷新：来源应还在下拉里（IndexedDB）
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#source-select', { timeout: 30000 });
  const options = await page.locator('#source-select option').allInnerTexts();
  check('刷新后来源仍在下拉里', options.some((t) => /Mock World/i.test(t)), options.join(' | '));
  check('控制台无错误', errors.length === 0, errors.slice(0, 2).join(' | '));
  await page.screenshot({ path: path.join(ROOT, 'artifacts/ui-sources-mcsm.png') });
} catch (err) {
  check('运行', false, err.message);
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await mock.close?.();
}
console.log('');
console.log(failures === 0 ? green('来源选择器 / 远程按需验收通过') : red(`${failures} 项失败`));
process.exit(failures === 0 ? 0 : 1);
