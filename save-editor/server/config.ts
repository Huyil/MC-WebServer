/**
 * 运行配置：端口、路径白名单、内容包位置、MCSM 配置落盘位置。
 *
 * 安全基线（PLAN §7 / §9）：服务端只允许访问 `SAVE_EDITOR_ROOTS` 内的路径；
 * 写入必须带显式确认头；MCSM apikey 只存在服务端，不回显给前端。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export interface AppConfig {
  rootDir: string;
  dataDir: string;
  port: number;
  host: string;
  /** null = 不限（仅当 SAVE_EDITOR_ALLOW_ANY=1） */
  allowedRoots: string[] | null;
  packDir: string | null;
  mcsmConfigPath: string;
  maxOpenWorlds: number;
  /** 打开即只读？v0.1 默认仍允许编辑，但写入永远需要显式确认 */
  readOnly: boolean;
  /** 云端 bridge 模式：只保留 MCSM 控制面 + 静态资源，禁用本地存档接口 */
  bridgeOnly: boolean;
  /** AE2 Web 上游：MC 游戏端口上的 HTTP 服务（mod 提供） */
  ae2Target: string;
}

export const ROOT_DIR = path.resolve(import.meta.dirname, '..');

export function loadConfig(): AppConfig {
  const dataDir = process.env.SAVE_EDITOR_DATA ?? path.join(ROOT_DIR, 'data');
  const allowAny = process.env.SAVE_EDITOR_ALLOW_ANY === '1';

  const roots: string[] = [];
  const push = (p: string | undefined | null) => {
    if (!p) return;
    const abs = path.resolve(p);
    if (!roots.includes(abs)) roots.push(abs);
  };

  push(dataDir);
  push(path.join(ROOT_DIR, '..', 'data', 'saves'));

  const envRoots = process.env.SAVE_EDITOR_ROOTS;
  if (envRoots) {
    for (const part of envRoots.split(path.delimiter)) push(part.trim());
  }

  return {
    rootDir: ROOT_DIR,
    dataDir,
    port: Number(process.env.PORT ?? 3082),
    host: process.env.HOST ?? '127.0.0.1',
    allowedRoots: allowAny ? null : roots.filter((r) => fs.existsSync(r)).map(realpathSafe),
    packDir: process.env.SAVE_EDITOR_PACK ?? null,
    mcsmConfigPath: process.env.SAVE_EDITOR_MCSM ?? path.join(dataDir, 'mcsm.json'),
    maxOpenWorlds: Number(process.env.SAVE_EDITOR_MAX_WORLDS ?? 8),
    readOnly: process.env.SAVE_EDITOR_READONLY === '1',
    bridgeOnly: process.env.SAVE_EDITOR_BRIDGE === '1',
    ae2Target: process.env.SAVE_EDITOR_AE2_TARGET ?? 'http://192.168.1.40:25566',
  };
}

function realpathSafe(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export class PathNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathNotAllowedError';
  }
}

/** 路径是否在白名单内（解符号链接后再比前缀）。 */
export function isPathAllowed(cfg: AppConfig, target: string): boolean {
  if (cfg.allowedRoots === null) return true;
  let abs: string;
  try {
    abs = fs.realpathSync(target);
  } catch {
    abs = path.resolve(target);
  }
  return cfg.allowedRoots.some((root) => abs === root || abs.startsWith(root + path.sep));
}

export function assertPathAllowed(cfg: AppConfig, target: string): string {
  const abs = path.resolve(target);
  if (cfg.allowedRoots === null) return abs;
  if (!isPathAllowed(cfg, abs)) {
    throw new PathNotAllowedError(
      `路径不在白名单内：${abs}\n允许的根目录：\n${cfg.allowedRoots.map((r) => `  - ${r}`).join('\n')}\n` +
        `（设置 SAVE_EDITOR_ROOTS 或调用 POST /api/config/roots 添加）`,
    );
  }
  return abs;
}

/** 运行时添加白名单目录（用户显式操作）。 */
export async function addAllowedRoot(cfg: AppConfig, target: string): Promise<string[]> {
  const abs = path.resolve(target);
  const st = await fsp.stat(abs).catch(() => null);
  if (!st) throw new PathNotAllowedError(`目录不存在：${abs}`);
  if (!st.isDirectory()) throw new PathNotAllowedError(`不是目录：${abs}`);
  const real = realpathSafe(abs);
  if (cfg.allowedRoots === null) return [];
  if (!cfg.allowedRoots.includes(real)) cfg.allowedRoots.push(real);
  return cfg.allowedRoots;
}

/** 隐藏 MCSM apikey 用的脱敏。 */
export function maskSecret(v: string | undefined | null): string {
  if (!v) return '';
  if (v.length <= 8) return '****';
  return `${v.slice(0, 4)}…${v.slice(-2)}`;
}
