/**
 * FTB Chunks 团队领地（claims）读取 —— 用作存档编辑器的「快速跳转」目标。
 *
 * 数据位置（FTB Chunks 1.16+ / 1.21 NeoForge 实测一致）：
 *   <world>/ftbchunks/<team-uuid>.snbt
 *     { max_claim_chunks, max_force_load_chunks, last_login_time,
 *       chunks: { "minecraft:overworld": [ { x, z, time, force_loaded? } ... ] }, ... }
 *   <world>/ftbteams/player|party/<team-uuid>.snbt   —— 队伍显示名 / 颜色 / 类型
 *   <world>/ftbteams/ftbteams.snbt                   —— 服务器队伍 id
 *
 * 这些 .snbt 由 FTB Library 写出：键带引号、条目之间用换行而不是逗号
 *（core/nbt/snbt.ts 已放宽为「空白即分隔」）。
 *
 * 只读、不写回：领地是 FTB 的运行时数据，编辑器只拿坐标做跳转。
 */
import { getCompound, getNumber, getString, type CompoundTag } from './nbt/tags.ts';
import { parseSnbt } from './nbt/snbt.ts';
import { joinRel, mapLimit } from './storage.ts';
import { listAuxDir, readAuxText } from './aux-files.ts';
import type { World } from './world.ts';

export interface TeamChunkClaim {
  /** minecraft:overworld / DIM-1 / dimensions/ns:name 对应的维度 id */
  dim: string;
  /** 区块坐标 */
  cx: number;
  cz: number;
  /** 区块中心方块坐标（16*cx+8） */
  x: number;
  z: number;
  /** 认领时间（ms） */
  claimedAt: number | null;
  forceLoaded: boolean;
  /** 强制加载时间（ms） */
  forceLoadedAt: number | null;
}

export interface TeamMember {
  /** 玩家 UUID */
  id: string;
  /** 从 ftbteams/player/*.snbt 的 player_name 解析；可能为空 */
  name: string | null;
  /** owner / member / ally … */
  rank: string;
}

export interface TeamChunksTeam {
  id: string;
  name: string;
  /** #RRGGBB；老版本/服务器队伍可能没有 */
  color: string | null;
  type: 'player' | 'party' | 'server' | 'unknown';
  maxChunks: number;
  maxForceLoaded: number;
  lastLoginTime: number | null;
  owner: string | null;
  members: TeamMember[];
  claims: TeamChunkClaim[];
}

export interface TeamChunksView {
  /** 存档里有没有 ftbchunks 目录 */
  available: boolean;
  /** 'ftbchunks'（带世界根前缀） */
  dir: string | null;
  teams: TeamChunksTeam[];
  total: number;
  warnings: string[];
  /** 不可用时的原因（给 UI 直接显示） */
  reason?: string;
}

interface TeamMeta {
  id: string;
  name: string;
  color: string | null;
  type: TeamChunksTeam['type'];
  playerName: string | null;
  owner: string | null;
  members: TeamMember[];
}

const TEAM_TYPE = new Set(['player', 'party', 'server']);

function asTeamType(raw: string): TeamChunksTeam['type'] {
  return TEAM_TYPE.has(raw) ? (raw as TeamChunksTeam['type']) : 'unknown';
}

function positiveOrNull(v: number): number | null {
  return Number.isFinite(v) && v > 0 ? v : null;
}

function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

/** 解析 ftbteams 里的一个队伍文件；不是队伍文件则返回 null。 */
export function parseTeamMetaSnbt(text: string): TeamMeta | null {
  let root;
  try {
    root = parseSnbt(text);
  } catch {
    return null;
  }
  if (root.type !== 'compound') return null;
  const id = getString(root, 'id', '');
  if (!id) return null;
  const props = getCompound(root, 'properties');
  const name = props ? getString(props, 'ftbteams:display_name', '') : '';
  const color = props ? getString(props, 'ftbteams:color', '') : '';
  const type = asTeamType(getString(root, 'type', ''));
  const playerName = getString(root, 'player_name', '') || null;
  const owner = getString(root, 'owner', '') || null;
  const members: TeamMember[] = [];
  const ranks = getCompound(root, 'ranks');
  if (ranks) {
    for (const [uuid, tag] of ranks.value) {
      if (tag.type === 'string') members.push({ id: uuid, name: null, rank: tag.value });
    }
  }
  // 个人队伍没有 ranks，自己就是唯一成员
  if (type === 'player' && !members.some((m) => m.id === id)) {
    members.push({ id, name: playerName, rank: 'owner' });
  }
  return {
    id,
    name: name || (type === 'server' ? '服务器' : `队伍 ${shortId(id)}`),
    color: /^#[0-9a-fA-F]{6}$/.test(color) ? color : null,
    type,
    playerName,
    owner,
    members,
  };
}

/** 解析 ftbchunks 里的一个队伍领地文件（只取坐标与元数据，不解析 member_data）。 */
export function parseTeamChunksSnbt(
  text: string,
): Pick<TeamChunksTeam, 'maxChunks' | 'maxForceLoaded' | 'lastLoginTime' | 'claims'> | null {
  let root: CompoundTag;
  try {
    const parsed = parseSnbt(text);
    if (parsed.type !== 'compound') return null;
    root = parsed;
  } catch {
    return null;
  }
  const claims: TeamChunkClaim[] = [];
  const chunks = getCompound(root, 'chunks');
  if (chunks) {
    for (const [dim, tag] of chunks.value) {
      if (tag.type !== 'list') continue;
      for (const el of tag.value) {
        if (el.type !== 'compound') continue;
        const cx = getNumber(el, 'x', Number.NaN);
        const cz = getNumber(el, 'z', Number.NaN);
        if (!Number.isFinite(cx) || !Number.isFinite(cz)) continue;
        const forceAt = positiveOrNull(getNumber(el, 'force_loaded', 0));
        claims.push({
          dim,
          cx,
          cz,
          x: cx * 16 + 8,
          z: cz * 16 + 8,
          claimedAt: positiveOrNull(getNumber(el, 'time', 0)),
          forceLoaded: forceAt !== null,
          forceLoadedAt: forceAt,
        });
      }
    }
  }
  // 稳定排序：先按维度（overworld 优先），再按 z/x —— UI 里能一眼看出领地的连片形状
  claims.sort(
    (a, b) =>
      dimOrder(a.dim) - dimOrder(b.dim) ||
      a.dim.localeCompare(b.dim) ||
      a.cz - b.cz ||
      a.cx - b.cx,
  );
  return {
    maxChunks: getNumber(root, 'max_claim_chunks', 0),
    maxForceLoaded: getNumber(root, 'max_force_load_chunks', 0),
    lastLoginTime: positiveOrNull(getNumber(root, 'last_login_time', 0)),
    claims,
  };
}

function dimOrder(dim: string): number {
  if (dim === 'minecraft:overworld') return 0;
  if (dim === 'minecraft:the_nether') return 1;
  if (dim === 'minecraft:the_end') return 2;
  return 3;
}

async function listDir(world: World, rel: string): Promise<{ dirExists: boolean; entries: { name: string; isDirectory: boolean; size: number }[] }> {
  const listed = await listAuxDir(world, rel);
  return { dirExists: listed.exists, entries: listed.entries };
}

const readText = readAuxText;

/**
 * 读取整个存档的 FTB 队伍领地。
 *
 * - 缺少 ftbchunks 目录 / 没有任何领地文件 → available=false，UI 给出原因；
 * - 单个文件损坏不影响其它队伍，记到 warnings；
 * - 只返回有领地的队伍（空队伍在大型服务器存档里可能有几百支，列出来没意义）。
 */
export async function readTeamChunks(world: World): Promise<TeamChunksView> {
  const root = world.meta.worldRoot;
  const dir = joinRel(root, 'ftbchunks');
  const warnings: string[] = [];

  const listed = await listDir(world, dir);
  if (!listed.dirExists) {
    return {
      available: false,
      dir: null,
      teams: [],
      total: 0,
      warnings,
      reason: '这个存档没有 ftbchunks 目录（没装 FTB Chunks，或还没人认领过区块）',
    };
  }
  const files = listed.entries.filter((e) => !e.isDirectory && /\.snbt$/i.test(e.name));
  if (files.length === 0) {
    return {
      available: false,
      dir,
      teams: [],
      total: 0,
      warnings,
      reason: 'ftbchunks 目录里没有 *.snbt（领地数据为空）',
    };
  }

  // 1) 先读领地文件（ftbchunks/*.snbt）：只保留真正有领地的队伍，
  //    避免远程 MCSM 在大服上无谓拉取上百个无领地玩家的 ftbteams 文件。
  const rawClaims: Array<{
    teamId: string;
    parsed: Pick<TeamChunksTeam, 'maxChunks' | 'maxForceLoaded' | 'lastLoginTime' | 'claims'>;
  }> = [];
  await mapLimit(files, 8, async (entry) => {
    const rel = joinRel(dir, entry.name);
    const teamId = entry.name.replace(/\.snbt$/i, '');
    try {
      const claims = parseTeamChunksSnbt(await readText(world, rel));
      if (!claims || claims.claims.length === 0) return;
      rawClaims.push({ teamId, parsed: claims });
    } catch (err) {
      warnings.push(`${rel} 读取失败：${(err as Error).message}`);
    }
  });

  if (rawClaims.length === 0) {
    return {
      available: false,
      dir,
      teams: [],
      total: 0,
      warnings,
      reason: 'ftbchunks 里有队伍文件，但没有任何已认领区块',
    };
  }

  const activeTeamIds = new Set(rawClaims.map((r) => r.teamId));

  // 2) 队伍名 / 颜色：只拉取与有领地队伍相关的 ftbteams/{player,party}/*.snbt，再补齐队伍成员名
  const metas = new Map<string, TeamMeta>();
  const teamsDir = joinRel(root, 'ftbteams');
  const teamsListed = await listDir(world, teamsDir);
  const playerFileById = new Map<string, string>();
  const primaryTeamFiles: string[] = [];

  for (const e of teamsListed.entries) {
    if (e.isDirectory) {
      if (e.name === 'deleted') continue; // 已解散队伍：名字不可信，领地文件另有兜底
      const sub = await listDir(world, joinRel(teamsDir, e.name));
      for (const f of sub.entries) {
        if (f.isDirectory || !/\.snbt$/i.test(f.name)) continue;
        const rel = joinRel(teamsDir, e.name, f.name);
        const fid = f.name.replace(/\.snbt$/i, '');
        if (e.name === 'player') playerFileById.set(fid, rel);
        if (activeTeamIds.has(fid)) primaryTeamFiles.push(rel);
      }
    } else if (/\.snbt$/i.test(e.name) && e.name !== 'ftbteams.snbt') {
      const fid = e.name.replace(/\.snbt$/i, '');
      if (activeTeamIds.has(fid)) primaryTeamFiles.push(joinRel(teamsDir, e.name));
    }
  }

  await mapLimit(primaryTeamFiles, 8, async (rel) => {
    try {
      const meta = parseTeamMetaSnbt(await readText(world, rel));
      if (meta) metas.set(meta.id, meta);
    } catch (err) {
      warnings.push(`${rel} 读取失败：${(err as Error).message}`);
    }
  });

  // 补读队伍成员的 player/*.snbt 以显示成员昵称（只读还没读过的成员）
  const extraMemberFiles: string[] = [];
  const seenExtra = new Set<string>();
  for (const meta of metas.values()) {
    for (const m of meta.members) {
      if (metas.has(m.id) || seenExtra.has(m.id)) continue;
      const pRel = playerFileById.get(m.id);
      if (pRel) {
        seenExtra.add(m.id);
        extraMemberFiles.push(pRel);
      }
    }
  }
  if (extraMemberFiles.length) {
    await mapLimit(extraMemberFiles, 8, async (rel) => {
      try {
        const meta = parseTeamMetaSnbt(await readText(world, rel));
        if (meta) metas.set(meta.id, meta);
      } catch (err) {
        warnings.push(`${rel} 读取失败：${(err as Error).message}`);
      }
    });
  }

  // 玩家名：个人队伍文件里的 player_name（队伍成员只有 UUID）
  const playerNames = new Map<string, string>();
  for (const meta of metas.values()) {
    if (meta.playerName) playerNames.set(meta.id, meta.playerName);
    if (meta.type === 'player' && meta.name) playerNames.set(meta.id, meta.name);
  }
  for (const meta of metas.values()) {
    meta.members = meta.members.map((m) => ({ ...m, name: playerNames.get(m.id) ?? m.name ?? null }));
  }

  // 服务器队伍：ftbteams.snbt 只有 id，没有 properties
  try {
    if (teamsListed.entries.some((e) => e.name === 'ftbteams.snbt')) {
      const parsed = parseSnbt(await readText(world, joinRel(teamsDir, 'ftbteams.snbt')));
      const id = parsed.type === 'compound' ? getString(parsed, 'id', '') : '';
      if (id && !metas.has(id)) metas.set(id, { id, name: '服务器', color: null, type: 'server', playerName: null, owner: null, members: [] });
    }
  } catch {
    /* 服务器队伍文件可有可无 */
  }

  const teams: TeamChunksTeam[] = rawClaims.map(({ teamId, parsed }) => {
    const meta = metas.get(teamId);
    return {
      id: teamId,
      name: meta?.name ?? `未知队伍 ${shortId(teamId)}`,
      color: meta?.color ?? null,
      type: meta?.type ?? 'unknown',
      maxChunks: parsed.maxChunks,
      maxForceLoaded: parsed.maxForceLoaded,
      lastLoginTime: parsed.lastLoginTime,
      owner: meta?.owner ?? null,
      members: meta?.members ?? [],
      claims: parsed.claims,
    };
  });

  teams.sort((a, b) => b.claims.length - a.claims.length || a.name.localeCompare(b.name));
  const total = teams.reduce((n, t) => n + t.claims.length, 0);
  return { available: true, dir, teams, total, warnings };
}
