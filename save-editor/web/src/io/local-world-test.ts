/**
 * 浏览器内 core 自检：
 *   OPFS 里放一个最小世界（level.dat + 一个 region）→ VfsWorldStorage → World.fromStorage
 *   → 维度发现 → 扫描 region → 容器列表。
 *
 * 这证明 core 不需要 Node：同一份 World/ScanService 代码在浏览器里直接跑。
 */
import { World } from '../../../core/world.ts';
import { ScanService } from '../../../core/containers/scan-service.ts';
import { FileSystemAccessVFS } from './fs-access.ts';
import { VfsWorldStorage } from './vfs-storage.ts';

interface SeedFile {
  path: string;
  b64: string;
}

function decode(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function seed(files: SeedFile[]): Promise<void> {
  const root = await FileSystemAccessVFS.opfs('OPFS');
  for (const f of files) {
    await root.write(f.path, decode(f.b64), { backup: false });
  }
}

async function run(files: SeedFile[]) {
  const checks: { name: string; ok: boolean; detail?: string }[] = [];
  const check = (name: string, ok: boolean, detail = '') => checks.push({ name, ok, detail });
  const started = performance.now();

  await seed(files);
  const vfs = await FileSystemAccessVFS.opfs('OPFS');
  const storage = new VfsWorldStorage(vfs);

  const world = await World.fromStorage(storage, { label: '浏览器世界' });
  check('World.fromStorage', world.dims.length >= 1, `${world.dims.length} 个维度`);
  check('level.dat 解析', world.meta.dataVersion > 0, `DataVersion ${world.meta.dataVersion} / ${world.meta.versionName}`);

  const overworld = world.dims.find((d) => d.id === 'minecraft:overworld')!;
  const regionList = await world.listRegions('minecraft:overworld');
  check('维度 region 列表', regionList.length >= 1, `${regionList.length} 个 region`);

  const scan = new ScanService(world);
  const region = regionList.find((r) => r.name === 'r.-1.0.mca');
  check('找到测试 region', !!region, region?.name ?? 'missing');
  if (region) {
    const result = await scan.scanRegion('minecraft:overworld', region.name);
    check('扫描 region', result.containers.length > 0, `${result.chunks.length} 区块 / ${result.containers.length} 容器`);
    check('容器类型解析', result.containers.every((c) => !!c.type), result.containers.slice(0, 3).map((c) => c.type).join(', '));
    (window as unknown as Record<string, unknown>).__localWorld = {
      dataVersion: world.meta.dataVersion,
      dims: world.dims.length,
      regions: regionList.length,
      chunks: result.chunks.length,
      containers: result.containers.length,
      ms: Math.round(performance.now() - started),
    };
  }

  const ok = checks.every((c) => c.ok);
  (window as unknown as Record<string, unknown>).__localResult = { ok, checks };
  document.getElementById('out')!.innerHTML =
    `${ok ? '<span class="ok">ALL PASS</span>' : '<span class="bad">FAIL</span>'}（${Math.round(performance.now() - started)}ms）\n\n` +
    checks.map((c) => `${c.ok ? '<span class="ok">✓</span>' : '<span class="bad">✗</span>'} ${c.name}${c.detail ? `  (${c.detail})` : ''}`).join('\n');
}

// 等待测试脚本注入 seed（真实页面也可以让用户手动选目录）
(window as unknown as Record<string, unknown>).__runLocalWorld = (files: SeedFile[]) =>
  run(files).catch((err) => {
    (window as unknown as Record<string, unknown>).__localResult = { ok: false, error: String(err) };
    document.getElementById('out')!.textContent = `ERROR ${err?.stack ?? err}`;
  });
(window as unknown as Record<string, unknown>).__localReady = true;
