/**
 * HTTP API + 静态文件（PLAN §7）。
 *
 * 约定：
 *  - 只监听 127.0.0.1（默认），本机工具，不做账号体系；
 *  - 写操作必须带 `X-Confirm-Write: 1`，并且要先看 dry-run；
 *  - 二进制响应（.mca / zip）直接流式返回，不 base64。
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { URL } from 'node:url';

import { addAllowedRoot, assertPathAllowed, loadConfig, maskSecret, PathNotAllowedError, type AppConfig } from './config.ts';
import { Catalog, resolvePackDir } from './catalog.ts';
import { World } from '../core/world.ts';
import { openWorld, openSingleRegion } from './world-open.ts';
import { ScanService, containerStats } from '../core/containers/scan-service.ts';
import { EditSession, SessionError } from '../core/session.ts';
import { chunkIndex } from '../core/anvil/region.ts';
import { customNameOf, itemDataSummary } from '../core/containers/items.ts';
import { parseSnbt, toSnbt } from '../core/nbt/snbt.ts';
import { jToTag, tagToJ, JTagError } from '../core/nbt/json.ts';
import { McsmClient, clientFromJson, explainMcsmError, loadMcsmConfigFile, saveMcsmConfigFile, McsmError, type McsmConfig } from './mcsm/client.ts';
import { ZipFileWriter, ZipReader } from '../core/anvil/zip.ts';
import { renderChunkArea } from '../core/render.ts';
import { RenderService } from './render-service.ts';
import { buildRegionMap, buildRegionTileMap } from '../core/map.ts';
import { buildColumnStack, buildColumnGrid, buildWorldMap, SectionTooLargeError } from '../core/columnstack.ts';
import { buildTile, tileManifest } from '../core/tile.ts';
import { entityManifest, readEntityRegion } from '../core/entities/manifest.ts';
import { listPlayers, readPlayer, writePlayer, PlayerError } from '../core/players/service.ts';
import { listOnlinePlayers } from './mcsm/online.ts';
import { scanRegionStats } from '../core/region-stats.ts';
import { readDropsFromRegion, summarizeDrops } from '../core/entities/drops.ts';
import { readTeamChunks } from '../core/ftbchunks.ts';
import { forceLoadedSet, scanDrops, type DropScanProgress, type DropScanResult } from '../core/entities/drops-scan.ts';
import { listDirectory, suggestRoots } from './fs-browse.ts';

const cfg: AppConfig = loadConfig();
// 纯静态部署 / 只做 MCSM 的 bridge：不读 items.json / icons.json（省内存）
const noPack = process.env.SAVE_EDITOR_NO_PACK === '1' || (cfg.bridgeOnly && process.env.SAVE_EDITOR_NO_PACK !== '0');
const catalog = noPack ? Catalog.disabled() : await Catalog.load({ packDir: cfg.packDir });
const renderService = new RenderService(noPack ? null : catalog.info.packDir);

interface WorldHandle {
  world: World;
  scan: ScanService;
  session: EditSession;
  openedAt: number;
  lastAccess: number;
}

const worlds = new Map<string, WorldHandle>();
let packDirLazy: Promise<string | null> | null = null;
const mcsmConnections = new Map<string, McsmClient>();
/** region 清单缓存（面板对普通用户限速，6000 个文件要翻 60+ 页，别每次重翻） */
const regionCache = new Map<string, { regions: { name: string; size: number }[]; totalBytes: number; at: number }>();
const REGION_CACHE_TTL = 5 * 60 * 1000;

// ---------------------------------------------------------------- 工具

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function json(res: http.ServerResponse, status: number, data: unknown, opts: { gzip?: boolean } = {}) {
  const body = Buffer.from(JSON.stringify(data));
  const accept = (res.req?.headers['accept-encoding'] ?? '') as string;
  if (opts.gzip !== false && body.length > 1024 && accept.includes('gzip')) {
    const gz = zlib.gzipSync(body, { level: 5 });
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': gz.length,
      'content-encoding': 'gzip',
      'cache-control': 'no-store',
      vary: 'accept-encoding',
    });
    res.end(gz);
    return;
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' });
  res.end(body);
}

function binary(res: http.ServerResponse, status: number, buf: Uint8Array, filename: string, contentType = 'application/octet-stream') {
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': buf.byteLength,
    'content-disposition': `attachment; filename="${encodeURIComponent(filename)}"`,
    'cache-control': 'no-store',
  });
  res.end(buf);
}

async function readJsonBody(req: http.IncomingMessage, limit = 8 * 1024 * 1024): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, '请求体过大');
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON');
  }
}

function requireWrite(req: http.IncomingMessage) {
  // 只读模式对所有写路径生效（含 MCSM 上传 / 备份 / 删除），不只是本地存档
  if (cfg.readOnly) throw new HttpError(403, '服务端处于只读模式（SAVE_EDITOR_READONLY=1）');
  if (req.headers['x-confirm-write'] !== '1') {
    throw new HttpError(428, '写操作需要确认：请带 `X-Confirm-Write: 1`（UI 会在二次确认后自动加）');
  }
}

function getWorld(id: string): WorldHandle {
  const h = worlds.get(id);
  if (!h) throw new HttpError(404, `世界未打开：${id}`);
  h.lastAccess = Date.now();
  return h;
}

function ensureCapacity() {
  if (worlds.size < cfg.maxOpenWorlds) return;
  // LRU 关闭最久未用的世界
  let oldest: [string, WorldHandle] | null = null;
  for (const entry of worlds) {
    if (!oldest || entry[1].lastAccess < oldest[1].lastAccess) oldest = entry;
  }
  if (oldest) worlds.delete(oldest[0]);
}

async function openWorldHandle(target: string): Promise<WorldHandle> {
  const world = await openWorld(target);
  const scan = new ScanService(world);
  const session = new EditSession(world, scan);
  const handle: WorldHandle = { world, scan, session, openedAt: Date.now(), lastAccess: Date.now() };
  worlds.set(world.meta.id, handle);
  ensureCapacity();
  return handle;
}

// ---------------------------------------------------------------- 扫描任务

interface ScanJob {
  id: string;
  worldId: string;
  dim: string;
  state: 'running' | 'done' | 'cancelled' | 'error';
  total: number;
  scanned: number;
  failed: number;
  containers: number;
  startedAt: number;
  finishedAt: number | null;
  errors: string[];
  cancelled: boolean;
}

const jobs = new Map<string, ScanJob>();
let jobSeq = 0;

function startScanJob(handle: WorldHandle, dim: string, regions?: string[]): ScanJob {
  const job: ScanJob = {
    id: `j${++jobSeq}-${Date.now().toString(36)}`,
    worldId: handle.world.meta.id,
    dim,
    state: 'running',
    total: 0,
    scanned: 0,
    failed: 0,
    containers: 0,
    startedAt: Date.now(),
    finishedAt: null,
    errors: [],
    cancelled: false,
  };
  jobs.set(job.id, job);

  void (async () => {
    try {
      const all = await handle.world.listRegions(dim);
      const target = regions?.length ? all.filter((r) => regions.includes(r.name)) : all;
      job.total = target.length;
      // 顺序扫描：机械盘上并发读反而更慢，而且这里要能随时取消
      for (const region of target) {
        if (job.cancelled) break;
        try {
          const result = await handle.scan.scanRegion(dim, region.name);
          job.containers += result.containers.length;
          if (result.error) {
            job.failed++;
            if (job.errors.length < 20) job.errors.push(`${region.name}: ${result.error}`);
          }
        } catch (err) {
          job.failed++;
          if (job.errors.length < 20) job.errors.push(`${region.name}: ${(err as Error).message}`);
        }
        job.scanned++;
      }
      job.state = job.cancelled ? 'cancelled' : 'done';
    } catch (err) {
      job.state = 'error';
      job.errors.push((err as Error).message);
    } finally {
      job.finishedAt = Date.now();
    }
  })();

  return job;
}

// ---------------------------------------------------------------- 全服掉落物任务

interface DropScanJob {
  id: string;
  worldId: string;
  state: 'running' | 'done' | 'cancelled' | 'error';
  progress: DropScanProgress;
  result: DropScanResult | null;
  startedAt: number;
  finishedAt: number | null;
  errors: string[];
  cancelled: boolean;
}

const dropJobs = new Map<string, DropScanJob>();
let dropJobSeq = 0;

/** 只保留最近 20 个任务，避免长时间开着页面把结果全留在内存里 */
function trimDropJobs() {
  if (dropJobs.size <= 20) return;
  const done = [...dropJobs.values()]
    .filter((j) => j.state !== 'running')
    .sort((a, b) => a.startedAt - b.startedAt);
  for (const j of done.slice(0, dropJobs.size - 20)) dropJobs.delete(j.id);
}

function startDropScanJob(
  handle: WorldHandle,
  opts: { dims?: string[]; forceLoadedOnly?: boolean; chunkThreshold?: number; concurrency?: number },
): DropScanJob {
  const job: DropScanJob = {
    id: `d${++dropJobSeq}-${Date.now().toString(36)}`,
    worldId: handle.world.meta.id,
    state: 'running',
    progress: {
      phase: 'listing',
      dimsTotal: 0,
      dimsDone: 0,
      filesTotal: 0,
      filesDone: 0,
      chunks: 0,
      stacks: 0,
      items: 0,
      entitiesTotal: 0,
      bytes: 0,
      currentDim: null,
      currentFile: null,
      elapsedMs: 0,
    },
    result: null,
    startedAt: Date.now(),
    finishedAt: null,
    errors: [],
    cancelled: false,
  };
  dropJobs.set(job.id, job);
  trimDropJobs();

  void (async () => {
    try {
      let forceSet: Set<string> | undefined;
      if (opts.forceLoadedOnly) {
        // 常加载区块来自 FTB Chunks 的 force_loaded 标记
        const teams = await readTeamChunks(handle.world);
        forceSet = forceLoadedSet(teams.teams);
        if (forceSet.size === 0) {
          job.errors.push('没有找到 FTB Chunks 的常加载区块（force_loaded），已按全部区块统计');
        }
      }
      job.result = await scanDrops(handle.world, {
        dims: opts.dims,
        forceLoadedOnly: opts.forceLoadedOnly && !!forceSet && forceSet.size > 0,
        forceLoaded: forceSet,
        chunkThreshold: opts.chunkThreshold,
        concurrency: opts.concurrency,
        onProgress: (p) => {
          job.progress = p;
        },
        shouldCancel: () => job.cancelled,
      });
      job.errors.push(...job.result.errors);
      job.state = job.cancelled ? 'cancelled' : 'done';
    } catch (err) {
      job.state = 'error';
      job.errors.push((err as Error).message);
    } finally {
      job.finishedAt = Date.now();
    }
  })();

  return job;
}

// ---------------------------------------------------------------- 路由

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
  const pathname = decodeURIComponent(url.pathname);
  try {
    if (pathname === '/ae2') {
      res.writeHead(302, { location: '/ae2/' });
      res.end();
    } else if (pathname.startsWith('/ae2/')) {
      await proxyAe2(req, res, url, pathname);
    } else if (pathname.startsWith('/api/')) {
      await routeApi(req, res, url, pathname);
    } else if (pathname === '/pack/ae2-index.json') {
      await serveAe2Index(req, res);
    } else if (pathname.startsWith('/pack/')) {
      await servePack(req, res, pathname);
    } else {
      await serveStatic(req, res, pathname);
    }
  } catch (err) {
    const status =
      err instanceof HttpError
        ? err.status
        : err instanceof SessionError
          ? err.status
          : err instanceof PathNotAllowedError
            ? 403
            : err instanceof McsmError
              ? err.status || 502
              : 500;
    const message = (err as Error).message ?? String(err);
    if (status >= 500) console.error(`[api] ${req.method} ${pathname} → ${status}: ${message}\n${(err as Error).stack ?? ''}`);
    else console.warn(`[api] ${req.method} ${pathname} → ${status}: ${message}`);
    if (!res.headersSent) json(res, status, { error: message, status });
    else res.end();
  } finally {
    if (process.env.SAVE_EDITOR_LOG === '1') {
      console.log(`[api] ${req.method} ${pathname} ${res.statusCode} ${Date.now() - started}ms`);
    }
  }
});

/**
 * 把 /ae2/* 反代到 MC 游戏端口上的 AE2-Web-Port。
 *
 * 浏览器 → 本服务（HTTPS）→ MC 游戏端口（内网明文 HTTP）。这样公网侧只有 HTTPS，
 * 密码/验证码不会以明文经过公网。
 */
async function proxyAe2(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  pathname: string,
): Promise<void> {
  const target = new URL(cfg.ae2Target);
  const rest = pathname.slice('/ae2'.length) || '/';
  const headers: http.OutgoingHttpHeaders = { ...req.headers, host: target.host };
  delete headers['content-length'];

  await new Promise<void>((resolve) => {
    const upstream = http.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: rest + url.search,
        method: req.method,
        headers,
      },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
        up.on('end', resolve);
      },
    );
    // 上游不通时别让浏览器一直转圈：8 秒没响应就按不可达处理
    upstream.setTimeout(8000, () => upstream.destroy(new Error('上游连接超时（8s）')));
    upstream.on('error', (err) => {
      if (!res.headersSent) {
        // 浏览器直接访问 /ae2/ 时给一个能看懂的画面，而不是 JSON 或编辑器的占位页
        const html = `<!doctype html><meta charset="utf-8"><title>在线 AE 未就绪</title>
<body style="font:14px/1.7 system-ui;background:#12151b;color:#cfd6e4;padding:48px;line-height:1.7">
<h2 style="margin:0 0 8px">在线 AE 暂时连不上</h2>
<p style="color:#8b98ab;margin:0 0 14px">本站把 <code>/ae2/</code> 反代到 AE2-Web-Port，但上游没有响应。</p>
<p style="color:#8b98ab;margin:0 0 6px">当前目标：<code>${cfg.ae2Target}</code></p>
<p style="color:#8b98ab;margin:0">原因：<code>${String(err.message).replace(/[<&>]/g, '')}</code></p>
<p style="color:#62708a;margin-top:18px;font-size:12px">确认 AE2-Web-Port 已启动，或在 systemd 里设置 SAVE_EDITOR_AE2_TARGET 指向它的实际地址。</p>
<p style="margin-top:18px"><a style="color:#7ab7ff" href="/">返回首页</a></p>`;
        res.writeHead(502, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(html);
      } else res.end();
      resolve();
    });
    req.pipe(upstream);
  });
}

/** 云端 bridge：只允许 MCSM 控制面 + 静态资源，存档相关接口一律拒绝。 */
function assertBridgeRoute(pathname: string, method: string): void {
  const blocked = ['/api/world', '/api/source', '/api/fs', '/api/jobs'].some((p) => pathname === p || pathname.startsWith(`${p}/`));
  const blockedRoots = pathname === '/api/config/roots' && method !== 'GET';
  if (blocked || blockedRoots) {
    throw new HttpError(403, '云端 bridge 模式：本地存档接口已禁用（请用浏览器“本地文件夹”打开存档）');
  }
}

async function routeApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL, pathname: string) {
  const method = req.method ?? 'GET';
  const q = url.searchParams;

  // ---------- 基础
  if (pathname === '/api/health') {
    return json(res, 200, { ok: true, uptime: process.uptime(), worlds: worlds.size, pack: catalog.info });
  }

  if (pathname === '/api/config' && method === 'GET') {
    return json(res, 200, {
      allowedRoots: cfg.allowedRoots,
      dataDir: cfg.dataDir,
      readOnly: cfg.readOnly,
      bridgeOnly: cfg.bridgeOnly,
      port: cfg.port,
      maxOpenWorlds: cfg.maxOpenWorlds,
      pack: catalog.info,
      render: { available: renderService.available },
      mcsmSaved: !!(await loadMcsmConfigFile(cfg.mcsmConfigPath)),
    });
  }

  if (pathname === '/api/config/roots' && method === 'POST') {
    const body = await readJsonBody(req);
    if (!body?.path) throw new HttpError(400, '缺少 path');
    const roots = await addAllowedRoot(cfg, String(body.path));
    console.log(`[config] 新增白名单目录：${body.path}`);
    return json(res, 200, { allowedRoots: roots });
  }

  // ---------- NBT 文本工具（供前端粘贴/复制子树）
  if (pathname === '/api/nbt/snbt' && method === 'POST') {
    const body = await readJsonBody(req, 4 * 1024 * 1024);
    if (typeof body?.snbt !== 'string') throw new HttpError(400, '缺少 snbt');
    try {
      const parsed = parseSnbt(body.snbt);
      return json(res, 200, { tree: tagToJ(parsed), type: parsed.type });
    } catch (err) {
      throw new HttpError(400, `SNBT 解析失败：${(err as Error).message}`);
    }
  }

  if (cfg.bridgeOnly) assertBridgeRoute(pathname, method);

  // ---------- 物品目录
  if (pathname === '/api/catalog/search' && method === 'GET') {
    const query = q.get('q') ?? '';
    const limit = Math.min(500, Number(q.get('limit') ?? 60));
    const offset = Math.max(0, Number(q.get('offset') ?? 0));
    const items = catalog.search(query, limit, offset);
    return json(res, 200, { total: catalog.size, items });
  }

  if (pathname === '/api/catalog/lookup' && method === 'GET') {
    const ids = (q.get('ids') ?? '').split(',').filter(Boolean).slice(0, 2000);
    const map = catalog.lookup(ids);
    return json(res, 200, { items: Object.fromEntries(map) });
  }

  if (pathname === '/api/catalog/atlas.json' && method === 'GET') {
    const buf = catalog.iconAtlasJson();
    if (!buf) throw new HttpError(404, '没有图标图集（未找到内容包）');
    return binary(res, 200, buf, 'icons.json', 'application/json; charset=utf-8');
  }

  const atlasMatch = /^\/api\/catalog\/atlas\/(\d+)\.png$/.exec(pathname);
  if (atlasMatch) {
    const png = await catalog.atlasPng(Number(atlasMatch[1]));
    if (!png) throw new HttpError(404, '图集不存在');
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': png.length, 'cache-control': 'public, max-age=86400' });
    return res.end(png);
  }

  // ---------- 文件系统浏览（打开存档对话框）
  if (pathname === '/api/fs/roots' && method === 'GET') {
    return json(res, 200, { roots: await suggestRoots(cfg.allowedRoots), cwd: process.cwd() });
  }
  if (pathname === '/api/fs/list' && method === 'GET') {
    const target = q.get('path') ?? cfg.dataDir;
    const listing = await listDirectory(assertPathAllowedBrowse(cfg, target));
    return json(res, 200, listing);
  }

  // ---------- 来源 / 世界
  //
  // `/api/open` 是历史/外部客户端用过的路径，从没在源码里出现过；
  // 但打错的客户端会一直 404 且看不出原因，这里给个明确的迁移提示。
  if (pathname === '/api/open' && method === 'POST') {
    throw new HttpError(
      410,
      '接口已改名：POST /api/open → POST /api/source/open（body 仍然是 {"path": "..."}）。' +
        '如果你是用旧版前端/旧脚本，请重新构建前端（npm run build）或更新脚本里的 URL。',
    );
  }

  if (pathname === '/api/source/open' && method === 'POST') {
    const body = await readJsonBody(req);
    if (!body?.path) throw new HttpError(400, '缺少 path（目录 / .zip / .mca）');
    const target = assertPathAllowed(cfg, String(body.path));
    const handle = await openWorldHandle(target);
    return json(res, 200, worldSummary(handle));
  }

  if (pathname === '/api/worlds' && method === 'GET') {
    return json(res, 200, { worlds: [...worlds.values()].map(worldSummary) });
  }

  let m = /^\/api\/world\/([^/]+)$/.exec(pathname);
  if (m && method === 'GET') return json(res, 200, worldSummary(getWorld(m[1])));

  m = /^\/api\/world\/([^/]+)\/close$/.exec(pathname);
  if (m && method === 'POST') {
    worlds.delete(m[1]);
    return json(res, 200, { ok: true });
  }

  m = /^\/api\/world\/([^/]+)\/dim\/([^/]+)\/regions$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    const regions = await handle.world.listRegions(m[2]);
    return json(res, 200, { dim: m[2], regions, scanned: handle.scan.scannedKeys.filter((k) => k.startsWith(`${m![2]}|`)) });
  }

  m = /^\/api\/world\/([^/]+)\/dim\/([^/]+)\/region\/([^/]+)$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    const dim = m[2];
    const regionName = m[3];
    const [file, regionList] = await Promise.all([
      handle.world.regionFile(handle.world.regionRel(dim, regionName)),
      handle.world.listRegions(dim),
    ]);
    const regionInfo = regionList.find((r) => r.name === regionName);
    const occupancy = Array.from(file.occupied());
    const cached = handle.scan.cachedRegion(dim, regionName);
    const containerByChunk = new Map<number, number>();
    for (const c of cached?.containers ?? []) {
      const idx = chunkIndex(c.chunkX, c.chunkZ);
      containerByChunk.set(idx, (containerByChunk.get(idx) ?? 0) + 1);
    }
    const dirty = new Set(
      Array.from({ length: 1024 }, (_, i) => i).filter((i) => handle.session.isChunkDirty(dim, regionName, i)),
    );
    return json(res, 200, {
      dim,
      region: regionName,
      rx: regionInfo?.rx ?? null,
      rz: regionInfo?.rz ?? null,
      sizeBytes: file.size,
      occupancy,
      containerCounts: Object.fromEntries(containerByChunk),
      dirtyChunks: [...dirty],
      scanned: !!cached,
      scannedAt: cached?.scannedAt ?? null,
      scanDurationMs: cached?.durationMs ?? null,
      containers: cached ? cached.containers : null,
      chunks: cached ? cached.chunks.map((c) => ({ index: c.index, cx: c.cx, cz: c.cz, status: c.status, dataVersion: c.dataVersion, be: c.blockEntities, ent: c.entities, error: c.error })) : null,
    });
  }

  m = /^\/api\/world\/([^/]+)\/scan$/.exec(pathname);
  if (m && method === 'POST') {
    const handle = getWorld(m[1]);
    const body = await readJsonBody(req);
    const dim = String(body?.dim ?? '');
    if (!dim) throw new HttpError(400, '缺少 dim');
    const regions: string[] | undefined = Array.isArray(body?.regions) ? body.regions.map(String) : undefined;

    if (regions && regions.length === 1 && body?.sync) {
      const result = await handle.scan.scanRegion(dim, regions[0], { force: !!body.force });
      // 只回摘要：完整 chunk/容器数据由 GET region 提供，避免把整个 region 塞进响应
      return json(res, 200, {
        sync: true,
        region: regions[0],
        scanned: true,
        chunks: result.chunks.length,
        containers: result.containers.length,
        durationMs: result.durationMs,
        error: result.error,
        stats: containerStats(result.containers),
      });
    }
    if (regions && regions.length > 0 && regions.length <= 4 && body?.sync) {
      for (const r of regions) await handle.scan.scanRegion(dim, r, { force: !!body.force });
      return json(res, 200, { sync: true, stats: containerStats(handle.scan.allRecords()) });
    }
    const job = startScanJob(handle, dim, regions);
    return json(res, 200, { jobId: job.id, total: job.total });
  }

  m = /^\/api\/jobs\/([^/]+)$/.exec(pathname);
  if (m && method === 'GET') {
    const job = jobs.get(m[1]);
    if (!job) throw new HttpError(404, '任务不存在');
    return json(res, 200, job);
  }
  m = /^\/api\/jobs\/([^/]+)\/cancel$/.exec(pathname);
  if (m && method === 'POST') {
    const job = jobs.get(m[1]);
    if (!job) throw new HttpError(404, '任务不存在');
    job.cancelled = true;
    return json(res, 200, { ok: true });
  }

  // ---------- 容器
  // ---------- 在线命令（改文件才需要 reload；发命令不需要）
  m = /^\/api\/mcsm\/([^/]+)\/command$/.exec(pathname);
  if (m && method === 'POST') {
    requireWrite(req);
    const client = mcsmConnections.get(m[1]);
    if (!client) throw new HttpError(404, 'MCSM 连接不存在');
    const body = await readJsonBody(req);
    const cmd = String(body?.command ?? '').trim();
    if (!cmd) throw new HttpError(400, '缺少 command');
    if (cmd.length > 2000) throw new HttpError(400, '命令太长');
    await client.command(cmd);
    return json(res, 200, { ok: true, command: cmd });
  }

  // 在线玩家（写 playerdata 前必须确认目标玩家不在线，否则会被自动存档覆盖）
  m = /^\/api\/mcsm\/([^/]+)\/online$/.exec(pathname);
  if (m && method === 'GET') {
    const client = mcsmConnections.get(m[1]);
    if (!client) throw new HttpError(404, 'MCSM 连接不存在');
    const online = await listOnlinePlayers(client);
    return json(res, 200, online);
  }

  m = /^\/api\/mcsm\/([^/]+)\/log$/.exec(pathname);
  if (m && method === 'GET') {
    const client = mcsmConnections.get(m[1]);
    if (!client) throw new HttpError(404, 'MCSM 连接不存在');
    const text = await client.outputlog(Number(q.get('size') ?? 400) || 400);
    return json(res, 200, { text });
  }

  // ---------- 掉落物（entities/ 里的 minecraft:item）
  m = /^\/api\/world\/([^/]+)\/drops$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    const dim = q.get('dim') ?? 'minecraft:overworld';
    const region = q.get('region') ?? '';
    if (!/^r\.-?\d+\.-?\d+\.mca$/.test(region)) throw new HttpError(400, 'region 参数必须是 r.X.Z.mca');
    const info = handle.world.dims.find((d) => d.id === dim);
    if (!info) throw new HttpError(404, `维度不存在：${dim}`);
    // 1.17+ 实体在 entities/；1.16 及更早混在 region/ 的 Level.Entities 里
    const candidates = [info.entityDir ? `${info.entityDir}/${region}` : `entities/${region}`, `${info.regionDir}/${region}`];
    let buf: Uint8Array | null = null;
    for (const rel of candidates) {
      try {
        buf = await handle.world.readRel(rel);
        break;
      } catch {
        /* 试下一个 */
      }
    }
    if (!buf) throw new HttpError(404, `该维度没有 ${region}（entities/ 与 region/ 都没有）`);
    const parsed = readDropsFromRegion(buf, dim, region);
    if (parsed.error) throw new HttpError(400, `解析 ${region} 失败：${parsed.error}`);
    return json(res, 200, {
      dim,
      region,
      drops: parsed.drops,
      summary: summarizeDrops(parsed.drops, [], parsed.chunks),
    });
  }

  // ---------- 全服掉落物：后台任务（扫所有维度的 entities/）
  m = /^\/api\/world\/([^/]+)\/drops-scan$/.exec(pathname);
  if (m && method === 'POST') {
    const handle = getWorld(m[1]);
    const body = await readJsonBody(req);
    const dims = Array.isArray(body?.dims) ? body.dims.map(String).filter(Boolean) : undefined;
    const job = startDropScanJob(handle, {
      dims,
      forceLoadedOnly: !!body?.forceLoadedOnly,
      chunkThreshold: Number.isFinite(Number(body?.chunkThreshold)) ? Number(body.chunkThreshold) : undefined,
      concurrency: Number.isFinite(Number(body?.concurrency)) ? Number(body.concurrency) : undefined,
    });
    return json(res, 200, { jobId: job.id, worldId: job.worldId });
  }

  m = /^\/api\/drops-jobs\/([^/]+)$/.exec(pathname);
  if (m && method === 'GET') {
    const job = dropJobs.get(m[1]);
    if (!job) throw new HttpError(404, '掉落物任务不存在（可能已过期，重新扫描即可）');
    return json(res, 200, {
      id: job.id,
      worldId: job.worldId,
      state: job.state,
      progress: job.progress,
      result: job.result,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      errors: job.errors,
    });
  }

  m = /^\/api\/drops-jobs\/([^/]+)\/cancel$/.exec(pathname);
  if (m && method === 'POST') {
    const job = dropJobs.get(m[1]);
    if (!job) throw new HttpError(404, '掉落物任务不存在');
    job.cancelled = true;
    return json(res, 200, { ok: true });
  }

  m = /^\/api\/world\/([^/]+)\/team-chunks$/.exec(pathname);
  if (m && method === 'GET') {
    return json(res, 200, await readTeamChunks(getWorld(m[1]).world));
  }

  m = /^\/api\/world\/([^/]+)\/containers$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    const dim = q.get('dim') ?? undefined;
    const region = q.get('region') ?? undefined;
    const query = (q.get('q') ?? '').toLowerCase();
    const type = q.get('type') ?? undefined;
    const limit = Math.min(5000, Number(q.get('limit') ?? 2000));
    let records = handle.scan.allRecords();
    if (dim) records = records.filter((r) => r.dim === dim);
    if (region) records = records.filter((r) => r.regionName === region);
    if (type) records = records.filter((r) => r.type === type || r.label.includes(type));
    if (query) {
      records = records.filter(
        (r) =>
          r.label.toLowerCase().includes(query) ||
          r.id.toLowerCase().includes(query) ||
          r.preview.some((p) => p.id.toLowerCase().includes(query) || (p.customName ?? '').toLowerCase().includes(query)) ||
          (r.customName ?? '').toLowerCase().includes(query),
      );
    }
    return json(res, 200, {
      total: records.length,
      stats: containerStats(records),
      containers: records.slice(0, limit).map((r) => ({
        ...r,
        dirty: handle.session.isChunkDirty(r.dim, r.regionName, r.index),
        preview: r.preview.map((p) => ({ ...p, name: catalog.get(p.id)?.nameZh ?? p.id })),
      })),
    });
  }

  // ---------- 玩家数据（playerdata/）
  m = /^\/api\/world\/([^/]+)\/players$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    return json(res, 200, await listPlayers(handle.world));
  }

  m = /^\/api\/world\/([^/]+)\/player\/([^/]+)$/.exec(pathname);
  if (m) {
    const handle = getWorld(m[1]);
    const uuid = m[2];
    if (method === 'GET') {
      return json(res, 200, await readPlayer(handle.world, uuid));
    }
    if (method === 'PATCH' || method === 'POST') {
      if (cfg.readOnly) throw new HttpError(403, '服务端处于只读模式（SAVE_EDITOR_READONLY=1）');
      const body = await readJsonBody(req, 8 * 1024 * 1024);
      const items = (raw: unknown): import('../core/containers/items.ts').ItemStack[] | undefined => {
        if (!Array.isArray(raw)) return undefined;
        return raw.map((x) => {
          const o = x as Record<string, unknown>;
          let data: unknown;
          let dataProvided = false;
          if (o.clearData === true) {
            data = undefined;
            dataProvided = true;
          } else if (o.dataTree !== undefined && o.dataTree !== null) {
            dataProvided = true;
            try {
              data = jToTag(o.dataTree);
            } catch (err) {
              if (err instanceof JTagError) throw new HttpError(400, `槽位 ${o.slot} 的 NBT 树非法：${err.message}`);
              throw err;
            }
          } else if (typeof o.dataSnbt === 'string' && o.dataSnbt.trim()) {
            dataProvided = true;
            try {
              data = parseSnbt(o.dataSnbt);
            } catch (err) {
              throw new HttpError(400, `槽位 ${o.slot} 的 NBT 解析失败：${(err as Error).message}`);
            }
          }
          return {
            slot: Number(o.slot),
            id: String(o.id),
            count: Number(o.count),
            data,
            dataProvided,
            format: o.format === 'components' ? 'components' : 'legacy',
          } as import('../core/containers/items.ts').ItemStack;
        });
      };
      const accessories = Array.isArray(body?.accessories)
        ? (body.accessories as { id?: unknown; items?: unknown }[])
            .filter((g) => typeof g?.id === 'string' && Array.isArray(g.items))
            .map((g) => ({ id: String(g.id), items: items(g.items) ?? [] }))
        : undefined;
      const result = await writePlayer(handle.world, uuid, {
        inventory: items(body?.inventory),
        enderItems: items(body?.enderItems),
        accessories,
        scalars: body?.scalars && typeof body.scalars === 'object' ? (body.scalars as Record<string, string>) : undefined,
        tree: body?.tree !== undefined ? body.tree : undefined,
      });
      return json(res, 200, result);
    }
  }

  // entities/ 覆盖：只列文件名（不解析内容）
  m = /^\/api\/world\/([^/]+)\/entity-manifest$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    const dim = q.get('dim') ?? 'minecraft:overworld';
    return json(res, 200, await entityManifest(handle.world, dim));
  }

  // entities/ 覆盖：解析单个实体 region（按 id 汇总 + 少量样本）
  m = /^\/api\/world\/([^/]+)\/entities$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    const dim = q.get('dim') ?? 'minecraft:overworld';
    const region = q.get('region') ?? '';
    if (!/^r\.-?\d+\.-?\d+\.mca$/.test(region)) throw new HttpError(400, 'region 必须是 r.X.Z.mca');
    const limit = Math.min(2000, Number(q.get('limit') ?? 300) || 300);
    const view = await readEntityRegion(handle.world, dim, region, { sampleLimit: limit });
    if (!view.exists) throw new HttpError(404, view.error ?? `该维度没有 ${region}`);
    return json(res, 200, view);
  }

  // 丢掉某个 region 的解析/字节缓存（「重下」按钮用；只影响缓存，不动文件）
  m = /^\/api\/world\/([^/]+)\/invalidate$/.exec(pathname);
  if (m && method === 'POST') {
    const handle = getWorld(m[1]);
    const body = await readJsonBody(req);
    const dim = String(body?.dim ?? '');
    const name = String(body?.region ?? '');
    if (!dim) throw new HttpError(400, '缺少 dim');
    if (!/^r\.-?\d+\.-?\d+\.mca$/.test(name)) throw new HttpError(400, 'region 必须是 r.X.Z.mca');
    const dropped = handle.world.chunkCache.dropRegion(dim, name);
    handle.world.invalidate(dim);
    return json(res, 200, { ok: true, dropped });
  }

  m = /^\/api\/world\/([^/]+)\/region-stats$/.exec(pathname);
  if (m && method === 'POST') {
    const handle = getWorld(m[1]);
    const body = await readJsonBody(req);
    const dim = String(body?.dim ?? '');
    const min = Array.isArray(body?.min) ? body.min.map(Number) : null;
    const max = Array.isArray(body?.max) ? body.max.map(Number) : null;
    if (!dim) throw new HttpError(400, '缺少 dim');
    if (!min || !max || min.length !== 3 || max.length !== 3) throw new HttpError(400, '缺少 min / max（[x,y,z]）');
    const stats = await scanRegionStats(handle.world, dim, [min[0], min[1], min[2]], [max[0], max[1], max[2]]);
    return json(res, 200, stats);
  }

  m = /^\/api\/world\/([^/]+)\/blocks$/.exec(pathname);
  if (m && method === 'PATCH') {
    if (cfg.readOnly) throw new HttpError(403, '服务端处于只读模式（SAVE_EDITOR_READONLY=1）');
    const handle = getWorld(m[1]);
    const body = await readJsonBody(req);
    const dim = String(body?.dim ?? '');
    const cx = Number(body?.cx);
    const cz = Number(body?.cz);
    if (!dim) throw new HttpError(400, '缺少 dim');
    if (!Number.isFinite(cx) || !Number.isFinite(cz)) throw new HttpError(400, '缺少 cx / cz');
    const edits = Array.isArray(body?.edits) ? body.edits : [];
    const result = await handle.session.setBlocks(dim, cx, cz, edits, { expectedRev: body?.rev, label: body?.label });
    return json(res, 200, {
      ...result,
      canUndo: handle.session.canUndo,
      canRedo: handle.session.canRedo,
      dirtyChunks: handle.session.dirtyCount,
    });
  }

  m = /^\/api\/world\/([^/]+)\/block-nbt$/.exec(pathname);
  if (m && method === 'PATCH') {
    if (cfg.readOnly) throw new HttpError(403, '服务端处于只读模式（SAVE_EDITOR_READONLY=1）');
    const handle = getWorld(m[1]);
    const body = await readJsonBody(req);
    const dim = String(body?.dim ?? '');
    const x = Number(body?.x);
    const y = Number(body?.y);
    const z = Number(body?.z);
    if (!dim) throw new HttpError(400, '缺少 dim');
    if (!Array.isArray(body?.positions) && ![x, y, z].every((v) => Number.isFinite(v))) throw new HttpError(400, '缺少 x / y / z');
    const snbt = body?.snbt === null || body?.snbt === '' ? null : String(body?.snbt ?? '');
    const positions: [number, number, number][] = Array.isArray(body?.positions) && body.positions.length
      ? body.positions.map((p: unknown) => (Array.isArray(p) ? [Number(p[0]), Number(p[1]), Number(p[2])] : [NaN, NaN, NaN]))
      : [[x, y, z]];
    if (!positions.every((p) => p.every((v) => Number.isFinite(v)))) throw new HttpError(400, 'positions 格式应为 [[x,y,z], …]');
    const result = await handle.session.setBlockNbtMany(dim, positions, snbt, { expectedRev: body?.rev });
    return json(res, 200, {
      ...result,
      canUndo: handle.session.canUndo,
      canRedo: handle.session.canRedo,
      dirtyChunks: handle.session.dirtyCount,
    });
  }

  m = /^\/api\/world\/([^/]+)\/changes$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    return json(res, 200, { blocks: handle.session.changedBlocks() });
  }

  m = /^\/api\/world\/([^/]+)\/container\/([^/]+)$/.exec(pathname);
  if (m) {
    const handle = getWorld(m[1]);
    const key = m[2];
    if (method === 'GET') {
      const detail = await handle.session.detail(key);
      return json(res, 200, {
        record: detail.record,
        format: detail.format,
        fields: detail.fields,
        customName: detail.customName,
        snbt: detail.snbt,
        tree: tagToJ(detail.subtree),
        lockedKeys: detail.lockedKeys,
        items: detail.items.map((i) => viewItem(i)),
        revision: handle.session.revision,
      });
    }
    if (method === 'PATCH' || method === 'POST') {
      if (cfg.readOnly) throw new HttpError(403, '服务端处于只读模式（SAVE_EDITOR_READONLY=1）');
      const body = await readJsonBody(req);
      let result;
      if (body?.tree !== undefined) {
        let subset;
        try {
          subset = jToTag(body.tree);
        } catch (err) {
          if (err instanceof JTagError) throw new HttpError(400, `NBT 树数据非法：${err.message}`);
          throw err;
        }
        if (subset.type !== 'compound') throw new HttpError(400, 'tree 根必须是 compound');
        result = await handle.session.setContainerSubtree(key, subset, { expectedRev: body.rev });
      } else if (typeof body?.snbt === 'string') {
        result = await handle.session.setItemsSnbt(key, body.snbt, { expectedRev: body.rev });
      } else if (Array.isArray(body?.items)) {
        const items = body.items.map((raw: any) => {
          if (!raw || typeof raw !== 'object') throw new HttpError(400, 'items 元素必须是对象');
          let data: unknown;
          let dataProvided = false;
          if (raw.clearData === true) {
            data = undefined;
            dataProvided = true;
          } else if (raw.dataTree !== undefined && raw.dataTree !== null) {
            dataProvided = true;
            try {
              data = jToTag(raw.dataTree);
            } catch (err) {
              if (err instanceof JTagError) throw new HttpError(400, `槽位 ${raw.slot} 的 NBT 树非法：${err.message}`);
              throw err;
            }
          } else if (typeof raw.dataSnbt === 'string' && raw.dataSnbt !== '') {
            dataProvided = true;
            if (raw.dataSnbt.trim()) {
              try {
                data = parseSnbt(raw.dataSnbt);
              } catch (err) {
                throw new HttpError(400, `槽位 ${raw.slot} 的 NBT 解析失败：${(err as Error).message}`);
              }
            }
          }
          return {
            slot: Number(raw.slot),
            id: String(raw.id),
            count: Number(raw.count),
            data,
            dataProvided,
            format: raw.format === 'components' ? 'components' : 'legacy',
          };
        });
        result = await handle.session.setItems(key, items as any, { expectedRev: body.rev });
      } else {
        throw new HttpError(400, '缺少 items 或 snbt');
      }
      return json(res, 200, {
        revision: result.revision,
        changes: result.changes,
        items: result.detail.items.map((i) => viewItem(i)),
        canUndo: handle.session.canUndo,
        canRedo: handle.session.canRedo,
        dirtyChunks: handle.session.dirtyCount,
      });
    }
  }

  m = /^\/api\/world\/([^/]+)\/(undo|redo)$/.exec(pathname);
  if (m && method === 'POST') {
    const handle = getWorld(m[1]);
    const result = m[2] === 'undo' ? handle.session.undo() : handle.session.redoLast();
    return json(res, 200, { ...result, canUndo: handle.session.canUndo, canRedo: handle.session.canRedo, dirtyChunks: handle.session.dirtyCount });
  }

  m = /^\/api\/world\/([^/]+)\/dry-run$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    const report = await handle.session.dryRun();
    return json(res, 200, { ...report, revision: handle.session.revision });
  }

  // ---------- chunk 检查
  m = /^\/api\/world\/([^/]+)\/chunk\/([^/]+)\/([^/]+)$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    const dim = m[2];
    const chunkKey = m[3]; // rx.rz.cx.cz
    const mm = /^(-?\d+)\.(-?\d+)\.(-?\d+)\.(-?\d+)$/.exec(chunkKey);
    if (!mm) throw new HttpError(400, 'chunk 路径应为 rx.rz.cx.cz');
    const rx = Number(mm[1]);
    const rz = Number(mm[2]);
    const cx = Number(mm[3]);
    const cz = Number(mm[4]);
    const index = chunkIndex(cx, cz);
    const regionName = `r.${rx}.${rz}.mca`;
    const loaded = await handle.world.loadChunkRoot(dim, regionName, index);
    if (!loaded) throw new HttpError(404, '区块不存在');
    const cached = handle.scan.cachedRegion(dim, regionName);
    const chunkScan = cached?.chunks.find((c) => c.index === index);
    return json(res, 200, {
      dim,
      region: regionName,
      index,
      cx,
      cz,
      scheme: loaded.scheme,
      compressedSize: loaded.compressedSize,
      sectors: loaded.sectors,
      status: chunkScan?.status ?? null,
      dataVersion: chunkScan?.dataVersion ?? null,
      containers: chunkScan?.containers ?? null,
      dirty: handle.session.isChunkDirty(dim, regionName, index),
      topLevelKeys: [...loaded.root.value.keys()],
    });
  }

  // ---------- 导出
  m = /^\/api\/world\/([^/]+)\/export\/region\/([^/]+)\/([^/]+)$/.exec(pathname);
  if (m && method === 'POST') {
    const handle = getWorld(m[1]);
    const { buffer } = await handle.session.buildRegion(m[2], m[3]);
    return binary(res, 200, buffer, m[3]);
  }

  m = /^\/api\/world\/([^/]+)\/export\/zip$/.exec(pathname);
  if (m && method === 'POST') {
    const handle = getWorld(m[1]);
    const { buffer, files } = await handle.session.exportChangedZip();
    res.setHeader('x-exported-regions', String(files.length));
    return binary(res, 200, buffer, `${handle.world.meta.label}-modified-regions.zip`, 'application/zip');
  }

  m = /^\/api\/world\/([^/]+)\/export\/local$/.exec(pathname);
  if (m && method === 'POST') {
    requireWrite(req);
    const handle = getWorld(m[1]);
    const body = await readJsonBody(req);
    const report = await handle.session.writeBackLocal({ backup: body?.backup !== false, verify: body?.verify !== false });
    // 写回成功：只清脏状态，保留扫描索引（否则前端刚列的容器会全部消失）
    handle.session.markClean();
    handle.world.invalidate();
    return json(res, 200, { ...report, revision: handle.session.revision });
  }

  m = /^\/api\/world\/([^/]+)\/export\/world-zip$/.exec(pathname);
  if (m && method === 'POST') {
    const handle = getWorld(m[1]);
    const file = await exportWorldZip(handle);
    const stat = await fsp.stat(file);
    const stream = fs.createReadStream(file);
    res.writeHead(200, {
      'content-type': 'application/zip',
      'content-length': stat.size,
      'content-disposition': `attachment; filename="${encodeURIComponent(path.basename(file))}"`,
      'cache-control': 'no-store',
    });
    stream.pipe(res);
    stream.on('close', () => {
      void fsp.rm(file, { force: true });
    });
    return;
  }

  // ---------- 3D 渲染
  if (pathname === '/api/render/atlas.png') {
    const png = await renderService.atlasPng();
    if (!png) throw new HttpError(404, '没有方块材质图集（pack/atlas.png）');
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': png.length, 'cache-control': 'public, max-age=86400' });
    return res.end(png);
  }

  if (pathname === '/api/render/assets' && method === 'POST') {
    const body = await readJsonBody(req);
    const ids: string[] = Array.isArray(body?.ids) ? body.ids.map(String).filter(Boolean).slice(0, 5000) : [];
    if (!ids.length) throw new HttpError(400, '缺少 ids');
    const assets = await renderService.assets(ids);
    return json(res, 200, assets);
  }

  m = /^\/api\/world\/([^/]+)\/render$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    const dim = q.get('dim') ?? 'minecraft:overworld';
    const cx = Number(q.get('cx'));
    const cz = Number(q.get('cz'));
    if (!Number.isFinite(cx) || !Number.isFinite(cz)) throw new HttpError(400, '缺少 cx / cz');
    const radius = Number(q.get('radius') ?? 1);
    const y0 = q.get('y0');
    const y1 = q.get('y1');
    const yRange =
      y0 !== null && y1 !== null && Number.isFinite(Number(y0)) && Number.isFinite(Number(y1))
        ? { min: Number(y0), max: Number(y1) }
        : undefined;
    let payload = await renderChunkArea(handle.world, dim, cx, cz, radius, yRange);
    // 目标区块可能只是「生成到一半」（Status=minecraft:carvers）：
    // 3D 面板直接 404 会让用户以为坏了，这里就近找一个有方块的区块。
    if (payload.chunks.length === 0) {
      const found = await findNearestPopulatedChunk(handle.world, dim, cx, cz, 6);
      if (found) payload = await renderChunkArea(handle.world, dim, found.cx, found.cz, radius, yRange);
    }
    if (payload.chunks.length === 0) throw new HttpError(404, '该区块没有方块数据（可能未生成）');
    return json(res, 200, payload);
  }

  m = /^\/api\/world\/([^/]+)\/columns-world$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    const dim = q.get('dim') ?? 'minecraft:overworld';
    await renderService.ensureLoaded();
    try {
      const payload = await buildWorldMap(handle.world, dim, (id) => renderService.knownBlocks.has(id));
      return json(res, 200, payload);
    } catch (err) {
      if (err instanceof SectionTooLargeError) return json(res, 200, { tooLarge: true, message: err.message });
      throw err;
    }
  }

  m = /^\/api\/world\/([^/]+)\/columns-grid$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    const dim = q.get('dim') ?? 'minecraft:overworld';
    const rx = Number(q.get('rx'));
    const rz = Number(q.get('rz'));
    if (!Number.isFinite(rx) || !Number.isFinite(rz)) throw new HttpError(400, '缺少 rx / rz');
    const radius = Math.max(0, Math.min(2, Number(q.get('radius') ?? 1)));
    const step = Number(q.get('step') ?? 2);
    await renderService.ensureLoaded();
    const payload = await buildColumnGrid(handle.world, dim, rx, rz, radius, step, (id) => renderService.knownBlocks.has(id));
    return json(res, 200, payload);
  }

  // 地图 / 3D 共用的瓦片：一个 .mca 的列数据（含区块占用位图）
  m = /^\/api\/world\/([^/]+)\/tile-manifest$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    const dim = q.get('dim') ?? 'minecraft:overworld';
    return json(res, 200, await tileManifest(handle.world, dim));
  }

  m = /^\/api\/world\/([^/]+)\/tile$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    const dim = q.get('dim') ?? 'minecraft:overworld';
    const name = q.get('name') ?? '';
    if (!/^r\.-?\d+\.-?\d+\.mca$/.test(name)) throw new HttpError(400, 'name 必须是 r.X.Z.mca');
    await renderService.ensureLoaded().catch(() => undefined);
    const payload = await buildTile(handle.world, dim, name, {
      isKnown: (id: string) => renderService.knownBlocks.has(id),
    });
    if (payload.stats.chunks === 0) throw new HttpError(404, `${name} 没有已生成的区块`);
    return json(res, 200, payload);
  }

  m = /^\/api\/world\/([^/]+)\/columns$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    const dim = q.get('dim') ?? 'minecraft:overworld';
    const rx = Number(q.get('rx'));
    const rz = Number(q.get('rz'));
    if (!Number.isFinite(rx) || !Number.isFinite(rz)) throw new HttpError(400, '缺少 rx / rz');
    const step = Number(q.get('step') ?? 2);
    await renderService.ensureLoaded().catch(() => undefined);
    const payload = await buildColumnStack(handle.world, dim, rx, rz, step, (id) => renderService.knownBlocks.has(id));
    if (payload.stats.chunks === 0) throw new HttpError(404, '该 region 没有已生成的区块');
    return json(res, 200, payload);
  }

  m = /^\/api\/world\/([^/]+)\/map\/region$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    const dim = q.get('dim') ?? 'minecraft:overworld';
    const rx = Number(q.get('rx'));
    const rz = Number(q.get('rz'));
    if (!Number.isFinite(rx) || !Number.isFinite(rz)) throw new HttpError(400, '缺少 rx / rz');
    await renderService.ensureLoaded().catch(() => undefined);
    const payload = await buildRegionTileMap(handle.world, dim, rx, rz, {
      isTerrain: (id: string) => renderService.knownBlocks.has(id),
    });
    if (payload.stats.chunks === 0) throw new HttpError(404, '该 region 没有已生成的区块');
    return json(res, 200, payload);
  }

  m = /^\/api\/world\/([^/]+)\/map$/.exec(pathname);
  if (m && method === 'GET') {
    const handle = getWorld(m[1]);
    const dim = q.get('dim') ?? 'minecraft:overworld';
    const cx = Number(q.get('cx'));
    const cz = Number(q.get('cz'));
    if (!Number.isFinite(cx) || !Number.isFinite(cz)) throw new HttpError(400, '缺少 cx / cz');
    const radius = Number(q.get('radius') ?? 4);
    await renderService.ensureLoaded().catch(() => undefined);
    const payload = await buildRegionMap(handle.world, dim, cx, cz, radius, {
      isTerrain: (id: string) => renderService.knownBlocks.has(id),
    });
    if (payload.stats.chunks === 0) throw new HttpError(404, '该范围内没有已生成的区块');
    return json(res, 200, payload);
  }

  // ---------- MCSM
  if (pathname === '/api/mcsm/connect' && method === 'POST') {
    const body = await readJsonBody(req);
    let client: McsmClient;
    if (body?.saved) {
      const saved = await loadMcsmConfigFile(cfg.mcsmConfigPath);
      if (!saved) throw new HttpError(404, '没有已保存的 MCSM 配置');
      client = new McsmClient(saved);
    } else {
      const base = String(body?.base ?? '').trim();
      const apikey = String(body?.apikey ?? '').trim();
      if (!base || !apikey) throw new HttpError(400, '只需要面板地址和 apikey');
      client = new McsmClient({ base, apikey, insecure: body?.insecure === true });
    }
    try {
      await client.ping();
    } catch (err) {
      // 公网 bridge：不把内网地址 / 原始网络错误回给调用方，只留服务端日志
      console.warn(`[mcsm] connect failed: ${(err as Error).message}`);
      const message = explainMcsmError(err);
      if (err instanceof McsmError) throw new HttpError(err.status || 502, message);
      throw new HttpError(502, `无法连接 MCSM 面板：${message}`);
    }
    const discovery = await client.discover();
    // bridge 模式不落盘任何凭据；普通模式允许显式保存
    if (body?.save && !cfg.bridgeOnly) await saveMcsmConfigFile(cfg.mcsmConfigPath, client.config);
    const id = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    mcsmConnections.set(id, client);
    // 内存里的连接 30 分钟后自动失效（bridge 无持久状态）
    setTimeout(() => mcsmConnections.delete(id), 30 * 60 * 1000).unref();
    return json(res, 200, {
      connectionId: id,
      config: client.publicConfig,
      apikey: maskSecret(client.config.apikey),
      instances: discovery.instances,
      daemons: discovery.daemons,
    });
  }

  m = /^\/api\/mcsm\/([^/]+)\/select$/.exec(pathname);
  if (m && method === 'POST') {
    const client = mcsmConnections.get(m[1]);
    if (!client) throw new HttpError(404, 'MCSM 连接不存在');
    const body = await readJsonBody(req);
    const uuid = String(body?.uuid ?? '').trim();
    if (!uuid) throw new HttpError(400, '缺少 uuid');
    const instance = await client.selectInstance(uuid);
    return json(res, 200, { config: client.publicConfig, instance });
  }

  m = /^\/api\/mcsm\/([^/]+)$/.exec(pathname);
  if (m && method === 'GET') {
    const client = mcsmConnections.get(m[1]);
    if (!client) throw new HttpError(404, 'MCSM 连接不存在');
    return json(res, 200, { connectionId: m[1], config: client.publicConfig });
  }

  m = /^\/api\/mcsm\/([^/]+)\/instances$/.exec(pathname);
  if (m && method === 'GET') {
    const client = mcsmConnections.get(m[1]);
    if (!client) throw new HttpError(404, 'MCSM 连接已过期，请重新连接（30 分钟无操作会失效）');
    const discovery = await client.discover();
    return json(res, 200, { config: client.publicConfig, instances: discovery.instances, daemons: discovery.daemons });
  }

  m = /^\/api\/mcsm\/([^/]+)\/list$/.exec(pathname);
  if (m && method === 'GET') {
    const client = mcsmConnections.get(m[1]);
    if (!client) throw new HttpError(404, 'MCSM 连接不存在');
    const target = q.get('path') ?? '/';
    return json(res, 200, { path: target, entries: await client.list(target) });
  }

  m = /^\/api\/mcsm\/([^/]+)\/regions$/.exec(pathname);
  if (m && method === 'GET') {
    const client = mcsmConnections.get(m[1]);
    if (!client) throw new HttpError(404, 'MCSM 连接不存在');
    const worldPath = q.get('world') ?? (await client.findWorldPath());
    if (!worldPath) throw new HttpError(400, '找不到远程世界目录');
    // 缓存键用「面板 + 实例 + 世界」而不是连接 id：重连后还能命中
    const cacheKey = `${client.config.base}|${client.config.uuid}|${worldPath}`;
    const hit = regionCache.get(cacheKey);
    if (hit && Date.now() - hit.at < REGION_CACHE_TTL) {
      return json(res, 200, { worldPath, regions: hit.regions, totalBytes: hit.totalBytes, cached: true });
    }
    try {
      const regions = await client.listRegions(worldPath);
      const totalBytes = regions.reduce((sum, r) => sum + r.size, 0);
      regionCache.set(cacheKey, { regions, totalBytes, at: Date.now() });
      return json(res, 200, { worldPath, regions, totalBytes });
    } catch (err) {
      // 维度不存在是常态（DIM-1/DIM1 可能没有），但别把真实错误吞掉
      const message = (err as Error).message;
      console.warn(`[mcsm] regions ${worldPath} 失败: ${message}`);
      return json(res, 200, { worldPath, regions: [], totalBytes: 0, error: message });
    }
  }

  m = /^\/api\/mcsm\/([^/]+)\/file$/.exec(pathname);
  if (m && method === 'GET') {
    const client = mcsmConnections.get(m[1]);
    if (!client) throw new HttpError(404, 'MCSM 连接不存在');
    const remote = q.get('path') ?? '';
    if (!remote.startsWith('/')) throw new HttpError(400, 'path 必须是绝对路径');
    const tmpDir = path.join(cfg.dataDir, 'tmp');
    await fsp.mkdir(tmpDir, { recursive: true });
    const tmp = path.join(tmpDir, `mcsm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.bin`);
    try {
      await client.download(remote, tmp);
      const st = await fsp.stat(tmp);
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': st.size,
        'cache-control': 'no-store',
      });
      const stream = fs.createReadStream(tmp);
      stream.pipe(res);
      stream.on('close', () => void fsp.rm(tmp, { force: true }));
      return;
    } catch (err) {
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      const message = (err as Error).message ?? String(err);
      if (/enotfound|eai_again/i.test(message)) {
        throw new HttpError(502, `无法解析 daemon 地址（${message}）：面板给的可能是 wss:// 地址，已尝试转成 https；仍失败请在连接时填写 daemon 的 HTTP(S) 地址`);
      }
      if (/certificate|self[- ]signed|ssl|tls/i.test(message)) {
        throw new HttpError(502, `daemon TLS 校验失败：${message}。自签证书请在连接面板时勾选 insecure`);
      }
      throw new HttpError(502, `从 MCSM 下载 ${remote} 失败：${message}`);
    }
  }

  m = /^\/api\/mcsm\/([^/]+)\/find-world$/.exec(pathname);
  if (m && method === 'POST') {
    const client = mcsmConnections.get(m[1]);
    if (!client) throw new HttpError(404, 'MCSM 连接不存在');
    return json(res, 200, { worldPath: await client.findWorldPath() });
  }

  m = /^\/api\/mcsm\/([^/]+)\/backup$/.exec(pathname);
  if (m && method === 'POST') {
    requireWrite(req);
    const client = mcsmConnections.get(m[1]);
    if (!client) throw new HttpError(404, 'MCSM 连接不存在');
    const body = await readJsonBody(req);
    if (!body?.remote) throw new HttpError(400, '缺少 remote');
    const dest = await client.backup(String(body.remote));
    return json(res, 200, { remote: body.remote, dest });
  }

  m = /^\/api\/mcsm\/([^/]+)\/upload$/.exec(pathname);
  if (m && method === 'POST') {
    requireWrite(req);
    const client = mcsmConnections.get(m[1]);
    if (!client) throw new HttpError(404, 'MCSM 连接不存在');
    const body = await readJsonBody(req);
    if (!body?.local || !body?.remoteDir) throw new HttpError(400, '缺少 local / remoteDir');
    const local = assertPathAllowed(cfg, String(body.local));
    const filename = typeof body?.filename === 'string' && body.filename ? String(body.filename) : undefined;
    if (filename && /[\\/]/.test(filename)) throw new HttpError(400, 'filename 不能包含路径分隔符');
    const result = await client.upload(local, String(body.remoteDir), filename);
    return json(res, 200, result);
  }

  // 浏览器直连 daemon：只签发票据，字节不经过 bridge（面板网页下载走的就是这条）
  m = /^\/api\/mcsm\/([^/]+)\/ticket$/.exec(pathname);
  if (m && method === 'POST') {
    const client = mcsmConnections.get(m[1]);
    if (!client) throw new HttpError(404, 'MCSM 连接不存在');
    const body = await readJsonBody(req);
    const kind = String(body?.kind ?? 'download');
    if (kind === 'upload') requireWrite(req);
    if (kind === 'download') {
      const remote = String(body?.path ?? '');
      if (!remote.startsWith('/')) throw new HttpError(400, 'path 必须是绝对路径');
      return json(res, 200, { kind, ...(await client.ticketForDownload(remote)) });
    }
    const dir = String(body?.dir ?? '');
    if (!dir.startsWith('/')) throw new HttpError(400, 'dir 必须是绝对路径');
    return json(res, 200, { kind, ...(await client.ticketForUpload(dir)) });
  }

  // 浏览器 → bridge 的原始字节上传（直连 daemon 不可用时的兜底）
  m = /^\/api\/mcsm\/([^/]+)\/upload-raw$/.exec(pathname);
  if (m && method === 'POST') {
    requireWrite(req);
    const client = mcsmConnections.get(m[1]);
    if (!client) throw new HttpError(404, 'MCSM 连接不存在');
    const remoteDir = String(q.get('remoteDir') ?? '').trim();
    const filename = String(q.get('filename') ?? '').trim();
    if (!remoteDir || !filename) throw new HttpError(400, '缺少 remoteDir / filename');
    if (/[\\/]/.test(filename)) throw new HttpError(400, 'filename 不能包含路径分隔符');
    const tmpDir = path.join(cfg.dataDir, 'tmp');
    await fsp.mkdir(tmpDir, { recursive: true });
    const tmp = path.join(tmpDir, `mcsm-up-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.bin`);
    const MAX_BYTES = 64 * 1024 * 1024;
    let size = 0;
    try {
      await new Promise<void>((resolve, reject) => {
        const ws = fs.createWriteStream(tmp);
        req.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) reject(new HttpError(413, '文件超过 64 MiB'));
        });
        req.on('error', reject);
        ws.on('error', reject);
        ws.on('finish', resolve);
        req.pipe(ws);
      });
      if (size === 0) throw new HttpError(400, '请求体为空');
      const remote = `${remoteDir.replace(/\/+$/, '')}/${filename}`;
      if (q.get('backup') === '1') {
        try {
          await client.backup(remote);
        } catch {
          /* 新文件没有可备份的原件 */
        }
      }
      const result = await client.upload(tmp, remoteDir, filename);
      return json(res, 200, { ...result, bytes: size });
    } finally {
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
    }
  }

  m = /^\/api\/mcsm\/([^/]+)\/delete$/.exec(pathname);
  if (m && method === 'POST') {
    requireWrite(req);
    const client = mcsmConnections.get(m[1]);
    if (!client) throw new HttpError(404, 'MCSM 连接不存在');
    const body = await readJsonBody(req);
    const targets: string[] = Array.isArray(body?.targets) ? body.targets.map(String).filter(Boolean) : [];
    if (!targets.length) throw new HttpError(400, '缺少 targets');
    const n = await client.delete(targets);
    return json(res, 200, { ok: true, deleted: n });
  }

  m = /^\/api\/mcsm\/([^/]+)\/pull$/.exec(pathname);
  if (m && method === 'POST') {
    const client = mcsmConnections.get(m[1]);
    if (!client) throw new HttpError(404, 'MCSM 连接不存在');
    const body = await readJsonBody(req);
    const remoteWorld = String(body?.worldPath ?? (await client.findWorldPath()) ?? '');
    if (!remoteWorld) throw new HttpError(400, '找不到远程世界目录，请指定 worldPath');
    const base = remoteWorld.replace(/\/+$/, '');
    // 只拉 level.dat + region/entities（v0.1 编辑所需的最小集合）
    const cacheDir = path.join(cfg.dataDir, 'cache', `mcsm-${m[1]}`);
    const localWorld = path.join(cacheDir, 'world');
    await fsp.mkdir(localWorld, { recursive: true });
    const downloads: { remote: string; local: string; bytes: number }[] = [];

    // 面板的 files/list 在某些 daemon 版本下恒为空 → 用显式 region 列表或 HEAD 探测兜底
    const explicitRegions: string[] = Array.isArray(body?.regions) ? body.regions.map(String).filter(Boolean) : [];
    let entries: { name: string; isDirectory: boolean; size: number }[] = [];
    try {
      entries = await client.list(base);
    } catch {
      entries = [];
    }
    const listWorks = entries.length > 0;

    const levelRemote = `${base}/level.dat`;
    const levelLocal = path.join(localWorld, 'level.dat');
    const lv = await client.download(levelRemote, levelLocal);
    downloads.push({ remote: levelRemote, local: levelLocal, bytes: lv.bytes });

    let regionNames: string[] = [];
    if (explicitRegions.length) {
      regionNames = explicitRegions;
    } else if (listWorks) {
      const regionDir = entries.find((e) => e.isDirectory && e.name === 'region');
      if (regionDir) {
        const files = await client.list(`${base}/region`);
        regionNames = files.filter((f) => !f.isDirectory && f.name.endsWith('.mca') && f.size !== 0).map((f) => f.name);
      }
    } else {
      regionNames = await client.probeRegions(base);
    }
    for (let i = 0; i < regionNames.length; i++) {
      const name = regionNames[i];
      // 全量下载也限速：每个 .mca 之间停 220ms，避免把实例出口带宽打满
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, 220));
      const remotePath = `${base}/region/${name}`;
      const localPath = path.join(localWorld, 'region', name);
      const r2 = await client.download(remotePath, localPath);
      downloads.push({ remote: remotePath, local: localPath, bytes: r2.bytes });
    }
    const handle = await openWorldHandle(localWorld);
    return json(res, 200, {
      ...worldSummary(handle),
      remoteWorld,
      localWorld,
      listWorks,
      downloads: downloads.length,
      files: downloads.map((d) => d.remote),
      bytes: downloads.reduce((n, d) => n + d.bytes, 0),
    });
  }

  throw new HttpError(404, `未知接口：${method} ${pathname}`);
}

/** 目录浏览不写盘，允许看白名单外的东西；真正打开仍走 assertPathAllowed。 */
function assertPathAllowedBrowse(cfg: AppConfig, target: string): string {
  const abs = path.resolve(target);
  if (cfg.allowedRoots === null) return abs;
  return abs;
}

function viewItem(i: import('../core/containers/items.ts').ItemStack) {
  const meta = catalog.get(i.id);
  return {
    slot: i.slot,
    id: i.id,
    count: i.count,
    format: i.format,
    name: meta?.nameZh ?? i.id,
    nameEn: meta?.name ?? i.id,
    customName: i.data ? customNameOf(i) : null,
    badges: itemDataSummary(i),
    dataSnbt: i.data ? toSnbt(i.data, { pretty: true, maxArray: 64 }) : null,
    dataTree: i.data ? tagToJ(i.data) : null,
  };
}

function worldSummary(handle: WorldHandle) {
  const { world, session } = handle;
  return {
    worldId: world.meta.id,
    meta: world.meta,
    dims: world.dims,
    dirtyChunks: session.dirtyCount,
    canUndo: session.canUndo,
    canRedo: session.canRedo,
    revision: session.revision,
    scannedRegions: handle.scan.scannedKeys.length,
  };
}

/** 导出整个世界 zip：zip 来源原样复制未修改成员，目录来源边读边压。 */
async function exportWorldZip(handle: WorldHandle): Promise<string> {
  const outDir = path.join(cfg.dataDir, 'exports');
  await fsp.mkdir(outDir, { recursive: true });
  const outPath = path.join(outDir, `${handle.world.meta.label}-${Date.now()}.zip`);
  const fh = await fsp.open(outPath, 'w');
  try {
    const writer = new ZipFileWriter({
      write: async (bytes) => {
        await fh.write(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      },
    });
    const env = handle.world.environment;
    const root = handle.world.meta.worldRoot;
    // 收集所有需要写入的路径：优先遍历存储
    const files = await collectFiles(env, root);
    const changed = new Set<string>();
    for (const chunkKey of handle.session.dirtyChunkKeys()) {
      const [dim, regionName] = chunkKey.split('|');
      const rel = handle.world.regionRel(dim, regionName);
      changed.add(rel);
    }
    for (const rel of files) {
      const name = root ? `${root}/${rel}` : rel;
      if (changed.has(rel)) continue;
      if (env.kind === 'zip') {
        const { entry, raw } = (env as any).rawEntry(rel);
        await writer.addRaw(entry, raw);
      } else {
        const abs = path.join(env.label, rel);
        const data = await fsp.readFile(abs);
        await writer.add(name, new Uint8Array(data));
      }
    }
    // 修改过的 region 重新打包
    const seen = new Set<string>();
    for (const chunkKey of handle.session.dirtyChunkKeys()) {
      const [dim, regionName] = chunkKey.split('|');
      const rel = handle.world.regionRel(dim, regionName);
      if (seen.has(rel)) continue;
      seen.add(rel);
      const { buffer } = await handle.session.buildRegion(dim, regionName);
      await writer.add(root ? `${root}/${rel}` : rel, new Uint8Array(buffer));
    }
    await writer.finish();
    return outPath;
  } finally {
    await fh.close();
  }
}

/**
 * 就近找一个「真的解出方块」的区块（3D 用）。
 * 样本世界里大量区块停在 Status=minecraft:carvers，没有 sections。
 */
async function findNearestPopulatedChunk(
  world: import('../core/world.ts').World,
  dim: string,
  cx: number,
  cz: number,
  maxRing: number,
): Promise<{ cx: number; cz: number } | null> {
  for (let ring = 1; ring <= maxRing; ring++) {
    for (let dz = -ring; dz <= ring; dz++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.abs(dx) !== ring && Math.abs(dz) !== ring) continue;
        const ncx = cx + dx;
        const ncz = cz + dz;
        const rx = Math.floor(ncx / 32);
        const rz = Math.floor(ncz / 32);
        const index = (ncx & 31) + (ncz & 31) * 32;
        const chunk = await world.chunkCache.load(world, dim, `r.${rx}.${rz}.mca`, index, { rx, rz }).catch(() => null);
        if (chunk && chunk.sections.length) return { cx: ncx, cz: ncz };
      }
    }
  }
  return null;
}

async function collectFiles(env: any, root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string) => {
    const full = root ? `${root}/${rel}`.replace(/\/+/g, '/') : rel;
    let entries;
    try {
      entries = await env.list(full);
    } catch {
      return;
    }
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory) await walk(child);
      else out.push(child);
    }
  };
  await walk('');
  return out;
}

// ---------------------------------------------------------------- AE2-Web 索引

let ae2IndexCache: { key: string; body: Buffer } | null = null;

/**
 * 给 AE2-Web 前端用的紧凑索引：把 icons.json 的图集坐标和 items.json 的
 * 中英文名合到一份，避免浏览器拉 2MB + 10MB 两个大文件。
 *
 * 输出：{ atlas:{size,cell,tile,atlases[]}, items:{ id:[x,y,atlas,en,zh] } }
 */
async function serveAe2Index(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(404, 'not found');
  const packDir =
    cfg.packDir ??
    catalog.info.packDir ??
    (await (packDirLazy ??= resolvePackDir(null).then((p) => p?.dir ?? null)));
  if (!packDir) throw new HttpError(404, '没有内容包');

  const iconsPath = path.join(packDir, 'icons.json');
  const itemsPath = path.join(packDir, 'items.json');
  const stat = await fsp.stat(iconsPath).catch(() => null);
  const key = stat ? `${iconsPath}:${stat.mtimeMs}` : '';

  if (!ae2IndexCache || ae2IndexCache.key !== key) {
    const icons = JSON.parse(await fsp.readFile(iconsPath, 'utf8'));
    const items = JSON.parse(await fsp.readFile(itemsPath, 'utf8'));

    const names = new Map<string, { en?: string; zh?: string }>();
    for (const it of items.items ?? []) {
      names.set(it.id, { en: it.name, zh: it.nameZh });
    }

    const out: Record<string, [number, number, number, string, string]> = {};
    for (const [id, v] of Object.entries<any>(icons.icons ?? {})) {
      const n = names.get(id);
      out[id] = [v.x, v.y, v.a ?? 0, n?.en ?? '', n?.zh ?? ''];
    }

    const body = Buffer.from(JSON.stringify({
      atlas: {
        size: icons.size,
        cell: icons.cell,
        tile: icons.tile,
        atlases: icons.atlases,
      },
      items: out,
    }));
    ae2IndexCache = { key, body };
  }

  const body = ae2IndexCache.body;
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'public, max-age=3600',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

// ---------------------------------------------------------------- 内容包静态资源

/**
 * 素材按 MC 版本分目录：`data/packs/<包>/index` 里的 pack.json 有 mcVersion。
 * 这里把「版本 → 目录」建成表，供 `/pack/<版本>/...` 使用。
 */
let packVersionsLazy: Promise<{ versions: string[]; byVersion: Map<string, string> }> | null = null;
function packVersions(): Promise<{ versions: string[]; byVersion: Map<string, string> }> {
  packVersionsLazy ??= (async () => {
    const byVersion = new Map<string, string>();
    const packsRoot = path.resolve(cfg.rootDir, '..', 'data', 'packs');
    let ids: string[] = [];
    try {
      ids = (await fsp.readdir(packsRoot, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      return { versions: [], byVersion };
    }
    for (const id of ids) {
      const dir = path.join(packsRoot, id, 'index');
      try {
        const meta = JSON.parse(await fsp.readFile(path.join(dir, 'pack.json'), 'utf8')) as { mcVersion?: string };
        const v = typeof meta.mcVersion === 'string' ? meta.mcVersion.trim() : '';
        // 同一 MC 版本有多个包时，按目录名稳定取第一个
        if (v && !byVersion.has(v)) byVersion.set(v, dir);
      } catch {
        /* 没有 pack.json 的包跳过 */
      }
    }
    const versions = [...byVersion.keys()].sort((a, b) => {
      const pa = a.split('.').map(Number);
      const pb = b.split('.').map(Number);
      for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const x = pa[i] ?? 0;
        const y = pb[i] ?? 0;
        if (x !== y) return x - y;
      }
      return 0;
    });
    return { versions, byVersion };
  })();
  return packVersionsLazy;
}

/** 本地模式用的内容包静态文件（生产环境由 CDN/nginx 直接下发）。 */
async function servePack(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): Promise<void> {
  if (pathname === '/pack/versions.json') {
    const { versions } = await packVersions();
    const body = Buffer.from(JSON.stringify({ default: versions.at(-1) ?? null, versions }), 'utf8');
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': body.length,
      'cache-control': 'no-cache',
    });
    return void res.end(req.method === 'HEAD' ? undefined : body);
  }
  // 允许 shards/mods/<mod>.blocks.json.br 这类两级路径；拒绝 .. 穿越
  const m = /^\/pack\/([A-Za-z0-9._/-]+)$/.exec(pathname);
  if (!m || m[1].includes('..') || (req.method !== 'GET' && req.method !== 'HEAD')) throw new HttpError(404, 'not found');
  // 直接用配置目录做静态下发，不依赖 catalog（静态部署时 catalog 是空的）
  let packDir =
    cfg.packDir ??
    catalog.info.packDir ??
    (await (packDirLazy ??= resolvePackDir(null).then((p) => p?.dir ?? null)));
  if (!packDir) throw new HttpError(404, '没有内容包');
  let rel = m[1];
  // `/pack/<版本>/...`：命中版本表就切到对应的包目录
  const versioned = /^([0-9]+\.[0-9]+(?:\.[0-9]+)?)\/(.+)$/.exec(rel);
  if (versioned) {
    const { byVersion } = await packVersions();
    const hit = byVersion.get(versioned[1]);
    if (hit) {
      packDir = hit;
      rel = versioned[2];
    }
  }
  const root = path.resolve(packDir);
  const file = path.resolve(root, rel);
  if (file !== root && !file.startsWith(root + path.sep)) throw new HttpError(403, 'forbidden');
  const data = await fsp.readFile(file).catch(() => null);
  if (!data) throw new HttpError(404, '文件不存在');
  // .br 是预压缩资源：按「去掉 .br 的扩展名」给 content-type，并告诉浏览器这是 brotli
  const brotli = rel.endsWith('.br');
  const inner = brotli ? rel.slice(0, -3) : rel;
  const type = inner.endsWith('.png')
    ? 'image/png'
    : inner.endsWith('.json')
      ? 'application/json; charset=utf-8'
      : 'application/octet-stream';
  const headers: Record<string, string | number> = {
    'content-type': type,
    'content-length': data.length,
    'cache-control': rel === 'shards/manifest.json' ? 'no-cache' : 'public, max-age=3600',
    vary: 'Accept-Encoding',
  };
  if (brotli) headers['content-encoding'] = 'br';
  res.writeHead(200, headers);
  res.end(data);
}

// ---------------------------------------------------------------- 静态文件

async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
  const distDir = path.join(cfg.rootDir, 'web', 'dist');
  // 站点首页（功能选择）：home/index.html；没有就直接进编辑器
  if (pathname === '/' || pathname === '/index.html') {
    const home = path.join(cfg.rootDir, 'home', 'index.html');
    if (fs.existsSync(home)) {
      const html = await fsp.readFile(home);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': html.length, 'cache-control': 'no-cache' });
      return res.end(html);
    }
    res.writeHead(302, { location: '/editor/' });
    return res.end();
  }
  const hasDist = fs.existsSync(path.join(distDir, 'index.html'));
  const isDev = process.env.SAVE_EDITOR_DEV === '1';

  if (!hasDist) {
    // 开发模式：给一个明确的提示页（前端由 vite 提供）
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(
      `<!doctype html><meta charset="utf-8"><title>save-editor</title>
      <body style="font:14px/1.6 system-ui;background:#12151b;color:#cfd6e4;padding:40px">
      <h1>MC 存档编辑器 · API 已就绪</h1>
      <p>未找到 <code>web/dist</code>。开发模式请另开一个终端运行：<code>npm run dev:web</code>（Vite 默认 5173），
      或先 <code>npm run build</code> 生成静态文件。</p>
      <p>API 健康检查：<a style="color:#7ab7ff" href="/api/health">/api/health</a></p>
      </body>`,
    );
  }
  if (isDev) res.setHeader('cache-control', 'no-store');
  // 生产站点把编辑器挂在 /editor/ 下（首页在站点根做功能选择）。
  // 这里两种路径都认：/editor/* 与旧的 /*，方便本地直连与老链接。
  const mounted = pathname === '/editor' || pathname.startsWith('/editor/');
  const sub = mounted ? pathname.slice('/editor'.length) : pathname;
  let rel = sub === '/' || sub === '' ? 'index.html' : sub.replace(/^\/+/, '');
  const abs = path.resolve(distDir, rel);
  if (!abs.startsWith(distDir)) {
    res.writeHead(403);
    return res.end('forbidden');
  }
  if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
    // SPA 回退
    const index = path.join(distDir, 'index.html');
    const html = await fsp.readFile(index);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': html.length });
    return res.end(html);
  }
  const data = await fsp.readFile(abs);
  res.writeHead(200, {
    'content-type': MIME[path.extname(abs)] ?? 'application/octet-stream',
    'content-length': data.length,
    'cache-control': rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  res.end(data);
}

server.listen(cfg.port, cfg.host, () => {
  console.log(`\n  MC 存档编辑器  http://${cfg.host}:${cfg.port}`);
  console.log(`  数据目录      ${cfg.dataDir}`);
  console.log(`  路径白名单    ${cfg.allowedRoots === null ? '(不限)' : cfg.allowedRoots.join('  ') || '(空，需 SAVE_EDITOR_ROOTS)'}`);
  console.log(`  内容包        ${catalog.info.packId} (${catalog.info.itemCount} 物品) ${catalog.info.atlas ? '图标✓' : '图标✗'}`);
  console.log('');
});

process.on('SIGINT', () => {
  console.log('\n[server] bye');
  process.exit(0);
});
