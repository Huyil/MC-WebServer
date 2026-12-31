#!/usr/bin/env node
/**
 * 浏览器虚拟工作目录（FileSystemAccessVFS）自检。
 *
 * 用 OPFS 跑与真实目录完全相同的 FileSystemDirectoryHandle 接口，
 * 验证：列目录 / 读写 / .bak / 原子替换 / 不留 .tmp / 嵌套路径 / 防穿越 / 删除。
 *
 * 用法：node scripts/vfs-check.mjs [--url http://127.0.0.1:3082]
 */
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : d;
};
const PORT = Number(opt('port', 3094));
const BASE = opt('url', `http://127.0.0.1:${PORT}`);
const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const green = (s) => (COLOR ? `\x1b[32m${s}\x1b[0m` : s);
const red = (s) => (COLOR ? `\x1b[31m${s}\x1b[0m` : s);

let server = null;
if (!opt('url')) {
  server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), SAVE_EDITOR_ROOTS: path.join(ROOT, 'data') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) break;
    } catch {
      /* wait */
    }
    await sleep(500);
  }
}

let failures = 0;
try {
  const { chromium } = await import('playwright-core');
  const libDir = path.join(ROOT, '.cache/chromium-libs/usr/lib/x86_64-linux-gnu');
  const env = { ...process.env };
  if (path.sep === '/' && fs.existsSync(libDir)) {
    env.LD_LIBRARY_PATH = `${libDir}${env.LD_LIBRARY_PATH ? `:${env.LD_LIBRARY_PATH}` : ''}`;
  }
  const fontConf = path.join(ROOT, '.cache/fonts.conf');
  if (fs.existsSync(fontConf)) env.FONTCONFIG_FILE = fontConf;
  const exe = [
    path.join(process.env.HOME ?? '', '.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'),
    path.join(process.env.HOME ?? '', '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
  ].find((p) => fs.existsSync(p));
  const browser = await chromium.launch({
    headless: true,
    executablePath: exe ?? undefined,
    args: ['--no-sandbox', '--disable-gpu'],
    env,
  });
  const page = await browser.newPage();
  await page.goto(`${BASE}/editor/vfs-test.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__vfsResult, null, { timeout: 60000 });
  const result = await page.evaluate(() => window.__vfsResult);
  for (const c of result.checks) {
    if (c.ok) console.log(`${green('✓')} ${c.name}${c.detail ? `  (${c.detail})` : ''}`);
    else {
      failures++;
      console.log(`${red('✗')} ${c.name}  ${c.detail ?? ''}`);
    }
  }
  if (result.error) {
    failures++;
    console.log(red(`异常：${result.error}`));
  }
  await browser.close();
} catch (err) {
  failures++;
  console.log(red(`VFS 自检失败：${err.message}`));
} finally {
  server?.kill('SIGTERM');
}

console.log('');
console.log(failures === 0 ? green('VFS 自检通过') : red(`${failures} 项失败`));
process.exit(failures === 0 ? 0 : 1);
