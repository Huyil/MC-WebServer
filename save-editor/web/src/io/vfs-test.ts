/**
 * VFS 自检：在 OPFS 上跑与真实目录相同的 FileSystemDirectoryHandle 接口，
 * 验证「列出 / 读 / 写 / .bak / 原子替换 / 防穿越 / 删除」。
 */
import { FileSystemAccessVFS, assertSafeRel, VfsError } from './fs-access';

interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

const checks: Check[] = [];
const check = (name: string, ok: boolean, detail = '') => checks.push({ name, ok, detail });

async function run() {
  const vfs = await FileSystemAccessVFS.opfs('OPFS');
  // 清一个干净的测试根
  await vfs.remove('t/level.dat').catch(() => undefined);
  await vfs.write('t/region/r.0.0.mca', new Uint8Array([1, 2, 3, 4]), { backup: false });

  const entries = await vfs.list('t/region', { sizes: true });
  check('list 目录', entries.length === 1 && entries[0].name === 'r.0.0.mca', JSON.stringify(entries));

  const read = await vfs.read('t/region/r.0.0.mca');
  check('read 字节', read.length === 4 && read[2] === 3, [...read].join(','));

  check('exists 正例', await vfs.exists('t/region/r.0.0.mca'));
  check('exists 目录', await vfs.exists('t/region'), '目录也要能判断存在');
  check('exists 反例', !(await vfs.exists('t/region/none.mca')));

  // 第二次写入 → 应生成 .bak 且内容是旧数据
  const res = await vfs.write('t/region/r.0.0.mca', new Uint8Array([9, 9, 9]));
  check('写回生成 .bak', res.backupCreated && (await vfs.exists('t/region/r.0.0.mca.bak')));
  const bak = await vfs.read('t/region/r.0.0.mca.bak');
  check('.bak 是旧内容', [...bak].join(',') === '1,2,3,4', [...bak].join(','));
  const now = await vfs.read('t/region/r.0.0.mca');
  check('新内容已替换', [...now].join(',') === '9,9,9', [...now].join(','));

  // 再写一次：.bak 不应被覆盖（只保留第一份）
  await vfs.write('t/region/r.0.0.mca', new Uint8Array([7]));
  const bak2 = await vfs.read('t/region/r.0.0.mca.bak');
  check('.bak 只保留第一份', [...bak2].join(',') === '1,2,3,4', [...bak2].join(','));

  // 目录里不应残留 .tmp
  const all = await vfs.list('t/region');
  check('没有残留 .tmp', all.filter((e) => e.name.includes('.tmp-')).length === 0, all.map((e) => e.name).join(','));

  // 嵌套创建
  await vfs.write('t/dimensions/ns/x/region/r.-1.0.mca', new Uint8Array([5, 6]), { backup: false });
  const nested = await vfs.read('t/dimensions/ns/x/region/r.-1.0.mca');
  check('嵌套路径写入/读取', nested.length === 2 && nested[1] === 6);

  // stat
  const st = await vfs.stat('t/dimensions/ns/x/region/r.-1.0.mca');
  check('stat 大小', st?.size === 2, JSON.stringify(st));

  // 防穿越
  let blocked = false;
  try {
    assertSafeRel('../etc/passwd');
  } catch (e) {
    blocked = e instanceof VfsError;
  }
  check('拒绝 .. 路径', blocked);

  // 删除
  await vfs.remove('t/dimensions/ns/x/region/r.-1.0.mca');
  check('remove', !(await vfs.exists('t/dimensions/ns/x/region/r.-1.0.mca')));

  const ok = checks.every((c) => c.ok);
  (window as unknown as Record<string, unknown>).__vfsResult = { ok, checks };
  const out = document.getElementById('out')!;
  out.innerHTML =
    `${ok ? '<span class="ok">ALL PASS</span>' : '<span class="bad">FAIL</span>'}\n\n` +
    checks.map((c) => `${c.ok ? '<span class="ok">✓</span>' : '<span class="bad">✗</span>'} ${c.name}${c.detail ? `  (${c.detail})` : ''}`).join('\n');
}

run().catch((err) => {
  (window as unknown as Record<string, unknown>).__vfsResult = { ok: false, checks, error: String(err) };
  document.getElementById('out')!.textContent = `ERROR ${err?.stack ?? err}`;
});
