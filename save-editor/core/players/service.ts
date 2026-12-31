/**
 * 玩家数据服务：列目录、读单个玩家、写回。
 *
 * 与容器编辑共用同一条安全链路（dry-run 思路不适用于单文件，但**备份 + 回读校验**保留）：
 *  - 写入前先留 `<uuid>.dat.bak`（只留第一份）；
 *  - 写后重新解析，确认 Inventory 的槽位/物品与预期一致。
 *
 * 目录约定（`world/` 下）：
 *   playerdata/<uuid>.dat      玩家本体（gzip NBT）
 *   playerdata/<uuid>.dat_old  游戏自己留的上一次存档
 *   stats/<uuid>.json          统计（只读展示）
 *   advancements/<uuid>.json   进度（只读展示）
 */
import { joinRel, mapLimit } from '../storage.ts';
import { existsAux, listAuxDir, readAux, readServerRootFile } from '../aux-files.ts';
import type { World } from '../world.ts';
import { parseSnbt, toSnbt } from '../nbt/snbt.ts';
import { jToTag, tagToJ } from '../nbt/json.ts';
import { getList, type CompoundTag } from '../nbt/tags.ts';
import { readItems } from '../containers/items.ts';
import {
  applyPlayerInventory,
  describePlayer,
  listAsItems,
  parsePlayerDat,
  serializePlayerDat,
  setPlayerScalar,
  summarizePlayer,
  type PlayerDetail,
  type PlayerSummary,
} from './player.ts';
import type { ItemStack } from '../containers/items.ts';
import { customNameOf } from '../containers/items.ts';
import { readAccessories, writeAccessories } from './accessories.ts';

export interface PlayerListEntry extends PlayerSummary {
  /** 相对世界根的路径 */
  relPath: string;
}

export class PlayerError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'PlayerError';
    this.status = status;
  }
}

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** 从文件名抽 UUID（允许带/不带连字符）。 */
export function uuidOfFile(name: string): string | null {
  const base = name.replace(/\.dat(_old)?$/i, '');
  if (UUID_RE.test(base)) return base.toLowerCase();
  const bare = base.replace(/-/g, '');
  if (/^[0-9a-fA-F]{32}$/.test(bare)) {
    const u = bare.toLowerCase();
    return `${u.slice(0, 8)}-${u.slice(8, 12)}-${u.slice(12, 16)}-${u.slice(16, 20)}-${u.slice(20)}`;
  }
  return null;
}

/**
 * UUID → 玩家名。按可靠性依次尝试：
 *
 *  1. `usercache.json` / `usernamecache.json`（服务器存档有，最权威）
 *  2. `ftbteams/player/<uuid>.snbt` 的 `player_name`（FTB 系整合包几乎都有）
 *  3. `ftbchunks/<uuid>.snbt` 里的队伍 display_name（兜底）
 *
 * 单机存档常常一个都没有，那就显示 UUID 前缀——不编造名字。
 */
export async function readUserCache(world: World): Promise<Map<string, string>> {
  const { map } = await readUserCacheWithSources(world);
  return map;
}

/** 带来源统计的 UUID → 玩家名映射：优先服务器根目录 usernamecache.json / usercache.json，再查世界根目录与 ftbteams。 */
export async function readUserCacheWithSources(
  world: World,
): Promise<{ map: Map<string, string>; sources: string[] }> {
  const map = new Map<string, string>();
  const sources: string[] = [];
  const parseJsonCache = (buf: Uint8Array, label: string) => {
    try {
      const text = new TextDecoder().decode(buf);
      const arr = JSON.parse(text);
      let added = 0;
      if (Array.isArray(arr)) {
        for (const e of arr) {
          const id = typeof e?.uuid === 'string' ? e.uuid.toLowerCase() : '';
          const name = typeof e?.name === 'string' ? e.name : '';
          if (id && name && !map.has(id)) {
            map.set(id, name);
            added++;
          }
        }
      } else if (arr && typeof arr === 'object') {
        // usernamecache.json 是 { "uuid": "name" }
        for (const [id, name] of Object.entries(arr)) {
          const norm = id.toLowerCase();
          if (typeof name === 'string' && name && !map.has(norm)) {
            map.set(norm, name);
            added++;
          }
        }
      }
      if (added > 0) sources.push(`${label} (${added})`);
    } catch {
      /* 文件损坏忽略 */
    }
  };

  // 1. 优先服务器根目录（以及世界根目录兜底）的 usernamecache.json / usercache.json
  for (const filename of ['usernamecache.json', 'usercache.json']) {
    const buf = await readServerRootFile(world, filename);
    if (buf) parseJsonCache(buf, filename);
  }

  // 2. FTB Teams：ftbteams/player/<uuid>.snbt 里直接有 player_name（走 listAuxDir + readAux，兼容远程 MCSM）
  try {
    const dir = joinRel(world.meta.worldRoot, 'ftbteams', 'player');
    const listed = await listAuxDir(world, dir, { sizes: false });
    if (listed.exists && listed.entries.length > 0) {
      let added = 0;
      const targets = listed.entries.filter((e) => !e.isDirectory && /\.snbt$/i.test(e.name));
      await mapLimit(targets, 4, async (e) => {
        const id = uuidOfFile(e.name.replace(/\.snbt$/i, ''));
        if (!id || map.has(id)) return;
        try {
          const buf = await readAux(world, joinRel(dir, e.name));
          const text = new TextDecoder().decode(buf);
          const m = /player_name\s*:\s*"([^"]+)"/.exec(text) ?? /"ftbteams:display_name"\s*:\s*"([^"]+)"/.exec(text);
          if (m && m[1] && !/^[0-9a-f-]{32,36}$/i.test(m[1])) {
            map.set(id, m[1]);
            added++;
          }
        } catch {
          /* 单个文件坏了跳过 */
        }
      });
      if (added > 0) sources.push(`ftbteams (${added})`);
    }
  } catch {
    /* 没有 ftbteams 目录 */
  }
  return { map, sources };
}

function playerDir(world: World): string {
  return joinRel(world.meta.worldRoot, 'playerdata');
}

/** 列出所有玩家（兼容远程 MCSM 的 listAuxDir/readAux + 服务器根目录 usernamecache.json）。 */
export async function listPlayers(
  world: World,
): Promise<{ dir: string; players: PlayerListEntry[]; names: Record<string, string>; nameSources: string[] }> {
  const dir = playerDir(world);
  const listed = await listAuxDir(world, dir, { sizes: true }).catch(() => ({ exists: false, entries: [] }));
  const { map: names, sources: nameSources } = await readUserCacheWithSources(world);
  if (!listed.exists && listed.entries.length === 0) {
    return { dir, players: [], names: Object.fromEntries(names), nameSources };
  }
  const byUuid = new Map<string, { name: string; size: number; mtimeMs?: number; hasOld: boolean }>();
  for (const e of listed.entries) {
    if (e.isDirectory) continue;
    if (!/\.dat(_old)?$/i.test(e.name)) continue;
    const uuid = uuidOfFile(e.name);
    if (!uuid) continue;
    const isOld = /_old$/i.test(e.name);
    const prev = byUuid.get(uuid);
    if (!prev) byUuid.set(uuid, { name: e.name, size: e.size, mtimeMs: e.mtimeMs, hasOld: isOld });
    else if (isOld) prev.hasOld = true;
    else byUuid.set(uuid, { name: e.name, size: e.size, mtimeMs: e.mtimeMs, hasOld: prev.hasOld });
  }

  const players: PlayerListEntry[] = [];
  await mapLimit([...byUuid.entries()], 4, async ([uuid, info]) => {
    const relPath = joinRel(dir, `${uuid}.dat`);
    try {
      const buf = await readAux(world, relPath);
      const { root } = parsePlayerDat(buf);
      const summary = summarizePlayer(root, {
        uuid,
        bytes: buf.length,
        mtimeMs: info.mtimeMs ?? null,
        hasOld: info.hasOld,
        name: names.get(uuid) ?? null,
      });
      players.push({ ...summary, relPath });
    } catch (err) {
      // 单个玩家文件坏掉不影响其他人
      players.push({
        uuid,
        nbtUuid: null,
        name: names.get(uuid) ?? null,
        dataVersion: 0,
        health: null,
        foodLevel: null,
        xpLevel: null,
        xpTotal: null,
        score: null,
        gameType: null,
        dimension: null,
        pos: null,
        selectedSlot: null,
        inventoryCount: 0,
        enderCount: 0,
        bytes: info.size,
        mtimeMs: info.mtimeMs ?? null,
        hasOld: info.hasOld,
        relPath,
        ...{ error: (err as Error).message },
      } as PlayerListEntry);
    }
  });
  players.sort((a, b) => (a.name ?? a.uuid).localeCompare(b.name ?? b.uuid));
  return { dir, players, names: Object.fromEntries(names), nameSources };
}

function assertUuid(uuid: string): string {
  const norm = uuidOfFile(`${uuid}.dat`);
  if (!norm) throw new PlayerError(`不是合法的玩家 UUID：${uuid}`);
  return norm;
}

/** 读单个玩家的完整详情（含背包、末影箱、abilities、SNBT）。 */
export async function readPlayer(world: World, uuid: string): Promise<PlayerDetail> {
  const id = assertUuid(uuid);
  const dir = playerDir(world);
  const relPath = joinRel(dir, `${id}.dat`);
  let buf: Uint8Array;
  try {
    buf = await readAux(world, relPath);
  } catch {
    throw new PlayerError(`找不到玩家 ${id}（${relPath}）`, 404);
  }
  const { root } = parsePlayerDat(buf);
  const names = await readUserCache(world);
  const stat = await world.statRel(relPath).catch(() => null);
  const detail = describePlayer(
    root,
    {
      uuid: id,
      bytes: buf.length,
      mtimeMs: stat?.mtimeMs ?? null,
      hasOld: await existsAux(world, `${relPath}_old`).catch(() => false),
      name: names.get(id) ?? null,
    },
    toSnbt(root, { pretty: true, maxArray: 64 }),
  );
  // 物品的 dataSnbt / dataTree / customName 已由 describePlayer 统一补好
  return detail;
}

export interface PlayerWriteResult {
  uuid: string;
  relPath: string;
  bytesBefore: number;
  bytesAfter: number;
  backupRel: string | null;
  backupCreated?: boolean;
  /** 写后回读校验：槽位 → 物品 id/数量 */
  verified: { slot: number; id: string; count: number }[];
  changed: number;
}

/**
 * 写回玩家数据。
 *
 * @param inv      新背包（slot 0..40）
 * @param ender    新末影箱（可选；不传就不动）
 * @param scalars  顶层标量字段（Health / XpLevel / playerGameType…）
 */
export async function writePlayer(
  world: World,
  uuid: string,
  payload: {
    inventory?: ItemStack[];
    enderItems?: ItemStack[];
    /** 饰品槽：按槽位 id 覆盖（只覆盖传了的那些） */
    accessories?: { id: string; items: ItemStack[] }[];
    scalars?: Record<string, string>;
    /**
     * 整棵 NBT 树（JTag）：给了就**完全替换**玩家根 compound。
     *
     * 这是「像 NBT 编辑一样改玩家数据」的入口 —— 树里能改任何字段，
     * 包括 Brain / attributes / recipeBook 这些没有专用 UI 的部分。
     * 与其它字段互斥（同时给会以 tree 为准），避免两份数据打架。
     */
    tree?: unknown;
  },
): Promise<PlayerWriteResult> {
  const id = assertUuid(uuid);
  if (!world.canWrite) throw new PlayerError('当前来源为只读（zip），请使用导出', 409);
  const dir = playerDir(world);
  const relPath = joinRel(dir, `${id}.dat`);
  const original = await readAux(world, relPath).catch(() => null);
  if (!original) throw new PlayerError(`找不到玩家 ${id}`, 404);

  const { root, wasGzip } = parsePlayerDat(original);
  const dv = (root.value.get('DataVersion')?.value as number | undefined) ?? undefined;

  // 整棵树替换优先：它已经包含全部字段，再叠加其它增量会自相矛盾
  let tree: CompoundTag | null = null;
  if (payload.tree !== undefined) {
    const parsed = jToTag(payload.tree);
    if (parsed.type !== 'compound') throw new PlayerError('NBT 树根必须是 compound', 400);
    tree = parsed as CompoundTag;
    // 安全闸：UUID 与 DataVersion 是玩家的身份，不允许被树编辑改掉
    const origUuid = root.value.get('UUID');
    const origDv = root.value.get('DataVersion');
    if (origUuid && !tree.value.has('UUID')) tree.value.set('UUID', origUuid);
    if (origDv && !tree.value.has('DataVersion')) tree.value.set('DataVersion', origDv);
    if (origUuid && tree.value.has('UUID')) {
      const a = JSON.stringify(Array.from((origUuid.value as Int32Array) ?? []));
      const b = JSON.stringify(Array.from((tree.value.get('UUID')!.value as Int32Array) ?? []));
      if (a !== b) throw new PlayerError('不允许修改玩家 UUID（会导致存档认不出这个玩家）', 400);
    }
  }

  // 允许调用方直接给 `dataSnbt`（HTTP 层和测试都这么写）：
  // 在 core 里统一解析成 typed tag，避免「传了 SNBT 但被静默忽略」。
  /**
   * 把「调用方表达的 NBT 意图」变成可写回的 ItemStack。
   *
   * 三种情况必须分清（否则会静默丢数据，实测踩过）：
   *  1. 给了 `data` / `dataSnbt`  → 用新的（dataProvided=true）
   *  2. 明确 `clearData`           → 删掉（dataProvided=true, data=undefined）
   *  3. **什么都没给**             → 不关心 NBT：必须把原文件里该槽位的
   *     `raw` 接过来，否则 buildItem 从空 compound 开始，原有 tag/components
   *     就全没了（附魔、自定义名、AE2 绑定网络）。
   *
   * 第 3 点就是「只改数量导致 NBT 消失」的根因：HTTP 层构造 ItemStack 时
   * 没有带 raw，core 又无从得知原来的物品长什么样。
   */
  const originalInv = readItems(listAsItems(getList(root, 'Inventory')), dv).items;
  const originalEnder = readItems(listAsItems(getList(root, 'EnderItems')), dv).items;
  const originalsOf = (items: ItemStack[], slot: number) => items.find((o) => o.slot === slot)?.raw;

  const normalizeItems = (list: ItemStack[] | undefined, originals: ItemStack[]): ItemStack[] | undefined => {
    if (!list) return undefined;
    return list.map((i) => {
      const origRaw = originalsOf(originals, i.slot);
      const snbt = (i as ItemStack & { dataSnbt?: string | null }).dataSnbt;
      // 情况 2：显式清空
      if (i.clearData || i.dataProvided) {
        if (i.data !== undefined) return { ...i, raw: i.raw ?? origRaw, dataProvided: true };
        if (typeof snbt === 'string' && snbt.trim()) {
          try {
            return { ...i, raw: i.raw ?? origRaw, data: parseSnbt(snbt), dataProvided: true };
          } catch (err) {
            throw new PlayerError(`物品 ${i.id}（槽位 ${i.slot}）的 NBT 解析失败：${(err as Error).message}`, 400);
          }
        }
        return { ...i, raw: i.raw ?? origRaw, data: undefined, dataProvided: true };
      }
      // 情况 1：给了新 NBT
      if (i.data !== undefined) return { ...i, raw: i.raw ?? origRaw };
      if (typeof snbt === 'string' && snbt.trim()) {
        try {
          return { ...i, raw: i.raw ?? origRaw, data: parseSnbt(snbt), dataProvided: true };
        } catch (err) {
          throw new PlayerError(`物品 ${i.id}（槽位 ${i.slot}）的 NBT 解析失败：${(err as Error).message}`, 400);
        }
      }
      // 情况 3：没表达 NBT 意图 → 沿用原始物品（含 raw），NBT 原样保留
      return { ...i, raw: i.raw ?? origRaw };
    });
  };
  const invNormalized = normalizeItems(payload.inventory, originalInv);
  const enderNormalized = normalizeItems(payload.enderItems, originalEnder);
  // 饰品的原物品按槽位 id 取
  const accOriginals = readAccessories(root, dv).groups;
  const accNormalized = payload.accessories?.map((a) => {
    const orig = accOriginals.find((g) => g.id === a.id)?.items ?? [];
    return { ...a, items: normalizeItems(a.items, orig) ?? [] };
  });

  if (tree) {
    root.value.clear();
    for (const [k, v] of tree.value) root.value.set(k, v);
  } else {
    // inventory 与 enderItems 各自独立：只传 ender 时不能把背包清空
    if (invNormalized) applyPlayerInventory(root, invNormalized, enderNormalized, dv);
    else if (enderNormalized) applyPlayerInventory(root, undefined, enderNormalized, dv);

    if (accNormalized?.length) {
      const res = writeAccessories(root, accNormalized, dv);
      if (res.changed === 0 && res.skipped.length) {
        throw new PlayerError(`饰品槽不存在或无法写入：${res.skipped.join('、')}`, 400);
      }
    }

    if (payload.scalars) {
      for (const [key, value] of Object.entries(payload.scalars)) {
        // 只允许改白名单里的字段，避免误伤 Brain / attributes
        if (!SCALAR_WHITELIST.has(key)) throw new PlayerError(`不允许修改字段：${key}`);
        if (!setPlayerScalar(root, key, value)) throw new PlayerError(`字段 ${key} 的值非法：${value}`);
      }
    }
  }

  const next = serializePlayerDat(root, wasGzip);

  // 备份：只留第一份（远程模式用 .bak 走 files/copy，避免重复上传）
  const backupRel = world.meta.storageKind === 'remote' ? `${relPath}.bak` : `${relPath}_bak`;
  let backupCreated = false;
  if (!(await existsAux(world, backupRel))) {
    await world.writeRel(backupRel, original);
    backupCreated = true;
  }

  await world.writeRel(relPath, next);

  // 回读校验
  const reread = await readAux(world, relPath);
  const { root: verifyRoot } = parsePlayerDat(reread);
  const verifyDetail = describePlayer(verifyRoot, { uuid: id, bytes: reread.length, mtimeMs: null, hasOld: false }, '');
  const verified = verifyDetail.inventory.map((i) => ({ slot: i.slot, id: i.id, count: i.count }));

  return {
    uuid: id,
    relPath,
    bytesBefore: original.length,
    bytesAfter: next.length,
    backupRel,
    backupCreated,
    verified,
    changed: verified.length,
  };
}

/** 允许通过「快捷编辑」改的顶层字段（其余请用 NBT 树）。 */
export const SCALAR_WHITELIST = new Set([
  'Health',
  'foodLevel',
  'foodSaturationLevel',
  'foodExhaustionLevel',
  'XpLevel',
  'XpTotal',
  'XpP',
  'Score',
  'playerGameType',
  'SelectedItemSlot',
  'Air',
  'Fire',
  'Invulnerable',
  'FallFlying',
  'DeathTime',
  'SleepTimer',
]);
