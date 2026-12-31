#!/usr/bin/env tsx
/**
 * 探针：对一个存档跑完整只读链路，输出各阶段耗时与统计。
 *
 * 用法：
 *   tsx scripts/probe.ts <world|zip|mca> [--region r.-1.0.mca] [--dim minecraft:overworld]
 */
import path from 'node:path';

import { World } from '../core/world.ts';
import { openWorld } from '../server/world-open.ts';
import { ScanService, containerStats } from '../core/containers/scan-service.ts';
import { classifyContainer } from '../core/containers/types.ts';

async function main() {
  const args = process.argv.slice(2);
  const target = args.find((a) => !a.startsWith('--'));
  if (!target) {
    console.error('用法: tsx scripts/probe.ts <world|zip|mca> [--region r.0.0.mca] [--dim minecraft:overworld]');
    process.exit(2);
  }
  const opt = (name: string, fallback?: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : fallback;
  };

  const t0 = performance.now();
  const world = await openWorld(target);
  const tOpen = performance.now() - t0;
  console.log(`\n== ${world.meta.label} ==`);
  console.log(`来源        ${world.meta.sourcePath} (${world.meta.storageKind})`);
  console.log(`版本        ${world.meta.versionName} / DataVersion ${world.meta.dataVersion}`);
  console.log(`打开耗时    ${tOpen.toFixed(0)} ms`);
  console.log(`维度        ${world.dims.length} 个`);

  const dimId = opt('dim', world.dims[0].id)!;
  const dim = world.dim(dimId);
  if (!dim) {
    console.error(`维度不存在：${dimId}`);
    process.exit(1);
  }

  const t1 = performance.now();
  const regions = await world.listRegions(dimId);
  console.log(`\n维度 ${dimId}：${regions.length} 个 region，${(dim.sizeBytes / 1024 / 1024).toFixed(1)} MiB（列表 ${(performance.now() - t1).toFixed(0)} ms）`);

  const regionName = opt('region', regions[0]?.name);
  if (!regionName) {
    console.log('该维度没有 region');
    return;
  }

  const scan = new ScanService(world);
  const t2 = performance.now();
  const result = await scan.scanRegion(dimId, regionName);
  const tScan = performance.now() - t2;
  const stats = containerStats(result.containers);
  console.log(`\n== 扫描 ${regionName} ==`);
  console.log(`耗时        ${tScan.toFixed(0)} ms（${result.chunks.length} 个 chunk，${(result.sizeBytes / 1024).toFixed(0)} KiB）`);
  console.log(`容器        ${stats.total} 个，物品 ${stats.items} 组，未知类型 ${stats.unknown}`);
  console.log(`错误 chunk  ${result.chunks.filter((c) => c.error).length}`);

  const types = new Map<string, number>();
  for (const c of result.containers) types.set(c.label, (types.get(c.label) ?? 0) + 1);
  for (const [label, n] of [...types].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    console.log(`  ${String(n).padStart(4)}  ${label}`);
  }

  console.log('\n前 8 个容器：');
  for (const c of result.containers.slice(0, 8)) {
    const detail = await scan.detail(c.key);
    const names = detail.items.slice(0, 3).map((i) => `${i.id}×${i.count}`).join(', ');
    console.log(
      `  ${c.label.padEnd(12)} ${String(c.pos.join(',')).padEnd(16)} ${String(c.slots).padStart(2)} 格  ${c.itemCount} 件  ${names}`,
    );
  }

  // 单容器深度检查：SNBT round-trip
  if (result.containers[0]) {
    const detail = await scan.detail(result.containers[0].key);
    console.log(`\nSNBT 片段（${detail.record.label}）：\n${detail.snbt.split('\n').slice(0, 12).join('\n')}`);
    const ct = classifyContainer(detail.record.id, detail.record.kind, detail.record.slots - 1);
    console.log(`\n类型归一化：${detail.record.id} → ${ct.label} / ${ct.slots} 格 / known=${ct.known}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
