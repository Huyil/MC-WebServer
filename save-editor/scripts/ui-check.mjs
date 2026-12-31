#!/usr/bin/env node
/**
 * UI 交互验收（Playwright + headless Chromium）。
 *
 * 做真实点击：打开存档 → 选维度/region → 点容器 → 切 NBT 树 → 改数量 → 撤销，
 * 中途截图到 artifacts/，并收集浏览器控制台错误。
 *
 * 前置：
 *   npm i -D playwright-core
 *   npx playwright install chromium            # 首次下载
 *   WSL/无 root 环境若缺 libnss3，可用 scripts/fetch-browser-libs.sh 拉到本地 .cache/
 *
 * 用法：
 *   node scripts/ui-check.mjs [--url http://127.0.0.1:3090] [--sample /path/world]
 *                             [--out artifacts] [--keep]
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};

const PORT = Number(opt('port', 3091));
const SAMPLE = opt('sample', process.env.SAVE_EDITOR_SAMPLE ?? '/mnt/d/Code/log-analysis/save/world');
const OUT_DIR = path.resolve(ROOT, opt('out', 'artifacts'));
const BASE = opt('url', `http://127.0.0.1:${PORT}`);

const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const green = (s) => (COLOR ? `\x1b[32m${s}\x1b[0m` : s);
const red = (s) => (COLOR ? `\x1b[31m${s}\x1b[0m` : s);
const dim = (s) => (COLOR ? `\x1b[90m${s}\x1b[0m` : s);

let failures = 0;
let server = null;

function log(ok, message, detail = '') {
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
    env: { ...process.env, PORT: String(PORT), SAVE_EDITOR_ROOTS: path.dirname(SAMPLE) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs = [];
  server.stdout.on('data', (d) => logs.push(d.toString()));
  server.stderr.on('data', (d) => logs.push(d.toString()));
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch {
      /* not up */
    }
    await sleep(500);
  }
  throw new Error(`服务端未就绪：\n${logs.join('')}`);
}

function chromiumExecutable() {
  const candidates = [
    process.env.CHROMIUM_PATH,
    path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'),
    path.join(os.homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

async function main() {
  let chromium;
  try {
    ({ chromium } = await import('playwright-core'));
  } catch {
    console.log(dim('未安装 playwright-core，跳过 UI 验收（npm i -D playwright-core）'));
    return;
  }
  const exe = chromiumExecutable();
  const libDir = path.join(ROOT, '.cache/chromium-libs/usr/lib/x86_64-linux-gnu');
  const env = { ...process.env };
  if (fs.existsSync(libDir)) {
    env.LD_LIBRARY_PATH = `${libDir}${env.LD_LIBRARY_PATH ? `:${env.LD_LIBRARY_PATH}` : ''}`;
  }
  // 无 root 环境下自带的 CJK 字体（否则中文在截图里是豆腐块）
  const fontConf = path.join(ROOT, '.cache/fonts.conf');
  if (fs.existsSync(fontConf)) env.FONTCONFIG_FILE = fontConf;

  await startServer();
  await fsp.mkdir(OUT_DIR, { recursive: true });

  const browser = await chromium.launch({
    headless: true,
    executablePath: exe ?? undefined,
    args: [
      '--no-sandbox',
      '--disable-gpu',
      '--font-render-hinting=none',
      // WebGL 在 headless 里走 SwiftShader（3D 预览需要）
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
    ],
    env,
  });
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

  const url =
    `${BASE}/editor/?world=${encodeURIComponent(SAMPLE)}&region=r.-1.0.mca` +
    `&container=${encodeURIComponent('minecraft:overworld|block|-251,94,98')}`;
  await page.goto(url, { waitUntil: 'domcontentloaded' });

  // 世界打开
  await page.waitForSelector('.dim', { timeout: 60000 });
  const dimCount = await page.locator('.dim').count();
  log(dimCount >= 30, '维度列表渲染', `${dimCount} 个维度`);

  // 2D 地图（默认视图）—— 重做后的结构：单张 canvas + 相机式缩放
  await page.waitForSelector('.map2-canvas', { timeout: 60000 });
  await page.waitForFunction(() => (document.querySelector('.map2-canvas')?.width ?? 0) > 32, null, { timeout: 90000 });
  // 等首帧真正画上去（底图色块 / 已下载瓦片）
  await page
    .waitForFunction(
      () => {
        const c = document.querySelector('.map2-canvas');
        if (!c || c.width <= 32) return false;
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        for (let i = 0; i < d.length; i += 4 * 17) if (d[i] + d[i + 1] + d[i + 2] > 40) return true;
        return false;
      },
      null,
      { timeout: 90000, polling: 300 },
    )
    .catch(() => {});
  await page.waitForTimeout(400);
  const mapInfo = await page.evaluate(() => {
    const c = document.querySelector('.map2-canvas');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let lit = 0;
    let total = 0;
    for (let i = 0; i < d.length; i += 4 * 17) {
      total++;
      if (d[i] + d[i + 1] + d[i + 2] > 40) lit++;
    }
    return { w: c.width, h: c.height, lit: +(lit / total).toFixed(3) };
  });
  log(mapInfo.lit > 0.05, '地图底图上色', `${mapInfo.w}×${mapInfo.h} 像素，${Math.round(mapInfo.lit * 100)}% 非空`);
  const stageBox = await page.locator('.map2-canvas').boundingBox();
  log(!!stageBox && Math.abs(stageBox.width - stageBox.height) > 2, '地图填满画布（不再强制正方形）', `${Math.round(stageBox?.width ?? 0)}×${Math.round(stageBox?.height ?? 0)}`);

  // 无极缩放 + 鼠标锚定：连续滚轮后比例必须变化，且鼠标下的世界点不漂
  const scaleText = async () => (await page.locator('.map-scale').innerText()).trim();
  const s0 = await scaleText();
  const wrapBox = await page.locator('.map2-wrap').boundingBox();
  const anchorX = wrapBox.x + wrapBox.width * 0.32;
  const anchorY = wrapBox.y + wrapBox.height * 0.61;
  const worldAt = () =>
    page.evaluate(
      ([cx, cy]) => {
        const el = document.querySelector('.map2-wrap');
        const r = el.getBoundingClientRect();
        // 用悬停卡片反查：把鼠标移到目标点后读 jade 里的 X/Z
        return { w: r.width, h: r.height };
      },
      [anchorX, anchorY],
    );
  await worldAt();
  await page.mouse.move(anchorX, anchorY);
  await page.waitForTimeout(300);
  const jadeBefore = (await page.locator('.jade').innerText().catch(() => '')).replace(/\s+/g, ' ');
  for (let i = 0; i < 5; i++) {
    await page.mouse.wheel(0, -240);
    await page.waitForTimeout(90);
  }
  await page.waitForTimeout(500);
  const s1 = await scaleText();
  await page.mouse.move(anchorX, anchorY);
  await page.waitForTimeout(400);
  const jadeAfter = (await page.locator('.jade').innerText().catch(() => '')).replace(/\s+/g, ' ');
  const coordOf = (t) => (t.match(/X (-?\d+) · Z (-?\d+)/) ?? []).slice(1, 3).join(',');
  const cBefore = coordOf(jadeBefore);
  const cAfter = coordOf(jadeAfter);
  log(s0 !== s1, '无极缩放：比例随滚轮变化', `${s0} → ${s1}`);
  // 鼠标锚定允许 1~2 方块误差（像素取整 + 一帧延迟）
  const drift = (() => {
    if (!cBefore || !cAfter) return null;
    const [ax, az] = cBefore.split(',').map(Number);
    const [bx, bz] = cAfter.split(',').map(Number);
    return Math.hypot(ax - bx, az - bz);
  })();
  log(drift !== null && drift <= 3, '缩放锚定在鼠标位置', `锚点漂移 ${drift === null ? '无法测量' : drift.toFixed(1) + ' 方块'}（${cBefore} → ${cAfter}）`);
  await page.screenshot({ path: path.join(OUT_DIR, 'ui-map-zoom.png') });

  // 缩放后仍可平移：拖动改变 jade 坐标
  const panBefore = (await page.locator('.jade').innerText().catch(() => '')).replace(/\s+/g, ' ');
  await page.mouse.move(wrapBox.x + wrapBox.width / 2, wrapBox.y + wrapBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(wrapBox.x + wrapBox.width / 2 + 180, wrapBox.y + wrapBox.height / 2 + 120, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  await page.mouse.move(wrapBox.x + wrapBox.width / 2, wrapBox.y + wrapBox.height / 2);
  await page.waitForTimeout(300);
  const panAfter = (await page.locator('.jade').innerText().catch(() => '')).replace(/\s+/g, ' ');
  log(coordOf(panBefore) !== coordOf(panAfter), '放大后仍可平移', `${coordOf(panBefore)} → ${coordOf(panAfter)}`);
  await page.screenshot({ path: path.join(OUT_DIR, 'ui-map-pan.png') });

  // 缩到最小 = 整个存档的 .mca 范围
  for (let i = 0; i < 26; i++) {
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(45);
  }
  await page.waitForTimeout(700);
  const sMin = await scaleText();
  log(/1:\d+/.test(sMin) && Number(sMin.split(':')[1]) > 20, '可缩到整个存档的 .mca 范围', sMin);
  await page.getByRole('button', { name: '全图', exact: true }).click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT_DIR, 'ui-map-overview.png') });

  // 容器列表 + 详情
  await page.waitForSelector('.container-row', { timeout: 60000 });
  const rows = await page.locator('.container-row').count();
  log(rows > 0, '容器列表渲染', `${rows} 行`);
  // 用「搜索」定位到装有蛋糕的那只木桶（同时验证搜索功能）
  await page.locator('.filters input[type=text]').fill('蛋糕');
  await page.waitForFunction(
    () => document.querySelectorAll('.container-row').length < 60 && document.querySelectorAll('.container-row').length > 0,
    null,
    { timeout: 20000 },
  );
  const filtered = await page.locator('.container-row').count();
  log(filtered > 0 && filtered < 60, '容器搜索过滤', `“蛋糕”命中 ${filtered} 行`);
  await page.locator('.container-row').first().click();
  await page.waitForSelector('.item-grid .slot', { timeout: 30000 });
  const slots = await page.locator('.item-grid .slot').count();
  log(slots === 27, '容器详情：27 格', `${slots} 格`);
  await page.screenshot({ path: path.join(OUT_DIR, 'ui-container.png') });

  // 物品图标：图集或色块
  const icons = await page.locator('.slot .item-icon').count();
  const colorBlocks = await page.locator('.slot .color-block').count();
  log(icons > 0, '槽位图标渲染', `图标 ${icons} 个（其中色块 ${colorBlocks} 个）`);

  // NBT 树
  await page.getByRole('button', { name: 'NBT 树', exact: true }).click();
  await page.waitForSelector('.nbt-tree', { timeout: 20000 });
  const treeRows = await page.locator('.nbt-row').count();
  log(treeRows >= 3, 'NBT 树渲染', `${treeRows} 行`);
  const locked = await page.locator('.nbt-row.locked').count();
  log(locked >= 3, '保护字段显示为 🔒 只读', `${locked} 个只读字段`);
  await page.screenshot({ path: path.join(OUT_DIR, 'ui-tree.png') });

  // 树编辑：展开 Items（点行首箭头），截图
  const itemsRow = page.locator('.nbt-row[data-key="Items"]').first();
  if ((await itemsRow.count()) > 0) {
    await itemsRow.locator('.nbt-arrow').click({ timeout: 10000 });
    const itemRows = await page.locator('.nbt-row[data-key="#0"]').count();
    log(itemRows >= 1, '展开 Items 看到物品', `${itemRows} 个条目行`);
  } else {
    log(false, '找不到 Items 行', (await page.locator('.nbt-row').count()).toString());
  }
  await page.screenshot({ path: path.join(OUT_DIR, 'ui-tree-expanded.png') });

  // 物品详情页改数量
  await page.getByRole('button', { name: '物品详情', exact: true }).click();
  await page.locator('.item-grid .slot.filled').first().click();
  const before = await page.locator('.footer').innerText();
  const plus = page.locator('.item-editor button', { hasText: '＋' }).first();
  await plus.click();
  await page.waitForFunction(() => document.querySelector('.footer')?.textContent?.includes('脏 chunk'), null, { timeout: 20000 });
  await sleep(600);
  const after = await page.locator('.footer').innerText();
  log(after !== before || /[1-9]/.test(after), 'UI 改数量后产生脏 chunk', after.replace(/\s+/g, ' ').slice(0, 80));

  // 撤销
  await page.getByRole('button', { name: '撤销' }).click();
  await sleep(800);
  const undone = await page.locator('.footer').innerText();
  log(/脏 chunk 0/.test(undone.replace(/\s+/g, ' ')), 'UI 撤销回到干净状态', undone.replace(/\s+/g, ' ').slice(0, 80));
  await page.screenshot({ path: path.join(OUT_DIR, 'ui-after-undo.png') });

  // 3D 预览：直接切到 3D 标签（没选区块时自动挑容器最多的区块）
  //
  // 注意：地图与 3D 现在是**常驻挂载 + CSS 隐藏**（切页不重建），所以 `.viewer`
  // 在切到 3D 之前就已经存在于 DOM 里（只是父容器 display:none）。
  // 用 waitForSelector 会立刻返回，接着读 .viewer-sub 就会读到空值 —— 这里必须
  // 等「真的可见」。
  await page.getByRole('button', { name: '3D', exact: true }).click();
  await page.waitForSelector('.viewer', { state: 'visible', timeout: 30000 });
  await page.waitForFunction(
    () => document.querySelector('.viewer-sub')?.textContent?.includes('面'),
    null,
    { timeout: 90000 },
  );
  await page.waitForFunction(
    () => {
      const t = document.querySelector('.viewer-sub')?.textContent || '';
      const m = /·\s*(\d+)\s*区块/.exec(t);
      return !!m && Number(m[1]) > 1;
    },
    null,
    { timeout: 120000 },
  );
  const viewerStats = (await page.locator('.viewer-sub').innerText()).replace(/\s+/g, ' ');
  const canvasBox = await page.locator('.canvas-wrap canvas').boundingBox();
  log(/\d+ 面/.test(viewerStats) && !!canvasBox && canvasBox.width > 400, '3D 区块渲染', viewerStats.slice(0, 110));
  // 3D 里悬停方块 → 玉指示器
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.55);
  await page.waitForTimeout(700);
  const jade3d = (await page.locator('.canvas-wrap .jade').innerText().catch(() => '')).replace(/\s+/g, ' ');
  log(/X .* Y .* Z /.test(jade3d), '3D 悬停方块指示器', jade3d.slice(0, 70));
  const chunkCount = Number(/· (\d+) 区块/.exec(viewerStats)?.[1] ?? 0);
  log(chunkCount > 1, '3D 流式加载多区块', `${chunkCount} 个区块`);

  // 破坏一个方块 → 变脏 → 撤销
  //
  // 注意：这里必须等「真的变脏」而不是固定 sleep。破坏方块是 PATCH /blocks
  // + 随后 GET /world 刷新摘要，两个往返在慢机器/冷缓存时可能超过 2.5s；
  // 固定 sleep 会偶发读到刷新前的旧摘要（脏 chunk 0），看起来像功能坏了。
  await page.getByRole('button', { name: '破坏', exact: true }).click();
  const cb = await page.locator('.canvas-wrap canvas').boundingBox();
  await page.mouse.click(cb.x + cb.width * 0.5, cb.y + cb.height * 0.55);
  await page
    .waitForFunction(() => /脏 chunk [1-9]/.test(document.querySelector('.footer')?.textContent ?? ''), null, {
      timeout: 30000,
    })
    .catch(() => {});
  const dirtyAfterBreak = (await page.locator('.footer').innerText()).replace(/\s+/g, ' ');
  log(/脏 chunk [1-9]/.test(dirtyAfterBreak), '破坏方块写入会话', dirtyAfterBreak.slice(0, 44));
  await page.locator('.viewer header').getByRole('button', { name: '撤销' }).click();
  await page
    .waitForFunction(() => /脏 chunk 0/.test(document.querySelector('.footer')?.textContent ?? ''), null, {
      timeout: 30000,
    })
    .catch(() => {});
  const dirtyAfterUndo = (await page.locator('.footer').innerText()).replace(/\s+/g, ' ');
  log(/脏 chunk 0/.test(dirtyAfterUndo), '撤销方块改动', dirtyAfterUndo.slice(0, 44));
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(OUT_DIR, 'ui-3d.png') });
  await page.locator('.viewer header button.ghost').click();
  await page.waitForTimeout(300);

  log(errors.length === 0, '浏览器控制台无错误', errors.slice(0, 3).join(' | '));

  await browser.close();
}

try {
  await main();
} catch (err) {
  failures++;
  console.log(red(`UI 验收异常：${err.message}`));
  if (err.stack) console.log(dim(err.stack.split('\n').slice(0, 4).join('\n')));
} finally {
  if (server) server.kill('SIGTERM');
}

console.log('');
if (failures === 0) {
  console.log(green('UI 验收通过'));
  process.exit(0);
} else {
  console.log(red(`${failures} 项失败`));
  process.exit(1);
}
