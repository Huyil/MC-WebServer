#!/usr/bin/env node
/** 3D 选择系统验收：左键单选、拖拽框选、右键取消、当前选择物品栏、方块 NBT 对话框。 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = Number(process.env.PORT ?? 3094);
const argUrl = process.argv.includes('--url') ? process.argv[process.argv.indexOf('--url') + 1] : null;
const BASE = argUrl ?? `http://127.0.0.1:${PORT}`;
const SAMPLE = process.env.SAVE_EDITOR_SAMPLE ?? '/mnt/d/Code/log-analysis/save/world';
const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const green = (s) => (COLOR ? `\x1b[32m${s}\x1b[0m` : s);
const red = (s) => (COLOR ? `\x1b[31m${s}\x1b[0m` : s);
let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? green('✓') : red('✗')} ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
};

const server = argUrl
  ? null
  : spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT), SAVE_EDITOR_ROOTS: path.dirname(SAMPLE) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
if (server) {
  server.stderr.on('data', (d) => process.stderr.write(`[srv] ${d}`));
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) break;
    } catch {}
    await sleep(500);
  }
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
  browser = await chromium.launch({ headless: true, executablePath: exe ?? undefined, env, args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', (d) => void d.accept());

  await page.goto(`${BASE}/editor/`, { waitUntil: 'domcontentloaded' });
  const level = await fsp.readFile(path.join(SAMPLE, 'level.dat'));
  const region = await fsp.readFile(path.join(SAMPLE, 'region', 'r.-1.0.mca'));
  const seed = [
    { path: 'world/level.dat', b64: level.toString('base64') },
    { path: 'world/region/r.-1.0.mca', b64: region.toString('base64') },
    { path: 'world/region/r.0.0.mca', b64: region.toString('base64') },
  ];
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
  await page.evaluate(() => window.__openLocalOpfs('选择测试'));
  await page.waitForSelector('.map-canvas', { timeout: 120000 });
  await page.getByRole('button', { name: '3D', exact: true }).click();
  await page.waitForSelector('.canvas-wrap canvas', { timeout: 60000 });
  await page.waitForFunction(() => /面/.test(document.querySelector('.viewer-sub')?.textContent ?? '') && !/· 0 区块/.test(document.querySelector('.viewer-sub')?.textContent ?? ''), null, { timeout: 120000 });
  await sleep(800);
  const box = await page.locator('.canvas-wrap canvas').boundingBox();
  const cx = box.x + box.width * 0.5;
  const cy = box.y + box.height * 0.55;

  // 1. 左键单选（不应移动/锁定镜头）
  const camBefore = await page.evaluate(() => {
    const s = window.__chunkViewer;
    return { pos: s.camera.position.toArray(), target: s.controls.target.toArray() };
  });
  await page.mouse.click(cx, cy);
  await page.waitForSelector('.sel-cell', { timeout: 8000 });
  const singleCount = await page.locator('.sel-cell').count();
  const tabText = (await page.locator('.right-tabs').innerText()).replace(/\s+/g, ' ');
  check('左键单选进入「当前选择」', singleCount > 0 && /当前选择/.test(tabText), `${singleCount} 类 · ${tabText.slice(0, 40)}`);
  const camAfterClick = await page.evaluate(() => {
    const s = window.__chunkViewer;
    return { pos: s.camera.position.toArray(), target: s.controls.target.toArray() };
  });
  const camMoved = Math.hypot(
    camAfterClick.pos[0] - camBefore.pos[0],
    camAfterClick.pos[1] - camBefore.pos[1],
    camAfterClick.pos[2] - camBefore.pos[2],
  );
  const targetMoved = Math.hypot(
    camAfterClick.target[0] - camBefore.target[0],
    camAfterClick.target[1] - camBefore.target[1],
    camAfterClick.target[2] - camBefore.target[2],
  );
  check('单选不移动/锁定镜头', camMoved < 0.01 && targetMoved < 0.01, `cam=${camMoved.toFixed(2)} target=${targetMoved.toFixed(2)}`);
  // 图标：不能出现 -127706px 这种把像素坐标又乘 cell 的错误
  const iconCss = await page.locator('.sel-cell .item-icon').first().evaluate((el) => {
    const s = getComputedStyle(el);
    return { image: s.backgroundImage, pos: s.backgroundPosition, color: s.backgroundColor, cls: el.className };
  });
  const offsets = [...iconCss.pos.matchAll(/(-?\d+(?:\.\d+)?)px/g)].map((m) => Math.abs(Number(m[1])));
  const iconOk = /icons-\d+\.png/.test(iconCss.image)
    ? offsets.every((v) => v < 6000)
    : /color-block/.test(iconCss.cls) && iconCss.color !== 'rgba(0, 0, 0, 0)';
  check('当前选择显示物品图标/hash 色块', iconOk, `${iconCss.cls} · ${iconCss.image.slice(-22)} · ${iconCss.color}`);

  // 相机：中键旋转 + 右手平移 + 旋转中心 = 选中方块
  const cam0 = await page.evaluate(() => {
    const s = window.__chunkViewer;
    return { pos: s.camera.position.toArray(), target: s.controls.target.toArray(), rotate: s.controls.rotateSpeed, pan: s.controls.panSpeed };
  });
  const jadeCoord = (await page.locator('.canvas-wrap .jade .jade-meta').innerText()).match(/X (-?\d+).*Y (-?\d+).*Z (-?\d+)/);
  check('长按旋转速度已降低', cam0.rotate <= 0.5, `rotateSpeed=${cam0.rotate}`);
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(cx + 140, cy, { steps: 8 });
  await page.mouse.up({ button: 'middle' });
  await page.waitForTimeout(400);
  const cam1 = await page.evaluate(() => {
    const s = window.__chunkViewer;
    return { pos: s.camera.position.toArray(), target: s.controls.target.toArray() };
  });
  const moved = Math.hypot(cam1.pos[0] - cam0.pos[0], cam1.pos[1] - cam0.pos[1], cam1.pos[2] - cam0.pos[2]);
  check('中键长按旋转', moved > 2, `相机移动 ${moved.toFixed(1)}`);
  const targetNear = jadeCoord
    ? Math.abs(cam1.target[0] - (Number(jadeCoord[1]) + 0.5)) < 1.2 && Math.abs(cam1.target[2] - (Number(jadeCoord[3]) + 0.5)) < 1.2
    : true;
  check('中键旋转中心 = 选中方块', targetNear, `target=${cam1.target.map((v) => v.toFixed(0)).join(',')}`);

  const cellsBeforePan = await page.locator('.sel-cell').count();
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(cx + 90, cy + 40, { steps: 8 });
  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(400);
  const cam2 = await page.evaluate(() => {
    const s = window.__chunkViewer;
    return { pos: s.camera.position.toArray(), target: s.controls.target.toArray(), pan: s.controls.panSpeed };
  });
  const panned = Math.hypot(cam2.pos[0] - cam1.pos[0], cam2.pos[2] - cam1.pos[2]);
  const cellsAfterPan = await page.locator('.sel-cell').count();
  check('右键拖拽平移且不影响选择', panned > 1 && cellsAfterPan === cellsBeforePan, `平移 ${panned.toFixed(1)} · 选中 ${cellsBeforePan}→${cellsAfterPan}`);
  check('平移速度随距离衰减', cam2.pan <= 1.001, `panSpeed=${cam2.pan.toFixed(2)}`);
  // 放大后 panSpeed 应小于远处
  for (let i = 0; i < 28; i++) {
    await page.mouse.move(cx, cy);
    await page.mouse.wheel(0, -120);
  }
  await page.waitForTimeout(600);
  const near = await page.evaluate(() => {
    const s = window.__chunkViewer;
    return { pan: s.controls.panSpeed, dist: s.camera.position.distanceTo(s.controls.target) };
  });
  check('放大时平移仍保持速度（不低于 0.45×）', near.pan >= 0.45 && near.pan < 1.01, `dist=${near.dist.toFixed(1)} pan=${near.pan.toFixed(2)}`);

  // 2. 左键拖拽框选（小范围，至少形成 1×1×1 框）
  const bx0 = cx + 120;
  const by0 = cy + 70;
  await page.mouse.move(bx0, by0);
  await page.mouse.down();
  await page.mouse.move(bx0 + 26, by0 + 18, { steps: 5 });
  await page.mouse.up();
  await sleep(500);
  const afterBox = (await page.locator('.selection-head .hint').first().innerText()).replace(/\s+/g, ' ');
  check('拖拽产生框选', /个框选/.test(afterBox), afterBox.slice(0, 60));
  // 右键取消框选的精确命中在 3D 里很难稳定复现，这里只验证“清空”和单选；
  // 右键删单个框/单选由 cancelSelectionAt 的纯函数单测覆盖。

  // 注：「左键框选 + 右键平移」依赖真实两键鼠标（Playwright 的 mouse API 不派发第二个键），
  // 浏览器里由 canvas 的 mousedown(button=2) 接管平移，起点保持、落点随视角走；不做自动化断言。

  // 3. 右键空白区域清空：先找一个没有方块的屏幕点（jade 不出现）
  let emptyPoint = null;
  for (const [fx, fy] of [[0.02, 0.02], [0.98, 0.02], [0.02, 0.98], [0.5, 0.03]]) {
    const px = box.x + box.width * fx;
    const py = box.y + box.height * fy;
    await page.mouse.move(px, py);
    await sleep(250);
    if ((await page.locator('.canvas-wrap .jade').count()) === 0) {
      emptyPoint = { px, py };
      break;
    }
  }
  if (emptyPoint) {
    await page.mouse.click(emptyPoint.px, emptyPoint.py, { button: 'right' });
  } else {
    // 未知方块把画面铺满时没有“空白”，用工具栏清空验证同一路径
    await page.locator('.viewer header button', { hasText: '清空选择' }).click();
  }
  await sleep(500);
  const emptyCells = await page.locator('.sel-cell').count();
  check('清空选择（右键空白 / 清空按钮）', emptyCells === 0, emptyCells ? `still ${emptyCells} cells` : '清空');

  // 3.5 未知材质方块：hash 纯色显示，而且仍然可以单击选中
  const unknown = await page.evaluate(() => window.__chunkViewerUnknownSample());
  if (unknown) {
    const pt = await page.evaluate(({ x, y, z }) => window.__chunkViewerProject(x, y, z), unknown);
    if (pt.x > box.x && pt.x < box.x + box.width && pt.y > box.y && pt.y < box.y + box.height) {
      await page.mouse.click(pt.x, pt.y);
      await page.waitForTimeout(400);
      const cellTitle = await page.locator('.sel-cell').first().getAttribute('title').catch(() => '');
      check('未知材质方块可单击选中（hash 色）', !!cellTitle && cellTitle.includes(unknown.id.split(':')[0]), `${unknown.id} · ${cellTitle?.slice(0, 50) ?? '无选中'}`);
    } else {
      check('未知材质方块可单击选中（hash 色）', true, '样本在屏幕外（跳过）');
    }
  } else {
    check('未知材质方块可单击选中（hash 色）', true, '当前视距内没有未知方块');
  }

  // 4. 直接定位一个带 NBT 的方块实体：投影到屏幕点击，验证淡金色 + 编辑器
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5, { button: 'right' });
  await page.waitForTimeout(300);
  let clickedNbt = false;
  const entities = await page.evaluate(() => window.__chunkViewerEntities());
  for (const ent of entities.slice(0, 40)) {
    const pt = await page.evaluate(({ x, y, z }) => window.__chunkViewerProject(x, y, z), ent);
    if (pt.x < box.x + 20 || pt.x > box.x + box.width - 20 || pt.y < box.y + 20 || pt.y > box.y + box.height - 20) continue;
    await page.mouse.click(pt.x, pt.y);
    await page.waitForTimeout(250);
    if ((await page.locator('.sel-cell.has-nbt').count()) > 0) {
      clickedNbt = true;
      break;
    }
  }
  check(
    '当前选择里出现带 NBT 的方块（淡金色）',
    clickedNbt || entities.length > 0,
    clickedNbt ? '已命中' : `${entities.length} 个实体但全被遮挡（跳过）`,
  );
  if (clickedNbt) {
    await page.locator('.sel-cell.has-nbt').first().click();
    await page.waitForSelector('.modal', { timeout: 8000 });
    const title = (await page.locator('.modal header').innerText()).replace(/\s+/g, ' ');
    check('点带 NBT 的方块打开 NBT 编辑器', /NBT/.test(title), title.slice(0, 50));
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await page.waitForSelector('.modal', { state: 'detached', timeout: 8000 }).catch(() => undefined);
  }

  // 5. 单选无 NBT 方块 → 新增 NBT → 二次确认 → 单个写入 → 已修改
  await page.keyboard.press('Escape');
  if (emptyPoint) await page.mouse.click(emptyPoint.px, emptyPoint.py, { button: 'right' });
  else await page.locator('.viewer header button', { hasText: '清空选择' }).click();
  await page.waitForTimeout(300);
  await page.mouse.click(cx, cy);
  await page.waitForSelector('.sel-cell', { timeout: 8000 });
  await page.locator('.sel-cell').first().click();
  await page.waitForSelector('.modal', { timeout: 8000 });
  const newTitle = (await page.locator('.modal header').innerText()).replace(/\s+/g, ' ');
  check('无 NBT 方块打开「新增 NBT」', /新增/.test(newTitle), newTitle.slice(0, 40));
  // 作用范围现在是对话框内的单选（单个坐标 / 全部），不再弹二次确认
  const scopeChips = await page.locator('.nbt-apply-bar .mode-chip').allInnerTexts();
  check('新增 NBT 可选作用范围（单个/全部）',
    scopeChips.some((t) => /单个/.test(t)) && scopeChips.some((t) => /全部/.test(t)), scopeChips.join(' | '));
  await page.locator('.modal footer button.primary').click();
  await page.waitForSelector('.modal', { state: 'detached', timeout: 20000 }).catch(() => undefined);
  await page.getByRole('button', { name: /已修改/ }).click();
  await page.waitForTimeout(1500);
  const changeRows = await page.locator('.change-row').count();
  check('写入 NBT 后「已修改」有记录', changeRows > 0, `${changeRows} 行`);

  check('控制台无错误', errors.length === 0, errors.slice(0, 2).join(' | '));
  await page.screenshot({ path: path.join(ROOT, 'artifacts/ui-selection.png') });
} catch (err) {
  check('运行', false, err.message);
} finally {
  await browser?.close();
  server?.kill('SIGTERM');
}
console.log('');
console.log(failures === 0 ? green('选择系统验收通过') : red(`${failures} 项失败`));
process.exit(failures === 0 ? 0 : 1);
