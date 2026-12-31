#!/usr/bin/env node
/**
 * 浏览器内 core 自检：
 *   1. Node 侧先算一份基准（维度数 / 区块数 / 容器数）；
 *   2. 把最小世界灌进 OPFS；
 *   3. 在浏览器里用同一份 core（World.fromStorage + ScanService）跑一遍，对比结果。
 *
 * 用法：node scripts/core-browser-check.mjs [--url http://127.0.0.1:3082]
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : d;
};
const PORT = Number(opt('port', 3095));
const BASE = opt('url', `http://127.0.0.1:${PORT}`);
const SAMPLE = process.env.SAVE_EDITOR_SAMPLE ?? '/mnt/d/Code/log-analysis/save/world';
const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const green = (s) => (COLOR ? `\x1b[32m${s}\x1b[0m` : s);
const red = (s) => (COLOR ? `\x1b[31m${s}\x1b[0m` : s);

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? green('✓') : red('✗')} ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
};

// ---- 1. 准备最小世界 + Node 基准
const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'save-editor-core-'));
const worldDir = path.join(dir, 'world');
await fsp.mkdir(path.join(worldDir, 'region'), { recursive: true });
await fsp.copyFile(path.join(SAMPLE, 'level.dat'), path.join(worldDir, 'level.dat'));
await fsp.copyFile(path.join(SAMPLE, 'region', 'r.-1.0.mca'), path.join(worldDir, 'region', 'r.-1.0.mca'));

let server = null;
if (!opt('url')) {
  server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), SAVE_EDITOR_ROOTS: dir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write(`[srv] ${d}`));
  server.on('exit', (code, sig) => console.error(`[srv] exited code=${code} sig=${sig}`));
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) break;
    } catch {
      /* wait */
    }
    await sleep(500);
  }
}

const opened = await (await fetch(`${BASE}/api/source/open`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ path: worldDir }),
})).json();
const worldId = opened.worldId;
const summary = await (await fetch(`${BASE}/api/world/${worldId}`)).json();
const scanRes = await (await fetch(`${BASE}/api/world/${worldId}/scan`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ dim: 'minecraft:overworld', regions: ['r.-1.0.mca'], sync: true }),
})).json();
const baseline = { dims: summary.dims.length, chunks: scanRes.chunks, containers: scanRes.containers };
console.log(`基准：${baseline.dims} 维度 / ${baseline.chunks} 区块 / ${baseline.containers} 容器（${scanRes.durationMs}ms）`);
const seed = {
  world: [
    { path: 'world/level.dat', b64: (await fsp.readFile(path.join(worldDir, 'level.dat'))).toString('base64') },
    { path: 'world/region/r.-1.0.mca', b64: (await fsp.readFile(path.join(worldDir, 'region', 'r.-1.0.mca'))).toString('base64') },
  ],
};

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
  const browser = await chromium.launch({ headless: true, executablePath: exe ?? undefined, args: ['--no-sandbox', '--disable-gpu'], env });
  const page = await browser.newPage();
  await page.goto(`${BASE}/editor/local-world.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__localReady === true, null, { timeout: 60000 });
  await page.evaluate((files) => window.__runLocalWorld(files), seed.world);
  await page.waitForFunction(() => !!window.__localResult, null, { timeout: 180000 });
  const result = await page.evaluate(() => window.__localResult);
  for (const c of result.checks ?? []) check(c.name, c.ok, c.detail);
  if (result.error) check('浏览器 core 执行', false, result.error);

  const summary = await page.evaluate(() => window.__localWorld);
  if (summary) {
    check('浏览器结果与 Node 一致', summary.chunks === baseline.chunks && summary.containers === baseline.containers,
      `${summary.chunks} 区块 / ${summary.containers} 容器（Node ${baseline.chunks}/${baseline.containers}）`);
    console.log(`  浏览器内耗时：${summary.ms}ms`);
  }
  await browser.close();
} catch (err) {
  check('运行', false, err.message);
} finally {
  server?.kill('SIGTERM');
  await fsp.rm(dir, { recursive: true, force: true });
}

console.log('');
console.log(failures === 0 ? green('浏览器 core 自检通过') : red(`${failures} 项失败`));
process.exit(failures === 0 ? 0 : 1);
