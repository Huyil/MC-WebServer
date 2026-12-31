#!/usr/bin/env node
/**
 * 3D 相机兼容性验收：WASD 平移视点，不能破坏原有的旋转 / 缩放 / 俯仰钳制。
 *
 *  1. WASD 前后，相机↔目标距离不变（球坐标没被破坏）；
 *  2. 中键旋转只绕目标转：目标点不漂移、距离不变、相机确实动了；
 *  3. 滚轮缩放只改距离、目标不动；
 *  4. 旋转之后 WASD 仍沿新的视线水平方向；
 *  5. 中键猛拖到底，相机不会翻到目标下方（maxPolarAngle 仍生效）；
 *  6. 关掉开关后按键不再移动。
 *
 * 用法：node scripts/viewer-camera-check.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.resolve(import.meta.dirname, '..');
const SAMPLE = process.env.SAVE_EDITOR_SAMPLE ?? '/mnt/d/Code/log-analysis/save/world';
const PORT = Number(process.env.PORT ?? 3145);
const BASE = `http://127.0.0.1:${PORT}`;
const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const green = (s) => (COLOR ? `\x1b[32m${s}\x1b[0m` : s);
const red = (s) => (COLOR ? `\x1b[31m${s}\x1b[0m` : s);
const dim = (s) => (COLOR ? `\x1b[90m${s}\x1b[0m` : s);

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? green('✓') : red('✗')} ${name}${detail ? dim(`  ${detail}`) : ''}`);
  if (!ok) failures++;
}

const server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), SAVE_EDITOR_ROOTS: path.dirname(SAMPLE) },
  stdio: 'ignore',
});
for (let i = 0; i < 120; i++) {
  try {
    if ((await fetch(`${BASE}/api/health`)).ok) break;
  } catch {
    /* wait */
  }
  await sleep(500);
}

let browser = null;
try {
  const { chromium } = await import('playwright-core');
  const exe = [
    process.env.CHROMIUM_PATH,
    path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'),
    path.join(os.homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
  ].filter(Boolean).find((p) => fs.existsSync(p));
  const env = { ...process.env };
  const libDir = path.join(ROOT, '.cache/chromium-libs/usr/lib/x86_64-linux-gnu');
  if (fs.existsSync(libDir)) env.LD_LIBRARY_PATH = `${libDir}${env.LD_LIBRARY_PATH ? `:${env.LD_LIBRARY_PATH}` : ''}`;
  const fontConf = path.join(ROOT, '.cache/fonts.conf');
  if (fs.existsSync(fontConf)) env.FONTCONFIG_FILE = fontConf;

  browser = await chromium.launch({
    headless: true,
    executablePath: exe ?? undefined,
    args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    env,
  });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });

  await page.goto(`${BASE}/editor/?world=${encodeURIComponent(SAMPLE)}&region=r.-1.0.mca`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.map2-canvas', { timeout: 90000 });
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: '3D', exact: true }).click();
  await page.waitForFunction(() => /区块/.test(document.querySelector('.viewer-sub')?.textContent ?? ''), null, { timeout: 180000 });
  await page.waitForTimeout(1500);

  const snap = () =>
    page.evaluate(() => {
      const s = window.__chunkViewer;
      const c = s.camera.position;
      const t = s.controls.target;
      const rect = document.querySelector('.viewer canvas').getBoundingClientRect();
      return {
        pos: [+c.x.toFixed(2), +c.y.toFixed(2), +c.z.toFixed(2)],
        target: [+t.x.toFixed(2), +t.y.toFixed(2), +t.z.toFixed(2)],
        dist: +Math.hypot(c.x - t.x, c.y - t.y, c.z - t.z).toFixed(2),
        rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
      };
    });
  const horizontal = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
  const wasdBox = () => page.locator('.viewer header label', { hasText: 'WASD' }).locator('input');

  await wasdBox().check();
  await page.mouse.click(900, 620).catch(() => undefined);
  const a = await snap();

  // 1) WASD 平移不改变相机↔目标距离
  await page.keyboard.down('w');
  await page.waitForTimeout(1200);
  await page.keyboard.up('w');
  await page.waitForTimeout(250);
  const b = await snap();
  check(
    'WASD 平移：相机↔目标距离不变（球坐标未被破坏）',
    Math.abs(b.dist - a.dist) < 0.5 && horizontal(b.pos, a.pos) > 1,
    `${a.dist} → ${b.dist} · 位移 ${horizontal(b.pos, a.pos).toFixed(1)} 方块`,
  );

  // 2) 中键旋转：绕目标转，目标不漂移
  const cx = b.rect.x + b.rect.w / 2;
  const cy = b.rect.y + b.rect.h / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(cx + 140, cy, { steps: 10 });
  await page.mouse.up({ button: 'middle' });
  await page.waitForTimeout(400);
  const c = await snap();
  const targetDrift = Math.hypot(c.target[0] - b.target[0], c.target[1] - b.target[1], c.target[2] - b.target[2]);
  check(
    '中键旋转：目标点不动、距离不变，只绕目标转',
    targetDrift < 1 && Math.abs(c.dist - b.dist) < 0.5 && horizontal(c.pos, b.pos) > 2,
    `目标漂移 ${targetDrift.toFixed(2)} · 距离 ${b.dist} → ${c.dist}`,
  );

  // 3) 滚轮缩放：只改距离
  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(500);
  const d = await snap();
  const zoomDrift = Math.hypot(d.target[0] - c.target[0], d.target[1] - c.target[1], d.target[2] - c.target[2]);
  check('滚轮缩放：只改距离、目标不动', d.dist < c.dist - 1 && zoomDrift < 0.5, `${c.dist} → ${d.dist} · 目标漂移 ${zoomDrift.toFixed(2)}`);

  // 4) 旋转后 WASD 沿新的视线方向
  const beforeW = d.pos;
  await page.keyboard.down('w');
  await page.waitForTimeout(1200);
  await page.keyboard.up('w');
  await page.waitForTimeout(250);
  const e = await snap();
  check(
    '旋转之后 WASD 仍沿新的视线水平方向移动',
    horizontal(e.pos, beforeW) > 1 && Math.abs(e.dist - d.dist) < 0.5,
    `${beforeW.join(',')} → ${e.pos.join(',')}`,
  );

  // 5) 俯仰钳制仍然生效
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(cx, cy + 600, { steps: 12 });
  await page.mouse.up({ button: 'middle' });
  await page.waitForTimeout(500);
  const f = await snap();
  check('俯仰钳制：猛拖到底也不会翻到目标下方', f.pos[1] >= f.target[1] - 0.5, `camera.y ${f.pos[1]} · target.y ${f.target[1]}`);

  // 6) 关掉开关后按键不移动
  await wasdBox().uncheck();
  await page.mouse.click(900, 620).catch(() => undefined);
  const g0 = await snap();
  await page.keyboard.down('d');
  await page.waitForTimeout(900);
  await page.keyboard.up('d');
  await page.waitForTimeout(250);
  const g1 = await snap();
  check('关闭开关后 WASD 不再移动', horizontal(g1.pos, g0.pos) < 0.2, `${g0.pos.join(',')} → ${g1.pos.join(',')}`);

  check('控制台无错误', errors.length === 0, errors.slice(0, 2).join(' | '));
  await page.screenshot({ path: path.join(ROOT, 'artifacts/ui-viewer-camera.png') });
} catch (err) {
  check('运行', false, err.message);
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}

console.log('');
console.log(failures === 0 ? green('3D 相机兼容性验收通过') : red(`${failures} 项失败`));
process.exit(failures === 0 ? 0 : 1);
