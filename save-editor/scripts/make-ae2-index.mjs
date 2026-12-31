#!/usr/bin/env node
/**
 * 从材质包 index 目录生成 AE2-Web 用的紧凑索引，供云端静态下发。
 *
 * 输入：<pack>/index/{icons.json,items.json}
 * 输出：<out>/ae2-index.json        —— 图集坐标 + 中英文名
 *       <out>/icons-*.png          —— 图集（原样复制）
 *
 * 用法：
 *   node scripts/make-ae2-index.mjs \
 *     --pack ../data/packs/ftb-skies-2/index \
 *     --out  ../data/www/ae2-assets
 */
import fs from 'node:fs/promises';
import path from 'node:path';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (!k?.startsWith('--')) throw new Error(`无法解析参数：${k}`);
    out[k.slice(2)] = v;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.pack || !args.out) {
  console.error('用法：node scripts/make-ae2-index.mjs --pack <index目录> --out <输出目录>');
  process.exit(1);
}

const packDir = path.resolve(args.pack);
const outDir = path.resolve(args.out);
await fs.mkdir(outDir, { recursive: true });

console.log(`读取 ${path.join(packDir, 'icons.json')}`);
const icons = JSON.parse(await fs.readFile(path.join(packDir, 'icons.json'), 'utf8'));

console.log(`读取 ${path.join(packDir, 'items.json')}`);
const items = JSON.parse(await fs.readFile(path.join(packDir, 'items.json'), 'utf8'));

const names = new Map();
for (const it of items.items ?? []) names.set(it.id, { en: it.name, zh: it.nameZh });

const merged = {};
let withZh = 0;
for (const [id, v] of Object.entries(icons.icons ?? {})) {
  const n = names.get(id);
  merged[id] = [v.x, v.y, v.a ?? 0, n?.en ?? '', n?.zh ?? ''];
  if (n?.zh) withZh++;
}

const index = {
  version: icons.version ?? '',
  atlas: {
    size: icons.size,
    cell: icons.cell,
    tile: icons.tile,
    atlases: icons.atlases,
  },
  items: merged,
};

const indexPath = path.join(outDir, 'ae2-index.json');
await fs.writeFile(indexPath, JSON.stringify(index));
const stat = await fs.stat(indexPath);

let copied = 0;
let bytes = 0;
for (const atlas of icons.atlases ?? []) {
  const from = path.join(packDir, atlas);
  const to = path.join(outDir, atlas);
  await fs.copyFile(from, to);
  const s = await fs.stat(to);
  copied++;
  bytes += s.size;
  console.log(`  复制 ${atlas}  ${(s.size / 1048576).toFixed(1)} MB`);
}

console.log('');
console.log(`物品总数      ${Object.keys(merged).length}`);
console.log(`有中文名      ${withZh} (${((withZh / Object.keys(merged).length) * 100).toFixed(1)}%)`);
console.log(`索引          ${(stat.size / 1048576).toFixed(2)} MB`);
console.log(`图集          ${copied} 张，${(bytes / 1048576).toFixed(1)} MB`);
console.log(`输出目录      ${outDir}`);
console.log('');
console.log('部署：把该目录挂到 nginx 的 /pack/ 下即可，无需 Node。');
