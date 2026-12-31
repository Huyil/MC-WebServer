#!/usr/bin/env node
/**
 * 本地模式（浏览器 VFS + core）端到端验收：
 *   把最小世界灌进 OPFS → 打开（等价于用户选文件夹）→ 维度 / 容器 / 地图 / 3D。
 * 全程不调用 /api/world/*，存档数据只在浏览器里。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const PORT = Number(opt('port', 3097));
const BASE = opt('url', `http://127.0.0.1:${PORT}`);
const SAMPLE = process.env.SAVE_EDITOR_SAMPLE ?? '/mnt/d/Code/log-analysis/save/world';
const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const green = (s) => (COLOR ? `\x1b[32m${s}\x1b[0m` : s);
const red = (s) => (COLOR ? `\x1b[31m${s}\x1b[0m` : s);
let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? green('✓') : red('✗')} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures++; };

const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'save-editor-local-'));
const worldDir = path.join(dir, 'world');
await fsp.mkdir(path.join(worldDir, 'region'), { recursive: true });
await fsp.copyFile(path.join(SAMPLE, 'level.dat'), path.join(worldDir, 'level.dat'));
await fsp.copyFile(path.join(SAMPLE, 'region', 'r.-1.0.mca'), path.join(worldDir, 'region', 'r.-1.0.mca'));
// 多 region：用来验收「低缩放只有文件名占位，点击才加载」
for (const extra of ['r.0.0.mca', 'r.0.1.mca']) {
  await fsp.copyFile(path.join(SAMPLE, 'region', 'r.-1.0.mca'), path.join(worldDir, 'region', extra));
}
const seed = [
  { path: 'world/level.dat', b64: (await fsp.readFile(path.join(worldDir, 'level.dat'))).toString('base64') },
  { path: 'world/region/r.-1.0.mca', b64: (await fsp.readFile(path.join(worldDir, 'region', 'r.-1.0.mca'))).toString('base64') },
  { path: 'world/region/r.0.0.mca', b64: (await fsp.readFile(path.join(worldDir, 'region', 'r.0.0.mca'))).toString('base64') },
  { path: 'world/region/r.0.1.mca', b64: (await fsp.readFile(path.join(worldDir, 'region', 'r.0.1.mca'))).toString('base64') },
];

let server = null;
if (!opt('url')) {
  server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), SAVE_EDITOR_ROOTS: path.join(ROOT, 'data') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write(`[srv] ${d}`));
  for (let i = 0; i < 120; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { /* wait */ } await sleep(500); }
}

let browser = null;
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
  browser = await chromium.launch({ headless: true, executablePath: exe ?? undefined, args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'], env });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  page.on('dialog', (d) => void d.accept());
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${BASE}/editor/`, { waitUntil: 'domcontentloaded' });

  await page.evaluate(async (files) => {
    const root = await navigator.storage.getDirectory();
    const write = async (rel, b64) => {
      const parts = rel.split('/');
      let dir = root;
      for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
      const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const w = await fh.createWritable();
      await w.write(bytes);
      await w.close();
    };
    for (const f of files) await write(f.path, f.b64);
  }, seed);

  const summary = await page.evaluate(() => window.__openLocalOpfs('OPFS 世界'));
  check('本地打开（无服务器）', !!summary?.worldId, `${summary?.dims?.length} 个维度`);
  await page.waitForSelector('.dim', { timeout: 60000 });
  check('维度列表', (await page.locator('.dim').count()) >= 1, `${await page.locator('.dim').count()} 个`);
  // 连续地图：默认打开出生点 region，按需加载该 .mca 并烘成地形瓦片
  await page.waitForSelector('.map2-canvas', { timeout: 120000 });
  await page.waitForFunction(
    () => {
      const c = document.querySelector('.map2-canvas');
      if (!c || c.width <= 32) return false;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let lit = 0, total = 0;
      for (let i = 0; i < d.length; i += 4 * 97) { total++; if (d[i] + d[i + 1] + d[i + 2] > 40) lit++; }
      return total > 0 && lit / total > 0.05;
    },
    null,
    { timeout: 180000 },
  );
  // 选中的 .mca 会异步加载：等它烘好再断言（加载中有圆形进度条，不阻塞交互）
  await page.waitForFunction(
    () => /瓦片 [1-9]\d*\//.test(document.querySelector('.map-toolbar')?.textContent ?? ''),
    null,
    { timeout: 180000 },
  );
  const mapInfo = (await page.locator('.map-toolbar').innerText()).replace(/\s+/g, ' ');
  const tileCounts = /瓦片 (\d+)\/(\d+)/.exec(mapInfo);
  check('地图按需加载 .mca 瓦片', Number(tileCounts?.[1] ?? 0) >= 1, mapInfo.slice(0, 80));
  const mapLit = await page.evaluate(() => {
    const c = document.querySelector('.map2-canvas');
    if (!c) return 0;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let lit = 0, total = 0;
    for (let i = 0; i < d.length; i += 4 * 97) { total++; if (d[i] + d[i + 1] + d[i + 2] > 40) lit++; }
    return +(lit / total).toFixed(2);
  });
  check('地图底图铺满视野', mapLit > 0.05, `${(mapLit * 100).toFixed(0)}% 非空`);
  // 全服掉落物（浏览器本地实现）：任务轮询必须拿得到 jobId，不能报「任务不存在」
  await page.getByRole('button', { name: '全服掉落物', exact: true }).click();
  await page.waitForSelector('.modal', { timeout: 20000 });
  await page
    .waitForFunction(() => /完成|扫描失败/.test(document.querySelector('.modal')?.textContent ?? ''), null, { timeout: 180000 })
    .catch(() => undefined);
  const dropScanText = (await page.locator('.modal').innerText()).replace(/\s+/g, ' ');
  check('全服掉落物扫描可用', !/扫描失败/.test(dropScanText) && /掉落物/.test(dropScanText), dropScanText.slice(0, 90));
  await page.locator('.modal header button').click();
  await page.waitForTimeout(300);

  await page.waitForSelector('.container-row', { timeout: 180000 });
  const rows = await page.locator('.container-row').count();
  check('容器列表（本地扫描）', rows > 0, `${rows} 行`);
  await page.locator('.container-row').first().click();
  await page.waitForSelector('.item-grid .slot', { timeout: 60000 });
  const slots = await page.locator('.item-grid .slot').count();
  check('容器详情', slots > 0 && slots <= 54, `${slots} 格`);
  await page.getByRole('button', { name: '3D', exact: true }).click();
  await page.waitForFunction(() => { const t = document.querySelector('.viewer-sub')?.textContent || ''; return /区块/.test(t) && !/· 0 区块/.test(t); }, null, { timeout: 180000 });
  const stats = (await page.locator('.viewer-sub').innerText()).replace(/\s+/g, ' ');
  check('3D（本地 render）', /区块/.test(stats), stats.slice(0, 90));
  const missingBar = await page.locator('.missing-bar').innerText().catch(() => '');
  check('缺素材提示栏列出缺少的模组', /kubejs|touhou/.test(missingBar), missingBar.replace(/\s+/g, ' ').slice(0, 90));

  // 改物品 → 保存 → 检查 OPFS 里的 .bak 与回读校验
  await page.locator('.filters input[type=text]').fill('蛋糕');
  await page.waitForFunction(
    () => document.querySelectorAll('.container-row').length > 0 && document.querySelectorAll('.container-row').length < 60,
    null,
    { timeout: 30000 },
  );
  await page.locator('.container-row').first().click();
  await page.waitForSelector('.item-grid .slot.filled', { timeout: 30000 });
  await page.getByRole('button', { name: '物品详情', exact: true }).click();
  await page.locator('.item-grid .slot.filled').first().click();
  await page.locator('.item-editor button', { hasText: '＋' }).first().click();
  await page.waitForFunction(() => document.querySelector('.footer')?.textContent?.includes('脏 chunk'), null, { timeout: 30000 });
  const dirty = (await page.locator('.footer').innerText()).replace(/\s+/g, ' ');
  check('本地编辑产生脏 chunk', /脏 chunk [1-9]/.test(dirty), dirty.slice(0, 46));
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.toast')?.textContent?.includes('已写回'), null, { timeout: 120000 });
  const saved = (await page.locator('.toast').innerText()).replace(/\s+/g, ' ');
  check('写回 + 回读校验', /已写回 1 个 region.*回读校验 全部通过/.test(saved), saved.slice(0, 60));
  const opfsFiles = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const w = await root.getDirectoryHandle('world');
    const dir = await w.getDirectoryHandle('region');
    const out = [];
    for await (const [name, h] of dir.entries()) {
      const size = h.kind === 'file' ? (await (await h.getFile()).size) : -1;
      out.push(`${name}:${size}`);
    }
    return out.sort();
  });
  check('VFS 原子写 + .bak', opfsFiles.some((f) => f.startsWith('r.-1.0.mca.bak:')) && opfsFiles.some((f) => f.startsWith('r.-1.0.mca:')), opfsFiles.join(', '));
  await page.waitForFunction(() => /脏 chunk 0/.test(document.querySelector('.footer')?.textContent ?? ''), null, { timeout: 30000 });
  check('写回后回到干净状态', /脏 chunk 0/.test((await page.locator('.footer').innerText()).replace(/\s+/g, ' ')));
  check('无网络存档请求', await page.evaluate(() => performance.getEntriesByType('resource').every((r) => !r.name.includes('/api/world/') && !r.name.includes('/api/source/'))));
  check('控制台无错误', errors.length === 0, errors.slice(0, 2).join(' | '));
  await page.screenshot({ path: path.join(ROOT, 'artifacts/ui-local-mode.png') });
} catch (err) {
  const p = browser?.contexts()[0]?.pages()[0];
  await p?.screenshot({ path: path.join(ROOT, 'artifacts/debug-local-fail.png') }).catch(() => undefined);
  if (p) {
    const info = await p.evaluate(() => {
      const row = document.querySelector('.container-row');
      if (!row) return { row: null };
      const r = row.getBoundingClientRect();
      const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { box: { x: r.x, y: r.y, w: r.width, h: r.height }, topEl: el?.className ?? el?.tagName, vh: innerHeight };
    }).catch(() => null);
    console.log('  [dbg]', JSON.stringify(info));
  }
  check('运行', false, err.message);
} finally {
  await browser?.close();
  server?.kill('SIGTERM');
  await fsp.rm(dir, { recursive: true, force: true });
}
console.log('');
console.log(failures === 0 ? green('本地模式验收通过') : red(`${failures} 项失败`));
process.exit(failures === 0 ? 0 : 1);
